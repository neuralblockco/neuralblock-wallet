// The web wallet's Receive drawer (the web wallet: src/App.tsx `ReceivePanel`;
// MIT, neuralblockco), same markup and classes; the desktop adds labels and a payment request (`neu:` link) to the
// QR code, and new addresses come from the unlocked wallet.
import { useState, type FormEvent } from 'react';
import { call } from '../api';
import { LOGO, NETWORK_LABEL, PasswordField } from '../components/web';
import { Notice } from '../components/Notice';
import { QrCode } from '../components/QrCode';
import { parseIn, paymentUri, unitLabel } from '../lib/format';
import { useApp, useWallet } from '../state';
import type { WalletData } from './Overview';
import { tr } from '../../shared/i18n';

export function Receive({ data, current }: { data: WalletData; current: string }) {
  const { state, actions } = useApp();
  const w = useWallet();
  const unit = state.options?.unit ?? 'NEU';
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  if (!w) return null;
  const issued = data.addresses.filter((a) => !a.change).sort((a, b) => (b.index ?? -1) - (a.index ?? -1));
  const amountBase = amount ? parseIn(amount, unit) : undefined;
  const uri = current ? paymentUri(current, amountBase ?? undefined, label || undefined, message || undefined) : '';
  const row = issued.find((a) => a.address === current);

  async function newAddress(event?: FormEvent) {
    event?.preventDefault();
    if (!w) return;
    setBusy(true);
    await actions.run(async () => {
      if (!w.unlocked) {
        await call((a) => a.wallets.unlock({ id: w.id, password }));
        setPassword('');
        await actions.reload();
      }
      await call((a) => a.wallets.newAddress({ id: w.id, label }));
      actions.notify(tr('New receive address ready'));
    });
    setBusy(false);
  }

  return (
    <div className="receive-layout enter">
      <section className="receive-primary">
        <div className="receive-intro">
          <div className="receive-orb" aria-hidden="true"><img src={LOGO} alt="" /></div>
          <div><p className="eyebrow light">{tr('CURRENT RECEIVE ADDRESS')}</p><h2>{tr('Ready to receive NEU')}</h2><p>{tr('Share the active address below. Only send')}{' '}{NETWORK_LABEL[w.network]} {tr('NEU to it.')}</p></div>
        </div>
        {current ? (
          <>
            <div className="receive-qr"><QrCode text={uri} label={tr('QR code of {0}', { 0: uri })} /></div>
            <div className="receive-current-address">
              <span><small>{tr('Active address')}</small><b>{row?.label ? `${row.label} · ` : ''}{tr('Key #')}{row?.index ?? '?'} {tr('· ML-DSA-65')}</b></span>
              <code>{current}</code>
            </div>
          </>
        ) : (
          <Notice kind="info">{tr('No receive address yet: make the first one below.')}</Notice>
        )}
        <div className="receive-actions">
          {current && <button className="button primary" onClick={() => actions.copy(current)}>{tr('Copy address')}</button>}
          {current && uri !== current && <button className="button secondary" onClick={() => actions.copy(uri)}>{tr('Copy payment link')}</button>}
          {w.unlocked && <button className="button secondary derive-button" disabled={busy} onClick={() => void newAddress()}>{tr('Generate new address')}</button>}
        </div>
        {!w.unlocked && (
          <form className="form receive-extend" onSubmit={newAddress}>
            <Notice kind="info">{tr('New addresses come from the wallet\'s keys: enter its password to make one.')}</Notice>
            <PasswordField value={password} onChange={setPassword} />
            <button className="button primary" disabled={busy || !password}>{busy ? tr('Unlocking…') : tr('Unlock and generate an address')}</button>
          </form>
        )}
      </section>
      <section className="content-card settings-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('PAYMENT REQUEST')}</p><h2>{tr('Amount and label')}</h2></div><span>{tr('Travels in the QR code and link')}</span></div>
        <div className="form">
          <label className="field"><span>{tr('Label (who is paying, what for; also names the next new address)')}</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="field"><span>{tr('Amount requested (')}{unitLabel(unit)}{tr(', optional)')}</span>
            <input inputMode="decimal" value={amount} placeholder="0.0" onChange={(e) => setAmount(e.target.value)} /></label>
          <label className="field"><span>{tr('Message (optional)')}</span>
            <input value={message} onChange={(e) => setMessage(e.target.value)} /></label>
          {amount !== '' && !amountBase && <Notice kind="warn">{tr('Not an amount in')}{' '}{unitLabel(unit)}.</Notice>}
        </div>
      </section>
      <section className="content-card receive-history">
        <div className="card-heading"><div><p className="eyebrow">{tr('ISSUED ADDRESSES')}</p><h2>{tr('Receive addresses')}</h2></div><span>{issued.length} {tr('issued ·')}{' '}{data.addresses.length} {tr('monitored')}</span></div>
        <div className="receive-address-list">
          {issued.map((a) => (
            <div className={a.address === current ? 'current' : ''} key={a.address}>
              <span className="receive-index">{a.index ?? '·'}</span>
              <span className="receive-address-main"><strong>{a.address === current ? tr('Current receive address') : a.label || tr('Receive address #{0}', { 0: a.index ?? '?' })}{a.used ? ' · used' : ''}</strong><code title={a.address}>{a.address}</code></span>
              <span className="receive-row-actions"><button onClick={() => actions.copy(a.address)}>{tr('Copy')}</button></span>
            </div>
          ))}
        </div>
        <p className="receive-footnote">{tr('Every address of this wallet is watched by the app\'s own node, so a payment to any issued address is found. Block rewards can be spent after 200 confirmations.')}</p>
      </section>
    </div>
  );
}
