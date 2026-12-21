/** The wallet's options (Options screen), shared by the main process and the renderer. */
import type { NetworkName } from './ipc';

export type NodeMode = 'embedded' | 'external';
export type DisplayUnit = 'NEU' | 'mNEU' | 'base';

export interface Options {
  version: 1;
  /** The network the embedded node runs and new wallets are made on. */
  network: NetworkName;
  /** Where the node's data and the lane file live; empty: the app's data folder. */
  dataDir: string;
  /** The embedded ledger node, or a node of the user's (URL and cookie file). */
  nodeMode: NodeMode;
  external: { url: string; cookieFile: string };
  /** Ports of the embedded node; 0 means the network's default. */
  ports: { p2p: number; rpc: number; work: number };
  /** Accept incoming peer connections (the peer port on every interface). */
  listenAll: boolean;
  addNodes: string[];
  maxPeers: number;
  /**
   * A SOCKS5 proxy (`socks5://host:port`) for the node's outbound peers (`--proxy`, names resolved by
   * the proxy) and the app's own web requests (lane download, update check). Empty: direct.
   */
  proxy: string;
  startOnLogin: boolean;
  closeToTray: boolean;
  notifications: boolean;
  unit: DisplayUnit;
  language: string;
  /** Off by default: when on, the app checks a signed release manifest; it never installs anything. */
  updateCheck: boolean;
  /** The RPC console allows every method (otherwise read-only methods only). */
  /** Limits the RPC console to the methods that change nothing (default off: every method, as Bitcoin-Qt). */
  consoleRestricted: boolean;
  /** The bearer token for a private lane-file repository (internal testing). */
  lanesToken: string;
}

export const DEFAULT_OPTIONS: Options = {
  version: 1,
  network: 'testnet',
  dataDir: '',
  nodeMode: 'embedded',
  external: { url: 'http://127.0.0.1:17352', cookieFile: '' },
  ports: { p2p: 0, rpc: 0, work: 0 },
  listenAll: false,
  addNodes: [],
  maxPeers: 0,
  proxy: '',
  startOnLogin: false,
  closeToTray: false,
  notifications: true,
  unit: 'NEU',
  language: 'en',
  updateCheck: false,
  consoleRestricted: false,
  lanesToken: '',
};

/** Languages with a translation file; English is the source. */
export const LANGUAGES: Array<{ code: string; name: string }> = [{ code: 'en', name: 'English' }, { code: 'zh', name: '中文（简体）' }];
