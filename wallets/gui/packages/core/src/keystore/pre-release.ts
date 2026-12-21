/**
 * Reading the wallets of the pre-release builds, to convert them to `.neuwallet` v1 (never to write them).
 *
 * Those builds stored a wallet as JSON of kind `nb-gui-wallet`: argon2id (bounded parameters) → AES-256-GCM, the
 * public header as associated data; payload `{ v: 1, master?: hex, imported: [seed hex, …] }`. Key i of a phrase came
 * from a provisional derivation:
 *
 *   seed(i) = SHA-256("nb-gui-provisional-key-v0" || 0x00 || master || 0x00 || LE32(i))
 *
 * The shared derivation of the wallet rules gives other keys for the same words, so a converted wallet keeps its keys as
 * imported seeds (the same addresses, nothing to move), and its earlier words no longer restore it.
 */
import { fromHex } from '@neuralblock/core';
import { sha256 } from '@noble/hashes/sha2.js';
import { canonicalJson } from '../canonical.js';
import type { Network } from '../network.js';
import { VaultError, checkKdf, deriveKek, type VaultKdfParams } from './local-vault.js';
import { PRE_RELEASE_KEYSTORE_ID, PRE_RELEASE_WALLET_KIND } from './phrase.js';

export interface PreReleaseWalletFile {
  version: 1;
  kind: typeof PRE_RELEASE_WALLET_KIND;
  network: Network;
  keystore: string;
  kdf: { name: 'argon2id'; salt: string } & VaultKdfParams;
  createdAt: string;
  cipher: { name: 'aes-256-gcm'; iv: string; ciphertext: string };
}

export interface PreReleaseSecrets {
  master?: Uint8Array;
  imported: Uint8Array[];
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new VaultError('WebCrypto subtle is not available in this host');
  return s;
}

function aad(h: Omit<PreReleaseWalletFile, 'cipher'>): Uint8Array {
  const { version, kind, network, keystore, kdf, createdAt } = h;
  return new TextEncoder().encode(canonicalJson({ version, kind, network, keystore, kdf, createdAt }));
}

/** The vault of a stored file or of a pre-release backup (`{ vault, meta }`). */
export function preReleaseFile(text: string): { vault: PreReleaseWalletFile; meta: unknown } {
  const v = JSON.parse(text) as Partial<PreReleaseWalletFile> & { vault?: unknown; meta?: unknown };
  const vault = checkPreReleaseFile(v.vault ?? v);
  return { vault, meta: v.vault ? v.meta : undefined };
}

export function checkPreReleaseFile(f: unknown): PreReleaseWalletFile {
  const w = f as PreReleaseWalletFile;
  if (!w || w.version !== 1 || w.kind !== PRE_RELEASE_WALLET_KIND) throw new VaultError('not a pre-release wallet file');
  if (w.network !== 'mainnet' && w.network !== 'testnet' && w.network !== 'regtest') throw new VaultError('unknown network');
  if (typeof w.keystore !== 'string' || w.keystore.length > 64) throw new VaultError('bad keystore id');
  checkKdf(w.kdf);
  if (!w.cipher || w.cipher.name !== 'aes-256-gcm' || !/^[0-9a-f]{24}$/.test(w.cipher.iv) || !/^([0-9a-f]{2})+$/.test(w.cipher.ciphertext)) throw new VaultError('bad cipher');
  return w;
}

export async function openPreReleaseWallet(file: PreReleaseWalletFile, password: string): Promise<PreReleaseSecrets> {
  const f = checkPreReleaseFile(file);
  const { cipher, ...header } = f;
  const kek = await deriveKek(password, fromHex(f.kdf.salt), checkKdf(f.kdf));
  let plain: Uint8Array;
  try {
    const key = await subtle().importKey('raw', kek, { name: 'AES-GCM' }, false, ['decrypt']);
    try {
      plain = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: fromHex(cipher.iv), additionalData: aad(header) }, key, fromHex(cipher.ciphertext)));
    } catch {
      throw new VaultError('wrong password or corrupted wallet');
    }
  } finally {
    kek.fill(0);
  }
  try {
    const p = JSON.parse(new TextDecoder().decode(plain)) as { v?: number; master?: string; imported?: string[] };
    if (p.v !== 1 || !Array.isArray(p.imported)) throw new VaultError('corrupted wallet payload');
    const out: PreReleaseSecrets = { imported: p.imported.map((h) => fromHex(h)) };
    if (typeof p.master === 'string') out.master = fromHex(p.master);
    if (out.imported.some((s) => s.length !== 32) || (out.master && out.master.length !== 32)) throw new VaultError('corrupted wallet payload');
    return out;
  } finally {
    plain.fill(0);
  }
}

/** Key `index` of a pre-release phrase wallet (the provisional derivation). */
export function preReleaseKeySeed(master: Uint8Array, index: number, keystore = PRE_RELEASE_KEYSTORE_ID): Uint8Array {
  if (keystore !== PRE_RELEASE_KEYSTORE_ID) throw new VaultError(`unknown pre-release keystore ${keystore}`);
  if (!Number.isInteger(index) || index < 0 || index > 0x7fff_ffff) throw new VaultError('bad key index');
  const enc = new TextEncoder();
  const i = new Uint8Array(4);
  new DataView(i.buffer).setUint32(0, index, true);
  const parts = [enc.encode('nb-gui-provisional-key-v0'), Uint8Array.of(0), master, Uint8Array.of(0), i];
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    buf.set(p, at);
    at += p.length;
  }
  return sha256(buf);
}

export function wipePreRelease(s: PreReleaseSecrets): void {
  s.master?.fill(0);
  for (const x of s.imported) x.fill(0);
}
