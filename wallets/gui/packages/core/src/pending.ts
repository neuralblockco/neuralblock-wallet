/**
 * The pending-spend file of `nb-wallet multisig-pay` / `multisig-sign` / `multisig-send`
 * (the node repository, node/crates/nb-wallet/src/multisig.rs): an unsigned transaction, the outputs it spends, the chain
 * id, the descriptor and the signatures collected so far. In the desktop wallet this file IS a
 * proposal: it is created here or by the CLI, signed by each signer on their own machine (by
 * either tool), combined, finished once every input has m signatures, and broadcast.
 *
 * ```text
 * nb-multisig-pending 1
 * chain <chain id hex>
 * tx <unsigned transaction hex>
 * spent <amount> <lock type> <lock data hex>     (one per input, in input order)
 * sig <input> <key index> <signature hex>        (any number, in any order)
 * m 2
 * key ...                                         (the descriptor)
 * ```
 *
 * The safety checks are the CLI's: the chain id must be the network's, every input must spend an
 * output of the descriptor's type-4 lock, the signer sees inputs, outputs and fee before signing,
 * and signatures that do not verify are ignored (never counted, never used). Every hash,
 * signature, witness and the final check go through `@neuralblock/core`.
 */
import { LOCK_MLDSA65, LOCK_MLDSA65_MULTISIG, MLDSA65_SIG_BYTES, fromHex, toHex, type Core, type Output } from '@neuralblock/core';
import {
  contentLines,
  descriptorFromLines,
  descriptorLines,
  descriptorLock,
  keyIndex,
  sameMultisig,
  type Descriptor,
} from './descriptor.js';
import type { Network } from './network.js';
import { MAX_TX_BYTES, signedTxBytes } from './rules.js';
import { decodeUnsignedTx, equalBytes, type DecodedTx } from './txcodec.js';

export const PENDING_HEADER = 'nb-multisig-pending 1';

export interface Pending {
  descriptor: Descriptor;
  chainId: Uint8Array;
  /** The transaction without witnesses, as the chain encodes it. */
  tx: Uint8Array;
  /** The output each input spends, in input order. */
  spent: Output[];
  /** Signatures by `sigKey(input, keyIndex)`. */
  signatures: Map<string, Uint8Array>;
}

export class PendingError extends Error {
  override readonly name = 'PendingError';
}

export function sigKey(input: number, index: number): string {
  return `${input}:${index}`;
}

function unSigKey(k: string): [number, number] {
  const [a, b] = k.split(':');
  return [Number(a), Number(b)];
}

/** Signature entries sorted by (input, key index), as the CLI's BTreeMap iterates them. */
export function sortedSignatures(p: Pending): Array<{ input: number; index: number; signature: Uint8Array }> {
  return [...p.signatures.entries()]
    .map(([k, signature]) => {
      const [input, index] = unSigKey(k);
      return { input, index, signature };
    })
    .sort((a, b) => a.input - b.input || a.index - b.index);
}

function parseUint(v: string, max: bigint, what: string): bigint {
  if (!/^\+?\d+$/.test(v)) throw new PendingError(`bad ${what}`);
  const n = BigInt(v);
  if (n > max) throw new PendingError(`bad ${what}`);
  return n;
}

function hexBytes(v: string, len: number): Uint8Array {
  let b: Uint8Array;
  try {
    b = fromHex(v);
  } catch {
    throw new PendingError('not hex');
  }
  if (b.length !== len) throw new PendingError(`expected ${len} bytes`);
  return b;
}

/** Parses a pending file (the CLI's `Pending::parse`); the transaction is read by the chain's decoder through the core. */
export function parsePending(core: Core, text: string): Pending {
  const lines = contentLines(text);
  if (lines[0] !== PENDING_HEADER) throw new PendingError('not a pending multisig spend (first line nb-multisig-pending 1)');
  let chainId: Uint8Array | undefined;
  let tx: Uint8Array | undefined;
  const spent: Output[] = [];
  const signatures = new Map<string, Uint8Array>();
  for (const line of lines.slice(1)) {
    const parts = line.split(' ');
    if (parts[0] === 'chain' && parts.length === 2) chainId = hexBytes(parts[1]!, 32);
    else if (parts[0] === 'tx' && parts.length === 2) {
      try {
        tx = fromHex(parts[1]!);
      } catch {
        throw new PendingError('not hex');
      }
    } else if (parts[0] === 'spent' && parts.length === 4) {
      spent.push({
        amount: parseUint(parts[1]!, 0xffff_ffff_ffff_ffffn, 'amount'),
        lockType: Number(parseUint(parts[2]!, 255n, 'lock type')),
        lockData: hexBytes(parts[3]!, 32),
      });
    } else if (parts[0] === 'sig' && parts.length === 4) {
      const input = Number(parseUint(parts[1]!, 0xffff_ffffn, 'input'));
      const index = Number(parseUint(parts[2]!, 255n, 'index'));
      signatures.set(sigKey(input, index), hexBytes(parts[3]!, MLDSA65_SIG_BYTES));
    }
  }
  const descriptor = descriptorFromLines(lines.slice(1));
  if (!tx) throw new PendingError('no tx line');
  const decoded = decodeUnsignedTx(core, tx);
  if (spent.length !== decoded.inputs.length) throw new PendingError('one spent line per input is needed');
  if (!chainId) throw new PendingError('no chain line');
  return { descriptor, chainId, tx, spent, signatures };
}

/** The pending file, byte for byte as the CLI's `Pending::to_text` writes it. */
export function serializePending(p: Pending): string {
  let text = `${PENDING_HEADER}\nchain ${toHex(p.chainId)}\ntx ${toHex(p.tx)}\n`;
  for (const s of p.spent) text += `spent ${s.amount} ${s.lockType} ${toHex(s.lockData)}\n`;
  for (const s of sortedSignatures(p)) text += `sig ${s.input} ${s.index} ${toHex(s.signature)}\n`;
  return text + descriptorLines(p.descriptor);
}

export interface CheckOptions {
  /** The network's chain id (from the chain API, pinned in the treasury configuration). */
  chainId: Uint8Array;
  /** The treasury this device belongs to: the pending descriptor must be the same multisig. */
  treasury?: Descriptor;
}

/**
 * The CLI's `Pending::check`, plus the desktop's: the descriptor must be this treasury's, the
 * outputs must not exceed the inputs, every output must carry a lock type the chain accepts, and
 * the signed transaction must fit `MAX_TX_BYTES`. A file that fails could make a signer sign
 * something else, such as a coin of their own single key, whose signature an attacker would
 * complete.
 */
export function checkPending(core: Core, p: Pending, opts: CheckOptions): DecodedTx {
  if (!equalBytes(p.chainId, opts.chainId)) throw new PendingError('the pending spend is for another chain');
  if (opts.treasury && !sameMultisig(p.descriptor, opts.treasury)) throw new PendingError('the pending spend is for another multisig than this treasury');
  const decoded = decodeUnsignedTx(core, p.tx);
  if (p.spent.length !== decoded.inputs.length || decoded.inputs.length === 0) throw new PendingError('the pending spend needs one spent output per input');
  const lock = descriptorLock(core, p.descriptor);
  const bad = p.spent.findIndex((s) => s.lockType !== lock.lockType || !equalBytes(s.lockData, lock.lockData));
  if (bad >= 0) throw new PendingError(`input ${bad} does not spend an output of this multisig`);
  const badOut = decoded.outputs.findIndex((o) => o.lockType !== LOCK_MLDSA65 && o.lockType !== LOCK_MLDSA65_MULTISIG);
  if (badOut >= 0) throw new PendingError(`output ${badOut} has lock type ${decoded.outputs[badOut]!.lockType}, which the chain does not accept`);
  if (pendingFee(p, decoded) === undefined) throw new PendingError('the outputs are larger than the inputs');
  const size = signedTxBytes(p.tx.length, decoded.inputs.length, p.descriptor.m, p.descriptor.keys.length);
  if (size > MAX_TX_BYTES) throw new PendingError(`the signed spend would be ${size} bytes, over the ${MAX_TX_BYTES}-byte limit of a transaction`);
  return decoded;
}

/** Spent amounts minus outputs, or undefined when the outputs are larger (the CLI's `fee`). */
export function pendingFee(p: Pending, decoded: DecodedTx): bigint | undefined {
  const spent = p.spent.reduce((a, s) => a + s.amount, 0n);
  const out = decoded.outputs.reduce((a, o) => a + o.amount, 0n);
  return spent >= out ? spent - out : undefined;
}

export interface PendingSummary {
  multisig: { m: number; n: number; address: string };
  inputs: Array<{ txid: string; index: number; amount: bigint; address: string }>;
  outputs: Array<{ address: string; amount: bigint; change: boolean }>;
  fee: bigint;
  /** Bytes of the signed transaction and the fee per byte it pays. */
  signedBytes: number;
  feePerByte: bigint;
  txid: string;
  /** Valid signatures per input, and the smallest of them. */
  signedPerInput: number[];
  signed: number;
  /** Key indexes that signed every input with a valid signature. */
  signers: number[];
}

/** What a signer reads before signing (the CLI's `inputs`, `summary` and `fee`), after `checkPending`. */
export function summarizePending(core: Core, p: Pending, network: Network, opts: CheckOptions): PendingSummary {
  const decoded = checkPending(core, p, opts);
  const lock = descriptorLock(core, p.descriptor);
  const fee = pendingFee(p, decoded)!;
  const signedBytes = signedTxBytes(p.tx.length, decoded.inputs.length, p.descriptor.m, p.descriptor.keys.length);
  const perInput = p.spent.map((_, i) => validSignatures(core, p, i).map((s) => s.index));
  const signers = p.descriptor.keys.map((_, k) => k).filter((k) => perInput.every((list) => list.includes(k)));
  return {
    multisig: { m: p.descriptor.m, n: p.descriptor.keys.length, address: core.address(network, lock) },
    inputs: decoded.inputs.map((input, i) => ({
      txid: toHex(input.txid),
      index: input.index,
      amount: p.spent[i]!.amount,
      address: core.address(network, p.spent[i]!),
    })),
    outputs: decoded.outputs.map((o) => ({
      address: core.address(network, o),
      amount: o.amount,
      change: o.lockType === lock.lockType && equalBytes(o.lockData, lock.lockData),
    })),
    fee,
    signedBytes,
    feePerByte: fee / BigInt(signedBytes),
    txid: toHex(core.txid(p.tx)),
    signedPerInput: perInput.map((l) => l.length),
    signed: Math.min(...perInput.map((l) => l.length)),
    signers,
  };
}

/** The signature message of `input` (the chain's sighash, from the core). */
export function inputMessage(core: Core, p: Pending, input: number): Uint8Array {
  return core.sighash(p.tx, p.chainId, input, p.spent[input]!);
}

/**
 * Adds this signer's signature on every input (the CLI's `sign` for one key), after
 * `checkPending`. Returns how many were added; 0 when the key is not in the multisig or the
 * signer had signed already.
 */
export function signPending(core: Core, p: Pending, seed: Uint8Array, opts: CheckOptions): number {
  checkPending(core, p, opts);
  const { publicKey } = core.keyFromSeed(seed);
  const index = keyIndex(p.descriptor, publicKey);
  if (index < 0) return 0;
  let added = 0;
  for (let input = 0; input < p.spent.length; input++) {
    const k = sigKey(input, index);
    const existing = p.signatures.get(k);
    const message = inputMessage(core, p, input);
    if (existing && core.verify(publicKey, message, existing)) continue;
    // A missing signature, or one that does not verify (a damaged file), is replaced.
    p.signatures.set(k, core.sign(seed, message));
    added++;
  }
  return added;
}

/**
 * The signatures of `input` that verify, in key order: a key index below n and a valid ML-DSA-65
 * signature of the input's message by that key. Others (from a damaged or tampered file) are
 * ignored, so they cannot take the place of valid ones.
 */
export function validSignatures(core: Core, p: Pending, input: number): Array<{ index: number; signature: Uint8Array }> {
  if (input >= p.spent.length) return [];
  const message = inputMessage(core, p, input);
  return sortedSignatures(p)
    .filter((s) => s.input === input)
    .filter((s) => {
      const key = p.descriptor.keys[s.index];
      return key !== undefined && core.verify(key, message, s.signature);
    })
    .map(({ index, signature }) => ({ index, signature }));
}

/** The number of valid signatures of the input that has the fewest (the CLI's `signed`). */
export function signedCount(core: Core, p: Pending): number {
  if (p.spent.length === 0) return 0;
  return Math.min(...p.spent.map((_, i) => validSignatures(core, p, i).length));
}

/**
 * The signed transaction (the CLI's `finish`): on every input the first m valid signatures in key
 * order, the witness built by the core, then checked with the chain's own witness check.
 */
export function finishPending(core: Core, p: Pending): Uint8Array {
  const decoded = decodeUnsignedTx(core, p.tx);
  if (p.spent.length !== decoded.inputs.length) throw new PendingError('the pending spend needs one spent output per input');
  const n = p.descriptor.keys.length;
  for (const s of sortedSignatures(p)) {
    if (s.index >= n || s.input >= p.spent.length) {
      throw new PendingError(`a signature names key ${s.index} of input ${s.input}; the multisig has ${n} keys and ${p.spent.length} inputs`);
    }
  }
  const m = p.descriptor.m;
  let tx = p.tx;
  for (let input = 0; input < p.spent.length; input++) {
    const sigs = validSignatures(core, p, input).slice(0, m);
    if (sigs.length < m) throw new PendingError(`input ${input} has ${sigs.length} of ${m} signatures`);
    const witness = core.multisigWitness(m, p.descriptor.keys, inputMessage(core, p, input), sigs);
    tx = core.setWitness(tx, input, witness);
  }
  for (let input = 0; input < p.spent.length; input++) core.checkWitness(tx, p.chainId, input, p.spent[input]!);
  if (tx.length > MAX_TX_BYTES) throw new PendingError(`the signed spend is ${tx.length} bytes, over the ${MAX_TX_BYTES}-byte limit`);
  return tx;
}

/**
 * Combines two copies of the same proposal signed by different signers: same chain, transaction,
 * spent outputs and multisig, signatures united. Where both carry a signature for the same
 * (input, key), a valid one is kept over an invalid one.
 */
export function mergePending(core: Core, a: Pending, b: Pending): Pending {
  if (!equalBytes(a.chainId, b.chainId) || !equalBytes(a.tx, b.tx) || !sameMultisig(a.descriptor, b.descriptor)) {
    throw new PendingError('these files are not the same proposal');
  }
  if (a.spent.length !== b.spent.length || a.spent.some((s, i) => s.amount !== b.spent[i]!.amount || s.lockType !== b.spent[i]!.lockType || !equalBytes(s.lockData, b.spent[i]!.lockData))) {
    throw new PendingError('these files are not the same proposal (spent outputs differ)');
  }
  const out: Pending = { ...a, signatures: new Map(a.signatures) };
  for (const [k, sig] of b.signatures) {
    const mine = out.signatures.get(k);
    if (!mine) {
      out.signatures.set(k, sig);
      continue;
    }
    if (equalBytes(mine, sig)) continue;
    const [input, index] = unSigKey(k);
    const key = a.descriptor.keys[index];
    if (!key || input >= a.spent.length) continue;
    const message = inputMessage(core, a, input);
    if (!core.verify(key, message, mine) && core.verify(key, message, sig)) out.signatures.set(k, sig);
  }
  return out;
}

/** A stable id of a proposal: the txid of its unsigned transaction (signatures do not change it). */
export function proposalId(core: Core, p: Pending): string {
  return toHex(core.txid(p.tx));
}
