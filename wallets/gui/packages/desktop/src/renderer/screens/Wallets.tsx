// The web wallet's Manage wallets drawer and its create / import dialog (the web wallet: src/App.tsx `WalletsPanel` and
// `Modal`; MIT, neuralblockco), same markup and classes. The desktop's wallet
// has 24 recovery words: creating shows them once and checks four of them; importing takes words, a .neuwallet
// backup or an nb-wallet key line.
import { useState, type FormEvent } from 'react';
import type { NetworkName } from '../../shared/ipc';
import { openFilters } from '../../shared/fileKinds';
import { call } from '../api';
import { LOGO, NETWORK_LABEL, PasswordField } from '../components/web';
import { Notice } from '../components/Notice';
import { MIN_PASSWORD } from '../lib/password';
import { useApp } from '../state';
import { positions } from './Settings';
import { tr } from '../../shared/i18n';

export function Wallets({ network, onCreate, onImport }: { network: NetworkName; onCreate: () => void; onImport: () => void }) {
  const { state, actions } = useApp();
  const here = state.wallets.filter((w) => w.network === network);
  const others = state.wallets.length - here.length;
  return (
    <section className="content-card wallets-panel enter">
      <div className="card-heading"><div><p className="eyebrow">{tr('LOCAL ENCRYPTED WALLETS')}</p><h2>{tr('Your wallets')}</h2></div><span>{here.length} {tr('on this computer')}</span></div>
      <div className="wallet-list">
        {here.map((item) => (
          <button className={item.id === state.walletId ? 'active' : ''} key={item.id} onClick={() => actions.openWallet(item.id)}>
            <span className="wallet-avatar"><img src={LOGO} alt="" /></span>
            <span><strong>{item.label}</strong><small>{item.id.slice(0, 8)} · {item.unlocked ? 'unlocked' : 'locked'} · {item.hasPhrase ? (item.phraseVerified ? 'words checked' : 'words not checked') : 'imported key'} · {new Date(item.createdAt).toLocaleDateString()}</small></span>
            {item.id === state.walletId ? <b>{tr('Current')}</b> : <b>{tr('Switch →')}</b>}
          </button>
        ))}
      </div>
      <div className="wallet-add-actions"><button className="button primary" onClick={onCreate}>{tr('Create another wallet')}</button><button className="button secondary" onClick={onImport}>{tr('Import wallet')}</button></div>
      <p className="receive-footnote">
        {tr('Each wallet is encrypted independently on this computer, per network. Switching never sends a password or private key anywhere.')}{others > 0 && tr(' {0} wallet{1} of other networks wait until you switch network.', { 0: others, 1: others === 1 ? '' : 's' })}
      </p>
    </section>
  );
}

type Step = 'form' | 'phrase' | 'verify';

export function WalletModal({ dialog, network, onClose }: { dialog: 'create' | 'import'; network: NetworkName; onClose: () => void }) {
  const { actions } = useApp();
  const [mode, setMode] = useState<'words' | 'backup' | 'keys'>('words');
  const [step, setStep] = useState<Step>('form');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [phrase, setPhrase] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [birth, setBirth] = useState('0');
  const [keyLine, setKeyLine] = useState('');
  const [created, setCreated] = useState<{ id: string; phrase: string } | null>(null);
  const [ask, setAsk] = useState<number[]>([]);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<{ text: string; name: string; format: string; network: NetworkName | null; needsPassword: boolean; needsNewPassword: boolean } | null>(null);
  const [filePassword, setFilePassword] = useState('');
  const label = NETWORK_LABEL[network];

  async function done(id: string, toast: string) {
    await actions.reload();
    actions.openWallet(id);
    actions.setRoute('home');
    actions.notify(toast);
    onClose();
  }

  async function guard(f: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await f();
    } catch (e) {
      if (!(e instanceof Error && 'code' in e && (e as { code: string }).code === 'cancelled')) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function checkNew() {
    if (!name.trim()) throw new Error(tr('Give the wallet a name'));
    if (password.length < MIN_PASSWORD) throw new Error(tr('The password has at least {0} characters', { 0: MIN_PASSWORD }));
    if (password !== confirm) throw new Error(tr('The passwords differ'));
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void guard(async () => {
      if (dialog === 'create') {
        if (step === 'form') {
          checkNew();
          const r = await call((a) => a.wallets.createWithPhrase({ label: name.trim(), password, network }));
          setPassword('');
          setConfirm('');
          setCreated({ id: r.id, phrase: r.phrase });
          setStep('phrase');
          await actions.reload();
          actions.openWallet(r.id);
        } else if (step === 'phrase') {
          setAsk(positions());
          setAnswers({});
          setStep('verify');
        } else if (created) {
          const ok = await call((a) => a.wallets.verifyPhrase({ id: created.id, words: answers }));
          if (!ok) throw new Error(tr('Some words do not match: check the words you wrote down'));
          setCreated(null);
          await done(created.id, tr('{0} is ready', { 0: name.trim() }));
        }
        return;
      }
      if (mode === 'backup') {
        if (!picked) {
          const f = await call((a) => a.files.open({ title: tr('Open a wallet file (.neuwallet, an nb-wallet file, a web wallet backup)'), filters: openFilters('wallet') }));
          if (!f) return;
          const info = await call((a) => a.wallets.detect({ text: f.text }));
          if (info.network && info.network !== network) throw new Error(tr('This is a {0} wallet: switch the network first', { 0: info.network }));
          if (!info.needsPassword && !info.needsNewPassword) {
            const id = await call((a) => a.wallets.importBackup({ text: f.text }));
            await done(id, tr('Wallet imported: unlock it with its password'));
            return;
          }
          setPicked({ text: f.text, name: f.name, ...info });
          return;
        }
        if (picked.needsNewPassword) checkNew();
        const id = await call((a) => a.wallets.importBackup({
          text: picked.text,
          network,
          ...(picked.needsPassword ? { password: filePassword } : {}),
          ...(picked.needsNewPassword ? { newPassword: password } : {}),
          ...(name.trim() ? { label: name.trim() } : {}),
        }));
        setPicked(null);
        setFilePassword('');
        await done(id, tr('Wallet imported and saved as .neuwallet'));
        return;
      }
      checkNew();
      const id = mode === 'words'
        ? await call((a) => a.wallets.restore({ label: name.trim(), password, network, phrase: phrase.trim().toLowerCase().split(/\s+/).join(' '), passphrase, birthHeight: Number(birth) || 0 }))
        : await call((a) => a.wallets.importKeyLine({ label: name.trim(), password, network, keyLine: keyLine.trim() }));
      setPhrase('');
      setKeyLine('');
      await done(id, tr('{0} is ready', { 0: name.trim() }));
    });
  };

  const newPassword = (dialog === 'create' && step === 'form') || (dialog === 'import' && mode !== 'backup');
  const close = () => {
    if (created) {
      // Closing before the check keeps the wallet; the backup alert asks for the check later.
      void done(created.id, tr('Check the recovery words in Settings'));
      return;
    }
    onClose();
  };
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button className="modal-close" aria-label={tr('Close')} onClick={close}>×</button>
        <p className="eyebrow">{label.toUpperCase()} {tr('WALLET')}</p>
        <h2 id="modal-title">{dialog === 'create' ? (step === 'form' ? tr('Create wallet') : step === 'phrase' ? tr('Your 24 words') : tr('Check the words')) : tr('Import wallet')}</h2>
        <p className="modal-lead">
          {dialog === 'create'
            ? step === 'form'
              ? tr('ML-DSA-65 keys are made on this computer from 24 recovery words and encrypted with your password. The words are shown once, next.')
              : step === 'phrase'
                ? tr('Write them on paper, in order, and keep it safe. Anyone who has them can spend; without them or a backup, a lost computer means lost NEU.')
                : tr('Type the words you wrote down at these positions.')
            : tr('Restore from 24 recovery words, open a .neuwallet backup, or import an nb-wallet key line. Nothing is uploaded.')}
        </p>
        {dialog === 'import' && (
          <div className="segmented three">
            <button type="button" className={mode === 'words' ? 'active' : ''} onClick={() => setMode('words')}>{tr('Recovery words')}</button>
            <button type="button" className={mode === 'backup' ? 'active' : ''} onClick={() => setMode('backup')}>{tr('Backup file')}</button>
            <button type="button" className={mode === 'keys' ? 'active' : ''} onClick={() => setMode('keys')}>{tr('Key line')}</button>
          </div>
        )}
        <form onSubmit={submit}>
          {dialog === 'create' && step === 'phrase' && created && (
            <>
              <ol className="phrase">
                {created.phrase.split(' ').map((word, i) => <li key={i}><span className="muted">{i + 1}.</span> {word}</li>)}
              </ol>
              <p className="password-container-warning">{tr('They are shown this once. Do not photograph them, type them into anything, or store them in a file.')}</p>
            </>
          )}
          {dialog === 'create' && step === 'verify' && (
            <div className="recipient">
              {ask.map((n) => (
                <label className="field amount" key={n}><span>{tr('Word')}{' '}{n}</span>
                  <input autoComplete="off" spellCheck={false} value={answers[n] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [n]: e.target.value }))} /></label>
              ))}
            </div>
          )}
          {dialog === 'import' && mode === 'backup' && !picked && (
            <button className="file-drop" type="submit" disabled={busy}>
              <span>↑</span>
              <strong>{tr('Choose a wallet file')}</strong>
              <small>{tr('A .neuwallet file of any NeuralBlock program, an nb-wallet key file, a web wallet backup or a signer vault')}</small>
            </button>
          )}
          {dialog === 'import' && mode === 'backup' && picked && (
            <>
              <div className="file-drop is-picked"><span>✓</span><strong>{picked.name}</strong><small>{picked.needsNewPassword ? tr('Key lines: choose a password to encrypt them as a .neuwallet file') : picked.format === 'neuwallet-v1' ? tr('A .neuwallet file: enter its password to open it') : tr('An older format: it is converted to a .neuwallet file with the same keys')}</small></div>
              {picked.needsPassword && <PasswordField label={tr('The file\'s password')} value={filePassword} onChange={setFilePassword} autoFocus />}
              {picked.needsNewPassword && (
                <>
                  <label className="field"><span>{tr('Name (on this computer only)')}</span><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={tr('Imported keys')} /></label>
                  <PasswordField label={tr('Wallet password')} value={password} onChange={setPassword} isNew />
                  <PasswordField label={tr('Password again')} value={confirm} onChange={setConfirm} />
                </>
              )}
            </>
          )}
          {dialog === 'import' && mode === 'words' && (
            <>
              <label className="field"><span>{tr('The 24 words, in order')}</span>
                <textarea rows={4} spellCheck={false} autoComplete="off" value={phrase} onChange={(e) => setPhrase(e.target.value)} /></label>
              <div className="recipient">
                <label className="field grow"><span>{tr('Passphrase (only if one was set)')}</span><input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></label>
                <label className="field amount"><span>{tr('Scan from block')}</span><input inputMode="numeric" value={birth} onChange={(e) => setBirth(e.target.value.replace(/\D/g, ''))} /></label>
              </div>
            </>
          )}
          {dialog === 'import' && mode === 'keys' && (
            <label className="field"><span>{tr('Key line (mldsa65:<seed>, from the nb-wallet key file)')}</span>
              <textarea rows={3} spellCheck={false} autoComplete="off" value={keyLine} onChange={(e) => setKeyLine(e.target.value)} /></label>
          )}
          {newPassword && (
            <>
              <label className="field"><span>{tr('Name (on this computer only)')}</span>
                <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={tr('Personal')} /></label>
              <PasswordField label={tr('Wallet password')} value={password} onChange={setPassword} isNew />
              <PasswordField label={tr('Password again')} value={confirm} onChange={setConfirm} />
              <p className="password-container-warning">{tr('This password opens the wallet on this computer and its .neuwallet backups. Keep it separate from the backup file.')}</p>
            </>
          )}
          {error && <Notice kind="error">{error}</Notice>}
          {!(dialog === 'import' && mode === 'backup' && !picked) && (
            <button className="button primary wide modal-submit" disabled={busy || (step === 'verify' && ask.some((n) => !answers[n]))}>
              {busy ? tr('Encrypting…') : dialog === 'create' ? (step === 'form' ? tr('Create wallet with password') : step === 'phrase' ? tr('I wrote them down') : tr('Check and finish')) : tr('Import wallet')}
            </button>
          )}
        </form>
        <p className="modal-foot">{tr('Wallet files, words and passwords stay on this computer. Nothing entered here is sent anywhere.')}</p>
      </section>
    </div>
  );
}
