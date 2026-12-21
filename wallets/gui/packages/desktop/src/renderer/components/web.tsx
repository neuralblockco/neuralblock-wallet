// Copied from the web wallet: the web wallet: src/App.tsx ( MIT, neuralblockco):
// the icons, the header parts (Logo, NetworkSwitcher, StatusBadge, SecurityCheck, WalletSwitcher), the backup alert,
// the tool drawer, the tools menu, the password field and the transaction list, with the same markup and class
// names, so web-wallet.css draws them exactly as in the web wallet. Data comes from this app's IPC types instead of
// the web wallet's vault and gateway; the desktop's own icons (node, peers, console, model, multisig, ...) follow the
// same 24-pixel stroke style.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { NetworkName } from '../../shared/ipc';
import type { NodeView, TxRow, WalletSummary } from '../../shared/walletTypes';
import logo from '../assets/neuralblock-logo.png';
import { fmt, short } from '../lib/format';
import { MIN_PASSWORD, passwordStrength } from '../lib/password';
import { tr } from '../../shared/i18n';

export const LOGO = logo;
export const NETWORK_LABEL: Record<NetworkName, string> = { mainnet: tr('Mainnet'), testnet: tr('Testnet'), regtest: tr('Regtest') };
export const NETWORK_PREFIX: Record<NetworkName, string> = { mainnet: 'neu', testnet: 'tneu', regtest: 'rneu' };

export function relativeTime(seconds?: number): string {
  if (!seconds) return tr('Awaiting confirmation');
  const delta = Math.max(0, Math.floor(Date.now() / 1000) - seconds);
  if (delta < 60) return 'just now';
  if (delta < 3_600) return tr('{0} min ago', { 0: Math.floor(delta / 60) });
  if (delta < 86_400) return tr('{0} h ago', { 0: Math.floor(delta / 3_600) });
  return new Date(seconds * 1000).toLocaleDateString();
}

// ---------------------------------------------------------------- icons

export function WalletSwitchIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5h13.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2h11"/><path d="M15.5 11.5H22v4h-6.5a2 2 0 0 1 0-4Z"/><circle cx="17" cy="13.5" r=".7"/></svg>;
}
export function ManageWalletsIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="13" height="10" rx="2"/><path d="M8 19h11a2 2 0 0 0 2-2V9M6.5 9h6"/></svg>;
}
export function ReceiveToolIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>;
}
export function SendToolIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V5m0 0 4 4m-4-4L8 9"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>;
}
export function TransactionsToolIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h13m0 0-3-3m3 3-3 3M20 17H7m0 0 3 3m-3-3 3-3"/></svg>;
}
export function SettingsToolIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h10m4 0h2M4 12h3m4 0h9M4 18h8m4 0h4"/><circle cx="16" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="14" cy="18" r="2"/></svg>;
}
export function AssetsIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="9" r="5"/><path d="M14.5 5.5a5 5 0 1 1-5 13"/></svg>;
}
export function CodeIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16"/></svg>;
}
export function SecurityIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M12 2.7 20 6v5.5c0 4.9-3.2 8.1-8 9.8-4.8-1.7-8-4.9-8-9.8V6l8-3.3Z" />
      <path fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="m8.5 12.1 2.2 2.2 4.9-5" />
    </svg>
  );
}
// The desktop's own tools, in the same style.
export function NodeIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/></svg>;
}
export function PeersIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.5 6h7M7.3 8.2l3.4 7.6M16.7 8.2l-3.4 7.6"/></svg>;
}
export function ConsoleIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M12.5 15H17"/></svg>;
}
export function ModelIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6l-4 3v-3H6a2 2 0 0 1-2-2Z"/><path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01"/></svg>;
}
export function MultisigIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M3 20a5 5 0 0 1 10 0M11 20a5 5 0 0 1 10 0"/></svg>;
}
export function BookIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3Z"/><path d="M5 17a3 3 0 0 1 3-3h11M9.5 8.5h5"/></svg>;
}
export function SignIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5 19.5 9.5 9 20H4v-5Z"/><path d="m12.5 6.5 5 5"/></svg>;
}
export function OptionsIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>;
}

// ---------------------------------------------------------------- header

export function Logo({ network }: { network: NetworkName }) {
  return (
    <div className="brand" aria-label={tr('NeuralBlock Wallet')}>
      <span className="brand-mark"><img src={LOGO} alt="" /></span>
      <span>
        <strong>{tr('NeuralBlock')}</strong>
        <small>{tr('WALLET ·')}{' '}{NETWORK_LABEL[network]}</small>
      </span>
    </div>
  );
}

export function NetworkSwitcher({ network, onChange }: { network: NetworkName; onChange: (n: NetworkName) => void }) {
  return (
    <label className="network-switcher" title={tr('Network (restarts the node)')}>
      <span className={`network-dot ${network}`} aria-hidden="true" />
      <select aria-label={tr('Network')} value={network} onChange={(e) => onChange(e.target.value as NetworkName)}>
        {(['mainnet', 'testnet', 'regtest'] as const).map((n) => <option key={n} value={n}>{NETWORK_LABEL[n]}</option>)}
      </select>
      <i aria-hidden="true">⌄</i>
    </label>
  );
}

/** The web wallet's status badge, fed by this app's node (embedded or your own) instead of the gateway. */
export function StatusBadge({ node }: { node: NodeView | null }) {
  let state: 'ready' | 'warning' | 'error' = 'warning';
  let label = tr('Connecting');
  if (!node) label = tr('Starting');
  else if (node.state === 'no-binary' || node.state === 'failed') { state = 'error'; label = tr('Node unavailable'); }
  else if (node.state === 'stopped' || node.state === 'stopping') { state = 'error'; label = tr('Node stopped'); }
  else if (node.state === 'lanes') {
    const total = node.lanes?.total ?? 0;
    label = total ? tr('Lane file · {0}%', { 0: Math.floor(((node.lanes?.done ?? 0) / total) * 100) }) : tr('Lane file');
  } else if (node.sync) {
    const lag = Math.max(0, node.sync.peersHeight - node.sync.height);
    const synced = node.sync.progress >= 1 && !node.sync.syncingModel && lag === 0;
    state = synced ? 'ready' : 'warning';
    label = synced ? tr('Synced · {0}', { 0: node.sync.height.toLocaleString() }) : tr('{0} block{1} behind', { 0: lag.toLocaleString(), 1: lag === 1 ? '' : 's' });
  }
  return <span className={`status-badge ${state}`} title={node?.error || undefined}><i /> {label}</span>;
}

export function SecurityCheck() {
  return (
    <span className="security-check">
      <button type="button" className="security-link" aria-label={tr('Security check before entering your wallet password')} aria-describedby="security-tip">
        <SecurityIcon />
        <span className="security-attention" aria-hidden="true">!</span>
      </button>
      <span className="security-tip" id="security-tip" role="tooltip">
        <span className="security-tip-label">{tr('SECURITY CHECK')}</span>
        <strong>{tr('Check the app before entering your password')}</strong>
        <span>
          {tr('A fake wallet app can look exactly like this one. Install NeuralBlock Wallet only from the project\'s signed release, and check the publisher before unlocking, backing up or sending. NeuralBlock never asks for your password or recovery words anywhere else.')}</span>
      </span>
    </span>
  );
}

export function WalletSwitcher({ wallets, active, receive, onSwitch, onManage }: {
  wallets: WalletSummary[]; active: WalletSummary; receive: string; onSwitch: (id: string) => void; onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setOpen(false);
  }, [active.id]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);
  return (
    <div className={`wallet-switcher-group ${open ? 'is-open' : ''}`} ref={root}>
      <div className="wallet-switcher">
        <button className="wallet-switcher-trigger" type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span className="wallet-switcher-icon"><WalletSwitchIcon /></span>
          <span className="wallet-switcher-current"><strong>{active.label}</strong><small>{receive ? short(receive, 9, 6) : active.unlocked ? tr('Unlocked') : tr('Locked')}</small></span>
          <i className="wallet-switcher-chevron" aria-hidden="true">⌄</i>
        </button>
        {open && (
          <div className="wallet-switcher-options" role="listbox" aria-label={tr('Active wallet')}>
            <header><span>{tr('Switch wallet')}</span><small>{wallets.length} {tr('encrypted locally')}</small></header>
            <div>
              {wallets.map((item) => (
                <button type="button" role="option" aria-selected={item.id === active.id}
                  className={item.id === active.id ? 'selected' : ''} key={item.id}
                  onClick={() => { setOpen(false); onSwitch(item.id); }}>
                  <span className="wallet-option-mark">{item.id === active.id ? '✓' : <WalletSwitchIcon />}</span>
                  <span><strong>{item.label}</strong><code>{item.unlocked ? 'unlocked' : 'locked'} · {new Date(item.createdAt).toLocaleDateString()}</code></span>
                  <small>{item.id === active.id ? tr('Active') : item.id.slice(0, 8)}</small>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <button className="wallet-manage-button" aria-label={tr('Manage wallets')} onClick={() => { setOpen(false); onManage(); }}>
        <ManageWalletsIcon /><b>{tr('Manage')}</b>
      </button>
    </div>
  );
}

export function RecoveryBackupWarning({ wallet, additionalCount, active, onBackup }: {
  wallet: WalletSummary; additionalCount: number; active: boolean; onBackup: () => void;
}) {
  return (
    <section className="backup-alert" role="alert" aria-live="polite">
      <span className="backup-alert-icon" aria-hidden="true">!</span>
      <span className="backup-alert-copy">
        <strong>{wallet.label} <code>({wallet.id.slice(0, 8)})</code> {tr('needs its recovery words checked')}</strong>
        <span>
          {tr('This wallet exists only on this computer. Losing the computer or its disk without the 24 recovery words (or an encrypted .neuwallet backup and its password) permanently removes access to the wallet and its funds. Check the words you wrote down, and keep them apart from the computer.')}{additionalCount > 0 && tr(' {0} other local wallet{1} also need{2} a check.', { 0: additionalCount, 1: additionalCount === 1 ? '' : 's', 2: additionalCount === 1 ? 's' : '' })}
        </span>
      </span>
      <button type="button" onClick={onBackup}>{active ? tr('Check words now') : tr('Switch & check')}</button>
    </section>
  );
}

/** The one-time notice of a wallet converted from a pre-release build (the backup alert's look). */
export function ConvertedNotice({ wallet, onBackup, onNewPhrase, onDismiss }: {
  wallet: WalletSummary; onBackup: () => void; onNewPhrase: () => void; onDismiss: () => void;
}) {
  return (
    <section className="backup-alert converted-alert" role="alert" aria-live="polite">
      <span className="backup-alert-icon" aria-hidden="true">i</span>
      <span className="backup-alert-copy">
        <strong>{wallet.label} {tr('was updated to the shared .neuwallet format')}</strong>
        <span>
          {tr('It was made by a pre-release build. Its keys, addresses and funds are unchanged and nothing is lost, but its earlier 24 recovery words no longer restore it. Save a new encrypted .neuwallet backup now, or create a new wallet with new words and move the funds to it. The old file is kept beside the new one.')}</span>
      </span>
      <span className="alert-actions">
        <button type="button" onClick={onBackup}>{tr('Save a new backup')}</button>
        <button type="button" className="secondary" onClick={onNewPhrase}>{tr('Create a new phrase and move funds')}</button>
        <button type="button" className="secondary" aria-label={tr('Hide this notice')} onClick={onDismiss}>×</button>
      </span>
    </section>
  );
}

/** A pre-release build's wallet, converted at its next unlock. */
export function PreReleaseAlert({ wallet, onUnlock }: { wallet: WalletSummary; onUnlock: () => void }) {
  return (
    <section className="backup-alert" role="status">
      <span className="backup-alert-icon" aria-hidden="true">!</span>
      <span className="backup-alert-copy">
        <strong>{wallet.label} {tr('needs one unlock to update its file')}</strong>
        <span>{tr('It was made by a pre-release build. Unlocking converts it to the shared .neuwallet format with the same keys and addresses; the old file is kept.')}</span>
      </span>
      <button type="button" onClick={onUnlock}>{tr('Unlock')}</button>
    </section>
  );
}

// ---------------------------------------------------------------- overview parts

export type ToolItem = [id: string, label: string, icon: ReactNode, description: string];

export function ToolsMenu({ eyebrow, title, note, items, onPick, className = '' }: {
  eyebrow: string; title: string; note: string; items: ToolItem[]; onPick: (id: string) => void; className?: string;
}) {
  return (
    <section className={`content-card tools-bar ${className}`} aria-label={title}>
      <header className="tools-bar-heading">
        <div><p className="eyebrow">{eyebrow}</p><h2>{title}</h2></div>
        <span>{note}</span>
      </header>
      <div className="tools-bar-grid">
        {items.map(([id, label, icon, description]) => (
          <button key={id} onClick={() => onPick(id)}>
            <span className="tool-icon">{icon}</span>
            <span><strong>{label}</strong><small>{description}</small></span>
            <b>→</b>
          </button>
        ))}
      </div>
    </section>
  );
}

export function TransactionTable({ items, unit, loading = false, onOpen, open }: {
  items: TxRow[]; unit: 'NEU' | 'mNEU' | 'base'; loading?: boolean; onOpen?: (txid: string) => void; open?: string | null;
}) {
  if (loading && !items.length) {
    return <div className="transaction-list transaction-skeleton" aria-label={tr('Loading transactions')}>{[0, 1, 2].map((i) => <div className="transaction-row" key={i}><i /><span /><span /><span /></div>)}</div>;
  }
  if (!items.length) {
    return <div className="empty-state compact"><span>◇</span><strong>{tr('No wallet transactions')}</strong><p>{tr('Confirmed and unconfirmed NEU activity will appear here.')}</p></div>;
  }
  const u = unit === 'base' ? 'base units' : unit;
  return (
    <div className="transaction-list">
      {items.map((item) => {
        const net = BigInt(item.net);
        const received = net >= 0n;
        const confirmed = item.height !== undefined;
        const counterparty = item.others[0];
        return (
          <div key={item.txid}>
            <div className={`transaction-row ${confirmed ? '' : 'pending'} ${onOpen ? 'is-clickable' : ''}`} onClick={onOpen ? () => onOpen(item.txid) : undefined}>
              <span className={`tx-icon ${received ? 'received' : 'sent'}`} aria-hidden="true">{received ? <ReceiveToolIcon /> : <SendToolIcon />}</span>
              <div className="tx-main">
                <div className="tx-title"><strong>{item.coinbase ? tr('Block reward') : received ? tr('Received') : tr('Sent')}</strong>{!confirmed && <span className="tx-pending-badge"><i /> {tr('Pending')}</span>}</div>
                <div className="tx-counterparty"><small>{item.coinbase ? tr('Source') : 'To'}</small>
                  {item.coinbase ? <span>{tr('NeuralBlock block reward')}</span>
                    : !received && counterparty ? <><code title={counterparty.address}>{short(counterparty.address, 14, 10)}</code>{item.others.length > 1 && <em>+{item.others.length - 1}</em>}</>
                      : <span>{received ? item.mine[0]?.label || tr('Payment to this wallet') : tr('Within this wallet')}</span>}
                </div>
                <code className="tx-id" title={item.txid}>{short(item.txid, 12, 10)}</code>
              </div>
              <div className={`tx-block ${confirmed ? '' : 'is-pending'}`}><small>{confirmed ? tr('Block') : tr('Status')}</small><span>{!confirmed && <i />}{confirmed ? item.height?.toLocaleString() : tr('Unconfirmed')}</span></div>
              <div className={`tx-value ${received ? 'received' : 'sent'}`}><strong>{received ? '+' : '−'}{fmt(received ? net : -net, unit)} {u}</strong><small>{relativeTime(item.time)}</small></div>
            </div>
            {open === item.txid && (
              <dl className="developer-list tx-details">
                <div><dt>{tr('Transaction id')}</dt><dd><code>{item.txid}</code></dd></div>
                <div><dt>{tr('Block')}</dt><dd><code>{confirmed ? tr('{0} · {1} confirmations', { 0: item.height, 1: item.confirmations }) : 'mempool'}</code></dd></div>
                <div><dt>{tr('Received')}</dt><dd><code>{fmt(item.received, unit)} {u}</code></dd></div>
                <div><dt>{tr('Sent')}</dt><dd><code>{fmt(item.sent, unit)} {u}</code></dd></div>
                {item.mine.map((m, i) => <div key={`m${i}`}><dt>{tr('To this wallet')}</dt><dd><code>{fmt(m.amount, unit)} → {m.address}{m.label ? ` (${m.label})` : ''}</code></dd></div>)}
                {item.others.map((o, i) => <div key={`o${i}`}><dt>{tr('To others')}</dt><dd><code>{fmt(o.amount, unit)} → {o.address}</code></dd></div>)}
              </dl>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- drawer, fields

export function ToolDrawer({ title, onClose, wide = false, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const closeTimer = useRef<number | undefined>(undefined);
  onCloseRef.current = onClose;
  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => onCloseRef.current(), 260);
  }, []);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(closeTimer.current);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [requestClose]);
  return (
    <div className={`tool-drawer-backdrop ${closing ? 'is-closing' : ''}`} role="presentation" onMouseDown={(event) => event.target === event.currentTarget && requestClose()}>
      <aside className={`tool-drawer ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="tool-drawer-title">
        <header className="tool-drawer-head">
          <div><p>{tr('WALLET TOOL')}</p><h2 id="tool-drawer-title">{title}</h2></div>
          <button aria-label={tr('Close wallet tool')} onClick={requestClose}>×</button>
        </header>
        <div className="tool-drawer-body">{children}</div>
      </aside>
    </div>
  );
}

export function PasswordField({ value, onChange, label = tr('Wallet password'), autoFocus = false, isNew = false }: {
  value: string; onChange: (v: string) => void; label?: string; autoFocus?: boolean; isNew?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const strength = passwordStrength(value);
  return (
    <label className="field">
      <span>{label}</span>
      <span className="password-input">
        <input type={visible ? 'text' : 'password'} autoComplete={isNew ? 'new-password' : 'current-password'} value={value}
          autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="password-toggle" onClick={() => setVisible((v) => !v)} aria-label={visible ? tr('Hide password') : tr('Show password')}>{visible ? tr('Hide') : tr('Show')}</button>
      </span>
      {isNew && (
        <span className={`password-meter s${strength.score}`} aria-live="polite">
          <span className="password-meter-bar"><i /><i /><i /><i /></span>
          <small><b>{value ? strength.label : tr('At least {0} characters', { 0: MIN_PASSWORD })}</b> · {value ? strength.hint : 'longer is safer.'}</small>
        </span>
      )}
    </label>
  );
}
