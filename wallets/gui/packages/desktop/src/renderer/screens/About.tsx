import interLicense from '../licenses/inter-OFL.txt?raw';
import { Wordmark } from '../components/Brand';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

/** About and licences: the product, its author and licence, the wallet core's checksum, the bundled font's licence. */
export function About() {
  const { state } = useApp();
  const info = state.info;
  return (
    <div>
      <div style={{ marginBottom: 22 }}>
        <Wordmark />
      </div>
      <h2>
        {tr('About')}{' '}<span className="hl">{tr('NeuralBlock Wallet')}</span>
      </h2>
      {info && (
        <div className="panel">
          <dl className="kv">
            <dt>{tr('Version')}</dt>
            <dd>{info.version}</dd>
            <dt>{tr('Copyright')}</dt>
            <dd>{info.copyright}</dd>
            <dt>{tr('Licence')}</dt>
            <dd>{info.license}{tr('. Derived from an Apache-2.0 treasury wallet; the attribution is in the NeuralBlock repository\'s NOTICE file.')}</dd>
            <dt>{tr('Wallet core')}</dt>
            <dd>
              {tr('nb_wasm.wasm, interface')}{' '}{info.coreInterface}{tr(', SHA-256')}{' '}<span className="mono">{info.coreSha256}</span> {tr('(checked at every start)')}</dd>
          </dl>
        </div>
      )}
      <div className="panel">
        <h3>{tr('Inter typeface')}</h3>
        <p>{tr('The interface is set in Inter by Rasmus Andersson, bundled with the app under the SIL Open Font License 1.1:')}</p>
        <pre className="license">{interLicense}</pre>
      </div>
    </div>
  );
}
