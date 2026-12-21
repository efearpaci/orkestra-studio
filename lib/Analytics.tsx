'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  BarChart3,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import type { Astra, Effort, Model, Project, Run, Status, Usage } from './types';
import WorkerEfficiencyLab from './WorkerEfficiencyLab';

type TimeRange = '24h' | '7d' | 'all';
type TerminalStatus = 'success' | 'failed' | 'cancelled' | 'interrupted';
type Granularity = 'hour' | 'day' | 'week';

interface ParsedOkUsage {
  kind: 'ok' | 'zero';
  total: number;
  input: number;
  output: number;
  thinking: number;
  other: number;
  cached: number;
  thinkingFolded: boolean;
}

type ParsedUsage = { kind: 'missing' } | ParsedOkUsage;

interface Bucket {
  key: string;
  start: number;
  end: number;
  label: string;
  detailLabel: string;
  runs: number;
  knownRuns: number;
  zeroRuns: number;
  missingRuns: number;
  input: number;
  output: number;
  thinking: number;
  other: number;
  total: number;
}

interface CohortRow {
  key: string;
  model: Model;
  effort: Effort;
  runs: Run[];
  count: number;
  successCount: number;
  successRate: number;
  medianSeconds: number | null;
  knownUsageCount: number;
  missingUsageCount: number;
  zeroUsageCount: number;
  totalTokens: number;
  avgTokens: number | null;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

const TERMINAL_STATUSES = new Set<Status>([
  'success',
  'failed',
  'cancelled',
  'interrupted',
]);

const MODEL_ORDER: Record<Model, number> = {
  helium: 0,
  opus: 1,
  codex: 2,
  claude: 3,
  google: 4,
};

const EFFORT_ORDER: Record<Effort, number> = {
  default: -4,
  none: -3,
  minimal: -2,
  low: -1,
  medium: 0,
  high: 1,
  xhigh: 2,
  max: 3,
};

const SERIES_COLORS = {
  input: '#a334fc',
  output: '#20a37c',
  thinking: '#d98b24',
  other: '#8d83a8',
} as const;

const ANALYTICS_CSS = `
.oa-root,
.oa-root *,
.oa-root *::before,
.oa-root *::after {
  box-sizing: border-box;
}

.oa-root {
  width: 100%;
  max-width: 1500px;
  color: var(--copy,#171928);
  font-size: 14px;
  line-height: 1.45;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.oa-root button {
  appearance: none;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.oa-root button:focus-visible,
.oa-root [role='button']:focus-visible {
  outline: 2px solid var(--purple-solid,#a334fc);
  outline-offset: 2px;
}

.oa-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.oa-scope {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.oa-scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--lav,#f2e7ff);
  color: var(--purple,#7214be);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.oa-scope-meta {
  color: var(--soft,var(--muted,#5f5a75));
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.oa-ranges {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 12px;
}

.oa-root .oa-range-btn {
  padding: 6px 12px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 500;
  color: var(--soft,var(--muted,#5f5a75));
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.oa-root .oa-range-btn:hover {
  color: var(--copy,var(--ink,#110e1f));
  background: var(--bg,#f7f5fc);
}

.oa-root .oa-range-btn[aria-pressed='true'] {
  background: var(--lav,#f2e7ff);
  color: var(--purple,#7214be);
  font-weight: 600;
}

.oa-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.oa-kpi {
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 14px;
  padding: 14px 16px;
  min-width: 0;
}

.oa-kpi-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--soft,var(--muted,#5f5a75));
  margin-bottom: 4px;
}

.oa-kpi-value {
  font-family: 'Manrope Variable', 'Manrope', sans-serif;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--copy,var(--ink,#110e1f));
  font-variant-numeric: tabular-nums;
}

.oa-kpi-sub {
  margin-top: 4px;
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.oa-card {
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 14px;
  padding: 16px 18px;
  min-width: 0;
}

.oa-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.oa-title-group {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.oa-heading {
  margin: 0;
  font-family: 'Manrope Variable', 'Manrope', sans-serif;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--copy,var(--ink,#110e1f));
}

.oa-sub {
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
}

.oa-legend {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.oa-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.oa-swatch {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  flex-shrink: 0;
}

.oa-chart-wrap {
  position: relative;
  width: 100%;
  min-height: 224px;
}

.oa-chart-svg {
  display: block;
  width: 100%;
  height: 224px;
  overflow: visible;
}

.oa-bar-group {
  cursor: pointer;
}

.oa-bar-group:focus-visible {
  outline: none;
}

.oa-bar-hit {
  fill: transparent;
  transition: fill 100ms ease;
}

.oa-bar-group:hover .oa-bar-hit,
.oa-bar-group[data-active='true'] .oa-bar-hit {
  fill: color-mix(in srgb,var(--lav,#f2e7ff) 55%,transparent);
}

.oa-bar-group:focus-visible .oa-bar-hit {
  fill: var(--lav,#f2e7ff);
  stroke: var(--purple-solid,#a334fc);
  stroke-width: 1.5;
}

.oa-tooltip {
  position: absolute;
  top: 8px;
  z-index: 5;
  width: 228px;
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge-strong,var(--edge,#cfc7e0));
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--copy,var(--ink,#110e1f));
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}

.oa-tooltip-title {
  font-weight: 600;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.oa-tooltip-runs {
  color: var(--soft,var(--muted,#5f5a75));
  font-weight: 500;
  white-space: nowrap;
}

.oa-tooltip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 2px 0;
  color: var(--soft,var(--muted,#5f5a75));
}

.oa-tooltip-key {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.oa-tooltip-val {
  font-weight: 600;
  color: var(--copy,var(--ink,#110e1f));
}

.oa-tooltip-total {
  border-top: 1px solid var(--edge,var(--line,#e4dff0));
  margin-top: 5px;
  padding-top: 5px;
  color: var(--copy,var(--ink,#110e1f));
  font-weight: 600;
}

.oa-tooltip-note {
  margin-top: 5px;
  font-size: 11px;
  color: var(--soft,var(--muted,#5f5a75));
}

.oa-pin-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--bg,#f7f5fc);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.oa-pin-items {
  display: flex;
  align-items: center;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.oa-root .oa-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--panel,#ffffff);
  color: var(--copy,var(--ink,#110e1f));
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.oa-root .oa-chip-btn:hover {
  border-color: var(--lav-border,#d7b4fa);
  background: var(--lav,#f2e7ff);
  color: var(--purple,#7214be);
}

.oa-table-wrap {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

.oa-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.oa-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--soft,var(--muted,#5f5a75));
  padding: 8px 10px;
  border-bottom: 1px solid var(--edge,var(--line,#e4dff0));
  white-space: nowrap;
}

.oa-table th.oa-num,
.oa-table td.oa-num {
  text-align: right;
}

.oa-table td {
  padding: 10px;
  border-bottom: 1px solid color-mix(in srgb,var(--edge,var(--line,#e4dff0)) 70%,transparent);
  vertical-align: middle;
  white-space: nowrap;
}

.oa-table tbody tr:last-child td {
  border-bottom: none;
}

.oa-table tbody tr.oa-row-clickable {
  cursor: pointer;
}

.oa-table tbody tr.oa-row-clickable:hover td {
  background: color-mix(in srgb,var(--lav,#f2e7ff) 35%,transparent);
}

.oa-table tbody tr[data-selected='true'] td {
  background: var(--lav,#f2e7ff);
}

.oa-table tbody tr[data-selected='true']:hover td {
  background: color-mix(in srgb,var(--lav,#f2e7ff) 85%,var(--purple,#7214be) 15%);
}

.oa-root .oa-cohort-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 2px 4px;
  border-radius: 7px;
}

.oa-model-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--bg,#f7f5fc);
  color: var(--copy,var(--ink,#110e1f));
}

.oa-model-badge.oa-helium {
  background: var(--lav,#f2e7ff);
  color: var(--purple,#7214be);
}

.oa-model-badge.oa-opus {
  background: var(--ok-bg,#e5f6ef);
  color: var(--ok,#127455);
}

.oa-effort-text {
  color: var(--soft,var(--muted,#5f5a75));
  font-weight: 500;
}

.oa-cell-sub {
  display: block;
  font-size: 11px;
  color: var(--soft,var(--muted,#5f5a75));
  font-weight: 400;
  margin-top: 1px;
}

.oa-rate-good {
  color: var(--ok,#127455);
  font-weight: 600;
}

.oa-rate-mid {
  color: var(--warn,#925410);
  font-weight: 600;
}

.oa-rate-low {
  color: var(--err,#a93226);
  font-weight: 600;
}

.oa-runs-list {
  display: flex;
  flex-direction: column;
}

.oa-run-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto auto auto;
  align-items: center;
  gap: 12px;
  padding: 10px 4px;
  border-bottom: 1px solid color-mix(in srgb,var(--edge,var(--line,#e4dff0)) 70%,transparent);
  font-size: 13px;
}

.oa-run-row:last-child {
  border-bottom: none;
}

.oa-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.oa-status-success {
  background: var(--ok-bg,#e5f6ef);
  color: var(--ok,#127455);
}

.oa-status-failed {
  background: var(--err-bg,#fdeceb);
  color: var(--err,#a93226);
}

.oa-status-cancelled {
  background: color-mix(in srgb,var(--edge,var(--line,#e4dff0)) 45%,transparent);
  color: var(--soft,var(--muted,#5f5a75));
}

.oa-status-interrupted {
  background: var(--warn-bg,#fff3dc);
  color: var(--warn,#925410);
}

.oa-run-main {
  min-width: 0;
}

.oa-run-name {
  font-weight: 600;
  color: var(--copy,var(--ink,#110e1f));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.oa-run-time {
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
}

.oa-run-meta {
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  white-space: nowrap;
}

.oa-run-num {
  font-size: 13px;
  color: var(--copy,var(--ink,#110e1f));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-align: right;
  min-width: 64px;
}

.oa-missing-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg,#f7f5fc);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  color: var(--soft,var(--muted,#5f5a75));
  font-size: 11px;
  font-weight: 500;
}

.oa-root .oa-inspect-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--panel,#ffffff);
  color: var(--purple,#7214be);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.oa-root .oa-inspect-btn:hover {
  background: var(--lav,#f2e7ff);
  border-color: var(--lav-border,#d7b4fa);
}

.oa-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 36px 20px;
  color: var(--soft,var(--muted,#5f5a75));
}

.oa-empty-icon {
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: var(--bg,#f7f5fc);
  color: var(--soft,var(--muted,#5f5a75));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 2px;
}

.oa-empty-title {
  margin: 0;
  font-family: 'Manrope Variable', 'Manrope', sans-serif;
  font-size: 15px;
  font-weight: 700;
  color: var(--copy,var(--ink,#110e1f));
}

.oa-empty-desc {
  margin: 0;
  font-size: 13px;
  color: var(--soft,var(--muted,#5f5a75));
  max-width: 420px;
}

.oa-astra-note {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 16px;
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 14px;
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}

.oa-astra-icon {
  color: var(--purple,#7214be);
  flex-shrink: 0;
  margin-top: 2px;
}

.oa-astra-strong {
  color: var(--copy,var(--ink,#110e1f));
  font-weight: 600;
}

@media (max-width: 820px) {
  .oa-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .oa-run-row {
    grid-template-columns: auto minmax(0, 1fr) auto;
    row-gap: 6px;
  }

  .oa-run-meta,
  .oa-run-num {
    text-align: left;
    min-width: 0;
  }
}

@media (max-width: 640px) {
  .oa-card {
    padding: 14px;
  }

  .oa-tooltip {
    display: none;
  }

  .oa-kpi-value {
    font-size: 19px;
  }
}
`;

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function parseUsage(raw: Usage | undefined | null): ParsedUsage {
  if (!raw || typeof raw !== 'object') return { kind: 'missing' };
  const record = raw as unknown as Record<string, unknown>;
  const input = record['input'];
  const output = record['output'];
  const thinking = record['thinking'];
  const cached = record['cached'];
  const total = record['total'];

  if (
    !isFiniteNonNeg(total) ||
    !isFiniteNonNeg(input) ||
    !isFiniteNonNeg(output) ||
    !isFiniteNonNeg(thinking) ||
    !isFiniteNonNeg(cached)
  ) {
    return { kind: 'missing' };
  }

  if (
    total === 0 &&
    input === 0 &&
    output === 0 &&
    thinking === 0 &&
    cached === 0
  ) {
    return {
      kind: 'zero',
      total: 0,
      input: 0,
      output: 0,
      thinking: 0,
      other: 0,
      cached: 0,
      thinkingFolded: false,
    };
  }

  if (total > 0) {
    // Match exact accounting formulas first so thinking is never counted twice.
    if (input + output + thinking === total) {
      return {
        kind: 'ok',
        total,
        input,
        output,
        thinking,
        other: 0,
        cached,
        thinkingFolded: false,
      };
    }
    if (input + output + thinking + cached === total) {
      return {
        kind: 'ok',
        total,
        input,
        output,
        thinking,
        other: cached,
        cached,
        thinkingFolded: false,
      };
    }
    if (input + output === total) {
      const thk = Math.min(thinking, output);
      return {
        kind: 'ok',
        total,
        input,
        output: Math.max(0, output - thk),
        thinking: thk,
        other: 0,
        cached,
        thinkingFolded: thk > 0,
      };
    }
    if (input + output + cached === total) {
      const thk = Math.min(thinking, output);
      return {
        kind: 'ok',
        total,
        input,
        output: Math.max(0, output - thk),
        thinking: thk,
        other: cached,
        cached,
        thinkingFolded: thk > 0,
      };
    }
    if (input + output + thinking < total) {
      return {
        kind: 'ok',
        total,
        input,
        output,
        thinking,
        other: total - (input + output + thinking),
        cached,
        thinkingFolded: false,
      };
    }
    const thk = Math.min(thinking, output);
    const outAdj = Math.max(0, output - thk);
    const base = input + outAdj + thk;
    return {
      kind: 'ok',
      total,
      input,
      output: outAdj,
      thinking: thk,
      other: Math.max(0, total - base),
      cached,
      thinkingFolded: thk > 0,
    };
  }

  // total is 0 while component fields are positive: avoid double-counting thinking if it fits inside output
  const thk = Math.min(thinking, output);
  const thinkingFolded = thinking > 0 && thinking <= output;
  const outAdj = thinkingFolded ? Math.max(0, output - thk) : output;
  const thkAdj = thinkingFolded ? thk : thinking;
  return {
    kind: 'ok',
    total: input + outAdj + thkAdj,
    input,
    output: outAdj,
    thinking: thkAdj,
    other: 0,
    cached,
    thinkingFolded,
  };
}

function isTerminal(status: Status): status is TerminalStatus {
  return TERMINAL_STATUSES.has(status);
}

function getRunTimestamp(run: Run): number | null {
  if (typeof run.end === 'number' && Number.isFinite(run.end) && run.end > 0) {
    return run.end;
  }
  if (
    typeof run.start === 'number' &&
    Number.isFinite(run.start) &&
    run.start > 0
  ) {
    return run.start;
  }
  return null;
}

function getDurationSeconds(run: Run): number | null {
  if (
    typeof run.end === 'number' &&
    Number.isFinite(run.end) &&
    typeof run.start === 'number' &&
    Number.isFinite(run.start) &&
    run.end >= run.start
  ) {
    return (run.end - run.start) / 1000;
  }
  return null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid];
  if (hi === undefined) return null;
  if (sorted.length % 2 === 1) return hi;
  const lo = sorted[mid - 1];
  if (lo === undefined) return hi;
  return (lo + hi) / 2;
}

function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  if (n < 10_000_000) {
    return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

function fmtExact(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 10) return `${seconds.toFixed(1).replace(/\.0$/, '')}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) {
    let mins = Math.floor(seconds / 60);
    let secs = Math.round(seconds % 60);
    if (secs === 60) {
      mins += 1;
      secs = 0;
    }
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return `${hrs}h ${mins}m`;
}

function fmtDateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtModelLabel(model: Model): string {
  if (model === 'helium') return 'Helium';
  if (model === 'opus') return 'Opus';
  if (model === 'codex') return 'Codex';
  if (model === 'claude') return 'Claude';
  return 'Google';
}

function startOfHour(ms: number): number {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay();
  const diff = (day + 6) % 7; // Monday start
  d.setDate(d.getDate() - diff);
  return d.getTime();
}

function nextBucketStart(ms: number, granularity: Granularity): number {
  if (granularity === 'hour') return ms + HOUR_MS;
  const d = new Date(ms);
  d.setDate(d.getDate() + (granularity === 'week' ? 7 : 1));
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function fmtBucketAxis(ms: number, granularity: Granularity): string {
  const d = new Date(ms);
  if (granularity === 'hour') {
    return `${String(d.getHours()).padStart(2, '0')}:00`;
  }
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function fmtBucketDetail(
  start: number,
  end: number,
  granularity: Granularity,
): string {
  const s = new Date(start);
  if (granularity === 'hour') {
    const e = new Date(end);
    const day = s.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    const sh = `${String(s.getHours()).padStart(2, '0')}:00`;
    const eh = `${String(e.getHours()).padStart(2, '0')}:00`;
    return `${day}, ${sh}–${eh}`;
  }
  if (granularity === 'week') {
    const sLabel = s.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    const eLabel = new Date(end - 1).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    return `${sLabel} – ${eLabel}`;
  }
  return s.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function niceScale(maxValue: number): { top: number; ticks: number[] } {
  if (maxValue <= 0) {
    return { top: 4, ticks: [0, 2, 4] };
  }
  const targetIntervals = 4;
  const rawStep = maxValue / targetIntervals;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const normalized = rawStep / magnitude;
  let niceFactor = 10;
  if (normalized <= 1) niceFactor = 1;
  else if (normalized <= 2) niceFactor = 2;
  else if (normalized <= 2.5) niceFactor = 2.5;
  else if (normalized <= 5) niceFactor = 5;
  const step = niceFactor * magnitude;
  const top = Math.ceil(maxValue / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step * 0.001; v += step) {
    ticks.push(Math.round(v));
  }
  return { top, ticks };
}

function StatusBadge({ status }: { status: TerminalStatus }) {
  if (status === 'success') {
    return (
      <span className="oa-status-pill oa-status-success">
        <CheckCircle2 size={13} aria-hidden="true" />
        Success
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="oa-status-pill oa-status-failed">
        <XCircle size={13} aria-hidden="true" />
        Failed
      </span>
    );
  }
  if (status === 'interrupted') {
    return (
      <span className="oa-status-pill oa-status-interrupted">
        <AlertTriangle size={13} aria-hidden="true" />
        Interrupted
      </span>
    );
  }
  return (
    <span className="oa-status-pill oa-status-cancelled">
      <Ban size={13} aria-hidden="true" />
      Cancelled
    </span>
  );
}

export default function Analytics({
  runs,
  projects,
  astra,
  inspect,
}: {
  runs: Run[];
  projects?: Project[];
  astra?: Astra;
  inspect: (id: string) => void;
}) {
  const [range, setRange] = useState<TimeRange>('all');
  const [now, setNow] = useState<number>(() => Date.now());
  const [selectedCohort, setSelectedCohort] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);
  const chartWrapRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState<number>(720);

  const handleRangeChange = (next: TimeRange) => {
    setRange(next);
    setNow(Date.now());
    setHoveredIdx(null);
    setPinnedIdx(null);
  };

  const { terminalRuns, excludedActiveCount } = useMemo(() => {
    const terminal: Run[] = [];
    let excluded = 0;
    for (const run of runs) {
      if (isTerminal(run.status)) {
        terminal.push(run);
      } else {
        excluded += 1;
      }
    }
    return { terminalRuns: terminal, excludedActiveCount: excluded };
  }, [runs]);

  const scopedRuns = useMemo(() => {
    if (range === 'all') return terminalRuns;
    const cutoff = now - (range === '24h' ? DAY_MS : WEEK_MS);
    return terminalRuns.filter((run) => {
      const ts = getRunTimestamp(run);
      return ts !== null && ts >= cutoff;
    });
  }, [terminalRuns, range, now]);

  const parsedByRun = useMemo(() => {
    const map = new Map<string, ParsedUsage>();
    for (const run of scopedRuns) {
      map.set(run.id, parseUsage(run.usage));
    }
    return map;
  }, [scopedRuns]);

  const summary = useMemo(() => {
    let totalTokens = 0;
    let input = 0;
    let output = 0;
    let thinking = 0;
    let other = 0;
    let knownCount = 0;
    let zeroCount = 0;
    let missingCount = 0;
    let successCount = 0;
    const durations: number[] = [];

    for (const run of scopedRuns) {
      if (run.status === 'success') successCount += 1;
      const dur = getDurationSeconds(run);
      if (dur !== null) durations.push(dur);

      const u = parsedByRun.get(run.id);
      if (!u || u.kind === 'missing') {
        missingCount += 1;
      } else {
        knownCount += 1;
        if (u.kind === 'zero') zeroCount += 1;
        totalTokens += u.total;
        input += u.input;
        output += u.output;
        thinking += u.thinking;
        other += u.other;
      }
    }

    const totalRuns = scopedRuns.length;
    const successRate =
      totalRuns > 0 ? Math.round((successCount / totalRuns) * 100) : 0;
    const avgTokens = knownCount > 0 ? totalTokens / knownCount : null;
    return {
      totalRuns,
      successCount,
      successRate,
      medianSeconds: median(durations),
      knownCount,
      zeroCount,
      missingCount,
      totalTokens,
      input,
      output,
      thinking,
      other,
      avgTokens,
    };
  }, [scopedRuns, parsedByRun]);

  const hasChart = scopedRuns.length > 0 && summary.knownCount > 0;

  useEffect(() => {
    if (!hasChart) return;
    const el = chartWrapRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(280, Math.floor(el.getBoundingClientRect().width));
      setChartWidth((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasChart]);

  const chartData = useMemo(() => {
    if (scopedRuns.length === 0) {
      return {
        granularity: (range === '24h' ? 'hour' : 'day') as Granularity,
        buckets: [] as Bucket[],
        hasOther: false,
        maxTotal: 0,
      };
    }

    let granularity: Granularity = 'day';
    let firstStart = 0;
    let lastStart = 0;

    if (range === '24h') {
      granularity = 'hour';
      lastStart = startOfHour(now);
      firstStart = lastStart - 23 * HOUR_MS;
    } else if (range === '7d') {
      granularity = 'day';
      lastStart = startOfDay(now);
      const startDate = new Date(lastStart);
      startDate.setDate(startDate.getDate() - 6);
      startDate.setHours(0, 0, 0, 0);
      firstStart = startDate.getTime();
    } else {
      let minTs = Infinity;
      let maxTs = -Infinity;
      for (const run of scopedRuns) {
        const ts = getRunTimestamp(run);
        if (ts === null) continue;
        if (ts < minTs) minTs = ts;
        if (ts > maxTs) maxTs = ts;
      }
      if (!Number.isFinite(minTs) || !Number.isFinite(maxTs)) {
        return {
          granularity: 'day' as Granularity,
          buckets: [] as Bucket[],
          hasOther: false,
          maxTotal: 0,
        };
      }
      const spanMs = maxTs - minTs;
      if (spanMs <= 48 * HOUR_MS) {
        granularity = 'hour';
        firstStart = startOfHour(minTs);
        lastStart = startOfHour(maxTs);
      } else if (spanMs <= 90 * DAY_MS) {
        granularity = 'day';
        firstStart = startOfDay(minTs);
        lastStart = startOfDay(maxTs);
      } else {
        granularity = 'week';
        firstStart = startOfWeek(minTs);
        lastStart = startOfWeek(maxTs);
      }
    }

    const bucketMap = new Map<number, Bucket>();
    const buckets: Bucket[] = [];
    for (let t = firstStart; t <= lastStart; ) {
      const end = nextBucketStart(t, granularity);
      const b: Bucket = {
        key: String(t),
        start: t,
        end,
        label: fmtBucketAxis(t, granularity),
        detailLabel: fmtBucketDetail(t, end, granularity),
        runs: 0,
        knownRuns: 0,
        zeroRuns: 0,
        missingRuns: 0,
        input: 0,
        output: 0,
        thinking: 0,
        other: 0,
        total: 0,
      };
      bucketMap.set(t, b);
      buckets.push(b);
      if (end <= t) break;
      t = end;
    }

    let hasOther = false;
    let maxTotal = 0;

    for (const run of scopedRuns) {
      const ts = getRunTimestamp(run);
      if (ts === null) continue;
      const key =
        granularity === 'hour'
          ? startOfHour(ts)
          : granularity === 'day'
            ? startOfDay(ts)
            : startOfWeek(ts);
      const bucket = bucketMap.get(key);
      if (!bucket) continue;

      bucket.runs += 1;
      const u = parsedByRun.get(run.id);
      if (!u || u.kind === 'missing') {
        bucket.missingRuns += 1;
      } else {
        bucket.knownRuns += 1;
        if (u.kind === 'zero') bucket.zeroRuns += 1;
        bucket.input += u.input;
        bucket.output += u.output;
        bucket.thinking += u.thinking;
        bucket.other += u.other;
        bucket.total += u.total;
        if (u.other > 0) hasOther = true;
        if (bucket.total > maxTotal) maxTotal = bucket.total;
      }
    }

    return { granularity, buckets, hasOther, maxTotal };
  }, [scopedRuns, parsedByRun, range, now]);

  const cohorts = useMemo(() => {
    const groups = new Map<string, { model: Model; effort: Effort; runs: Run[] }>();
    for (const run of scopedRuns) {
      const key = `${run.model}:${run.effort}`;
      const existing = groups.get(key);
      if (existing) {
        existing.runs.push(run);
      } else {
        groups.set(key, { model: run.model, effort: run.effort, runs: [run] });
      }
    }

    const rows: CohortRow[] = [];
    for (const [key, group] of groups) {
      let successCount = 0;
      let knownUsageCount = 0;
      let missingUsageCount = 0;
      let zeroUsageCount = 0;
      let totalTokens = 0;
      const durations: number[] = [];

      for (const run of group.runs) {
        if (run.status === 'success') successCount += 1;
        const dur = getDurationSeconds(run);
        if (dur !== null) durations.push(dur);

        const u = parsedByRun.get(run.id);
        if (!u || u.kind === 'missing') {
          missingUsageCount += 1;
        } else {
          knownUsageCount += 1;
          if (u.kind === 'zero') zeroUsageCount += 1;
          totalTokens += u.total;
        }
      }

      const count = group.runs.length;
      rows.push({
        key,
        model: group.model,
        effort: group.effort,
        runs: group.runs,
        count,
        successCount,
        successRate: count > 0 ? Math.round((successCount / count) * 100) : 0,
        medianSeconds: median(durations),
        knownUsageCount,
        missingUsageCount,
        zeroUsageCount,
        totalTokens,
        avgTokens: knownUsageCount > 0 ? totalTokens / knownUsageCount : null,
      });
    }

    rows.sort((a, b) => {
      const mDiff = MODEL_ORDER[a.model] - MODEL_ORDER[b.model];
      if (mDiff !== 0) return mDiff;
      return EFFORT_ORDER[a.effort] - EFFORT_ORDER[b.effort];
    });
    return rows;
  }, [scopedRuns, parsedByRun]);

  const activeCohort = useMemo(() => {
    if (!selectedCohort) return null;
    return cohorts.find((c) => c.key === selectedCohort) ?? null;
  }, [cohorts, selectedCohort]);

  const displayedRuns = useMemo(() => {
    const source = activeCohort ? activeCohort.runs : scopedRuns;
    return [...source].sort((a, b) => {
      const tb = getRunTimestamp(b) ?? 0;
      const ta = getRunTimestamp(a) ?? 0;
      return tb - ta;
    });
  }, [activeCohort, scopedRuns]);

  const astraParsed = useMemo(() => {
    return astra ? parseUsage(astra.usage) : null;
  }, [astra]);

  const activeIdx = hoveredIdx ?? pinnedIdx;
  const activeBucket =
    activeIdx !== null ? (chartData.buckets[activeIdx] ?? null) : null;

  // Chart layout geometry (computed in real px to keep SVG text crisp)
  const svgHeight = 224;
  const padTop = 14;
  const padRight = 12;
  const padBottom = 30;
  const padLeft = 46;
  const plotWidth = Math.max(120, chartWidth - padLeft - padRight);
  const plotHeight = svgHeight - padTop - padBottom;
  const { top: yTop, ticks: yTicks } = niceScale(chartData.maxTotal);
  const bucketCount = chartData.buckets.length;
  const slotWidth = bucketCount > 0 ? plotWidth / bucketCount : plotWidth;
  const barWidth = Math.max(4, Math.min(34, slotWidth * 0.68));
  const maxXLabels = Math.max(2, Math.floor(plotWidth / 68));
  const labelStride =
    bucketCount > maxXLabels ? Math.ceil(bucketCount / maxXLabels) : 1;

  const tooltipLeft = (() => {
    if (activeIdx === null || bucketCount === 0) return 0;
    const barCenterX = padLeft + activeIdx * slotWidth + slotWidth / 2;
    const tipWidth = 228;
    const preferRight = barCenterX + 14;
    if (preferRight + tipWidth <= chartWidth - 4) return preferRight;
    return Math.max(4, barCenterX - tipWidth - 14);
  })();

  const rangeOptions: Array<{ value: TimeRange; label: string }> = [
    { value: '24h', label: 'Last 24h' },
    { value: '7d', label: '7d' },
    { value: 'all', label: 'All' },
  ];

  const granularityLabel =
    chartData.granularity === 'hour'
      ? 'Hourly'
      : chartData.granularity === 'week'
        ? 'Weekly'
        : 'Daily';

  const astraNote = astra ? (
    <aside className="oa-astra-note" aria-label="Latest Codex session totals">
      <Info size={15} className="oa-astra-icon" aria-hidden="true" />
      <div>
        <span className="oa-astra-strong">Latest Codex session</span>{' '}
        ({astra.model} · {astra.effort}
        {Number.isFinite(astra.at) && astra.at > 0
          ? `, ${fmtDateTime(astra.at)}`
          : ''}
        ):{' '}
        {astraParsed && astraParsed.kind !== 'missing' ? (
          <>
            <span className="oa-astra-strong">
              {fmtExact(astraParsed.total)} total
            </span>{' '}
            · {fmtExact(astraParsed.input)} input ·{' '}
            {fmtExact(astraParsed.output)} output ·{' '}
            {fmtExact(astraParsed.thinking)} thinking ·{' '}
            {fmtExact(astraParsed.cached)} cached
            {astraParsed.thinkingFolded ? ' (thinking excl. from output)' : ''}
          </>
        ) : (
          <span>usage missing</span>
        )}
      </div>
    </aside>
  ) : null;

  return (
    <section className="oa-root" aria-label="Run analytics">
      <style>{ANALYTICS_CSS}</style>

      <div className="oa-toolbar">
        <div className="oa-scope">
          <span className="oa-scope-pill">Terminal runs only</span>
          <span className="oa-scope-meta">
            {scopedRuns.length} {scopedRuns.length === 1 ? 'run' : 'runs'} in
            range
            {excludedActiveCount > 0
              ? ` · ${excludedActiveCount} active excluded`
              : ''}
          </span>
        </div>

        <div className="oa-ranges" role="group" aria-label="Time range">
          {rangeOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="oa-range-btn"
              aria-pressed={range === opt.value}
              onClick={() => handleRangeChange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <WorkerEfficiencyLab runs={runs} projects={projects} inspect={inspect} />

      {terminalRuns.length === 0 ? (
        <div className="oa-card oa-empty">
          <div className="oa-empty-icon">
            <BarChart3 size={18} aria-hidden="true" />
          </div>
          <h2 className="oa-empty-title">No terminal runs yet</h2>
          <p className="oa-empty-desc">
            Completed, failed, cancelled, and interrupted runs for this project
            will appear here.
            {excludedActiveCount > 0
              ? ` ${excludedActiveCount} active ${excludedActiveCount === 1 ? 'run is' : 'runs are'} currently excluded.`
              : ''}
          </p>
        </div>
      ) : scopedRuns.length === 0 ? (
        <div className="oa-card oa-empty">
          <div className="oa-empty-icon">
            <BarChart3 size={18} aria-hidden="true" />
          </div>
          <h2 className="oa-empty-title">
            No terminal runs in {range === '24h' ? 'the last 24h' : 'the last 7d'}
          </h2>
          <p className="oa-empty-desc">
            {terminalRuns.length}{' '}
            {terminalRuns.length === 1 ? 'run exists' : 'runs exist'} outside
            this window.
          </p>
          <button
            type="button"
            className="oa-chip-btn"
            onClick={() => handleRangeChange('all')}
          >
            Show all time
          </button>
        </div>
      ) : (
        <>
          <div className="oa-kpis">
            <div className="oa-kpi">
              <div className="oa-kpi-label">Terminal runs</div>
              <div className="oa-kpi-value">{summary.totalRuns}</div>
              <div className="oa-kpi-sub">
                {summary.successRate}% succeeded ({summary.successCount}/
                {summary.totalRuns})
              </div>
            </div>

            <div className="oa-kpi">
              <div className="oa-kpi-label">Total tokens</div>
              <div className="oa-kpi-value">
                {summary.knownCount === 0
                  ? '—'
                  : fmtTokens(summary.totalTokens)}
              </div>
              <div className="oa-kpi-sub">
                {summary.knownCount === 0
                  ? 'Usage missing'
                  : summary.missingCount > 0
                    ? `${summary.missingCount} missing excluded`
                    : summary.zeroCount === summary.knownCount
                      ? '0 recorded'
                      : `${fmtTokens(summary.input)} in · ${fmtTokens(summary.output)} out · ${fmtTokens(summary.thinking)} think`}
              </div>
            </div>

            <div className="oa-kpi">
              <div className="oa-kpi-label">Avg tokens / run</div>
              <div className="oa-kpi-value">
                {summary.avgTokens === null ? '—' : fmtTokens(summary.avgTokens)}
              </div>
              <div className="oa-kpi-sub">
                {summary.knownCount === 0
                  ? 'No known usage'
                  : summary.missingCount > 0
                    ? `${summary.knownCount} known · ${summary.missingCount} missing`
                    : `${summary.knownCount} with usage`}
              </div>
            </div>

            <div className="oa-kpi">
              <div className="oa-kpi-label">Median duration</div>
              <div className="oa-kpi-value">
                {fmtSeconds(summary.medianSeconds)}
              </div>
              <div className="oa-kpi-sub">Terminal run elapsed time</div>
            </div>
          </div>

          <div className="oa-card">
            <div className="oa-card-head">
              <div className="oa-title-group">
                <h2 className="oa-heading">Token usage</h2>
                <span className="oa-sub">
                  {granularityLabel} · thinking not double-counted
                </span>
              </div>

              <div className="oa-legend" aria-label="Chart series legend">
                <span className="oa-legend-item">
                  <span
                    className="oa-swatch"
                    style={{ background: SERIES_COLORS.input }}
                    aria-hidden="true"
                  />
                  Input
                </span>
                <span className="oa-legend-item">
                  <span
                    className="oa-swatch"
                    style={{ background: SERIES_COLORS.output }}
                    aria-hidden="true"
                  />
                  Output
                </span>
                <span className="oa-legend-item">
                  <span
                    className="oa-swatch"
                    style={{ background: SERIES_COLORS.thinking }}
                    aria-hidden="true"
                  />
                  Thinking
                </span>
                {chartData.hasOther && (
                  <span className="oa-legend-item">
                    <span
                      className="oa-swatch"
                      style={{ background: SERIES_COLORS.other }}
                      aria-hidden="true"
                    />
                    Other
                  </span>
                )}
              </div>
            </div>

            {summary.knownCount === 0 ? (
              <div className="oa-empty">
                <p className="oa-empty-title">Token usage missing</p>
                <p className="oa-empty-desc">
                  All {summary.totalRuns} terminal runs in this range are
                  missing token usage records.
                </p>
              </div>
            ) : (
              <div
                ref={chartWrapRef}
                className="oa-chart-wrap"
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <svg
                  className="oa-chart-svg"
                  width={chartWidth}
                  height={svgHeight}
                  viewBox={`0 0 ${chartWidth} ${svgHeight}`}
                  role="img"
                  aria-label={`${granularityLabel} stacked token usage chart across ${bucketCount} intervals`}
                >
                  {/* Y gridlines & abbreviated labels */}
                  {yTicks.map((tick) => {
                    const y = padTop + plotHeight - (tick / yTop) * plotHeight;
                    return (
                      <g key={tick}>
                        <line
                          x1={padLeft}
                          y1={y}
                          x2={chartWidth - padRight}
                          y2={y}
                          stroke="var(--edge,#e4dff0)"
                          strokeWidth={1}
                          strokeDasharray={tick === 0 ? undefined : '3 3'}
                        />
                        <text
                          x={padLeft - 8}
                          y={y + 4}
                          textAnchor="end"
                          fontSize={11}
                          fill="var(--soft,#5f5a75)"
                          style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                          {fmtTokens(tick)}
                        </text>
                      </g>
                    );
                  })}

                  {/* Bars */}
                  {chartData.buckets.map((bucket, idx) => {
                    const slotX = padLeft + idx * slotWidth;
                    const barX = slotX + (slotWidth - barWidth) / 2;
                    const isActive = activeIdx === idx;
                    const isPinned = pinnedIdx === idx;

                    const rawSum =
                      bucket.input +
                      bucket.output +
                      bucket.thinking +
                      bucket.other;
                    const scaleFactor =
                      rawSum > bucket.total && rawSum > 0
                        ? bucket.total / rawSum
                        : 1;

                    const segments: Array<{
                      key: string;
                      value: number;
                      color: string;
                    }> = [
                      {
                        key: 'input',
                        value: bucket.input * scaleFactor,
                        color: SERIES_COLORS.input,
                      },
                      {
                        key: 'output',
                        value: bucket.output * scaleFactor,
                        color: SERIES_COLORS.output,
                      },
                      {
                        key: 'thinking',
                        value: bucket.thinking * scaleFactor,
                        color: SERIES_COLORS.thinking,
                      },
                      {
                        key: 'other',
                        value: bucket.other * scaleFactor,
                        color: SERIES_COLORS.other,
                      },
                    ].filter((s) => s.value > 0);

                    let cursorY = padTop + plotHeight;
                    const ariaText = `${bucket.detailLabel}: ${bucket.runs} ${bucket.runs === 1 ? 'run' : 'runs'}, ${bucket.knownRuns === 0 && bucket.missingRuns > 0 ? 'usage missing' : `${fmtExact(bucket.total)} total tokens (${fmtExact(bucket.input)} input, ${fmtExact(bucket.output)} output, ${fmtExact(bucket.thinking)} thinking${bucket.other > 0 ? `, ${fmtExact(bucket.other)} other` : ''})`}${bucket.missingRuns > 0 ? `, ${bucket.missingRuns} missing usage` : ''}`;

                    const showXLabel =
                      idx % labelStride === 0 ||
                      (idx === bucketCount - 1 &&
                        (bucketCount - 1) % labelStride >=
                          Math.ceil(labelStride / 2));

                    return (
                      <g
                        key={bucket.key}
                        className="oa-bar-group"
                        data-active={isActive ? 'true' : 'false'}
                        role="button"
                        tabIndex={0}
                        aria-label={ariaText}
                        aria-pressed={isPinned}
                        onMouseEnter={() => setHoveredIdx(idx)}
                        onFocus={() => setHoveredIdx(idx)}
                        onBlur={() => setHoveredIdx(null)}
                        onClick={() =>
                          setPinnedIdx((prev) => (prev === idx ? null : idx))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPinnedIdx((prev) => (prev === idx ? null : idx));
                          } else if (e.key === 'Escape') {
                            setPinnedIdx(null);
                            setHoveredIdx(null);
                          }
                        }}
                      >
                        <rect
                          className="oa-bar-hit"
                          x={slotX}
                          y={padTop}
                          width={slotWidth}
                          height={plotHeight}
                          rx={4}
                        />

                        {segments.map((seg, sIdx) => {
                          const h = Math.max(
                            bucket.total > 0 ? 1 : 0,
                            (seg.value / yTop) * plotHeight,
                          );
                          cursorY -= h;
                          const isTop = sIdx === segments.length - 1;
                          return (
                            <rect
                              key={seg.key}
                              x={barX}
                              y={cursorY}
                              width={barWidth}
                              height={h}
                              fill={seg.color}
                              rx={isTop ? Math.min(3, barWidth / 2) : 0}
                            />
                          );
                        })}

                        {/* Subtle baseline dot for runs with explicit 0 or missing usage */}
                        {bucket.runs > 0 && bucket.total === 0 && (
                          <rect
                            x={barX}
                            y={padTop + plotHeight - 3}
                            width={barWidth}
                            height={3}
                            rx={1.5}
                            fill={
                              bucket.knownRuns > 0 ? '#20a37c' : 'var(--edge,#cfc7e0)'
                            }
                          />
                        )}

                        {showXLabel && (
                          <text
                            x={slotX + slotWidth / 2}
                            y={svgHeight - 10}
                            textAnchor="middle"
                            fontSize={11}
                            fill="var(--soft,#5f5a75)"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                          >
                            {bucket.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {activeBucket && (
                  <div
                    className="oa-tooltip"
                    style={{ left: tooltipLeft }}
                    aria-hidden="true"
                  >
                    <div className="oa-tooltip-title">
                      <span>{activeBucket.detailLabel}</span>
                      <span className="oa-tooltip-runs">
                        {activeBucket.runs}{' '}
                        {activeBucket.runs === 1 ? 'run' : 'runs'}
                      </span>
                    </div>

                    {activeBucket.runs === 0 ? (
                      <div className="oa-tooltip-note">No terminal runs</div>
                    ) : activeBucket.knownRuns === 0 ? (
                      <div className="oa-tooltip-note">
                        Usage missing ({activeBucket.missingRuns}{' '}
                        {activeBucket.missingRuns === 1 ? 'run' : 'runs'})
                      </div>
                    ) : (
                      <>
                        <div className="oa-tooltip-row">
                          <span className="oa-tooltip-key">
                            <span
                              className="oa-swatch"
                              style={{ background: SERIES_COLORS.input }}
                            />
                            Input
                          </span>
                          <span className="oa-tooltip-val">
                            {fmtExact(activeBucket.input)}
                          </span>
                        </div>
                        <div className="oa-tooltip-row">
                          <span className="oa-tooltip-key">
                            <span
                              className="oa-swatch"
                              style={{ background: SERIES_COLORS.output }}
                            />
                            Output
                          </span>
                          <span className="oa-tooltip-val">
                            {fmtExact(activeBucket.output)}
                          </span>
                        </div>
                        <div className="oa-tooltip-row">
                          <span className="oa-tooltip-key">
                            <span
                              className="oa-swatch"
                              style={{ background: SERIES_COLORS.thinking }}
                            />
                            Thinking
                          </span>
                          <span className="oa-tooltip-val">
                            {fmtExact(activeBucket.thinking)}
                          </span>
                        </div>
                        {activeBucket.other > 0 && (
                          <div className="oa-tooltip-row">
                            <span className="oa-tooltip-key">
                              <span
                                className="oa-swatch"
                                style={{ background: SERIES_COLORS.other }}
                              />
                              Other
                            </span>
                            <span className="oa-tooltip-val">
                              {fmtExact(activeBucket.other)}
                            </span>
                          </div>
                        )}
                        <div className="oa-tooltip-row oa-tooltip-total">
                          <span>Total</span>
                          <span>{fmtExact(activeBucket.total)}</span>
                        </div>
                        {(activeBucket.missingRuns > 0 ||
                          activeBucket.zeroRuns > 0) && (
                          <div className="oa-tooltip-note">
                            {activeBucket.zeroRuns > 0
                              ? `${activeBucket.zeroRuns} zero usage`
                              : ''}
                            {activeBucket.zeroRuns > 0 &&
                            activeBucket.missingRuns > 0
                              ? ' · '
                              : ''}
                            {activeBucket.missingRuns > 0
                              ? `${activeBucket.missingRuns} missing usage`
                              : ''}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Inline breakdown strip (always available on tap/pin & mobile) */}
                {activeBucket && (pinnedIdx !== null || chartWidth <= 640) && (
                  <div className="oa-pin-bar" role="status" aria-live="polite">
                    <div className="oa-pin-items">
                      <strong>{activeBucket.detailLabel}</strong>
                      <span className="oa-sub">
                        {activeBucket.runs}{' '}
                        {activeBucket.runs === 1 ? 'run' : 'runs'}
                      </span>
                      {activeBucket.runs === 0 ? (
                        <span className="oa-sub">No terminal runs</span>
                      ) : activeBucket.knownRuns === 0 ? (
                        <span className="oa-sub">Usage missing</span>
                      ) : (
                        <>
                          <span>
                            In <strong>{fmtExact(activeBucket.input)}</strong>
                          </span>
                          <span>
                            Out <strong>{fmtExact(activeBucket.output)}</strong>
                          </span>
                          <span>
                            Think{' '}
                            <strong>{fmtExact(activeBucket.thinking)}</strong>
                          </span>
                          {activeBucket.other > 0 && (
                            <span>
                              Other{' '}
                              <strong>{fmtExact(activeBucket.other)}</strong>
                            </span>
                          )}
                          <span>
                            Total{' '}
                            <strong>{fmtExact(activeBucket.total)}</strong>
                          </span>
                          {activeBucket.missingRuns > 0 && (
                            <span className="oa-sub">
                              ({activeBucket.missingRuns} missing)
                            </span>
                          )}
                          {activeBucket.zeroRuns > 0 && (
                            <span className="oa-sub">
                              ({activeBucket.zeroRuns} zero)
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    {pinnedIdx !== null && (
                      <button
                        type="button"
                        className="oa-chip-btn"
                        aria-label="Clear selected interval"
                        onClick={() => {
                          setPinnedIdx(null);
                          setHoveredIdx(null);
                        }}
                      >
                        <X size={12} aria-hidden="true" />
                        Clear
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="oa-card">
            <div className="oa-card-head">
              <div className="oa-title-group">
                <h2 className="oa-heading">Model &amp; effort</h2>
                <span className="oa-sub">Click a row to filter runs</span>
              </div>
              {activeCohort && (
                <button
                  type="button"
                  className="oa-chip-btn"
                  onClick={() => setSelectedCohort(null)}
                >
                  <X size={12} aria-hidden="true" />
                  Clear filter
                </button>
              )}
            </div>

            <div className="oa-table-wrap">
              <table className="oa-table">
                <thead>
                  <tr>
                    <th scope="col">Model / Effort</th>
                    <th scope="col" className="oa-num">
                      Runs
                    </th>
                    <th scope="col" className="oa-num">
                      Success
                    </th>
                    <th scope="col" className="oa-num">
                      Median
                    </th>
                    <th scope="col" className="oa-num">
                      Avg tokens
                    </th>
                    <th scope="col" className="oa-num">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cohorts.map((row) => {
                    const isSelected = activeCohort?.key === row.key;
                    const rateClass =
                      row.successRate >= 80
                        ? 'oa-rate-good'
                        : row.successRate >= 50
                          ? 'oa-rate-mid'
                          : 'oa-rate-low';

                    return (
                      <tr
                        key={row.key}
                        className="oa-row-clickable"
                        data-selected={isSelected ? 'true' : 'false'}
                        onClick={() =>
                          setSelectedCohort((prev) =>
                            prev === row.key ? null : row.key,
                          )
                        }
                      >
                        <td>
                          <button
                            type="button"
                            className="oa-cohort-btn"
                            aria-pressed={isSelected}
                            aria-label={`Filter runs by ${fmtModelLabel(row.model)} ${row.effort} (${row.count} runs)`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCohort((prev) =>
                                prev === row.key ? null : row.key,
                              );
                            }}
                          >
                            <span
                              className={`oa-model-badge oa-${row.model}`}
                            >
                              {fmtModelLabel(row.model)}
                            </span>
                            <span className="oa-effort-text">{row.effort}</span>
                          </button>
                        </td>
                        <td className="oa-num">
                          {row.count}
                          {row.missingUsageCount > 0 && (
                            <span className="oa-cell-sub">
                              {row.missingUsageCount} no usage
                            </span>
                          )}
                        </td>
                        <td className="oa-num">
                          <span className={rateClass}>{row.successRate}%</span>
                          <span className="oa-cell-sub">
                            {row.successCount}/{row.count}
                          </span>
                        </td>
                        <td
                          className="oa-num"
                          title={
                            row.medianSeconds !== null
                              ? `${Math.round(row.medianSeconds)}s exact`
                              : 'No duration data'
                          }
                        >
                          {fmtSeconds(row.medianSeconds)}
                        </td>
                        <td className="oa-num">
                          {row.avgTokens === null ? (
                            <span
                              className="oa-missing-tag"
                              title="Token usage missing for all runs in this group"
                            >
                              Missing
                            </span>
                          ) : (
                            fmtTokens(row.avgTokens)
                          )}
                        </td>
                        <td className="oa-num">
                          {row.knownUsageCount === 0 ? (
                            <span className="oa-sub">—</span>
                          ) : (
                            <>
                              {fmtTokens(row.totalTokens)}
                              {row.missingUsageCount > 0 && (
                                <span
                                  className="oa-cell-sub"
                                  title={`${row.missingUsageCount} run(s) excluded due to missing usage`}
                                >
                                  partial
                                </span>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="oa-card">
            <div className="oa-card-head">
              <div className="oa-title-group">
                <h2 className="oa-heading">
                  {activeCohort
                    ? `${fmtModelLabel(activeCohort.model)} · ${activeCohort.effort}`
                    : 'Runs in range'}
                </h2>
                <span className="oa-sub">
                  {displayedRuns.length}{' '}
                  {displayedRuns.length === 1 ? 'run' : 'runs'}
                </span>
              </div>
              {activeCohort && (
                <button
                  type="button"
                  className="oa-chip-btn"
                  onClick={() => setSelectedCohort(null)}
                >
                  Show all
                </button>
              )}
            </div>

            <div className="oa-runs-list">
              {displayedRuns.map((run) => {
                const u = parsedByRun.get(run.id);
                const ts = getRunTimestamp(run);
                const dur = getDurationSeconds(run);
                return (
                  <div key={run.id} className="oa-run-row">
                    <StatusBadge status={run.status as TerminalStatus} />
                    <div className="oa-run-main">
                      <div className="oa-run-name" title={run.name}>
                        {run.name}
                      </div>
                      <div className="oa-run-time">
                        {ts !== null ? fmtDateTime(ts) : '—'}
                      </div>
                    </div>
                    <span className="oa-run-meta">
                      {fmtModelLabel(run.model)} · {run.effort}
                    </span>
                    <span className="oa-run-num" title="Elapsed duration">
                      {fmtSeconds(dur)}
                    </span>
                    <span className="oa-run-num">
                      {!u || u.kind === 'missing' ? (
                        <span
                          className="oa-missing-tag"
                          title="Usage data missing"
                        >
                          Missing
                        </span>
                      ) : u.kind === 'zero' ? (
                        <span title="0 tokens recorded">0</span>
                      ) : (
                        <span
                          title={`${fmtExact(u.total)} total (${fmtExact(u.input)} in · ${fmtExact(u.output)} out · ${fmtExact(u.thinking)} think${u.other > 0 ? ` · ${fmtExact(u.other)} other` : ''})`}
                        >
                          {fmtTokens(u.total)}
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      className="oa-inspect-btn"
                      aria-label={`Inspect ${run.name}`}
                      onClick={() => inspect(run.id)}
                    >
                      Inspect
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {astraNote}
    </section>
  );
}
