import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants, existsSync, realpathSync } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  rename,
  rm,
  stat,
  type FileHandle,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parsePlan, runPlan, type EnginePlan, type Receipt } from './engineCore';
import type { Effort, Mode, Run, Status, Usage } from './types';

const execFileAsync = promisify(execFile);
const isWindows = process.platform === 'win32';

const OPEN_READ_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);
const OPEN_WRITE_EXCL_NOFOLLOW =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0);

const UUID_ANY_CASE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_HASH_RE = /^[a-zA-Z0-9:_-]{1,128}$/;
const VALID_RECEIPT_STATUSES = new Set<Receipt['status']>([
  'success',
  'failed',
  'cancelled',
  'interrupted',
]);
const VALID_RUN_STATUSES = new Set<Status>([
  'queued',
  'running',
  'success',
  'failed',
  'cancelled',
  'interrupted',
]);
const VALID_EFFORTS = new Set<Effort>(['low', 'medium', 'high', 'xhigh']);
const VALID_MODES = new Set<Mode>(['plan', 'edit']);

const MAX_PATH_CHARS = 4096;
const MAX_PLAN_BYTES = 1024 * 1024;
const MAX_META_BYTES = 64 * 1024;
const MAX_PROGRESS_BYTES = 512 * 1024;
const MAX_RECEIPT_BYTES = 512 * 1024;
const MAX_REDACT_INPUT = 100_000;
const MAX_RUN_EVENTS = 60;
const MAX_RUN_REPORT_CHARS = 8000;
const MAX_RUN_DIFF_CHARS = 64_000;
const MAX_RUN_FILES = 200;
const MAX_EVENT_LINES = 200;
const MAX_EVENT_TEXT_CHARS = 240;
const MAX_EVENTS_BYTES = 128 * 1024;
const MAX_HARD_WAIT_MS = 24 * 60 * 60 * 1000;
const FINALIZING_GRACE_MS = 5000;
const STALE_GUARD_MS = 10_000;
const STALE_CORRUPT_LOCK_MS = 5000;
const PID_CHECK_TIMEOUT_MS = 1000;

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 2000;
export const DEFAULT_LEASE_TIMEOUT_MS = 30_000;
export const DEFAULT_CANCEL_POLL_MS = 250;
export const DEFAULT_WAIT_POLL_MS = 250;
export const DEFAULT_WAIT_GRACE_MS = 60_000;
export const DEFAULT_MAX_WAIT_MS = 30 * 60 * 1000;
export const DEFAULT_STARTUP_GRACE_MS = 10_000;
export const DEFAULT_SPAWN_TIMEOUT_MS = 5000;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----|$)/g,
    '[REDACTED]',
  ],
  [
    /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,})\b/g,
    '[REDACTED]',
  ],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]'],
  [/(\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]{1,64}:)[^/\s@]{1,128}(@)/gi, '$1[REDACTED]$2'],
  [
    /(\b(?:api[_-]?key|access[_-]?key|client[_-]?secret|secret|token|password|passwd|authorization)\b["']?\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
    '$1[REDACTED]',
  ],
];

type WorkerLease = {
  jobId: string;
  pid: number;
  state: 'starting' | 'running' | 'done';
  startedAt: number;
  heartbeatAt: number;
  leaseMs: number;
};

type WorkspaceLock = {
  jobId: string;
  workspace: string;
  ownerPid: number;
  createdAt: number;
  heartbeatAt: number;
};

type EventEntry = {
  at: number;
  type: 'status' | 'event';
  status: Status;
  tokens: number;
  event: string;
};

export type ActiveStatusResponse = {
  jobId: string;
  status: 'queued' | 'running';
  tokens: number;
  started: number;
  lastActivity: number;
  event?: string;
  cancelRequested?: boolean;
};

export type CancelResponse = {
  jobId: string;
  status: Status;
  cancelRequested: boolean;
  alreadyFinal?: boolean;
};

export type WaitResult =
  | { receipt: Receipt; exitCode: 0 | 1 }
  | { timedOut: true; jobId: string; status: 'queued' | 'running'; summary: string; exitCode: 124 };

export type EngineProcessOptions = {
  jobsRoot?: string;
  appRoot?: string;
  spawnImpl?: typeof spawn;
  killWorkerImpl?: (child: ChildProcess, pid: number) => Promise<void> | void;
  parsePlanImpl?: (raw: unknown) => EnginePlan;
  runPlanImpl?: (
    plan: EnginePlan,
    dir: string,
    onRun: (r: Run) => void,
    signal: AbortSignal,
  ) => Promise<Receipt>;
  isPidAliveImpl?: (pid: number) => Promise<boolean>;
  heartbeatIntervalMs?: number;
  leaseTimeoutMs?: number;
  cancelPollMs?: number;
  waitPollMs?: number;
  waitGraceMs?: number;
  defaultMaxWaitMs?: number;
  maxWaitMs?: number;
  startupGraceMs?: number;
  spawnTimeoutMs?: number;
  now?: () => number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, Math.max(0, ms));
  });
}

function isStrictAbsolute(p: string): boolean {
  if (!isAbsolute(p)) return false;
  if (isWindows) return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(p);
  return true;
}

function isValidWorkerPid(pid: unknown): pid is number {
  const minPid = isWindows ? 5 : 2;
  return typeof pid === 'number' && Number.isInteger(pid) && pid >= minPid && pid <= 0x7fffffff;
}

function normalizeCount(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : fallback;
}

function zeroUsage(): Usage {
  return { input: 0, output: 0, thinking: 0, cached: 0, total: 0 };
}

function normalizeUsage(raw: unknown): Usage {
  if (!isRecord(raw)) return zeroUsage();
  const input = normalizeCount(raw.input);
  const output = normalizeCount(raw.output);
  const thinking = normalizeCount(raw.thinking);
  const cached = normalizeCount(raw.cached);
  const total =
    typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0
      ? Math.trunc(raw.total)
      : input + output;
  return { input, output, thinking, cached, total };
}

export function redactSecrets(raw: string): string {
  let out = raw.length > MAX_REDACT_INPUT ? raw.slice(0, MAX_REDACT_INPUT) : raw;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizeSingleLine(raw: string, maxChars: number): string {
  return redactSecrets(raw)
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

function sanitizeBlock(raw: string, maxChars: number): string {
  return redactSecrets(raw)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .slice(0, maxChars);
}

function sanitizeFileList(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= maxItems) break;
    if (typeof item !== 'string') continue;
    const clean = sanitizeSingleLine(item, 260);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function safeProjectLabel(raw: string): string | undefined {
  const cleaned = sanitizeSingleLine(raw, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..' || /[/\\]/.test(cleaned)) {
    return undefined;
  }
  if (/^[a-zA-Z]:$/.test(cleaned)) return undefined;
  return cleaned;
}

export function normalizeJobId(raw: unknown): string {
  if (typeof raw !== 'string' || !UUID_ANY_CASE_RE.test(raw)) {
    throw new Error('Invalid jobId: expected UUID.');
  }
  return raw.toLowerCase();
}

export function normalizePlanAndJobId(
  raw: unknown,
  parsePlanImpl: (value: unknown) => EnginePlan = parsePlan,
): EnginePlan {
  if (!isRecord(raw)) {
    throw new Error('Invalid plan: expected JSON object.');
  }
  let input: unknown = raw;
  if (
    Object.prototype.hasOwnProperty.call(raw, 'jobId') &&
    typeof raw.jobId === 'string' &&
    UUID_ANY_CASE_RE.test(raw.jobId)
  ) {
    input = { ...raw, jobId: raw.jobId.toLowerCase() };
  }
  const parsed = parsePlanImpl(input);
  if (!isRecord(parsed)) {
    throw new Error('Invalid plan returned by parser.');
  }
  const jobId = parsed.jobId !== undefined ? normalizeJobId(parsed.jobId) : randomUUID();
  return { ...parsed, jobId };
}

async function retryOnWinBusy<T>(fn: () => Promise<T>): Promise<T> {
  const attempts = isWindows ? 5 : 1;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = errCode(err);
      if (isWindows && i < attempts - 1 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await delay(15 * (i + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function readFileNoFollow(filePath: string, maxBytes: number): Promise<string> {
  const maxBytesBig = BigInt(maxBytes);
  const lst = await lstat(filePath, { bigint: true });
  if (lst.isSymbolicLink() || !lst.isFile() || lst.size > maxBytesBig) {
    throw new Error('File is invalid or exceeds size limit.');
  }
  const fh = await open(filePath, OPEN_READ_NOFOLLOW);
  try {
    const fst = await fh.stat({ bigint: true });
    if (
      !fst.isFile() ||
      fst.dev !== lst.dev ||
      fst.ino !== lst.ino ||
      fst.size > maxBytesBig
    ) {
      throw new Error('File is invalid or exceeds size limit.');
    }
    const buf = Buffer.allocUnsafe(Math.min(maxBytes + 1, Math.max(1, Number(fst.size) + 1)));
    let total = 0;
    while (total < buf.length) {
      const { bytesRead } = await fh.read(buf, total, buf.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes) {
      throw new Error('File exceeds size limit.');
    }
    return buf.subarray(0, total).toString('utf8');
  } finally {
    await fh.close().catch(() => {});
  }
}

async function readJsonNoFollow(filePath: string, maxBytes: number): Promise<unknown | undefined> {
  let raw: string;
  try {
    raw = await readFileNoFollow(filePath, maxBytes);
  } catch (err) {
    if (errCode(err) === 'ENOENT') return undefined;
    throw err;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

async function writeTempSynced(dir: string, prefix: string, content: string): Promise<string> {
  const tmp = join(dir, `.${prefix}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fh: FileHandle | undefined;
  try {
    fh = await open(tmp, OPEN_WRITE_EXCL_NOFOLLOW, 0o600);
    await fh.writeFile(content, 'utf8');
    await fh.sync();
    await fh.close();
    fh = undefined;
    return tmp;
  } catch (err) {
    if (fh) await fh.close().catch(() => {});
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function writeAtomicText(target: string, content: string): Promise<void> {
  const tmp = await writeTempSynced(dirname(target), basename(target), content);
  try {
    await retryOnWinBusy(() => rename(tmp, target));
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function writeAtomicJson(target: string, value: unknown): Promise<void> {
  await writeAtomicText(target, JSON.stringify(value) + '\n');
}

async function writeExclusiveJson(target: string, value: unknown): Promise<boolean> {
  const content = JSON.stringify(value) + '\n';
  const tmp = await writeTempSynced(dirname(target), basename(target), content);
  try {
    await link(tmp, target);
    return true;
  } catch (err) {
    const code = errCode(err);
    if (code === 'EEXIST') return false;
    if (code === 'EPERM' || code === 'EXDEV' || code === 'ENOSYS') {
      let fh: FileHandle | undefined;
      try {
        fh = await open(target, OPEN_WRITE_EXCL_NOFOLLOW, 0o600);
        await fh.writeFile(content, 'utf8');
        await fh.sync();
        await fh.close();
        fh = undefined;
        return true;
      } catch (fallbackErr) {
        if (fh) await fh.close().catch(() => {});
        if (errCode(fallbackErr) === 'EEXIST') return false;
        throw fallbackErr;
      }
    }
    throw err;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

async function fileExistsNoFollow(filePath: string): Promise<boolean> {
  try {
    const st = await lstat(filePath);
    return st.isFile() && !st.isSymbolicLink();
  } catch (err) {
    if (errCode(err) === 'ENOENT') return false;
    return false;
  }
}

function getAppRoot(override?: string): string {
  const base = override ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
  return realpathSync(base);
}

function getSelfFile(appRoot: string): string {
  const here = realpathSync(fileURLToPath(import.meta.url));
  if (existsSync(here)) return here;
  return realpathSync(join(appRoot, 'lib', 'engineProcess.ts'));
}

function resolveTsxImport(appRoot: string): string {
  const req = createRequire(join(appRoot, 'package.json'));
  let resolved: string;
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

export async function resolveJobsRoot(override?: string, create = false): Promise<string | null> {
  const rawEnv = override !== undefined ? override : process.env.ORKESTRA_JOBS;
  let target: string;
  if (rawEnv !== undefined && rawEnv !== '') {
    if (
      rawEnv.length > MAX_PATH_CHARS ||
      /[\x00-\x1f\x7f]/.test(rawEnv) ||
      !rawEnv.trim() ||
      !isStrictAbsolute(rawEnv)
    ) {
      throw new Error('Invalid ORKESTRA_JOBS: expected absolute path.');
    }
    target = resolve(rawEnv);
    if (dirname(target) === target) {
      throw new Error('Invalid ORKESTRA_JOBS: filesystem root is not allowed.');
    }
  } else {
    target = join(homedir(), '.orkestra', 'jobs');
  }

  if (create) {
    await mkdir(target, { recursive: true, mode: 0o700 });
  }

  let st;
  try {
    st = await lstat(target);
  } catch (err) {
    if (errCode(err) === 'ENOENT' && !create) return null;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('Jobs root must be a regular directory.');
  }
  return realpathSync(target);
}

async function resolveExistingJobDir(canonicalRoot: string, jobId: string): Promise<string> {
  const dir = join(canonicalRoot, jobId);
  if (dirname(dir) !== canonicalRoot || basename(dir) !== jobId) {
    throw new Error('Invalid job directory.');
  }
  let st;
  try {
    st = await lstat(dir);
  } catch (err) {
    if (errCode(err) === 'ENOENT') throw new Error('Job not found.');
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('Invalid job directory.');
  }
  const realDir = realpathSync(dir);
  if (realDir !== dir) {
    throw new Error('Invalid job directory.');
  }
  return realDir;
}

async function ensureLocksDir(canonicalRoot: string): Promise<string> {
  const locksDir = join(canonicalRoot, '.locks');
  await mkdir(locksDir, { recursive: true, mode: 0o700 });
  const st = await lstat(locksDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('Invalid engine locks directory.');
  }
  const realLocks = realpathSync(locksDir);
  if (realLocks !== locksDir) {
    throw new Error('Invalid engine locks directory.');
  }
  return realLocks;
}

function workspaceLockPath(canonicalRoot: string, canonicalWorkspace: string): string {
  const key = isWindows ? canonicalWorkspace.toLowerCase() : canonicalWorkspace;
  const hash = createHash('sha256').update(key, 'utf8').digest('hex');
  return join(canonicalRoot, '.locks', `${hash}.lock`);
}

async function resolveCanonicalWorkspace(raw: string): Promise<string> {
  if (
    typeof raw !== 'string' ||
    !raw ||
    raw.length > MAX_PATH_CHARS ||
    /[\x00-\x1f\x7f]/.test(raw) ||
    !isStrictAbsolute(raw)
  ) {
    throw new Error('Invalid workspaceRoot: expected absolute directory path.');
  }
  let real: string;
  try {
    real = realpathSync(raw);
    const st = await stat(real);
    if (!st.isDirectory()) {
      throw new Error('workspaceRoot is not a directory.');
    }
  } catch {
    throw new Error('Workspace directory not found.');
  }
  return real;
}

async function defaultIsPidAlive(pid: number): Promise<boolean> {
  if (!isValidWorkerPid(pid)) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
  } catch {
    // Reject EPERM as well as ESRCH to avoid false live states from privileged PID reuse.
    return false;
  }
  if (isWindows) return true;
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'stat=', '-p', String(pid)], {
      timeout: PID_CHECK_TIMEOUT_MS,
      maxBuffer: 4096,
      windowsHide: true,
    });
    const procStat = stdout.trim().toUpperCase();
    if (!procStat || procStat.includes('Z') || procStat.includes('X')) return false;
    return true;
  } catch {
    return true;
  }
}

function parseWorkerLease(raw: unknown): WorkerLease | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.jobId !== 'string' || !UUID_ANY_CASE_RE.test(raw.jobId)) return null;
  if (!isValidWorkerPid(raw.pid)) return null;
  if (raw.state !== 'starting' && raw.state !== 'running' && raw.state !== 'done') return null;
  if (typeof raw.startedAt !== 'number' || !Number.isFinite(raw.startedAt) || raw.startedAt < 0) {
    return null;
  }
  if (
    typeof raw.heartbeatAt !== 'number' ||
    !Number.isFinite(raw.heartbeatAt) ||
    raw.heartbeatAt < 0
  ) {
    return null;
  }
  const leaseMs =
    typeof raw.leaseMs === 'number' && Number.isFinite(raw.leaseMs) && raw.leaseMs > 0
      ? raw.leaseMs
      : DEFAULT_LEASE_TIMEOUT_MS;
  return {
    jobId: raw.jobId.toLowerCase(),
    pid: raw.pid,
    state: raw.state,
    startedAt: Math.trunc(raw.startedAt),
    heartbeatAt: Math.trunc(raw.heartbeatAt),
    leaseMs: Math.trunc(leaseMs),
  };
}

function parseWorkspaceLock(raw: unknown): WorkspaceLock | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.jobId !== 'string' || !UUID_ANY_CASE_RE.test(raw.jobId)) return null;
  if (typeof raw.workspace !== 'string' || !isStrictAbsolute(raw.workspace)) return null;
  if (!isValidWorkerPid(raw.ownerPid)) return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt) || raw.createdAt < 0) {
    return null;
  }
  if (
    typeof raw.heartbeatAt !== 'number' ||
    !Number.isFinite(raw.heartbeatAt) ||
    raw.heartbeatAt < 0
  ) {
    return null;
  }
  return {
    jobId: raw.jobId.toLowerCase(),
    workspace: raw.workspace,
    ownerPid: raw.ownerPid,
    createdAt: Math.trunc(raw.createdAt),
    heartbeatAt: Math.trunc(raw.heartbeatAt),
  };
}

async function isWorkerLeaseAlive(
  worker: WorkerLease,
  isPidAlive: (pid: number) => Promise<boolean>,
  nowMs: number,
): Promise<boolean> {
  const maxAge = worker.state === 'done' ? Math.min(worker.leaseMs, FINALIZING_GRACE_MS) : worker.leaseMs;
  if (nowMs - worker.heartbeatAt > maxAge) return false;
  return isPidAlive(worker.pid);
}

async function isLockHolderAlive(
  lock: WorkspaceLock,
  canonicalRoot: string,
  isPidAlive: (pid: number) => Promise<boolean>,
  leaseTimeoutMs: number,
  nowMs: number,
): Promise<boolean> {
  const holderDir = join(canonicalRoot, lock.jobId);
  if (dirname(holderDir) === canonicalRoot && basename(holderDir) === lock.jobId) {
    if (await fileExistsNoFollow(join(holderDir, 'receipt.json'))) {
      return false;
    }
    const rawWorker = await readJsonNoFollow(join(holderDir, 'worker.json'), MAX_META_BYTES).catch(
      () => undefined,
    );
    const worker = parseWorkerLease(rawWorker);
    if (worker && worker.jobId === lock.jobId) {
      if (await isWorkerLeaseAlive(worker, isPidAlive, nowMs)) {
        return true;
      }
      if (worker.state === 'running' || worker.state === 'done') {
        return false;
      }
    }
  }
  if (nowMs - lock.heartbeatAt > leaseTimeoutMs) return false;
  return isPidAlive(lock.ownerPid);
}

async function isFileStaleByAge(
  filePath: string,
  maxAgeMs: number,
  nowMs: number,
): Promise<boolean> {
  try {
    const st = await lstat(filePath);
    return nowMs - st.mtimeMs > maxAgeMs;
  } catch (err) {
    return errCode(err) === 'ENOENT';
  }
}

async function isGuardStale(
  guardPath: string,
  opts: {
    isPidAlive: (pid: number) => Promise<boolean>;
    now: () => number;
  },
): Promise<boolean> {
  const rawGuard = await readJsonNoFollow(guardPath, MAX_META_BYTES).catch(() => undefined);
  if (rawGuard === undefined) return false;
  const nowMs = opts.now();
  if (
    !isRecord(rawGuard) ||
    typeof rawGuard.at !== 'number' ||
    !Number.isFinite(rawGuard.at) ||
    rawGuard.at < 0 ||
    !isValidWorkerPid(rawGuard.pid)
  ) {
    return isFileStaleByAge(guardPath, STALE_GUARD_MS, nowMs);
  }
  return nowMs - rawGuard.at > STALE_GUARD_MS && !(await opts.isPidAlive(rawGuard.pid));
}

async function defaultKillDetachedWorker(child: ChildProcess, pid: number): Promise<void> {
  if (!isValidWorkerPid(pid)) return;
  if (isWindows) {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        timeout: DEFAULT_SPAWN_TIMEOUT_MS,
        windowsHide: true,
      });
      return;
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // Best effort cleanup.
      }
      return;
    }
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Best effort cleanup.
    }
  }
}

async function acquireWorkspaceLock(
  canonicalRoot: string,
  canonicalWorkspace: string,
  jobId: string,
  opts: {
    isPidAlive: (pid: number) => Promise<boolean>;
    leaseTimeoutMs: number;
    now: () => number;
  },
): Promise<string> {
  await ensureLocksDir(canonicalRoot);
  const lockPath = workspaceLockPath(canonicalRoot, canonicalWorkspace);
  const nowMs = opts.now();
  const candidate: WorkspaceLock = {
    jobId,
    workspace: canonicalWorkspace,
    ownerPid: process.pid,
    createdAt: nowMs,
    heartbeatAt: nowMs,
  };

  if (await writeExclusiveJson(lockPath, candidate)) {
    return lockPath;
  }

  const busyError = new Error('Another engine job is active for this workspace.');
  const checkStale = async (): Promise<boolean> => {
    const raw = await readJsonNoFollow(lockPath, MAX_META_BYTES).catch(() => undefined);
    if (raw === undefined) return true;
    const parsed = parseWorkspaceLock(raw);
    if (!parsed) {
      return isFileStaleByAge(lockPath, STALE_CORRUPT_LOCK_MS, opts.now());
    }
    const alive = await isLockHolderAlive(
      parsed,
      canonicalRoot,
      opts.isPidAlive,
      opts.leaseTimeoutMs,
      opts.now(),
    );
    return !alive;
  };

  if (!(await checkStale())) {
    throw busyError;
  }

  const reclaimPath = `${lockPath}.reclaim`;
  let reclaimed = await writeExclusiveJson(reclaimPath, { pid: process.pid, at: opts.now() });
  if (!reclaimed) {
    if (!(await isGuardStale(reclaimPath, opts))) {
      throw busyError;
    }
    await rm(reclaimPath, { force: true }).catch(() => {});
    reclaimed = await writeExclusiveJson(reclaimPath, { pid: process.pid, at: opts.now() });
    if (!reclaimed) {
      throw busyError;
    }
  }

  try {
    if (!(await checkStale())) {
      throw busyError;
    }
    await rm(lockPath, { force: true }).catch(() => {});
    const acquired = await writeExclusiveJson(lockPath, {
      ...candidate,
      createdAt: opts.now(),
      heartbeatAt: opts.now(),
    });
    if (!acquired) {
      throw busyError;
    }
    return lockPath;
  } finally {
    await rm(reclaimPath, { force: true }).catch(() => {});
  }
}

async function updateWorkspaceLock(
  lockPath: string,
  jobId: string,
  expectedOwnerPid: number | null,
  nextOwnerPid: number,
  nowMs: number,
): Promise<boolean> {
  const reclaimPath = `${lockPath}.reclaim`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const acquired = await writeExclusiveJson(reclaimPath, { pid: process.pid, at: Date.now() }).catch(
      () => false,
    );
    if (!acquired) {
      await delay(15);
      continue;
    }
    try {
      const raw = await readJsonNoFollow(lockPath, MAX_META_BYTES).catch(() => undefined);
      const current = parseWorkspaceLock(raw);
      if (!current || current.jobId !== jobId) return false;
      if (expectedOwnerPid !== null && current.ownerPid !== expectedOwnerPid) return false;
      await writeAtomicJson(lockPath, {
        ...current,
        ownerPid: nextOwnerPid,
        heartbeatAt: nowMs,
      });
      return true;
    } finally {
      await rm(reclaimPath, { force: true }).catch(() => {});
    }
  }
  return false;
}

async function releaseWorkspaceLock(lockPath: string, jobId: string): Promise<void> {
  const reclaimPath = `${lockPath}.reclaim`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const acquired = await writeExclusiveJson(reclaimPath, { pid: process.pid, at: Date.now() }).catch(
      () => false,
    );
    if (!acquired) {
      await delay(20);
      continue;
    }
    try {
      const raw = await readJsonNoFollow(lockPath, MAX_META_BYTES).catch(() => undefined);
      const current = parseWorkspaceLock(raw);
      if (current && current.jobId === jobId) {
        await rm(lockPath, { force: true }).catch(() => {});
      }
      return;
    } finally {
      await rm(reclaimPath, { force: true }).catch(() => {});
    }
  }
}

function sanitizeReceipt(
  raw: unknown,
  expectedJobId: string,
  summaryCap = 1000,
  assignmentSummaryCap = 500,
  maxFilesPerAssignment = MAX_RUN_FILES,
): Receipt | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.jobId !== 'string' || !UUID_ANY_CASE_RE.test(raw.jobId)) return null;
  if (raw.jobId.toLowerCase() !== expectedJobId) return null;
  if (typeof raw.status !== 'string' || !VALID_RECEIPT_STATUSES.has(raw.status as Receipt['status'])) {
    return null;
  }
  const status = raw.status as Receipt['status'];
  const tokens = normalizeCount(raw.tokens);
  const retriesUsed = normalizeCount(raw.retriesUsed);
  const summary =
    typeof raw.summary === 'string' ? sanitizeSingleLine(raw.summary, summaryCap) : '';
  const started = normalizeCount(raw.started);
  const ended = normalizeCount(raw.ended, started);

  const assignments: Receipt['assignments'] = [];
  if (Array.isArray(raw.assignments)) {
    for (const item of raw.assignments) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === 'string' ? sanitizeSingleLine(item.id, 128) : '';
      if (
        typeof item.status !== 'string' ||
        !VALID_RECEIPT_STATUSES.has(item.status as Receipt['status'])
      ) {
        return null;
      }
      const aStatus = item.status as Receipt['status'];
      const aTokens = normalizeCount(item.tokens);
      const aSummary =
        typeof item.summary === 'string'
          ? sanitizeSingleLine(item.summary, assignmentSummaryCap)
          : '';
      const files = sanitizeFileList(item.files, maxFilesPerAssignment);
      const hash =
        typeof item.hash === 'string' && SAFE_HASH_RE.test(item.hash) ? item.hash : undefined;
      assignments.push({
        id,
        status: aStatus,
        tokens: aTokens,
        summary: aSummary,
        files,
        ...(hash ? { hash } : {}),
      });
    }
  }

  return {
    jobId: expectedJobId,
    status,
    tokens,
    retriesUsed,
    summary,
    assignments,
    started,
    ended,
  };
}

export function toStdoutReceipt(receipt: Receipt): Receipt {
  return (
    sanitizeReceipt(receipt, receipt.jobId.toLowerCase(), 320, 160, 20) ?? {
      jobId: receipt.jobId,
      status: receipt.status,
      tokens: normalizeCount(receipt.tokens),
      retriesUsed: normalizeCount(receipt.retriesUsed),
      summary: sanitizeSingleLine(receipt.summary || '', 320),
      assignments: [],
      started: normalizeCount(receipt.started),
      ended: normalizeCount(receipt.ended),
    }
  );
}

function makeInitialRun(plan: EnginePlan, jobId: string, nowMs: number): Run {
  const first = plan.assignments[0];
  const projectLabel = safeProjectLabel(basename(plan.workspaceRoot));
  const rawName = first?.name ?? 'Engine job';
  return {
    id: jobId,
    name: sanitizeSingleLine(rawName, 80) || 'Engine job',
    project: 'external',
    model: 'helium',
    effort: first && VALID_EFFORTS.has(first.effort) ? first.effort : 'medium',
    mode: first && VALID_MODES.has(first.mode) ? first.mode : 'plan',
    status: 'queued',
    start: nowMs,
    end: null,
    usage: zeroUsage(),
    events: ['Job queued'],
    report: '',
    files: [],
    diff: '',
    source: 'external',
    lastActivity: nowMs,
    ...(projectLabel ? { projectLabel } : {}),
    ...(plan.assignments.some((a) => a.verify === true) ? { verify: true } : {}),
  };
}

function sanitizeRun(raw: Run, fallback: Run, jobId: string): { run: Run; opusViolation: boolean } {
  const opusViolation = raw.model === 'opus';
  const status: Status = VALID_RUN_STATUSES.has(raw.status) ? raw.status : fallback.status;
  const effort: Effort = VALID_EFFORTS.has(raw.effort) ? raw.effort : fallback.effort;
  const mode: Mode = VALID_MODES.has(raw.mode) ? raw.mode : fallback.mode;
  const events = Array.isArray(raw.events)
    ? raw.events
        .slice(-MAX_RUN_EVENTS)
        .filter((e): e is string => typeof e === 'string')
        .map((e) => sanitizeSingleLine(e, MAX_EVENT_TEXT_CHARS))
        .filter(Boolean)
    : [...fallback.events];
  const files = sanitizeFileList(raw.files, MAX_RUN_FILES);
  const projectLabel =
    typeof raw.projectLabel === 'string'
      ? safeProjectLabel(raw.projectLabel)
      : fallback.projectLabel;
  const warn = typeof raw.warn === 'string' ? sanitizeSingleLine(raw.warn, 650) : undefined;
  const validation = isRecord(raw.validation)
    ? {
        state:
          typeof raw.validation.state === 'string'
            ? sanitizeSingleLine(raw.validation.state, 32)
            : 'unknown',
        summary:
          typeof raw.validation.summary === 'string'
            ? sanitizeSingleLine(raw.validation.summary, 900)
            : '',
        attempts: normalizeCount(raw.validation.attempts),
        ...(typeof raw.validation.hash === 'string' && SAFE_HASH_RE.test(raw.validation.hash)
          ? { hash: raw.validation.hash }
          : {}),
      }
    : undefined;
  const run: Run = {
    id: jobId,
    name:
      typeof raw.name === 'string'
        ? sanitizeSingleLine(raw.name, 80) || fallback.name
        : fallback.name,
    project:
      typeof raw.project === 'string'
        ? sanitizeSingleLine(raw.project, 80) || fallback.project
        : fallback.project,
    model: 'helium',
    effort,
    mode,
    status,
    start: normalizeCount(raw.start, fallback.start),
    end: typeof raw.end === 'number' && Number.isFinite(raw.end) && raw.end >= 0 ? Math.trunc(raw.end) : null,
    usage: normalizeUsage(raw.usage),
    events,
    report: typeof raw.report === 'string' ? sanitizeBlock(raw.report, MAX_RUN_REPORT_CHARS) : '',
    files,
    diff: typeof raw.diff === 'string' ? sanitizeBlock(raw.diff, MAX_RUN_DIFF_CHARS) : '',
    source: raw.source === 'studio' ? 'studio' : 'external',
    ...(typeof raw.parent === 'string' && UUID_ANY_CASE_RE.test(raw.parent)
      ? { parent: raw.parent.toLowerCase() }
      : {}),
    ...(warn ? { warn } : {}),
    lastActivity:
      typeof raw.lastActivity === 'number' && Number.isFinite(raw.lastActivity) && raw.lastActivity >= 0
        ? Math.trunc(raw.lastActivity)
        : fallback.lastActivity,
    ...(projectLabel ? { projectLabel } : {}),
    ...(validation ? { validation } : {}),
    ...(typeof raw.verify === 'boolean' ? { verify: raw.verify } : {}),
  };
  return { run, opusViolation };
}

function diffNewEvents(prev: readonly string[], next: readonly string[]): string[] {
  if (!next.length) return [];
  if (!prev.length) return [...next];
  const maxOverlap = Math.min(prev.length, next.length);
  for (let len = maxOverlap; len > 0; len--) {
    let match = true;
    for (let i = 0; i < len; i++) {
      if (prev[prev.length - len + i] !== next[i]) {
        match = false;
        break;
      }
    }
    if (match) return next.slice(len);
  }
  return [...next];
}

class BoundedEventStream {
  private entries: EventEntry[] = [];
  private lastRawEvents: string[] = [];
  private lastStatus: Status | null = null;

  pushNote(
    status: Status,
    tokens: number,
    text: string,
    at: number,
    type: 'status' | 'event' = 'event',
  ): boolean {
    const event = sanitizeSingleLine(text, MAX_EVENT_TEXT_CHARS);
    if (!event) return false;
    this.entries.push({
      at: normalizeCount(at),
      type,
      status,
      tokens: normalizeCount(tokens),
      event,
    });
    if (type === 'status') {
      this.lastStatus = status;
    }
    this.trim();
    return true;
  }

  pushRun(run: Run, at: number): boolean {
    let changed = false;
    const tokens = normalizeCount(run.usage.total);
    if (run.status !== this.lastStatus) {
      changed =
        this.pushNote(run.status, tokens, `status ${run.status}`, at, 'status') || changed;
    }
    const nextEvents = run.events.slice(-MAX_RUN_EVENTS);
    const added = diffNewEvents(this.lastRawEvents, nextEvents);
    for (const ev of added) {
      changed = this.pushNote(run.status, tokens, ev, at, 'event') || changed;
    }
    this.lastRawEvents = nextEvents;
    return changed;
  }

  private trim(): void {
    if (this.entries.length > MAX_EVENT_LINES) {
      this.entries.splice(0, this.entries.length - MAX_EVENT_LINES);
    }
    while (this.entries.length > 1) {
      const size = Buffer.byteLength(this.serialize(), 'utf8');
      if (size <= MAX_EVENTS_BYTES) break;
      this.entries.shift();
    }
  }

  serialize(): string {
    return this.entries.map((entry) => JSON.stringify(entry)).join('\n') + (this.entries.length ? '\n' : '');
  }
}

async function readLastEvent(eventsPath: string): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await readFileNoFollow(eventsPath, MAX_EVENTS_BYTES + 4096);
  } catch {
    return undefined;
  }
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (isRecord(parsed) && typeof parsed.event === 'string') {
        const clean = sanitizeSingleLine(parsed.event, 120);
        if (clean) return clean;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function buildFinalRun(base: Run, receipt: Receipt): Run {
  const mergedFiles = sanitizeFileList(
    [...base.files, ...receipt.assignments.flatMap((a) => a.files)],
    MAX_RUN_FILES,
  );
  const usage: Usage = {
    ...base.usage,
    total: Math.max(base.usage.total, normalizeCount(receipt.tokens)),
  };
  const summary = sanitizeSingleLine(receipt.summary, 650);
  const events = [...base.events];
  const finalLabel = `status ${receipt.status}`;
  if (events[events.length - 1] !== finalLabel) {
    events.push(finalLabel);
  }
  return {
    ...base,
    id: receipt.jobId,
    model: 'helium',
    status: receipt.status,
    start: base.start || receipt.started,
    end: receipt.ended,
    lastActivity: receipt.ended,
    usage,
    events: events.slice(-MAX_RUN_EVENTS),
    report: base.report || summary,
    files: mergedFiles,
    ...(receipt.status !== 'success' && summary ? { warn: base.warn || summary } : {}),
  };
}

function parseProgressRun(raw: unknown, jobId: string, nowMs: number): Run | null {
  if (!isRecord(raw)) return null;
  const fallback: Run = {
    id: jobId,
    name: 'Engine job',
    project: 'external',
    model: 'helium',
    effort: 'medium',
    mode: 'plan',
    status: 'queued',
    start: nowMs,
    end: null,
    usage: zeroUsage(),
    events: [],
    report: '',
    files: [],
    diff: '',
    source: 'external',
    lastActivity: nowMs,
  };
  return sanitizeRun(raw as unknown as Run, fallback, jobId).run;
}

async function releaseLockForJobDir(canonicalRoot: string, jobDir: string, jobId: string): Promise<void> {
  const rawPlan = await readJsonNoFollow(join(jobDir, 'plan.json'), MAX_PLAN_BYTES).catch(
    () => undefined,
  );
  if (!isRecord(rawPlan) || typeof rawPlan.workspaceRoot !== 'string') return;
  if (!isStrictAbsolute(rawPlan.workspaceRoot)) return;
  const lockPath = workspaceLockPath(canonicalRoot, rawPlan.workspaceRoot);
  await releaseWorkspaceLock(lockPath, jobId);
}

async function tryFinalizeDeadJob(
  canonicalRoot: string,
  jobDir: string,
  jobId: string,
  opts: {
    isPidAlive: (pid: number) => Promise<boolean>;
    startupGraceMs: number;
    now: () => number;
  },
): Promise<Receipt | null> {
  const receiptPath = join(jobDir, 'receipt.json');
  const existingBefore = await readJsonNoFollow(receiptPath, MAX_RECEIPT_BYTES).catch(
    () => undefined,
  );
  if (existingBefore !== undefined) {
    const parsed = sanitizeReceipt(existingBefore, jobId);
    if (!parsed) throw new Error('Job receipt is unreadable.');
    return parsed;
  }

  const guardPath = join(jobDir, '.finalize');
  let guarded = await writeExclusiveJson(guardPath, { pid: process.pid, at: opts.now() });
  if (!guarded) {
    if (!(await isGuardStale(guardPath, opts))) return null;
    await rm(guardPath, { force: true }).catch(() => {});
    guarded = await writeExclusiveJson(guardPath, { pid: process.pid, at: opts.now() });
    if (!guarded) return null;
  }

  try {
    const existing = await readJsonNoFollow(receiptPath, MAX_RECEIPT_BYTES).catch(() => undefined);
    if (existing !== undefined) {
      const parsed = sanitizeReceipt(existing, jobId);
      if (!parsed) throw new Error('Job receipt is unreadable.');
      return parsed;
    }

    const nowMs = opts.now();
    const rawWorker = await readJsonNoFollow(join(jobDir, 'worker.json'), MAX_META_BYTES).catch(
      () => undefined,
    );
    const worker = parseWorkerLease(rawWorker);
    const rawProgress = await readJsonNoFollow(
      join(jobDir, 'progress.json'),
      MAX_PROGRESS_BYTES,
    ).catch(() => undefined);
    const progress = parseProgressRun(rawProgress, jobId, nowMs);
    const cancelExists = await fileExistsNoFollow(join(jobDir, 'cancel'));

    if (worker) {
      if (await isWorkerLeaseAlive(worker, opts.isPidAlive, nowMs)) {
        return null;
      }
    } else {
      let startedAt = progress?.start ?? 0;
      if (!startedAt) {
        try {
          startedAt = Math.trunc((await lstat(join(jobDir, 'plan.json'))).mtimeMs);
        } catch {
          startedAt = nowMs;
        }
      }
      if (nowMs - startedAt <= opts.startupGraceMs) {
        return null;
      }
    }

    const status: Receipt['status'] = !worker && cancelExists ? 'cancelled' : 'interrupted';
    const summary =
      !worker && cancelExists
        ? 'Cancelled before worker started.'
        : cancelExists
          ? 'Worker stopped after cancel request before recording receipt.'
          : 'Worker stopped unexpectedly before recording receipt.';
    const started = progress?.start || worker?.startedAt || nowMs;
    const receipt: Receipt = {
      jobId,
      status,
      tokens: normalizeCount(progress?.usage.total),
      retriesUsed: 0,
      summary,
      assignments: [],
      started,
      ended: nowMs,
    };

    const baseRun: Run = progress ?? {
      id: jobId,
      name: 'Engine job',
      project: 'external',
      model: 'helium',
      effort: 'medium',
      mode: 'plan',
      status: 'queued',
      start: started,
      end: null,
      usage: zeroUsage(),
      events: [],
      report: '',
      files: [],
      diff: '',
      source: 'external',
      lastActivity: started,
    };
    const finalRun = buildFinalRun(baseRun, receipt);
    await writeAtomicJson(join(jobDir, 'progress.json'), finalRun);

    const stream = new BoundedEventStream();
    stream.pushNote(status, receipt.tokens, summary, nowMs, 'status');
    await writeAtomicText(join(jobDir, 'events.ndjson'), stream.serialize());

    if (worker) {
      await writeAtomicJson(join(jobDir, 'worker.json'), {
        ...worker,
        state: 'done',
        heartbeatAt: nowMs,
      });
    }

    const wrote = await writeExclusiveJson(receiptPath, receipt);
    await releaseLockForJobDir(canonicalRoot, jobDir, jobId);
    if (!wrote) {
      const winner = await readJsonNoFollow(receiptPath, MAX_RECEIPT_BYTES).catch(() => undefined);
      const parsed = sanitizeReceipt(winner, jobId);
      if (parsed) return parsed;
    }
    return receipt;
  } finally {
    await rm(guardPath, { force: true }).catch(() => {});
  }
}

async function waitForSpawn(child: ChildProcess, timeoutMs: number): Promise<void> {
  await new Promise<void>((res, rej) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rej(new Error('Timed out waiting for worker process to spawn.'));
    }, timeoutMs);
    timer.unref?.();

    const onSpawn = () => {
      if (settled) return;
      settled = true;
      cleanup();
      res();
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rej(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off('spawn', onSpawn);
      child.off('error', onError);
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

export async function submitJob(
  planPath: string,
  opts: EngineProcessOptions = {},
): Promise<{ jobId: string }> {
  if (typeof planPath !== 'string' || !planPath || planPath.includes('\0')) {
    throw new Error('Invalid plan path.');
  }
  const now = opts.now ?? Date.now;
  const isPidAlive = opts.isPidAliveImpl ?? defaultIsPidAlive;
  const leaseTimeoutMs = opts.leaseTimeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
  const spawnTimeoutMs = opts.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS;
  const spawnImpl = opts.spawnImpl ?? spawn;
  const killWorker = opts.killWorkerImpl ?? defaultKillDetachedWorker;

  const absPlanPath = resolve(planPath);
  const rawPlanText = await readFileNoFollow(absPlanPath, MAX_PLAN_BYTES);
  let rawPlan: unknown;
  try {
    rawPlan = JSON.parse(rawPlanText) as unknown;
  } catch {
    throw new Error('Plan file is not valid JSON.');
  }

  const parsedPlan = normalizePlanAndJobId(rawPlan, opts.parsePlanImpl ?? parsePlan);
  const jobId = normalizeJobId(parsedPlan.jobId);
  const canonicalWorkspace = await resolveCanonicalWorkspace(parsedPlan.workspaceRoot);
  const normalizedPlan: EnginePlan = {
    ...parsedPlan,
    jobId,
    workspaceRoot: canonicalWorkspace,
  };

  const canonicalRoot = await resolveJobsRoot(opts.jobsRoot, true);
  if (!canonicalRoot) {
    throw new Error('Failed to resolve jobs root.');
  }

  const jobDir = join(canonicalRoot, jobId);
  if (dirname(jobDir) !== canonicalRoot || basename(jobDir) !== jobId) {
    throw new Error('Invalid job directory.');
  }
  try {
    await lstat(jobDir);
    throw new Error('Job already exists.');
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err;
  }

  const lockPath = await acquireWorkspaceLock(canonicalRoot, canonicalWorkspace, jobId, {
    isPidAlive,
    leaseTimeoutMs,
    now,
  });

  let createdDir = false;
  let spawnedChild: ChildProcess | undefined;
  try {
    await mkdir(jobDir, { mode: 0o700 });
    createdDir = true;
    const startedAt = now();
    const initialRun = makeInitialRun(normalizedPlan, jobId, startedAt);
    const stream = new BoundedEventStream();
    stream.pushRun(initialRun, startedAt);

    await writeAtomicJson(join(jobDir, 'plan.json'), normalizedPlan);
    await writeAtomicJson(join(jobDir, 'progress.json'), initialRun);
    await writeAtomicText(join(jobDir, 'events.ndjson'), stream.serialize());

    const appRoot = getAppRoot(opts.appRoot);
    const selfFile = getSelfFile(appRoot);
    const tsxImport = resolveTsxImport(appRoot);
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (opts.jobsRoot !== undefined || process.env.ORKESTRA_JOBS !== undefined) {
      childEnv.ORKESTRA_JOBS = canonicalRoot;
    }

    const child = spawnImpl(
      process.execPath,
      ['--import', tsxImport, selfFile, '__worker', jobId],
      {
        cwd: appRoot,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv,
      },
    );
    spawnedChild = child;

    await waitForSpawn(child, spawnTimeoutMs);
    const childPid = child.pid;
    if (!isValidWorkerPid(childPid)) {
      throw new Error('Worker process did not return a valid PID.');
    }

    const launchTime = now();
    const startingLease: WorkerLease = {
      jobId,
      pid: childPid,
      state: 'starting',
      startedAt,
      heartbeatAt: launchTime,
      leaseMs: leaseTimeoutMs,
    };
    const wroteStarting = await writeExclusiveJson(join(jobDir, 'worker.json'), startingLease);
    if (wroteStarting && !(await fileExistsNoFollow(join(jobDir, 'receipt.json')))) {
      await updateWorkspaceLock(lockPath, jobId, process.pid, childPid, launchTime);
      if (await fileExistsNoFollow(join(jobDir, 'receipt.json'))) {
        await releaseWorkspaceLock(lockPath, jobId);
      }
    }

    child.unref?.();
    return { jobId };
  } catch (err) {
    if (spawnedChild && isValidWorkerPid(spawnedChild.pid)) {
      await Promise.resolve(killWorker(spawnedChild, spawnedChild.pid)).catch(() => {});
    }
    if (createdDir && !(await fileExistsNoFollow(join(jobDir, 'receipt.json')))) {
      const failedAt = now();
      const summary = sanitizeSingleLine(
        err instanceof Error ? err.message : String(err),
        320,
      ) || 'Failed to start worker.';
      const receipt: Receipt = {
        jobId,
        status: 'failed',
        tokens: 0,
        retriesUsed: 0,
        summary,
        assignments: [],
        started: failedAt,
        ended: failedAt,
      };
      const baseRun = makeInitialRun(normalizedPlan, jobId, failedAt);
      const finalRun = buildFinalRun(baseRun, receipt);
      await writeAtomicJson(join(jobDir, 'progress.json'), finalRun).catch(() => {});
      const stream = new BoundedEventStream();
      stream.pushNote('failed', 0, summary, failedAt, 'status');
      await writeAtomicText(join(jobDir, 'events.ndjson'), stream.serialize()).catch(() => {});
      await writeExclusiveJson(join(jobDir, 'receipt.json'), receipt).catch(() => {});
    }
    await releaseWorkspaceLock(lockPath, jobId).catch(() => {});
    throw err;
  }
}

export async function executeWorker(
  jobIdInput: string,
  opts: EngineProcessOptions = {},
): Promise<Receipt | null> {
  const jobId = normalizeJobId(jobIdInput);
  const now = opts.now ?? Date.now;
  const leaseTimeoutMs = opts.leaseTimeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const cancelPollMs = opts.cancelPollMs ?? DEFAULT_CANCEL_POLL_MS;
  const parsePlanImpl = opts.parsePlanImpl ?? parsePlan;
  const runPlanImpl = opts.runPlanImpl ?? runPlan;

  const canonicalRoot = await resolveJobsRoot(opts.jobsRoot, false);
  if (!canonicalRoot) throw new Error('Jobs root not found.');
  const jobDir = await resolveExistingJobDir(canonicalRoot, jobId);

  const receiptPath = join(jobDir, 'receipt.json');
  const progressPath = join(jobDir, 'progress.json');
  const eventsPath = join(jobDir, 'events.ndjson');
  const workerPath = join(jobDir, 'worker.json');
  const cancelPath = join(jobDir, 'cancel');

  // Strict no-replay checks.
  if (await fileExistsNoFollow(receiptPath)) return null;
  const existingWorker = parseWorkerLease(
    await readJsonNoFollow(workerPath, MAX_META_BYTES).catch(() => undefined),
  );
  if (
    existingWorker &&
    !(existingWorker.state === 'starting' && existingWorker.pid === process.pid)
  ) {
    return null;
  }
  const existingProgress = parseProgressRun(
    await readJsonNoFollow(progressPath, MAX_PROGRESS_BYTES).catch(() => undefined),
    jobId,
    now(),
  );
  if (existingProgress && existingProgress.status !== 'queued') {
    return null;
  }

  const rawPlanText = await readFileNoFollow(join(jobDir, 'plan.json'), MAX_PLAN_BYTES);
  let rawPlan: unknown;
  try {
    rawPlan = JSON.parse(rawPlanText) as unknown;
  } catch {
    throw new Error('Job plan is unreadable.');
  }
  const parsedPlan = normalizePlanAndJobId(rawPlan, parsePlanImpl);
  if (parsedPlan.jobId !== jobId) {
    throw new Error('Job plan does not match jobId.');
  }

  const startedAt = existingProgress?.start || existingWorker?.startedAt || now();
  const lockPath = workspaceLockPath(canonicalRoot, parsedPlan.workspaceRoot);

  const runningLease: WorkerLease = {
    jobId,
    pid: process.pid,
    state: 'running',
    startedAt,
    heartbeatAt: now(),
    leaseMs: leaseTimeoutMs,
  };
  await writeAtomicJson(workerPath, runningLease);
  await updateWorkspaceLock(lockPath, jobId, null, process.pid, now()).catch(() => {});

  const fallbackRun = existingProgress ?? makeInitialRun(parsedPlan, jobId, startedAt);
  let latestRun: Run = { ...fallbackRun, status: 'running', lastActivity: now() };
  const stream = new BoundedEventStream();
  stream.pushRun(fallbackRun, startedAt);
  stream.pushRun(latestRun, now());
  let writeChain: Promise<void> = Promise.resolve();
  let finished = false;
  let sawOpusViolation = false;

  const publishFinal = async (finalRun: Run, rawReceipt: Receipt): Promise<Receipt> => {
    const cleanReceipt =
      sanitizeReceipt(rawReceipt, jobId) ?? {
        jobId,
        status: rawReceipt.status,
        tokens: normalizeCount(rawReceipt.tokens),
        retriesUsed: normalizeCount(rawReceipt.retriesUsed),
        summary: sanitizeSingleLine(rawReceipt.summary || '', 1000),
        assignments: [],
        started: normalizeCount(rawReceipt.started, startedAt),
        ended: normalizeCount(rawReceipt.ended, now()),
      };

    const existingReceipt = await readJsonNoFollow(receiptPath, MAX_RECEIPT_BYTES).catch(
      () => undefined,
    );
    if (existingReceipt !== undefined) {
      const parsed = sanitizeReceipt(existingReceipt, jobId);
      if (parsed) return parsed;
    }

    await writeAtomicJson(progressPath, finalRun);
    if (cleanReceipt.summary || !stream.serialize().includes(`"event":"status ${cleanReceipt.status}"`)) {
      stream.pushNote(
        cleanReceipt.status,
        cleanReceipt.tokens,
        cleanReceipt.summary || `status ${cleanReceipt.status}`,
        cleanReceipt.ended,
        'status',
      );
    }
    await writeAtomicText(eventsPath, stream.serialize());
    await writeAtomicJson(workerPath, {
      ...runningLease,
      state: 'done',
      heartbeatAt: cleanReceipt.ended,
    });

    const wrote = await writeExclusiveJson(receiptPath, cleanReceipt);
    if (!wrote) {
      const winner = await readJsonNoFollow(receiptPath, MAX_RECEIPT_BYTES).catch(() => undefined);
      const parsed = sanitizeReceipt(winner, jobId);
      if (parsed) return parsed;
    }
    return cleanReceipt;
  };

  if (await fileExistsNoFollow(cancelPath)) {
    const endedAt = now();
    const cancelledReceipt: Receipt = {
      jobId,
      status: 'cancelled',
      tokens: 0,
      retriesUsed: 0,
      summary: 'Cancelled before start.',
      assignments: [],
      started: startedAt,
      ended: endedAt,
    };
    try {
      return await publishFinal(buildFinalRun(fallbackRun, cancelledReceipt), cancelledReceipt);
    } finally {
      await releaseWorkspaceLock(lockPath, jobId).catch(() => {});
    }
  }

  const abortController = new AbortController();
  let cancelRequested = false;
  let signalRequested = false;
  let beating = false;
  let heartbeatInFlight: Promise<void> = Promise.resolve();

  const onSignal = () => {
    signalRequested = true;
    abortController.abort();
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);

  const heartbeatTimer = setInterval(() => {
    if (finished || beating) return;
    beating = true;
    const beatAt = now();
    heartbeatInFlight = Promise.all([
      writeAtomicJson(workerPath, { ...runningLease, heartbeatAt: beatAt }),
      updateWorkspaceLock(lockPath, jobId, process.pid, process.pid, beatAt),
    ])
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        beating = false;
      });
  }, heartbeatIntervalMs);

  const cancelTimer = setInterval(() => {
    if (finished || cancelRequested) return;
    void fileExistsNoFollow(cancelPath).then((exists) => {
      if (exists && !finished && !cancelRequested) {
        cancelRequested = true;
        abortController.abort();
      }
    });
  }, cancelPollMs);

  const onRun = (r: Run): void => {
    if (finished) return;
    const { run, opusViolation } = sanitizeRun(r, latestRun, jobId);
    if (opusViolation) {
      sawOpusViolation = true;
      abortController.abort();
      return;
    }
    latestRun = run;
    stream.pushRun(run, now());
    const snapshot = run;
    const eventsSnapshot = stream.serialize();
    writeChain = writeChain
      .then(async () => {
        if (finished) return;
        await writeAtomicJson(progressPath, snapshot);
        await writeAtomicText(eventsPath, eventsSnapshot);
      })
      .catch(() => {});
  };

  let receipt: Receipt;
  try {
    await writeAtomicJson(progressPath, latestRun);
    await writeAtomicText(eventsPath, stream.serialize());

    const rawReceipt = await runPlanImpl(parsedPlan, jobDir, onRun, abortController.signal);
    const endedAt = now();
    const checked = sanitizeReceipt(rawReceipt, jobId);
    if (!checked) {
      throw new Error('Engine returned an invalid receipt.');
    }
    if (sawOpusViolation) {
      receipt = {
        jobId,
        status: 'failed',
        tokens: Math.max(checked.tokens, normalizeCount(latestRun.usage.total)),
        retriesUsed: checked.retriesUsed,
        summary: 'Opus is not permitted via engine.',
        assignments: checked.assignments,
        started: checked.started || startedAt,
        ended: endedAt,
      };
    } else if (cancelRequested && checked.status !== 'success' && checked.status !== 'cancelled') {
      receipt = {
        ...checked,
        status: 'cancelled',
        summary: checked.summary || 'Cancelled by request.',
        ended: checked.ended || endedAt,
      };
    } else {
      receipt = {
        ...checked,
        started: checked.started || startedAt,
        ended: checked.ended || endedAt,
      };
    }
  } catch (err) {
    const endedAt = now();
    const status: Receipt['status'] = sawOpusViolation
      ? 'failed'
      : cancelRequested
        ? 'cancelled'
        : signalRequested
          ? 'interrupted'
          : 'failed';
    const summary = sawOpusViolation
      ? 'Opus is not permitted via engine.'
      : cancelRequested
        ? 'Cancelled by request.'
        : signalRequested
          ? 'Worker interrupted by signal.'
          : sanitizeSingleLine(err instanceof Error ? err.message : String(err), 320) ||
            'Engine execution failed.';
    receipt = {
      jobId,
      status,
      tokens: normalizeCount(latestRun.usage.total),
      retriesUsed: 0,
      summary,
      assignments: [],
      started: startedAt,
      ended: endedAt,
    };
  } finally {
    finished = true;
    clearInterval(heartbeatTimer);
    clearInterval(cancelTimer);
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    await heartbeatInFlight;
    await writeChain;
  }

  try {
    const finalRun = buildFinalRun(latestRun, receipt);
    return await publishFinal(finalRun, receipt);
  } finally {
    await releaseWorkspaceLock(lockPath, jobId).catch(() => {});
  }
}

export async function getJobStatus(
  jobIdInput: string,
  opts: EngineProcessOptions = {},
): Promise<Receipt | ActiveStatusResponse> {
  const jobId = normalizeJobId(jobIdInput);
  const now = opts.now ?? Date.now;
  const isPidAlive = opts.isPidAliveImpl ?? defaultIsPidAlive;
  const startupGraceMs = opts.startupGraceMs ?? DEFAULT_STARTUP_GRACE_MS;

  const canonicalRoot = await resolveJobsRoot(opts.jobsRoot, false);
  if (!canonicalRoot) throw new Error('Job not found.');
  const jobDir = await resolveExistingJobDir(canonicalRoot, jobId);

  const rawReceipt = await readJsonNoFollow(join(jobDir, 'receipt.json'), MAX_RECEIPT_BYTES).catch(
    () => undefined,
  );
  if (rawReceipt !== undefined) {
    const parsed = sanitizeReceipt(rawReceipt, jobId);
    if (!parsed) throw new Error('Job receipt is unreadable.');
    return parsed;
  }

  const finalized = await tryFinalizeDeadJob(canonicalRoot, jobDir, jobId, {
    isPidAlive,
    startupGraceMs,
    now,
  });
  if (finalized) return finalized;

  const nowMs = now();
  const progress = parseProgressRun(
    await readJsonNoFollow(join(jobDir, 'progress.json'), MAX_PROGRESS_BYTES).catch(
      () => undefined,
    ),
    jobId,
    nowMs,
  );
  const cancelExists = await fileExistsNoFollow(join(jobDir, 'cancel'));
  const lastEvent =
    (await readLastEvent(join(jobDir, 'events.ndjson'))) ??
    (progress?.events.length
      ? sanitizeSingleLine(progress.events[progress.events.length - 1], 120)
      : undefined);

  const status: 'queued' | 'running' = progress?.status === 'running' ? 'running' : 'queued';
  return {
    jobId,
    status,
    tokens: normalizeCount(progress?.usage.total),
    started: normalizeCount(progress?.start, nowMs),
    lastActivity: normalizeCount(progress?.lastActivity ?? progress?.start, nowMs),
    ...(lastEvent ? { event: lastEvent } : {}),
    ...(cancelExists ? { cancelRequested: true } : {}),
  };
}

export async function cancelJob(
  jobIdInput: string,
  opts: EngineProcessOptions = {},
): Promise<CancelResponse> {
  const jobId = normalizeJobId(jobIdInput);
  const now = opts.now ?? Date.now;

  const canonicalRoot = await resolveJobsRoot(opts.jobsRoot, false);
  if (!canonicalRoot) throw new Error('Job not found.');
  const jobDir = await resolveExistingJobDir(canonicalRoot, jobId);

  const rawReceipt = await readJsonNoFollow(join(jobDir, 'receipt.json'), MAX_RECEIPT_BYTES).catch(
    () => undefined,
  );
  if (rawReceipt !== undefined) {
    const parsed = sanitizeReceipt(rawReceipt, jobId);
    if (!parsed) throw new Error('Job receipt is unreadable.');
    return {
      jobId,
      status: parsed.status,
      cancelRequested: false,
      alreadyFinal: true,
    };
  }

  await writeExclusiveJson(join(jobDir, 'cancel'), { requestedAt: now() });
  const current = await getJobStatus(jobId, opts);
  return {
    jobId,
    status: current.status,
    cancelRequested: true,
  };
}

export async function waitForJob(
  jobIdInput: string,
  opts: EngineProcessOptions = {},
): Promise<WaitResult> {
  const jobId = normalizeJobId(jobIdInput);
  const now = opts.now ?? Date.now;
  const pollMs = opts.waitPollMs ?? DEFAULT_WAIT_POLL_MS;

  const canonicalRoot = await resolveJobsRoot(opts.jobsRoot, false);
  if (!canonicalRoot) throw new Error('Job not found.');
  const jobDir = await resolveExistingJobDir(canonicalRoot, jobId);

  let maxWaitMs: number;
  if (opts.maxWaitMs !== undefined && Number.isFinite(opts.maxWaitMs) && opts.maxWaitMs > 0) {
    maxWaitMs = Math.min(MAX_HARD_WAIT_MS, opts.maxWaitMs);
  } else {
    const rawPlan = await readJsonNoFollow(join(jobDir, 'plan.json'), MAX_PLAN_BYTES).catch(
      () => undefined,
    );
    const wallMs =
      isRecord(rawPlan) &&
      typeof rawPlan.wallMs === 'number' &&
      Number.isFinite(rawPlan.wallMs) &&
      rawPlan.wallMs > 0
        ? rawPlan.wallMs
        : undefined;
    const graceMs = opts.waitGraceMs ?? DEFAULT_WAIT_GRACE_MS;
    maxWaitMs =
      wallMs !== undefined
        ? Math.min(MAX_HARD_WAIT_MS, wallMs + graceMs)
        : Math.min(MAX_HARD_WAIT_MS, opts.defaultMaxWaitMs ?? DEFAULT_MAX_WAIT_MS);
  }

  const deadline = now() + maxWaitMs;
  while (true) {
    const current = await getJobStatus(jobId, opts);
    if ('ended' in current) {
      return {
        receipt: current,
        exitCode: current.status === 'success' ? 0 : 1,
      };
    }
    const remaining = deadline - now();
    if (remaining <= 0) {
      return {
        timedOut: true,
        jobId,
        status: current.status,
        summary: 'Wait deadline exceeded; job may still be running.',
        exitCode: 124,
      };
    }
    await delay(Math.min(pollMs, remaining));
  }
}

async function handleWorkerCrash(jobIdInput: string): Promise<void> {
  try {
    const jobId = normalizeJobId(jobIdInput);
    const canonicalRoot = await resolveJobsRoot(undefined, false);
    if (!canonicalRoot) return;
    const jobDir = await resolveExistingJobDir(canonicalRoot, jobId);
    await tryFinalizeDeadJob(canonicalRoot, jobDir, jobId, {
      isPidAlive: async () => false,
      startupGraceMs: 0,
      now: Date.now,
    });
  } catch {
    // Best effort only.
  }
}

async function runCli(argv: string[]): Promise<number> {
  const [cmd, arg] = argv;
  if (argv.length !== 2 || !cmd || !arg || arg.includes('\0')) {
    throw new Error('Usage: engine.mjs run|submit PLAN.json | status|wait|cancel JOBID');
  }

  switch (cmd) {
    case 'submit': {
      const { jobId } = await submitJob(arg);
      process.stdout.write(JSON.stringify({ jobId }) + '\n');
      return 0;
    }
    case 'run': {
      const { jobId } = await submitJob(arg);
      const res = await waitForJob(jobId);
      if ('timedOut' in res) {
        process.stderr.write(
          JSON.stringify({ jobId: res.jobId, status: res.status, summary: res.summary }) + '\n',
        );
        return res.exitCode;
      }
      process.stdout.write(JSON.stringify(toStdoutReceipt(res.receipt)) + '\n');
      return res.exitCode;
    }
    case 'status': {
      const res = await getJobStatus(arg);
      const payload = 'ended' in res ? toStdoutReceipt(res) : res;
      process.stdout.write(JSON.stringify(payload) + '\n');
      return 0;
    }
    case 'wait': {
      const res = await waitForJob(arg);
      if ('timedOut' in res) {
        process.stderr.write(
          JSON.stringify({ jobId: res.jobId, status: res.status, summary: res.summary }) + '\n',
        );
        return res.exitCode;
      }
      process.stdout.write(JSON.stringify(toStdoutReceipt(res.receipt)) + '\n');
      return res.exitCode;
    }
    case 'cancel': {
      const res = await cancelJob(arg);
      process.stdout.write(JSON.stringify(res) + '\n');
      return 0;
    }
    case '__worker': {
      const jobId = normalizeJobId(arg);
      let crashing = false;
      const onFatal = () => {
        if (crashing) return;
        crashing = true;
        void handleWorkerCrash(jobId).finally(() => process.exit(1));
      };
      process.once('uncaughtException', onFatal);
      process.once('unhandledRejection', onFatal);
      try {
        await executeWorker(jobId);
        return 0;
      } finally {
        process.off('uncaughtException', onFatal);
        process.off('unhandledRejection', onFatal);
      }
    }
    default:
      throw new Error('Usage: engine.mjs run|submit PLAN.json | status|wait|cancel JOBID');
  }
}

const isMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
})();

if (isMain) {
  void runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const message =
        sanitizeSingleLine(err instanceof Error ? err.message : String(err), 240) ||
        'Engine command failed.';
      process.stderr.write(message + '\n');
      process.exitCode = 1;
    });
}
