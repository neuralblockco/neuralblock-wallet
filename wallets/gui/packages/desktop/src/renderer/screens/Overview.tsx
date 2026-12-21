// The web wallet's landing and overview (the web wallet: src/App.tsx `EmptyHome` and `Overview`; MIT, neuralblockco), with the same markup and classes, fed by this app's IPC: the balance hero
// (spendable, pending, immature, address, actions, stats strip), the tools menu, the Assets / Transactions tabs.
// The desktop adds a second tools menu for its node, model, multisig and options.
import { useEffect, useState } from 'react';
import type { NetworkName } from '../../shared/ipc';
import type { AddressRow, Balances, NodeView, TxRow, WalletSummary } from '../../shared/walletTypes';
import { call } from '../api';
import {
  AssetsIcon, BookIcon, ConsoleIcon, LOGO, ModelIcon, MultisigIcon, NETWORK_LABEL, NodeIcon, OptionsIcon, PeersIcon,
  ReceiveToolIcon, SendToolIcon, SettingsToolIcon, SignIcon, ToolsMenu, TransactionTable, TransactionsToolIcon, type ToolItem,
} from '../components/web';
import { fmt, short } from '../lib/format';
import type { Route } from '../state';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

export interface WalletData {
  balances: Balances | null;
  history: TxRow[];
  addresses: AddressRow[];
  loading: boolean;
}

/** The open wallet's balances, history and addresses, reloaded when its index moves. */
export function useWalletData(w: WalletSummary | null): WalletData {
  const { state } = useApp();
  const [data, setData] = useState<WalletData>({ balances: null, history: [], addresses: [], loading: false });
  useEffect(() => {
    if (!w) {
      setData({ balances: null, history: [], addresses: [], loading: false });
      return;
    }
    let cancelled = false;
    setData((d) => ({ ...d, loading: true }));
    void (async () => {
      const [balances, history, addresses] = await Promise.all([
        call((a) => a.wallets.balances(w.id)).catch(() => null),
        call((a) => a.wallets.transactions(w.id)).catch(() => [] as TxRow[]),
        call((a) => a.wallets.addresses(w.id)).catch(() => [] as AddressRow[]),
      ]);
      if (!cancelled) setData({ balances, history, addresses, loading: false });
    })();
    return () => {
      cancelled = true;
    };
  }, [w?.id, w?.unlocked, state.walletTick]); // eslint-disable-line react-hooks/exhaustive-deps
  return data;
}

/** The address to show for receiving: the newest unused receive address, else the newest one. */
export function currentReceive(addresses: AddressRow[]): string {
  const own = addresses.filter((a) => !a.change).sort((a, b) => (b.index ?? -1) - (a.index ?? -1));
  return (own.find((a) => !a.used) ?? own[0])?.address ?? '';
}

export function EmptyHome({ network, onCreate, onImport }: { network: NetworkName; onCreate: () => void; onImport: () => void }) {
  return (
    <main className="landing">
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow"><span /> {tr('POST-QUANTUM · SELF-CUSTODY ·')}{' '}{NETWORK_LABEL[network].toUpperCase()}</p>
          <h1>{tr('Your NEU,')}<br /><em>{tr('with its own node.')}</em></h1>
          <p className="hero-lead">
            {tr('A NeuralBlock wallet for this computer. Create a wallet of ML-DSA-65 keys recoverable from 24 words, or import a .neuwallet backup or an nb-wallet key; the keys stay encrypted here while the ledger node this app runs checks the chain and relays only transactions you signed.')}</p>
          <div className="hero-actions">
            <button className="button primary" onClick={onCreate}>{tr('Create wallet')}{' '}<span>↗</span></button>
            <button className="button secondary" onClick={onImport}>{tr('Import wallet')}</button>
          </div>
          <p className="hero-note"><span>✓</span> {tr('No account  ·  No email  ·  No server-side keys').replace(/  /g, '\u00a0 ')}</p>
        </div>
        <div className="vault-visual" aria-hidden="true">
          <div className="vault-aura" />
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="vault-card rear"><span>{tr('ENCRYPTED LOCALLY')}</span></div>
          <div className="vault-card front">
            <div className="vault-scan" />
            <div className="vault-top"><span>{tr('ML-DSA-65 · POST-QUANTUM')}</span><b>●</b></div>
            <div className="vault-logo"><img src={LOGO} alt="" /></div>
            <div className="vault-lines"><span /><span /><span /></div>
            <small>{tr('PRIVATE KEY NEVER LEAVES THIS COMPUTER')}</small>
          </div>
        </div>
      </section>
      <section className="trust-strip">
        <div><b>01</b><span><strong>{tr('Keys stay local')}</strong>{tr('ML-DSA-65 keys are made and kept on this computer.')}</span></div>
        <div><b>02</b><span><strong>{tr('Encrypt at rest')}</strong>{tr('Your password encrypts the wallet file on disk.')}</span></div>
        <div><b>03</b><span><strong>{tr('Check the chain')}</strong>{tr('The built-in ledger node follows and checks the chain itself.')}</span></div>
        <div><b>04</b><span><strong>{tr('Sign, then relay')}</strong>{tr('Only a finished signed transaction leaves the computer.')}</span></div>
      </section>
      <section className="disclosure">
        <div>
          <p className="eyebrow">{tr('THE IMPORTANT PART')}</p>
          <h2>{tr('No one else can recover this wallet.')}</h2>
        </div>
        <p>
          {tr('NeuralBlock Wallet stores no user profile, password, private key, backup or recovery code on a server. Write down the 24 recovery words when the wallet is made and check them; an encrypted .neuwallet backup with its password also restores it. Losing the computer without either permanently loses access.')}</p>
        <span className="disclosure-note">{tr('Transactions are built and signed by the node\'s own code (nb_wasm.wasm).')}</span>
      </section>
    </main>
  );
}

const WALLET_TOOLS: ToolItem[] = [
  ['receive', tr('Receive'), <ReceiveToolIcon key="r" />, tr('Address and QR code')],
  ['send', tr('Send'), <SendToolIcon key="s" />, tr('Prepare a transfer')],
  ['transactions', tr('Transactions'), <TransactionsToolIcon key="t" />, tr('NEU history')],
  ['settings', tr('Settings'), <SettingsToolIcon key="g" />, tr('Security, backup and network')],
];

const DESKTOP_TOOLS: ToolItem[] = [
  ['node', tr('Node'), <NodeIcon key="n" />, tr('Sync, information and log')],
  ['peers', tr('Peers'), <PeersIcon key="p" />, tr('Connections, bans and traffic')],
  ['console', tr('Console'), <ConsoleIcon key="c" />, tr('The node\'s RPC commands')],
  ['model', tr('Model'), <ModelIcon key="m" />, tr('Ask the chain\'s model')],
  ['ms-home', tr('Multisig'), <MultisigIcon key="ms" />, tr('Treasuries and proposals')],
  ['addressbook', tr('Address book'), <BookIcon key="b" />, tr('People you pay')],
  ['messages', tr('Sign / verify'), <SignIcon key="v" />, tr('Prove an address is yours')],
  ['options', tr('Options'), <OptionsIcon key="o" />, tr('Network, node, proxy, window')],
];

export function Overview({ wallet, data, receive, node, showBackup, onBackup }: {
  wallet: WalletSummary; data: WalletData; receive: string; node: NodeView | null; showBackup: boolean; onBackup: () => void;
}) {
  const { state, actions } = useApp();
  const unit = state.options?.unit ?? 'NEU';
  const u = unit === 'base' ? 'base units' : unit;
  const [tab, setTab] = useState<'assets' | 'transactions'>('assets');
  const own = data.balances;
  const pending = own ? BigInt(own.pending) : 0n;
  const pendingMode = own ? (pending > 0n ? 'incoming' : pending < 0n ? 'outgoing' : '') : '';
  const receiveCount = data.addresses.filter((a) => !a.change).length;
  const used = data.addresses.filter((a) => a.used).length;
  const go = (id: string) => actions.setRoute(id as Route);
  useEffect(() => {
    setTab('assets');
  }, [wallet.id]);
  return (
    <div className="panel-stack enter">
      <section className={`balance-hero ${data.loading && !own ? 'is-loading' : ''} ${pendingMode ? `has-pending pending-${pendingMode}` : ''}`} aria-busy={data.loading}>
        <div className="balance-primary">
          <p className="eyebrow light">{tr('TOTAL NEU BALANCE')}</p>
          <div className="balance-value-line">
            <h1>{own ? fmt(own.total, unit) : '—'}<small>{u}</small></h1>
          </div>
          <div className="asset-balance-line">
            <span className="asset-chip"><small>{tr('Spendable')}</small><strong>{own ? fmt(own.spendable, unit) : '—'}</strong></span>
            <span className={`asset-chip ${pendingMode}`}><small>{tr('Pending')}</small><strong>{own ? `${pending > 0n ? '+' : ''}${fmt(own.pending, unit)}` : '—'}</strong></span>
            <span className="asset-chip"><small>{tr('Immature')}</small><strong>{own ? fmt(own.immature, unit) : '—'}</strong></span>
          </div>
          <p className="balance-sub">{tr('Spendable now, in the mempool, and block rewards maturing for 200 blocks')}</p>
          <div className="address-pill">
            <span title={receive}>{receive ? short(receive, 16, 14) : wallet.unlocked ? tr('No receive address yet') : tr('Unlock the wallet to make an address')}</span>
            {receive && <button onClick={() => actions.copy(receive)}>{tr('Copy')}</button>}
            <a href="#addresses" onClick={(e) => { e.preventDefault(); go('addresses'); }}>{tr('All addresses')}{' '}<span aria-hidden="true">↗</span></a>
          </div>
        </div>
        <div className="balance-actions">
          <button onClick={() => go('receive')}>{tr('Receive')}</button>
          <button onClick={() => go('addresses')}>{tr('Addresses')}{' '}<span>{data.addresses.length}</span></button>
          {showBackup && <button className="backup-reminder" onClick={onBackup}>{tr('Back up')}</button>}
        </div>
        <div className="balance-grid">
          <span><small>{tr('NEU balance')}</small><b>{own ? fmt(BigInt(own.spendable) + BigInt(own.immature), unit) : '—'}</b></span>
          <span><small>{tr('Transactions')}</small><b>{own ? data.history.length.toLocaleString() : '—'}</b></span>
          <span><small>{tr('Addresses')}</small><b>{used} {tr('used ·')}{' '}{receiveCount}</b></span>
          <span><small>{tr('Chain height')}</small><b>{node?.sync ? node.sync.height.toLocaleString() : own && own.height >= 0 ? own.height.toLocaleString() : '—'}</b></span>
        </div>
      </section>
      <ToolsMenu eyebrow={tr('WALLET ACTIONS')} title={tr('Tools')} note={tr('Every private-key action stays on this computer')} items={WALLET_TOOLS} onPick={go} />
      <ToolsMenu eyebrow={tr('THIS COMPUTER')} title={tr('Node and more')} note={tr('The ledger node this app runs, its model, and multisig')} items={DESKTOP_TOOLS} onPick={go} className="two-rows" />
      <div className="overview-tabs" role="tablist" aria-label={tr('Wallet contents')}>
        <button role="tab" aria-selected={tab === 'assets'} className={tab === 'assets' ? 'active' : ''} onClick={() => setTab('assets')}>
          <span className="tab-icon"><AssetsIcon /></span>{tr('Assets')}</button>
        <button role="tab" aria-selected={tab === 'transactions'} className={tab === 'transactions' ? 'active' : ''} onClick={() => setTab('transactions')}>
          <span className="tab-icon"><TransactionsToolIcon /></span>{tr('Transactions')}</button>
      </div>
      {tab === 'assets' ? (
        <section className="content-card portfolio">
          <div className="card-heading"><div><p className="eyebrow">{tr('YOUR PORTFOLIO')}</p><h2>{tr('Your assets')}</h2></div><span>{tr('NEU is the only asset on NeuralBlock')}</span></div>
          <div className="asset-table" role="table">
            <div className="asset-table-head" role="row"><span role="columnheader">{tr('Asset')}</span><span role="columnheader">{tr('Balance / Value')}</span></div>
            <div className="asset-row" role="row">
              <span className="asset-name" role="cell">
                <span className="asset-logo"><img src={LOGO} alt="" /></span>
                <span><strong>{tr('NEU')}</strong><small>{tr('NeuralBlock · native coin')}</small></span>
              </span>
              <span className="asset-balance" role="cell"><strong>{own ? fmt(own.total, unit) : '—'} {u}</strong><small>{tr('No market price yet')}</small></span>
            </div>
          </div>
        </section>
      ) : (
        <section className="content-card recent-transactions">
          <div className="card-heading"><div><p className="eyebrow">{tr('LATEST ACTIVITY')}</p><h2>{tr('Recent transactions')}</h2></div><span>{data.history.length ? tr('{0} recent records', { 0: data.history.length }) : tr('No activity yet')}</span></div>
          <TransactionTable items={data.history.slice(0, 8)} unit={unit} loading={data.loading && !own} />
        </section>
      )}
    </div>
  );
}
