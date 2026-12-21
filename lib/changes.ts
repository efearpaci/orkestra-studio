import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { TextDecoder } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { redactSecrets } from './redact';
import type { Run } from './types';

export type Frame = {
  files: Record<string, string>;
  skipped: string[];
  truncated: boolean;
  warnings: string[];
  bytes: number;
  redacted: number;
  skipInfo?: Record<string, { reason?: string; sig: string }>;
  redactedFiles?: Record<string, number>;
};

type DiffResult = Pick<Run, 'files' | 'diff' | 'warn'>;

const MAX_FILES = 1000;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_DIFF_BYTES = 80 * 1024;
const MAX_DEPTH = 32;
const MAX_SKIPPED = 5000;
const MAX_WARNINGS = 12;
const READ_CHUNK = 64 * 1024;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);

const SKIP_DIRS = new Set([
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  'venv',
  'site-packages',
  '__pycache__',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'pods',
  'secrets',
  'credentials',
]);

const SECRET_EXTS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.p8',
  '.jks',
  '.keystore',
  '.truststore',
  '.der',
  '.crt',
  '.cer',
  '.csr',
  '.ppk',
  '.kdbx',
  '.kdb',
  '.gpg',
  '.pgp',
  '.asc',
  '.ovpn',
  '.env',
  '.age',
  '.vault',
  '.secret',
  '.secrets',
  '.token',
  '.tokens',
  '.cred',
  '.creds',
  '.tfvars',
  '.tfstate',
]);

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

const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
  '.heic',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.wasm',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.a',
  '.o',
  '.obj',
  '.lib',
  '.bin',
  '.dat',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.wav',
  '.flac',
  '.ogg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.class',
  '.jar',
  '.pyc',
  '.pyo',
  '.parquet',
]);

const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY(?: BLOCK)?-----/;

const TOKEN_PATTERNS: RegExp[] = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
];

const AUTH_HEADER_RE = /(\b(?:Bearer|Basic)[ \t]+)[A-Za-z0-9._~+/=-]{12,}/gi;

const QUOTED_SECRET_RE =
  /(\b(?:api[_-]?key|client[_-]?secret|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|token|password|passwd|pwd)["']?[ \t]*[:=][ \t]*)(["'])([^"'\r\n]{6,})\2/gi;

const UNQUOTED_SECRET_RE =
  /(\b(?:[A-Z0-9_]*_)?(?:API_KEY|SECRET|CLIENT_SECRET|ACCESS_KEY|PRIVATE_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|TOKEN|PASSWORD|PASSWD)[ \t]*=[ \t]*)([^\s"'`,;()[\]{}]{8,})/g;

const utf8 = new TextDecoder('utf-8', { fatal: true });

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function errCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return 'error';
}

function addWarn(list: string[], seen: Set<string>, msg: string): void {
  if (seen.has(msg) || list.length >= MAX_WARNINGS) return;
  seen.add(msg);
  list.push(msg);
}

function emptyFrame(reason: string): Frame {
  return {
    files: Object.create(null) as Record<string, string>,
    skipped: [],
    truncated: true,
    warnings: [reason],
    bytes: 0,
    redacted: 0,
  };
}

function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  if (SECRET_NAMES.has(lower)) return true;
  if (SECRET_EXTS.has(extname(lower))) return true;
  return SECRET_NAME_RE.test(lower);
}

function isBinaryName(name: string): boolean {
  return BINARY_EXTS.has(extname(name.toLowerCase()));
}

function decodeText(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  try {
    return utf8.decode(buf);
  } catch {
    return null;
  }
}

function redactTokens(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;

  for (const re of TOKEN_PATTERNS) {
    out = out.replace(re, () => {
      count++;
      return '[REDACTED]';
    });
  }

  out = out.replace(AUTH_HEADER_RE, (_full, prefix: string) => {
    count++;
    return `${prefix}[REDACTED]`;
  });

  out = out.replace(QUOTED_SECRET_RE, (full, prefix: string, quote: string, val: string) => {
    if (val === '[REDACTED]') return full;
    count++;
    return `${prefix}${quote}[REDACTED]${quote}`;
  });

  out = out.replace(UNQUOTED_SECRET_RE, (full, prefix: string, val: string) => {
    if (
      val === '[REDACTED]' ||
      val.startsWith('process.') ||
      val.startsWith('import.') ||
      val.startsWith('$')
    ) {
      return full;
    }
    count++;
    return `${prefix}[REDACTED]`;
  });

  const next = redactSecrets(out);
  if (next !== out) {
    const prevMarkers = out.split('[redacted]').length - 1;
    const nextMarkers = next.split('[redacted]').length - 1;
    count += Math.max(1, nextMarkers - prevMarkers);
    out = next.replace(/\[redacted\]/g, '[REDACTED]');
  }

  return { text: out, count };
}

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0) {
    const b = buf[end];
    if (b === undefined || (b & 0xc0) !== 0x80) break;
    end--;
  }
  return buf.subarray(0, end).toString('utf8');
}

async function readCapped(
  fh: FileHandle,
  maxBytes: number,
): Promise<{ kind: 'ok'; buf: Buffer } | { kind: 'skip'; reason: 'special' | 'size' }> {
  const st = await fh.stat();
  if (!st.isFile()) return { kind: 'skip', reason: 'special' };
  if (st.size > maxBytes) return { kind: 'skip', reason: 'size' };

  const chunks: Buffer[] = [];
  let total = 0;
  const limit = maxBytes + 1;

  while (total < limit) {
    const size = Math.min(READ_CHUNK, limit - total);
    const chunk = Buffer.allocUnsafe(size);
    const { bytesRead } = await fh.read(chunk, 0, size, null);
    if (bytesRead === 0) break;
    chunks.push(bytesRead === size ? chunk : chunk.subarray(0, bytesRead));
    total += bytesRead;
  }

  if (total > maxBytes) return { kind: 'skip', reason: 'size' };
  const buf = chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks, total);
  return { kind: 'ok', buf };
}

export async function capture(root: string): Promise<Frame> {
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (err) {
    return emptyFrame(`root unreadable: ${errCode(err)}`);
  }
  if (rootStat.isSymbolicLink()) return emptyFrame('root is a symlink');
  if (!rootStat.isDirectory()) return emptyFrame('root is not a directory');

  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  const skipped: string[] = [];
  const skipInfo: Record<string, { reason?: string; sig: string }> = Object.create(null) as Record<
    string,
    { reason?: string; sig: string }
  >;
  const redactedFiles: Record<string, number> = Object.create(null) as Record<string, number>;
  const warnings: string[] = [];
  const warnSet = new Set<string>();
  const seenDirs = new Set<string>([`${rootStat.dev}:${rootStat.ino}`]);

  let fileCount = 0;
  let bytes = 0;
  let redacted = 0;
  let truncated = false;

  const warn = (msg: string): void => addWarn(warnings, warnSet, msg);

  const skip = (rel: string, reason?: string, sig?: string): void => {
    if (skipped.length < MAX_SKIPPED) {
      skipped.push(rel);
    } else {
      truncated = true;
      warn('skipped file list truncated');
    }
    if (sig !== undefined) {
      skipInfo[rel] = reason ? { reason, sig } : { sig };
    }
  };

  async function walk(dir: string, prefix: string, depth: number): Promise<void> {
    if (truncated) return;
    if (depth > MAX_DEPTH) {
      truncated = true;
      warn('directory depth limit reached');
      return;
    }

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      truncated = true;
      warn(`directory unreadable: ${errCode(err)}`);
      return;
    }

    entries.sort((a, b) => cmp(a.name, b.name));

    for (const entry of entries) {
      if (truncated) return;
      const name = entry.name;
      if (name.startsWith('.')) continue;

      const rel = prefix ? `${prefix}/${name}` : name;
      if (entry.isSymbolicLink()) {
        skip(rel);
        continue;
      }

      const full = join(dir, name);
      let st;
      try {
        st = await lstat(full);
      } catch (err) {
        skip(rel);
        warn(`concurrent fs change: ${errCode(err)}`);
        continue;
      }

      const sig = `${st.size}:${st.mtimeMs}`;

      if (st.isSymbolicLink()) {
        skip(rel, undefined, sig);
        continue;
      }

      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name.toLowerCase())) continue;
        const id = `${st.dev}:${st.ino}`;
        if (seenDirs.has(id)) {
          truncated = true;
          warn('directory cycle skipped');
          continue;
        }
        seenDirs.add(id);
        await walk(full, rel, depth + 1);
        continue;
      }

      if (!st.isFile()) {
        skip(rel, undefined, sig);
        continue;
      }

      if (isSecretName(name) || isBinaryName(name)) {
        skipInfo[rel] = { sig };
        continue;
      }

      if (fileCount >= MAX_FILES) {
        truncated = true;
        skip(rel);
        warn('file count limit reached');
        return;
      }

      if (st.size > MAX_FILE_BYTES) {
        skip(rel, 'oversized file(s) skipped', sig);
        continue;
      }

      let fh: FileHandle | undefined;
      let buf: Buffer;
      try {
        fh = await open(full, OPEN_FLAGS);
        const res = await readCapped(fh, MAX_FILE_BYTES);
        if (res.kind === 'skip') {
          skip(rel, res.reason === 'size' ? 'oversized file(s) skipped' : undefined, sig);
          continue;
        }
        buf = res.buf;
      } catch (err) {
        skip(rel, `unreadable file(s): ${errCode(err)}`, sig);
        continue;
      } finally {
        if (fh) {
          await fh.close().catch(() => {});
        }
      }

      const decoded = decodeText(buf);
      if (decoded === null) {
        skip(rel, 'binary file(s) skipped', sig);
        continue;
      }

      if (PRIVATE_KEY_RE.test(decoded)) {
        skip(rel, 'secret key file(s) skipped', sig);
        continue;
      }

      const clean = redactTokens(decoded);
      const sizeBytes = Buffer.byteLength(clean.text, 'utf8');
      if (bytes + sizeBytes > MAX_TOTAL_BYTES) {
        truncated = true;
        skip(rel);
        warn('total memory limit reached');
        return;
      }

      files[rel] = clean.text;
      fileCount++;
      bytes += sizeBytes;
      redacted += clean.count;
      if (clean.count > 0) redactedFiles[rel] = clean.count;
    }
  }

  await walk(root, '', 0);

  return { files, skipped, truncated, warnings, bytes, redacted, skipInfo, redactedFiles };
}

export function compare(before: Frame, after: Frame): DiffResult {
  const beforeSkipped = new Set(before.skipped);
  const afterSkipped = new Set(after.skipped);
  const warnings: string[] = [];
  const warnSet = new Set<string>();
  const warn = (msg: string): void => addWarn(warnings, warnSet, msg);

  for (const w of before.warnings) warn(w);
  for (const w of after.warnings) warn(w);
  if (before.truncated) warn('before snapshot truncated; baseline incomplete');
  if (after.truncated) warn('after snapshot truncated; deletions omitted');

  const beforeSkip = before.skipInfo ?? {};
  const afterSkip = after.skipInfo ?? {};
  const skipKeys = new Set<string>([...Object.keys(beforeSkip), ...Object.keys(afterSkip)]);
  for (const rel of Array.from(skipKeys).sort(cmp)) {
    const b = Object.hasOwn(beforeSkip, rel) ? beforeSkip[rel] : undefined;
    const a = Object.hasOwn(afterSkip, rel) ? afterSkip[rel] : undefined;
    if (b && a && b.sig === a.sig && b.reason === a.reason) continue;
    const reason = a?.reason ?? b?.reason;
    if (reason) warn(reason);
  }

  const keySet = new Set<string>([...Object.keys(before.files), ...Object.keys(after.files)]);
  const keys = Array.from(keySet).sort(cmp);

  const changed: string[] = [];
  const diffParts: string[] = [];
  let diffBytes = 0;
  let diffTruncated = false;

  const appendPatch = (patch: string): void => {
    if (diffTruncated) return;
    const piece = diffParts.length > 0 ? `\n${patch}` : patch;
    const pieceBytes = Buffer.byteLength(piece, 'utf8');
    if (diffBytes + pieceBytes <= MAX_DIFF_BYTES) {
      diffParts.push(piece);
      diffBytes += pieceBytes;
      return;
    }
    const room = MAX_DIFF_BYTES - diffBytes;
    if (room > 0) {
      const cut = truncateUtf8(piece, room);
      diffParts.push(cut);
      diffBytes += Buffer.byteLength(cut, 'utf8');
    }
    diffTruncated = true;
    warn('diff truncated at 80KB');
  };

  const deadline=Date.now()+600
  const patch=(a:string,b:string,prev:string,next:string)=>{
    if(diffTruncated)return
    if(Date.now()>deadline){warn('Diff time limit reached. Some previews omitted.');return}
    const result=createTwoFilesPatch(a,b,prev,next,'','',{timeout:80,maxEditLength:1200})
    if(result!==undefined)return appendPatch(result)
    warn('Large change shown as full replacement')
    const left=prev.split('\n'),right=next.split('\n')
    appendPatch(['--- '+a,'+++ '+b,'@@ -1,'+left.length+' +1,'+right.length+' @@',...left.map(x=>'-'+x),...right.map(x=>'+'+x)].join('\n'))
  }
  for (const rel of keys) {
    const inBefore = Object.hasOwn(before.files, rel);
    const inAfter = Object.hasOwn(after.files, rel);

    if (inBefore && inAfter) {
      const prev = before.files[rel];
      const next = after.files[rel];
      if (prev === undefined || next === undefined || prev === next) continue;
      changed.push(rel);
      patch(rel, rel, prev, next);
      continue;
    }

    if (!inBefore && inAfter) {
      if (beforeSkipped.has(rel)) {
        warn('skipped baseline file(s) omitted from additions');
        continue;
      }
      const next = after.files[rel];
      if (next === undefined) continue;
      changed.push(rel);
      patch('/dev/null', rel, '', next);
      continue;
    }

    if (inBefore && !inAfter) {
      if (afterSkipped.has(rel)) {
        warn('skipped file(s) not marked deleted');
        continue;
      }
      if (after.truncated) {
        warn('after snapshot truncated; deletions omitted');
        continue;
      }
      const prev = before.files[rel];
      if (prev === undefined) continue;
      changed.push(rel);
      patch(rel, '/dev/null', prev, '');
    }
  }

  const beforeRedacted = before.redactedFiles ?? {};
  const afterRedacted = after.redactedFiles ?? {};
  const hasRedacted = changed.some(
    (rel) =>
      (Object.hasOwn(beforeRedacted, rel) && (beforeRedacted[rel] ?? 0) > 0) ||
      (Object.hasOwn(afterRedacted, rel) && (afterRedacted[rel] ?? 0) > 0),
  );
  if (hasRedacted) warn('redacted secret-like token(s)');

  const diff = diffParts.join('');
  if (warnings.length > 0) {
    return { files: changed, diff, warn: warnings.join('; ') };
  }
  return { files: changed, diff };
}
