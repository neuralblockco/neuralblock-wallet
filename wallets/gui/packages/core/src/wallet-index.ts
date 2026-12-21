/**
 * The wallet's own index of the chain: the node's RPC gives unspent outputs per lock (`getutxos`)
 * but no history, so the GUI scans the embedded node's blocks (`getblockhash`, `getblock id true`)
 * from the wallet's birth height and keeps, for the wallet's locks:
 *
 * - every output it received and whether (and where) it was spent;
 * - every transaction that touched it, with the net effect;
 * - an undo record per recent block, so a reorganisation of up to `MAX_REORG` (12) blocks is
 *   rolled back block by block (the node refuses deeper ones; a deeper mismatch rescans);
 * - the mempool's transactions that pay or spend the wallet, recomputed at every sync.
 *
 * Plain data, saved by the caller as JSON (`toJSON` / `fromJSON`). The same design as the web
 * wallet's chain API indexer, in TypeScript and for one wallet's locks.
 */
import type { RpcBlock, RpcCall, RpcTx } from './node-rpc.js';

export const MAX_REORG = 12;
/** Undo records kept: one more than the deepest reorganisation the node accepts. */
const UNDO_KEEP = MAX_REORG + 1;

export interface IndexedOutput {
  txid: string;
  vout: number;
  amount: bigint;
  lock: string;
  lockType: number;
  coinbase: boolean;
  /** Block height; undefined for a mempool output (kept only in the mempool view). */
  height?: number;
  spentBy?: string;
  spentHeight?: number;
}

export interface IndexedTx {
  txid: string;
  /** Undefined while in the mempool. */
  height?: number;
  blockHash?: string;
  time?: number;
  coinbase: boolean;
  size: number;
  /** Received by the wallet's locks, sent from them, and the net (received − sent). */
  received: bigint;
  sent: bigint;
  net: bigint;
  /** Outputs to the wallet's locks: (vout, lock, amount); outputs elsewhere: (vout, lock, amount). */
  mine: Array<{ vout: number; lock: string; amount: bigint }>;
  others: Array<{ vout: number; lock: string; lockType: number; amount: bigint }>;
}

interface Undo {
  height: number;
  hash: string;
  added: string[];
  spent: string[];
  txids: string[];
}

export interface IndexState {
  version: 1;
  birthHeight: number;
  /** Last indexed height (birthHeight − 1 before the first block). */
  height: number;
  /** Hashes of the recent indexed heights. */
  hashes: Record<number, string>;
  outputs: Record<string, IndexedOutput>;
  txs: Record<string, IndexedTx>;
  undo: Undo[];
}

export interface MempoolView {
  /** Wallet outputs paid by mempool transactions (unconfirmed coins). */
  outputs: IndexedOutput[];
  /** Confirmed wallet outputs a mempool transaction spends. */
  spending: Record<string, string>;
  txs: IndexedTx[];
}

const oid = (txid: string, vout: number) => `${txid}:${vout}`;

export function newIndex(birthHeight: number): IndexState {
  return { version: 1, birthHeight, height: birthHeight - 1, hashes: {}, outputs: {}, txs: {}, undo: [] };
}

export class IndexError extends Error {
  override readonly name = 'IndexError';
}

/** What one transaction does to the wallet's locks, against the outputs known so far. */
function effect(tx: RpcTx, locks: Set<string>, known: (id: string) => IndexedOutput | undefined): { tx: IndexedTx; spends: IndexedOutput[] } | null {
  const spends = tx.inputs.map((i) => known(oid(i.txid, i.index))).filter((o): o is IndexedOutput => o !== undefined);
  const mine = tx.outputs.filter((o) => locks.has(o.lock)).map((o) => ({ vout: o.index, lock: o.lock, amount: BigInt(o.amount) }));
  if (spends.length === 0 && mine.length === 0) return null;
  const others = tx.outputs.filter((o) => !locks.has(o.lock)).map((o) => ({ vout: o.index, lock: o.lock, lockType: o.locktype, amount: BigInt(o.amount) }));
  const received = mine.reduce((a, o) => a + o.amount, 0n);
  const sent = spends.reduce((a, o) => a + o.amount, 0n);
  return { tx: { txid: tx.txid, coinbase: tx.coinbase, size: tx.size, received, sent, net: received - sent, mine, others }, spends };
}

/** Applies one block of the best chain at `height` to the index. */
export function applyBlock(s: IndexState, block: RpcBlock, height: number, locks: Set<string>): void {
  const u: Undo = { height, hash: block.hash, added: [], spent: [], txids: [] };
  for (const tx of block.tx) {
    const e = effect(tx, locks, (id) => s.outputs[id]);
    if (!e) continue;
    for (const o of e.spends) {
      const id = oid(o.txid, o.vout);
      const out = s.outputs[id]!;
      out.spentBy = tx.txid;
      out.spentHeight = height;
      u.spent.push(id);
    }
    for (const m of e.tx.mine) {
      const id = oid(tx.txid, m.vout);
      const raw = tx.outputs.find((o) => o.index === m.vout)!;
      s.outputs[id] = { txid: tx.txid, vout: m.vout, amount: m.amount, lock: m.lock, lockType: raw.locktype, coinbase: tx.coinbase, height };
      u.added.push(id);
    }
    s.txs[tx.txid] = { ...e.tx, height, blockHash: block.hash, time: block.time };
    u.txids.push(tx.txid);
  }
  s.height = height;
  s.hashes[height] = block.hash;
  for (const h of Object.keys(s.hashes).map(Number)) if (h < height - 2 * UNDO_KEEP) delete s.hashes[h];
  s.undo.push(u);
  if (s.undo.length > UNDO_KEEP) s.undo.splice(0, s.undo.length - UNDO_KEEP);
}

/** Rolls back the last indexed block; false when no undo record is left (the caller rescans). */
export function rollbackBlock(s: IndexState): boolean {
  const u = s.undo.pop();
  if (!u || u.height !== s.height) return false;
  for (const id of u.added) delete s.outputs[id];
  for (const id of u.spent) {
    const o = s.outputs[id];
    if (o) {
      delete o.spentBy;
      delete o.spentHeight;
    }
  }
  for (const t of u.txids) delete s.txs[t];
  delete s.hashes[u.height];
  s.height = u.height - 1;
  return true;
}

export interface SyncResult {
  /** Blocks applied and rolled back by this call. */
  applied: number;
  rolledBack: number;
  /** True when the index reached the node's tip. */
  atTip: boolean;
  tip: number;
  /** The index was reset and scanned again from birth (a reorganisation deeper than the undo records). */
  rescanned: boolean;
}

/**
 * Brings the index to the node's best chain: rolls back blocks that left it, then applies up to
 * `maxBlocks` new blocks. Call again until `atTip`.
 */
export async function syncIndex(rpc: RpcCall, s: IndexState, locks: Set<string>, opts: { maxBlocks?: number } = {}): Promise<SyncResult> {
  const max = opts.maxBlocks ?? 500;
  const tip = await rpc<number>('getblockcount');
  let rolledBack = 0;
  let rescanned = false;
  // Unwind while our last block is no longer the best chain's block at its height.
  while (s.height >= s.birthHeight) {
    const known = s.hashes[s.height];
    const best = s.height <= tip ? await rpc<string>('getblockhash', [s.height]).catch(() => undefined) : undefined;
    if (known !== undefined && best === known) break;
    if (!rollbackBlock(s)) {
      const fresh = newIndex(s.birthHeight);
      Object.assign(s, fresh);
      rescanned = true;
      break;
    }
    rolledBack++;
  }
  let applied = 0;
  while (s.height < tip && applied < max) {
    const h = s.height + 1;
    const hash = await rpc<string>('getblockhash', [h]);
    const block = await rpc<RpcBlock>('getblock', [hash, true]);
    const prev = s.hashes[h - 1];
    if (prev !== undefined && block.parent !== prev) {
      // The chain moved under us between calls: unwind one block and continue from there.
      if (!rollbackBlock(s)) throw new IndexError('the chain changed deeper than the undo records; rescan');
      rolledBack++;
      continue;
    }
    applyBlock(s, block, h, locks);
    applied++;
  }
  return { applied, rolledBack, atTip: s.height >= tip, tip, rescanned };
}

/** The wallet's view of the mempool: unconfirmed payments to it and spends of its outputs. */
export async function mempoolView(rpc: RpcCall, s: IndexState, locks: Set<string>, cache: Map<string, RpcTx> = new Map()): Promise<MempoolView> {
  const ids = await rpc<string[]>('getrawmempool');
  for (const k of [...cache.keys()]) if (!ids.includes(k)) cache.delete(k);
  const view: MempoolView = { outputs: [], spending: {}, txs: [] };
  const pending = new Map<string, IndexedOutput>();
  for (const id of ids) {
    let tx = cache.get(id);
    if (!tx) {
      try {
        tx = await rpc<RpcTx>('gettransaction', [id]);
      } catch {
        continue; // left the mempool meanwhile
      }
      cache.set(id, tx);
    }
    const e = effect(tx, locks, (k) => s.outputs[k] ?? pending.get(k));
    if (!e) continue;
    for (const o of e.spends) view.spending[oid(o.txid, o.vout)] = tx.txid;
    for (const m of e.tx.mine) {
      const raw = tx.outputs.find((o) => o.index === m.vout)!;
      const out: IndexedOutput = { txid: tx.txid, vout: m.vout, amount: m.amount, lock: m.lock, lockType: raw.locktype, coinbase: false };
      pending.set(oid(tx.txid, m.vout), out);
    }
    view.txs.push(e.tx);
  }
  view.outputs = [...pending.values()].filter((o) => !view.spending[oid(o.txid, o.vout)]);
  return view;
}

/** Unspent wallet outputs (confirmed ones not spent in a block or in the mempool, then mempool ones). */
export function unspent(s: IndexState, mempool?: MempoolView): IndexedOutput[] {
  const confirmed = Object.values(s.outputs).filter((o) => !o.spentBy && !mempool?.spending[oid(o.txid, o.vout)]);
  return [...confirmed, ...(mempool?.outputs ?? [])];
}

/** Transactions, newest first (mempool first). */
export function history(s: IndexState, mempool?: MempoolView): IndexedTx[] {
  const confirmed = Object.values(s.txs).sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || a.txid.localeCompare(b.txid));
  return [...(mempool?.txs ?? []), ...confirmed];
}

/** JSON with bigints as decimal strings. */
export function indexToJSON(s: IndexState): string {
  return JSON.stringify(s, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v));
}

export function indexFromJSON(text: string): IndexState {
  const s = JSON.parse(text, (_k, v: unknown) => (typeof v === 'string' && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v)) as IndexState;
  if (s.version !== 1 || typeof s.height !== 'number') throw new IndexError('not a wallet index');
  return s;
}
