import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import RunGroups, { filterRuns, groupRunsByProject, selectPinnedRuns, sortRunsActiveFirst } from './RunGroups';
import type { Project } from './types';
import { label, projectKey, projectKind, projectTitle, safeBasename, type ExternalRun } from './view';

function makeRun(overrides: Partial<ExternalRun> = {}): ExternalRun {
  const start = overrides.start ?? 1_700_000_000_000;
  return {
    id: overrides.id ?? 'run-1',
    name: overrides.name ?? 'efficiency',
    project: overrides.project ?? 'external',
    model: overrides.model ?? 'helium',
    effort: overrides.effort ?? 'medium',
    mode: overrides.mode ?? 'plan',
    status: overrides.status ?? 'success',
    start,
    end: overrides.end === undefined ? start + 10_000 : overrides.end,
    usage: overrides.usage ?? { input: 100, output: 50, thinking: 10, cached: 5, total: 160 },
    events: overrides.events ?? [],
    report: overrides.report ?? '',
    files: overrides.files ?? [],
    diff: overrides.diff ?? '',
    source: overrides.source ?? 'external',
    ...(overrides.projectLabel !== undefined ? { projectLabel: overrides.projectLabel } : {}),
    ...(overrides.lastActivity !== undefined ? { lastActivity: overrides.lastActivity } : {}),
    ...(overrides.warn !== undefined ? { warn: overrides.warn } : {}),
  };
}

const projects: Project[] = [
  { id: 'proj-1', name: 'Orkestra Studio', path: '/tmp/orkestra-studio' },
  { id: 'proj-2', name: 'Night Shift', path: '/tmp/night-shift' },
];

describe('label safe descriptive titles', () => {
  it('expands known slugs and keeps studio task titles verbatim', () => {
    assert.equal(label(makeRun({ name: 'efficiency' })), 'Compare worker efficiency');
    assert.equal(label(makeRun({ name: 'pm-policy' })), 'Update manager delegation policy');
    assert.equal(label(makeRun({ name: 'chat-ui' })), 'Build manager chat interface');
    assert.equal(label(makeRun({ name: 'studio-analytics' })), 'Usage analytics');
    assert.equal(label(makeRun({ source: 'studio', name: 'Fix sidebar spacing' })), 'Fix sidebar spacing');
    assert.equal(label(makeRun({ name: 'fix-login-bug' })), 'Fix login bug');
  });

  it('never leaks prompts, paths, secrets, or sensitive filenames and summarizes actions/extensions', () => {
    const promptRun = makeRun({
      name: 'please-read-my-private-billing-document-and-summarize-every-single-line-item-for-the-quarter',
      mode: 'edit',
      events: ['edit_file done', 'write_file done'],
      files: ['App.tsx', 'view.ts', 'creds.env', 'server.key'],
    });
    const promptLabel = label(promptRun);
    assert.equal(promptLabel, 'Edit 2 .ts/.tsx files');
    assert.equal(promptLabel.includes('billing'), false);
    assert.equal(promptLabel.includes('creds.env'), false);
    assert.equal(promptLabel.includes('server.key'), false);

    const pathRun = makeRun({
      name: '/Users/alice/secret-project/notes',
      mode: 'plan',
      events: ['read_file done'],
      files: ['secret.env'],
    });
    const pathLabel = label(pathRun);
    assert.equal(pathLabel, 'Review workspace files');
    assert.equal(pathLabel.includes('/Users'), false);
    assert.equal(pathLabel.includes('secret'), false);

    const tokenRun = makeRun({
      name: 'sk-1234567890abcdefghijklmnop',
      mode: 'plan',
      events: ['run_command done'],
      files: [],
    });
    assert.equal(label(tokenRun), 'Run checks and commands');
    assert.equal(label(tokenRun).includes('sk-1234'), false);
  });

  it('keeps long descriptive names truncated on a word boundary and counts nested file paths', () => {
    assert.equal(
      label(makeRun({ name: 'Fix folder picker overlap with built-in Playground', mode: 'edit', files: ['lib/a.ts'] })),
      'Fix folder picker overlap with built in playground',
    );

    const longTitle = label(makeRun({
      name: 'Fix folder picker overlap with built-in Playground dialog layout issues',
      mode: 'edit',
      events: ['edit_file done'],
      files: ['lib/a.ts'],
    }));
    assert.equal(longTitle, 'Fix folder picker overlap with built in playground dialog…');
    assert.equal(longTitle.startsWith('Edit '), false);
    assert.ok(longTitle.length <= 60);

    const nestedFilesRun = makeRun({
      name: 'task',
      mode: 'edit',
      events: ['edit_file done'],
      files: ['lib/a.ts', 'lib\\b.test.ts', 'server.ts', 'secrets/.env', 'lib/'],
    });
    assert.equal(label(nestedFilesRun), 'Edit 3 .ts files');

    const urlRun = makeRun({
      name: 'https://example.com/issue',
      mode: 'plan',
      events: ['search_web done'],
      files: [],
    });
    assert.equal(label(urlRun), 'Research web references');
    assert.equal(label(urlRun).includes('example.com'), false);

    const relPathRun = makeRun({
      name: 'fix/lib/view.ts',
      mode: 'edit',
      events: ['edit_file done'],
      files: ['lib/view.ts'],
    });
    assert.equal(label(relPathRun), 'Edit 1 .ts file');
  });
});

describe('project grouping and sorting helpers', () => {
  it('sanitizes projectLabel basenames and groups managed projects and CLI directories cleanly', () => {
    assert.equal(safeBasename('Orkestra-Studio'), 'Orkestra-Studio');
    assert.equal(safeBasename('/Users/alice/foo'), undefined);
    assert.equal(safeBasename('C:\\work\\foo'), undefined);
    assert.equal(safeBasename('..'), undefined);

    const managed = makeRun({ id: 'm1', project: 'proj-1', source: 'studio', status: 'success', start: 200, end: 210 });
    const cliDirA = makeRun({ id: 'c1', project: 'external', projectLabel: 'alpha-repo', status: 'running', end: null, start: 100, lastActivity: 500 });
    const cliDirA2 = makeRun({ id: 'c2', project: 'external', projectLabel: 'alpha-repo', status: 'failed', start: 150, end: 160 });
    const cliFallback = makeRun({ id: 'c3', project: 'external', status: 'success', start: 300, end: 310 });

    assert.equal(projectKey(managed), 'proj-1');
    assert.equal(projectTitle(managed, projects), 'Orkestra Studio');
    assert.equal(projectKind(managed, projects), 'managed');

    assert.equal(projectKey(cliDirA), 'extdir:alpha-repo');
    assert.equal(projectTitle(cliDirA, projects), 'alpha-repo');
    assert.equal(projectKind(cliDirA, projects), 'folder');

    assert.equal(projectKey(cliFallback), 'external');
    assert.equal(projectTitle(cliFallback, projects), 'CLI runs');
    assert.equal(projectKind(cliFallback, projects), 'external');

    const grouped = groupRunsByProject([managed, cliDirA, cliDirA2, cliFallback], projects);
    assert.equal(grouped.length, 3);
    // Group with active running run sorts first.
    assert.equal(grouped[0]?.key, 'extdir:alpha-repo');
    assert.equal(grouped[0]?.total, 2);
    assert.equal(grouped[0]?.activeCount, 1);
    assert.equal(grouped[0]?.issueCount, 1);
    assert.equal(grouped[0]?.runs[0]?.id, 'c1');
    assert.equal(grouped[0]?.latest, 500);
    // Remaining groups sorted by latest activity desc.
    assert.equal(grouped[1]?.key, 'external');
    assert.equal(grouped[2]?.key, 'proj-1');
  });

  it('sorts running before queued before completed and filters by status/query', () => {
    const done = makeRun({ id: 'd1', name: 'chat-ui', status: 'success', start: 900, lastActivity: 950 });
    const queued = makeRun({ id: 'q1', name: 'pm-policy', status: 'queued', end: null, start: 100 });
    const running = makeRun({ id: 'r1', name: 'efficiency', status: 'running', end: null, start: 50, projectLabel: 'tooling' });

    const sorted = sortRunsActiveFirst([done, queued, running]);
    assert.deepEqual(sorted.map((r) => r.id), ['r1', 'q1', 'd1']);

    assert.deepEqual(filterRuns([done, queued, running], projects, '', 'running').map((r) => r.id), ['r1']);
    assert.deepEqual(filterRuns([done, queued, running], projects, 'delegation policy', 'all').map((r) => r.id), ['q1']);
    assert.deepEqual(filterRuns([done, queued, running], projects, 'tooling', 'all').map((r) => r.id), ['r1']);
  });

  it('selects pinned runs sorted by start desc without mutating input', () => {
    const a = makeRun({ id: 'a', start: 100 });
    const b = makeRun({ id: 'b', start: 300 });
    const c = makeRun({ id: 'c', start: 200 });
    const d = makeRun({ id: 'd', start: 300 });
    const input = [a, b, c, d];

    assert.deepEqual(selectPinnedRuns(input, undefined), []);
    assert.deepEqual(selectPinnedRuns(input, new Set()), []);
    assert.deepEqual(selectPinnedRuns(input, new Set(['missing'])), []);
    assert.deepEqual(
      selectPinnedRuns(input, new Set(['a', 'b', 'd', 'missing'])).map((r) => r.id),
      ['d', 'b', 'a'],
    );
    assert.deepEqual(input.map((r) => r.id), ['a', 'b', 'c', 'd']);
  });

  it('renders Pinned group first with pin/remove actions and no nested buttons', () => {
    const pinnedDone = makeRun({ id: 'p1', project: 'proj-1', source: 'studio', name: 'Pinned finished', status: 'success', start: 500 });
    const activeRun = makeRun({ id: 'a1', project: 'proj-1', source: 'studio', name: 'Live task', status: 'running', end: null, start: 600 });
    const otherRun = makeRun({ id: 'u1', project: 'proj-2', source: 'studio', name: 'Other finished', status: 'success', start: 400 });

    const html = renderToStaticMarkup(
      createElement(RunGroups, {
        runs: [pinnedDone, activeRun, otherRun],
        projects,
        inspect: () => {},
        pinned: new Set(['p1']),
        onPin: () => {},
        onRemove: () => {},
      }),
    );

    const pinnedIdx = html.indexOf('>Pinned<');
    const projIdx = html.indexOf('>Orkestra Studio<');
    assert.ok(pinnedIdx >= 0, 'Pinned group missing');
    assert.ok(projIdx > pinnedIdx, 'Pinned group should render before project groups');
    assert.ok(html.includes('aria-pressed="true"'));
    assert.ok(html.includes('aria-label="Unpin run"'));
    assert.ok(html.includes('aria-label="Pin run"'));
    assert.equal((html.match(/aria-label="Remove run"/g) || []).length, 3);
    assert.equal((html.match(/aria-label="Unpin run"/g) || []).length, 2);

    // Ensure no nested <button> inside <button>
    let depth = 0;
    for (const token of html.matchAll(/<\/?button\b/g)) {
      if (token[0] === '<button') {
        depth++;
        assert.equal(depth, 1, 'Found nested <button> inside <button>');
      } else {
        depth--;
      }
    }
    assert.equal(depth, 0);

    const noMatchHtml = renderToStaticMarkup(
      createElement(RunGroups, {
        runs: [otherRun],
        projects,
        inspect: () => {},
        pinned: new Set(['p1']),
        onPin: () => {},
      }),
    );
    assert.equal(noMatchHtml.includes('>Pinned<'), false);
  });
});
