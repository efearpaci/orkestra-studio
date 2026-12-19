import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { capture, compare } from './changes';
import type { Frame } from './changes';

async function withTmp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'orkestra-diff-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('diffs added, modified, and deleted files with relative paths', async () => {
  await withTmp(async (dir) => {
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'keep.ts'), 'export const a = 1;\n');
    await writeFile(join(dir, 'src', 'edit.ts'), 'export const b = 1;\n');
    await writeFile(join(dir, 'old.txt'), 'gone soon\n');

    const before = await capture(dir);

    await writeFile(join(dir, 'src', 'edit.ts'), 'export const b = 2;\n');
    await writeFile(join(dir, 'new.txt'), 'hello world\n');
    await rm(join(dir, 'old.txt'));

    const after = await capture(dir);
    const res = compare(before, after);

    assert.deepEqual(res.files, ['new.txt', 'old.txt', 'src/edit.ts']);
    assert.equal(res.warn, undefined);
    assert.ok(res.diff.includes('--- /dev/null'));
    assert.ok(res.diff.includes('+++ new.txt'));
    assert.ok(res.diff.includes('--- old.txt'));
    assert.ok(res.diff.includes('+++ /dev/null'));
    assert.ok(res.diff.includes('--- src/edit.ts'));
    assert.ok(res.diff.includes('+++ src/edit.ts'));
    assert.ok(!res.diff.includes(dir));
  });
});

test('identical frames produce empty diff without warnings', async () => {
  await withTmp(async (dir) => {
    await writeFile(join(dir, 'a.ts'), 'const x = 1;\n');
    const before = await capture(dir);
    const after = await capture(dir);
    const res = compare(before, after);

    assert.deepEqual(res, { files: [], diff: '' });
  });
});

test('skips symlink root, symlink entries, dotfiles, deps, build, and secret files', async () => {
  await withTmp(async (dir) => {
    const real = join(dir, 'real');
    const rootLink = join(dir, 'link-root');
    const outside = join(dir, 'outside');

    await mkdir(join(real, '.git'), { recursive: true });
    await mkdir(join(real, '.hidden'), { recursive: true });
    await mkdir(join(real, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(join(real, 'dist'), { recursive: true });
    await mkdir(join(real, 'build'), { recursive: true });
    await mkdir(outside, { recursive: true });

    await writeFile(join(outside, 'secret.txt'), 'outside\n');
    await writeFile(join(real, 'ok.ts'), 'export const ok = true;\n');
    await writeFile(join(real, '.env'), 'SECRET=abcdef123456\n');
    await writeFile(join(real, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(real, '.hidden', 'a.txt'), 'hidden\n');
    await writeFile(join(real, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    await writeFile(join(real, 'dist', 'bundle.js'), 'console.log(1);\n');
    await writeFile(join(real, 'build', 'app.js'), 'console.log(2);\n');
    await writeFile(join(real, 'id_rsa'), 'ssh key\n');
    await writeFile(join(real, 'server.key'), 'key file\n');
    await writeFile(join(real, 'cert.pem'), 'pem file\n');
    await writeFile(join(real, 'credentials.json'), '{"a":"b"}\n');
    await writeFile(join(real, 'secrets.yaml'), 'pass: 123456\n');
    await writeFile(join(real, 'prod.env'), 'TOKEN=1234567890\n');
    await symlink(join(outside, 'secret.txt'), join(real, 'file-link.txt'));
    await symlink(outside, join(real, 'dir-link'), 'dir');
    await symlink(real, rootLink, 'dir');

    const rootFrame = await capture(real);
    assert.deepEqual(Object.keys(rootFrame.files), ['ok.ts']);
    assert.ok(rootFrame.skipped.includes('file-link.txt'));
    assert.ok(rootFrame.skipped.includes('dir-link'));

    const linkFrame = await capture(rootLink);
    assert.deepEqual(Object.keys(linkFrame.files), []);
    assert.equal(linkFrame.truncated, true);
    assert.ok(linkFrame.warnings.some((w) => w.includes('symlink')));
  });
});

test('redacts tokens and skips private key contents without leaking them', async () => {
  await withTmp(async (dir) => {
    const sk = 'sk-' + 'a'.repeat(28);
    const gh = 'ghp_' + 'b'.repeat(34);
    const bearer = 'c'.repeat(24);
    const pw = 'supersecretpw';
    const keyHeader = '-----BEGIN ' + 'PRIVATE KEY-----';

    await writeFile(join(dir, 'cfg.ts'), 'export const cfg = 1;\n');
    await writeFile(join(dir, 'inline.ts'), 'export const x = 0;\n');
    const before = await capture(dir);

    await writeFile(join(dir, 'cfg.ts'), `${keyHeader}\nMIIEvQIBADANBgkqhkiG9w0BAQ\n`);
    await writeFile(
      join(dir, 'inline.ts'),
      [
        `const a = "${sk}";`,
        `const b = "${gh}";`,
        `const auth = "Bearer ${bearer}";`,
        `const password = "${pw}";`,
      ].join('\n'),
    );
    const after = await capture(dir);
    const res = compare(before, after);

    assert.ok(!res.files.includes('cfg.ts'));
    assert.ok(res.files.includes('inline.ts'));
    assert.ok(res.warn);
    assert.ok(!res.diff.includes(sk));
    assert.ok(!res.diff.includes(gh));
    assert.ok(!res.diff.includes(bearer));
    assert.ok(!res.diff.includes(pw));
    assert.ok(!res.diff.includes(keyHeader));
    assert.ok(res.diff.includes('[REDACTED]'));
    assert.ok(!JSON.stringify(after).includes(sk));
  });
});

test('skips binary, symlinked, and oversized replacements without claiming deletes', async () => {
  await withTmp(async (dir) => {
    await writeFile(join(dir, 'a.txt'), 'alpha\n');
    await writeFile(join(dir, 'b.txt'), 'beta\n');
    await writeFile(join(dir, 'c.txt'), 'gamma\n');
    await writeFile(join(dir, 'target.txt'), 'target\n');
    await writeFile(join(dir, 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    const before = await capture(dir);
    assert.equal(Object.hasOwn(before.files, 'img.png'), false);

    await writeFile(join(dir, 'a.txt'), Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(join(dir, 'b.txt'), 'x'.repeat(257 * 1024));
    await rm(join(dir, 'c.txt'));
    await symlink(join(dir, 'target.txt'), join(dir, 'c.txt'));
    const after = await capture(dir);
    const res = compare(before, after);

    assert.deepEqual(res.files, []);
    assert.ok(res.warn);
    assert.ok(res.warn.includes('not marked deleted'));
  });
});

test('enforces total memory cap and 80KB UTF-8 diff cap', async () => {
  await withTmp(async (dir) => {
    const chunk = 'a'.repeat(250 * 1024);
    for (let i = 0; i < 36; i++) {
      await writeFile(join(dir, `f${String(i).padStart(2, '0')}.txt`), chunk);
    }
    const capped = await capture(dir);
    assert.equal(capped.truncated, true);
    assert.ok(capped.bytes <= 8 * 1024 * 1024);
    assert.ok(capped.warnings.some((w) => w.includes('memory limit')));
  });

  await withTmp(async (dir) => {
    await writeFile(join(dir, 'big.txt'), 'é\n'.repeat(30000));
    const before = await capture(dir);
    await writeFile(join(dir, 'big.txt'), 'ü\n'.repeat(30000));
    const after = await capture(dir);
    const res = compare(before, after);

    assert.deepEqual(res.files, ['big.txt']);
    assert.ok(Buffer.byteLength(res.diff, 'utf8') <= 80 * 1024);
    assert.ok(res.warn?.includes('80KB'));
  });
});

test('handles ambiguous truncation, skipped baseline files, and missing root', () => {
  const before: Frame = {
    files: { 'a.ts': '1\n', 'b.ts': '2\n' },
    skipped: ['later.ts'],
    truncated: false,
    warnings: [],
    bytes: 4,
    redacted: 0,
  };
  const after: Frame = {
    files: { 'a.ts': '1\n', 'later.ts': 'new\n' },
    skipped: [],
    truncated: true,
    warnings: ['file count limit reached'],
    bytes: 6,
    redacted: 0,
  };
  const res = compare(before, after);

  assert.deepEqual(res.files, []);
  assert.equal(res.diff, '');
  assert.ok(res.warn?.includes('deletions omitted'));
  assert.ok(res.warn?.includes('omitted from additions'));
});

test('missing root returns empty truncated frame without throwing', async () => {
  const missing = join(tmpdir(), `orkestra-missing-${Date.now()}-${Math.random()}`);
  const frame = await capture(missing);
  assert.deepEqual(Object.keys(frame.files), []);
  assert.equal(frame.truncated, true);
  assert.ok(frame.warnings.length > 0);
});

test('warns on secret keys and redactions only for changed files', async () => {
  await withTmp(async (dir) => {
    const keyHeader = '-----BEGIN ' + 'PRIVATE KEY-----';
    const sk = 'sk-' + 'a'.repeat(28);
    const sk2 = 'sk-' + 'b'.repeat(28);

    await writeFile(join(dir, 'fixture.ts'), `${keyHeader}\nMIIEvQIBADANBgkqhkiG9w0BAQ\n`);
    await writeFile(join(dir, 'tok.ts'), `const k = "${sk}";\n`);
    await writeFile(join(dir, 'ok.ts'), 'export const v = 1;\n');
    const before = await capture(dir);

    await writeFile(join(dir, 'ok.ts'), 'export const v = 2;\n');
    const afterNormal = await capture(dir);
    const resNormal = compare(before, afterNormal);
    assert.deepEqual(resNormal.files, ['ok.ts']);
    assert.equal(resNormal.warn, undefined);

    await writeFile(join(dir, 'fixture.ts'), `${keyHeader}\nMIIEvQIBADANBgkqhkiG9w0BAQ\nextra\n`);
    const afterKey = await capture(dir);
    const resKey = compare(afterNormal, afterKey);
    assert.ok(resKey.warn?.includes('secret key file(s) skipped'));

    await writeFile(join(dir, 'tok.ts'), `const k = "${sk}";\nconst k2 = "${sk2}";\n`);
    const afterTok = await capture(dir);
    const resTok = compare(afterKey, afterTok);
    assert.deepEqual(resTok.files, ['tok.ts']);
    assert.ok(resTok.warn?.includes('redacted secret-like token(s)'));
    assert.ok(!resTok.diff.includes(sk));
    assert.ok(!resTok.diff.includes(sk2));
    assert.ok(resTok.diff.includes('[REDACTED]'));
  });
});
