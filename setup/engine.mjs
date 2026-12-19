import { spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const POINTER_FILE = 'engine-root.txt';
const MAX_POINTER_BYTES = 8192;
const MAX_PATH_CHARS = 4096;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAN_COMMANDS = new Set(['run', 'submit']);
const JOB_COMMANDS = new Set(['status', 'wait', 'cancel']);
const OPEN_READ_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);
const isWindows = process.platform === 'win32';

function cleanMessage(err) {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 240) || 'Engine CLI failed.';
}

function isStrictAbsolute(p) {
  if (!isAbsolute(p)) return false;
  if (isWindows) return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(p);
  return true;
}

function normalizeForCompare(p) {
  return isWindows ? p.toLowerCase() : p;
}

function isInsideDir(root, target) {
  const base = normalizeForCompare(root);
  const full = normalizeForCompare(target);
  const prefix = base.endsWith(sep) ? base : base + sep;
  return full.startsWith(prefix);
}

function readPointerFile(pointerPath) {
  let st;
  try {
    st = lstatSync(pointerPath);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_POINTER_BYTES) {
    throw new Error('Invalid engine-root.txt pointer file.');
  }
  let fd;
  try {
    fd = openSync(pointerPath, OPEN_READ_NOFOLLOW);
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.size > MAX_POINTER_BYTES) {
      throw new Error('Invalid engine-root.txt pointer file.');
    }
    const buf = Buffer.allocUnsafe(MAX_POINTER_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, total);
      if (n === 0) break;
      total += n;
    }
    if (total > MAX_POINTER_BYTES) {
      throw new Error('engine-root.txt exceeds maximum size.');
    }
    const value = buf.subarray(0, total).toString('utf8').replace(/^\uFEFF/, '').trim();
    if (!value || value.length > MAX_PATH_CHARS || /[\x00-\x1f\x7f]/.test(value)) {
      throw new Error('engine-root.txt does not contain a valid path.');
    }
    if (!isStrictAbsolute(value)) {
      throw new Error('engine-root.txt must contain an absolute path.');
    }
    return value;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function validateAppRoot(candidate) {
  let realRoot;
  try {
    realRoot = realpathSync(candidate);
    if (!statSync(realRoot).isDirectory()) {
      throw new Error('Engine root is not a directory.');
    }
  } catch {
    throw new Error('Orkestra Studio install directory not found.');
  }
  const entry = join(realRoot, 'lib', 'engineProcess.ts');
  let entryStat;
  try {
    entryStat = lstatSync(entry);
  } catch {
    throw new Error('Engine entrypoint missing in Orkestra Studio install.');
  }
  if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
    throw new Error('Engine entrypoint must be a regular file.');
  }
  const realEntry = realpathSync(entry);
  if (!isInsideDir(realRoot, realEntry)) {
    throw new Error('Engine entrypoint escapes Orkestra Studio install.');
  }
  return { appRoot: realRoot, entry: realEntry };
}

function resolveApp() {
  const here = dirname(fileURLToPath(import.meta.url));
  const pointer = readPointerFile(join(here, POINTER_FILE));
  if (pointer !== null) {
    return validateAppRoot(pointer);
  }
  return validateAppRoot(resolve(here, '..'));
}

function resolveTsxImport(appRoot) {
  const req = createRequire(join(appRoot, 'package.json'));
  let resolved;
  try {
    resolved = req.resolve('tsx');
  } catch {
    const direct = join(appRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
    if (existsSync(direct)) {
      return pathToFileURL(realpathSync(direct)).href;
    }
    throw new Error('Cannot resolve tsx relative to Orkestra Studio install.');
  }
  if (resolved.endsWith('.cjs')) {
    const esmCandidate = join(dirname(resolved), 'loader.mjs');
    if (existsSync(esmCandidate)) {
      resolved = esmCandidate;
    }
  }
  return pathToFileURL(realpathSync(resolved)).href;
}

function parseCliArgs(argv) {
  if (argv.length !== 2) {
    throw new Error('Usage: engine.mjs run|submit PLAN.json | status|wait|cancel JOBID');
  }
  const [cmd, rawArg] = argv;
  if (typeof cmd !== 'string' || typeof rawArg !== 'string' || !rawArg || rawArg.includes('\0')) {
    throw new Error('Usage: engine.mjs run|submit PLAN.json | status|wait|cancel JOBID');
  }
  if (PLAN_COMMANDS.has(cmd)) {
    return { cmd, arg: resolve(process.cwd(), rawArg) };
  }
  if (JOB_COMMANDS.has(cmd)) {
    if (!UUID_RE.test(rawArg)) {
      throw new Error('Invalid jobId: expected UUID.');
    }
    return { cmd, arg: rawArg.toLowerCase() };
  }
  throw new Error('Usage: engine.mjs run|submit PLAN.json | status|wait|cancel JOBID');
}

function main() {
  const { cmd, arg } = parseCliArgs(process.argv.slice(2));
  const { appRoot, entry } = resolveApp();
  const tsxImport = resolveTsxImport(appRoot);

  const child = spawn(process.execPath, ['--import', tsxImport, entry, cmd, arg], {
    cwd: appRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
  });

  const forward = (signal) => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill(signal); } catch {}
    }
  };
  const onSigint = () => forward('SIGINT');
  const onSigterm = () => forward('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  const cleanup = () => {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  };

  let settled = false;
  child.once('error', (err) => {
    if (settled) return;
    settled = true;
    cleanup();
    process.stderr.write(`${cleanMessage(err)}\n`);
    process.exit(1);
  });

  child.once('close', (code, signal) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (code !== null) {
      process.exit(code);
    }
    process.exit(signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
  });
}

try {
  main();
} catch (err) {
  process.stderr.write(`${cleanMessage(err)}\n`);
  process.exit(1);
}
