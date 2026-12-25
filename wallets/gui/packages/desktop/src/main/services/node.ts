/**
 * The wallet's node: the embedded ledger node (lane file, start, watch, stop) or a node of the
 * user's (URL and cookie file). Everything else talks to the chain through `rpc()`.
 */
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { createNodeRpc, type RpcCall } from '@neuralblock/gui-core';
import { nodeBinaryExists, nodeBinaryPath } from '../node/binary';
import { LANES, ensureLanes, type LaneProgress, type LaneSpec } from '../node/lanes';
import { nodeProxyArg, proxiedFetch } from '../node/proxy';
import { DEFAULT_PORTS, NodeManager, syncStatus, type NodeConfig, type NodeStatus, type SyncStatus } from '../node/manager';
import type { Options } from '../../shared/options';
import { baseName, hidePaths } from '../../shared/paths';
import type { OptionsService } from './options';

export interface NodeView {
  mode: Options['nodeMode'];
  network: Options['network'];
  /** Embedded node process state (`external` in external mode). */
  state: NodeStatus['state'] | 'external' | 'lanes' | 'no-binary';
  sync?: SyncStatus;
  lanes?: LaneProgress;
  error?: string;
  restarts: number;
  /** Approximate memory the embedded ledger node needs (GB). */
  memoryGb: number;
  binary?: string;
  dataDirName?: string;
  /** The SOCKS5 proxy the node and the app's downloads use (`host:port`), if any. */
  proxy?: string;
}

/** Memory a ledger node needs at the S6 model (the node rules): about 3.4 GB. */
export const LEDGER_MEMORY_GB = 3.4;

export interface NodeServiceOptions {
  userDataDir: string;
  location: { packaged: boolean; resourcesPath: string; appPath: string };
  /** Test hooks. */
  manager?: (cfg: NodeConfig) => NodeManager;
  fetch?: typeof fetch;
  pollMs?: number;
}

export class NodeService extends EventEmitter {
  private manager: NodeManager | null = null;
  private externalRpc: RpcCall | null = null;
  private view: NodeView = { mode: 'embedded', network: 'mainnet', state: 'stopped', restarts: 0, memoryGb: LEDGER_MEMORY_GB };
  private timer: NodeJS.Timeout | null = null;
  private abort: AbortController | null = null;

  constructor(
    private readonly options: OptionsService,
    private readonly o: NodeServiceOptions,
  ) {
    super();
  }

  status(): NodeView {
    return structuredClone(this.view);
  }

  private set(patch: Partial<NodeView>): void {
    // The view reaches the interface: full paths go to the log only, the view keeps names.
    if (patch.error) {
      if (hidePaths(patch.error) !== patch.error) console.log(`[node] ${patch.error}`);
      patch = { ...patch, error: hidePaths(patch.error) };
    }
    if (patch.binary) patch = { ...patch, binary: baseName(patch.binary) };
    this.view = { ...this.view, ...patch };
    this.emit('status', this.status());
  }

  /** The node's JSON-RPC (embedded or external); throws when no node is configured. */
  rpc(): RpcCall {
    if (this.externalRpc) return this.externalRpc;
    if (this.manager) return this.manager.rpc;
    throw new Error('no node is running');
  }

  /** Whether the node answers (the RPC works). */
  ready(): boolean {
    return this.view.sync !== undefined && (this.view.state === 'running' || this.view.state === 'external');
  }

  async dataDir(opts?: Options): Promise<string> {
    const o = opts ?? (await this.options.get());
    return join(o.dataDir || join(this.o.userDataDir, 'node'), o.network);
  }

  /** Starts per the options: the lane file and the embedded node, or the external node's RPC. */
  async start(): Promise<void> {
    await this.stop();
    const opts = await this.options.get();
    this.set({ mode: opts.nodeMode, network: opts.network, error: undefined, sync: undefined, lanes: undefined, restarts: 0, proxy: opts.proxy ? nodeProxyArg(opts.proxy) : undefined });
    if (opts.nodeMode === 'external') {
      this.externalRpc = createNodeRpc({
        url: opts.external.url,
        ...(opts.external.cookieFile ? { cookie: async () => (await fs.readFile(opts.external.cookieFile, 'utf8')).trim() } : {}),
        ...(this.o.fetch ? { fetch: this.o.fetch } : {}),
      });
      this.set({ state: 'external' });
      this.poll();
      return;
    }
    const binary = nodeBinaryPath(this.o.location);
    this.set({ dataDirName: baseName(await this.dataDir(opts)) });
    if (!nodeBinaryExists(binary)) {
      console.log(`[node] nb-node not found at ${binary}`);
      // NB_GUI_ALLOW_NO_NODE=1 (a local look at the app): no nb-node is expected, so this is not shown as a failure.
      if (process.env['NB_GUI_ALLOW_NO_NODE'] === '1') {
        this.set({ state: 'stopped', binary, error: 'Embedded node: not installed in this run (NB_GUI_ALLOW_NO_NODE=1). Balances and history need the node, or your own node under Options.' });
        return;
      }
      this.set({ state: 'no-binary', binary, error: 'Embedded node: not installed. This build carries no node program; connect to your own node under Options.' });
      return;
    }
    const dir = await this.dataDir(opts);
    const lanesDir = join(dir, 'lanes');
    const env = lanesFromEnv();
    const specs: LaneSpec[] = LANES[opts.network] ?? (env ? [env] : []);
    if (specs.length) {
      this.set({ state: 'lanes' });
      this.abort = new AbortController();
      try {
        for (const spec of specs) {
          await ensureLanes(spec, lanesDir, {
            signal: this.abort.signal,
            ...(opts.lanesToken ? { token: opts.lanesToken } : {}),
            ...(this.o.fetch ? { fetch: this.o.fetch } : opts.proxy ? { fetch: proxiedFetch(opts.proxy) } : {}),
            onProgress: (p) => this.set({ lanes: p }),
          });
        }
      } catch (e) {
        this.set({ state: 'failed', error: `Lane file: ${e instanceof Error ? e.message : String(e)} (the download resumes at the next start)` });
        return;
      } finally {
        this.abort = null;
      }
    }
    const d = DEFAULT_PORTS[opts.network];
    const cfg: NodeConfig = {
      command: binary,
      network: opts.network,
      dataDir: join(dir, 'chain'),
      lanesDir,
      ports: { p2p: opts.ports.p2p || d.p2p, rpc: opts.ports.rpc || d.rpc, work: opts.ports.work || d.work },
      listenAll: opts.listenAll,
      addNodes: opts.addNodes,
      ...(opts.maxPeers ? { maxPeers: opts.maxPeers } : {}),
      ...(opts.proxy ? { proxy: nodeProxyArg(opts.proxy) } : {}),
    };
    const m = this.o.manager ? this.o.manager(cfg) : new NodeManager(cfg, this.o.fetch ? { fetch: this.o.fetch } : {});
    this.manager = m;
    m.on('status', (s: NodeStatus) => this.set({ state: s.state, restarts: s.restarts, ...(s.lastExit ? { error: `nb-node stopped: ${s.lastExit}` } : {}) }));
    await m.start();
    this.poll();
  }

  private poll(): void {
    if (this.timer) clearInterval(this.timer);
    const tick = async () => {
      try {
        const sync = await syncStatus(this.rpc());
        if (sync.network !== this.view.network) {
          this.set({ sync, error: `the node runs ${sync.network}, the wallet is set to ${this.view.network}` });
          return;
        }
        this.manager?.markRunning();
        this.set({ sync, ...(this.view.state === 'starting' ? { state: 'running' } : {}) });
      } catch (e) {
        if (this.view.state === 'external') this.set({ sync: undefined, error: `the node does not answer: ${e instanceof Error ? e.message : String(e)}` });
      }
    };
    void tick();
    this.timer = setInterval(() => void tick(), this.o.pollMs ?? 3000);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort?.abort();
    this.externalRpc = null;
    const m = this.manager;
    this.manager = null;
    if (m) await m.stop();
    this.set({ state: 'stopped', sync: undefined });
  }

  /** The embedded node's last output lines. */
  log(): string[] {
    return this.manager?.status().log ?? [];
  }
}

/** A lane file for networks without a pinned one (regtest, tests): `NB_GUI_LANES_URL` and `NB_GUI_LANES_SHA256`. */
function lanesFromEnv(env: NodeJS.ProcessEnv = process.env): LaneSpec | undefined {
  const url = env['NB_GUI_LANES_URL'];
  const sha256 = env['NB_GUI_LANES_SHA256'];
  return url && sha256 ? { url, sha256 } : undefined;
}
