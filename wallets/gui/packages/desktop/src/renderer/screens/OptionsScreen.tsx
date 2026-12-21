import { useEffect, useState } from 'react';
import { NETWORK_LIST, type NetworkName } from '../../shared/ipc';
import { LANGUAGES, type Options } from '../../shared/options';
import type { UpdateView } from '../../shared/walletTypes';
import { call } from '../api';
import { Check, Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

/** Options: network and node, ports and peers, proxy, window and tray, units, language, update check, console. */
export function OptionsScreen() {
  const { state, actions } = useApp();
  const [o, setO] = useState<Options | null>(state.options);
  const [update, setUpdate] = useState<UpdateView | null>(null);
  useEffect(() => {
    setO(state.options);
  }, [state.options]);
  if (!o) return null;
  const set = <K extends keyof Options>(k: K, v: Options[K]) => setO({ ...o, [k]: v });
  const save = async () => {
    const next = await actions.run(() => call((a) => a.options.set(o)));
    if (next) actions.setOptions(next);
  };
  const num = (v: string) => (/^\d+$/.test(v) ? Number(v) : 0);

  return (
    <div>
      <h2>
        <span className="hl">{tr('Options')}</span>
      </h2>
      <div className="panel">
        <h3>{tr('Network and node')}</h3>
        <div className="grid2">
          <Field id="o-net" label={tr('Network (the node runs one network; wallets of other networks wait)')}>
            <select id="o-net" value={o.network} onChange={(e) => set('network', e.target.value as NetworkName)}>
              {NETWORK_LIST.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
          <Field id="o-mode" label={tr('Node')}>
            <select id="o-mode" value={o.nodeMode} onChange={(e) => set('nodeMode', e.target.value as Options['nodeMode'])}>
              <option value="embedded">{tr('Embedded ledger node (about 3.4 GB of memory, the lane file)')}</option>
              <option value="external">{tr('Connect to my own node')}</option>
            </select>
          </Field>
        </div>
        {o.nodeMode === 'embedded' ? (
          <>
            <Field id="o-dir" label={tr('Data folder (empty: the app\'s own folder)')} hint={tr('The chain, the model\'s lanes and the node\'s cookie live here, one folder per network.')}>
              <div className="row nowrap">
                <input id="o-dir" type="text" value={o.dataDir} placeholder={tr('The app\'s own folder')} onChange={(e) => set('dataDir', e.target.value)} />
                <button type="button" className="btn" onClick={() => void actions.run(() => call((a) => a.node.showDataDir()))}>{tr('Show in Finder')}</button>
              </div>
            </Field>
            <div className="grid2">
              <Field id="o-p2p" label={tr('Peer port (0: the network\'s)')}>
                <input id="o-p2p" type="text" inputMode="numeric" value={o.ports.p2p} onChange={(e) => set('ports', { ...o.ports, p2p: num(e.target.value) })} />
              </Field>
              <Field id="o-rpc" label={tr('RPC port, loopback only (0: the network\'s)')}>
                <input id="o-rpc" type="text" inputMode="numeric" value={o.ports.rpc} onChange={(e) => set('ports', { ...o.ports, rpc: num(e.target.value) })} />
              </Field>
              <Field id="o-work" label={tr('Work-service port, loopback only (0: the network\'s)')}>
                <input id="o-work" type="text" inputMode="numeric" value={o.ports.work} onChange={(e) => set('ports', { ...o.ports, work: num(e.target.value) })} />
              </Field>
              <Field id="o-max" label={tr('Peers (0: the node\'s default)')}>
                <input id="o-max" type="text" inputMode="numeric" value={o.maxPeers} onChange={(e) => set('maxPeers', num(e.target.value))} />
              </Field>
            </div>
            <Check checked={o.listenAll} onChange={(v) => set('listenAll', v)} label={tr('Accept incoming peer connections')} help={tr('Opens the peer port on every interface.')} />
            <Field id="o-add" label={tr('Nodes to connect to (host:port, one per line)')}>
              <textarea id="o-add" rows={3} value={o.addNodes.join('\n')} onChange={(e) => set('addNodes', e.target.value.split(/\s+/).filter(Boolean))} />
            </Field>
            <Field id="o-tok" label={tr('Lane file token (internal testing only, while the dataset is private)')}>
              <input id="o-tok" type="password" value={o.lanesToken} onChange={(e) => set('lanesToken', e.target.value)} />
            </Field>
          </>
        ) : (
          <div className="grid2">
            <Field id="o-url" label={tr('Node RPC URL (http only to this computer)')}>
              <input id="o-url" type="text" value={o.external.url} onChange={(e) => set('external', { ...o.external, url: e.target.value })} />
            </Field>
            <Field id="o-cookie" label={tr('Cookie file (the node\'s <datadir>/.cookie, with --rpc-cookie)')}>
              <input id="o-cookie" type="text" value={o.external.cookieFile} onChange={(e) => set('external', { ...o.external, cookieFile: e.target.value })} />
            </Field>
          </div>
        )}
        <Field id="o-proxy" label={tr('SOCKS5 proxy (socks5://host:port): the node\'s outbound peers (names resolved by the proxy) and the app\'s own downloads (lane file, update check)')}>
          <input id="o-proxy" type="text" value={o.proxy} onChange={(e) => set('proxy', e.target.value)} />
        </Field>
        <p className="muted">{tr('Empty: direct connections. Incoming connections, if allowed, do not go through the proxy.')}</p>
      </div>

      <div className="panel">
        <h3>{tr('Window and display')}</h3>
        <div className="check-list">
          <Check
            checked={o.startOnLogin}
            disabled={state.info?.platform === 'linux'}
            onChange={(v) => set('startOnLogin', v)}
            label={tr('Start when I log in')}
            help={state.info?.platform === 'linux' ? tr('On Linux, add NeuralBlock Wallet to your desktop\'s startup applications.') : tr('With close to the tray on, it starts in the tray.')}
          />
          <Check checked={o.closeToTray} onChange={(v) => set('closeToTray', v)} label={tr('Close to the tray')} help={tr('The node keeps running when the window closes.')} />
          <Check checked={o.notifications} onChange={(v) => set('notifications', v)} label={tr('Notify me of incoming payments')} />
        </div>
        <div className="grid2" style={{ marginTop: 12 }}>
          <Field id="o-unit" label={tr('Amounts in')}>
            <select id="o-unit" value={o.unit} onChange={(e) => set('unit', e.target.value as Options['unit'])}>
              <option value="NEU">{tr('NEU')}</option>
              <option value="mNEU">{tr('mNEU (1/1,000 NEU)')}</option>
              <option value="base">{tr('base units (1/100,000,000 NEU)')}</option>
            </select>
          </Field>
          <Field id="o-lang" label={tr('Language')}>
            <select id="o-lang" value={o.language} onChange={(e) => set('language', e.target.value)}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </div>

      <div className="panel">
        <h3>{tr('Advanced')}</h3>
        <div className="check-list">
          <Check checked={o.consoleRestricted} onChange={(v) => set('consoleRestricted', v)} label={tr('RPC console: restrict to methods that change nothingmethods')} help={tr('Also those that send transactions, blocks or shares.')} />
          <Check checked={o.updateCheck} onChange={(v) => set('updateCheck', v)} label={tr('Check for updates')} help={tr('Reads a signed release manifest; nothing is downloaded or installed.')} />
        </div>
        {o.updateCheck && (
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className="btn small" onClick={() => void actions.run(async () => setUpdate(await call((a) => a.app.checkUpdate())))}>
              {tr('Check now')}</button>
            {update && <span>{update.checked ? (update.newer ? tr('Version {0} is available.', { 0: update.latest }) : tr('{0} is the latest.', { 0: update.current })) : tr('Not checked: {0}', { 0: update.reason })}</span>}
          </div>
        )}
      </div>

      <div className="row">
        <button type="button" className="btn primary" onClick={() => void save()}>
          {tr('Save')}</button>
        <button type="button" className="btn" onClick={() => setO(state.options)}>
          {tr('Undo changes')}</button>
      </div>
      <Notice kind="info">{tr('Changing the network, the node, its folder or ports restarts the node.')}</Notice>
    </div>
  );
}
