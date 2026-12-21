/**
 * Reading a transaction's fields back out of its bytes, for display and checks: the core's
 * `decodeTx`, which is the chain's own decoder (`nb_decode_tx`) and refuses non-canonical bytes.
 * This module adds only the wallet's rules on top: version 1, and no witnesses in an unsigned spend.
 * Nothing here parses, encodes, hashes or signs.
 */
import type { Core, DecodedTx } from '@neuralblock/core';

export type { DecodedTx };
export type DecodedInput = DecodedTx['inputs'][number];

export class TxDecodeError extends Error {
  override readonly name = 'TxDecodeError';
}

/** The fields of `tx` from the chain's decoder; refuses anything but a version-1 transaction with inputs and outputs. */
export function decodeTx(core: Core, tx: Uint8Array): DecodedTx {
  let d: DecodedTx;
  try {
    d = core.decodeTx(tx);
  } catch (e) {
    throw new TxDecodeError(`not a transaction in the chain's encoding: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (d.version !== 1) throw new TxDecodeError(`transaction version ${d.version}; wallets build version 1`);
  if (d.inputs.length === 0 || d.outputs.length === 0) throw new TxDecodeError('a transaction needs inputs and outputs');
  return d;
}

/** `decodeTx`, refusing a transaction that carries any witness (an unsigned spend). */
export function decodeUnsignedTx(core: Core, tx: Uint8Array): DecodedTx {
  const d = decodeTx(core, tx);
  if (d.inputs.some((i) => i.witness.length > 0)) throw new TxDecodeError('an unsigned spend carries no witnesses');
  return d;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
