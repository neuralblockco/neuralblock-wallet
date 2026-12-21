// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The signer vault: one member's 32-byte ML-DSA-65 seed, wrapped with argon2id (password → 32-byte
 * key) and AES-256-GCM. The seed is the only secret a NEU key has (`@neuralblock/core` derives the
 * key from it); it never leaves the vault except as a paper backup the member asks for, in the CLI
 * wallet's key-line form `mldsa65:<seed hex>`, which `nb-wallet import` reads.
 *
 * - AAD: canonical JSON of the public header (version, kind, label, publicKeyHash, kdf, createdAt),
 *   so any header edit fails decryption.
 * - KDF parameters are bounded on open (floors and ceilings) before any derivation: an imported
 *   file cannot weaken the vault or demand unbounded work.
 * - Secret buffers are zeroed after use; the seed lives in memory only while unlocked.
 * - A vault is not tied to a network: one key can sign for treasuries on mainnet, testnet and
 *   regtest (addresses differ only by prefix).
 */
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { fromHex, toHex, type Core } from '@neuralblock/core';
import { canonicalJson } from '../canonical.js';

export interface VaultKdfParams {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}

export const DEFAULT_VAULT_KDF: VaultKdfParams = { memoryKiB: 65536, iterations: 3, parallelism: 1 };
/** Lower bounds enforced when opening a vault file (refuses files weakened by tampering). */
export const MIN_VAULT_KDF: VaultKdfParams = { memoryKiB: 8192, iterations: 1, parallelism: 1 };
/** Upper bounds: an imported file is attacker-controlled and must not demand gigabytes and minutes of argon2id. */
export const MAX_VAULT_KDF: VaultKdfParams = { memoryKiB: 1024 * 1024, iterations: 16, parallelism: 8 };

export const VAULT_KIND = 'nb-treasury-signer' as const;
/** The CLI wallet's key-line prefix (`nb-wallet import mldsa65:<64 hex>`). */
export const KEY_LINE_PREFIX = 'mldsa65:';

export interface SignerVaultFile {
  version: 1;
  kind: typeof VAULT_KIND;
  /** The member's own name for this signer. */
  label: string;
  /** Hex of the key's type-3 lock data: what `nb-wallet lock` prints for this key. */
  publicKeyHash: string;
  /** The ML-DSA-65 public key, hex (public; contributed to treasuries). */
  publicKey: string;
  kdf: { name: 'argon2id'; salt: string } & VaultKdfParams;
  createdAt: string;
  cipher: { name: 'aes-256-gcm'; iv: string; ciphertext: string };
}

export class VaultError extends Error {
  override readonly name = 'VaultError';
}

interface SubtleLike {
  importKey(format: 'raw', keyData: Uint8Array, algorithm: { name: string }, extractable: boolean, usages: string[]): Promise<unknown>;
  encrypt(alg: { name: string; iv: Uint8Array; additionalData?: Uint8Array }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
  decrypt(alg: { name: string; iv: Uint8Array; additionalData?: Uint8Array }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

function getSubtle(): SubtleLike {
  const c = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto;
  if (!c || !c.subtle) throw new VaultError('WebCrypto subtle is not available in this host');
  return c.subtle;
}

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

const utf8 = new TextEncoder();

function headerOf(file: Omit<SignerVaultFile, 'cipher'>): Uint8Array {
  const { version, kind, label, publicKeyHash, publicKey, kdf, createdAt } = file;
  return utf8.encode(canonicalJson({ version, kind, label, publicKeyHash, publicKey, kdf, createdAt }));
}

/** argon2id(NFKC(password), salt) → 32 bytes. */
export async function deriveKek(password: string, salt: Uint8Array, kdf: VaultKdfParams): Promise<Uint8Array> {
  if (typeof password !== 'string' || password.length === 0) throw new VaultError('empty password');
  const pw = utf8.encode(password.normalize('NFKC'));
  try {
    return await argon2idAsync(pw, salt, { t: kdf.iterations, m: kdf.memoryKiB, p: kdf.parallelism, dkLen: 32 });
  } finally {
    pw.fill(0);
  }
}

/** Floors and ceilings of an argon2id header, checked before any derivation runs. */
export function checkKdf(kdf: SignerVaultFile['kdf']): VaultKdfParams {
  if (!kdf || kdf.name !== 'argon2id') throw new VaultError(`unsupported kdf ${String(kdf?.name)}`);
  const { memoryKiB, iterations, parallelism } = kdf;
  for (const [k, v, min, max] of [
    ['memoryKiB', memoryKiB, MIN_VAULT_KDF.memoryKiB, MAX_VAULT_KDF.memoryKiB],
    ['iterations', iterations, MIN_VAULT_KDF.iterations, MAX_VAULT_KDF.iterations],
    ['parallelism', parallelism, MIN_VAULT_KDF.parallelism, MAX_VAULT_KDF.parallelism],
  ] as const) {
    if (!Number.isInteger(v) || v < min) throw new VaultError(`kdf.${k}=${v} below minimum ${min}`);
    if (v > max) throw new VaultError(`kdf.${k}=${v} above maximum ${max}; this vault file is not accepted`);
  }
  if (!/^[0-9a-f]{32}$/.test(kdf.salt)) throw new VaultError('invalid salt');
  return { memoryKiB, iterations, parallelism };
}

/** Reads a CLI key line (`mldsa65:<64 hex>`, or the 64 hex alone) into a seed. */
export function seedFromKeyLine(text: string): Uint8Array {
  let t = text.trim();
  if (t.startsWith(KEY_LINE_PREFIX)) t = t.slice(KEY_LINE_PREFIX.length);
  if (!/^[0-9a-fA-F]{64}$/.test(t)) throw new VaultError('a key is mldsa65: followed by 64 hex digits');
  return fromHex(t);
}

/** The CLI key line of a seed (a secret: show it only for a paper backup). */
export function keyLineOfSeed(seed: Uint8Array): string {
  if (seed.length !== 32) throw new VaultError('a seed is 32 bytes');
  return `${KEY_LINE_PREFIX}${toHex(seed)}`;
}

export interface CreateVaultOptions {
  core: Core;
  /** The seed; a new random one when absent. Copied, never kept by reference. */
  seed?: Uint8Array;
  label: string;
  password: string;
  kdf?: Partial<VaultKdfParams>;
  createdAt?: string;
  /** Test hook: deterministic salt/iv source. */
  random?: (n: number) => Uint8Array;
}

interface VaultSecret {
  v: 1;
  seed: string;
}

/** A signer vault: locked until `unlock`, holding the seed only while unlocked. */
export class SignerVault {
  private seed: Uint8Array | null = null;

  private constructor(
    readonly file: SignerVaultFile,
    private readonly core: Core,
  ) {}

  get publicKey(): Uint8Array {
    return fromHex(this.file.publicKey);
  }

  get id(): string {
    return this.file.publicKeyHash.slice(0, 16);
  }

  /** Opens (locked) a vault file after validating its whole header. */
  static fromFile(file: SignerVaultFile, core: Core): SignerVault {
    if (!file || file.version !== 1 || file.kind !== VAULT_KIND) throw new VaultError('not a signer vault file');
    if (typeof file.label !== 'string' || file.label.length > 200) throw new VaultError('invalid label');
    if (!/^[0-9a-f]{64}$/.test(file.publicKeyHash)) throw new VaultError('invalid public key hash');
    if (!/^[0-9a-f]{3904}$/.test(file.publicKey)) throw new VaultError('invalid public key');
    if (toHex(core.lockOfKey(fromHex(file.publicKey))) !== file.publicKeyHash) throw new VaultError('the public key hash does not match the public key');
    if (!file.cipher || file.cipher.name !== 'aes-256-gcm') throw new VaultError('unsupported cipher');
    if (!/^[0-9a-f]{24}$/.test(file.cipher.iv)) throw new VaultError('invalid iv');
    if (!/^([0-9a-f]{2})+$/.test(file.cipher.ciphertext)) throw new VaultError('invalid ciphertext');
    checkKdf(file.kdf);
    return new SignerVault(file, core);
  }

  /** Creates a vault (new random seed, or an imported one); returns it unlocked. */
  static async create(o: CreateVaultOptions): Promise<SignerVault> {
    // Only the three cost parameters are taken (a caller may pass a whole header's kdf, salt included).
    const kdf: VaultKdfParams = {
      memoryKiB: o.kdf?.memoryKiB ?? DEFAULT_VAULT_KDF.memoryKiB,
      iterations: o.kdf?.iterations ?? DEFAULT_VAULT_KDF.iterations,
      parallelism: o.kdf?.parallelism ?? DEFAULT_VAULT_KDF.parallelism,
    };
    checkKdf({ name: 'argon2id', salt: '0'.repeat(32), ...kdf });
    const random = o.random ?? randomBytes;
    const seed = o.seed ? Uint8Array.from(o.seed) : o.core.newSeed();
    if (seed.length !== 32) throw new VaultError('a seed is 32 bytes');
    const { publicKey, lockData } = o.core.keyFromSeed(seed);
    const salt = random(16);
    const iv = random(12);
    const header: Omit<SignerVaultFile, 'cipher'> = {
      version: 1,
      kind: VAULT_KIND,
      label: o.label.trim().slice(0, 200),
      publicKeyHash: toHex(lockData),
      publicKey: toHex(publicKey),
      kdf: { name: 'argon2id', salt: toHex(salt), ...kdf },
      createdAt: o.createdAt ?? new Date().toISOString(),
    };
    const plaintext = utf8.encode(canonicalJson({ v: 1, seed: toHex(seed) } satisfies VaultSecret));
    let ciphertext: Uint8Array;
    const kek = await deriveKek(o.password, salt, kdf);
    try {
      const subtle = getSubtle();
      const key = await subtle.importKey('raw', kek, { name: 'AES-GCM' }, false, ['encrypt']);
      ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: headerOf(header) }, key, plaintext));
    } finally {
      kek.fill(0);
      plaintext.fill(0);
    }
    const vault = new SignerVault({ ...header, cipher: { name: 'aes-256-gcm', iv: toHex(iv), ciphertext: toHex(ciphertext) } }, o.core);
    vault.seed = seed;
    return vault;
  }

  isUnlocked(): boolean {
    return this.seed !== null;
  }

  async unlock(password: string): Promise<void> {
    const seed = await this.decryptSeed(password);
    this.lock();
    this.seed = seed;
  }

  lock(): void {
    if (this.seed) this.seed.fill(0);
    this.seed = null;
  }

  /**
   * Runs `f` with the seed (unlocked only). The buffer is the vault's own: `f` must not keep it.
   */
  withSeed<T>(f: (seed: Uint8Array) => T): T {
    if (!this.seed) throw new VaultError('the signer is locked');
    return f(this.seed);
  }

  /** The CLI key line for a paper backup. Asks for the password again even when unlocked. */
  async revealKeyLine(password: string): Promise<string> {
    const seed = await this.decryptSeed(password);
    try {
      return keyLineOfSeed(seed);
    } finally {
      seed.fill(0);
    }
  }

  /** A new file with the same seed under a new password (fresh salt and iv). */
  async changePassword(oldPassword: string, newPassword: string, kdf?: Partial<VaultKdfParams>): Promise<SignerVault> {
    const seed = await this.decryptSeed(oldPassword);
    try {
      const next = await SignerVault.create({ core: this.core, seed, label: this.file.label, password: newPassword, kdf: kdf ?? this.file.kdf, createdAt: this.file.createdAt });
      next.lock();
      return next;
    } finally {
      seed.fill(0);
    }
  }

  private async decryptSeed(password: string): Promise<Uint8Array> {
    const kdf = checkKdf(this.file.kdf);
    const { cipher, ...header } = this.file;
    const kek = await deriveKek(password, fromHex(this.file.kdf.salt), kdf);
    let plaintext: Uint8Array;
    try {
      const subtle = getSubtle();
      const key = await subtle.importKey('raw', kek, { name: 'AES-GCM' }, false, ['decrypt']);
      try {
        plaintext = new Uint8Array(
          await subtle.decrypt({ name: 'AES-GCM', iv: fromHex(cipher.iv), additionalData: headerOf(header) }, key, fromHex(cipher.ciphertext)),
        );
      } catch {
        throw new VaultError('wrong password or corrupted vault');
      }
    } finally {
      kek.fill(0);
    }
    try {
      const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as Partial<VaultSecret>;
      if (parsed.v !== 1 || typeof parsed.seed !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.seed)) throw new VaultError('corrupted vault payload');
      const seed = fromHex(parsed.seed);
      // The seed must give the key the header names: a vault never signs with a key it does not show.
      if (toHex(this.core.keyFromSeed(seed).lockData) !== this.file.publicKeyHash) {
        seed.fill(0);
        throw new VaultError('the vault seed does not match its public key');
      }
      return seed;
    } finally {
      plaintext.fill(0);
    }
  }
}
