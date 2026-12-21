/** The user-data folder of an earlier build is copied into the new one once, and left as it was. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MARKER, migrateUserData } from '../src/main/migrate';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function appData(): string {
  const d = mkdtempSync(join(tmpdir(), 'nbg-mig-'));
  dirs.push(d);
  return d;
}

function put(file: string, text: string): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

/** A fake folder of the first release: a wallet, a signer, options, node data. */
function oldFolder(root: string, name = 'NEU GUI Wallet'): string {
  const old = join(root, name);
  put(join(old, 'wallets', '04524f3fba3a5ed3.neuwallet'), '{"fake":"vault"}');
  put(join(old, 'wallets', '04524f3fba3a5ed3.meta.json'), '{"version":1}');
  put(join(old, 'wallets', '04524f3fba3a5ed3.index.json'), '{}');
  put(join(old, 'signers', 's1.json'), '{}');
  put(join(old, 'settings', 'options.json'), JSON.stringify({ network: 'testnet', dataDir: '' }));
  put(join(old, 'node', 'testnet', 'lanes', 'root.lane'), 'lane');
  return old;
}

function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      if (f.isDirectory()) walk(join(d, f.name), `${rel}${f.name}/`);
      else out.push(`${rel}${f.name}:${readFileSync(join(d, f.name), 'utf8')}`);
    }
  };
  walk(dir, '');
  return out.sort();
}

describe('user-data migration', () => {
  it('copies an earlier folder into the new one, leaves the earlier one untouched, and runs once', () => {
    const root = appData();
    const old = oldFolder(root);
    const before = snapshot(old);
    const target = join(root, 'NeuralBlock Wallet');
    const lines: string[] = [];
    const r = migrateUserData(root, target, undefined, (l) => lines.push(l));
    expect(r).toMatchObject({ from: old, copied: ['wallets', 'signers', 'settings'], nodeDataDir: join(old, 'node') });
    expect(readFileSync(join(target, 'wallets', '04524f3fba3a5ed3.neuwallet'), 'utf8')).toBe('{"fake":"vault"}');
    expect(existsSync(join(target, 'wallets', '04524f3fba3a5ed3.meta.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(target, 'settings', 'options.json'), 'utf8')).dataDir).toBe(join(old, 'node'));
    expect(existsSync(join(target, 'node'))).toBe(false);
    expect(existsSync(join(target, MARKER))).toBe(true);
    expect(lines[0]).toMatch(/left as it was/);
    expect(snapshot(old)).toEqual(before);
    // Once: a wallet removed in the new folder is not copied back.
    rmSync(join(target, 'wallets', '04524f3fba3a5ed3.neuwallet'));
    expect(migrateUserData(root, target)).toBeNull();
    expect(existsSync(join(target, 'wallets', '04524f3fba3a5ed3.neuwallet'))).toBe(false);
  });

  it('never overwrites a file the new folder already has', () => {
    const root = appData();
    oldFolder(root);
    const target = join(root, 'NeuralBlock Wallet');
    put(join(target, 'wallets', '04524f3fba3a5ed3.neuwallet'), 'newer');
    put(join(target, 'settings', 'options.json'), JSON.stringify({ network: 'mainnet', dataDir: '/custom' }));
    migrateUserData(root, target);
    expect(readFileSync(join(target, 'wallets', '04524f3fba3a5ed3.neuwallet'), 'utf8')).toBe('newer');
    expect(existsSync(join(target, 'wallets', '04524f3fba3a5ed3.meta.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(target, 'settings', 'options.json'), 'utf8'))).toEqual({ network: 'mainnet', dataDir: '/custom' });
  });

  it('takes the first earlier folder that has data, and does nothing on a first install', () => {
    const root = appData();
    mkdirSync(join(root, 'NEU GUI Wallet', 'settings'), { recursive: true }); // no wallet: skipped
    oldFolder(root, 'NEU Treasury');
    const target = join(root, 'NeuralBlock Wallet');
    expect(migrateUserData(root, target)?.from).toBe(join(root, 'NEU Treasury'));
    const fresh = appData();
    expect(migrateUserData(fresh, join(fresh, 'NeuralBlock Wallet'))).toBeNull();
    expect(existsSync(join(fresh, 'NeuralBlock Wallet'))).toBe(false);
  });
});
