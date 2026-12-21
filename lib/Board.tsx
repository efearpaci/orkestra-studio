'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  CircleDashed,
  Clock3,
  ExternalLink,
  FolderKanban,
  GripVertical,
  Play,
  Plus,
  RotateCcw,
  Search,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { Project, Run, Status, Task } from './types';
import { formatModelLabel, runModelId, runProvider } from './models';
import {
  DESC_MAX,
  MAX_RECENT_UNLINKED,
  MODEL_LABEL,
  STAGES,
  STATUS_LABEL,
  TITLE_MAX,
  buildWorkBoardModel,
  formatDurationMs,
  formatEffort,
  formatRelativeTime,
  formatTokensCompact,
  runDurationMs,
  type BoardFilter,
  type Stage,
} from './WorkBoardModel';

export type BoardProps = {
  tasks: Task[];
  projects: Project[];
  runs: Run[];
  save: (t: Task) => Promise<void>;
  remove: (id: string) => Promise<void>;
  launch: (t: Task) => void;
  inspect?: (id: string) => void;
  project: string;
};

type EditorState =
  | { mode: 'create'; stage: Stage }
  | { mode: 'edit'; task: Task };

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

function StatusIcon({ status }: { status: Status }) {
  switch (status) {
    case 'running':
      return <Activity size={12} aria-hidden="true" />;
    case 'queued':
      return <CircleDashed size={12} aria-hidden="true" />;
    case 'success':
      return <CheckCircle2 size={12} aria-hidden="true" />;
    case 'failed':
      return <XCircle size={12} aria-hidden="true" />;
    case 'interrupted':
      return <AlertTriangle size={12} aria-hidden="true" />;
    case 'cancelled':
      return <Ban size={12} aria-hidden="true" />;
  }
}

const BOARD_CSS = `
.okb-root,
.okb-root *,
.okb-root *::before,
.okb-root *::after {
  box-sizing: border-box;
}

.okb-root {
  --okb-surface: var(--panel, #ffffff);
  --okb-surface-subtle: var(--bg, #f7f5fc);
  --okb-col-bg: #f1edf8;
  --okb-col-over: #ebd8ff;
  --okb-card: var(--panel, #ffffff);
  --okb-card-hover: #faf7ff;
  --okb-ink: var(--ink, #110e1f);
  --okb-muted: var(--muted, #5f5a75);
  --okb-line: var(--line, #e4dff0);
  --okb-line-strong: #cec4e3;
  --okb-accent: var(--purple, #7214be);
  --okb-accent-solid: var(--purple-solid, #a334fc);
  --okb-accent-hover: var(--purple-hover, #841bdb);
  --okb-accent-soft: var(--lav, #f2e7ff);
  --okb-accent-line: var(--lav-border, #d7b4fa);
  --okb-accent-ink: #ffffff;
  --okb-ok: var(--ok, #127455);
  --okb-ok-soft: var(--ok-bg, #e5f6ef);
  --okb-ok-line: #b7e6d5;
  --okb-fail: var(--err, #a93226);
  --okb-fail-soft: var(--err-bg, #fdeceb);
  --okb-fail-line: #f2c2be;
  --okb-warn: var(--warn, #925410);
  --okb-warn-soft: var(--warn-bg, #fff3dc);
  --okb-warn-line: #f0cd96;
  --okb-neutral: #564f6e;
  --okb-neutral-soft: #edeaf4;
  --okb-neutral-line: #d6cee5;
  --okb-shadow: 0 1px 2px rgba(17, 14, 31, 0.05);
  --okb-shadow-hover: 0 4px 12px rgba(163, 52, 252, 0.14);
  --okb-display: var(--display, "Manrope Variable", "Manrope", sans-serif);
  --okb-sans: var(--sans, "Inter Variable", "Inter", system-ui, sans-serif);

  width: 100%;
  max-width: 1580px;
  margin: 0 auto;
  color: var(--okb-ink);
  font-family: var(--okb-sans);
  font-size: 13px;
  line-height: 1.4;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

[data-theme='dark'] .okb-root {
  --okb-surface: var(--panel, #131222);
  --okb-surface-subtle: var(--base, #0c0c1a);
  --okb-col-bg: #100f1e;
  --okb-col-over: #24143a;
  --okb-card: #181629;
  --okb-card-hover: #211d36;
  --okb-ink: var(--copy, #f2effa);
  --okb-muted: var(--soft, #a8a2be);
  --okb-line: var(--edge, #28233f);
  --okb-line-strong: #3b315d;
  --okb-accent: var(--purple, #cb8cff);
  --okb-accent-solid: var(--purple-solid, #a334fc);
  --okb-accent-hover: var(--purple-hover, #821ad9);
  --okb-accent-soft: var(--lav, #24143a);
  --okb-accent-line: var(--lav-border, #4d287a);
  --okb-accent-ink: #ffffff;
  --okb-ok: var(--ok, #5dd9ad);
  --okb-ok-soft: var(--ok-bg, #102a24);
  --okb-ok-line: #1f5446;
  --okb-fail: var(--err, #f58a8a);
  --okb-fail-soft: var(--err-bg, #33181e);
  --okb-fail-line: #612b38;
  --okb-warn: var(--warn, #f2ba5c);
  --okb-warn-soft: var(--warn-bg, #2c2010);
  --okb-warn-line: #5c421d;
  --okb-neutral: #bdb6d4;
  --okb-neutral-soft: #201c34;
  --okb-neutral-line: #342c50;
  --okb-shadow: 0 1px 2px rgba(0, 0, 0, 0.34);
  --okb-shadow-hover: 0 6px 16px rgba(7, 6, 17, 0.48);
}

.okb-root button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: 0;
  padding: 0;
}

.okb-root button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.okb-root button:focus-visible,
.okb-root select:focus-visible,
.okb-root input:focus-visible,
.okb-root textarea:focus-visible,
.okb-root a:focus-visible {
  outline: 2px solid var(--okb-accent);
  outline-offset: 2px;
}

.okb-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.okb-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  background: var(--okb-fail-soft);
  border: 1px solid var(--okb-fail-line);
  border-radius: 12px;
  color: var(--okb-fail);
  font-size: 13px;
}

.okb-alert-body {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.okb-alert-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  color: var(--okb-fail);
  flex-shrink: 0;
}

.okb-alert-dismiss:hover {
  background: var(--okb-fail-line);
}

/* Header & progress summary */
.okb-header {
  background: var(--okb-surface);
  border: 1px solid var(--okb-line);
  border-radius: 14px;
  padding: 12px 14px;
  box-shadow: var(--okb-shadow);
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.okb-summary-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.okb-progress-wrap {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.okb-progress-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.okb-progress-title {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  font-family: var(--okb-display);
  font-weight: 750;
  font-size: 14px;
  color: var(--okb-ink);
}

.okb-progress-pct {
  color: var(--okb-accent);
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.okb-progress-stats {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--okb-muted);
  font-variant-numeric: tabular-nums;
}

.okb-stat-dot {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.okb-stat-dot i {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  display: inline-block;
}

.okb-dot-active {
  background: var(--okb-accent);
}

.okb-dot-ok {
  background: var(--okb-ok);
}

.okb-dot-fail {
  background: var(--okb-fail);
}

.okb-unlinked-jump {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--okb-accent-soft);
  border: 1px solid var(--okb-accent-line);
  color: var(--okb-accent);
  font-size: 11px;
  font-weight: 600;
  text-decoration: none;
}

.okb-unlinked-jump-fail {
  background: var(--okb-fail-soft);
  border-color: var(--okb-fail-line);
  color: var(--okb-fail);
}

.okb-progress-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: var(--okb-neutral-soft);
  overflow: hidden;
  display: flex;
}

.okb-progress-seg {
  height: 100%;
  transition: width 220ms ease;
}

.okb-seg-done {
  background: var(--okb-ok);
}

.okb-seg-active {
  background: var(--okb-accent-solid);
}

.okb-seg-failed {
  background: var(--okb-fail);
}

.okb-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--okb-line);
}

.okb-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.okb-filter-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--okb-line);
  background: var(--okb-surface-subtle);
  color: var(--okb-muted);
  font-size: 12px;
  font-weight: 600;
  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
}

.okb-filter-btn:hover {
  border-color: var(--okb-line-strong);
  color: var(--okb-ink);
}

.okb-filter-btn-active {
  background: var(--okb-accent-soft);
  border-color: var(--okb-accent);
  color: var(--okb-accent);
}

.okb-filter-btn-fail:not(.okb-filter-btn-active) {
  border-color: var(--okb-fail-line);
  color: var(--okb-fail);
  background: var(--okb-fail-soft);
}

.okb-filter-btn-ok:not(.okb-filter-btn-active) {
  border-color: var(--okb-ok-line);
  color: var(--okb-ok);
  background: var(--okb-ok-soft);
}

.okb-filter-count {
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  opacity: 0.9;
}

.okb-toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.okb-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 190px;
}

.okb-search-icon {
  position: absolute;
  left: 9px;
  color: var(--okb-muted);
  pointer-events: none;
}

.okb-search-input {
  width: 220px;
  height: 30px;
  padding: 0 28px 0 30px;
  border-radius: 8px;
  border: 1px solid var(--okb-line);
  background: var(--okb-surface-subtle);
  color: var(--okb-ink);
  font: inherit;
  font-size: 12px;
}

.okb-search-input::placeholder {
  color: var(--okb-muted);
}

.okb-search-clear {
  position: absolute;
  right: 5px;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--okb-muted);
}

.okb-search-clear:hover {
  color: var(--okb-ink);
  background: var(--okb-line);
}

.okb-clear-link {
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  color: var(--okb-accent);
  font-size: 12px;
  font-weight: 600;
}

.okb-clear-link:hover {
  background: var(--okb-accent-soft);
}

/* Buttons */
.okb-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--okb-line);
  background: var(--okb-surface);
  color: var(--okb-ink);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.okb-btn:hover:not(:disabled) {
  border-color: var(--okb-line-strong);
  background: var(--okb-surface-subtle);
}

.okb-btn-primary {
  background: var(--okb-accent-solid);
  border-color: var(--okb-accent-solid);
  color: var(--okb-accent-ink);
}

.okb-btn-primary:hover:not(:disabled) {
  background: var(--okb-accent-hover);
  border-color: var(--okb-accent-hover);
}

.okb-btn-danger {
  color: var(--okb-fail);
  border-color: var(--okb-fail-line);
  background: var(--okb-surface);
}

.okb-btn-danger:hover:not(:disabled) {
  background: var(--okb-fail-soft);
  border-color: var(--okb-fail);
}

.okb-btn-danger-solid {
  color: #ffffff;
  border-color: #b42318;
  background: #b42318;
}

.okb-btn-danger-solid:hover:not(:disabled) {
  background: #912018;
  border-color: #912018;
}

/* Empty states */
.okb-empty-panel {
  background: var(--okb-surface);
  border: 1px solid var(--okb-line);
  border-radius: 14px;
  padding: 36px 24px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}

.okb-empty-icon {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: var(--okb-accent-soft);
  border: 1px solid var(--okb-accent-line);
  color: var(--okb-accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.okb-empty-title {
  margin: 0;
  font-family: var(--okb-display);
  font-size: 16px;
  font-weight: 750;
  color: var(--okb-ink);
}

.okb-empty-copy {
  margin: 0;
  max-width: 430px;
  color: var(--okb-muted);
  font-size: 13px;
  line-height: 1.5;
}

.okb-filter-banner {
  background: var(--okb-surface);
  border: 1px dashed var(--okb-line-strong);
  border-radius: 12px;
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  color: var(--okb-muted);
  font-size: 13px;
}

/* Kanban columns */
.okb-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}

.okb-col {
  background: var(--okb-col-bg);
  border: 1px solid var(--okb-line);
  border-radius: 13px;
  display: flex;
  flex-direction: column;
  min-height: 290px;
  min-width: 0;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.okb-col-over {
  border-color: var(--okb-accent);
  background: var(--okb-col-over);
}

.okb-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 9px;
  border-bottom: 1px solid var(--okb-line);
}

.okb-col-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.okb-col-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--okb-neutral);
}

.okb-col-dot-ready {
  background: var(--okb-accent-line);
  border: 1.5px solid var(--okb-accent);
}

.okb-col-dot-doing {
  background: var(--okb-accent);
}

.okb-col-dot-done {
  background: var(--okb-ok);
}

.okb-col-title {
  margin: 0;
  font-family: var(--okb-display);
  font-size: 13px;
  font-weight: 750;
  color: var(--okb-ink);
  letter-spacing: -0.2px;
}

.okb-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--okb-surface);
  border: 1px solid var(--okb-line);
  color: var(--okb-muted);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.okb-mini-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.okb-mini-active {
  background: var(--okb-accent-soft);
  color: var(--okb-accent);
  border: 1px solid var(--okb-accent-line);
}

.okb-mini-fail {
  background: var(--okb-fail-soft);
  color: var(--okb-fail);
  border: 1px solid var(--okb-fail-line);
}

.okb-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 7px;
  border-radius: 7px;
  border: 1px solid var(--okb-line);
  background: var(--okb-surface);
  color: var(--okb-ink);
  font-size: 11.5px;
  font-weight: 600;
  flex-shrink: 0;
}

.okb-add-btn:hover:not(:disabled) {
  border-color: var(--okb-accent);
  color: var(--okb-accent);
  background: var(--okb-accent-soft);
}

.okb-list {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
}

.okb-col-empty {
  margin: 0;
  padding: 18px 10px;
  border: 1px dashed var(--okb-line-strong);
  border-radius: 9px;
  color: var(--okb-muted);
  font-size: 12px;
  text-align: center;
  line-height: 1.4;
}

/* Task cards */
.okb-card {
  position: relative;
  overflow: hidden;
  background: var(--okb-card);
  border: 1px solid var(--okb-line);
  border-left: 3px solid var(--okb-line-strong);
  border-radius: 10px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  box-shadow: var(--okb-shadow);
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease, opacity 120ms ease;
}

.okb-card:hover {
  background: var(--okb-card-hover);
  border-color: var(--okb-line-strong);
  box-shadow: var(--okb-shadow-hover);
}

.okb-card-running {
  border-left-color: var(--okb-accent);
  border-color: var(--okb-accent-line);
}

.okb-card-queued {
  border-left-color: var(--okb-warn);
}

.okb-card-failed {
  border-left-color: var(--okb-fail);
  border-color: var(--okb-fail-line);
}

.okb-card-completed {
  border-left-color: var(--okb-ok);
}

.okb-card-dragging {
  opacity: 0.48;
  border-color: var(--okb-accent);
}

.okb-card-progress {
  position: absolute;
  inset: 0 0 auto 0;
  height: 2px;
  background: var(--okb-accent-soft);
  overflow: hidden;
}

.okb-card-progress::after {
  content: '';
  display: block;
  width: 42%;
  height: 100%;
  background: var(--okb-accent);
  border-radius: 999px;
  animation: okb-slide 1.5s ease-in-out infinite;
}

@keyframes okb-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(300%);
  }
}

@keyframes okb-pulse {
  0%, 100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

.okb-card-top {
  display: flex;
  align-items: flex-start;
  gap: 5px;
}

.okb-grip {
  color: var(--okb-muted);
  flex-shrink: 0;
  margin-top: 2px;
  cursor: grab;
  opacity: 0.7;
}

.okb-card:hover .okb-grip {
  opacity: 1;
}

.okb-card-edit {
  flex: 1;
  min-width: 0;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.okb-card-title {
  font-weight: 650;
  font-size: 13px;
  color: var(--okb-ink);
  line-height: 1.32;
  word-break: break-word;
}

.okb-card-edit:hover .okb-card-title {
  color: var(--okb-accent);
}

.okb-card-desc {
  color: var(--okb-muted);
  font-size: 12px;
  line-height: 1.38;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.okb-retry-note {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--okb-fail-soft);
  border: 1px solid var(--okb-fail-line);
  color: var(--okb-fail);
  font-size: 11px;
  font-weight: 600;
}

.okb-card-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.okb-project-tag {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--okb-surface-subtle);
  border: 1px solid var(--okb-line);
  color: var(--okb-muted);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.okb-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 650;
  border: 1px solid transparent;
  line-height: 1.3;
  white-space: nowrap;
}

.okb-status-btn:hover {
  filter: brightness(0.96);
}

.okb-status-running {
  background: var(--okb-accent-soft);
  color: var(--okb-accent);
  border-color: var(--okb-accent-line);
}

.okb-status-running svg:first-child {
  animation: okb-pulse 1.6s ease-in-out infinite;
}

.okb-status-queued {
  background: var(--okb-warn-soft);
  color: var(--okb-warn);
  border-color: var(--okb-warn-line);
}

.okb-status-success {
  background: var(--okb-ok-soft);
  color: var(--okb-ok);
  border-color: var(--okb-ok-line);
}

.okb-status-failed,
.okb-status-interrupted {
  background: var(--okb-fail-soft);
  color: var(--okb-fail);
  border-color: var(--okb-fail-line);
}

.okb-status-cancelled {
  background: var(--okb-neutral-soft);
  color: var(--okb-neutral);
  border-color: var(--okb-neutral-line);
}

.okb-run-telemetry {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--okb-muted);
  font-variant-numeric: tabular-nums;
}

.okb-run-telemetry-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.okb-warn-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--okb-warn);
  font-weight: 600;
}

.okb-unlaunched-note {
  font-size: 11px;
  color: var(--okb-muted);
  font-style: italic;
}

.okb-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 7px;
  border-top: 1px solid var(--okb-line);
}

.okb-stage-select {
  flex: 1;
  min-width: 0;
  height: 27px;
  padding: 0 7px;
  border-radius: 7px;
  border: 1px solid var(--okb-line);
  background: var(--okb-surface-subtle);
  color: var(--okb-ink);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
}

.okb-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 27px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--okb-line);
  background: var(--okb-surface);
  color: var(--okb-ink);
  font-size: 11.5px;
  font-weight: 650;
  white-space: nowrap;
}

.okb-launch-btn {
  border-color: var(--okb-accent-line);
  background: var(--okb-accent-soft);
  color: var(--okb-accent);
}

.okb-launch-btn:hover:not(:disabled) {
  background: var(--okb-accent-solid);
  border-color: var(--okb-accent-solid);
  color: var(--okb-accent-ink);
}

.okb-retry-btn {
  border-color: var(--okb-fail-line);
  background: var(--okb-fail-soft);
  color: var(--okb-fail);
}

.okb-retry-btn:hover:not(:disabled) {
  background: var(--okb-fail);
  border-color: var(--okb-fail);
  color: #ffffff;
}

/* Unlinked managed runs section (distinct from editable tasks) */
.okb-unlinked {
  background: var(--okb-surface);
  border: 1px dashed var(--okb-line-strong);
  border-radius: 14px;
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.okb-unlinked-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.okb-unlinked-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.okb-unlinked-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.okb-unlinked-icon {
  color: var(--okb-accent);
  display: inline-flex;
}

.okb-unlinked-title {
  margin: 0;
  font-family: var(--okb-display);
  font-size: 13.5px;
  font-weight: 750;
  color: var(--okb-ink);
}

.okb-readonly-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--okb-neutral-soft);
  border: 1px solid var(--okb-neutral-line);
  color: var(--okb-neutral);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.okb-unlinked-sub {
  margin: 0;
  font-size: 12px;
  color: var(--okb-muted);
}

.okb-unlinked-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 9px;
}

.okb-run-item {
  background: var(--okb-surface-subtle);
  border: 1px solid var(--okb-line);
  border-radius: 10px;
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  width: 100%;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.okb-run-item-btn:hover {
  border-color: var(--okb-accent);
  background: var(--okb-accent-soft);
}

.okb-run-item-running {
  border-color: var(--okb-accent-line);
}

.okb-run-item-failed {
  border-color: var(--okb-fail-line);
}

.okb-run-item-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.okb-run-item-name {
  font-weight: 650;
  font-size: 12.5px;
  color: var(--okb-ink);
  line-height: 1.3;
  word-break: break-word;
}

.okb-run-item-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--okb-muted);
  font-variant-numeric: tabular-nums;
}

.okb-run-inspect-hint {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  color: var(--okb-accent);
  font-weight: 650;
}

.okb-unlinked-empty {
  margin: 0;
  font-size: 12px;
  color: var(--okb-muted);
}

/* Modal dialog */
.okb-root .okb-dialog {
  width: min(520px, calc(100vw - 24px));
  padding: 0;
  border: 1px solid var(--okb-line);
  border-radius: 15px;
  background: var(--okb-surface);
  color: var(--okb-ink);
  box-shadow: 0 22px 58px rgba(7, 6, 17, 0.42);
}

.okb-root .okb-dialog::backdrop {
  background: rgba(12, 12, 26, 0.58);
  backdrop-filter: blur(2px);
}

.okb-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 18px;
  border-bottom: 1px solid var(--okb-line);
}

.okb-dialog-title {
  margin: 0;
  font-family: var(--okb-display);
  font-size: 16px;
  font-weight: 750;
  color: var(--okb-ink);
}

.okb-icon-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--okb-muted);
}

.okb-icon-btn:hover {
  background: var(--okb-surface-subtle);
  color: var(--okb-ink);
}

.okb-form {
  padding: 15px 18px 18px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.okb-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 11px;
}

.okb-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.okb-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.okb-label {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--okb-ink);
}

.okb-counter {
  font-size: 11.5px;
  color: var(--okb-muted);
  font-variant-numeric: tabular-nums;
}

.okb-input,
.okb-textarea,
.okb-select {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--okb-line);
  border-radius: 9px;
  background: var(--okb-surface-subtle);
  color: var(--okb-ink);
  font: inherit;
  font-size: 13px;
}

.okb-textarea {
  min-height: 116px;
  resize: vertical;
  line-height: 1.48;
}

.okb-form-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 11px;
  border-radius: 9px;
  background: var(--okb-fail-soft);
  border: 1px solid var(--okb-fail-line);
  color: var(--okb-fail);
  font-size: 12.5px;
}

.okb-dialog-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 4px;
  flex-wrap: wrap;
}

.okb-foot-right,
.okb-delete-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 1120px) {
  .okb-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .okb-col {
    min-height: 220px;
  }
}

@media (max-width: 680px) {
  .okb-grid {
    grid-template-columns: 1fr;
  }
  .okb-col {
    min-height: 0;
  }
  .okb-row {
    grid-template-columns: 1fr;
  }
  .okb-search-wrap,
  .okb-search-input {
    width: 100%;
    flex: 1;
  }
  .okb-toolbar-right {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .okb-card-progress::after,
  .okb-status-running svg:first-child {
    animation: none;
  }
  .okb-progress-seg {
    transition: none;
  }
}
`;

export default function Board({
  tasks,
  projects,
  runs,
  save,
  remove,
  launch,
  inspect,
  project,
}: BoardProps) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [formProject, setFormProject] = useState('');
  const [formStage, setFormStage] = useState<Stage>('backlog');
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const [filter, setFilter] = useState<BoardFilter>('all');
  const [query, setQuery] = useState('');
  const [showAllUnlinked, setShowAllUnlinked] = useState(false);
  const [now, setNow] = useState(0);

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<Stage | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [boardError, setBoardError] = useState('');

  const model = useMemo(
    () =>
      buildWorkBoardModel({
        tasks,
        projects,
        runs,
        project,
        filter,
        query,
        now,
      }),
    [tasks, projects, runs, project, filter, query, now]
  );

  // Clear transient drag/error state cleanly when switching project scope.
  useEffect(() => {
    setDraggedId(null);
    setDropStage(null);
    setBoardError('');
    setShowAllUnlinked(false);
  }, [project]);

  // Keep relative timestamps fresh on the client without risking SSR mismatch.
  useEffect(() => {
    setNow(Date.now());
    if (!model.hasActiveRuns) return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [model.hasActiveRuns]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (editor) {
      if (!dialog.open) {
        dialog.showModal();
      }
      titleInputRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
      const target = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (target && target.isConnected) {
        target.focus();
      }
    }
  }, [editor]);

  function captureFocus() {
    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  }

  function openCreate(stage: Stage) {
    if (projects.length === 0) return;
    captureFocus();
    const fallbackProject =
      project !== '' && model.projectMap.has(project)
        ? project
        : (projects[0]?.id ?? '');
    setBoardError('');
    setFormProject(fallbackProject);
    setFormStage(stage);
    setFormTitle('');
    setFormDesc('');
    setFormError('');
    setConfirmDelete(false);
    setBusy(false);
    setEditor({ mode: 'create', stage });
  }

  function openEdit(task: Task) {
    captureFocus();
    setBoardError('');
    setFormProject(task.project);
    setFormStage(task.stage);
    setFormTitle(task.title);
    setFormDesc(task.description);
    setFormError('');
    setConfirmDelete(false);
    setBusy(false);
    setEditor({ mode: 'edit', task });
  }

  function closeEditor() {
    if (busy) return;
    setEditor(null);
    setFormError('');
    setConfirmDelete(false);
  }

  function clearFilters() {
    setFilter('all');
    setQuery('');
  }

  async function moveTask(task: Task, nextStage: Stage) {
    if (task.stage === nextStage) return;
    setBoardError('');
    setMovingId(task.id);
    try {
      await save({ ...task, stage: nextStage });
    } catch (err) {
      setBoardError(errorText(err, 'Could not move task.'));
    } finally {
      setMovingId(null);
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editor || busy) return;

    const title = formTitle.trim().slice(0, TITLE_MAX);
    if (!title) {
      setFormError('Title is required.');
      titleInputRef.current?.focus();
      return;
    }

    if (!formProject) {
      setFormError('Select a project.');
      return;
    }

    const description = formDesc.slice(0, DESC_MAX);
    const nextTask: Task =
      editor.mode === 'edit'
        ? {
            ...editor.task,
            project: formProject,
            stage: formStage,
            title,
            description,
          }
        : {
            id: crypto.randomUUID(),
            project: formProject,
            stage: formStage,
            title,
            description,
          };

    setBusy(true);
    setFormError('');
    try {
      await save(nextTask);
      setEditor(null);
      setConfirmDelete(false);
    } catch (err) {
      setFormError(errorText(err, 'Could not save task.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!editor || editor.mode !== 'edit' || busy) return;
    setBusy(true);
    setFormError('');
    try {
      await remove(editor.task.id);
      setEditor(null);
      setConfirmDelete(false);
    } catch (err) {
      setFormError(errorText(err, 'Could not delete task.'));
    } finally {
      setBusy(false);
    }
  }

  function handleDragStart(e: DragEvent<HTMLElement>, taskId: string) {
    setDraggedId(taskId);
    e.dataTransfer.setData('text/plain', taskId);
    e.dataTransfer.effectAllowed = 'move';
  }

  function handleDragEnd() {
    setDraggedId(null);
    setDropStage(null);
  }

  function handleColumnDragOver(e: DragEvent<HTMLDivElement>, stage: Stage) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropStage !== stage) setDropStage(stage);
  }

  function handleColumnDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropStage(null);
    }
  }

  function handleColumnDrop(e: DragEvent<HTMLDivElement>, stage: Stage) {
    e.preventDefault();
    const taskId = draggedId ?? e.dataTransfer.getData('text/plain');
    setDraggedId(null);
    setDropStage(null);
    if (!taskId) return;
    const card = model.scopedTasks.find((c) => c.task.id === taskId);
    if (!card || card.task.stage === stage) return;
    void moveTask(card.task, stage);
  }

  const dialogTitleId = `${uid}-dialog-title`;
  const projectFieldId = `${uid}-project`;
  const stageFieldId = `${uid}-stage`;
  const titleFieldId = `${uid}-title`;
  const descFieldId = `${uid}-desc`;
  const searchFieldId = `${uid}-search`;
  const unlinkedSectionId = `${uid}-unlinked-runs`;

  const { metrics } = model;
  const visibleUnlinked = showAllUnlinked
    ? model.unlinkedRuns
    : model.unlinkedRuns.slice(0, MAX_RECENT_UNLINKED);
  const hiddenUnlinkedCount = model.unlinkedRuns.length - visibleUnlinked.length;
  const showProjectTag = project === '';

  const filterChips: ReadonlyArray<{
    key: BoardFilter;
    label: string;
    count: number;
    tone?: 'fail' | 'ok';
  }> = [
    { key: 'all', label: 'All', count: metrics.totalTasks },
    { key: 'active', label: 'Active', count: metrics.activeTasks },
    {
      key: 'failed',
      label: 'Failed',
      count: metrics.failedTasks,
      tone: metrics.failedTasks > 0 ? 'fail' : undefined,
    },
    {
      key: 'completed',
      label: 'Completed',
      count: metrics.completedTasks,
      tone: metrics.completedTasks > 0 ? 'ok' : undefined,
    },
  ];

  const isBoardCompletelyEmpty =
    projects.length > 0 &&
    !model.isProjectMissing &&
    metrics.totalTasks === 0 &&
    metrics.unlinkedTotal === 0;

  return (
    <section className="okb-root" aria-label="Task board">
      <style>{BOARD_CSS}</style>

      {boardError ? (
        <div className="okb-alert" role="alert">
          <div className="okb-alert-body">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{boardError}</span>
          </div>
          <button
            type="button"
            className="okb-alert-dismiss"
            onClick={() => setBoardError('')}
            aria-label="Dismiss error"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {projects.length === 0 ? (
        <div className="okb-empty-panel" role="status">
          <span className="okb-empty-icon" aria-hidden="true">
            <FolderKanban size={20} />
          </span>
          <h2 className="okb-empty-title">No managed projects yet</h2>
          <p className="okb-empty-copy">
            Open Projects to add a project folder before creating tasks or
            tracking worker runs on the board.
          </p>
        </div>
      ) : model.isProjectMissing ? (
        <div className="okb-empty-panel" role="status">
          <span className="okb-empty-icon" aria-hidden="true">
            <FolderKanban size={20} />
          </span>
          <h2 className="okb-empty-title">Project not found</h2>
          <p className="okb-empty-copy">
            The selected project is no longer available. Switch to another
            project or All projects.
          </p>
        </div>
      ) : (
        <>
          <div className="okb-header">
            <div className="okb-summary-top">
              <div className="okb-progress-wrap">
                <div className="okb-progress-line">
                  <div className="okb-progress-title">
                    <span>Board progress</span>
                    <span className="okb-progress-pct">
                      {metrics.completionPct}%
                    </span>
                    <span
                      style={{
                        fontSize: '12px',
                        fontWeight: 500,
                        color: 'var(--okb-muted)',
                      }}
                    >
                      {metrics.doneTasks}/{metrics.totalTasks} done
                    </span>
                  </div>

                  <div className="okb-progress-stats">
                    <span className="okb-stat-dot">
                      <i className="okb-dot-active" aria-hidden="true" />
                      {metrics.activeRuns > 0
                        ? `${metrics.activeRuns} active run${metrics.activeRuns === 1 ? '' : 's'} (${metrics.runningRuns} running${metrics.queuedRuns > 0 ? `, ${metrics.queuedRuns} queued` : ''})`
                        : '0 active runs'}
                    </span>
                    <span className="okb-stat-dot">
                      <i className="okb-dot-ok" aria-hidden="true" />
                      {metrics.completedRuns} completed
                    </span>
                    <span className="okb-stat-dot">
                      <i className="okb-dot-fail" aria-hidden="true" />
                      {metrics.failedRuns} failed
                    </span>
                    {metrics.unlinkedTotal > 0 ? (
                      <a
                        href={`#${unlinkedSectionId}`}
                        className={`okb-unlinked-jump${metrics.unlinkedFailed > 0 ? ' okb-unlinked-jump-fail' : ''}`}
                      >
                        <span>
                          {metrics.unlinkedActive > 0
                            ? `${metrics.unlinkedActive} unlinked active`
                            : metrics.unlinkedFailed > 0
                              ? `${metrics.unlinkedFailed} unlinked failed`
                              : `${metrics.unlinkedTotal} unlinked run${metrics.unlinkedTotal === 1 ? '' : 's'}`}
                        </span>
                      </a>
                    ) : null}
                  </div>
                </div>

                <div
                  className="okb-progress-track"
                  role="progressbar"
                  aria-label="Task completion progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={metrics.completionPct}
                  aria-valuetext={`${metrics.doneTasks} of ${metrics.totalTasks} tasks done, ${metrics.completionPct} percent`}
                >
                  {metrics.completionPct > 0 ? (
                    <span
                      className="okb-progress-seg okb-seg-done"
                      style={{ width: `${metrics.completionPct}%` }}
                    />
                  ) : null}
                  {metrics.activePct > 0 ? (
                    <span
                      className="okb-progress-seg okb-seg-active"
                      style={{ width: `${metrics.activePct}%` }}
                    />
                  ) : null}
                  {metrics.failedPct > 0 ? (
                    <span
                      className="okb-progress-seg okb-seg-failed"
                      style={{ width: `${metrics.failedPct}%` }}
                    />
                  ) : null}
                </div>
              </div>

              <button
                type="button"
                className="okb-btn okb-btn-primary"
                onClick={() => openCreate('ready')}
              >
                <Plus size={14} aria-hidden="true" />
                <span>New task</span>
              </button>
            </div>

            <div className="okb-toolbar">
              <div
                className="okb-filters"
                role="group"
                aria-label="Filter tasks by status"
              >
                {filterChips.map((chip) => {
                  const pressed = filter === chip.key;
                  const toneClass =
                    chip.tone === 'fail'
                      ? ' okb-filter-btn-fail'
                      : chip.tone === 'ok'
                        ? ' okb-filter-btn-ok'
                        : '';
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      className={`okb-filter-btn${toneClass}${pressed ? ' okb-filter-btn-active' : ''}`}
                      aria-pressed={pressed}
                      onClick={() => setFilter(chip.key)}
                    >
                      <span>{chip.label}</span>
                      <span className="okb-filter-count">{chip.count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="okb-toolbar-right">
                <div className="okb-search-wrap">
                  <Search
                    size={13}
                    className="okb-search-icon"
                    aria-hidden="true"
                  />
                  <label htmlFor={searchFieldId} className="okb-sr-only">
                    Filter tasks and managed runs
                  </label>
                  <input
                    id={searchFieldId}
                    type="search"
                    className="okb-search-input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && query) {
                        e.stopPropagation();
                        setQuery('');
                      }
                    }}
                    placeholder="Search tasks or runs..."
                  />
                  {query ? (
                    <button
                      type="button"
                      className="okb-search-clear"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                {model.hasActiveFilter ? (
                  <button
                    type="button"
                    className="okb-clear-link"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {isBoardCompletelyEmpty ? (
            <div className="okb-empty-panel" role="status">
              <span className="okb-empty-icon" aria-hidden="true">
                <Plus size={20} />
              </span>
              <h2 className="okb-empty-title">Your work board is ready</h2>
              <p className="okb-empty-copy">
                Create a task to queue work for a managed worker. Successful
                doing tasks move to Done automatically, and failed runs return
                to Ready for inspection or retry.
              </p>
              <button
                type="button"
                className="okb-btn okb-btn-primary"
                onClick={() => openCreate('ready')}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Create first task</span>
              </button>
            </div>
          ) : (
            <>
              {model.hasActiveFilter && model.filteredTaskCount === 0 ? (
                <div className="okb-filter-banner" role="status">
                  <span>No tasks match your current filter.</span>
                  <button
                    type="button"
                    className="okb-btn"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </button>
                </div>
              ) : null}

              <div className="okb-grid" aria-label="Workflow stages">
                {STAGES.map((col) => {
                  const items = model.grouped[col.id];
                  const counts = model.stageCounts[col.id];
                  const isDropTarget =
                    dropStage === col.id && draggedId !== null;
                  const dotClass =
                    col.id === 'ready'
                      ? ' okb-col-dot-ready'
                      : col.id === 'doing'
                        ? ' okb-col-dot-doing'
                        : col.id === 'done'
                          ? ' okb-col-dot-done'
                          : '';

                  return (
                    <div
                      key={col.id}
                      className={`okb-col${isDropTarget ? ' okb-col-over' : ''}`}
                      data-stage={col.id}
                      onDragOver={(e) => handleColumnDragOver(e, col.id)}
                      onDragLeave={handleColumnDragLeave}
                      onDrop={(e) => handleColumnDrop(e, col.id)}
                    >
                      <div className="okb-col-head">
                        <div className="okb-col-title-wrap">
                          <span
                            className={`okb-col-dot${dotClass}`}
                            aria-hidden="true"
                          />
                          <h2 className="okb-col-title">{col.label}</h2>
                          <span
                            className="okb-count"
                            aria-label={`${items.length} tasks in ${col.label}`}
                          >
                            {model.hasActiveFilter
                              ? `${items.length}/${counts.total}`
                              : items.length}
                          </span>
                          {counts.active > 0 ? (
                            <span
                              className="okb-mini-pill okb-mini-active"
                              title={`${counts.active} active`}
                            >
                              {counts.active} live
                            </span>
                          ) : null}
                          {counts.failed > 0 ? (
                            <span
                              className="okb-mini-pill okb-mini-fail"
                              title={`${counts.failed} failed`}
                            >
                              {counts.failed} failed
                            </span>
                          ) : null}
                        </div>

                        <button
                          type="button"
                          className="okb-add-btn"
                          onClick={() => openCreate(col.id)}
                          aria-label={`Add task to ${col.label}`}
                        >
                          <Plus size={12} aria-hidden="true" />
                          <span>Add</span>
                        </button>
                      </div>

                      <div className="okb-list">
                        {items.length === 0 ? (
                          <p className="okb-col-empty">
                            {model.hasActiveFilter
                              ? `No matching tasks in ${col.label}.`
                              : col.emptyHint}
                          </p>
                        ) : (
                          items.map((card) => {
                            const { task, linkedRun } = card;
                            const stageSelectId = `${uid}-move-${task.id}`;
                            const isRunning = linkedRun?.status === 'running';
                            const isQueued = linkedRun?.status === 'queued';
                            const cardToneClass = isRunning
                              ? ' okb-card-running'
                              : isQueued
                                ? ' okb-card-queued'
                                : card.isFailedRun
                                  ? ' okb-card-failed'
                                  : card.isCompletedRun || task.stage === 'done'
                                    ? ' okb-card-completed'
                                    : '';
                            const durationMs = linkedRun
                              ? runDurationMs(linkedRun, now)
                              : 0;
                            const relActivity =
                              linkedRun && now > 0 && card.activityAt > 0
                                ? formatRelativeTime(card.activityAt, now)
                                : '';

                            return (
                              <article
                                key={task.id}
                                data-task-id={task.id}
                                className={`okb-card${cardToneClass}${draggedId === task.id ? ' okb-card-dragging' : ''}`}
                                draggable={movingId !== task.id}
                                onDragStart={(e) => handleDragStart(e, task.id)}
                                onDragEnd={handleDragEnd}
                              >
                                {isRunning ? (
                                  <div
                                    className="okb-card-progress"
                                    aria-hidden="true"
                                  />
                                ) : null}

                                <div className="okb-card-top">
                                  <GripVertical
                                    size={14}
                                    className="okb-grip"
                                    aria-hidden="true"
                                  />
                                  <button
                                    type="button"
                                    className="okb-card-edit"
                                    onClick={() => openEdit(task)}
                                    aria-label={`Edit task: ${task.title}`}
                                  >
                                    <span className="okb-card-title">
                                      {task.title}
                                    </span>
                                    {task.description ? (
                                      <span className="okb-card-desc">
                                        {task.description}
                                      </span>
                                    ) : null}
                                  </button>
                                </div>

                                {card.returnedToReady && linkedRun ? (
                                  <div className="okb-retry-note">
                                    <AlertTriangle
                                      size={11}
                                      aria-hidden="true"
                                    />
                                    <span>
                                      Returned to Ready after{' '}
                                      {STATUS_LABEL[
                                        linkedRun.status
                                      ].toLowerCase()}{' '}
                                      run
                                    </span>
                                  </div>
                                ) : null}

                                <div className="okb-card-meta">
                                  {showProjectTag ? (
                                    <span
                                      className="okb-project-tag"
                                      title={card.projectName}
                                    >
                                      {card.projectName}
                                    </span>
                                  ) : null}

                                  {linkedRun ? (
                                    inspect ? (
                                      <button
                                        type="button"
                                        className={`okb-status okb-status-btn okb-status-${linkedRun.status}`}
                                        onClick={() => inspect(linkedRun.id)}
                                        aria-label={`Inspect run for ${task.title}: ${STATUS_LABEL[linkedRun.status]}`}
                                      >
                                        <StatusIcon status={linkedRun.status} />
                                        <span>
                                          {STATUS_LABEL[linkedRun.status]}
                                        </span>
                                        <ExternalLink
                                          size={10}
                                          aria-hidden="true"
                                        />
                                      </button>
                                    ) : (
                                      <span
                                        className={`okb-status okb-status-${linkedRun.status}`}
                                      >
                                        <StatusIcon status={linkedRun.status} />
                                        <span>
                                          {STATUS_LABEL[linkedRun.status]}
                                        </span>
                                      </span>
                                    )
                                  ) : task.stage === 'doing' ? (
                                    <span className="okb-unlaunched-note">
                                      No active run
                                    </span>
                                  ) : null}
                                </div>

                                {linkedRun ? (
                                  <div className="okb-run-telemetry">
                                    <span className="okb-run-telemetry-item">
                                      {linkedRun.modelId
                                        ? formatModelLabel(undefined, runProvider(linkedRun), runModelId(linkedRun))
                                        : MODEL_LABEL[linkedRun.model]}{' '}
                                      {formatEffort(linkedRun.effort)}
                                    </span>
                                    {durationMs > 0 ? (
                                      <span className="okb-run-telemetry-item">
                                        <Clock3 size={10} aria-hidden="true" />
                                        {formatDurationMs(durationMs)}
                                      </span>
                                    ) : null}
                                    {linkedRun.usage.total > 0 ? (
                                      <span className="okb-run-telemetry-item">
                                        {formatTokensCompact(
                                          linkedRun.usage.total
                                        )}{' '}
                                        tok
                                      </span>
                                    ) : null}
                                    {relActivity ? (
                                      <span className="okb-run-telemetry-item">
                                        {relActivity}
                                      </span>
                                    ) : null}
                                    {linkedRun.warn ? (
                                      <span
                                        className="okb-warn-tag"
                                        title={linkedRun.warn}
                                      >
                                        <AlertTriangle
                                          size={10}
                                          aria-hidden="true"
                                        />
                                        Warning
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}

                                <div className="okb-card-actions">
                                  <label
                                    htmlFor={stageSelectId}
                                    className="okb-sr-only"
                                  >
                                    Move {task.title} to stage
                                  </label>
                                  <select
                                    id={stageSelectId}
                                    className="okb-stage-select"
                                    value={task.stage}
                                    disabled={movingId === task.id}
                                    aria-label={`Stage for ${task.title}`}
                                    onChange={(e) =>
                                      void moveTask(
                                        task,
                                        e.target.value as Stage
                                      )
                                    }
                                  >
                                    {STAGES.map((opt) => (
                                      <option key={opt.id} value={opt.id}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>

                                  {!card.isActiveRun ? (
                                    <button
                                      type="button"
                                      className={`okb-chip-btn${card.isFailedRun ? ' okb-retry-btn' : ' okb-launch-btn'}`}
                                      onClick={() => launch(task)}
                                      aria-label={
                                        card.isFailedRun
                                          ? `Retry worker for ${task.title}`
                                          : `Launch worker for ${task.title}`
                                      }
                                    >
                                      {card.isFailedRun ? (
                                        <RotateCcw
                                          size={11}
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Play size={11} aria-hidden="true" />
                                      )}
                                      <span>
                                        {card.isFailedRun ? 'Retry' : 'Launch'}
                                      </span>
                                    </button>
                                  ) : null}
                                </div>
                              </article>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {model.allUnlinkedRuns.length > 0 ? (
            <section
              id={unlinkedSectionId}
              className="okb-unlinked"
              aria-label="Recent unlinked managed runs"
            >
              <div className="okb-unlinked-head">
                <div className="okb-unlinked-title-wrap">
                  <div className="okb-unlinked-title-row">
                    <span className="okb-unlinked-icon" aria-hidden="true">
                      <Terminal size={15} />
                    </span>
                    <h2 className="okb-unlinked-title">
                      Recent managed runs
                    </h2>
                    <span className="okb-count">
                      {model.unlinkedRuns.length}
                    </span>
                    <span className="okb-readonly-badge">
                      Unlinked · read-only
                    </span>
                  </div>
                  <p className="okb-unlinked-sub">
                    Studio runs not attached to a board task. Shown separately
                    from editable tasks for quick inspection.
                  </p>
                </div>

                {model.unlinkedRuns.length > MAX_RECENT_UNLINKED ? (
                  <button
                    type="button"
                    className="okb-btn"
                    onClick={() => setShowAllUnlinked((prev) => !prev)}
                  >
                    {showAllUnlinked
                      ? 'Show fewer'
                      : `Show ${hiddenUnlinkedCount} more`}
                  </button>
                ) : null}
              </div>

              {visibleUnlinked.length === 0 ? (
                <p className="okb-unlinked-empty">
                  No unlinked managed runs match the current filter.
                </p>
              ) : (
                <div className="okb-unlinked-grid">
                  {visibleUnlinked.map((item) => {
                    const { run } = item;
                    const durationMs = runDurationMs(run, now);
                    const relActivity =
                      now > 0 && item.activityAt > 0
                        ? formatRelativeTime(item.activityAt, now)
                        : '';
                    const toneClass =
                      run.status === 'running'
                        ? ' okb-run-item-running'
                        : item.isFailed
                          ? ' okb-run-item-failed'
                          : '';

                    const content = (
                      <>
                        <div className="okb-run-item-top">
                          <span className="okb-run-item-name">{run.name}</span>
                          <span
                            className={`okb-status okb-status-${run.status}`}
                          >
                            <StatusIcon status={run.status} />
                            <span>{STATUS_LABEL[run.status]}</span>
                          </span>
                        </div>
                        <div className="okb-run-item-meta">
                          {showProjectTag ? (
                            <span className="okb-project-tag">
                              {item.projectName}
                            </span>
                          ) : null}
                          <span>
                            {run.modelId
                              ? formatModelLabel(undefined, runProvider(run), runModelId(run))
                              : MODEL_LABEL[run.model]}{' '}
                            {formatEffort(run.effort)}
                          </span>
                          <span>
                            {run.mode === 'edit' ? 'Edit' : 'Read only'}
                          </span>
                          {durationMs > 0 ? (
                            <span>{formatDurationMs(durationMs)}</span>
                          ) : null}
                          {run.usage.total > 0 ? (
                            <span>
                              {formatTokensCompact(run.usage.total)} tok
                            </span>
                          ) : null}
                          {relActivity ? <span>{relActivity}</span> : null}
                          {inspect ? (
                            <span className="okb-run-inspect-hint">
                              Inspect
                              <ArrowUpRight size={11} aria-hidden="true" />
                            </span>
                          ) : null}
                        </div>
                      </>
                    );

                    return inspect ? (
                      <button
                        key={run.id}
                        type="button"
                        data-unlinked-run-id={run.id}
                        className={`okb-run-item okb-run-item-btn${toneClass}`}
                        onClick={() => inspect(run.id)}
                        aria-label={`Inspect managed run ${run.name}: ${STATUS_LABEL[run.status]}`}
                      >
                        {content}
                      </button>
                    ) : (
                      <article
                        key={run.id}
                        data-unlinked-run-id={run.id}
                        className={`okb-run-item${toneClass}`}
                      >
                        {content}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}
        </>
      )}

      <dialog
        ref={dialogRef}
        className="okb-dialog"
        aria-labelledby={dialogTitleId}
        onCancel={(e) => {
          e.preventDefault();
          closeEditor();
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            closeEditor();
          }
        }}
      >
        <div className="okb-dialog-head">
          <h2 id={dialogTitleId} className="okb-dialog-title">
            {editor?.mode === 'edit' ? 'Edit task' : 'New task'}
          </h2>
          <button
            type="button"
            className="okb-icon-btn"
            onClick={closeEditor}
            aria-label="Close task dialog"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <form className="okb-form" onSubmit={handleSubmit}>
          <div className="okb-row">
            <div className="okb-field">
              <label htmlFor={projectFieldId} className="okb-label">
                Project
              </label>
              <select
                id={projectFieldId}
                className="okb-select"
                value={formProject}
                onChange={(e) => setFormProject(e.target.value)}
                required
                disabled={busy}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {editor?.mode === 'edit' &&
                !model.projectMap.has(editor.task.project) ? (
                  <option value={editor.task.project}>
                    {editor.task.project}
                  </option>
                ) : null}
              </select>
            </div>

            <div className="okb-field">
              <label htmlFor={stageFieldId} className="okb-label">
                Stage
              </label>
              <select
                id={stageFieldId}
                className="okb-select"
                value={formStage}
                onChange={(e) => setFormStage(e.target.value as Stage)}
                disabled={busy}
              >
                {STAGES.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="okb-field">
            <div className="okb-label-row">
              <label htmlFor={titleFieldId} className="okb-label">
                Title
              </label>
              <span className="okb-counter">
                {formTitle.length}/{TITLE_MAX}
              </span>
            </div>
            <input
              ref={titleInputRef}
              id={titleFieldId}
              className="okb-input"
              type="text"
              value={formTitle}
              maxLength={TITLE_MAX}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder="Short, clear task title"
              required
              disabled={busy}
            />
          </div>

          <div className="okb-field">
            <div className="okb-label-row">
              <label htmlFor={descFieldId} className="okb-label">
                Description
              </label>
              <span className="okb-counter">
                {formDesc.length}/{DESC_MAX}
              </span>
            </div>
            <textarea
              id={descFieldId}
              className="okb-textarea"
              value={formDesc}
              maxLength={DESC_MAX}
              onChange={(e) => setFormDesc(e.target.value)}
              placeholder="Acceptance criteria, context, or notes"
              disabled={busy}
            />
          </div>

          {formError ? (
            <div className="okb-form-error" role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{formError}</span>
            </div>
          ) : null}

          <div className="okb-dialog-foot">
            <div className="okb-delete-wrap">
              {editor?.mode === 'edit' ? (
                confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="okb-btn okb-btn-danger-solid"
                      onClick={() => void handleDelete()}
                      disabled={busy}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Confirm delete</span>
                    </button>
                    <button
                      type="button"
                      className="okb-btn"
                      onClick={() => setConfirmDelete(false)}
                      disabled={busy}
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="okb-btn okb-btn-danger"
                    onClick={() => setConfirmDelete(true)}
                    disabled={busy}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                )
              ) : null}
            </div>

            <div className="okb-foot-right">
              <button
                type="button"
                className="okb-btn"
                onClick={closeEditor}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="okb-btn okb-btn-primary"
                disabled={busy}
              >
                {busy
                  ? 'Saving...'
                  : editor?.mode === 'edit'
                    ? 'Save'
                    : 'Create'}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </section>
  );
}
