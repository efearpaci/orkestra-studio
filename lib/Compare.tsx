'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, FileText, RefreshCw } from 'lucide-react';
import type { Run } from './types';
import { AUTH_REQUIRED_MESSAGE, api, clock, duration, fmt, label, model, runEffort, time } from './view';

type Pane = 'report' | 'brief' | 'diff';
type FetchState = { run?: Run; loading: boolean; error?: string };

const PANES: { id: Pane; name: string }[] = [
  { id: 'report', name: 'Report' },
  { id: 'brief', name: 'Brief' },
  { id: 'diff', name: 'Diff' },
];

const isActive = (r?: Run) => r?.status === 'running' || r?.status === 'queued';

const pickDefaults = (list: Run[], initial?: string): [string, string] => {
  if (list.length < 2) return [list[0]?.id ?? '', ''];
  const rightRun = (initial ? list.find((r) => r.id === initial) : undefined) ?? list[0];
  const parent = rightRun.parent ? list.find((r) => r.id === rightRun.parent && r.id !== rightRun.id) : undefined;
  const leftRun = parent ?? list.find((r) => r.id !== rightRun.id);
  return [leftRun?.id ?? '', rightRun.id];
};

const signed = (n: number, fmtFn: (v: number) => string) =>
  n === 0 ? '0' : `${n > 0 ? '+' : '−'}${fmtFn(Math.abs(n))}`;

export default function Compare({ runs, initial }: { runs: Run[]; initial?: string }) {
  const sorted = useMemo(() => [...runs].sort((a, b) => b.start - a.start), [runs]);
  const [leftId, setLeftId] = useState(() => pickDefaults(sorted, initial)[0]);
  const [rightId, setRightId] = useState(() => pickDefaults(sorted, initial)[1]);
  const [pane, setPane] = useState<Pane>('report');
  const [leftState, setLeftState] = useState<FetchState>({ loading: false });
  const [rightState, setRightState] = useState<FetchState>({ loading: false });
  const [now, setNow] = useState(() => Date.now());

  const seqL = useRef(0);
  const seqR = useRef(0);
  const prevInit = useRef(initial);

  useEffect(() => {
    if (sorted.length < 2) return;
    if (initial && initial !== prevInit.current) {
      prevInit.current = initial;
      const [l, r] = pickDefaults(sorted, initial);
      setLeftId(l);
      setRightId(r);
      return;
    }
    const ids = new Set(sorted.map((r) => r.id));
    if (!ids.has(leftId) || !ids.has(rightId) || leftId === rightId) {
      const [l, r] = pickDefaults(sorted, initial);
      setLeftId(l);
      setRightId(r);
    }
  }, [sorted, initial, leftId, rightId]);

  const load = useCallback(async (id: string, side: 'left' | 'right', silent = false) => {
    const ref = side === 'left' ? seqL : seqR;
    const set = side === 'left' ? setLeftState : setRightState;
    const seq = ++ref.current;
    if (!id) {
      set({ loading: false });
      return;
    }
    if (!silent) set((prev) => ({ run: prev.run?.id === id ? prev.run : undefined, loading: true }));
    try {
      const data = await api(undefined, id);
      if (ref.current === seq) set({ run: data, loading: false });
    } catch (e) {
      if (ref.current === seq) set((prev) => ({ ...prev, loading: false, error: e instanceof Error && e.message === AUTH_REQUIRED_MESSAGE ? e.message : 'Failed to load run details.' }));
    }
  }, []);

  useEffect(() => { void load(leftId, 'left'); }, [leftId, load]);
  useEffect(() => { void load(rightId, 'right'); }, [rightId, load]);

  const leftSummary = sorted.find((r) => r.id === leftId);
  const rightSummary = sorted.find((r) => r.id === rightId);
  const left = leftState.run?.id === leftId ? leftState.run : leftSummary;
  const right = rightState.run?.id === rightId ? rightState.run : rightSummary;
  const active = isActive(left) || isActive(right);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (isActive(left)) void load(leftId, 'left', true);
      if (isActive(right)) void load(rightId, 'right', true);
    }, 3000);
    return () => clearInterval(t);
  }, [active, left, right, leftId, rightId, load]);

  const swap = () => {
    setLeftId(rightId);
    setRightId(leftId);
  };

  if (sorted.length < 2) {
    return (
      <section className="cmp-root" aria-label="Run comparison">
        <style>{CSS}</style>
        <div className="cmp-card cmp-empty">
          <FileText size={22} aria-hidden="true" />
          <p className="cmp-empty-title">Need at least two runs to compare</p>
          <p className="cmp-muted">Once a second run is recorded, you can inspect differences side by side.</p>
        </div>
      </section>
    );
  }

  const durL = left ? duration(left, now) : 0;
  const durR = right ? duration(right, now) : 0;
  const diffProject = Boolean(left && right && left.project !== right.project);
  const diffCwd = Boolean(left?.cwd && right?.cwd && left.cwd !== right.cwd);

  const metrics: { key: string; l: string; r: string; delta?: string }[] = left && right ? [
    { key: 'Status', l: label(left), r: label(right) },
    { key: 'Model', l: model(left), r: model(right) },
    { key: 'Effort', l: runEffort(left), r: runEffort(right) },
    { key: 'Duration', l: time(durL), r: time(durR), delta: signed(durR - durL, time) },
    { key: 'Input', l: fmt(left.usage.input), r: fmt(right.usage.input), delta: signed(right.usage.input - left.usage.input, fmt) },
    { key: 'Output', l: fmt(left.usage.output), r: fmt(right.usage.output), delta: signed(right.usage.output - left.usage.output, fmt) },
    { key: 'Total', l: fmt(left.usage.total), r: fmt(right.usage.total), delta: signed(right.usage.total - left.usage.total, fmt) },
  ] : [];

  const renderColumn = (r: Run | undefined, state: FetchState, side: string) => {
    const content = r?.[pane] ?? '';
    return (
      <div className="cmp-col" aria-label={`${side} ${pane}`}>
        <div className="cmp-col-head">
          <span className="cmp-col-title">{r ? r.name : side}</span>
          {r && <span className="cmp-muted">{clock(r.start)}</span>}
        </div>
        <div className="cmp-scroll" tabIndex={0}>
          {state.error ? <p className="cmp-col-empty">{state.error}</p>
            : state.loading && !content ? <p className="cmp-col-empty">Loading {pane}…</p>
            : content ? <pre className={pane === 'diff' ? 'cmp-pre cmp-mono' : 'cmp-pre'}>{content}</pre>
            : <p className="cmp-col-empty">No {pane} recorded for this run.</p>}
        </div>
      </div>
    );
  };

  return (
    <section className="cmp-root" aria-label="Run comparison">
      <style>{CSS}</style>

      <div className="cmp-card cmp-controls">
        <div className="cmp-field">
          <label className="cmp-label" htmlFor="cmp-left">Baseline (left)</label>
          <select id="cmp-left" className="cmp-select" value={leftId} onChange={(e) => setLeftId(e.target.value)}>
            {sorted.map((r) => (
              <option key={r.id} value={r.id} disabled={r.id === rightId}>
                {r.name} · {label(r)} · {clock(r.start)}
              </option>
            ))}
          </select>
        </div>

        <div className="cmp-actions">
          <button type="button" className="cmp-icon-btn" onClick={swap} aria-label="Swap left and right runs" title="Swap runs">
            <ArrowLeftRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="cmp-icon-btn"
            onClick={() => { setNow(Date.now()); void load(leftId, 'left'); void load(rightId, 'right'); }}
            aria-label="Refresh selected runs"
            title="Refresh"
          >
            <RefreshCw size={15} className={leftState.loading || rightState.loading ? 'cmp-spin' : undefined} aria-hidden="true" />
          </button>
        </div>

        <div className="cmp-field">
          <label className="cmp-label" htmlFor="cmp-right">Candidate (right)</label>
          <select id="cmp-right" className="cmp-select" value={rightId} onChange={(e) => setRightId(e.target.value)}>
            {sorted.map((r) => (
              <option key={r.id} value={r.id} disabled={r.id === leftId}>
                {r.name} · {label(r)} · {clock(r.start)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {(diffProject || diffCwd) && (
        <div className="cmp-warn" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            {diffProject
              ? `Different projects (${left?.project} vs ${right?.project}). Compare context with care.`
              : `Different working directories (${left?.cwd} vs ${right?.cwd}).`}
          </span>
        </div>
      )}

      {metrics.length > 0 && (
        <div className="cmp-card cmp-table-wrap">
          <table className="cmp-table">
            <thead>
              <tr>
                <th scope="col">Metric</th>
                <th scope="col">{left?.name}</th>
                <th scope="col">{right?.name}</th>
                <th scope="col">Delta (R − L)</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map((m) => (
                <tr key={m.key}>
                  <th scope="row">{m.key}</th>
                  <td>{m.l}</td>
                  <td>{m.r}</td>
                  <td className={m.delta === '0' || !m.delta ? 'cmp-muted' : 'cmp-delta'}>{m.delta ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="cmp-card cmp-detail">
        <div className="cmp-tabs" role="tablist" aria-label="Comparison view">
          {PANES.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={pane === p.id}
              className={pane === p.id ? 'cmp-tab cmp-tab-active' : 'cmp-tab'}
              onClick={() => setPane(p.id)}
            >
              {p.name}
            </button>
          ))}
        </div>
        <div className="cmp-grid">
          {renderColumn(left, leftState, 'Left')}
          {renderColumn(right, rightState, 'Right')}
        </div>
      </div>
    </section>
  );
}

const CSS = `
.cmp-root{width:100%;max-width:1500px;min-width:0;display:flex;flex-direction:column;gap:14px;color:var(--copy,var(--ink,#110e1f))}
.cmp-card{background:var(--panel,#fff);border:1px solid var(--edge,var(--line,#e4dff0));border-radius:14px;overflow:hidden}
.cmp-muted{color:var(--soft,var(--muted,#5f5a75))}
.cmp-controls{padding:14px 16px;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:12px;align-items:end}
.cmp-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.cmp-label{font-size:12px;font-weight:600;color:var(--soft,var(--muted,#5f5a75));font-family:'Manrope Variable',Manrope,sans-serif}
.cmp-select{width:100%;min-width:0;height:38px;padding:0 10px;border:1px solid var(--edge,var(--line,#e4dff0));border-radius:10px;background:var(--panel,#fff);color:var(--copy,var(--ink,#110e1f));font:inherit;cursor:pointer}
.cmp-select:focus-visible,.cmp-icon-btn:focus-visible,.cmp-tab:focus-visible,.cmp-scroll:focus-visible{outline:2px solid var(--purple-solid,#a334fc);outline-offset:2px}
.cmp-actions{display:flex;gap:8px;align-items:center}
.cmp-icon-btn{width:38px;height:38px;border:1px solid var(--edge,var(--line,#e4dff0));border-radius:10px;background:var(--panel,#fff);color:var(--copy,var(--ink,#110e1f));display:inline-flex;align-items:center;justify-content:center}
.cmp-icon-btn:hover{background:var(--lav,#f2e7ff);color:var(--purple,#7214be);border-color:var(--lav-border,#d7b4fa)}
.cmp-warn{display:flex;align-items:center;gap:8px;padding:10px 14px;border:1px solid var(--lav-border,#d7b4fa);border-radius:14px;background:var(--lav,#f2e7ff);color:var(--copy,var(--ink,#110e1f));font-size:13px}
.cmp-table-wrap{overflow-x:auto}
.cmp-table{width:100%;border-collapse:collapse;font-size:13px}
.cmp-table th,.cmp-table td{padding:9px 14px;text-align:left;border-bottom:1px solid var(--edge,var(--line,#e4dff0));white-space:nowrap}
.cmp-table tr:last-child th,.cmp-table tr:last-child td{border-bottom:0}
.cmp-table thead th{font-size:12px;font-weight:600;color:var(--soft,var(--muted,#5f5a75));font-family:'Manrope Variable',Manrope,sans-serif;background:color-mix(in srgb,var(--bg,#f7f5fc) 55%,var(--panel,#fff))}
.cmp-table tbody th{font-weight:600;color:var(--soft,var(--muted,#5f5a75));width:110px}
.cmp-delta{color:var(--ok,#127455);font-weight:600;font-variant-numeric:tabular-nums}
.cmp-detail{display:flex;flex-direction:column}
.cmp-tabs{display:flex;gap:6px;padding:10px 14px;border-bottom:1px solid var(--edge,var(--line,#e4dff0));background:color-mix(in srgb,var(--bg,#f7f5fc) 55%,var(--panel,#fff))}
.cmp-tab{padding:6px 14px;border-radius:9px;border:1px solid transparent;background:transparent;color:var(--soft,var(--muted,#5f5a75));font-weight:600;font-size:13px}
.cmp-tab:hover{color:var(--copy,var(--ink,#110e1f));background:var(--panel,#fff)}
.cmp-tab-active{background:var(--lav,#f2e7ff);color:var(--purple,#7214be);border-color:var(--lav-border,#d7b4fa)}
.cmp-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
.cmp-col{min-width:0;display:flex;flex-direction:column}
.cmp-col+.cmp-col{border-left:1px solid var(--edge,var(--line,#e4dff0))}
.cmp-col-head{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--edge,var(--line,#e4dff0));font-size:12px}
.cmp-col-title{font-weight:600;font-family:'Manrope Variable',Manrope,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cmp-scroll{height:380px;overflow:auto;padding:14px}
.cmp-pre{margin:0;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:13px;line-height:1.55}
.cmp-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;white-space:pre;word-break:normal}
.cmp-col-empty{margin:0;color:var(--soft,var(--muted,#5f5a75));font-size:13px}
.cmp-empty{padding:48px 20px;display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;color:var(--soft,var(--muted,#5f5a75))}
.cmp-empty-title{margin:0;font-weight:600;color:var(--copy,var(--ink,#110e1f));font-family:'Manrope Variable',Manrope,sans-serif}
.cmp-spin{animation:cmp-rot 1s linear infinite}
@keyframes cmp-rot{to{transform:rotate(360deg)}}
@media (max-width:760px){.cmp-controls,.cmp-grid{grid-template-columns:1fr}.cmp-actions{justify-content:flex-start}.cmp-col+.cmp-col{border-left:0;border-top:1px solid var(--edge,var(--line,#e4dff0))}.cmp-scroll{height:280px}}
`;
