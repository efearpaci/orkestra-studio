import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { capture, type Frame } from './changes';
import { active, empty, execute } from './runner';
import type { Run } from './types';
import { buildRepairBrief, computeInputHash, validateChanges } from './validation';

async function withWorkspace(fn: (dirs: { root: string; briefs: string; logs: string; cwd: string }) => Promise<void>) {
  const rawRoot = await mkdtemp(join(tmpdir(), 'orkestra-val-'));
  const root = await realpath(rawRoot);
  const briefs = join(root, 'briefs');
  const logs = join(root, 'logs');
  const cwd = join(root, 'project');
  await mkdir(briefs, { recursive: true });
  await mkdir(logs, { recursive: true });
  await mkdir(cwd, { recursive: true });
  try {
    await fn({ root, briefs, logs, cwd });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function makeRun(cwd: string, overrides: Partial<Run> = {}): Run {
  return {
    id: `val-${Math.random().toString(16).slice(2, 10)}`,
    name: 'Validation test',
    project: 'proj-1',
    model: 'helium',
    effort: 'medium',
    mode: 'edit',
    status: 'running',
    start: Date.now(),
    end: null,
    usage: empty(),
    events: ['Worker starting'],
    report: '',
    files: [],
    diff: '',
    source: 'studio',
    brief: 'ORIGINAL_USER_BRIEF_DO_NOT_LEAK',
    cwd,
    verify: true,
    ...overrides,
  };
}

function argValue(args: ReadonlyArray<string>, flag: string): string {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return '';
  return args[idx + 1] ?? '';
}

async function writeHeliumLog(
  logsDir: string,
  tag: string,
  total: number,
  response: string,
  input = total,
  output = 0,
): Promise<void> {
  const lines = [
    JSON.stringify({ event: 'init', init: { model: 'gemini-helium-medium', permission_mode: 'edit' } }),
    JSON.stringify({ event: 'step_update', step_type: 'tool', tool_name: 'edit_file', state: 'DONE' }),
    JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        duration_seconds: 1.2,
        response,
        usage: { input_tokens: input, output_tokens: output, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: total },
      },
    }),
  ];
  await writeFile(join(logsDir, `20261219-100000-${tag}-123.jsonl`), lines.join('\n') + '\n');
}

type FakeCall = { tag: string; briefFile: string; briefText: string; args: string[] };

function createFakeSpawn(
  handler: (call: FakeCall, controls: { emitStdout: (s: string) => void; close: (code: number) => void; fail: (err: Error) => void; onKill: (fn: () => void) => void }) => Promise<void> | void,
) {
  const calls: FakeCall[] = [];
  const spawnFn = ((_cmd: string, args: ReadonlyArray<string>) => {
    const emitter = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let killHandler: (() => void) | undefined;
    let closed = false;
    const child = Object.assign(emitter, {
      stdout,
      stderr,
      stdin: null,
      pid: undefined,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill(sig?: NodeJS.Signals | number) {
        if (closed) return false;
        child.signalCode = typeof sig === 'string' ? sig : 'SIGTERM';
        if (killHandler) killHandler();
        else close(null);
        return true;
      },
    });
    const close = (code: number | null) => {
      if (closed) return;
      closed = true;
      child.exitCode = code;
      stdout.end();
      stderr.end();
      emitter.emit('close', code, child.signalCode);
    };
    const argList = [...args];
    const tag = argValue(argList, '-n');
    const briefFile = argValue(argList, '-f');
    void (async () => {
      const briefText = briefFile ? await readFile(briefFile, 'utf8').catch(() => '') : '';
      const call: FakeCall = { tag, briefFile, briefText, args: argList };
      calls.push(call);
      await handler(call, {
        emitStdout: (s: string) => {
          stdout.write(s);
        },
        close: (code: number) => close(code),
        fail: (err: Error) => {
          if (closed) return;
          closed = true;
          emitter.emit('error', err);
        },
        onKill: (fn: () => void) => {
          killHandler = fn;
        },
      });
    })();
    return child as unknown as ChildProcess;
  }) as unknown as typeof import('node:child_process').spawn;
  return { spawnFn, calls };
}

test('validateChanges checks JS/mjs/cjs via node --check stdin and JSON via JSON.parse with deterministic hash', async () => {
  await withWorkspace(async ({ cwd }) => {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }));
    await writeFile(join(cwd, 'app.js'), 'export const old = 1;\n');
    await writeFile(join(cwd, 'mod.mjs'), 'export const m = 1;\n');
    await writeFile(join(cwd, 'util.cjs'), 'module.exports = 1;\n');
    await writeFile(join(cwd, 'data.json'), '{"ok":false}\n');
    await writeFile(join(cwd, 'notes.md'), 'before\n');
    const before = await capture(cwd);

    await writeFile(join(cwd, 'app.js'), 'export const next = 2;\n');
    await writeFile(join(cwd, 'mod.mjs'), 'export const m = 2;\n');
    await writeFile(join(cwd, 'util.cjs'), 'module.exports = { v: 2 };\n');
    await writeFile(join(cwd, 'data.json'), '{"ok":true}\n');
    await writeFile(join(cwd, 'notes.md'), 'after\n');
    const after = await capture(cwd);

    const pass = await validateChanges(before, after);
    assert.equal(pass.state, 'partial');
    assert.equal(pass.checked, 4);
    assert.equal(pass.unsupported, 1);
    assert.equal(pass.failures.length, 0);
    assert.equal(pass.canAutoRepair, false);
    assert.match(pass.hash ?? '', /^[0-9a-f]{64}$/);
    assert.match(pass.summary, /notes\.md/);
    assert.match(pass.summary, /not full validation/i);
    assert.equal(
      pass.hash,
      computeInputHash([
        { rel: 'app.js', kind: 'node-check-module', content: 'export const next = 2;\n' },
        { rel: 'data.json', kind: 'json-parse', content: '{"ok":true}\n' },
        { rel: 'mod.mjs', kind: 'node-check-module', content: 'export const m = 2;\n' },
        { rel: 'util.cjs', kind: 'node-check-commonjs', content: 'module.exports = { v: 2 };\n' },
      ]),
    );
  });
});

test('validateChanges reports skipped explicitly when no supported files changed', async () => {
  await withWorkspace(async ({ cwd }) => {
    await writeFile(join(cwd, 'README.md'), 'v1\n');
    const before = await capture(cwd);
    await writeFile(join(cwd, 'README.md'), 'v2\n');
    await writeFile(join(cwd, 'types.ts'), 'export type X = string;\n');
    const after = await capture(cwd);

    const pass = await validateChanges(before, after);
    assert.equal(pass.state, 'skipped');
    assert.equal(pass.checked, 0);
    assert.equal(pass.unsupported, 2);
    assert.equal(pass.hash, undefined);
    assert.match(pass.summary, /No changed JS\/mjs\/cjs\/JSON files/i);
    assert.match(pass.summary, /Not a full validation/i);
  });
});

test('validateChanges refuses symlinks, secrets, oversized inputs, and marks ambiguous failures non-repairable', async () => {
  const before: Frame = { files: {}, skipped: [], truncated: false, warnings: [], bytes: 0, redacted: 0 };
  const after: Frame = {
    files: {
      'secret.json': '{bad',
      'big.js': 'const x = 1;\n'.repeat(30),
      'tsconfig.json': '{\n// comment\n"compilerOptions": {}\n',
    },
    skipped: ['linked.js'],
    truncated: false,
    warnings: [],
    bytes: 500,
    redacted: 0,
  };
  const pass = await validateChanges(before, after, { maxFileBytes: 100 });
  assert.equal(pass.state, 'escalated');
  assert.equal(pass.checked, 1);
  assert.equal(pass.skipped, 3);
  assert.equal(pass.ambiguous, true);
  assert.equal(pass.canAutoRepair, false);
  assert.match(pass.summary, /linked\.js/);
  assert.match(pass.summary, /JSONC/);
  assert.equal(buildRepairBrief(pass.failures).includes('tsconfig.json'), false);

  const redactedAfter: Frame = {
    files: { 'a.js': 'const apiKey = "[REDACTED]"; const x = ;\n' },
    skipped: [],
    truncated: false,
    warnings: ['redacted secret-like token(s)'],
    bytes: 40,
    redacted: 1,
  };
  const redactedPass = await validateChanges(before, redactedAfter);
  assert.equal(redactedPass.state, 'escalated');
  assert.equal(redactedPass.canAutoRepair, false);
});

test('validateChanges enforces per-file timeout and marks module ambiguity without package.json type', async () => {
  const before: Frame = { files: {}, skipped: [], truncated: false, warnings: [], bytes: 0, redacted: 0 };
  const after: Frame = {
    files: { 'entry.js': 'import x from "./x.js";\n' },
    skipped: [],
    truncated: false,
    warnings: [],
    bytes: 24,
    redacted: 0,
  };
  const ambPass = await validateChanges(before, after, {
    nodeCheck: async () => ({
      ok: false,
      exitCode: 1,
      stderr: "[stdin]:1\nimport x from './x.js';\nSyntaxError: Cannot use import statement outside a module\n",
      timedOut: false,
      aborted: false,
    }),
  });
  assert.equal(ambPass.state, 'escalated');
  assert.equal(ambPass.canAutoRepair, false);

  const timeoutPass = await validateChanges(before, after, {
    nodeCheck: async () => ({ ok: false, exitCode: null, stderr: '', timedOut: true, aborted: false }),
  });
  assert.equal(timeoutPass.state, 'escalated');
  assert.equal(timeoutPass.canAutoRepair, false);
  assert.match(timeoutPass.summary, /timed out/i);
});

test('execute runs one bounded Helium correction with failure-only brief, unique logs, token sum, and revalidation', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }));
    await writeFile(join(cwd, 'index.js'), 'export const value = 1;\n');
    const run = makeRun(cwd);
    const notifications: number[] = [];
    let attempt = 0;
    let repairStartStatus = '';
    let repairActive = false;
    const { spawnFn, calls } = createFakeSpawn(async (call, c) => {
      attempt++;
      if (attempt === 1) {
        await writeFile(join(cwd, 'index.js'), 'export const value = ;\n');
        await writeHeliumLog(logs, call.tag, 1000, 'Initial edit done', 800, 200);
      } else {
        repairStartStatus = run.status;
        repairActive = active.has(run.id);
        await writeFile(join(cwd, 'index.js'), 'export const value = 2;\n');
        await writeHeliumLog(logs, call.tag, 450, 'Fixed syntax error', 350, 100);
      }
      c.close(0);
    });

    await execute(run, briefs, () => notifications.push(Date.now()), { spawn: spawnFn, logDir: logs, pollIntervalMs: 25 });

    assert.equal(repairStartStatus, 'running');
    assert.equal(repairActive, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.tag, `osjob_${run.id}`);
    assert.equal(calls[1]?.tag, `osjob_${run.id}_fix1`);
    assert.notEqual(calls[0]?.briefFile, calls[1]?.briefFile);
    assert.equal(calls[1]?.briefText.includes('ORIGINAL_USER_BRIEF_DO_NOT_LEAK'), false);
    assert.match(calls[1]?.briefText ?? '', /index\.js/);
    assert.match(calls[1]?.briefText ?? '', /SyntaxError/);
    assert.equal(run.status, 'success');
    assert.equal(run.validation?.state, 'passed');
    assert.equal(run.validation?.attempts, 2);
    assert.match(run.validation?.hash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(run.usage.total, 1450);
    assert.equal(run.usage.input, 1150);
    assert.equal(run.usage.output, 300);
    assert.equal(active.has(run.id), false);
    assert.ok(typeof run.lastActivity === 'number' && run.lastActivity >= run.start);
    assert.ok(notifications.length >= 2);
    assert.ok(run.events.some((e) => e.includes('correction 1/1')));
    assert.ok(run.events.some((e) => e.includes('Revalidation passed')));
    await assert.rejects(() => readFile(calls[0]!.briefFile));
    await assert.rejects(() => readFile(calls[1]!.briefFile));
  });
});

test('execute stops after one failed correction attempt without a second retry', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }));
    const run = makeRun(cwd);
    const { spawnFn, calls } = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 'broken.js'), 'export const bad = ;\n');
      await writeHeliumLog(logs, call.tag, 300, 'Still broken');
      c.close(0);
    });

    await execute(run, briefs, () => {}, { spawn: spawnFn, logDir: logs, pollIntervalMs: 25 });

    assert.equal(calls.length, 2);
    assert.equal(run.status, 'failed');
    assert.equal(run.validation?.state, 'failed');
    assert.equal(run.validation?.attempts, 2);
    assert.equal(run.usage.total, 600);
    assert.match(run.validation?.summary ?? '', /Unresolved after 1 correction/);
    assert.ok(run.warn);
  });
});

test('execute does not retry on provider failure during correction and preserves tokens', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    await writeFile(join(cwd, 'config.json'), '{"a":1}\n');
    const run = makeRun(cwd);
    let attempt = 0;
    const { spawnFn, calls } = createFakeSpawn(async (call, c) => {
      attempt++;
      if (attempt === 1) {
        await writeFile(join(cwd, 'config.json'), '{"a":}\n');
        await writeHeliumLog(logs, call.tag, 500, 'Edited config');
        c.close(0);
      } else {
        await writeHeliumLog(logs, call.tag, 120, '');
        c.emitStdout('DENIED: tool blocked\n');
        c.close(1);
      }
    });

    await execute(run, briefs, () => {}, { spawn: spawnFn, logDir: logs, pollIntervalMs: 25 });

    assert.equal(calls.length, 2);
    assert.equal(run.status, 'failed');
    assert.equal(run.validation?.state, 'escalated');
    assert.equal(run.validation?.attempts, 1);
    assert.equal(run.usage.total, 620);
    assert.match(run.validation?.summary ?? '', /No further retries/);
  });
});

test('execute leaves original edit failures and opt-out runs untouched', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    const failedRun = makeRun(cwd, { verify: true });
    const f1 = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 'bad.js'), 'const x = ;\n');
      await writeHeliumLog(logs, call.tag, 200, 'Failed edit');
      c.close(1);
    });
    await execute(failedRun, briefs, () => {}, { spawn: f1.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(f1.calls.length, 1);
    assert.equal(failedRun.status, 'failed');
    assert.equal(failedRun.validation, undefined);

    const optOutRun = makeRun(cwd, { verify: false });
    const f2 = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 'bad2.js'), 'const y = ;\n');
      await writeHeliumLog(logs, call.tag, 200, 'Unverified edit');
      c.close(0);
    });
    await execute(optOutRun, briefs, () => {}, { spawn: f2.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(f2.calls.length, 1);
    assert.equal(optOutRun.status, 'success');
    assert.equal(optOutRun.validation, undefined);
  });
});

test('execute respects token budget, time budget, cancellation, and project root changes', async () => {
  await withWorkspace(async ({ root, briefs, logs, cwd }) => {
    const tokenRun = makeRun(cwd);
    const tSpawn = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 't.json'), '{bad');
      await writeHeliumLog(logs, call.tag, 1000, 'Over budget');
      c.close(0);
    });
    await execute(tokenRun, briefs, () => {}, { spawn: tSpawn.spawnFn, logDir: logs, tokenBudget: 500, pollIntervalMs: 25 });
    assert.equal(tSpawn.calls.length, 1);
    assert.equal(tokenRun.status, 'failed');
    assert.equal(tokenRun.validation?.state, 'escalated');
    assert.match(tokenRun.validation?.summary ?? '', /Token budget/);

    const timeRun = makeRun(cwd);
    const dSpawn = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 'd.json'), '{bad');
      await writeHeliumLog(logs, call.tag, 100, 'Short deadline');
      c.close(0);
    });
    await execute(timeRun, briefs, () => {}, { spawn: dSpawn.spawnFn, logDir: logs, timeoutMs: 2000, minRepairTimeMs: 5000, pollIntervalMs: 25 });
    assert.equal(dSpawn.calls.length, 1);
    assert.equal(timeRun.status, 'failed');
    assert.equal(timeRun.validation?.state, 'escalated');
    assert.match(timeRun.validation?.summary ?? '', /Time budget/);

    const cancelRun = makeRun(cwd);
    let cancelAttempt = 0;
    const cSpawn = createFakeSpawn(async (call, c) => {
      cancelAttempt++;
      if (cancelAttempt === 1) {
        await writeFile(join(cwd, 'c.json'), '{bad');
        await writeHeliumLog(logs, call.tag, 100, 'Needs fix');
        c.close(0);
      } else {
        c.onKill(() => c.close(1));
        setTimeout(() => active.get(cancelRun.id)?.cancel(), 20);
      }
    });
    await execute(cancelRun, briefs, () => {}, { spawn: cSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(cancelRun.status, 'cancelled');
    assert.equal(cancelRun.validation?.state, 'escalated');
    assert.equal(active.has(cancelRun.id), false);

    const movedDir = join(root, 'moved');
    const swapRun = makeRun(cwd);
    const sSpawn = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 's.json'), '{"ok":true}\n');
      await writeHeliumLog(logs, call.tag, 100, 'Moved root');
      await rename(cwd, movedDir);
      await symlink(movedDir, cwd, 'dir');
      c.close(0);
    });
    await execute(swapRun, briefs, () => {}, { spawn: sSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(sSpawn.calls.length, 1);
    assert.equal(swapRun.status, 'failed');
    assert.equal(swapRun.validation?.state, 'escalated');
    assert.match(swapRun.validation?.summary ?? '', /Project location changed/);
  });
});

test('execute keeps status running during validation to allow cancellation', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }));
    const cancelDuringVal = makeRun(cwd);
    let sawRunningInValidation = false;
    const vSpawn = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 'v.js'), 'export const x = 1;\n');
      await writeHeliumLog(logs, call.tag, 100, 'Edited v.js');
      c.close(0);
    });
    await execute(cancelDuringVal, briefs, () => {}, {
      spawn: vSpawn.spawnFn,
      logDir: logs,
      pollIntervalMs: 25,
      validationOptions: {
        nodeCheck: async () => {
          sawRunningInValidation = cancelDuringVal.status === 'running' && active.has(cancelDuringVal.id);
          active.get(cancelDuringVal.id)?.cancel();
          return { ok: false, exitCode: null, stderr: '', timedOut: false, aborted: true };
        },
      },
    });
    assert.equal(sawRunningInValidation, true);
    assert.equal(vSpawn.calls.length, 1);
    assert.equal(cancelDuringVal.status, 'cancelled');
    assert.equal(cancelDuringVal.validation?.state, 'escalated');
    assert.equal(active.has(cancelDuringVal.id), false);
  });
});

test('execute escalates after correction when invalid files are removed or nothing is checked', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }));
    const runNew = makeRun(cwd);
    let nAttempt = 0;
    const nSpawn = createFakeSpawn(async (call, c) => {
      nAttempt++;
      if (nAttempt === 1) {
        await writeFile(join(cwd, 'newbad.js'), 'export const x = ;\n');
        await writeHeliumLog(logs, call.tag, 150, 'Created broken file');
      } else {
        await rm(join(cwd, 'newbad.js'), { force: true });
        await writeHeliumLog(logs, call.tag, 100, 'Deleted broken file');
      }
      c.close(0);
    });
    await execute(runNew, briefs, () => {}, { spawn: nSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(nSpawn.calls.length, 2);
    assert.equal(runNew.status, 'failed');
    assert.equal(runNew.validation?.state, 'escalated');
    assert.equal(runNew.validation?.attempts, 2);
    assert.match(runNew.validation?.summary ?? '', /newbad\.js/);

    await writeFile(join(cwd, 'existing.js'), 'export const a = 1;\n');
    await writeFile(join(cwd, 'other.js'), 'export const b = 1;\n');
    const runExisting = makeRun(cwd);
    let eAttempt = 0;
    const eSpawn = createFakeSpawn(async (call, c) => {
      eAttempt++;
      if (eAttempt === 1) {
        await writeFile(join(cwd, 'existing.js'), 'export const a = ;\n');
        await writeFile(join(cwd, 'other.js'), 'export const b = 2;\n');
        await writeHeliumLog(logs, call.tag, 150, 'Edited files');
      } else {
        await rm(join(cwd, 'existing.js'), { force: true });
        await writeHeliumLog(logs, call.tag, 100, 'Removed failing file');
      }
      c.close(0);
    });
    await execute(runExisting, briefs, () => {}, { spawn: eSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(eSpawn.calls.length, 2);
    assert.equal(runExisting.status, 'failed');
    assert.equal(runExisting.validation?.state, 'escalated');
    assert.equal(runExisting.validation?.attempts, 2);
    assert.match(runExisting.validation?.summary ?? '', /existing\.js/);

    await writeFile(join(cwd, 'revert.js'), 'export const r = 1;\n');
    const runRevert = makeRun(cwd);
    let rAttempt = 0;
    const rSpawn = createFakeSpawn(async (call, c) => {
      rAttempt++;
      if (rAttempt === 1) {
        await writeFile(join(cwd, 'revert.js'), 'export const r = ;\n');
        await writeHeliumLog(logs, call.tag, 120, 'Broke revert.js');
      } else {
        await writeFile(join(cwd, 'revert.js'), 'export const r = 1;\n');
        await writeHeliumLog(logs, call.tag, 90, 'Reverted revert.js');
      }
      c.close(0);
    });
    await execute(runRevert, briefs, () => {}, { spawn: rSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(rSpawn.calls.length, 2);
    assert.equal(runRevert.status, 'failed');
    assert.equal(runRevert.validation?.state, 'escalated');
    assert.equal(runRevert.validation?.attempts, 2);
    assert.match(runRevert.validation?.summary ?? '', /No checked files/i);
  });
});

test('execute treats exact missing read_file footer as warning only on exit 0 for initial and repair', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    const recoveredRun = makeRun(cwd, { verify: false });
    const initSpawn = createFakeSpawn(async (call, c) => {
      await writeFile(join(cwd, 'ok.js'), 'export const ok = 1;\n');
      await writeHeliumLog(logs, call.tag, 220, 'Completed with missing probe');
      c.emitStdout('tool error: read_file: file does not exist\n');
      c.close(0);
    });
    await execute(recoveredRun, briefs, () => {}, { spawn: initSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(initSpawn.calls.length, 1);
    assert.equal(recoveredRun.status, 'success');
    assert.equal(recoveredRun.validation, undefined);
    assert.match(recoveredRun.warn ?? '', /tool error: read_file: file does not exist/);

    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }));
    await writeFile(join(cwd, 'fixme.js'), 'export const v = 1;\n');
    const repairRun = makeRun(cwd, { verify: true });
    let attempt = 0;
    const repairSpawn = createFakeSpawn(async (call, c) => {
      attempt++;
      if (attempt === 1) {
        await writeFile(join(cwd, 'fixme.js'), 'export const v = ;\n');
        await writeHeliumLog(logs, call.tag, 200, 'Initial syntax error');
        c.emitStdout('tool error: read_file: file does not exist\n');
      } else {
        await writeFile(join(cwd, 'fixme.js'), 'export const v = 2;\n');
        await writeHeliumLog(logs, call.tag, 180, 'Repaired syntax error');
        c.emitStdout('tool error: read_file: file does not exist\n');
      }
      c.close(0);
    });
    await execute(repairRun, briefs, () => {}, { spawn: repairSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(repairSpawn.calls.length, 2);
    assert.equal(repairRun.status, 'success');
    assert.equal(repairRun.validation?.state, 'passed');
    assert.equal(repairRun.validation?.attempts, 2);
    assert.match(repairRun.warn ?? '', /tool error: read_file: file does not exist/);
  });
});

test('execute keeps DENIED, nonzero exits, and near-miss read_file errors as hard failures', async () => {
  await withWorkspace(async ({ briefs, logs, cwd }) => {
    const deniedRun = makeRun(cwd, { verify: true });
    const deniedSpawn = createFakeSpawn(async (call, c) => {
      await writeHeliumLog(logs, call.tag, 100, 'Blocked');
      c.emitStdout('DENIED: tool blocked\n');
      c.close(0);
    });
    await execute(deniedRun, briefs, () => {}, { spawn: deniedSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(deniedRun.status, 'failed');
    assert.equal(deniedRun.validation, undefined);
    assert.match(deniedRun.warn ?? '', /DENIED: tool blocked/);

    const nonzeroRun = makeRun(cwd, { verify: true });
    const nonzeroSpawn = createFakeSpawn(async (call, c) => {
      await writeHeliumLog(logs, call.tag, 100, 'Exited nonzero');
      c.emitStdout('tool error: read_file: file does not exist\n');
      c.close(1);
    });
    await execute(nonzeroRun, briefs, () => {}, { spawn: nonzeroSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
    assert.equal(nonzeroRun.status, 'failed');
    assert.equal(nonzeroRun.validation, undefined);
    assert.match(nonzeroRun.warn ?? '', /tool error: read_file: file does not exist/);

    for (const line of [
      'tool error: read_file: file does not exist: extra',
      'tool error: read_file: file does not exist ',
      'tool error: edit_file: file does not exist',
    ]) {
      const nearMissRun = makeRun(cwd, { verify: true });
      const nearMissSpawn = createFakeSpawn(async (call, c) => {
        await writeHeliumLog(logs, call.tag, 100, 'Near miss');
        c.emitStdout(line + '\n');
        c.close(0);
      });
      await execute(nearMissRun, briefs, () => {}, { spawn: nearMissSpawn.spawnFn, logDir: logs, pollIntervalMs: 25 });
      assert.equal(nearMissRun.status, 'failed');
      assert.equal(nearMissRun.validation, undefined);
      assert.ok((nearMissRun.warn ?? '').includes(line));
    }
  });
});
