#!/usr/bin/env node
// helium.mjs — Node 24 native (Windows-first) equivalent of setup/helium.
// Runs one Gemini Helium worker headlessly via Google Antigravity CLI (`agy` / `agy.exe`).
//
// Usage:
//   node helium.mjs -C <workdir> [-M plan|edit] [-E medium|high|xhigh] [-n name] [-T seconds] [-f promptfile]
//   (prompt is read from stdin if no -f)
//
// Modes:
//   plan  read-only: worker can read/analyse, cannot change anything
//   edit  (default) worker may read and edit files; other actions (shell commands) are not auto-approved
// Effort: Helium reasoning level, default medium.
//
// Output: the worker's final answer on stdout, plus a footer with model, tokens and the full log path.
// Exit code: 0 ok, 1 worker error, 2 usage error, 3 model mismatch (not Helium), 124 timeout.

import { spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const USAGE = `helium.mjs — run one Gemini Helium worker headlessly (via Google Antigravity CLI \`agy\`) and report its result.

Usage:
  helium.mjs -C <workdir> [-M plan|edit] [-E medium|high|xhigh] [-n name] [-T seconds] [-f promptfile]
  (prompt is read from stdin if no -f)

Modes:
  plan  read-only: worker can read/analyse, cannot change anything
  edit  (default) worker may read and edit files; other actions (shell commands) are not auto-approved
Effort: Helium reasoning level, default medium.

Output: the worker's final answer on stdout, plus a footer with model, tokens and the full log path.
Exit code: 0 ok, 1 worker error, 2 usage error, 3 model mismatch (not Helium), 124 timeout.`;

const EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'sed_file',
  'notebook_edit',
]);

const isWin = process.platform === 'win32';
// Windows pipes are asynchronous: make stdout/stderr blocking so process.exit() never drops the report.
for (const stream of [process.stdout, process.stderr]) stream._handle?.setBlocking?.(true);

function die(msg, code = 2) {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
}

function usage() {
  die(USAGE, 2);
}

function isRunnableFile(filePath) {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, isWin ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveAgy() {
  const override = process.env.HELIUM_AGY;
  if (override && override.trim()) {
    return override.trim();
  }
  const exe = isWin ? 'agy.exe' : 'agy';
  const homeCandidate = path.join(homedir(), '.gemini', 'bin', exe);
  if (isRunnableFile(homeCandidate)) {
    return homeCandidate;
  }
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!trimmed) continue;
    const candidate = path.join(trimmed, exe);
    if (isRunnableFile(candidate)) {
      return candidate;
    }
  }
  return homeCandidate;
}

function parseArgs(argv) {
  const opts = {
    workdir: '',
    mode: 'edit',
    effort: 'medium',
    name: 'worker',
    timeout: 1800,
    promptFile: '',
  };
  const valueFlags = new Set(['C', 'M', 'E', 'n', 'T', 'f']);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '-h' || arg === '--help') usage();
    if (!arg.startsWith('-') || arg.length < 2) usage();

    const flag = arg[1];
    if (flag === 'h') usage();
    if (!valueFlags.has(flag)) usage();

    let val;
    if (arg.length > 2) {
      val = arg.slice(2);
    } else {
      i++;
      if (i >= argv.length) usage();
      val = argv[i];
    }

    switch (flag) {
      case 'C':
        opts.workdir = val;
        break;
      case 'M':
        opts.mode = val;
        break;
      case 'E':
        opts.effort = val;
        break;
      case 'n':
        opts.name = val;
        break;
      case 'T':
        if (!/^\d+$/.test(val) || Number(val) <= 0 || Number(val) > 86400) {
          die('helium: -T must be a positive integer up to 86400 (seconds)', 2);
        }
        opts.timeout = Number(val);
        break;
      case 'f':
        opts.promptFile = val;
        break;
      default:
        usage();
    }
  }
  return opts;
}

function normForCompare(p) {
  const resolved = path.resolve(p);
  return isWin ? resolved.toLowerCase() : resolved;
}

function isForbiddenWorkdir(workdir) {
  const wd = normForCompare(workdir);
  const root = normForCompare(path.parse(workdir).root);
  if (wd === root) return true;

  const home = homedir();
  const forbiddenExact = new Set([normForCompare(home)]);
  try {
    forbiddenExact.add(normForCompare(realpathSync.native(home)));
  } catch {
    // ignore if home cannot be realpath'd
  }

  if (isWin) {
    const homeParent = path.dirname(home);
    if (path.basename(homeParent).toLowerCase() === 'users') {
      forbiddenExact.add(normForCompare(homeParent));
    }
    if (forbiddenExact.has(wd)) return true;

    const winPrefixes = [
      process.env.SystemRoot || 'C:\\Windows',
      process.env.ProgramFiles || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      process.env.ProgramData || 'C:\\ProgramData',
    ];
    for (const prefix of winPrefixes) {
      if (!prefix) continue;
      const np = normForCompare(prefix);
      if (wd === np || wd.startsWith(np + path.sep)) return true;
    }
    return false;
  }

  forbiddenExact.add('/Users');
  if (forbiddenExact.has(wd)) return true;

  const posixPrefixes = ['/System', '/Library', '/usr', '/bin', '/etc', '/private/etc'];
  return posixPrefixes.some((p) => wd === p || wd.startsWith(p + '/'));
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readTail(filePath, maxChars = 2000) {
  try {
    const text = readFileSync(filePath, 'utf8');
    return text.slice(-maxChars).trim();
  } catch {
    return '';
  }
}

function closeSafe(fd) {
  if (fd === null || fd === undefined) return;
  try {
    closeSync(fd);
  } catch {
    // ignore close errors
  }
}

function parseAndReport(logPath, errLogPath, wantModel, name, rc) {
  let initModel = null;
  let result = null;
  const files = new Set();
  const failedTools = [];

  let rawLog = '';
  try {
    rawLog = readFileSync(logPath, 'utf8');
  } catch {
    rawLog = '';
  }
  if (rawLog.startsWith('\uFEFF')) rawLog = rawLog.slice(1);

  for (const rawLine of rawLog.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;

    if (ev.event === 'init') {
      initModel = ev.init?.model ?? null;
    } else if (ev.event === 'step_update') {
      const st = ev.step_update || {};
      if (st.step_type === 'tool' && st.state === 'DONE') {
        const params = st.tool_info?.parameters || {};
        const filePath = params.Path || params.TargetFile;
        if (filePath && EDIT_TOOLS.has(st.tool_name)) {
          files.add(filePath);
        }
      } else if (st.step_type === 'tool' && st.state === 'ERROR') {
        const msg = String(st.tool_info?.error?.message || '').slice(0, 150);
        failedTools.push(`${st.tool_name}: ${msg}`);
      }
    } else if (ev.event === 'result') {
      result = ev.result || {};
    }
  }

  function fail(msg, code = 1) {
    const err = readTail(errLogPath, 2000);
    process.stderr.write(`helium[${name}]: ${msg}${err ? `\n${err}` : ''}\nlog: ${logPath}\n`);
    process.exit(code);
  }

  if (initModel === null) {
    fail(`FAILED (exit ${rc}) — worker did not start`);
  }
  if (initModel !== wantModel) {
    fail(`MODEL MISMATCH — expected ${wantModel}, Antigravity started ${initModel}`, 3);
  }
  if (result === null) {
    fail(`FAILED (exit ${rc}) — no result received`);
  }

  const u = result.usage || {};
  const response = typeof result.response === 'string' ? result.response.trim() : '';
  process.stdout.write(
    `${response || '(worker gave no written report — check the actions below and the files)'}\n`,
  );
  process.stdout.write('\n---\n');
  if (files.size > 0) {
    process.stdout.write(`files edited: ${[...files].sort().join(', ')}\n`);
  }
  for (const d of Array.isArray(result.denied_actions) ? result.denied_actions : []) {
    process.stdout.write(`DENIED: ${d?.display_name || d?.action}\n`);
  }
  for (const f of failedTools) {
    process.stdout.write(`tool error: ${f}\n`);
  }
  const duration =
    typeof result.duration_seconds === 'number' && Number.isFinite(result.duration_seconds)
      ? Math.round(result.duration_seconds)
      : 0;
  const turns = result.num_turns ?? 'None';
  const totalTokens = u.total_tokens ?? 'None';
  process.stdout.write(
    `helium[${name}] model: ${initModel} | status: ${result.status} | turns: ${turns} | tokens: ${totalTokens} | ${duration}s\n`,
  );
  process.stdout.write(`log: ${logPath}\n`);

  if (result.status !== 'SUCCESS' || rc !== 0) {
    const err = String(result.error || '');
    process.stderr.write(
      `helium[${name}]: worker ended with status ${result.status}: ${err || `agy exit ${rc}`}\n`,
    );
    process.exit(err.toLowerCase().includes('timeout') ? 124 : 1);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const agy = resolveAgy();
  if (!isRunnableFile(agy)) {
    die(`helium: Antigravity CLI not found at ${agy}`, 2);
  }

  if (!opts.workdir) {
    die('helium: -C <workdir> is required', 2);
  }

  let workdir;
  try {
    workdir = realpathSync.native(opts.workdir);
    if (!statSync(workdir).isDirectory()) {
      die('helium: workdir not found', 2);
    }
  } catch {
    die('helium: workdir not found', 2);
  }

  if (isForbiddenWorkdir(workdir)) {
    die(`helium: refusing to run a worker in ${workdir} — pass a project directory`, 2);
  }

  let modeFlags;
  if (opts.mode === 'plan') {
    modeFlags = ['--mode', 'plan'];
  } else if (opts.mode === 'edit') {
    modeFlags = ['--mode', 'accept-edits'];
  } else {
    die('helium: -M must be plan or edit', 2);
  }

  if (opts.effort !== 'medium' && opts.effort !== 'high' && opts.effort !== 'xhigh') {
    die('helium: -E must be medium, high or xhigh', 2);
  }
  const model = `gemini-helium-${opts.effort}`;

  let prompt = '';
  if (opts.promptFile) {
    try {
      prompt = readFileSync(opts.promptFile, 'utf8');
    } catch (err) {
      die(`helium: failed to read prompt file: ${err?.message || err}`, 2);
    }
  } else {
    prompt = await readStdin();
  }

  if (!prompt.trim()) {
    die('helium: empty prompt', 2);
  }

  const logDir = path.join(homedir(), '.claude', 'helium', 'runs');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const stamp = formatStamp(new Date());
  const safeName = opts.name.replace(/[^A-Za-z0-9_-]/g, '_');
  const base = `${stamp}-${safeName}-${process.pid}`;
  const logPath = path.join(logDir, `${base}.jsonl`);
  const errLogPath = path.join(logDir, `${base}.stderr`);

  const fullPrompt =
    `You are a Helium worker agent taking orders from a project manager.\n` +
    `Work only inside: ${workdir}. Do exactly the task below — no unrelated changes. Do not spawn your own subagents.\n` +
    `When finished, reply with a concise report: what you did, files changed, anything you could not do or are unsure about.\n\n` +
    `TASK:\n${prompt}`;

  const args = [
    '-p',
    fullPrompt,
    '--model',
    model,
    ...modeFlags,
    '--output-format',
    'stream-json',
    '--print-timeout',
    `${opts.timeout}s`,
  ];

  let logFd = null;
  let errFd = null;
  let timedOut = false;
  let hardTimer = null;
  let killTimer = null;

  try {
    logFd = openSync(logPath, 'w', 0o600);
    errFd = openSync(errLogPath, 'w', 0o600);

    const child = spawn(agy, args, {
      cwd: workdir,
      shell: false,
      stdio: ['ignore', logFd, errFd],
      windowsHide: true,
    });

    closeSafe(logFd);
    logFd = null;
    closeSafe(errFd);
    errFd = null;

    hardTimer = setTimeout(() => {
      timedOut = true;
      if (child.exitCode === null && !child.signalCode) {
        if (isWin) {
          // kill agy.exe and everything it started
          const killer = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
          killer.on('error', () => { try { child.kill(); } catch { /* ignore */ } });
          return;
        }
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        killTimer = setTimeout(() => {
          if (child.exitCode === null && !child.signalCode) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 2000);
      }
    }, (opts.timeout + 30) * 1000);

    const rc = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? 1));
    });

    if (timedOut) {
      die(`helium[${opts.name}]: TIMEOUT after ${opts.timeout}s (log: ${logPath})`, 124);
    }

    parseAndReport(logPath, errLogPath, model, opts.name, rc);
  } catch (err) {
    if (timedOut) {
      die(`helium[${opts.name}]: TIMEOUT after ${opts.timeout}s (log: ${logPath})`, 124);
    }
    const detail = err?.code === 'ENAMETOOLONG'
      ? `command line too long (${err.message})`
      : err?.message || String(err);
    const errTail = readTail(errLogPath, 2000);
    process.stderr.write(
      `helium[${opts.name}]: FAILED — ${detail}${errTail ? `\n${errTail}` : ''}\nlog: ${logPath}\n`,
    );
    process.exit(1);
  } finally {
    if (hardTimer) clearTimeout(hardTimer);
    if (killTimer) clearTimeout(killTimer);
    closeSafe(logFd);
    closeSafe(errFd);
  }
}

await main();
