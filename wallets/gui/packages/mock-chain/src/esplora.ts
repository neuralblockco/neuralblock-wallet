// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Esplora-shaped JSON of the mock's state, in the NEU chain API's conventions: integer base units,
 * hex txids in the chain's byte order, `coinbase` on UTXOs, NEU addresses as
 * `scriptpubkey_address` (a NEU output has a lock, not a script).
 */
import { toHex } from '@neuralblock/core';
import { COINBASE_MATURITY } from '@neuralblock/gui-core';
import type { MockChainState, MockOutput, MockTx } from './state.js';

export function isHex64(s: string): boolean {
  return /^[0-9a-f]{64}$/.test(s);
}

const n = (v: bigint) => Number(v);

export function statusJson(state: MockChainState, height: number | undefined): Record<string, unknown> {
  if (height === undefined) return { confirmed: false };
  return { confirmed: true, block_height: height, block_hash: state.blockHashes[height], block_time: 1_800_000_000 + height * 600 };
}

/** A UTXO as `GET /api/address/:a/utxo` serves it, with the API's `mature`, `mature_height` and `spendable`. */
export function utxoJson(state: MockChainState, o: MockOutput): Record<string, unknown> {
  const matureHeight = o.coinbase && o.height !== undefined ? o.height + COINBASE_MATURITY : null;
  const mature = !o.coinbase || (matureHeight !== null && state.height + 1 >= matureHeight);
  return {
    txid: o.txid,
    vout: o.vout,
    value: n(o.amount),
    status: statusJson(state, o.height),
    coinbase: o.coinbase,
    mature,
    mature_height: matureHeight,
    spendable: o.height !== undefined && mature,
  };
}

function lockJson(state: MockChainState, o: { lockType: number; lockData: Uint8Array }): Record<string, unknown> {
  return {
    scriptpubkey: toHex(o.lockData),
    scriptpubkey_type: o.lockType === 4 ? 'mldsa65_multisig' : 'mldsa65',
    lock_type: o.lockType,
    scriptpubkey_address: state.core.address(state.network, o),
  };
}

function stats(outs: MockOutput[], spent: MockOutput[], txCount: number): Record<string, number> {
  return {
    funded_txo_count: outs.length,
    funded_txo_sum: n(outs.reduce((a, o) => a + o.amount, 0n)),
    spent_txo_count: spent.length,
    spent_txo_sum: n(spent.reduce((a, o) => a + o.amount, 0n)),
    tx_count: txCount,
  };
}

export function addressJson(state: MockChainState, address: string): Record<string, unknown> {
  const all = [...state.outputs.values()].filter((o) => o.address === address);
  const spentIn = (o: MockOutput, confirmed: boolean) => {
    if (!o.spentBy) return false;
    const by = state.txs.get(o.spentBy);
    return confirmed ? by?.height !== undefined : by?.height === undefined;
  };
  const txs = state.txsOf(address);
  return {
    address,
    chain_stats: stats(all.filter((o) => o.height !== undefined), all.filter((o) => spentIn(o, true)), txs.filter((t) => t.height !== undefined).length),
    mempool_stats: stats(all.filter((o) => o.height === undefined), all.filter((o) => spentIn(o, false)), txs.filter((t) => t.height === undefined).length),
  };
}

export function txJson(state: MockChainState, t: MockTx): Record<string, unknown> {
  return {
    txid: t.txid,
    version: t.decoded.version,
    locktime: 0,
    size: t.hex.length / 2,
    weight: t.hex.length / 2,
    fee: n(t.fee),
    coinbase: t.coinbase,
    vin: t.decoded.inputs.map((i, k) => {
      const prev = t.prevouts[k];
      return {
        txid: toHex(i.txid),
        vout: i.index,
        is_coinbase: t.prevouts.length === 0,
        sequence: 0xffff_ffff,
        prevout: prev ? { ...lockJson(state, prev), value: n(prev.amount) } : null,
      };
    }),
    vout: t.decoded.outputs.map((o) => ({ ...lockJson(state, o), value: n(o.amount) })),
    status: statusJson(state, t.height),
  };
}
