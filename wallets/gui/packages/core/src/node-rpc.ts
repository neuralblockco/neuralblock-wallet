/**
 * JSON-RPC client of `nb-node` (the node rules): HTTP POST of `{ "id", "method", "params" }` to the
 * node's loopback RPC port, with cookie authentication (HTTP Basic `__cookie__:<secret>`, the line of
 * `<datadir>/.cookie` written by `nb-node --rpc-cookie`). Answers are `{ result, error, id }`.
 */
export class RpcError extends Error {
  override readonly name = 'RpcError';
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export interface NodeRpcOptions {
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** The cookie line (`__cookie__:<hex>`), or a function reading it (it changes at every node start). */
  cookie?: string | (() => string | Promise<string>);
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type RpcCall = <T = unknown>(method: string, params?: unknown[], timeoutMs?: number) => Promise<T>;

function basic(line: string): string {
  return `Basic ${btoa(line.trim())}`;
}

export function createNodeRpc(o: NodeRpcOptions): RpcCall {
  const f = o.fetch ?? globalThis.fetch;
  let id = 0;
  return async <T>(method: string, params: unknown[] = [], timeoutMs = o.timeoutMs ?? 15_000): Promise<T> => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (o.cookie) headers['authorization'] = basic(typeof o.cookie === 'string' ? o.cookie : await o.cookie());
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let text: string;
    let status: number;
    try {
      const r = await f(o.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '1.0', id: ++id, method, params }), signal: ctl.signal });
      status = r.status;
      text = await r.text();
    } catch (e) {
      throw new RpcError(-1, `the node does not answer (${e instanceof Error ? e.message : String(e)})`);
    } finally {
      clearTimeout(timer);
    }
    if (status === 401 || status === 403) throw new RpcError(-401, 'the node refused the credentials (cookie)');
    let body: { result?: unknown; error?: { code?: number; message?: string } | null };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw new RpcError(-2, `the node answered HTTP ${status} without JSON`);
    }
    if (body.error) throw new RpcError(body.error.code ?? -1, body.error.message ?? 'error');
    return body.result as T;
  };
}

/** `getinfo`. */
export interface NodeInfo {
  version: string;
  network: string;
  blocks: number;
  bestblockhash: string;
  chainid: string;
  connections: number;
  warnings: string;
  [k: string]: unknown;
}

/** `getpeerinfo` entry. */
export interface PeerInfo {
  id: number;
  addr: string;
  inbound: boolean;
  version: number;
  subver: string;
  height: number;
  handshake: boolean;
  connected: number;
  kind: 'full' | 'ledger' | 'unknown';
}

/** `getblock <id> true` transaction. */
export interface RpcTx {
  txid: string;
  coinbase: boolean;
  size: number;
  inputs: Array<{ txid: string; index: number }>;
  outputs: Array<{ index: number; amount: number; locktype: number; lock: string }>;
}

/** `getblock <id> true`. */
export interface RpcBlock {
  hash: string;
  height: number | null;
  mainchain: boolean;
  parent: string;
  time: number;
  tx: RpcTx[];
}
