/**
 * Payments from a single-key (type 3) wallet, with coin control: the same rules as `nb-wallet pay`
 * (largest coins first unless the user picks them, change folded into the fee below `DUST`,
 * recipients at least `MIN_OUTPUT`, fee max(`FEE`, size × rate), `MAX_TX_BYTES`), each input
 * signed by `@neuralblock/core` with the key of the coin's lock.
 */
import { LOCK_MLDSA65, MLDSA65_PK_BYTES, MLDSA65_SIG_BYTES, fromHex, toHex, type Core, type Lock, type Output } from '@neuralblock/core';
import type { Network } from './network.js';
import { DUST, FEE, MAX_INPUTS, MAX_OUTPUTS, MAX_TX_BYTES, MIN_FEE_PER_BYTE, MIN_OUTPUT, isMature, unsignedTxBytes, varintBytes } from './rules.js';

/** Witness of a type-3 input: public key and signature. */
export const SINGLE_WITNESS_BYTES = MLDSA65_PK_BYTES + MLDSA65_SIG_BYTES;

/** A coin of the wallet (a type-3 output it holds the key of). */
export interface Coin {
  txid: string;
  vout: number;
  amount: bigint;
  /** Lock data of the coin's type-3 lock, hex. */
  lock: string;
  confirmed: boolean;
  height?: number;
  coinbase: boolean;
}

export const coinId = (c: { txid: string; vout: number }) => `${c.txid}:${c.vout}`;

export class SpendError extends Error {
  override readonly name = 'SpendError';
}

/** Coins that can be spent in the next block: confirmed, and coinbase outputs after 200 blocks. */
export function spendableCoins(coins: Coin[], tipHeight: number): Coin[] {
  return coins.filter((c) => c.confirmed && c.height !== undefined && isMature({ coinbase: c.coinbase, height: c.height }, tipHeight));
}

/** Bytes of a signed type-3 spend with these counts. */
export function singleSpendBytes(inputs: number, outputs: number): number {
  return unsignedTxBytes(inputs, outputs) + inputs * (SINGLE_WITNESS_BYTES + varintBytes(SINGLE_WITNESS_BYTES) - 1);
}

export interface SpendPlan {
  /** The unsigned transaction. */
  tx: Uint8Array;
  inputs: Coin[];
  outputs: Output[];
  fee: bigint;
  change: bigint;
  /** Bytes once signed. */
  size: number;
}

export interface SpendOptions {
  network: Network;
  /** Coins of the wallet (all of them; unspendable ones are filtered). */
  coins: Coin[];
  tipHeight: number;
  recipients: Array<{ address: string; amount: bigint }>;
  /** Where change goes (one of the wallet's own type-3 locks). */
  change: Lock;
  /** Base units per byte, at least 1 (1 gives the CLI's fee). */
  feePerByte?: bigint;
  /**
   * Coin control: the outpoints (`txid:vout`) to spend, all of them and only them. Without it, the
   * largest spendable coins are taken first, as `nb-wallet` does.
   */
  selected?: string[];
}

function byLargest(a: Coin, b: Coin): number {
  if (a.amount !== b.amount) return a.amount > b.amount ? -1 : 1;
  const ta = fromHex(a.txid);
  const tb = fromHex(b.txid);
  for (let i = 0; i < 32; i++) if (ta[i] !== tb[i]) return ta[i]! - tb[i]!;
  return a.vout - b.vout;
}

/** Plans a payment; the transaction is built by the core and still unsigned. */
export function planSpend(core: Core, o: SpendOptions): SpendPlan {
  const rate = o.feePerByte ?? MIN_FEE_PER_BYTE;
  if (rate < MIN_FEE_PER_BYTE) throw new SpendError('the fee rate is at least 1 base unit per byte');
  if (o.recipients.length === 0 || o.recipients.length >= MAX_OUTPUTS) throw new SpendError(`a payment has 1 to ${MAX_OUTPUTS - 1} recipients`);
  if (o.change.lockType !== LOCK_MLDSA65) throw new SpendError('change goes to one of the wallet\'s own single-key addresses');
  const outs: Output[] = o.recipients.map((r) => {
    if (r.amount < MIN_OUTPUT) throw new SpendError(`${r.amount} base units is below ${MIN_OUTPUT}, the smallest output the network relays`);
    const lock = core.lockOfAddress(o.network, r.address);
    return { amount: r.amount, ...lock };
  });
  const target = outs.reduce((a, x) => a + x.amount, 0n);
  if (target > 0xffff_ffff_ffff_ffffn) throw new SpendError('the total is too large');
  const usable = spendableCoins(o.coins, o.tipHeight);
  let pool: Coin[];
  if (o.selected) {
    const ids = new Set(o.selected);
    pool = usable.filter((c) => ids.has(coinId(c)));
    const missing = o.selected.filter((id) => !pool.some((c) => coinId(c) === id));
    if (missing.length) throw new SpendError(`not spendable now: ${missing.join(', ')}`);
    if (pool.length === 0) throw new SpendError('select at least one coin');
  } else pool = [...usable].sort(byLargest);

  let fee = FEE;
  for (let round = 0; round < 8; round++) {
    // Coin control spends exactly the selection; otherwise the largest coins until the amount is reached.
    const chosen: Coin[] = [];
    let total = 0n;
    for (const c of pool) {
      if (!o.selected && total >= target + fee) break;
      chosen.push(c);
      total += c.amount;
    }
    if (total < target + fee) throw new SpendError(`available ${total} base units, needed ${target + fee} (amount and fee)`);
    if (chosen.length > MAX_INPUTS) throw new SpendError(`more than ${MAX_INPUTS} inputs`);
    let change = total - target - fee;
    let actualFee = fee;
    if (change < DUST) {
      actualFee += change;
      change = 0n;
    }
    const outputs = [...outs];
    if (change > 0n) outputs.push({ amount: change, ...o.change });
    const size = singleSpendBytes(chosen.length, outputs.length);
    if (size > MAX_TX_BYTES) throw new SpendError(`the payment needs ${chosen.length} inputs: ${size} bytes, over the ${MAX_TX_BYTES}-byte limit of a transaction; pay less or consolidate`);
    const wanted = BigInt(size) * rate;
    if (actualFee >= wanted) {
      const tx = core.buildTx(
        chosen.map((c) => ({ txid: fromHex(c.txid), index: c.vout })),
        outputs,
      );
      return { tx, inputs: chosen, outputs, fee: actualFee, change, size };
    }
    fee = wanted;
  }
  throw new SpendError('the fee did not settle');
}

/** Signs every input with the key of its coin's lock (`seedOf(lock hex)`), then checks each witness as the chain does. */
export function signSpend(core: Core, plan: SpendPlan, chainId: Uint8Array, seedOf: (lockHex: string) => Uint8Array): Uint8Array {
  let tx = plan.tx;
  plan.inputs.forEach((c, i) => {
    const spent: Output = { amount: c.amount, lockType: LOCK_MLDSA65, lockData: fromHex(c.lock) };
    const seed = seedOf(c.lock);
    if (toHex(core.keyFromSeed(seed).lockData) !== c.lock) throw new SpendError(`no key for input ${i}`);
    tx = core.signSingle(tx, chainId, i, spent, seed);
  });
  plan.inputs.forEach((c, i) => core.checkWitness(tx, chainId, i, { amount: c.amount, lockType: LOCK_MLDSA65, lockData: fromHex(c.lock) }));
  return tx;
}
