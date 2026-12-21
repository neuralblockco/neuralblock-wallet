// The playground wallet's coins as the node sees them (getutxos of its first address): spendable and immature.
//   node e2e/playground-coins.mjs
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';

const core = await loadCoreFromFile();
const P = resolve(process.env.NB_PLAYGROUND_DIR || join(homedir(), '.neuralblock-regtest-playground'));
const w = JSON.parse(readFileSync(join(P, 'wallet.json'), 'utf8'));
const port = JSON.parse(readFileSync(join(P, 'pids.json'), 'utf8')).ports.rpc;
const cookie = readFileSync(join(P, 'node', '.cookie'), 'utf8').trim();
const rpc = async (m, p = []) =>
  (await (await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(cookie).toString('base64')}` }, body: JSON.stringify({ method: m, params: p }) })).json()).result;
const lock = Buffer.from(core.lockOfAddress('regtest', w.address).lockData).toString('hex');
const u = await rpc('getutxos', [lock, 20000]);
const tip = await rpc('getblockcount');
let spendable = 0n;
let immature = 0n;
for (const x of u) (x.coinbase && tip + 1 < x.height + 200 ? (immature += BigInt(x.amount)) : (spendable += BigInt(x.amount)));
console.log(JSON.stringify({ tip, coins: u.length, spendable: String(spendable), immature: String(immature), firstHeights: u.slice(0, 8).map((x) => x.height), amounts: [...new Set(u.map((x) => x.amount))] }));
