import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ActivitySample, BannedRow, PeerRow, TrafficView } from '../../shared/walletTypes';
import { call } from '../api';
import { NodeStatus } from '../components/NodeStatus';
import { Notice } from '../components/Notice';
import { hidePaths } from '../../shared/paths';
import { useApp } from '../state';
import { tr } from '../../shared/i18n';

type Tab = 'info' | 'peers' | 'banned' | 'traffic' | 'console' | 'activity' | 'log';

function Info() {
  const { state } = useApp();
  const [d, setD] = useState<{ info: Record<string, unknown>; mempool: number; model: Record<string, unknown> | null } | null>(null);
  useEffect(() => {
    const load = () => void call((a) => a.node.info()).then(setD, () => setD(null));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  if (!d) return <Notice kind="info">{tr('The node does not answer yet.')}</Notice>;
  const i = d.info;
  const row = (k: string, v: unknown) => (
    <>
      <dt>{k}</dt>
      <dd className="mono">{hidePaths(String(v ?? ''))}</dd>
    </>
  );
  return (
    <div className="panel">
      <dl className="kv">
        {row(tr('Network'), i['network'])}
        {row(tr('Node version'), i['version'])}
        {row(tr('Blocks'), i['blocks'])}
        {row(tr('Best block'), i['bestblockhash'])}
        {row(tr('Chain id'), i['chainid'])}
        {row(tr('Connections'), i['connections'])}
        {row(tr('Proxy'), i['proxy'] || state.node?.proxy || 'none (direct connections)')}
        {row(tr('Mempool'), `${d.mempool} transaction(s)`)}
        {row(tr('Model lanes'), i['lanes'])}
        {row(tr('Model root'), i['modelroot'])}
        {row(tr('Node kind'), d.model?.['nodekind'])}
        {row(tr('Ledger sync point'), d.model?.['syncing'] ? 'below a sync point (weights not installed yet)' : 'weights installed')}
        {i['warnings'] ? row(tr('Warnings'), i['warnings']) : null}
      </dl>
    </div>
  );
}

function bytes(n: number | undefined): string {
  if (n === undefined || n === null) return '';
  const u = ['B', 'kB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

function ping(p: PeerRow): string {
  if (p.ping_wait_ms != null && p.ping_wait_ms > 0) return tr('{0} ms (waiting)', { 0: Math.round(p.ping_wait_ms) });
  return p.ping_ms != null ? `${Math.round(p.ping_ms)} ms` : '';
}

/** Peers, as Bitcoin-Qt's peers tab: ping, bytes, and a row menu (disconnect, ban, copy address). */
function Peers() {
  const { actions } = useApp();
  const [peers, setPeers] = useState<PeerRow[]>([]);
  const [add, setAdd] = useState('');
  const [menu, setMenu] = useState<number | null>(null);
  const [netTools, setNetTools] = useState(true);
  const load = () => void call((a) => a.node.peers()).then(setPeers, () => setPeers([]));
  useEffect(() => {
    void call((a) => a.node.features()).then((f) => setNetTools(f.netTools), () => undefined);
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (f: () => Promise<boolean>) => {
    setMenu(null);
    if (await actions.run(f)) load();
  };
  return (
    <div className="panel">
      <table>
        <thead>
          <tr>
            <th>{tr('Address')}</th>
            <th>{tr('Direction')}</th>
            <th>{tr('Kind')}</th>
            <th className="num">{tr('Height')}</th>
            <th className="num">{tr('Ping')}</th>
            <th className="num">{tr('Sent')}</th>
            <th className="num">{tr('Received')}</th>
            <th>{tr('Client')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {peers.map((p) => (
            <tr key={p.id} onContextMenu={(e) => (e.preventDefault(), setMenu(p.id))}>
              <td className="mono">{p.addr}</td>
              <td>{p.inbound ? 'inbound' : 'outbound'}</td>
              <td>
                <span className={`pill ${p.kind === 'full' ? 'ok' : 'dot'}`}>{p.kind}</span>
              </td>
              <td className="num">{p.height.toLocaleString()}</td>
              <td className="num">{ping(p)}</td>
              <td className="num">{bytes(p.bytes_sent)}</td>
              <td className="num">{bytes(p.bytes_recv)}</td>
              <td>{p.subver}</td>
              <td>
                <button className="button button-ghost small" aria-label={`actions for ${p.addr}`} onClick={() => setMenu(menu === p.id ? null : p.id)}>
                  ⋯
                </button>
                {menu === p.id && (
                  <div className="menu" role="menu">
                    {netTools && (
                      <button role="menuitem" onClick={() => void act(() => call((a) => a.node.disconnect({ addr: p.addr, id: p.id })))}>
                        {tr('Disconnect')}</button>
                    )}
                    {(netTools ? (['hour', 'day', 'week', 'year'] as const) : []).map((period) => (
                      <button key={period} role="menuitem" onClick={() => void act(() => call((a) => a.node.ban({ addr: p.addr, period })))}>
                        {tr('Ban for 1')}{' '}{period}
                      </button>
                    ))}
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMenu(null);
                        void actions.copy(p.addr);
                      }}
                    >
                      {tr('Copy address')}</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <input type="text" placeholder={tr('host:port')} value={add} onChange={(e) => setAdd(e.target.value)} style={{ maxWidth: 260 }} />
        <button type="button" className="btn small" disabled={!add.trim()} onClick={() => void actions.run(async () => (await call((a) => a.node.addNode(add.trim())), setAdd('')))}>
          {tr('Add node (restarts the node)')}</button>
      </div>
      <p className="muted">{netTools ? tr('Right-click a peer, or use ⋯, to disconnect, ban or copy it.') : tr('This node has no network tools (ping, bytes, ban, disconnect): update nb-node to use them. Copy is available.')}</p>
    </div>
  );
}

/** Banned peers: list, unban, clear all. */
function Banned() {
  const { actions } = useApp();
  const [list, setList] = useState<BannedRow[]>([]);
  const [unsupported, setUnsupported] = useState('');
  const load = () =>
    void call((a) => a.node.banned()).then(
      (l) => (setList(l), setUnsupported('')),
      (e: { code?: string; message?: string }) => (setList([]), setUnsupported(e.code === 'unsupported' ? e.message ?? '' : '')),
    );
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const when = (t: number) => (t ? new Date(t * 1000).toLocaleString() : '');
  return (
    <div className="panel">
      {unsupported ? (
        <Notice kind="info">{unsupported}</Notice>
      ) : list.length === 0 ? (
        <p className="muted">{tr('No banned peers.')}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{tr('Address')}</th>
              <th>{tr('Reason')}</th>
              <th>{tr('Since')}</th>
              <th>{tr('Until')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((b) => (
              <tr key={b.address}>
                <td className="mono">{b.address}</td>
                <td>{b.reason}</td>
                <td>{when(b.ban_created)}</td>
                <td>{when(b.banned_until)}</td>
                <td>
                  <button className="button button-ghost small" onClick={() => void actions.run(async () => (await call((a) => a.node.unban(b.address))) && load())}>
                    {tr('Unban')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="actions">
        <button className="button button-danger small" disabled={list.length === 0 || !!unsupported} onClick={() => void actions.run(async () => (await call((a) => a.node.clearBanned())) && load())}>
          {tr('Clear all')}</button>
      </div>
    </div>
  );
}

/** Network traffic: received and sent bytes per second from getnettotals, the last 10 minutes, with totals. */
function TrafficGraph() {
  const [v, setV] = useState<TrafficView | null>(null);
  const [netTools, setNetTools] = useState(true);
  useEffect(() => {
    void call((a) => a.node.features()).then((f) => setNetTools(f.netTools), () => undefined);
    const load = () => void call((a) => a.node.traffic()).then(setV, () => undefined);
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);
  const pts = v?.points ?? [];
  const w = 600;
  const h = 160;
  const max = Math.max(1, ...pts.map((p) => Math.max(p.inBps, p.outBps)));
  const t0 = pts[0]?.t ?? 0;
  const span = Math.max(1, (pts.at(-1)?.t ?? 1) - t0);
  const line = (k: 'inBps' | 'outBps') => pts.map((p) => `${((p.t - t0) / span) * w},${h - (p[k] / max) * (h - 10)}`).join(' ');
  const last = pts.at(-1);
  if (!netTools) return <Notice kind="info">{tr('This node has no traffic counters (getnettotals): it is an nb-node from before the network tools. Update nb-node to see the graph.')}</Notice>;
  return (
    <div className="panel">
      <div className="row between">
        <h3>{tr('Network traffic')}</h3>
        <span className="muted">{tr('scale')}{' '}{bytes(max)}{tr('/s · last 10 minutes')}</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label={tr('received and sent bytes per second')}>
        <polyline points={line('inBps')} fill="none" stroke="var(--nb-accent)" strokeWidth="2" />
        <polyline points={line('outBps')} fill="none" stroke="var(--nb-warning)" strokeWidth="2" />
      </svg>
      <div className="stats">
        <div className="stat stat-main">
          <span>{tr('Received')}</span>
          <strong>{last ? `${bytes(last.inBps)}/s` : '…'}</strong>
          <small>{tr('total')}{' '}{bytes(v?.totalRecv)}</small>
        </div>
        <div className="stat">
          <span>{tr('Sent')}</span>
          <strong>{last ? `${bytes(last.outBps)}/s` : '…'}</strong>
          <small>{tr('total')}{' '}{bytes(v?.totalSent)}</small>
        </div>
      </div>
    </div>
  );
}

const HISTORY_KEY = 'nb.console.history';

/** The console's history, kept across restarts in this window's storage (never a line that names a password). */
function loadHistory(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-200) : [];
  } catch {
    return [];
  }
}
function saveHistory(h: string[]): void {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-200)));
  } catch {
    /* storage unavailable: the history lasts for this session */
  }
}

/** The RPC console, as Bitcoin-Qt's: every node method, the wallet's commands, nested calls, history, completion. */
function Console() {
  const { state, actions } = useApp();
  const [line, setLine] = useState('');
  const [out, setOut] = useState<Array<{ cmd: string; text: string; error: boolean }>>([]);
  const [hist, setHist] = useState<string[]>(loadHistory);
  const [pos, setPos] = useState(-1);
  const [hints, setHints] = useState<string[]>([]);
  const [unlockFor, setUnlockFor] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // Braces: Chromium's scrollIntoView now returns a Promise, which React would take for a cleanup function.
  useEffect(() => {
    void end.current?.scrollIntoView({ block: 'end' });
  }, [out]);

  const exec = async (cmd: string) => {
    // The text is made here, outside React's state update: nothing an answer holds can break the panel.
    let entry: { cmd: string; text: string; error: boolean };
    setBusy(true);
    try {
      const r = await call((a) => a.node.console({ line: cmd, ...(state.walletId ? { walletId: state.walletId } : {}) }));
      entry = { cmd, text: hidePaths(String(r?.text ?? 'null')), error: r?.error === true };
      if (r?.action === 'unlock') setUnlockFor(cmd);
      if (/^(walletlock|walletpassphrase|getnewaddress|sendtoaddress|sendmany)\b/.test(cmd)) void actions.reload();
    } catch (e) {
      entry = { cmd, text: hidePaths(e instanceof Error ? e.message : String(e)), error: true };
    } finally {
      setBusy(false);
    }
    setOut((o) => [...o, entry].slice(-500));
  };

  const run = async () => {
    const cmd = line.trim();
    if (!cmd) return;
    setLine('');
    setPos(-1);
    setHints([]);
    if (cmd === 'clear') {
      setOut([]);
      return;
    }
    if (!/passphrase|password/i.test(cmd)) {
      const h = [...hist.filter((x) => x !== cmd), cmd].slice(-200);
      setHist(h);
      saveHistory(h);
    }
    await exec(cmd);
  };

  const unlock = async () => {
    if (!state.walletId || !unlockFor) return;
    const retry = unlockFor === 'walletpassphrase' ? null : unlockFor;
    const ok = await actions.run(() => call((a) => a.wallets.unlock({ id: state.walletId!, password })));
    setPassword('');
    if (!ok) return;
    setUnlockFor(null);
    await actions.reload();
    setOut((o) => [...o, { cmd: 'walletpassphrase', text: tr('unlocked'), error: false }]);
    if (retry) await exec(retry);
    input.current?.focus();
  };

  const key = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') void run();
    else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault();
      setOut([]);
    } else if (e.key === 'ArrowUp' && hist.length) {
      e.preventDefault();
      const p = pos < 0 ? hist.length - 1 : Math.max(0, pos - 1);
      setPos(p);
      setLine(hist[p]!);
    } else if (e.key === 'ArrowDown' && pos >= 0) {
      e.preventDefault();
      const p = pos + 1;
      if (p >= hist.length) {
        setPos(-1);
        setLine('');
      } else {
        setPos(p);
        setLine(hist[p]!);
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const word = line.split(/[\s(]/)[0] ?? '';
      const list = await call((a) => a.node.completions(word)).catch(() => [] as string[]);
      if (list.length === 1) setLine(`${list[0]} `);
      setHints(list);
    }
  };

  return (
    <div className="panel console-panel">
      <div className="notice notice-warn console-warning">
        <strong>{tr('WARNING:')}</strong>{' '}
        {tr('Scammers have been active, telling users to type commands here, stealing their wallet contents. Do not use this console without fully understanding the ramifications of a command.')}
      </div>
      <p className="muted">
        {tr('Type help for the node\'s and the wallet\'s commands. Tab completes, ↑ and ↓ walk the history, clear or Ctrl+L empties the screen.')}{' '}
        {state.options?.consoleRestricted ? tr('Restricted to methods that change nothing (Options).') : ''}
      </p>
      <div className="console" aria-live="polite">
        {out.map((o, i) => (
          <div key={i}>
            <div className="mono">&gt; {o.cmd}</div>
            <pre className={o.error ? 'console-error' : ''}>{o.text}</pre>
          </div>
        ))}
        {busy && <pre className="muted">…</pre>}
        <div ref={end} />
      </div>
      {unlockFor ? (
        <form
          className="row nowrap"
          onSubmit={(e) => {
            e.preventDefault();
            void unlock();
          }}
        >
          <input type="password" autoFocus aria-label={tr('Wallet password')} placeholder={tr('Wallet password')} value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="btn primary" disabled={!password}>{tr('Unlock')}</button>
          <button type="button" className="btn" onClick={() => setUnlockFor(null)}>{tr('Cancel')}</button>
        </form>
      ) : (
        <input ref={input} type="text" className="mono" aria-label={tr('Console command')} value={line} onChange={(e) => setLine(e.target.value)} onKeyDown={(e) => void key(e)} placeholder="getblockcount" autoFocus spellCheck={false} />
      )}
      {hints.length > 1 && <p className="muted">{hints.join('  ')}</p>}
    </div>
  );
}

function Activity() {
  const [s, setS] = useState<ActivitySample[]>([]);
  useEffect(() => {
    const load = () => void call((a) => a.node.activity()).then(setS, () => undefined);
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  const graph = (key: 'connections' | 'mempool', label: string) => {
    const vals = s.map((x) => x[key]);
    const max = Math.max(1, ...vals);
    const w = 600;
    const h = 120;
    const pts = vals.map((v, i) => `${(i / Math.max(1, vals.length - 1)) * w},${h - (v / max) * (h - 10)}`).join(' ');
    return (
      <div className="panel">
        <div className="row between">
          <h3 style={{ margin: 0 }}>{label}</h3>
          <span className="muted">
            {tr('now')}{' '}{vals.at(-1) ?? 0}{tr(', max')}{' '}{max}
          </span>
        </div>
        <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label={label}>
          <polyline points={pts} fill="none" stroke="var(--nb-accent)" strokeWidth="2" />
        </svg>
      </div>
    );
  };
  return (
    <>
      <p className="muted">{tr('Sampled every 10 seconds while this window is open.')}</p>
      {graph('connections', tr('Peers'))}
      {graph('mempool', tr('Mempool transactions'))}
    </>
  );
}

function Log() {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    const load = () => void call((a) => a.node.log()).then(setLines, () => undefined);
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="panel">
      <pre className="license">{hidePaths(lines.join('\n')) || tr('No output yet.')}</pre>
    </div>
  );
}

/** The node window: status, information, peers, RPC console, activity, log. */
export function Node({ initial = 'info' }: { initial?: Tab }) {
  const { state, actions } = useApp();
  const [tab, setTab] = useState<Tab>(initial);
  const n = state.node;
  return (
    <div>
      <div className="row between">
        <h2>
          <span className="hl">{tr('Node')}</span>
        </h2>
        <div className="row">
          <button type="button" className="btn small" onClick={() => void actions.run(() => call((a) => a.node.start()))}>
            {tr('Restart')}</button>
          <button type="button" className="btn small danger" onClick={() => void actions.run(() => call((a) => a.node.stop()))}>
            {tr('Stop')}</button>
        </div>
      </div>
      <NodeStatus />
      {n?.mode === 'embedded' && (
        <p className="muted">
          {tr('The embedded node is a ledger node (it keeps the model by the chain\'s coded updates and checks every transaction and each block\'s winning attempt; it cannot mine). It needs about')}{' '}{n.memoryGb} {tr('GB of memory and the network\'s lane file.')}{' '}{n.restarts > 0 && tr('Restarted {0} time(s) after a crash.', { 0: n.restarts })}
        </p>
      )}
      <div className="tabs" role="tablist">
        {(
          [
            ['info', tr('Information')],
            ['peers', tr('Peers')],
            ['banned', tr('Banned peers')],
            ['traffic', tr('Network traffic')],
            ['console', tr('Console')],
            ['activity', tr('Peers and mempool')],
            ['log', 'Log'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'info' && <Info />}
      {tab === 'peers' && <Peers />}
      {tab === 'banned' && <Banned />}
      {tab === 'traffic' && <TrafficGraph />}
      {tab === 'console' && <Console />}
      {tab === 'activity' && <Activity />}
      {tab === 'log' && <Log />}
    </div>
  );
}
