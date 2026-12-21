/**
 * The string catalogue. Every text the app shows goes through `tr(text, vars)`: the English text is the key (as with
 * gettext), `{name}` marks a value. A language is one file in `i18n/` mapping each English text of `i18n/en.ts` to its
 * translation; a text missing from it shows in English. `en.ts` lists every text (a test checks that each `tr('…')` of
 * the source is in it), so a translator has the complete list.
 */
import { EN } from './i18n/en';
import { ZH } from './i18n/zh';

export type Catalogue = Readonly<Record<string, string>>;

/** Languages with a catalogue (Options → Language). A new language: add its file and a line here. */
export const CATALOGUES: Record<string, { name: string; texts: Catalogue }> = {
  en: { name: 'English', texts: Object.fromEntries(EN.map((s: string) => [s, s])) },
  zh: { name: '中文（简体）', texts: ZH },
};

let current: Catalogue = CATALOGUES['en']!.texts;

export function setLanguage(code: string): void {
  current = CATALOGUES[code]?.texts ?? CATALOGUES['en']!.texts;
}

/** The text in the current language, with `{name}` replaced by `vars.name`. */
export function tr(text: string, vars?: Record<string, string | number | bigint | boolean | null | undefined>): string {
  const s = current[text] ?? text;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}
