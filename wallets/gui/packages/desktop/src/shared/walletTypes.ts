/** Types of the wallet and node part of the IPC contract (amounts as decimal strings of base units). */
import type { NetworkName } from './ipc';

export interface SyncView {
  network: string;
  chainid: string;
  height: number;
  peersHeight: number;
  connections: number;
  syncingModel: boolean;
  progress: number;
  warnings: string;
}

export interface NodeView {
  mode: 'embedded' | 'external';
  network: NetworkName;
  state: 'stopped' | 'starting' | 'running' | 'stopping' | 'restarting' | 'failed' | 'external' | 'lanes' | 'no-binary';
  sync?: SyncView;
  lanes?: { phase: 'download' | 'verify' | 'decompress' | 'ready'; done: number; total?: number };
  error?: string;
  restarts: number;
  memoryGb: number;
  /** The node program's file name (never its full path: the interface shows no paths). */
  binary?: string;
  /** The data folder's name ("Show in Finder" opens it). */
  dataDirName?: string;
  proxy?: string;
}

export interface PeerRow {
  id: number;
  addr: string;
  inbound: boolean;
  version: number;
  subver: string;
  height: number;
  handshake: boolean;
  connected: number;
  kind: 'full' | 'ledger' | 'unknown';
  /** From the node's network features (may be null or absent on older nodes). */
  ping_ms?: number | null;
  min_ping_ms?: number | null;
  ping_wait_ms?: number | null;
  bytes_sent?: number;
  bytes_recv?: number;
  conn_time?: number;
}

export interface BannedRow {
  address: string;
  ban_created: number;
  banned_until: number;
  reason: 'manual' | 'misbehaving' | string;
}

export interface TrafficView {
  points: Array<{ t: number; inBps: number; outBps: number }>;
  totalRecv: number;
  totalSent: number;
}

export interface ActivitySample {
  t: number;
  height: number;
  connections: number;
  mempool: number;
}

export interface WalletSummary {
  id: string;
  label: string;
  network: NetworkName;
  unlocked: boolean;
  hasPhrase: boolean;
  phraseVerified: boolean;
  keystoreFinal: boolean;
  /** A pre-release build's wallet, converted to .neuwallet v1 at its next unlock. */
  preRelease?: boolean;
  /** Converted from a pre-release wallet: the one-time notice is still to be shown. */
  convertedNotice?: boolean;
  createdAt: string;
}

export interface Balances {
  spendable: string;
  pending: string;
  immature: string;
  total: string;
  height: number;
  synced: boolean;
}

export interface TxRow {
  txid: string;
  height?: number;
  time?: number;
  net: string;
  received: string;
  sent: string;
  coinbase: boolean;
  mine: Array<{ address: string; amount: string; label: string }>;
  others: Array<{ address: string; amount: string }>;
  confirmations: number;
}

export interface CoinRow {
  txid: string;
  vout: number;
  amount: string;
  address: string;
  label: string;
  height?: number;
  confirmed: boolean;
  coinbase: boolean;
  spendable: boolean;
  confirmations: number;
}

export interface AddressRow {
  address: string;
  label: string;
  index: number | null;
  change: boolean;
  used: boolean;
}

export interface SendRequest {
  id: string;
  recipients: Array<{ address: string; amount: string }>;
  /** Base units per byte (≥ 1). */
  feePerByte: string;
  /** Coin control: outpoints `txid:vout`. */
  selected?: string[];
}

export interface PlanView {
  inputs: Array<{ txid: string; vout: number; amount: string }>;
  outputs: Array<{ address: string; amount: string; change: boolean }>;
  fee: string;
  size: number;
  change: string;
}

export interface UpdateView {
  checked: boolean;
  newer: boolean;
  current: string;
  latest?: string;
  notes?: string;
  reason?: string;
}

export interface PhraseKeystoreView {
  id: string;
  final: boolean;
  words: number;
}
