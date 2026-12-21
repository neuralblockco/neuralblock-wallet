// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The treasury creation ceremony, by file exchange:
 *
 * 1. Every member creates a signer vault on their own device and exports their public key file
 *    (the hex of the ML-DSA-65 public key, exactly what `nb-wallet public-key` prints, so a CLI
 *    member takes part with `nb-wallet public-key > alice.pub`).
 * 2. The coordinator collects the n key files, chooses the order (the order is part of the lock)
 *    and m, and assembles the descriptor: the treasury's public configuration, the file
 *    `nb-wallet multisig-create` writes, with the network (and names) added.
 * 3. Every member imports the descriptor on their own device. The wallet recomputes the lock and
 *    the address with `@neuralblock/core`, checks the member's own key is in it, and shows the
 *    address, the lock fingerprint and every key's fingerprint, to be compared aloud with every
 *    other member over an independent channel. Only then does the member confirm.
 * 4. The confirmation writes a ceremony receipt, signed with the member's key, which anyone holding
 *    the descriptor can check. The coordinator collects the receipts: the ceremony is complete
 *    when all n members confirmed the same address.
 */
import { fromHex, toHex, type Core } from '@neuralblock/core';
import { sha256Bytes, sha256Hex } from './canonical.js';
import {
  checkRanges,
  contentLines,
  descriptorAddress,
  descriptorLock,
  groupHex,
  keyFingerprint,
  keyIndex,
  serializeDescriptor,
  type Descriptor,
} from './descriptor.js';
import { isNetwork, type Network } from './network.js';

export class CeremonyError extends Error {
  override readonly name = 'CeremonyError';
}

export interface AssembleOptions {
  network: Network;
  m: number;
  /** Public keys in the chosen order. */
  keys: Uint8Array[];
  name?: string;
  /** Labels per key index. */
  members?: Record<number, string>;
}

/** The descriptor of a new treasury (ranges and distinct keys checked; the lock computed by the core). */
export function assembleTreasury(core: Core, o: AssembleOptions): Descriptor {
  const d: Descriptor = { m: o.m, keys: o.keys.map((k) => Uint8Array.from(k)), network: o.network };
  if (o.name) d.name = o.name;
  if (o.members) d.members = { ...o.members };
  checkRanges(d);
  descriptorLock(core, d); // the core refuses anything the chain would refuse
  return d;
}

export interface TreasuryView {
  network: Network;
  m: number;
  n: number;
  address: string;
  /** Full lock data, hex. */
  lock: string;
  /** The lock data grouped by four hex digits, for reading aloud. */
  lockGrouped: string;
  /** sha256 of the CLI form of the descriptor (`m` and `key` lines only). */
  descriptorHash: string;
  keys: Array<{ index: number; fingerprint: string; label?: string }>;
}

/** The facts every member compares aloud. */
export function viewTreasury(core: Core, d: Descriptor, network: Network): TreasuryView {
  const lock = toHex(descriptorLock(core, d).lockData);
  return {
    network,
    m: d.m,
    n: d.keys.length,
    address: descriptorAddress(core, d, network),
    lock,
    lockGrouped: groupHex(lock),
    descriptorHash: descriptorHash(d),
    keys: d.keys.map((k, index) => {
      const label = d.members?.[index];
      return label ? { index, fingerprint: keyFingerprint(core, k), label } : { index, fingerprint: keyFingerprint(core, k) };
    }),
  };
}

/** sha256 of the descriptor's CLI form: the same for the desktop and the CLI file of one multisig. */
export function descriptorHash(d: Descriptor): string {
  return sha256Hex(serializeDescriptor(d, { cli: true }));
}

/**
 * A member's independent check of an imported descriptor: the network is the one the member
 * expects, the member's key is in it, and the address (when the member was told one) matches.
 */
export function verifyAsMember(
  core: Core,
  d: Descriptor,
  o: { network: Network; publicKey: Uint8Array; expectedAddress?: string },
): TreasuryView & { myIndex: number } {
  if (d.network && d.network !== o.network) throw new CeremonyError(`the descriptor is for ${d.network}, not ${o.network}`);
  const myIndex = keyIndex(d, o.publicKey);
  if (myIndex < 0) throw new CeremonyError('your key is not one of this treasury\'s keys');
  const view = viewTreasury(core, d, o.network);
  if (o.expectedAddress && o.expectedAddress.trim() !== view.address) {
    throw new CeremonyError('the address computed on this device differs from the one you were given: stop the ceremony');
  }
  return { ...view, myIndex };
}

export const RECEIPT_HEADER = 'nb-treasury-receipt 1';

export interface Receipt {
  network: Network;
  address: string;
  lock: string;
  descriptorHash: string;
  m: number;
  n: number;
  signer: number;
  /** Hex of the signer key's type-3 lock data. */
  signerKey: string;
  confirmedAt: string;
  signature: Uint8Array;
}

function receiptBody(r: Omit<Receipt, 'signature'>): string {
  return (
    `${RECEIPT_HEADER}\n` +
    `network ${r.network}\n` +
    `address ${r.address}\n` +
    `lock ${r.lock}\n` +
    `descriptor ${r.descriptorHash}\n` +
    `m ${r.m}\n` +
    `n ${r.n}\n` +
    `signer ${r.signer}\n` +
    `signer-key ${r.signerKey}\n` +
    `confirmed ${r.confirmedAt}\n`
  );
}

/** The 32-byte message a receipt's signature covers: sha256 of its body (domain-tagged by its first line). */
function receiptMessage(r: Omit<Receipt, 'signature'>): Uint8Array {
  return sha256Bytes(receiptBody(r));
}

/** The receipt a member writes on confirming the treasury, signed with their key (from the core). */
export function makeReceipt(core: Core, d: Descriptor, network: Network, seed: Uint8Array, confirmedAt = new Date().toISOString()): string {
  const { publicKey, lockData } = core.keyFromSeed(seed);
  const view = verifyAsMember(core, d, { network, publicKey });
  const body: Omit<Receipt, 'signature'> = {
    network,
    address: view.address,
    lock: view.lock,
    descriptorHash: view.descriptorHash,
    m: view.m,
    n: view.n,
    signer: view.myIndex,
    signerKey: toHex(lockData),
    confirmedAt,
  };
  return `${receiptBody(body)}signature ${toHex(core.sign(seed, receiptMessage(body)))}\n`;
}

export function parseReceipt(text: string): Receipt {
  const lines = contentLines(text);
  if (lines[0] !== RECEIPT_HEADER) throw new CeremonyError('not a ceremony receipt (first line nb-treasury-receipt 1)');
  const f = new Map<string, string>();
  for (const l of lines.slice(1)) {
    const i = l.indexOf(' ');
    if (i > 0) f.set(l.slice(0, i), l.slice(i + 1));
  }
  const need = (k: string) => {
    const v = f.get(k);
    if (v === undefined) throw new CeremonyError(`the receipt has no ${k} line`);
    return v;
  };
  const network = need('network');
  if (!isNetwork(network)) throw new CeremonyError(`unknown network ${network}`);
  const int = (k: string) => {
    const v = need(k);
    if (!/^\d{1,3}$/.test(v)) throw new CeremonyError(`bad ${k}`);
    return Number(v);
  };
  let signature: Uint8Array;
  try {
    signature = fromHex(need('signature'));
  } catch {
    throw new CeremonyError('bad signature');
  }
  return {
    network,
    address: need('address'),
    lock: need('lock'),
    descriptorHash: need('descriptor'),
    m: int('m'),
    n: int('n'),
    signer: int('signer'),
    signerKey: need('signer-key'),
    confirmedAt: need('confirmed'),
    signature,
  };
}

/**
 * Checks a receipt against the treasury: same network, address, lock and descriptor, the signer's
 * key is key `signer` of the descriptor, and the signature verifies (through the core).
 */
export function verifyReceipt(core: Core, d: Descriptor, network: Network, text: string): Receipt {
  const r = parseReceipt(text);
  const view = viewTreasury(core, d, network);
  if (r.network !== network) throw new CeremonyError(`the receipt is for ${r.network}`);
  if (r.address !== view.address || r.lock !== view.lock || r.descriptorHash !== view.descriptorHash || r.m !== view.m || r.n !== view.n) {
    throw new CeremonyError('the receipt confirms a different treasury');
  }
  const key = d.keys[r.signer];
  if (!key || toHex(core.lockOfKey(key)) !== r.signerKey) throw new CeremonyError('the receipt names a key that is not this signer\'s');
  if (!core.verify(key, receiptMessage(r), r.signature)) throw new CeremonyError('the receipt signature does not verify');
  return r;
}

/** Which members confirmed, from a set of receipt texts (invalid ones are reported, never counted). */
export function ceremonyStatus(
  core: Core,
  d: Descriptor,
  network: Network,
  receipts: string[],
): { confirmed: number[]; missing: number[]; rejected: string[]; complete: boolean } {
  const confirmed = new Set<number>();
  const rejected: string[] = [];
  for (const t of receipts) {
    try {
      confirmed.add(verifyReceipt(core, d, network, t).signer);
    } catch (e) {
      rejected.push(e instanceof Error ? e.message : String(e));
    }
  }
  const all = d.keys.map((_, i) => i);
  const list = all.filter((i) => confirmed.has(i));
  return { confirmed: list, missing: all.filter((i) => !confirmed.has(i)), rejected, complete: list.length === all.length };
}
