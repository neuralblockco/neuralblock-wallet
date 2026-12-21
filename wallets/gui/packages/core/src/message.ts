/**
 * Signed messages with ML-DSA-65 (proposed for the shared spec; document it in the guide).
 *
 * Message hash (32 bytes, domain-separated from every chain hash):
 *
 *   m = SHA-256( "NeuralBlock signed message v1" || 0x00 || LE32(len(prefix)) || prefix || LE32(len(msg)) || msg )
 *
 * where `prefix` is the address's network prefix (`neu`, `tneu` or `rneu`, ASCII) and `msg` is the
 * message as UTF-8 bytes. The tag string, the zero byte and the length prefixes make the input
 * unambiguous, and no chain hash (BLAKE3, tagged `sighash`, `txid`, …) has this shape, so a
 * signed message can never be a transaction signature.
 *
 * Signature: pure ML-DSA-65 (FIPS 204, empty context, hedged) over `m` by the key of a type-3
 * (`…1q…`) address, made by `@neuralblock/core` `sign`. Because an address holds only a hash of the
 * key, the signature carries the key:
 *
 *   signature text = base64( public key (1,952) || signature (3,309) )      (7,016 characters)
 *
 * Verification: decode, check that the public key's type-3 lock data is the address's lock data
 * (`lockOfKey` vs `lockOfAddress`), then `verify(public key, m, signature)`.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { LOCK_MLDSA65, MLDSA65_PK_BYTES, MLDSA65_SIG_BYTES, NETWORKS, type Core, type Network } from '@neuralblock/core';
import { equalBytes } from './txcodec.js';

export const MESSAGE_TAG = 'NeuralBlock signed message v1';

function le32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

/** The 32-byte hash a message signature covers on `network`. */
export function messageHash(network: Network, message: string): Uint8Array {
  const enc = new TextEncoder();
  const tag = enc.encode(MESSAGE_TAG);
  const prefix = enc.encode(NETWORKS[network].prefix);
  const msg = enc.encode(message);
  const parts = [tag, Uint8Array.of(0), le32(prefix.length), prefix, le32(msg.length), msg];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return sha256(all);
}

function toBase64(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

function fromBase64(t: string): Uint8Array {
  const s = atob(t.replace(/\s+/g, ''));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** Signs `message` with the key of `seed`, for its type-3 address on `network`; returns the signature text. */
export function signMessage(core: Core, network: Network, seed: Uint8Array, message: string): { address: string; signature: string } {
  const { publicKey, lockData } = core.keyFromSeed(seed);
  const sig = core.sign(seed, messageHash(network, message));
  const blob = new Uint8Array(MLDSA65_PK_BYTES + MLDSA65_SIG_BYTES);
  blob.set(publicKey);
  blob.set(sig, MLDSA65_PK_BYTES);
  return { address: core.address(network, { lockType: LOCK_MLDSA65, lockData }), signature: toBase64(blob) };
}

/** Whether `signature` (the text `signMessage` returns) is the address's key's signature of `message`. */
export function verifyMessage(core: Core, network: Network, address: string, message: string, signature: string): boolean {
  let blob: Uint8Array;
  try {
    blob = fromBase64(signature);
  } catch {
    return false;
  }
  if (blob.length !== MLDSA65_PK_BYTES + MLDSA65_SIG_BYTES) return false;
  let lock;
  try {
    lock = core.lockOfAddress(network, address);
  } catch {
    return false;
  }
  if (lock.lockType !== LOCK_MLDSA65) return false;
  const pk = blob.slice(0, MLDSA65_PK_BYTES);
  if (!equalBytes(core.lockOfKey(pk), lock.lockData)) return false;
  return core.verify(pk, messageHash(network, message), blob.slice(MLDSA65_PK_BYTES));
}
