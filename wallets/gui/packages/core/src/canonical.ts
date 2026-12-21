// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Canonical JSON (RFC 8785 style subset): object keys sorted, no whitespace, bigint serialised as
 * a decimal string, bytes as hex, undefined properties dropped. Used for the vault header (AES-GCM
 * associated data) and the local stores; never for anything the chain sees.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from '@neuralblock/core';

export function canonicalJson(value: unknown): string {
  return stringify(value);
}

function stringify(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v === 'bigint') return JSON.stringify(v.toString(10));
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('canonicalJson: non-finite number');
    return JSON.stringify(v);
  }
  if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'undefined') throw new Error('canonicalJson: undefined at top level');
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stringify(x))).join(',')}]`;
  if (v instanceof Uint8Array) return JSON.stringify(toHex(v));
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stringify(obj[k])}`).join(',')}}`;
  }
  throw new Error(`canonicalJson: unsupported type ${typeof v}`);
}

/** sha256 of a string (UTF-8) or bytes. */
export function sha256Bytes(data: string | Uint8Array): Uint8Array {
  return sha256(typeof data === 'string' ? new TextEncoder().encode(data) : data);
}

/** sha256 of a string (UTF-8) or bytes, hex. */
export function sha256Hex(data: string | Uint8Array): string {
  return toHex(sha256Bytes(data));
}

/** sha256 of the canonical JSON of `value`, hex. */
export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
