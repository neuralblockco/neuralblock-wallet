/** Test fixtures: the real wallet core (nb_wasm.wasm), deterministic seeds and treasuries. */
import type { Core } from '@neuralblock/core';
import { loadCoreFromFile } from '../node.js';
import { assembleTreasury } from '../ceremony.js';
import type { Descriptor } from '../descriptor.js';
import type { Network } from '../network.js';
import type { TreasuryUtxo } from '../propose.js';

export const core: Core = await loadCoreFromFile();

/** The seed `[b; 32]`: the same key the CLI's tests make with `WalletKey::from_secret([b; 32])`. */
export function seedOf(b: number): Uint8Array {
  return new Uint8Array(32).fill(b);
}

export function publicKeyOf(b: number): Uint8Array {
  return core.keyFromSeed(seedOf(b)).publicKey;
}

/** An m-of-n treasury over the keys of seeds 1..n. */
export function treasury(m: number, n: number, network: Network = 'testnet'): Descriptor {
  return assembleTreasury(core, { network, m, keys: Array.from({ length: n }, (_, i) => publicKeyOf(i + 1)) });
}

export const CHAIN = new Uint8Array(32).fill(7);
export const OTHER_CHAIN = new Uint8Array(32).fill(8);

export function utxo(byte: number, amount: bigint, extra: Partial<TreasuryUtxo> = {}): TreasuryUtxo {
  return { txid: byte.toString(16).padStart(2, '0').repeat(32), vout: 0, amount, confirmed: true, height: 10, coinbase: false, ...extra };
}
