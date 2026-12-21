// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The IPC contract between the renderer (through the preload bridge, `window.nbt`) and the main
 * process. Only public data and member-typed input cross it: seeds never do, and the renderer
 * never loads the wallet core. Amounts cross as decimal strings of base units.
 */

import { hidePaths } from './paths';
import type { Options } from './options';
import type { BannedRow, TrafficView, ActivitySample, AddressRow, Balances, CoinRow, NodeView, PeerRow, PhraseKeystoreView, PlanView, SendRequest, TxRow, UpdateView, WalletSummary } from './walletTypes';

export type NetworkName = 'mainnet' | 'testnet' | 'regtest';
export const NETWORK_LIST: readonly NetworkName[] = ['mainnet', 'testnet', 'regtest'];

export const CHANNELS = {
  'app.info': 'nbt:app.info',
  'app.getSettings': 'nbt:app.getSettings',
  'app.setApiUrls': 'nbt:app.setApiUrls',
  'app.probe': 'nbt:app.probe',
  'app.touch': 'nbt:app.touch',
  'app.copy': 'nbt:app.copy',
  'app.rendererReady': 'nbt:app.rendererReady',
  'files.open': 'nbt:files.open',
  'files.saveText': 'nbt:files.saveText',
  'signer.list': 'nbt:signer.list',
  'signer.create': 'nbt:signer.create',
  'signer.importKeyLine': 'nbt:signer.importKeyLine',
  'signer.importVaultFile': 'nbt:signer.importVaultFile',
  'signer.exportVaultFile': 'nbt:signer.exportVaultFile',
  'signer.exportPublicKey': 'nbt:signer.exportPublicKey',
  'signer.revealKeyLine': 'nbt:signer.revealKeyLine',
  'signer.changePassword': 'nbt:signer.changePassword',
  'signer.remove': 'nbt:signer.remove',
  'session.state': 'nbt:session.state',
  'session.unlock': 'nbt:session.unlock',
  'session.lock': 'nbt:session.lock',
  'ceremony.assemble': 'nbt:ceremony.assemble',
  'ceremony.preview': 'nbt:ceremony.preview',
  'ceremony.confirm': 'nbt:ceremony.confirm',
  'ceremony.addReceipt': 'nbt:ceremony.addReceipt',
  'treasury.list': 'nbt:treasury.list',
  'treasury.get': 'nbt:treasury.get',
  'treasury.exportDescriptor': 'nbt:treasury.exportDescriptor',
  'treasury.exportReceipt': 'nbt:treasury.exportReceipt',
  'treasury.remove': 'nbt:treasury.remove',
  'wallet.refresh': 'nbt:wallet.refresh',
  'wallet.feeEstimates': 'nbt:wallet.feeEstimates',
  'proposal.create': 'nbt:proposal.create',
  'proposal.import': 'nbt:proposal.import',
  'proposal.importAny': 'nbt:proposal.importAny',
  'proposal.list': 'nbt:proposal.list',
  'proposal.get': 'nbt:proposal.get',
  'proposal.sign': 'nbt:proposal.sign',
  'proposal.export': 'nbt:proposal.export',
  'proposal.broadcast': 'nbt:proposal.broadcast',
  'proposal.abandon': 'nbt:proposal.abandon',
  'app.checkUpdate': 'nbt:app.checkUpdate',
  'options.get': 'nbt:options.get',
  'options.set': 'nbt:options.set',
  'node.status': 'nbt:node.status',
  'node.start': 'nbt:node.start',
  'node.stop': 'nbt:node.stop',
  'node.log': 'nbt:node.log',
  'node.peers': 'nbt:node.peers',
  'node.info': 'nbt:node.info',
  'node.activity': 'nbt:node.activity',
  'node.console': 'nbt:node.console',
  'node.traffic': 'nbt:node.traffic',
  'node.banned': 'nbt:node.banned',
  'node.features': 'nbt:node.features',
  'node.networkInfo': 'nbt:node.networkInfo',
  'node.disconnect': 'nbt:node.disconnect',
  'node.ban': 'nbt:node.ban',
  'node.unban': 'nbt:node.unban',
  'node.clearBanned': 'nbt:node.clearBanned',
  'node.completions': 'nbt:node.completions',
  'node.model': 'nbt:node.model',
  'node.modelStats': 'nbt:node.modelStats',
  'node.ask': 'nbt:node.ask',
  'node.addNode': 'nbt:node.addNode',
  'node.showDataDir': 'nbt:node.showDataDir',
  'wallets.list': 'nbt:wallets.list',
  'wallets.keystore': 'nbt:wallets.keystore',
  'wallets.createWithPhrase': 'nbt:wallets.createWithPhrase',
  'wallets.verifyPhrase': 'nbt:wallets.verifyPhrase',
  'wallets.restore': 'nbt:wallets.restore',
  'wallets.importKeyLine': 'nbt:wallets.importKeyLine',
  'wallets.detect': 'nbt:wallets.detect',
  'wallets.importBackup': 'nbt:wallets.importBackup',
  'wallets.dismissNotice': 'nbt:wallets.dismissNotice',
  'wallets.backup': 'nbt:wallets.backup',
  'wallets.unlock': 'nbt:wallets.unlock',
  'wallets.lock': 'nbt:wallets.lock',
  'wallets.changePassword': 'nbt:wallets.changePassword',
  'wallets.remove': 'nbt:wallets.remove',
  'wallets.rename': 'nbt:wallets.rename',
  'wallets.addresses': 'nbt:wallets.addresses',
  'wallets.newAddress': 'nbt:wallets.newAddress',
  'wallets.setLabel': 'nbt:wallets.setLabel',
  'wallets.addressBook': 'nbt:wallets.addressBook',
  'wallets.saveContact': 'nbt:wallets.saveContact',
  'wallets.removeContact': 'nbt:wallets.removeContact',
  'wallets.sync': 'nbt:wallets.sync',
  'wallets.balances': 'nbt:wallets.balances',
  'wallets.transactions': 'nbt:wallets.transactions',
  'wallets.coins': 'nbt:wallets.coins',
  'wallets.plan': 'nbt:wallets.plan',
  'wallets.send': 'nbt:wallets.send',
  'wallets.signMessage': 'nbt:wallets.signMessage',
  'wallets.verifyMessage': 'nbt:wallets.verifyMessage',
} as const;
export type ChannelKey = keyof typeof CHANNELS;
export const EVENT_CHANNEL = 'nbt:event';

export interface AppInfo {
  productName: string;
  version: string;
  /** About: the author and licence. */
  copyright: string;
  license: string;
  /** The wallet core's interface version, once loaded. */
  coreInterface: number;
  /** SHA-256 of nb_wasm.wasm, checked at start against the value built into the app. */
  coreSha256: string;
  autoLockMinutes: number;
  maxUnlockedMinutes: number;
  devMode: boolean;
  /** process.platform (Options: start at login is not offered on Linux). */
  platform: string;
}

export interface Settings {
  /** Chain API URLs per network, in failover order. */
  apiUrls: Record<NetworkName, string[]>;
}

export interface OriginProbe {
  origin: string;
  down: boolean;
  reason: string;
  chainid?: string;
  tip?: number;
}

export interface SignerSummary {
  id: string;
  label: string;
  /** Hex of the key's type-3 lock data: what `nb-wallet lock` prints for this key. */
  publicKeyHash: string;
  /** The first 8 bytes of it, grouped for reading aloud. */
  fingerprint: string;
  createdAt: string;
}

export type AutoLockReason = 'idle' | 'max-lifetime' | 'lock-screen' | 'suspend' | 'shutdown';

export interface SessionState {
  unlocked: boolean;
  signerId?: string;
  label?: string;
  fingerprint?: string;
  lockAt?: number;
}

export interface TreasuryKeyView {
  index: number;
  fingerprint: string;
  label?: string;
  confirmed: boolean;
}

/** The facts members compare aloud, plus where this device stands. */
export interface TreasuryPreview {
  network: NetworkName;
  name?: string;
  m: number;
  n: number;
  address: string;
  lock: string;
  lockGrouped: string;
  descriptorHash: string;
  keys: TreasuryKeyView[];
  /** This device's key index, when an unlocked signer is in the treasury. */
  myIndex?: number;
  /** Bytes of one input's witness and how many inputs fit a transaction (with two outputs). */
  witnessBytes: number;
  maxInputs: number;
}

export interface TreasurySummary extends TreasuryPreview {
  id: string;
  createdAt: string;
  /** Pinned at the first successful contact with the chain API; every later contact must report the same. */
  chainId?: string;
  signerId?: string;
  ceremonyComplete: boolean;
  /** Receipt problems (an invalid file someone sent). */
  rejectedReceipts: string[];
}

export interface UtxoView {
  txid: string;
  vout: number;
  amount: string;
  confirmed: boolean;
  height?: number;
  coinbase: boolean;
  spendable: boolean;
}

export interface HistoryRow {
  txid: string;
  confirmed: boolean;
  height?: number;
  /** Net effect on the treasury in base units (negative for spends), when the API's prevouts tell. */
  delta?: string;
}

export interface WalletView {
  tip: number;
  spendable: string;
  pending: string;
  utxos: UtxoView[];
  history: HistoryRow[];
  chainId: string;
  refreshedAt: string;
}

export type ProposalStatus = 'collecting' | 'ready' | 'broadcast' | 'confirmed' | 'abandoned';

export interface ProposalView {
  id: string;
  treasuryId: string;
  status: ProposalStatus;
  createdAt: string;
  txid: string;
  inputs: Array<{ txid: string; index: number; amount: string; address: string }>;
  outputs: Array<{ address: string; amount: string; change: boolean }>;
  fee: string;
  signedBytes: number;
  feePerByte: string;
  m: number;
  n: number;
  signed: number;
  signers: number[];
  /** Whether this device's unlocked signer has signed every input. */
  signedByMe?: boolean;
  broadcastTxid?: string;
  note?: string;
}

export interface PaymentInput {
  address: string;
  /** NEU, decimal (up to 8 decimals). */
  amount: string;
}

export interface OpenedFile {
  name: string;
  text: string;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export type NbtEvent =
  | { type: 'session'; state: SessionState; reason?: AutoLockReason }
  | { type: 'node'; view: NodeView }
  /** A wallet locked (by hand, idle, sleep) or unlocked. */
  | { type: 'walletLock'; id: string; unlocked: boolean; reason?: string }
  /** A wallet's index moved (new blocks, mempool) or a payment arrived. */
  | { type: 'wallet'; id: string; height: number; tip: number; atTip: boolean; incoming: TxRow[] }
  /** A `neu:` payment link the operating system opened with the app. */
  | { type: 'uri'; uri: string }
  /** A `.neupay`, `.neutreasury` or `.neuwallet` file the operating system opened with the app (double click). */
  | { type: 'file'; kind: 'wallet' | 'treasury' | 'pay'; name: string; text: string };

export interface NbtApi {
  app: {
    info(): Promise<AppInfo>;
    getSettings(): Promise<Settings>;
    setApiUrls(network: NetworkName, urls: string[]): Promise<Settings>;
    probe(network: NetworkName): Promise<OriginProbe[]>;
    touch(): Promise<void>;
    /** Puts text on the system clipboard (Electron's clipboard, from the main process). */
    copy(req: { text: string }): Promise<void>;
    /** Sent once the renderer listens for events: files and links opened with the app are then delivered. */
    rendererReady(): Promise<void>;
    checkUpdate(): Promise<UpdateView>;
  };
  files: {
    open(req: { title: string; filters?: FileFilter[] }): Promise<OpenedFile | null>;
    saveText(req: { title: string; defaultName: string; text: string; filters?: FileFilter[] }): Promise<string | null>;
  };
  signer: {
    list(): Promise<SignerSummary[]>;
    create(req: { label: string; password: string }): Promise<SignerSummary>;
    importKeyLine(req: { label: string; keyLine: string; password: string }): Promise<SignerSummary>;
    importVaultFile(req: { text: string }): Promise<SignerSummary>;
    exportVaultFile(id: string): Promise<string | null>;
    exportPublicKey(id: string): Promise<string | null>;
    revealKeyLine(req: { id: string; password: string }): Promise<string | null>;
    changePassword(req: { id: string; oldPassword: string; newPassword: string }): Promise<SignerSummary>;
    remove(id: string): Promise<boolean>;
  };
  session: {
    state(): Promise<SessionState>;
    unlock(req: { id: string; password: string }): Promise<SessionState>;
    lock(): Promise<SessionState>;
  };
  ceremony: {
    /** Coordinator: n public key files (text) in order, with labels → the descriptor text and its view. */
    assemble(req: { network: NetworkName; name: string; m: number; keys: Array<{ text: string; label: string }> }): Promise<{ descriptor: string; preview: TreasuryPreview }>;
    /** Any member: what a descriptor file means on this device, before confirming. */
    preview(req: { text: string; network: NetworkName }): Promise<TreasuryPreview>;
    /** A member confirms (unlocked signer in the treasury): stores the treasury and writes this member's receipt. */
    confirm(req: { text: string; network: NetworkName; expectedAddress?: string }): Promise<{ treasury: TreasurySummary; receipt: string }>;
    /** Adds another member's receipt to the treasury's ceremony record. */
    addReceipt(req: { treasuryId: string; text: string }): Promise<TreasurySummary>;
  };
  treasury: {
    list(): Promise<TreasurySummary[]>;
    get(id: string): Promise<TreasurySummary>;
    exportDescriptor(req: { id: string; cli: boolean }): Promise<string | null>;
    exportReceipt(id: string): Promise<string | null>;
    remove(id: string): Promise<boolean>;
  };
  wallet: {
    refresh(treasuryId: string): Promise<WalletView>;
    feeEstimates(treasuryId: string): Promise<Record<string, number>>;
  };
  proposal: {
    create(req: { treasuryId: string; payments: PaymentInput[]; feePerByte?: string; note?: string }): Promise<ProposalView>;
    /** Reads a pending file (from the CLI or another member); signatures are merged into a known proposal. */
    import(req: { treasuryId: string; text: string }): Promise<ProposalView>;
    /** A pending file opened from the system: into the treasury it belongs to, or a clear error when none is here. */
    importAny(req: { text: string }): Promise<{ treasuryId: string; proposal: ProposalView }>;
    list(treasuryId: string): Promise<ProposalView[]>;
    get(req: { treasuryId: string; id: string }): Promise<ProposalView>;
    /** Shows the inputs, outputs and fee in a native dialog, then signs with the unlocked signer. */
    sign(req: { treasuryId: string; id: string }): Promise<ProposalView>;
    export(req: { treasuryId: string; id: string }): Promise<string | null>;
    broadcast(req: { treasuryId: string; id: string }): Promise<ProposalView>;
    abandon(req: { treasuryId: string; id: string }): Promise<ProposalView>;
  };
  options: {
    get(): Promise<Options>;
    set(patch: Partial<Options>): Promise<Options>;
  };
  node: {
    status(): Promise<NodeView>;
    start(): Promise<NodeView>;
    stop(): Promise<NodeView>;
    log(): Promise<string[]>;
    peers(): Promise<PeerRow[]>;
    info(): Promise<{ info: Record<string, unknown>; mempool: number; model: Record<string, unknown> | null }>;
    activity(): Promise<ActivitySample[]>;
    /** Every outcome as console text (an error code and message, "node not running", or the result as JSON). */
    console(req: { line: string; walletId?: string }): Promise<{ text: string; error: boolean; action?: 'unlock' }>;
    /** In/out bytes per second from getnettotals (sampled every 2 s, 10 minutes kept) and the totals. */
    traffic(): Promise<TrafficView>;
    banned(): Promise<BannedRow[]>;
    /** What the node supports: `netTools` (ban list, traffic counters, disconnect) on nb-node with the network tools. */
    features(): Promise<{ netTools: boolean }>;
    networkInfo(): Promise<Record<string, unknown> & { proxy: string }>;
    /** These ask in a native dialog first; false when the member cancelled. */
    disconnect(req: { addr: string; id: number }): Promise<boolean>;
    ban(req: { addr: string; period: 'hour' | 'day' | 'week' | 'year' }): Promise<boolean>;
    unban(address: string): Promise<boolean>;
    clearBanned(): Promise<boolean>;
    completions(prefix: string): Promise<string[]>;
    model(): Promise<Record<string, unknown>>;
    modelStats(): Promise<Record<string, unknown>>;
    ask(req: { question: string; lane?: number; maxTokens?: number }): Promise<Record<string, unknown>>;
    /** Adds a peer to the node's list (host:port) and restarts the embedded node with it. */
    addNode(addr: string): Promise<Options>;
    /** Opens the node's data folder in Finder / Explorer (the interface shows only its name). */
    showDataDir(): Promise<void>;
  };
  wallets: {
    list(): Promise<WalletSummary[]>;
    keystore(): Promise<PhraseKeystoreView>;
    /** A new wallet: its 24-word phrase is returned this once and must be verified. */
    createWithPhrase(req: { label: string; password: string; network: NetworkName }): Promise<{ id: string; phrase: string; final: boolean }>;
    verifyPhrase(req: { id: string; words: Record<number, string> }): Promise<boolean>;
    restore(req: { label: string; password: string; network: NetworkName; phrase: string; passphrase: string; birthHeight: number }): Promise<string>;
    importKeyLine(req: { label: string; password: string; network: NetworkName; keyLine: string }): Promise<string>;
    /** What a wallet file is before importing it (any NeuralBlock program's, current or older). */
    detect(req: { text: string }): Promise<{ format: string; network: NetworkName | null; needsPassword: boolean; needsNewPassword: boolean }>;
    /**
     * Imports a wallet file: a `.neuwallet` v1 file as it is; older formats with `password` (key lines with
     * `newPassword`), converted to v1.
     */
    importBackup(req: { text: string; password?: string; newPassword?: string; network?: NetworkName; label?: string }): Promise<string>;
    /** Hides the one-time notice of a wallet converted from a pre-release build. */
    dismissNotice(id: string): Promise<void>;
    backup(id: string): Promise<string | null>;
    unlock(req: { id: string; password: string }): Promise<WalletSummary[]>;
    lock(id: string): Promise<WalletSummary[]>;
    changePassword(req: { id: string; oldPassword: string; newPassword: string }): Promise<void>;
    remove(id: string): Promise<boolean>;
    rename(req: { id: string; label: string }): Promise<void>;
    addresses(id: string): Promise<AddressRow[]>;
    newAddress(req: { id: string; label: string }): Promise<string>;
    setLabel(req: { id: string; address: string; label: string }): Promise<void>;
    addressBook(id: string): Promise<Array<{ address: string; label: string }>>;
    saveContact(req: { id: string; address: string; label: string }): Promise<void>;
    removeContact(req: { id: string; address: string }): Promise<void>;
    sync(id: string): Promise<{ atTip: boolean; height: number; tip: number }>;
    balances(id: string): Promise<Balances>;
    transactions(id: string): Promise<TxRow[]>;
    coins(id: string): Promise<CoinRow[]>;
    plan(req: SendRequest): Promise<PlanView>;
    /** Shows the payment in a native dialog, then signs and broadcasts it. */
    send(req: SendRequest): Promise<string>;
    signMessage(req: { id: string; address: string; message: string }): Promise<string>;
    verifyMessage(req: { network: NetworkName; address: string; message: string; signature: string }): Promise<boolean>;
  };
  onEvent(listener: (ev: NbtEvent) => void): () => void;
}

export interface IpcErrorShape {
  code: string;
  message: string;
}

export class IpcError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'IpcError';
  }
}

const ERROR_PREFIX = 'NBT_ERR:';

export function encodeError(e: unknown): string {
  if (e instanceof IpcError) return `${ERROR_PREFIX}${e.code}:${hidePaths(e.message)}`;
  if (e && typeof e === 'object' && 'code' in e && (e as { code: unknown }).code === 'bad-payload') {
    return `${ERROR_PREFIX}bad-payload:${(e as unknown as Error).message}`;
  }
  const msg = e instanceof Error ? e.message : String(e);
  // Errors reach the interface: no full filesystem paths (see paths.ts).
  return `${ERROR_PREFIX}internal:${hidePaths(msg)}`;
}

export function decodeError(message: string): IpcErrorShape {
  const i = message.indexOf(ERROR_PREFIX);
  if (i < 0) return { code: 'internal', message };
  const rest = message.slice(i + ERROR_PREFIX.length);
  const j = rest.indexOf(':');
  if (j < 0) return { code: 'internal', message: rest };
  return { code: rest.slice(0, j), message: rest.slice(j + 1) };
}
