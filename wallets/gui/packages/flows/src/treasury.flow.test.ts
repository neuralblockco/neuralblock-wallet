/**
 * End to end, the way the desktop wallet runs it, against the mock NEU chain API over HTTP:
 * ceremony by files → funding → a proposal built from the API's UTXOs → signatures added on two
 * separate "machines" (each only sees the file) → combine → finish → broadcast through the chain
 * client → mined → balance and history follow.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, fromHex, toHex } from '@neuralblock/core';
import {
  assembleTreasury,
  balances,
  buildProposal,
  ceremonyStatus,
  checkPending,
  createChainClient,
  descriptorAddress,
  finishPending,
  makeReceipt,
  mergePending,
  parseDescriptor,
  parsePending,
  parsePublicKeyFile,
  publicKeyFileText,
  serializeDescriptor,
  serializePending,
  signPending,
  summarizePending,
  verifyAsMember,
  type ChainClient,
  type TreasuryUtxo,
} from '@neuralblock/gui-core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { startMockChain, type MockChain } from '@neuralblock/gui-mock-chain';

const core = await loadCoreFromFile();
const CHAIN_ID = '5a'.repeat(32);
const seed = (b: number) => new Uint8Array(32).fill(b);

function toUtxos(list: Awaited<ReturnType<ChainClient['utxos']>>): TreasuryUtxo[] {
  return list.map((u) => ({ txid: u.txid, vout: u.vout, amount: u.value, confirmed: u.status.confirmed, height: u.status.blockHeight, coinbase: u.coinbase }));
}

describe('a 2-of-3 testnet treasury, end to end through the chain API', () => {
  let chain: MockChain;
  let client: ChainClient;
  beforeAll(async () => {
    chain = await startMockChain({ core, network: 'testnet', chainId: CHAIN_ID, height: 400 });
    client = createChainClient('testnet', { origins: ['http://127.0.0.1:9/', chain.baseUrl], txidOf: (h) => toHex(core.txid(fromHex(h))), timeoutMs: 2000 });
  });
  afterAll(() => chain.close());

  it('creates, funds, proposes, signs on two machines, combines, broadcasts and confirms', async () => {
    // Ceremony: three key files, one descriptor, every member checks the same address.
    const keyFiles = [1, 2, 3].map((b) => publicKeyFileText(core.keyFromSeed(seed(b)).publicKey));
    const descriptor = assembleTreasury(core, { network: 'testnet', m: 2, keys: keyFiles.map(parsePublicKeyFile), name: 'Flow' });
    const descriptorFile = serializeDescriptor(descriptor);
    const address = descriptorAddress(core, descriptor, 'testnet');
    const receipts = [1, 2, 3].map((b) => {
      const d = parseDescriptor(descriptorFile);
      expect(verifyAsMember(core, d, { network: 'testnet', publicKey: core.keyFromSeed(seed(b)).publicKey, expectedAddress: address }).address).toBe(address);
      return makeReceipt(core, d, 'testnet', seed(b));
    });
    expect(ceremonyStatus(core, descriptor, 'testnet', receipts).complete).toBe(true);

    // The chain id comes from the API (the first origin is down: failover).
    expect(await client.chainId()).toBe(CHAIN_ID);
    const chainId = fromHex(await client.chainId());

    // Funding: two payments, one coinbase that is still immature.
    chain.state.fund(address, 2_000_000_000n);
    chain.state.fund(address, 700_000_000n);
    chain.state.fund(address, 900_000_000n, { coinbase: true });
    const tip = await client.tip();
    const utxos = toUtxos(await client.utxos(address));
    expect(balances(utxos, tip.height)).toEqual({ spendable: 2_700_000_000n, pending: 900_000_000n });

    // Proposal: 25 NEU to an outside key.
    const recipient = core.address('testnet', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(seed(77)).lockData });
    const created = buildProposal(core, { descriptor, network: 'testnet', chainId, utxos, payments: [{ to: recipient, amount: 2_500_000_000n }], tipHeight: tip.height });
    const pendingFile = serializePending(created);

    // Two machines sign their own copy of the file; a third copy is untouched.
    const onAlice = parsePending(core, pendingFile);
    const aliceView = summarizePending(core, onAlice, 'testnet', { chainId, treasury: descriptor });
    expect(aliceView.outputs.find((o) => !o.change)).toMatchObject({ address: recipient, amount: 2_500_000_000n });
    expect(aliceView.inputs).toHaveLength(2);
    expect(signPending(core, onAlice, seed(1), { chainId, treasury: descriptor })).toBe(2);
    const onCarol = parsePending(core, pendingFile);
    expect(signPending(core, onCarol, seed(3), { chainId, treasury: descriptor })).toBe(2);
    const combined = mergePending(core, parsePending(core, serializePending(onAlice)), parsePending(core, serializePending(onCarol)));
    checkPending(core, combined, { chainId, treasury: descriptor });
    const signed = finishPending(core, combined);

    const txid = await client.broadcast(toHex(signed));
    expect(txid).toBe(toHex(core.txid(signed)));
    expect(await client.txStatus(txid)).toEqual({ confirmed: false });
    // A second broadcast of the same bytes is idempotent.
    expect(await client.broadcast(toHex(signed))).toBe(txid);
    chain.state.mine();
    expect((await client.txStatus(txid)).confirmed).toBe(true);

    const after = toUtxos(await client.utxos(address));
    const fee = aliceView.fee;
    expect(balances(after, (await client.tip()).height).spendable).toBe(2_700_000_000n - 2_500_000_000n - fee);
    expect((await client.history(address))[0]!.txid).toBe(txid);
  });

  it('the API refuses a spend signed for another chain id, and the wallet refuses the file first', async () => {
    const descriptor = assembleTreasury(core, { network: 'testnet', m: 1, keys: [core.keyFromSeed(seed(5)).publicKey] });
    const address = descriptorAddress(core, descriptor, 'testnet');
    chain.state.fund(address, 300_000_000n);
    const tip = await client.tip();
    const utxos = toUtxos(await client.utxos(address));
    const wrong = new Uint8Array(32).fill(1);
    const p = buildProposal(core, { descriptor, network: 'testnet', chainId: wrong, utxos, payments: [{ to: address, amount: 100_000_000n }], tipHeight: tip.height });
    const right = fromHex(await client.chainId());
    expect(() => signPending(core, p, seed(5), { chainId: right })).toThrow(/another chain/);
    signPending(core, p, seed(5), { chainId: wrong });
    await expect(client.broadcast(toHex(finishPending(core, p)))).rejects.toMatchObject({ kind: 'rejected', status: 400 });
  });
});
