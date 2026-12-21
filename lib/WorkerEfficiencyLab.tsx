'use client';

import { useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import type { Effort, Model, Project, Run } from './types';
import {
  ALL_PROJECTS,
  computeWorkerEfficiency,
  describeTokensPerSuccessStatus,
  formatDeltaLatency,
  formatDeltaPp,
  formatDeltaRuns,
  formatDeltaTokensPerSuccess,
  formatDurationSeconds,
  formatRatePercent,
  formatTokensCompact,
  type ContributingRun,
  type EfficiencyWindowDays,
  type EffortComparisonVerdict,
  type HeliumEffortComparison,
  type PeriodMetrics,
  type TerminalRunStatus,
} from './workerEfficiency';

export interface WorkerEfficiencyLabProps {
  runs: Run[];
  projects?: Project[];
  inspect: (id: string) => void;
  defaultExpanded?: boolean;
  defaultWindowDays?: EfficiencyWindowDays;
  now?: number;
}

type RunPeriodFilter = 'all' | 'current' | 'previous';

const EFFICIENCY_LAB_CSS = `
.wel-root,
.wel-root *,
.wel-root *::before,
.wel-root *::after {
  box-sizing: border-box;
}

.wel-root {
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 14px;
  color: var(--copy,var(--ink,#110e1f));
  font-size: 13px;
  line-height: 1.45;
  overflow: hidden;
  --wel-good: var(--ok,#127455);
  --wel-good-bg: var(--ok-bg,#e5f6ef);
  --wel-warn: var(--warn,#925410);
  --wel-warn-bg: var(--warn-bg,#fff3dc);
  --wel-bad: var(--err,#a93226);
  --wel-bad-bg: var(--err-bg,#fdeceb);
  --wel-neutral-bg: #edeaf4;
}

[data-theme='dark'] .wel-root {
  --wel-good: var(--ok,#5dd9ad);
  --wel-good-bg: var(--ok-bg,#102a24);
  --wel-warn: var(--warn,#f2ba5c);
  --wel-warn-bg: var(--warn-bg,#2c2010);
  --wel-bad: var(--err,#f58a8a);
  --wel-bad-bg: var(--err-bg,#33181e);
  --wel-neutral-bg: #201c34;
}

.wel-root button {
  appearance: none;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.wel-root button:focus-visible,
.wel-root select:focus-visible {
  outline: 2px solid var(--purple-solid,#a334fc);
  outline-offset: 2px;
}

.wel-root .wel-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 16px;
  text-align: left;
  transition: background-color 120ms ease;
}

.wel-root .wel-toggle:hover {
  background: color-mix(in srgb,var(--lav,#f2e7ff) 32%,transparent);
}

.wel-toggle-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.wel-icon-badge {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--lav,#f2e7ff);
  color: var(--purple,#7214be);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.wel-title {
  margin: 0;
  font-family: 'Manrope Variable', 'Manrope', sans-serif;
  font-size: 14px;
  font-weight: 700;
  color: var(--copy,var(--ink,#110e1f));
  white-space: nowrap;
}

.wel-summary-chip {
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wel-toggle-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.wel-sample-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--wel-warn-bg);
  color: var(--wel-warn);
  white-space: nowrap;
}

.wel-chevron {
  color: var(--soft,var(--muted,#5f5a75));
  transition: transform 150ms ease;
}

.wel-toggle[aria-expanded='true'] .wel-chevron {
  transform: rotate(180deg);
}

.wel-body {
  border-top: 1px solid var(--edge,var(--line,#e4dff0));
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wel-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.wel-control-group {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.wel-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--bg,#f7f5fc);
}

.wel-root .wel-seg-btn {
  padding: 5px 10px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 500;
  color: var(--soft,var(--muted,#5f5a75));
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.wel-root .wel-seg-btn:hover {
  color: var(--copy,var(--ink,#110e1f));
}

.wel-root .wel-seg-btn[aria-pressed='true'] {
  background: var(--panel,#ffffff);
  color: var(--purple,#7214be);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(12, 12, 26, 0.14);
}

.wel-select-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.wel-select-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--soft,var(--muted,#5f5a75));
}

.wel-select {
  height: 32px;
  max-width: 220px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--panel,#ffffff);
  color: var(--copy,var(--ink,#110e1f));
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.wel-meta {
  font-size: 12px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.wel-caveat {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--wel-warn-bg);
  color: var(--wel-warn);
  font-size: 12px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}

.wel-caveat svg {
  flex-shrink: 0;
  margin-top: 2px;
}

.wel-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.wel-kpi {
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 11px;
  padding: 11px 13px;
  background: var(--panel,#ffffff);
  min-width: 0;
}

.wel-kpi-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--soft,var(--muted,#5f5a75));
  text-transform: uppercase;
  letter-spacing: 0.03em;
  margin-bottom: 3px;
}

.wel-kpi-val {
  font-family: 'Manrope Variable', 'Manrope', sans-serif;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--copy,var(--ink,#110e1f));
  font-variant-numeric: tabular-nums;
}

.wel-kpi-sub {
  margin-top: 3px;
  font-size: 11px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.wel-delta {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.wel-delta-good {
  color: var(--wel-good);
}

.wel-delta-bad {
  color: var(--wel-bad);
}

.wel-delta-neutral {
  color: var(--soft,var(--muted,#5f5a75));
}

.wel-insights {
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 11px;
  padding: 10px 13px;
  background: var(--bg,#f7f5fc);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wel-insights-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--soft,var(--muted,#5f5a75));
}

.wel-insight-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.wel-insight-pair {
  font-weight: 600;
  color: var(--copy,var(--ink,#110e1f));
}

.wel-insight-metrics {
  color: var(--soft,var(--muted,#5f5a75));
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.wel-verdict-tag {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.wel-verdict-good {
  background: var(--wel-good-bg);
  color: var(--wel-good);
}

.wel-verdict-warn {
  background: var(--wel-warn-bg);
  color: var(--wel-warn);
}

.wel-verdict-bad {
  background: var(--wel-bad-bg);
  color: var(--wel-bad);
}

.wel-verdict-neutral {
  background: var(--wel-neutral-bg);
  color: var(--soft,var(--muted,#5f5a75));
}

.wel-table-wrap {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 11px;
}

.wel-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.wel-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--soft,var(--muted,#5f5a75));
  padding: 9px 11px;
  border-bottom: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--bg,#f7f5fc);
  white-space: nowrap;
}

.wel-table th.wel-num,
.wel-table td.wel-num {
  text-align: right;
}

.wel-table td {
  padding: 10px 11px;
  border-bottom: 1px solid color-mix(in srgb,var(--edge,var(--line,#e4dff0)) 70%,transparent);
  vertical-align: top;
  white-space: nowrap;
}

.wel-table tbody tr:last-child td {
  border-bottom: none;
}

.wel-table tbody tr.wel-row {
  cursor: pointer;
}

.wel-table tbody tr.wel-row:hover td {
  background: color-mix(in srgb,var(--lav,#f2e7ff) 32%,transparent);
}

.wel-table tbody tr[data-selected='true'] td {
  background: var(--lav,#f2e7ff);
}

.wel-root .wel-cohort-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  text-align: left;
  padding: 1px 2px;
  border-radius: 6px;
}

.wel-model-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--wel-neutral-bg);
  color: var(--copy,var(--ink,#110e1f));
}

.wel-model-helium {
  background: var(--lav,#f2e7ff);
  color: var(--purple,#7214be);
}

.wel-model-opus {
  background: var(--wel-good-bg);
  color: var(--wel-good);
}

.wel-effort {
  font-weight: 600;
  color: var(--copy,var(--ink,#110e1f));
}

.wel-cell-main {
  font-weight: 600;
  color: var(--copy,var(--ink,#110e1f));
}

.wel-cell-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--soft,var(--muted,#5f5a75));
  font-weight: 400;
}

.wel-tag-missing {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--wel-neutral-bg);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  color: var(--soft,var(--muted,#5f5a75));
  font-size: 11px;
  font-weight: 500;
}

.wel-runs-panel {
  border: 1px solid var(--edge,var(--line,#e4dff0));
  border-radius: 11px;
  padding: 12px 14px;
  background: var(--bg,#f7f5fc);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wel-runs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
}

.wel-runs-title {
  margin: 0;
  font-family: 'Manrope Variable', 'Manrope', sans-serif;
  font-size: 13px;
  font-weight: 700;
  color: var(--copy,var(--ink,#110e1f));
}

.wel-runs-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.wel-root .wel-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--panel,#ffffff);
  color: var(--copy,var(--ink,#110e1f));
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}

.wel-root .wel-chip-btn:hover {
  border-color: var(--purple-solid,#a334fc);
  color: var(--purple,#7214be);
}

.wel-run-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--edge,var(--line,#e4dff0));
}

.wel-run-row {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto auto;
  align-items: center;
  gap: 10px;
  padding: 9px 2px;
  border-bottom: 1px solid color-mix(in srgb,var(--edge,var(--line,#e4dff0)) 70%,transparent);
  font-size: 12px;
}

.wel-run-row:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.wel-period-pill {
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  background: var(--panel,#ffffff);
  border: 1px solid var(--edge,var(--line,#e4dff0));
  color: var(--soft,var(--muted,#5f5a75));
  white-space: nowrap;
}

.wel-period-current {
  background: var(--lav,#f2e7ff);
  border-color: transparent;
  color: var(--purple,#7214be);
}

.wel-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.wel-status-success {
  background: var(--wel-good-bg);
  color: var(--wel-good);
}

.wel-status-failed {
  background: var(--wel-bad-bg);
  color: var(--wel-bad);
}

.wel-status-interrupted {
  background: var(--wel-warn-bg);
  color: var(--wel-warn);
}

.wel-status-cancelled {
  background: var(--wel-neutral-bg);
  color: var(--soft,var(--muted,#5f5a75));
}

.wel-run-main {
  min-width: 0;
}

.wel-run-name {
  font-weight: 600;
  color: var(--copy,var(--ink,#110e1f));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wel-run-time {
  font-size: 11px;
  color: var(--soft,var(--muted,#5f5a75));
  font-variant-numeric: tabular-nums;
}

.wel-run-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--copy,var(--ink,#110e1f));
}

.wel-root .wel-inspect-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid var(--edge,var(--line,#e4dff0));
  background: var(--panel,#ffffff);
  color: var(--purple,#7214be);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}

.wel-root .wel-inspect-btn:hover {
  background: var(--lav,#f2e7ff);
}

.wel-empty {
  padding: 24px 14px;
  text-align: center;
  color: var(--soft,var(--muted,#5f5a75));
  border: 1px dashed var(--edge,var(--line,#e4dff0));
  border-radius: 11px;
}

.wel-empty-title {
  margin: 0 0 4px;
  font-weight: 700;
  color: var(--copy,var(--ink,#110e1f));
  font-size: 13px;
}

.wel-empty-desc {
  margin: 0;
  font-size: 12px;
}

.wel-footnote {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 11.5px;
  color: var(--soft,var(--muted,#5f5a75));
  line-height: 1.45;
}

.wel-footnote svg {
  flex-shrink: 0;
  margin-top: 2px;
}

@media (max-width: 900px) {
  .wel-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .wel-run-row {
    grid-template-columns: auto auto minmax(0, 1fr) auto;
    row-gap: 6px;
  }

  .wel-run-num {
    text-align: left;
  }
}

@media (max-width: 600px) {
  .wel-body {
    padding: 12px;
  }

  .wel-kpis {
    grid-template-columns: 1fr;
  }

  .wel-summary-chip {
    display: none;
  }
}
`;

function fmtModel(model: Model): string {
  if (model === 'helium') return 'Helium';
  if (model === 'opus') return 'Opus';
  if (model === 'codex') return 'Codex';
  if (model === 'claude') return 'Claude';
  return 'Google';
}

function fmtEffort(effort: Effort): string {
  if (effort === 'default') return 'Default';
  return effort === 'xhigh' ? 'XHigh' : effort.charAt(0).toUpperCase() + effort.slice(1);
}

function fmtDateRange(startMs: number, endMs: number): string {
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  const s = new Date(startMs).toLocaleDateString('en-US', opts);
  const e = new Date(endMs).toLocaleDateString('en-US', opts);
  return `${s} – ${e}`;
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

function verdictMeta(verdict: EffortComparisonVerdict): {
  label: string;
  className: string;
} {
  switch (verdict) {
    case 'better_and_cheaper':
      return { label: 'Higher success, lower cost', className: 'wel-verdict-good' };
    case 'higher_success_higher_cost':
      return { label: 'Higher success, higher cost', className: 'wel-verdict-warn' };
    case 'lower_or_flat_success_higher_cost':
      return { label: 'More tokens, no gain', className: 'wel-verdict-bad' };
    case 'lower_success_lower_cost':
      return { label: 'Lower success, lower cost', className: 'wel-verdict-neutral' };
    case 'flat':
      return { label: 'Roughly flat', className: 'wel-verdict-neutral' };
    case 'insufficient_data':
      return { label: 'Incomplete usage / 0 ok', className: 'wel-verdict-neutral' };
  }
}

function deltaTone(
  value: number | null,
  higherIsBetter: boolean,
  eps = 0.05,
): string {
  if (value === null || !Number.isFinite(value) || Math.abs(value) < eps) {
    return 'wel-delta-neutral';
  }
  const good = higherIsBetter ? value > 0 : value < 0;
  return good ? 'wel-delta-good' : 'wel-delta-bad';
}

function renderTokensPerSuccess(metrics: PeriodMetrics): {
  main: string;
  sub: string;
  isMissingTag: boolean;
} {
  const { tokensPerSuccess, tokensPerSuccessStatus, missingUsageCount, failedKnownTokens, zeroUsageCount, totalRuns } =
    metrics;

  if (tokensPerSuccessStatus === 'no_runs') {
    return { main: '—', sub: 'No runs', isMissingTag: false };
  }
  if (tokensPerSuccessStatus === 'no_success') {
    const parts = ['0 succeeded'];
    if (failedKnownTokens > 0) parts.push(`${formatTokensCompact(failedKnownTokens)} spent`);
    if (missingUsageCount > 0) parts.push(`${missingUsageCount} missing`);
    if (parts.length === 1) parts.push('zero denominator');
    return { main: 'N/A', sub: parts.join(' · '), isMissingTag: true };
  }
  if (tokensPerSuccessStatus === 'no_usage') {
    return { main: 'Missing', sub: 'Missing usage', isMissingTag: true };
  }

  const formatted = `${formatTokensCompact(tokensPerSuccess)}${tokensPerSuccessStatus === 'partial' ? '*' : ''}`;
  const notes: string[] = [];
  if (tokensPerSuccessStatus === 'partial') {
    notes.push(`${missingUsageCount} missing`);
  } else if (zeroUsageCount === totalRuns) {
    notes.push('0 recorded');
  }
  if (failedKnownTokens > 0) {
    notes.push(`incl. ${formatTokensCompact(failedKnownTokens)} non-ok`);
  }
  if (notes.length === 0) {
    notes.push(describeTokensPerSuccessStatus(tokensPerSuccessStatus));
  }
  return { main: formatted, sub: notes.join(' · '), isMissingTag: false };
}

function StatusBadge({ status }: { status: TerminalRunStatus }) {
  if (status === 'success') {
    return (
      <span className="wel-status-pill wel-status-success">
        <CheckCircle2 size={11} aria-hidden="true" />
        Success
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="wel-status-pill wel-status-failed">
        <XCircle size={11} aria-hidden="true" />
        Failed
      </span>
    );
  }
  if (status === 'interrupted') {
    return (
      <span className="wel-status-pill wel-status-interrupted">
        <AlertTriangle size={11} aria-hidden="true" />
        Interrupted
      </span>
    );
  }
  return (
    <span className="wel-status-pill wel-status-cancelled">
      <Ban size={11} aria-hidden="true" />
      Cancelled
    </span>
  );
}

function InsightRow({ item }: { item: HeliumEffortComparison }) {
  const verdict = verdictMeta(item.verdict);
  const parts: string[] = [];
  if (item.successRateDeltaPp !== null) {
    parts.push(`${formatDeltaPp(item.successRateDeltaPp)} success`);
  }
  if (item.tokensPerSuccessDelta !== null) {
    parts.push(
      formatDeltaTokensPerSuccess(item.tokensPerSuccessDelta, item.partialUsage),
    );
  }
  if (item.medianLatencyDeltaSeconds !== null) {
    parts.push(`${formatDeltaLatency(item.medianLatencyDeltaSeconds)} median`);
  }

  return (
    <div className="wel-insight-row">
      <span className="wel-insight-pair">
        Helium {fmtEffort(item.fromEffort)} → {fmtEffort(item.toEffort)}
      </span>
      <div className="wel-insight-metrics">
        <span>{parts.length > 0 ? parts.join(' · ') : 'Insufficient usage/success data'}</span>
        <span className={`wel-verdict-tag ${verdict.className}`}>
          {verdict.label}
        </span>
        {item.lowSample && (
          <span className="wel-sample-pill">
            n={item.fromRuns} vs {item.toRuns}
          </span>
        )}
      </div>
    </div>
  );
}

export default function WorkerEfficiencyLab({
  runs,
  projects,
  inspect,
  defaultExpanded = false,
  defaultWindowDays = 7,
  now,
}: WorkerEfficiencyLabProps) {
  const panelId = useId();
  const projectSelectId = useId();
  const runsPanelId = useId();

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [windowDays, setWindowDays] = useState<EfficiencyWindowDays>(defaultWindowDays);
  const [projectFilter, setProjectFilter] = useState<string>(ALL_PROJECTS);
  const [selectedCohortKey, setSelectedCohortKey] = useState<string | null>(null);
  const [runPeriodFilter, setRunPeriodFilter] = useState<RunPeriodFilter>('all');
  const [mountedAt] = useState<number>(() => now ?? Date.now());

  const effectiveNow = now ?? mountedAt;

  const report = useMemo(
    () =>
      computeWorkerEfficiency({
        runs,
        projects,
        windowDays,
        projectFilter,
        now: effectiveNow,
      }),
    [runs, projects, windowDays, projectFilter, effectiveNow],
  );

  const selectedCohort = useMemo(() => {
    if (!selectedCohortKey) return null;
    return report.cohorts.find((c) => c.key === selectedCohortKey) ?? null;
  }, [report.cohorts, selectedCohortKey]);

  const contributingRuns = useMemo((): ContributingRun[] => {
    if (!selectedCohort) return [];
    if (runPeriodFilter === 'current') return selectedCohort.current.runs;
    if (runPeriodFilter === 'previous') return selectedCohort.previous.runs;
    return [...selectedCohort.current.runs, ...selectedCohort.previous.runs].sort(
      (a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id),
    );
  }, [selectedCohort, runPeriodFilter]);

  const overallCur = report.overall.current;
  const overallPrev = report.overall.previous;
  const overallDelta = report.overall.deltas;
  const overallTok = renderTokensPerSuccess(overallCur);

  const summaryChipText = (() => {
    const parts: string[] = [`${windowDays}d vs prior ${windowDays}d`];
    if (overallCur.totalRuns === 0 && overallPrev.totalRuns === 0) {
      parts.push('No finished runs');
      return parts.join(' · ');
    }
    parts.push(`${overallCur.totalRuns} finished`);
    if (overallCur.successRate !== null) {
      const pp =
        overallDelta.successRatePp !== null
          ? ` (${formatDeltaPp(overallDelta.successRatePp)})`
          : '';
      parts.push(`${formatRatePercent(overallCur.successRate)} ok${pp}`);
    }
    if (overallCur.tokensPerSuccess !== null) {
      parts.push(`${overallTok.main} tok/ok`);
    } else if (overallCur.tokensPerSuccessStatus === 'no_success') {
      parts.push('0 succeeded');
    } else if (overallCur.tokensPerSuccessStatus === 'no_usage') {
      parts.push('missing usage');
    }
    return parts.join(' · ');
  })();

  const handleToggleCohort = (key: string) => {
    setSelectedCohortKey((prev) => {
      if (prev === key) return null;
      setRunPeriodFilter('all');
      return key;
    });
  };

  const hasAnyRunsInEitherPeriod = overallCur.totalRuns > 0 || overallPrev.totalRuns > 0;
  const activeFilterMissing =
    projectFilter !== ALL_PROJECTS &&
    !report.projectOptions.some((opt) => opt.id === projectFilter);

  return (
    <section className="wel-root" aria-label="Worker efficiency lab">
      <style>{EFFICIENCY_LAB_CSS}</style>

      <button
        type="button"
        className="wel-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <div className="wel-toggle-left">
          <span className="wel-icon-badge" aria-hidden="true">
            <FlaskConical size={15} />
          </span>
          <h2 className="wel-title">Worker efficiency lab</h2>
          <span className="wel-summary-chip">{summaryChipText}</span>
        </div>
        <div className="wel-toggle-right">
          {(report.overall.sampleSize.confidence === 'tiny' ||
            report.overall.sampleSize.confidence === 'small') && (
            <span className="wel-sample-pill">
              <AlertTriangle size={11} aria-hidden="true" />
              {report.overall.sampleSize.confidence === 'tiny' ? 'Small sample' : 'Moderate n'}
            </span>
          )}
          <ChevronDown size={16} className="wel-chevron" aria-hidden="true" />
        </div>
      </button>

      {expanded && (
        <div id={panelId} className="wel-body">
          <div className="wel-controls">
            <div className="wel-control-group">
              <div className="wel-seg" role="group" aria-label="Comparison window">
                {([7, 30] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    className="wel-seg-btn"
                    aria-pressed={windowDays === days}
                    onClick={() => {
                      setWindowDays(days);
                      setSelectedCohortKey(null);
                    }}
                  >
                    Last {days}d vs prior {days}d
                  </button>
                ))}
              </div>

              <div className="wel-select-wrap">
                <label htmlFor={projectSelectId} className="wel-select-label">
                  Project
                </label>
                <select
                  id={projectSelectId}
                  className="wel-select"
                  value={activeFilterMissing ? ALL_PROJECTS : projectFilter}
                  onChange={(e) => {
                    setProjectFilter(e.target.value);
                    setSelectedCohortKey(null);
                  }}
                >
                  {report.projectOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label} ({opt.totalRuns})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="wel-meta">
              <span>
                {fmtDateRange(report.bounds.currentStart + 1, report.bounds.currentEnd)} vs{' '}
                {fmtDateRange(report.bounds.previousStart + 1, report.bounds.currentStart)}
              </span>
              {report.excludedInFlightCount > 0 && (
                <span>· {report.excludedInFlightCount} in-flight excluded</span>
              )}
              {report.duplicateRunsRemoved > 0 && (
                <span>· {report.duplicateRunsRemoved} dup removed</span>
              )}
            </div>
          </div>

          {report.overall.sampleSize.message && (
            <div className="wel-caveat" role="note">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{report.overall.sampleSize.message}</span>
            </div>
          )}

          {!hasAnyRunsInEitherPeriod ? (
            <div className="wel-empty">
              <p className="wel-empty-title">No finished runs in this window</p>
              <p className="wel-empty-desc">
                No completed, failed, cancelled, or interrupted runs match the last{' '}
                {windowDays * 2} days
                {projectFilter !== ALL_PROJECTS ? ' for this project' : ''}.
                {report.excludedInFlightCount > 0
                  ? ` ${report.excludedInFlightCount} in-flight ${report.excludedInFlightCount === 1 ? 'run is' : 'runs are'} excluded.`
                  : ''}
              </p>
            </div>
          ) : (
            <>
              <div className="wel-kpis">
                <div className="wel-kpi">
                  <div className="wel-kpi-label">Finished runs</div>
                  <div className="wel-kpi-val">{overallCur.totalRuns}</div>
                  <div className="wel-kpi-sub">
                    <span>vs {overallPrev.totalRuns} prior</span>
                    <span className="wel-delta wel-delta-neutral">
                      {formatDeltaRuns(overallDelta.completedRuns)}
                    </span>
                  </div>
                </div>

                <div className="wel-kpi">
                  <div className="wel-kpi-label">Success rate</div>
                  <div className="wel-kpi-val">{formatRatePercent(overallCur.successRate)}</div>
                  <div className="wel-kpi-sub">
                    <span>
                      {overallCur.totalRuns === 0
                        ? '0 runs'
                        : `${overallCur.successCount}/${overallCur.totalRuns} ok`}
                    </span>
                    <span
                      className={`wel-delta ${deltaTone(overallDelta.successRatePp, true)}`}
                    >
                      {overallDelta.successRatePp !== null
                        ? formatDeltaPp(overallDelta.successRatePp)
                        : overallPrev.totalRuns === 0
                          ? 'no prior'
                          : '—'}
                    </span>
                  </div>
                </div>

                <div className="wel-kpi">
                  <div className="wel-kpi-label">Median latency</div>
                  <div className="wel-kpi-val">
                    {formatDurationSeconds(overallCur.medianLatencySeconds)}
                  </div>
                  <div className="wel-kpi-sub">
                    <span>
                      {overallCur.durationMissingCount > 0
                        ? `${overallCur.durationMissingCount} missing`
                        : `vs ${formatDurationSeconds(overallPrev.medianLatencySeconds)}`}
                    </span>
                    {overallDelta.medianLatencySeconds !== null && (
                      <span
                        className={`wel-delta ${deltaTone(overallDelta.medianLatencySeconds, false)}`}
                      >
                        {formatDeltaLatency(overallDelta.medianLatencySeconds)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="wel-kpi">
                  <div className="wel-kpi-label">Tokens / success</div>
                  <div className="wel-kpi-val">
                    {overallTok.isMissingTag ? (
                      <span className="wel-tag-missing">{overallTok.main}</span>
                    ) : (
                      overallTok.main
                    )}
                  </div>
                  <div className="wel-kpi-sub">
                    <span>{overallTok.sub}</span>
                    {overallDelta.tokensPerSuccess !== null && (
                      <span
                        className={`wel-delta ${deltaTone(overallDelta.tokensPerSuccess, false, 1)}`}
                      >
                        {formatDeltaTokensPerSuccess(
                          overallDelta.tokensPerSuccess,
                          overallDelta.tokensPerSuccessPartial,
                        )}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {report.heliumComparisons.length > 0 && (
                <div className="wel-insights" aria-label="Helium effort comparisons">
                  <div className="wel-insights-title">
                    Do extra Helium tokens improve outcomes? (current {windowDays}d)
                  </div>
                  {report.heliumComparisons.map((item) => (
                    <InsightRow key={item.key} item={item} />
                  ))}
                </div>
              )}

              <div className="wel-table-wrap">
                <table className="wel-table" aria-label="Worker efficiency by model and effort">
                  <thead>
                    <tr>
                      <th scope="col">Model / effort</th>
                      <th scope="col" className="wel-num">
                        Finished
                      </th>
                      <th scope="col" className="wel-num">
                        Success rate
                      </th>
                      <th scope="col" className="wel-num">
                        Median latency
                      </th>
                      <th scope="col" className="wel-num">
                        Tokens / ok (incl. failed)
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.cohorts.map((cohort) => {
                      const isSelected = selectedCohort?.key === cohort.key;
                      const tok = renderTokensPerSuccess(cohort.current);
                      const isSmall =
                        cohort.sampleSize.confidence === 'tiny' ||
                        cohort.sampleSize.confidence === 'small';
                      return (
                        <tr
                          key={cohort.key}
                          className="wel-row"
                          data-selected={isSelected ? 'true' : 'false'}
                          onClick={() => handleToggleCohort(cohort.key)}
                        >
                          <td>
                            <button
                              type="button"
                              className="wel-cohort-btn"
                              aria-expanded={isSelected}
                              aria-controls={isSelected ? runsPanelId : undefined}
                              aria-label={`${isSelected ? 'Hide' : 'Inspect'} contributing runs for ${fmtModel(cohort.model)} ${fmtEffort(cohort.effort)}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleCohort(cohort.key);
                              }}
                            >
                              <span
                                className={`wel-model-badge wel-model-${cohort.model}`}
                              >
                                {fmtModel(cohort.model)}
                              </span>
                              <span className="wel-effort">{fmtEffort(cohort.effort)}</span>
                            </button>
                            {isSmall && cohort.current.totalRuns > 0 && (
                              <span className="wel-cell-sub">
                                n={cohort.current.totalRuns} vs {cohort.previous.totalRuns} prior
                              </span>
                            )}
                          </td>

                          <td className="wel-num">
                            <span className="wel-cell-main">{cohort.current.totalRuns}</span>
                            <span className="wel-cell-sub">
                              {cohort.current.successCount} ok
                              {cohort.current.nonSuccessCount > 0
                                ? ` · ${cohort.current.nonSuccessCount} non-ok`
                                : ''}{' '}
                              ·{' '}
                              <span className="wel-delta wel-delta-neutral">
                                {formatDeltaRuns(cohort.deltas.completedRuns)}
                              </span>
                            </span>
                          </td>

                          <td className="wel-num">
                            <span className="wel-cell-main">
                              {cohort.current.totalRuns === 0
                                ? '—'
                                : formatRatePercent(cohort.current.successRate)}
                            </span>
                            <span className="wel-cell-sub">
                              {cohort.deltas.successRatePp !== null ? (
                                <span
                                  className={`wel-delta ${deltaTone(cohort.deltas.successRatePp, true)}`}
                                >
                                  {formatDeltaPp(cohort.deltas.successRatePp)}
                                </span>
                              ) : cohort.previous.totalRuns === 0 ? (
                                'no prior'
                              ) : (
                                '—'
                              )}
                            </span>
                          </td>

                          <td className="wel-num">
                            <span className="wel-cell-main">
                              {formatDurationSeconds(cohort.current.medianLatencySeconds)}
                            </span>
                            <span className="wel-cell-sub">
                              {cohort.deltas.medianLatencySeconds !== null ? (
                                <span
                                  className={`wel-delta ${deltaTone(cohort.deltas.medianLatencySeconds, false)}`}
                                >
                                  {formatDeltaLatency(cohort.deltas.medianLatencySeconds)}
                                </span>
                              ) : cohort.current.durationMissingCount > 0 ? (
                                `${cohort.current.durationMissingCount} missing`
                              ) : cohort.previous.totalRuns === 0 ? (
                                'no prior'
                              ) : (
                                '—'
                              )}
                            </span>
                          </td>

                          <td className="wel-num">
                            {tok.isMissingTag ? (
                              <span className="wel-tag-missing">{tok.main}</span>
                            ) : (
                              <span className="wel-cell-main">{tok.main}</span>
                            )}
                            <span className="wel-cell-sub">
                              {tok.sub}
                              {cohort.deltas.tokensPerSuccess !== null && (
                                <>
                                  {' · '}
                                  <span
                                    className={`wel-delta ${deltaTone(cohort.deltas.tokensPerSuccess, false, 1)}`}
                                  >
                                    {formatDeltaTokensPerSuccess(
                                      cohort.deltas.tokensPerSuccess,
                                      cohort.deltas.tokensPerSuccessPartial,
                                    )}
                                  </span>
                                </>
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {selectedCohort && (
                <div
                  id={runsPanelId}
                  className="wel-runs-panel"
                  role="region"
                  aria-label={`Contributing runs for ${fmtModel(selectedCohort.model)} ${fmtEffort(selectedCohort.effort)}`}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setSelectedCohortKey(null);
                  }}
                >
                  <div className="wel-runs-head">
                    <h3 className="wel-runs-title">
                      {fmtModel(selectedCohort.model)} · {fmtEffort(selectedCohort.effort)}{' '}
                      contributing runs ({contributingRuns.length})
                    </h3>
                    <div className="wel-runs-actions">
                      <div className="wel-seg" role="group" aria-label="Period filter">
                        {(
                          [
                            ['all', `All (${selectedCohort.current.totalRuns + selectedCohort.previous.totalRuns})`],
                            ['current', `Current (${selectedCohort.current.totalRuns})`],
                            ['previous', `Prior (${selectedCohort.previous.totalRuns})`],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            className="wel-seg-btn"
                            aria-pressed={runPeriodFilter === value}
                            onClick={() => setRunPeriodFilter(value)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="wel-chip-btn"
                        aria-label="Close contributing runs"
                        onClick={() => setSelectedCohortKey(null)}
                      >
                        <X size={12} aria-hidden="true" />
                        Close
                      </button>
                    </div>
                  </div>

                  {contributingRuns.length === 0 ? (
                    <p className="wel-empty-desc">No runs in the selected period.</p>
                  ) : (
                    <div className="wel-run-list">
                      {contributingRuns.map((run) => (
                        <div key={run.id || `${run.period}-${run.timestamp}-${run.name}`} className="wel-run-row">
                          <span
                            className={`wel-period-pill ${run.period === 'current' ? 'wel-period-current' : ''}`}
                          >
                            {run.period === 'current' ? 'Current' : 'Prior'}
                          </span>
                          <StatusBadge status={run.status} />
                          <div className="wel-run-main">
                            <div className="wel-run-name" title={run.name}>
                              {run.name}
                            </div>
                            <div className="wel-run-time">{fmtDateTime(run.timestamp)}</div>
                          </div>
                          <span className="wel-run-num">
                            {formatDurationSeconds(run.durationSeconds)}
                          </span>
                          <span className="wel-run-num">
                            {run.usage.kind === 'missing' ? (
                              <span className="wel-tag-missing">Missing</span>
                            ) : run.usage.kind === 'zero' ? (
                              '0 tok'
                            ) : (
                              `${formatTokensCompact(run.usage.total)} tok`
                            )}
                          </span>
                          <button
                            type="button"
                            className="wel-inspect-btn"
                            aria-label={`Inspect ${run.name}`}
                            onClick={() => inspect(run.id)}
                          >
                            Inspect
                            <ArrowUpRight size={12} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div className="wel-footnote">
            <Info size={13} aria-hidden="true" />
            <span>
              Non-overlapping windows: current ({fmtDateRange(report.bounds.currentStart + 1, report.bounds.currentEnd)}) vs preceding equal period. In-flight runs are excluded and duplicate run IDs are deduplicated. Tokens/ok divides known spend across all finished runs (including failed, cancelled, and interrupted) by succeeded runs; thinking/cached tokens are not double-counted. Asterisk (*) marks partial usage data where some runs lack usage records.
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
