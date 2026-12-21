import { useCallback, useEffect, useState } from 'react';
import { openFilters } from '../../shared/fileKinds';
import type { ProposalView } from '../../shared/ipc';
import { call } from '../api';
import { CopyButton } from '../components/CopyButton';
import { Notice } from '../components/Notice';
import { neu, short } from '../lib/format';
import { useApp, useTreasury } from '../state';
import { tr } from '../../shared/i18n';

const STATUS: Record<ProposalView['status'], { label: string; kind: string }> = {
  collecting: { label: 'collecting signatures', kind: 'warn' },
  ready: { label: 'ready to broadcast', kind: 'accent' },
  broadcast: { label: 'broadcast', kind: 'ok' },
  confirmed: { label: 'confirmed', kind: 'ok' },
  abandoned: { label: 'abandoned', kind: '' },
};

function Detail({ p, onChange }: { p: ProposalView; onChange: (p: ProposalView) => void }) {
  const { state, actions } = useApp();
  const t = useTreasury()!;
  const open = p.status === 'collecting' || p.status === 'ready';
  const sent = p.outputs.filter((o) => !o.change).reduce((a, o) => a + BigInt(o.amount), 0n);
  const act = async (f: () => Promise<ProposalView | null | string>) => {
    const r = await actions.run(f);
    if (r && typeof r === 'object') onChange(r);
  };
  return (
    <div className="panel">
      <div className="row between">
        <h3 style={{ margin: 0 }}>
          {tr('Pays')}{' '}<span className="hl">{neu(sent)} {tr('NEU')}</span>
        </h3>
        <span className={`pill ${STATUS[p.status].kind}`}>{STATUS[p.status].label}</span>
      </div>
      {p.note && <p>{p.note}</p>}
      <div className="stats" style={{ marginTop: 14 }}>
        <div className="stat">
          <div className="k">{tr('Signatures')}</div>
          <div className="v">
            {p.signed}
            <small>{tr('of')}{' '}{p.m}</small>
          </div>
        </div>
        <div className="stat">
          <div className="k">{tr('Fee')}</div>
          <div className="v">
            {neu(p.fee)}
            <small>{tr('NEU')}</small>
          </div>
        </div>
        <div className="stat">
          <div className="k">{tr('Signed size')}</div>
          <div className="v">
            {p.signedBytes.toLocaleString()}
            <small>{tr('bytes ·')}{' '}{p.feePerByte}{tr('/byte')}</small>
          </div>
        </div>
      </div>
      <h3>{tr('Pays')}</h3>
      <table>
        <tbody>
          {p.outputs.map((o, i) => (
            <tr key={i}>
              <td className="mono">{o.address}</td>
              <td className="num">{neu(o.amount)} {tr('NEU')}</td>
              <td>{o.change ? <span className="pill">{tr('change, back to the treasury')}</span> : <span className="pill accent">{tr('recipient')}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>{tr('Spends')}</h3>
      <table>
        <tbody>
          {p.inputs.map((i) => (
            <tr key={`${i.txid}:${i.index}`}>
              <td className="mono" title={i.txid}>
                {short(i.txid, 16, 8)}:{i.index}
              </td>
              <td className="num">{neu(i.amount)} {tr('NEU')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>{tr('Signers')}</h3>
      <div className="row">
        {t.keys.map((k) => (
          <span key={k.index} className={`pill ${p.signers.includes(k.index) ? 'ok' : ''}`}>
            {k.label ?? `key ${k.index + 1}`}
            {t.myIndex === k.index ? ' (you)' : ''}
          </span>
        ))}
      </div>
      <p className="muted" title={p.txid}>
        {tr('Transaction id')}{' '}{p.txid} <CopyButton text={p.txid} label={tr('Copy')} />
      </p>
      {p.broadcastTxid && <Notice kind="ok">{tr('Broadcast as')}{' '}{p.broadcastTxid}.</Notice>}
      {open && !state.session.unlocked && <Notice kind="info">{tr('Unlock your signer to sign.')}</Notice>}
      <div className="row" style={{ marginTop: 10 }}>
        {open && state.session.unlocked && t.myIndex !== undefined && !p.signedByMe && (
          <button type="button" className="btn primary" onClick={() => void act(() => call((a) => a.proposal.sign({ treasuryId: t.id, id: p.id })))}>
            {tr('Review and sign')}</button>
        )}
        {open && (
          <button type="button" className="btn" onClick={() => void act(() => call((a) => a.proposal.export({ treasuryId: t.id, id: p.id })))}>
            {tr('Save the .neupay file for the other signers')}</button>
        )}
        {p.status === 'ready' && (
          <button type="button" className="btn primary" onClick={() => void act(() => call((a) => a.proposal.broadcast({ treasuryId: t.id, id: p.id })))}>
            {tr('Broadcast')}</button>
        )}
        {p.status === 'broadcast' && (
          <button type="button" className="btn" onClick={() => void act(() => call((a) => a.proposal.get({ treasuryId: t.id, id: p.id })))}>
            {tr('Check confirmation')}</button>
        )}
        {open && (
          <button type="button" className="btn danger" onClick={() => void act(() => call((a) => a.proposal.abandon({ treasuryId: t.id, id: p.id })))}>
            {tr('Abandon on this device')}</button>
        )}
      </div>
    </div>
  );
}

export function Proposals() {
  const { actions } = useApp();
  const t = useTreasury()!;
  const [list, setList] = useState<ProposalView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    const l = await actions.run(() => call((a) => a.proposal.list(t.id)));
    if (l) {
      setList(l);
      setSelected((s) => s ?? l[0]?.id ?? null);
    }
  }, [t.id, actions]);

  useEffect(() => {
    setSelected(null);
    void load();
  }, [load]);

  const importFile = async () => {
    const f = await actions.run(() => call((a) => a.files.open({ title: tr('Open a pending payment (.neupay, from a signer or nb-wallet)'), filters: openFilters('pay') })));
    if (!f) return;
    const p = await actions.run(() => call((a) => a.proposal.import({ treasuryId: t.id, text: f.text })));
    if (p) {
      await load();
      setSelected(p.id);
    }
  };

  const current = list.find((p) => p.id === selected) ?? null;
  return (
    <div>
      <div className="row between">
        <h2>
          <span className="hl">{tr('Proposals')}</span>
        </h2>
        <button type="button" className="btn primary" onClick={() => void importFile()}>
          {tr('Open a payment (.neupay)')}</button>
      </div>
      <p>
        {tr('A proposal travels as a file. Each signer opens it, checks what it pays, signs, and sends it on (or back); opening a copy of a known proposal adds its signatures. Files written by')}{' '}<code>{tr('nb-wallet multisig-pay')}</code> {tr('or')}{' '}<code>{tr('multisig-sign')}</code> {tr('open here, and files saved here work with')}{' '}<code>{tr('nb-wallet multisig-sign')}</code> {tr('and')}{' '}<code>{tr('multisig-send')}</code>.
      </p>
      {list.length === 0 ? (
        <div className="panel">
          <p>{tr('No proposals yet.')}</p>
        </div>
      ) : (
        <div className="panel">
          <table>
            <thead>
              <tr>
                <th>{tr('Created')}</th>
                <th className="num">{tr('Pays (NEU)')}</th>
                <th>{tr('Signatures')}</th>
                <th>{tr('Status')}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} className="clickable" aria-selected={p.id === selected} onClick={() => setSelected(p.id)}>
                  <td>{new Date(p.createdAt).toLocaleString()}</td>
                  <td className="num">{neu(p.outputs.filter((o) => !o.change).reduce((a, o) => a + BigInt(o.amount), 0n))}</td>
                  <td>
                    {p.signed} {tr('of')}{' '}{p.m}
                  </td>
                  <td>
                    <span className={`pill ${STATUS[p.status].kind}`}>{STATUS[p.status].label}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {current && <Detail p={current} onChange={(p) => setList((l) => l.map((x) => (x.id === p.id ? p : x)))} />}
    </div>
  );
}
