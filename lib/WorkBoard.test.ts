import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Board from './Board';
import {
  STALE_RUNNING_MS,
  buildWorkBoardModel,
  formatDurationMs,
  formatRelativeTime,
  formatTokensCompact,
  getRunActivity,
  runDurationMs,
  type BoardRun,
} from './WorkBoardModel';
import type { Project, Task } from './types';

const NOW = 1_760_000_000_000;

const PROJECTS: Project[] = [
  { id: 'p-alpha', name: 'Alpha', path: '/tmp/alpha' },
  { id: 'p-beta', name: 'Beta', path: '/tmp/beta' },
];

function makeRun(overrides: Partial<BoardRun> & Pick<BoardRun, 'id' | 'name' | 'project' | 'status'>): BoardRun {
  return {
    model: 'helium',
    effort: 'high',
    mode: 'edit',
    start: NOW - 60_000,
    end: null,
    usage: { input: 1000, output: 500, thinking: 100, cached: 0, total: 1600 },
    events: [],
    report: '',
    files: [],
    diff: '',
    source: 'studio',
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> & Pick<Task, 'id' | 'project' | 'title' | 'stage'>): Task {
  return {
    description: '',
    ...overrides,
  };
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

test('getRunActivity prefers latest valid epoch among lastActivity, end, and start', () => {
  const withLastActivity = makeRun({
    id: 'r1',
    name: 'Active',
    project: 'p-alpha',
    status: 'running',
    start: 1_000,
    end: null,
    lastActivity: 5_000,
  });
  assert.equal(getRunActivity(withLastActivity), 5_000);

  const withEndLater = makeRun({
    id: 'r2',
    name: 'Done',
    project: 'p-alpha',
    status: 'success',
    start: 1_000,
    end: 8_000,
    lastActivity: 5_000,
  });
  assert.equal(getRunActivity(withEndLater), 8_000);

  const withInvalidActivity = makeRun({
    id: 'r3',
    name: 'Fallback',
    project: 'p-alpha',
    status: 'running',
    start: 2_500,
    end: null,
    lastActivity: Number.NaN,
  });
  assert.equal(getRunActivity(withInvalidActivity), 2_500);
});

test('buildWorkBoardModel deduplicates tasks and prioritizes active and failed tasks within stages', () => {
  const runs: BoardRun[] = [
    makeRun({ id: 'r-run-new', name: 'New running', project: 'p-alpha', status: 'running', start: NOW - 10_000, lastActivity: NOW - 2_000 }),
    makeRun({ id: 'r-run-old', name: 'Old running', project: 'p-alpha', status: 'running', start: NOW - 90_000, lastActivity: NOW - 30_000 }),
    makeRun({ id: 'r-queued', name: 'Queued', project: 'p-alpha', status: 'queued', start: NOW - 20_000 }),
    makeRun({ id: 'r-failed', name: 'Failed', project: 'p-alpha', status: 'failed', start: NOW - 50_000, end: NOW - 40_000 }),
    makeRun({ id: 'r-ok', name: 'Completed', project: 'p-alpha', status: 'success', start: NOW - 80_000, end: NOW - 70_000 }),
  ];

  const tasks: Task[] = [
    makeTask({ id: 't-dup', project: 'p-alpha', title: 'Old duplicate title', stage: 'ready' }),
    makeTask({ id: 't-dup', project: 'p-alpha', title: 'Latest duplicate title', stage: 'ready' }),
    makeTask({ id: 't-ok', project: 'p-alpha', title: 'Finished earlier', stage: 'doing', runId: 'r-ok' }),
    makeTask({ id: 't-queued', project: 'p-alpha', title: 'Queued task', stage: 'doing', runId: 'r-queued' }),
    makeTask({ id: 't-run-old', project: 'p-alpha', title: 'Older running task', stage: 'doing', runId: 'r-run-old' }),
    makeTask({ id: 't-run-new', project: 'p-alpha', title: 'Newest running task', stage: 'doing', runId: 'r-run-new' }),
    makeTask({ id: 't-failed', project: 'p-alpha', title: 'Returned failed task', stage: 'ready', runId: 'r-failed' }),
    makeTask({ id: 't-done', project: 'p-alpha', title: 'Shipped task', stage: 'done', runId: 'r-ok' }),
  ];

  const model = buildWorkBoardModel({
    tasks,
    projects: PROJECTS,
    runs,
    project: 'p-alpha',
    now: NOW,
  });

  // Deduplicated count: 7 unique tasks, latest title kept.
  assert.equal(model.metrics.totalTasks, 7);
  const dupTasks = model.grouped.ready.filter((c) => c.task.id === 't-dup');
  assert.equal(dupTasks.length, 1);
  assert.equal(dupTasks[0].task.title, 'Latest duplicate title');

  // Doing prioritizes newest running -> older running -> queued -> success.
  assert.deepEqual(
    model.grouped.doing.map((c) => c.task.id),
    ['t-run-new', 't-run-old', 't-queued', 't-ok']
  );

  // Failed task returned to Ready surfaces before unrun task and flags returnedToReady.
  assert.deepEqual(
    model.grouped.ready.map((c) => c.task.id),
    ['t-failed', 't-dup']
  );
  assert.equal(model.grouped.ready[0].returnedToReady, true);
  assert.equal(model.grouped.ready[0].needsAttention, true);
  assert.equal(model.stageCounts.ready.failed, 1);
  assert.equal(model.stageCounts.doing.active, 3);
});

test('surfaces only unlinked studio runs scoped to project and excludes linked or external runs', () => {
  const runs: BoardRun[] = [
    makeRun({ id: 'r-linked-alpha', name: 'Linked Alpha', project: 'p-alpha', status: 'running' }),
    makeRun({ id: 'r-linked-beta', name: 'Linked Beta', project: 'p-beta', status: 'failed' }),
    makeRun({ id: 'r-unlinked-fail', name: 'Ad-hoc fail', project: 'p-alpha', status: 'failed', start: NOW - 40_000, end: NOW - 35_000 }),
    makeRun({ id: 'r-unlinked-run', name: 'Ad-hoc active', project: 'p-alpha', status: 'running', start: NOW - 15_000, lastActivity: NOW - 1_000 }),
    makeRun({ id: 'r-unlinked-done', name: 'Ad-hoc done', project: 'p-alpha', status: 'success', start: NOW - 90_000, end: NOW - 80_000 }),
    makeRun({ id: 'r-unlinked-beta', name: 'Beta ad-hoc', project: 'p-beta', status: 'running' }),
    makeRun({ id: 'r-external', name: 'Imported CLI run', project: 'p-alpha', status: 'success', source: 'external' }),
  ];

  const tasks: Task[] = [
    makeTask({ id: 't-a', project: 'p-alpha', title: 'Alpha task', stage: 'doing', runId: 'r-linked-alpha' }),
    makeTask({ id: 't-b', project: 'p-beta', title: 'Beta task', stage: 'ready', runId: 'r-linked-beta' }),
  ];

  const model = buildWorkBoardModel({
    tasks,
    projects: PROJECTS,
    runs,
    project: 'p-alpha',
    filter: 'failed',
    now: NOW,
  });

  // Even when filtered to "failed", linked alpha run is NOT treated as unlinked.
  assert.deepEqual(
    model.allUnlinkedRuns.map((item) => item.run.id),
    ['r-unlinked-run', 'r-unlinked-fail', 'r-unlinked-done']
  );
  // Filtered unlinked list shows only failed unlinked run.
  assert.deepEqual(
    model.unlinkedRuns.map((item) => item.run.id),
    ['r-unlinked-fail']
  );
  // External runs never appear in managed runs metrics or list.
  assert.equal(model.allUnlinkedRuns.some((item) => item.run.id === 'r-external'), false);
  // Unlinked runs never enter editable task columns.
  assert.equal(model.scopedTasks.length, 1);
  assert.equal(model.metrics.unlinkedTotal, 3);
  assert.equal(model.metrics.unlinkedActive, 1);
  assert.equal(model.metrics.unlinkedFailed, 1);
});

test('computes server-synced progress percentages bounded to 100%', () => {
  const runs: BoardRun[] = [
    makeRun({ id: 'r-done', name: 'Done', project: 'p-alpha', status: 'success', end: NOW - 10_000 }),
    makeRun({ id: 'r-fail', name: 'Fail', project: 'p-alpha', status: 'failed', end: NOW - 5_000 }),
    makeRun({ id: 'r-run', name: 'Run', project: 'p-alpha', status: 'running', start: NOW - STALE_RUNNING_MS - 1_000 }),
  ];

  const tasks: Task[] = [
    makeTask({ id: 't1', project: 'p-alpha', title: 'Done 1', stage: 'done', runId: 'r-done' }),
    makeTask({ id: 't2', project: 'p-alpha', title: 'Done 2', stage: 'done' }),
    makeTask({ id: 't3', project: 'p-alpha', title: 'Active stale', stage: 'doing', runId: 'r-run' }),
    makeTask({ id: 't4', project: 'p-alpha', title: 'Failed ready', stage: 'ready', runId: 'r-fail' }),
    makeTask({ id: 't5', project: 'p-alpha', title: 'Queued backlog', stage: 'backlog' }),
    makeTask({ id: 't6', project: 'p-alpha', title: 'Backlog 2', stage: 'backlog' }),
  ];

  const model = buildWorkBoardModel({
    tasks,
    projects: PROJECTS,
    runs,
    project: '',
    now: NOW,
  });

  assert.equal(model.metrics.totalTasks, 6);
  assert.equal(model.metrics.doneTasks, 2);
  assert.equal(model.metrics.completionPct, 33);
  assert.ok(
    model.metrics.completionPct + model.metrics.activePct + model.metrics.failedPct <= 100
  );
  assert.equal(model.grouped.doing[0].needsAttention, true);
  assert.equal(model.metrics.completedRuns, 1);
  assert.equal(model.metrics.failedRuns, 1);
  assert.equal(model.metrics.runningRuns, 1);

  const emptyModel = buildWorkBoardModel({
    tasks: [],
    projects: PROJECTS,
    runs: [],
    project: '',
    now: NOW,
  });
  assert.equal(emptyModel.metrics.completionPct, 0);
  assert.equal(emptyModel.hasActiveRuns, false);
});

test('formats tokens, durations, and relative activity deterministically', () => {
  assert.equal(formatTokensCompact(0), '0');
  assert.equal(formatTokensCompact(850), '850');
  assert.equal(formatTokensCompact(1500), '1.5k');
  assert.equal(formatTokensCompact(12_400), '12k');
  assert.equal(formatTokensCompact(2_400_000), '2.4M');

  assert.equal(formatDurationMs(0), '0s');
  assert.equal(formatDurationMs(45_000), '45s');
  assert.equal(formatDurationMs(120_000), '2m');
  assert.equal(formatDurationMs(125_000), '2m 5s');
  assert.equal(formatDurationMs(3_720_000), '1h 2m');

  assert.equal(formatRelativeTime(NOW - 5_000, NOW), 'just now');
  assert.equal(formatRelativeTime(NOW - 32_000, NOW), '32s ago');
  assert.equal(formatRelativeTime(NOW - 5 * 60_000, NOW), '5m ago');
  assert.equal(formatRelativeTime(NOW - 3 * 3_600_000, NOW), '3h ago');
  assert.equal(formatRelativeTime(NOW - 2 * 86_400_000, NOW), '2d ago');
  assert.equal(formatRelativeTime(0, NOW), '');

  assert.equal(
    runDurationMs(makeRun({ id: 'q', name: 'Q', project: 'p-alpha', status: 'queued' }), NOW),
    0
  );
  assert.equal(
    runDurationMs(makeRun({ id: 'r', name: 'R', project: 'p-alpha', status: 'running', start: NOW - 15_000 }), NOW),
    15_000
  );
});

test('renders Board with optional inspect prop, distinct unlinked runs, no duplicates, and empty states', () => {
  const runs: BoardRun[] = [
    makeRun({ id: 'r-run', name: 'Live run', project: 'p-alpha', status: 'running', start: NOW - 30_000 }),
    makeRun({ id: 'r-fail', name: 'Failed run', project: 'p-alpha', status: 'failed', start: NOW - 60_000, end: NOW - 45_000 }),
    makeRun({ id: 'r-done', name: 'Done run', project: 'p-alpha', status: 'success', start: NOW - 90_000, end: NOW - 70_000 }),
    makeRun({ id: 'r-unlinked', name: 'Standalone studio run', project: 'p-alpha', status: 'running', start: NOW - 20_000 }),
  ];

  const tasks: Task[] = [
    makeTask({ id: 't-dup', project: 'p-alpha', title: 'Unique card', stage: 'backlog' }),
    makeTask({ id: 't-dup', project: 'p-alpha', title: 'Unique card', stage: 'backlog' }),
    makeTask({ id: 't-run', project: 'p-alpha', title: 'Running task', stage: 'doing', runId: 'r-run' }),
    makeTask({ id: 't-fail', project: 'p-alpha', title: 'Failed task', stage: 'ready', runId: 'r-fail' }),
    makeTask({ id: 't-done', project: 'p-alpha', title: 'Done task', stage: 'done', runId: 'r-done' }),
  ];

  const noopAsync = async () => {};
  const noop = () => {};

  const withInspect = renderToStaticMarkup(
    createElement(Board, {
      tasks,
      projects: PROJECTS,
      runs,
      project: 'p-alpha',
      save: noopAsync,
      remove: noopAsync,
      launch: noop,
      inspect: noop,
    })
  );

  // Progress bar shows 1/4 done (25%).
  assert.match(withInspect, /role="progressbar"/);
  assert.match(withInspect, /aria-valuenow="25"/);
  assert.match(withInspect, /1\/4 done/);

  // Deduplicated task renders exactly once.
  assert.equal(countOccurrences(withInspect, 'data-task-id="t-dup"'), 1);

  // Active task hides Launch button; failed task returned to Ready shows Retry.
  assert.equal(withInspect.includes('Launch worker for Running task'), false);
  assert.equal(withInspect.includes('Retry worker for Failed task'), true);
  assert.equal(withInspect.includes('Returned to Ready after failed run'), true);

  // Inspect actions render when inspect prop is provided.
  assert.equal(withInspect.includes('Inspect run for Running task: Running'), true);
  assert.equal(withInspect.includes('Inspect managed run Standalone studio run: Running'), true);
  assert.equal(withInspect.includes('Unlinked · read-only'), true);
  assert.equal(withInspect.includes('data-unlinked-run-id="r-unlinked"'), true);
  assert.equal(withInspect.includes('data-task-id="r-unlinked"'), false);

  // Without optional inspect prop, Board still renders cleanly without inspect buttons.
  const withoutInspect = renderToStaticMarkup(
    createElement(Board, {
      tasks,
      projects: PROJECTS,
      runs,
      project: 'p-alpha',
      save: noopAsync,
      remove: noopAsync,
      launch: noop,
    })
  );
  assert.equal(withoutInspect.includes('Inspect run for'), false);
  assert.equal(withoutInspect.includes('Inspect managed run'), false);
  assert.equal(withoutInspect.includes('Standalone studio run'), true);

  // Empty states.
  const noProjects = renderToStaticMarkup(
    createElement(Board, {
      tasks: [],
      projects: [],
      runs: [],
      project: '',
      save: noopAsync,
      remove: noopAsync,
      launch: noop,
    })
  );
  assert.match(noProjects, /No managed projects yet/);

  const noTasks = renderToStaticMarkup(
    createElement(Board, {
      tasks: [],
      projects: PROJECTS,
      runs: [],
      project: 'p-alpha',
      save: noopAsync,
      remove: noopAsync,
      launch: noop,
    })
  );
  assert.match(noTasks, /Your work board is ready/);

  const missingProject = renderToStaticMarkup(
    createElement(Board, {
      tasks: [],
      projects: PROJECTS,
      runs: [],
      project: 'does-not-exist',
      save: noopAsync,
      remove: noopAsync,
      launch: noop,
    })
  );
  assert.match(missingProject, /Project not found/);
});
