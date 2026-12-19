import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Analytics from './Analytics';
import WorkerEfficiencyLab from './WorkerEfficiencyLab';
import { DAY_MS } from './workerEfficiency';
import type { Project, Run, Usage } from './types';

const NOW = 100 * DAY_MS;

function makeUsage(overrides: Partial<Usage> = {}): Usage {
  return {
    input: 6000,
    output: 3000,
    thinking: 1000,
    cached: 0,
    total: 10_000,
    ...overrides,
  };
}

function makeRun(overrides: Partial<Run> = {}): Run {
  const start = overrides.start ?? NOW - DAY_MS - 30_000;
  const end = overrides.end === undefined ? start + 30_000 : overrides.end;
  return {
    id: 'run-1',
    name: 'Ship widget',
    project: 'p1',
    model: 'helium',
    effort: 'medium',
    mode: 'edit',
    status: 'success',
    start,
    end,
    usage: makeUsage(),
    events: [],
    report: '',
    files: [],
    diff: '',
    source: 'studio',
    ...overrides,
  };
}

const PROJECTS: Project[] = [
  { id: 'p1', name: 'Studio', path: '/tmp/studio' },
];

test('WorkerEfficiencyLab renders collapsed by default with compact summary and accessible toggle', () => {
  const runs: Run[] = [
    makeRun({ id: 'c1', status: 'success', usage: makeUsage({ total: 10_000, input: 10_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'c2', status: 'failed', usage: makeUsage({ total: 5_000, input: 5_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'p1', start: NOW - 9 * DAY_MS, status: 'success', usage: makeUsage({ total: 8_000, input: 8_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'live', status: 'running', end: null, start: NOW - 5_000 }),
  ];

  const html = renderToStaticMarkup(
    createElement(WorkerEfficiencyLab, {
      runs,
      projects: PROJECTS,
      inspect: () => {},
      now: NOW,
    }),
  );

  assert.match(html, /aria-label="Worker efficiency lab"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /7d vs prior 7d/);
  assert.match(html, /2 finished/);
  assert.match(html, /50% ok/);
  assert.match(html, /15k tok\/ok/);
  assert.match(html, /Small sample/);
  assert.match(html, /\[data-theme=&#x27;dark&#x27;\] \.wel-root|\[data-theme='dark'\] \.wel-root/);
  assert.doesNotMatch(html, /class="wel-table"/);
});

test('WorkerEfficiencyLab expanded view renders controls, units, caveats, and cohort breakdown', () => {
  const runs: Run[] = [
    makeRun({ id: 'c1', effort: 'medium', status: 'success', usage: makeUsage({ total: 10_000, input: 10_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'c2', effort: 'medium', status: 'failed', usage: makeUsage({ total: 6_000, input: 6_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'c3', effort: 'high', status: 'success', usage: makeUsage({ total: 20_000, input: 20_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'p1', effort: 'medium', start: NOW - 9 * DAY_MS, status: 'success', usage: makeUsage({ total: 12_000, input: 12_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'q1', status: 'queued', end: null, start: NOW - 10_000 }),
  ];

  const html = renderToStaticMarkup(
    createElement(WorkerEfficiencyLab, {
      runs,
      projects: PROJECTS,
      inspect: () => {},
      defaultExpanded: true,
      now: NOW,
    }),
  );

  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /Last 7d vs prior 7d/);
  assert.match(html, /Last 30d vs prior 30d/);
  assert.match(html, /<select[^>]*id="[^"]+"/);
  assert.match(html, /Studio \(5\)/);
  assert.match(html, /1 in-flight excluded/);
  assert.match(html, /Small sample/);
  assert.match(html, /Do extra Helium tokens improve outcomes\?/);
  assert.match(html, /Helium Medium → High/);
  assert.match(html, /incl\. 6k non-ok/);
  assert.match(html, /−50 pp/);
  assert.match(html, /Tokens \/ ok \(incl\. failed\)/);
  assert.match(html, /aria-label="Inspect contributing runs for Helium Medium"/);
});

test('WorkerEfficiencyLab labels missing usage, partial usage, and zero denominator honestly', () => {
  const missingUsage: Usage = {
    input: Number.NaN,
    output: 0,
    thinking: 0,
    cached: 0,
    total: Number.NaN,
  };
  const runs: Run[] = [
    makeRun({ id: 'm1', effort: 'low', status: 'success', usage: missingUsage }),
    makeRun({ id: 'z1', effort: 'high', status: 'failed', usage: makeUsage({ total: 9_000, input: 9_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'p1', effort: 'xhigh', status: 'success', usage: makeUsage({ total: 8_000, input: 8_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'p2', effort: 'xhigh', status: 'failed', usage: missingUsage }),
  ];

  const html = renderToStaticMarkup(
    createElement(WorkerEfficiencyLab, {
      runs,
      projects: PROJECTS,
      inspect: () => {},
      defaultExpanded: true,
      now: NOW,
    }),
  );

  assert.match(html, /Missing usage/);
  assert.match(html, /0 succeeded · 9k spent/);
  assert.match(html, /8k\*/);
  assert.match(html, /1 missing/);
});

test('WorkerEfficiencyLab shows honest empty state when no finished runs exist in window', () => {
  const html = renderToStaticMarkup(
    createElement(WorkerEfficiencyLab, {
      runs: [makeRun({ id: 'live', status: 'running', end: null, start: NOW - 5_000 })],
      projects: PROJECTS,
      inspect: () => {},
      defaultExpanded: true,
      now: NOW,
    }),
  );

  assert.match(html, /No finished runs in this window/);
  assert.match(html, /1 in-flight run is excluded/);
});

test('Analytics keeps existing sections intact alongside WorkerEfficiencyLab', () => {
  const runs: Run[] = [
    makeRun({ id: 'a1', name: 'Alpha task', status: 'success', start: Date.now() - 60_000, end: Date.now() - 30_000 }),
  ];

  const html = renderToStaticMarkup(
    createElement(Analytics, {
      runs,
      projects: PROJECTS,
      inspect: () => {},
    }),
  );

  assert.match(html, /aria-label="Run analytics"/);
  assert.match(html, /Terminal runs only/);
  assert.match(html, /Worker efficiency lab/);
  assert.match(html, /Token usage/);
  assert.match(html, /Model &amp; effort/);
  assert.match(html, /Alpha task/);
  assert.match(html, /Inspect/);
});

test('Analytics still works without optional projects prop', () => {
  const html = renderToStaticMarkup(
    createElement(Analytics, {
      runs: [],
      inspect: () => {},
    }),
  );

  assert.match(html, /Worker efficiency lab/);
  assert.match(html, /No terminal runs yet/);
});
