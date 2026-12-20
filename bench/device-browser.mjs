#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_FILE = join(ROOT, 'server.ts');
const NEXT_BUILD_ID = join(ROOT, '.next', 'BUILD_ID');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PARENT_SUBDIR = 'Work Space';
const PROJECT_SUBDIR = 'Seeded App';
const TOTAL_TIMEOUT_MS = 75_000;
const READY_TIMEOUT_MS = 25_000;
const REQUEST_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 6_000;
const UI_TIMEOUT_MS = 10_000;
const SCREENSHOT_DIR = process.env.STUDIO_SCREENSHOTS?.trim() || '';

const SIM_PROJECTS = [
  { id: 'proj-alpha', name: 'Alpha Docs', path: '/workspace/alpha-docs' },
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

function buildIsolatedEnv(port, paths) {
  const nodeDir = dirname(process.execPath);
  return {
    HOME: paths.fakeHome,
    USERPROFILE: paths.fakeHome,
    ORKESTRA_JOBS: paths.jobsDir,
    STUDIO_DATA: paths.dataDir,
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

function startServer(port, paths) {
  const child = spawn(process.execPath, ['--import', 'tsx', SERVER_FILE], {
    cwd: ROOT,
    env: buildIsolatedEnv(port, paths),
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

async function getJson(base, path, deadline) {
  const timeout = Math.min(REQUEST_TIMEOUT_MS, remainingMs(deadline));
  const res = await fetch(`${base}${path}`, {
    method: 'GET',
    headers: {
      'x-orkestra': '1',
      origin: base,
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

async function waitForServerReady(base, srv, deadline) {
  const localDeadline = Math.min(deadline, Date.now() + READY_TIMEOUT_MS);
  let lastErr;
  while (Date.now() < localDeadline) {
    if (srv.child.exitCode !== null) {
      throw new Error(`Server exited early (code=${srv.child.exitCode}): ${srv.getLogs().slice(-1500)}`);
    }
    try {
      return await getJson(base, '/api/studio', localDeadline);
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
      '.mobile-bar, .chat-head, .composer, .composer-bar, .composer-pill, .composer-send, .composer-plus-btn',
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

function createSyntheticStudioState() {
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
    managers: SIM_MANAGERS,
    runs: [],
    projects: SIM_PROJECTS,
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
        const session = {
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

async function runNoManagerUiCheck(browser, base, port, deadline, blockedExternal) {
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

    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    const homeComposer = page.getByRole('textbox', { name: 'Message' });
    await homeComposer.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[aria-label="Message"]');
      return Boolean(el && document.activeElement === el);
    });
    assert.equal(
      await page.locator('.sidebar').getByRole('button', { name: 'New chat' }).getAttribute('aria-current'),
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

async function runSimulatedUiChecks(browser, base, port, deadline, blockedExternal) {
  const sim = createSyntheticStudioState();
  const simPageErrors = [];
  const simContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: 'light',
    serviceWorkers: 'block',
  });
  let simPage;

  try {
    await simContext.addInitScript(() => {
      try {
        localStorage.setItem('theme', 'light');
      } catch {}
    });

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

    await simPage.goto(base, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });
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

    // Capture optional desktop home screenshot (light mode, project selected, available model).
    await composer.fill('');
    assert.equal(await sendBtn.isDisabled(), true, 'Expected Send disabled when composer text is empty');
    await saveScreenshot(simPage, 'home-light-desktop.png');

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
    await simPage.locator('.sidebar').getByRole('button', { name: 'New chat' }).click();
    await simPage.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    assert.equal(await simPage.getByRole('textbox', { name: 'Message' }).inputValue(), '', 'New chat composer should be empty');
    assert.equal(
      await simPage.locator('.sidebar').getByRole('button', { name: 'New chat' }).getAttribute('aria-current'),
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
    srv = startServer(port, paths);
    const init = await waitForServerReady(base, srv, deadline);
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

    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: Math.min(20_000, remainingMs(deadline)) });

    // Start by asserting fresh home, composer focus, and disabled send with missing prerequisites.
    await page.getByRole('heading', { name: 'What would you like to work on?' }).waitFor({ state: 'visible' });
    const homeComposer = page.getByRole('textbox', { name: 'Message' });
    await homeComposer.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea[aria-label="Message"]');
      return Boolean(el && document.activeElement === el);
    });
    assert.equal(
      await page.locator('.sidebar').getByRole('button', { name: 'New chat' }).getAttribute('aria-current'),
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

    // Explicit trust checkbox must be required before confirming.
    const confirmRegion = folderDialog.getByRole('region', { name: 'Confirm selected folder' });
    await confirmRegion.waitFor({ state: 'visible' });
    const stagedPathText = (await confirmRegion.locator('.dfp-path-pill').innerText()).trim();
    assert.equal(stagedPathText, paths.projectDir, `Expected staged path ${paths.projectDir}, got ${stagedPathText}`);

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

    const afterSnap = await getJson(base, '/api/studio', deadline);
    const registered = afterSnap.projects.find((p) => p.id === selectedProjectId);
    assert.ok(registered, `Expected project ${selectedProjectId} in Studio snapshot`);
    assert.equal(registered.name, PROJECT_SUBDIR, 'Registered project name mismatch');
    assert.equal(registered.path, paths.projectDir, 'Registered project path mismatch');

    // Verify New run dialog targets the same folder and exposes Choose folder.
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

    const inlineFolderBtn = page.getByRole('button', { name: `Project folder: ${PROJECT_SUBDIR}` });
    await inlineFolderBtn.waitFor({ state: 'visible' });
    assert.equal(
      await inlineFolderBtn.getAttribute('title'),
      paths.projectDir,
      `Expected inline composer folder title ${paths.projectDir}`,
    );
    await inlineFolderBtn.click();

    const inlineFolderMenu = page.getByRole('menu', { name: 'Select project folder' });
    await inlineFolderMenu.waitFor({ state: 'visible' });
    const selectedMenuItem = inlineFolderMenu.getByRole('menuitem', { name: new RegExp(PROJECT_SUBDIR) });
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
    await runNoManagerUiCheck(browser, base, port, deadline, blockedExternal);

    // Run isolated UI regression checks with Chromium-intercepted synthetic provider/session responses.
    await runSimulatedUiChecks(browser, base, port, deadline, blockedExternal);

    assert.equal(blockedExternal.length, 0, `Blocked unexpected external request(s): ${blockedExternal.join(', ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page error(s): ${pageErrors.join(' | ')}`);

    process.stdout.write(
      `PASS device-browser project=${registered.id} path=${paths.projectDir} newRunChooseFolder=visible inlineComposerFolder=visible simChecks=ok screenshots=${SCREENSHOT_DIR ? 'written' : 'skipped'}\n`,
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
