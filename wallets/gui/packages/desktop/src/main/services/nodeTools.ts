/**
 * The node window: chain and network information, peers, mempool, an activity graph, the RPC
 * console, and the chain's model (`getmodel`, `getmodelstats`, `askmodel`).
 *
 * The console itself is in console.ts (Bitcoin-Qt's: every method, nested calls, the wallet's commands).
 */
import type { RpcCall } from '@neuralblock/gui-core';

export { ConsoleError, completions, consoleAllowed, parseConsoleLine } from './console';
import { ConsoleError, ConsoleNeedsUnlock, evaluate, parseCommand, type ConsoleContext } from './console';

/** Runs one console line (no wallet commands): the result, or throws. */
export async function runConsole(rpc: RpcCall, line: string, restricted = false): Promise<unknown> {
  return evaluate(parseCommand(line), { rpc: () => rpc, restricted });
}

/** What the console shows for any answer: never throws (Bitcoin-Qt's console prints errors as `error code` lines). */
export interface ConsoleAnswer {
  text: string;
  error: boolean;
  /** `unlock`: the open wallet is locked; the console asks for its password, then runs the line again. */
  action?: 'unlock';
}

/** A result as console text: JSON, indented; `null` for a null or missing result. */
export function consoleText(r: unknown): string {
  if (r === undefined || r === null) return 'null';
  if (typeof r === 'string') return r;
  try {
    return JSON.stringify(r, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2) ?? String(r);
  } catch {
    return String(r);
  }
}

/** Runs a console line and turns every outcome (no node, a stopped node, an RPC error, any result) into text. */
export async function consoleAnswer(rpc: () => RpcCall, line: string, restricted: boolean, wallet?: ConsoleContext['wallet']): Promise<ConsoleAnswer> {
  const ctx: ConsoleContext = {
    rpc: () => {
      try {
        return rpc();
      } catch {
        throw new ConsoleError('node not running: start it under Node, or connect to your node under Options');
      }
    },
    restricted,
    ...(wallet ? { wallet } : {}),
  };
  try {
    return { text: consoleText(await evaluate(parseCommand(line), ctx)), error: false };
  } catch (e) {
    if (e instanceof ConsoleNeedsUnlock) return { text: e.message, error: true, action: 'unlock' };
    const code = (e as { code?: unknown })?.code;
    const message = e instanceof Error ? e.message : String(e);
    return { text: typeof code === 'number' ? `error code: ${code}\nerror message:\n${message}` : message, error: true };
  }
}

export interface ActivitySample {
  t: number;
  height: number;
  connections: number;
  mempool: number;
}

/** A rolling series of samples for the node window's graph (the node exposes no byte counters). */
export class Activity {
  private samples: ActivitySample[] = [];
  constructor(private readonly max = 360) {}
  async sample(rpc: RpcCall, now = Date.now()): Promise<ActivitySample> {
    const info = await rpc<{ blocks: number; connections: number }>('getinfo');
    const mempool = await rpc<string[]>('getrawmempool').catch(() => []);
    const s = { t: now, height: info.blocks, connections: info.connections, mempool: mempool.length };
    this.samples.push(s);
    if (this.samples.length > this.max) this.samples.splice(0, this.samples.length - this.max);
    return s;
  }
  list(): ActivitySample[] {
    return [...this.samples];
  }
}

// --- network traffic (getnettotals) ------------------------------------------------------------

export interface NetTotals {
  total_bytes_recv: number;
  total_bytes_sent: number;
  time_ms: number;
}

export interface TrafficPoint {
  /** Sample time (ms, the node's clock). */
  t: number;
  /** Bytes per second received and sent since the previous sample. */
  inBps: number;
  outBps: number;
}

export interface TrafficView {
  points: TrafficPoint[];
  totalRecv: number;
  totalSent: number;
}

/**
 * Rates between consecutive `getnettotals` samples, in bytes per second. A counter that went down
 * (the node restarted) starts a new series: that interval is skipped.
 */
export function trafficRates(samples: NetTotals[]): TrafficPoint[] {
  const out: TrafficPoint[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    const dt = (b.time_ms - a.time_ms) / 1000;
    const dIn = b.total_bytes_recv - a.total_bytes_recv;
    const dOut = b.total_bytes_sent - a.total_bytes_sent;
    if (dt <= 0 || dIn < 0 || dOut < 0) continue;
    out.push({ t: b.time_ms, inBps: dIn / dt, outBps: dOut / dt });
  }
  return out;
}

/** `getnettotals` sampled every 2 s by the main process, 10 minutes kept (Bitcoin-Qt's traffic tab). */
export class Traffic {
  private samples: NetTotals[] = [];
  constructor(private readonly keepMs = 10 * 60_000) {}
  add(s: NetTotals): void {
    this.samples.push(s);
    const from = s.time_ms - this.keepMs - 2_000;
    while (this.samples.length > 2 && this.samples[0]!.time_ms < from) this.samples.shift();
  }
  async sample(rpc: RpcCall): Promise<void> {
    this.add(await rpc<NetTotals>('getnettotals'));
  }
  view(): TrafficView {
    const last = this.samples.at(-1);
    return { points: trafficRates(this.samples), totalRecv: last?.total_bytes_recv ?? 0, totalSent: last?.total_bytes_sent ?? 0 };
  }
  clear(): void {
    this.samples = [];
  }
}

// --- peers: ban, unban, disconnect ------------------------------------------------------------------

/** The IP of a peer address (`1.2.3.4:17350`, `[::1]:17350`), for `setban`. */
export function peerIp(addr: string): string {
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(addr.trim());
  if (v6) return v6[1]!;
  const v4 = /^([^:]+):\d+$/.exec(addr.trim());
  return v4 ? v4[1]! : addr.trim();
}

export const BAN_DURATIONS: Record<'hour' | 'day' | 'week' | 'year', number> = { hour: 3_600, day: 86_400, week: 604_800, year: 31_536_000 };

/** Whether an RPC error says the node has no such method (an nb-node before the network tools). */
export function isMissingMethod(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code;
  return code === -32601 || /method not found|unknown method/i.test(e instanceof Error ? e.message : String(e));
}

export const NO_NET_TOOLS = 'This node has no network tools (ban list, traffic counters, disconnect): it is an nb-node from before them. Update nb-node to use them.';

export async function banPeer(rpc: RpcCall, addr: string, seconds: number): Promise<void> {
  await rpc('setban', [peerIp(addr), 'add', seconds, false]);
}

export async function unban(rpc: RpcCall, subnet: string): Promise<void> {
  await rpc('setban', [subnet, 'remove']);
}

export async function clearBanned(rpc: RpcCall): Promise<void> {
  await rpc('clearbanned');
}

export async function disconnectPeer(rpc: RpcCall, peer: { addr?: string; id?: number }): Promise<void> {
  await rpc('disconnectnode', peer.addr ? [peer.addr] : ['', peer.id]);
}
