/**
 * Building a payment proposal from the treasury's outputs: the CLI's `select` and `Pending::pay`
 * (the node repository, node/crates/nb-wallet/src/wallet.rs, multisig.rs), so the same coins, amounts and fee come out
 * of either tool. The transaction itself is built by `@neuralblock/core`.
 */
import { fromHex, type Core, type Lock, type Output } from '@neuralblock/core';
import { descriptorLock, type Descriptor } from './descriptor.js';
import type { Network } from './network.js';
import type { Pending } from './pending.js';
import { DUST, FEE, MAX_INPUTS, MAX_OUTPUTS, MAX_TX_BYTES, MIN_FEE_PER_BYTE, MIN_OUTPUT, isMature, signedTxBytes, witnessBytes } from './rules.js';

/** An output of the treasury as the chain API lists it. */
export interface TreasuryUtxo {
  /** Hex as the chain API serves it (the chain's own byte order). */
  txid: string;
  vout: number;
  amount: bigint;
  confirmed: boolean;
  height?: number;
  coinbase: boolean;
}

export interface Selection {
  inputs: TreasuryUtxo[];
  target: bigint;
  fee: bigint;
  change: bigint;
}

export class ProposalError extends Error {
  override readonly name = 'ProposalError';
}

function compareOutpoints(a: TreasuryUtxo, b: TreasuryUtxo): number {
  const ta = fromHex(a.txid);
  const tb = fromHex(b.txid);
  for (let i = 0; i < 32; i++) if (ta[i] !== tb[i]) return ta[i]! - tb[i]!;
  return a.vout - b.vout;
}

/**
 * The CLI's `select`: largest outputs first (equal amounts in outpoint order) until their sum
 * reaches `target + fee`; the remainder is the change, or goes to the fee when below `DUST`.
 */
export function select(utxos: TreasuryUtxo[], target: bigint, fee: bigint): Selection {
  if (target === 0n) throw new ProposalError('the payment amount is zero');
  const needed = target + fee;
  const sorted = [...utxos].sort((a, b) => (a.amount === b.amount ? compareOutpoints(a, b) : a.amount > b.amount ? -1 : 1));
  const chosen: TreasuryUtxo[] = [];
  let total = 0n;
  for (const u of sorted) {
    chosen.push(u);
    total += u.amount;
    if (total >= needed) {
      let change = total - needed;
      let actualFee = fee;
      if (change < DUST) {
        actualFee += change;
        change = 0n;
      }
      if (chosen.length > MAX_INPUTS) throw new ProposalError(`the payment needs more than ${MAX_INPUTS} inputs`);
      return { inputs: chosen, target, fee: actualFee, change };
    }
  }
  throw new ProposalError(`available ${total} below needed ${needed} base units`);
}

export interface Payment {
  /** A `neu1q…`/`neu1p…` address (the network's prefix), or a lock. */
  to: string | Lock;
  amount: bigint;
}

export interface ProposeOptions {
  descriptor: Descriptor;
  network: Network;
  chainId: Uint8Array;
  utxos: TreasuryUtxo[];
  payments: Payment[];
  /** The chain tip; coinbase outputs younger than the maturity and unconfirmed outputs are not spent. */
  tipHeight: number;
  /** Base units per byte, at least 1. The fee is `max(FEE, size × feePerByte)`; 1 gives the CLI's fee. */
  feePerByte?: bigint;
}

/** The outputs the treasury can spend now: its own lock (checked by the caller), confirmed, mature. */
export function spendable(utxos: TreasuryUtxo[], tipHeight: number): TreasuryUtxo[] {
  return utxos.filter((u) => u.confirmed && u.height !== undefined && isMature({ coinbase: u.coinbase, height: u.height }, tipHeight));
}

/**
 * Builds the unsigned proposal that pays `payments` from the treasury, change back to the
 * treasury: the CLI's `Pending::pay`, with its fee loop (8 rounds) and its refusal of a spend
 * whose signed size would pass `MAX_TX_BYTES`.
 */
export function buildProposal(core: Core, o: ProposeOptions): Pending {
  const rate = o.feePerByte ?? MIN_FEE_PER_BYTE;
  if (rate < MIN_FEE_PER_BYTE) throw new ProposalError('the fee rate is at least 1 base unit per byte');
  if (o.payments.length === 0 || o.payments.length >= MAX_OUTPUTS) throw new ProposalError(`a proposal pays 1 to ${MAX_OUTPUTS - 1} recipients`);
  const recipients: Output[] = o.payments.map((p) => {
    const lock = typeof p.to === 'string' ? core.lockOfAddress(o.network, p.to) : p.to;
    if (p.amount < MIN_OUTPUT) {
      throw new ProposalError(`an amount of ${p.amount} base units is below ${MIN_OUTPUT}, the smallest output the network relays`);
    }
    return { amount: p.amount, lockType: lock.lockType, lockData: lock.lockData };
  });
  const target = recipients.reduce((a, r) => a + r.amount, 0n);
  if (target > 0xffff_ffff_ffff_ffffn) throw new ProposalError('the total is too large');
  const lock = descriptorLock(core, o.descriptor);
  const mine = spendable(o.utxos, o.tipHeight);
  const m = o.descriptor.m;
  const n = o.descriptor.keys.length;
  let fee = FEE;
  for (let round = 0; round < 8; round++) {
    const sel = select(mine, target, fee);
    const outputs: Output[] = [...recipients];
    if (sel.change > 0n) outputs.push({ amount: sel.change, lockType: lock.lockType, lockData: lock.lockData });
    const tx = core.buildTx(
      sel.inputs.map((u) => ({ txid: fromHex(u.txid), index: u.vout })),
      outputs,
    );
    const size = signedTxBytes(tx.length, sel.inputs.length, m, n);
    if (size > MAX_TX_BYTES) {
      throw new ProposalError(
        `the spend needs ${sel.inputs.length} inputs of ${witnessBytes(m, n)} bytes each, more than one transaction holds (${size} of ${MAX_TX_BYTES} bytes); pay a smaller amount, or consolidate first`,
      );
    }
    const wanted = BigInt(size) * rate;
    if (sel.fee >= wanted) {
      return {
        descriptor: { m, keys: o.descriptor.keys },
        chainId: o.chainId,
        tx,
        spent: sel.inputs.map((u) => ({ amount: u.amount, lockType: lock.lockType, lockData: lock.lockData })),
        signatures: new Map(),
      };
    }
    fee = wanted;
  }
  throw new ProposalError('the fee of the spend did not settle');
}

/** Sum of the outputs that are spendable now, and of the rest (unconfirmed or immature). */
export function balances(utxos: TreasuryUtxo[], tipHeight: number): { spendable: bigint; pending: bigint } {
  const ok = new Set(spendable(utxos, tipHeight).map((u) => `${u.txid}:${u.vout}`));
  let s = 0n;
  let p = 0n;
  for (const u of utxos) {
    if (ok.has(`${u.txid}:${u.vout}`)) s += u.amount;
    else p += u.amount;
  }
  return { spendable: s, pending: p };
}

