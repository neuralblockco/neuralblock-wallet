// The web wallet's Addresses drawer (the web wallet: src/App.tsx `AddressBalancesPanel`; MIT, neuralblockco), same markup; balances per address come from this wallet's coins, and labels can be
// edited (the desktop keeps them in the wallet index).
import { useEffect, useState } from 'react';
import type { CoinRow } from '../../shared/walletTypes';
import { call } from '../api';
import { fmt, short, unitLabel } from '../lib/format';
import { useApp, useWallet } from '../state';
import type { WalletData } from './Overview';
import { tr } from '../../shared/i18n';

export function Addresses({ data }: { data: WalletData }) {
  const { state, actions } = useApp();
  const w = useWallet();
  const unit = state.options?.unit ?? 'NEU';
  const [coins, setCoins] = useState<CoinRow[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  useEffect(() => {
    if (w) void call((a) => a.wallets.coins(w.id)).then(setCoins, () => setCoins([]));
  }, [w?.id, state.walletTick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!w) return null;
  const byAddress = new Map<string, bigint>();
  for (const c of coins) byAddress.set(c.address, (byAddress.get(c.address) ?? 0n) + BigInt(c.amount));
  const rows = [...data.addresses].sort((a, b) => Number(a.change) - Number(b.change) || (a.index ?? 0) - (b.index ?? 0));
  const total = [...byAddress.values()].reduce((s, v) => s + v, 0n);
  const save = (address: string) =>
    void actions.run(async () => {
      await call((a) => a.wallets.setLabel({ id: w.id, address, label }));
      setEditing(null);
      await actions.reload();
    });
  return (
    <section className="content-card funded-addresses enter">
      <div className="card-heading"><div><p className="eyebrow">{tr('WALLET BALANCES')}</p><h2>{tr('Addresses')}</h2></div><span>{rows.length} {tr('keys')}</span></div>
      <div className="funded-address-total"><span>{tr('Across these addresses')}</span><strong>{fmt(total, unit)} {unitLabel(unit)}</strong></div>
      <div className="funded-address-list">
        {rows.map((row) => (
          <div key={row.address}>
            <span className="funded-address-icon">{row.change ? '↩' : '↓'}</span>
            <span className="funded-address-main">
              {editing === row.address ? (
                <span className="inline-edit">
                  <input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(row.address); if (e.key === 'Escape') setEditing(null); }} />
                  <button onClick={() => save(row.address)}>{tr('Save')}</button>
                </span>
              ) : (
                <strong>{row.label || (row.change ? tr('Key #{0} · receives change', { 0: row.index ?? '?' }) : tr('Key #{0}', { 0: row.index ?? '?' }))}</strong>
              )}
              <code title={row.address}>{short(row.address, 15, 12)}</code>
            </span>
            <span className="funded-address-value"><strong>{fmt(byAddress.get(row.address) ?? 0n, unit)} {unitLabel(unit)}</strong><small>{row.used ? tr('Used') : tr('Unused')}</small></span>
            <span className="receive-row-actions">
              {!row.change && editing !== row.address && <button onClick={() => { setEditing(row.address); setLabel(row.label); }}>{tr('Label')}</button>}
              <button onClick={() => actions.copy(row.address)}>{tr('Copy')}</button>
            </span>
          </div>
        ))}
      </div>
      <p className="receive-footnote">{tr('A read-only view of the wallet\'s public addresses. Private keys remain encrypted on this computer.')}</p>
    </section>
  );
}
