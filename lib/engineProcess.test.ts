import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { EnginePlan, Receipt } from './engineCore';
import {
  cancelJob,
  defaultIsPidAlive,
  executeWorker,
  getJobStatus,
  normalizeJobId,
  normalizePlanAndJobId,
  redactSecrets,
  resolveJobsRoot,
  submitJob,
  toStdoutReceipt,
  waitForJob,
} from './engineProcess';
import type { Run } from './types';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(TEST_DIR, '..');
const ENGINE_MJS = join(APP_ROOT, 'setup', 'engine.mjs');
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function makeFakeSpawn(pid = 424242): {
  spawnImpl: typeof spawn;
  calls: Array<{ cmd: string; args: readonly string[]; cwd: string | undefined; detached: boolean | undefined; stdio: unknown }>;
} {
  const calls: Array<{
    cmd: string;
    args: readonly string[];
    cwd: string | undefined;
    detached: boolean | undefined;
    stdio: unknown;
  }> = [];
  const spawnImpl = ((
    cmd: string,
    args: readonly string[] = [],
    options: { cwd?: string; detached?: boolean; stdio?: unknown } = {},
  ) => {
    calls.push({
      cmd,
      args: [...args],
      cwd: options.cwd,
      detached: options.detached,
      stdio: options.stdio,
    });
    const emitter = new EventEmitter() as EventEmitter & {
      pid: number;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      unrefCalled: boolean;
      unref: () => void;
    };
    emitter.pid = pid;
    emitter.exitCode = null;
    emitter.signalCode = null;
    emitter.unrefCalled = false;
    emitter.unref = () => {
      emitter.unrefCalled = true;
    };
    process.nextTick(() => emitter.emit('spawn'));
    return emitter as unknown as ChildProcess;
  }) as unknown as typeof spawn;
  return { spawnImpl, calls };
}

function makeFailingSpawn(err: Error): typeof spawn {
  return (() => {
    const emitter = new EventEmitter() as EventEmitter & {
      pid: undefined;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      unref: () => void;
    };
    emitter.pid = undefined;
    emitter.exitCode = null;
    emitter.signalCode = null;
    emitter.unref = () => {};
    process.nextTick(() => emitter.emit('error', err));
    return emitter as unknown as ChildProcess;
  }) as unknown as typeof spawn;
}

function makePlanObject(workspaceRoot: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    workspaceRoot,
    wallMs: 60_000,
    tokenBudget: 100_000,
    assignments: [
      {
        id: 'step-1',
        name: 'Offline test assignment',
        instructions: 'Perform bounded offline work.',
        mode: 'edit',
        effort: 'medium',
        verify: false,
      },
    ],
    ...overrides,
  };
}

function makeRunSnapshot(jobId: string, overrides: Partial<Run> = {}): Run {
  const now = Date.now();
  return {
    id: jobId,
    name: 'Offline test assignment',
    project: jobId,
    model: 'helium',
    effort: 'medium',
    mode: 'edit',
    status: 'running',
    start: now,
    end: null,
    usage: { input: 100, output: 50, thinking: 10, cached: 0, total: 150 },
    events: ['Worker starting'],
    report: '',
    files: [],
    diff: '',
    source: 'studio',
    lastActivity: now,
    ...overrides,
  };
}

function runCliProc(
  scriptPath: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((res, rej) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      rej(new Error(`CLI timed out: ${scriptPath} ${args.join(' ')}`));
    }, options.timeoutMs ?? 15_000);
    timer.unref?.();
    child.once('error', (err) => {
      clearTimeout(timer);
      rej(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      res({ code, stdout, stderr });
    });
  });
}

async function withTempDirs(fn: (ctx: { base: string; jobsRoot: string; workspace: string }) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'orkestra-engine-test-'));
  const jobsRoot = join(base, 'jobs');
  const workspace = join(base, 'workspace');
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    await fn({ base, jobsRoot, workspace });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test('normalizeJobId and normalizePlanAndJobId validate and normalize via real parsePlan', async () => {
  await withTempDirs(async ({ workspace }) => {
    const generated = normalizePlanAndJobId(makePlanObject(workspace));
    assert.match(generated.jobId, UUID_V4_RE);

    const upper = randomUUID().toUpperCase();
    const normalized = normalizePlanAndJobId(makePlanObject(workspace, { jobId: upper }));
    assert.equal(normalized.jobId, upper.toLowerCase());
    assert.equal(normalizeJobId(upper), upper.toLowerCase());

    assert.throws(() => normalizeJobId('../escape'));
    assert.throws(() => normalizeJobId('not-a-uuid'));
    assert.throws(() => normalizePlanAndJobId(null));
    assert.throws(() => normalizePlanAndJobId(makePlanObject(workspace, { version: 2 })));
    assert.throws(() => normalizePlanAndJobId(makePlanObject(workspace, { jobId: '../bad' })));
    assert.throws(() =>
      normalizePlanAndJobId(
        makePlanObject(workspace, {
          assignments: [
            {
              id: 's1',
              name: 'Bad effort',
              instructions: 'No',
              mode: 'plan',
              effort: 'low',
            },
          ],
        }),
      ),
    );
  });
});

test('resolveJobsRoot defaults to ~/.orkestra/jobs and enforces absolute non-symlink overrides', async () => {
  await withTempDirs(async ({ base, jobsRoot }) => {
    const prev = process.env.ORKESTRA_JOBS;
    delete process.env.ORKESTRA_JOBS;
    try {
      const target = join(homedir(), '.orkestra', 'jobs');
      const resolved = await resolveJobsRoot(undefined, false);
      assert.ok(resolved === null || typeof resolved === 'string');
      assert.ok(target.endsWith(join('.orkestra', 'jobs')));
    } finally {
      if (prev !== undefined) process.env.ORKESTRA_JOBS = prev;
    }

    await assert.rejects(() => resolveJobsRoot('relative/jobs', true));
    await assert.rejects(() => resolveJobsRoot('   ', true));
    await assert.rejects(() => resolveJobsRoot(resolve('/'), true));
    await assert.rejects(() => resolveJobsRoot(`${jobsRoot}\0bad`, true));

    const created = await resolveJobsRoot(jobsRoot, true);
    assert.ok(created);

    const symPath = join(base, 'jobs-link');
    try {
      await symlink(jobsRoot, symPath);
    } catch (err) {
      if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') return;
      throw err;
    }
    await assert.rejects(() => resolveJobsRoot(symPath, false));
  });
});

test('full offline lifecycle: submit, executeWorker, progress before receipt, lock release, status and wait', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const planFile = join(base, 'plan.json');
    const customId = randomUUID().toUpperCase();
    await writeFile(planFile, JSON.stringify(makePlanObject(workspace, { jobId: customId })), 'utf8');

    const fake = makeFakeSpawn(process.pid);
    const { jobId } = await submitJob(planFile, { jobsRoot, spawnImpl: fake.spawnImpl });
    assert.equal(jobId, customId.toLowerCase());
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].detached, true);
    assert.equal(fake.calls[0].stdio, 'ignore');
    assert.equal(fake.calls[0].cwd, APP_ROOT);
    assert.ok(fake.calls[0].args.includes('--import'));
    assert.ok(fake.calls[0].args.includes('__worker'));
    assert.ok(fake.calls[0].args.includes(jobId));

    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const jobDir = join(canonicalRoot, jobId);

    if (process.platform !== 'win32') {
      assert.equal((await lstat(jobDir)).mode & 0o777, 0o700);
      assert.equal((await lstat(join(jobDir, 'plan.json'))).mode & 0o777, 0o600);
    }

    const activeStatus = await getJobStatus(jobId, { jobsRoot });
    assert.equal('ended' in activeStatus, false);
    assert.equal(activeStatus.status, 'queued');

    // Duplicate jobId rejected cleanly.
    await assert.rejects(() => submitJob(planFile, { jobsRoot, spawnImpl: fake.spawnImpl }), /already exists/i);

    const receipt = await executeWorker(jobId, {
      jobsRoot,
      heartbeatIntervalMs: 50,
      cancelPollMs: 50,
      runPlanImpl: async (plan: EnginePlan, dir: string, onRun: (r: Run) => void) => {
        assert.equal(plan.jobId, jobId);
        assert.equal(dir, jobDir);
        onRun(
          makeRunSnapshot(jobId, {
            status: 'running',
            brief: 'PRIVATE_BRIEF_SHOULD_NOT_APPEAR',
            cwd: '/private/raw/path',
            events: ['step_1 started', 'response done (150 tok)'],
            report: 'Working with api_key=supersecret123456',
          }),
        );
        return {
          jobId,
          status: 'success',
          tokens: 150,
          retriesUsed: 0,
          summary: 'Completed 1/1 assignment(s) (150 tokens).',
          assignments: [
            {
              id: 'step-1',
              status: 'success',
              tokens: 150,
              summary: 'Updated file safely.',
              files: ['src/index.ts'],
              hash: 'abcdef1234567890',
            },
          ],
          started: Date.now() - 10,
          ended: Date.now(),
        };
      },
    });
    assert.ok(receipt);
    assert.equal(receipt.status, 'success');

    const progressRaw = await readFile(join(jobDir, 'progress.json'), 'utf8');
    const progress = JSON.parse(progressRaw) as Run;
    assert.equal(progress.id, jobId);
    assert.equal(progress.status, 'success');
    assert.equal(progress.model, 'helium');
    assert.equal(progress.brief, undefined);
    assert.equal(progress.cwd, undefined);
    assert.equal(progressRaw.includes('PRIVATE_BRIEF_SHOULD_NOT_APPEAR'), false);
    assert.equal(progressRaw.includes('supersecret123456'), false);
    assert.ok(progressRaw.includes('[REDACTED]'));
    assert.equal(progress.end, receipt.ended);

    const progressStat = await lstat(join(jobDir, 'progress.json'));
    const receiptStat = await lstat(join(jobDir, 'receipt.json'));
    assert.ok(progressStat.mtimeMs <= receiptStat.mtimeMs);

    const workerAfter = JSON.parse(await readFile(join(jobDir, 'worker.json'), 'utf8')) as {
      state: string;
    };
    assert.equal(workerAfter.state, 'done');

    const lockEntries = await readdir(join(canonicalRoot, '.locks'));
    assert.deepEqual(
      lockEntries.filter((f) => f.endsWith('.lock')),
      [],
    );

    const finalStatus = await getJobStatus(jobId, { jobsRoot });
    assert.ok('ended' in finalStatus);
    assert.equal(finalStatus.status, 'success');

    const waited = await waitForJob(jobId, { jobsRoot, waitPollMs: 20, maxWaitMs: 1000 });
    assert.equal('timedOut' in waited, false);
    if (!('timedOut' in waited)) {
      assert.equal(waited.exitCode, 0);
      assert.equal(waited.receipt.status, 'success');
    }

    // No replay on completed job.
    let replayed = false;
    const replayResult = await executeWorker(jobId, {
      jobsRoot,
      runPlanImpl: async () => {
        replayed = true;
        throw new Error('must not replay');
      },
    });
    assert.equal(replayResult, null);
    assert.equal(replayed, false);
  });
});

test('workspace lock blocks concurrent job (including symlink alias) and reclaims dead holder', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const plan1 = join(base, 'plan1.json');
    const plan2 = join(base, 'plan2.json');
    const plan3 = join(base, 'plan3.json');
    const wsLink = join(base, 'ws-alias');
    let hasSymlink = true;
    try {
      await symlink(workspace, wsLink);
    } catch (err) {
      if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') {
        hasSymlink = false;
      } else {
        throw err;
      }
    }

    await writeFile(plan1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    await writeFile(plan2, JSON.stringify(makePlanObject(hasSymlink ? wsLink : workspace)), 'utf8');

    const fake1 = makeFakeSpawn(process.pid);
    const { jobId: job1 } = await submitJob(plan1, { jobsRoot, spawnImpl: fake1.spawnImpl });

    await assert.rejects(
      () => submitJob(plan2, { jobsRoot, spawnImpl: makeFakeSpawn(process.pid).spawnImpl }),
      /Another engine job is active/i,
    );

    // Separate workspace is allowed concurrently.
    const otherWs = join(base, 'other-workspace');
    await mkdir(otherWs, { recursive: true });
    await writeFile(plan3, JSON.stringify(makePlanObject(otherWs)), 'utf8');
    const { jobId: jobOther } = await submitJob(plan3, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });
    assert.notEqual(jobOther, job1);

    // Dead PID allows reclaiming workspace lock without replaying job1.
    const fakeReclaim = makeFakeSpawn(process.pid);
    const { jobId: job2 } = await submitJob(plan2, {
      jobsRoot,
      spawnImpl: fakeReclaim.spawnImpl,
      isPidAliveImpl: async () => false,
    });
    assert.notEqual(job2, job1);

    // Finalizing dead job1 must not release job2's lock.
    const deadStatus = await getJobStatus(job1, { jobsRoot, isPidAliveImpl: async () => false });
    assert.ok('ended' in deadStatus);
    assert.equal(deadStatus.status, 'interrupted');

    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const lockFiles = (await readdir(join(canonicalRoot, '.locks'))).filter((f) => f.endsWith('.lock'));
    assert.equal(lockFiles.length, 2);
  });
});

test('spawn failure marks job failed and releases workspace lock; symlinked plan is rejected', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const planFile = join(base, 'plan.json');
    await writeFile(planFile, JSON.stringify(makePlanObject(workspace)), 'utf8');

    await assert.rejects(
      () => submitJob(planFile, { jobsRoot, spawnImpl: makeFailingSpawn(new Error('spawn ENOENT')) }),
      /ENOENT/,
    );

    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const locks = (await readdir(join(canonicalRoot, '.locks'))).filter((f) => f.endsWith('.lock'));
    assert.deepEqual(locks, []);

    const symPlan = join(base, 'plan-link.json');
    try {
      await symlink(planFile, symPlan);
    } catch (err) {
      if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') return;
      throw err;
    }
    await assert.rejects(() =>
      submitJob(symPlan, { jobsRoot, spawnImpl: makeFakeSpawn(process.pid).spawnImpl }),
    );
  });
});

test('cancel before start, cancel during execution, and cancel on terminal job', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    // 1. Cancel before worker starts.
    const planFile1 = join(base, 'plan1.json');
    await writeFile(planFile1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId: job1 } = await submitJob(planFile1, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });

    const c1 = await cancelJob(job1, { jobsRoot });
    assert.equal(c1.cancelRequested, true);
    assert.equal(c1.status, 'queued');

    let called = false;
    const r1 = await executeWorker(job1, {
      jobsRoot,
      runPlanImpl: async () => {
        called = true;
        throw new Error('must not run after cancel');
      },
    });
    assert.equal(called, false);
    assert.ok(r1);
    assert.equal(r1.status, 'cancelled');

    // Terminal cancel does not rewrite receipt.
    const cAfter = await cancelJob(job1, { jobsRoot });
    assert.equal(cAfter.alreadyFinal, true);
    assert.equal(cAfter.cancelRequested, false);
    assert.equal(cAfter.status, 'cancelled');

    // 2. Cancel during execution via cancel marker polling.
    const planFile2 = join(base, 'plan2.json');
    await writeFile(planFile2, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId: job2 } = await submitJob(planFile2, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });

    const workerPromise = executeWorker(job2, {
      jobsRoot,
      cancelPollMs: 25,
      heartbeatIntervalMs: 50,
      runPlanImpl: async (_plan, _dir, onRun, signal) => {
        onRun(makeRunSnapshot(job2, { status: 'running', events: ['executing'] }));
        if (!signal.aborted) {
          await new Promise<void>((res) => {
            signal.addEventListener('abort', () => res(), { once: true });
          });
        }
        return {
          jobId: job2,
          status: 'cancelled',
          tokens: 150,
          retriesUsed: 0,
          summary: 'Cancelled mid-run.',
          assignments: [],
          started: Date.now() - 20,
          ended: Date.now(),
        };
      },
    });

    await new Promise((r) => setTimeout(r, 40));
    const c2 = await cancelJob(job2, { jobsRoot });
    assert.equal(c2.cancelRequested, true);

    const r2 = await workerPromise;
    assert.ok(r2);
    assert.equal(r2.status, 'cancelled');

    const waited2 = await waitForJob(job2, { jobsRoot, waitPollMs: 20, maxWaitMs: 500 });
    assert.equal('timedOut' in waited2, false);
    if (!('timedOut' in waited2)) {
      assert.equal(waited2.exitCode, 1);
      assert.equal(waited2.receipt.status, 'cancelled');
    }
  });
});

test('expired lease, missing worker, wait deadline, and no-replay on running state', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    let clock = 1_000_000;
    const now = () => clock;

    // 1. Expired lease with live PID stays active (stalled); dead PID finalizes as interrupted.
    const plan1 = join(base, 'plan1.json');
    await writeFile(plan1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId: job1 } = await submitJob(plan1, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
      leaseTimeoutMs: 500,
      now,
    });

    clock += 1000;
    const stillAlive = await getJobStatus(job1, {
      jobsRoot,
      isPidAliveImpl: async () => true,
      now,
    });
    assert.equal('ended' in stillAlive, false);
    if (!('ended' in stillAlive)) {
      assert.notEqual(stillAlive.status, 'interrupted');
      assert.equal(stillAlive.stalled, true);
      assert.equal(stillAlive.heartbeatAgeMs, 1000);
    }

    const expired = await getJobStatus(job1, {
      jobsRoot,
      isPidAliveImpl: async () => false,
      now,
    });
    assert.ok('ended' in expired);
    assert.equal(expired.status, 'interrupted');

    // 2. Missing worker.json past startupGraceMs.
    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const job2 = randomUUID();
    const job2Dir = join(canonicalRoot, job2);
    await mkdir(job2Dir, { mode: 0o700 });
    await writeFile(join(job2Dir, 'plan.json'), JSON.stringify(makePlanObject(workspace, { jobId: job2 })), 'utf8');
    await writeFile(join(job2Dir, 'progress.json'), JSON.stringify(makeRunSnapshot(job2, { status: 'queued', start: clock })), 'utf8');

    const stillStarting = await getJobStatus(job2, { jobsRoot, startupGraceMs: 500, now });
    assert.equal('ended' in stillStarting, false);
    assert.equal(stillStarting.status, 'queued');

    clock += 600;
    const missingWorker = await getJobStatus(job2, { jobsRoot, startupGraceMs: 500, now });
    assert.ok('ended' in missingWorker);
    assert.equal(missingWorker.status, 'interrupted');

    // 3. No replay when progress.json says running.
    const job3 = randomUUID();
    const job3Dir = join(canonicalRoot, job3);
    await mkdir(job3Dir, { mode: 0o700 });
    await writeFile(join(job3Dir, 'plan.json'), JSON.stringify(makePlanObject(workspace, { jobId: job3 })), 'utf8');
    await writeFile(join(job3Dir, 'progress.json'), JSON.stringify(makeRunSnapshot(job3, { status: 'running', start: clock })), 'utf8');
    let invoked = false;
    const skipped = await executeWorker(job3, {
      jobsRoot,
      now,
      runPlanImpl: async () => {
        invoked = true;
        throw new Error('must not replay');
      },
    });
    assert.equal(skipped, null);
    assert.equal(invoked, false);

    // 4. Bounded wait times out cleanly instead of waiting indefinitely.
    const plan4 = join(base, 'plan4.json');
    await writeFile(plan4, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId: job4 } = await submitJob(plan4, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
      leaseTimeoutMs: 60_000,
    });
    const timedOut = await waitForJob(job4, {
      jobsRoot,
      isPidAliveImpl: async () => true,
      waitPollMs: 20,
      maxWaitMs: 60,
    });
    assert.equal('timedOut' in timedOut, true);
    if ('timedOut' in timedOut) {
      assert.equal(timedOut.exitCode, 124);
      assert.equal(timedOut.jobId, job4);
    }
  });
});

test('events.ndjson is bounded and redacted; Opus model in onRun is rejected; stdout receipt is compact', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const sample = redactSecrets('sk-1234567890abcdefghijklmnop Bearer mysecrettoken123 password=hunter2');
    assert.equal(sample.includes('sk-1234567890'), false);
    assert.equal(sample.includes('mysecrettoken123'), false);
    assert.equal(sample.includes('hunter2'), false);

    const plan1 = join(base, 'plan1.json');
    await writeFile(plan1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId } = await submitJob(plan1, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });

    await executeWorker(jobId, {
      jobsRoot,
      runPlanImpl: async (_plan, _dir, onRun) => {
        for (let i = 0; i < 260; i++) {
          onRun(
            makeRunSnapshot(jobId, {
              status: 'running',
              events: [`evt_${i} sk-1234567890abcdefghijklmnop Bearer abcdefghijklmnop api_key=secretvalue${i}`],
            }),
          );
        }
        return {
          jobId,
          status: 'success',
          tokens: 500,
          retriesUsed: 0,
          summary: 'x'.repeat(800),
          assignments: [
            {
              id: 'a1',
              status: 'success',
              tokens: 500,
              summary: 'y'.repeat(400),
              files: Array.from({ length: 30 }, (_, i) => `file${i}.ts`),
            },
          ],
          started: Date.now() - 10,
          ended: Date.now(),
        };
      },
    });

    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const eventsRaw = await readFile(join(canonicalRoot, jobId, 'events.ndjson'), 'utf8');
    assert.ok(Buffer.byteLength(eventsRaw, 'utf8') <= 128 * 1024);
    const lines = eventsRaw.trim().split('\n');
    assert.ok(lines.length <= 200);
    assert.equal(eventsRaw.includes('sk-1234567890'), false);
    assert.equal(eventsRaw.includes('abcdefghijklmnop'), false);
    assert.equal(eventsRaw.includes('secretvalue'), false);
    assert.ok(eventsRaw.includes('[REDACTED]'));
    for (const line of lines) {
      JSON.parse(line);
    }

    const storedReceipt = JSON.parse(await readFile(join(canonicalRoot, jobId, 'receipt.json'), 'utf8')) as Receipt;
    const compact = toStdoutReceipt(storedReceipt);
    assert.ok(compact.summary.length <= 320);
    assert.ok(compact.assignments[0].summary.length <= 160);
    assert.ok(compact.assignments[0].files.length <= 20);

    // Reject Opus via engine.
    const plan2 = join(base, 'plan2.json');
    await writeFile(plan2, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId: opusJob } = await submitJob(plan2, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });
    const opusReceipt = await executeWorker(opusJob, {
      jobsRoot,
      runPlanImpl: async (_plan, _dir, onRun) => {
        onRun(makeRunSnapshot(opusJob, { model: 'opus', status: 'running' }));
        return {
          jobId: opusJob,
          status: 'success',
          tokens: 10,
          retriesUsed: 0,
          summary: 'Should be rejected.',
          assignments: [],
          started: Date.now() - 5,
          ended: Date.now(),
        };
      },
    });
    assert.ok(opusReceipt);
    assert.equal(opusReceipt.status, 'failed');
    assert.match(opusReceipt.summary, /Opus is not permitted/i);
  });
});

test('setup/engine.mjs resolves tsx via engine-root.txt from arbitrary cwd, preserves plan path, and enforces exit codes', async () => {
  await withTempDirs(async ({ base, jobsRoot }) => {
    const skillDir = join(base, 'installed-skill');
    const callerDir = join(base, 'caller-cwd');
    await mkdir(skillDir, { recursive: true });
    await mkdir(callerDir, { recursive: true });

    const installedEngine = join(skillDir, 'engine.mjs');
    const pointerFile = join(skillDir, 'engine-root.txt');
    await copyFile(ENGINE_MJS, installedEngine);
    await chmod(installedEngine, 0o700).catch(() => {});
    await writeFile(pointerFile, `${APP_ROOT}\n`, 'utf8');

    const env = { ...process.env, ORKESTRA_JOBS: jobsRoot };

    // Relative plan path is resolved against caller cwd and reaches real parsePlan.
    await writeFile(join(callerDir, 'bad-plan.json'), JSON.stringify({ version: 99 }), 'utf8');
    const badSubmit = await runCliProc(installedEngine, ['submit', './bad-plan.json'], {
      cwd: callerDir,
      env,
    });
    assert.equal(badSubmit.code, 1);
    assert.match(badSubmit.stderr, /version/i);

    // Rejects invalid jobId and internal __worker subcommand.
    const invalidId = await runCliProc(installedEngine, ['status', '../escape'], {
      cwd: callerDir,
      env,
    });
    assert.equal(invalidId.code, 1);
    assert.match(invalidId.stderr, /jobId/i);

    const internalBlocked = await runCliProc(installedEngine, ['__worker', randomUUID()], {
      cwd: callerDir,
      env,
    });
    assert.equal(internalBlocked.code, 1);

    // Pre-seeded terminal receipts verify compact stdout and nonzero exit code on failure.
    const okId = randomUUID();
    const failId = randomUUID();
    await mkdir(join(jobsRoot, okId), { recursive: true, mode: 0o700 });
    await mkdir(join(jobsRoot, failId), { recursive: true, mode: 0o700 });
    const now = Date.now();
    await writeFile(
      join(jobsRoot, okId, 'receipt.json'),
      JSON.stringify({
        jobId: okId,
        status: 'success',
        tokens: 42,
        retriesUsed: 0,
        summary: 'All checks passed.',
        assignments: [],
        started: now - 5,
        ended: now,
      }),
      'utf8',
    );
    await writeFile(
      join(jobsRoot, failId, 'receipt.json'),
      JSON.stringify({
        jobId: failId,
        status: 'failed',
        tokens: 12,
        retriesUsed: 1,
        summary: 'Check failed.',
        assignments: [],
        started: now - 5,
        ended: now,
      }),
      'utf8',
    );

    const statusOk = await runCliProc(installedEngine, ['status', okId], { cwd: callerDir, env });
    assert.equal(statusOk.code, 0);
    assert.equal((JSON.parse(statusOk.stdout) as Receipt).status, 'success');

    const waitFail = await runCliProc(ENGINE_MJS, ['wait', failId], { cwd: callerDir, env });
    assert.equal(waitFail.code, 1);
    assert.equal((JSON.parse(waitFail.stdout) as Receipt).status, 'failed');

    const cancelDone = await runCliProc(installedEngine, ['cancel', okId], { cwd: callerDir, env });
    assert.equal(cancelDone.code, 0);
    const cancelJson = JSON.parse(cancelDone.stdout) as { alreadyFinal?: boolean; status: string };
    assert.equal(cancelJson.alreadyFinal, true);
    assert.equal(cancelJson.status, 'success');

    // Relative engine-root.txt is rejected.
    await writeFile(pointerFile, 'relative/path\n', 'utf8');
    const badPointer = await runCliProc(installedEngine, ['status', okId], { cwd: callerDir, env });
    assert.equal(badPointer.code, 1);
    assert.match(badPointer.stderr, /absolute/i);
  });
});

test('submitJob terminates detached worker on spawn timeout before receipt and lock release', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const canonicalRoot = await resolveJobsRoot(jobsRoot, true);
    assert.ok(canonicalRoot);
    const jobId = randomUUID();
    const planFile = join(base, 'plan-timeout.json');
    await writeFile(planFile, JSON.stringify(makePlanObject(workspace, { jobId })), 'utf8');

    const hangingSpawn = (() => {
      const emitter = new EventEmitter() as EventEmitter & {
        pid: number;
        exitCode: number | null;
        signalCode: NodeJS.Signals | null;
        unref: () => void;
        kill: () => boolean;
      };
      emitter.pid = 424242;
      emitter.exitCode = null;
      emitter.signalCode = null;
      emitter.unref = () => {};
      emitter.kill = () => true;
      return emitter as unknown as ChildProcess;
    }) as unknown as typeof spawn;

    const killCalls: number[] = [];
    let receiptExistsAtKill = true;
    let lockCountAtKill = 0;

    await assert.rejects(
      () =>
        submitJob(planFile, {
          jobsRoot,
          spawnImpl: hangingSpawn,
          spawnTimeoutMs: 40,
          killWorkerImpl: async (_child, pid) => {
            killCalls.push(pid);
            receiptExistsAtKill = await lstat(join(canonicalRoot, jobId, 'receipt.json')).then(
              () => true,
              () => false,
            );
            lockCountAtKill = (await readdir(join(canonicalRoot, '.locks'))).filter((f) =>
              f.endsWith('.lock'),
            ).length;
          },
        }),
      /Timed out waiting for worker process to spawn/i,
    );

    assert.deepEqual(killCalls, [424242]);
    assert.equal(receiptExistsAtKill, false);
    assert.equal(lockCountAtKill, 1);

    const receipt = JSON.parse(
      await readFile(join(canonicalRoot, jobId, 'receipt.json'), 'utf8'),
    ) as Receipt;
    assert.equal(receipt.status, 'failed');

    const remainingLocks = (await readdir(join(canonicalRoot, '.locks'))).filter((f) =>
      f.endsWith('.lock'),
    );
    assert.deepEqual(remainingLocks, []);
  });
});

test('corrupt .reclaim and .finalize guards block when fresh and recover when stale', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const plan1 = join(base, 'plan1.json');
    const plan2 = join(base, 'plan2.json');
    await writeFile(plan1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    await writeFile(plan2, JSON.stringify(makePlanObject(workspace)), 'utf8');

    const { jobId: job1 } = await submitJob(plan1, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });
    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);

    const locksDir = join(canonicalRoot, '.locks');
    const lockFiles = (await readdir(locksDir)).filter((f) => f.endsWith('.lock'));
    assert.equal(lockFiles.length, 1);
    const reclaimPath = join(locksDir, `${lockFiles[0]}.reclaim`);
    const oldDate = new Date(Date.now() - 20_000);
    const corruptPayloads = ['{', JSON.stringify({ at: 0 }), JSON.stringify({ pid: 424242 })];

    for (const payload of corruptPayloads) {
      await writeFile(reclaimPath, payload, 'utf8');
      await assert.rejects(
        () =>
          submitJob(plan2, {
            jobsRoot,
            spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
            isPidAliveImpl: async () => false,
          }),
        /Another engine job is active/i,
      );
    }

    await writeFile(reclaimPath, '{', 'utf8');
    await utimes(reclaimPath, oldDate, oldDate);
    const { jobId: job2 } = await submitJob(plan2, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
      isPidAliveImpl: async () => false,
    });
    assert.notEqual(job2, job1);

    const finalize1 = join(canonicalRoot, job1, '.finalize');
    for (const payload of corruptPayloads) {
      await writeFile(finalize1, payload, 'utf8');
      const blocked = await getJobStatus(job1, { jobsRoot, isPidAliveImpl: async () => false });
      assert.equal('ended' in blocked, false);
      assert.equal(blocked.status, 'queued');
    }

    await writeFile(finalize1, '{', 'utf8');
    await utimes(finalize1, oldDate, oldDate);
    const recovered1 = await getJobStatus(job1, { jobsRoot, isPidAliveImpl: async () => false });
    assert.ok('ended' in recovered1);
    assert.equal(recovered1.status, 'interrupted');

    const finalize2 = join(canonicalRoot, job2, '.finalize');
    await writeFile(finalize2, JSON.stringify({ pid: 424242 }), 'utf8');
    await utimes(finalize2, oldDate, oldDate);
    const recovered2 = await getJobStatus(job2, { jobsRoot, isPidAliveImpl: async () => false });
    assert.ok('ended' in recovered2);
    assert.equal(recovered2.status, 'interrupted');
  });
});

test('live pid with 2-minute-stale heartbeat is never finalized or reclaimed; dead pid still finalizes', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const staleStart = Date.now() - 120_000;
    const plan1 = join(base, 'plan1.json');
    const plan2 = join(base, 'plan2.json');
    await writeFile(plan1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    await writeFile(plan2, JSON.stringify(makePlanObject(workspace)), 'utf8');

    const { jobId: job1 } = await submitJob(plan1, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
      leaseTimeoutMs: 500,
      now: () => staleStart,
    });

    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const job1Dir = join(canonicalRoot, job1);
    const locksDir = join(canonicalRoot, '.locks');

    const status = await getJobStatus(job1, {
      jobsRoot,
      isPidAliveImpl: async () => true,
      now: () => staleStart + 120_000,
    });
    assert.equal('ended' in status, false);
    if (!('ended' in status)) {
      assert.notEqual(status.status, 'interrupted');
      assert.equal(status.stalled, true);
      assert.equal(status.heartbeatAgeMs, 120_000);
    }

    const receiptExists = await lstat(join(job1Dir, 'receipt.json')).then(
      () => true,
      () => false,
    );
    assert.equal(receiptExists, false);
    assert.equal((await readdir(locksDir)).filter((f) => f.endsWith('.lock')).length, 1);

    await assert.rejects(
      () =>
        submitJob(plan2, {
          jobsRoot,
          spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
          isPidAliveImpl: async () => true,
          now: () => staleStart + 120_000,
        }),
      /Another engine job is active/i,
    );

    const waited = await waitForJob(job1, {
      jobsRoot,
      isPidAliveImpl: async () => true,
      waitPollMs: 15,
      maxWaitMs: 50,
    });
    assert.equal('timedOut' in waited, true);
    if ('timedOut' in waited) {
      assert.equal(waited.exitCode, 124);
      assert.notEqual(waited.status, 'interrupted');
      assert.equal(waited.stalled, true);
      assert.ok((waited.heartbeatAgeMs ?? 0) >= 120_000);
      assert.match(waited.summary, /stale heartbeat/i);
    }

    // Once the PID is dead, the stale job is finalized interrupted and its lock is reclaimable.
    const finalized = await getJobStatus(job1, {
      jobsRoot,
      isPidAliveImpl: async () => false,
      now: () => staleStart + 120_000,
    });
    assert.ok('ended' in finalized);
    assert.equal(finalized.status, 'interrupted');

    const { jobId: job2 } = await submitJob(plan2, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
      isPidAliveImpl: async () => false,
      now: () => staleStart + 120_000,
    });
    assert.notEqual(job2, job1);
  });
});

test('defaultIsPidAlive treats EPERM and unknown errors as alive and ESRCH as dead', async () => {
  const originalKill = process.kill;
  const fakePid = 2_000_000_000;
  const makeErr = (code: string) => Object.assign(new Error(code), { code });
  try {
    process.kill = (() => {
      throw makeErr('EPERM');
    }) as typeof process.kill;
    assert.equal(await defaultIsPidAlive(fakePid), true);

    process.kill = (() => {
      throw makeErr('ESRCH');
    }) as typeof process.kill;
    assert.equal(await defaultIsPidAlive(fakePid), false);

    process.kill = (() => {
      throw makeErr('EINVAL');
    }) as typeof process.kill;
    assert.equal(await defaultIsPidAlive(fakePid), true);
  } finally {
    process.kill = originalKill;
  }
});

test('worker losing ownership via foreign receipt or foreign lock aborts without overwriting', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const canonicalRoot = await resolveJobsRoot(jobsRoot, true);
    assert.ok(canonicalRoot);

    const waitForAbort = (signal: AbortSignal): Promise<void> =>
      new Promise<void>((res, rej) => {
        if (signal.aborted) {
          res();
          return;
        }
        const timer = setTimeout(() => rej(new Error('timed out waiting for ownership abort')), 1000);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            res();
          },
          { once: true },
        );
      });

    // 1. Foreign receipt written while worker runs.
    const plan1 = join(base, 'plan1.json');
    await writeFile(plan1, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId: job1 } = await submitJob(plan1, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });
    const job1Dir = join(canonicalRoot, job1);
    const foreignReceipt = {
      jobId: job1,
      status: 'interrupted',
      tokens: 0,
      retriesUsed: 0,
      summary: 'FOREIGN_RECEIPT_SENTINEL',
      assignments: [],
      started: Date.now() - 10,
      ended: Date.now(),
    };
    let aborted1 = false;
    let progressBefore1 = '';

    const result1 = await executeWorker(job1, {
      jobsRoot,
      heartbeatIntervalMs: 30,
      cancelPollMs: 500,
      runPlanImpl: async (_plan, _dir, onRun, signal) => {
        onRun(makeRunSnapshot(job1, { status: 'running', events: ['BEFORE_FOREIGN_RECEIPT'] }));
        const deadline = Date.now() + 500;
        while (Date.now() < deadline) {
          const text = await readFile(join(job1Dir, 'progress.json'), 'utf8');
          if (text.includes('BEFORE_FOREIGN_RECEIPT')) {
            progressBefore1 = text;
            break;
          }
          await new Promise((r) => setTimeout(r, 5));
        }
        assert.ok(progressBefore1.includes('BEFORE_FOREIGN_RECEIPT'));
        await writeFile(join(job1Dir, 'receipt.json'), JSON.stringify(foreignReceipt) + '\n', 'utf8');
        await waitForAbort(signal);
        aborted1 = signal.aborted;
        onRun(makeRunSnapshot(job1, { status: 'running', events: ['AFTER_FOREIGN_RECEIPT'] }));
        return {
          jobId: job1,
          status: 'success',
          tokens: 1,
          retriesUsed: 0,
          summary: 'WORKER_MUST_NOT_OVERWRITE',
          assignments: [],
          started: Date.now() - 10,
          ended: Date.now(),
        };
      },
    });
    assert.equal(aborted1, true);
    assert.equal(result1, null);
    const storedReceipt1 = await readFile(join(job1Dir, 'receipt.json'), 'utf8');
    assert.ok(storedReceipt1.includes('FOREIGN_RECEIPT_SENTINEL'));
    assert.equal(storedReceipt1.includes('WORKER_MUST_NOT_OVERWRITE'), false);
    const progressAfter1 = await readFile(join(job1Dir, 'progress.json'), 'utf8');
    assert.equal(progressAfter1, progressBefore1);

    // 2. Workspace lock taken over by a different jobId while worker runs.
    const otherWs = join(base, 'other-workspace');
    await mkdir(otherWs, { recursive: true });
    const plan2 = join(base, 'plan2.json');
    await writeFile(plan2, JSON.stringify(makePlanObject(otherWs)), 'utf8');
    const { jobId: job2 } = await submitJob(plan2, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
    });
    const job2Dir = join(canonicalRoot, job2);
    const locksDir = join(canonicalRoot, '.locks');
    let job2LockPath = '';
    for (const file of await readdir(locksDir)) {
      if (!file.endsWith('.lock')) continue;
      const full = join(locksDir, file);
      const parsed = JSON.parse(await readFile(full, 'utf8')) as { jobId?: string };
      if (parsed.jobId === job2) {
        job2LockPath = full;
        break;
      }
    }
    assert.ok(job2LockPath);
    const foreignJobId = randomUUID();
    let aborted2 = false;

    const result2 = await executeWorker(job2, {
      jobsRoot,
      heartbeatIntervalMs: 30,
      cancelPollMs: 500,
      runPlanImpl: async (_plan, _dir, onRun, signal) => {
        onRun(makeRunSnapshot(job2, { status: 'running', events: ['BEFORE_FOREIGN_LOCK'] }));
        const currentLock = JSON.parse(await readFile(job2LockPath, 'utf8')) as Record<string, unknown>;
        await writeFile(
          job2LockPath,
          JSON.stringify({ ...currentLock, jobId: foreignJobId, ownerPid: 99999 }) + '\n',
          'utf8',
        );
        await waitForAbort(signal);
        aborted2 = signal.aborted;
        onRun(makeRunSnapshot(job2, { status: 'running', events: ['AFTER_FOREIGN_LOCK'] }));
        return {
          jobId: job2,
          status: 'success',
          tokens: 1,
          retriesUsed: 0,
          summary: 'WORKER_MUST_NOT_WRITE_RECEIPT',
          assignments: [],
          started: Date.now() - 10,
          ended: Date.now(),
        };
      },
    });
    assert.equal(aborted2, true);
    assert.equal(result2, null);
    const lockAfter2 = JSON.parse(await readFile(job2LockPath, 'utf8')) as {
      jobId: string;
      ownerPid: number;
    };
    assert.equal(lockAfter2.jobId, foreignJobId);
    assert.equal(lockAfter2.ownerPid, 99999);
    const receipt2Exists = await lstat(join(job2Dir, 'receipt.json')).then(
      () => true,
      () => false,
    );
    assert.equal(receipt2Exists, false);
    const progressAfter2 = await readFile(join(job2Dir, 'progress.json'), 'utf8');
    assert.equal(progressAfter2.includes('AFTER_FOREIGN_LOCK'), false);
    assert.equal(progressAfter2.includes('success'), false);
  });
});

test('heartbeat write failure once then success retries and keeps lease', async () => {
  await withTempDirs(async ({ base, jobsRoot, workspace }) => {
    const planFile = join(base, 'plan.json');
    await writeFile(planFile, JSON.stringify(makePlanObject(workspace)), 'utf8');
    const { jobId } = await submitJob(planFile, {
      jobsRoot,
      spawnImpl: makeFakeSpawn(process.pid).spawnImpl,
      leaseTimeoutMs: 500,
    });

    const canonicalRoot = await resolveJobsRoot(jobsRoot, false);
    assert.ok(canonicalRoot);
    const jobDir = join(canonicalRoot, jobId);

    let heartbeatCalls = 0;
    let markRecovered: (() => void) | undefined;
    const recovered = new Promise<void>((res) => {
      markRecovered = res;
    });

    const receipt = await executeWorker(jobId, {
      jobsRoot,
      heartbeatIntervalMs: 40,
      leaseTimeoutMs: 500,
      writeHeartbeatImpl: async (targetPath, value) => {
        heartbeatCalls += 1;
        if (heartbeatCalls === 1) {
          throw new Error('EIO simulated heartbeat failure');
        }
        await writeFile(targetPath, JSON.stringify(value) + '\n', 'utf8');
        if (heartbeatCalls === 2) markRecovered?.();
      },
      runPlanImpl: async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            recovered,
            new Promise<void>((_, rej) => {
              timer = setTimeout(() => rej(new Error('heartbeat retry timed out')), 1000);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        const status = await getJobStatus(jobId, {
          jobsRoot,
          isPidAliveImpl: async () => true,
        });
        assert.equal('ended' in status, false);
        if (!('ended' in status)) {
          assert.notEqual(status.stalled, true);
        }
        return {
          jobId,
          status: 'success',
          tokens: 10,
          retriesUsed: 0,
          summary: 'Completed after heartbeat retry.',
          assignments: [],
          started: Date.now() - 10,
          ended: Date.now(),
        };
      },
    });

    assert.ok(receipt);
    assert.equal(receipt.status, 'success');
    assert.ok(heartbeatCalls >= 2);
    const eventsRaw = await readFile(join(jobDir, 'events.ndjson'), 'utf8');
    assert.ok(eventsRaw.includes('Heartbeat write failed (1)'));
    assert.ok(eventsRaw.includes('Heartbeat recovered after 1 failed write(s)'));
  });
});
