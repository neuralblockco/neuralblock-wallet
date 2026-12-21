/** The string catalogue: every tr('…') text is in English's list, and a language file changes what tr returns. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain ES module script
import { allKeys, enFile } from '../scripts/i18n-keys.mjs';
import { CATALOGUES, setLanguage, tr } from '../src/shared/i18n';

describe('i18n', () => {
  it('lists every text of the source in en.ts', () => {
    const keys = allKeys() as string[];
    expect(keys.length).toBeGreaterThan(500);
    expect(readFileSync(join(__dirname, '../src/shared/i18n/en.ts'), 'utf8')).toBe(enFile(keys));
  });

  it('translates every text into Chinese, keeping its values', () => {
    const en = Object.keys(CATALOGUES['en']!.texts);
    const zh = CATALOGUES['zh']!.texts;
    expect(en.filter((s) => !(s in zh))).toEqual([]);
    expect(Object.keys(zh).filter((s) => !en.includes(s))).toEqual([]);
    // Every value stays, except one that only adds an English plural ending ("block{1}", "need{2}").
    const plural = (s: string, v: string) => new RegExp(`[a-z]\\${v.slice(0, -1)}\\}`).test(s);
    for (const s of en) {
      for (const v of s.match(/\{\d+\}/g) ?? []) if (!plural(s, v)) expect(zh[s], s).toContain(v);
      for (const v of zh[s]!.match(/\{\d+\}/g) ?? []) expect(s, zh[s]).toContain(v);
    }
    setLanguage('zh');
    expect(tr('Send NEU')).toBe('发送 NEU');
    expect(tr('Synced · {0}', { 0: '1,204' })).toBe('已同步 · 1,204');
    setLanguage('en');
  });

  it('replaces values and falls back to English', () => {
    expect(tr('Synced · {0}', { 0: '1,204' })).toBe('Synced · 1,204');
    CATALOGUES['xx'] = { name: 'Test', texts: { 'Send NEU': 'NEU senden' } };
    setLanguage('xx');
    expect(tr('Send NEU')).toBe('NEU senden');
    expect(tr('Receive')).toBe('Receive');
    setLanguage('en');
    delete CATALOGUES['xx'];
  });
});
