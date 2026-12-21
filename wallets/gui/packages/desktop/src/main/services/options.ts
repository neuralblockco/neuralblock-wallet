/** Options (options.json): node mode and network, ports, proxy, tray, login item, units, update check. */
import { DEFAULT_OPTIONS, type Options } from '../../shared/options';
import type { FileStore } from './fileStore';

const FILE = 'options.json';
const isPort = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 65535;

/** Validates a whole options object; throws with the first problem. */
export function checkOptions(o: Options): Options {
  if (o.version !== 1) throw new Error('unknown options version');
  if (!['mainnet', 'testnet', 'regtest'].includes(o.network)) throw new Error('unknown network');
  if (!['embedded', 'external'].includes(o.nodeMode)) throw new Error('unknown node mode');
  if (typeof o.dataDir !== 'string' || o.dataDir.length > 1024) throw new Error('bad data folder');
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|[A-Za-z0-9.-]+)(:\d{1,5})?\/?$/.test(o.external.url)) throw new Error('the node URL is http(s)://host:port');
  if (o.external.url.startsWith('http://') && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(o.external.url)) {
    throw new Error('plain http to a node is allowed on this computer only: the cookie would cross the network in clear');
  }
  if (typeof o.external.cookieFile !== 'string' || o.external.cookieFile.length > 1024) throw new Error('bad cookie file');
  if (!isPort(o.ports.p2p) || !isPort(o.ports.rpc) || !isPort(o.ports.work)) throw new Error('ports are 0 (default) to 65535');
  if (!Array.isArray(o.addNodes) || o.addNodes.length > 32 || !o.addNodes.every((n) => /^[A-Za-z0-9.\-[\]:]{1,255}:\d{1,5}$/.test(n))) throw new Error('add nodes as host:port');
  if (!Number.isInteger(o.maxPeers) || o.maxPeers < 0 || o.maxPeers > 1024) throw new Error('max peers is 0 (default) to 1024');
  if (o.proxy && !/^socks5h?:\/\/([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\]):\d{1,5}$/.test(o.proxy)) throw new Error('the proxy is socks5://host:port (the node and the app speak SOCKS5)');
  if (!['NEU', 'mNEU', 'base'].includes(o.unit)) throw new Error('unknown unit');
  if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(o.language)) throw new Error('bad language');
  if (typeof o.lanesToken !== 'string' || o.lanesToken.length > 200) throw new Error('bad token');
  for (const k of ['listenAll', 'startOnLogin', 'closeToTray', 'notifications', 'updateCheck', 'consoleRestricted'] as const) {
    if (typeof o[k] !== 'boolean') throw new Error(`${k} is true or false`);
  }
  return o;
}

export class OptionsService {
  private cache: Options | null = null;
  constructor(private readonly store: FileStore) {}

  async get(): Promise<Options> {
    if (!this.cache) {
      const raw = await this.store.readJson(FILE, (v): v is Partial<Options> => typeof v === 'object' && v !== null).catch(() => null);
      let merged: Options = { ...structuredClone(DEFAULT_OPTIONS), ...(raw ?? {}) } as Options;
      try {
        merged = checkOptions(merged);
      } catch {
        merged = structuredClone(DEFAULT_OPTIONS);
      }
      this.cache = merged;
    }
    return structuredClone(this.cache);
  }

  async set(patch: Partial<Options>): Promise<Options> {
    const next = checkOptions({ ...(await this.get()), ...patch, version: 1 });
    await this.store.writeJson(FILE, next);
    this.cache = next;
    return structuredClone(next);
  }
}
