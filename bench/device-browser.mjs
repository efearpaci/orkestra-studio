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
const TOTAL_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 25_000;
const REQUEST_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 6_000;
const UI_TIMEOUT_MS = 10_000;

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
    await page.getByRole('heading', { name: 'Overview' }).waitFor({ state: 'visible' });

    // Open Choose folder dialog from Overview header.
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

    // Verify New manager session dialog targets the same folder and exposes Choose folder.
    await page.locator('.headline-actions').getByRole('button', { name: 'Start manager' }).click();
    const mgrDialog = page.getByRole('dialog', { name: 'New manager session' });
    await mgrDialog.waitFor({ state: 'visible' });

    const mgrSelect = mgrDialog.locator('#session-project-select');
    assert.equal(await mgrSelect.inputValue(), selectedProjectId, 'New manager dialog did not target selected project');
    const mgrPathText = (await mgrDialog.locator('.path').innerText()).trim();
    assert.equal(mgrPathText, paths.projectDir, `Expected New manager path ${paths.projectDir}, got ${mgrPathText}`);
    const mgrChooseBtn = mgrDialog.getByRole('button', { name: 'Choose folder' });
    assert.equal(await mgrChooseBtn.isVisible(), true, 'Expected Choose folder button visible in New manager dialog');
    await mgrDialog.getByRole('button', { name: 'Close dialog' }).click();
    await mgrDialog.waitFor({ state: 'hidden' });

    assert.equal(blockedExternal.length, 0, `Blocked unexpected external request(s): ${blockedExternal.join(', ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected page error(s): ${pageErrors.join(' | ')}`);

    process.stdout.write(
      `PASS device-browser project=${registered.id} path=${paths.projectDir} newRunChooseFolder=visible newManagerChooseFolder=visible\n`,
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
