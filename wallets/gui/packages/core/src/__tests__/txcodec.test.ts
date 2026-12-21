import { describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, toHex } from '@neuralblock/core';
import { canonicalHash, canonicalJson } from '../canonical.js';
import { decodeTx, decodeUnsignedTx } from '../txcodec.js';
import { CHAIN, core, seedOf } from './helpers.js';

describe('reading transactions back with the chain\'s decoder', () => {
  const { lockData } = core.keyFromSeed(seedOf(1));
  const spent = { amount: 80_000n, lockType: LOCK_MLDSA65, lockData };
  const inputs = [
    { txid: new Uint8Array(32).fill(3), index: 1 },
    { txid: new Uint8Array(32).fill(4), index: 300 },
  ];
  const outputs = [{ amount: 50_000n, lockType: LOCK_MLDSA65, lockData }];

  it('decodes what the core built', () => {
    const tx = core.buildTx(inputs, outputs);
    const d = decodeUnsignedTx(core, tx);
    expect(d.version).toBe(1);
    expect(d.inputs.map((i) => [toHex(i.txid), i.index])).toEqual(inputs.map((i) => [toHex(i.txid), i.index]));
    expect(d.outputs[0]!.amount).toBe(50_000n);
    expect(toHex(d.outputs[0]!.lockData)).toBe(toHex(lockData));
  });

  it('decodes a signed transaction with its witnesses, and refuses it as unsigned', () => {
    const tx = core.signSingle(core.buildTx(inputs.slice(0, 1), outputs), CHAIN, 0, spent, seedOf(1));
    const d = decodeTx(core, tx);
    expect(d.inputs[0]!.witness.length).toBe(1952 + 3309);
    expect(() => decodeUnsignedTx(core, tx)).toThrow(/no witnesses/);
  });

  it('refuses truncated, padded and non-canonical bytes', () => {
    const tx = core.buildTx(inputs, outputs);
    expect(() => decodeTx(core, tx.slice(0, tx.length - 1))).toThrow(/chain's encoding/);
    const padded = new Uint8Array(tx.length + 1);
    padded.set(tx);
    expect(() => decodeTx(core, padded)).toThrow(/chain's encoding/);
    // The input count written as a 3-byte varint (0xfd 0x02 0x00): the same fields, not the chain's encoding.
    const loose = new Uint8Array(tx.length + 2);
    loose.set([tx[0]!, 0xfd, 0x02, 0x00]);
    loose.set(tx.slice(2), 4);
    expect(() => decodeTx(core, loose)).toThrow(/chain's encoding/);
  });
});

describe('canonical JSON', () => {
  it('sorts keys, drops undefined, writes bigint as a string and bytes as hex', () => {
    expect(canonicalJson({ b: 1, a: [1n, undefined], c: undefined, d: Uint8Array.of(1, 255) })).toBe('{"a":["1",null],"b":1,"d":"01ff"}');
    expect(canonicalHash({ a: 1 })).toBe(canonicalHash({ a: 1 }));
    expect(() => canonicalJson(Number.NaN)).toThrow();
  });
});
