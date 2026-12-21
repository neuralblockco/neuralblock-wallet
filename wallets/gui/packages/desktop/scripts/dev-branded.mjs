#!/usr/bin/env node
/**
 * `npm run dev:branded`: the development run under NeuralBlock Wallet's own name and icon on macOS.
 *
 * The Dock's hover name and the first menu's title come from the running bundle's Info.plist, which in a plain
 * `npm run dev` is Electron.app's. This copies Electron.app to .dev-app/NeuralBlock Wallet.app, patches its
 * Info.plist (CFBundleName, CFBundleDisplayName, CFBundleIdentifier, CFBundleIconFile) and puts an .icns made from
 * branding/icon.png (the repository's assets/neu-black.png) in it, then starts electron-vite with
 * ELECTRON_EXEC_PATH pointing at that copy. The copy is remade when the installed Electron changes.
 * Elsewhere than macOS it is the ordinary `electron-vite dev`.
 */
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'NeuralBlock Wallet';
const BUNDLE_ID = 'org.neuralblock.wallet.dev';
const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const require = createRequire(join(pkg, 'package.json'));
const env = { ...process.env };

if (process.platform === 'darwin') {
  const electronDir = dirname(require.resolve('electron/package.json'));
  const version = JSON.parse(readFileSync(join(electronDir, 'package.json'), 'utf8')).version;
  const source = join(electronDir, 'dist', 'Electron.app');
  if (!existsSync(source)) throw new Error('Electron is not downloaded: run `node node_modules/electron/install.js` in wallets/gui');
  const devDir = join(pkg, '.dev-app');
  const app = join(devDir, `${NAME}.app`);
  const stamp = join(devDir, 'electron-version');
  const fresh = !existsSync(app) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== version;
  if (fresh) {
    rmSync(devDir, { recursive: true, force: true });
    mkdirSync(devDir, { recursive: true });
    // Copy with symlinks kept (the frameworks inside the bundle use them).
    execFileSync('cp', ['-R', source, app]);
    // The icon: an .iconset of the sizes macOS wants, from the 1024 px NB logo, then iconutil.
    const iconset = join(devDir, 'neuralblock.iconset');
    mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const px = size * scale;
        const out = join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`);
        execFileSync('sips', ['-z', String(px), String(px), join(pkg, 'branding', 'icon.png'), '--out', out], { stdio: 'ignore' });
      }
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(app, 'Contents', 'Resources', 'neuralblock.icns')]);
    rmSync(iconset, { recursive: true, force: true });
    const plist = join(app, 'Contents', 'Info.plist');
    const set = (key, value) => execFileSync('plutil', ['-replace', key, '-string', value, plist]);
    set('CFBundleName', NAME);
    set('CFBundleDisplayName', NAME);
    set('CFBundleIdentifier', BUNDLE_ID);
    set('CFBundleIconFile', 'neuralblock.icns');
    // The copy is unsigned after the edit: sign it ad hoc so macOS runs it.
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' });
    writeFileSync(stamp, version);
    console.log(`[dev:branded] made ${app}`);
  }
  env.ELECTRON_EXEC_PATH = join(app, 'Contents', 'MacOS', 'Electron');
}

const bin = join(pkg, 'node_modules', '.bin', 'electron-vite');
const cmd = existsSync(bin) ? bin : join(pkg, '..', '..', 'node_modules', '.bin', 'electron-vite');
const child = spawn(cmd, ['dev', ...process.argv.slice(2)], { cwd: pkg, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
