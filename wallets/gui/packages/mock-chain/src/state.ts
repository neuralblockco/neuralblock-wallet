/**
 * In-memory chain state behind the mock of the NEU chain API. Every transaction it accepts is
 * read with the chain's own decoder (`@neuralblock/core` `decodeTx`) and
 * every witness is checked with the chain's own `checkWitness`, so a test that broadcasts through
 * the mock exercises the same acceptance rules a node applies to a wallet's spend: inputs exist
 * and are unspent, coinbase outputs are mature, witnesses verify against the spent output and the
 * chain id, outputs reach `MIN_OUTPUT`, the fee pays at least one base unit per byte and the
 * transaction fits `MAX_TX_BYTES`. It is a test double, not a node.
 */
import { toHex, type Core, type Network } from '@neuralblock/core';
import { COINBASE_MATURITY, MAX_TX_BYTES, MIN_OUTPUT, decodeTx, sha256Hex, type DecodedTx } from '@neuralblock/gui-core';

export class MockChainError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'MockChainError';
  }
}

export interface MockOutput {
  txid: string;
  vout: number;
  amount: bigint;
  lockType: number;
  lockData: Uint8Array;
  address: string;
  coinbase: boolean;
  /** Height of the block that holds it; undefined while in the mempool. */
  height?: number;
  spentBy?: string;
}

export interface MockTx {
  txid: string;
  hex: string;
  decoded: DecodedTx;
  coinbase: boolean;
  height?: number;
  /** Inputs' spent outputs (empty for a funding transaction). */
  prevouts: MockOutput[];
  fee: bigint;
}

export interface MockChainOptions {
  core: Core;
  network: Network;
  /** The chain id the witnesses must commit to (hex, 32 bytes). */
  chainId: string;
  /** Height of the tip at start. */
  height?: number;
}

export class MockChainState {
  readonly core: Core;
  readonly network: Network;
  readonly chainId: string;
  private readonly chainIdBytes: Uint8Array;
  height: number;
  readonly blockHashes: string[] = [];
  readonly txs = new Map<string, MockTx>();
  readonly outputs = new Map<string, MockOutput>();
  private fundCounter = 0;
  /** Test hooks: the next N requests answer this HTTP status. */
  forced: { status: number; count: number; body?: string; headers?: Record<string, string> } | null = null;

  constructor(o: MockChainOptions) {
    this.core = o.core;
    this.network = o.network;
    this.chainId = o.chainId.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(this.chainId)) throw new Error('the chain id is 64 hex characters');
    this.chainIdBytes = Uint8Array.from(this.chainId.match(/../g)!.map((h) => parseInt(h, 16)));
    this.height = o.height ?? 0;
    for (let h = 0; h <= this.height; h++) this.blockHashes.push(this.hashOf(h));
  }

  private hashOf(height: number): string {
    return sha256Hex(`nb-mock-block ${this.chainId} ${height} ${this.txs.size}`);
  }

  get tipHash(): string {
    return this.blockHashes[this.height]!;
  }

  /** Mines `n` blocks; the first one confirms the whole mempool. */
  mine(n = 1): number {
    for (let i = 0; i < n; i++) {
      this.height++;
      this.blockHashes.push(this.hashOf(this.height));
      for (const tx of this.txs.values()) {
        if (tx.height !== undefined) continue;
        tx.height = this.height;
        tx.decoded.outputs.forEach((_, vout) => {
          const o = this.outputs.get(`${tx.txid}:${vout}`);
          if (o) o.height = this.height;
        });
      }
    }
    return this.height;
  }

  /**
   * Pays `amount` to `address` in a new block (a funding transaction with a made-up input; as a
   * coinbase when `coinbase`). Returns the outpoint.
   */
  fund(address: string, amount: bigint, opts: { coinbase?: boolean; confirm?: boolean } = {}): { txid: string; vout: number } {
    const lock = this.core.lockOfAddress(this.network, address);
    const fake = new Uint8Array(32);
    new DataView(fake.buffer).setUint32(0, ++this.fundCounter, true);
    fake[31] = 0xfe;
    const bytes = this.core.buildTx([{ txid: fake, index: 0xffff_ffff }], [{ amount, ...lock }]);
    const txid = toHex(this.core.txid(bytes));
    const decoded = decodeTx(this.core, bytes);
    this.txs.set(txid, { txid, hex: toHex(bytes), decoded, coinbase: opts.coinbase === true, prevouts: [], fee: 0n });
    this.outputs.set(`${txid}:0`, { txid, vout: 0, amount, ...lock, address: this.core.address(this.network, lock), coinbase: opts.coinbase === true });
    if (opts.confirm !== false) this.mine();
    return { txid, vout: 0 };
  }

  /** Validates and accepts a raw transaction into the mempool; returns its txid. */
  submit(rawHex: string): string {
    const hex = rawHex.trim().toLowerCase();
    if (!/^([0-9a-f]{2})+$/.test(hex)) throw new MockChainError(400, 'the body is not a hex transaction');
    const bytes = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
    if (bytes.length > MAX_TX_BYTES) throw new MockChainError(400, `transaction of ${bytes.length} bytes is over ${MAX_TX_BYTES}`);
    let decoded: DecodedTx;
    try {
      decoded = decodeTx(this.core, bytes);
    } catch (e) {
      throw new MockChainError(400, `malformed transaction: ${e instanceof Error ? e.message : String(e)}`);
    }
    const txid = toHex(this.core.txid(bytes));
    if (this.txs.has(txid)) throw new MockChainError(400, 'transaction already in the mempool or chain');
    const prevouts: MockOutput[] = [];
    const seen = new Set<string>();
    decoded.inputs.forEach((input, i) => {
      const key = `${toHex(input.txid)}:${input.index}`;
      if (seen.has(key)) throw new MockChainError(400, `input ${i} spends an outpoint twice`);
      seen.add(key);
      const prev = this.outputs.get(key);
      if (!prev) throw new MockChainError(400, `input ${i}: missing input ${key}`);
      if (prev.spentBy) throw new MockChainError(400, `input ${i}: ${key} is already spent by ${prev.spentBy}`);
      if (prev.coinbase && (prev.height === undefined || this.height + 1 < prev.height + COINBASE_MATURITY)) {
        throw new MockChainError(400, `input ${i}: immature coinbase output`);
      }
      try {
        this.core.checkWitness(bytes, this.chainIdBytes, i, prev);
      } catch (e) {
        throw new MockChainError(400, `input ${i}: bad witness: ${e instanceof Error ? e.message : String(e)}`);
      }
      prevouts.push(prev);
    });
    decoded.outputs.forEach((o, i) => {
      if (o.amount < MIN_OUTPUT) throw new MockChainError(400, `output ${i} is below the relay minimum ${MIN_OUTPUT}`);
    });
    const inSum = prevouts.reduce((a, p) => a + p.amount, 0n);
    const outSum = decoded.outputs.reduce((a, o) => a + o.amount, 0n);
    if (outSum > inSum) throw new MockChainError(400, 'outputs exceed inputs');
    const fee = inSum - outSum;
    if (fee < BigInt(bytes.length)) throw new MockChainError(400, `fee ${fee} below 1 base unit per byte (${bytes.length} bytes)`);
    for (const p of prevouts) p.spentBy = txid;
    this.txs.set(txid, { txid, hex, decoded, coinbase: false, prevouts, fee });
    decoded.outputs.forEach((o, vout) => {
      this.outputs.set(`${txid}:${vout}`, { txid, vout, amount: o.amount, lockType: o.lockType, lockData: o.lockData, address: this.core.address(this.network, o), coinbase: false });
    });
    return txid;
  }

  utxosOf(address: string): MockOutput[] {
    return [...this.outputs.values()].filter((o) => o.address === address && !o.spentBy);
  }

  txsOf(address: string): MockTx[] {
    return [...this.txs.values()]
      .filter((t) => t.prevouts.some((p) => p.address === address) || t.decoded.outputs.some((o) => this.core.address(this.network, o) === address))
      .reverse();
  }
}
