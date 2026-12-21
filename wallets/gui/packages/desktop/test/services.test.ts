/**
 * The desktop services end to end, without Electron: three "machines" (three user-data
 * directories, three AppServices) run the ceremony by files, then a payment travels between them
 * as a pending-spend file and is broadcast through the mock NEU chain API.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCK_MLDSA65 } from '@neuralblock/core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { startMockChain, type MockChain } from '@neuralblock/gui-mock-chain';
import { AppServices } from '../src/main/services';

const core = await loadCoreFromFile();
const FAST_KDF = { memoryKiB: 8192, iterations: 1, parallelism: 1 };
const dirs: string[] = [];

function machine(): AppServices {
  const dir = mkdtempSync(join(tmpdir(), 'nbt-'));
  dirs.push(dir);
  return new AppServices({ userDataDir: dir, productName: 'NeuralBlock Wallet', version: 'test', devMode: true, core: async () => core, kdf: FAST_KDF });
}

describe('three members, one 2-of-3 regtest treasury', () => {
  let chain: MockChain;
  const [a, b, c] = [machine(), machine(), machine()];
  beforeAll(async () => {
    chain = await startMockChain({ core, network: 'regtest', chainId: '33'.repeat(32), height: 300 });
    for (const s of [a, b, c]) await s.settings.setApiUrls('regtest', [chain.baseUrl]);
  });
  afterAll(async () => {
    await chain.close();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it('ceremony, funding, proposal signed on two machines, broadcast, confirmation', async () => {
    // Each member creates a signer (unlocked in their session) and exports a public key file.
    const ids: string[] = [];
    for (const [s, name] of [
      [a, 'Alice'],
      [b, 'Bob'],
      [c, 'Carol'],
    ] as const) {
      ids.push(s.adoptNew(await s.vaults.create(name, 'correct horse battery')).id);
    }
    const pubs = await Promise.all([a, b, c].map((s, i) => s.vaults.publicKeyText(ids[i]!)));

    // Alice coordinates.
    const { descriptor, preview } = await a.ceremony.assemble({ network: 'regtest', name: 'Ops', m: 2, keys: pubs.map((text, i) => ({ text, label: ['Alice', 'Bob', 'Carol'][i]! })) });
    expect(preview.myIndex).toBe(0);
    expect(preview.address).toMatch(/^rneu1p/);

    // Every member previews independently, gets the same address, confirms and writes a receipt.
    const receipts: string[] = [];
    let treasuryId = '';
    for (const s of [a, b, c]) {
      const p = await s.ceremony.preview({ text: descriptor, network: 'regtest' });
      expect(p.address).toBe(preview.address);
      const r = await s.ceremony.confirm({ text: descriptor, network: 'regtest', expectedAddress: preview.address });
      receipts.push(r.receipt);
      treasuryId = r.record;
    }
    // Wrong network or wrong address: refused.
    await expect(b.ceremony.preview({ text: descriptor, network: 'mainnet' })).rejects.toThrow(/regtest/);
    await expect(b.ceremony.confirm({ text: descriptor, network: 'regtest', expectedAddress: 'rneu1qwrong' })).rejects.toThrow(/differs/);
    // Alice collects everyone's receipts.
    for (const r of receipts) await a.ceremony.addReceipt(treasuryId, r);
    const summary = await a.treasuries.summary(await a.treasuries.get(treasuryId));
    expect(summary.ceremonyComplete).toBe(true);

    // Funding and the pinned chain id.
    chain.state.fund(preview.address, 5_000_000_000n);
    const view = await a.wallet.refresh(treasuryId);
    expect(view.spendable).toBe('5000000000');
    expect((await a.treasuries.get(treasuryId)).chainId).toBe('33'.repeat(32));

    // Alice proposes 12.5 NEU.
    const to = core.address('regtest', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(new Uint8Array(32).fill(9)).lockData });
    const created = await a.wallet.create({ treasuryId, payments: [{ address: to, amount: '12.5' }] });
    expect(created.signed).toBe(0);
    expect(created.outputs.find((o) => !o.change)?.amount).toBe('1250000000');

    // Alice signs after seeing the approval text; a refusal signs nothing.
    let shown = '';
    await expect(a.wallet.sign(treasuryId, created.id, async () => false)).rejects.toThrow(/not signed/);
    const signedA = await a.wallet.sign(treasuryId, created.id, async (t) => ((shown = t.detail), true));
    expect(shown).toContain(to);
    expect(shown).toContain('Fee:');
    expect(signedA.signed).toBe(1);
    expect(signedA.signedByMe).toBe(true);

    // The file travels to Carol (who never saw the proposal), she refreshes once to pin the chain id and signs.
    const exported = await a.wallet.exportText(treasuryId, created.id);
    expect(exported.name).toMatch(/^pending-[0-9a-f]{12}\.neupay$/);
    const fileFromA = exported.text;
    await c.wallet.refresh(treasuryId);
    const onC = await c.wallet.import(treasuryId, fileFromA);
    expect(onC.status).toBe('collecting');
    const signedC = await c.wallet.sign(treasuryId, onC.id, async () => true);
    expect(signedC.status).toBe('ready');

    // Back to Alice: importing Carol's copy merges the signatures; Alice broadcasts.
    const merged = await a.wallet.import(treasuryId, (await c.wallet.exportText(treasuryId, onC.id)).text);
    expect(merged.signed).toBe(2);
    expect(merged.status).toBe('ready');
    const sent = await a.wallet.broadcast(treasuryId, created.id);
    expect(sent.status).toBe('broadcast');
    chain.state.mine();
    expect((await a.wallet.get(treasuryId, created.id)).status).toBe('confirmed');
    const after = await a.wallet.refresh(treasuryId);
    expect(BigInt(after.spendable)).toBe(5_000_000_000n - 1_250_000_000n - BigInt(merged.fee));
  });

  it('stops when the chain API reports another chain id than the pinned one', async () => {
    const other = await startMockChain({ core, network: 'regtest', chainId: '44'.repeat(32), height: 300 });
    try {
      const [t] = await a.treasuries.list();
      await a.settings.setApiUrls('regtest', [other.baseUrl]);
      await expect(a.wallet.refresh(t!.id)).rejects.toThrow(/chain id/);
      await expect(a.wallet.create({ treasuryId: t!.id, payments: [{ address: t!.id, amount: '1' }] })).rejects.toThrow();
    } finally {
      await a.settings.setApiUrls('regtest', [chain.baseUrl]);
      await other.close();
    }
  });

  it('refuses a pending file for another treasury', async () => {
    const [t] = await b.treasuries.list();
    const d = { m: 1, keys: [core.keyFromSeed(new Uint8Array(32).fill(3)).publicKey] };
    const { buildProposal, serializePending, descriptorAddress } = await import('@neuralblock/gui-core');
    const addr = descriptorAddress(core, d, 'regtest');
    chain.state.fund(addr, 100_000_000n);
    const utxos = chain.state.utxosOf(addr).map((u) => ({ txid: u.txid, vout: u.vout, amount: u.amount, confirmed: true, height: u.height!, coinbase: false }));
    const p = buildProposal(core, { descriptor: d, network: 'regtest', chainId: new Uint8Array(32).fill(0x33), utxos, payments: [{ to: addr, amount: 50_000_000n }], tipHeight: chain.state.height });
    await expect(b.wallet.import(t!.id, serializePending(p))).rejects.toThrow(/another multisig/);
  });
});
