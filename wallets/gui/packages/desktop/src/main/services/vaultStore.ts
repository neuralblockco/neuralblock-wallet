// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Signer vaults on disk: `signers/<id>.neuwallet` (JSON), one encrypted ML-DSA-65 seed each (argon2id +
 * AES-256-GCM, `SignerVault` in the treasury core). A vault is never shared; only its public key
 * leaves the device (the public key file of the ceremony).
 */
import { toHex, type Core } from '@neuralblock/core';
import { SignerVault, groupHex, publicKeyFileText, seedFromKeyLine, type SignerVaultFile } from '@neuralblock/gui-core';
import type { SignerSummary } from '../../shared/ipc';
import type { FileStore } from './fileStore';
import type { SessionSigner } from './session';

/** NeuralBlock's extension for key and signer vault files (the contents stay JSON). */
export const SIGNER_EXT = '.neuwallet';

const isVaultFile = (v: unknown): v is SignerVaultFile =>
  typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === 'nb-treasury-signer' && (v as { version?: unknown }).version === 1;

/** An unlocked signer as the session holds it. */
export class UnlockedSigner implements SessionSigner {
  constructor(
    readonly vault: SignerVault,
    readonly label: string,
    readonly fingerprint: string,
  ) {}
  get id(): string {
    return this.vault.id;
  }
  isUnlocked(): boolean {
    return this.vault.isUnlocked();
  }
  lock(): void {
    this.vault.lock();
  }
}

export function summaryOf(file: SignerVaultFile): SignerSummary {
  return {
    id: file.publicKeyHash.slice(0, 16),
    label: file.label,
    publicKeyHash: file.publicKeyHash,
    fingerprint: groupHex(file.publicKeyHash.slice(0, 16)),
    createdAt: file.createdAt,
  };
}

export class VaultStore {
  constructor(
    private readonly store: FileStore,
    private readonly core: () => Promise<Core>,
    /** Test hook: argon2id parameters (production uses the vault default). */
    private readonly kdf?: { memoryKiB: number; iterations: number; parallelism: number },
  ) {}

  private name(id: string): string {
    if (!/^[0-9a-f]{16}$/.test(id)) throw new Error('bad signer id');
    return `${id}${SIGNER_EXT}`;
  }

  async list(): Promise<SignerSummary[]> {
    const out: SignerSummary[] = [];
    for (const f of await this.store.list('', SIGNER_EXT)) {
      const file = await this.store.readJson(f, isVaultFile).catch(() => null);
      if (file) out.push(summaryOf(file));
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async open(id: string): Promise<SignerVault> {
    const file = await this.store.readJson(this.name(id), isVaultFile);
    if (!file) throw new Error('no such signer on this device');
    return SignerVault.fromFile(file, await this.core());
  }

  private async save(vault: SignerVault, replace = false): Promise<SignerSummary> {
    const name = this.name(vault.id);
    if (!replace && (await this.store.exists(name))) throw new Error('this key is already on this device');
    await this.store.writeJson(name, vault.file);
    return summaryOf(vault.file);
  }

  /** A new signer with a fresh random seed; returned unlocked (the caller adopts it into the session). */
  async create(label: string, password: string): Promise<{ summary: SignerSummary; vault: SignerVault }> {
    const vault = await SignerVault.create({ core: await this.core(), label, password, ...(this.kdf ? { kdf: this.kdf } : {}) });
    return { summary: await this.save(vault), vault };
  }

  /** A signer from the CLI wallet's key line (`mldsa65:<64 hex>`), so a CLI member can move to the desktop. */
  async importKeyLine(label: string, keyLine: string, password: string): Promise<{ summary: SignerSummary; vault: SignerVault }> {
    const seed = seedFromKeyLine(keyLine);
    try {
      const vault = await SignerVault.create({ core: await this.core(), seed, label, password, ...(this.kdf ? { kdf: this.kdf } : {}) });
      return { summary: await this.save(vault), vault };
    } finally {
      seed.fill(0);
    }
  }

  /** A vault file exported from another installation (its whole header is validated). */
  async importFile(text: string): Promise<SignerSummary> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('not a signer vault file');
    }
    if (!isVaultFile(parsed)) throw new Error('not a signer vault file');
    const vault = SignerVault.fromFile(parsed, await this.core());
    return this.save(vault);
  }

  async fileText(id: string): Promise<string> {
    const vault = await this.open(id);
    return `${JSON.stringify(vault.file, null, 2)}\n`;
  }

  async publicKeyText(id: string): Promise<string> {
    const vault = await this.open(id);
    return publicKeyFileText(vault.publicKey);
  }

  async replace(vault: SignerVault): Promise<SignerSummary> {
    return this.save(vault, true);
  }

  async remove(id: string): Promise<void> {
    await this.store.remove(this.name(id));
  }

  async unlock(id: string, password: string): Promise<UnlockedSigner> {
    const vault = await this.open(id);
    await vault.unlock(password);
    const s = summaryOf(vault.file);
    return new UnlockedSigner(vault, s.label, s.fingerprint);
  }

  static publicKeyHex(vault: SignerVault): string {
    return toHex(vault.publicKey);
  }
}
