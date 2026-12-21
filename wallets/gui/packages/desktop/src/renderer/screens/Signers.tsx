import { useState } from 'react';
import { openFilters } from '../../shared/fileKinds';
import { call } from '../api';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { PasswordField } from '../components/web';
import { MIN_PASSWORD } from '../lib/password';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

type Mode = 'list' | 'create' | 'importLine';

/** The web wallet's password field with its strength meter, then the field again. */
function PasswordFields({ pw, setPw, again, setAgain }: { pw: string; setPw: (s: string) => void; again: string; setAgain: (s: string) => void }) {
  return (
    <>
      <PasswordField label={tr('Vault password')} value={pw} onChange={setPw} isNew />
      <PasswordField label={tr('Password again')} value={again} onChange={setAgain} />
    </>
  );
}

export function Signers() {
  const { state, actions } = useApp();
  const [mode, setMode] = useState<Mode>('list');
  const [label, setLabel] = useState('');
  const [line, setLine] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [revealFor, setRevealFor] = useState<string | null>(null);
  const [revealPw, setRevealPw] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const ready = label.trim() && pw.length >= MIN_PASSWORD && pw === again;

  const reset = () => {
    setLabel('');
    setLine('');
    setPw('');
    setAgain('');
    setMode('list');
  };

  const create = async () => {
    const s = await actions.run(() => call((a) => a.signer.create({ label: label.trim(), password: pw })));
    if (s) {
      setMsg(tr('Signer \"{0}\" created and unlocked. Next: back it up (Export vault file, and the key line on paper) and send your public key file to the coordinator.', { 0: s.label }));
      reset();
      await actions.reload();
    }
  };

  const importLine = async () => {
    const s = await actions.run(() => call((a) => a.signer.importKeyLine({ label: label.trim(), keyLine: line.trim(), password: pw })));
    if (s) {
      setMsg(tr('Signer \"{0}\" imported from the key line and unlocked.', { 0: s.label }));
      reset();
      await actions.reload();
    }
  };

  const importFile = async () => {
    const f = await actions.run(() => call((a) => a.files.open({ title: tr('Open a signer vault file (.neuwallet)'), filters: openFilters('wallet') })));
    if (!f) return;
    const s = await actions.run(() => call((a) => a.signer.importVaultFile({ text: f.text })));
    if (s) {
      setMsg(tr('Signer \"{0}\" imported. Unlock it with the password it was saved with.', { 0: s.label }));
      await actions.reload();
    }
  };

  const reveal = async (id: string) => {
    const r = await actions.run(() => call((a) => a.signer.revealKeyLine({ id, password: revealPw })));
    setRevealPw('');
    setRevealFor(null);
    if (r) setSecret(r);
  };

  return (
    <div>
      <h2>
        <span className="hl">{tr('Signers')}</span> {tr('on this device')}</h2>
      <p>
        {tr('A signer is one member\'s ML-DSA-65 key, kept in a vault encrypted with your password (argon2id + AES-256-GCM). Only its public key ever leaves this device. Its backup is the vault file, or the key line')}{' '}
        <code>{tr('mldsa65:…')}</code> {tr('on paper, which')}{' '}<code>{tr('nb-wallet import')}</code> {tr('also reads.')}</p>
      {msg && (
        <Notice kind="ok">
          {msg}{' '}
          <button type="button" className="btn small" onClick={() => setMsg(null)}>
            {tr('Close')}</button>
        </Notice>
      )}
      {secret && (
        <div className="panel">
          <h3>{tr('Key line: write it on paper, then close')}</h3>
          <div className="secret">{secret}</div>
          <p>{tr('Anyone who reads this can sign as you. Do not photograph it, paste it into a message or save it in a file.')}</p>
          <button type="button" className="btn primary" onClick={() => setSecret(null)}>
            {tr('I wrote it down, hide it')}</button>
        </div>
      )}

      {mode === 'list' && (
        <>
          <div className="row" style={{ marginBottom: 16 }}>
            <button type="button" className="btn primary" onClick={() => setMode('create')}>
              {tr('Create a signer')}</button>
            <button type="button" className="btn" onClick={() => setMode('importLine')}>
              {tr('Import an nb-wallet key')}</button>
            <button type="button" className="btn" onClick={() => void importFile()}>
              {tr('Import a vault file')}</button>
          </div>
          <div className="panel">
            {state.signers.length === 0 ? (
              <p>{tr('No signer yet.')}</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{tr('Label')}</th>
                    <th>{tr('Fingerprint')}</th>
                    <th>{tr('Created')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {state.signers.map((s) => (
                    <tr key={s.id}>
                      <td>
                        {s.label} {state.session.signerId === s.id && <span className="pill ok">{tr('unlocked')}</span>}
                      </td>
                      <td className="mono" title={s.publicKeyHash}>
                        {s.fingerprint}
                      </td>
                      <td>{new Date(s.createdAt).toLocaleDateString()}</td>
                      <td>
                        <div className="row">
                          <button type="button" className="btn small primary" onClick={() => void actions.run(() => call((a) => a.signer.exportPublicKey(s.id)))}>
                            {tr('Public key file')}</button>
                          <button type="button" className="btn small" onClick={() => void actions.run(() => call((a) => a.signer.exportVaultFile(s.id)))}>
                            {tr('Export vault file')}</button>
                          <button type="button" className="btn small" onClick={() => setRevealFor(s.id)}>
                            {tr('Show key line')}</button>
                          <button
                            type="button"
                            className="btn small danger"
                            onClick={async () => {
                              if (await actions.run(() => call((a) => a.signer.remove(s.id)))) await actions.reload();
                            }}
                          >
                            {tr('Remove')}</button>
                        </div>
                        {revealFor === s.id && (
                          <div className="row" style={{ marginTop: 8 }}>
                            <input type="password" placeholder={tr('vault password')} value={revealPw} onChange={(e) => setRevealPw(e.target.value)} style={{ maxWidth: 220 }} />
                            <button type="button" className="btn small" disabled={!revealPw} onClick={() => void reveal(s.id)}>
                              {tr('Show')}</button>
                            <button type="button" className="btn small" onClick={() => setRevealFor(null)}>
                              {tr('Cancel')}</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p className="muted">
            {tr('The public key file is exactly what')}{' '}<code>{tr('nb-wallet public-key')}</code> {tr('prints, so CLI and desktop members contribute keys the same way. The fingerprint is the start of what')}{' '}<code>{tr('nb-wallet lock')}</code> {tr('prints for the same key.')}</p>
        </>
      )}

      {mode !== 'list' && (
        <div className="panel">
          <h3>{mode === 'create' ? tr('Create a signer') : tr('Import an nb-wallet key')}</h3>
          <Field id="label" label={tr('Label (for you; e.g. your name and this device)')}>
            <input id="label" type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          {mode === 'importLine' && (
            <Field id="line" label={tr('Key line')} hint={tr('mldsa65:<64 hex digits>, as in the nb-wallet key file. It is encrypted into the vault; this field is cleared.')}>
              <input id="line" type="password" value={line} onChange={(e) => setLine(e.target.value)} />
            </Field>
          )}
          <PasswordFields pw={pw} setPw={setPw} again={again} setAgain={setAgain} />
          {pw && again && pw !== again && <Notice kind="warn">{tr('The two passwords differ.')}</Notice>}
          <div className="row">
            <button type="button" className="btn primary" disabled={!ready || (mode === 'importLine' && !line.trim())} onClick={() => void (mode === 'create' ? create() : importLine())}>
              {mode === 'create' ? tr('Create') : tr('Import')}
            </button>
            <button type="button" className="btn" onClick={reset}>
              {tr('Cancel')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
