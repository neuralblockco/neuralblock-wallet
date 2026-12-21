/**
 * Single-key wallets (the Bitcoin-Qt part): several wallets per installation, each a `.neuwallet` v1 file
 * (the wallet rules: the same file the CLI and the web wallet read and write, through the shared keystore of
 * `@neuralblock/core`), with a public cache beside it and its own chain index, kept current from the node.
 *
 * Files in `<userData>/wallets/`: `<id>.neuwallet` (the v1 file, exactly as the core seals it), `<id>.meta.json` (the
 * public cache: name, network, addresses, labels, address book, so a locked wallet still shows its balance), and
 * `<id>.index.json`. The file is the source of truth: labels go in its `labels`, contacts in `address_book`, the
 * desktop's own settings in `extra` under `desktop.…`; members this app does not use (`multisig`, `pending`,
 * `settings`, other apps' `extra`) are kept and written back unchanged. While a wallet is unlocked every change is
 * sealed into the file at once; a label or contact changed while it is locked waits in the cache and is sealed at the
 * next unlock.
 *
 * Wallets of the pre-release builds are converted at their first unlock (or import with the password): the same keys
 * as imported seeds of a v1 file (the same addresses), labels and contacts carried over, the old file kept as
 * `<id>.pre-v1.neuwallet`, and a one-time notice that the earlier recovery words no longer restore the wallet.
 */
import { randomBytes } from 'node:crypto';
import { LOCK_MLDSA65, WALLET_KDF, fromHex, toHex, type Core, type KdfCosts, type WalletFormat, type WalletPayload } from '@neuralblock/core';
import {
  KEYSTORE_ID,
  PRE_RELEASE_KEYSTORE_ID,
  coreKeystore,
  openPreReleaseWallet,
  preReleaseFile,
  preReleaseKeySeed,
  wipePreRelease,
  genesisChainId,
  history,
  indexFromJSON,
  indexToJSON,
  isMature,
  isPreReleaseWalletText,
  mempoolView,
  newIndex,
  planSpend,
  signMessage,
  signSpend,
  syncIndex,
  unspent,
  verifyMessage,
  type Coin,
  type IndexState,
  type MempoolView,
  type PhraseKeystore,
  type RpcCall,
  type RpcTx,
  type SpendPlan,
} from '@neuralblock/gui-core';
import { IpcError, type NetworkName } from '../../shared/ipc';
import type { AddressRow, Balances, CoinRow, TxRow, WalletSummary } from '../../shared/walletTypes';
import type { FileStore } from './fileStore';
import { SessionService, type SessionSigner } from './session';

export const GAP = 20;
/** The desktop's own members of the file's `extra` (the wallet rules: `desktop.…`). */
export const EXTRA_PHRASE_VERIFIED = 'desktop.phrase_verified';
export const EXTRA_CHAIN_ID = 'desktop.chain_id';
export const EXTRA_CONVERTED_FROM = 'desktop.converted_from';

export interface WalletKey {
  /** Derivation index on its chain; null for an imported key. */
  index: number | null;
  /** Type-3 lock data, hex. */
  lock: string;
  label: string;
  change?: boolean;
}

export interface WalletMeta {
  version: 1;
  id: string;
  label: string;
  network: NetworkName;
  /** `nb-keystore-v1`; `provisional-0` marks a pre-release wallet, converted to v1 at its next unlock. */
  keystore: string;
  createdAt: string;
  birthHeight: number;
  hasPhrase: boolean;
  phraseVerified: boolean;
  /** The file's keys in its order (receive, change, imported), as last seen unlocked. */
  keys: WalletKey[];
  /** The file's `next.receive` (kept for compatibility of the cache; the file is the truth). */
  nextIndex: number;
  imported: string[];
  addressBook: Array<{ address: string; label: string }>;
  /** Labels and contacts changed while locked, to seal into the file at the next unlock. */
  dirty?: boolean;
  /** Converted from a pre-release wallet: the one-time notice is still to be shown. */
  convertedNotice?: boolean;
  /** Treasuries or proposals changed while locked: written into the file's multisig / pending at the next unlock. */
  multisigDirty?: boolean;
  /** Treasuries removed while locked (ids), not to be brought back from the file at the next unlock. */
  removedTreasuries?: string[];
  /**
   * The locks the chain index has scanned for. A lock the index has not seen (keys learned at the first unlock of an
   * imported or converted wallet, keys derived past the gap) makes the next sync scan again from the birth height,
   * so payments made to it earlier are found. A newly issued address is new: it is added here without a rescan.
   */
  scannedLocks?: string[];
  /** The chain id seen at the first sync (trust on first use unless the network's genesis id is fixed). */
  chainId?: string;
  /** Transactions already announced (notifications). */
  seen: string[];
}

class UnlockedWallet implements SessionSigner {
  constructor(
    readonly id: string,
    readonly label: string,
    readonly fingerprint: string,
    /** The decrypted file and its password, to seal changes at once (both dropped at lock). */
    public payload: WalletPayload | null,
    public password: string | null,
    /** Seeds by lock (hex). */
    readonly seeds: Map<string, Uint8Array>,
  ) {}
  private open = true;
  isUnlocked(): boolean {
    return this.open;
  }
  lock(): void {
    for (const s of this.seeds.values()) s.fill(0);
    this.seeds.clear();
    this.payload = null;
    this.password = null;
    this.open = false;
  }
}

const isMeta = (v: unknown): v is WalletMeta => typeof v === 'object' && v !== null && (v as WalletMeta).version === 1 && typeof (v as WalletMeta).id === 'string';

/** Formats that need the old file's password to read. */
const ENCRYPTED: WalletFormat[] = ['neuwallet-v1', 'nb-wallet-encrypted-1', 'web-vault-1', 'treasury-signer-1'];

export interface WalletsOptions {
  /** Argon2id costs of the files this app writes (default WALLET_KDF); cheaper costs need `allowTestKdf`. */
  kdf?: KdfCosts;
  /** Tests only: accept and write the cheap test costs. */
  allowTestKdf?: boolean;
  keystore?: (core: Core) => PhraseKeystore;
  autoLockMs?: number;
}

export class WalletsService {
  /** Unlocked wallets: each in its own auto-locking session. */
  private sessions = new Map<string, SessionService>();
  private indexes = new Map<string, IndexState>();
  /** Background rescans from birth (keys not scanned yet), swapped in once at the tip. */
  private rescans = new Map<string, IndexState>();
  private mempools = new Map<string, MempoolView>();
  private txCache = new Map<string, RpcTx>();
  /** Phrases of new wallets, held until the member has written them down and verified them (10 minutes). */
  private pendingPhrases = new Map<string, { phrase: string; until: number }>();
  /** Whether a wallet's index was at the node's tip after its last sync (payments are announced from then on). */
  private atTip = new Map<string, boolean>();
  /** Called after a wallet is unlocked or made (services/multisigSync.ts reads and writes its multisig part). */
  private unlockHooks: Array<(id: string) => Promise<void>> = [];

  constructor(
    private readonly store: FileStore,
    private readonly core: () => Promise<Core>,
    private readonly rpc: () => RpcCall,
    private readonly o: WalletsOptions = {},
  ) {}

  onUnlock(f: (id: string) => Promise<void>): void {
    this.unlockHooks.push(f);
  }

  private async unlocked_(id: string): Promise<void> {
    for (const f of this.unlockHooks) await f(id).catch((e: unknown) => console.warn(`[wallets] ${id}: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** The multisig part of an unlocked wallet's file (null when locked). */
  multisigOf(id: string): { multisig: WalletPayload['multisig']; pending: WalletPayload['pending'] } | null {
    const w = this.unlocked(id);
    if (!w?.payload) return null;
    return structuredClone({ multisig: w.payload.multisig, pending: w.payload.pending });
  }

  /** Writes the multisig part into the wallet's file now (unlocked) or at its next unlock (locked). */
  async setMultisig(id: string, multisig: WalletPayload['multisig'], pending: WalletPayload['pending']): Promise<void> {
    const w = this.unlocked(id);
    if (w?.payload && w.password !== null) {
      const u = this.requireUnlocked(id);
      if (JSON.stringify(u.payload.multisig) === JSON.stringify(multisig) && JSON.stringify(u.payload.pending) === JSON.stringify(pending)) return;
      u.payload.multisig = multisig;
      u.payload.pending = pending;
      const m = await this.persist(id, u);
      if (m.multisigDirty || m.removedTreasuries?.length) {
        delete m.multisigDirty;
        delete m.removedTreasuries;
        await this.saveMeta(m);
      }
      return;
    }
    const m = await this.meta(id);
    m.multisigDirty = true;
    await this.saveMeta(m);
  }

  /**
   * A key of an unlocked wallet among `publicKeys` (the treasury's own wallet first): its index in the list and its
   * seed, for signing a multisig payment with a member key kept in the wallet file.
   */
  memberKey(core: Core, publicKeys: Uint8Array[], prefer?: string): { index: number; seed: Uint8Array } | null {
    const wanted = new Map(publicKeys.map((k, i) => [toHex(k), i]));
    const ids = [...this.sessions.keys()].sort((a, b) => (a === prefer ? -1 : b === prefer ? 1 : 0));
    for (const id of ids) {
      const w = this.unlocked(id);
      if (!w) continue;
      for (const seed of w.seeds.values()) {
        const i = wanted.get(toHex(core.keyFromSeed(seed).publicKey));
        if (i !== undefined) return { index: i, seed };
      }
    }
    return null;
  }

  /** Records a treasury removed while its wallet is locked. */
  async markTreasuryRemoved(id: string, treasuryId: string): Promise<void> {
    const m = await this.meta(id);
    m.removedTreasuries = [...new Set([...(m.removedTreasuries ?? []), treasuryId])].slice(-1000);
    m.multisigDirty = true;
    await this.saveMeta(m);
  }

  private async keystore(): Promise<PhraseKeystore> {
    return (this.o.keystore ?? coreKeystore)(await this.core());
  }

  private name(id: string, ext: string): string {
    if (!/^[0-9a-f]{16}$/.test(id)) throw new IpcError('bad-wallet', 'bad wallet id');
    return `${id}${ext}`;
  }

  async meta(id: string): Promise<WalletMeta> {
    const m = await this.store.readJson(this.name(id, '.meta.json'), isMeta);
    if (!m) throw new IpcError('not-found', 'no such wallet');
    return m;
  }

  private async saveMeta(m: WalletMeta): Promise<void> {
    await this.store.writeJson(this.name(m.id, '.meta.json'), m);
  }

  /** The wallet's file, as text. */
  private async fileText(id: string): Promise<string> {
    const b = await this.store.readBytes(this.name(id, '.neuwallet'));
    if (!b) throw new IpcError('not-found', 'the wallet file is missing');
    return new TextDecoder().decode(b);
  }

  private seal(core: Core, payload: WalletPayload, password: string): string {
    try {
      return core.sealWallet(payload, password, { kdf: this.o.kdf ?? WALLET_KDF, allowTestKdf: this.o.allowTestKdf ?? false });
    } catch (e) {
      throw new IpcError('bad-wallet', e instanceof Error ? e.message : String(e));
    }
  }

  private open(core: Core, text: string, password: string): WalletPayload {
    try {
      return core.openWallet(text, password, { allowTestKdf: this.o.allowTestKdf ?? false });
    } catch (e) {
      throw new IpcError('unlock-failed', `wrong password or damaged file (${e instanceof Error ? e.message : String(e)})`);
    }
  }

  async list(): Promise<WalletSummary[]> {
    const out: WalletSummary[] = [];
    for (const f of await this.store.list('', '.meta.json')) {
      const m = await this.store.readJson(f, isMeta).catch(() => null);
      if (m) out.push(this.summary(m));
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private summary(m: WalletMeta): WalletSummary {
    return {
      id: m.id,
      label: m.label,
      network: m.network,
      unlocked: this.unlocked(m.id) !== null,
      hasPhrase: m.hasPhrase,
      phraseVerified: m.phraseVerified,
      keystoreFinal: m.keystore === KEYSTORE_ID,
      ...(m.keystore === PRE_RELEASE_KEYSTORE_ID ? { preRelease: true } : {}),
      ...(m.convertedNotice ? { convertedNotice: true } : {}),
      createdAt: m.createdAt,
    };
  }

  private session(id: string): SessionService {
    let s = this.sessions.get(id);
    if (!s) {
      s = new SessionService(this.o.autoLockMs);
      // Locks and unlocks (the idle auto-lock included) reach the window, which shows the wallet's state at once.
      s.onEvent((ev) => {
        if (ev.type === 'session') for (const f of this.lockListeners) f(id, ev.state.unlocked, ev.reason);
      });
      this.sessions.set(id, s);
    }
    return s;
  }

  private lockListeners: Array<(id: string, unlocked: boolean, reason?: string) => void> = [];

  /** Called when a wallet locks (by hand, idle, sleep) or unlocks. */
  onLockChange(f: (id: string, unlocked: boolean, reason?: string) => void): void {
    this.lockListeners.push(f);
  }

  unlocked(id: string): UnlockedWallet | null {
    return this.sessions.get(id)?.current<UnlockedWallet>() ?? null;
  }

  private requireUnlocked(id: string): UnlockedWallet & { payload: WalletPayload; password: string } {
    const w = this.unlocked(id);
    if (!w || !w.payload || w.password === null) throw new IpcError('locked', 'unlock the wallet first');
    this.session(id).touch();
    return w as UnlockedWallet & { payload: WalletPayload; password: string };
  }

  private async currentHeight(): Promise<number> {
    try {
      return await this.rpc()<number>('getblockcount');
    } catch {
      return 0;
    }
  }

  /** The public cache of a payload: its keys in file order with their labels, the address book. */
  private refreshMeta(core: Core, m: WalletMeta, p: WalletPayload, seeds?: Map<string, Uint8Array>): void {
    const keys = core.walletKeys(p);
    const net = p.wallet.network;
    m.keys = keys.map((k) => {
      const lock = toHex(k.lockData);
      const address = core.address(net, { lockType: LOCK_MLDSA65, lockData: k.lockData });
      if (seeds) seeds.set(lock, k.seed);
      else k.seed.fill(0);
      return {
        index: k.origin === 'imported' ? null : k.index,
        lock,
        label: p.labels[address] ?? (k.origin === 'imported' ? p.imported[k.index]?.label ?? '' : ''),
        ...(k.origin === 'change' ? { change: true } : {}),
      };
    });
    m.imported = m.keys.filter((k) => k.index === null).map((k) => k.lock);
    m.nextIndex = p.next.receive;
    m.addressBook = Object.entries(p.address_book).map(([address, label]) => ({ address, label }));
    m.label = p.wallet.name || m.label;
    m.network = net;
    m.hasPhrase = p.hd !== null;
    m.phraseVerified = p.hd === null || p.extra[EXTRA_PHRASE_VERIFIED] === true;
    if (typeof p.wallet.birth_height === 'number') m.birthHeight = p.wallet.birth_height;
    m.keystore = KEYSTORE_ID;
  }

  /** Seals the unlocked wallet's payload into its file and refreshes the cache. */
  private async persist(id: string, w: UnlockedWallet & { payload: WalletPayload; password: string }, issued = false): Promise<WalletMeta> {
    const core = await this.core();
    w.payload = core.checkWallet(w.payload);
    await this.store.writeBytes(this.name(id, '.neuwallet'), this.seal(core, w.payload, w.password));
    const m = await this.meta(id);
    const before = new Set(m.keys.map((k) => k.lock));
    this.refreshMeta(core, m, w.payload, w.seeds);
    // Keys derived just now (a new address) have no history: mark them scanned in this same write, with no await in
    // between, so a background sync never sees them unscanned and resets the index to rescan from birth (a send right
    // after issuing its change key then found no coins).
    if (issued && m.scannedLocks) {
      const fresh = m.keys.map((k) => k.lock).filter((l) => !before.has(l) && !m.scannedLocks!.includes(l));
      if (fresh.length) m.scannedLocks = [...m.scannedLocks, ...fresh];
    }
    m.dirty = false;
    await this.saveMeta(m);
    return m;
  }

  /** Stores a new wallet (file, cache, index) and keeps it unlocked. */
  private async create(o: { payload: WalletPayload; password: string; birthHeight: number; phraseVerified: boolean }): Promise<WalletMeta> {
    const core = await this.core();
    const id = randomBytes(8).toString('hex');
    const p: WalletPayload = { ...o.payload, wallet: { ...o.payload.wallet, birth_height: o.birthHeight, id: o.payload.wallet.id || id } };
    if (p.hd) p.extra = { ...p.extra, [EXTRA_PHRASE_VERIFIED]: o.phraseVerified };
    const payload = core.checkWallet(p);
    await this.store.writeBytes(this.name(id, '.neuwallet'), this.seal(core, payload, o.password));
    const meta: WalletMeta = {
      version: 1,
      id,
      label: payload.wallet.name || 'Wallet',
      network: payload.wallet.network,
      keystore: KEYSTORE_ID,
      createdAt: payload.wallet.created,
      birthHeight: o.birthHeight,
      hasPhrase: payload.hd !== null,
      phraseVerified: true,
      keys: [],
      nextIndex: 0,
      imported: [],
      addressBook: [],
      seen: [],
    };
    const seeds = new Map<string, Uint8Array>();
    this.refreshMeta(core, meta, payload, seeds);
    await this.saveMeta(meta);
    this.indexes.set(id, newIndex(o.birthHeight));
    await this.saveIndex(id);
    this.session(id).adopt(new UnlockedWallet(id, meta.label, id, payload, o.password, seeds));
    await this.unlocked_(id);
    return meta;
  }

  /** A new wallet with a new phrase, shown once; it must then be verified. Birth: the node's current height. */
  async createWithPhrase(label: string, password: string, network: NetworkName): Promise<{ id: string; phrase: string; final: boolean }> {
    const k = await this.keystore();
    const phrase = k.newPhrase();
    const payload = k.walletFromPhrase(phrase, { network, name: label.trim().slice(0, 120) || 'Wallet' });
    const meta = await this.create({ payload, password, birthHeight: Math.max(0, (await this.currentHeight()) - 1), phraseVerified: false });
    this.pendingPhrases.set(meta.id, { phrase, until: Date.now() + 10 * 60_000 });
    return { id: meta.id, phrase, final: k.final };
  }

  /**
   * Checks written-down words at their (1-based) positions: against the phrase of a wallet just made, or, when the
   * wallet is unlocked, against the words of its stored entropy. Marks the words checked in the file.
   */
  async verifyPhrase(id: string, words: Record<number, string>): Promise<boolean> {
    const held = this.pendingPhrases.get(id);
    let phrase = held && held.until >= Date.now() ? held.phrase : null;
    const w = this.unlocked(id);
    if (!phrase && w?.payload) phrase = (await this.keystore()).phraseOf(w.payload);
    if (!phrase) throw new IpcError('locked', 'unlock the wallet to check its recovery words');
    const list = phrase.split(' ');
    const entries = Object.entries(words);
    if (entries.length < 3) return false;
    const ok = entries.every(([pos, x]) => list[Number(pos) - 1] === x.trim().toLowerCase());
    if (!ok) return false;
    this.pendingPhrases.delete(id);
    const u = this.requireUnlocked(id);
    u.payload.extra = { ...u.payload.extra, [EXTRA_PHRASE_VERIFIED]: true };
    await this.persist(id, u);
    return true;
  }

  /** Restores a wallet from its phrase (and optional passphrase); scans from `birthHeight` (0: from genesis). */
  async restore(o: { label: string; password: string; network: NetworkName; phrase: string; passphrase: string; birthHeight: number }): Promise<string> {
    const k = await this.keystore();
    if (!k.validatePhrase(o.phrase)) throw new IpcError('bad-phrase', 'that is not a valid 24-word phrase (check each word and the order)');
    const payload = k.walletFromPhrase(o.phrase, { network: o.network, name: o.label.trim().slice(0, 120) || 'Wallet', passphrase: o.passphrase, restore: true });
    const meta = await this.create({ payload, password: o.password, birthHeight: o.birthHeight, phraseVerified: true });
    return meta.id;
  }

  /** A wallet of one key from an nb-wallet key line (`mldsa65:<hex>`); scanned from genesis. */
  async importKeyLine(o: { label: string; password: string; network: NetworkName; keyLine: string }): Promise<string> {
    const core = await this.core();
    let payload: WalletPayload;
    try {
      payload = core.readWallet(`${o.keyLine.trim()}\n`, { network: o.network }).wallet;
    } catch (e) {
      throw new IpcError('bad-key', e instanceof Error ? e.message : String(e));
    }
    payload = { ...payload, wallet: { ...payload.wallet, name: o.label.trim().slice(0, 120) || 'Imported key' } };
    return (await this.create({ payload, password: o.password, birthHeight: 0, phraseVerified: true })).id;
  }

  /** What a wallet file is, before importing it: its format, its network if the file names it, whether it needs a password. */
  async detect(text: string): Promise<{ format: WalletFormat | 'gui-pre-release'; network: NetworkName | null; needsPassword: boolean; needsNewPassword: boolean }> {
    if (isPreReleaseWalletText(text)) {
      try {
        return { format: 'gui-pre-release', network: preReleaseFile(text).vault.network, needsPassword: false, needsNewPassword: false };
      } catch {
        throw new IpcError('bad-file', 'a damaged wallet file of a pre-release build');
      }
    }
    const core = await this.core();
    let format: WalletFormat;
    try {
      format = core.detectWallet(text);
    } catch {
      throw new IpcError('bad-file', 'not a NeuralBlock wallet file');
    }
    let network: NetworkName | null = null;
    if (format === 'neuwallet-v1') network = core.walletHeader(text).network;
    else if (format === 'web-vault-1') network = (JSON.parse(text) as { network?: NetworkName }).network ?? null;
    return { format, network, needsPassword: ENCRYPTED.includes(format), needsNewPassword: format === 'key-lines' };
  }

  /**
   * Imports a wallet file from any NeuralBlock program. A `.neuwallet` v1 file is kept exactly as it is (its keys
   * show after the first unlock). Older formats (the CLI's encrypted file and key lines, the web wallet's vault, a
   * NEU Treasury signer vault) are read with their password and sealed as v1 with it (key lines: with `newPassword`).
   */
  async importBackup(text: string, o: { password?: string; newPassword?: string; network?: NetworkName; label?: string } = {}): Promise<string> {
    const info = await this.detect(text);
    const core = await this.core();
    if (info.format === 'gui-pre-release') {
      // Kept as it is, with its public data; converted to v1 at its first unlock.
      const { vault, meta: pub } = preReleaseFile(text);
      const id = randomBytes(8).toString('hex');
      const base: WalletMeta = { version: 1, id, label: o.label?.trim() || 'Imported wallet', network: vault.network, keystore: PRE_RELEASE_KEYSTORE_ID, createdAt: vault.createdAt, birthHeight: 0, hasPhrase: false, phraseVerified: true, keys: [], nextIndex: 0, imported: [], addressBook: [], seen: [] };
      const meta: WalletMeta = isMeta(pub) ? { ...pub, id, keystore: PRE_RELEASE_KEYSTORE_ID, network: vault.network, seen: [] } : base;
      await this.store.writeBytes(this.name(id, '.neuwallet'), `${JSON.stringify(vault, null, 2)}\n`);
      await this.saveMeta(meta);
      this.indexes.set(id, newIndex(meta.birthHeight));
      await this.saveIndex(id);
      if (o.password !== undefined) await this.unlock(id, o.password);
      return id;
    }
    if (info.format === 'neuwallet-v1') {
      // With the password (the import dialog asks for it), the file is checked before it is kept, and the wallet shows
      // its name and addresses at once.
      if (o.password !== undefined) this.open(core, text, o.password);
      const id = randomBytes(8).toString('hex');
      const network = info.network as NetworkName;
      const meta: WalletMeta = { version: 1, id, label: o.label?.trim() || 'Imported wallet', network, keystore: KEYSTORE_ID, createdAt: new Date().toISOString(), birthHeight: 0, hasPhrase: false, phraseVerified: true, keys: [], nextIndex: 0, imported: [], addressBook: [], seen: [] };
      await this.store.writeBytes(this.name(id, '.neuwallet'), text.endsWith('\n') ? text : `${text}\n`);
      await this.saveMeta(meta);
      this.indexes.set(id, newIndex(0));
      await this.saveIndex(id);
      if (o.password !== undefined) await this.unlock(id, o.password);
      return id;
    }
    const network = info.network ?? o.network;
    if (!network) throw new IpcError('bad-file', 'say which network the keys are for');
    if (info.needsPassword && o.password === undefined) throw new IpcError('needs-password', 'this file is encrypted: enter its password');
    const sealWith = info.needsNewPassword ? o.newPassword : o.password;
    if (!sealWith) throw new IpcError('needs-password', 'choose a password for the wallet');
    let payload: WalletPayload;
    try {
      payload = core.readWallet(text, { ...(info.needsPassword ? { password: o.password } : {}), network, allowTestKdf: this.o.allowTestKdf ?? false }).wallet;
    } catch (e) {
      throw new IpcError('unlock-failed', e instanceof Error ? e.message : String(e));
    }
    if (o.label?.trim()) payload = { ...payload, wallet: { ...payload.wallet, name: o.label.trim().slice(0, 120) } };
    return (await this.create({ payload, password: sealWith, birthHeight: payload.wallet.birth_height ?? 0, phraseVerified: true })).id;
  }

  /** The backup file: the wallet's `.neuwallet` v1 file as it is (any NeuralBlock program opens it). */
  async backupText(id: string): Promise<string> {
    const text = await this.fileText(id);
    if (isPreReleaseWalletText(text)) throw new IpcError('locked', 'unlock the wallet once first: it is converted to the shared .neuwallet format, then backed up');
    return text;
  }

  /**
   * Converts a pre-release wallet to v1 with the same keys: every key it had (derived by the provisional derivation,
   * or imported) becomes an imported seed with its label; contacts and labels are carried over. The old file stays as
   * `<id>.pre-v1.neuwallet`. Each key is checked against the address the wallet showed before.
   */
  private async convertPreRelease(id: string, m: WalletMeta, text: string, password: string): Promise<void> {
    const core = await this.core();
    const { vault } = preReleaseFile(text);
    let secrets;
    try {
      secrets = await openPreReleaseWallet(vault, password);
    } catch (e) {
      throw new IpcError('unlock-failed', e instanceof Error ? e.message : String(e));
    }
    try {
      const seeds: Array<{ seed: Uint8Array; label: string }> = [];
      const have = new Set<string>();
      const add = (seed: Uint8Array, label: string, expect?: string) => {
        const lock = toHex(core.keyFromSeed(seed).lockData);
        if (expect && lock !== expect) throw new IpcError('convert', 'a key of the wallet does not give the address it showed: the wallet was not converted');
        if (have.has(lock)) return;
        have.add(lock);
        seeds.push({ seed, label });
      };
      const keys = m.keys.length ? m.keys : secrets.master ? Array.from({ length: GAP }, (_, i): WalletKey => ({ index: i, lock: '', label: i === 0 ? 'Default' : '' })) : [];
      for (const k of keys) {
        if (k.index !== null) {
          if (!secrets.master) throw new IpcError('convert', 'the wallet lists phrase keys but holds no master secret');
          add(preReleaseKeySeed(secrets.master, k.index, vault.keystore), k.label, k.lock || undefined);
        } else {
          const s = secrets.imported[m.imported.indexOf(k.lock)];
          if (s) add(s, k.label, k.lock);
        }
      }
      for (const s of secrets.imported) add(s, 'Imported');
      if (seeds.length === 0) throw new IpcError('convert', 'the wallet holds no key');
      const lines = seeds.map((s) => `mldsa65:${toHex(s.seed)}`).join('\n');
      const read = core.readWallet(`${lines}\n`, { network: vault.network, created: vault.createdAt }).wallet;
      const net = vault.network;
      const labels: Record<string, string> = {};
      for (const s of seeds) if (s.label) labels[core.address(net, { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(s.seed).lockData })] = s.label.slice(0, 200);
      const payload: WalletPayload = {
        ...read,
        wallet: { ...read.wallet, name: m.label.slice(0, 200), created: vault.createdAt, birth_height: m.birthHeight, id },
        imported: read.imported.map((x, i) => ({ ...x, label: (seeds[i]?.label ?? '').slice(0, 200) })),
        labels,
        address_book: Object.fromEntries(m.addressBook.filter((e) => core.isAddress(net, e.address)).map((e) => [e.address, e.label.slice(0, 200)])),
        extra: { ...read.extra, [EXTRA_CONVERTED_FROM]: vault.keystore, ...(m.chainId ? { [EXTRA_CHAIN_ID]: m.chainId } : {}) },
      };
      const checked = core.checkWallet(payload);
      const keep = this.name(id, '.pre-v1.neuwallet');
      if (!(await this.store.readBytes(keep))) await this.store.writeBytes(keep, text);
      await this.store.writeBytes(this.name(id, '.neuwallet'), this.seal(core, checked, password));
      m.keystore = KEYSTORE_ID;
      m.hasPhrase = false;
      m.phraseVerified = true;
      m.convertedNotice = true;
      await this.saveMeta(m);
      console.log(`[wallets] ${id}: converted from a pre-release build to .neuwallet v1 (${seeds.length} keys, the same addresses); the old file is ${keep}`);
    } finally {
      wipePreRelease(secrets);
    }
  }

  /** Hides the one-time notice of a converted wallet. */
  async dismissNotice(id: string): Promise<void> {
    const m = await this.meta(id);
    m.convertedNotice = false;
    await this.saveMeta(m);
  }

  async unlock(id: string, password: string): Promise<void> {
    let m = await this.meta(id);
    const core = await this.core();
    let text = await this.fileText(id);
    if (isPreReleaseWalletText(text)) {
      await this.convertPreRelease(id, m, text, password);
      m = await this.meta(id);
      text = await this.fileText(id);
    }
    const payload = this.open(core, text, password);
    if (payload.wallet.network !== m.network) throw new IpcError('bad-file', `the file is a ${payload.wallet.network} wallet`);
    const seeds = new Map<string, Uint8Array>();
    const w = new UnlockedWallet(id, m.label, id, payload, password, seeds);
    if (m.dirty) {
      // Labels and contacts changed while locked go into the file now.
      for (const k of m.keys) {
        const address = core.address(m.network, { lockType: LOCK_MLDSA65, lockData: fromHex(k.lock) });
        if (k.label) payload.labels[address] = k.label;
        else delete payload.labels[address];
      }
      payload.address_book = Object.fromEntries(m.addressBook.map((e) => [e.address, e.label]));
    }
    const label = m.label;
    if (m.keys.length === 0 && m.label === 'Imported wallet' && payload.wallet.name) m.label = payload.wallet.name;
    this.refreshMeta(core, m, payload, seeds);
    if (label !== 'Imported wallet' && !payload.wallet.name) m.label = label;
    await this.saveMeta(m);
    this.session(id).adopt(w);
    if (m.dirty) await this.persist(id, this.requireUnlocked(id));
    await this.unlocked_(id);
  }

  lock(id: string): void {
    this.sessions.get(id)?.lock();
  }

  lockAll(): void {
    for (const s of this.sessions.values()) s.lock();
  }

  async changePassword(id: string, oldPassword: string, newPassword: string): Promise<void> {
    const core = await this.core();
    if (isPreReleaseWalletText(await this.fileText(id))) await this.convertPreRelease(id, await this.meta(id), await this.fileText(id), oldPassword);
    const payload = this.open(core, await this.fileText(id), oldPassword);
    await this.store.writeBytes(this.name(id, '.neuwallet'), this.seal(core, payload, newPassword));
    const w = this.unlocked(id);
    if (w) w.password = newPassword;
  }

  async remove(id: string): Promise<void> {
    this.lock(id);
    for (const ext of ['.neuwallet', '.meta.json', '.index.json', '.pre-v1.neuwallet']) await this.store.remove(this.name(id, ext));
    this.indexes.delete(id);
    this.rescans.delete(id);
  }

  async rename(id: string, label: string): Promise<void> {
    const m = await this.meta(id);
    const name = label.trim().slice(0, 120) || m.label;
    const w = this.unlocked(id);
    if (w?.payload && w.password !== null) {
      const u = this.requireUnlocked(id);
      u.payload.wallet = { ...u.payload.wallet, name };
      await this.persist(id, u);
      return;
    }
    m.label = name;
    await this.saveMeta(m);
  }

  // --- addresses ------------------------------------------------------------------------------

  async addresses(id: string): Promise<AddressRow[]> {
    const core = await this.core();
    const m = await this.meta(id);
    const s = await this.index(id);
    const used = new Set(Object.values(s.outputs).map((o) => o.lock));
    return m.keys.map((k) => ({ address: core.address(m.network, { lockType: LOCK_MLDSA65, lockData: fromHex(k.lock) }), label: k.label, index: k.index, change: k.change === true, used: used.has(k.lock) }));
  }

  /** A new receiving (or change) address: the next key of the phrase, with a label, sealed into the file. */
  async newAddress(id: string, label: string, change = false): Promise<string> {
    const core = await this.core();
    const w = this.requireUnlocked(id);
    const p = w.payload;
    const m = await this.meta(id);
    if (!p.hd) {
      // A wallet of imported keys has one address per key.
      const k = m.keys[0];
      if (!k) throw new IpcError('keys', 'this wallet has no key');
      return core.address(m.network, { lockType: LOCK_MLDSA65, lockData: fromHex(k.lock) });
    }
    const used = new Set(Object.values((await this.index(id)).outputs).map((o) => o.lock));
    const net = m.network;
    const addressOf = (k: WalletKey) => core.address(net, { lockType: LOCK_MLDSA65, lockData: fromHex(k.lock) });
    // Reuse a derived, never-labelled, unused key of the chain before deriving a new one.
    let key = m.keys.find((k) => k.index !== null && (k.change === true) === change && !k.label && !used.has(k.lock));
    if (!key) {
      if (change) p.next = { ...p.next, change: p.next.change + 1 };
      else p.next = { ...p.next, receive: p.next.receive + 1 };
      const m2 = await this.persist(id, w, true);
      key = m2.keys.filter((k) => k.index !== null && (k.change === true) === change).pop();
      if (!key) throw new IpcError('keys', 'no key was derived');
    }
    const address = addressOf(key);
    const text = label.trim().slice(0, 120);
    if (text) p.labels[address] = text;
    const m3 = await this.persist(id, w);
    // A newly issued address has no history yet: the index takes it without scanning again.
    if (m3.scannedLocks && !m3.scannedLocks.includes(key.lock)) {
      m3.scannedLocks = [...m3.scannedLocks, key.lock];
      await this.saveMeta(m3);
    }
    return address;
  }

  async setLabel(id: string, address: string, label: string): Promise<void> {
    const core = await this.core();
    const m = await this.meta(id);
    const text = label.trim().slice(0, 120);
    const lock = toHex(core.lockOfAddress(m.network, address).lockData);
    const mine = m.keys.find((x) => x.lock === lock);
    const contact = m.addressBook.find((x) => x.address === address);
    if (!mine && !contact) throw new IpcError('not-found', 'the address is neither the wallet\'s nor in the address book');
    const w = this.unlocked(id);
    if (w?.payload && w.password !== null) {
      const u = this.requireUnlocked(id);
      const book = mine ? u.payload.labels : u.payload.address_book;
      if (text) book[address] = text;
      else delete book[address];
      await this.persist(id, u);
      return;
    }
    if (mine) mine.label = text;
    else if (contact) contact.label = text;
    m.dirty = true;
    await this.saveMeta(m);
  }

  async addressBook(id: string): Promise<Array<{ address: string; label: string }>> {
    return (await this.meta(id)).addressBook;
  }

  async saveContact(id: string, address: string, label: string): Promise<void> {
    const core = await this.core();
    const m = await this.meta(id);
    if (!core.isAddress(m.network, address)) throw new IpcError('bad-address', `${address} is not a ${m.network} address`);
    const text = label.trim().slice(0, 120);
    const w = this.unlocked(id);
    if (w?.payload && w.password !== null) {
      const u = this.requireUnlocked(id);
      u.payload.address_book[address] = text;
      if (Object.keys(u.payload.address_book).length > 5000) throw new IpcError('too-many', 'the address book is full');
      await this.persist(id, u);
      return;
    }
    const e = m.addressBook.find((x) => x.address === address);
    if (e) e.label = text;
    else m.addressBook.push({ address, label: text });
    if (m.addressBook.length > 5000) throw new IpcError('too-many', 'the address book is full');
    m.dirty = true;
    await this.saveMeta(m);
  }

  async removeContact(id: string, address: string): Promise<void> {
    const w = this.unlocked(id);
    if (w?.payload && w.password !== null) {
      const u = this.requireUnlocked(id);
      delete u.payload.address_book[address];
      await this.persist(id, u);
      return;
    }
    const m = await this.meta(id);
    m.addressBook = m.addressBook.filter((x) => x.address !== address);
    m.dirty = true;
    await this.saveMeta(m);
  }

  /** The decrypted payload of an unlocked wallet (tests: compare with what other programs read). */
  payloadOf(id: string): WalletPayload {
    return structuredClone(this.requireUnlocked(id).payload);
  }

  // --- index and balances -------------------------------------------------------------------

  private async index(id: string): Promise<IndexState> {
    let s = this.indexes.get(id);
    if (!s) {
      const m = await this.meta(id);
      const bytes = await this.store.readBytes(this.name(id, '.index.json'));
      try {
        s = bytes ? indexFromJSON(new TextDecoder().decode(bytes)) : newIndex(m.birthHeight);
      } catch {
        s = newIndex(m.birthHeight);
      }
      this.indexes.set(id, s);
    }
    return s;
  }

  private async saveIndex(id: string): Promise<void> {
    const s = this.indexes.get(id);
    if (s) await this.store.writeBytes(this.name(id, '.index.json'), indexToJSON(s));
  }

  /** Checks the node is on the wallet's network and chain (pinned at first contact). */
  private async checkChain(m: WalletMeta): Promise<string> {
    const info = await this.rpc()<{ network: string; chainid: string }>('getinfo');
    if (info.network !== m.network) throw new IpcError('wrong-network', `the node runs ${info.network}; this wallet is a ${m.network} wallet`);
    const fixed = genesisChainId(m.network);
    if (fixed && info.chainid !== fixed) throw new IpcError('chain-id', `the node's chain id ${info.chainid} is not ${m.network}'s`);
    if (!m.chainId) {
      m.chainId = info.chainid;
      await this.saveMeta(m);
    } else if (m.chainId !== info.chainid) {
      throw new IpcError('chain-id', `the node's chain id ${info.chainid} differs from the one this wallet was used with (${m.chainId})`);
    }
    return info.chainid;
  }

  /**
   * Brings the wallet's index up to the node (a page of blocks per call) and refreshes its mempool
   * view. Returns the transactions new to the wallet (for notifications) and whether it is at the tip.
   */
  async sync(id: string, maxBlocks = 200): Promise<{ atTip: boolean; height: number; tip: number; incoming: TxRow[] }> {
    const m = await this.meta(id);
    await this.checkChain(m);
    let s = await this.index(id);
    const locks = new Set(m.keys.map((k) => k.lock));
    const scanned = new Set(m.scannedLocks ?? []);
    let done: Awaited<ReturnType<typeof syncIndex>> | null = null;
    if (m.scannedLocks === undefined || [...locks].some((l) => !scanned.has(l))) {
      if (s.height >= s.birthHeight || m.scannedLocks === undefined) {
        // Keys the index has not scanned for (gap derivation, a first unlock): rescan from the wallet's birth into a
        // separate index, and swap it in only once it reaches the tip. The current index keeps serving balances and
        // payments meanwhile (an emptied index made a payment planned during the rescan find no coins).
        let re = this.rescans.get(id);
        if (!re) {
          re = newIndex(m.birthHeight);
          this.rescans.set(id, re);
        }
        const rr = await syncIndex(this.rpc(), re, locks, { maxBlocks });
        if (rr.atTip) {
          this.rescans.delete(id);
          s = re;
          this.indexes.set(id, s);
          m.scannedLocks = [...locks];
          await this.saveMeta(m);
          await this.saveIndex(id);
          done = rr; // the swapped-in index is at the tip: no second pass
        }
      } else {
        m.scannedLocks = [...locks];
        await this.saveMeta(m);
      }
    }
    const r = done ?? (await syncIndex(this.rpc(), s, locks, { maxBlocks }));
    const mp = await mempoolView(this.rpc(), s, locks, this.txCache);
    this.mempools.set(id, mp);
    if (r.applied || r.rolledBack || r.rescanned) await this.saveIndex(id);
    // Gap: when a payment reached one of the last derived keys of a chain, derive more (phrase wallets, unlocked).
    const w = this.unlocked(id);
    if (w?.payload?.hd && w.password !== null) {
      const u = this.requireUnlocked(id);
      const usedOn = (change: boolean) => Math.max(-1, ...m.keys.filter((k) => k.index !== null && (k.change === true) === change && Object.values(s.outputs).some((o) => o.lock === k.lock)).map((k) => k.index as number));
      const r0 = usedOn(false);
      const c0 = usedOn(true);
      const next = { receive: Math.max(u.payload.next.receive, r0 >= 0 ? r0 + 1 + GAP : 0), change: Math.max(u.payload.next.change, c0 >= 0 ? c0 + 1 + GAP : 0) };
      if (next.receive !== u.payload.next.receive || next.change !== u.payload.next.change) {
        u.payload.next = { receive: Math.min(next.receive, 10_000), change: Math.min(next.change, 10_000) };
        Object.assign(m, await this.persist(id, u));
      }
    }
    const rows = await this.transactions(id);
    const fresh = rows.filter((t) => !m.seen.includes(t.txid));
    if (fresh.length) {
      m.seen = [...m.seen, ...fresh.map((t) => t.txid)].slice(-2000);
      await this.saveMeta(m);
    }
    // Payments are announced once the wallet has caught up (not the history found by a first scan).
    const before = this.atTip.get(id) ?? false;
    // Not at the tip while a background rescan is still catching up.
    const atTip = r.atTip && !this.rescans.has(id);
    this.atTip.set(id, atTip);
    const incoming = before ? fresh.filter((t) => BigInt(t.net) > 0n) : [];
    return { atTip, height: s.height, tip: r.tip, incoming };
  }

  async balances(id: string): Promise<Balances> {
    const s = await this.index(id);
    const mp = this.mempools.get(id);
    const tip = s.height;
    let spendable = 0n;
    let pending = 0n;
    let immature = 0n;
    for (const o of unspent(s, mp)) {
      if (o.height === undefined) pending += o.amount;
      else if (!isMature({ coinbase: o.coinbase, height: o.height }, tip)) immature += o.amount;
      else spendable += o.amount;
    }
    let synced = false;
    try {
      synced = s.height >= (await this.rpc()<number>('getblockcount'));
    } catch {
      /* node unavailable */
    }
    return { spendable: String(spendable), pending: String(pending), immature: String(immature), total: String(spendable + pending + immature), height: s.height, synced };
  }

  async transactions(id: string): Promise<TxRow[]> {
    const core = await this.core();
    const m = await this.meta(id);
    const s = await this.index(id);
    const labels = new Map(m.keys.map((k) => [k.lock, k.label]));
    const book = new Map(m.addressBook.map((e) => [e.address, e.label]));
    const addr = (lock: string, type = LOCK_MLDSA65) => core.address(m.network, { lockType: type, lockData: fromHex(lock) });
    return history(s, this.mempools.get(id)).map((t) => ({
      txid: t.txid,
      ...(t.height !== undefined ? { height: t.height } : {}),
      ...(t.time !== undefined ? { time: t.time } : {}),
      net: String(t.net),
      received: String(t.received),
      sent: String(t.sent),
      coinbase: t.coinbase,
      mine: t.mine.map((o) => ({ address: addr(o.lock), amount: String(o.amount), label: labels.get(o.lock) ?? '' })),
      others: t.others.map((o) => {
        const a = o.lockType === 3 || o.lockType === 4 ? addr(o.lock, o.lockType) : `lock ${o.lockType}:${o.lock}`;
        return { address: book.get(a) ? `${a} (${book.get(a)})` : a, amount: String(o.amount) };
      }),
      confirmations: t.height === undefined ? 0 : s.height - t.height + 1,
    }));
  }

  /** Coins for coin control. */
  async coins(id: string): Promise<CoinRow[]> {
    const core = await this.core();
    const m = await this.meta(id);
    const s = await this.index(id);
    const labels = new Map(m.keys.map((k) => [k.lock, k.label]));
    return unspent(s, this.mempools.get(id)).map((o) => ({
      txid: o.txid,
      vout: o.vout,
      amount: String(o.amount),
      address: core.address(m.network, { lockType: LOCK_MLDSA65, lockData: fromHex(o.lock) }),
      label: labels.get(o.lock) ?? '',
      ...(o.height !== undefined ? { height: o.height } : {}),
      confirmed: o.height !== undefined,
      coinbase: o.coinbase,
      spendable: o.height !== undefined && isMature({ coinbase: o.coinbase, height: o.height }, s.height),
      confirmations: o.height === undefined ? 0 : s.height - o.height + 1,
    }));
  }

  // --- sending --------------------------------------------------------------------------------

  private async walletCoins(id: string): Promise<Coin[]> {
    const s = await this.index(id);
    return unspent(s, this.mempools.get(id))
      .filter((o) => o.lockType === LOCK_MLDSA65)
      .map((o) => ({ txid: o.txid, vout: o.vout, amount: o.amount, lock: o.lock, confirmed: o.height !== undefined, ...(o.height !== undefined ? { height: o.height } : {}), coinbase: o.coinbase }));
  }

  /** A payment plan (no signature): inputs, outputs, fee and size, for the review screen. */
  async plan(id: string, req: { recipients: Array<{ address: string; amount: bigint }>; feePerByte: bigint; selected?: string[] }): Promise<SpendPlan & { changeAddress?: string }> {
    const core = await this.core();
    const m = await this.meta(id);
    const s = await this.index(id);
    const changeKey = m.keys.find((k) => k.change && !Object.values(s.outputs).some((o) => o.lock === k.lock)) ?? m.keys[0];
    if (!changeKey) throw new IpcError('keys', 'the wallet has no key');
    const plan = planSpend(core, {
      network: m.network,
      coins: await this.walletCoins(id),
      tipHeight: s.height,
      recipients: req.recipients,
      change: { lockType: LOCK_MLDSA65, lockData: fromHex(changeKey.lock) },
      feePerByte: req.feePerByte,
      ...(req.selected ? { selected: req.selected } : {}),
    });
    return { ...plan, ...(plan.change > 0n ? { changeAddress: core.address(m.network, { lockType: LOCK_MLDSA65, lockData: fromHex(changeKey.lock) }) } : {}) };
  }

  /**
   * Signs and broadcasts a payment after `confirm` showed it. A fresh change key is used for the
   * change when the wallet has a phrase.
   */
  async send(id: string, req: { recipients: Array<{ address: string; amount: bigint }>; feePerByte: bigint; selected?: string[] }, confirm: (plan: SpendPlan) => Promise<boolean>): Promise<string> {
    const m0 = await this.meta(id);
    const w = this.requireUnlocked(id);
    const chainId = await this.checkChain(m0);
    if (w.payload.hd) await this.newAddress(id, '', true);
    const plan = await this.plan(id, req);
    if (!(await confirm(plan))) throw new IpcError('cancelled', 'not sent');
    const core = await this.core();
    const m = await this.meta(id);
    const byLock = new Map(m.keys.map((k) => [k.lock, k]));
    const tx = signSpend(core, plan, fromHex(chainId), (lock) => {
      const k = byLock.get(lock);
      if (!k) throw new IpcError('keys', 'a coin of a key the wallet does not know');
      const seed = w.seeds.get(k.lock);
      if (!seed) throw new IpcError('keys', 'a key of the wallet is missing: unlock it again');
      return seed;
    });
    let txid: string;
    try {
      txid = await this.rpc()<string>('sendrawtransaction', [toHex(tx)]);
    } catch (e) {
      throw new IpcError('rejected', `the node refused the payment: ${e instanceof Error ? e.message : String(e)}`);
    }
    await this.sync(id, 0).catch(() => undefined);
    return txid;
  }

  // --- messages -----------------------------------------------------------------------------

  async signMessage(id: string, address: string, message: string): Promise<string> {
    const core = await this.core();
    const m = await this.meta(id);
    const w = this.requireUnlocked(id);
    const lock = core.lockOfAddress(m.network, address);
    const key = m.keys.find((k) => k.lock === toHex(lock.lockData));
    if (lock.lockType !== LOCK_MLDSA65 || !key) throw new IpcError('not-mine', 'that address is not one of this wallet\'s');
    const seed = w.seeds.get(key.lock);
    if (!seed) throw new IpcError('keys', 'a key of the wallet is missing: unlock it again');
    return signMessage(core, m.network, seed, message).signature;
  }

  async verifyMessage(network: NetworkName, address: string, message: string, signature: string): Promise<boolean> {
    return verifyMessage(await this.core(), network, address.trim(), message, signature.trim());
  }

  dispose(): void {
    this.lockAll();
  }
}
