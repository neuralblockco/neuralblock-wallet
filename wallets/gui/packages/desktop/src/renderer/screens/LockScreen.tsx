// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { useEffect, useState, type FormEvent } from 'react';
import { call } from '../api';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

export function LockScreen() {
  const { state, actions } = useApp();
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!id && state.signers[0]) setId(state.signers[0].id);
  }, [state.signers, id]);

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await call((a) => a.session.unlock({ id, password: pw }));
      setPw('');
      actions.clearAutoLock();
      await actions.reload();
      actions.setRoute(state.treasuryId ? 'ms-overview' : 'ms-home');
    } catch (er) {
      setErr((er as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (state.session.unlocked) {
    return (
      <div className="lock panel">
        <h2>{tr('Signer')}</h2>
        <p>
          {tr('Unlocked:')}{' '}<strong>{state.session.label}</strong> <span className="mono">{state.session.fingerprint}</span>
        </p>
        <p className="muted">{tr('Locks itself at')}{' '}{state.session.lockAt ? new Date(state.session.lockAt).toLocaleTimeString() : ''}{tr(', or when the computer locks or sleeps.')}</p>
        <button type="button" className="btn" onClick={() => void call((a) => a.session.lock())}>
          {tr('Lock now')}</button>
      </div>
    );
  }

  return (
    <form className="lock panel" onSubmit={unlock}>
      <h2>
        {tr('Unlock your')}{' '}<span className="hl">{tr('signer')}</span>
      </h2>
      <p>{tr('The signer\'s key never leaves this device. Unlocking holds it in memory until it locks again.')}</p>
      {state.signers.length === 0 && <Notice kind="info">{tr('No signer on this device yet: create or import one under Signers.')}</Notice>}
      <Field id="signer" label={tr('Signer')}>
        <select id="signer" value={id} onChange={(e) => setId(e.target.value)}>
          {state.signers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label} ({s.fingerprint})
            </option>
          ))}
        </select>
      </Field>
      <Field id="pw" label={tr('Password')}>
        <input id="pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
      </Field>
      {err && <Notice kind="error">{err}</Notice>}
      <button type="submit" className="btn primary" disabled={busy || !id || !pw}>
        {busy ? tr('Unlocking…') : tr('Unlock')}
      </button>
    </form>
  );
}
