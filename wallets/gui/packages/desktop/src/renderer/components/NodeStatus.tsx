import type { NodeView } from '../../shared/walletTypes';
import { StatusBadge } from './web';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

/**
 * The node's state in plain words, never a path: "Embedded node: running", "Lane file: downloading 42%",
 * "Your node: connecting".
 */
export function nodeLine(n: NodeView): string {
  const who = n.mode === 'external' ? tr('Your node') : tr('Embedded node');
  if (n.state === 'lanes') {
    const total = n.lanes?.total ?? 0;
    const pct = total ? ` ${Math.floor(((n.lanes?.done ?? 0) / total) * 100)}%` : '';
    return n.lanes?.phase === 'verify' ? tr('Lane file: checking') : n.lanes?.phase === 'decompress' ? tr('Lane file: unpacking') : tr('Lane file: downloading{0}', { 0: pct });
  }
  if (n.state === 'no-binary') return tr('Embedded node: not installed');
  if (n.state === 'failed') return tr('{0}: failed', { 0: who });
  if (n.state === 'stopped' || n.state === 'stopping') return `${who}: ${n.state}`;
  if (n.state === 'starting' || n.state === 'restarting') return `${who}: ${n.state}`;
  if (n.sync) {
    const synced = n.sync.progress >= 1 && !n.sync.syncingModel;
    return synced
      ? tr('{0}: running · block {1} · {2} peer{3}', { 0: who, 1: n.sync.height.toLocaleString(), 2: n.sync.connections, 3: n.sync.connections === 1 ? '' : 's' })
      : tr('{0}: syncing · block {1} of {2}', { 0: who, 1: n.sync.height.toLocaleString(), 2: n.sync.peersHeight.toLocaleString() });
  }
  return n.mode === 'external' ? tr('Your node: connecting') : tr('Embedded node: running');
}

/** The node's state and sync progress as a card of the web wallet's design (content-card, card heading, status badge). */
export function NodeStatus() {
  const { state } = useApp();
  const n = state.node;
  if (!n) return null;
  const pct = (x: number) => `${Math.floor(x * 1000) / 10}%`;
  const progress = n.state === 'lanes' && n.lanes?.total ? n.lanes.done / n.lanes.total : n.sync ? n.sync.progress : undefined;
  return (
    <section className="content-card settings-card node-status">
      <div className="card-heading"><div><p className="eyebrow">{n.mode === 'external' ? 'YOUR NODE' : 'EMBEDDED LEDGER NODE'}</p><h2>{nodeLine(n)}</h2></div><StatusBadge node={n} /></div>
      {progress !== undefined && progress < 1 && (
        <div className="node-progress" aria-label={`progress ${pct(progress)}`}>
          <i style={{ width: pct(progress) }} />
        </div>
      )}
      {n.sync?.syncingModel && <p className="muted">{tr('Below a ledger sync point: the model is not installed yet.')}</p>}
      {n.error && <p className="muted">{n.error}</p>}
    </section>
  );
}
