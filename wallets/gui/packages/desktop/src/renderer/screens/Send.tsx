// The web wallet's Send drawer (the web wallet: src/App.tsx `SendPanel`; MIT,
// neuralblockco), same markup and classes: recipients, controls, "Check before signing", the password, "Sign and
// send". The desktop adds a label per recipient (address book), a fee rate and coin control; the node shows the
// payment once more in a native dialog before it signs.
import { useEffect, useState, type FormEvent } from 'react';
import type { CoinRow, PlanView } from '../../shared/walletTypes';
import { call } from '../api';
import { NETWORK_PREFIX, PasswordField } from '../components/web';
import { Notice } from '../components/Notice';
import { fmt, parseIn, readPaymentUri, short, unitLabel } from '../lib/format';
import { useApp, useWallet } from '../state';
import { tr } from '../../shared/i18n';

interface Recipient { address: string; amount: string; label: string }

const MIN_OUTPUT = 16_023n;
const EMPTY: Recipient = { address: '', amount: '', label: '' };

export function Send() {
  const { state, actions } = useApp();
  const w = useWallet();
  const unit = state.options?.unit ?? 'NEU';
  const u = unitLabel(unit);
  const [recipients, setRecipients] = useState<Recipient[]>([EMPTY]);
  const [rate, setRate] = useState('1');
  const [coins, setCoins] = useState<CoinRow[]>([]);
  const [control, setControl] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [book, setBook] = useState<Array<{ address: string; label: string }>>([]);

  useEffect(() => {
    if (!w) return;
    void call((a) => a.wallets.coins(w.id)).then(setCoins, () => setCoins([]));
    void call((a) => a.wallets.addressBook(w.id)).then(setBook, () => setBook([]));
  }, [w?.id, state.walletTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // A neu: link opened from the operating system fills the first recipient.
  useEffect(() => {
    if (!state.incomingUri) return;
    const r = readPaymentUri(state.incomingUri);
    actions.clearIncomingUri();
    if (!r) {
      setError(tr('The payment link is not a valid neu: link'));
      return;
    }
    setRecipients([{ address: r.address, amount: r.amountBase ? fmt(r.amountBase, unit).replace(/,/g, '') : '', label: r.label ?? '' }]);
    setPlan(null);
  }, [state.incomingUri]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!w) return null;
  const spendable = coins.filter((c) => c.spendable);
  const available = spendable.reduce((sum, c) => sum + BigInt(c.amount), 0n);
  const selectedTotal = coins.filter((c) => selected.has(`${c.txid}:${c.vout}`)).reduce((a, c) => a + BigInt(c.amount), 0n);

  function update(index: number, change: Partial<Recipient>) {
    setPlan(null);
    setRecipients((rows) => rows.map((row, i) => (i === index ? { ...row, ...change } : row)));
  }

  function request() {
    if (!w) throw new Error('no wallet');
    const parsed = recipients.map((r, i) => {
      const amount = parseIn(r.amount, unit);
      if (!r.address.trim()) throw new Error(tr('Recipient {0}: no address', { 0: i + 1 }));
      if (amount === null) throw new Error(tr('Recipient {0}: an amount is {1} with at most {2} decimals', { 0: i + 1, 1: u, 2: unit === 'NEU' ? 8 : unit === 'mNEU' ? 5 : 0 }));
      if (BigInt(amount) < MIN_OUTPUT) throw new Error(tr('Recipient {0}: at least {1} {2} (the smallest output the network relays)', { 0: i + 1, 1: fmt(MIN_OUTPUT, unit), 2: u }));
      return { address: r.address.trim(), amount };
    });
    if (!/^\d+$/.test(rate) || Number(rate) < 1) throw new Error(tr('The fee rate is a whole number of base units per byte, at least 1'));
    if (control && selected.size === 0) throw new Error(tr('Coin control: select at least one coin'));
    return { id: w.id, recipients: parsed, feePerByte: rate, ...(control ? { selected: [...selected] } : {}) };
  }

  async function review(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSent('');
    setPlan(null);
    try {
      const req = request();
      setPlan(await call((a) => a.wallets.plan(req)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function sign(event: FormEvent) {
    event.preventDefault();
    if (!plan || !w) return;
    setBusy(true);
    setError('');
    try {
      const req = request();
      if (!w.unlocked) {
        await call((a) => a.wallets.unlock({ id: w.id, password }));
        await actions.reload();
      }
      const txid = await call((a) => a.wallets.send(req));
      for (const r of recipients) if (r.label.trim()) await call((a) => a.wallets.saveContact({ id: w.id, address: r.address.trim(), label: r.label.trim() })).catch(() => undefined);
      setSent(txid);
      setPlan(null);
      setRecipients([EMPTY]);
      setSelected(new Set());
      actions.notify(tr('Transaction accepted by the node'));
    } catch (e) {
      if (!(e instanceof Error && 'code' in e && (e as { code: string }).code === 'cancelled')) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  return (
    <div className="send-layout enter">
      <section className="content-card send-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('NEW TRANSFER')}</p><h2>{tr('Send NEU')}</h2></div><span>{fmt(available, unit)} {u} {tr('spendable ·')}{' '}{spendable.length} {tr('outputs')}</span></div>
        <form className="form" onSubmit={review}>
          {recipients.map((r, i) => (
            <div className="recipient" key={i}>
              <label className="field grow"><span>{tr('Recipient')}{' '}{recipients.length > 1 ? i + 1 : ''}</span>
                <input className="mono" spellCheck={false} autoComplete="off" list="nb-address-book" value={r.address}
                  placeholder={`${NETWORK_PREFIX[w.network]}1q…`} onChange={(e) => update(i, { address: e.target.value })} /></label>
              <label className="field amount"><span>{tr('Amount (')}{u})</span>
                <input inputMode="decimal" value={r.amount} placeholder="0.0" onChange={(e) => update(i, { amount: e.target.value })} /></label>
              <label className="field amount"><span>{tr('Label')}</span>
                <input value={r.label} placeholder={tr('address book')} onChange={(e) => update(i, { label: e.target.value })} /></label>
              {recipients.length > 1 && (
                <button type="button" className="icon-button" aria-label={tr('Remove recipient')}
                  onClick={() => { setPlan(null); setRecipients((rows) => rows.filter((_, j) => j !== i)); }}>×</button>
              )}
            </div>
          ))}
          <datalist id="nb-address-book">
            {book.map((b) => <option key={b.address} value={b.address}>{b.label}</option>)}
          </datalist>
          <div className="send-controls">
            <button type="button" className="button secondary" disabled={recipients.length >= 254} onClick={() => { setPlan(null); setRecipients((rows) => [...rows, EMPTY]); }}>{tr('Add recipient')}</button>
            <label className="field inline"><span>{tr('Fee rate')}</span>
              <input className="fee-rate" inputMode="numeric" value={rate} title={tr('Base units per byte; 1 is the relay minimum')} onChange={(e) => { setPlan(null); setRate(e.target.value); }} /></label>
            <label className="field inline"><input type="checkbox" className="checkbox" checked={control} onChange={(e) => { setPlan(null); setControl(e.target.checked); }} /><span>{tr('Coin control')}</span></label>
            <button className="button primary">{tr('Review transfer')}</button>
          </div>
        </form>
      </section>
      {control && (
        <section className="content-card settings-card">
          <div className="card-heading"><div><p className="eyebrow">{tr('COIN CONTROL')}</p><h2>{tr('Coins to spend')}</h2></div><span>{selected.size} {tr('selected ·')}{' '}{fmt(selectedTotal, unit)} {u}</span></div>
          <div className="funded-address-list">
            {coins.map((c) => {
              const id = `${c.txid}:${c.vout}`;
              return (
                <div key={id} className={c.spendable ? '' : 'is-muted'}>
                  <span className="funded-address-icon">
                    <input type="checkbox" className="checkbox" aria-label={`Spend ${id}`} disabled={!c.spendable} checked={selected.has(id)}
                      onChange={(e) => { setPlan(null); setSelected((s) => { const n = new Set(s); if (e.target.checked) n.add(id); else n.delete(id); return n; }); }} />
                  </span>
                  <span className="funded-address-main"><strong>{c.label || short(c.address, 12, 6)}</strong><code title={id}>{short(id, 14, 6)}</code></span>
                  <span className="funded-address-value"><strong>{fmt(c.amount, unit)} {u}</strong><small>{c.confirmed ? `${c.confirmations} conf.` : 'unconfirmed'}{c.coinbase && !c.spendable ? ' · maturing' : ''}</small></span>
                  <span />
                </div>
              );
            })}
          </div>
        </section>
      )}
      {plan && (
        <section className="content-card send-review">
          <div className="card-heading"><div><p className="eyebrow">{tr('REVIEW')}</p><h2>{tr('Check before signing')}</h2></div><span>{plan.size.toLocaleString()} {tr('bytes ·')}{' '}{plan.inputs.length} {tr('inputs')}</span></div>
          <div className="review-rows">
            {plan.outputs.map((o, i) => (
              <div key={i}><span><small>{o.change ? tr('Change') : `Recipient ${i + 1}`}{o.address.includes('1p') ? ' · multisig' : ''}</small><code>{short(o.address, 16, 12)}</code></span><b>{fmt(o.amount, unit)} {u}</b></div>
            ))}
            <div><span><small>{tr('Network fee')}</small><code>{rate} {tr('base unit/byte · each input carries a 5,261-byte signature')}</code></span><b>{fmt(plan.fee, unit)} {u}</b></div>
            <div className="review-total"><span><small>{tr('Total leaving the wallet')}</small></span><b>{fmt(plan.outputs.filter((o) => !o.change).reduce((a, o) => a + BigInt(o.amount), 0n) + BigInt(plan.fee), unit)} {u}</b></div>
          </div>
          <form className="form" onSubmit={sign}>
            {!w.unlocked && <PasswordField value={password} onChange={setPassword} autoFocus />}
            <button className="button primary wide" disabled={busy || (!w.unlocked && !password)}>{busy ? tr('Signing…') : tr('Sign and send')}</button>
          </form>
        </section>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {sent && <Notice kind="ok">{tr('Sent. Transaction')}{' '}<code>{sent}</code></Notice>}
      <p className="receive-footnote">{tr('Signed on this computer with ML-DSA-65 by the node\'s own code; only the signed transaction is sent, through this app\'s node.')}</p>
    </div>
  );
}
