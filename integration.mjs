import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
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

const WIN_SYSTEM_ROOTS = /^(windows|system32|syswow64|program files(?: \(x86\))?|programdata|system volume information|\$recycle\.bin|\$winreagent|recovery|boot|efi|perflogs|config\.msi|msocache|onedrivetemp|windows\.old|users|documents and settings|application data|local settings|appdata|library|system|applications)$/i;
const BLOCKED_SEG = /^(library|appdata|application data|local settings|\$recycle\.bin|system volume information|msocache|config\.msi)$/i;
const POSIX_SYSTEM_ROOTS = /^(system|library|applications|bin|sbin|usr|etc|dev|proc|sys|boot|root|run|lib|lib32|lib64|libx32|snap|cores|network|lost\+found|users|home|windows|programdata|program files(?: \(x86\))?|system32|syswow64)$/i;
const MOUNT_BLOCKED_ROOTS = /^(system|library|applications|windows|system32|syswow64|programdata|program files(?: \(x86\))?|users|home|etc|usr|bin|sbin|dev|proc|sys|boot|root|run|var|private|tmp|lib|lib64|cores|network|recovery|efi|perflogs|documents and settings|application data|local settings|appdata|\$recycle\.bin|system volume information|msocache|config\.msi)$/i;
const OPT_BLOCKED = /^(homebrew|local|x11)$/i;

function isOutsideHome(realHome, target) {
  const norm = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const h = norm(realHome);
  const t = norm(target);
  const overlaps = (rel) => !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
  return !overlaps(relative(h, t)) && !overlaps(relative(t, h));
}

function isAllowedExternalPath(realHome, target) {
  const abs = resolve(target);
  if (!isOutsideHome(realHome, abs)) return false;
  const parts = (process.platform === 'win32' ? abs.slice(3).split('\\') : abs.slice(1).split('/')).filter(Boolean);
  if (parts.length === 0) return false;
  if (parts.some((x) => !x || x === '.' || x === '..' || x.startsWith('.') || BLOCKED_SEG.test(x))) return false;
  const lower = parts.map((x) => x.toLowerCase());
  if (process.platform === 'win32') return !WIN_SYSTEM_ROOTS.test(lower[0]);
  if (lower[0] === 'private') {
    return (
      (lower.length >= 3 && lower[1] === 'tmp') ||
      (lower.length >= 4 && lower[1] === 'var' && lower[2] === 'tmp') ||
      (lower.length >= 7 && lower[1] === 'var' && lower[2] === 'folders')
    );
  }
  if (lower[0] === 'var') {
    return (lower.length >= 3 && lower[1] === 'tmp') || (lower.length >= 6 && lower[1] === 'folders');
  }
  if (lower[0] === 'tmp') return lower.length >= 2;
  if (lower[0] === 'volumes' || lower[0] === 'mnt' || lower[0] === 'media') {
    return lower.length >= 3 && !MOUNT_BLOCKED_ROOTS.test(lower[2]);
  }
  if (lower[0] === 'opt') return lower.length >= 2 && !OPT_BLOCKED.test(lower[1]);
  return !POSIX_SYSTEM_ROOTS.test(lower[0]);
}

async function createAllowedTempBase(prefix) {
  const realHome = await realpath(homedir());
  const rawCandidates = [tmpdir(), process.env.RUNNER_TEMP, process.env.GITHUB_WORKSPACE, process.cwd()];
  const seen = new Set();
  for (const dir of rawCandidates) {
    if (!dir) continue;
    let realDir;
    try {
      realDir = await realpath(dir);
    } catch {
      continue;
    }
    const key = process.platform === 'win32' ? realDir.toLowerCase() : realDir;
    if (seen.has(key)) continue;
    seen.add(key);
    const probe = join(realDir, `${prefix}probe`, 'ext-browse', 'alpha-app');
    if (!isAllowedExternalPath(realHome, probe)) continue;
    try {
      const created = await mkdtemp(join(realDir, prefix));
      return await realpath(created);
    } catch {
      continue;
    }
  }
  throw new Error(`No allowed external temp directory found outside home (${realHome})`);
}

test('Orkestra Studio API, WS, security, CRUD and persistence', async () => {
  const baseTmp = await createAllowedTempBase('orkestra-studio-');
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

    // Guarded handoff action returns sanitized deterministic project summary
    const handoffNoHeader = await fetch(`${base}/api/studio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ action: 'handoff', project: project.id }),
    });
    assertRejected(handoffNoHeader.status);
    assertRejected((await post(base, { action: 'handoff', project: project.id }, { origin: 'https://evil.example' })).status);
    assertRejected((await post(base, { action: 'handoff', project: randomUUID() })).status);

    const handoffRes1 = await post(base, { action: 'handoff', project: project.id });
    assert.equal(handoffRes1.status, 200);
    const handoff1 = await handoffRes1.json();
    assert.equal(handoff1.project, project.id);
    assert.equal(typeof handoff1.text, 'string');
    assert.ok(handoff1.text.includes(`Project handoff: SmokeProj (${project.id})`));
    assert.match(handoff1.text, /Fingerprint: sha256:[a-f0-9]{16}/);
    assert.match(handoff1.text, /may be stale/i);
    assert.ok(handoff1.text.includes('Verify API'));
    assert.equal(handoff1.text.includes(project.path), false, 'Handoff leaked project path');
    assert.equal(handoff1.text.includes(dataDir), false, 'Handoff leaked dataDir');
    assert.equal(handoff1.text.includes('Black-box CRUD check'), false, 'Handoff leaked raw task description');

    const handoffRes2 = await post(base, { action: 'handoff', project: project.id });
    assert.equal(handoffRes2.status, 200);
    assert.equal((await handoffRes2.json()).text, handoff1.text);

    // Guarded dispatchApprove and session GET validation
    const approveNoHeader = await fetch(`${base}/api/studio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ action: 'dispatchApprove', id: randomUUID(), messageId: 'm-1' }),
    });
    assertRejected(approveNoHeader.status);
    assertRejected((await post(base, { action: 'dispatchApprove', id: randomUUID(), messageId: 'm-1' }, { origin: 'https://evil.example' })).status);
    assertRejected((await post(base, { action: 'dispatchApprove', id: randomUUID(), messageId: 'm-1' })).status);
    assertRejected((await post(base, { action: 'dispatchApprove', id: randomUUID(), messageId: 'm-1', verify: 'yes' })).status);
    const missingSession = await fetch(`${base}/api/studio?session=${randomUUID()}`, { headers: { 'x-orkestra': '1' } });
    assertRejected(missingSession.status);

    // Guarded pickFolder rejects missing header, cross-origin, and disables spawn in test mode
    const pickNoHeader = await fetch(`${base}/api/studio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ action: 'pickFolder' }),
    });
    assertRejected(pickNoHeader.status);
    assertRejected((await post(base, { action: 'pickFolder' }, { origin: 'https://evil.example' })).status);
    const pickTest = await post(base, { action: 'pickFolder' });
    assert.equal(pickTest.status, 400);
    const pickTestJson = await pickTest.json();
    assert.match(pickTestJson.error || '', /disabled in test mode/i);

    // Project path validation rejects home, hidden/settings roots, relative, UNC, system/drive roots, and overlapping paths
    const home = homedir();
    assertRejected((await post(base, { action: 'project', name: 'HomeDir', path: home })).status);
    assertRejected((await post(base, { action: 'project', name: 'DotConfig', path: join(home, '.config') })).status);
    assertRejected((await post(base, { action: 'project', name: 'LibraryDir', path: join(home, 'Library') })).status);
    assertRejected((await post(base, { action: 'project', name: 'AppDataDir', path: join(home, 'AppData') })).status);
    assertRejected((await post(base, { action: 'project', name: 'RelPath', path: 'relative/path' })).status);
    assertRejected((await post(base, { action: 'project', name: 'UncWin', path: '\\\\server\\share\\proj' })).status);
    assertRejected((await post(base, { action: 'project', name: 'UncPosix', path: '//server/share/proj' })).status);
    assertRejected((await post(base, { action: 'project', name: 'RootDir', path: process.platform === 'win32' ? 'C:\\' : '/' })).status);
    if (process.platform === 'darwin') {
      assertRejected((await post(base, { action: 'project', name: 'VolumesRoot', path: '/Volumes' })).status);
      assertRejected((await post(base, { action: 'project', name: 'EtcDir', path: '/etc' })).status);
    }
    // A parent of Studio's own data folder only contains Studio-managed workspaces, so it stays selectable
    const listBaseRes = await post(base, { action: 'listDirs', path: baseTmp });
    assert.equal(listBaseRes.status, 200);
    const listBase = await listBaseRes.json();
    assert.equal(listBase.canSelect, true, 'Parent of Studio data should be selectable');
    assert.equal(listBase.overlapsProject, undefined);
    // A folder inside a Studio-managed workspace is still an overlap
    const insideManaged = resolve(project.path, 'inner');
    await mkdir(insideManaged, { recursive: true });
    assertRejected((await post(base, { action: 'project', name: 'InsideManaged', path: insideManaged })).status);
    // Exact match on an existing managed project reuses it instead of duplicating
    const exactReuseRes = await post(base, { action: 'project', name: 'OverlapExact', path: project.path });
    assert.equal(exactReuseRes.status, 200);
    const exactReuse = await exactReuseRes.json();
    assert.equal(exactReuse.id, project.id);
    assert.equal(exactReuse.reused, true);

    // Guarded listDirs rejects missing header, cross-origin, UNC, symlinks, and system paths
    const listNoHeader = await fetch(`${base}/api/studio`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ action: 'listDirs' }),
    });
    assertRejected(listNoHeader.status);
    assertRejected((await post(base, { action: 'listDirs' }, { origin: 'https://evil.example' })).status);
    assertRejected((await post(base, { action: 'listDirs', path: '\\\\server\\share\\proj' })).status);
    assertRejected((await post(base, { action: 'listDirs', path: '//server/share/proj' })).status);
    if (process.platform === 'win32') {
      assertRejected((await post(base, { action: 'listDirs', path: 'C:\\Windows' })).status);
      assertRejected((await post(base, { action: 'project', name: 'WinDir', path: 'C:\\Windows' })).status);
    } else {
      assertRejected((await post(base, { action: 'listDirs', path: '/etc' })).status);
    }

    const realHome = await realpath(home);
    const listHomeRes = await post(base, { action: 'listDirs' });
    assert.equal(listHomeRes.status, 200);
    const listHome = await listHomeRes.json();
    assert.equal(listHome.path, realHome);
    assert.equal(listHome.canSelect, false);
    assert.ok(Array.isArray(listHome.roots) && listHome.roots.some((r) => r.kind === 'home' && r.path === realHome));
    assert.ok(listHome.entries.every((e) => !e.name.startsWith('.') && !/^(library|appdata)$/i.test(e.name)));

    // Real external folder outside home: browse filtering, create, exact reuse, overlap rejection
    const extParent = resolve(baseTmp, 'ext-browse');
    const extProj = resolve(extParent, 'alpha-app');
    const extOther = resolve(extParent, 'beta-app');
    const extChild = resolve(extProj, 'sub');
    await mkdir(extChild, { recursive: true });
    await mkdir(extOther, { recursive: true });
    await mkdir(resolve(extParent, '.hidden'), { recursive: true });
    await mkdir(resolve(extParent, 'Library'), { recursive: true });
    await writeFile(resolve(extParent, 'README.txt'), 'not a folder');
    let symlinkCreated = false;
    const extLink = resolve(extParent, 'link-out');
    try {
      await symlink(extOther, extLink, process.platform === 'win32' ? 'dir' : undefined);
      symlinkCreated = true;
    } catch {
      if (process.platform === 'win32') {
        try {
          await symlink(extOther, extLink, 'junction');
          symlinkCreated = true;
        } catch {}
      }
    }

    const listExtRes = await post(base, { action: 'listDirs', path: extParent });
    assert.equal(listExtRes.status, 200);
    const listExt = await listExtRes.json();
    assert.deepEqual(listExt.entries.map((e) => e.name), ['alpha-app', 'beta-app']);
    if (symlinkCreated) {
      assertRejected((await post(base, { action: 'listDirs', path: extLink })).status);
      assertRejected((await post(base, { action: 'project', name: 'LinkProj', path: extLink })).status);
    }

    const realExtProj = await realpath(extProj);
    const createExtRes = await post(base, { action: 'project', name: 'ExtApp', path: extProj });
    assert.equal(createExtRes.status, 200);
    const extProject = await createExtRes.json();
    assert.equal(extProject.path, realExtProj);
    assert.equal(isOutsideHome(realHome, extProject.path), true, 'External test project should be outside home');

    // Exact folder reuse returns existing project without duplicating
    const reuseRes = await post(base, { action: 'project', name: 'IgnoredDuplicateName', path: extProj });
    assert.equal(reuseRes.status, 200);
    const reusedProject = await reuseRes.json();
    assert.equal(reusedProject.id, extProject.id);
    assert.equal(reusedProject.reused, true);

    const listExtSelected = await (await post(base, { action: 'listDirs', path: extProj })).json();
    assert.equal(listExtSelected.canSelect, true);
    assert.deepEqual(listExtSelected.existingProject, { id: extProject.id, name: 'ExtApp' });

    // Non-exact child overlap stays rejected
    assertRejected((await post(base, { action: 'project', name: 'ExtChild', path: extChild })).status);
    // A parent of a normal project is still rejected
    assertRejected((await post(base, { action: 'project', name: 'ExtParent', path: extParent })).status);

    // Handoff works for external project without leaking path
    const extHandoffRes = await post(base, { action: 'handoff', project: extProject.id });
    assert.equal(extHandoffRes.status, 200);
    const extHandoff = await extHandoffRes.json();
    assert.ok(extHandoff.text.includes(`Project handoff: ExtApp (${extProject.id})`));
    assert.equal(extHandoff.text.includes(realExtProj), false, 'Handoff leaked external project path');

    // Queue pause validation, persistence, and preservation across settings updates
    assertRejected((await post(base, { action: 'queuePause', paused: 'yes' })).status);
    const pauseRes = await post(base, { action: 'queuePause', paused: true });
    assert.equal(pauseRes.status, 200);
    assert.equal((await pauseRes.json()).paused, true);

    const pausedSnap = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.equal(pausedSnap.config.paused, true);

    // Launch validation guards in test mode (including verify)
    assertRejected((await post(base, { action: 'launch', project: project.id, name: 'Test', brief: 'Hi', model: 'helium', effort: 'medium', mode: 'plan', verify: true })).status);
    assertRejected((await post(base, { action: 'launch', project: project.id, name: 'Test', brief: 'Hi', model: 'helium', effort: 'medium', mode: 'edit', verify: 'yes' })).status);

    // Update settings (must preserve config.paused)
    const settingsRes = await post(base, { action: 'settings', limit: 3, budget: 250000, effort: 'high' });
    assert.equal(settingsRes.status, 200);

    const afterSettings = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.equal(afterSettings.config.limit, 3);
    assert.equal(afterSettings.config.budget, 250000);
    assert.equal(afterSettings.config.effort, 'high');
    assert.equal(afterSettings.config.paused, true);

    // Invalid inputs
    assertRejected((await post(base, { action: 'settings', limit: 9, budget: 100, effort: 'high' })).status);
    assertRejected((await post(base, { action: 'settings', limit: 2, budget: 10.5, effort: 'high' })).status);
    assertRejected((await post(base, { action: 'settings', limit: 2, budget: 100, effort: 'turbo' })).status);
    assertRejected((await post(base, { action: 'project', name: '' })).status);
    assertRejected((await post(base, { action: 'unknown' })).status);

    // runPin / runRemove rejection paths and config shape
    assert.ok(afterSettings.config.pinnedRuns === undefined || Array.isArray(afterSettings.config.pinnedRuns));
    assert.ok(afterSettings.config.hiddenRuns === undefined || Array.isArray(afterSettings.config.hiddenRuns));
    assertRejected((await post(base, { action: 'runPin', id: randomUUID(), pinned: true })).status);
    assertRejected((await post(base, { action: 'runPin', id: randomUUID(), pinned: 'yes' })).status);
    assertRejected((await post(base, { action: 'runRemove', id: randomUUID() })).status);
    assertRejected((await post(base, { action: 'sessionUpdate', id: randomUUID(), pinned: true })).status);

    // Delete task
    const delRes = await post(base, { action: 'deleteTask', id: taskId });
    assert.equal(delRes.status, 200);

    const afterDel = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.ok(!afterDel.tasks.some((t) => t.id === taskId), 'Task was not deleted');

    const handoffAfterDelRes = await post(base, { action: 'handoff', project: project.id });
    assert.equal(handoffAfterDelRes.status, 200);
    const handoffAfterDel = await handoffAfterDelRes.json();
    assert.equal(handoffAfterDel.text.includes('Verify API'), false);
    assert.notEqual(
      handoffAfterDel.text.match(/sha256:[a-f0-9]{16}/)?.[0],
      handoff1.text.match(/sha256:[a-f0-9]{16}/)?.[0],
    );

    // Restart and verify persistence (seed an idle session to test sessionUpdate pinning)
    ws.close();
    ws = undefined;
    await srv.stop();

    const seededSessionId = randomUUID();
    const seededUpdated = 1_700_000_000_000;
    const seededSession = {
      id: seededSessionId,
      title: 'Pin test session',
      project: project.id,
      provider: 'codex',
      model: 'gpt-6.3-astra',
      effort: 'medium',
      access: 'read',
      status: 'idle',
      created: seededUpdated,
      updated: seededUpdated,
      usage: { input: 0, output: 0, thinking: 0, cached: 0, total: 0 },
      messages: [],
    };
    const seedDb = new PGlite(join(dataDir, 'postgres'));
    try {
      await seedDb.query(
        'INSERT INTO objects VALUES ($1,$2,$3::jsonb) ON CONFLICT(kind,id) DO UPDATE SET body=EXCLUDED.body',
        ['sessions', seededSessionId, JSON.stringify(seededSession)],
      );
    } finally {
      await seedDb.close();
    }

    port = await getFreePort();
    base = `http://127.0.0.1:${port}`;
    srv = startServer(port, dataDir);
    const persisted = await waitForReady(base);

    assert.ok(persisted.projects.some((p) => p.name === 'SmokeProj'), 'Project did not persist');
    assert.ok(!persisted.tasks.some((t) => t.id === taskId), 'Deleted task reappeared');
    assert.equal(persisted.config.limit, 3);
    assert.equal(persisted.config.budget, 250000);
    assert.equal(persisted.config.effort, 'high');
    assert.equal(persisted.config.paused, true);

    const seededBefore = persisted.sessions.find((s) => s.id === seededSessionId);
    assert.ok(seededBefore, 'Seeded session missing from snapshot');
    assert.equal(seededBefore.updated, seededUpdated);
    assert.equal(Boolean(seededBefore.pinned), false);

    // Pin session without bumping updated
    assertRejected((await post(base, { action: 'sessionUpdate', id: seededSessionId, pinned: 'yes' })).status);
    const pinSessRes = await post(base, { action: 'sessionUpdate', id: seededSessionId, pinned: true });
    assert.equal(pinSessRes.status, 200);
    const pinnedSnap = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    const seededAfter = pinnedSnap.sessions.find((s) => s.id === seededSessionId);
    assert.equal(seededAfter?.pinned, true);
    assert.equal(seededAfter?.updated, seededUpdated);

    // Unpause queue and confirm state updates
    const resumeRes = await post(base, { action: 'queuePause', paused: false });
    assert.equal(resumeRes.status, 200);
    assert.equal((await resumeRes.json()).paused, false);
    const resumedSnap = await (await fetch(`${base}/api/studio`, { headers: { 'x-orkestra': '1' } })).json();
    assert.equal(resumedSnap.config.paused, false);

    // Confirm pinned session persists across restart
    await srv.stop();
    port = await getFreePort();
    base = `http://127.0.0.1:${port}`;
    srv = startServer(port, dataDir);
    const repersisted = await waitForReady(base);
    const seededReloaded = repersisted.sessions.find((s) => s.id === seededSessionId);
    assert.equal(seededReloaded?.pinned, true);
    assert.equal(seededReloaded?.updated, seededUpdated);
    assert.equal(repersisted.config.paused, false);
  } finally {
    ws?.terminate();
    await srv?.stop();
    await rm(baseTmp, { recursive: true, force: true });
  }
});
