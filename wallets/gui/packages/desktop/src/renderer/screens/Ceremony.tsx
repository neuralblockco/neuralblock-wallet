import { useEffect, useState } from 'react';
import { fileName, openFilters, saveFilters } from '../../shared/fileKinds';
import { NETWORK_LIST, type NetworkName, type TreasuryPreview } from '../../shared/ipc';
import { call } from '../api';
import { CopyButton } from '../components/CopyButton';
import { Check, Field } from '../components/Field';
import { NetworkBadge } from '../components/NetworkBadge';
import { Notice } from '../components/Notice';
import { useApp, useTreasury } from '../state';
import { tr } from '../../shared/i18n';

type Tab = 'assemble' | 'join' | 'record';

/** The facts every member compares aloud, over a channel other than the one the file came by. */
export function TreasuryFacts({ p }: { p: TreasuryPreview }) {
  return (
    <div className="panel">
      <div className="row between">
        <h3 style={{ margin: 0 }}>
          {p.name ?? tr('Treasury')} · {p.m} {tr('of')}{' '}{p.n}
        </h3>
        <NetworkBadge network={p.network} />
      </div>
      <p className="label" style={{ marginTop: 14 }}>
        {tr('Address')}</p>
      <div className="address-big">{p.address}</div>
      <dl className="kv" style={{ marginTop: 14 }}>
        <dt>{tr('Lock (read aloud)')}</dt>
        <dd className="readaloud">{p.lockGrouped}</dd>
        <dt>{tr('Descriptor hash')}</dt>
        <dd className="mono">{p.descriptorHash}</dd>
        <dt>{tr('Witness per input')}</dt>
        <dd>
          {p.witnessBytes.toLocaleString()} {tr('bytes: at most')}{' '}{p.maxInputs} {tr('inputs per payment')}</dd>
        {p.myIndex !== undefined && (
          <>
            <dt>{tr('Your key')}</dt>
            <dd>
              <span className="pill ok">{tr('key')}{' '}{p.myIndex + 1} {tr('of')}{' '}{p.n}</span>
            </dd>
          </>
        )}
      </dl>
      <table style={{ marginTop: 14 }}>
        <thead>
          <tr>
            <th>#</th>
            <th>{tr('Member')}</th>
            <th>{tr('Key fingerprint')}</th>
            <th>{tr('Confirmed')}</th>
          </tr>
        </thead>
        <tbody>
          {p.keys.map((k) => (
            <tr key={k.index}>
              <td>{k.index + 1}</td>
              <td>{k.label ?? ''}</td>
              <td className="readaloud">{k.fingerprint}</td>
              <td>{k.confirmed ? <span className="pill ok">{tr('receipt')}</span> : <span className="pill">{tr('no receipt')}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Assemble() {
  const { actions } = useApp();
  const [network, setNetwork] = useState<NetworkName>('mainnet');
  const [name, setName] = useState('');
  const [m, setM] = useState(2);
  const [keys, setKeys] = useState<Array<{ text: string; label: string; file?: string }>>([]);
  const [out, setOut] = useState<{ descriptor: string; preview: TreasuryPreview } | null>(null);

  const addFile = async () => {
    const f = await actions.run(() => call((a) => a.files.open({ title: tr('Open a member\'s public key file'), filters: openFilters('pub') })));
    if (f) setKeys((k) => [...k, { text: f.text, label: f.name.replace(/\.(pub|txt)$/, ''), file: f.name }]);
  };
  const move = (i: number, d: -1 | 1) =>
    setKeys((k) => {
      const j = i + d;
      if (j < 0 || j >= k.length) return k;
      const n = [...k];
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });

  const assemble = async () => {
    const r = await actions.run(() => call((a) => a.ceremony.assemble({ network, name, m, keys: keys.map((k) => ({ text: k.text, label: k.label })) })));
    if (r) setOut(r);
  };

  return (
    <div>
      <p>
        {tr('You coordinate: collect every member\'s public key file (from this app\'s Signers screen, or')}{' '}<code>{tr('nb-wallet public-key')}</code>{tr('), choose their order and the threshold, then send the descriptor file to every member. The order of the keys is part of the address.')}</p>
      <div className="panel">
        <div className="grid2">
          <Field id="net" label={tr('Network (fixed for the life of the treasury)')}>
            <select id="net" value={network} onChange={(e) => setNetwork(e.target.value as NetworkName)}>
              {NETWORK_LIST.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
          <Field id="name" label={tr('Name')}>
            <input id="name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>{tr('Member label')}</th>
              <th>{tr('File')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {keys.map((k, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  <input type="text" value={k.label} onChange={(e) => setKeys((all) => all.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                </td>
                <td className="mono">{k.file ?? 'pasted'}</td>
                <td>
                  <div className="row">
                    <button type="button" className="btn small" onClick={() => move(i, -1)} aria-label={tr('move up')}>
                      ↑
                    </button>
                    <button type="button" className="btn small" onClick={() => move(i, 1)} aria-label={tr('move down')}>
                      ↓
                    </button>
                    <button type="button" className="btn small danger" onClick={() => setKeys((all) => all.filter((_, j) => j !== i))}>
                      {tr('Remove')}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ margin: '14px 0' }}>
          <button type="button" className="btn" onClick={() => void addFile()}>
            {tr('Add a public key file')}</button>
          <span className="muted">{keys.length} {tr('of at most 100 keys')}</span>
        </div>
        <Field id="m" label={tr('Signatures required (m), 1 to {0}', { 0: Math.min(16, Math.max(1, keys.length)) })}>
          <input id="m" type="number" min={1} max={16} value={m} onChange={(e) => setM(Number(e.target.value))} />
        </Field>
        <button type="button" className="btn primary" disabled={keys.length === 0 || m < 1 || m > keys.length || m > 16} onClick={() => void assemble()}>
          {tr('Assemble the descriptor')}</button>
      </div>
      {out && (
        <>
          <TreasuryFacts p={out.preview} />
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void actions.run(() => call((a) => a.files.saveText({ title: tr('Save the treasury descriptor'), defaultName: fileName(name || 'treasury', 'treasury'), text: out.descriptor, filters: saveFilters('treasury') })))}>
              {tr('Save the descriptor (.neutreasury)')}</button>
            <CopyButton text={out.preview.address} label={tr('Copy address')} />
          </div>
          <Notice kind="info">{tr('Send the descriptor file to every member. Each one opens it under Join and checks it, and you all read the address and the lock aloud to each other before anyone confirms.')}</Notice>
        </>
      )}
    </div>
  );
}

function Join() {
  const { state, actions } = useApp();
  const [network, setNetwork] = useState<NetworkName>('mainnet');
  const [text, setText] = useState<string | null>(null);
  const [expected, setExpected] = useState('');
  const [preview, setPreview] = useState<TreasuryPreview | null>(null);
  const [compared, setCompared] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);

  const load = async (f: { text: string }) => {
    const net = /^network (\w+)$/m.exec(f.text)?.[1];
    const n = (NETWORK_LIST as readonly string[]).includes(net ?? '') ? (net as NetworkName) : network;
    setNetwork(n);
    setText(f.text);
    setCompared(false);
    setReceipt(null);
    setPreview((await actions.run(() => call((a) => a.ceremony.preview({ text: f.text, network: n })))) ?? null);
  };

  const open = async () => {
    const f = await actions.run(() => call((a) => a.files.open({ title: tr('Open the treasury descriptor'), filters: openFilters('treasury') })));
    if (f) await load(f);
  };

  // A descriptor the operating system opened with the app (double click on a .neutreasury file).
  useEffect(() => {
    const text = state.incomingDescriptor;
    if (text === null) return;
    actions.clearIncomingDescriptor();
    void load({ text });
  }, [state.incomingDescriptor]); // eslint-disable-line react-hooks/exhaustive-deps

  const confirm = async () => {
    if (!text) return;
    const r = await actions.run(() => call((a) => a.ceremony.confirm({ text, network, ...(expected.trim() ? { expectedAddress: expected.trim() } : {}) })));
    if (r) {
      setReceipt(r.receipt);
      await actions.reload();
      actions.openTreasury(r.treasury.id);
      actions.setRoute('ms-ceremony');
    }
  };

  return (
    <div>
      <p>{tr('You are a member: open the descriptor the coordinator sent. This device computes the address itself; compare it, and the lock, with every other member over a separate channel (a call, in person) before confirming.')}</p>
      {!state.session.unlocked && <Notice kind="warn">{tr('Unlock your signer first, so the wallet can find your key in the treasury and sign your receipt.')}</Notice>}
      <div className="panel">
        <div className="grid2">
          <Field id="jnet" label={tr('Network')} hint={tr('Taken from the file when it names one (descriptors written by nb-wallet do not).')}>
            <select id="jnet" value={network} onChange={(e) => setNetwork(e.target.value as NetworkName)}>
              {NETWORK_LIST.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
          <Field id="exp" label={tr('Address you were told (optional)')}>
            <input id="exp" type="text" value={expected} onChange={(e) => setExpected(e.target.value)} />
          </Field>
        </div>
        <button type="button" className="btn primary" onClick={() => void open()}>
          {tr('Open the descriptor (.neutreasury)')}</button>
      </div>
      {preview && (
        <>
          <TreasuryFacts p={preview} />
          {preview.myIndex === undefined ? (
            <Notice kind="error">{tr('Your unlocked signer is not one of these keys. Do not confirm: ask the coordinator.')}</Notice>
          ) : (
            <div className="panel">
              <Check checked={compared} onChange={setCompared} label={tr('I compared the address and the lock with every other member')} help={tr('Over a separate channel, and they match.')} />
              <div className="row" style={{ marginTop: 12 }}>
                <button type="button" className="btn primary" disabled={!compared || receipt !== null} onClick={() => void confirm()}>
                  {tr('Confirm and sign my receipt')}</button>
              </div>
            </div>
          )}
        </>
      )}
      {receipt && (
        <div className="panel">
          <h3>{tr('Your ceremony receipt')}</h3>
          <p>{tr('Send it to the coordinator (and the other members). It is signed with your key and checked by every device that holds the descriptor.')}</p>
          <button type="button" className="btn primary" onClick={() => void actions.run(() => call((a) => a.files.saveText({ title: tr('Save your ceremony receipt'), defaultName: fileName('neu-receipt', 'receipt'), text: receipt, filters: saveFilters('receipt') })))}>
            {tr('Save the receipt')}</button>
        </div>
      )}
    </div>
  );
}

function Record() {
  const { actions } = useApp();
  const t = useTreasury();
  if (!t) return <p>{tr('No treasury on this device yet.')}</p>;
  const addReceipt = async () => {
    const f = await actions.run(() => call((a) => a.files.open({ title: tr('Open a member\'s ceremony receipt'), filters: openFilters('receipt') })));
    if (!f) return;
    if (await actions.run(() => call((a) => a.ceremony.addReceipt({ treasuryId: t.id, text: f.text })))) await actions.reload();
  };
  return (
    <div>
      <TreasuryFacts p={t} />
      {t.ceremonyComplete ? <Notice kind="ok">{tr('All')}{' '}{t.n} {tr('members confirmed this treasury.')}</Notice> : <Notice kind="warn">{tr('Collect a receipt from every member before funding the treasury.')}</Notice>}
      {t.rejectedReceipts.length > 0 && <Notice kind="error" items={t.rejectedReceipts}>{tr('Receipts that do not check out:')}</Notice>}
      <div className="row">
        <button type="button" className="btn primary" onClick={() => void addReceipt()}>
          {tr('Add a receipt file')}</button>
        <button type="button" className="btn" onClick={() => void actions.run(() => call((a) => a.treasury.exportReceipt(t.id)))}>
          {tr('Save my receipt')}</button>
        <button type="button" className="btn" onClick={() => void actions.run(() => call((a) => a.treasury.exportDescriptor({ id: t.id, cli: false })))}>
          {tr('Save the descriptor')}</button>
        <button type="button" className="btn" onClick={() => void actions.run(() => call((a) => a.treasury.exportDescriptor({ id: t.id, cli: true })))}>
          {tr('Save for nb-wallet (multisig.neutreasury)')}</button>
        <button
          type="button"
          className="btn danger"
          onClick={async () => {
            if (await actions.run(() => call((a) => a.treasury.remove(t.id)))) {
              await actions.reload();
              actions.setRoute('ms-home');
            }
          }}
        >
          {tr('Remove from this device')}</button>
      </div>
    </div>
  );
}

export function Ceremony() {
  const t = useTreasury();
  const { state } = useApp();
  const [tab, setTab] = useState<Tab>(state.incomingDescriptor !== null || !t ? 'join' : 'record');
  useEffect(() => {
    if (state.incomingDescriptor !== null) setTab('join');
  }, [state.incomingDescriptor]);
  return (
    <div>
      <h2>
        {tr('Treasury')}{' '}<span className="hl">{tr('ceremony')}</span>
      </h2>
      <div className="tabs" role="tablist">
        {(
          [
            ['assemble', tr('Coordinate a new treasury')],
            ['join', tr('Join / verify a descriptor')],
            ['record', tr('Receipts and configuration')],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'assemble' && <Assemble />}
      {tab === 'join' && <Join />}
      {tab === 'record' && <Record />}
    </div>
  );
}
