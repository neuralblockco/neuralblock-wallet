import { useEffect, useState } from 'react';
import { call } from '../api';
import { CopyButton } from '../components/CopyButton';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useApp, useWallet } from '../state';
import { tr } from '../../shared/i18n';

/** Address book: people and services this wallet pays, with labels. */
export function AddressBook() {
  const { actions } = useApp();
  const w = useWallet();
  const [list, setList] = useState<Array<{ address: string; label: string }>>([]);
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [q, setQ] = useState('');

  const load = async () => {
    if (w) setList(await call((a) => a.wallets.addressBook(w.id)).catch(() => []));
  };
  useEffect(() => {
    void load();
  }, [w?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!w) return <Notice kind="info">{tr('Open a wallet first (Wallets).')}</Notice>;
  const shown = list.filter((e) => !q || e.label.toLowerCase().includes(q.toLowerCase()) || e.address.includes(q.toLowerCase()));
  return (
    <div>
      <h2>
        <span className="hl">{tr('Address book')}</span>
      </h2>
      <div className="panel">
        <div className="grid2">
          <Field id="ab-a" label={tr('Address')}>
            <input id="ab-a" type="text" value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
          <Field id="ab-l" label={tr('Label')}>
            <input id="ab-l" type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
        </div>
        <button
          type="button"
          className="btn primary"
          disabled={!address.trim() || !label.trim()}
          onClick={async () => {
            // saveContact answers nothing: run() returns true only when it did not fail.
            if (await actions.run(async () => (await call((a) => a.wallets.saveContact({ id: w.id, address: address.trim(), label: label.trim() })), true))) {
              setAddress('');
              setLabel('');
              await load();
            }
          }}
        >
          {tr('Save')}</button>
      </div>
      <div className="panel">
        <input type="text" placeholder={tr('search')} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 260, marginBottom: 10 }} />
        <table>
          <tbody>
            {shown.map((e) => (
              <tr key={e.address}>
                <td>{e.label}</td>
                <td className="mono">{e.address}</td>
                <td>
                  <div className="row">
                    <CopyButton text={e.address} />
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => actions.startPayment(`neu:${e.address}?label=${encodeURIComponent(e.label)}`)}
                    >
                      {tr('Pay')}</button>
                    <button type="button" className="btn small danger" onClick={async () => (await actions.run(() => call((a) => a.wallets.removeContact({ id: w.id, address: e.address }))), load())}>
                      {tr('Remove')}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
