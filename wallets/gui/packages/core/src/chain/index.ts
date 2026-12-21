// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Client of the NEU chain API (Esplora-shaped JSON, integer base units, hex txids, routes under
 * `/api`):
 *
 *   GET  /api/network                      { network, chainid, prefix, tip }
 *   GET  /api/blocks/tip/height | /hash
 *   GET  /api/address/:addr                chain_stats, mempool_stats
 *   GET  /api/address/:addr/utxo           [{ txid, vout, value, status, coinbase }]
 *   GET  /api/address/:addr/txs[/chain/:last_seen_txid]
 *   GET  /api/tx/:txid | /hex | /status
 *   POST /api/tx                           hex body → txid, or HTTP 400 with the reason
 *   GET  /api/fee-estimates
 *   POST /api/wallet/addresses
 *
 * - Ordered origins with per-origin health (`GET /api/network`, which must name the expected
 *   network: an origin serving another network is never used), cooldown after transport/5xx
 *   failures and automatic re-probe; failover to the next origin.
 * - Client-side token buckets per origin; HTTP 429 honours `Retry-After`.
 * - One deadline covers the request, the headers and the whole body; every body is read as a
 *   stream against a per-route byte cap. A stalled or oversized body is a transport failure of
 *   that origin (cooldown, failover), never a hang.
 *
 * No Electron or DOM APIs: `globalThis.fetch` unless one is injected.
 */
import { genesisChainId, type Network } from '../network.js';

export const API_PREFIX = '/api';

export type ChainApiErrorKind =
  | 'unavailable' // transport failure, timeout, 5xx, local budget exhausted
  | 'wrong-network' // the origin serves another network
  | 'rate-limited' // 429
  | 'not-found' // 404
  | 'rejected' // other 4xx (a refused broadcast carries the reason)
  | 'bad-response'; // unparsable body

export class ChainApiError extends Error {
  override readonly name = 'ChainApiError';
  readonly kind: ChainApiErrorKind;
  readonly status?: number;
  readonly origin?: string;
  readonly body?: string;
  attempts: string[] = [];
  constructor(kind: ChainApiErrorKind, message: string, extra?: { status?: number; origin?: string; body?: string }) {
    super(message);
    this.kind = kind;
    this.status = extra?.status;
    this.origin = extra?.origin;
    this.body = extra?.body;
  }
  /** Errors that mean "try the next origin". */
  get isFailover(): boolean {
    return this.kind === 'unavailable' || this.kind === 'rate-limited' || this.kind === 'wrong-network';
  }
}

export interface TxStatus {
  confirmed: boolean;
  blockHeight?: number;
  blockHash?: string;
  blockTime?: number;
}

export interface ApiUtxo {
  txid: string;
  vout: number;
  value: bigint;
  status: TxStatus;
  coinbase: boolean;
}

export interface AddressStats {
  fundedTxoCount: number;
  fundedTxoSum: bigint;
  spentTxoCount: number;
  spentTxoSum: bigint;
  txCount: number;
}

export interface AddressInfo {
  address: string;
  chainStats: AddressStats;
  mempoolStats: AddressStats;
}

export interface NetworkInfoReply {
  network: string;
  /** The chain id (genesis block id), hex: what every signature commits to. */
  chainid: string;
  prefix: string;
  tip: number;
}

/** An Esplora-shaped transaction; only the fields the wallet reads are typed. */
export interface ApiTx {
  txid: string;
  status?: TxStatus;
  fee?: number;
  vin: Array<{ txid?: string; vout?: number; prevout?: { value?: number; scriptpubkey_address?: string } | null; is_coinbase?: boolean }>;
  vout: Array<{ value?: number; scriptpubkey_address?: string }>;
  [k: string]: unknown;
}

export interface ChainClientOptions {
  /** Base URLs, with or without the `/api` suffix, in failover order. */
  origins: string[];
  fetch?: typeof fetch;
  /** Per-request deadline covering headers and the whole body. Default 8000 ms. */
  timeoutMs?: number;
  bodyLimits?: Partial<Record<BodyClass, number>>;
  /** Local read budget per origin. Default 10/s. */
  readRps?: number;
  /** Cooldown after a failure and health re-probe interval. Default 30 000 ms. */
  reprobeMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** For an idempotent re-broadcast ("already known"): the txid of a raw transaction. */
  txidOf?: (rawHex: string) => string;
  /** The only chain id an origin may report (default: the network's `genesisChainId`, when fixed). */
  pinnedChainId?: string;
}

export interface OriginStatus {
  origin: string;
  down: boolean;
  reason: string;
  chainid?: string;
  tip?: number;
  lastProbe?: number;
}

export interface ChainClient {
  readonly network: Network;
  status(): { origins: OriginStatus[] };
  probe(): Promise<OriginStatus[]>;
  networkInfo(): Promise<NetworkInfoReply>;
  /** The chain id every reachable origin reports; refuses when two origins disagree. */
  chainId(): Promise<string>;
  tip(): Promise<{ height: number; hash: string }>;
  address(addr: string): Promise<AddressInfo>;
  utxos(addr: string): Promise<ApiUtxo[]>;
  history(addr: string, lastSeenTxid?: string): Promise<ApiTx[]>;
  tx(txid: string): Promise<ApiTx>;
  txHex(txid: string): Promise<string>;
  txStatus(txid: string): Promise<TxStatus>;
  feeEstimates(): Promise<Record<string, number>>;
  broadcast(rawHex: string): Promise<string>;
  /** `POST /api/wallet/addresses`: the raw JSON reply (shape owned by the API). */
  walletAddresses(addresses: string[]): Promise<unknown>;
}

class TokenBucket {
  private tokens: number;
  private updated: number;
  constructor(
    private readonly rate: number,
    private readonly capacity: number,
    private readonly now: () => number,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {
    this.tokens = capacity;
    this.updated = now();
  }
  async take(maxWaitMs: number): Promise<void> {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.updated) / 1000) * this.rate);
    this.updated = t;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }
    const waitMs = ((1 - this.tokens) / this.rate) * 1000;
    if (waitMs > maxWaitMs) throw new ChainApiError('unavailable', 'local rate budget exhausted');
    this.tokens = 0;
    this.updated = t + waitMs;
    await this.sleep(waitMs);
  }
}

interface Origin {
  api: string;
  label: string;
  downUntil: number;
  reason: string;
  lastProbe: number;
  chainid?: string;
  tip?: number;
  bucket: TokenBucket;
}

export function splitOrigin(url: string): { api: string; label: string } {
  let base = url.trim().replace(/\/+$/, '');
  if (base.endsWith(API_PREFIX)) base = base.slice(0, -API_PREFIX.length);
  let label = base;
  try {
    label = new URL(base).host;
  } catch {
    /* keep the raw string */
  }
  return { api: base + API_PREFIX, label };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** An integer of base units; numbers beyond 2^53 are refused, never rounded. */
export function toBig(v: unknown, what: string): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new ChainApiError('bad-response', `${what}: not a safe integer`);
    return BigInt(v);
  }
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  throw new ChainApiError('bad-response', `${what}: expected integer base units`);
}

function toInt(v: unknown, what: string): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  throw new ChainApiError('bad-response', `${what}: expected integer`);
}

const HEX64 = /^[0-9a-f]{64}$/;

export function mapStatus(raw: unknown): TxStatus {
  if (!isObject(raw)) throw new ChainApiError('bad-response', 'status: not an object');
  const st: TxStatus = { confirmed: raw.confirmed === true };
  if (st.confirmed) {
    if (raw.block_height !== undefined) st.blockHeight = toInt(raw.block_height, 'status.block_height');
    if (typeof raw.block_hash === 'string') st.blockHash = raw.block_hash;
    if (raw.block_time !== undefined) st.blockTime = toInt(raw.block_time, 'status.block_time');
  }
  return st;
}

export function mapUtxo(raw: unknown): ApiUtxo {
  if (!isObject(raw)) throw new ChainApiError('bad-response', 'utxo: not an object');
  if (typeof raw.txid !== 'string' || !HEX64.test(raw.txid.toLowerCase())) throw new ChainApiError('bad-response', 'utxo.txid malformed');
  return {
    txid: raw.txid.toLowerCase(),
    vout: toInt(raw.vout, 'utxo.vout'),
    value: toBig(raw.value, 'utxo.value'),
    status: mapStatus(raw.status),
    coinbase: raw.coinbase === true,
  };
}

function mapStats(raw: unknown, what: string): AddressStats {
  const r = isObject(raw) ? raw : {};
  return {
    fundedTxoCount: toInt(r.funded_txo_count ?? 0, `${what}.funded_txo_count`),
    fundedTxoSum: toBig(r.funded_txo_sum ?? 0, `${what}.funded_txo_sum`),
    spentTxoCount: toInt(r.spent_txo_count ?? 0, `${what}.spent_txo_count`),
    spentTxoSum: toBig(r.spent_txo_sum ?? 0, `${what}.spent_txo_sum`),
    txCount: toInt(r.tx_count ?? 0, `${what}.tx_count`),
  };
}

function checkTx(raw: unknown): ApiTx {
  if (!isObject(raw) || typeof raw.txid !== 'string' || !Array.isArray(raw.vin) || !Array.isArray(raw.vout)) {
    throw new ChainApiError('bad-response', 'tx: not an Esplora-shaped transaction');
  }
  return raw as unknown as ApiTx;
}

function parseRetryAfter(header: string | null, now: number): number | undefined {
  if (!header) return undefined;
  const s = header.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.max(0, Number(s) * 1000);
  const date = Date.parse(s);
  if (!Number.isNaN(date)) return Math.max(0, date - now);
  return undefined;
}

export type BodyClass = 'small' | 'tx' | 'list';

/**
 * Body caps: `small` (1 MiB) tip, status, network, fee estimates, broadcast reply; `tx` (4 MiB)
 * one transaction (at most 100,000 bytes, so 200 KB of hex, more as JSON); `list` (32 MiB)
 * UTXO lists, histories and the batch route.
 */
export const DEFAULT_BODY_LIMITS: Readonly<Record<BodyClass, number>> = Object.freeze({
  small: 1024 * 1024,
  tx: 4 * 1024 * 1024,
  list: 32 * 1024 * 1024,
});

class ResponseTooLargeError extends Error {
  override readonly name = 'ResponseTooLargeError';
}

export function createChainClient(network: Network, opts: ChainClientOptions): ChainClient {
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('createChainClient: no fetch available');
  const timeoutMs = opts.timeoutMs ?? 8000;
  const bodyLimits: Record<BodyClass, number> = { ...DEFAULT_BODY_LIMITS, ...opts.bodyLimits };
  const reprobeMs = opts.reprobeMs ?? 30_000;
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const readRps = opts.readRps ?? 10;
  const pinned = (opts.pinnedChainId ?? genesisChainId(network))?.toLowerCase();
  const urls = opts.origins.map((u) => u.trim()).filter(Boolean);
  if (!urls.length) throw new ChainApiError('unavailable', `no chain API URL is configured for ${network}`);

  const origins: Origin[] = urls.map((u) => ({
    ...splitOrigin(u),
    downUntil: 0,
    reason: 'unprobed',
    lastProbe: 0,
    bucket: new TokenBucket(readRps, Math.max(1, Math.floor(readRps)), now, sleep),
  }));
  const isDown = (o: Origin) => now() < o.downUntil;
  function markDown(o: Origin, reason: string, ms = reprobeMs): void {
    o.downUntil = now() + ms;
    o.reason = reason;
  }

  async function readBody(resp: Response, ctl: AbortController, maxBytes: number): Promise<string> {
    const declared = Number(resp.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      ctl.abort();
      throw new ResponseTooLargeError(`response declares ${declared} bytes, over the ${maxBytes}-byte cap`);
    }
    const body = resp.body;
    if (!body || typeof body.getReader !== 'function') {
      const text = await resp.text();
      if (text.length > maxBytes) throw new ResponseTooLargeError(`response body over the ${maxBytes}-byte cap`);
      return text;
    }
    const reader = body.getReader();
    const signal = ctl.signal;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      const reason = () => (signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError'));
      if (signal.aborted) return reject(reason());
      onAbort = () => reject(reason());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    aborted.catch(() => undefined);
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), aborted]);
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          ctl.abort();
          throw new ResponseTooLargeError(`response body over the ${maxBytes}-byte cap, aborted after ${total} bytes`);
        }
        chunks.push(value);
      }
    } catch (e) {
      void reader.cancel().catch(() => undefined);
      throw e;
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    const joined = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      joined.set(c, pos);
      pos += c.byteLength;
    }
    return new TextDecoder().decode(joined);
  }

  async function request(o: Origin, path: string, ro: { body?: string; limit?: BodyClass; json?: boolean } = {}): Promise<{ status: number; text: string }> {
    await o.bucket.take(30_000);
    const headers: Record<string, string> = { accept: 'application/json, text/plain' };
    if (ro.body !== undefined) headers['content-type'] = ro.json ? 'application/json' : 'text/plain';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let status: number;
    let text: string;
    let retryAfter: string | null = null;
    try {
      const resp = await fetchImpl(o.api + path, { method: ro.body !== undefined ? 'POST' : 'GET', headers, body: ro.body, signal: ctl.signal });
      status = resp.status;
      retryAfter = resp.headers?.get?.('retry-after') ?? null;
      text = await readBody(resp, ctl, bodyLimits[ro.limit ?? 'small']);
    } catch (e) {
      const why = e instanceof ResponseTooLargeError ? e.message : e instanceof Error ? e.name : 'transport error';
      markDown(o, `transport: ${why}`);
      throw new ChainApiError('unavailable', `${o.label}: ${why}`, { origin: o.label });
    } finally {
      clearTimeout(timer);
    }
    if (status === 429) {
      const retry = parseRetryAfter(retryAfter, now()) ?? 5000;
      markDown(o, 'rate limited', Math.min(Math.max(retry, 250), 120_000));
      throw new ChainApiError('rate-limited', `${o.label}: 429`, { status, origin: o.label, body: text });
    }
    if (status >= 500) {
      markDown(o, `http ${status}`);
      throw new ChainApiError('unavailable', `${o.label}: http ${status}`, { status, origin: o.label, body: text });
    }
    if (status === 404) throw new ChainApiError('not-found', `${o.label}: ${text.slice(0, 120) || 'not found'}`, { status, origin: o.label, body: text });
    if (status >= 400) throw new ChainApiError('rejected', `${o.label}: ${text.slice(0, 300) || `http ${status}`}`, { status, origin: o.label, body: text });
    return { status, text };
  }

  async function getJson(o: Origin, path: string, limit: BodyClass = 'small'): Promise<unknown> {
    const { text } = await request(o, path, { limit });
    try {
      return JSON.parse(text);
    } catch {
      throw new ChainApiError('bad-response', `${o.label}: non-JSON body for ${path}`, { origin: o.label });
    }
  }

  async function getText(o: Origin, path: string, limit: BodyClass = 'small'): Promise<string> {
    return (await request(o, path, { limit })).text.trim();
  }

  function mapNetwork(o: Origin, raw: unknown): NetworkInfoReply {
    if (!isObject(raw) || typeof raw.network !== 'string' || typeof raw.chainid !== 'string' || !HEX64.test(raw.chainid.toLowerCase())) {
      throw new ChainApiError('bad-response', `${o.label}: /api/network malformed`, { origin: o.label });
    }
    return {
      network: raw.network,
      chainid: raw.chainid.toLowerCase(),
      prefix: typeof raw.prefix === 'string' ? raw.prefix : '',
      tip: toInt(raw.tip ?? 0, 'network.tip'),
    };
  }

  /** The health probe: the origin must answer `/api/network` for this network. */
  async function probeOne(o: Origin): Promise<void> {
    o.lastProbe = now();
    try {
      const info = mapNetwork(o, await getJson(o, '/network'));
      if (info.network !== network) {
        markDown(o, `serves ${info.network}, not ${network}`, reprobeMs * 10);
        return;
      }
      if (pinned && info.chainid !== pinned) {
        markDown(o, `serves chain id ${info.chainid}, not ${network}'s ${pinned}`, reprobeMs * 10);
        return;
      }
      o.chainid = info.chainid;
      o.tip = info.tip;
      o.reason = 'ok';
    } catch (e) {
      if (!isDown(o)) markDown(o, e instanceof Error ? e.message : 'probe failed');
    }
  }

  async function probeStale(): Promise<void> {
    const t = now();
    const stale = origins.filter((o) => !isDown(o) && t - o.lastProbe >= reprobeMs);
    if (stale.length) await Promise.all(stale.map(probeOne));
  }

  const statusOf = (o: Origin): OriginStatus => ({
    origin: o.label,
    down: isDown(o),
    reason: o.reason,
    chainid: o.chainid,
    tip: o.tip,
    lastProbe: o.lastProbe || undefined,
  });

  async function withFailover<T>(op: (o: Origin) => Promise<T>): Promise<T> {
    await probeStale();
    let candidates = origins.filter((o) => !isDown(o));
    if (!candidates.length) candidates = [...origins].filter((o) => !o.reason.startsWith('serves ')).sort((a, b) => a.downUntil - b.downUntil).slice(0, 1);
    const attempts: string[] = [];
    for (const o of candidates) {
      try {
        return await op(o);
      } catch (e) {
        if (e instanceof ChainApiError && e.isFailover) {
          attempts.push(e.message);
          continue;
        }
        if (e instanceof ChainApiError) e.attempts = [...attempts, e.message];
        throw e;
      }
    }
    const err = new ChainApiError('unavailable', attempts.length ? attempts.join('; ') : `no chain API origin for ${network} is reachable`);
    err.attempts = attempts;
    throw err;
  }

  const addrPath = (a: string) => `/address/${encodeURIComponent(a.trim())}`;
  const txidPath = (t: string) => {
    const id = t.trim().toLowerCase();
    if (!HEX64.test(id)) throw new ChainApiError('rejected', 'a txid is 64 hex characters');
    return `/tx/${id}`;
  };

  const client: ChainClient = {
    network,
    status: () => ({ origins: origins.map(statusOf) }),
    async probe() {
      await Promise.all(origins.map(probeOne));
      return origins.map(statusOf);
    },
    networkInfo: () =>
      withFailover(async (o) => {
        const info = mapNetwork(o, await getJson(o, '/network'));
        if (info.network !== network) {
          markDown(o, `serves ${info.network}, not ${network}`, reprobeMs * 10);
          throw new ChainApiError('wrong-network', `${o.label} serves ${info.network}, not ${network}`, { origin: o.label });
        }
        if (pinned && info.chainid !== pinned) {
          markDown(o, `serves chain id ${info.chainid}, not ${network}'s ${pinned}`, reprobeMs * 10);
          throw new ChainApiError('wrong-network', `${o.label} serves chain id ${info.chainid}, not ${network}'s ${pinned}`, { origin: o.label });
        }
        return info;
      }),
    async chainId() {
      await Promise.all(origins.filter((o) => !isDown(o)).map(probeOne));
      const ids = new Set(origins.filter((o) => !isDown(o) && o.chainid).map((o) => o.chainid!));
      if (ids.size > 1) throw new ChainApiError('bad-response', `the chain API origins report different chain ids for ${network}: check the configured URLs`);
      if (ids.size === 0) return (await client.networkInfo()).chainid;
      return [...ids][0]!;
    },
    tip: () =>
      withFailover(async (o) => {
        const h = await getText(o, '/blocks/tip/height');
        const hash = (await getText(o, '/blocks/tip/hash')).toLowerCase();
        if (!/^\d+$/.test(h) || !HEX64.test(hash)) throw new ChainApiError('bad-response', `${o.label}: bad tip`, { origin: o.label });
        return { height: Number(h), hash };
      }),
    address: (a) =>
      withFailover(async (o) => {
        const raw = await getJson(o, addrPath(a));
        if (!isObject(raw)) throw new ChainApiError('bad-response', `${o.label}: address reply not an object`, { origin: o.label });
        return { address: typeof raw.address === 'string' ? raw.address : a, chainStats: mapStats(raw.chain_stats, 'chain_stats'), mempoolStats: mapStats(raw.mempool_stats, 'mempool_stats') };
      }),
    utxos: (a) =>
      withFailover(async (o) => {
        const data = await getJson(o, `${addrPath(a)}/utxo`, 'list');
        if (!Array.isArray(data)) throw new ChainApiError('bad-response', `${o.label}: utxo list not an array`, { origin: o.label });
        return data.map(mapUtxo);
      }),
    history: (a, lastSeen) =>
      withFailover(async (o) => {
        const path = lastSeen ? `${addrPath(a)}/txs/chain/${lastSeen.toLowerCase()}` : `${addrPath(a)}/txs`;
        const data = await getJson(o, path, 'list');
        if (!Array.isArray(data)) throw new ChainApiError('bad-response', `${o.label}: history not an array`, { origin: o.label });
        return data.map(checkTx);
      }),
    tx: (t) => withFailover(async (o) => checkTx(await getJson(o, txidPath(t), 'tx'))),
    txHex: (t) =>
      withFailover(async (o) => {
        const h = (await getText(o, `${txidPath(t)}/hex`, 'tx')).toLowerCase();
        if (!/^([0-9a-f]{2})+$/.test(h)) throw new ChainApiError('bad-response', `${o.label}: tx hex malformed`, { origin: o.label });
        return h;
      }),
    txStatus: (t) => withFailover(async (o) => mapStatus(await getJson(o, `${txidPath(t)}/status`))),
    feeEstimates: () =>
      withFailover(async (o) => {
        const data = await getJson(o, '/fee-estimates');
        if (!isObject(data)) throw new ChainApiError('bad-response', `${o.label}: fee estimates not an object`, { origin: o.label });
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(data)) if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
        return out;
      }),
    broadcast: (rawHex) =>
      withFailover(async (o) => {
        const h = rawHex.trim().toLowerCase();
        if (!/^([0-9a-f]{2})+$/.test(h)) throw new ChainApiError('rejected', 'broadcast: the transaction is not hex');
        let text: string;
        try {
          ({ text } = await request(o, '/tx', { body: h }));
        } catch (e) {
          // Idempotent re-broadcast: the API answers 400 when the same transaction is already known.
          if (e instanceof ChainApiError && e.kind === 'rejected' && opts.txidOf && /already/i.test(e.body ?? '')) return opts.txidOf(h);
          throw e;
        }
        const txid = text.trim().toLowerCase();
        if (!HEX64.test(txid)) throw new ChainApiError('bad-response', `${o.label}: broadcast returned no txid`, { origin: o.label, body: text });
        if (opts.txidOf && opts.txidOf(h) !== txid) throw new ChainApiError('bad-response', `${o.label}: broadcast returned another txid than the transaction's`, { origin: o.label });
        return txid;
      }),
    walletAddresses: (addresses) =>
      withFailover(async (o) => {
        const { text } = await request(o, '/wallet/addresses', { body: JSON.stringify({ addresses }), json: true, limit: 'list' });
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new ChainApiError('bad-response', `${o.label}: non-JSON batch reply`, { origin: o.label });
        }
      }),
  };
  return client;
}
