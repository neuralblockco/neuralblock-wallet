// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The three NeuralBlock networks. A treasury is created on one of them; the choice is stored in its
 * configuration and never changes. Address prefixes come from `@neuralblock/core` (`NETWORKS`).
 */
import { NETWORKS as CORE_NETWORKS, type Network } from '@neuralblock/core';

export type { Network };
export const NETWORK_NAMES: readonly Network[] = ['mainnet', 'testnet', 'regtest'];

/** Environment variable with chain API URLs for a network, comma separated: `NB_GUI_API_<NETWORK>`. */
export function chainApiEnv(network: Network): string {
  return `NB_GUI_API_${network.toUpperCase()}`;
}

export interface NetworkInfo {
  name: Network;
  /** Address prefix (`neu`, `tneu`, `rneu`). */
  prefix: string;
  /** Default chain API URLs, in failover order. Users set their own in Settings. */
  defaultApiUrls: string[];
  /**
   * The network's chain id (its genesis block id, hex), once the network's genesis is fixed. When
   * set, a chain API reporting any other chain id is never used and no treasury is pinned to
   * another one. Unset, each treasury pins the chain id it first sees (trust on first use).
   */
  genesisChainId?: string;
}

/**
 * Genesis ids: empty until each network's `GENESIS_TIME` and genesis block are fixed (mainnet and
 * testnet), and always empty for regtest, whose genesis each operator makes.
 *
 * Defaults: no public chain API is announced yet, so mainnet and testnet start empty (the user
 * enters URLs, or `NB_GUI_API_<NETWORK>` supplies them); regtest points at a local service.
 */
export const NETWORKS: Record<Network, NetworkInfo> = {
  mainnet: { name: 'mainnet', prefix: CORE_NETWORKS.mainnet.prefix, defaultApiUrls: [] },
  testnet: { name: 'testnet', prefix: CORE_NETWORKS.testnet.prefix, defaultApiUrls: [] },
  regtest: { name: 'regtest', prefix: CORE_NETWORKS.regtest.prefix, defaultApiUrls: ['http://127.0.0.1:3000'] },
};

export function isNetwork(v: unknown): v is Network {
  return v === 'mainnet' || v === 'testnet' || v === 'regtest';
}

/** The network an address belongs to, from its prefix (`neu1…`, `tneu1…`, `rneu1…`), or undefined. */
export function networkOfAddress(address: string): Network | undefined {
  const a = address.trim().toLowerCase();
  for (const n of NETWORK_NAMES) if (a.startsWith(`${NETWORKS[n].prefix}1`)) return n;
  return undefined;
}

/** The network's fixed chain id, lower-case hex, or undefined while it is pinned on first use. */
export function genesisChainId(network: Network): string | undefined {
  const id = NETWORKS[network].genesisChainId;
  return id ? id.toLowerCase() : undefined;
}
