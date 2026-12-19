import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = dirname(fileURLToPath(import.meta.url));
const serverFile = join(root, 'server.ts');

function getFreePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => res(addr.port));
    });
  });
}

async function waitForReady(base, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } });
      if (r.ok) return await r.json();
      lastErr = new Error(`HTTP ${r.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server not ready within ${timeoutMs}ms: ${lastErr}`);
}

function startServer(port, dataDir) {
  const child = spawn(process.execPath, ['--import', 'tsx', serverFile], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      STUDIO_TEST: '1',
      STUDIO_DATA: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout?.on('data', (d) => { logs += d; });
  child.stderr?.on('data', (d) => { logs += d; });
  const stop = () =>
    new Promise((res) => {
      if (child.exitCode !== null) return res();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        res();
      });
      child.kill('SIGTERM');
    });
  return { child, stop, getLogs: () => logs };
}

function post(base, body, headers = {}) {
  return fetch(`${base}/api/studio`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-orkestra': '1',
      origin: base,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function openWs(url, origin, timeoutMs = 5000) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url, { headers: origin ? { Origin: origin } : {} });
    const timer = setTimeout(() => {
      ws.terminate();
      rej(new Error('WS timeout'));
    }, timeoutMs);
    timer.unref();
    ws.once('message', (data) => {
      clearTimeout(timer);
      res({ ws, initial: data.toString() });
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      rej(err);
    });
    ws.once('unexpected-response', (_req, response) => {
      clearTimeout(timer);
      ws.terminate();
      rej(Object.assign(new Error(`WS HTTP ${response.statusCode}`), { status: response.statusCode }));
    });
    ws.once('close', (code) => {
      clearTimeout(timer);
      rej(new Error(`WS closed (${code})`));
    });
  });
}

function nextMessage(ws, timeoutMs = 5000) {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('WS message timeout')), timeoutMs);
    timer.unref();
    ws.once('message', (data) => {
      clearTimeout(timer);
      res(data.toString());
    });
    ws.once('close', (code) => {
      clearTimeout(timer);
      rej(new Error(`WS closed (${code})`));
    });
  });
}

function assertRejected(status) {
  assert.ok(status === 400 || status === 403, `Expected 400 or 403, got ${status}`);
}

test('Orkestra Studio API, WS, security, CRUD and persistence', async () => {
  const baseTmp = await mkdtemp(join(tmpdir(), 'orkestra-studio-'));
  const dataDir = resolve(baseTmp, 'data');
  let port = await getFreePort();
  let base = `http://127.0.0.1:${port}`;
  let srv = startServer(port, dataDir);
  let ws;

  try {
    // Readiness + initial Snapshot
    const init = await waitForReady(base);
    assert.ok(Array.isArray(init.projects));
    assert.ok(init.projects.some((p) => p.name === 'Playground'), 'Missing built-in Playground project');
    assert.ok(Array.isArray(init.runs));
    assert.ok(init.runs.every((r) => r.source !== 'external'), 'External runs must be excluded in test mode');

    // HTTP rejects missing header & cross-origin
    const noHeaderGet = await fetch(`${base}/api/studio`);
    assertRejected(noHeaderGet.status);

    const noHeaderPost = await fetch(`${base}/api/studio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ action: 'project', name: 'Denied' }),
    });
    assertRejected(noHeaderPost.status);

    const crossOrigin = await post(base, { action: 'project', name: 'Evil' }, { origin: 'https://evil.example' });
    assertRejected(crossOrigin.status);

    // WebSocket rejects arbitrary origin
    await assert.rejects(() => openWs(`ws://127.0.0.1:${port}/live`, 'https://evil.example'));

    // WebSocket same-origin receives initial revision string
    let initialRev;
    ({ ws, initial: initialRev } = await openWs(`ws://127.0.0.1:${port}/live`, base));
    assert.equal(typeof initialRev, 'string');
    assert.ok(initialRev.length > 0);

    // Create project inside STUDIO_DATA and observe WS revision change
    const revChanged = nextMessage(ws);
    const projRes = await post(base, { action: 'project', name: 'SmokeProj' });
    assert.equal(projRes.status, 200);
    const updatedRev = await revChanged;
    assert.notEqual(updatedRev, initialRev);

    const afterProj = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    const project = afterProj.projects.find((p) => p.name === 'SmokeProj');
    assert.ok(project, 'Created project not in snapshot');
    assert.ok(
      resolve(project.path).startsWith(dataDir + sep),
      `Project path ${project.path} outside ${dataDir}`,
    );

    // Create task with UUID
    const taskId = randomUUID();
    const taskRes = await post(base, {
      action: 'task',
      id: taskId,
      project: project.id,
      title: 'Verify API',
      description: 'Black-box CRUD check',
      stage: 'ready',
    });
    assert.equal(taskRes.status, 200);

    const afterTask = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.ok(afterTask.tasks.some((t) => t.id === taskId && t.title === 'Verify API'));

    // Update settings
    const settingsRes = await post(base, { action: 'settings', limit: 3, budget: 250000, effort: 'high' });
    assert.equal(settingsRes.status, 200);

    const afterSettings = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.equal(afterSettings.config.limit, 3);
    assert.equal(afterSettings.config.budget, 250000);
    assert.equal(afterSettings.config.effort, 'high');

    // Invalid inputs
    assertRejected((await post(base, { action: 'settings', limit: 9, budget: 100, effort: 'high' })).status);
    assertRejected((await post(base, { action: 'settings', limit: 2, budget: 10.5, effort: 'high' })).status);
    assertRejected((await post(base, { action: 'settings', limit: 2, budget: 100, effort: 'turbo' })).status);
    assertRejected((await post(base, { action: 'project', name: '' })).status);
    assertRejected((await post(base, { action: 'unknown' })).status);

    // Delete task
    const delRes = await post(base, { action: 'deleteTask', id: taskId });
    assert.equal(delRes.status, 200);

    const afterDel = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.ok(!afterDel.tasks.some((t) => t.id === taskId), 'Task was not deleted');

    // Restart and verify persistence
    ws.close();
    ws = undefined;
    await srv.stop();

    port = await getFreePort();
    base = `http://127.0.0.1:${port}`;
    srv = startServer(port, dataDir);
    const persisted = await waitForReady(base);

    assert.ok(persisted.projects.some((p) => p.name === 'SmokeProj'), 'Project did not persist');
    assert.ok(!persisted.tasks.some((t) => t.id === taskId), 'Deleted task reappeared');
    assert.equal(persisted.config.limit, 3);
    assert.equal(persisted.config.budget, 250000);
    assert.equal(persisted.config.effort, 'high');
  } finally {
    ws?.terminate();
    await srv?.stop();
    await rm(baseTmp, { recursive: true, force: true });
  }
});
