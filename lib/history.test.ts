import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { externalDirectory, parseHelium, scanHelium } from './history';

type ExtendedRun = ReturnType<typeof parseHelium> & { projectLabel?: string; lastActivity?: number };

const line = (obj: unknown): string => JSON.stringify(obj);

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orkestra-history-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('parseHelium', () => {
  it('parses a complete stream with result usage, edited files, and safe event labels', () => {
    const filename = '20261219-032738-fix-login-bug-4821.jsonl';
    const text = [
      line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'accept-edits' } }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          step_index: 1,
          tool_name: 'read_file',
          state: 'DONE',
          tool_info: { parameters: { Path: '/secret/dir/creds.env' } },
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          step_index: 2,
          tool_name: 'write_file',
          state: 'DONE',
          tool_info: { parameters: { Path: '/Users/me/proj/src/login.ts' } },
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          step_index: 3,
          tool_name: 'edit_file',
          state: 'DONE',
          tool_info: { parameters: { path: 'C:\\repo\\src\\login.ts' } },
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 4,
          state: 'RUNNING',
          text_delta: 'SUPER_SECRET_TEXT_DELTA',
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 4,
          state: 'DONE',
          usage: { input_tokens: 10, output_tokens: 5, thinking_tokens: 2, cache_read_tokens: 1, total_tokens: 18 },
        },
      }),
      line({
        event: 'result',
        result: {
          duration_seconds: 12.3,
          response: 'Updated login flow.',
          status: 'SUCCESS',
          usage: { input_tokens: 100, output_tokens: 50, thinking_tokens: 20, cache_read_tokens: 10, total_tokens: 180 },
          denied_actions: [],
        },
      }),
    ].join('\n');

    const run = parseHelium(text, filename, false);
    const expectedStart = new Date(2026, 11, 19, 3, 27, 38).getTime();

    assert.equal(run.id, `ext-${filename}`);
    assert.equal(run.name, 'fix-login-bug');
    assert.equal(run.project, 'external');
    assert.equal(run.source, 'external');
    assert.equal(run.model, 'helium');
    assert.equal(run.effort, 'medium');
    assert.equal(run.mode, 'edit');
    assert.equal(run.status, 'success');
    assert.equal(run.start, expectedStart);
    assert.equal(run.end, expectedStart + 12300);
    assert.deepEqual(run.usage, { input: 100, output: 50, thinking: 20, cached: 10, total: 180 });
    assert.deepEqual(run.files, ['login.ts']);
    assert.equal(run.report, 'Updated login flow.');
    assert.equal(run.diff, '');
    assert.equal('brief' in run, false);
    assert.equal('cwd' in run, false);

    const joinedEvents = run.events.join('\n');
    assert.equal(joinedEvents.includes('SUPER_SECRET_TEXT_DELTA'), false);
    assert.equal(joinedEvents.includes('creds.env'), false);
    assert.equal(joinedEvents.includes('/Users/me'), false);
    assert.ok(joinedEvents.includes('write_file done'));
    assert.ok(joinedEvents.includes('18 tok'));
  });

  it('sums DONE unique step_index usage when no result is present and honors alive flag', () => {
    const filename = '20261219-040000-stream-run-999.jsonl';
    const text = [
      line({ event: 'init', init: { model: 'gemini-helium-high', permission_mode: 'plan' } }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 1,
          state: 'DONE',
          usage: { input_tokens: 10, output_tokens: 2, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 12 },
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 1,
          state: 'DONE',
          usage: { input_tokens: 15, output_tokens: 5, thinking_tokens: 1, cache_read_tokens: 3, total_tokens: 24 },
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 2,
          state: 'RUNNING',
          usage: { input_tokens: 999, output_tokens: 999, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 1998 },
        },
      }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 3,
          state: 'DONE',
          usage: { input_tokens: 5, output_tokens: 5, thinking_tokens: 2, cache_read_tokens: 0, total_tokens: 12 },
        },
      }),
      '{"event":"step_update","truncated',
    ].join('\n');

    const running = parseHelium(text, filename, true);
    assert.equal(running.status, 'running');
    assert.equal(running.effort, 'high');
    assert.equal(running.mode, 'plan');
    assert.equal(running.end, null);
    assert.deepEqual(running.usage, { input: 20, output: 10, thinking: 3, cached: 3, total: 36 });

    const interrupted = parseHelium(text, filename, false);
    assert.equal(interrupted.status, 'interrupted');
  });

  it('handles malformed JSON, raw errors, and empty result usage safely', () => {
    const filename = '20261219-050000-oops-123.jsonl';
    const text = [
      '\uFEFFnot-json',
      'null',
      '42',
      '[]',
      line({ event: 'error', error: 'SECRET_STACK_TRACE /private/key' }),
      line({
        event: 'step_update',
        step_update: {
          step_type: 'agent_response',
          step_index: 1,
          state: 'DONE',
          usage: { input_tokens: 7, output_tokens: 3, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 10 },
        },
      }),
      line({ event: 'result', result: { status: 'FAILED', error: 'RAW_DB_PASSWORD', usage: {} } }),
    ].join('\r\n');

    const run = parseHelium(text, filename, false);
    assert.equal(run.status, 'failed');
    assert.equal(run.report, '');
    assert.deepEqual(run.usage, { input: 7, output: 3, thinking: 0, cached: 0, total: 10 });
    assert.equal(run.events.join(' ').includes('SECRET_STACK_TRACE'), false);
    assert.equal(run.warn?.includes('RAW_DB_PASSWORD'), false);
  });

  it('caps events to last 60 and redacts secrets + caps report to 5000 chars', () => {
    const filename = '20261219-060000-big-report-100.jsonl';
    const lines: string[] = [line({ event: 'init', init: { model: 'claude-opus-xhigh', permission_mode: 'accept-edits' } })];
    for (let i = 1; i <= 80; i++) {
      lines.push(line({ event: 'step_update', step_update: { step_type: 'tool', step_index: i, tool_name: `t_${i}`, state: 'DONE' } }));
    }
    const secretReport = [
      'sk-1234567890abcdefghijklmnop',
      'ghp_1234567890abcdefghijklmnop',
      'AKIA1234567890ABCDEF',
      'Authorization: Bearer my.secret.bearer.token',
      'password=supersecretpass',
      'https://user:urlpass123@example.com/path',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIB...\n-----END RSA PRIVATE KEY-----',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345',
      'A'.repeat(6000),
    ].join('\n');
    lines.push(line({ event: 'result', result: { status: 'SUCCESS', response: secretReport, duration_seconds: 1 } }));

    const run = parseHelium(lines.join('\n'), filename, false);
    assert.equal(run.model, 'opus');
    assert.equal(run.effort, 'xhigh');
    assert.equal(run.events.length, 60);
    assert.equal(run.events.some((e) => e.startsWith('t_1 ')), false);
    assert.equal(run.events.some((e) => e.startsWith('t_80 ')), true);
    assert.equal(run.report.length, 5000);
    for (const needle of [
      'sk-123456',
      'ghp_123456',
      'AKIA123456',
      'my.secret.bearer.token',
      'supersecretpass',
      'urlpass123',
      'MIIB...',
      'eyJhbGciOiJIUzI1NiJ9',
    ]) {
      assert.equal(run.report.includes(needle), false, `secret leaked: ${needle}`);
    }
  });
});

describe('scanHelium', () => {
  it('returns empty array for ENOENT dir', async () => {
    const runs = await scanHelium(path.join(tmpdir(), `missing-${Date.now()}-${Math.random()}`));
    assert.deepEqual(runs, []);
  });

  it('ignores osjob_ files, non-jsonl files, symlinked files, and symlinked dirs', async () => {
    await withTempDir(async (dir) => {
      await withTempDir(async (outsideDir) => {
        const target = path.join(outsideDir, 'outside.jsonl');
        await writeFile(
          target,
          line({ event: 'result', result: { status: 'SUCCESS', response: 'nope' } }),
        );
        await symlink(target, path.join(dir, '20261219-010000-linked-1.jsonl'));
        await writeFile(
          path.join(dir, 'osjob_20261219-010000-managed-1.jsonl'),
          line({ event: 'result', result: { status: 'SUCCESS', response: 'ignored' } }),
        );
        await writeFile(path.join(dir, 'notes.txt'), 'not jsonl');
        await writeFile(
          path.join(dir, '20261219-020000-real-run-99999999.jsonl'),
          line({ event: 'result', result: { status: 'SUCCESS', response: 'ok' } }),
        );

        const runs = await scanHelium(dir);
        assert.equal(runs.length, 1);
        assert.equal(runs[0]?.name, 'real-run');

        const linkDir = path.join(tmpdir(), `orkestra-link-${Date.now()}-${Math.random()}`);
        try {
          await symlink(dir, linkDir);
          assert.deepEqual(await scanHelium(linkDir), []);
        } finally {
          await rm(linkDir, { force: true });
        }
      });
    });
  });

  it('imports at most latest 200 files, checks PID liveness, and caches/invalidates properly', async () => {
    await withTempDir(async (dir) => {
      for (let i = 1; i <= 205; i++) {
        const hh = String(Math.floor(i / 60)).padStart(2, '0');
        const mm = String(i % 60).padStart(2, '0');
        await writeFile(
          path.join(dir, `20261219-${hh}${mm}00-job-${i}-99999999.jsonl`),
          line({ event: 'result', result: { status: 'SUCCESS', response: `r${i}` } }),
        );
      }

      const runs = await scanHelium(dir);
      assert.equal(runs.length, 200);
      assert.equal(runs[0]?.name, 'job-205');
      assert.equal(runs[199]?.name, 'job-6');

      const liveFile = path.join(dir, `20261219-235900-live-${process.pid}.jsonl`);
      await writeFile(liveFile, line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan' } }));
      let liveRuns = await scanHelium(dir);
      const live = liveRuns.find((r) => r.name === 'live');
      assert.equal(live?.status, 'running');

      await writeFile(
        liveFile,
        [
          line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan' } }),
          line({ event: 'result', result: { status: 'SUCCESS', response: 'done' } }),
        ].join('\n'),
      );
      const future = new Date(Date.now() + 5000);
      await utimes(liveFile, future, future);
      liveRuns = await scanHelium(dir);
      assert.equal(liveRuns.find((r) => r.name === 'live')?.status, 'success');

      // Mutating returned array must not corrupt cache.
      const first = liveRuns.find((r) => r.name === 'live');
      assert.ok(first);
      first.events.push('mutated');
      const again = await scanHelium(dir);
      assert.equal(again.find((r) => r.name === 'live')?.events.includes('mutated'), false);

      // Update complete file with same length but newer mtime to verify invalidation.
      await writeFile(
        liveFile,
        [
          line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan' } }),
          line({ event: 'result', result: { status: 'SUCCESS', response: 'GOOD' } }),
        ].join('\n'),
      );
      const later = new Date(Date.now() + 10000);
      await utimes(liveFile, later, later);
      const updated = await scanHelium(dir);
      assert.equal(updated.find((r) => r.name === 'live')?.report, 'GOOD');
    });
  });

  it('caps read size on oversized files while keeping init and result', async () => {
    await withTempDir(async (dir) => {
      const bigFile = path.join(dir, '20261219-120000-huge-99999999.jsonl');
      const head = line({ event: 'init', init: { model: 'gemini-helium-high', permission_mode: 'accept-edits' } });
      const filler = line({ event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, state: 'RUNNING', text_delta: 'x'.repeat(2000) } });
      const tail = line({ event: 'result', result: { status: 'SUCCESS', response: 'finished', duration_seconds: 5 } });
      const content = `${head}\n${Array.from({ length: 1200 }, () => filler).join('\n')}\n${tail}\n`;
      await writeFile(bigFile, content);

      const [run] = await scanHelium(dir);
      assert.ok(run);
      assert.equal(run.model, 'helium');
      assert.equal(run.effort, 'high');
      assert.equal(run.mode, 'edit');
      assert.equal(run.status, 'success');
      assert.equal(run.report, 'finished');
      assert.ok(run.warn?.includes('truncated'));
    });
  });

  it('tracks external cwd via WeakMap without serializing cwd, sets projectLabel basename and lastActivity', async () => {
    const filename = '20261219-071500-chat-ui-99999999.jsonl';
    const posixText = [
      line({ event: 'init', init: { model: 'gemini-helium-high', permission_mode: 'accept-edits', cwd: '/Users/alice/Documents/MyProject/' } }),
      line({ event: 'result', result: { status: 'SUCCESS', response: 'ok', duration_seconds: 4 } }),
    ].join('\n');
    const posixRun = parseHelium(posixText, filename, false) as ExtendedRun;
    assert.equal('cwd' in posixRun, false);
    assert.equal(externalDirectory(posixRun), '/Users/alice/Documents/MyProject/');
    assert.equal(posixRun.projectLabel, 'MyProject');
    assert.equal(posixRun.lastActivity, new Date(2026, 11, 19, 7, 15, 0).getTime() + 4000);
    assert.equal(JSON.stringify(posixRun).includes('/Users/alice'), false);

    const winRun = parseHelium(
      line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan', cwd: 'C:\\work\\night-shift\\' } }),
      '20261219-072000-efficiency-99999999.jsonl',
      false,
    ) as ExtendedRun;
    assert.equal('cwd' in winRun, false);
    assert.equal(externalDirectory(winRun), 'C:\\work\\night-shift\\');
    assert.equal(winRun.projectLabel, 'night-shift');

    const rootRun = parseHelium(
      line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan', cwd: 'C:\\' } }),
      '20261219-072500-root-99999999.jsonl',
      false,
    ) as ExtendedRun;
    assert.equal(rootRun.projectLabel, undefined);

    await withTempDir(async (dir) => {
      const f = path.join(dir, filename);
      await writeFile(f, posixText);
      const [first] = await scanHelium(dir) as ExtendedRun[];
      assert.ok(first);
      assert.equal('cwd' in first, false);
      assert.equal(externalDirectory(first), '/Users/alice/Documents/MyProject/');
      assert.equal(first.projectLabel, 'MyProject');

      // Cache hit must preserve WeakMap directory mapping.
      const [second] = await scanHelium(dir) as ExtendedRun[];
      assert.ok(second);
      assert.equal('cwd' in second, false);
      assert.equal(externalDirectory(second), '/Users/alice/Documents/MyProject/');
    });
  });

  it('prevents false live states from stale mtime, invalid PID, and duplicate PIDs', async () => {
    await withTempDir(async (dir) => {
      const staleFile = path.join(dir, `20261219-080000-stale-live-${process.pid}.jsonl`);
      await writeFile(staleFile, line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan' } }));
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await utimes(staleFile, old, old);

      const sysPidFile = path.join(dir, '20261219-080500-sys-pid-1.jsonl');
      await writeFile(sysPidFile, line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan' } }));

      const staleStat = await stat(staleFile);
      const runs = await scanHelium(dir) as ExtendedRun[];
      const stale = runs.find((r) => r.name === 'stale-live');
      const sysPid = runs.find((r) => r.name === 'sys-pid');
      assert.equal(stale?.status, 'interrupted');
      assert.equal(stale?.lastActivity, Math.floor(staleStat.mtimeMs));
      assert.equal(sysPid?.status, 'interrupted');

      // When two incomplete fresh files share the same alive PID, only the newest is running.
      const olderDup = path.join(dir, `20261219-090000-older-dup-${process.pid}.jsonl`);
      const newerDup = path.join(dir, `20261219-090100-newer-dup-${process.pid}.jsonl`);
      await writeFile(olderDup, line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan' } }));
      await writeFile(newerDup, line({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'plan', cwd: '/Users/alice/Documents/LiveProj' } }));
      const tOlder = new Date(Date.now() - 20_000);
      const tNewer = new Date(Date.now() - 2_000);
      await utimes(olderDup, tOlder, tOlder);
      await utimes(newerDup, tNewer, tNewer);
      const newerStat = await stat(newerDup);

      const dupRuns = await scanHelium(dir) as ExtendedRun[];
      const older = dupRuns.find((r) => r.name === 'older-dup');
      const newer = dupRuns.find((r) => r.name === 'newer-dup');
      assert.equal(older?.status, 'interrupted');
      assert.equal(newer?.status, 'running');
      assert.equal(newer?.lastActivity, Math.floor(newerStat.mtimeMs));
      assert.equal(externalDirectory(newer!), '/Users/alice/Documents/LiveProj');
    });
  });
});
