import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  parseCodex,
  parseGoogle,
  readAstra,
  readLessons,
  type LessonsFs,
  type TelemetryFs,
  type TelemetryStat,
} from './telemetry';

const line1 = JSON.stringify({
  timestamp: '2026-12-19T02:25:00Z',
  type: 'turn_context',
  payload: { model: 'gpt-6.3-astra', effort: 'high' },
});

const tok = (ts: string, input: number, cached: number, output: number, thinking: number, total: number, pUsed: number, sUsed: number) =>
  JSON.stringify({
    timestamp: ts,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: input,
          cached_input_tokens: cached,
          output_tokens: output,
          reasoning_output_tokens: thinking,
          total_tokens: total,
        },
      },
      rate_limits: {
        primary: { used_percent: pUsed, window_minutes: 300, resets_at: 1797661676 },
        secondary: { used_percent: sUsed, window_minutes: 10080, resets_at: 1798248476 },
      },
    },
  });

test('parseCodex uses latest cumulative usage and converts units', () => {
  const text = [
    'not json',
    JSON.stringify({ type: 'response_item', payload: { text: 'secret transcript' } }),
    line1,
    tok('2026-12-19T02:26:00Z', 100, 80, 5, 3, 105, 14, 3),
    tok('2026-12-19T02:27:00Z', 250, 200, 15, 7, 265, 20.5, 5),
  ].join('\n');

  const res = parseCodex(text);
  assert.ok(res);
  assert.equal(res.model, 'gpt-6.3-astra');
  assert.equal(res.effort, 'high');
  assert.equal(res.at, Date.parse('2026-12-19T02:27:00Z'));
  assert.deepEqual(res.usage, { input: 250, cached: 200, output: 15, thinking: 7, total: 265 });
  assert.deepEqual(res.five, { remaining: 79.5, reset: 1797661676000 });
  assert.deepEqual(res.week, { remaining: 95, reset: 1798248476000 });
  assert.equal('text' in res, false);
});

test('parseCodex defaults missing model/effort to unknown and returns undefined without token_count', () => {
  const res = parseCodex(tok('2026-12-19T02:26:00Z', 10, 0, 2, 0, 12, 10, 1));
  assert.ok(res);
  assert.equal(res.model, 'unknown');
  assert.equal(res.effort, 'unknown');
  assert.equal(parseCodex(line1), undefined);
});

test('readAstra picks latest non-symlink rollout by mtime and reads 3MB tail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'astra-'));
  try {
    const olderDir = join(root, '2026', '12', '18');
    const newerDir = join(root, '2026', '12', '19');
    await mkdir(olderDir, { recursive: true });
    await mkdir(newerDir, { recursive: true });

    const older = join(olderDir, 'rollout-1.jsonl');
    const newer = join(newerDir, 'rollout-2.jsonl');
    const link = join(newerDir, 'rollout-3.jsonl');

    await writeFile(older, `${line1}\n${tok('2026-12-18T10:00:00Z', 50, 0, 5, 0, 55, 5, 1)}\n`);
    const filler = `${'x'.repeat(3_200_000)}\n`;
    await writeFile(newer, `${filler}${tok('2026-12-19T03:00:00Z', 300, 100, 20, 4, 320, 30, 8)}\n`);
    await symlink(older, link);

    await utimes(older, new Date(1000), new Date(1000));
    await utimes(newer, new Date(2000), new Date(2000));

    const res = await readAstra(root);
    assert.ok(res);
    assert.equal(res.usage.total, 320);
    assert.equal(res.model, 'unknown');
    assert.deepEqual(res.five, { remaining: 70, reset: 1797661676000 });
    assert.equal(await readAstra(join(root, 'missing')), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('parseGoogle parses weekly and five hour TSV lines', () => {
  const tsv = [
    'Gemini Models\tWeekly Limit Remaining\t98%\t2026-12-26T01:19:20Z',
    'Gemini Models\tFive Hour Limit Remaining\t92%\t2026-12-19T06:19:20Z',
  ].join('\n');
  const res = parseGoogle(tsv);
  assert.ok(res);
  assert.deepEqual(res.week, { remaining: 98, reset: Date.parse('2026-12-26T01:19:20Z') });
  assert.deepEqual(res.five, { remaining: 92, reset: Date.parse('2026-12-19T06:19:20Z') });
  assert.equal(typeof res.at, 'number');
  assert.equal(parseGoogle('Gemini Models\tWeekly Limit Remaining\t98%\t2026-12-26T01:19:20Z'), undefined);
});

test('readLessons validates records and sorts recent-first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lessons-'));
  try {
    const file = join(root, 'lessons.json');
    await writeFile(
      file,
      JSON.stringify([
        { area: 'ui', model: 'helium', effort: 'medium', result: 'ok', lesson: 'old', date: '2026-12-01' },
        { area: 'api', model: 'opus', effort: 'high', result: 'ok', lesson: 'bad date', date: '2026-02-30' },
        { area: 'meters', model: 'helium', effort: 'medium', result: 'ok', lesson: 'new', date: '2026-12-19', tokens: 100, seconds: 12 },
        { area: '', model: 'helium', effort: 'medium', result: 'ok', lesson: 'missing area', date: '2026-12-18' },
      ]),
    );
    const res = await readLessons(file);
    assert.deepEqual(res, [
      { area: 'meters', model: 'helium', effort: 'medium', result: 'ok', lesson: 'new', date: '2026-12-19', tokens: 100, seconds: 12 },
      { area: 'ui', model: 'helium', effort: 'medium', result: 'ok', lesson: 'old', date: '2026-12-01' },
    ]);
    assert.deepEqual(await readLessons(join(root, 'none.json')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const dirStat = (mtimeMs = 1000): TelemetryStat => ({
  isSymbolicLink: () => false,
  isDirectory: () => true,
  isFile: () => false,
  mtimeMs,
  size: 0,
});

const fileStat = (mtimeMs: number, size: number): TelemetryStat => ({
  isSymbolicLink: () => false,
  isDirectory: () => false,
  isFile: () => true,
  mtimeMs,
  size,
});

test('readAstra caches parsed rollout by mtime and size and lists each dir once per tick', async () => {
  const root = '/sessions';
  const yearDir = join(root, '2026');
  const monthDir = join(yearDir, '12');
  const dayDir = join(monthDir, '21');
  const rollout = join(dayDir, 'rollout-a.jsonl');

  let mtimeMs = 1000;
  let content = `${line1}\n${tok('2026-12-21T03:00:00Z', 100, 10, 20, 5, 120, 10, 2)}\n`;
  let readTailCalls = 0;
  const readdirCounts = new Map<string, number>();

  const fs: TelemetryFs = {
    async lstat(path) {
      if (path === root || path === yearDir || path === monthDir || path === dayDir) return dirStat();
      if (path === rollout) return fileStat(mtimeMs, content.length);
      throw new Error(`missing: ${path}`);
    },
    async readdir(path) {
      readdirCounts.set(path, (readdirCounts.get(path) ?? 0) + 1);
      if (path === root) return ['2026'];
      if (path === yearDir) return ['12'];
      if (path === monthDir) return ['21'];
      if (path === dayDir) return ['rollout-a.jsonl'];
      return [];
    },
    async readTail(file) {
      assert.equal(file, rollout);
      readTailCalls++;
      return content;
    },
  };

  // First read loads and parses.
  const first = await readAstra(root, fs);
  assert.ok(first);
  assert.equal(first.usage.total, 120);
  assert.equal(readTailCalls, 1);
  assert.deepEqual([...readdirCounts.values()], [1, 1, 1, 1]);

  // Second read with unchanged mtime and size skips readTail.
  const second = await readAstra(root, fs);
  assert.deepEqual(second, first);
  assert.equal(readTailCalls, 1);
  assert.deepEqual([...readdirCounts.values()], [2, 2, 2, 2]);

  // Mutating returned object does not corrupt cached entry.
  if (second) second.usage.total = 999999;
  const third = await readAstra(root, fs);
  assert.equal(third?.usage.total, 120);
  assert.equal(readTailCalls, 1);

  // Changed mtime triggers re-read.
  mtimeMs = 2000;
  content = `${line1}\n${tok('2026-12-21T03:01:00Z', 200, 10, 20, 5, 220, 15, 3)}\n`;
  const fourth = await readAstra(root, fs);
  assert.equal(fourth?.usage.total, 220);
  assert.equal(readTailCalls, 2);

  // Changed size with same mtime also triggers re-read.
  content = `${line1}\n${tok('2026-12-21T03:02:00Z', 1000, 10, 20, 5, 1020, 20, 4)}\n`;
  const fifth = await readAstra(root, fs);
  assert.equal(fifth?.usage.total, 1020);
  assert.equal(readTailCalls, 3);
});

test('readLessons caches parsed array by mtime and size', async () => {
  const file = '/tmp/lessons.json';
  let mtimeMs = 5000;
  let content = JSON.stringify([
    { area: 'sync', model: 'helium', effort: 'high', result: 'ok', lesson: 'v1', date: '2026-12-20' },
  ]);
  let readFileCalls = 0;

  const fs: LessonsFs = {
    async lstat(path) {
      if (path === file) return fileStat(mtimeMs, content.length);
      throw new Error(`missing: ${path}`);
    },
    async readFile(path) {
      assert.equal(path, file);
      readFileCalls++;
      return content;
    },
  };

  const first = await readLessons(file, fs);
  assert.equal(first.length, 1);
  assert.equal(first[0].lesson, 'v1');
  assert.equal(readFileCalls, 1);

  // Unchanged mtime/size does not re-read.
  const second = await readLessons(file, fs);
  assert.deepEqual(second, first);
  assert.equal(readFileCalls, 1);

  // Changed mtime triggers re-read.
  mtimeMs = 6000;
  content = JSON.stringify([
    { area: 'sync', model: 'helium', effort: 'high', result: 'ok', lesson: 'v2', date: '2026-12-21' },
  ]);
  const third = await readLessons(file, fs);
  assert.equal(third[0].lesson, 'v2');
  assert.equal(readFileCalls, 2);

  // Changed size with same mtime triggers re-read.
  content = JSON.stringify([
    { area: 'sync', model: 'helium', effort: 'high', result: 'ok', lesson: 'v3-longer', date: '2026-12-21' },
  ]);
  const fourth = await readLessons(file, fs);
  assert.equal(fourth[0].lesson, 'v3-longer');
  assert.equal(readFileCalls, 3);
});
