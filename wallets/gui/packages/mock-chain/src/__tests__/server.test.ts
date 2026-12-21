// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, toHex } from '@neuralblock/core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { startMockChain, type MockChain } from '../index.js';

const core = await loadCoreFromFile();
const CHAIN_ID = '07'.repeat(32);
const seed = new Uint8Array(32).fill(1);
const key = core.keyFromSeed(seed);
const address = core.address('regtest', { lockType: LOCK_MLDSA65, lockData: key.lockData });

async function get(base: string, route: string) {
  const r = await fetch(base + route);
  const text = await r.text();
  return { status: r.status, text, json: () => JSON.parse(text) as unknown };
}

describe('mock of the NEU chain API', () => {
  let chain: MockChain;
  beforeAll(async () => {
    chain = await startMockChain({ core, network: 'regtest', chainId: CHAIN_ID, height: 5 });
  });
  afterAll(() => chain.close());

  it('serves /api/network and the tip', async () => {
    expect((await get(chain.baseUrl, '/api/network')).json()).toMatchObject({ network: 'regtest', chainid: CHAIN_ID, prefix: 'rneu', tip: 5, min_output: 16023, coinbase_maturity: 200 });
    expect((await get(chain.baseUrl, '/api/blocks/tip/height')).text).toBe('5');
    expect((await get(chain.baseUrl, '/api/blocks/tip/hash')).text).toMatch(/^[0-9a-f]{64}$/);
    expect((await get(chain.baseUrl, '/api/fee-estimates')).json()).toMatchObject({ '1': 1 });
  });

  it('funds an address and lists its UTXOs, stats and history in Esplora shapes', async () => {
    const { txid } = chain.state.fund(address, 500_000n);
    const utxos = (await get(chain.baseUrl, `/api/address/${address}/utxo`)).json() as Array<Record<string, unknown>>;
    expect(utxos).toHaveLength(1);
    expect(utxos[0]).toMatchObject({ txid, vout: 0, value: 500000, coinbase: false, mature: true, mature_height: null, spendable: true, status: { confirmed: true, block_height: 6 } });
    expect((await get(chain.baseUrl, `/api/address/${address}`)).json()).toMatchObject({ chain_stats: { funded_txo_count: 1, funded_txo_sum: 500000 } });
    expect(((await get(chain.baseUrl, `/api/address/${address}/txs`)).json() as unknown[]).length).toBe(1);
    expect((await get(chain.baseUrl, `/api/tx/${txid}/status`)).json()).toMatchObject({ confirmed: true, block_height: 6 });
    expect((await get(chain.baseUrl, `/api/address/xyz/utxo`)).status).toBe(400);
  });

  it('accepts a spend whose witness the chain\'s check accepts, and refuses bad ones with the reason', async () => {
    const { txid } = chain.state.fund(address, 900_000n);
    const spent = { amount: 900_000n, lockType: LOCK_MLDSA65, lockData: key.lockData };
    const tx = core.buildTx([{ txid: Uint8Array.from(Buffer.from(txid, 'hex')), index: 0 }], [{ ...spent, amount: 880_000n }]);
    const wrongChain = core.signSingle(tx, new Uint8Array(32), 0, spent, seed);
    let r = await fetch(chain.baseUrl + '/api/tx', { method: 'POST', body: toHex(wrongChain) });
    expect(r.status).toBe(400);
    expect(await r.text()).toMatch(/bad witness/);
    const signed = core.signSingle(tx, Uint8Array.from(Buffer.from(CHAIN_ID, 'hex')), 0, spent, seed);
    r = await fetch(chain.baseUrl + '/api/tx', { method: 'POST', body: toHex(signed) });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(toHex(core.txid(signed)));
    r = await fetch(chain.baseUrl + '/api/tx', { method: 'POST', body: toHex(signed) });
    expect(await r.text()).toMatch(/already/);
    expect((await get(chain.baseUrl, `/api/tx/${toHex(core.txid(signed))}/status`)).json()).toEqual({ confirmed: false });
    chain.state.mine();
    expect((await get(chain.baseUrl, `/api/tx/${toHex(core.txid(signed))}/hex`)).text).toBe(toHex(signed));
  });

  it('refuses immature coinbase spends', async () => {
    const { txid } = chain.state.fund(address, 900_000n, { coinbase: true });
    const spent = { amount: 900_000n, lockType: LOCK_MLDSA65, lockData: key.lockData };
    const tx = core.buildTx([{ txid: Uint8Array.from(Buffer.from(txid, 'hex')), index: 0 }], [{ ...spent, amount: 880_000n }]);
    const signed = core.signSingle(tx, Uint8Array.from(Buffer.from(CHAIN_ID, 'hex')), 0, spent, seed);
    const r = await fetch(chain.baseUrl + '/api/tx', { method: 'POST', body: toHex(signed) });
    expect(await r.text()).toMatch(/immature/);
  });

  it('answers the batch route', async () => {
    const r = await fetch(chain.baseUrl + '/api/wallet/addresses', { method: 'POST', body: JSON.stringify({ addresses: [address] }), headers: { 'content-type': 'application/json' } });
    const body = (await r.json()) as { tip: number; addresses: Record<string, { stats: { address: string }; utxos: unknown[] }> };
    expect(body.tip).toBe(chain.state.height);
    expect(body.addresses[address]!.stats.address).toBe(address);
    expect(body.addresses[address]!.utxos.length).toBeGreaterThan(0);
  });
});
