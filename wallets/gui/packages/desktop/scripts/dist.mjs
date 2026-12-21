// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Build and package NeuralBlock Wallet for the current OS.
 *
 *   node scripts/dist.mjs [--dir] [extra electron-builder args]
 *
 * 1. checks that the wallet core is built (wallets/core-js/nb_wasm.wasm) and stages it at
 *    resources/core/nb_wasm.wasm with its SHA-256 (electron-builder copies it to
 *    <resources>/nb_wasm.wasm, where the packaged app loads it);
 * 2. `electron-vite build`;
 * 3. electron-builder with electron-builder.yml and the signing plan of scripts/signing.mjs
 *    (unsigned unless NB_GUI_SIGN=1).
 * One package serves mainnet, testnet and regtest: each treasury carries its own network.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describePlan, signingPlan } from './signing.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(here, '..');
const require = createRequire(import.meta.url);

const signing = signingPlan(process.env, process.platform);
console.log(describePlan(signing));
if (signing.errors.length) process.exit(1);
const env = { ...signing.env };
const extra = process.argv.slice(2);
const dirOnly = extra.includes('--dir');
const passthrough = extra.filter((a) => a !== '--dir');

// 1. The wallet core.
const wasm = resolve(pkgDir, '..', '..', '..', 'core-js', 'nb_wasm.wasm');
if (!existsSync(wasm)) {
  console.error(`[dist] ${wasm} is missing: build it first (cd wallets/core-js && npm run wasm && npm run build)`);
  process.exit(1);
}
const staged = join(pkgDir, 'resources', 'core');
mkdirSync(staged, { recursive: true });
copyFileSync(wasm, join(staged, 'nb_wasm.wasm'));
const sha = createHash('sha256').update(readFileSync(wasm)).digest('hex');
writeFileSync(join(staged, 'nb_wasm.wasm.sha256'), `${sha}  nb_wasm.wasm\n`);
console.log(`[dist] wallet core staged, sha256 ${sha}`);

// 2. The embedded ledger node for this platform (built by the release scripts: cargo build --release -p nb-node).
const exe = process.platform === 'win32' ? 'nb-node.exe' : 'nb-node';
const nodeBin = process.env.NB_NODE_BIN ? resolve(process.env.NB_NODE_BIN) : resolve(pkgDir, '..', '..', '..', '..', 'node', 'target', 'release', exe);
const archDir = join(pkgDir, 'resources', 'bin', `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] ?? process.platform}-${process.arch}`);
/** The newest source file of the node (crates, the C reference, the manifests): the bundled nb-node must be newer. */
function newestNodeSource() {
  const roots = [resolve(pkgDir, '..', '..', '..', '..', 'node'), resolve(pkgDir, '..', '..', '..', '..', 'pow', 'ref')];
  let newest = { mtime: 0, path: '' };
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      if (name.name === 'target' || name.name.startsWith('.')) continue;
      const p = join(dir, name.name);
      if (name.isDirectory()) walk(p);
      else if (/\.(rs|toml|lock|c|h)$/.test(name.name)) {
        const m = statSync(p).mtimeMs;
        if (m > newest.mtime) newest = { mtime: m, path: p };
      }
    }
  };
  for (const r of roots) if (existsSync(r)) walk(r);
  return newest;
}

if (existsSync(nodeBin)) {
  // A stale node must never ship (an old binary lacks RPCs and flags the app uses): refuse a binary older than the
  // node's sources, unless NB_ALLOW_STALE_NODE=1 says this is on purpose.
  const newest = newestNodeSource();
  const built = statSync(nodeBin).mtimeMs;
  if (newest.mtime > built + 1000 && process.env.NB_ALLOW_STALE_NODE !== '1') {
    console.error(`[dist] ${nodeBin} (built ${new Date(built).toISOString()}) is older than the node's sources (${newest.path}, ${new Date(newest.mtime).toISOString()}): rebuild it (cd node && cargo build --release -p nb-node) or set NB_ALLOW_STALE_NODE=1`);
    process.exit(1);
  }
  mkdirSync(archDir, { recursive: true });
  copyFileSync(nodeBin, join(archDir, exe));
  if (process.platform !== 'win32') chmodSync(join(archDir, exe), 0o755);
  const nsha = createHash('sha256').update(readFileSync(nodeBin)).digest('hex');
  console.log(`[dist] nb-node staged from ${nodeBin}, sha256 ${nsha}`);
} else if (process.env.NB_GUI_ALLOW_NO_NODE === '1') {
  console.warn(`[dist] ${nodeBin} is missing: packaging WITHOUT the embedded node (NB_GUI_ALLOW_NO_NODE=1); the app then connects to a node of the user's`);
} else {
  console.error(`[dist] ${nodeBin} is missing: build it (cd node && cargo build --release -p nb-node), set NB_NODE_BIN, or NB_GUI_ALLOW_NO_NODE=1`);
  process.exit(1);
}

function runPackageBin(packageName, binName, args) {
  const manifestPath = require.resolve(`${packageName}/package.json`);
  const manifest = require(manifestPath);
  const relativeBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[binName];
  if (!relativeBin) throw new Error(`${packageName} does not provide ${binName}`);
  const binPath = resolve(dirname(manifestPath), relativeBin);
  console.log(`[dist] ${binName} ${args.join(' ')}`);
  // The installed JS entry point is run directly: no shell, so names with spaces stay whole.
  const r = spawnSync(process.execPath, [binPath, ...args], { stdio: 'inherit', env, cwd: pkgDir, shell: false });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// 3. Bundles.
runPackageBin('electron-vite', 'electron-vite', ['build']);
// 4. Packages.
runPackageBin('electron-builder', 'electron-builder', ['--config', 'electron-builder.yml', ...signing.args, ...(dirOnly ? ['--dir'] : []), ...passthrough]);
console.log(`[dist] done -> release/ (${signing.mode})`);
