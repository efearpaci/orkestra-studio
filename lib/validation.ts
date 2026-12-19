import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, extname, posix } from 'node:path';
import { compare, type Frame } from './changes';

export type ValidationState = 'passed' | 'partial' | 'skipped' | 'failed' | 'escalated';

export type ValidationResult = {
  state: ValidationState;
  summary: string;
  attempts: number;
  hash?: string;
};

export type ValidationFailure = {
  rel: string;
  check: string;
  message: string;
  line?: number;
  ambiguous: boolean;
};

export type ValidationPass = ValidationResult & {
  failures: ValidationFailure[];
  ambiguous: boolean;
  canAutoRepair: boolean;
  checked: number;
  skipped: number;
  unsupported: number;
  deleted: number;
};

export type NodeCheckOutcome = {
  ok: boolean;
  exitCode: number | null;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  error?: string;
};

export type NodeCheckFn = (
  content: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<NodeCheckOutcome>;

export type ValidationOptions = {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  perFileTimeoutMs?: number;
  totalTimeoutMs?: number;
  signal?: AbortSignal;
  nodeCheck?: NodeCheckFn;
};

type ModuleType = 'module' | 'commonjs' | 'default' | 'unknown';

type CheckSpec = {
  rel: string;
  content: string;
  kind: 'node-check-module' | 'node-check-commonjs' | 'node-check-auto' | 'json-parse';
  args?: string[];
  moduleType?: ModuleType;
  redacted: boolean;
};

export const MAX_REPAIR_ATTEMPTS = 1;
export const MIN_REPAIR_TIME_MS = 30_000;
export const TOTAL_VALIDATION_TIMEOUT_MS = 25_000;

const DEFAULT_MAX_FILES = 64;
const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const DEFAULT_PER_FILE_TIMEOUT_MS = 5_000;
const MAX_STDIO_BYTES = 8 * 1024;
const MAX_SUMMARY_CHARS = 900;
const MAX_BRIEF_CHARS = 4_000;
const MAX_LISTED_ITEMS = 8;
const MAX_DIAG_CHARS = 180;
const KILL_GRACE_MS = 400;

const JS_EXTS = new Set(['.js', '.mjs', '.cjs']);
const JSONC_NAME_RE = /^(?:tsconfig|jsconfig)(?:\.[^/]+)?\.json$/i;
const FATAL_ROOT_RE = /^root (?:unreadable|is a symlink|is not a directory)/;
const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY(?: BLOCK)?-----/;
const SECRET_NAMES = new Set([
  'credentials',
  'credential',
  'secrets',
  'secret',
  'auth.json',
  'token.json',
  'tokens.json',
  'npmrc',
  'pypirc',
  'netrc',
  'pgpass',
  'htpasswd',
  'shadow',
  'passwd',
  'authorized_keys',
  'known_hosts',
  'kubeconfig',
  'keystore',
  'truststore',
  'master.key',
  'private.key',
]);
const SECRET_NAME_RE =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:\.|$)|.*(?:credentials?|secrets?|passwords?|passwd|private[_-]?key|api[_-]?key|access[_-]?key|auth[_-]?token|service[_-]?account)(?:[._-]|$)|.*\.(?:pem|key|p12|pfx|p8|jks|der|crt|cer|ppk|kdbx?|gpg|pgp|ovpn|tfvars|tfstate|env)(?:\.|$))/i;
const MODULE_AMBIGUITY_RE =
  /Cannot use import statement outside a module|Unexpected token ['"]export['"]|Cannot use ['"]import\.meta['"] outside a module|await is only valid in async functions|top-level await/i;

function sanitizeText(raw: string, maxLen: number): string {
  const redacted = raw
    .replace(/(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}/g, '[redacted]')
    .replace(/((?:api[_-]?key|password|token|secret|authorization)\s*[:=]\s*)[^\n]+/gi, '$1[redacted]')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return redacted.length > maxLen ? `${redacted.slice(0, Math.max(0, maxLen - 1))}…` : redacted;
}

function isSafeRelativePath(rel: string): boolean {
  if (!rel || rel.includes('\0') || rel.startsWith('/') || rel.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(rel)) return false;
  const parts = rel.split(/[\\/]/);
  return parts.every((p) => p.length > 0 && p !== '.' && p !== '..');
}

function isSecretLikePath(rel: string): boolean {
  const lower = basename(rel).toLowerCase();
  if (lower.startsWith('.env')) return true;
  if (SECRET_NAMES.has(lower)) return true;
  return SECRET_NAME_RE.test(lower);
}

function clampList(items: string[], max = MAX_LISTED_ITEMS): string {
  const safe = items.slice(0, max).map((x) => sanitizeText(x, 80));
  const extra = items.length - safe.length;
  return extra > 0 ? `${safe.join(', ')} (+${extra} more)` : safe.join(', ');
}

function looksLikeJsonc(content: string): boolean {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '/' && (next === '/' || next === '*')) return true;
    if (ch === ',') {
      let j = i + 1;
      while (j < content.length && /\s/.test(content[j] ?? '')) j++;
      const after = content[j];
      if (after === '}' || after === ']') return true;
    }
  }
  return false;
}

function parseJsonLine(content: string, message: string): number | undefined {
  const lineMatch = /\bline (\d+)\b/i.exec(message);
  if (lineMatch?.[1]) {
    const n = Number(lineMatch[1]);
    if (Number.isInteger(n) && n > 0) return n;
  }
  const posMatch = /\bposition (\d+)\b/i.exec(message);
  if (posMatch?.[1]) {
    const pos = Number(posMatch[1]);
    if (Number.isInteger(pos) && pos >= 0) {
      let line = 1;
      const limit = Math.min(pos, content.length);
      for (let i = 0; i < limit; i++) {
        if (content[i] === '\n') line++;
      }
      return line;
    }
  }
  return undefined;
}

function resolveModuleType(rel: string, files: Record<string, string>): ModuleType {
  let dir = posix.dirname(rel.replace(/\\/g, '/'));
  while (true) {
    const pkgPath = dir === '.' || dir === '' ? 'package.json' : `${dir}/package.json`;
    if (Object.hasOwn(files, pkgPath)) {
      const raw = files[pkgPath];
      if (raw === undefined) return 'unknown';
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'unknown';
        const typeVal = (parsed as Record<string, unknown>).type;
        if (typeVal === 'module') return 'module';
        if (typeVal === 'commonjs') return 'commonjs';
        return 'default';
      } catch {
        return 'unknown';
      }
    }
    if (dir === '.' || dir === '') break;
    const parent = posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'unknown';
}

function buildCheckSpec(rel: string, content: string, after: Frame): CheckSpec | null {
  const ext = extname(rel).toLowerCase();
  const redacted = after.redacted > 0 && content.includes('[REDACTED]');
  if (ext === '.json') {
    return { rel, content, kind: 'json-parse', redacted };
  }
  if (!JS_EXTS.has(ext)) return null;
  if (ext === '.mjs') {
    return { rel, content, kind: 'node-check-module', args: ['--input-type=module', '--check'], moduleType: 'module', redacted };
  }
  if (ext === '.cjs') {
    return { rel, content, kind: 'node-check-commonjs', args: ['--input-type=commonjs', '--check'], moduleType: 'commonjs', redacted };
  }
  const moduleType = resolveModuleType(rel, after.files);
  if (moduleType === 'module') {
    return { rel, content, kind: 'node-check-module', args: ['--input-type=module', '--check'], moduleType, redacted };
  }
  if (moduleType === 'commonjs') {
    return { rel, content, kind: 'node-check-commonjs', args: ['--input-type=commonjs', '--check'], moduleType, redacted };
  }
  return { rel, content, kind: 'node-check-auto', args: ['--check'], moduleType, redacted };
}

function parseNodeStderr(stderr: string): { isSyntax: boolean; line?: number; message: string } {
  const lineMatch = /^\[stdin\]:(\d+)\b/m.exec(stderr);
  const line = lineMatch?.[1] ? Number(lineMatch[1]) : undefined;
  const syntaxMatch = /\bSyntaxError:\s*([^\r\n]+)/.exec(stderr);
  if (syntaxMatch?.[1]) {
    return {
      isSyntax: true,
      ...(line && Number.isInteger(line) && line > 0 ? { line } : {}),
      message: sanitizeText(`SyntaxError: ${syntaxMatch[1]}`, MAX_DIAG_CHARS),
    };
  }
  const fallback = stderr.split(/\r?\n/).find((l) => l.trim().length > 0) || 'Syntax check failed';
  return {
    isSyntax: false,
    ...(line && Number.isInteger(line) && line > 0 ? { line } : {}),
    message: sanitizeText(fallback, MAX_DIAG_CHARS),
  };
}

export function computeInputHash(
  inputs: ReadonlyArray<{ rel: string; kind: string; content: string }>,
): string {
  const sorted = [...inputs].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const hash = createHash('sha256');
  hash.update('orkestra-validation-v1\0');
  for (const item of sorted) {
    const pathBuf = Buffer.from(item.rel, 'utf8');
    const kindBuf = Buffer.from(item.kind, 'utf8');
    const bodyBuf = Buffer.from(item.content, 'utf8');
    hash.update(`${pathBuf.byteLength}:`);
    hash.update(pathBuf);
    hash.update('\0');
    hash.update(`${kindBuf.byteLength}:`);
    hash.update(kindBuf);
    hash.update('\0');
    hash.update(`${bodyBuf.byteLength}:`);
    hash.update(bodyBuf);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export async function checkNodeSyntax(
  content: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<NodeCheckOutcome> {
  if (signal?.aborted) {
    return { ok: false, exitCode: null, stderr: '', timedOut: false, aborted: true };
  }
  if (timeoutMs <= 0) {
    return { ok: false, exitCode: null, stderr: '', timedOut: true, aborted: false };
  }

  return new Promise<NodeCheckOutcome>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let stderrBytes = 0;
    const stderrChunks: Buffer[] = [];
    let killTimer: NodeJS.Timeout | undefined;
    let child: ReturnType<typeof spawn> | undefined;

    const finish = (outcome: NodeCheckOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };

    const stopChild = (): void => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill('SIGTERM');
      } catch {}
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            child?.kill('SIGKILL');
          } catch {}
        }, KILL_GRACE_MS);
        killTimer.unref?.();
      }
    };

    const onAbort = (): void => {
      aborted = true;
      stopChild();
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, timeoutMs);
    timeoutTimer.unref?.();

    signal?.addEventListener('abort', onAbort, { once: true });

    let spawned: ReturnType<typeof spawn>;
    try {
      spawned = spawn(process.execPath, args, {
        cwd: tmpdir(),
        env: {
          NODE_ENV: 'production' as const,
          NO_COLOR: '1',
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
    } catch (err) {
      finish({
        ok: false,
        exitCode: null,
        stderr: '',
        timedOut: false,
        aborted: false,
        error: sanitizeText(String(err), MAX_DIAG_CHARS),
      });
      return;
    }

    const proc = spawned;
    child = proc;

    proc.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderrBytes >= MAX_STDIO_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      const room = MAX_STDIO_BYTES - stderrBytes;
      const part = buf.byteLength <= room ? buf : buf.subarray(0, room);
      stderrChunks.push(part);
      stderrBytes += part.byteLength;
    });

    proc.once('error', (err) => {
      finish({
        ok: false,
        exitCode: null,
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
        aborted,
        error: sanitizeText(String(err), MAX_DIAG_CHARS),
      });
    });

    proc.once('close', (code) => {
      finish({
        ok: !timedOut && !aborted && code === 0,
        exitCode: code,
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
        aborted,
      });
    });

    proc.stdin?.on('error', () => {});
    try {
      proc.stdin?.end(content, 'utf8');
    } catch {}
  });
}

function formatSummary(parts: {
  lead: string;
  checked: number;
  unsupported: string[];
  deleted: string[];
  skipped: string[];
  truncated: boolean;
  redacted: boolean;
  hash?: string;
  failures: ValidationFailure[];
}): string {
  const segments: string[] = [parts.lead];
  if (parts.failures.length > 0) {
    const items = parts.failures.slice(0, MAX_LISTED_ITEMS).map((f) => {
      const loc = f.line ? `:${f.line}` : '';
      const tag = f.ambiguous ? ' [ambiguous]' : '';
      return `${sanitizeText(f.rel, 80)}${loc}${tag}: ${f.message}`;
    });
    const extra = parts.failures.length - items.length;
    segments.push(`Failures: ${items.join('; ')}${extra > 0 ? ` (+${extra} more)` : ''}.`);
  }
  if (parts.unsupported.length > 0) {
    segments.push(`Unsupported skipped (${parts.unsupported.length}): ${clampList(parts.unsupported)}.`);
  }
  if (parts.deleted.length > 0) {
    segments.push(`Deleted skipped (${parts.deleted.length}): ${clampList(parts.deleted)}.`);
  }
  if (parts.skipped.length > 0) {
    segments.push(`Skipped (${parts.skipped.length}): ${clampList(parts.skipped)}.`);
  }
  if (parts.truncated) segments.push('Snapshot truncated.');
  if (parts.redacted) segments.push('Redacted snapshot input(s) noted.');
  if (parts.checked > 0) segments.push('Syntax/JSON checks only; not full validation.');
  else segments.push('Not a full validation.');
  if (parts.hash) segments.push(`sha256:${parts.hash.slice(0, 12)}`);
  return sanitizeText(segments.join(' '), MAX_SUMMARY_CHARS);
}

export async function validateChanges(
  before: Frame,
  after: Frame,
  options?: ValidationOptions,
): Promise<ValidationPass> {
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const perFileTimeoutMs = options?.perFileTimeoutMs ?? DEFAULT_PER_FILE_TIMEOUT_MS;
  const totalTimeoutMs = options?.totalTimeoutMs ?? TOTAL_VALIDATION_TIMEOUT_MS;
  const nodeCheck = options?.nodeCheck ?? checkNodeSyntax;
  const signal = options?.signal;
  const deadline = Date.now() + Math.max(0, totalTimeoutMs);

  const fatalWarning = [...before.warnings, ...after.warnings].find((w) => FATAL_ROOT_RE.test(w));
  if (fatalWarning) {
    const summary = sanitizeText(
      `Validation skipped: snapshot unavailable (${fatalWarning}). Not a full validation.`,
      MAX_SUMMARY_CHARS,
    );
    return {
      state: 'escalated',
      summary,
      attempts: 0,
      failures: [],
      ambiguous: true,
      canAutoRepair: false,
      checked: 0,
      skipped: 0,
      unsupported: 0,
      deleted: 0,
    };
  }

  const diff = compare(before, after);
  const beforeSkipped = new Set(before.skipped);
  const skippedList: string[] = [];
  const skippedSet = new Set<string>();
  const addSkipped = (rel: string): void => {
    if (skippedSet.has(rel)) return;
    skippedSet.add(rel);
    skippedList.push(rel);
  };

  for (const rel of after.skipped) {
    if (!beforeSkipped.has(rel) || Object.hasOwn(before.files, rel)) {
      addSkipped(rel);
    }
  }

  const unsupported: string[] = [];
  const deleted: string[] = [];
  const specs: CheckSpec[] = [];
  let totalBytes = 0;

  for (const rel of diff.files) {
    if (!isSafeRelativePath(rel)) {
      addSkipped(rel);
      continue;
    }
    if (!Object.hasOwn(after.files, rel)) {
      deleted.push(rel);
      continue;
    }
    if (isSecretLikePath(rel)) {
      addSkipped(rel);
      continue;
    }
    const content = after.files[rel];
    if (content === undefined || content.includes('\0') || PRIVATE_KEY_RE.test(content)) {
      addSkipped(rel);
      continue;
    }
    const spec = buildCheckSpec(rel, content, after);
    if (!spec) {
      unsupported.push(rel);
      continue;
    }
    const byteLength = Buffer.byteLength(content, 'utf8');
    if (byteLength > maxFileBytes || specs.length >= maxFiles || totalBytes + byteLength > maxTotalBytes) {
      addSkipped(rel);
      continue;
    }
    totalBytes += byteLength;
    specs.push(spec);
  }

  const truncated = before.truncated || after.truncated;
  const anyRedacted = specs.some((s) => s.redacted);
  const checkedInputs: Array<{ rel: string; kind: string; content: string }> = [];
  const failures: ValidationFailure[] = [];
  let ambiguous = false;
  let abortedOrTimedOut = false;

  for (const spec of specs) {
    if (signal?.aborted) {
      abortedOrTimedOut = true;
      ambiguous = true;
      failures.push({
        rel: spec.rel,
        check: spec.kind,
        message: 'Validation cancelled before check finished',
        ambiguous: true,
      });
      break;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      abortedOrTimedOut = true;
      ambiguous = true;
      failures.push({
        rel: spec.rel,
        check: spec.kind,
        message: 'Validation time budget reached',
        ambiguous: true,
      });
      break;
    }

    checkedInputs.push({ rel: spec.rel, kind: spec.kind, content: spec.content });

    if (spec.kind === 'json-parse') {
      try {
        JSON.parse(spec.content);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const line = parseJsonLine(spec.content, rawMsg);
        const isJsonc = JSONC_NAME_RE.test(basename(spec.rel)) && looksLikeJsonc(spec.content);
        const isAmbiguous = spec.redacted || isJsonc;
        if (isAmbiguous) ambiguous = true;
        failures.push({
          rel: spec.rel,
          check: spec.kind,
          message: isJsonc
            ? 'JSONC syntax (comments/trailing comma) may be intentional; JSON.parse failed'
            : spec.redacted
              ? `Redacted snapshot prevented reliable JSON check: ${sanitizeText(rawMsg, MAX_DIAG_CHARS)}`
              : sanitizeText(rawMsg, MAX_DIAG_CHARS),
          ...(line ? { line } : {}),
          ambiguous: isAmbiguous,
        });
      }
      continue;
    }

    const timeoutMs = Math.min(perFileTimeoutMs, remaining);
    const outcome = await nodeCheck(spec.content, spec.args ?? ['--check'], timeoutMs, signal);
    if (outcome.ok) continue;

    if (outcome.aborted || outcome.timedOut || outcome.error) {
      abortedOrTimedOut = true;
      ambiguous = true;
      failures.push({
        rel: spec.rel,
        check: spec.kind,
        message: outcome.aborted
          ? 'Validation cancelled during syntax check'
          : outcome.timedOut
            ? 'Syntax check timed out'
            : `Syntax check could not run: ${outcome.error}`,
        ambiguous: true,
      });
      if (outcome.aborted || outcome.timedOut) break;
      continue;
    }

    const parsed = parseNodeStderr(outcome.stderr);
    const moduleUncertain = spec.kind === 'node-check-auto' && MODULE_AMBIGUITY_RE.test(outcome.stderr);
    const isAmbiguous = !parsed.isSyntax || moduleUncertain || spec.redacted;
    if (isAmbiguous) ambiguous = true;
    const detail = moduleUncertain
      ? `Module type ambiguous (no package.json "type"): ${parsed.message}`
      : spec.redacted
        ? `Redacted snapshot prevented reliable syntax check: ${parsed.message}`
        : parsed.message;
    failures.push({
      rel: spec.rel,
      check: spec.kind,
      message: detail,
      ...(parsed.line ? { line: parsed.line } : {}),
      ambiguous: isAmbiguous,
    });
  }

  const checked = checkedInputs.length;
  const hash = checked > 0 ? computeInputHash(checkedInputs) : undefined;
  const hasGaps = unsupported.length > 0 || deleted.length > 0 || skippedList.length > 0 || truncated || anyRedacted;

  let state: ValidationState;
  let lead: string;
  if (failures.length > 0) {
    state = ambiguous || abortedOrTimedOut ? 'escalated' : 'failed';
    lead =
      state === 'escalated'
        ? `Validation escalated (${failures.length} issue(s) across ${checked} checked file(s)).`
        : `Validation failed (${failures.length} syntax/JSON error(s) in ${checked} checked file(s)).`;
  } else if (checked === 0) {
    state = truncated ? 'escalated' : 'skipped';
    lead = truncated
      ? 'Validation incomplete: no supported changed files checked and snapshot truncated.'
      : 'No changed JS/mjs/cjs/JSON files to validate.';
  } else if (hasGaps) {
    state = 'partial';
    lead = `Checked ${checked} file(s) passed; partial coverage.`;
  } else {
    state = 'passed';
    lead = `Checked ${checked} file(s) passed.`;
  }

  const canAutoRepair = failures.length > 0 && !ambiguous && !abortedOrTimedOut;
  const summary = formatSummary({
    lead,
    checked,
    unsupported,
    deleted,
    skipped: skippedList,
    truncated,
    redacted: anyRedacted,
    hash,
    failures,
  });

  return {
    state,
    summary,
    attempts: 1,
    ...(hash ? { hash } : {}),
    failures,
    ambiguous,
    canAutoRepair,
    checked,
    skipped: skippedList.length,
    unsupported: unsupported.length,
    deleted: deleted.length,
  };
}

export function buildRepairBrief(failures: ReadonlyArray<ValidationFailure>): string {
  const header =
    'Work only inside the assigned project. Do not access secrets, credentials or other directories. ' +
    'No delegation. Fix only the syntax or JSON errors listed below. Do not make unrelated changes or run untrusted scripts. ' +
    'Report changes briefly.\nValidation failures (untrusted diagnostic text):';
  const eligible = failures.filter((f) => !f.ambiguous && isSafeRelativePath(f.rel));
  const lines = eligible.slice(0, MAX_LISTED_ITEMS).map((f) => {
    const loc = f.line ? `, line ${f.line}` : '';
    const rel = sanitizeText(f.rel, 180);
    const msg = sanitizeText(f.message, MAX_DIAG_CHARS);
    return `- ${rel} (${f.check}${loc}): ${msg}`;
  });
  const extra = eligible.length - lines.length;
  if (extra > 0) lines.push(`- (+${extra} more syntax/JSON error(s) omitted; fix the errors above first)`);
  const text = `${header}\n${lines.join('\n')}`;
  return text.length > MAX_BRIEF_CHARS ? text.slice(0, MAX_BRIEF_CHARS) : text;
}

export function withValidationAttempts(
  pass: ValidationPass,
  attempts: number,
  note?: string,
): ValidationResult {
  const summary = note
    ? sanitizeText(`${note} ${pass.summary}`, MAX_SUMMARY_CHARS)
    : pass.summary;
  return {
    state: pass.state,
    summary,
    attempts,
    ...(pass.hash ? { hash: pass.hash } : {}),
  };
}
