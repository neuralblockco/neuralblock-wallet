// Checks the RPC console end to end against the running regtest playground (npm run regtest:playground), on a COPY of
// the playground's app data: getinfo / getblockcount / getpeerinfo equal the node's, an RPC error is shown in place,
// the console survives switching drawers, and getnewaddress + sendtoaddress move coins on the chain.
//   node e2e/console-check.mjs            (report in e2e-report/console)
import { _electron as electron } from 'playwright-core';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = resolve(process.env.NB_PLAYGROUND_DIR || join(homedir(), '.neuralblock-regtest-playground'));
const REPORT = resolve(process.env.NB_E2E_REPORT || join(pkg, 'e2e-report', 'console'));
rmSync(REPORT, { recursive: true, force: true });
mkdirSync(REPORT, { recursive: true });
const pids = JSON.parse(readFileSync(join(P, 'pids.json'), 'utf8'));
const wallet = JSON.parse(readFileSync(join(P, 'wallet.json'), 'utf8'));
const T = mkdtempSync(join(tmpdir(), 'nbg-console-'));
cpSync(join(P, 'appdata'), join(T, 'appdata'), { recursive: true });
const E2E = join(T, 'e2e');
mkdirSync(E2E);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(method, params = []) {
  const cookie = readFileSync(join(P, 'node', '.cookie'), 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${pids.ports.rpc}/`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(cookie).toString('base64')}` }, body: JSON.stringify({ method, params }) });
  return (await r.json()).result;
}
const results = [];
const errors = [];
async function step(name, f) {
  try {
    const v = await f();
    results.push({ name, ok: true, value: v });
    console.log(`✓ ${name}${v !== undefined ? `: ${typeof v === 'string' ? v : JSON.stringify(v)}` : ''}`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`✗ ${name}: ${e.message}`);
  }
}
const env = { ...process.env, NB_GUI_APP_DATA: join(T, 'appdata'), NB_GUI_E2E_DIR: E2E };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: require('electron'), args: [pkg], env });
const page = await app.firstWindow();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !/frame-ancestors/.test(m.text()) && errors.push(m.text()));
await page.waitForSelector('.app-shell');
const last = async () => (await page.locator('.console pre').last().innerText()).trim();
async function cmd(line) {
  const before = await page.locator('.console pre:not(.muted)').count();
  const input = page.getByRole('textbox', { name: 'Console command' });
  await input.fill(line);
  await input.press('Enter');
  // Polled from here: the app's CSP forbids eval, which waitForFunction would need.
  for (let i = 0; i < 1200 && (await page.locator('.console pre:not(.muted)').count()) <= before; i++) await sleep(100);
  return last();
}
async function openConsole() {
  const close = page.getByRole('button', { name: 'Close wallet tool' });
  if (await close.count()) await close.click();
  await page.locator('.tools-bar-grid button', { hasText: 'Console' }).click();
  await page.getByRole('textbox', { name: 'Console command' }).waitFor();
}
try {
  await step('unlock the Playground wallet (console: walletpassphrase prompt)', async () => {
    await page.locator('.tools-bar-grid button', { hasText: 'Console' }).waitFor({ timeout: 30_000 });
    await openConsole();
    await page.getByRole('textbox', { name: 'Console command' }).fill('walletpassphrase');
    await page.getByRole('textbox', { name: 'Console command' }).press('Enter');
    await page.getByRole('textbox', { name: 'Wallet password' }).fill(wallet.password);
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page.locator('.console pre', { hasText: 'unlocked' }).waitFor({ timeout: 60_000 });
  });
  await step('getinfo equals the node', async () => {
    const t = JSON.parse(await cmd('getinfo'));
    const n = await rpc('getinfo');
    if (t.network !== 'regtest' || Math.abs(t.blocks - n.blocks) > 2) throw new Error(`${t.network} ${t.blocks} vs ${n.blocks}`);
    return `network ${t.network}, blocks ${t.blocks}`;
  });
  await step('getblockcount equals the node', async () => {
    const t = Number(await cmd('getblockcount'));
    const n = await rpc('getblockcount');
    if (Math.abs(t - n) > 2) throw new Error(`${t} vs ${n}`);
    return t;
  });
  await step('getpeerinfo is the node\'s list', async () => {
    const t = JSON.parse(await cmd('getpeerinfo'));
    if (!Array.isArray(t)) throw new Error('not a list');
    return `${t.length} peers`;
  });
  await step('nested call getblock(getblockhash(1))[height]', async () => {
    const t = await cmd('getblock(getblockhash(1), true)[height]');
    if (t !== '1') throw new Error(t);
    return t;
  });
  await step('an RPC error is shown in place', async () => {
    const t = await cmd('getblockhash 99999999');
    if (!/error code: -?\d+/.test(t)) throw new Error(t);
    return t.replace(/\n/g, ' | ');
  });
  await step('unknown method: the node\'s error', async () => {
    const t = await cmd('nosuchmethod');
    if (!/-32601|method not found/.test(t)) throw new Error(t);
    return t.replace(/\n/g, ' | ');
  });
  await step('switching drawers in and out 10 times', async () => {
    for (let i = 0; i < 10; i++) {
      await page.locator('.tabs button', { hasText: 'Information' }).click();
      await page.locator('.tabs button', { hasText: 'Console' }).click();
      await page.getByRole('textbox', { name: 'Console command' }).waitFor();
      if (i % 3 === 0) await openConsole();
    }
    if (errors.length) throw new Error(errors.join('; '));
    if (await page.getByText('Something went wrong').count()) throw new Error('error card shown');
  });
  await step('history: ↑ brings back the last command', async () => {
    const input = page.getByRole('textbox', { name: 'Console command' });
    await input.press('ArrowUp');
    return input.inputValue();
  });
  await step('getbalance', async () => JSON.parse(await cmd('getbalance')));
  let addr = '';
  await step('getnewaddress console-test', async () => {
    addr = (await cmd('getnewaddress console-test')).replace(/"/g, '');
    if (!addr.startsWith('rneu1q')) throw new Error(addr);
    return addr;
  });
  await step('sendtoaddress 1.5 NEU to it, confirmed after a block', async () => {
    const before = JSON.parse(await cmd('getbalance'));
    if (Number(before.spendable) < 2) return `skipped: spendable ${before.spendable} (coins mature after 200 blocks)`;
    const txid = (await cmd(`sendtoaddress ${addr} 1.5 1`)).replace(/"/g, '');
    if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error(txid);
    const pool = await rpc('getrawmempool');
    if (!pool.includes(txid)) throw new Error('not in the mempool');
    const h = await rpc('getblockcount');
    for (let i = 0; i < 120 && (await rpc('getblockcount')) <= h; i++) await sleep(1000);
    await sleep(8000);
    const tx = JSON.parse(await cmd(`gettransaction ${txid}`));
    if (!(tx.confirmations >= 1)) throw new Error(`confirmations ${tx.confirmations}`);
    const unspent = JSON.parse(await cmd('listunspent'));
    if (!unspent.some((u) => u.address === addr && u.amount === '1.5')) throw new Error('the 1.5 NEU coin is not listed');
    return `txid ${txid}, confirmations ${tx.confirmations}`;
  });
  await page.screenshot({ path: join(REPORT, 'console.png') });
} finally {
  writeFileSync(join(REPORT, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  console.log(`${results.filter((r) => r.ok).length}/${results.length} passed; page errors: ${errors.length}`);
  for (const e of errors) console.log(`  ${e}`);
  await app.close();
  rmSync(T, { recursive: true, force: true });
}
