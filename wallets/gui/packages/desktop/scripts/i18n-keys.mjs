// Lists every tr('…') text of src/ and writes src/shared/i18n/en.ts (node scripts/i18n-keys.mjs; --check: only
// compare, exit 1 when en.ts is not up to date). test/i18n.test.ts runs the check.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const OUT = join(src, 'shared', 'i18n', 'en.ts');

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && p !== OUT ? [p] : [];
  });
}

/** The texts of tr('…') calls (single-quoted literal first argument). */
export function keysOf(text) {
  const out = [];
  const re = /\btr\('((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(text))) out.push(JSON.parse(`"${m[1].replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`));
  return out;
}

export function allKeys() {
  return [...new Set(files(src).flatMap((f) => keysOf(readFileSync(f, 'utf8'))))].sort();
}

export function enFile(keys) {
  return [
    '/**',
    " * English: every text of the app (the keys of every other language's file). Generated from the source's tr('…')",
    ' * calls by scripts/i18n-keys.mjs; test/i18n.test.ts fails when a text is missing.',
    ' */',
    'export const EN: readonly string[] = [',
    ...keys.map((k) => `  ${JSON.stringify(k)},`),
    '];',
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = enFile(allKeys());
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text) {
      console.error('src/shared/i18n/en.ts is not up to date: run node scripts/i18n-keys.mjs');
      process.exit(1);
    }
  } else writeFileSync(OUT, text);
}
