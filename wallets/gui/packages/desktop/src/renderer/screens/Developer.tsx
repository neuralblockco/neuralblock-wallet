// The web wallet's Developer drawer (the web wallet: src/App.tsx `DeveloperPanel`; MIT, neuralblockco), same markup; the rows describe this app's node instead of the gateway.
import type { NetworkName } from '../../shared/ipc';
import { call } from '../api';
import { NETWORK_LABEL, NETWORK_PREFIX } from '../components/web';
import { nodeLine } from '../components/NodeStatus';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

/** The networks' default ports (main/node/manager.ts DEFAULT_PORTS). */
const PORTS: Record<NetworkName, { p2p: number; rpc: number; work: number }> = {
  mainnet: { p2p: 7350, work: 7351, rpc: 7352 },
  testnet: { p2p: 17350, work: 17351, rpc: 17352 },
  regtest: { p2p: 27350, work: 27351, rpc: 27352 },
};

export function Developer({ network }: { network: NetworkName }) {
  const { state, actions } = useApp();
  const n = state.node;
  const o = state.options;
  const ports = PORTS[network];
  const p = (v: number | undefined, d: number) => (v && v > 0 ? v : d);
  const rows: Array<[string, string]> = [
    [tr('Network'), NETWORK_LABEL[network]],
    [tr('Address prefix'), tr('{0}1q… (single key) · {1}1p… (multisig)', { 0: NETWORK_PREFIX[network], 1: NETWORK_PREFIX[network] })],
    [tr('Chain id'), n?.sync?.chainid || 'not connected'],
    [tr('Node'), n ? nodeLine(n) : '…'],
    ...(o?.nodeMode === 'external' ? [[tr('Node RPC'), o.external.url] as [string, string]] : []),
    [tr('Indexed tip'), n?.sync ? n.sync.height.toLocaleString() : '—'],
    [tr('Node ports'), tr('P2P {0} · work {1} · RPC {2} (loopback)', { 0: p(o?.ports?.p2p, ports.p2p), 1: p(o?.ports?.work, ports.work), 2: p(o?.ports?.rpc, ports.rpc) })],
    [tr('Proxy'), n?.proxy || o?.proxy || 'none'],
    [tr('Node program'), n?.binary || '—'],
    [tr('Data folder'), n?.dataDirName ? tr('{0} (per network)', { 0: n.dataDirName }) : '—'],
    [tr('Wallet core'), `nb_wasm.wasm · ML-DSA-65 (FIPS 204)${state.info ? ` · SHA-256 ${state.info.coreSha256.slice(0, 16)}…` : ''}`],
    [tr('Version'), state.info ? `v${state.info.version}` : '—'],
  ];
  return (
    <section className="content-card developer-panel enter">
      <div className="card-heading"><div><p className="eyebrow">{tr('DEVELOPER')}</p><h2>{tr('Network and node')}</h2></div><span>{tr('nb-node JSON-RPC (cookie)')}</span></div>
      <dl className="developer-list">
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><code>{v}</code></dd></div>)}
      </dl>
      <div className="security-actions">
        <button className="button secondary" onClick={() => void actions.run(() => call((a) => a.node.showDataDir()))}>{tr('Show data folder in Finder')}</button>
        <button className="button secondary" onClick={() => actions.setRoute('console')}>{tr('RPC console →')}</button>
        <button className="button secondary" onClick={() => actions.setRoute('node')}>{tr('Node window →')}</button>
        <button className="button secondary" onClick={() => actions.setRoute('about')}>{tr('About and licences →')}</button>
      </div>
    </section>
  );
}
