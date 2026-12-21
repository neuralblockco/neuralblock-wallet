import { describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, toHex } from '@neuralblock/core';
import { descriptorLock } from '../descriptor.js';
import {
  checkPending,
  finishPending,
  mergePending,
  parsePending,
  serializePending,
  signPending,
  signedCount,
  summarizePending,
  validSignatures,
  type Pending,
} from '../pending.js';
import { buildProposal } from '../propose.js';
import { CHAIN, OTHER_CHAIN, core, seedOf, treasury, utxo } from './helpers.js';

const recipient = () => core.address('testnet', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(seedOf(40)).lockData });

function proposal(m = 2, n = 3): Pending {
  return buildProposal(core, {
    descriptor: treasury(m, n),
    network: 'testnet',
    chainId: CHAIN,
    utxos: [utxo(4, 1_000_000_000n)],
    payments: [{ to: recipient(), amount: 300_000_000n }],
    tipHeight: 100,
  });
}

describe('the pending-spend file (nb-wallet multisig-pay / -sign / -send)', () => {
  it('serialises in the CLI layout and survives a parse round trip byte for byte', () => {
    const p = proposal();
    const text = serializePending(p);
    const lines = text.trimEnd().split('\n');
    expect(lines[0]).toBe('nb-multisig-pending 1');
    expect(lines[1]).toBe(`chain ${toHex(CHAIN)}`);
    expect(lines[2]).toBe(`tx ${toHex(p.tx)}`);
    expect(lines[3]).toBe(`spent 1000000000 4 ${toHex(descriptorLock(core, p.descriptor).lockData)}`);
    expect(lines[4]).toBe('m 2');
    expect(lines.slice(5).every((l) => l.startsWith('key '))).toBe(true);
    expect(serializePending(parsePending(core, text))).toBe(text);
  });

  it('two of three signers spend through the file; one signature is not enough', () => {
    const p = proposal();
    expect(signPending(core, p, seedOf(3), { chainId: CHAIN })).toBe(1);
    expect(signedCount(core, p)).toBe(1);
    expect(() => finishPending(core, p)).toThrow(/1 of 2 signatures/);
    const q = parsePending(core, serializePending(p));
    expect(signPending(core, q, seedOf(9), { chainId: CHAIN })).toBe(0); // a stranger adds nothing
    expect(signPending(core, q, seedOf(1), { chainId: CHAIN })).toBe(1);
    expect(signPending(core, q, seedOf(1), { chainId: CHAIN })).toBe(0); // signing twice adds nothing
    const text = serializePending(q);
    // Signatures are written in (input, key) order, as the CLI's BTreeMap writes them.
    expect(text.indexOf('sig 0 0 ')).toBeLessThan(text.indexOf('sig 0 2 '));
    const done = parsePending(core, text);
    expect(signedCount(core, done)).toBe(2);
    const tx = finishPending(core, done);
    expect(() => core.checkWitness(tx, CHAIN, 0, done.spent[0]!)).not.toThrow();
    expect(toHex(core.txid(tx))).toBe(toHex(core.txid(done.tx)));
    const s = summarizePending(core, done, 'testnet', { chainId: CHAIN });
    expect(s.outputs[0]).toMatchObject({ address: recipient(), amount: 300_000_000n, change: false });
    expect(s.outputs[1]!.change).toBe(true);
    expect(s.fee).toBeGreaterThanOrEqual(BigInt(tx.length));
    expect(s.signedBytes).toBe(tx.length);
    expect(s.signers).toEqual([0, 2]);
  });

  it('works for every m of n up to the limits (1-of-1, 3-of-5, 16-of-17)', () => {
    for (const [m, n] of [
      [1, 1],
      [3, 5],
      [16, 17],
    ] as const) {
      const p = proposal(m, n);
      for (let k = 1; k <= m; k++) signPending(core, p, seedOf(n + 1 - k), { chainId: CHAIN });
      const tx = finishPending(core, p);
      expect(() => core.checkWitness(tx, CHAIN, 0, p.spent[0]!)).not.toThrow();
    }
  });

  it('refuses a file for another chain id, another treasury, or foreign inputs', () => {
    const p = proposal();
    expect(() => signPending(core, p, seedOf(1), { chainId: OTHER_CHAIN })).toThrow(/another chain/);
    expect(() => checkPending(core, p, { chainId: CHAIN, treasury: treasury(2, 4) })).toThrow(/another multisig/);
    // An input that spends the signer's own single-key coin: signing it would hand the coin away.
    const mine = core.keyFromSeed(seedOf(1));
    const foreign: Pending = { ...p, spent: [{ amount: 1_000_000_000n, lockType: LOCK_MLDSA65, lockData: mine.lockData }] };
    expect(() => signPending(core, foreign, seedOf(1), { chainId: CHAIN })).toThrow(/does not spend an output of this multisig/);
    expect(foreign.signatures.size).toBe(0);
    // A spent line missing.
    expect(() => parsePending(core, serializePending(p).replace(/^spent .*\n/m, ''))).toThrow(/one spent line per input/);
    // Outputs above the inputs.
    const greedy: Pending = { ...p, spent: [{ ...p.spent[0]!, amount: 1n }] };
    expect(() => checkPending(core, greedy, { chainId: CHAIN })).toThrow(/larger than the inputs/);
  });

  it('ignores signatures that do not verify and refuses damaged indexes', () => {
    const p = proposal();
    signPending(core, p, seedOf(1), { chainId: CHAIN });
    const good = p.signatures.get('0:0')!;
    const bad = Uint8Array.from(good);
    bad[10] = bad[10]! ^ 1;
    p.signatures.set('0:1', bad); // key 1's place holds a damaged signature
    expect(validSignatures(core, p, 0).map((s) => s.index)).toEqual([0]);
    expect(() => finishPending(core, p)).toThrow(/1 of 2 signatures/);
    // Key 0's signature moved to key 2's place does not count for key 2.
    p.signatures.set('0:2', good);
    expect(signedCount(core, p)).toBe(1);
    // Key 1 signs: its real signature replaces the damaged one.
    expect(signPending(core, p, seedOf(2), { chainId: CHAIN })).toBe(1);
    expect(signedCount(core, p)).toBe(2);
    p.signatures.set('0:7', good);
    expect(() => finishPending(core, p)).toThrow(/names key 7/);
  });

  it('combines copies signed on different machines', () => {
    const base = serializePending(proposal());
    const a = parsePending(core, base);
    const b = parsePending(core, base);
    signPending(core, a, seedOf(1), { chainId: CHAIN });
    signPending(core, b, seedOf(2), { chainId: CHAIN });
    const merged = mergePending(core, a, b);
    expect(signedCount(core, merged)).toBe(2);
    expect(() => finishPending(core, merged)).not.toThrow();
    expect(() => mergePending(core, a, proposal(2, 4))).toThrow(/not the same proposal/);
  });

  it('refuses a pending file whose transaction is not canonical', () => {
    const text = serializePending(proposal());
    const txHex = /^tx (\S+)$/m.exec(text)![1]!;
    expect(() => parsePending(core, text.replace(txHex, txHex.replace(/^01/, '02')))).toThrow(/version/);
    expect(() => parsePending(core, text.replace(txHex, txHex + '00'))).toThrow(/chain's encoding/);
  });
});
