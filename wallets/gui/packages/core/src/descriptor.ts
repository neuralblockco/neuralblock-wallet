/**
 * The multisig descriptor file of `nb-wallet multisig-create` (the node repository, node/crates/nb-wallet/src/multisig.rs):
 * the threshold and the signers' ML-DSA-65 public keys in order. It is the treasury's public
 * configuration: the desktop wallet reads and writes exactly this text, so CLI and desktop signers
 * share one treasury.
 *
 * ```text
 * nb-multisig 1
 * network testnet          (desktop extension, optional; the CLI ignores it)
 * name Foundation reserve  (desktop extension, optional; the CLI ignores it)
 * member 0 Alice           (desktop extension, optional; the CLI ignores it)
 * m 2
 * key <1,952-byte public key in hex>
 * key ...
 * ```
 *
 * Parsing follows the CLI: lines trimmed, blank lines and `#` comments skipped, the first line must
 * be `nb-multisig 1`, unknown lines are ignored. The CLI's parser ignores every line other than `m`
 * and `key`, which is why the desktop's extra lines keep the file readable by `nb-wallet`.
 * The lock and the address are computed by `@neuralblock/core` (`multisigLock`, `address`).
 */
import { LOCK_MLDSA65_MULTISIG, MLDSA65_PK_BYTES, MULTISIG_MAX_KEYS, MULTISIG_MAX_SIGS, fromHex, toHex, type Core, type Lock } from '@neuralblock/core';
import { isNetwork, type Network } from './network.js';

export const DESCRIPTOR_HEADER = 'nb-multisig 1';

export interface Descriptor {
  m: number;
  /** The signers' public keys; the order is part of the lock. */
  keys: Uint8Array[];
  /** Desktop extension: the network the treasury lives on. */
  network?: Network;
  /** Desktop extension: a name for people. */
  name?: string;
  /** Desktop extension: a label per key index, for people. */
  members?: Record<number, string>;
}

export class DescriptorError extends Error {
  override readonly name = 'DescriptorError';
}

/** The meaningful lines of a CLI text file: trimmed, without blank lines and `#` comments. */
export function contentLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
}

/** `split_once(' ')`. */
function splitOnce(line: string): [string, string] | undefined {
  const i = line.indexOf(' ');
  return i < 0 ? undefined : [line.slice(0, i), line.slice(i + 1)];
}

function parseU8(v: string, what: string): number {
  if (!/^\+?\d{1,3}$/.test(v) || Number(v) > 255) throw new DescriptorError(`bad ${what}`);
  return Number(v);
}

/** The `m`/`key` lines (and the desktop's extension lines) among `lines`, as the CLI's `from_lines`. */
export function descriptorFromLines(lines: string[]): Descriptor {
  let m: number | undefined;
  const keys: Uint8Array[] = [];
  const d: Descriptor = { m: 0, keys };
  for (const line of lines) {
    const kv = splitOnce(line);
    if (!kv) continue;
    const [k, v] = kv;
    if (k === 'm') m = parseU8(v, 'm');
    else if (k === 'key') {
      let key: Uint8Array;
      try {
        key = fromHex(v);
      } catch {
        throw new DescriptorError('a key is not hex');
      }
      if (key.length !== MLDSA65_PK_BYTES) throw new DescriptorError(`expected ${MLDSA65_PK_BYTES} bytes`);
      keys.push(key);
    } else if (k === 'network') {
      if (!isNetwork(v)) throw new DescriptorError(`unknown network ${v}`);
      d.network = v;
    } else if (k === 'name') d.name = v;
    else if (k === 'member') {
      const mv = splitOnce(v);
      if (mv && /^\d{1,3}$/.test(mv[0])) (d.members ??= {})[Number(mv[0])] = mv[1];
    }
  }
  if (m === undefined) throw new DescriptorError('the descriptor has no m');
  d.m = m;
  checkRanges(d);
  return d;
}

/** The CLI's `Descriptor::new` ranges: 1 <= m <= n <= 100, m <= 16, distinct keys. */
export function checkRanges(d: Descriptor): void {
  const n = d.keys.length;
  if (n === 0 || n > MULTISIG_MAX_KEYS || d.m < 1 || d.m > n || d.m > MULTISIG_MAX_SIGS) {
    throw new DescriptorError(
      `a multisig needs 1 <= m <= n <= ${MULTISIG_MAX_KEYS}, m <= ${MULTISIG_MAX_SIGS} and distinct keys (m ${d.m}, n ${n})`,
    );
  }
  const seen = new Set(d.keys.map(toHex));
  if (seen.size !== n) throw new DescriptorError('a key appears twice in the multisig');
}

export function parseDescriptor(text: string): Descriptor {
  const lines = contentLines(text);
  if (lines[0] !== DESCRIPTOR_HEADER) throw new DescriptorError('not a multisig descriptor (first line nb-multisig 1)');
  return descriptorFromLines(lines.slice(1));
}

/** The `m` and `key` lines, exactly as the CLI writes them (`Descriptor::lines`). */
export function descriptorLines(d: Descriptor): string {
  return `m ${d.m}\n` + d.keys.map((k) => `key ${toHex(k)}\n`).join('');
}

/**
 * The descriptor file. With `cli: true`, byte for byte what `nb-wallet multisig-create` writes;
 * otherwise with the desktop's `network`, `name` and `member` lines after the header.
 */
export function serializeDescriptor(d: Descriptor, opts: { cli?: boolean } = {}): string {
  checkRanges(d);
  let text = `${DESCRIPTOR_HEADER}\n`;
  if (!opts.cli) {
    if (d.network) text += `network ${d.network}\n`;
    if (d.name) text += `name ${oneLine(d.name)}\n`;
    for (const [i, label] of Object.entries(d.members ?? {})) if (label) text += `member ${i} ${oneLine(label)}\n`;
  }
  return text + descriptorLines(d);
}

function oneLine(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').trim();
}

/** The type-4 lock of the descriptor (from the core). */
export function descriptorLock(core: Core, d: Descriptor): Lock {
  return { lockType: LOCK_MLDSA65_MULTISIG, lockData: core.multisigLock(d.m, d.keys) };
}

/** The treasury address on `network` (from the core). */
export function descriptorAddress(core: Core, d: Descriptor, network: Network): string {
  return core.address(network, descriptorLock(core, d));
}

/** Whether two descriptors are the same multisig: same m, same keys in the same order. */
export function sameMultisig(a: Descriptor, b: Descriptor): boolean {
  return a.m === b.m && a.keys.length === b.keys.length && a.keys.every((k, i) => toHex(k) === toHex(b.keys[i]!));
}

/** The index of `publicKey` among the descriptor's keys, or -1. */
export function keyIndex(d: Descriptor, publicKey: Uint8Array): number {
  const h = toHex(publicKey);
  return d.keys.findIndex((k) => toHex(k) === h);
}

/**
 * A key's fingerprint for reading aloud: the first 8 bytes of its type-3 lock data, in groups of
 * four hex digits. The full lock data is what `nb-wallet lock` prints for the CLI wallet's key.
 */
export function keyFingerprint(core: Core, publicKey: Uint8Array): string {
  return groupHex(toHex(core.lockOfKey(publicKey)).slice(0, 16));
}

/** Hex in groups of four for reading aloud. */
export function groupHex(h: string): string {
  return (h.match(/.{1,4}/g) ?? []).join(' ');
}

/** A short id for file names and lists: the first 8 bytes of the lock data, hex. */
export function treasuryId(core: Core, d: Descriptor): string {
  return toHex(descriptorLock(core, d).lockData).slice(0, 16);
}

/**
 * Reads a public key file as `nb-wallet public-key` prints it (the hex alone, as
 * `multisig-create` reads it), tolerating surrounding white space.
 */
export function parsePublicKeyFile(text: string): Uint8Array {
  const t = text.trim();
  if (t.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(t)) throw new DescriptorError('not a hex public key');
  const key = fromHex(t);
  if (key.length !== MLDSA65_PK_BYTES) throw new DescriptorError('not a 1,952-byte ML-DSA-65 public key');
  return key;
}

/** A public key file as `nb-wallet public-key` prints it. */
export function publicKeyFileText(publicKey: Uint8Array): string {
  return `${toHex(publicKey)}\n`;
}
