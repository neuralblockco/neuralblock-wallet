// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { describe, expect, it } from 'vitest';
import { toHex } from '@neuralblock/core';
import { DEFAULT_VAULT_KDF, SignerVault, keyLineOfSeed, seedFromKeyLine, type SignerVaultFile } from '../local-vault.js';
import { core, seedOf } from '../../__tests__/helpers.js';

const FAST_KDF = { memoryKiB: 8192, iterations: 1, parallelism: 1 };
const fixedRandom = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);

describe('SignerVault', () => {
  it('creates a vault file with the expected shape and an unlocked signer', async () => {
    const v = await SignerVault.create({ core, seed: seedOf(1), label: 'Alice laptop', password: 'correct horse', kdf: FAST_KDF, random: fixedRandom, createdAt: '2026-12-13T00:00:00.000Z' });
    const { publicKey, lockData } = core.keyFromSeed(seedOf(1));
    expect(v.file).toMatchObject({ version: 1, kind: 'nb-treasury-signer', label: 'Alice laptop', publicKeyHash: toHex(lockData), publicKey: toHex(publicKey) });
    expect(v.file.kdf).toEqual({ name: 'argon2id', salt: toHex(fixedRandom(16)), ...FAST_KDF });
    expect(v.file.cipher.iv).toBe(toHex(fixedRandom(12)));
    expect(JSON.stringify(v.file)).not.toContain(toHex(seedOf(1)));
    expect(v.isUnlocked()).toBe(true);
    expect(v.withSeed((s) => toHex(s))).toBe(toHex(seedOf(1)));
    expect(DEFAULT_VAULT_KDF.memoryKiB).toBeGreaterThanOrEqual(65536);
  });

  it('unlocks with the right password, rejects the wrong one and tampering', async () => {
    const { file } = await SignerVault.create({ core, label: 'B', password: 'pw-1', kdf: FAST_KDF });
    const v = SignerVault.fromFile(file, core);
    expect(v.isUnlocked()).toBe(false);
    expect(() => v.withSeed(() => 1)).toThrow(/locked/);
    await expect(v.unlock('pw-2')).rejects.toThrow(/wrong password/);
    await v.unlock('pw-1');
    expect(v.isUnlocked()).toBe(true);
    const line = await v.revealKeyLine('pw-1');
    expect(line).toMatch(/^mldsa65:[0-9a-f]{64}$/);
    v.lock();
    expect(v.isUnlocked()).toBe(false);

    // Header tampering (AAD) breaks decryption; weakened or unbounded KDF parameters are refused before any work.
    const tampered: SignerVaultFile = { ...file, label: 'Mallory' };
    await expect(SignerVault.fromFile(tampered, core).unlock('pw-1')).rejects.toThrow(/wrong password or corrupted/);
    expect(() => SignerVault.fromFile({ ...file, kdf: { ...file.kdf, memoryKiB: 1024 } }, core)).toThrow(/below minimum/);
    expect(() => SignerVault.fromFile({ ...file, kdf: { ...file.kdf, memoryKiB: 4 * 1024 * 1024 } }, core)).toThrow(/memoryKiB=4194304 above maximum 1048576/);
    expect(() => SignerVault.fromFile({ ...file, kdf: { ...file.kdf, iterations: 1000 } }, core)).toThrow(/iterations=1000 above maximum 16/);
    expect(() => SignerVault.fromFile({ ...file, kdf: { ...file.kdf, parallelism: 64 } }, core)).toThrow(/parallelism=64 above maximum 8/);
    // A public key swapped for another member's is refused.
    const other = core.keyFromSeed(seedOf(2));
    expect(() => SignerVault.fromFile({ ...file, publicKey: toHex(other.publicKey) }, core)).toThrow(/does not match/);
  });

  it('imports and exports the CLI wallet key line (mldsa65:<64 hex>)', async () => {
    const line = keyLineOfSeed(seedOf(3));
    expect(line).toBe(`mldsa65:${'03'.repeat(32)}`);
    expect(toHex(seedFromKeyLine(line))).toBe(toHex(seedOf(3)));
    expect(toHex(seedFromKeyLine('03'.repeat(32)))).toBe(toHex(seedOf(3)));
    expect(() => seedFromKeyLine('mldsa65:abc')).toThrow();
    const v = await SignerVault.create({ core, seed: seedFromKeyLine(line), label: 'from CLI', password: 'x', kdf: FAST_KDF });
    expect(await v.revealKeyLine('x')).toBe(line);
  });

  it('changes the password without changing the key', async () => {
    const v = await SignerVault.create({ core, seed: seedOf(4), label: 'C', password: 'old', kdf: FAST_KDF });
    const next = await v.changePassword('old', 'new');
    expect(next.file.publicKeyHash).toBe(v.file.publicKeyHash);
    expect(next.file.kdf.salt).not.toBe(v.file.kdf.salt);
    await expect(next.unlock('old')).rejects.toThrow(/wrong password/);
    await next.unlock('new');
    expect(next.withSeed((s) => toHex(s))).toBe(toHex(seedOf(4)));
  });
});
