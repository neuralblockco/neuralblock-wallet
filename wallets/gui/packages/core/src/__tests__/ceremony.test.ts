import { describe, expect, it } from 'vitest';
import { toHex } from '@neuralblock/core';
import { assembleTreasury, ceremonyStatus, descriptorHash, makeReceipt, parseReceipt, verifyAsMember, verifyReceipt, viewTreasury } from '../ceremony.js';
import { descriptorAddress, parseDescriptor, parsePublicKeyFile, publicKeyFileText, serializeDescriptor } from '../descriptor.js';
import { core, publicKeyOf, seedOf } from './helpers.js';

describe('treasury creation ceremony', () => {
  // Three members export their public key files; the coordinator assembles; each member verifies.
  const files = [1, 2, 3].map((b) => publicKeyFileText(publicKeyOf(b)));
  const assembled = assembleTreasury(core, { network: 'regtest', m: 2, keys: files.map(parsePublicKeyFile), name: 'Ops', members: { 0: 'A', 1: 'B', 2: 'C' } });
  const descriptorFile = serializeDescriptor(assembled);

  it('every member recomputes the same address and lock from the descriptor file alone', () => {
    const views = [1, 2, 3].map((b) => verifyAsMember(core, parseDescriptor(descriptorFile), { network: 'regtest', publicKey: publicKeyOf(b) }));
    expect(new Set(views.map((v) => v.address)).size).toBe(1);
    expect(views.map((v) => v.myIndex)).toEqual([0, 1, 2]);
    expect(views[0]!.address).toBe(core.address('regtest', { lockType: 4, lockData: core.multisigLock(2, [1, 2, 3].map(publicKeyOf)) }));
    expect(views[0]!.lock).toBe(toHex(core.multisigLock(2, [1, 2, 3].map(publicKeyOf))));
    // The CLI form of the same treasury hashes the same.
    expect(descriptorHash(parseDescriptor(serializeDescriptor(assembled, { cli: true })))).toBe(views[0]!.descriptorHash);
  });

  it('refuses a descriptor without the member\'s key, for another network, or with another address', () => {
    const d = parseDescriptor(descriptorFile);
    expect(() => verifyAsMember(core, d, { network: 'regtest', publicKey: publicKeyOf(9) })).toThrow(/not one of/);
    expect(() => verifyAsMember(core, d, { network: 'mainnet', publicKey: publicKeyOf(1) })).toThrow(/for regtest/);
    const other = descriptorAddress(core, assembleTreasury(core, { network: 'regtest', m: 1, keys: [publicKeyOf(1), publicKeyOf(2)] }), 'regtest');
    expect(() => verifyAsMember(core, d, { network: 'regtest', publicKey: publicKeyOf(1), expectedAddress: other })).toThrow(/differs/);
  });

  it('receipts are signed by the member\'s key and checked by anyone holding the descriptor', () => {
    const d = parseDescriptor(descriptorFile);
    const r1 = makeReceipt(core, d, 'regtest', seedOf(1), '2026-12-13T00:00:00.000Z');
    const r3 = makeReceipt(core, d, 'regtest', seedOf(3), '2026-12-13T00:00:00.000Z');
    expect(parseReceipt(r1)).toMatchObject({ network: 'regtest', signer: 0, m: 2, n: 3, address: viewTreasury(core, d, 'regtest').address });
    expect(verifyReceipt(core, d, 'regtest', r3).signer).toBe(2);
    const forged = r1.replace('signer 0', 'signer 1');
    expect(() => verifyReceipt(core, d, 'regtest', forged)).toThrow();
    const otherTreasury = assembleTreasury(core, { network: 'regtest', m: 1, keys: [publicKeyOf(1), publicKeyOf(2), publicKeyOf(3)] });
    expect(() => verifyReceipt(core, otherTreasury, 'regtest', r1)).toThrow(/different treasury/);
    const status = ceremonyStatus(core, d, 'regtest', [r1, r3, forged]);
    expect(status).toMatchObject({ confirmed: [0, 2], missing: [1], complete: false });
    expect(status.rejected).toHaveLength(1);
    const r2 = makeReceipt(core, d, 'regtest', seedOf(2));
    expect(ceremonyStatus(core, d, 'regtest', [r1, r2, r3]).complete).toBe(true);
    expect(() => makeReceipt(core, d, 'regtest', seedOf(9))).toThrow(/not one of/);
  });
});
