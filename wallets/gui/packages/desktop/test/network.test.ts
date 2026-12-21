/**
 * The node's network features in the GUI: --proxy for the node, the app's downloads through the
 * SOCKS5 proxy, the traffic rate maths, the ban / unban / disconnect calls, the console allowlist,
 * and the fake nb-node answering the new methods.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, createServer as netServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { RpcCall } from '@neuralblock/gui-core';
import { ensureLanes } from '../src/main/node/lanes';
import { NodeManager, nodeArgs } from '../src/main/node/manager';
import { nodeProxyArg, proxiedFetch, socksUrl } from '../src/main/node/proxy';
import { Traffic, banPeer, clearBanned, consoleAllowed, disconnectPeer, peerIp, trafficRates, unban } from '../src/main/services/nodeTools';

const FAKE = join(__dirname, 'fixtures', 'fake-nb-node.mjs');
const dirs: string[] = [];
const servers: Array<Server | NetServer> = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'nbg-net-'));
  dirs.push(d);
  return d;
};
afterAll(async () => {
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const s = netServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function until<T>(f: () => Promise<T | undefined> | T | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await f();
      if (v !== undefined && v !== false) return v as T;
    } catch {
      /* not yet */
    }
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A minimal SOCKS5 server (no authentication, CONNECT to a name or an IPv4 address) that records the targets. */
async function socks5(): Promise<{ port: number; targets: string[] }> {
  const targets: string[] = [];
  const server = netServer((client: Socket) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    client.on('data', function onData(d: Buffer) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]!) {
        buf = buf.subarray(2 + buf[1]!);
        client.write(Buffer.from([5, 0]));
        stage = 1;
      }
      if (stage === 1 && buf.length >= 5) {
        const atyp = buf[3]!;
        let host: string;
        let at: number;
        if (atyp === 3) {
          const n = buf[4]!;
          if (buf.length < 5 + n + 2) return;
          host = buf.subarray(5, 5 + n).toString();
          at = 5 + n;
        } else if (atyp === 1) {
          if (buf.length < 10) return;
          host = [...buf.subarray(4, 8)].join('.');
          at = 8;
        } else return client.destroy();
        const port = buf.readUInt16BE(at);
        targets.push(`${host}:${port}`);
        stage = 2;
        client.removeListener('data', onData);
        const upstream = connect(port, host === 'localhost' ? '127.0.0.1' : host, () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.destroy());
      }
    });
    client.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, targets };
}

describe('proxy', () => {
  it('passes --proxy host:port to the node', () => {
    const a = nodeArgs({ command: 'nb-node', network: 'testnet', dataDir: '/d', lanesDir: '/l', ports: { p2p: 1, work: 2, rpc: 3 }, proxy: nodeProxyArg('socks5://127.0.0.1:9050') });
    expect(a.join(' ')).toContain('--proxy 127.0.0.1:9050');
    expect(socksUrl('socks5://tor.local:9050')).toBe('socks5h://tor.local:9050');
    expect(() => socksUrl('http://proxy:8080')).toThrow(/socks5/);
    expect(nodeArgs({ command: 'x', network: 'testnet', dataDir: '/d', lanesDir: '/l', ports: { p2p: 1, work: 2, rpc: 3 } })).not.toContain('--proxy');
  });

  it('downloads the lane file through the SOCKS5 proxy (names resolved by the proxy)', async () => {
    const data = Buffer.from(Array.from({ length: 50_000 }, (_, i) => i & 0xff));
    const http = createServer((_req, res) => res.writeHead(200, { 'content-length': String(data.length) }).end(data));
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    servers.push(http);
    const port = (http.address() as AddressInfo).port;
    const proxy = await socks5();
    const dir = tmp();
    const path = await ensureLanes({ url: `http://localhost:${port}/p.lane`, sha256: createHash('sha256').update(data).digest('hex') }, dir, { fetch: proxiedFetch(`socks5://127.0.0.1:${proxy.port}`) });
    expect(readFileSync(path).equals(data)).toBe(true);
    expect(proxy.targets).toEqual([`localhost:${port}`]);
  });

  it('follows redirects and drops the token when one leaves the origin', async () => {
    const seen: string[] = [];
    const target = createServer((req, res) => {
      seen.push(`target ${req.headers.authorization ?? 'no-auth'}`);
      res.end('ok');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    servers.push(target);
    const tport = (target.address() as AddressInfo).port;
    const first = createServer((req, res) => {
      seen.push(`first ${req.headers.authorization ?? 'no-auth'}`);
      res.writeHead(302, { location: `http://127.0.0.1:${tport}/file` }).end();
    });
    await new Promise<void>((r) => first.listen(0, '127.0.0.1', r));
    servers.push(first);
    const proxy = await socks5();
    const f = proxiedFetch(`socks5://127.0.0.1:${proxy.port}`);
    const r = await f(`http://localhost:${(first.address() as AddressInfo).port}/x`, { headers: { authorization: 'Bearer t' } });
    expect(await r.text()).toBe('ok');
    expect(seen).toEqual(['first Bearer t', 'target no-auth']);
  });
});

describe('traffic', () => {
  it('turns getnettotals samples into bytes per second, skipping a counter reset', () => {
    const s = [
      { total_bytes_recv: 0, total_bytes_sent: 0, time_ms: 0 },
      { total_bytes_recv: 4_000, total_bytes_sent: 1_000, time_ms: 2_000 },
      { total_bytes_recv: 10_000, total_bytes_sent: 1_000, time_ms: 4_000 },
      { total_bytes_recv: 100, total_bytes_sent: 50, time_ms: 6_000 }, // node restarted
      { total_bytes_recv: 2_100, total_bytes_sent: 1_050, time_ms: 8_000 },
    ];
    expect(trafficRates(s)).toEqual([
      { t: 2_000, inBps: 2_000, outBps: 500 },
      { t: 4_000, inBps: 3_000, outBps: 0 },
      { t: 8_000, inBps: 1_000, outBps: 500 },
    ]);
  });

  it('keeps 10 minutes of samples and the latest totals', () => {
    const t = new Traffic(10 * 60_000);
    for (let i = 0; i <= 400; i++) t.add({ total_bytes_recv: i * 2_000, total_bytes_sent: i * 1_000, time_ms: i * 2_000 });
    const v = t.view();
    expect(v.points.length).toBeLessThanOrEqual(302);
    expect(v.points.length).toBeGreaterThan(290);
    expect(v.points.every((p) => p.inBps === 1_000 && p.outBps === 500)).toBe(true);
    expect(v.totalRecv).toBe(800_000);
  });
});

describe('bans and disconnections', () => {
  const recorder = () => {
    const calls: Array<[string, unknown[]]> = [];
    const rpc = (async (m: string, p: unknown[] = []) => (calls.push([m, p]), null)) as RpcCall;
    return { calls, rpc };
  };

  it('calls setban, clearbanned and disconnectnode with the node contract', async () => {
    const { calls, rpc } = recorder();
    await banPeer(rpc, '10.0.0.1:17350', 3_600);
    await banPeer(rpc, '[2001:db8::1]:17350', 86_400);
    await unban(rpc, '10.0.0.1');
    await clearBanned(rpc);
    await disconnectPeer(rpc, { addr: '10.0.0.2:17350' });
    await disconnectPeer(rpc, { id: 7 });
    expect(calls).toEqual([
      ['setban', ['10.0.0.1', 'add', 3_600, false]],
      ['setban', ['2001:db8::1', 'add', 86_400, false]],
      ['setban', ['10.0.0.1', 'remove']],
      ['clearbanned', []],
      ['disconnectnode', ['10.0.0.2:17350']],
      ['disconnectnode', ['', 7]],
    ]);
    expect(peerIp('1.2.3.4')).toBe('1.2.3.4');
  });

  it('runs every network method in the console; a restricted console keeps only those that read', () => {
    expect(consoleAllowed('getnettotals', true)).toBe(true);
    expect(consoleAllowed('listbanned', true)).toBe(true);
    for (const m of ['setban', 'clearbanned', 'disconnectnode']) {
      expect(consoleAllowed(m, false)).toBe(true);
      expect(consoleAllowed(m, true)).toBe(false);
    }
  });
});

describe('the fake nb-node answers the network methods', () => {
  it('reports its proxy, traffic, peers with ping and bytes, and keeps bans', async () => {
    const d = tmp();
    const log = join(d, 'args.log');
    appendFileSync(log, '');
    process.env['FAKE_ARGS_LOG'] = log;
    const m = new NodeManager({
      command: process.execPath,
      prefixArgs: [FAKE],
      network: 'testnet',
      dataDir: join(d, 'chain'),
      lanesDir: join(d, 'lanes'),
      ports: { p2p: await freePort(), work: await freePort(), rpc: await freePort() },
      proxy: '127.0.0.1:9050',
    });
    try {
      await m.start();
      await until(() => m.rpc('getinfo'));
      expect(readFileSync(log, 'utf8')).toContain('--proxy 127.0.0.1:9050');
      expect(await m.rpc<{ proxy: string }>('getnetworkinfo')).toEqual({ proxy: '127.0.0.1:9050' });
      const peers = await m.rpc<Array<{ ping_ms: number | null; bytes_recv: number }>>('getpeerinfo');
      expect(peers[0]).toMatchObject({ ping_ms: 42, bytes_recv: 34_000 });
      const t = new Traffic();
      await t.sample(m.rpc);
      await new Promise((r) => setTimeout(r, 300));
      await t.sample(m.rpc);
      const v = t.view();
      expect(v.points).toHaveLength(1);
      expect(v.points[0]!.inBps).toBeGreaterThan(500);
      await banPeer(m.rpc, '10.0.0.1:17350', 3_600);
      expect((await m.rpc<Array<{ address: string; reason: string }>>('listbanned'))[0]).toMatchObject({ address: '10.0.0.1', reason: 'manual' });
      await clearBanned(m.rpc);
      expect(await m.rpc('listbanned')).toEqual([]);
    } finally {
      delete process.env['FAKE_ARGS_LOG'];
      await m.stop();
    }
  });
});
