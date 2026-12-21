// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * IPC surface: one `ipcMain.handle` per channel. Every payload is validated with a guard BEFORE any
 * service is touched; only the main window's frame may call. Only the channels in
 * `ACTIVITY_CHANNELS` (operations a member asks for) count as activity for the idle auto-lock.
 * Errors are encoded as `NBT_ERR:<code>:<message>` (see shared/ipc.ts).
 *
 * Two operations always go through a native dialog the renderer cannot draw over: signing a
 * proposal (the dialog shows inputs, outputs and fee) and revealing a signer's key line.
 */
import { clipboard, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { promises as fs } from 'node:fs';
import { serializeDescriptor, verifyReceipt, type SignerVault } from '@neuralblock/gui-core';
import { basename } from 'node:path';
import { fileName, saveFilters } from '../shared/fileKinds';
import { CHANNELS, IpcError, encodeError, type ChannelKey, type FileFilter } from '../shared/ipc';
import {
  MAX_TEXT_FILE,
  arr,
  assertGuard,
  int,
  isAddress,
  isBoolean,
  isFeeRate,
  isHttpOrigin,
  isLabel,
  isNetworkName,
  isNeuAmount,
  isProposalId,
  isShortId,
  isTextFile,
  obj,
  opt,
  str,
  type Guard,
} from '../shared/guards';
import type { AppServices } from './services';
import { walletHandlers, type WalletIpcContext } from './ipcWallet';
import { E2E_DIR, e2eConfirm, e2eOpenPath, e2eSavePath } from './e2e';
import type { UnlockedSigner } from './services/vaultStore';
import { tr } from '../shared/i18n';

type Handler = (...args: unknown[]) => Promise<unknown>;

/** Channels that are human activity for the idle auto-lock. Reads, lists and refreshes are not. */
export const ACTIVITY_CHANNELS: ReadonlySet<ChannelKey> = new Set<ChannelKey>([
  'app.touch',
  'app.setApiUrls',
  'files.open',
  'files.saveText',
  'signer.create',
  'signer.importKeyLine',
  'signer.importVaultFile',
  'signer.exportVaultFile',
  'signer.exportPublicKey',
  'signer.revealKeyLine',
  'signer.changePassword',
  'signer.remove',
  'session.unlock',
  'ceremony.assemble',
  'ceremony.preview',
  'ceremony.confirm',
  'ceremony.addReceipt',
  'treasury.exportDescriptor',
  'treasury.exportReceipt',
  'treasury.remove',
  'proposal.create',
  'proposal.import',
  'proposal.importAny',
  'proposal.sign',
  'proposal.export',
  'proposal.broadcast',
  'proposal.abandon',
  'options.set',
  'node.start',
  'node.stop',
  'node.console',
  'node.ask',
  'node.addNode',
  'node.disconnect',
  'node.ban',
  'node.unban',
  'node.clearBanned',
  'wallets.createWithPhrase',
  'wallets.verifyPhrase',
  'wallets.restore',
  'wallets.importKeyLine',
  'wallets.importBackup',
  'wallets.backup',
  'wallets.unlock',
  'wallets.changePassword',
  'wallets.remove',
  'wallets.rename',
  'wallets.newAddress',
  'wallets.setLabel',
  'wallets.saveContact',
  'wallets.removeContact',
  'wallets.plan',
  'wallets.send',
  'wallets.signMessage',
]);

const isPassword = str({ min: 1, max: 1024 });
const isFilter: Guard<FileFilter> = obj<FileFilter>({ name: str({ max: 64 }), extensions: arr(str({ max: 16, pattern: /^[a-z0-9]+$/ }), { max: 8 }) });
const isFilters = opt(arr(isFilter, { max: 8 }));
const isTreasuryAndId = obj<{ treasuryId: string; id: string }>({ treasuryId: isShortId, id: isProposalId });

/** The warning shown before a signer's key line (its secret) is shown on screen. */
export function revealKeyLineText(label: string, fingerprint: string): { message: string; detail: string } {
  return {
    message: tr('Show the secret key of signer \"{0}\"?', { 0: label }),
    detail: [
      tr('The key line (mldsa65:…) IS the signer: anyone who reads it can sign as this member of every treasury the key belongs to.'),
      tr('It is shown once, for a paper backup, and can be imported into nb-wallet (nb-wallet import) or into this app on another device.'),
      tr('Make sure nobody else can see the screen. Never store it in a file, a message or a photo.'),
      '',
      `Signer: ${fingerprint}`,
    ].join('\n'),
  };
}

export function registerIpc(services: AppServices, getWindow: () => BrowserWindow | null, extra: Omit<WalletIpcContext, 'confirm' | 'saveText'>): void {
  const confirmDialog = async (text: { message: string; detail: string }, ok: string): Promise<boolean> => {
    if (E2E_DIR) return e2eConfirm(text);
    const win = getWindow();
    const opts: Electron.MessageBoxOptions = { type: 'warning', buttons: [ok, tr('Cancel')], defaultId: 1, cancelId: 1, noLink: true, message: text.message, detail: text.detail };
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  };

  const saveText = async (title: string, defaultName: string, text: string, filters: FileFilter[]): Promise<string | null> => {
    if (E2E_DIR) {
      const path = e2eSavePath(defaultName);
      await fs.writeFile(path, text, { encoding: 'utf8', mode: 0o600 });
      return path;
    }
    const win = getWindow();
    const opts: Electron.SaveDialogOptions = { title, defaultPath: defaultName, filters };
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    await fs.writeFile(r.filePath, text, { encoding: 'utf8', mode: 0o600 });
    return r.filePath;
  };

  const me = () => services.session.current<UnlockedSigner>();

  const multisigHandlers: Partial<Record<ChannelKey, Handler>> = {
    'app.info': async () => services.info(),
    'app.getSettings': async () => services.settings.get(),
    'app.setApiUrls': async (network, urls) => {
      assertGuard(isNetworkName, network, 'network');
      assertGuard(arr(isHttpOrigin, { max: 8 }), urls, 'urls');
      return services.settings.setApiUrls(network, urls);
    },
    'app.probe': async (network) => {
      assertGuard(isNetworkName, network, 'network');
      return (await services.wallet.client(network)).probe();
    },
    'app.touch': async () => undefined,
    // The renderer's navigator.clipboard is refused in a sandboxed window without a permission: copy in the main process.
    'app.copy': async (req) => {
      assertGuard(obj<{ text: string }>({ text: str({ min: 1, max: 100_000 }) }), req, 'request');
      clipboard.writeText(req.text);
    },

    'files.open': async (req) => {
      assertGuard(obj<{ title: string; filters?: FileFilter[] }>({ title: str({ max: 200 }), filters: isFilters }), req, 'request');
      const win = getWindow();
      const opts: Electron.OpenDialogOptions = { title: req.title, properties: ['openFile'], ...(req.filters ? { filters: req.filters } : {}) };
      const r = E2E_DIR ? { canceled: false, filePaths: [e2eOpenPath() ?? ''] } : win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      const path = r.filePaths[0];
      if (r.canceled || !path) return null;
      const stat = await fs.stat(path);
      if (stat.size > MAX_TEXT_FILE) throw new IpcError('too-large', 'the file is larger than any treasury file');
      return { name: basename(path), text: await fs.readFile(path, 'utf8') };
    },
    'files.saveText': async (req) => {
      assertGuard(obj<{ title: string; defaultName: string; text: string; filters?: FileFilter[] }>({ title: str({ max: 200 }), defaultName: str({ max: 200 }), text: isTextFile, filters: isFilters }), req, 'request');
      return saveText(req.title, basename(req.defaultName), req.text, req.filters ?? [{ name: tr('Text'), extensions: ['txt'] }]);
    },

    'signer.list': async () => services.vaults.list(),
    'signer.create': async (req) => {
      assertGuard(obj<{ label: string; password: string }>({ label: isLabel, password: isPassword }), req, 'request');
      return services.adoptNew(await services.vaults.create(req.label, req.password));
    },
    'signer.importKeyLine': async (req) => {
      assertGuard(obj<{ label: string; keyLine: string; password: string }>({ label: isLabel, keyLine: str({ max: 200 }), password: isPassword }), req, 'request');
      return services.adoptNew(await services.vaults.importKeyLine(req.label, req.keyLine, req.password));
    },
    'signer.importVaultFile': async (req) => {
      assertGuard(obj<{ text: string }>({ text: isTextFile }), req, 'request');
      return services.vaults.importFile(req.text);
    },
    'signer.exportVaultFile': async (id) => {
      assertGuard(isShortId, id, 'signer id');
      return saveText(tr('Save the encrypted signer vault'), fileName(`neu-signer-${id}`, 'wallet'), await services.vaults.fileText(id), saveFilters('wallet'));
    },
    'signer.exportPublicKey': async (id) => {
      assertGuard(isShortId, id, 'signer id');
      return saveText(tr('Save your public key file for the ceremony'), fileName(`neu-key-${id}`, 'pub'), await services.vaults.publicKeyText(id), saveFilters('pub'));
    },
    'signer.revealKeyLine': async (req) => {
      assertGuard(obj<{ id: string; password: string }>({ id: isShortId, password: isPassword }), req, 'request');
      const vault = await services.vaults.open(req.id);
      const s = (await services.vaults.list()).find((x) => x.id === req.id);
      if (!(await confirmDialog(revealKeyLineText(s?.label ?? req.id, s?.fingerprint ?? req.id), tr('Show the key')))) return null;
      try {
        return await vault.revealKeyLine(req.password);
      } catch (e) {
        throw new IpcError('unlock-failed', e instanceof Error ? e.message : String(e));
      }
    },
    'signer.changePassword': async (req) => {
      assertGuard(obj<{ id: string; oldPassword: string; newPassword: string }>({ id: isShortId, oldPassword: isPassword, newPassword: isPassword }), req, 'request');
      const vault = await services.vaults.open(req.id);
      let next: SignerVault;
      try {
        next = await vault.changePassword(req.oldPassword, req.newPassword);
      } catch (e) {
        throw new IpcError('unlock-failed', e instanceof Error ? e.message : String(e));
      }
      if (me()?.id === req.id) services.session.lock();
      return services.vaults.replace(next);
    },
    'signer.remove': async (id) => {
      assertGuard(isShortId, id, 'signer id');
      const ok = await confirmDialog(
        {
          message: tr('Remove this signer from this device?'),
          detail: tr('Its encrypted vault file is deleted. Unless you kept a backup (the vault file, or the key line on paper), this member can never sign again, and a treasury that needs this key to reach its threshold loses its funds.'),
        },
        tr('Remove'),
      );
      if (!ok) return false;
      if (me()?.id === id) services.session.lock();
      await services.vaults.remove(id);
      return true;
    },

    'session.state': async () => services.session.state(),
    'session.unlock': async (req) => {
      assertGuard(obj<{ id: string; password: string }>({ id: isShortId, password: isPassword }), req, 'request');
      return services.unlock(req.id, req.password);
    },
    'session.lock': async () => services.session.lock(),

    'ceremony.assemble': async (req) => {
      assertGuard(
        obj<{ network: 'mainnet' | 'testnet' | 'regtest'; name: string; m: number; keys: Array<{ text: string; label: string }> }>({
          network: isNetworkName,
          name: isLabel,
          m: int({ min: 1, max: 16 }),
          keys: arr(obj<{ text: string; label: string }>({ text: str({ min: 1, max: 8000 }), label: isLabel }), { min: 1, max: 100 }),
        }),
        req,
        'request',
      );
      return services.ceremony.assemble(req);
    },
    'ceremony.preview': async (req) => {
      assertGuard(obj<{ text: string; network: 'mainnet' | 'testnet' | 'regtest' }>({ text: isTextFile, network: isNetworkName }), req, 'request');
      return services.ceremony.preview(req);
    },
    'ceremony.confirm': async (req) => {
      assertGuard(obj<{ text: string; network: 'mainnet' | 'testnet' | 'regtest'; expectedAddress?: string }>({ text: isTextFile, network: isNetworkName, expectedAddress: opt(isAddress) }), req, 'request');
      const { record, receipt } = await services.ceremony.confirm(req);
      const r = await services.treasuries.get(record);
      return { treasury: await services.treasuries.summary(r, me()?.vault.publicKey), receipt };
    },
    'ceremony.addReceipt': async (req) => {
      assertGuard(obj<{ treasuryId: string; text: string }>({ treasuryId: isShortId, text: str({ min: 1, max: 20_000 }) }), req, 'request');
      return services.ceremony.addReceipt(req.treasuryId, req.text);
    },

    'treasury.list': async () => services.treasurySummaries(),
    'treasury.get': async (id) => {
      assertGuard(isShortId, id, 'treasury id');
      return services.treasuries.summary(await services.treasuries.get(id), me()?.vault.publicKey);
    },
    'treasury.exportDescriptor': async (req) => {
      assertGuard(obj<{ id: string; cli: boolean }>({ id: isShortId, cli: isBoolean }), req, 'request');
      const r = await services.treasuries.get(req.id);
      const text = req.cli ? serializeDescriptor(services.treasuries.descriptorOf(r), { cli: true }) : r.descriptor;
      return saveText(tr('Save the treasury descriptor'), req.cli ? fileName('multisig', 'treasury') : fileName(`neu-treasury-${r.id}`, 'treasury'), text, saveFilters('treasury'));
    },
    'treasury.exportReceipt': async (id) => {
      assertGuard(isShortId, id, 'treasury id');
      const r = await services.treasuries.get(id);
      const mine = me();
      if (!mine) throw new IpcError('locked', 'unlock your signer to find your receipt');
      const core = await services.core();
      const d = services.treasuries.descriptorOf(r);
      const myIndex = d.keys.findIndex((k) => Buffer.from(k).equals(Buffer.from(mine.vault.publicKey)));
      const receipt = r.receipts.find((t) => {
        try {
          return verifyReceipt(core, d, r.network, t).signer === myIndex;
        } catch {
          return false;
        }
      });
      if (!receipt) throw new IpcError('not-found', 'this device holds no receipt of yours for this treasury');
      return saveText(tr('Save your ceremony receipt'), fileName(`neu-receipt-${r.id}-${myIndex}`, 'receipt'), receipt, saveFilters('receipt'));
    },
    'treasury.remove': async (id) => {
      assertGuard(isShortId, id, 'treasury id');
      const ok = await confirmDialog(
        {
          message: tr('Remove this treasury from this device?'),
          detail: tr('Its configuration, receipts and proposals on this device are deleted. Nothing changes on the chain, and your signer stays. You can add the treasury again from its descriptor file.'),
        },
        tr('Remove'),
      );
      if (!ok) return false;
      await services.removeTreasury(id);
      return true;
    },

    'wallet.refresh': async (id) => {
      assertGuard(isShortId, id, 'treasury id');
      return services.wallet.refresh(id);
    },
    'wallet.feeEstimates': async (id) => {
      assertGuard(isShortId, id, 'treasury id');
      return services.wallet.feeEstimates(id);
    },

    'proposal.create': async (req) => {
      assertGuard(
        obj<{ treasuryId: string; payments: Array<{ address: string; amount: string }>; feePerByte?: string; note?: string }>({
          treasuryId: isShortId,
          payments: arr(obj<{ address: string; amount: string }>({ address: isAddress, amount: isNeuAmount }), { min: 1, max: 254 }),
          feePerByte: opt(isFeeRate),
          note: opt(str({ max: 500 })),
        }),
        req,
        'request',
      );
      return services.wallet.create(req);
    },
    'proposal.import': async (req) => {
      assertGuard(obj<{ treasuryId: string; text: string }>({ treasuryId: isShortId, text: isTextFile }), req, 'request');
      return services.wallet.import(req.treasuryId, req.text);
    },
    'proposal.importAny': async (req) => {
      assertGuard(obj<{ text: string }>({ text: isTextFile }), req, 'request');
      return services.wallet.importAny(req.text);
    },
    'proposal.list': async (id) => {
      assertGuard(isShortId, id, 'treasury id');
      return services.wallet.list(id);
    },
    'proposal.get': async (req) => {
      assertGuard(isTreasuryAndId, req, 'request');
      return services.wallet.get(req.treasuryId, req.id);
    },
    'proposal.sign': async (req) => {
      assertGuard(isTreasuryAndId, req, 'request');
      return services.wallet.sign(req.treasuryId, req.id, (text) => confirmDialog(text, tr('Sign')));
    },
    'proposal.export': async (req) => {
      assertGuard(isTreasuryAndId, req, 'request');
      const f = await services.wallet.exportText(req.treasuryId, req.id);
      return saveText(tr('Save the pending payment for the other signers'), f.name, f.text, saveFilters('pay'));
    },
    'proposal.broadcast': async (req) => {
      assertGuard(isTreasuryAndId, req, 'request');
      return services.wallet.broadcast(req.treasuryId, req.id);
    },
    'proposal.abandon': async (req) => {
      assertGuard(isTreasuryAndId, req, 'request');
      return services.wallet.abandon(req.treasuryId, req.id);
    },
  };
  const handlers: Partial<Record<ChannelKey, Handler>> = { ...multisigHandlers, ...walletHandlers(services, { ...extra, confirm: confirmDialog, saveText }) };

  for (const key of Object.keys(CHANNELS) as ChannelKey[]) {
    const handler = handlers[key];
    if (!handler) throw new Error(`no IPC handler for ${key}`);
    ipcMain.handle(CHANNELS[key], async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      try {
        const win = getWindow();
        if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
          throw new IpcError('forbidden', tr('IPC from an unexpected sender'));
        }
        if (ACTIVITY_CHANNELS.has(key)) services.session.touch();
        return await handler(...args);
      } catch (e) {
        throw new Error(encodeError(e));
      }
    });
  }
}
