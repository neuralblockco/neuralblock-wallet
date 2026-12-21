import { useEffect, useState } from 'react';
import { call } from '../api';
import { Notice } from '../components/Notice';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

interface Turn {
  question: string;
  answer?: string;
  meta?: string;
  error?: string;
}

/** The chain's model: what it is (getmodel, getmodelstats) and an "Ask the model" chat (askmodel). */
export function Model() {
  const { state } = useApp();
  const [model, setModel] = useState<Record<string, unknown> | null>(null);
  const [stats, setStats] = useState<Record<string, unknown> | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void call((a) => a.node.model()).then(setModel, () => setModel(null));
    void call((a) => a.node.modelStats()).then(setStats, () => setStats(null));
  }, [state.node?.sync?.height]);

  const ask = async () => {
    const question = q.trim();
    if (!question) return;
    setQ('');
    setBusy(true);
    setTurns((t) => [...t, { question }]);
    try {
      const r = await call((a) => a.node.ask({ question }));
      const meta = `height ${String(r['height'])}, lane ${String(r['lane'])}, size ${String(r['size'])}, level ${String(r['level'])} · ${String(r['tokens'])} tokens in ${(Number(r['ms']) / 1000).toFixed(1)} s`;
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, answer: String(r['answer'] ?? ''), meta } : x)));
    } catch (e) {
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, error: e instanceof Error ? e.message : String(e) } : x)));
    } finally {
      setBusy(false);
    }
  };

  const s = (o: Record<string, unknown> | null, k: string) => (o && o[k] !== undefined ? String(o[k]) : '…');
  return (
    <div>
      <h2>
        {tr('The chain\'s')}{' '}<span className="hl">{tr('model')}</span>
      </h2>
      <div className="stats">
        <div className="stat">
          <div className="k">{tr('Size')}</div>
          <div className="v">{s(stats, 'size')}</div>
        </div>
        <div className="stat">
          <div className="k">{tr('Level')}</div>
          <div className="v">{s(stats, 'level')}</div>
        </div>
        <div className="stat">
          <div className="k">{tr('Tokens trained')}</div>
          <div className="v">{stats ? Number(stats['tokens_trained'] ?? 0).toLocaleString() : '…'}</div>
        </div>
        <div className="stat">
          <div className="k">{tr('Lanes · generation')}</div>
          <div className="v">
            {s(model, 'lanes')} · {s(model, 'generation')}
          </div>
        </div>
      </div>
      {model?.['syncing'] === true && <Notice kind="info">{tr('The node is below a ledger sync point: the model\'s weights are not installed yet, so it cannot answer.')}</Notice>}
      <div className="panel">
        <h3>{tr('Ask the model')}</h3>
        <p className="muted">{tr('The model is trained from scratch by mining and is still small: expect little sense early on. Answers are computed by your own node and can take minutes.')}</p>
        <div className="chat">
          {turns.map((t, i) => (
            <div key={i}>
              <p>
                <strong>{tr('You:')}</strong> {t.question}
              </p>
              {t.answer !== undefined && (
                <p>
                  <strong>{tr('Model:')}</strong> {t.answer}
                  <br />
                  <span className="muted">{t.meta}</span>
                </p>
              )}
              {t.error && <Notice kind="error">{t.error}</Notice>}
              {t.answer === undefined && !t.error && <p className="muted">{tr('thinking…')}</p>}
            </div>
          ))}
        </div>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !busy && void ask()} placeholder={tr('Ask a question')} />
          <button type="button" className="btn primary" disabled={busy || !q.trim()} onClick={() => void ask()}>
            {tr('Ask')}</button>
        </div>
      </div>
    </div>
  );
}
