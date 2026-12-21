/**
 * NEU wallet rules, as the node and the `nb-wallet` CLI apply them (the node repository, node/crates/nb-tx/src/tx.rs,
 * node/crates/nb-wallet/src/wallet.rs, payment.rs, multisig.rs). Sizes are computed here only to
 * refuse a proposal before anyone signs it; the transaction bytes themselves always come from
 * `@neuralblock/core`.
 */
import { MLDSA65_PK_BYTES, MLDSA65_SIG_BYTES, MULTISIG_MAX_KEYS, MULTISIG_MAX_SIGS } from '@neuralblock/core';

export { MLDSA65_PK_BYTES, MLDSA65_SIG_BYTES, MULTISIG_MAX_KEYS, MULTISIG_MAX_SIGS };

/** Base units per NEU. */
export const COIN = 100_000_000n;
/** The wallet's flat fee (0.0001 NEU, covers 10,000 bytes); a larger transaction pays its size. */
export const FEE = 10_000n;
/** Smallest amount the network relays per output (the pool's `MIN_OUTPUT`). */
export const MIN_OUTPUT = 16_023n;
/** Change below this goes to the fee instead of a dust output (wallet policy). */
export const DUST = 20_000n;
/** The relay floor: base units of fee per byte of the signed transaction. */
export const MIN_FEE_PER_BYTE = 1n;
/** Serialised size limit of a transaction, witnesses included. */
export const MAX_TX_BYTES = 100_000;
export const MAX_INPUTS = 255;
export const MAX_OUTPUTS = 255;
/** Blocks before a coinbase output may be spent (every network). */
export const COINBASE_MATURITY = 200;
/** Bytes of an input without its witness: previous txid (32), index (4), witness length (1 when empty). */
export const INPUT_BYTES_UNSIGNED = 37;
/** Bytes of an output: amount (8), lock type (1), lock data (32). */
export const OUTPUT_BYTES = 41;

/** Depth of the key tree of a multisig of `n` keys: the smallest `d` with `2^d >= n`. */
export function multisigDepth(n: number): number {
  let d = 0;
  while (1 << d < n) d++;
  return d;
}

/** Bytes of one input's witness once `m` of the `n` signers signed: `2 + m (1 + 1,952 + 3,309 + 32 depth)`. */
export function witnessBytes(m: number, n: number): number {
  return 2 + m * (1 + MLDSA65_PK_BYTES + MLDSA65_SIG_BYTES + 32 * multisigDepth(n));
}

/** Length of the shortest varint encoding of `v` (the chain's `write_varint`). */
export function varintBytes(v: number): number {
  if (v < 0xfd) return 1;
  if (v <= 0xffff) return 3;
  if (v <= 0xffff_ffff) return 5;
  return 9;
}

/** Bytes of an unsigned version-1 transaction with `inputs` inputs and `outputs` outputs. */
export function unsignedTxBytes(inputs: number, outputs: number): number {
  return 1 + varintBytes(inputs) + inputs * INPUT_BYTES_UNSIGNED + varintBytes(outputs) + outputs * OUTPUT_BYTES;
}

/**
 * Bytes of the signed transaction: the unsigned bytes plus, per input, the witness and the growth
 * of its length prefix from 1 to `varintBytes(witness)` bytes (the CLI adds `witness + 2`, the
 * same for every witness of 253 to 65,535 bytes, which every multisig witness is).
 */
export function signedTxBytes(unsignedBytes: number, inputs: number, m: number, n: number): number {
  const w = witnessBytes(m, n);
  return unsignedBytes + inputs * (w + varintBytes(w) - 1);
}

/** Most inputs a spend of an m-of-n treasury can carry with `outputs` outputs inside `MAX_TX_BYTES`. */
export function maxInputs(m: number, n: number, outputs: number): number {
  let k = 0;
  while (k < MAX_INPUTS && signedTxBytes(unsignedTxBytes(k + 1, outputs), k + 1, m, n) <= MAX_TX_BYTES) k++;
  return k;
}

/** Whether an output of `height` (coinbase or not) can be spent in the block after `tipHeight`. */
export function isMature(o: { coinbase: boolean; height: number }, tipHeight: number): boolean {
  return !o.coinbase || tipHeight + 1 >= o.height + COINBASE_MATURITY;
}

/** Parses a NEU amount ("12.5", ".5", "1.") into base units: digits, at most 8 decimals (the CLI's `parse_amount`). */
export function parseAmount(text: string): bigint {
  const t = text.trim();
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || t === '' || t === '.') throw new Error('an amount is digits with at most 8 decimals');
  const whole = m[1] ?? '';
  const frac = m[2] ?? '';
  if (frac.length > 8) throw new Error('an amount has at most 8 decimals');
  const v = BigInt(whole === '' ? '0' : whole) * COIN + BigInt((frac + '00000000').slice(0, 8));
  if (v > 0xffff_ffff_ffff_ffffn) throw new Error('the amount is too large');
  return v;
}

/** Base units as NEU without trailing zeros ("1", "0.5", "1.00000001"), as the CLI prints them. */
export function formatAmount(units: bigint): string {
  const neg = units < 0n;
  const a = neg ? -units : units;
  const whole = a / COIN;
  const frac = (a % COIN).toString().padStart(8, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}
