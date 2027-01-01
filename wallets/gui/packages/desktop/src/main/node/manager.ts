/**
 * The embedded ledger node: `nb-node --run --ledger` on the chosen network, with its own data
 * folder, cookie authentication of the JSON-RPC, and the RPC and work ports on the loopback
 * interface (the node binds them there; the peer port too unless incoming connections are
 * allowed). The manager starts it, watches it, restarts it after a crash (with growing delays, and
 * gives up after too many crashes in a row), and stops it cleanly: SIGTERM, then SIGKILL after a
 * grace period.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { createNodeRpc, type RpcCall } from '@neuralblock/gui-core';

export type NodeNetwork = 'mainnet' | 'testnet' | 'regtest';

export interface NodeConfig {
  /** The `nb-node` executable (or an interpreter, with `prefixArgs`, in tests). */
  command: string;
  prefixArgs?: string[];
  network: NodeNetwork;
  dataDir: string;
  lanesDir: string;
  ports: { p2p: number; rpc: number; work: number };
  /** Accept incoming peer connections (binds the peer port on every interface). Off: loopback only. */
  listenAll?: boolean;
  addNodes?: string[];
  maxPeers?: number;
  /** SOCKS5 proxy for outbound peers, `host:port` (nb-node `--proxy`; DNS goes through it). */
  proxy?: string;
  extraArgs?: string[];
}

/** Default ports per network (the node's own: P2P, work service, JSON-RPC). */
export const DEFAULT_PORTS: Record<NodeNetwork, { p2p: number; work: number; rpc: number }> = {
  mainnet: { p2p: 7350, work: 7351, rpc: 7352 },
  testnet: { p2p: 17350, work: 17351, rpc: 17352 },
  regtest: { p2p: 27350, work: 27351, rpc: 27352 },
};

/** The arguments of the ledger node for `cfg` (no mining, no GPU). */
export function nodeArgs(cfg: NodeConfig): string[] {
  const a = ['--run'];
  if (cfg.network !== 'mainnet') a.push(`--${cfg.network}`);
  a.push('--ledger', '--datadir', cfg.dataDir, '--lanes', cfg.lanesDir, '--rpc-cookie');
  a.push('--port', String(cfg.ports.p2p), '--work-port', String(cfg.ports.work), '--rpc-port', String(cfg.ports.rpc));
  a.push('--listen', cfg.listenAll ? '0.0.0.0' : '127.0.0.1', '--color', 'never');
  if (cfg.maxPeers) a.push('--max-peers', String(cfg.maxPeers));
  if (cfg.proxy) a.push('--proxy', cfg.proxy);
  for (const n of cfg.addNodes ?? []) a.push('--addnode', n);
  return [...a, ...(cfg.extraArgs ?? [])];
}

export type NodeState = 'stopped' | 'starting' | 'running' | 'stopping' | 'restarting' | 'failed';

export interface NodeStatus {
  state: NodeState;
  pid?: number;
  restarts: number;
  lastExit?: string;
  /** The node's last output lines (stderr and stdout). */
  log: string[];
}

export interface ManagerOptions {
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  /** Grace period between SIGTERM and SIGKILL. Default 30 s. */
  stopTimeoutMs?: number;
  /** First restart delay, doubled at each crash in a row up to `maxBackoffMs`. Defaults 1 s and 60 s. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /** Crashes in a row after which the manager gives up (state `failed`). Default 8. */
  maxRestarts?: number;
  /** A run longer than this resets the crash count. Default 10 min. */
  stableMs?: number;
  fetch?: typeof fetch;
}

const LOG_LINES = 200;

export class NodeManager extends EventEmitter {
  private child: ChildProcess | null = null;
  private st: NodeStatus = { state: 'stopped', restarts: 0, log: [] };
  private wantRunning = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private startedAt = 0;
  private crashesInRow = 0;
  readonly rpc: RpcCall;

  constructor(
    private cfg: NodeConfig,
    private readonly o: ManagerOptions = {},
  ) {
    super();
    this.rpc = createNodeRpc({
      url: `http://127.0.0.1:${cfg.ports.rpc}`,
      cookie: () => this.cookie(),
      ...(o.fetch ? { fetch: o.fetch } : {}),
    });
  }

  get config(): NodeConfig {
    return this.cfg;
  }

  status(): NodeStatus {
    return { ...this.st, log: [...this.st.log] };
  }

  /** The cookie line the node wrote at its start (`<datadir>/.cookie`). */
  async cookie(): Promise<string> {
    return (await fs.readFile(join(this.cfg.dataDir, '.cookie'), 'utf8')).trim();
  }

  private set(patch: Partial<NodeStatus>): void {
    this.st = { ...this.st, ...patch };
    this.emit('status', this.status());
  }

  private logLine(line: string): void {
    this.st.log.push(line);
    if (this.st.log.length > LOG_LINES) this.st.log.splice(0, this.st.log.length - LOG_LINES);
    this.emit('log', line);
  }

  async start(): Promise<void> {
    this.wantRunning = true;
    this.crashesInRow = 0;
    if (this.child) return;
    await this.launch();
  }

  private async launch(): Promise<void> {
    await fs.mkdir(this.cfg.dataDir, { recursive: true });
    await fs.mkdir(this.cfg.lanesDir, { recursive: true });
    // The ledger node keeps its weights in a process-private disk scratch file under the data folder.
    // nb-node requires NB_LEDGER_CACHE_DIR and never falls back to RAM, on every platform.
    const cacheDir = join(this.cfg.dataDir, 'ledger-cache');
    await fs.mkdir(cacheDir, { recursive: true });
    // A cookie of an earlier run must not be taken for this one.
    await fs.rm(join(this.cfg.dataDir, '.cookie'), { force: true });
    const spawn = this.o.spawn ?? nodeSpawn;
    const args = [...(this.cfg.prefixArgs ?? []), ...nodeArgs(this.cfg)];
    this.set({ state: 'starting' });
    const child = spawn(this.cfg.command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, NB_LEDGER_CACHE_DIR: cacheDir },
    });
    this.child = child;
    this.startedAt = Date.now();
    this.set({ pid: child.pid });
    for (const s of [child.stdout, child.stderr]) {
      let buf = '';
      s?.setEncoding('utf8');
      s?.on('data', (d: string) => {
        buf += d;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';
        for (const l of lines) if (l) this.logLine(l);
      });
    }
    child.once('error', (e) => {
      this.logLine(`cannot start nb-node: ${e.message}`);
    });
    child.once('exit', (code, signal) => this.onExit(child, code, signal));
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return;
    this.child = null;
    const why = signal ? `signal ${signal}` : `exit code ${code}`;
    if (!this.wantRunning) {
      this.set({ state: 'stopped', pid: undefined, lastExit: why });
      return;
    }
    // A crash: restart after a growing delay, unless it keeps crashing.
    if (Date.now() - this.startedAt > (this.o.stableMs ?? 10 * 60_000)) this.crashesInRow = 0;
    this.crashesInRow++;
    const max = this.o.maxRestarts ?? 8;
    if (this.crashesInRow > max) {
      this.set({ state: 'failed', pid: undefined, lastExit: `${why}; stopped restarting after ${max} crashes in a row` });
      return;
    }
    const delay = Math.min((this.o.backoffMs ?? 1000) * 2 ** (this.crashesInRow - 1), this.o.maxBackoffMs ?? 60_000);
    this.set({ state: 'restarting', pid: undefined, lastExit: why, restarts: this.st.restarts + 1 });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.wantRunning) void this.launch();
    }, delay);
  }

  /** Marks the node running once its RPC answers (called by the status poller). */
  markRunning(): void {
    if (this.st.state === 'starting') this.set({ state: 'running' });
  }

  /** Stops the node: SIGTERM, then SIGKILL after the grace period. Resolves when it has exited. */
  async stop(): Promise<void> {
    this.wantRunning = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (!child) {
      this.set({ state: 'stopped', pid: undefined });
      return;
    }
    this.set({ state: 'stopping' });
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        this.logLine('nb-node did not stop in time: killed');
        child.kill('SIGKILL');
      }, this.o.stopTimeoutMs ?? 30_000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  /** New settings; a running node is restarted with them. */
  async reconfigure(cfg: NodeConfig): Promise<void> {
    const running = this.wantRunning;
    if (running) await this.stop();
    this.cfg = cfg;
    if (running) await this.start();
  }
}

/** Sync progress of a node, from its RPC (the node rules). */
export interface SyncStatus {
  network: string;
  chainid: string;
  height: number;
  /** The highest height a connected peer reports (0 without peers). */
  peersHeight: number;
  connections: number;
  /** Below a ledger sync point the model's weights are not installed yet (`getmodel.syncing`). */
  syncingModel: boolean;
  /** 0..1 against the peers' height; 1 at or above it. */
  progress: number;
  warnings: string;
}

export async function syncStatus(rpc: RpcCall): Promise<SyncStatus> {
  const info = await rpc<{ network: string; chainid: string; blocks: number; connections: number; warnings: string }>('getinfo');
  const peers = await rpc<Array<{ height: number; handshake: boolean }>>('getpeerinfo').catch(() => []);
  const model = await rpc<{ syncing?: boolean }>('getmodel').catch(() => ({ syncing: false }));
  const peersHeight = peers.filter((p) => p.handshake).reduce((m, p) => Math.max(m, p.height), 0);
  const progress = peersHeight <= 0 ? (info.connections > 0 ? 1 : 0) : Math.min(1, info.blocks / peersHeight);
  return {
    network: info.network,
    chainid: info.chainid,
    height: info.blocks,
    peersHeight,
    connections: info.connections,
    syncingModel: model.syncing === true,
    progress,
    warnings: info.warnings,
  };
}
