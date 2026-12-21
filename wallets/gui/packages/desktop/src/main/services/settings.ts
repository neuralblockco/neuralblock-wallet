// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Settings: the chain API URLs per network (failover order), stored as settings.json. Defaults
 * come from `NB_GUI_API_<NETWORK>` (comma separated), else the core's defaults.
 */
import { NETWORKS, chainApiEnv } from '@neuralblock/gui-core';
import { NETWORK_LIST, type NetworkName, type Settings } from '../../shared/ipc';
import { arr, isHttpOrigin, obj } from '../../shared/guards';
import type { FileStore } from './fileStore';

const FILE = 'settings.json';
const isUrls = arr(isHttpOrigin, { max: 8 });
const isSettings = obj<Settings>({ apiUrls: obj<Settings['apiUrls']>({ mainnet: isUrls, testnet: isUrls, regtest: isUrls }) });

export function defaultSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const pick = (n: NetworkName) => {
    const fromEnv = (env[chainApiEnv(n)] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return fromEnv.length ? fromEnv : [...NETWORKS[n].defaultApiUrls];
  };
  return { apiUrls: { mainnet: pick('mainnet'), testnet: pick('testnet'), regtest: pick('regtest') } };
}

export class SettingsService {
  private cache: Settings | null = null;
  constructor(private readonly store: FileStore) {}

  async get(): Promise<Settings> {
    if (!this.cache) this.cache = (await this.store.readJson(FILE, isSettings).catch(() => null)) ?? defaultSettings();
    return structuredClone(this.cache);
  }

  async setApiUrls(network: NetworkName, urls: string[]): Promise<Settings> {
    if (!NETWORK_LIST.includes(network)) throw new Error('unknown network');
    const cleaned = urls.map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
    for (const o of cleaned) if (!isHttpOrigin(o)) throw new Error(`invalid URL: ${o} (use http:// or https://)`);
    if (network === 'mainnet') {
      for (const o of cleaned) if (o.startsWith('http://') && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(o)) throw new Error('mainnet chain API URLs must use https:// (plain http only to this computer)');
    }
    const next = await this.get();
    next.apiUrls[network] = cleaned;
    await this.store.writeJson(FILE, next);
    this.cache = next;
    return structuredClone(next);
  }
}
