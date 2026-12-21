/**
 * IPC handlers of the wallet, node and options parts. Every payload is checked with a guard first;
 * sending a payment and removing a wallet go through native dialogs.
 */
import type { Core } from '@neuralblock/core';
import { KEYSTORE_ID, formatAmount, type SpendPlan } from '@neuralblock/gui-core';
import { fileName, saveFilters } from '../shared/fileKinds';
import { arr, assertGuard, int, isAddress, isFeeRate, isLabel, isNetworkName, isTextFile, obj, opt, record, str, type Guard } from '../shared/guards';
import { IpcError, type ChannelKey, type NetworkName } from '../shared/ipc';
import type { Options } from '../shared/options';
import type { PlanView, SendRequest } from '../shared/walletTypes';
import type { AppServices } from './services';
import { checkOptions } from './services/options';
import { checkForUpdate } from './services/update';
import { proxiedFetch } from './node/proxy';
import { BAN_DURATIONS, NO_NET_TOOLS, banPeer, clearBanned, completions, consoleAnswer, disconnectPeer, isMissingMethod, unban } from './services/nodeTools';
import { walletCommand } from './services/walletConsole';
import { tr } from '../shared/i18n';

/** A network-tools call; on a node without them, a clear 'unsupported' error the screens show as a note. */
async function netTool<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (isMissingMethod(e)) throw new IpcError('unsupported', NO_NET_TOOLS);
    throw e;
  }
}

type Handler = (...args: unknown[]) => Promise<unknown>;

export interface WalletIpcContext {
  confirm(text: { message: string; detail: string }, ok: string): Promise<boolean>;
  saveText(title: string, defaultName: string, text: string, filters: Array<{ name: string; extensions: string[] }>): Promise<string | null>;
  version: string;
  /** Called after options change (login item, tray). */
  optionsChanged(o: Options): void;
  /** Opens a folder in Finder / Explorer. */
  showFolder?(path: string): Promise<void>;
  /** The renderer listens for events: files and links opened with the app can be handed over. */
  rendererReady?(): void;
}

const isWalletId = str({ min: 16, max: 16, pattern: /^[0-9a-f]{16}$/ });
const isPassword = str({ min: 1, max: 1024 });
/** A new wallet password: at least 6 characters, as the web wallet's (a strength meter shows that longer is safer). */
const isNewPassword = str({ min: 6, max: 1024 });
const isBaseUnits = str({ min: 1, max: 20, pattern: /^\d+$/ });
const isOutpoint = str({ max: 80, pattern: /^[0-9a-f]{64}:\d{1,5}$/ });
const isSend: Guard<SendRequest> = obj<SendRequest>({
  id: isWalletId,
  recipients: arr(obj<{ address: string; amount: string }>({ address: isAddress, amount: isBaseUnits }), { min: 1, max: 254 }),
  feePerByte: isFeeRate,
  selected: opt(arr(isOutpoint, { min: 1, max: 255 })),
});

function sendArgs(r: SendRequest) {
  return {
    recipients: r.recipients.map((x) => ({ address: x.address.trim(), amount: BigInt(x.amount) })),
    feePerByte: BigInt(r.feePerByte),
    ...(r.selected ? { selected: r.selected } : {}),
  };
}

export function planView(core: Core, network: NetworkName, p: SpendPlan & { changeAddress?: string }): PlanView {
  const changeLock = p.change > 0n ? p.outputs[p.outputs.length - 1] : undefined;
  return {
    inputs: p.inputs.map((c) => ({ txid: c.txid, vout: c.vout, amount: String(c.amount) })),
    outputs: p.outputs.map((o) => ({ address: core.address(network, o), amount: String(o.amount), change: o === changeLock })),
    fee: String(p.fee),
    size: p.size,
    change: String(p.change),
  };
}

export function sendText(walletLabel: string, network: NetworkName, v: PlanView): { message: string; detail: string } {
  const paid = v.outputs.filter((o) => !o.change).reduce((a, o) => a + BigInt(o.amount), 0n);
  return {
    message: tr('Send {0} NEU from \"{1}\"?', { 0: formatAmount(paid), 1: walletLabel }),
    detail: [
      `Network: ${network}`,
      '',
      tr('Pays:'),
      ...v.outputs.map((o) => tr('  {0} NEU to {1}{2}', { 0: formatAmount(BigInt(o.amount)), 1: o.address, 2: o.change ? '  (change, back to this wallet)' : '' })),
      '',
      tr('Spends {0} coin(s), {1} NEU', { 0: v.inputs.length, 1: formatAmount(v.inputs.reduce((a, c) => a + BigInt(c.amount), 0n)) }),
      tr('Fee: {0} NEU for {1} bytes', { 0: formatAmount(BigInt(v.fee)), 1: v.size }),
      '',
      tr('A payment cannot be cancelled once sent.'),
    ].join('\n'),
  };
}

export function walletHandlers(services: AppServices, ctx: WalletIpcContext): Partial<Record<ChannelKey, Handler>> {
  const w = services.wallets;
  const net = async (id: string) => (await w.meta(id)).network;
  return {
    'app.checkUpdate': async () => {
      const o = await services.options.get();
      if (!o.updateCheck) return { checked: false, newer: false, current: ctx.version, reason: 'the update check is off (Options)' };
      return checkForUpdate(await services.core(), ctx.version, o.proxy ? { fetch: proxiedFetch(o.proxy) } : {});
    },

    'options.get': async () => services.options.get(),
    'options.set': async (patch) => {
      assertGuard((v): v is Partial<Options> => typeof v === 'object' && v !== null && !Array.isArray(v), patch, 'options');
      const before = await services.options.get();
      const next = await services.options.set(checkOptions({ ...before, ...patch, version: 1 }));
      ctx.optionsChanged(next);
      const nodeKeys: Array<keyof Options> = ['network', 'dataDir', 'nodeMode', 'external', 'ports', 'listenAll', 'addNodes', 'maxPeers', 'lanesToken'];
      if (nodeKeys.some((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]))) void services.node.start().catch(() => undefined);
      return next;
    },

    'node.status': async () => services.node.status(),
    'node.start': async () => {
      await services.node.start();
      return services.node.status();
    },
    'node.stop': async () => {
      await services.node.stop();
      return services.node.status();
    },
    'node.log': async () => services.node.log(),
    'node.peers': async () => services.node.rpc()('getpeerinfo'),
    'node.info': async () => {
      const rpc = services.node.rpc();
      const info = await rpc<Record<string, unknown>>('getinfo');
      const mempool = (await rpc<string[]>('getrawmempool').catch(() => [])).length;
      const model = await rpc<Record<string, unknown>>('getmodel').catch(() => null);
      // The node reports its SOCKS5 proxy in getnetworkinfo (or getinfo on nodes without it).
      const net = await rpc<Record<string, unknown>>('getnetworkinfo').catch(() => null);
      if (net && typeof net['proxy'] === 'string') info['proxy'] = net['proxy'];
      return { info, mempool, model };
    },
    'node.activity': async () => {
      await services.activity.sample(services.node.rpc()).catch(() => undefined);
      return services.activity.list();
    },
    'node.console': async (req) => {
      assertGuard(obj<{ line: string; walletId?: string }>({ line: str({ min: 1, max: 20_000 }), walletId: opt(isWalletId) }), req, 'command');
      const deps = {
        wallets: w,
        core: () => services.core(),
        confirmSend: async (id: string, plan: SpendPlan) => {
          const m = await w.meta(id);
          const core = await services.core();
          return ctx.confirm(sendText(m.label, m.network, planView(core, m.network, plan)), tr('Send'));
        },
        backup: async (id: string) => {
          const m = await w.meta(id);
          return ctx.saveText(tr('Save the wallet backup'), fileName(`${m.label}-${m.network}`, 'wallet'), await w.backupText(id), saveFilters('wallet'));
        },
      };
      return consoleAnswer(() => services.node.rpc(), req.line, (await services.options.get()).consoleRestricted, (method, params) => walletCommand(deps, req.walletId, method, params));
    },
    'node.completions': async (prefix) => {
      assertGuard(str({ max: 64 }), prefix, 'prefix');
      return completions(prefix, (await services.options.get()).consoleRestricted);
    },
    'node.traffic': async () => services.traffic.view(),
    'node.banned': async () => netTool(() => services.node.rpc()('listbanned')),
    'node.features': async () => {
      const rpc = services.node.rpc();
      try {
        await rpc('getnettotals');
        return { netTools: true };
      } catch (e) {
        if (isMissingMethod(e)) return { netTools: false };
        throw e;
      }
    },
    'node.networkInfo': async () => {
      const rpc = services.node.rpc();
      const info = await rpc<Record<string, unknown>>('getnetworkinfo').catch(() => rpc<Record<string, unknown>>('getinfo'));
      return { proxy: (info['proxy'] as string | undefined) ?? '', ...info };
    },
    'node.disconnect': async (req) => {
      assertGuard(obj<{ addr: string; id: number }>({ addr: str({ min: 3, max: 270 }), id: int({ min: 0 }) }), req, 'peer');
      if (!(await ctx.confirm({ message: tr('Disconnect {0}?', { 0: req.addr }), detail: tr('The node closes the connection; the peer may connect again.') }, tr('Disconnect')))) return false;
      await netTool(() => disconnectPeer(services.node.rpc(), { addr: req.addr }));
      return true;
    },
    'node.ban': async (req) => {
      assertGuard(obj<{ addr: string; period: 'hour' | 'day' | 'week' | 'year' }>({ addr: str({ min: 3, max: 270 }), period: (v): v is 'hour' | 'day' | 'week' | 'year' => typeof v === 'string' && v in BAN_DURATIONS }), req, 'ban');
      if (!(await ctx.confirm({ message: tr('Ban {0} for a {1}?', { 0: req.addr, 1: req.period }), detail: tr('The node disconnects it and refuses its connections until the ban ends (Node → Banned peers to lift it).') }, 'Ban'))) return false;
      await netTool(() => banPeer(services.node.rpc(), req.addr, BAN_DURATIONS[req.period]));
      return true;
    },
    'node.unban': async (address) => {
      assertGuard(str({ min: 3, max: 270 }), address, 'address');
      if (!(await ctx.confirm({ message: tr('Lift the ban on {0}?', { 0: address }), detail: tr('The node accepts its connections again.') }, tr('Unban')))) return false;
      await netTool(() => unban(services.node.rpc(), address));
      return true;
    },
    'node.clearBanned': async () => {
      if (!(await ctx.confirm({ message: tr('Lift every ban?'), detail: tr('Peers banned by hand and for misbehaving can connect again.') }, tr('Clear all')))) return false;
      await netTool(() => clearBanned(services.node.rpc()));
      return true;
    },
    'node.model': async () => services.node.rpc()('getmodel'),
    'node.modelStats': async () => services.node.rpc()('getmodelstats'),
    'node.ask': async (req) => {
      assertGuard(obj<{ question: string; lane?: number; maxTokens?: number }>({ question: str({ min: 1, max: 4000 }), lane: opt(int({ min: 0, max: 127 })), maxTokens: opt(int({ min: 1, max: 2048 })) }), req, 'question');
      const p: Record<string, unknown> = { question: req.question };
      if (req.lane !== undefined) p['lane'] = req.lane;
      if (req.maxTokens !== undefined) p['max_tokens'] = req.maxTokens;
      return services.node.rpc()('askmodel', [p], 900_000);
    },
    'node.showDataDir': async () => {
      const dir = await services.node.dataDir();
      await ctx.showFolder?.(dir);
    },
    'node.addNode': async (addr) => {
      assertGuard(str({ min: 3, max: 270, pattern: /^[A-Za-z0-9.\-[\]:]{1,255}:\d{1,5}$/ }), addr, 'host:port');
      const o = await services.options.get();
      if (o.addNodes.includes(addr)) return o;
      const next = await services.options.set({ addNodes: [...o.addNodes, addr] });
      void services.node.start().catch(() => undefined);
      return next;
    },

    'app.rendererReady': async () => {
      ctx.rendererReady?.();
    },
    'wallets.list': async () => w.list(),
    'wallets.keystore': async () => ({ id: KEYSTORE_ID, final: true, words: 24 }),
    'wallets.createWithPhrase': async (req) => {
      assertGuard(obj<{ label: string; password: string; network: NetworkName }>({ label: isLabel, password: isNewPassword, network: isNetworkName }), req, 'request');
      return w.createWithPhrase(req.label, req.password, req.network);
    },
    'wallets.verifyPhrase': async (req) => {
      assertGuard(obj<{ id: string; words: Record<number, string> }>({ id: isWalletId, words: record(str({ min: 1, max: 16 }), { max: 24 }) }), req, 'request');
      return w.verifyPhrase(req.id, req.words);
    },
    'wallets.restore': async (req) => {
      assertGuard(
        obj<{ label: string; password: string; network: NetworkName; phrase: string; passphrase: string; birthHeight: number }>({
          label: isLabel,
          password: isNewPassword,
          network: isNetworkName,
          phrase: str({ min: 20, max: 400 }),
          passphrase: str({ max: 1024 }),
          birthHeight: int({ min: 0, max: 100_000_000 }),
        }),
        req,
        'request',
      );
      return w.restore(req);
    },
    'wallets.importKeyLine': async (req) => {
      assertGuard(obj<{ label: string; password: string; network: NetworkName; keyLine: string }>({ label: isLabel, password: isNewPassword, network: isNetworkName, keyLine: str({ max: 200 }) }), req, 'request');
      return w.importKeyLine(req);
    },
    'wallets.detect': async (req) => {
      assertGuard(obj<{ text: string }>({ text: isTextFile }), req, 'request');
      return w.detect(req.text);
    },
    'wallets.importBackup': async (req) => {
      assertGuard(
        obj<{ text: string; password?: string; newPassword?: string; network?: NetworkName; label?: string }>({
          text: isTextFile,
          password: opt(isPassword),
          newPassword: opt(isNewPassword),
          network: opt(isNetworkName),
          label: opt(isLabel),
        }),
        req,
        'request',
      );
      const { text, ...o } = req;
      return w.importBackup(text, o);
    },
    'wallets.dismissNotice': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      await w.dismissNotice(id);
    },
    'wallets.backup': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      const m = await w.meta(id);
      return ctx.saveText(tr('Save the wallet backup'), fileName(`${m.label}-${m.network}`, 'wallet'), await w.backupText(id), saveFilters('wallet'));
    },
    'wallets.unlock': async (req) => {
      assertGuard(obj<{ id: string; password: string }>({ id: isWalletId, password: isPassword }), req, 'request');
      await w.unlock(req.id, req.password);
      return w.list();
    },
    'wallets.lock': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      w.lock(id);
      return w.list();
    },
    'wallets.changePassword': async (req) => {
      assertGuard(obj<{ id: string; oldPassword: string; newPassword: string }>({ id: isWalletId, oldPassword: isPassword, newPassword: isNewPassword }), req, 'request');
      await w.changePassword(req.id, req.oldPassword, req.newPassword);
    },
    'wallets.remove': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      const m = await w.meta(id);
      const ok = await ctx.confirm(
        {
          message: tr('Remove the wallet \"{0}\" from this computer?', { 0: m.label }),
          detail: tr('Its encrypted file, addresses, labels and history on this computer are deleted. Unless you have its 24-word phrase or a backup file, any NEU it holds is lost for good.'),
        },
        tr('Remove'),
      );
      if (!ok) return false;
      await w.remove(id);
      return true;
    },
    'wallets.rename': async (req) => {
      assertGuard(obj<{ id: string; label: string }>({ id: isWalletId, label: isLabel }), req, 'request');
      await w.rename(req.id, req.label);
    },
    'wallets.addresses': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      return w.addresses(id);
    },
    'wallets.newAddress': async (req) => {
      assertGuard(obj<{ id: string; label: string }>({ id: isWalletId, label: isLabel }), req, 'request');
      return w.newAddress(req.id, req.label);
    },
    'wallets.setLabel': async (req) => {
      assertGuard(obj<{ id: string; address: string; label: string }>({ id: isWalletId, address: isAddress, label: isLabel }), req, 'request');
      await w.setLabel(req.id, req.address, req.label);
    },
    'wallets.addressBook': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      return w.addressBook(id);
    },
    'wallets.saveContact': async (req) => {
      assertGuard(obj<{ id: string; address: string; label: string }>({ id: isWalletId, address: isAddress, label: isLabel }), req, 'request');
      await w.saveContact(req.id, req.address, req.label);
    },
    'wallets.removeContact': async (req) => {
      assertGuard(obj<{ id: string; address: string }>({ id: isWalletId, address: isAddress }), req, 'request');
      await w.removeContact(req.id, req.address);
    },
    'wallets.sync': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      const r = await w.sync(id);
      return { atTip: r.atTip, height: r.height, tip: r.tip };
    },
    'wallets.balances': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      return w.balances(id);
    },
    'wallets.transactions': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      return w.transactions(id);
    },
    'wallets.coins': async (id) => {
      assertGuard(isWalletId, id, 'wallet id');
      return w.coins(id);
    },
    'wallets.plan': async (req) => {
      assertGuard(isSend, req, 'payment');
      const p = await w.plan(req.id, sendArgs(req));
      return planView(await services.core(), await net(req.id), p);
    },
    'wallets.send': async (req) => {
      assertGuard(isSend, req, 'payment');
      const m = await w.meta(req.id);
      const core = await services.core();
      return w.send(req.id, sendArgs(req), (plan) => ctx.confirm(sendText(m.label, m.network, planView(core, m.network, plan)), tr('Send')));
    },
    'wallets.signMessage': async (req) => {
      assertGuard(obj<{ id: string; address: string; message: string }>({ id: isWalletId, address: isAddress, message: str({ max: 100_000 }) }), req, 'request');
      return w.signMessage(req.id, req.address, req.message);
    },
    'wallets.verifyMessage': async (req) => {
      assertGuard(obj<{ network: NetworkName; address: string; message: string; signature: string }>({ network: isNetworkName, address: isAddress, message: str({ max: 100_000 }), signature: str({ max: 10_000 }) }), req, 'request');
      return w.verifyMessage(req.network, req.address, req.message, req.signature);
    },
  };
}
