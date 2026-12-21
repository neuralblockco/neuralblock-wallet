import { describe, expect, it } from 'vitest';
import { LOCK_MLDSA65_MULTISIG, toHex } from '@neuralblock/core';
import {
  descriptorAddress,
  descriptorLock,
  keyFingerprint,
  keyIndex,
  parseDescriptor,
  parsePublicKeyFile,
  publicKeyFileText,
  serializeDescriptor,
} from '../descriptor.js';
import { core, publicKeyOf, treasury } from './helpers.js';

describe('the multisig descriptor (nb-wallet multisig-create)', () => {
  it('the treasury lock and address are the core\'s multisigLock over the keys in order', () => {
    const d = treasury(2, 3);
    const keys = [1, 2, 3].map(publicKeyOf);
    const lock = descriptorLock(core, d);
    expect(lock.lockType).toBe(LOCK_MLDSA65_MULTISIG);
    expect(toHex(lock.lockData)).toBe(toHex(core.multisigLock(2, keys)));
    expect(descriptorAddress(core, d, 'testnet')).toBe(core.address('testnet', { lockType: 4, lockData: core.multisigLock(2, keys) }));
    expect(descriptorAddress(core, d, 'mainnet')).toMatch(/^neu1p/);
    expect(descriptorAddress(core, d, 'testnet')).toMatch(/^tneu1p/);
    expect(descriptorAddress(core, d, 'regtest')).toMatch(/^rneu1p/);
    // The order of the keys is part of the lock.
    const swapped = core.multisigLock(2, [keys[1]!, keys[0]!, keys[2]!]);
    expect(toHex(swapped)).not.toBe(toHex(lock.lockData));
  });

  it('writes the CLI form byte for byte, and reads it back', () => {
    const d = treasury(2, 3);
    const keys = [1, 2, 3].map(publicKeyOf);
    // `Descriptor::to_text`: "nb-multisig 1\n" + "m 2\n" + one "key <hex>\n" per key.
    const cli = `nb-multisig 1\nm 2\n${keys.map((k) => `key ${toHex(k)}\n`).join('')}`;
    expect(serializeDescriptor(d, { cli: true })).toBe(cli);
    const back = parseDescriptor(cli);
    expect(back.m).toBe(2);
    expect(back.keys.map(toHex)).toEqual(keys.map(toHex));
    expect(back.network).toBeUndefined();
  });

  it('adds network, name and member lines the CLI ignores, and keeps them on a round trip', () => {
    const d = { ...treasury(2, 3), name: 'Foundation reserve', members: { 0: 'Alice', 2: 'Carol' } };
    const text = serializeDescriptor(d);
    expect(text.split('\n').slice(0, 5)).toEqual(['nb-multisig 1', 'network testnet', 'name Foundation reserve', 'member 0 Alice', 'member 2 Carol']);
    const back = parseDescriptor(text);
    expect(back).toMatchObject({ m: 2, network: 'testnet', name: 'Foundation reserve', members: { 0: 'Alice', 2: 'Carol' } });
    expect(toHex(descriptorLock(core, back).lockData)).toBe(toHex(descriptorLock(core, d).lockData));
  });

  it('parses as the CLI does: blank lines, comments, CRLF, unknown lines', () => {
    const k = toHex(publicKeyOf(1));
    const d = parseDescriptor(`# made by hand\r\n\r\n  nb-multisig 1  \r\nfoo bar\r\nm 1\r\nkey ${k}\r\n`);
    expect(d.m).toBe(1);
    expect(d.keys).toHaveLength(1);
  });

  it('refuses what the CLI refuses', () => {
    const k1 = toHex(publicKeyOf(1));
    const k2 = toHex(publicKeyOf(2));
    expect(() => parseDescriptor(`nb-multisig 2\nm 1\nkey ${k1}\n`)).toThrow(/first line/);
    expect(() => parseDescriptor(`nb-multisig 1\nkey ${k1}\n`)).toThrow(/no m/);
    expect(() => parseDescriptor(`nb-multisig 1\nm 3\nkey ${k1}\nkey ${k2}\n`)).toThrow(/1 <= m <= n/);
    expect(() => parseDescriptor(`nb-multisig 1\nm 0\nkey ${k1}\n`)).toThrow(/1 <= m <= n/);
    expect(() => parseDescriptor(`nb-multisig 1\nm 1\nkey ${k1}\nkey ${k1}\n`)).toThrow(/twice/);
    expect(() => parseDescriptor(`nb-multisig 1\nm 1\nkey abcd\n`)).toThrow(/1952 bytes/);
    expect(() => parseDescriptor(`nb-multisig 1\nm 1\nkey zz\n`)).toThrow(/hex/);
    expect(() => parseDescriptor(`nb-multisig 1\nnetwork moon\nm 1\nkey ${k1}\n`)).toThrow(/network/);
    // m above 16 is refused even with enough keys.
    const many = Array.from({ length: 17 }, (_, i) => `key ${toHex(publicKeyOf(i + 1))}\n`).join('');
    expect(() => parseDescriptor(`nb-multisig 1\nm 17\n${many}`)).toThrow(/m <= 16/);
  });

  it('public key files are exactly `nb-wallet public-key` output', () => {
    const pk = publicKeyOf(5);
    const text = publicKeyFileText(pk);
    expect(text).toBe(`${toHex(pk)}\n`);
    expect(toHex(parsePublicKeyFile(`  ${text}\n`))).toBe(toHex(pk));
    expect(() => parsePublicKeyFile('abc')).toThrow(/hex/);
    expect(() => parsePublicKeyFile('abcd')).toThrow(/1,952/);
  });

  it('key fingerprints come from the key\'s type-3 lock data (what `nb-wallet lock` prints)', () => {
    const pk = publicKeyOf(1);
    const lock = toHex(core.keyFromSeed(new Uint8Array(32).fill(1)).lockData);
    expect(keyFingerprint(core, pk).replace(/ /g, '')).toBe(lock.slice(0, 16));
    expect(keyIndex(treasury(2, 3), publicKeyOf(3))).toBe(2);
    expect(keyIndex(treasury(2, 3), publicKeyOf(9))).toBe(-1);
  });
});
