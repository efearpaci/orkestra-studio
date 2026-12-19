import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Astra, Lesson, Meter, Usage } from './types';

const MAX_TAIL_BYTES = 3 * 1024 * 1024;
const OPEN_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_RE = /^\d{4}$/;
const TWO_DIGIT_RE = /^\d{2}$/;
const ROLLOUT_RE = /^rollout-.*\.jsonl$/;
const PCT_RE = /^(\d+(?:\.\d+)?)%$/;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const clampPct = (v: number): number => Math.max(0, Math.min(100, v));

const toEpochMs = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
};

const toMeter = (raw: unknown): Meter | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const used = r.used_percent;
  const reset = toEpochMs(r.resets_at);
  if (typeof used !== 'number' || !Number.isFinite(used) || reset === undefined) return undefined;
  return { remaining: clampPct(100 - used), reset };
};

const isValidDate = (s: string): boolean => {
  if (!DATE_RE.test(s)) return false;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
};

export function parseCodex(text: string): Astra | undefined {
  let model = 'unknown';
  let effort = 'unknown';
  let at = 0;
  let usage: Usage | undefined;
  let five: Meter | undefined;
  let week: Meter | undefined;
  let sawTokenCount = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] !== '{') continue;
    let obj: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      obj = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const payload = obj.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
    const p = payload as Record<string, unknown>;

    if (obj.type === 'turn_context') {
      if (typeof p.model === 'string' && p.model.trim()) model = p.model.trim();
      if (typeof p.effort === 'string' && p.effort.trim()) effort = p.effort.trim();
      continue;
    }

    if (obj.type === 'event_msg' && p.type === 'token_count') {
      sawTokenCount = true;
      const ts = toEpochMs(obj.timestamp);
      if (ts !== undefined) at = ts;

      const info = p.info;
      if (info && typeof info === 'object' && !Array.isArray(info)) {
        const totalUsage = (info as Record<string, unknown>).total_token_usage;
        if (totalUsage && typeof totalUsage === 'object' && !Array.isArray(totalUsage)) {
          const u = totalUsage as Record<string, unknown>;
          usage = {
            input: num(u.input_tokens),
            output: num(u.output_tokens),
            thinking: num(u.reasoning_output_tokens),
            cached: num(u.cached_input_tokens),
            total: num(u.total_tokens),
          };
        }
      }

      const limits = p.rate_limits;
      if (limits && typeof limits === 'object' && !Array.isArray(limits)) {
        const rl = limits as Record<string, unknown>;
        for (const [key, fallback] of [
          ['primary', 'five'],
          ['secondary', 'week'],
        ] as const) {
          const entry = rl[key];
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          const meter = toMeter(entry);
          if (!meter) continue;
          const wm = (entry as Record<string, unknown>).window_minutes;
          if (wm === 300) five = meter;
          else if (wm === 10080) week = meter;
          else if (wm === undefined && fallback === 'five') five = meter;
          else if (wm === undefined && fallback === 'week') week = meter;
        }
      }
    }
  }

  if (!sawTokenCount) return undefined;
  return {
    at,
    model,
    effort,
    ...(five ? { five } : {}),
    ...(week ? { week } : {}),
    usage: usage ?? { input: 0, output: 0, thinking: 0, cached: 0, total: 0 },
  };
}

async function listRealDirs(dir: string, pattern: RegExp): Promise<string[]> {
  try {
    const names = await readdir(dir);
    const out: string[] = [];
    for (const name of names) {
      if (!pattern.test(name)) continue;
      const full = join(dir, name);
      const st = await lstat(full).catch(() => undefined);
      if (st && !st.isSymbolicLink() && st.isDirectory()) out.push(full);
    }
    return out;
  } catch {
    return [];
  }
}

async function readTailNoFollow(file: string): Promise<string | undefined> {
  const fh = await open(file, OPEN_NOFOLLOW).catch(() => undefined);
  if (!fh) return undefined;
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size === 0) return undefined;
    const len = Math.min(st.size, MAX_TAIL_BYTES);
    const offset = st.size - len;
    const buf = Buffer.allocUnsafe(len);
    const { bytesRead } = await fh.read(buf, 0, len, offset);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (offset > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return text;
  } catch {
    return undefined;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

export async function readAstra(base: string): Promise<Astra | undefined> {
  const rootStat = await lstat(base).catch(() => undefined);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return undefined;

  const files: { path: string; mtimeMs: number }[] = [];
  for (const yearDir of await listRealDirs(base, YEAR_RE)) {
    for (const monthDir of await listRealDirs(yearDir, TWO_DIGIT_RE)) {
      for (const dayDir of await listRealDirs(monthDir, TWO_DIGIT_RE)) {
        const names = await readdir(dayDir).catch(() => [] as string[]);
        for (const name of names) {
          if (!ROLLOUT_RE.test(name)) continue;
          const full = join(dayDir, name);
          const st = await lstat(full).catch(() => undefined);
          if (st && !st.isSymbolicLink() && st.isFile()) {
            files.push({ path: full, mtimeMs: st.mtimeMs });
          }
        }
      }
    }
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const file of files) {
    const text = await readTailNoFollow(file.path);
    if (!text) continue;
    const parsed = parseCodex(text);
    if (parsed) return parsed;
  }
  return undefined;
}

export function parseGoogle(text: string): { five: Meter; week: Meter; at: number } | undefined {
  let five: Meter | undefined;
  let week: Meter | undefined;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t').map((s) => s.trim());
    if (parts[0]!=='Gemini Models' || parts.length < 4) continue;
    const [, label, pctStr, resetStr] = parts;
    if (!label || !pctStr || !resetStr) continue;
    const pctMatch = PCT_RE.exec(pctStr);
    const reset = Date.parse(resetStr);
    if (!pctMatch || !Number.isFinite(reset)) continue;
    const meter: Meter = { remaining: clampPct(Number(pctMatch[1])), reset };
    if (/weekly/i.test(label)) week = meter;
    else if (/five\s*hour/i.test(label)) five = meter;
  }

  if (!five || !week) return undefined;
  return { five, week, at: Date.now() };
}

export async function readLessons(file: string): Promise<Lesson[]> {
  const st = await lstat(file).catch(() => undefined);
  if (!st || st.isSymbolicLink() || !st.isFile()) return [];

  const fh = await open(file, OPEN_NOFOLLOW).catch(() => undefined);
  if (!fh) return [];
  let raw: string;
  try {
    raw = await fh.readFile('utf8');
  } catch {
    return [];
  } finally {
    await fh.close().catch(() => undefined);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const lessons: Lesson[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const area = typeof r.area === 'string' ? r.area.trim() : '';
    const model = typeof r.model === 'string' ? r.model.trim() : '';
    const effort = typeof r.effort === 'string' ? r.effort.trim() : '';
    const result = typeof r.result === 'string' ? r.result.trim() : '';
    const lesson = typeof r.lesson === 'string' ? r.lesson.trim() : '';
    const date = typeof r.date === 'string' ? r.date.trim() : '';
    if (!area || !model || !effort || !result || !lesson || !isValidDate(date)) continue;

    const tokens = typeof r.tokens === 'number' && Number.isFinite(r.tokens) && r.tokens >= 0 ? r.tokens : undefined;
    const seconds = typeof r.seconds === 'number' && Number.isFinite(r.seconds) && r.seconds >= 0 ? r.seconds : undefined;
    lessons.push({
      area,
      model,
      effort,
      result,
      lesson,
      date,
      ...(tokens !== undefined ? { tokens } : {}),
      ...(seconds !== undefined ? { seconds } : {}),
    });
  }

  return lessons.sort((a, b) => b.date.localeCompare(a.date));
}
