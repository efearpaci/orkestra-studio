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

export type TelemetryStat = {
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
  mtimeMs: number;
  size: number;
};

export type TelemetryFs = {
  lstat(path: string): Promise<TelemetryStat>;
  readdir(path: string): Promise<string[]>;
  readTail(file: string): Promise<string | undefined>;
};

export type LessonsFs = {
  lstat(path: string): Promise<TelemetryStat>;
  readFile(file: string): Promise<string | undefined>;
};

type AstraCacheEntry = {
  mtimeMs: number;
  size: number;
  parsed: Astra | undefined;
};

type LessonCacheEntry = {
  mtimeMs: number;
  size: number;
  lessons: Lesson[];
};

const astraCaches = new WeakMap<TelemetryFs, Map<string, Map<string, AstraCacheEntry>>>();
const lessonCaches = new WeakMap<LessonsFs, Map<string, LessonCacheEntry>>();

function getAstraCache(fs: TelemetryFs, base: string): Map<string, AstraCacheEntry> {
  let byBase = astraCaches.get(fs);
  if (!byBase) {
    byBase = new Map();
    astraCaches.set(fs, byBase);
  }
  let cache = byBase.get(base);
  if (!cache) {
    cache = new Map();
    byBase.set(base, cache);
  }
  return cache;
}

function getLessonCache(fs: LessonsFs): Map<string, LessonCacheEntry> {
  let cache = lessonCaches.get(fs);
  if (!cache) {
    cache = new Map();
    lessonCaches.set(fs, cache);
  }
  return cache;
}

function cloneAstra(a: Astra): Astra {
  return {
    ...a,
    ...(a.five ? { five: { ...a.five } } : {}),
    ...(a.week ? { week: { ...a.week } } : {}),
    usage: { ...a.usage },
  };
}

function cloneLessons(lessons: Lesson[]): Lesson[] {
  return lessons.map((l) => ({ ...l }));
}

async function listRealDirs(
  dir: string,
  pattern: RegExp,
  fs: TelemetryFs,
  listOnce: (path: string) => Promise<string[]>,
): Promise<string[]> {
  const names = await listOnce(dir);
  const out: string[] = [];
  for (const name of names) {
    if (!pattern.test(name)) continue;
    const full = join(dir, name);
    const st = await fs.lstat(full).catch(() => undefined);
    if (st && !st.isSymbolicLink() && st.isDirectory()) out.push(full);
  }
  return out;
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

async function readFileNoFollow(file: string): Promise<string | undefined> {
  const fh = await open(file, OPEN_NOFOLLOW).catch(() => undefined);
  if (!fh) return undefined;
  try {
    return await fh.readFile('utf8');
  } catch {
    return undefined;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

const defaultTelemetryFs: TelemetryFs = {
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path),
  readTail: readTailNoFollow,
};

const defaultLessonsFs: LessonsFs = {
  lstat: (path) => lstat(path),
  readFile: readFileNoFollow,
};

export async function readAstra(
  base: string,
  fs: TelemetryFs = defaultTelemetryFs,
): Promise<Astra | undefined> {
  const rootStat = await fs.lstat(base).catch(() => undefined);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    astraCaches.get(fs)?.delete(base);
    return undefined;
  }

  const listedDirs = new Set<string>();
  const listOnce = async (dir: string): Promise<string[]> => {
    if (listedDirs.has(dir)) return [];
    listedDirs.add(dir);
    return fs.readdir(dir).catch(() => [] as string[]);
  };

  const files: { path: string; mtimeMs: number; size: number }[] = [];
  const seenPaths = new Set<string>();
  for (const yearDir of await listRealDirs(base, YEAR_RE, fs, listOnce)) {
    for (const monthDir of await listRealDirs(yearDir, TWO_DIGIT_RE, fs, listOnce)) {
      for (const dayDir of await listRealDirs(monthDir, TWO_DIGIT_RE, fs, listOnce)) {
        const names = await listOnce(dayDir);
        for (const name of names) {
          if (!ROLLOUT_RE.test(name)) continue;
          const full = join(dayDir, name);
          const st = await fs.lstat(full).catch(() => undefined);
          if (st && !st.isSymbolicLink() && st.isFile()) {
            seenPaths.add(full);
            files.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
          }
        }
      }
    }
  }

  const fileCache = getAstraCache(fs, base);
  for (const cachedPath of fileCache.keys()) {
    if (!seenPaths.has(cachedPath)) fileCache.delete(cachedPath);
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const file of files) {
    const cached = fileCache.get(file.path);
    if (cached && cached.mtimeMs === file.mtimeMs && cached.size === file.size) {
      if (cached.parsed) return cloneAstra(cached.parsed);
      continue;
    }

    if (file.size === 0) {
      fileCache.set(file.path, { mtimeMs: file.mtimeMs, size: 0, parsed: undefined });
      continue;
    }

    const text = await fs.readTail(file.path);
    if (text === undefined) {
      fileCache.delete(file.path);
      continue;
    }

    const parsed = parseCodex(text);
    fileCache.set(file.path, { mtimeMs: file.mtimeMs, size: file.size, parsed });
    if (parsed) return cloneAstra(parsed);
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

export async function readLessons(
  file: string,
  fs: LessonsFs = defaultLessonsFs,
): Promise<Lesson[]> {
  const cache = getLessonCache(fs);
  const st = await fs.lstat(file).catch(() => undefined);
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    cache.delete(file);
    return [];
  }

  const cached = cache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cloneLessons(cached.lessons);
  }

  const raw = await fs.readFile(file);
  if (raw === undefined) {
    cache.delete(file);
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, lessons: [] });
    return [];
  }
  if (!Array.isArray(parsed)) {
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, lessons: [] });
    return [];
  }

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

  lessons.sort((a, b) => b.date.localeCompare(a.date));
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, lessons });
  return cloneLessons(lessons);
}
