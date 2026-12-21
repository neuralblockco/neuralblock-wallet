// The web wallet's Settings drawer (the web wallet: src/App.tsx `SettingsPanel`;
// MIT, neuralblockco), same markup and classes: recovery and backup, wallet access, change password, network, remove.
// The desktop checks the 24 recovery words instead of showing key lines, and locks and unlocks the wallet.
import { useState, type FormEvent } from 'react';
import { call } from '../api';
import { NETWORK_LABEL, PasswordField } from '../components/web';
import { Notice } from '../components/Notice';
import { MIN_PASSWORD } from '../lib/password';
import { useApp, useWallet } from '../state';
import { tr } from '../../shared/i18n';

/** Four distinct word positions (1..24) to ask for. */
export function positions(n = 4): number[] {
  const out = new Set<number>();
  const r = new Uint32Array(n * 4);
  crypto.getRandomValues(r);
  for (const x of r) {
    if (out.size >= n) break;
    out.add((x % 24) + 1);
  }
  return [...out].sort((a, b) => a - b);
}

export function Settings() {
  const { state, actions } = useApp();
  const w = useWallet();
  const [ask, setAsk] = useState<number[]>(() => positions());
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [password, setPassword] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [name, setName] = useState(w?.label ?? '');
  const [confirmDelete, setConfirmDelete] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  if (!w) return null;

  const run = (f: () => Promise<void> | void) => async (event?: FormEvent) => {
    event?.preventDefault();
    setError('');
    setMessage('');
    try {
      await f();
    } catch (e) {
      if (!(e instanceof Error && 'code' in e && (e as { code: string }).code === 'cancelled')) setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="settings-drawer enter">
      <div className="settings-intro"><span>{tr('Wallet settings')}</span><p>{tr('Recovery, password, access, network and this computer\'s encrypted wallet file.')}</p></div>
      <section className="content-card settings-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('RECOVERY')}</p><h2>{tr('Backup and words')}</h2></div><span>{w.hasPhrase ? (w.phraseVerified ? tr('Words checked') : tr('Words not checked')) : tr('Imported key')}</span></div>
        {w.hasPhrase ? (
          <form className="form" onSubmit={run(async () => {
            const ok = await call((a) => a.wallets.verifyPhrase({ id: w.id, words: answers }));
            if (!ok) throw new Error(tr('Some words do not match: check the words you wrote down'));
            setAnswers({});
            setAsk(positions());
            await actions.reload();
            setMessage(tr('The recovery words match. Keep them apart from this computer.'));
          })}>
            <p className="muted">{tr('Type the words you wrote down at these positions. They are never shown again; this only checks them.')}</p>
            <div className="recipient">
              {ask.map((n) => (
                <label className="field amount" key={n}><span>{tr('Word')}{' '}{n}</span>
                  <input autoComplete="off" spellCheck={false} value={answers[n] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [n]: e.target.value }))} /></label>
              ))}
            </div>
            <button className="button primary" disabled={ask.some((n) => !answers[n])}>{tr('Check the words')}</button>
          </form>
        ) : (
          <p className="muted">{tr('This wallet was imported from a key, so it has no recovery words: its encrypted backup is its recovery file.')}</p>
        )}
        <div className="security-actions settings-actions">
          <button type="button" className="button secondary" onClick={() => void run(async () => {
            const path = await call((a) => a.wallets.backup(w.id));
            if (path) setMessage(tr('Encrypted .neuwallet backup saved. It opens only with this wallet\'s password.'));
          })()}>{tr('Save .neuwallet backup')}</button>
        </div>
      </section>
      <section className="content-card settings-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('WALLET ACCESS')}</p><h2>{w.unlocked ? tr('Unlocked') : tr('Locked')}</h2></div><span>{w.unlocked ? tr('Can sign and make addresses') : tr('Balances still show')}</span></div>
        {w.unlocked ? (
          <div className="security-actions settings-actions">
            <button type="button" className="button secondary" onClick={() => void run(async () => { await call((a) => a.wallets.lock(w.id)); await actions.reload(); })()}>{tr('Lock this wallet')}</button>
          </div>
        ) : (
          <form className="form" onSubmit={run(async () => {
            await call((a) => a.wallets.unlock({ id: w.id, password }));
            setPassword('');
            await actions.reload();
          })}>
            <PasswordField value={password} onChange={setPassword} />
            <button className="button primary" disabled={!password}>{tr('Unlock')}</button>
          </form>
        )}
      </section>
      <section className="content-card settings-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('WALLET ACCESS')}</p><h2>{tr('Change password')}</h2></div><span>{tr('At least')}{' '}{MIN_PASSWORD} {tr('characters')}</span></div>
        <form className="form" onSubmit={run(async () => {
          if (next.length < MIN_PASSWORD) throw new Error(tr('The new password has at least {0} characters', { 0: MIN_PASSWORD }));
          if (next !== again) throw new Error(tr('The new passwords differ'));
          await call((a) => a.wallets.changePassword({ id: w.id, oldPassword: current, newPassword: next }));
          setCurrent(''); setNext(''); setAgain('');
          setMessage(tr('Password changed. Older backups still open with the old password: save a new one.'));
        })}>
          <PasswordField label={tr('Current password')} value={current} onChange={setCurrent} />
          <PasswordField label={tr('New password')} value={next} onChange={setNext} isNew />
          <PasswordField label={tr('New password again')} value={again} onChange={setAgain} />
          <button className="button primary">{tr('Change password')}</button>
        </form>
      </section>
      <section className="content-card settings-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('THIS WALLET')}</p><h2>{tr('Name')}</h2></div><span>{tr('On this computer only')}</span></div>
        <form className="form" onSubmit={run(async () => {
          await call((a) => a.wallets.rename({ id: w.id, label: name.trim() }));
          await actions.reload();
          setMessage(tr('Name saved'));
        })}>
          <div className="recipient">
            <label className="field grow"><span>{tr('Name')}</span><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
            <button className="button secondary" disabled={!name.trim()}>{tr('Save name')}</button>
          </div>
        </form>
      </section>
      <section className="content-card settings-card">
        <div className="card-heading"><div><p className="eyebrow">{tr('NETWORK ACCESS')}</p><h2>{tr('Node')}</h2></div><span>{NETWORK_LABEL[w.network]}</span></div>
        <p className="muted">
          {state.options?.nodeMode === 'external'
            ? tr('Chain data comes from your own node at {0}.', { 0: state.options.external.url })
            : tr('Chain data comes from the ledger node this app runs: it follows and checks the chain itself, with no gateway.')}
          {state.options?.proxy ? tr(' Through the SOCKS5 proxy {0}.', { 0: state.options.proxy }) : ''}
        </p>
        <div className="security-actions settings-actions">
          <button type="button" className="button secondary" onClick={() => actions.setRoute('options')}>{tr('Network and node options')}</button>
          <button type="button" className="button secondary" onClick={() => actions.setRoute('node')}>{tr('Node window')}</button>
        </div>
      </section>
      <section className="content-card settings-card danger-zone">
        <div className="card-heading"><div><p className="eyebrow">{tr('THIS COMPUTER')}</p><h2>{tr('Remove this wallet')}</h2></div></div>
        <form className="form" onSubmit={run(async () => {
          if (confirmDelete !== 'DELETE') throw new Error(tr('Type DELETE to confirm'));
          if (await call((a) => a.wallets.remove(w.id))) {
            actions.setRoute('home');
            await actions.reload();
          }
        })}>
          <Notice kind="warn">{tr('Without the recovery words or a .neuwallet backup and its password, removing the wallet loses its funds for ever.')}</Notice>
          <label className="field"><span>{tr('Type DELETE')}</span><input value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} /></label>
          <button className="button danger">{tr('Remove wallet')}</button>
        </form>
      </section>
      {message && <Notice kind="ok">{message}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  );
}
