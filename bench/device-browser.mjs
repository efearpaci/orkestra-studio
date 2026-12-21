#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_FILE = join(ROOT, 'server.ts');
const ICON_SVG_PATH = join(ROOT, 'app', 'icon.svg');
const NEXT_BUILD_ID = join(ROOT, '.next', 'BUILD_ID');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PARENT_SUBDIR = 'Work Space';
const PROJECT_SUBDIR = 'Seeded App';
const PROJECT_RENAMED = 'Seeded Core';
const EMPTY_PROJECT_NAME = 'Beta Notes';
const TOTAL_TIMEOUT_MS = 95_000;
const READY_TIMEOUT_MS = 25_000;
const REQUEST_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 6_000;
const UI_TIMEOUT_MS = 10_000;
const SCREENSHOT_DIR = process.env.STUDIO_SCREENSHOTS?.trim() || '';

const SIM_PROJECTS = [
  { id: 'proj-alpha', name: 'Alpha Docs', path: '/workspace/alpha-docs' },
  { id: 'proj-atlas', name: 'Atlas Web', path: '/workspace/atlas-web' },
];
const TEAM_SIM_PROJECTS = [
  {
    id: 'proj-alpha',
    name: 'Alpha Docs',
    path: '/workspace/alpha-docs',
    defaultAccess: 'read',
    defaultCeo: 'claude',
    instructions: 'Focus on concise documentation.',
  },
  { id: 'proj-atlas', name: 'Atlas Web', path: '/workspace/atlas-web' },
];
const SIM_MANAGERS = [
  {
    provider: 'codex',
    label: 'Astra (Codex)',
    available: true,
    access: ['read', 'edit', 'auto'],
    models: [
      { id: 'gpt-6.3-astra', label: 'Astra 6.3', efforts: ['low', 'medium', 'high', 'xhigh'] },
    ],
  },
  {
    provider: 'claude',
    label: 'Claude (Claude Code)',
    available: false,
    access: ['read', 'edit', 'auto'],
    models: [
      { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    ],
    note: 'Simulated unavailable provider.',
  },
  {
    provider: 'agy',
    label: 'Gemini (Antigravity)',
    available: false,
    access: ['read', 'auto'],
    models: [
      { id: 'gemini-helium', label: 'Gemini Helium', efforts: ['low', 'medium', 'high', 'xhigh'] },
    ],
    note: 'Simulated unavailable provider.',
  },
];
const TEAM_SIM_MANAGERS = SIM_MANAGERS.map((m) =>
  m.provider === 'claude' ? { ...m, available: true, note: undefined } : m,
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function remainingMs(deadline) {
  const left = deadline - Date.now();
  if (left <= 0) throw new Error(`Device browser verification timed out after ${TOTAL_TIMEOUT_MS}ms`);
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

async function loadChromium() {
  try {
    const mod = await import('playwright-core');
    if (mod?.chromium) return mod.chromium;
  } catch {}
  const req = createRequire(import.meta.url);
  const mod = req('playwright-core');
  if (!mod?.chromium) throw new Error('playwright-core did not export chromium');
  return mod.chromium;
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
    STUDIO_TEST: '1',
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

async function getJson(base, token, path, deadline) {
  const timeout = Math.min(REQUEST_TIMEOUT_MS, remainingMs(deadline));
  const res = await fetch(`${base}${path}`, {
    method: 'GET',
    headers: {
      'x-orkestra': '1',
      origin: base,
      cookie: `orkestra_auth=${token}`,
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

async function waitForServerReady(base, token, srv, deadline) {
  const localDeadline = Math.min(deadline, Date.now() + READY_TIMEOUT_MS);
  let lastErr;
  while (Date.now() < localDeadline) {
    if (srv.child.exitCode !== null) {
      throw new Error(`Server exited early (code=${srv.child.exitCode}): ${srv.getLogs().slice(-1500)}`);
    }
    try {
      return await getJson(base, token, '/api/studio', localDeadline);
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
  const parentDir = join(fakeHome, PARENT_SUBDIR);
  const projectDir = join(parentDir, PROJECT_SUBDIR);

  await Promise.all([
    mkdir(projectDir, { recursive: true }),
    mkdir(jobsDir, { recursive: true, mode: 0o700 }),
    mkdir(dataDir, { recursive: true, mode: 0o700 }),
    mkdir(tmpDir, { recursive: true, mode: 0o700 }),
  ]);

  return {
    tempRoot,
    fakeHome: await realpath(fakeHome),
    jobsDir: await realpath(jobsDir),
    dataDir: await realpath(dataDir),
    tmpDir: await realpath(tmpDir),
    parentDir: await realpath(parentDir),
    projectDir: await realpath(projectDir),
  };
}

function isAllowedRequestUrl(rawUrl, port) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === 'data:' || parsed.protocol === 'blob:' || parsed.protocol === 'about:') {
    return true;
  }
  if (['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    return (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.port === String(port);
  }
  return false;
}

async function readBodySnippet(page) {
  if (!page || page.isClosed()) return '';
  try {
    const raw = await page.evaluate(() => document.body?.innerText || '');
    return raw.replace(/\s+/g, ' ').trim().slice(0, 1200);
  } catch {
    return '';
  }
}

async function saveScreenshot(page, filename) {
  if (!SCREENSHOT_DIR) return;
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename), fullPage: false });
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => {
    const vw = window.innerWidth;
    const docScroll = document.documentElement.scrollWidth;
    const bodyScroll = document.body.scrollWidth;
    const clipped = [];
    for (const el of document.querySelectorAll(
      '.mobile-bar, .chat-head, .chat-team-bar, .team-strip, .chat-msg-team, .composer, .composer-bar, .composer-pill, .composer-send, .composer-plus-btn',
    )) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < -1 || r.right > vw + 1) {
        clipped.push({
          cls: String(el.className || ''),
          left: Math.round(r.left),
          right: Math.round(r.right),
          vw,
        });
      }
    }
    return { vw, docScroll, bodyScroll, clipped };
  });
  assert.ok(
    metrics.docScroll <= metrics.vw + 1,
    `${label}: document horizontal overflow (${metrics.docScroll}px > ${metrics.vw}px)`,
  );
  assert.ok(
    metrics.bodyScroll <= metrics.vw + 1,
    `${label}: body horizontal overflow (${metrics.bodyScroll}px > ${metrics.vw}px)`,
  );
  assert.equal(
    metrics.clipped.length,
    0,
    `${label}: clipped element(s) ${JSON.stringify(metrics.clipped)}`,
  );
}

let cachedIconGradient;

async function getIconGradientStops() {
  if (cachedIconGradient) return cachedIconGradient;
  const svg = await readFile(ICON_SVG_PATH, 'utf8');
  const gradMatch = /<linearGradient\b[^>]*>([\s\S]*?)<\/linearGradient>/i.exec(svg);
  assert.ok(gradMatch, `Expected <linearGradient> in ${ICON_SVG_PATH}`);
  const stops = [];
  const stopRe = /<stop\b([^>]*)\/?>/gi;
  let m;
  while ((m = stopRe.exec(gradMatch[1])) !== null) {
    const attrs = m[1];
    const colorMatch = /stop-color\s*=\s*["']#([0-9a-f]{6})["']/i.exec(attrs);
    const offsetMatch = /offset\s*=\s*["']([0-9.]+)%["']/i.exec(attrs);
    assert.ok(colorMatch, `Expected 6-digit hex stop-color in ${ICON_SVG_PATH} stop "${attrs}"`);
    assert.ok(offsetMatch, `Expected percentage offset in ${ICON_SVG_PATH} stop "${attrs}"`);
    const hex = colorMatch[1].toLowerCase();
    stops.push({
      hex: `#${hex}`,
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      offset: Number(offsetMatch[1]),
    });
  }
  assert.ok(stops.length >= 2, `Expected at least 2 gradient stops in ${ICON_SVG_PATH}, found ${stops.length}`);
  cachedIconGradient = stops;
  return cachedIconGradient;
}

async function assertSendButtonPurple(page, label) {
  const expectedStops = await getIconGradientStops();
  const sendBtn = page.getByRole('button', { name: 'Send message' });
  await sendBtn.waitFor({ state: 'visible' });
  // Wait for the .13s-.15s disabled->enabled CSS transition (opacity / background) to settle.
  await sendBtn.evaluate(async (el) => {
    const start = performance.now();
    while (performance.now() - start < 1000) {
      const running = typeof el.getAnimations === 'function'
        ? el.getAnimations().some((a) => a.playState === 'running')
        : false;
      const cs = window.getComputedStyle(el);
      if (!running && Number(cs.opacity) >= 0.99 && /^linear-gradient\(/i.test((cs.backgroundImage || '').trim())) {
        return;
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  const info = await sendBtn.evaluate((el) => {
    const cs = window.getComputedStyle(el);
    return {
      disabled: el instanceof HTMLButtonElement ? el.disabled : true,
      bgColor: cs.backgroundColor,
      bgImage: cs.backgroundImage,
      opacity: Number(cs.opacity),
    };
  });
  assert.equal(info.disabled, false, `${label}: expected Send message button enabled`);
  assert.ok(info.opacity >= 0.9, `${label}: expected opaque Send message button, got opacity=${info.opacity}`);
  const gradMatch = /^linear-gradient\((.*)\)$/i.exec((info.bgImage || '').trim());
  assert.ok(
    gradMatch,
    `${label}: expected linear-gradient backgroundImage matching app/icon.svg, got backgroundImage="${info.bgImage}" backgroundColor="${info.bgColor}"`,
  );
  const parts = gradMatch[1].split(/,(?![^(]*\))/).map((p) => p.trim());
  assert.ok(parts.length >= expectedStops.length + 1, `${label}: unexpected gradient syntax "${info.bgImage}"`);
  assert.equal(
    parts[0],
    '90deg',
    `${label}: expected horizontal 90deg gradient matching app/icon.svg, got "${parts[0]}" in "${info.bgImage}"`,
  );
  const actualStops = parts.slice(1).map((part) => {
    const sm = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)(?:\s+([0-9.]+)%)?$/i.exec(part);
    assert.ok(sm, `${label}: unparseable gradient stop "${part}" in "${info.bgImage}"`);
    return {
      r: Number(sm[1]),
      g: Number(sm[2]),
      b: Number(sm[3]),
      alpha: sm[4] === undefined ? 1 : Number(sm[4]),
      offset: sm[5] === undefined ? null : Number(sm[5]),
    };
  });
  assert.equal(
    actualStops.length,
    expectedStops.length,
    `${label}: expected ${expectedStops.length} gradient stops from app/icon.svg, got ${actualStops.length} in "${info.bgImage}"`,
  );
  for (let i = 0; i < expectedStops.length; i++) {
    const exp = expectedStops[i];
    const act = actualStops[i];
    assert.ok(act.alpha >= 0.99, `${label}: stop ${i} expected opaque alpha, got ${act.alpha} in "${info.bgImage}"`);
    assert.deepEqual(
      { r: act.r, g: act.g, b: act.b },
      { r: exp.r, g: exp.g, b: exp.b },
      `${label}: stop ${i} RGB mismatch vs app/icon.svg (${exp.hex}) in "${info.bgImage}"`,
    );
    assert.equal(
      act.offset,
      exp.offset,
      `${label}: stop ${i} offset mismatch vs app/icon.svg (${exp.offset}%) in "${info.bgImage}"`,
    );
  }
}

function createSyntheticStudioState({ projects = SIM_PROJECTS, managers = SIM_MANAGERS } = {}) {
  const sessions = [];
  const sessionCreateCalls = [];
  const unexpectedActions = [];

  const toInfo = (sess) => {
    const { messages, ...meta } = sess;
    const last = messages.at(-1);
    return {
      ...meta,
      preview: (last?.text || '').slice(0, 120),
      count: messages.length,
    };
  };

  const buildSnapshot = () => ({
    sessions: sessions.map(toInfo).sort((a, b) => b.updated - a.updated),
    managers,
    runs: [],
    projects,
    tasks: [],
    lessons: [],
    config: { effort: 'medium', limit: 2, budget: 0, paused: false, pinnedRuns: [], hiddenRuns: [] },
    claude: false,
    helium: false,
    now: Date.now(),
  });

  const handleRequest = async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };

    if (req.method() === 'GET') {
      const sid = url.searchParams.get('session');
      if (sid) {
        const hit = sessions.find((item) => item.id === sid);
        if (!hit) {
          await route.fulfill({ status: 404, headers, body: JSON.stringify({ error: 'Session not found.' }) });
          return;
        }
        await route.fulfill({ status: 200, headers, body: JSON.stringify(hit) });
        return;
      }
      await route.fulfill({ status: 200, headers, body: JSON.stringify(buildSnapshot()) });
      return;
    }

    if (req.method() === 'POST') {
      let body = {};
      try {
        body = JSON.parse(req.postData() || '{}');
      } catch {
        unexpectedActions.push('invalid-json');
        await route.fulfill({ status: 400, headers, body: JSON.stringify({ error: 'Invalid JSON payload.' }) });
        return;
      }

      if (body.action === 'sessionCreate') {
        sessionCreateCalls.push(body);
        const now = Date.now();
        const id = `sim-session-${sessions.length + 1}`;
        const isTeam = Boolean(body.team && typeof body.team === 'object');
        const session = isTeam
          ? {
              id,
              title: body.project === 'proj-alpha' ? 'Alpha docs review' : 'Atlas team rollout',
              project: body.project,
              provider: body.provider,
              model: body.model,
              effort: body.effort,
              access: body.access,
              team: { ceo: body.team.ceo, ceoEffort: body.team.ceoEffort },
              phase: 'pm',
              status: 'idle',
              created: now,
              updated: now,
              usage: { input: 1620, output: 640, thinking: 310, cached: 480, total: 3050 },
              messages: [
                { id: `${id}-m1`, role: 'user', text: String(body.text || ''), at: now - 4000 },
                {
                  id: `${id}-m2`,
                  role: 'assistant',
                  agent: 'ceo',
                  text: `Keep scope minimal and read-only reviewed for ${body.project}.`,
                  at: now - 3000,
                },
                { id: `${id}-m3`, role: 'tool', text: 'read_file README.md', at: now - 2000 },
                {
                  id: `${id}-m4`,
                  role: 'assistant',
                  agent: 'pm',
                  text: `Executed PM plan under ${body.access} access for ${body.project}.`,
                  at: now - 1000,
                },
              ],
            }
          : {
              id,
              title: 'Billing retries plan',
              project: body.project,
              provider: body.provider,
              model: body.model,
              effort: body.effort,
              access: body.access,
              status: 'idle',
              created: now,
              updated: now,
              usage: { input: 1240, output: 460, thinking: 180, cached: 620, total: 2500 },
              messages: [
                { id: `${id}-m1`, role: 'user', text: String(body.text || ''), at: now - 4000 },
                { id: `${id}-m2`, role: 'tool', text: 'read_file src/retry.ts', at: now - 3000 },
                { id: `${id}-m3`, role: 'tool', text: 'read_file test/retry.test.ts', at: now - 2000 },
                {
                  id: `${id}-m4`,
                  role: 'assistant',
                  text: [
                    'Here is a concise plan for exponential backoff on retryable responses.',
                    '',
                    '```ts',
                    'export const retryDelayMs = (attempt: number) => Math.min(250 * 2 ** attempt, 4000)',
                    '```',
                    '',
                    'Keep non-idempotent POST retries opt-in behind a request header.',
                  ].join('\n'),
                  at: now - 1000,
                },
              ],
            };
        sessions.push(session);
        await route.fulfill({ status: 200, headers, body: JSON.stringify({ id }) });
        return;
      }

      if (body.action === 'refresh') {
        await route.fulfill({ status: 200, headers, body: JSON.stringify({ ok: true }) });
        return;
      }

      unexpectedActions.push(String(body.action || 'unknown'));
      await route.fulfill({
        status: 400,
        headers,
        body: JSON.stringify({ error: `Unexpected simulated action: ${String(body.action || 'unknown')}` }),
      });
      return;
    }

    unexpectedActions.push(`method:${req.method()}`);
    await route.fulfill({ status: 405, headers, body: JSON.stringify({ error: 'Method not allowed.' }) });
  };

  return { sessions, sessionCreateCalls, unexpectedActions, handleRequest };
}

async function runNoManagerUiCheck(browser, base, token, port, deadline, blockedExternal) {
  const pageErrors = [];
  const unexpectedActions = [];
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: 'light',
    serviceWorkers: 'block',
  });
  let page;

  try {
    await context.route('**/*', async (route) => {
      const req = route.request();
      const reqUrl = req.url();
      if (!isAllowedRequestUrl(reqUrl, port)) {
        blockedExternal.push(reqUrl);
        await route.abort('blockedbyclient');
        return;
      }
      const parsed = new URL(reqUrl);
      if (parsed.pathname === '/api/studio') {
        const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
        if (req.method() === 'GET') {
          await route.fulfill({
            status: 200,
            headers,
            body: JSON.stringify({
              sessions: [],
              managers: SIM_MANAGERS.map((m) => ({
                ...m,
                available: false,
                note: m.note || 'Simulated unavailable provider.',
              })),
              runs: [],
              projects: [],
              tasks: [],
              lessons: [],
              config: { effort: 'medium', limit: 2, budget: 0, paused: false, pinnedRuns: [], hiddenRuns: [] },
              claude: false,
              helium: false,
              now: Date.now(),
            }),
          });
          return;
        }
        unexpectedActions.push(`method:${req.method()}`);
        await route.fulfill({ status: 400, headers, body: JSON.stringify({ error: 'Unexpected action in no-manager check.' }) });
        return;
      }
      await route.continue();
    });

    page = await context.newPage();
    page.setDefaultTimeout(UI_TIMEOUT_MS);
    page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

    await page.goto(`${base}/?token=${token}`, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    const homeComposer = page.getByRole('textbox', { name: 'Message' });
    await homeComposer.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[aria-label="Message"]');
      return Boolean(el && document.activeElement === el);
    });
    assert.equal(
      await page.locator('.sidebar').getByRole('button', { name: 'New chat', exact: true }).getAttribute('aria-current'),
      'page',
      'Expected New chat rail action active on fresh home',
    );
    await page.getByText(/No manager is currently available\./).waitFor({ state: 'visible' });
    const homeSendBtn = page.getByRole('button', { name: 'Send message' });
    assert.equal(await homeSendBtn.isDisabled(), true, 'Expected Send disabled on fresh home with missing prerequisites');
    await homeComposer.fill('Test message without available manager');
    assert.equal(await homeSendBtn.isDisabled(), true, 'Expected Send to remain disabled when no manager is available');
    await homeComposer.fill('');

    assert.equal(unexpectedActions.length, 0, `Unexpected no-manager API action(s): ${unexpectedActions.join(', ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected no-manager page error(s): ${pageErrors.join(' | ')}`);
  } catch (err) {
    if (pageErrors.length) {
      throw new Error(`${err instanceof Error ? err.message : String(err)} | noManagerPageErrors=${pageErrors.join(' ; ')}`);
    }
    throw err;
  } finally {
    await page?.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function runSimulatedUiChecks(browser, base, token, port, deadline, blockedExternal) {
  const sim = createSyntheticStudioState();
  const simPageErrors = [];
  const simContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: 'light',
    serviceWorkers: 'block',
  });
  let simPage;

  try {
    await simContext.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (!isAllowedRequestUrl(reqUrl, port)) {
        blockedExternal.push(reqUrl);
        await route.abort('blockedbyclient');
        return;
      }
      const parsed = new URL(reqUrl);
      if (parsed.pathname === '/api/studio') {
        await sim.handleRequest(route);
        return;
      }
      await route.continue();
    });

    simPage = await simContext.newPage();
    simPage.setDefaultTimeout(UI_TIMEOUT_MS);
    simPage.on('pageerror', (err) => simPageErrors.push(err instanceof Error ? err.message : String(err)));

    await simPage.goto(`${base}/?token=${token}`, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });
    await simPage.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });

    const composer = simPage.getByRole('textbox', { name: 'Message' });
    await composer.waitFor({ state: 'visible' });
    const sendBtn = simPage.getByRole('button', { name: 'Send message' });

    // Available synthetic model + non-auto default access, but missing project keeps send disabled.
    const modelPill = simPage.getByRole('button', { name: 'Model: Astra 6.3 · Medium' });
    assert.equal(await modelPill.isVisible(), true, 'Expected synthetic Astra 6.3 model pill on home');
    const accessPill = simPage.getByRole('button', { name: /^Access:/ });
    const accessText = (await accessPill.innerText()).trim();
    assert.equal(accessText, 'Edit + workers', `Expected safe non-auto default access, got "${accessText}"`);
    assert.notEqual(accessText, 'Full auto', 'Default home access must never be Full auto');

    await composer.fill('Draft before selecting folder');
    assert.equal(await sendBtn.isDisabled(), true, 'Expected Send disabled when no project folder is selected');
    await simPage.getByText('Pick a project to start.').waitFor({ state: 'visible' });
    await simPage.getByRole('button', { name: 'Project folder: none selected' }).waitFor({ state: 'visible' });

    // Open existing projects menu via guidance button and select Atlas Web.
    const chooseProjectBtn = simPage.getByRole('button', { name: 'Choose project' });
    await chooseProjectBtn.waitFor({ state: 'visible' });
    await chooseProjectBtn.click();
    const projectMenu = simPage.getByRole('menu', { name: 'Select project folder' });
    await projectMenu.waitFor({ state: 'visible' });
    await projectMenu.getByRole('menuitem', { name: /Atlas Web/ }).click();
    await projectMenu.waitFor({ state: 'hidden' });
    await simPage.getByRole('button', { name: 'Project folder: Atlas Web' }).waitFor({ state: 'visible' });
    assert.equal(await sendBtn.isEnabled(), true, 'Expected Send enabled with project, model, and draft');

    // Verify missing second provider blocks Team mode without silent downgrade.
    await simPage.getByTestId('team-mode-toggle').click();
    await simPage.getByTestId('team-missing-alert').waitFor({ state: 'visible' });
    assert.equal(await sendBtn.isDisabled(), true, 'Expected Send disabled when Team mode lacks second provider');
    await simPage.getByRole('button', { name: 'Switch to Single manager' }).click();
    await simPage.getByTestId('team-setup-strip').waitFor({ state: 'hidden' });
    assert.equal(await sendBtn.isEnabled(), true, 'Expected Send re-enabled after returning to Single mode');

    // Capture optional desktop home screenshot (dark mode, project selected, available model).
    await composer.fill('');
    assert.equal(await sendBtn.isDisabled(), true, 'Expected Send disabled when composer text is empty');
    await saveScreenshot(simPage, 'home-desktop.png');

    // Verify Shift+Enter inserts newline without submitting.
    await composer.focus();
    await composer.type('First line');
    await composer.press('Shift+Enter');
    await composer.type('Second line');
    assert.equal(await composer.inputValue(), 'First line\nSecond line', 'Shift+Enter did not insert newline');
    assert.equal(sim.sessionCreateCalls.length, 0, 'Shift+Enter must not trigger sessionCreate');

    // Verify draft persists across navigation to Activity and back.
    await simPage.locator('.sidebar').getByRole('button', { name: 'Activity' }).click();
    await simPage.getByRole('heading', { name: 'Activity' }).waitFor({ state: 'visible' });
    const backBtn = simPage.locator('.back-chat-btn');
    assert.equal((await backBtn.innerText()).trim(), 'Back to draft', 'Expected back link to indicate unsent draft');
    await backBtn.click();
    await simPage.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    assert.equal(
      await simPage.getByRole('textbox', { name: 'Message' }).inputValue(),
      'First line\nSecond line',
      'Draft text was not preserved across Activity navigation',
    );
    await simPage.getByRole('button', { name: 'Project folder: Atlas Web' }).waitFor({ state: 'visible' });

    // Verify single Enter submits sessionCreate with expected folder and non-auto access.
    await composer.focus();
    await composer.press('Enter');
    await simPage.locator('header.chat-head').waitFor({ state: 'visible' });
    assert.equal(sim.sessionCreateCalls.length, 1, 'Expected exactly one sessionCreate call from single Enter');
    const createdReq = sim.sessionCreateCalls[0];
    assert.equal(createdReq.project, 'proj-atlas', 'sessionCreate sent unexpected project folder');
    assert.equal(createdReq.provider, 'codex', 'sessionCreate sent unexpected provider');
    assert.equal(createdReq.model, 'gpt-6.3-astra', 'sessionCreate sent unexpected model');
    assert.equal(createdReq.effort, 'medium', 'sessionCreate sent unexpected effort');
    assert.equal(createdReq.access, 'edit', 'sessionCreate sent unexpected access level');
    assert.notEqual(createdReq.access, 'auto', 'sessionCreate must not default to Full auto');
    assert.equal(createdReq.text, 'First line\nSecond line', 'sessionCreate sent unexpected message text');

    // Verify populated conversation display (header, chips, user/assistant, code, tool actions, rail).
    assert.equal(
      (await simPage.locator('header.chat-head .chat-title').innerText()).trim(),
      'Billing retries plan',
      'Chat header title mismatch',
    );
    const metaText = (await simPage.locator('.chat-head-meta').innerText()).trim();
    assert.ok(metaText.includes('Atlas Web'), `Expected project chip Atlas Web in "${metaText}"`);
    assert.ok(metaText.includes('Edit + workers'), `Expected access chip Edit + workers in "${metaText}"`);
    const userMsg = simPage.locator('.chat-msg-user');
    await userMsg.waitFor({ state: 'visible' });
    assert.equal(
      (await userMsg.innerText()).trim(),
      'First line\nSecond line',
      'User message did not render with newline preserved',
    );
    await simPage.locator('.chat-msg-assistant .chat-code').waitFor({ state: 'visible' });
    assert.ok(
      (await simPage.locator('.chat-msg-assistant').innerText()).includes('exponential backoff'),
      'Assistant response text did not render',
    );
    const toolToggle = simPage.getByRole('button', { name: '2 actions' });
    assert.equal(await toolToggle.getAttribute('aria-expanded'), 'false', 'Expected tool group collapsed by default');
    await toolToggle.click();
    assert.equal(await toolToggle.getAttribute('aria-expanded'), 'true', 'Expected tool group to expand');
    assert.equal(await simPage.locator('.chat-tool-line').count(), 2, 'Expected 2 tool action lines');
    await toolToggle.click();
    assert.equal(await toolToggle.getAttribute('aria-expanded'), 'false', 'Expected tool group to collapse');

    const activeRailItem = simPage.locator('.chat-rail-wrap .chat-item[aria-current="true"]');
    assert.equal((await activeRailItem.innerText()).trim(), 'Billing retries plan', 'Active chat missing in rail');

    await saveScreenshot(simPage, 'chat-populated-desktop.png');

    // Verify basics of New chat return to empty home and rail restores populated session.
    await simPage.locator('.sidebar').getByRole('button', { name: 'New chat', exact: true }).click();
    await simPage.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    assert.equal(await simPage.getByRole('textbox', { name: 'Message' }).inputValue(), '', 'New chat composer should be empty');
    assert.equal(
      await simPage.locator('.sidebar').getByRole('button', { name: 'New chat', exact: true }).getAttribute('aria-current'),
      'page',
      'Expected New chat rail action to be current on home',
    );
    assert.equal(
      await simPage.getByRole('button', { name: 'Send message' }).isDisabled(),
      true,
      'Expected Send disabled on empty New chat home',
    );
    assert.equal(
      (await simPage.getByRole('button', { name: /^Access:/ }).innerText()).trim(),
      'Edit + workers',
      'Expected New chat access to stay non-auto',
    );

    // Narrow 390px viewport checks: home overflow, populated chat overflow, screenshot, and drawer.
    await simPage.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(simPage, 'mobile-home-390');
    const mobileBar = simPage.locator('.mobile-bar');
    await mobileBar.waitFor({ state: 'visible' });
    const sidebar = simPage.locator('.sidebar');
    await simPage.waitForFunction(
      () => {
        const el = document.querySelector('.sidebar');
        return Boolean(el && getComputedStyle(el).visibility === 'hidden');
      },
      undefined,
      { timeout: UI_TIMEOUT_MS },
    );
    assert.equal(
      await sidebar.evaluate((el) => getComputedStyle(el).visibility),
      'hidden',
      'Expected sidebar drawer hidden by default at 390px',
    );

    // Open mobile drawer and switch back to the populated chat.
    await mobileBar.getByRole('button', { name: 'Open menu' }).click();
    await simPage.locator('.shell.opened').waitFor({ state: 'visible' });
    await simPage.locator('.shade').waitFor({ state: 'visible' });
    await simPage.waitForFunction(
      () => {
        const el = document.querySelector('.sidebar');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return getComputedStyle(el).visibility === 'visible' && r.width > 0 && r.left >= -1 && r.right <= 391;
      },
      undefined,
      { timeout: UI_TIMEOUT_MS },
    );
    const openSidebarBox = await sidebar.boundingBox();
    assert.ok(openSidebarBox && openSidebarBox.x >= -1 && openSidebarBox.x + openSidebarBox.width <= 391, 'Mobile drawer outside 390px viewport');
    await sidebar.getByRole('button', { name: 'Billing retries plan', exact: true }).click();
    await simPage.locator('header.chat-head').waitFor({ state: 'visible' });
    await simPage.waitForFunction(
      () => {
        const shell = document.querySelector('.shell');
        const el = document.querySelector('.sidebar');
        return Boolean(shell && !shell.classList.contains('opened') && el && getComputedStyle(el).visibility === 'hidden');
      },
      undefined,
      { timeout: UI_TIMEOUT_MS },
    );

    await assertNoHorizontalOverflow(simPage, 'mobile-chat-390');
    await saveScreenshot(simPage, 'chat-mobile-390.png');

    // Verify drawer can also be opened and dismissed via Close menu at 390px.
    await mobileBar.getByRole('button', { name: 'Open menu' }).click();
    await simPage.locator('.shell.opened').waitFor({ state: 'visible' });
    await sidebar.getByRole('button', { name: 'Close menu' }).click();
    await simPage.waitForFunction(
      () => {
        const shell = document.querySelector('.shell');
        const el = document.querySelector('.sidebar');
        return Boolean(shell && !shell.classList.contains('opened') && el && getComputedStyle(el).visibility === 'hidden');
      },
      undefined,
      { timeout: UI_TIMEOUT_MS },
    );

    // Verify mobile top-bar New chat button returns cleanly to fresh home.
    await mobileBar.getByRole('button', { name: 'New chat' }).click();
    await simPage.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(simPage, 'mobile-home-return-390');

    assert.equal(sim.unexpectedActions.length, 0, `Unexpected simulated API action(s): ${sim.unexpectedActions.join(', ')}`);
    assert.equal(simPageErrors.length, 0, `Unexpected simulated page error(s): ${simPageErrors.join(' | ')}`);
  } catch (err) {
    if (simPageErrors.length) {
      throw new Error(`${err instanceof Error ? err.message : String(err)} | simPageErrors=${simPageErrors.join(' ; ')}`);
    }
    throw err;
  } finally {
    await simPage?.close().catch(() => {});
    await simContext?.close().catch(() => {});
  }
}

async function runTeamUiChecks(browser, base, token, port, deadline, blockedExternal) {
  const sim = createSyntheticStudioState({ projects: TEAM_SIM_PROJECTS, managers: TEAM_SIM_MANAGERS });
  const teamPageErrors = [];
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: 'light',
    serviceWorkers: 'block',
  });
  let page;

  try {
    await context.addInitScript(() => {
      try {
        localStorage.setItem('theme', 'light');
      } catch {}
    });

    await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (!isAllowedRequestUrl(reqUrl, port)) {
        blockedExternal.push(reqUrl);
        await route.abort('blockedbyclient');
        return;
      }
      const parsed = new URL(reqUrl);
      if (parsed.pathname === '/api/studio') {
        await sim.handleRequest(route);
        return;
      }
      await route.continue();
    });

    page = await context.newPage();
    page.setDefaultTimeout(UI_TIMEOUT_MS);
    page.on('pageerror', (err) => teamPageErrors.push(err instanceof Error ? err.message : String(err)));

    await page.goto(`${base}/?token=${token}`, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });

    const sidebar = page.locator('.sidebar');
    const alphaRow = sidebar.locator('.rail-project[data-project-id="proj-alpha"]');
    const atlasRow = sidebar.locator('.rail-project[data-project-id="proj-atlas"]');
    await alphaRow.waitFor({ state: 'visible' });
    await atlasRow.waitFor({ state: 'visible' });

    // Select Alpha Docs via sidebar New chat button -> inherits Team default (Claude CEO -> Codex PM, Read only).
    await alphaRow.locator('.rail-project-row').hover();
    await alphaRow.getByRole('button', { name: 'New chat in Alpha Docs' }).click();
    await page.getByTestId('team-setup-strip').waitFor({ state: 'visible' });
    const teamPill = page.getByRole('button', { name: /^Team plan:/ });
    assert.ok(
      (await teamPill.innerText()).includes('Claude → Codex'),
      `Expected Alpha Docs default team Claude → Codex, got "${await teamPill.innerText()}"`,
    );
    const pmAccessPill = page.getByRole('button', { name: /^PM access:/ });
    assert.equal(
      (await pmAccessPill.innerText()).trim(),
      'Read only',
      'Expected Alpha Docs default PM access Read only',
    );

    // Open team picker popover: both managers present, effort controls, swap roles, screenshot.
    await teamPill.click();
    const teamDialog = page.getByRole('dialog', { name: 'Team plan settings' });
    await teamDialog.waitFor({ state: 'visible' });
    assert.equal(
      await teamDialog.getByTestId('mode-team').getAttribute('aria-pressed'),
      'true',
      'Expected Team mode active in mode switch',
    );
    const ceoEffortSelect = teamDialog.getByTestId('team-ceo-effort');
    const pmEffortSelect = teamDialog.getByTestId('team-pm-effort');
    assert.equal(await ceoEffortSelect.inputValue(), 'high', 'Expected default CEO effort high');
    assert.equal(await pmEffortSelect.inputValue(), 'high', 'Expected default PM effort high');
    await saveScreenshot(page, 'team-picker-desktop.png');

    // Override CEO effort to xhigh, swap roles in popover (moves xhigh to PM), verify, then swap back via strip.
    await ceoEffortSelect.selectOption('xhigh');
    await teamDialog.getByTestId('team-pop-swap-btn').click();
    assert.ok(
      (await teamPill.innerText()).includes('Codex → Claude'),
      'Expected popover swap to switch team to Codex → Claude',
    );
    assert.equal(await ceoEffortSelect.inputValue(), 'high', 'Expected swapped CEO effort high');
    assert.equal(await pmEffortSelect.inputValue(), 'xhigh', 'Expected swapped PM effort xhigh');
    await page.keyboard.press('Escape');
    await teamDialog.waitFor({ state: 'hidden' });

    await page.getByTestId('team-swap-btn').click();
    assert.ok(
      (await teamPill.innerText()).includes('Claude → Codex'),
      'Expected strip swap to switch team back to Claude → Codex',
    );

    // Verify filled purple send button with draft in Alpha Docs and capture screenshot.
    const composer = page.getByRole('textbox', { name: 'Message' });
    await composer.fill('Alpha team draft');
    await assertSendButtonPurple(page, 'team-alpha-ready');
    await saveScreenshot(page, 'team-setup-purple-send-desktop.png');

    // Switch to Atlas Web via inline project menu -> preserves per-project drafts & overrides.
    await page.getByRole('button', { name: 'Project folder: Alpha Docs' }).click();
    const projectMenu = page.getByRole('menu', { name: 'Select project folder' });
    await projectMenu.waitFor({ state: 'visible' });
    await projectMenu.getByRole('menuitem', { name: /Atlas Web/ }).click();
    await projectMenu.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), '', 'Alpha draft must not leak into Atlas Web');
    assert.equal(await page.getByTestId('team-setup-strip').isVisible(), false, 'Atlas Web should default to Single mode');
    assert.equal(
      (await page.getByRole('button', { name: /^Access:/ }).innerText()).trim(),
      'Edit + workers',
      'Atlas Web default access must be Edit + workers (not read or auto)',
    );
    await alphaRow.locator('.rail-draft-dot').waitFor({ state: 'visible' });

    // Explicit new chat override on Atlas Web: switch to Team mode and verify no auto-escalation across swap.
    await composer.fill('Atlas solo override draft');
    await page.getByTestId('team-mode-toggle').click();
    await page.getByTestId('team-setup-strip').waitFor({ state: 'visible' });
    assert.equal(
      (await page.getByRole('button', { name: /^PM access:/ }).innerText()).trim(),
      'Edit + workers',
      'Explicit Team toggle must keep non-auto access',
    );
    await page.getByRole('button', { name: /^PM access:/ }).click();
    const accessMenu = page.getByRole('menu', { name: 'PM access level' });
    await accessMenu.waitFor({ state: 'visible' });
    await accessMenu.getByRole('menuitem', { name: /Full auto/ }).click();
    await accessMenu.waitFor({ state: 'hidden' });
    assert.equal(
      (await page.getByRole('button', { name: /^PM access:/ }).innerText()).trim(),
      'Full auto',
      'Expected explicit Full auto selection before swap check',
    );
    await page.getByTestId('team-swap-btn').click();
    assert.notEqual(
      (await page.getByRole('button', { name: /^PM access:/ }).innerText()).trim(),
      'Full auto',
      'Swapping CEO/PM must never carry over Full auto',
    );
    await page.getByTestId('team-swap-btn').click();
    assert.equal(
      (await page.getByRole('button', { name: /^PM access:/ }).innerText()).trim(),
      'Edit + workers',
      'Expected safe Edit + workers access after swap back',
    );

    // Switch back to Alpha Docs and confirm draft + team override survived, then return to Atlas Web.
    await page.getByRole('button', { name: 'Project folder: Atlas Web' }).click();
    await projectMenu.waitFor({ state: 'visible' });
    await projectMenu.getByRole('menuitem', { name: /Alpha Docs/ }).click();
    await projectMenu.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), 'Alpha team draft', 'Expected Alpha draft restored');
    assert.ok(
      (await page.getByRole('button', { name: /^Team plan:/ }).innerText()).includes('Claude → Codex'),
      'Expected Alpha team plan restored',
    );

    await page.getByRole('button', { name: 'Project folder: Alpha Docs' }).click();
    await projectMenu.waitFor({ state: 'visible' });
    await projectMenu.getByRole('menuitem', { name: /Atlas Web/ }).click();
    await projectMenu.waitFor({ state: 'hidden' });
    assert.equal(await composer.inputValue(), 'Atlas solo override draft', 'Expected Atlas draft restored');
    await page.getByTestId('team-setup-strip').waitFor({ state: 'visible' });

    // Submit Atlas Web team chat using the real Send message button.
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByTestId('chat-team-header').waitFor({ state: 'visible' });
    assert.equal(sim.sessionCreateCalls.length, 1, 'Expected first team sessionCreate call');
    const atlasReq = sim.sessionCreateCalls[0];
    assert.equal(atlasReq.project, 'proj-atlas');
    assert.deepEqual(atlasReq.team, { ceo: 'codex', ceoEffort: 'high' });
    assert.equal(atlasReq.provider, 'claude');
    assert.equal(atlasReq.model, 'claude-opus-5-5');
    assert.equal(atlasReq.effort, 'high');
    assert.equal(atlasReq.access, 'edit');
    assert.equal(atlasReq.text, 'Atlas solo override draft');

    // Verify distinct attributed CEO decision and PM answer via message.agent.
    const ceoBlock = page.getByTestId('chat-msg-ceo');
    const pmBlock = page.getByTestId('chat-msg-pm');
    await ceoBlock.waitFor({ state: 'visible' });
    await pmBlock.waitFor({ state: 'visible' });
    assert.equal(await ceoBlock.getAttribute('data-agent'), 'ceo');
    assert.equal(await pmBlock.getAttribute('data-agent'), 'pm');
    const ceoText = await ceoBlock.innerText();
    const pmText = await pmBlock.innerText();
    assert.ok(ceoText.includes('CEO decision') && ceoText.includes('Astra 6.3'), `Unexpected CEO block: ${ceoText}`);
    assert.ok(pmText.includes('PM answer') && pmText.includes('Opus 5.5'), `Unexpected PM block: ${pmText}`);
    assert.ok(ceoText.includes('proj-atlas') && pmText.includes('edit'), 'Expected distinct CEO/PM message bodies');

    // Verify locked team roles popover inside active team thread.
    await page.getByRole('button', { name: /^Team plan:/ }).click();
    await page.getByTestId('chat-team-locked-model').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.getByTestId('chat-team-locked-model').waitFor({ state: 'hidden' });
    await saveScreenshot(page, 'team-mode-desktop.png');

    // Submit Alpha Docs team chat (project default Claude CEO -> Codex PM, Read only; user's xhigh CEO override preserved across double swap).
    await alphaRow.locator('.rail-project-row').hover();
    await alphaRow.getByRole('button', { name: 'New chat in Alpha Docs' }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Message' }).inputValue(), 'Alpha team draft');
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByTestId('chat-team-header').waitFor({ state: 'visible' });
    assert.equal(sim.sessionCreateCalls.length, 2, 'Expected second team sessionCreate call');
    const alphaReq = sim.sessionCreateCalls[1];
    assert.equal(alphaReq.project, 'proj-alpha');
    assert.deepEqual(alphaReq.team, { ceo: 'claude', ceoEffort: 'xhigh' });
    assert.equal(alphaReq.provider, 'codex');
    assert.equal(alphaReq.model, 'gpt-6.3-astra');
    assert.equal(alphaReq.effort, 'high');
    assert.equal(alphaReq.access, 'read');
    assert.equal(alphaReq.text, 'Alpha team draft');
    assert.ok((await page.getByTestId('chat-msg-ceo').innerText()).includes('Opus 5.5'));
    assert.ok((await page.getByTestId('chat-msg-pm').innerText()).includes('Astra 6.3'));

    // Verify project history isolation inside sidebar project trees.
    const alphaHistory = await alphaRow.locator('.rail-project-chats').innerText();
    const atlasHistory = await atlasRow.locator('.rail-project-chats').innerText();
    assert.ok(alphaHistory.includes('Alpha docs review') && !alphaHistory.includes('Atlas team rollout'), `Alpha history leaked: ${alphaHistory}`);
    assert.ok(atlasHistory.includes('Atlas team rollout') && !atlasHistory.includes('Alpha docs review'), `Atlas history leaked: ${atlasHistory}`);

    // Verify Search dialog filters chats across projects and opens selected match.
    await sidebar.locator('.rail-search-btn').click();
    const searchDialog = page.getByRole('dialog', { name: 'Search' });
    await searchDialog.waitFor({ state: 'visible' });
    const searchInput = searchDialog.getByRole('textbox');
    await searchInput.fill('Alpha docs');
    assert.equal(await searchDialog.getByRole('button', { name: /Alpha docs review/ }).isVisible(), true);
    assert.equal(await searchDialog.getByRole('button', { name: /Atlas team rollout/ }).count(), 0);
    await searchDialog.getByRole('button', { name: 'Clear search' }).click();
    await searchInput.fill('Atlas team');
    const atlasHit = searchDialog.getByRole('button', { name: /Atlas team rollout/ });
    await atlasHit.waitFor({ state: 'visible' });
    assert.equal(await searchDialog.getByRole('button', { name: /Alpha docs review/ }).count(), 0);
    await atlasHit.click();
    await searchDialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => document.querySelector('header.chat-head .chat-title')?.textContent?.trim() === 'Atlas team rollout',
      undefined,
      { timeout: UI_TIMEOUT_MS },
    );
    assert.equal((await page.locator('header.chat-head .chat-title').innerText()).trim(), 'Atlas team rollout');

    // Mobile 390px team thread overflow check and screenshot.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.sidebar');
        return Boolean(el && getComputedStyle(el).visibility === 'hidden');
      },
      undefined,
      { timeout: UI_TIMEOUT_MS },
    );
    await page.evaluate(async () => {
      const start = performance.now();
      while (performance.now() - start < 1000) {
        const running = typeof document.getAnimations === 'function'
          ? document.getAnimations().some((a) => a.playState === 'running')
          : false;
        if (!running) return;
        await new Promise((r) => requestAnimationFrame(r));
      }
    });
    await assertNoHorizontalOverflow(page, 'mobile-team-chat-390');
    await saveScreenshot(page, 'team-mobile-390.png');

    // Dark theme home screenshot with project selected and filled purple send button.
    await page.setViewportSize({ width: 1280, height: 900 });
    await alphaRow.locator('.rail-project-row').hover();
    await alphaRow.getByRole('button', { name: 'New chat in Alpha Docs' }).click();
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Project folder: Alpha Docs' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.getByRole('textbox', { name: 'Message' }).fill('Dark mode prompt check');
    await assertSendButtonPurple(page, 'home-dark-desktop');
    await page.evaluate(async () => {
      const start = performance.now();
      while (performance.now() - start < 1000) {
        const running = typeof document.getAnimations === 'function'
          ? document.getAnimations().some((a) => a.playState === 'running')
          : false;
        if (!running) return;
        await new Promise((r) => requestAnimationFrame(r));
      }
    });
    await saveScreenshot(page, 'home-dark-desktop.png');

    assert.equal(sim.unexpectedActions.length, 0, `Unexpected team API action(s): ${sim.unexpectedActions.join(', ')}`);
    assert.equal(teamPageErrors.length, 0, `Unexpected team page error(s): ${teamPageErrors.join(' | ')}`);
  } catch (err) {
    if (teamPageErrors.length) {
      throw new Error(`${err instanceof Error ? err.message : String(err)} | teamPageErrors=${teamPageErrors.join(' ; ')}`);
    }
    throw err;
  } finally {
    await page?.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function main() {
  const buildStat = await lstat(NEXT_BUILD_ID).catch(() => null);
  if (!buildStat || !buildStat.isFile()) {
    throw new Error('Missing built .next output (.next/BUILD_ID). Build Studio before running this verification.');
  }

  const chromeStat = await lstat(CHROME_PATH).catch(() => null);
  if (!chromeStat || !chromeStat.isFile()) {
    throw new Error(`Missing Google Chrome binary at ${CHROME_PATH}`);
  }

  const chromium = await loadChromium();
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const rawTmp = await mkdtemp(join(tmpdir(), 'orkestra-device-browser-'));
  const tempRoot = await realpath(rawTmp);
  const paths = await setupFixtures(tempRoot);

  let srv;
  let browser;
  let context;
  let page;
  const pageErrors = [];
  const consoleErrors = [];
  const blockedExternal = [];

  try {
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;
    const token = randomBytes(32).toString('base64url');
    srv = startServer(port, paths, token);
    const init = await waitForServerReady(base, token, srv, deadline);
    assert.equal(init.helium, false, 'Expected helium disabled in STUDIO_TEST=1');
    assert.equal(init.claude, false, 'Expected claude disabled in STUDIO_TEST=1');

    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      env: {
        HOME: paths.fakeHome,
        TMPDIR: paths.tmpDir,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        LANG: 'en_US.UTF-8',
        NO_COLOR: '1',
      },
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-default-apps',
        '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1,EXCLUDE localhost',
      ],
    });

    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      serviceWorkers: 'block',
    });

    await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (isAllowedRequestUrl(reqUrl, port)) {
        await route.continue();
        return;
      }
      blockedExternal.push(reqUrl);
      await route.abort('blockedbyclient');
    });

    page = await context.newPage();
    page.setDefaultTimeout(UI_TIMEOUT_MS);
    page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(`${base}/?token=${token}`, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });

    // Start by asserting fresh home, composer focus, and disabled send with missing prerequisites.
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    const homeComposer = page.getByRole('textbox', { name: 'Message' });
    await homeComposer.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[aria-label="Message"]');
      return Boolean(el && document.activeElement === el);
    });
    assert.equal(
      await page.locator('.sidebar').getByRole('button', { name: 'New chat', exact: true }).getAttribute('aria-current'),
      'page',
      'Expected New chat rail action active on fresh home',
    );
    const hostHasManager = Array.isArray(init.managers) && init.managers.some((m) => m.available);
    const homeSendBtn = page.getByRole('button', { name: 'Send message' });
    assert.equal(await homeSendBtn.isDisabled(), true, 'Expected Send disabled on fresh home when empty');
    if (!hostHasManager) {
      await page.getByText(/No manager is currently available\./).waitFor({ state: 'visible' });
      await homeComposer.fill('Test message without available manager');
      assert.equal(await homeSendBtn.isDisabled(), true, 'Expected Send to remain disabled when no manager is available');
      await homeComposer.fill('');
    }

    // Navigate to Activity to replace the original Overview startup.
    await page.locator('.sidebar').getByRole('button', { name: 'Activity' }).click();
    await page.getByRole('heading', { name: 'Activity' }).waitFor({ state: 'visible' });

    // Open Choose folder dialog from Activity header.
    await page.locator('.headline-actions').getByRole('button', { name: 'Choose folder' }).click();
    const folderDialog = page.getByRole('dialog', { name: 'Choose folder' });
    await folderDialog.waitFor({ state: 'visible' });

    const currentPath = folderDialog.locator('.dfp-current code');
    await currentPath.waitFor({ state: 'visible' });
    const startPathText = (await currentPath.innerText()).trim();
    assert.equal(startPathText, paths.fakeHome, `Expected picker to open at fake HOME (${paths.fakeHome}), got ${startPathText}`);

    // Navigate by clicking the seeded subdirectories inside fake HOME.
    const subfolderList = folderDialog.getByRole('listbox', { name: 'Subfolders' });
    await subfolderList.getByRole('option', { name: PARENT_SUBDIR }).click();
    await page.waitForFunction(
      (expected) => document.querySelector('.dfp-current code')?.textContent?.trim() === expected,
      paths.parentDir,
    );

    await subfolderList.getByRole('option', { name: PROJECT_SUBDIR }).click();
    await page.waitForFunction(
      (expected) => document.querySelector('.dfp-current code')?.textContent?.trim() === expected,
      paths.projectDir,
    );

    // Stage folder via Use this folder.
    const useFolderBtn = folderDialog.getByRole('button', { name: 'Use this folder' });
    assert.equal(await useFolderBtn.isEnabled(), true, 'Expected Use this folder button to be enabled for seeded subdir');
    await useFolderBtn.click();

    // Configure project before creating (team default, access, instructions); trust checkbox stays required.
    const confirmRegion = folderDialog.getByRole('region', { name: 'Confirm selected folder' });
    await confirmRegion.waitFor({ state: 'visible' });
    const stagedPathText = (await confirmRegion.locator('.dfp-path-pill').innerText()).trim();
    assert.equal(stagedPathText, paths.projectDir, `Expected staged path ${paths.projectDir}, got ${stagedPathText}`);

    await confirmRegion.getByRole('group', { name: 'Default access' }).getByRole('button', { name: 'Edit + workers' }).click();
    await confirmRegion.getByRole('group', { name: 'Default workflow' }).getByRole('button', { name: 'CEO + Project Manager' }).click();
    await confirmRegion.getByLabel(/^Instructions/i).fill('Initial seeded instructions.');

    const confirmBtn = confirmRegion.getByRole('button', { name: 'Add & use folder' });
    assert.equal(await confirmBtn.isDisabled(), true, 'Expected confirm button disabled before checking trust');

    const trustCheckbox = confirmRegion.getByRole('checkbox');
    await trustCheckbox.check();
    assert.equal(await confirmBtn.isEnabled(), true, 'Expected confirm button enabled after checking trust');
    await confirmBtn.click();
    await folderDialog.waitFor({ state: 'hidden' });

    // Verify registered folder is selected in project scope and persisted in Studio state.
    const scopeSelect = page.getByLabel('Project scope');
    await page.waitForFunction(
      (expectedName) => {
        const sel = document.querySelector('select[aria-label="Project scope"]');
        if (!(sel instanceof HTMLSelectElement)) return false;
        const opt = sel.options[sel.selectedIndex];
        return Boolean(sel.value && opt && opt.textContent?.trim() === expectedName);
      },
      PROJECT_SUBDIR,
    );

    const selectedProjectId = await scopeSelect.inputValue();
    assert.ok(selectedProjectId, 'Expected non-empty selected project ID in scope');
    const chooserTitle = await page.locator('.chooser').getAttribute('title');
    assert.equal(chooserTitle, paths.projectDir, `Expected scope chooser title ${paths.projectDir}, got ${chooserTitle}`);

    const afterSnap = await getJson(base, token, '/api/studio', deadline);
    const registered = afterSnap.projects.find((p) => p.id === selectedProjectId);
    assert.ok(registered, `Expected project ${selectedProjectId} in Studio snapshot`);
    assert.equal(registered.name, PROJECT_SUBDIR, 'Registered project name mismatch');
    assert.equal(registered.path, paths.projectDir, 'Registered project path mismatch');
    assert.equal(registered.defaultAccess, 'edit', 'Registered project defaultAccess mismatch');
    assert.equal(registered.defaultCeo, 'codex', 'Registered project defaultCeo mismatch');
    assert.equal(registered.instructions, 'Initial seeded instructions.', 'Registered project instructions mismatch');

    // Create a second isolated empty workspace project configured with Read only + swapped Claude CEO.
    await page.locator('.sidebar').getByRole('button', { name: 'New project' }).click();
    const emptyDialog = page.getByRole('dialog', { name: 'Choose folder' });
    await emptyDialog.waitFor({ state: 'visible' });
    await emptyDialog.getByRole('button', { name: /create a new empty workspace/i }).click();
    await emptyDialog.getByLabel('Project name').fill(EMPTY_PROJECT_NAME);
    await emptyDialog.getByRole('group', { name: 'Default access' }).getByRole('button', { name: 'Read only' }).click();
    await emptyDialog.getByRole('group', { name: 'Default workflow' }).getByRole('button', { name: 'CEO + Project Manager' }).click();
    await emptyDialog.getByRole('button', { name: /Swap CEO & Project Manager/ }).click();
    await emptyDialog.getByLabel(/^Instructions/i).fill('Keep notes read-only.');
    await emptyDialog.getByRole('button', { name: 'Create empty workspace' }).click();
    await emptyDialog.waitFor({ state: 'hidden' });

    const twoProjSnap = await getJson(base, token, '/api/studio', deadline);
    const betaProj = twoProjSnap.projects.find((p) => p.name === EMPTY_PROJECT_NAME);
    assert.ok(betaProj, `Expected ${EMPTY_PROJECT_NAME} in Studio snapshot`);
    assert.equal(betaProj.defaultAccess, 'read', 'Second project defaultAccess mismatch');
    assert.equal(betaProj.defaultCeo, 'claude', 'Second project defaultCeo mismatch');
    assert.equal(betaProj.instructions, 'Keep notes read-only.', 'Second project instructions mismatch');

    // Both projects must render as separate sidebar entries.
    const sidebar = page.locator('.sidebar');
    const seededRow = sidebar.locator(`.rail-project[data-project-id="${selectedProjectId}"]`);
    const betaRow = sidebar.locator(`.rail-project[data-project-id="${betaProj.id}"]`);
    await seededRow.waitFor({ state: 'visible' });
    await betaRow.waitFor({ state: 'visible' });
    assert.notEqual(selectedProjectId, betaProj.id, 'Projects must have distinct IDs');

    // Configure Seeded App after creation via Project settings dialog (rename, read access, swap CEO, instructions).
    await seededRow.locator('.rail-project-row').hover();
    await seededRow.getByRole('button', { name: `Project settings for ${PROJECT_SUBDIR}` }).click();
    const settingsDialog = page.getByRole('dialog', { name: 'Project settings' });
    await settingsDialog.waitFor({ state: 'visible' });
    assert.equal(
      (await settingsDialog.locator('.pcfg-path code').innerText()).trim(),
      paths.projectDir,
      'Project settings must show locked folder path',
    );
    await saveScreenshot(page, 'project-editor-desktop.png');
    await settingsDialog.getByLabel('Project name').fill(PROJECT_RENAMED);
    await settingsDialog.getByRole('group', { name: 'Default access' }).getByRole('button', { name: 'Read only' }).click();
    await settingsDialog.getByRole('button', { name: /Swap CEO & Project Manager/ }).click();
    await settingsDialog.getByLabel(/^Instructions/i).fill('Updated post-create instructions.');
    await settingsDialog.getByRole('button', { name: 'Save settings' }).click();
    await settingsDialog.waitFor({ state: 'hidden' });

    // Full reload must persist updated settings and both separate sidebar projects.
    await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    await sidebar.locator(`.rail-project[data-project-id="${selectedProjectId}"]`).waitFor({ state: 'visible' });
    await sidebar.locator(`.rail-project[data-project-id="${betaProj.id}"]`).waitFor({ state: 'visible' });
    assert.equal(
      (await sidebar.locator(`.rail-project[data-project-id="${selectedProjectId}"] .rail-project-name`).innerText()).trim(),
      PROJECT_RENAMED,
      'Renamed project did not persist in sidebar after reload',
    );

    const reloadedSnap = await getJson(base, token, '/api/studio', deadline);
    const updatedProj = reloadedSnap.projects.find((p) => p.id === selectedProjectId);
    assert.ok(updatedProj, 'Updated project missing after reload');
    assert.equal(updatedProj.name, PROJECT_RENAMED, 'Updated project name did not persist');
    assert.equal(updatedProj.path, paths.projectDir, 'Updated project path changed unexpectedly');
    assert.equal(updatedProj.defaultAccess, 'read', 'Updated project defaultAccess did not persist');
    assert.equal(updatedProj.defaultCeo, 'claude', 'Updated project defaultCeo did not persist');
    assert.equal(updatedProj.instructions, 'Updated post-create instructions.', 'Updated project instructions did not persist');
    const betaAfterReload = reloadedSnap.projects.find((p) => p.id === betaProj.id);
    assert.ok(betaAfterReload, 'Second project missing after reload');
    assert.equal(betaAfterReload.defaultCeo, 'claude', 'Second project defaultCeo changed unexpectedly');
    assert.equal(betaAfterReload.defaultAccess, 'read', 'Second project defaultAccess changed unexpectedly');

    // Capture 1280x720 dark focused home screenshot with Playground and Projects visible in sidebar.
    if (SCREENSHOT_DIR) {
      await page.setViewportSize({ width: 1280, height: 720 });
      const wasDark = await page.evaluate(() => document.documentElement.dataset.theme === 'dark');
      if (!wasDark) {
        await page.getByRole('button', { name: 'Switch to dark mode' }).click();
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      }
      await sidebar.getByRole('region', { name: 'Projects' }).waitFor({ state: 'visible' });
      const playgroundProj = reloadedSnap.projects.find((p) => p.name === 'Playground');
      if (playgroundProj) {
        await sidebar.locator(`.rail-project[data-project-id="${playgroundProj.id}"]`).waitFor({ state: 'visible' });
      }
      await page.getByRole('textbox', { name: 'Message' }).focus();
      await page.waitForFunction(() => {
        const el = document.querySelector('textarea[aria-label="Message"]');
        return Boolean(el && document.activeElement === el);
      });
      await page.evaluate(async () => {
        const start = performance.now();
        while (performance.now() - start < 1000) {
          const running = typeof document.getAnimations === 'function'
            ? document.getAnimations().some((a) => a.playState === 'running')
            : false;
          if (!running) return;
          await new Promise((r) => requestAnimationFrame(r));
        }
      });
      await saveScreenshot(page, 'home-dark-focused-1280x720.png');
      if (!wasDark) {
        await page.getByRole('button', { name: 'Switch to light mode' }).click();
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      }
      await page.setViewportSize({ width: 1280, height: 900 });
    }

    // Return to Activity, select the real device project, and verify New run dialog targets it.
    await sidebar.getByRole('button', { name: 'Activity' }).click();
    await page.getByRole('heading', { name: 'Activity' }).waitFor({ state: 'visible' });
    await page.getByLabel('Project scope').selectOption(selectedProjectId);
    await page.locator('.headline-actions').getByRole('button', { name: 'New run' }).click();
    const runDialog = page.getByRole('dialog', { name: 'New run' });
    await runDialog.waitFor({ state: 'visible' });

    const runSelect = runDialog.locator('#launch-project-select');
    assert.equal(await runSelect.inputValue(), selectedProjectId, 'New run dialog did not target selected project');
    const runPathText = (await runDialog.locator('.path').innerText()).trim();
    assert.equal(runPathText, paths.projectDir, `Expected New run path ${paths.projectDir}, got ${runPathText}`);
    const runChooseBtn = runDialog.getByRole('button', { name: 'Choose folder' });
    assert.equal(await runChooseBtn.isVisible(), true, 'Expected Choose folder button visible in New run dialog');
    await runDialog.getByRole('button', { name: 'Close dialog' }).click();
    await runDialog.waitFor({ state: 'hidden' });

    // Return to fresh home composer and verify inline folder context and accessible browse affordance.
    await page.locator('.back-chat-btn').click();
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });

    const inlineFolderBtn = page.getByRole('button', { name: `Project folder: ${PROJECT_RENAMED}` });
    await inlineFolderBtn.waitFor({ state: 'visible' });
    assert.equal(
      await inlineFolderBtn.getAttribute('title'),
      paths.projectDir,
      `Expected inline composer folder title ${paths.projectDir}`,
    );
    await inlineFolderBtn.click();

    const inlineFolderMenu = page.getByRole('menu', { name: 'Select project folder' });
    await inlineFolderMenu.waitFor({ state: 'visible' });
    const selectedMenuItem = inlineFolderMenu.getByRole('menuitem', { name: new RegExp(PROJECT_RENAMED) });
    assert.ok(
      ((await selectedMenuItem.getAttribute('class')) || '').includes('is-selected'),
      'Expected registered project marked selected in inline composer folder menu',
    );
    assert.ok(
      (await selectedMenuItem.innerText()).includes(paths.projectDir),
      `Expected registered path ${paths.projectDir} in inline composer folder menu`,
    );

    const browseAffordance = inlineFolderMenu.getByRole('menuitem', { name: /Browse folder/ });
    assert.equal(await browseAffordance.isVisible(), true, 'Expected Browse folder affordance visible in inline composer menu');
    assert.equal(await browseAffordance.isEnabled(), true, 'Expected Browse folder affordance enabled');
    await browseAffordance.click();

    const inlineBrowseDialog = page.getByRole('dialog', { name: 'Choose folder' });
    await inlineBrowseDialog.waitFor({ state: 'visible' });
    await page.waitForFunction(
      (expected) => document.querySelector('.dfp-current code')?.textContent?.trim() === expected,
      paths.projectDir,
    );
    await inlineBrowseDialog.getByRole('button', { name: 'Close dialog' }).click();
    await inlineBrowseDialog.waitFor({ state: 'hidden' });

    await page.close();
    await context.close();
    page = undefined;
    context = undefined;

    // Always verify unavailable-manager home state deterministically even if host has a system Codex binary.
    await runNoManagerUiCheck(browser, base, token, port, deadline, blockedExternal);

    // Run isolated UI regression checks with Chromium-intercepted synthetic provider/session responses.
    await runSimulatedUiChecks(browser, base, token, port, deadline, blockedExternal);

    // Run isolated CEO/PM team mode, project isolation, Search, mobile, and dark-home checks.
    await runTeamUiChecks(browser, base, token, port, deadline, blockedExternal);

    assert.equal(blockedExternal.length, 0, `Blocked unexpected external request(s): ${blockedExternal.join(', ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page error(s): ${pageErrors.join(' | ')}`);

    process.stdout.write(
      `PASS device-browser project=${registered.id} path=${paths.projectDir} projectConfig=ok newRunChooseFolder=visible inlineComposerFolder=visible simChecks=ok teamChecks=ok screenshots=${SCREENSHOT_DIR ? 'written' : 'skipped'}\n`,
    );
  } catch (err) {
    const snippet = await readBodySnippet(page);
    const serverTail = srv ? srv.getLogs().trim().slice(-1500) : '';
    process.stderr.write(`FAIL device-browser: ${err instanceof Error ? err.message : String(err)}\n`);
    if (snippet) {
      process.stderr.write(`--- body.innerText snippet ---\n${snippet}\n`);
    }
    if (blockedExternal.length) {
      process.stderr.write(`--- blocked external requests ---\n${blockedExternal.join('\n')}\n`);
    }
    if (pageErrors.length) {
      process.stderr.write(`--- page errors ---\n${pageErrors.join('\n')}\n`);
    }
    if (consoleErrors.length) {
      process.stderr.write(`--- console errors ---\n${consoleErrors.slice(-10).join('\n')}\n`);
    }
    if (serverTail) {
      process.stderr.write(`--- server log tail ---\n${serverTail}\n`);
    }
    process.exitCode = 1;
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await srv?.stop();
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  process.stderr.write(`FAIL device-browser: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
