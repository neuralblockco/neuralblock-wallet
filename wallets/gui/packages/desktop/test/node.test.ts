/** The embedded node manager (with a fake nb-node) and the lane file download (hash, resume). */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as netServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { LaneError, ensureLanes, laneFileName } from '../src/main/node/lanes';
import { NodeManager, nodeArgs, syncStatus, type NodeConfig } from '../src/main/node/manager';
import { nodeBinaryName, nodeBinaryPath } from '../src/main/node/binary';

const FAKE = join(__dirname, 'fixtures', 'fake-nb-node.mjs');
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'nbg-node-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const s = netServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function config(): Promise<NodeConfig> {
  const d = tmp();
  return {
    command: process.execPath,
    prefixArgs: [FAKE],
    network: 'testnet',
    dataDir: join(d, 'chain'),
    lanesDir: join(d, 'lanes'),
    ports: { p2p: await freePort(), work: await freePort(), rpc: await freePort() },
  };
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

describe('node arguments and binary', () => {
  it('runs a ledger node with a cookie, loopback ports and the network flag', () => {
    const a = nodeArgs({ command: 'nb-node', network: 'testnet', dataDir: '/d', lanesDir: '/l', ports: { p2p: 1, work: 2, rpc: 3 }, addNodes: ['h:1'] });
    expect(a.slice(0, 3)).toEqual(['--run', '--testnet', '--ledger']);
    expect(a.join(' ')).toContain('--rpc-cookie --port 1 --work-port 2 --rpc-port 3 --listen 127.0.0.1');
    expect(a.join(' ')).toContain('--addnode h:1');
    expect(nodeArgs({ command: 'x', network: 'mainnet', dataDir: '/d', lanesDir: '/l', ports: { p2p: 1, work: 2, rpc: 3 }, listenAll: true })).not.toContain('--mainnet');
    expect(nodeArgs({ command: 'x', network: 'mainnet', dataDir: '/d', lanesDir: '/l', ports: { p2p: 1, work: 2, rpc: 3 }, listenAll: true })).toContain('0.0.0.0');
    expect(nodeArgs({ command: 'x', network: 'regtest', dataDir: '/d', lanesDir: '/l', ports: { p2p: 1, work: 2, rpc: 3 } })).not.toContain('--mine');
  });

  it('finds the bundled binary, or the repository build in development', () => {
    expect(nodeBinaryName('win32')).toBe('nb-node.exe');
    expect(nodeBinaryPath({ packaged: true, resourcesPath: '/r', appPath: '/a' }, {}, 'linux')).toBe(join('/r', 'bin', 'nb-node'));
    expect(nodeBinaryPath({ packaged: false, resourcesPath: '/r', appPath: '/w/wallets/gui/packages/desktop' }, {}, 'linux')).toBe(join('/w/node/target/release/nb-node'));
    expect(nodeBinaryPath({ packaged: false, resourcesPath: '/r', appPath: '/x' }, { NB_NODE_BIN: '/y/nb-node' }, 'linux')).toBe('/y/nb-node');
  });
});

describe('node manager (fake nb-node)', () => {
  afterEach(() => {
    delete process.env['FAKE_CRASH_MS'];
    delete process.env['FAKE_IGNORE_TERM'];
  });

  it('starts the node, reads its sync status through the cookie, and stops it with SIGTERM', async () => {
    const m = new NodeManager(await config(), { stopTimeoutMs: 5_000 });
    await m.start();
    const st = await until(() => syncStatus(m.rpc));
    m.markRunning();
    expect(st).toMatchObject({ network: 'testnet', height: 40, peersHeight: 50, connections: 2, syncingModel: true });
    expect(st.progress).toBeCloseTo(0.8);
    expect(m.status().state).toBe('running');
    await m.stop();
    expect(m.status().state).toBe('stopped');
    // The node's own output may arrive just after its exit.
    await until(() => m.status().log.some((l) => l.includes('stopping')));
  });

  it('restarts the node after a crash, and gives up after too many in a row', async () => {
    process.env['FAKE_CRASH_MS'] = '200';
    const m = new NodeManager(await config(), { backoffMs: 50, maxBackoffMs: 100, maxRestarts: 2 });
    const states: string[] = [];
    m.on('status', (s: { state: string }) => states.push(s.state));
    await m.start();
    await until(() => m.status().state === 'failed', 15_000);
    expect(states.filter((s) => s === 'restarting')).toHaveLength(2);
    expect(m.status().restarts).toBe(2);
    expect(m.status().lastExit).toMatch(/exit code 3/);
    await m.stop();
  });

  it('kills a node that ignores SIGTERM after the grace period', async () => {
    process.env['FAKE_IGNORE_TERM'] = '1';
    const m = new NodeManager(await config(), { stopTimeoutMs: 300 });
    await m.start();
    await until(() => syncStatus(m.rpc));
    await m.stop();
    expect(m.status().state).toBe('stopped');
    expect(m.status().log.some((l) => l.includes('killed'))).toBe(true);
  });

  it('refuses RPC calls without the cookie', async () => {
    const cfg = await config();
    const m = new NodeManager(cfg, { stopTimeoutMs: 5_000 });
    await m.start();
    await until(() => syncStatus(m.rpc));
    const r = await fetch(`http://127.0.0.1:${cfg.ports.rpc}`, { method: 'POST', body: '{"id":1,"method":"getinfo","params":[]}' });
    expect(r.status).toBe(401);
    await m.stop();
  });
});

describe('lane file download', () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  /** Serves `data` at /<name> with Range support; the first `breakAfter` bytes of the first request only, if set. */
  async function serve(name: string, data: Buffer, o: { breakAfter?: number; token?: string } = {}): Promise<{ url: string; requests: string[] }> {
    const requests: string[] = [];
    let broke = false;
    server = createServer((req, res) => {
      requests.push(`${req.headers.range ?? 'full'} ${req.headers.authorization ?? ''}`);
      if (o.token && req.headers.authorization !== `Bearer ${o.token}`) {
        res.writeHead(401).end();
        return;
      }
      const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
      const from = m ? Number(m[1]) : 0;
      if (from >= data.length) {
        res.writeHead(416).end();
        return;
      }
      const body = data.subarray(from);
      res.writeHead(m ? 206 : 200, { 'content-length': String(body.length) });
      if (o.breakAfter && !broke) {
        broke = true;
        res.write(body.subarray(0, o.breakAfter));
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.end(body);
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/${name}`, requests };
  }

  const data = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 31) & 0xff));
  const sha = createHash('sha256').update(data).digest('hex');

  it('downloads, checks the hash, and resumes an interrupted download', async () => {
    const { url, requests } = await serve('test-root.lane', data, { breakAfter: 100_000, token: 'hf_x' });
    const dir = tmp();
    const phases: string[] = [];
    await expect(ensureLanes({ url, sha256: sha }, dir, { token: 'hf_x' })).rejects.toThrow();
    const path = await ensureLanes({ url, sha256: sha }, dir, { token: 'hf_x', onProgress: (p) => phases.push(p.phase) });
    expect(path).toBe(join(dir, 'test-root.lane'));
    expect(readFileSync(path).equals(data)).toBe(true);
    expect(requests[0]).toMatch(/^full Bearer hf_x/);
    expect(requests[1]).toMatch(/^bytes=\d+- Bearer hf_x/);
    expect(phases).toContain('verify');
    expect(phases.at(-1)).toBe('ready');
    // A second call finds the file and downloads nothing.
    const n = requests.length;
    await ensureLanes({ url, sha256: sha }, dir);
    expect(requests.length).toBe(n);
  });

  it('removes a download whose hash differs', async () => {
    const { url } = await serve('bad.lane', data);
    const dir = tmp();
    await expect(ensureLanes({ url, sha256: '00'.repeat(32) }, dir)).rejects.toThrow(LaneError);
    expect(existsSync(join(dir, 'bad.lane'))).toBe(false);
    expect(existsSync(join(dir, 'bad.lane.part'))).toBe(false);
  });

  it('names the lane file after the URL', () => {
    expect(laneFileName('https://h/x/testnet-root-a.lane.zst?download=1')).toBe('testnet-root-a.lane');
  });

  const zstd = (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;
  it.skipIf(!zstd)('decompresses a .zst lane file after checking the compressed hash', async () => {
    const z = zstd!(data);
    const { url } = await serve('z.lane.zst', z);
    const dir = tmp();
    const path = await ensureLanes({ url, sha256: createHash('sha256').update(z).digest('hex') }, dir);
    expect(path).toBe(join(dir, 'z.lane'));
    expect(readFileSync(path).equals(data)).toBe(true);
    expect(existsSync(join(dir, 'z.lane.zst.part'))).toBe(false);
  });

  it('keeps a lane file already there', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'kept.lane'), 'x');
    expect(await ensureLanes({ url: 'http://127.0.0.1:9/kept.lane', sha256: sha }, dir)).toBe(join(dir, 'kept.lane'));
  });
});
