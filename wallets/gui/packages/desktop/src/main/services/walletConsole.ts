/**
 * The wallet's commands of the RPC console (console.ts WALLET_METHODS), answered by the open wallet of this app, as
 * Bitcoin-Qt's console reaches its wallet. Payments show the same confirmation as the Send screen; a locked wallet
 * makes the console ask for the password (ConsoleNeedsUnlock), never take it as an argument.
 */
import { LOCK_MLDSA65, type Core } from '@neuralblock/core';
import { formatAmount, parseAmount, type SpendPlan } from '@neuralblock/gui-core';
import { ConsoleError, ConsoleNeedsUnlock } from './console';
import type { WalletsService } from './wallets';

const neu = (units: string | bigint) => formatAmount(BigInt(units));

export interface WalletConsoleDeps {
  wallets: WalletsService;
  core: () => Promise<Core>;
  /** The Send screen's confirmation (a native dialog). */
  confirmSend(walletId: string, plan: SpendPlan): Promise<boolean>;
  /** The save dialog for backupwallet; the path or null. */
  backup(walletId: string): Promise<string | null>;
}

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new ConsoleError(`${what} is missing`);
  return v.trim();
}

function amount(v: unknown): bigint {
  try {
    return parseAmount(typeof v === 'number' ? String(v) : String(v ?? ''));
  } catch {
    throw new ConsoleError(`not an amount of NEU: ${String(v)}`);
  }
}

function feeRate(v: unknown): bigint {
  if (v === undefined || v === null || v === '') return 1n;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isInteger(n) || n < 1) throw new ConsoleError('the fee rate is a whole number of base units per byte, at least 1');
  return BigInt(n);
}

export async function walletCommand(d: WalletConsoleDeps, walletId: string | undefined, method: string, params: unknown[]): Promise<unknown> {
  if (!walletId) throw new ConsoleError(`${method}: no wallet is open`);
  const w = d.wallets;
  const core = await d.core();
  const meta = await w.meta(walletId);
  const needUnlocked = () => {
    if (!w.unlocked(walletId)) throw new ConsoleNeedsUnlock(`the wallet "${meta.label}" is locked: enter its password to go on`);
  };
  switch (method) {
    case 'getbalance': {
      const b = await w.balances(walletId);
      return { spendable: neu(b.spendable), pending: neu(b.pending), immature: neu(b.immature), total: neu(b.total), height: b.height };
    }
    case 'getnewaddress':
      needUnlocked();
      return w.newAddress(walletId, typeof params[0] === 'string' ? params[0] : '');
    case 'listaddresses':
      return (await w.addresses(walletId)).map((a) => ({ address: a.address, label: a.label, change: a.change, used: a.used, index: a.index }));
    case 'listunspent':
      return (await w.coins(walletId)).map((c) => ({ txid: c.txid, vout: c.vout, address: c.address, label: c.label, amount: neu(c.amount), confirmations: c.confirmations, coinbase: c.coinbase, spendable: c.spendable }));
    case 'listtransactions': {
      const n = params[0] === undefined ? 10 : Number(params[0]);
      if (!Number.isInteger(n) || n < 1) throw new ConsoleError('count is a whole number');
      return (await w.transactions(walletId)).slice(0, n).map((t) => ({ txid: t.txid, amount: neu(t.net), confirmations: t.confirmations, height: t.height ?? null, time: t.time ?? null, coinbase: t.coinbase }));
    }
    case 'gettransaction': {
      const id = str(params[0], 'the txid');
      const t = (await w.transactions(walletId)).find((x) => x.txid === id);
      if (!t) throw new ConsoleError('not a transaction of this wallet');
      return { ...t, net: neu(t.net), received: neu(t.received), sent: neu(t.sent), mine: t.mine.map((m) => ({ ...m, amount: neu(m.amount) })), others: t.others.map((o) => ({ ...o, amount: neu(o.amount) })) };
    }
    case 'sendtoaddress':
    case 'sendmany': {
      needUnlocked();
      const recipients =
        method === 'sendtoaddress'
          ? [{ address: str(params[0], 'the address'), amount: amount(params[1]) }]
          : (() => {
              const o = params[0];
              if (!o || typeof o !== 'object' || Array.isArray(o)) throw new ConsoleError('sendmany takes {"address": amount, …}');
              return Object.entries(o as Record<string, unknown>).map(([address, a]) => ({ address, amount: amount(a) }));
            })();
      for (const r of recipients) if (!core.isAddress(meta.network, r.address)) throw new ConsoleError(`${r.address} is not a ${meta.network} address`);
      const rate = feeRate(method === 'sendtoaddress' ? params[2] : params[1]);
      return w.send(walletId, { recipients, feePerByte: rate }, (plan) => d.confirmSend(walletId, plan));
    }
    case 'signmessage':
      needUnlocked();
      return w.signMessage(walletId, str(params[0], 'the address'), String(params[1] ?? ''));
    case 'verifymessage':
      return w.verifyMessage(meta.network, str(params[0], 'the address'), String(params[2] ?? ''), str(params[1], 'the signature'));
    case 'validateaddress':
    case 'dumpaddress': {
      const address = str(params[0], 'the address');
      for (const net of ['mainnet', 'testnet', 'regtest'] as const) {
        if (!core.isAddress(net, address)) continue;
        const lock = core.lockOfAddress(net, address);
        const lockHex = Buffer.from(lock.lockData).toString('hex');
        const own = net === meta.network && (await w.addresses(walletId)).find((a) => a.address === address);
        return { isvalid: true, address, network: net, type: lock.lockType === LOCK_MLDSA65 ? 'ML-DSA-65 single key' : 'ML-DSA-65 multisig', locktype: lock.lockType, lock: lockHex, ismine: Boolean(own), label: own ? own.label : undefined };
      }
      return { isvalid: false, address };
    }
    case 'walletlock':
      w.lock(walletId);
      return null;
    case 'walletpassphrase':
      if (params.length) throw new ConsoleError('walletpassphrase takes no argument here: the console asks for the password, so it never stays in the history');
      if (w.unlocked(walletId)) return 'already unlocked';
      throw new ConsoleNeedsUnlock(`enter the password of "${meta.label}"`);
    case 'backupwallet': {
      const path = await d.backup(walletId);
      return path ? `saved ${path.split(/[\\/]/).pop()}` : 'not saved';
    }
    default:
      throw new ConsoleError(`${method} is not a wallet command`);
  }
}
