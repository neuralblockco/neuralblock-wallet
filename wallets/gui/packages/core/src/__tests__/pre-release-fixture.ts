/**
 * Tests only: writes a wallet file as the pre-release builds did (kind `nb-gui-wallet`, argon2id → AES-256-GCM, the
 * provisional derivation), so the conversion to `.neuwallet` v1 can be tested. The app itself never writes this format.
 */
import { toHex } from '@neuralblock/core';
import { canonicalJson } from '../canonical.js';
import type { Network } from '../network.js';
import { deriveKek } from '../keystore/local-vault.js';
import type { PreReleaseWalletFile } from '../keystore/pre-release.js';

export async function sealPreReleaseWallet(secrets: { master?: Uint8Array; imported: Uint8Array[] }, o: { network: Network; password: string; createdAt?: string }): Promise<PreReleaseWalletFile> {
  const kdf = { memoryKiB: 8192, iterations: 1, parallelism: 1 };
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const header = { version: 1 as const, kind: 'nb-gui-wallet' as const, network: o.network, keystore: 'provisional-0', kdf: { name: 'argon2id' as const, salt: toHex(salt), ...kdf }, createdAt: o.createdAt ?? '2026-12-14T10:00:00.000Z' };
  const payload: { v: 1; master?: string; imported: string[] } = { v: 1, imported: secrets.imported.map(toHex) };
  if (secrets.master) payload.master = toHex(secrets.master);
  const kek = await deriveKek(o.password, salt, kdf);
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', kek, { name: 'AES-GCM' }, false, ['encrypt']);
  const aad = new TextEncoder().encode(canonicalJson(header));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, new TextEncoder().encode(canonicalJson(payload))));
  return { ...header, cipher: { name: 'aes-256-gcm', iv: toHex(iv), ciphertext: toHex(ct) } };
}
