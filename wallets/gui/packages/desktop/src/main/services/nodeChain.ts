/**
 * The multisig part through the wallet's own node: the subset of the chain API client the
 * multisig service uses (chain id, tip, a treasury's outputs, broadcast, transaction status),
 * answered by the node's JSON-RPC (`getinfo`, `getutxos <lock>`, `sendrawtransaction`). The node keeps
 * no address history and no transaction index: history is empty and a transaction's status is
 * found in the mempool or by scanning recent blocks.
 */
import { fromHex, toHex, type Core } from '@neuralblock/core';
import { ChainApiError, type ApiTx, type ApiUtxo, type ChainClient, type Network, type RpcBlock, type RpcCall, type TxStatus } from '@neuralblock/gui-core';

/** How far back `txStatus` looks for a broadcast transaction. */
const STATUS_DEPTH = 50;

export function nodeChainClient(core: Core, network: Network, rpc: RpcCall): ChainClient {
  const info = () => rpc<{ network: string; chainid: string; blocks: number; bestblockhash: string }>('getinfo');
  const checked = async () => {
    const i = await info();
    if (i.network !== network) throw new ChainApiError('wrong-network', `the node runs ${i.network}, not ${network}`);
    return i;
  };
  const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ChainApiError) throw e;
      throw new ChainApiError('unavailable', e instanceof Error ? e.message : String(e));
    }
  };
  return {
    network,
    status: () => ({ origins: [{ origin: 'this wallet\'s node', down: false, reason: 'ok' }] }),
    probe: async () => [{ origin: 'this wallet\'s node', down: false, reason: 'ok' }],
    networkInfo: () => wrap(async () => {
      const i = await checked();
      return { network: i.network, chainid: i.chainid, prefix: '', tip: i.blocks };
    }),
    chainId: () => wrap(async () => (await checked()).chainid),
    tip: () => wrap(async () => {
      const i = await checked();
      return { height: i.blocks, hash: i.bestblockhash };
    }),
    address: (a) => wrap(async () => {
      core.lockOfAddress(network, a);
      const zero = { fundedTxoCount: 0, fundedTxoSum: 0n, spentTxoCount: 0, spentTxoSum: 0n, txCount: 0 };
      return { address: a, chainStats: zero, mempoolStats: zero };
    }),
    utxos: (a) => wrap(async () => {
      await checked();
      const lock = core.lockOfAddress(network, a);
      const rows = await rpc<Array<{ txid: string; index: number; amount: number; locktype: number; height: number; coinbase: boolean }>>('getutxos', [toHex(lock.lockData)]);
      return rows
        .filter((r) => r.locktype === lock.lockType)
        .map<ApiUtxo>((r) => ({ txid: r.txid, vout: r.index, value: BigInt(r.amount), coinbase: r.coinbase, status: { confirmed: true, blockHeight: r.height } }));
    }),
    history: async () => [] as ApiTx[],
    tx: () => Promise.reject(new ChainApiError('not-found', 'the node keeps no transaction index')),
    txHex: () => Promise.reject(new ChainApiError('not-found', 'the node keeps no transaction index')),
    txStatus: (txid) => wrap(async () => {
      const mempool = await rpc<string[]>('getrawmempool');
      if (mempool.includes(txid)) return { confirmed: false } as TxStatus;
      const tip = (await info()).blocks;
      for (let h = tip; h >= Math.max(0, tip - STATUS_DEPTH); h--) {
        const block = await rpc<RpcBlock>('getblock', [await rpc<string>('getblockhash', [h]), true]);
        if (block.tx.some((t) => t.txid === txid)) return { confirmed: true, blockHeight: h, blockHash: block.hash, blockTime: block.time };
      }
      throw new ChainApiError('not-found', 'not in the mempool nor in the last blocks');
    }),
    feeEstimates: async () => ({ '1': 1, '6': 1, '144': 1 }),
    broadcast: (hex) => wrap(async () => {
      try {
        return await rpc<string>('sendrawtransaction', [hex]);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/already/i.test(msg)) return toHex(core.txid(fromHex(hex)));
        throw new ChainApiError('rejected', msg, { status: 400, body: msg });
      }
    }),
    walletAddresses: async () => ({}),
  };
}
