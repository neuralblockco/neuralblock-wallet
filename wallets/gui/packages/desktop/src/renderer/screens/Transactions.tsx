import { useEffect, useMemo, useState } from 'react';
import type { TxRow } from '../../shared/walletTypes';
import { call } from '../api';
import { TransactionTable } from '../components/web';
import { toCsv } from '../lib/format';
import { useApp, useWallet } from '../state';
import { tr } from '../../shared/i18n';

type Kind = 'all' | 'received' | 'sent' | 'mined' | 'unconfirmed';

function kindOf(t: TxRow): Exclude<Kind, 'all' | 'unconfirmed'> {
  if (t.coinbase) return 'mined';
  return BigInt(t.net) >= 0n ? 'received' : 'sent';
}

/** Transactions: the web wallet's transaction list (the web wallet: src/App.tsx `TransactionTable`, d1b8efb) in its
 * activity drawer, with the desktop's filters (kind, text, dates), details on click and CSV export. */
export function Transactions() {
  const { state, actions } = useApp();
  const w = useWallet();
  const unit = state.options?.unit ?? 'NEU';
  const [rows, setRows] = useState<TxRow[]>([]);
  const [kind, setKind] = useState<Kind>('all');
  const [text, setText] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (w) void call((a) => a.wallets.transactions(w.id)).then(setRows, () => setRows([]));
  }, [w?.id, state.walletTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    const f = from ? Date.parse(from) / 1000 : undefined;
    const t = to ? Date.parse(to) / 1000 + 86_400 : undefined;
    return rows.filter((r) => {
      if (kind === 'unconfirmed' ? r.height !== undefined : kind !== 'all' && kindOf(r) !== kind) return false;
      if (f !== undefined && (r.time ?? Infinity) < f) return false;
      if (t !== undefined && (r.time ?? 0) > t) return false;
      if (q && !(r.txid.includes(q) || [...r.mine, ...r.others].some((o) => o.address.toLowerCase().includes(q) || ('label' in o && (o as { label: string }).label.toLowerCase().includes(q))))) return false;
      return true;
    });
  }, [rows, kind, text, from, to]);

  if (!w) return null;

  const exportCsv = () => {
    const csv = toCsv(
      ['date', 'height', 'confirmations', 'type', 'net_base_units', 'received_base_units', 'sent_base_units', 'txid', 'own_addresses', 'labels', 'other_addresses'],
      shown.map((r) => [
        r.time ? new Date(r.time * 1000).toISOString() : '',
        r.height ?? '',
        r.confirmations,
        kindOf(r),
        r.net,
        r.received,
        r.sent,
        r.txid,
        r.mine.map((m) => m.address).join(' '),
        r.mine.map((m) => m.label).filter(Boolean).join(' '),
        r.others.map((o) => o.address).join(' '),
      ]),
    );
    void actions.run(() => call((a) => a.files.saveText({ title: tr('Export transactions'), defaultName: `${w.label}-transactions.csv`, text: csv, filters: [{ name: 'CSV', extensions: ['csv'] }] })));
  };

  return (
    <div className="send-layout enter">
      <section className="content-card activity-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('CONFIRMED + MEMPOOL')}</p><h2>{tr('Wallet transactions')}</h2></div><span>{shown.length} {tr('of')}{' '}{rows.length} {tr('records')}</span></div>
        <div className="form activity-filters">
          <div className="recipient">
            <label className="field amount"><span>{tr('Show')}</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                <option value="all">{tr('All')}</option>
                <option value="received">{tr('Received')}</option>
                <option value="sent">{tr('Sent')}</option>
                <option value="mined">{tr('Mined')}</option>
                <option value="unconfirmed">{tr('Unconfirmed')}</option>
              </select></label>
            <label className="field grow"><span>{tr('Search')}</span>
              <input placeholder={tr('address, label or txid')} value={text} onChange={(e) => setText(e.target.value)} /></label>
          </div>
          <div className="recipient">
            <label className="field grow"><span>{tr('From')}</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="field grow"><span>{tr('To')}</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <button type="button" className="button secondary" disabled={shown.length === 0} onClick={exportCsv}>{tr('Export CSV')}</button>
          </div>
        </div>
        <TransactionTable items={shown} unit={unit} onOpen={(id) => setOpen(open === id ? null : id)} open={open} />
      </section>
    </div>
  );
}
