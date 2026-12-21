// A stand-in for `nb-node --run --ledger` in tests: writes the RPC cookie into --datadir, serves a
// small JSON-RPC on --rpc-port (cookie checked), exits 0 on SIGTERM. FAKE_CRASH_MS=<n> makes it
// crash (exit 3) after n ms; FAKE_IGNORE_TERM=1 makes it ignore SIGTERM (to test the kill).
import { writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const args = process.argv.slice(2);
const val = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const datadir = val('--datadir');
const port = Number(val('--rpc-port'));
if (!args.includes('--run') || !args.includes('--ledger') || !args.includes('--rpc-cookie') || !datadir || !port) {
  console.error('fake nb-node: unexpected arguments', args.join(' '));
  process.exit(64);
}
if (process.env.FAKE_ARGS_LOG) appendFileSync(process.env.FAKE_ARGS_LOG, args.join(' ') + '\n');
const network = args.includes('--testnet') ? 'testnet' : args.includes('--regtest') ? 'regtest' : 'mainnet';
const secret = '__cookie__:' + 'ab'.repeat(32);
writeFileSync(join(datadir, '.cookie'), secret + '\n');
const auth = 'Basic ' + Buffer.from(secret).toString('base64');
const started = Date.now();
const bans = new Map();
const calls = [];

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.headers.authorization !== auth) {
      res.writeHead(401).end();
      return;
    }
    const { id, method, params = [] } = JSON.parse(body);
    calls.push({ method, params });
    if (process.env.FAKE_CALLS_LOG) appendFileSync(process.env.FAKE_CALLS_LOG, JSON.stringify({ method, params }) + '\n');
    const elapsed = Date.now() - started;
    if (method === 'setban') {
      const [subnet, cmd, bantime = 86400] = params;
      if (cmd === 'add') bans.set(subnet, { address: subnet, ban_created: Math.floor(Date.now() / 1000), banned_until: Math.floor(Date.now() / 1000) + bantime, reason: 'manual' });
      else bans.delete(subnet);
    }
    if (method === 'clearbanned') bans.clear();
    const results = {
      // Counters that grow by 1,000 bytes received and 500 sent per second.
      getnettotals: { total_bytes_recv: elapsed, total_bytes_sent: Math.floor(elapsed / 2), time_ms: Date.now() },
      getnetworkinfo: { proxy: (() => { const i = args.indexOf('--proxy'); return i >= 0 ? args[i + 1] : ''; })() },
      listbanned: [...bans.values()],
      setban: null,
      clearbanned: null,
      disconnectnode: null,
      getinfo: { version: '0.0.0', network, blocks: 40, bestblockhash: 'cd'.repeat(32), chainid: 'ef'.repeat(32), connections: 2, warnings: '' },
      getblockcount: 40,
      getpeerinfo: [
        { id: 1, addr: '10.0.0.1:17350', inbound: false, version: 1, subver: 'nb', height: 50, handshake: true, connected: 5, kind: 'full', ping_ms: 42, min_ping_ms: 40, ping_wait_ms: null, bytes_sent: 1200, bytes_recv: 34000, conn_time: 1800000000 },
        { id: 2, addr: '10.0.0.2:17350', inbound: true, version: 1, subver: 'nb', height: 49, handshake: true, connected: 5, kind: 'ledger', ping_ms: null, min_ping_ms: null, ping_wait_ms: 900, bytes_sent: 10, bytes_recv: 20, conn_time: 1800000000 },
      ],
      getmodel: { syncing: true, height: 40 },
    };
    const out = method in results ? { result: results[method], error: null, id } : { result: null, error: { code: -32601, message: `method not found: ${method}` }, id };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
});
server.listen(port, '127.0.0.1', () => console.log(`fake nb-node ${network} rpc ${port}`));

if (process.env.FAKE_CRASH_MS) setTimeout(() => process.exit(3), Number(process.env.FAKE_CRASH_MS));
process.on('SIGTERM', () => {
  if (process.env.FAKE_IGNORE_TERM === '1') {
    console.log('ignoring SIGTERM');
    return;
  }
  console.log('stopping');
  server.close(() => process.exit(0));
});
