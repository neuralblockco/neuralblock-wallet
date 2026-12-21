// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The shell, exactly the web wallet's (the web wallet: src/App.tsx `App`; MIT,
 * neuralblockco): a dark green header (logo tile, network switcher, sync badge, wallet switcher with Manage, address
 * chip, developer and security buttons), the test-network strip, the backup alert, the sync notice, then on the
 * light page the balance hero, the tools menu and the Assets / Transactions tabs; every tool opens in a drawer from
 * the right; create and import in a dialog; a toast; the footer. The desktop's own tools (node, peers, console,
 * model, multisig, address book, sign / verify, options, about) open in the same drawers, from a second tools menu.
 */
import { useState } from 'react';
import type { NetworkName } from '../shared/ipc';
import { call } from './api';
import { nodeLine } from './components/NodeStatus';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Notice } from './components/Notice';
import {
  CodeIcon, ConvertedNotice, Logo, NETWORK_LABEL, NetworkSwitcher, PreReleaseAlert, RecoveryBackupWarning, SecurityCheck, StatusBadge, ToolDrawer, WalletSwitcher,
} from './components/web';
import { short } from './lib/format';
import { About } from './screens/About';
import { AddressBook } from './screens/AddressBook';
import { Addresses } from './screens/Addresses';
import { Ceremony } from './screens/Ceremony';
import { ChainApi } from './screens/ChainApi';
import { Developer } from './screens/Developer';
import { LockScreen } from './screens/LockScreen';
import { Messages } from './screens/Messages';
import { Model } from './screens/Model';
import { MultisigHome } from './screens/MultisigHome';
import { Node } from './screens/Node';
import { OptionsScreen } from './screens/OptionsScreen';
import { EmptyHome, Overview, currentReceive, useWalletData } from './screens/Overview';
import { Proposals } from './screens/Proposals';
import { Receive } from './screens/Receive';
import { Send } from './screens/Send';
import { Settings } from './screens/Settings';
import { Signers } from './screens/Signers';
import { Transactions } from './screens/Transactions';
import { TreasuryOverview } from './screens/TreasuryOverview';
import { TreasuryPay } from './screens/TreasuryPay';
import { WalletModal, Wallets } from './screens/Wallets';
import { AppProvider, useApp, useTreasury, type Route } from './state';
import { tr } from '../shared/i18n';

const TITLES: Partial<Record<Route, string>> = {
  receive: tr('Receive'), send: tr('Send'), transactions: tr('Transactions'), addresses: tr('Addresses'), settings: tr('Settings'),
  wallets: tr('Manage wallets'), developer: tr('Developer'), node: tr('Node'), peers: tr('Peers'), console: tr('Console'), model: tr('Model'),
  addressbook: tr('Address book'), messages: tr('Sign / verify'), options: tr('Options'), about: tr('About'),
};
/** Drawers that hold tables or a console get more room. */
const WIDE = new Set<Route>(['node', 'peers', 'console', 'model', 'options', 'addressbook', 'messages', 'about']);
/** Tools that need an open wallet. */
const WALLET_ROUTES = new Set<Route>(['receive', 'send', 'transactions', 'addresses', 'settings', 'addressbook', 'messages']);

function MultisigNav() {
  const { state, actions } = useApp();
  const t = useTreasury();
  const sub = (r: Route, label: string) => (
    <button key={r} type="button" className={state.route === r ? 'active' : ''} onClick={() => actions.setRoute(r)}>{label}</button>
  );
  return (
    <div className="drawer-tabs">
      <div className="segmented multisig-tabs">
        {sub('ms-home', tr('Treasuries'))}
        {t && sub('ms-overview', tr('Overview'))}
        {t && sub('ms-pay', tr('New payment'))}
        {t && sub('ms-proposals', tr('Proposals'))}
        {sub('ms-ceremony', tr('Ceremony'))}
        {sub('ms-signers', tr('Signers'))}
        {sub('ms-api', tr('Chain API'))}
        {sub('ms-unlock', state.session.unlocked ? tr('Signer') : tr('Unlock signer'))}
      </div>
      {state.treasuries.length > 0 && (
        <label className="field inline"><span>{tr('Treasury')}</span>
          <select aria-label={tr('Treasury')} value={state.treasuryId ?? ''} onChange={(e) => actions.openTreasury(e.target.value || null)}>
            {state.treasuries.map((x) => <option key={x.id} value={x.id}>{(x.name ?? x.id) + ` · ${x.m}-of-${x.n} · ${x.network}`}</option>)}
          </select></label>
      )}
      {state.session.unlocked && <button type="button" className="button secondary" onClick={() => void call((a) => a.session.lock())}>{tr('Lock signer')}</button>}
    </div>
  );
}

function Shell() {
  const { state, actions } = useApp();
  const t = useTreasury();
  const [dialog, setDialog] = useState<'create' | 'import' | null>(null);
  const network: NetworkName = state.options?.network ?? 'testnet';
  const wallets = state.wallets.filter((w) => w.network === network);
  const open = state.wallets.find((w) => w.id === state.walletId);
  const wallet = open && open.network === network ? open : null;
  const data = useWalletData(wallet);
  const receive = currentReceive(data.addresses);
  const route = state.route;
  const multisig = route.startsWith('ms-');
  const unchecked = wallets.filter((w) => w.hasPhrase && !w.phraseVerified);
  const backupWallet = wallet && unchecked.some((w) => w.id === wallet.id) ? wallet : unchecked[0] ?? null;
  const node = state.node;

  const switchNetwork = (next: NetworkName) =>
    void actions.run(async () => {
      const o = await call((a) => a.options.set({ network: next }));
      actions.setOptions(o);
      actions.openWallet(state.wallets.find((w) => w.network === next)?.id ?? null);
      actions.setRoute('home');
    });

  const lag = node?.sync ? Math.max(0, node.sync.peersHeight - node.sync.height) : 0;
  const nodeDown = node && (node.state === 'no-binary' || node.state === 'failed' || node.state === 'stopped');
  const chainNotice = nodeDown && node
    ? tr('Chain data is unavailable · {0}', { 0: nodeLine(node) })
    : node?.state === 'lanes'
      ? tr('Preparing the node · {0}', { 0: nodeLine(node) })
      : node?.sync && (lag > 0 || node.sync.progress < 1 || node.sync.syncingModel)
        ? tr('Synchronizing blockchain · {0} / {1} · {2} block{3} remaining', { 0: node.sync.height.toLocaleString(), 1: node.sync.peersHeight.toLocaleString(), 2: lag.toLocaleString(), 3: lag === 1 ? '' : 's' })
        : '';

  const drawerOpen = route !== 'home' && (!WALLET_ROUTES.has(route) || wallet !== null);
  const title = multisig ? tr('Multisig') : (TITLES[route] ?? '');
  const errors = (
    <>
      {state.error && <Notice kind="error">{state.error} <button className="link" onClick={actions.clearError}>{tr('close')}</button></Notice>}
      {state.autoLock && state.info && (
        <Notice kind="warn">
          {state.autoLock === 'idle'
            ? tr('The signer locked itself after {0} minutes without activity.', { 0: state.info.autoLockMinutes })
            : state.autoLock === 'max-lifetime'
              ? tr('The signer locked itself after {0} hours unlocked.', { 0: Math.round(state.info.maxUnlockedMinutes / 60) })
              : tr('The signer locked because the computer was locked or went to sleep.')}{' '}
          <button className="link" onClick={actions.clearAutoLock}>{tr('close')}</button>
        </Notice>
      )}
    </>
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <Logo network={network} />
        <div className="topbar-right">
          <NetworkSwitcher network={network} onChange={switchNetwork} />
          <StatusBadge node={node} />
          {wallet && <WalletSwitcher wallets={wallets} active={wallet} receive={receive} onSwitch={(id) => { actions.openWallet(id); actions.setRoute('home'); }} onManage={() => actions.setRoute('wallets')} />}
          {wallet && receive && <button className="compact-address" onClick={() => actions.copy(receive)} title={tr('Copy receive address')}>{short(receive, 10, 6)} <span>⧉</span></button>}
          <button className="icon-link" aria-label={tr('Developer: network and node')} title={tr('Developer')} onClick={() => actions.setRoute('developer')}><CodeIcon /></button>
          <SecurityCheck />
        </div>
      </header>
      {network !== 'mainnet' && <div className="network-banner">{NETWORK_LABEL[network]}{tr(': coins on this network have no value.')}</div>}
      {wallet?.convertedNotice && (
        <div className="wallet-alert-stack">
          <ConvertedNotice wallet={wallet}
            onBackup={() => void actions.run(async () => {
              if (await call((a) => a.wallets.backup(wallet.id))) {
                await call((a) => a.wallets.dismissNotice(wallet.id));
                await actions.reload();
                actions.notify(tr('New .neuwallet backup saved'));
              }
            })}
            onNewPhrase={() => void actions.run(async () => { await call((a) => a.wallets.dismissNotice(wallet.id)); await actions.reload(); setDialog('create'); })}
            onDismiss={() => void actions.run(async () => { await call((a) => a.wallets.dismissNotice(wallet.id)); await actions.reload(); })} />
        </div>
      )}
      {wallet?.preRelease && !wallet.unlocked && (
        <div className="wallet-alert-stack">
          <PreReleaseAlert wallet={wallet} onUnlock={() => actions.setRoute('settings')} />
        </div>
      )}
      {backupWallet && wallet && !wallet.convertedNotice && (
        <div className="wallet-alert-stack">
          <RecoveryBackupWarning wallet={backupWallet} additionalCount={Math.max(0, unchecked.length - 1)} active={backupWallet.id === wallet.id}
            onBackup={() => { if (backupWallet.id !== wallet.id) actions.openWallet(backupWallet.id); actions.setRoute('settings'); }} />
        </div>
      )}
      <div className={`chain-notice ${chainNotice ? `is-visible ${nodeDown ? 'error' : 'syncing'}` : ''}`} role="status" aria-live="polite" aria-hidden={!chainNotice}>
        <i /> <span>{chainNotice}</span>{nodeDown && node?.state !== 'no-binary' && <button onClick={() => void actions.run(() => call((a) => a.node.start()))}>{tr('Retry')}</button>}
      </div>
      {!state.info ? (
        <main className="wallet-layout"><div className="empty-state"><span>◇</span><strong>{tr('Loading the wallet core…')}</strong></div></main>
      ) : !wallet ? (
        <>
          {!drawerOpen && state.error && <div className="wallet-layout wallet-errors">{errors}</div>}
          <ErrorBoundary resetKey={network}>
          <EmptyHome network={network} onCreate={() => setDialog('create')} onImport={() => setDialog('import')} />
          </ErrorBoundary>
        </>
      ) : (
        <main className="wallet-layout">
          <div className="wallet-content">
            {!drawerOpen && (state.error || state.autoLock) && <div className="wallet-errors">{errors}</div>}
            <ErrorBoundary resetKey={wallet.id}>
            <Overview wallet={wallet} data={data} receive={receive} node={node} showBackup={unchecked.some((w) => w.id === wallet.id)} onBackup={() => actions.setRoute('settings')} />
            </ErrorBoundary>
          </div>
        </main>
      )}
      {state.info && drawerOpen && (
        <ToolDrawer key={multisig ? 'multisig' : route} title={title} wide={multisig || WIDE.has(route)} onClose={() => actions.setRoute('home')}>
          {errors}
          <ErrorBoundary resetKey={route}>
          {route === 'receive' && <Receive data={data} current={receive} />}
          {route === 'send' && <Send />}
          {route === 'transactions' && <Transactions />}
          {route === 'addresses' && <Addresses data={data} />}
          {route === 'settings' && <Settings key={wallet?.id} />}
          {route === 'wallets' && <Wallets network={network} onCreate={() => setDialog('create')} onImport={() => setDialog('import')} />}
          {route === 'developer' && <Developer network={network} />}
          {route === 'addressbook' && <AddressBook />}
          {route === 'messages' && <Messages />}
          {route === 'node' && <Node />}
          {route === 'peers' && <Node initial="peers" />}
          {route === 'console' && <Node initial="console" />}
          {route === 'model' && <Model />}
          {route === 'options' && <OptionsScreen />}
          {route === 'about' && <About />}
          {multisig && <MultisigNav />}
          {route === 'ms-home' && <MultisigHome />}
          {route === 'ms-overview' && (t ? <TreasuryOverview /> : <MultisigHome />)}
          {route === 'ms-pay' && (t ? <TreasuryPay /> : <MultisigHome />)}
          {route === 'ms-proposals' && (t ? <Proposals /> : <MultisigHome />)}
          {route === 'ms-ceremony' && <Ceremony />}
          {route === 'ms-signers' && <Signers />}
          {route === 'ms-api' && <ChainApi />}
          {route === 'ms-unlock' && <LockScreen />}
          </ErrorBoundary>
        </ToolDrawer>
      )}
      {dialog && <ErrorBoundary><WalletModal dialog={dialog} network={network} onClose={() => setDialog(null)} /></ErrorBoundary>}
      {state.toast && <div className="toast" role="status">{/failed|refused/i.test(state.toast) ? '!' : '✓'} {state.toast}</div>}
      <footer>
        <span>{state.info?.productName ?? tr('NeuralBlock Wallet')} {tr('by neuralblockco · Non-custodial by design')}</span>
        <span>
          {tr('Keys never leave this computer ·')}{' '}<button className="footer-link" onClick={() => actions.setRoute('about')}>{tr('About')}</button> · <b className="app-version">v{state.info?.version ?? '…'}</b>
        </span>
      </footer>
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
