// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { describe, expect, it } from 'vitest';
import { ChainApiError, createChainClient, type ChainClientOptions } from '../index.js';

type Reply = { status: number; body: string; headers?: Record<string, string> };
type Handler = (req: { method: string; path: string; body?: string }) => Reply | Promise<Reply>;

const CHAIN_ID = 'ab'.repeat(32);
const TXID = 'cd'.repeat(32);

function fakeFetch(hosts: Record<string, Handler>, log: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    log.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
    const handler = hosts[url.host];
    if (!handler) throw new TypeError('fetch failed');
    const r = await handler({ method: init?.method ?? 'GET', path: url.pathname, body: init?.body as string | undefined });
    return new Response(r.body, { status: r.status, headers: r.headers });
  }) as typeof fetch;
}

/** A healthy NEU chain API origin for `network`. */
function api(network = 'testnet', chainid = CHAIN_ID): Handler {
  return ({ method, path, body }) => {
    if (path === '/api/network') return { status: 200, body: JSON.stringify({ network, chainid, prefix: 'tneu', tip: 120 }) };
    if (path === '/api/blocks/tip/height') return { status: 200, body: '120' };
    if (path === '/api/blocks/tip/hash') return { status: 200, body: 'ef'.repeat(32) };
    if (path.endsWith('/utxo')) {
      return {
        status: 200,
        body: JSON.stringify([
          { txid: TXID, vout: 1, value: 250000000, status: { confirmed: true, block_height: 99, block_hash: '00'.repeat(32), block_time: 1 }, coinbase: false },
          { txid: TXID, vout: 2, value: 5, status: { confirmed: false }, coinbase: false },
        ]),
      };
    }
    if (path === '/api/fee-estimates') return { status: 200, body: JSON.stringify({ '1': 2.5, '6': 1, bad: 'x' }) };
    if (path === '/api/tx' && method === 'POST') return body === 'beef' ? { status: 200, body: TXID } : { status: 400, body: 'missing input' };
    return { status: 404, body: 'Not Found' };
  };
}

function clock() {
  let t = 1_700_000_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}

function make(hosts: Record<string, Handler>, origins: string[], extra: Partial<ChainClientOptions> = {}) {
  const log: string[] = [];
  const c = clock();
  const client = createChainClient('testnet', { origins, fetch: fakeFetch(hosts, log), now: c.now, sleep: c.sleep, readRps: 1000, ...extra });
  return { client, log, clock: c };
}

describe('chain API client', () => {
  it('reads the tip, the UTXOs (integer base units) and the fee estimates', async () => {
    const { client } = make({ 'a.example': api() }, ['https://a.example']);
    expect(await client.tip()).toEqual({ height: 120, hash: 'ef'.repeat(32) });
    const utxos = await client.utxos('tneu1pxyz');
    expect(utxos[0]).toEqual({ txid: TXID, vout: 1, value: 250_000_000n, status: { confirmed: true, blockHeight: 99, blockHash: '00'.repeat(32), blockTime: 1 }, coinbase: false });
    expect(utxos[1]!.status.confirmed).toBe(false);
    expect(await client.feeEstimates()).toEqual({ '1': 2.5, '6': 1 });
    expect(await client.chainId()).toBe(CHAIN_ID);
  });

  it('accepts URLs with or without /api and fails over to the next origin', async () => {
    const { client, log } = make({ 'b.example': api() }, ['https://a.example/api', 'https://b.example']);
    expect((await client.tip()).height).toBe(120);
    expect(log.some((l) => l.startsWith('GET b.example/api/blocks/tip/height'))).toBe(true);
    expect(client.status().origins[0]!.down).toBe(true);
  });

  it('never uses an origin that serves another network', async () => {
    const { client } = make({ 'a.example': api('mainnet'), 'b.example': api() }, ['https://a.example', 'https://b.example']);
    expect((await client.networkInfo()).network).toBe('testnet');
    expect(client.status().origins[0]!.reason).toMatch(/serves mainnet/);
    const only = make({ 'a.example': api('mainnet') }, ['https://a.example']);
    await expect(only.client.tip()).rejects.toThrow(ChainApiError);
  });

  it('refuses origins that disagree on the chain id', async () => {
    const { client } = make({ 'a.example': api(), 'b.example': api('testnet', '01'.repeat(32)) }, ['https://a.example', 'https://b.example']);
    await expect(client.chainId()).rejects.toThrow(/different chain ids/);
  });

  it('with a fixed genesis id, never uses an origin that reports another chain id', async () => {
    const hosts = { 'a.example': api('testnet', '01'.repeat(32)), 'b.example': api() };
    const { client } = make(hosts, ['https://a.example', 'https://b.example'], { pinnedChainId: CHAIN_ID });
    expect(await client.chainId()).toBe(CHAIN_ID);
    expect((await client.networkInfo()).chainid).toBe(CHAIN_ID);
    expect(client.status().origins[0]!.reason).toMatch(/serves chain id 0101/);
    const only = make({ 'a.example': api('testnet', '01'.repeat(32)) }, ['https://a.example'], { pinnedChainId: CHAIN_ID });
    await expect(only.client.tip()).rejects.toThrow(ChainApiError);
    // No genesis id is fixed yet for any network: trust on first use.
    const { NETWORKS } = await import('../../network.js');
    expect([NETWORKS.mainnet.genesisChainId, NETWORKS.testnet.genesisChainId, NETWORKS.regtest.genesisChainId]).toEqual([undefined, undefined, undefined]);
  });

  it('broadcast returns the txid, or the API\'s reason on HTTP 400', async () => {
    const { client } = make({ 'a.example': api() }, ['https://a.example'], { txidOf: () => TXID });
    expect(await client.broadcast('BEEF')).toBe(TXID);
    await expect(client.broadcast('00')).rejects.toMatchObject({ kind: 'rejected', status: 400, body: 'missing input' });
  });

  it('honours 429 Retry-After as a cooldown and moves on', async () => {
    let n = 0;
    const limited: Handler = (req) => (req.path === '/api/network' ? api()(req) : (n++, { status: 429, body: 'slow down', headers: { 'retry-after': '7' } }));
    const { client } = make({ 'a.example': limited, 'b.example': api() }, ['https://a.example', 'https://b.example']);
    expect((await client.tip()).height).toBe(120);
    expect(n).toBe(1);
    expect(client.status().origins[0]!.reason).toBe('rate limited');
  });

  it('a stalled body ends at the deadline as a transport failure', async () => {
    const stalled: Handler = (req) => (req.path === '/api/network' ? api()(req) : { status: 200, body: '' });
    const hosts = { 'a.example': stalled };
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/network') return fakeFetch(hosts)(input, init);
      return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
    }) as typeof fetch;
    const client = createChainClient('testnet', { origins: ['https://a.example'], fetch: fetchImpl, timeoutMs: 50, readRps: 1000 });
    await expect(client.tip()).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('refuses an oversized body', async () => {
    const big: Handler = (req) => (req.path === '/api/network' ? api()(req) : { status: 200, body: 'x'.repeat(2000) });
    const { client } = make({ 'a.example': big }, ['https://a.example'], { bodyLimits: { small: 1000 } });
    await expect(client.tip()).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('needs at least one URL', () => {
    expect(() => createChainClient('mainnet', { origins: [] })).toThrow(/no chain API URL/);
  });
});
