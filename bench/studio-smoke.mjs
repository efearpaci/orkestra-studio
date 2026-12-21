#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_FILE = join(ROOT, 'server.ts');
const NEXT_BUILD_ID = join(ROOT, '.next', 'BUILD_ID');
const MARKER_NAME = 'smoke-marker.txt';
const TOTAL_TIMEOUT_MS = 90_000;
const READY_TIMEOUT_MS = 25_000;
const JOB_TIMEOUT_MS = 35_000;
const REQUEST_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 6_000;
const STUB_SLEEP_SEC = 8;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function remainingMs(deadline) {
  const left = deadline - Date.now();
  if (left <= 0) throw new Error(`Smoke test timed out after ${TOTAL_TIMEOUT_MS}ms`);
  return left;
}

function getFreePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      if (!addr || typeof addr === 'string') {
        s.close(() => rej(new Error('Failed to acquire loopback port')));
        return;
      }
      s.close(() => res(addr.port));
    });
  });
}

function buildIsolatedEnv(port, paths, token) {
  const nodeDir = dirname(process.execPath);
  return {
    HOME: paths.fakeHome,
    USERPROFILE: paths.fakeHome,
    ORKESTRA_JOBS: paths.jobsDir,
    STUDIO_DATA: paths.dataDir,
    ORKESTRA_STUDIO_TOKEN: token,
    PORT: String(port),
    PATH: `${nodeDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    TMPDIR: paths.tmpDir,
    NODE_ENV: 'production',
    LANG: 'en_US.UTF-8',
    NO_COLOR: '1',
    NEXT_TELEMETRY_DISABLED: '1',
  };
}

function startServer(port, paths, token) {
  const child = spawn(process.execPath, ['--import', 'tsx', SERVER_FILE], {
    cwd: ROOT,
    env: buildIsolatedEnv(port, paths, token),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  const append = (chunk) => {
    logs = (logs + chunk.toString('utf8')).slice(-8000);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);

  const stop = () =>
    new Promise((res) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        res();
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, STOP_TIMEOUT_MS);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        res();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        res();
      }
    });

  return { child, stop, getLogs: () => logs };
}

async function requestJson(base, token, path, init = {}, deadline) {
  const timeout = Math.min(REQUEST_TIMEOUT_MS, remainingMs(deadline));
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      'x-orkestra': '1',
      origin: base,
      cookie: `orkestra_auth=${token}`,
      ...init.headers,
    },
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    throw new Error(`Invalid JSON from ${path} (HTTP ${res.status}): ${text.slice(0, 240)}`);
  }
  if (!res.ok) {
    const detail = json?.error ? `: ${json.error}` : '';
    throw new Error(`HTTP ${res.status} from ${path}${detail}`);
  }
  return json;
}

const getJson = (base, token, path, deadline) => requestJson(base, token, path, { method: 'GET' }, deadline);

const postJson = (base, token, body, deadline) =>
  requestJson(
    base,
    token,
    '/api/studio',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    deadline,
  );

async function waitForServerReady(base, token, srv, deadline, requireHelium = true) {
  const localDeadline = Math.min(deadline, Date.now() + READY_TIMEOUT_MS);
  let lastErr;
  while (Date.now() < localDeadline) {
    if (srv.child.exitCode !== null) {
      throw new Error(`Server exited early (code=${srv.child.exitCode}): ${srv.getLogs().slice(-1500)}`);
    }
    try {
      const snap = await getJson(base, token, '/api/studio', localDeadline);
      if (!requireHelium || snap.helium === true) return snap;
      lastErr = new Error('Stub helium provider not yet detected by quota()');
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error(`Server not ready within timeout: ${lastErr?.message || lastErr}`);
}

async function setupFixtures(tempRoot) {
  const fakeHome = join(tempRoot, 'home');
  const jobsDir = join(tempRoot, 'jobs');
  const dataDir = join(tempRoot, 'studio-data');
  const tmpDir = join(tempRoot, 'tmp');
  const projectDir = join(fakeHome, 'Space Work', 'My Studio Project');
  const agyDir = join(fakeHome, '.gemini', 'bin');
  const heliumDir = join(fakeHome, '.local', 'bin');
  const logDir = join(fakeHome, '.claude', 'helium', 'runs');
  const agyPath = join(agyDir, 'agy');
  const heliumPath = join(heliumDir, 'helium');
  const pidsPath = join(tempRoot, 'stub.pids');
  const markerPath = join(projectDir, MARKER_NAME);
  const registryPath = join(dataDir, 'engine-jobs.json');

  await Promise.all([
    mkdir(projectDir, { recursive: true }),
    mkdir(jobsDir, { recursive: true, mode: 0o700 }),
    mkdir(dataDir, { recursive: true, mode: 0o700 }),
    mkdir(tmpDir, { recursive: true, mode: 0o700 }),
    mkdir(agyDir, { recursive: true, mode: 0o700 }),
    mkdir(heliumDir, { recursive: true, mode: 0o700 }),
    mkdir(logDir, { recursive: true, mode: 0o700 }),
  ]);

  const agyScript = `#!/bin/sh
set -eu
if [ "\${1:-}" = "usage" ]; then
  printf 'Gemini Models\\tFive Hour\\t100%%\\t2030-01-01T00:00:00Z\\n'
  printf 'Gemini Models\\tWeekly\\t100%%\\t2030-01-08T00:00:00Z\\n'
  exit 0
fi
exit 0
`;

  const heliumScript = `#!/bin/sh
set -eu

FLAG_CWD=""
FLAG_MODE=""
FLAG_BRIEF=""
FLAG_EFFORT=""
FLAG_TAG=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    -C) [ "$#" -ge 2 ] || exit 2; FLAG_CWD="$2"; shift 2 ;;
    -M) [ "$#" -ge 2 ] || exit 2; FLAG_MODE="$2"; shift 2 ;;
    -f) [ "$#" -ge 2 ] || exit 2; FLAG_BRIEF="$2"; shift 2 ;;
    -E) [ "$#" -ge 2 ] || exit 2; FLAG_EFFORT="$2"; shift 2 ;;
    -n) [ "$#" -ge 2 ] || exit 2; FLAG_TAG="$2"; shift 2 ;;
    *) shift 1 ;;
  esac
done

case "$FLAG_TAG" in
  ""|*/*|*..*)
    echo "stub helium: invalid -n tag" >&2
    exit 2
    ;;
esac

if [ "$FLAG_MODE" != "edit" ]; then
  echo "stub helium: expected -M edit, got $FLAG_MODE" >&2
  exit 2
fi

if [ -z "$FLAG_CWD" ] || [ ! -d "$FLAG_CWD" ]; then
  echo "stub helium: invalid -C dir" >&2
  exit 2
fi

ACTUAL_PWD="$(pwd -P)"
if [ "$FLAG_CWD" != "$ACTUAL_PWD" ]; then
  echo "stub helium: cwd mismatch ($FLAG_CWD != $ACTUAL_PWD)" >&2
  exit 2
fi

printf '%s\\n' "$$" >> "$HOME/../stub.pids"
printf '%s\\n' "$ACTUAL_PWD" >> "$ACTUAL_PWD/${MARKER_NAME}"

LOG_DIR="$HOME/.claude/helium/runs"
mkdir -p "$LOG_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
LOG_FILE="$LOG_DIR/\${STAMP}-\${FLAG_TAG}-$$.jsonl"

cat > "$LOG_FILE" <<'EOF'
{"event":"init","init":{"model":"gemini-helium-medium","permission_mode":"accept-edits"}}
EOF

sleep ${STUB_SLEEP_SEC}

cat >> "$LOG_FILE" <<'EOF'
{"event":"step_update","step_update":{"step_type":"tool","step_index":1,"tool_name":"write_file","state":"DONE","tool_info":{"parameters":{"Path":"${MARKER_NAME}"}}}}
{"event":"step_update","step_update":{"step_type":"agent_response","step_index":2,"state":"DONE","usage":{"input_tokens":12,"output_tokens":8,"thinking_tokens":2,"cache_read_tokens":4,"total_tokens":26}}}
{"event":"result","result":{"duration_seconds":${STUB_SLEEP_SEC}.0,"response":"Offline smoke stub completed.","status":"SUCCESS","usage":{"input_tokens":12,"output_tokens":8,"thinking_tokens":2,"cache_read_tokens":4,"total_tokens":26},"denied_actions":[]}}
EOF
`;

  await writeFile(agyPath, agyScript, { mode: 0o755 });
  await writeFile(heliumPath, heliumScript, { mode: 0o755 });
  await chmod(agyPath, 0o755);
  await chmod(heliumPath, 0o755);

  return {
    tempRoot,
    fakeHome,
    jobsDir,
    dataDir,
    tmpDir,
    projectDir,
    logDir,
    pidsPath,
    markerPath,
    registryPath,
  };
}

async function readNonEmptyLines(filePath) {
  const raw = await readFile(filePath, 'utf8').catch(() => '');
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

async function readTrackedJobIds(registryPath, runId) {
  try {
    const parsed = JSON.parse(await readFile(registryPath, 'utf8'));
    if (!Array.isArray(parsed?.jobs)) return [];
    return parsed.jobs.filter((j) => j.runId === runId).map((j) => j.jobId);
  } catch {
    return [];
  }
}

async function killRecordedStubs(pidsPath) {
  const lines = await readNonEmptyLines(pidsPath);
  for (const line of lines) {
    const pid = Number(line);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  if (lines.length) await sleep(300);
  for (const line of lines) {
    const pid = Number(line);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

async function main() {
  const buildStat = await lstat(NEXT_BUILD_ID).catch(() => null);
  if (!buildStat || !buildStat.isFile()) {
    throw new Error('Missing built .next output (.next/BUILD_ID). Build Studio before running this smoke test.');
  }

  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const rawTmp = await mkdtemp(join(tmpdir(), 'orkestra-smoke-'));
  const tempRoot = await realpath(rawTmp);
  const paths = await setupFixtures(tempRoot);

  let srv;
  let runId;
  let lastRun;
  let completedCleanly = false;
  let observedRunningAfterRestart = false;

  try {
    let port = await getFreePort();
    let base = `http://127.0.0.1:${port}`;
    let token = randomBytes(32).toString('base64url');
    srv = startServer(port, paths, token);

    const init = await waitForServerReady(base, token, srv, deadline, true);
    assert.equal(init.helium, true, 'Expected stub helium to be available');
    assert.equal(init.claude, false, 'Expected claude to remain disabled offline');

    const project = await postJson(
      base,
      token,
      {
        action: 'project',
        name: 'Smoke Space Project',
        path: paths.projectDir,
      },
      deadline,
    );
    assert.ok(project?.id, 'Project registration did not return id');
    assert.equal(project.path, paths.projectDir, 'Registered project path mismatch');

    const launched = await postJson(
      base,
      token,
      {
        action: 'launch',
        project: project.id,
        name: 'Offline Smoke Edit',
        brief: 'Create smoke marker inside the project directory.',
        model: 'helium',
        effort: 'medium',
        mode: 'edit',
      },
      deadline,
    );
    runId = launched?.id;
    assert.ok(typeof runId === 'string' && runId.length > 0, 'Launch did not return run id');

    // Wait until the stub is actively mid-job: running in Studio, marker created, engine job tracked.
    const startDeadline = Math.min(deadline, Date.now() + JOB_TIMEOUT_MS);
    while (Date.now() < startDeadline) {
      if (srv.child.exitCode !== null) {
        throw new Error(`Server #1 exited unexpectedly (code=${srv.child.exitCode})`);
      }
      const run = await getJson(base, token, `/api/studio?id=${encodeURIComponent(runId)}`, startDeadline);
      lastRun = run;
      if (run.status === 'failed' || run.status === 'cancelled' || run.status === 'interrupted') {
        throw new Error(`Run entered ${run.status} before restart: ${run.warn || run.report || 'no details'}`);
      }
      const markerLines = await readNonEmptyLines(paths.markerPath);
      const tracked = await readTrackedJobIds(paths.registryPath, runId);
      if (run.status === 'running' && markerLines.length >= 1 && tracked.length === 1) {
        assert.equal(markerLines[0], paths.projectDir, `Marker recorded unexpected cwd: ${markerLines[0]}`);
        break;
      }
      if (run.status === 'success') {
        throw new Error('Stub finished before restart; increase STUB_SLEEP_SEC to test mid-job restart.');
      }
      await sleep(250);
    }

    const preMarker = await readNonEmptyLines(paths.markerPath);
    assert.equal(preMarker.length, 1, `Expected 1 marker line before restart, got ${preMarker.length}`);
    assert.equal(preMarker[0], paths.projectDir, 'Project marker cwd mismatch before restart');

    // Restart ONLY the temporary Studio server mid-job on a new random loopback port.
    await srv.stop();
    srv = undefined;

    port = await getFreePort();
    base = `http://127.0.0.1:${port}`;
    token = randomBytes(32).toString('base64url');
    srv = startServer(port, paths, token);
    await waitForServerReady(base, token, srv, deadline, false);

    // Poll reconnected run until terminal state.
    const finishDeadline = Math.min(deadline, Date.now() + JOB_TIMEOUT_MS);
    while (Date.now() < finishDeadline) {
      if (srv.child.exitCode !== null) {
        throw new Error(`Server #2 exited unexpectedly (code=${srv.child.exitCode})`);
      }
      const run = await getJson(base, token, `/api/studio?id=${encodeURIComponent(runId)}`, finishDeadline);
      lastRun = run;
      if (run.status === 'running') {
        observedRunningAfterRestart = true;
      } else if (run.status === 'success') {
        break;
      } else if (run.status === 'failed' || run.status === 'cancelled' || run.status === 'interrupted') {
        throw new Error(`Run ended with ${run.status} after restart: ${run.warn || run.report || 'no details'}`);
      }
      await sleep(350);
    }

    assert.equal(lastRun?.status, 'success', `Expected run status success, got ${lastRun?.status}`);
    assert.equal(lastRun?.source, 'studio');
    assert.equal(lastRun?.model, 'helium');
    assert.equal(lastRun?.mode, 'edit');
    assert.ok(typeof lastRun?.end === 'number' && lastRun.end > 0, 'Completed run missing end timestamp');
    assert.equal(lastRun?.usage?.total, 26, `Expected synthetic token total 26, got ${lastRun?.usage?.total}`);
    assert.ok(Array.isArray(lastRun?.files) && lastRun.files.includes(MARKER_NAME), `Expected ${MARKER_NAME} in run.files`);

    const postMarker = await readNonEmptyLines(paths.markerPath);
    assert.equal(postMarker.length, 1, `Duplicate execution detected via marker (${postMarker.length} lines)`);
    assert.equal(postMarker[0], paths.projectDir, 'Marker cwd mismatch after restart');

    const stubPids = await readNonEmptyLines(paths.pidsPath);
    assert.equal(stubPids.length, 1, `Duplicate execution detected via stub.pids (${stubPids.length} runs)`);

    const jobEntries = await readdir(paths.jobsDir, { withFileTypes: true });
    const jobDirs = jobEntries.filter((e) => e.isDirectory() && !e.isSymbolicLink() && e.name !== '.locks');
    assert.equal(jobDirs.length, 1, `Expected 1 engine job dir, got ${jobDirs.length}`);

    const logEntries = await readdir(paths.logDir, { withFileTypes: true });
    const osjobLogRe = /^\d{8}-\d{6}-osjob_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-\d+\.jsonl$/i;
    const matchingLogs = logEntries.filter(
      (e) => e.isFile() && !e.isSymbolicLink() && osjobLogRe.test(e.name),
    );
    assert.equal(matchingLogs.length, 1, `Expected 1 matching helium JSONL log, got ${matchingLogs.length}`);

    completedCleanly = true;
    process.stdout.write(
      `PASS studio-smoke run=${runId} status=success invocations=1 reconnectedRunning=${observedRunningAfterRestart}\n`,
    );
  } catch (err) {
    const serverTail = srv ? srv.getLogs().trim().slice(-1500) : '';
    const runInfo = lastRun ? `run=${runId} status=${lastRun.status} warn=${lastRun.warn || ''}` : `run=${runId || 'none'}`;
    process.stderr.write(`FAIL studio-smoke ${runInfo}: ${err instanceof Error ? err.message : String(err)}\n`);
    if (serverTail) {
      process.stderr.write(`--- server log tail ---\n${serverTail}\n`);
    }
    process.exitCode = 1;
  } finally {
    await srv?.stop();
    if (!completedCleanly) {
      await killRecordedStubs(paths.pidsPath).catch(() => {});
    }
    await rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  process.stderr.write(`FAIL studio-smoke: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
