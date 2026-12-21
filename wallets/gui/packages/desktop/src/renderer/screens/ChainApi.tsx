import { useEffect, useState } from 'react';
import { NETWORK_LIST, type NetworkName, type OriginProbe, type Settings as SettingsShape } from '../../shared/ipc';
import { call } from '../api';
import { Field } from '../components/Field';
import { NetworkBadge } from '../components/NetworkBadge';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

/** The NEU chain API URLs per network, in failover order, and a probe of each. */
export function ChainApi() {
  const { actions } = useApp();
  const [settings, setSettings] = useState<SettingsShape | null>(null);
  const [drafts, setDrafts] = useState<Record<NetworkName, string>>({ mainnet: '', testnet: '', regtest: '' });
  const [probes, setProbes] = useState<Partial<Record<NetworkName, OriginProbe[]>>>({});

  useEffect(() => {
    void actions.run(async () => {
      const s = await call((a) => a.app.getSettings());
      setSettings(s);
      setDrafts({ mainnet: s.apiUrls.mainnet.join('\n'), testnet: s.apiUrls.testnet.join('\n'), regtest: s.apiUrls.regtest.join('\n') });
    });
  }, [actions]);

  const save = async (n: NetworkName) => {
    const urls = drafts[n].split(/\s+/).map((s) => s.trim()).filter(Boolean);
    const s = await actions.run(() => call((a) => a.app.setApiUrls(n, urls)));
    if (s) setSettings(s);
  };
  const probe = async (n: NetworkName) => {
    const p = await actions.run(() => call((a) => a.app.probe(n)));
    if (p) setProbes((x) => ({ ...x, [n]: p }));
  };

  return (
    <div>
      <h2>
        <span className="hl">{tr('Chain API')}</span>
      </h2>
      <p>
        {tr('The wallet reads balances and broadcasts through the NEU chain API (Esplora-style, under')}{' '}<code>{tr('/api')}</code>{tr('). Give one or more URLs per network, in failover order. An origin that reports another network is never used, and each treasury pins the chain id it first saw: a different one later stops the wallet before anything is signed.')}</p>
      {settings &&
        NETWORK_LIST.map((n) => (
          <div className="panel" key={n}>
            <div className="row between">
              <NetworkBadge network={n} />
              <div className="row">
                <button type="button" className="btn small" onClick={() => void probe(n)}>
                  {tr('Test')}</button>
                <button type="button" className="btn small primary" onClick={() => void save(n)}>
                  {tr('Save')}</button>
              </div>
            </div>
            <Field id={`urls-${n}`} label={tr('URLs, one per line')} hint={n === 'mainnet' ? 'https:// only (plain http only to this computer).' : undefined}>
              <textarea id={`urls-${n}`} value={drafts[n]} onChange={(e) => setDrafts((d) => ({ ...d, [n]: e.target.value }))} />
            </Field>
            {probes[n] && (
              <table>
                <tbody>
                  {probes[n]!.map((o) => (
                    <tr key={o.origin}>
                      <td>{o.origin}</td>
                      <td>{o.down ? <span className="pill bad">{o.reason}</span> : <span className="pill ok">{tr('tip')}{' '}{o.tip ?? '?'}</span>}</td>
                      <td className="mono">{o.chainid ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
    </div>
  );
}
