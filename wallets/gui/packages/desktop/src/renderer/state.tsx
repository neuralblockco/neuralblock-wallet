// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * App-wide state: app info, options, the node, the wallets and the open wallet; the multisig part
 * (signer session, signers, treasuries, the open treasury); the route.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AppInfo, AutoLockReason, SessionState, SignerSummary, TreasurySummary } from '../shared/ipc';
import { setLanguage } from '../shared/i18n';
import type { Options } from '../shared/options';
import type { NodeView, WalletSummary } from '../shared/walletTypes';
import { call, copyText, nbt } from './api';

/** Options → Language: tr() returns that language from the next render on; the page's lang follows for fonts. */
function applyLanguage(code: string): void {
  setLanguage(code);
  document.documentElement.lang = code === 'zh' ? 'zh-CN' : code;
}

export type Route =
  // the wallet: 'home' is the overview; every other route opens a tool drawer over it, as in the web wallet
  | 'home'
  | 'addresses'
  | 'settings'
  | 'developer'
  | 'send'
  | 'receive'
  | 'transactions'
  | 'addressbook'
  | 'messages'
  | 'wallets'
  // node and model
  | 'node'
  | 'peers'
  | 'console'
  | 'model'
  // multisig
  | 'ms-home'
  | 'ms-overview'
  | 'ms-pay'
  | 'ms-proposals'
  | 'ms-ceremony'
  | 'ms-signers'
  | 'ms-api'
  | 'ms-unlock'
  // app
  | 'options'
  | 'about';

export interface AppState {
  info: AppInfo | null;
  options: Options | null;
  node: NodeView | null;
  wallets: WalletSummary[];
  walletId: string | null;
  /** Bumped when the open wallet's index moved: screens reload their data. */
  walletTick: number;
  session: SessionState;
  signers: SignerSummary[];
  treasuries: TreasurySummary[];
  treasuryId: string | null;
  route: Route;
  autoLock: AutoLockReason | null;
  error: string | null;
  /** A descriptor the operating system opened with the app, for Ceremony → Join. */
  incomingDescriptor: string | null;
  /** A `neu:` link the operating system opened with the app, for Send. */
  incomingUri: string | null;
  /** A short confirmation at the bottom of the window (the web wallet's toast). */
  toast: string | null;
}

export interface AppActions {
  setRoute(r: Route): void;
  openTreasury(id: string | null): void;
  openWallet(id: string | null): void;
  reload(): Promise<void>;
  setError(e: unknown): void;
  clearError(): void;
  clearAutoLock(): void;
  clearIncomingDescriptor(): void;
  clearIncomingUri(): void;
  /** Opens Send with a `neu:` link (address book, OS links). */
  startPayment(uri: string): void;
  setOptions(o: Options): void;
  /** Shows the toast for 2.4 s. */
  notify(text: string): void;
  /** Copies to the clipboard and says so in the toast. */
  copy(text: string): void;
  /** Runs an action, showing its error in the banner. Returns undefined on error. */
  run<T>(f: () => Promise<T>): Promise<T | undefined>;
}

const Ctx = createContext<{ state: AppState; actions: AppActions } | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>({
    info: null,
    options: null,
    node: null,
    wallets: [],
    walletId: null,
    walletTick: 0,
    session: { unlocked: false },
    signers: [],
    treasuries: [],
    treasuryId: null,
    route: (new URLSearchParams(window.location.hash.slice(1)).get('route') as Route | null) ?? 'home',
    autoLock: null,
    error: null,
    incomingDescriptor: null,
    incomingUri: null,
    toast: null,
  });

  const reload = useCallback(async () => {
    const [info, options, node, wallets, session, signers, treasuries] = await Promise.all([
      call((a) => a.app.info()),
      call((a) => a.options.get()),
      call((a) => a.node.status()),
      call((a) => a.wallets.list()),
      call((a) => a.session.state()),
      call((a) => a.signer.list()),
      call((a) => a.treasury.list()),
    ]);
    applyLanguage(options.language);
    setState((s) => ({
      ...s,
      info,
      options,
      node,
      wallets,
      walletId: s.walletId && wallets.some((w) => w.id === s.walletId) ? s.walletId : (wallets.find((w) => w.network === options.network)?.id ?? wallets[0]?.id ?? null),
      session,
      signers,
      treasuries,
      treasuryId: s.treasuryId && treasuries.some((t) => t.id === s.treasuryId) ? s.treasuryId : (treasuries[0]?.id ?? null),
    }));
  }, []);

  /**
   * A file opened from the operating system: a signer vault is imported, a payment is opened in
   * the treasury it belongs to (each treasury on this device is tried; only its own accepts it), a
   * descriptor goes to Ceremony → Join for the member's own check. Everything passes through the
   * same validated calls as the in-app buttons.
   */
  const openFile = useCallback(
    async (kind: 'wallet' | 'treasury' | 'pay', text: string): Promise<Partial<AppState>> => {
      if (kind === 'wallet') {
        // A wallet file (.neuwallet v1 of any program, or a pre-release build's), or a multisig signer vault.
        const info = await call((a) => a.wallets.detect({ text })).catch(() => null);
        if (info && (info.format === 'neuwallet-v1' || info.format === 'gui-pre-release')) {
          const id = await call((a) => a.wallets.importBackup({ text }));
          await reload();
          return { route: 'home', walletId: id };
        }
        await call((a) => a.signer.importVaultFile({ text }));
        await reload();
        return { route: 'ms-signers' };
      }
      if (kind === 'treasury') return { route: 'ms-ceremony', incomingDescriptor: text };
      const r = await call((a) => a.proposal.importAny({ text }));
      return { route: 'ms-proposals', treasuryId: r.treasuryId };
    },
    [reload],
  );

  useEffect(() => {
    reload().catch((e: unknown) => setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e) })));
    const off = nbt().onEvent((ev) => {
      if (ev.type === 'session') {
        setState((s) => ({ ...s, session: ev.state, autoLock: ev.reason ?? s.autoLock }));
        reload().catch(() => undefined);
      } else if (ev.type === 'walletLock') {
        setState((s) => ({ ...s, wallets: s.wallets.map((w) => (w.id === ev.id ? { ...w, unlocked: ev.unlocked } : w)) }));
      } else if (ev.type === 'node') {
        setState((s) => ({ ...s, node: ev.view }));
      } else if (ev.type === 'wallet') {
        setState((s) => (ev.id === s.walletId ? { ...s, walletTick: s.walletTick + 1 } : s));
      } else if (ev.type === 'uri') {
        setState((s) => ({ ...s, incomingUri: ev.uri, route: 'send' }));
      } else if (ev.type === 'file') {
        void openFile(ev.kind, ev.text).then(
          (r) => setState((s) => ({ ...s, ...r, error: null })),
          (e: unknown) => setState((s) => ({ ...s, error: `${ev.name}: ${e instanceof Error ? e.message : String(e)}` })),
        );
      }
    });
    // Files and links the operating system opened the app with come once the events are listened to.
    nbt().app.rendererReady().catch(() => undefined);
    // Input in the window counts as activity for the idle auto-lock (throttled).
    let last = 0;
    const touch = () => {
      const now = Date.now();
      if (now - last > 30_000) {
        last = now;
        nbt().app.touch().catch(() => undefined);
      }
    };
    window.addEventListener('keydown', touch);
    window.addEventListener('pointerdown', touch);
    return () => {
      off();
      window.removeEventListener('keydown', touch);
      window.removeEventListener('pointerdown', touch);
    };
  }, [reload, openFile]);

  const actions = useMemo<AppActions>(
    () => ({
      setRoute: (route) => setState((s) => ({ ...s, route, error: null })),
      openTreasury: (treasuryId) => setState((s) => ({ ...s, treasuryId, route: treasuryId ? 'ms-overview' : s.route, error: null })),
      openWallet: (walletId) => setState((s) => ({ ...s, walletId, error: null })),
      reload,
      setError: (e) => setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e) })),
      clearError: () => setState((s) => ({ ...s, error: null })),
      clearAutoLock: () => setState((s) => ({ ...s, autoLock: null })),
      clearIncomingDescriptor: () => setState((s) => ({ ...s, incomingDescriptor: null })),
      clearIncomingUri: () => setState((s) => ({ ...s, incomingUri: null })),
      startPayment: (uri) => setState((s) => ({ ...s, incomingUri: uri, route: 'send' })),
      setOptions: (options) => {
        applyLanguage(options.language);
        setState((s) => ({ ...s, options }));
      },
      notify: (text) => {
        setState((s) => ({ ...s, toast: text }));
        window.setTimeout(() => setState((s) => (s.toast === text ? { ...s, toast: null } : s)), 2_400);
      },
      copy: (text) => {
        const say = (t: string) => {
          setState((s) => ({ ...s, toast: t }));
          window.setTimeout(() => setState((s) => (s.toast === t ? { ...s, toast: null } : s)), 2_400);
        };
        copyText(text).then(() => say('Copied'), () => say('Copy failed: select the text instead'));
      },
      run: async (f) => {
        try {
          setState((s) => ({ ...s, error: null }));
          return await f();
        } catch (e) {
          if (e instanceof Error && 'code' in e && (e as { code: string }).code === 'cancelled') return undefined;
          setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e) }));
          return undefined;
        }
      },
    }),
    [reload],
  );

  return <Ctx.Provider value={{ state, actions }}>{children}</Ctx.Provider>;
}

export function useApp(): { state: AppState; actions: AppActions } {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

/** The open treasury, if any. */
export function useTreasury(): TreasurySummary | null {
  const { state } = useApp();
  return state.treasuries.find((t) => t.id === state.treasuryId) ?? null;
}

/** The open wallet, if any. */
export function useWallet(): WalletSummary | null {
  const { state } = useApp();
  return state.wallets.find((w) => w.id === state.walletId) ?? null;
}
