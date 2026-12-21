// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/** Wires the services together for one user-data directory. */
import { join } from 'node:path';
import { INTERFACE_VERSION, type Core } from '@neuralblock/core';
import type { AppInfo, SessionState, SignerSummary, TreasurySummary } from '../../shared/ipc';
import { IpcError } from '../../shared/ipc';
import { COPYRIGHT } from '../../shared/brand';
import { CeremonyService } from './ceremony';
import { FileStore } from './fileStore';
import { PROPOSAL_EXT, ProposalStore } from './proposalStore';
import { AUTO_LOCK_MS, MAX_UNLOCKED_MS, SessionService } from './session';
import { SettingsService } from './settings';
import { TREASURY_EXT, TreasuryStore } from './treasuryStore';
import { SIGNER_EXT, UnlockedSigner, VaultStore } from './vaultStore';
import { WalletService } from './wallet';
import { NodeService, type NodeServiceOptions } from './node';
import { nodeChainClient } from './nodeChain';
import { Activity, Traffic } from './nodeTools';
import { OptionsService } from './options';
import { WalletsService } from './wallets';
import { MultisigSync } from './multisigSync';

export interface ServicesOptions {
  userDataDir: string;
  productName: string;
  version: string;
  devMode: boolean;
  core: () => Promise<Core>;
  /** SHA-256 of the wallet core this build was made with (shown under About). */
  coreSha256?: string;
  maxUnlockedMs?: number;
  autoLockMs?: number;
  /** Test hooks. */
  fetch?: typeof fetch;
  kdf?: { memoryKiB: number; iterations: number; parallelism: number };
  /** Where the bundled node is (packaged resources or the repository build). */
  location?: NodeServiceOptions['location'];
  /** Test hooks of the node service. */
  node?: Partial<NodeServiceOptions>;
}

export class AppServices {
  readonly settings: SettingsService;
  readonly session: SessionService;
  readonly vaults: VaultStore;
  readonly treasuries: TreasuryStore;
  readonly proposals: ProposalStore;
  readonly ceremony: CeremonyService;
  readonly wallet: WalletService;
  readonly core: () => Promise<Core>;
  readonly options: OptionsService;
  readonly node: NodeService;
  readonly wallets: WalletsService;
  /** Keeps the wallets' files and the Multisig screens the same (multisigSync.ts). */
  readonly multisigSync: MultisigSync;
  /** The wallet core once loaded (init), for the synchronous wallet-key lookup of multisig signing. */
  private loadedCore: Core | null = null;
  readonly activity = new Activity();
  /** getnettotals samples for the traffic graph (main/index.ts samples every 2 s while the node runs). */
  readonly traffic = new Traffic();
  private readonly stores: { signers: FileStore; treasuries: FileStore; proposals: FileStore };

  constructor(private readonly opts: ServicesOptions) {
    this.core = opts.core;
    const dir = (name: string) => new FileStore(join(opts.userDataDir, name));
    this.settings = new SettingsService(dir('settings'));
    this.session = new SessionService(opts.autoLockMs ?? AUTO_LOCK_MS, undefined, opts.maxUnlockedMs ?? MAX_UNLOCKED_MS);
    this.stores = { signers: dir('signers'), treasuries: dir('treasuries'), proposals: dir('proposals') };
    this.vaults = new VaultStore(this.stores.signers, this.core, opts.kdf);
    this.treasuries = new TreasuryStore(this.stores.treasuries, this.core);
    this.proposals = new ProposalStore(this.stores.proposals);
    this.ceremony = new CeremonyService(this.core, this.session, this.treasuries);
    this.options = new OptionsService(dir('settings'));
    this.node = new NodeService(this.options, {
      userDataDir: opts.userDataDir,
      location: opts.location ?? { packaged: false, resourcesPath: '', appPath: process.cwd() },
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...opts.node,
    });
    this.wallets = new WalletsService(dir('wallets'), this.core, () => this.node.rpc(), {
      // A cheaper KDF is a test setting: the wallet files then use the keystore's test costs.
      ...(opts.kdf ? { kdf: { memoryKiB: opts.kdf.memoryKiB, passes: opts.kdf.iterations, lanes: opts.kdf.parallelism }, allowTestKdf: true } : {}),
      ...(opts.autoLockMs ? { autoLockMs: opts.autoLockMs } : {}),
    });
    // The multisig part reads the chain through the wallet's node when it runs that network.
    const nodeClient = async (network: string) => {
      if (!this.node.ready() || this.node.status().network !== network) return null;
      return nodeChainClient(await this.core(), network as 'mainnet', this.node.rpc());
    };
    this.wallet = new WalletService(this.core, this.settings, this.treasuries, this.proposals, this.session, opts.fetch, nodeClient, (r, d) =>
      this.loadedCore ? this.wallets.memberKey(this.loadedCore, d.keys, r.walletId) : null,
    );
    this.multisigSync = new MultisigSync(this.core, this.wallets, this.treasuries, this.proposals);
  }

  /** Loads the core once at start: a missing or wrong module stops the app before any window opens. */
  async init(): Promise<void> {
    this.loadedCore = await this.core();
    await this.migrateFileNames();
  }

  /**
   * First start after NeuralBlock's own extensions: `*.json` files of earlier versions are renamed
   * to `.neuwallet` (signers), `.neutreasury` (treasuries) and `.neupay` (proposals). Contents are
   * unchanged. Returns how many files were renamed.
   */
  async migrateFileNames(): Promise<number> {
    const renamed = [
      ...(await this.stores.signers.migrateSuffix('.json', SIGNER_EXT)),
      ...(await this.stores.treasuries.migrateSuffix('.json', TREASURY_EXT)),
      ...(await this.stores.proposals.migrateSuffix('.json', PROPOSAL_EXT)),
    ];
    if (renamed.length) console.info(`[startup] renamed ${renamed.length} file(s) to NeuralBlock's extensions`);
    return renamed.length;
  }

  info(): AppInfo {
    return {
      productName: this.opts.productName,
      version: this.opts.version,
      copyright: COPYRIGHT,
      license: 'Apache-2.0',
      coreInterface: INTERFACE_VERSION,
      coreSha256: this.opts.coreSha256 ?? '',
      autoLockMinutes: Math.round((this.opts.autoLockMs ?? AUTO_LOCK_MS) / 60_000),
      maxUnlockedMinutes: Math.round((this.opts.maxUnlockedMs ?? MAX_UNLOCKED_MS) / 60_000),
      devMode: this.opts.devMode,
      platform: process.platform,
    };
  }

  async unlock(id: string, password: string): Promise<SessionState> {
    let signer: UnlockedSigner;
    try {
      signer = await this.vaults.unlock(id, password);
    } catch (e) {
      throw new IpcError('unlock-failed', e instanceof Error ? e.message : String(e));
    }
    return this.session.adopt(signer);
  }

  /** A signer just created or imported is unlocked: it becomes the session's signer. */
  adoptNew(created: { summary: SignerSummary; vault: UnlockedSigner['vault'] }): SignerSummary {
    this.session.adopt(new UnlockedSigner(created.vault, created.summary.label, created.summary.fingerprint));
    return created.summary;
  }

  async treasurySummaries(): Promise<TreasurySummary[]> {
    const me = this.session.current<UnlockedSigner>();
    const out: TreasurySummary[] = [];
    for (const r of await this.treasuries.list()) {
      try {
        out.push(await this.treasuries.summary(r, me?.vault.publicKey));
      } catch (e) {
        console.warn(`[treasury] ${r.id} cannot be shown: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return out;
  }

  async removeTreasury(id: string): Promise<void> {
    await this.proposals.removeAll(id);
    await this.treasuries.remove(id);
  }

  dispose(): void {
    this.session.dispose();
    this.wallets.dispose();
  }
}
