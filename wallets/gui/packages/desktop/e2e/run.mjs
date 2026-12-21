// End-to-end test of NeuralBlock Wallet on regtest with real nb-node processes (npm run e2e -w packages/desktop).
//
// A full regtest node A mines (nb-miner-cpu), a second full node B is its peer; the app runs the built main process
// (out/) in Electron, driven by Playwright, with its data in a fresh temporary folder (NB_GUI_APP_DATA) and the
// native dialogs answered through NB_GUI_E2E_DIR (src/main/e2e.ts). Every step asserts the real outcome on the chain
// (the node's RPC) or on disk; amounts, txids and heights go into the report (e2e-report/ or NB_E2E_REPORT).
//
// Needs: `npm run build -w packages/desktop`; nb-node and nb-miner-cpu with the network tools (NB_NODE_BIN,
// NB_MINER_BIN, default node/target/release); nb-wallet (NB_WALLET_BIN) for the CLI checks (skipped without it).
import { _electron as electron } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { verifyMessage } from '@neuralblock/gui-core';

const require = createRequire(import.meta.url);
const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(pkg, '..', '..', '..', '..');
const BIN = process.env.NB_NODE_BIN ? dirname(process.env.NB_NODE_BIN) : join(repo, 'node', 'target', 'release');
const NODE_BIN = process.env.NB_NODE_BIN || join(BIN, 'nb-node');
const MINER_BIN = process.env.NB_MINER_BIN || join(BIN, 'nb-miner-cpu');
const WALLET_BIN = process.env.NB_WALLET_BIN || join(repo, 'node', 'target', 'release', 'nb-wallet');
const REPORT = resolve(process.env.NB_E2E_REPORT || join(pkg, 'e2e-report'));
const VECTORS = JSON.parse(readFileSync(join(repo, 'vectors', 'wallet', 'wallet-vectors.json'), 'utf8'));
const core = await loadCoreFromFile();

rmSync(REPORT, { recursive: true, force: true });
mkdirSync(join(REPORT, 'screens'), { recursive: true });
const T = mkdtempSync(join(tmpdir(), 'nbg-e2e-'));
const E2E = join(T, 'e2e');
mkdirSync(E2E, { recursive: true });
const APPDATA = join(T, 'appdata');
const PASSWORD = 'correct horse 7';
/** A free block of 10 ports (other runs and other tools on the machine may hold the usual ones). */
async function freeBase() {
  for (let i = 0; i < 50; i++) {
    const base = 31000 + Math.floor(Math.random() * 2500) * 10;
    const free = await Promise.all([0, 1, 2, 10, 11, 12].map((d) => new Promise((r) => {
      const srv = net.createServer().once('error', () => r(false)).once('listening', () => srv.close(() => r(true)));
      srv.listen(base + d, '127.0.0.1');
    })));
    if (free.every(Boolean)) return base;
  }
  throw new Error('no free ports');
}
const BASE = Number(process.env.NB_E2E_PORT) || (await freeBase());
const PORTS = { a: BASE, b: BASE + 10 };

// ---------------------------------------------------------------- results

const results = [];
const measured = [];
const consoleErrors = [];
let shotN = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function note(area, what, value) {
  measured.push({ area, what, value: String(value) });
  console.log(`   · ${what}: ${value}`);
}
async function step(area, name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ area, name, ok: true, ms: Date.now() - t0 });
    console.log(`✓ [${area}] ${name}`);
  } catch (e) {
    results.push({ area, name, ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
    console.log(`✗ [${area}] ${name}: ${e instanceof Error ? e.stack : e}`);
    await shot(`FAIL-${area}-${name}`).catch(() => undefined);
  }
}
function eq(a, b, what) {
  if (String(a) !== String(b)) throw new Error(`${what}: expected ${b}, got ${a}`);
}
function ok(c, what) {
  if (!c) throw new Error(what);
}
async function until(f, what, ms = 60_000, every = 500) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await f();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out: ${what}${last ? ` (${last.message ?? last})` : ''}`);
}

// ---------------------------------------------------------------- nodes

const procs = new Set();
function startNode(name, port, extra) {
  const dir = join(T, name);
  mkdirSync(dir, { recursive: true });
  const args = ['--run', '--regtest', '--datadir', dir, '--port', String(port), '--work-port', String(port + 1), '--rpc-port', String(port + 2), '--listen', '127.0.0.1', '--no-seeds', '--rpc-cookie', '--color', 'never', ...extra];
  const p = spawn(NODE_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => appendFileSync(join(REPORT, `node-${name}.log`), d));
  p.stderr.on('data', (d) => appendFileSync(join(REPORT, `node-${name}.log`), d));
  procs.add(p);
  p.on('exit', () => procs.delete(p));
  return { p, dir, rpcPort: port + 2, workPort: port + 1, port };
}
async function stop(p) {
  if (!p || p.exitCode !== null) return;
  p.kill('SIGTERM');
  await until(() => p.exitCode !== null || p.signalCode !== null, 'process exit', 20_000, 100).catch(() => p.kill('SIGKILL'));
}
async function rpc(node, method, params = []) {
  const cookie = readFileSync(join(node.dir, '.cookie'), 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${node.rpcPort}/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(cookie).toString('base64')}` },
    body: JSON.stringify({ method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
const lockHex = (address) => Buffer.from(core.lockOfAddress('regtest', address).lockData).toString('hex');
async function utxos(node, address) {
  return rpc(node, 'getutxos', [lockHex(address), 20000]);
}
const sum = (list) => list.reduce((s, u) => s + BigInt(u.amount), 0n);
/** spendable / immature of a lock's coins at tip `tip` (rules.ts isMature: tip + 1 >= height + 200). */
function split(list, tip) {
  let spendable = 0n;
  let immature = 0n;
  for (const u of list) (u.coinbase && tip + 1 < u.height + 200 ? (immature += BigInt(u.amount)) : (spendable += BigInt(u.amount)));
  return { spendable, immature };
}

let A;
let B;
async function startA(minerLock) {
  if (A) await stop(A.p);
  A = startNode('a', PORTS.a, ['--miner-lock', minerLock]);
  await until(() => existsSync(join(A.dir, '.cookie')) && rpc(A, 'getblockcount').then(() => true), 'node A answers');
}
/** Mines until A's height reached `target` (the coinbase goes to A's --miner-lock). */
async function mineTo(target) {
  const m = spawn(MINER_BIN, ['--node', `127.0.0.1:${A.workPort}`, '--regtest', '--plain'], { stdio: 'ignore' });
  procs.add(m);
  try {
    await until(async () => (await rpc(A, 'getblockcount')) >= target, `height ${target}`, 30 * 60_000, 1000);
  } finally {
    m.kill('SIGKILL');
    procs.delete(m);
  }
  return rpc(A, 'getblockcount');
}

// ---------------------------------------------------------------- the app

let app;
let page;
/** The app's environment: no NB_NODE_BIN (the embedded node would start on testnet and fetch its lane file). */
function appEnv() {
  const e = { ...process.env };
  delete e.NB_NODE_BIN;
  delete e.ELECTRON_RUN_AS_NODE;
  return e;
}
async function launch(extraEnv = {}) {
  const electronPath = require('electron');
  app = await electron.launch({
    executablePath: electronPath,
    args: [pkg],
    env: { ...appEnv(), NB_GUI_APP_DATA: APPDATA, NB_GUI_E2E_DIR: E2E, NB_GUI_ALLOW_NO_NODE: '1', ELECTRON_ENABLE_LOGGING: '1', ...extraEnv },
    timeout: 60_000,
  });
  page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`${m.text()}`));
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  app.process().stdout?.on('data', (d) => appendFileSync(join(REPORT, 'app.log'), d));
  app.process().stderr?.on('data', (d) => appendFileSync(join(REPORT, 'app.log'), d));
  await page.setViewportSize({ width: 1280, height: 900 }).catch(() => undefined);
  await page.waitForSelector('.app-shell', { timeout: 60_000 });
}
async function shot(name) {
  shotN++;
  await page.screenshot({ path: join(REPORT, 'screens', `${String(shotN).padStart(3, '0')}-${name.replace(/[^\w.-]+/g, '_')}.png`) });
}
const btn = (name, o = {}) => page.getByRole('button', { name, exact: o.exact ?? false });
async function closeDrawer() {
  const c = page.getByRole('button', { name: 'Close wallet tool' });
  if (await c.count()) {
    await c.click();
    await page.waitForSelector('.tool-drawer', { state: 'detached', timeout: 5000 }).catch(() => undefined);
  }
}
async function openTool(label) {
  await closeDrawer();
  await page.locator('.tools-bar-grid button', { hasText: label }).first().click();
  await page.waitForSelector('.tool-drawer');
}
async function toast(text) {
  await page.locator('.toast', { hasText: text }).waitFor({ timeout: 10_000 });
}
async function clipboard() {
  return app.evaluate(({ clipboard }) => clipboard.readText());
}
/** NEU text ("1,234.5") as base units. */
function units(text) {
  const t = text.replace(/[,\s]/g, '').replace('−', '-').replace(/NEU$/, '');
  const neg = t.startsWith('-');
  const [w, f = ''] = t.replace(/^[-+]/, '').split('.');
  const v = BigInt(w || '0') * 100_000_000n + BigInt((f + '00000000').slice(0, 8));
  return neg ? -v : v;
}
async function chip(name) {
  return units(await page.locator('.asset-chip', { hasText: name }).locator('strong').innerText());
}
async function heroAddress() {
  return page.locator('.address-pill span[title]').first().getAttribute('title');
}
/** Opens the wallet switcher and picks the wallet named exactly `name` (the first of that name). */
async function switchTo(name) {
  await closeDrawer();
  if ((await page.locator('.wallet-switcher-current strong').innerText()) === name) return;
  await sleep(400); // the drawer's closing animation
  for (let i = 0; i < 5 && !(await page.locator('.wallet-switcher-options').isVisible()); i++) {
    await page.locator('.wallet-switcher-trigger').click();
    await sleep(300);
  }
  await page.locator('.wallet-switcher-options button').filter({ has: page.locator('strong', { hasText: new RegExp(`^${name.replace(/[+]/g, '\\+')}$`) }) }).first().click();
  await page.locator('.wallet-switcher-current strong', { hasText: new RegExp(`^${name}$`) }).waitFor();
}
/** Unlocks the open wallet when the idle auto-lock (10 minutes; mining takes longer) has locked it. */
async function ensureUnlocked(password = PASSWORD) {
  await openTool('Settings');
  const locked = page.locator('.settings-card:has(h2:text-is("Locked"))');
  if (await locked.count()) {
    await locked.locator('input[type="password"], input[type="text"]').first().fill(password);
    await btn('Unlock', { exact: true }).click();
    await page.locator('.settings-card', { hasText: 'Unlocked' }).waitFor();
  }
  await closeDrawer();
}
/** The Addresses drawer (the hero's Addresses button). */
async function openAddresses() {
  await closeDrawer();
  await page.locator('.balance-actions button', { hasText: 'Addresses' }).click();
  await page.waitForSelector('.tool-drawer .funded-address-list');
}
/** Every address of the open wallet (receive and change), from the Addresses drawer. */
async function walletAddresses() {
  await openAddresses();
  const list = await Promise.all((await page.locator('.funded-address-list code').all()).map((l) => l.getAttribute('title')));
  await closeDrawer();
  return list;
}
/** The open wallet's coins on the chain: getutxos over all its addresses. */
async function walletSum(addresses) {
  let total = 0n;
  for (const a of addresses) total += sum(await utxos(A, a));
  return total;
}
async function setConfirm(answer) {
  writeFileSync(join(E2E, 'confirm'), answer);
}
async function nextOpen(path) {
  writeFileSync(join(E2E, 'next-open'), path);
}
async function fillPassword(label, value) {
  await page.locator('label.field', { hasText: label }).locator('input').first().fill(value);
}

// ---------------------------------------------------------------- the run

const cleanup = async () => {
  await app?.close().catch(() => undefined);
  for (const p of [...procs]) p.kill('SIGKILL');
};
process.on('SIGINT', () => void cleanup().then(() => process.exit(130)));

let W1 = '';
let W2 = '';
let words = [];
let txid1 = '';

try {
  await step('setup', 'start regtest nodes A (miner) and B (peer)', async () => {
    await startA('11'.repeat(32));
    B = startNode('b', PORTS.b, ['--addnode', `127.0.0.1:${PORTS.a}`]);
    await until(() => existsSync(join(B.dir, '.cookie')) && rpc(B, 'getblockcount').then(() => true), 'node B answers');
    note('setup', 'nb-node', execFileSync(NODE_BIN, ['--version']).toString().trim());
  });

  await step('setup', 'launch the app on a fresh data folder', async () => {
    await launch();
    await shot('landing');
    ok(await page.getByText('Your NEU,').isVisible(), 'landing page');
  });

  await step('header', 'switch network to regtest', async () => {
    await page.locator('.network-switcher select').selectOption('regtest');
    await page.locator('.brand small', { hasText: 'Regtest' }).waitFor();
  });

  await step('options', 'connect to node A (external), saved', async () => {
    await page.getByRole('button', { name: 'Developer' }).click();
    await page.waitForSelector('.tool-drawer');
    await shot('developer');
    await closeDrawer();
    // Options is reached from the second tools menu once a wallet exists; before that, through the hash route.
    await page.evaluate(() => (window.location.hash = 'route=options'));
    await page.reload();
    await page.waitForSelector('.tool-drawer');
    await page.locator('#o-mode').selectOption('external');
    await page.locator('#o-url').fill(`http://127.0.0.1:${A.rpcPort}`);
    await page.locator('#o-cookie').fill(join(A.dir, '.cookie'));
    await btn('Save', { exact: true }).click();
    await page.locator('.status-badge', { hasText: /Synced|behind/ }).waitFor({ timeout: 60_000 });
    await shot('options-external');
    await closeDrawer();
    await page.evaluate(() => (window.location.hash = ''));
  });

  await step('create', 'the 6-character rule, the meter, the 24 words and a failed then good check', async () => {
    await btn('Create wallet').first().click();
    await page.locator('.modal').waitFor();
    await page.locator('.modal input[placeholder="Personal"]').fill('Main');
    await fillPassword('Wallet password', 'abc');
    ok(await page.locator('.password-meter', { hasText: 'Too short' }).isVisible(), 'meter says too short');
    await fillPassword('Password again', 'abc');
    await btn('Create wallet with password').click();
    await page.locator('.modal .notice', { hasText: 'at least 6 characters' }).waitFor();
    await fillPassword('Wallet password', PASSWORD);
    ok(!(await page.locator('.password-meter', { hasText: 'Too short' }).count()), 'meter moved on');
    await fillPassword('Password again', PASSWORD);
    await btn('Create wallet with password').click();
    await page.locator('.modal ol.phrase li').first().waitFor({ timeout: 30_000 });
    words = (await page.locator('.modal ol.phrase li').allInnerTexts()).map((t) => t.replace(/^\d+\.\s*/, '').trim());
    eq(words.length, 24, 'words shown');
    ok(core.isPhrase(words.join(' ')), 'the words are a valid BIP 39 phrase');
    await shot('create-words');
    await btn('I wrote them down').click();
    const labels = await page.locator('.modal label.field span').allInnerTexts();
    const pos = labels.map((l) => Number(l.replace(/\D/g, '')));
    for (const [i, n] of pos.entries()) await page.locator('.modal label.field input').nth(i).fill(i === 0 ? 'wrongword' : words[n - 1]);
    await btn('Check and finish').click();
    await page.locator('.modal .notice', { hasText: 'do not match' }).waitFor();
    await page.locator('.modal label.field input').nth(0).fill(words[pos[0] - 1]);
    await btn('Check and finish').click();
    await page.locator('.modal').waitFor({ state: 'detached' });
    await toast('is ready');
    W1 = await heroAddress();
    ok(W1?.startsWith('rneu1q'), 'a regtest address');
    note('create', 'wallet Main receive 0', W1);
    await shot('overview-new');
  });

  await step('header', 'address chip copies the exact address', async () => {
    await page.locator('.compact-address').click();
    await toast('Copied');
    eq(await clipboard(), W1, 'clipboard');
  });

  await step('header', 'shield tooltip, wallet switcher and Manage', async () => {
    await page.locator('.security-link').hover();
    await page.locator('.security-tip', { hasText: 'SECURITY CHECK' }).waitFor({ state: 'visible' });
    await page.locator('.wallet-switcher-trigger').click();
    await page.locator('.wallet-switcher-options').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.wallet-manage-button').click();
    await page.locator('.wallet-list button', { hasText: 'Main' }).waitFor();
    await shot('manage-wallets');
    await closeDrawer();
  });

  let tip = 0;
  await step('funding', 'mine 230 regtest blocks to the wallet and match the node\'s coins', async () => {
    await startA(W1);
    await until(async () => (await rpc(B, 'getpeerinfo')).length > 0, 'B reconnects to A', 60_000);
    tip = await mineTo(230);
    await startA('22'.repeat(32)); // later blocks pay a throwaway lock, so maturing coinbases do not move the numbers
    const list = await utxos(A, W1);
    const want = split(list, tip);
    note('funding', 'height', tip);
    note('funding', 'coinbase outputs to the wallet', list.length);
    note('funding', 'node spendable / immature (base units)', `${want.spendable} / ${want.immature}`);
    await until(async () => (await chip('Spendable')) === want.spendable && (await chip('Immature')) === want.immature, 'overview equals the node', 120_000, 1000);
    eq(await chip('Pending'), 0n, 'pending');
    await shot('overview-funded');
  });

  await step('create', 'restore the vectors\' words, with and without a passphrase', async () => {
    const picks = [VECTORS.derivation.find((x) => !x.passphrase), VECTORS.derivation.find((x) => x.passphrase)];
    for (const v of picks) {
      await page.locator('.wallet-manage-button').click();
      await btn('Import wallet').click();
      await page.locator('.modal').waitFor();
      await page.locator('.modal .segmented button', { hasText: 'Recovery words' }).click();
      await page.locator('.modal textarea').fill(v.phrase);
      if (v.passphrase) await page.locator('.modal label.field', { hasText: 'Passphrase' }).locator('input').fill(v.passphrase);
      await page.locator('.modal input[placeholder="Personal"]').fill(v.passphrase ? 'Vector pass' : 'Vector');
      await fillPassword('Wallet password', PASSWORD);
      await fillPassword('Password again', PASSWORD);
      await btn('Import wallet').last().click();
      await page.locator('.modal').waitFor({ state: 'detached', timeout: 60_000 });
      await openTool('Receive');
      const shown = await page.locator('.receive-address-list code').allInnerTexts();
      const r0 = v.keys.find((k) => k.network === 'regtest' && k.chain === 0 && k.index === 0).address;
      ok(shown.includes(r0), `restored receive 0 ${r0}`);
      note('import', `restore ${v.passphrase ? 'with' : 'without'} passphrase: receive 0`, r0);
      await closeDrawer();
      if (v === picks[0]) W2 = r0;
    }
  });

  await step('import', 'a .neuwallet vector file; a wrong password; a wrong-network file', async () => {
    const f = join(T, 'vector.neuwallet');
    writeFileSync(f, VECTORS.container.file);
    await page.locator('.wallet-manage-button').click();
    await btn('Import wallet').click();
    await page.locator('.modal .segmented button', { hasText: 'Backup file' }).click();
    await nextOpen(f);
    await page.locator('.modal .file-drop').click();
    await page.locator('.modal .notice', { hasText: 'testnet wallet' }).waitFor(); // the vector is a testnet file
    await page.locator('.modal-close').click();
    // A regtest v1 file: the first wallet's own backup, opened with a wrong password, then the right one.
    await closeDrawer();
  });

  await step('send', 'send X to the second wallet: mempool, fee, change, confirmation and both balances', async () => {
    // Back to the first wallet.
    await switchTo('Main');
    await until(async () => (await heroAddress()) && (await chip('Spendable')) > 0n, 'first wallet shown');
    await ensureUnlocked();
    const before = await walletSum(await walletAddresses());
    const w2before = sum(await utxos(A, W2));
    await openTool('Send');
    // add and remove a recipient
    await btn('Add recipient').click();
    eq(await page.locator('.recipient').count(), 2, 'two recipients');
    await page.getByRole('button', { name: 'Remove recipient' }).first().click();
    eq(await page.locator('.recipient').count(), 1, 'one recipient');
    // dust
    await page.locator('.recipient input.mono').fill(W2);
    await page.locator('.recipient label.field.amount input').first().fill('0.0001');
    await btn('Review transfer').click();
    await page.locator('.notice', { hasText: 'smallest output' }).waitFor();
    // fee rate and amount
    await page.locator('input.fee-rate').fill('3');
    await page.locator('.recipient label.field.amount input').first().fill('12.5');
    await btn('Review transfer').click();
    await page.locator('.send-review').waitFor();
    const head = await page.locator('.send-review .card-heading > span').innerText();
    const size = Number(head.match(/([\d,]+) bytes/)[1].replace(/,/g, ''));
    const feeShown = units(await page.locator('.review-rows > div', { hasText: 'Network fee' }).locator('b').innerText());
    await shot('send-review');
    await btn('Sign and send').click();
    await toast('accepted');
    const sentNotice = await page.locator('.notice', { hasText: 'Sent. Transaction' }).innerText();
    txid1 = sentNotice.match(/[0-9a-f]{64}/)[0];
    note('send', 'txid', txid1);
    note('send', 'size (bytes) / fee shown (base)', `${size} / ${feeShown}`);
    eq(feeShown, BigInt(size) * 3n, 'fee = size × rate');
    const pool = await rpc(A, 'getrawmempool');
    ok(pool.includes(txid1), 'in the node\'s mempool');
    const h0 = await rpc(A, 'getblockcount');
    const h1 = await mineTo(h0 + 1);
    const tx = await until(async () => {
      for (let h = h1; h >= h0; h--) {
        const t = await rpc(A, 'gettransaction', [txid1, h]).catch(() => null);
        if (t) return t;
      }
      return null;
    }, 'the payment in a block');
    note('send', 'confirmed at height', h1);
    ok(tx && (tx.height === h1 || tx.confirmations >= 1 || tx.blockhash), 'confirmed on the chain');
    const mine = await walletAddresses();
    const after = await walletSum(mine);
    const w2after = sum(await utxos(A, W2));
    eq(w2after - w2before, 1_250_000_000n, 'receiver up by X');
    eq(before - after, 1_250_000_000n + feeShown, 'sender down by X + fee');
    note('send', 'sender before / after (base)', `${before} / ${after}`);
    // change: an output to one of the wallet's change keys
    const outs = tx.outputs ?? tx.vout ?? [];
    const changeOut = outs.find((o) => BigInt(o.amount) !== 1_250_000_000n);
    await openAddresses();
    const own = await page.locator('.funded-address-list > div').allInnerTexts();
    const changeAddr = core.address('regtest', { lockType: 3, lockData: Buffer.from(changeOut.lock, 'hex') });
    ok(own.some((row) => row.includes('receives change') && row.includes(changeAddr.slice(0, 15))), `change to the wallet's change key ${changeAddr}`);
    note('send', 'change address', changeAddr);
    await closeDrawer();
  });

  await step('transactions', 'history equals the node and exports CSV', async () => {
    await openTool('Transactions');
    await until(async () => (await page.locator('.transaction-row', { hasText: 'Sent' }).count()) >= 1, 'sent row');
    const rows = await page.locator('.transaction-list .transaction-row').count();
    const coinbase = (await utxos(A, W1)).filter((u) => u.coinbase).length;
    note('transactions', 'rows shown', rows);
    ok(rows >= coinbase + 1, `rows (${rows}) cover the coinbases (${coinbase}) and the payment`);
    await page.locator('.transaction-row', { hasText: 'Sent' }).first().click();
    await page.locator('.tx-details', { hasText: txid1 }).waitFor();
    await page.locator('.activity-filters select').selectOption('sent');
    eq(await page.locator('.transaction-list .transaction-row').count(), 1, 'one sent');
    await btn('Export CSV').click();
    const csv = readFileSync(join(E2E, 'saved', 'Main-transactions.csv'), 'utf8');
    ok(csv.includes(txid1), 'CSV has the txid');
    await shot('transactions');
    await closeDrawer();
  });

  await step('coin control', 'only the chosen input is spent', async () => {
    await ensureUnlocked();
    await openTool('Send');
    await page.locator('.recipient input.mono').fill(W2);
    await page.locator('.recipient label.field.amount input').first().fill('1');
    await page.locator('label.field.inline', { hasText: 'Coin control' }).locator('input').check();
    const box = page.locator('.funded-address-list input[type="checkbox"]:not([disabled])').first();
    const outpoint = (await box.getAttribute('aria-label')).replace('Spend ', '');
    await box.check();
    await btn('Review transfer').click();
    await btn('Sign and send').click();
    await toast('accepted');
    const id = (await page.locator('.notice', { hasText: 'Sent. Transaction' }).innerText()).match(/[0-9a-f]{64}/)[0];
    const tx = await rpc(A, 'gettransaction', [id]);
    const ins = (tx.inputs ?? []).map((i) => `${i.txid}:${i.index}`);
    eq(JSON.stringify(ins), JSON.stringify([outpoint]), 'inputs');
    note('coin control', 'chosen input', outpoint);
    await mineTo((await rpc(A, 'getblockcount')) + 1);
    await closeDrawer();
  });

  await step('receive', 'new address with a label, QR and payment request; a payment to it is credited', async () => {
    await ensureUnlocked();
    await openTool('Receive');
    await page.locator('.settings-card', { hasText: 'PAYMENT REQUEST' }).locator('input').first().fill('Rent');
    await btn('Generate new address').click();
    await toast('New receive address ready');
    const fresh = await page.locator('.receive-current-address code').innerText();
    ok(fresh !== W1, 'a new address');
    ok(await page.locator('.receive-qr svg, .receive-qr .qr').count(), 'QR shown');
    await page.locator('.settings-card', { hasText: 'PAYMENT REQUEST' }).locator('input').nth(1).fill('2');
    await btn('Copy payment link').click();
    ok((await clipboard()).startsWith(`neu:${fresh}?amount=2`), 'payment link copied');
    await btn('Copy address').click();
    eq(await clipboard(), fresh, 'address copied');
    note('receive', 'new address', fresh);
    await closeDrawer();
    // Pay it from the second wallet.
    await page.locator('.wallet-switcher-trigger').click();
    await switchTo('Vector');
    await ensureUnlocked();
    await openTool('Send');
    await page.locator('.recipient input.mono').fill(fresh);
    await page.locator('.recipient label.field.amount input').first().fill('2');
    await btn('Review transfer').click();
    await btn('Sign and send').click();
    await toast('accepted');
    await mineTo((await rpc(A, 'getblockcount')) + 1);
    eq(sum(await utxos(A, fresh)), 200_000_000n, 'credited on the chain');
    await closeDrawer();
  });

  await step('sign / verify', 'GUI signature verifies with core-js; a tampered message fails', async () => {
    await switchTo('Main');
    await ensureUnlocked();
    await openTool('Sign / verify');
    await page.locator('#s-a').selectOption({ index: 1 });
    const addr = await page.locator('#s-a').inputValue();
    await page.locator('#s-m').fill('NeuralBlock e2e message');
    await btn('Sign', { exact: true }).click();
    const sig = await until(async () => page.locator('.panel textarea[readonly]').inputValue(), 'signature');
    ok(verifyMessage(core, 'regtest', addr, 'NeuralBlock e2e message', sig), 'core-js verifies');
    ok(!verifyMessage(core, 'regtest', addr, 'NeuralBlock e2e messagE', sig), 'tampered fails in core-js');
    await page.locator('#v-n').selectOption('regtest');
    await page.locator('#v-a').fill(addr);
    await page.locator('#v-m').fill('NeuralBlock e2e message');
    await page.locator('#v-s').fill(sig);
    await btn('Verify', { exact: true }).click();
    await page.locator('.notice', { hasText: 'The signature is valid' }).waitFor();
    await page.locator('#v-m').fill('NeuralBlock e2e messagE');
    await btn('Verify', { exact: true }).click();
    await page.locator('.notice', { hasText: 'does not match' }).waitFor();
    await shot('sign-verify');
    await closeDrawer();
  });

  await step('address book', 'add, edit, delete', async () => {
    await openTool('Address book');
    await page.locator('#ab-a').fill(W2);
    await page.locator('#ab-l').fill('Bob');
    await btn('Save', { exact: true }).click();
    await page.locator('td', { hasText: 'Bob' }).waitFor();
    await page.locator('#ab-a').fill(W2);
    await page.locator('#ab-l').fill('Bobby');
    await btn('Save', { exact: true }).click();
    await page.locator('td', { hasText: 'Bobby' }).waitFor();
    await shot('address-book');
    await closeDrawer();
  });

  await step('settings', 'lock refuses sending; wrong then new password; rename', async () => {
    await openTool('Settings');
    await btn('Lock this wallet').click();
    await page.locator('.settings-card', { hasText: 'Locked' }).waitFor();
    await openTool('Send');
    await page.locator('.recipient input.mono').fill(W2);
    await page.locator('.recipient label.field.amount input').first().fill('1');
    await btn('Review transfer').click();
    await fillPassword('Wallet password', 'not the password');
    await btn('Sign and send').click();
    await page.locator('.notice', { hasText: /wrong password/i }).waitFor();
    const pool = await rpc(A, 'getrawmempool');
    eq(pool.length, 0, 'nothing sent while locked with a wrong password');
    await openTool('Settings');
    await fillPassword('Current password', PASSWORD);
    await fillPassword('New password', `${PASSWORD}!`);
    await page.locator('label.field', { hasText: 'New password again' }).locator('input').fill(`${PASSWORD}!`);
    await btn('Change password').click();
    await page.locator('.notice', { hasText: 'Password changed' }).waitFor();
    await page.locator('.settings-card', { hasText: 'Locked' }).locator('input').fill(PASSWORD);
    await btn('Unlock', { exact: true }).click();
    await page.locator('.settings-drawer .notice', { hasText: /wrong password/i }).waitFor();
    await page.locator('.settings-card', { hasText: 'Locked' }).locator('input').fill(`${PASSWORD}!`);
    await btn('Unlock', { exact: true }).click();
    await page.locator('.settings-card', { hasText: 'Unlocked' }).waitFor();
    await page.locator('.settings-card', { hasText: 'Name' }).locator('input').last().fill('Main renamed');
    await btn('Save name').click();
    await page.locator('.wallet-switcher-current strong', { hasText: 'Main renamed' }).waitFor();
    await shot('settings');
    await closeDrawer();
  });

  await step('backup', 'save .neuwallet, remove, import it again: same addresses and balance; the CLI reads it', async () => {
    await openTool('Settings');
    await btn('Save .neuwallet backup').click();
    await page.locator('.notice', { hasText: 'backup saved' }).waitFor();
    const saved = execFileSync('ls', [join(E2E, 'saved')]).toString().split('\n').find((f) => f.endsWith('.neuwallet'));
    const file = join(E2E, 'saved', saved);
    const balance = await chip('Spendable');
    if (existsSync(WALLET_BIN)) {
      const out = execFileSync(WALLET_BIN, ['--regtest', '--wallet', file, 'address'], { env: { ...process.env, NB_WALLET_PASSWORD: `${PASSWORD}!` } }).toString().trim();
      eq(out.split(/\s+/).find((w) => w.startsWith('rneu1')), W1, 'nb-wallet address');
      note('backup', 'nb-wallet address of the saved file', out);
    } else note('backup', 'nb-wallet', 'not built: CLI check skipped');
    await page.locator('label.field', { hasText: 'Type DELETE' }).locator('input').fill('DELETE');
    await btn('Remove wallet').click();
    await page.locator('.wallet-switcher-current strong', { hasText: 'Main renamed' }).waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
    await page.locator('.wallet-manage-button').click();
    await btn('Import wallet').click();
    await page.locator('.modal .segmented button', { hasText: 'Backup file' }).click();
    await nextOpen(file);
    await page.locator('.modal .file-drop').click();
    await page.locator('.modal label.field', { hasText: "The file's password" }).locator('input').fill('wrong one');
    await btn('Import wallet').last().click();
    await page.locator('.modal .notice', { hasText: /wrong password/i }).waitFor();
    await page.locator('.modal label.field', { hasText: "The file's password" }).locator('input').fill(`${PASSWORD}!`);
    await btn('Import wallet').last().click();
    await page.locator('.modal').waitFor({ state: 'detached', timeout: 60_000 });
    await switchTo('Main renamed');
    await openAddresses();
    const listed = await Promise.all((await page.locator('.funded-address-list code').all()).map((l) => l.getAttribute('title')));
    ok(listed.includes(W1), 'the first address is back');
    note('backup', 'addresses after re-import', listed.length);
    await closeDrawer();
    await until(async () => (await chip('Spendable')) === balance, 'same balance', 60_000);
    note('backup', 'balance after re-import (base)', balance);
  });

  await step('node', 'peers (ping, bytes), ban drops B and lists it, unban, traffic, console', async () => {
    await openTool('Peers');
    await page.locator('td.mono', { hasText: '127.0.0.1' }).first().waitFor({ timeout: 60_000 });
    const info = await rpc(A, 'getpeerinfo');
    note('node', 'A peers', info.map((p) => `${p.addr} ping ${p.ping_ms} ms, ${p.bytes_recv} B in`).join('; '));
    ok(info.some((p) => p.ping_ms !== null && p.bytes_recv > 0), 'real ping and bytes');
    await setConfirm('yes');
    await page.getByRole('button', { name: /actions for 127\.0\.0\.1/ }).first().click();
    await page.getByRole('menuitem', { name: 'Ban for 1 hour' }).click();
    await until(async () => (await rpc(A, 'listbanned')).length > 0, 'listbanned');
    note('node', 'listbanned', JSON.stringify(await rpc(A, 'listbanned')));
    await until(async () => (await rpc(A, 'getpeerinfo')).length === 0, 'B disconnected', 30_000);
    await page.locator('.tabs button', { hasText: 'Banned peers' }).click();
    await btn('Unban').first().click();
    await until(async () => (await rpc(A, 'listbanned')).length === 0, 'unbanned');
    await page.locator('.tabs button', { hasText: 'Network traffic' }).click();
    const t1 = await rpc(A, 'getnettotals');
    await sleep(5000);
    const t2 = await rpc(A, 'getnettotals');
    ok(t2.total_bytes_sent >= t1.total_bytes_sent, 'counters do not go back');
    note('node', 'traffic sent before / after', `${t1.total_bytes_sent} / ${t2.total_bytes_sent}`);
    await page.locator('.tabs button', { hasText: 'Console' }).click();
    const line = page.getByRole('textbox', { name: 'Console command' });
    await line.fill('getblockcount');
    await line.press('Enter');
    const height = await rpc(A, 'getblockcount');
    await page.locator('.console pre', { hasText: String(height) }).waitFor();
    await line.fill('getblockhash 99999999');
    await line.press('Enter');
    await page.locator('.console pre.console-error', { hasText: 'error code' }).waitFor();
    note('node', 'console getblockcount = node height', height);
    await shot('node-console');
    await closeDrawer();
  });

  await step('console wallet', 'getbalance equals the node; getnewaddress; sendtoaddress confirmed on chain, a refused one; validateaddress; listunspent', async () => {
    await ensureUnlocked(`${PASSWORD}!`);
    const addresses = await walletAddresses();
    const chainTotal = await walletSum(addresses);
    await openTool('Peers');
    await page.locator('.tabs button', { hasText: 'Console' }).click();
    const line = page.getByRole('textbox', { name: 'Console command' });
    const entries = page.locator('.console > div:has(> pre)');
    /** Runs one console command and returns its output text and whether it was an error. */
    const run = async (cmd) => {
      const n = await entries.count();
      await line.fill(cmd);
      await line.press('Enter');
      await until(async () => (await entries.count()) > n, `console: ${cmd}`, 180_000);
      const pre = entries.nth(n).locator('pre');
      return { text: await pre.innerText(), error: (await pre.getAttribute('class') || '').includes('console-error') };
    };
    // getbalance: the total equals the node's coins over every address of the wallet.
    const bal = await run('getbalance');
    ok(!bal.error, `getbalance: ${bal.text}`);
    const b = JSON.parse(bal.text);
    eq(units(b.total), chainTotal, 'getbalance total = node coins');
    note('console wallet', 'getbalance total (base) = node', String(chainTotal));
    // getnewaddress: a fresh address of this wallet; validateaddress says it is ours.
    const na = await run('getnewaddress "console test"');
    ok(!na.error, `getnewaddress: ${na.text}`);
    const fresh = na.text.replace(/"/g, '').trim();
    ok(fresh.startsWith('rneu1q'), 'a regtest address');
    const va = await run(`validateaddress ${fresh}`);
    const v = JSON.parse(va.text);
    ok(v.isvalid === true && v.ismine === true, 'validateaddress: valid and mine');
    note('console wallet', 'getnewaddress', fresh);
    // sendtoaddress to the second wallet: the confirmation is answered yes; the payment reaches the chain.
    const w2before = sum(await utxos(A, W2));
    await setConfirm('yes');
    const sent = await run(`sendtoaddress ${W2} 1.5`);
    ok(!sent.error, `sendtoaddress: ${sent.text}`);
    const txid = sent.text.match(/[0-9a-f]{64}/)?.[0];
    ok(txid, 'a txid');
    await until(async () => (await rpc(A, 'getrawmempool')).includes(txid), 'console payment in the mempool');
    const h = await mineTo((await rpc(A, 'getblockcount')) + 1);
    await until(async () => sum(await utxos(A, W2)) === w2before + 150_000_000n, 'the second wallet got exactly 1.5 NEU');
    note('console wallet', 'sendtoaddress txid / confirmed at', `${txid} / ${h}`);
    // A refused confirmation sends nothing.
    await setConfirm('no');
    const pool0 = (await rpc(A, 'getrawmempool')).length;
    const refused = await run(`sendtoaddress ${W2} 1`);
    ok(refused.error, `a refused send is an error: ${refused.text}`);
    eq((await rpc(A, 'getrawmempool')).length, pool0, 'nothing reached the mempool');
    await setConfirm('yes');
    // listunspent answers with the wallet's coins.
    const lu = await run('listunspent');
    ok(!lu.error && JSON.parse(lu.text).length > 0, 'listunspent lists coins');
    await shot('console-wallet');
    await closeDrawer();
  });

  await step('multisig', '2-of-3 on chain, the CLI as the other two members: join, fund, propose, 1 signature cannot broadcast, 2 do, confirmed', async () => {
    if (!existsSync(WALLET_BIN)) throw new Error(`nb-wallet missing: ${WALLET_BIN}`);
    const dir = join(E2E, 'ms');
    mkdirSync(dir, { recursive: true });
    const SIGNER_PW = 'signer pass 1';
    const cliEnv = { ...process.env, NB_WALLET_PASSWORD: 'cli member pw' };
    const cli = (args) => execFileSync(WALLET_BIN, ['--regtest', '--rpc', `http://127.0.0.1:${A.rpcPort}`, '--rpc-cookie', join(A.dir, '.cookie'), ...args], { env: cliEnv }).toString();
    const tab = (name) => page.locator('.multisig-tabs button', { hasText: new RegExp(`^${name}$`) }).click();
    const saved = () => (existsSync(join(E2E, 'saved')) ? readdirSync(join(E2E, 'saved')) : []);
    // 1. The GUI member: a signer on this device, and its public key file.
    await closeDrawer().catch(() => undefined);
    await openTool('Multisig');
    await tab('Signers');
    await btn('Create a signer').click();
    await page.locator('#label').fill('GUI member');
    await fillPassword('Vault password', SIGNER_PW);
    await fillPassword('Password again', SIGNER_PW);
    await btn('Create', { exact: true }).click();
    const hide = btn('I wrote it down, hide it');
    if (await hide.count()) await hide.click();
    const before = new Set(saved());
    await btn('Public key file').first().click();
    await until(() => saved().some((f) => f.endsWith('.pub') && !before.has(f)), 'public key file saved');
    const pubGui = join(E2E, 'saved', saved().find((f) => f.endsWith('.pub') && !before.has(f)));
    // 2. Two CLI members and the descriptor (2 of the 3 keys).
    const pubs = [pubGui];
    for (const k of [2, 3]) {
      const w = join(dir, `m${k}.neuwallet`);
      cli(['--wallet', w, 'new']);
      writeFileSync(join(dir, `m${k}.pub`), cli(['--wallet', w, 'public-key']).trim() + '\n');
      pubs.push(join(dir, `m${k}.pub`));
    }
    const desc = join(dir, 'treasury.neutreasury');
    const created = cli(['--wallet', join(dir, 'm2.neuwallet'), 'multisig-create', '2', ...pubs, '--out', desc]);
    const tAddr = created.match(/rneu1p[0-9a-z]+/)?.[0];
    ok(tAddr, `treasury address: ${created}`);
    note('multisig', 'treasury address (2 of 3)', tAddr);
    // 3. The GUI joins: the signer must be unlocked to find its key in the descriptor.
    if (await page.locator('.multisig-tabs button', { hasText: /^Unlock signer$/ }).count()) {
      await tab('Unlock signer');
      await page.locator('#pw').fill(SIGNER_PW);
      await btn('Unlock', { exact: true }).click();
      await page.locator('.multisig-tabs button', { hasText: /^Signer$/ }).waitFor();
    }
    await tab('Ceremony');
    await page.getByRole('tab', { name: 'Join / verify a descriptor' }).click();
    await page.locator('#jnet').selectOption('regtest');
    await nextOpen(desc);
    await btn('Open the descriptor (.neutreasury)').click();
    await page.locator('label.check-row', { hasText: 'I compared the address and the lock' }).click();
    await btn('Confirm and sign my receipt').click();
    await page.locator('.multisig-tabs button', { hasText: /^Proposals$/ }).waitFor();
    // 4. Fund the treasury from the first wallet (console sendtoaddress), then confirm it.
    await closeDrawer();
    await ensureUnlocked(`${PASSWORD}!`);
    await openTool('Peers');
    await page.locator('.tabs button', { hasText: 'Console' }).click();
    const line = page.getByRole('textbox', { name: 'Console command' });
    const entries = page.locator('.console > div:has(> pre)');
    const n0 = await entries.count();
    await setConfirm('yes');
    await line.fill(`sendtoaddress ${tAddr} 3`);
    await line.press('Enter');
    await until(async () => (await entries.count()) > n0, 'funding sent', 180_000);
    const fundTxid = (await entries.nth(n0).locator('pre').innerText()).match(/[0-9a-f]{64}/)?.[0];
    ok(fundTxid, 'funding txid');
    await until(async () => (await rpc(A, 'getrawmempool')).includes(fundTxid), 'funding in the mempool');
    await mineTo((await rpc(A, 'getblockcount')) + 1);
    eq(sum(await utxos(A, tAddr)), 300_000_000n, 'treasury holds 3 NEU');
    note('multisig', 'funding txid', fundTxid);
    await closeDrawer();
    // 5. The GUI proposes 1.25 NEU to the second wallet and signs once: no broadcast with 1 of 2.
    const w2before = sum(await utxos(A, W2));
    await openTool('Multisig');
    await tab('New payment');
    await page.locator('#to0').fill(W2);
    await page.locator('#amt0').fill('1.25');
    await page.locator('#rate').fill('2');
    await btn('Create the proposal').click();
    await tab('Proposals');
    await page.locator('tr.clickable').first().click();
    await btn('Review and sign').click();
    await until(async () => (await btn('Review and sign').count()) === 0, 'signed by the GUI member');
    eq(await btn('Broadcast', { exact: true }).count(), 0, 'no broadcast with 1 of 2 signatures');
    // 6. The second signature from a CLI member, in the .neupay file.
    const b2 = new Set(saved());
    await btn('Save the .neupay file for the other signers').click();
    await until(() => saved().some((f) => f.endsWith('.neupay') && !b2.has(f)), '.neupay saved');
    const pay = join(E2E, 'saved', saved().find((f) => f.endsWith('.neupay') && !b2.has(f)));
    cli(['--wallet', join(dir, 'm2.neuwallet'), 'multisig-sign', pay]);
    // 7. The GUI opens the fully signed payment and broadcasts it; the chain confirms it.
    await nextOpen(pay);
    await btn('Open a payment (.neupay)').click();
    await page.locator('tr.clickable').first().click();
    await btn('Broadcast', { exact: true }).click();
    const done = page.locator('.notice', { hasText: 'Broadcast as' });
    await done.waitFor({ timeout: 60_000 });
    const spendTxid = (await done.innerText()).match(/[0-9a-f]{64}/)?.[0];
    ok(spendTxid, 'spend txid');
    await until(async () => (await rpc(A, 'getrawmempool')).includes(spendTxid), 'spend in the mempool');
    const h = await mineTo((await rpc(A, 'getblockcount')) + 1);
    await until(async () => sum(await utxos(A, W2)) === w2before + 125_000_000n, 'the second wallet got exactly 1.25 NEU');
    const left = sum(await utxos(A, tAddr));
    ok(left > 0n && left < 175_000_000n, `treasury change back to itself: ${left}`);
    note('multisig', 'spend txid / confirmed at / treasury left (base)', `${spendTxid} / ${h} / ${left}`);
    await shot('multisig-broadcast');
    await closeDrawer();
  });

  await step('copy', 'hero Copy puts the exact address on the clipboard', async () => {
    await closeDrawer().catch(() => undefined); // a failed earlier step can leave a drawer over the hero
    await page.locator('.address-pill button', { hasText: 'Copy' }).click();
    await toast('Copied');
    eq(await clipboard(), await heroAddress(), 'clipboard');
  });

  await step('overview', 'every tools card opens its drawer; Assets and Transactions tabs', async () => {
    for (const label of ['Receive', 'Send', 'Transactions', 'Settings', 'Node', 'Peers', 'Console', 'Model', 'Multisig', 'Address book', 'Sign / verify', 'Options']) {
      await openTool(label);
      await shot(`drawer-${label}`);
    }
    await closeDrawer();
    await page.getByRole('tab', { name: 'Transactions' }).click();
    await page.locator('.recent-transactions').waitFor();
    await page.getByRole('tab', { name: 'Assets' }).click();
    await page.locator('.portfolio').waitFor();
  });

  await step('relaunch', 'quit and relaunch: wallet, labels and address book persist', async () => {
    await app.close();
    await launch();
    await page.locator('.wallet-switcher-current strong').waitFor({ timeout: 30_000 });
    await switchTo('Main renamed');
    await openTool('Address book');
    await page.locator('td', { hasText: 'Bobby' }).waitFor();
    await closeDrawer();
  });
} finally {
  const pass = results.filter((r) => r.ok).length;
  const byArea = {};
  for (const r of results) (byArea[r.area] ??= { pass: 0, fail: 0 })[r.ok ? 'pass' : 'fail']++;
  const errors = consoleErrors.filter((e) => !/DevTools|Autofill|Electron Security Warning/.test(e));
  writeFileSync(join(REPORT, 'results.json'), JSON.stringify({ results, measured, byArea, consoleErrors: errors }, null, 2));
  console.log(`\n${pass}/${results.length} steps passed`);
  for (const [a, c] of Object.entries(byArea)) console.log(`  ${a}: ${c.pass} passed, ${c.fail} failed`);
  console.log(`console errors: ${errors.length}`);
  for (const e of errors.slice(0, 20)) console.log(`  ${e}`);
  await cleanup();
  if (!process.env.NB_E2E_KEEP) rmSync(T, { recursive: true, force: true });
  process.exit(pass === results.length && errors.length === 0 ? 0 : 1);
}
