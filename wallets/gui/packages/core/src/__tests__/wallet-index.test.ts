import { describe, expect, it } from 'vitest';
import type { RpcBlock, RpcCall, RpcTx } from '../node-rpc.js';
import { history, indexFromJSON, indexToJSON, mempoolView, newIndex, syncIndex, unspent } from '../wallet-index.js';

const MINE = 'aa'.repeat(32);
const OTHER = 'bb'.repeat(32);
const hx = (n: number, salt = 0) => (n * 7919 + salt).toString(16).padStart(64, '0');

/** An in-memory chain behind a fake RPC: blocks by height, a mempool, and reorganisations. */
class FakeChain {
  blocks: RpcBlock[] = [];
  mempool: RpcTx[] = [];
  constructor(n: number) {
    for (let h = 0; h < n; h++) this.push([]);
  }
  push(txs: RpcTx[], salt = 0): RpcBlock {
    const h = this.blocks.length;
    const b: RpcBlock = { hash: hx(h + 1, salt), height: h, mainchain: true, parent: h ? this.blocks[h - 1]!.hash : '00'.repeat(32), time: 1000 + h, tx: [coinbase(h, salt), ...txs] };
    this.blocks.push(b);
    return b;
  }
  /** Replaces the blocks from `height` on with empty ones (a different branch). */
  reorg(height: number, newLength: number): void {
    this.blocks.length = height;
    while (this.blocks.length < newLength) this.push([], 99);
  }
  rpc: RpcCall = async <T>(method: string, params: unknown[] = []): Promise<T> => {
    const r = (v: unknown) => v as T;
    if (method === 'getblockcount') return r(this.blocks.length - 1);
    if (method === 'getblockhash') {
      const b = this.blocks[params[0] as number];
      if (!b) throw new Error('block height out of range');
      return r(b.hash);
    }
    if (method === 'getblock') return r(this.blocks.find((b) => b.hash === params[0]));
    if (method === 'getrawmempool') return r(this.mempool.map((t) => t.txid));
    if (method === 'gettransaction') return r(this.mempool.find((t) => t.txid === params[0]));
    throw new Error(`unexpected ${method}`);
  };
}

function coinbase(h: number, salt: number): RpcTx {
  return { txid: hx(10_000 + h, salt), coinbase: true, size: 100, inputs: [], outputs: [{ index: 0, amount: 1, locktype: 3, lock: OTHER }] };
}

function pay(id: number, lock: string, amount: number, spends: Array<[string, number]> = []): RpcTx {
  return {
    txid: hx(50_000 + id),
    coinbase: false,
    size: 5_400,
    inputs: spends.map(([txid, index]) => ({ txid, index })),
    outputs: [
      { index: 0, amount, locktype: 3, lock },
      { index: 1, amount: 99, locktype: 3, lock: OTHER },
    ],
  };
}

describe('wallet index', () => {
  const locks = new Set([MINE]);

  it('finds payments and spends from the birth height, in pages', async () => {
    const c = new FakeChain(5);
    const rx = pay(1, MINE, 5_000_000);
    c.push([rx]); // height 5
    c.push([pay(2, OTHER, 1_000_000, [[rx.txid, 0]])]); // height 6: spent
    c.push([pay(3, MINE, 700_000)]); // height 7
    const s = newIndex(3);
    let r = await syncIndex(c.rpc, s, locks, { maxBlocks: 2 });
    expect(r).toMatchObject({ applied: 2, atTip: false });
    r = await syncIndex(c.rpc, s, locks);
    expect(r).toMatchObject({ atTip: true, tip: 7 });
    expect(unspent(s).map((o) => o.amount)).toEqual([700_000n]);
    const h = history(s);
    expect(h.map((t) => [t.height, t.net])).toEqual([
      [7, 700_000n],
      [6, -5_000_000n],
      [5, 5_000_000n],
    ]);
    expect(s.outputs[`${rx.txid}:0`]).toMatchObject({ spentBy: hx(50_002), spentHeight: 6 });
  });

  it('rolls back a reorganisation and follows the new branch', async () => {
    const c = new FakeChain(3);
    const a = pay(1, MINE, 1_000_000);
    c.push([a]); // 3
    c.push([pay(2, MINE, 2_000_000)]); // 4
    const s = newIndex(0);
    await syncIndex(c.rpc, s, locks);
    expect(unspent(s)).toHaveLength(2);
    // Blocks 4 and up are replaced; block 5 of the new branch pays again.
    c.reorg(4, 5);
    c.push([pay(9, MINE, 3_000_000)]);
    const r = await syncIndex(c.rpc, s, locks);
    expect(r.rolledBack).toBe(1);
    expect(r.rescanned).toBe(false);
    expect(unspent(s).map((o) => o.amount).sort()).toEqual([1_000_000n, 3_000_000n]);
    expect(Object.keys(s.txs)).not.toContain(hx(50_002));
  });

  it('rescans from birth when the chain changed deeper than its undo records', async () => {
    const c = new FakeChain(2);
    c.push([pay(1, MINE, 1_000_000)]); // 2
    for (let i = 0; i < 20; i++) c.push([]);
    const s = newIndex(0);
    await syncIndex(c.rpc, s, locks);
    c.reorg(3, 30);
    const r = await syncIndex(c.rpc, s, locks);
    expect(r.rescanned).toBe(true);
    await syncIndex(c.rpc, s, locks);
    expect(unspent(s).map((o) => o.amount)).toEqual([1_000_000n]);
  });

  it('shows the mempool: unconfirmed payments and spends', async () => {
    const c = new FakeChain(2);
    const a = pay(1, MINE, 1_000_000);
    c.push([a]);
    const s = newIndex(0);
    await syncIndex(c.rpc, s, locks);
    c.mempool = [pay(2, OTHER, 500_000, [[a.txid, 0]]), pay(3, MINE, 42_000)];
    const m = await mempoolView(c.rpc, s, locks);
    expect(m.spending[`${a.txid}:0`]).toBe(hx(50_002));
    expect(unspent(s, m).map((o) => [o.amount, o.height])).toEqual([[42_000n, undefined]]);
    expect(history(s, m)[0]!.height).toBeUndefined();
  });

  it('survives a JSON round trip', async () => {
    const c = new FakeChain(2);
    c.push([pay(1, MINE, 1_000_000)]);
    const s = newIndex(0);
    await syncIndex(c.rpc, s, locks);
    const back = indexFromJSON(indexToJSON(s));
    expect(back).toEqual(s);
    expect(unspent(back)[0]!.amount).toBe(1_000_000n);
  });
});
