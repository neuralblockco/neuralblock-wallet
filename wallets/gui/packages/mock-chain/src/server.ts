// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * HTTP front of `MockChainState`: the NEU chain API contract under `/api` (node `http` only).
 *
 *   GET  /api/network, /api/blocks/tip/height, /api/blocks/tip/hash
 *   GET  /api/address/:addr, /utxo, /txs, /txs/chain/:last_seen_txid
 *   GET  /api/tx/:txid, /hex, /status
 *   POST /api/tx (hex body → txid; 400 with the reason)
 *   GET  /api/fee-estimates
 *   POST /api/wallet/addresses ({ addresses: [...] })
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NETWORKS } from '@neuralblock/core';
import { addressJson, isHex64, txJson, utxoJson } from './esplora.js';
import { MockChainError, MockChainState, type MockChainOptions } from './state.js';

export const API_PREFIX = '/api';
export const DEFAULT_FEE_ESTIMATES: Record<string, number> = { '1': 1, '3': 1, '6': 1, '144': 1 };

type Reply = { status: number; body: string; contentType: string; headers?: Record<string, string> };
const text = (status: number, body: string): Reply => ({ status, body, contentType: 'text/plain; charset=utf-8' });
const json = (status: number, body: unknown): Reply => ({ status, body: JSON.stringify(body), contentType: 'application/json' });

function readBody(req: http.IncomingMessage, limit = 1_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new MockChainError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export class MockChainRouter {
  constructor(readonly state: MockChainState) {}

  private checkAddress(a: string): string {
    if (!this.state.core.isAddress(this.state.network, a)) throw new MockChainError(400, 'Invalid address');
    return a;
  }

  async route(method: string, path: string, body: () => Promise<string>): Promise<Reply> {
    const s = this.state;
    if (s.forced && s.forced.count > 0) {
      s.forced.count--;
      return { status: s.forced.status, body: s.forced.body ?? 'forced', contentType: 'text/plain', headers: s.forced.headers };
    }
    if (!path.startsWith(API_PREFIX + '/')) return text(404, 'Not Found');
    const parts = path.slice(API_PREFIX.length + 1).split('/').map(decodeURIComponent);
    const [a, b, c, d, e] = parts;
    if (method === 'GET') {
      if (a === 'network' && parts.length === 1) {
        return json(200, {
          network: s.network,
          chainid: s.chainId,
          prefix: NETWORKS[s.network].prefix,
          tip: s.height,
          tip_hash: s.tipHash,
          node_tip: s.height,
          synced: true,
          coin: 100000000,
          min_output: 16023,
          dust: 20000,
          min_fee_per_byte: 1,
          coinbase_maturity: 200,
          max_tx_bytes: 100000,
          max_reorg: 12,
        });
      }
      if (a === 'blocks' && b === 'tip' && c === 'height') return text(200, String(s.height));
      if (a === 'blocks' && b === 'tip' && c === 'hash') return text(200, s.tipHash);
      if (a === 'fee-estimates') return json(200, DEFAULT_FEE_ESTIMATES);
      if (a === 'address' && b) {
        const addr = this.checkAddress(b);
        if (parts.length === 2) return json(200, addressJson(s, addr));
        if (c === 'utxo' && parts.length === 3) return json(200, s.utxosOf(addr).map((o) => utxoJson(s, o)));
        if (c === 'txs') {
          const all = s.txsOf(addr);
          if (parts.length === 3) return json(200, all.slice(0, 25).map((t) => txJson(s, t)));
          if (d === 'chain' && e && isHex64(e)) {
            const confirmed = all.filter((t) => t.height !== undefined);
            const i = confirmed.findIndex((t) => t.txid === e);
            return json(200, (i < 0 ? [] : confirmed.slice(i + 1, i + 26)).map((t) => txJson(s, t)));
          }
        }
      }
      if (a === 'tx' && b && isHex64(b)) {
        const t = s.txs.get(b);
        if (!t) return text(404, 'Transaction not found');
        if (parts.length === 2) return json(200, txJson(s, t));
        if (c === 'hex') return text(200, t.hex);
        if (c === 'status') return json(200, txJson(s, t).status);
      }
      return text(404, 'Not Found');
    }
    if (method === 'POST') {
      if (a === 'tx' && parts.length === 1) return text(200, s.submit(await body()));
      if (a === 'wallet' && b === 'addresses') {
        let req: unknown;
        try {
          req = JSON.parse(await body());
        } catch {
          throw new MockChainError(400, 'the body is not JSON');
        }
        const list = (req as { addresses?: unknown }).addresses;
        if (!Array.isArray(list) || list.length > 500 || !list.every((x) => typeof x === 'string')) throw new MockChainError(400, 'addresses: up to 500 strings');
        const out: Record<string, unknown> = {};
        for (const x of list as string[]) out[this.checkAddress(x)] = { stats: addressJson(s, x), utxos: s.utxosOf(x).map((o) => utxoJson(s, o)) };
        return json(200, { tip: s.height, addresses: out });
      }
    }
    return text(404, 'Not Found');
  }
}

export interface MockChain {
  /** The origin to configure in the wallet (`http://127.0.0.1:<port>`). */
  baseUrl: string;
  state: MockChainState;
  close(): Promise<void>;
}

export async function startMockChain(o: MockChainOptions & { port?: number; host?: string; log?: boolean }): Promise<MockChain> {
  const state = new MockChainState(o);
  const router = new MockChainRouter(state);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://mock');
    router
      .route(req.method ?? 'GET', url.pathname, () => readBody(req))
      .catch((e: unknown) => (e instanceof MockChainError ? text(e.status, e.message) : text(500, e instanceof Error ? e.message : String(e))))
      .then((r) => {
        if (o.log) process.stderr.write(`${req.method} ${url.pathname} -> ${r.status}\n`);
        res.writeHead(r.status, { 'content-type': r.contentType, ...(r.headers ?? {}) });
        res.end(r.body);
      });
  });
  await new Promise<void>((resolve) => server.listen(o.port ?? 0, o.host ?? '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://${o.host ?? '127.0.0.1'}:${addr.port}`,
    state,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
