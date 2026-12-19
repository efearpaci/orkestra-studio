import { constants } from 'node:fs';
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Effort, Mode, Model, Run, Status, Usage } from './types';

const MAX_FILES = 200;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
const MAX_EVENTS = 60;
const MAX_REPORT_CHARS = 5000;
const MAX_REDACT_INPUT = 50_000;
const MAX_FILES_LIST = 200;
const MAX_CACHE_ENTRIES = 1000;

const DATED_PID_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(.+)-(\d+)\.jsonl$/;
const DATED_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(.+)\.jsonl$/;
const SAFE_TOOL_RE = /^[a-zA-Z0-9_.-]{1,64}$/;
const SAFE_STATE_RE = /^[a-zA-Z0-9_-]{1,24}$/;

const EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'create_file',
  'modify_file',
  'replace_in_file',
  'apply_patch',
  'multi_edit',
  'delete_file',
  'patch_file',
  'str_replace',
  'str_replace_editor',
  'update_file',
]);

const PATH_KEYS = [
  'Path',
  'path',
  'file_path',
  'filePath',
  'TargetFile',
  'target_file',
  'filename',
  'file',
] as const;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----|$)/g, '[REDACTED]'],
  [/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,})\b/g, '[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]'],
  [/(\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]{1,64}:)[^/\s@]{1,128}(@)/gi, '$1[REDACTED]$2'],
  [/(\b(?:api[_-]?key|access[_-]?key|client[_-]?secret|secret|token|password|passwd)\b["']?\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi, '$1[REDACTED]'],
];

interface ParsedMeta {
  base: string;
  name: string;
  start: number;
  pid: number | null;
}

interface ParsedResult {
  run: Run;
  pid: number | null;
  complete: boolean;
}

interface CacheEntry {
  ino: number;
  size: number;
  mtimeMs: number;
  run: Run;
}

const cache = new Map<string, CacheEntry>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

function hasUsageFields(raw: Record<string, unknown>): boolean {
  return (
    (typeof raw.input_tokens === 'number' && Number.isFinite(raw.input_tokens)) ||
    (typeof raw.output_tokens === 'number' && Number.isFinite(raw.output_tokens)) ||
    (typeof raw.thinking_tokens === 'number' && Number.isFinite(raw.thinking_tokens)) ||
    (typeof raw.cache_read_tokens === 'number' && Number.isFinite(raw.cache_read_tokens)) ||
    (typeof raw.total_tokens === 'number' && Number.isFinite(raw.total_tokens))
  );
}

function parseUsage(raw: Record<string, unknown>): Usage {
  const input = toCount(raw.input_tokens);
  const output = toCount(raw.output_tokens);
  const thinking = toCount(raw.thinking_tokens);
  const cached = toCount(raw.cache_read_tokens);
  const total =
    typeof raw.total_tokens === 'number' && Number.isFinite(raw.total_tokens) && raw.total_tokens >= 0
      ? Math.trunc(raw.total_tokens)
      : input + output;
  return { input, output, thinking, cached, total };
}

function zeroUsage(): Usage {
  return { input: 0, output: 0, thinking: 0, cached: 0, total: 0 };
}

function parseLocalDate(
  yStr: string,
  moStr: string,
  dStr: string,
  hStr: string,
  miStr: string,
  sStr: string,
): number {
  const y = Number(yStr);
  const mo = Number(moStr);
  const d = Number(dStr);
  const h = Number(hStr);
  const mi = Number(miStr);
  const s = Number(sStr);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return 0;
  const dt = new Date(y, mo - 1, d, h, mi, s);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return 0;
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function parseFilename(filename: string): ParsedMeta {
  const base = path.basename(filename);
  const withPid = DATED_PID_RE.exec(base);
  if (withPid) {
    const [, y, mo, d, h, mi, s, name, pidStr] = withPid;
    const pidNum = Number(pidStr);
    return {
      base,
      name: name ?? base,
      start: parseLocalDate(y ?? '', mo ?? '', d ?? '', h ?? '', mi ?? '', s ?? ''),
      pid: Number.isInteger(pidNum) && pidNum > 0 && pidNum <= 0x7fffffff ? pidNum : null,
    };
  }
  const dated = DATED_RE.exec(base);
  if (dated) {
    const [, y, mo, d, h, mi, s, name] = dated;
    return {
      base,
      name: name ?? base,
      start: parseLocalDate(y ?? '', mo ?? '', d ?? '', h ?? '', mi ?? '', s ?? ''),
      pid: null,
    };
  }
  return {
    base,
    name: base.replace(/\.jsonl$/i, '') || base,
    start: 0,
    pid: null,
  };
}

function mapModelEffort(rawModel: unknown): { model: Model; effort: Effort } {
  const s = typeof rawModel === 'string' ? rawModel.toLowerCase() : '';
  const model: Model = s.includes('opus') || s.includes('claude') ? 'opus' : 'helium';
  const effort: Effort = s.endsWith('-low') ? 'low' : s.includes('xhigh') ? 'xhigh' : s.includes('high') ? 'high' : 'medium';
  return { model, effort };
}

function mapMode(rawMode: unknown): Mode {
  const s = typeof rawMode === 'string' ? rawMode.toLowerCase() : '';
  return s.includes('edit') || s.includes('bypass') || s.includes('yolo') ? 'edit' : 'plan';
}

function mapResultStatus(rawStatus: unknown): Status {
  const s = typeof rawStatus === 'string' ? rawStatus.toUpperCase() : '';
  if (s === 'SUCCESS' || s === 'OK' || s === 'DONE' || s === 'COMPLETED') return 'success';
  if (s === 'CANCELLED' || s === 'CANCELED' || s === 'ABORTED') return 'cancelled';
  if (s === 'INTERRUPTED') return 'interrupted';
  return 'failed';
}

function redactReport(raw: string): string {
  let out = raw.length > MAX_REDACT_INPUT ? raw.slice(0, MAX_REDACT_INPUT) : raw;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.length > MAX_REPORT_CHARS ? out.slice(0, MAX_REPORT_CHARS) : out;
}

function pushEvent(events: string[], label: string): void {
  events.push(label);
  if (events.length > MAX_EVENTS) {
    events.splice(0, events.length - MAX_EVENTS);
  }
}

function extractBasename(params: Record<string, unknown>): string | null {
  for (const key of PATH_KEYS) {
    const val = params[key];
    if (typeof val !== 'string' || !val || val.endsWith('/') || val.endsWith('\\')) continue;
    const base = path.posix.basename(val.replace(/\\/g, '/'));
    if (base && base !== '.' && base !== '..' && !/[\x00-\x1f]/.test(base)) {
      return base;
    }
  }
  return null;
}

function parseHeliumInternal(text: string, filename: string, alive: boolean): ParsedResult {
  const meta = parseFilename(filename);
  let model: Model = 'helium';
  let effort: Effort = 'medium';
  let mode: Mode = 'plan';
  let hasResult = false;
  let resultStatus: Status = 'failed';
  let resultDuration: number | null = null;
  let resultUsage: Usage | null = null;
  let report = '';
  let warn: string | undefined;

  const events: string[] = [];
  const editedFiles = new Set<string>();
  const stepUsage = new Map<string, Usage>();

  const cleaned = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = cleaned.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(obj)) continue;

    const ev = obj.event;
    if (ev === 'init' && isRecord(obj.init)) {
      const me = mapModelEffort(obj.init.model);
      model = me.model;
      effort = me.effort;
      mode = mapMode(obj.init.permission_mode);
      pushEvent(events, `init ${model} ${effort} ${mode}`);
      continue;
    }

    if (ev === 'step_update' && isRecord(obj.step_update)) {
      const su = obj.step_update;
      const stepType = typeof su.step_type === 'string' ? su.step_type : '';
      const rawState = typeof su.state === 'string' ? su.state : '';
      const stateLabel = SAFE_STATE_RE.test(rawState) ? rawState.toLowerCase() : '';
      const stateUpper = rawState.toUpperCase();

      if (stateUpper === 'DONE' && isRecord(su.usage) && hasUsageFields(su.usage)) {
        const key =
          typeof su.step_index === 'number' && Number.isFinite(su.step_index)
            ? String(su.step_index)
            : typeof su.step_index === 'string' && su.step_index
              ? su.step_index
              : null;
        if (key !== null) {
          stepUsage.set(key, parseUsage(su.usage));
        }
      }

      if (stepType === 'tool') {
        const rawTool = typeof su.tool_name === 'string' ? su.tool_name : '';
        const toolName = SAFE_TOOL_RE.test(rawTool) ? rawTool : 'tool';
        pushEvent(events, stateLabel ? `${toolName} ${stateLabel}` : toolName);

        if (
          stateUpper === 'DONE' &&
          EDIT_TOOLS.has(toolName.toLowerCase()) &&
          editedFiles.size < MAX_FILES_LIST &&
          isRecord(su.tool_info) &&
          isRecord(su.tool_info.parameters)
        ) {
          const base = extractBasename(su.tool_info.parameters);
          if (base) editedFiles.add(base);
        }
      } else if (stepType === 'agent_response') {
        if (stateUpper === 'DONE') {
          if (isRecord(su.usage) && hasUsageFields(su.usage)) {
            const u = parseUsage(su.usage);
            pushEvent(events, `response done (${u.total} tok)`);
          } else {
            pushEvent(events, 'response done');
          }
        } else if (stateUpper === 'FAILED' || stateUpper === 'ERROR' || stateUpper === 'CANCELLED') {
          pushEvent(events, `response ${stateLabel}`);
        }
      } else if (stepType && SAFE_TOOL_RE.test(stepType)) {
        pushEvent(events, stateLabel ? `${stepType} ${stateLabel}` : stepType);
      }
      continue;
    }

    if (ev === 'result' && isRecord(obj.result)) {
      const res = obj.result;
      hasResult = true;
      resultStatus = mapResultStatus(res.status);
      resultDuration =
        typeof res.duration_seconds === 'number' &&
        Number.isFinite(res.duration_seconds) &&
        res.duration_seconds >= 0
          ? res.duration_seconds
          : null;
      resultUsage = isRecord(res.usage) && hasUsageFields(res.usage) ? parseUsage(res.usage) : null;
      if (typeof res.response === 'string') {
        report = redactReport(res.response);
      }
      if (Array.isArray(res.denied_actions) && res.denied_actions.length > 0) {
        warn = `${res.denied_actions.length} denied action(s)`;
      } else if (resultStatus === 'failed') {
        warn = 'Run ended with an error';
      }
      const dur = resultDuration !== null ? ` (${resultDuration.toFixed(1)}s)` : '';
      const tok = resultUsage ? ` ${resultUsage.total} tok` : '';
      pushEvent(events, `result ${resultStatus}${dur}${tok}`);
      continue;
    }

    if (ev === 'error') {
      warn ??= 'Stream reported an error';
      pushEvent(events, 'error');
    }
  }

  let usage: Usage;
  if (resultUsage) {
    usage = resultUsage;
  } else {
    usage = zeroUsage();
    for (const u of stepUsage.values()) {
      usage.input += u.input;
      usage.output += u.output;
      usage.thinking += u.thinking;
      usage.cached += u.cached;
      usage.total += u.total;
    }
  }

  const status: Status = hasResult ? resultStatus : alive ? 'running' : 'interrupted';
  const end = hasResult && meta.start > 0 && resultDuration !== null ? Math.round(meta.start + resultDuration * 1000) : null;

  const run: Run = {
    id: `ext-${meta.base}`,
    name: meta.name,
    project: 'external',
    model,
    effort,
    mode,
    status,
    start: meta.start,
    end,
    usage,
    events,
    report,
    files: [...editedFiles],
    diff: '',
    source: 'external',
    ...(warn ? { warn } : {}),
  };

  return { run, pid: meta.pid, complete: hasResult };
}

export function parseHelium(text: string, filename: string, alive: boolean): Run {
  return parseHeliumInternal(text, filename, alive).run;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return isRecord(err) && err.code === 'EPERM';
  }
}

function cloneRun(run: Run): Run {
  return {
    ...run,
    usage: { ...run.usage },
    events: [...run.events],
    files: [...run.files],
  };
}

async function readChunk(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await fh.read(buf, offset, length - offset, position + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return offset === length ? buf : buf.subarray(0, offset);
}

async function readCapped(fh: FileHandle, size: number): Promise<{ text: string; truncated: boolean }> {
  if (size <= MAX_READ_BYTES) {
    const buf = await readChunk(fh, 0, Math.min(size, MAX_READ_BYTES));
    return { text: buf.toString('utf8'), truncated: false };
  }
  const head = (await readChunk(fh, 0, HEAD_BYTES)).toString('utf8');
  const tailLen = MAX_READ_BYTES - HEAD_BYTES;
  const tail = (await readChunk(fh, size - tailLen, tailLen)).toString('utf8');
  const headEnd = head.lastIndexOf('\n');
  const tailStart = tail.indexOf('\n');
  const safeHead = headEnd >= 0 ? head.slice(0, headEnd) : head;
  const safeTail = tailStart >= 0 ? tail.slice(tailStart + 1) : tail;
  return { text: `${safeHead}\n${safeTail}`, truncated: true };
}

function pruneCache(dirPrefix: string, active: Set<string>): void {
  for (const key of cache.keys()) {
    if (key.startsWith(dirPrefix) && !active.has(key)) {
      cache.delete(key);
    }
  }
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export async function scanHelium(dir: string): Promise<Run[]> {
  let dirStat;
  try {
    dirStat = await lstat(dir);
  } catch {
    return [];
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates: Array<{ name: string; ts: number }> = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!entry.name.endsWith('.jsonl') || entry.name.startsWith('osjob_') || parseFilename(entry.name).name.startsWith('osjob_')) continue;
    candidates.push({ name: entry.name, ts: parseFilename(entry.name).start });
  }

  candidates.sort((a, b) => b.ts - a.ts || b.name.localeCompare(a.name));
  const selected = candidates.slice(0, MAX_FILES);

  const resolvedDir = path.resolve(dir);
  const dirPrefix = resolvedDir.endsWith(path.sep) ? resolvedDir : `${resolvedDir}${path.sep}`;
  const active = new Set<string>();
  const runs: Run[] = [];
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

  for (const item of selected) {
    const fullPath = path.join(resolvedDir, item.name);
    active.add(fullPath);

    let st;
    try {
      st = await lstat(fullPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) continue;

    const cached = cache.get(fullPath);
    if (cached && cached.ino === st.ino && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      runs.push(cloneRun(cached.run));
      continue;
    }

    let fh: FileHandle | undefined;
    try {
      fh = await open(fullPath, openFlags);
      const fst = await fh.stat();
      if (!fst.isFile()) continue;
      const { text, truncated } = await readCapped(fh, fst.size);
      const parsed = parseHeliumInternal(text, item.name, false);
      let run = parsed.run;
      if (run.start === 0) {
        const mtime = Math.floor(fst.mtimeMs);
        run = {
          ...run,
          start: mtime,
        };
      }
      if (!parsed.complete && parsed.pid !== null && isPidAlive(parsed.pid)) {
        run = { ...run, status: 'running' };
      }
      if (truncated && !run.warn) {
        run = { ...run, warn: 'Log truncated (size limit)' };
      }
      if (parsed.complete) {
        cache.set(fullPath, { ino: fst.ino, size: fst.size, mtimeMs: fst.mtimeMs, run: cloneRun(run) });
      } else {
        cache.delete(fullPath);
      }
      runs.push(run);
    } catch {
      continue;
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  pruneCache(dirPrefix, active);
  runs.sort((a, b) => b.start - a.start || b.id.localeCompare(a.id));
  return runs;
}
