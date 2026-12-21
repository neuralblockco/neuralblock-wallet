import { describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, toHex } from '@neuralblock/core';
import { coreKeystore, normalizePhrase, verificationPositions } from '../keystore/phrase.js';
import { openPreReleaseWallet, preReleaseKeySeed } from '../keystore/pre-release.js';
import { sealPreReleaseWallet } from './pre-release-fixture.js';
import { MESSAGE_TAG, messageHash, signMessage, verifyMessage } from '../message.js';
import { coinId, planSpend, signSpend, singleSpendBytes, type Coin } from '../spend.js';
import { decodeTx } from '../txcodec.js';
import { formatUnits, parseUnits } from '../units.js';
import { formatPaymentUri, parsePaymentUri } from '../uri.js';
import { CHAIN, core, seedOf } from './helpers.js';

const key = (b: number) => core.keyFromSeed(seedOf(b));
const addr = (b: number) => core.address('testnet', { lockType: LOCK_MLDSA65, lockData: key(b).lockData });
const coin = (b: number, amount: bigint, lockSeed = 1, extra: Partial<Coin> = {}): Coin => ({
  txid: b.toString(16).padStart(2, '0').repeat(32),
  vout: 0,
  amount,
  lock: toHex(key(lockSeed).lockData),
  confirmed: true,
  height: 10,
  coinbase: false,
  ...extra,
});

describe('units', () => {
  it('formats and parses NEU, mNEU and base units', () => {
    expect(formatUnits(123_456_789n, 'NEU')).toBe('1.23456789');
    expect(formatUnits(123_456_789n, 'mNEU')).toBe('1234.56789');
    expect(formatUnits(123_456_789n, 'base', { group: true })).toBe('123,456,789');
    expect(parseUnits('1.5', 'NEU')).toBe(150_000_000n);
    expect(parseUnits('1.5', 'mNEU')).toBe(150_000n);
    expect(parseUnits('16023', 'base')).toBe(16_023n);
    expect(() => parseUnits('1.5', 'base')).toThrow();
    expect(() => parseUnits('0.123456', 'mNEU')).toThrow();
  });
});

describe('neu: payment URIs', () => {
  it('round trips address, amount, label and message', () => {
    const uri = formatPaymentUri({ address: addr(1), amount: 250_000_000n, label: 'Café & co', message: 'invoice 7' });
    expect(uri).toBe(`neu:${addr(1)}?amount=2.5&label=Caf%C3%A9%20%26%20co&message=invoice%207`);
    expect(parsePaymentUri(uri)).toMatchObject({ address: addr(1), network: 'testnet', amount: 250_000_000n, label: 'Café & co', message: 'invoice 7' });
    expect(parsePaymentUri(`NEU:${addr(1)}`)).toMatchObject({ address: addr(1) });
  });

  it('refuses malformed URIs and required parameters it does not know', () => {
    expect(() => parsePaymentUri('bitcoin:abc')).toThrow();
    expect(() => parsePaymentUri(`neu:${addr(1)}?amount=1.123456789`)).toThrow(/amount/);
    expect(() => parsePaymentUri(`neu:${addr(1)}?req-escrow=1`)).toThrow(/req-escrow/);
    expect(parsePaymentUri(`neu:${addr(1)}?foo=bar`).extra).toEqual({ foo: 'bar' });
  });
});

describe('signed messages', () => {
  it('signs with an address key and verifies against the address', () => {
    const { address, signature } = signMessage(core, 'testnet', seedOf(3), 'I control this address');
    expect(address).toBe(addr(3));
    expect(verifyMessage(core, 'testnet', address, 'I control this address', signature)).toBe(true);
    expect(verifyMessage(core, 'testnet', address, 'I control this addresS', signature)).toBe(false);
    expect(verifyMessage(core, 'testnet', addr(4), 'I control this address', signature)).toBe(false);
    expect(verifyMessage(core, 'mainnet', address, 'I control this address', signature)).toBe(false);
    expect(verifyMessage(core, 'testnet', address, 'I control this address', 'AAAA')).toBe(false);
  });

  it('hashes with the domain tag and the network prefix', () => {
    expect(MESSAGE_TAG).toBe('NeuralBlock signed message v1');
    expect(toHex(messageHash('testnet', 'x'))).not.toBe(toHex(messageHash('mainnet', 'x')));
    expect(messageHash('testnet', '')).toHaveLength(32);
  });
});

describe('payments with coin control', () => {
  const change = { lockType: LOCK_MLDSA65, lockData: key(1).lockData };
  const coins = [coin(1, 300_000_000n), coin(2, 100_000_000n), coin(3, 50_000_000n), coin(4, 900_000_000n, 1, { coinbase: true, height: 5 })];

  it('takes the largest spendable coins by default and pays several recipients', () => {
    const p = planSpend(core, { network: 'testnet', coins, tipHeight: 100, recipients: [{ address: addr(7), amount: 200_000_000n }, { address: addr(8), amount: 50_000_000n }], change });
    expect(p.inputs.map(coinId)).toEqual([coinId(coins[0]!)]); // the immature coinbase is not used
    expect(p.outputs).toHaveLength(3);
    expect(p.fee).toBe(BigInt(Math.max(10_000, singleSpendBytes(1, 3))));
    const signed = signSpend(core, p, CHAIN, () => seedOf(1));
    expect(signed.length).toBe(p.size);
    expect(decodeTx(core, signed).inputs[0]!.witness.length).toBe(1952 + 3309);
  });

  it('spends exactly the selected coins and folds dust change into the fee', () => {
    const p = planSpend(core, { network: 'testnet', coins, tipHeight: 100, recipients: [{ address: addr(7), amount: 149_985_000n }], change, selected: [coinId(coins[1]!), coinId(coins[2]!)] });
    expect(p.inputs.map(coinId).sort()).toEqual([coinId(coins[1]!), coinId(coins[2]!)].sort());
    expect(p.change).toBe(0n);
    expect(p.fee).toBe(15_000n);
  });

  it('refuses unspendable selections, small outputs, low rates and oversize payments', () => {
    const base = { network: 'testnet' as const, coins, tipHeight: 100, change };
    expect(() => planSpend(core, { ...base, recipients: [{ address: addr(7), amount: 1n }] })).toThrow(/16023/);
    expect(() => planSpend(core, { ...base, recipients: [{ address: addr(7), amount: 100_000n }], selected: [coinId(coins[3]!)] })).toThrow(/not spendable/);
    expect(() => planSpend(core, { ...base, recipients: [{ address: addr(7), amount: 100_000n }], feePerByte: 0n })).toThrow(/at least 1/);
    const many = Array.from({ length: 30 }, (_, i) => coin(i + 20, 1_000_000n));
    expect(() => planSpend(core, { ...base, coins: many, recipients: [{ address: addr(7), amount: 25_000_000n }] })).toThrow(/100000-byte limit/);
  });

  it('pays the fee rate chosen', () => {
    const p = planSpend(core, { network: 'testnet', coins, tipHeight: 100, recipients: [{ address: addr(7), amount: 1_000_000n }], change, feePerByte: 5n });
    expect(p.fee).toBe(BigInt(p.size) * 5n);
  });
});

describe('recovery phrase (the shared keystore) and pre-release wallets', () => {
  it('makes 24-word phrases and wallets of the shared derivation', () => {
    const k = coreKeystore(core);
    const p = k.newPhrase();
    expect(p.split(' ')).toHaveLength(24);
    expect(k.final).toBe(true);
    expect(k.validatePhrase(`  ${p.toUpperCase()}  `)).toBe(true);
    expect(k.validatePhrase(p.split(' ').slice(0, 23).concat('notaword').join(' '))).toBe(false);
    expect(k.validatePhrase(p.split(' ').slice(0, 12).join(' '))).toBe(false);
    const w = k.walletFromPhrase(normalizePhrase(p), { network: 'testnet', name: 'T' });
    expect(w.next).toEqual({ receive: 1, change: 0 });
    expect(k.phraseOf(w)).toBe(p);
    const pos = verificationPositions(4);
    expect(new Set(pos).size).toBe(4);
    expect(pos.every((n) => n >= 1 && n <= 24)).toBe(true);
  });

  it('opens a pre-release wallet and derives its provisional keys; a wrong password or an edited header fails', async () => {
    const master = new Uint8Array(32).fill(5);
    const f = await sealPreReleaseWallet({ master, imported: [seedOf(9)] }, { network: 'testnet', password: 'pw' });
    expect(JSON.stringify(f)).not.toContain(toHex(master));
    const s = await openPreReleaseWallet(f, 'pw');
    expect(toHex(s.master!)).toBe(toHex(master));
    expect(toHex(s.imported[0]!)).toBe(toHex(seedOf(9)));
    expect(toHex(preReleaseKeySeed(master, 0))).not.toBe(toHex(preReleaseKeySeed(master, 1)));
    await expect(openPreReleaseWallet(f, 'nope')).rejects.toThrow(/wrong password/);
    await expect(openPreReleaseWallet({ ...f, network: 'mainnet' }, 'pw')).rejects.toThrow(/wrong password/);
  });
});
