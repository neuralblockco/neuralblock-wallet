#!/usr/bin/env node
// A local regtest playground: a regtest full node mining to a wallet of the GUI, the CPU miner, and NeuralBlock Wallet
// on regtest connected to that node. Everything lives in ~/.neuralblock-regtest-playground (or NB_PLAYGROUND_DIR),
// never in the app's real data folder.
//
//   npm run regtest:playground -w packages/desktop            build nb-node and nb-cpuminer, start everything
//   npm run regtest:playground -w packages/desktop -- stop    stop the GUI, the miner and the node
//   ... -- --no-build      skip the cargo build      ... -- --reset     start a new chain and a new wallet
//
// The wallet "Playground" is made once with a fresh 24-word phrase; its words and its password ("playground", a
// regtest-only convenience) are in <dir>/wallet.json. Mined coins mature after 200 blocks.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(pkg, '..', '..', '..', '..');
const ROOT = resolve(process.env.NB_PLAYGROUND_DIR || join(homedir(), '.neuralblock-regtest-playground'));
const BIN = join(repo, 'node', 'target', 'release');
const PIDS = join(ROOT, 'pids.json');
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopAll() {
  if (!existsSync(PIDS)) return console.log('nothing is running');
  const pids = JSON.parse(readFileSync(PIDS, 'utf8'));
  // The GUI first (it lets go of the node), then the miner, then the node (SIGTERM: it saves its state).
  for (const name of ['gui', 'miner', 'node']) {
    const pid = pids[name];
    if (pid && alive(pid)) {
      process.kill(pid, 'SIGTERM');
      for (let i = 0; i < 100 && alive(pid); i++) await sleep(100);
      if (alive(pid)) process.kill(pid, 'SIGKILL');
      console.log(`stopped ${name} (${pid})`);
    }
  }
  rmSync(PIDS, { force: true });
}

if (args[0] === 'stop') {
  await stopAll();
  process.exit(0);
}

await stopAll();
if (args.includes('--reset')) for (const d of ['node', 'appdata', 'wallet.json', 'logs']) rmSync(join(ROOT, d), { recursive: true, force: true });
mkdirSync(join(ROOT, 'logs'), { recursive: true });

// 1. The current nb-node and CPU miner of this branch.
if (!args.includes('--no-build')) {
  console.log('building nb-node and nb-cpuminer (cargo build --release) …');
  execFileSync('cargo', ['build', '--release', '--manifest-path', join(repo, 'node', 'Cargo.toml'), '-p', 'nb-node', '-p', 'nb-cpuminer'], { stdio: 'inherit' });
}
const NODE = join(BIN, 'nb-node');
const MINER = join(BIN, 'nb-miner-cpu');
for (const b of [NODE, MINER]) if (!existsSync(b)) throw new Error(`${b} is missing: run without --no-build`);
console.log(`nb-node: ${execFileSync(NODE, ['--version']).toString().trim()}`);

// 2. The playground wallet (made once): a .neuwallet v1 file sealed by the wallet core, placed where the GUI keeps it.
const { loadCoreFromFile } = await import('@neuralblock/gui-core/node');
const core = await loadCoreFromFile();
const APPDATA = join(ROOT, 'appdata');
const WALLETS = join(APPDATA, 'NeuralBlock Wallet', 'wallets');
let wallet;
if (existsSync(join(ROOT, 'wallet.json'))) wallet = JSON.parse(readFileSync(join(ROOT, 'wallet.json'), 'utf8'));
else {
  const phrase = core.newPhrase();
  const payload = core.walletFromPhrase(phrase, { network: 'regtest', name: 'Playground' });
  const id = randomBytes(8).toString('hex');
  payload.wallet.id = id;
  payload.wallet.birth_height = 0;
  payload.extra['desktop.phrase_verified'] = true;
  const password = 'playground';
  const file = core.sealWallet(payload, password);
  const key = core.walletKeys(payload)[0];
  const address = core.address('regtest', { lockType: 3, lockData: key.lockData });
  key.seed.fill(0);
  mkdirSync(WALLETS, { recursive: true });
  writeFileSync(join(WALLETS, `${id}.neuwallet`), file, { mode: 0o600 });
  writeFileSync(
    join(WALLETS, `${id}.meta.json`),
    JSON.stringify({ version: 1, id, label: 'Playground', network: 'regtest', keystore: 'nb-keystore-v1', createdAt: payload.wallet.created, birthHeight: 0, hasPhrase: true, phraseVerified: true, keys: [], nextIndex: 0, imported: [], addressBook: [], seen: [] }, null, 2),
    { mode: 0o600 },
  );
  wallet = { id, address, password, phrase, note: 'regtest playground only: never use these words or this password for real coins' };
  writeFileSync(join(ROOT, 'wallet.json'), `${JSON.stringify(wallet, null, 2)}\n`, { mode: 0o600 });
}

// 3. Ports: a free block (other tools may hold the usual ones).
async function free(port) {
  return new Promise((r) => {
    const s = net.createServer().once('error', () => r(false)).once('listening', () => s.close(() => r(true)));
    s.listen(port, '127.0.0.1');
  });
}
let base = Number(process.env.NB_PLAYGROUND_PORT) || 39450;
while (!((await free(base)) && (await free(base + 1)) && (await free(base + 2)))) base += 10;

// 4. The regtest full node, mining to the wallet, and the CPU miner (detached: they keep running).
const nodeDir = join(ROOT, 'node');
mkdirSync(nodeDir, { recursive: true });
rmSync(join(nodeDir, '.cookie'), { force: true });
const out = (name) => openSync(join(ROOT, 'logs', `${name}.log`), 'a');
const nodeArgs = ['--run', '--regtest', '--datadir', nodeDir, '--port', String(base), '--work-port', String(base + 1), '--rpc-port', String(base + 2), '--listen', '127.0.0.1', '--no-seeds', '--rpc-cookie', '--miner-lock', wallet.address, '--color', 'never'];
const node = spawn(NODE, nodeArgs, { detached: true, stdio: ['ignore', out('node'), out('node')] });
node.unref();
for (let i = 0; i < 100 && !existsSync(join(nodeDir, '.cookie')); i++) await sleep(200);
if (!existsSync(join(nodeDir, '.cookie'))) throw new Error(`the node did not start: see ${join(ROOT, 'logs', 'node.log')}`);
const miner = spawn(MINER, ['--node', `127.0.0.1:${base + 1}`, '--regtest', '--plain'], { detached: true, stdio: ['ignore', out('miner'), out('miner')] });
miner.unref();

// 5. The GUI on regtest, connected to that node ("connect to my own node"), with the fresh nb-node for the embedded mode.
const settings = join(APPDATA, 'NeuralBlock Wallet', 'settings');
mkdirSync(settings, { recursive: true });
const optionsFile = join(settings, 'options.json');
const options = existsSync(optionsFile) ? JSON.parse(readFileSync(optionsFile, 'utf8')) : {};
Object.assign(options, { version: 1, network: 'regtest', nodeMode: 'external', external: { url: `http://127.0.0.1:${base + 2}`, cookieFile: join(nodeDir, '.cookie') } });
writeFileSync(optionsFile, JSON.stringify(options, null, 2), { mode: 0o600 });
// No earlier folder is copied into the playground's data (src/main/migrate.ts): mark it done.
writeFileSync(join(APPDATA, 'NeuralBlock Wallet', 'migrated-from.json'), '{"from":null}\n');
execFileSync(process.execPath, [join(dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js'), 'build'], { cwd: pkg, stdio: 'ignore' });
const env = { ...process.env, NB_GUI_APP_DATA: APPDATA, NB_NODE_BIN: NODE };
delete env.ELECTRON_RUN_AS_NODE;
const gui = spawn(require('electron'), [pkg], { detached: true, env, stdio: ['ignore', out('gui'), out('gui')] });
gui.unref();
writeFileSync(PIDS, JSON.stringify({ node: node.pid, miner: miner.pid, gui: gui.pid, ports: { p2p: base, work: base + 1, rpc: base + 2 } }, null, 2));

console.log(`
NeuralBlock regtest playground
  folder   ${ROOT}
  node     regtest full node, RPC 127.0.0.1:${base + 2}, mining to ${wallet.address}
  wallet   "Playground", password: ${wallet.password}  (words in ${join(ROOT, 'wallet.json')})
  GUI      NeuralBlock Wallet on regtest, connected to that node (Options → connect to my own node)
  logs     ${join(ROOT, 'logs')}

Unlock the wallet with its password. Mined coins show as immature, then spendable after 200 blocks (a few minutes).

Stop everything:  npm run regtest:playground -w packages/desktop -- stop
`);
process.exit(0);
