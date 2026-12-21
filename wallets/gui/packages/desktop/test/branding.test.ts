// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Branding rules of the wallet's source tree:
 * - no file names the project this wallet derives from (only the repository's root NOTICE may, and
 *   the Apache-2.0 LICENSE text is kept as received). The names are checked by SHA-256 of each
 *   word, so this test does not name them either;
 * - colours come from the theme variables only: the renderer's copy of the theme equals the
 *   repository's assets/theme/neu-theme.css (plus the wallets' light page), and no stylesheet or component hard-codes a colour;
 * - the app icon and the UI images are the repository's own assets.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ID, PRODUCT_NAME } from '../src/shared/brand';

const pkg = resolve(__dirname, '..');
const wallet = resolve(pkg, '..', '..');
const repo = resolve(wallet, '..', '..');

/** SHA-256 of the lower-case words that must not appear. */
const DENIED = new Set([
  '8bfed9156707d361dfe2828fbf7d5c937a41ffd7b162b99bf6195f43d4211192',
  '049ff1efdd9c39df16bce292b3362e48dd2bb6df480d3113695fecc92c1bdbeb',
  '0c56d1a2660ff6136250af45258b3806fe2f269a5cc1fd3ef9972ecfacb9bd5e',
  '18c811f34d7969e287d0c1ea94e4cf93ccb26131312e3ccf9021037e050d9e7c',
]);
const TEXT = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js', '.json', '.md', '.css', '.html', '.yml', '.yaml', '.ps1', '.plist', '.txt', '']);
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', 'release', '.vite', '.dev-app']);

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...files(p));
    } else out.push(p);
  }
  return out;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('branding', () => {
  it('is NeuralBlock Wallet', () => {
    expect(PRODUCT_NAME).toBe('NeuralBlock Wallet');
    expect(APP_ID).toBe('org.neuralblock.wallet');
    expect(readFileSync(join(pkg, 'electron-builder.yml'), 'utf8')).toMatch(/productName: NeuralBlock Wallet/);
  });

  it('names no upstream project outside NOTICE and LICENSE', () => {
    const hits: string[] = [];
    for (const f of files(wallet)) {
      const rel = relative(wallet, f);
      if (rel === 'LICENSE' || !TEXT.has(extname(f)) || rel.endsWith('package-lock.json')) continue;
      const words = readFileSync(f, 'utf8').toLowerCase().match(/[a-z0-9]+/g) ?? [];
      if (words.some((w) => DENIED.has(sha(w)))) hits.push(rel);
    }
    expect(hits).toEqual([]);
  });

  it('uses the repository theme and no hard-coded colours', () => {
    // The copy is the web wallet's (the web wallet: src/theme/neu-theme.css at d1b8efb): the repository theme's tokens, every
    // one with the same value, plus --nb-bg-light (#f9fbf7), the light page both wallets use.
    const tokens = (css: string) => {
      const root = /:root\s*\{([^}]*)\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1] ?? '';
      return Object.fromEntries([...root.matchAll(/(--nb-[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1] ?? '', (m[2] ?? '').trim()]));
    };
    const copy = tokens(readFileSync(join(pkg, 'src/renderer/styles/neu-theme.css'), 'utf8'));
    const theme = tokens(readFileSync(join(repo, 'assets/theme/neu-theme.css'), 'utf8'));
    expect(Object.keys(theme).length).toBeGreaterThan(10);
    expect(copy).toEqual({ ...theme, '--nb-bg-light': '#f9fbf7' });
    // Comments may name colours (the web wallet's stylesheet documents its token roles); rules may not.
    const colour = /#[0-9a-fA-F]{3,8}\b|rgba?\(/;
    const offenders = files(join(pkg, 'src/renderer'))
      .filter((f) => ['.css', '.tsx', '.ts'].includes(extname(f)) && !f.endsWith('neu-theme.css'))
      .filter((f) => colour.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')))
      .map((f) => relative(pkg, f));
    expect(offenders).toEqual([]);
  });

  it('ships the repository\'s logo and wordmark unchanged', () => {
    const same = (a: string, b: string) => expect(sha(readFileSync(a).toString('binary'))).toBe(sha(readFileSync(b).toString('binary')));
    same(join(pkg, 'branding/icon.png'), join(repo, 'assets/neu-black.png'));
    same(join(pkg, 'src/renderer/assets/neu-spread.png'), join(repo, 'assets/neu-spread.png'));
    same(join(pkg, 'src/renderer/assets/neuralblock-logo.png'), join(repo, 'assets/neu-black.png'));
  });
});
