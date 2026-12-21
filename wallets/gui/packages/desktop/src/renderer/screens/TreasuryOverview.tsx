// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { useCallback, useEffect, useState } from 'react';
import type { WalletView } from '../../shared/ipc';
import { call } from '../api';
import { CopyButton } from '../components/CopyButton';
import { Notice } from '../components/Notice';
import { QrCode } from '../components/QrCode';
import { neu, short } from '../lib/format';
import { useApp, useTreasury } from '../state';
import { tr } from '../../shared/i18n';

export function TreasuryOverview() {
  const { actions } = useApp();
  const t = useTreasury()!;
  const [view, setView] = useState<WalletView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setErr(null);
    try {
      setView(await call((a) => a.wallet.refresh(t.id)));
      if (!t.chainId) await actions.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [t.id, t.chainId, actions]);

  useEffect(() => {
    setView(null);
    void refresh();
  }, [t.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <div className="row between">
        <h2>
          {t.name ?? tr('Treasury')} <span className="hl">{t.m} {tr('of')}{' '}{t.n}</span>
        </h2>
        <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
          {busy ? tr('Refreshing…') : tr('Refresh')}
        </button>
      </div>
      {!t.ceremonyComplete && <Notice kind="warn">{tr('Not every member has confirmed this treasury yet (Ceremony → Receipts). Do not fund it until all')}{' '}{t.n} {tr('have.')}</Notice>}
      {err && <Notice kind="error">{err}</Notice>}
      <div className="stats">
        <div className="stat">
          <div className="k">{tr('Spendable')}</div>
          <div className="v">
            {view ? neu(view.spendable) : '…'}
            <small>{tr('NEU')}</small>
          </div>
        </div>
        <div className="stat">
          <div className="k">{tr('Unconfirmed or immature')}</div>
          <div className="v">
            {view ? neu(view.pending) : '…'}
            <small>{tr('NEU')}</small>
          </div>
        </div>
        <div className="stat">
          <div className="k">{tr('Chain tip')}</div>
          <div className="v">{view ? view.tip.toLocaleString() : '…'}</div>
        </div>
      </div>
      <div className="grid2">
        <div className="panel">
          <h3>{tr('Receive')}</h3>
          <div className="address-big">{t.address}</div>
          <div className="row" style={{ marginTop: 12 }}>
            <CopyButton text={t.address} label={tr('Copy address')} />
          </div>
          <p className="muted">
            {tr('One address: the treasury\'s type-4 lock. Coinbase outputs (mining rewards) become spendable 200 blocks after their block. Each input of a payment carries')}{' '}{t.witnessBytes.toLocaleString()} {tr('witness bytes, so a payment can spend at most')}{' '}{t.maxInputs} {tr('outputs: prefer few large deposits.')}</p>
        </div>
        <div className="panel center">
          <QrCode text={t.address} label={tr('treasury address')} />
          {t.chainId && (
            <p className="muted" title={t.chainId}>
              {tr('Chain id')}{' '}{short(t.chainId, 12, 8)} {tr('(pinned)')}</p>
          )}
        </div>
      </div>
      {view && (
        <>
          <div className="panel">
            <h3>{tr('Outputs')}</h3>
            {view.utxos.length === 0 ? (
              <p>{tr('None yet.')}</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{tr('Outpoint')}</th>
                    <th className="num">{tr('Amount (NEU)')}</th>
                    <th>{tr('Status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.utxos.map((u) => (
                    <tr key={`${u.txid}:${u.vout}`} className={u.spendable ? '' : 'muted'}>
                      <td className="mono" title={u.txid}>
                        {short(u.txid)}:{u.vout}
                      </td>
                      <td className="num">{neu(u.amount)}</td>
                      <td>
                        {u.spendable ? <span className="pill ok">{tr('spendable')}</span> : !u.confirmed ? <span className="pill warn">{tr('unconfirmed')}</span> : <span className="pill warn">{tr('coinbase, maturing')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="panel">
            <h3>{tr('History')}</h3>
            {view.history.length === 0 ? (
              <p>{tr('No transactions yet.')}</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{tr('Transaction')}</th>
                    <th>{tr('Height')}</th>
                    <th className="num">{tr('Change (NEU)')}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.history.map((h) => (
                    <tr key={h.txid}>
                      <td className="mono" title={h.txid}>
                        {short(h.txid, 16, 8)}
                      </td>
                      <td>{h.confirmed ? h.height?.toLocaleString() : <span className="pill warn">{tr('mempool')}</span>}</td>
                      <td className="num">{h.delta !== undefined ? neu(h.delta) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
