import { describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, toHex } from '@neuralblock/core';
import { checkPending, signedCount } from '../pending.js';
import { balances, buildProposal, select, spendable } from '../propose.js';
import {
  COINBASE_MATURITY,
  DUST,
  FEE,
  MAX_TX_BYTES,
  formatAmount,
  maxInputs,
  parseAmount,
  signedTxBytes,
  unsignedTxBytes,
  witnessBytes,
} from '../rules.js';
import { decodeUnsignedTx } from '../txcodec.js';
import { CHAIN, core, seedOf, treasury, utxo } from './helpers.js';

const to = core.address('testnet', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(seedOf(50)).lockData });

describe('rules', () => {
  it('witness sizes follow 2 + m (1 + 1,952 + 3,309 + 32 depth)', () => {
    expect(witnessBytes(1, 1)).toBe(2 + 5262);
    expect(witnessBytes(2, 3)).toBe(2 + 2 * (5262 + 64));
    expect(witnessBytes(16, 100)).toBe(2 + 16 * (5262 + 32 * 7));
    expect(maxInputs(2, 3, 2)).toBe(9);
    expect(maxInputs(16, 100, 1)).toBe(1);
    expect(signedTxBytes(unsignedTxBytes(1, 1), 1, 16, 100)).toBeLessThanOrEqual(MAX_TX_BYTES);
  });

  it('amounts parse and format as the CLI does', () => {
    expect(parseAmount('1')).toBe(100_000_000n);
    expect(parseAmount('.5')).toBe(50_000_000n);
    expect(parseAmount('1.')).toBe(100_000_000n);
    expect(parseAmount('0.00000001')).toBe(1n);
    expect(() => parseAmount('1.000000001')).toThrow();
    expect(() => parseAmount('-1')).toThrow();
    expect(() => parseAmount('')).toThrow();
    expect(formatAmount(100_000_000n)).toBe('1');
    expect(formatAmount(100_000_001n)).toBe('1.00000001');
    expect(formatAmount(50_000_000n)).toBe('0.5');
  });
});

describe('selection and proposals (the CLI\'s select and Pending::pay)', () => {
  it('takes the largest outputs first, outpoints breaking ties, and folds dust change into the fee', () => {
    const s = select([utxo(1, 5n), utxo(3, 100n), utxo(2, 100n)], 150n, 10n);
    expect(s.inputs.map((u) => u.txid.slice(0, 2))).toEqual(['02', '03']);
    expect(s.change).toBe(0n); // 40 < DUST
    expect(s.fee).toBe(50n);
    const big = select([utxo(1, 10n * DUST)], DUST, 0n);
    expect(big.change).toBe(9n * DUST);
  });

  it('pays the recipients first and the change back to the treasury, with fee max(FEE, size)', () => {
    const d = treasury(2, 3);
    const p = buildProposal(core, { descriptor: d, network: 'testnet', chainId: CHAIN, utxos: [utxo(4, 1_000_000_000n)], payments: [{ to, amount: 300_000_000n }], tipHeight: 100 });
    const tx = decodeUnsignedTx(core, p.tx);
    expect(tx.outputs).toHaveLength(2);
    expect(tx.outputs[0]!.amount).toBe(300_000_000n);
    expect(tx.outputs[1]!.lockType).toBe(4);
    const size = signedTxBytes(p.tx.length, 1, 2, 3);
    const fee = 1_000_000_000n - 300_000_000n - tx.outputs[1]!.amount;
    expect(fee).toBe(size > Number(FEE) ? BigInt(size) : FEE);
    expect(signedCount(core, p)).toBe(0);
    expect(() => checkPending(core, p, { chainId: CHAIN, treasury: d })).not.toThrow();
  });

  it('a higher fee rate pays size x rate', () => {
    const d = treasury(2, 3);
    const p = buildProposal(core, { descriptor: d, network: 'testnet', chainId: CHAIN, utxos: [utxo(4, 1_000_000_000n)], payments: [{ to, amount: 300_000_000n }], tipHeight: 100, feePerByte: 3n });
    const tx = decodeUnsignedTx(core, p.tx);
    const fee = 1_000_000_000n - 300_000_000n - tx.outputs[1]!.amount;
    expect(fee).toBe(BigInt(signedTxBytes(p.tx.length, 1, 2, 3)) * 3n);
  });

  it('refuses amounts under MIN_OUTPUT, addresses of another network and too many recipients', () => {
    const d = treasury(2, 3);
    const base = { descriptor: d, network: 'testnet' as const, chainId: CHAIN, utxos: [utxo(4, 1_000_000_000n)], tipHeight: 100 };
    expect(() => buildProposal(core, { ...base, payments: [{ to, amount: 16_022n }] })).toThrow(/below 16023/);
    expect(() => buildProposal(core, { ...base, payments: [{ to: to.replace(/^tneu/, 'neu'), amount: 100_000n }] })).toThrow();
    expect(() => buildProposal(core, { ...base, payments: [] })).toThrow(/recipients/);
  });

  it('refuses a proposal whose signed size passes MAX_TX_BYTES (many small inputs, large m)', () => {
    const d = treasury(2, 3);
    const utxos = Array.from({ length: 12 }, (_, i) => utxo(i + 1, 100_000_000n));
    // 9.5 NEU needs 10 inputs of 10,656 witness bytes each: over 100,000 bytes.
    expect(() =>
      buildProposal(core, { descriptor: d, network: 'testnet', chainId: CHAIN, utxos, payments: [{ to, amount: 950_000_000n }], tipHeight: 100 }),
    ).toThrow(/more than one transaction holds/);
    // 8 NEU fits in 9 inputs.
    const ok = buildProposal(core, { descriptor: d, network: 'testnet', chainId: CHAIN, utxos, payments: [{ to, amount: 800_000_000n }], tipHeight: 100 });
    expect(decodeUnsignedTx(core, ok.tx).inputs.length).toBeLessThanOrEqual(9);
  });

  it('spends only confirmed outputs and coinbase outputs after 200 blocks', () => {
    const list = [utxo(1, 1000n, { coinbase: true, height: 100 }), utxo(2, 2000n, { confirmed: false, height: undefined }), utxo(3, 3000n)];
    expect(spendable(list, 100 + COINBASE_MATURITY - 2).map((u) => u.amount)).toEqual([3000n]);
    expect(spendable(list, 100 + COINBASE_MATURITY - 1).map((u) => u.amount)).toEqual([1000n, 3000n]);
    expect(balances(list, 100)).toEqual({ spendable: 3000n, pending: 3000n });
  });

  it('builds the same transaction for the same inputs (reproducible across signers)', () => {
    const args = { descriptor: treasury(2, 3), network: 'testnet' as const, chainId: CHAIN, utxos: [utxo(9, 5_000_000_000n), utxo(8, 5_000_000_000n)], payments: [{ to, amount: 6_000_000_000n }], tipHeight: 100 };
    expect(toHex(buildProposal(core, args).tx)).toBe(toHex(buildProposal(core, { ...args, utxos: [...args.utxos].reverse() }).tx));
  });
});
