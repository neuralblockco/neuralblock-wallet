// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { Wordmark } from '../components/Brand';
import { NetworkBadge } from '../components/NetworkBadge';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

export function MultisigHome() {
  const { state, actions } = useApp();
  const steps: Array<{ done: boolean; title: string; body: string; go: () => void; action: string }> = [
    {
      done: state.signers.length > 0,
      title: '1. Create your signer',
      body: tr('Each member keeps one post-quantum key (ML-DSA-65) in an encrypted vault on their own device. A key from nb-wallet can be imported.'),
      go: () => actions.setRoute('ms-signers'),
      action: tr('Signers'),
    },
    {
      done: state.treasuries.length > 0,
      title: '2. Create or join a treasury',
      body: tr('Members exchange public key files; the coordinator assembles the descriptor; every member checks the address on their own device and confirms.'),
      go: () => actions.setRoute('ms-ceremony'),
      action: tr('Ceremony'),
    },
    {
      done: false,
      title: '3. Pay with m of n signatures',
      body: tr('A payment is a pending-payment file (.neupay). Each signer signs on their own machine (here or with nb-wallet); at m signatures anyone broadcasts it.'),
      go: () => actions.setRoute(state.treasuryId ? 'ms-pay' : 'ms-ceremony'),
      action: tr('New payment'),
    },
  ];
  return (
    <div>
      <div style={{ marginBottom: 22 }}>
        <Wordmark />
      </div>
      <h2>
        <span className="hl">{tr('Multisig')}</span> {tr('treasuries')}</h2>
      <p>{tr('m-of-n multisig for NEU with post-quantum keys. Keys stay on each member\'s device; members coordinate by exchanging files.')}</p>
      <div className="stats">
        {steps.map((s) => (
          <div className="stat" key={s.title}>
            <div className="row between">
              <strong>{s.title}</strong>
              {s.done && <span className="pill ok">{tr('done')}</span>}
            </div>
            <p>{s.body}</p>
            <button type="button" className={`btn small${s.done ? '' : ' primary'}`} onClick={s.go}>
              {s.action}
            </button>
          </div>
        ))}
      </div>
      {state.treasuries.length > 0 && (
        <div className="panel">
          <h3>{tr('Treasuries on this device')}</h3>
          <table>
            <thead>
              <tr>
                <th>{tr('Name')}</th>
                <th>{tr('Policy')}</th>
                <th>{tr('Network')}</th>
                <th>{tr('Ceremony')}</th>
              </tr>
            </thead>
            <tbody>
              {state.treasuries.map((t) => (
                <tr key={t.id} className="clickable" onClick={() => actions.openTreasury(t.id)}>
                  <td>{t.name ?? t.id}</td>
                  <td>
                    {t.m} {tr('of')}{' '}{t.n}
                  </td>
                  <td>
                    <NetworkBadge network={t.network} />
                  </td>
                  <td>{t.ceremonyComplete ? <span className="pill ok">{tr('all confirmed')}</span> : <span className="pill warn">{t.keys.filter((k) => k.confirmed).length} {tr('of')}{' '}{t.n} {tr('confirmed')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
