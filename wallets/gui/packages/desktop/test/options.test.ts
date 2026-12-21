/** Options validation, the update manifest's signature, the payment-request link of the renderer. */
import { describe, expect, it } from 'vitest';
import { toHex } from '@neuralblock/core';
import { canonicalJson, parsePaymentUri, sha256Bytes } from '@neuralblock/gui-core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { DEFAULT_OPTIONS } from '../src/shared/options';
import { checkOptions } from '../src/main/services/options';
import { checkForUpdate, isNewer, verifyManifest } from '../src/main/services/update';
import { paymentUri, readPaymentUri, toCsv } from '../src/renderer/lib/format';

const core = await loadCoreFromFile();

describe('options', () => {
  it('accepts the defaults and refuses bad values', () => {
    expect(checkOptions(structuredClone(DEFAULT_OPTIONS))).toBeTruthy();
    expect(DEFAULT_OPTIONS.updateCheck).toBe(false);
    expect(DEFAULT_OPTIONS.consoleRestricted).toBe(false);
    const bad = (patch: object) => () => checkOptions({ ...structuredClone(DEFAULT_OPTIONS), ...patch });
    expect(bad({ network: 'moon' })).toThrow();
    expect(bad({ ports: { p2p: 70_000, rpc: 0, work: 0 } })).toThrow(/ports/);
    expect(bad({ external: { url: 'http://192.168.1.5:7352', cookieFile: '' } })).toThrow(/this computer only/);
    expect(checkOptions({ ...structuredClone(DEFAULT_OPTIONS), external: { url: 'https://node.example:7352', cookieFile: '/x/.cookie' } })).toBeTruthy();
    expect(bad({ addNodes: ['no-port'] })).toThrow(/host:port/);
    expect(bad({ proxy: 'ftp://x:1' })).toThrow(/proxy/);
  });
});

describe('update check', () => {
  const seed = new Uint8Array(32).fill(11);
  const key = toHex(core.keyFromSeed(seed).publicKey);
  const body = { version: '0.2.0', notes: 'fixes' };
  const manifest = { ...body, signature: toHex(core.sign(seed, sha256Bytes(canonicalJson(body)))) };

  it('compares versions and checks the release signature', async () => {
    expect(isNewer('0.2.0', '0.1.9')).toBe(true);
    expect(isNewer('0.1.0', '0.1.0')).toBe(false);
    expect(verifyManifest(core, manifest, key)).toBe(true);
    expect(verifyManifest(core, { ...manifest, version: '9.9.9' }, key)).toBe(false);
    const fetchOk = (async () => new Response(JSON.stringify(manifest))) as unknown as typeof fetch;
    expect(await checkForUpdate(core, '0.1.0', { fetch: fetchOk, url: 'https://x', publicKey: key })).toMatchObject({ checked: true, newer: true, latest: '0.2.0' });
    expect(await checkForUpdate(core, '0.1.0', {})).toMatchObject({ checked: false, reason: expect.stringContaining('no release key') });
    expect(await checkForUpdate(core, '0.1.0', { publicKey: key })).toMatchObject({ checked: false, reason: expect.stringContaining('manifest URL') });
    expect(await checkForUpdate(core, '0.1.0', { publicKey: key, url: 'http://x', fetch: fetchOk })).toMatchObject({ checked: false, reason: expect.stringContaining('https') });
    expect(await checkForUpdate(core, '0.2.0', { fetch: fetchOk, url: 'https://x', publicKey: key })).toMatchObject({ checked: true, newer: false });
  });
});

describe('payment-request links in the renderer', () => {
  const addr = 'tneu1q' + 'q'.repeat(57);
  it('agrees with the core', () => {
    const uri = paymentUri(addr, '250000000', 'Rent & co', 'May');
    expect(uri).toBe(`neu:${addr}?amount=2.5&label=Rent%20%26%20co&message=May`);
    expect(readPaymentUri(uri)).toEqual({ address: addr, amountBase: '250000000', label: 'Rent & co', message: 'May' });
    expect(parsePaymentUri(uri)).toMatchObject({ amount: 250_000_000n, label: 'Rent & co' });
    expect(readPaymentUri(`neu:${addr}?req-x=1`)).toBeNull();
  });
  it('writes CSV with quoting', () => {
    expect(toCsv(['a', 'b'], [['x,y', 'say "hi"']])).toBe('a,b\r\n"x,y","say ""hi"""\r\n');
  });
});
