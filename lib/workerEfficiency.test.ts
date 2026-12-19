import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project, Run, Usage } from './types';
import {
  ALL_PROJECTS,
  DAY_MS,
  assessSampleSize,
  computeMedian,
  computeWorkerEfficiency,
  formatDeltaLatency,
  formatDeltaPp,
  formatDeltaRuns,
  formatDeltaTokensPerSuccess,
  formatDurationSeconds,
  formatRatePercent,
  formatTokensCompact,
  parseEfficiencyUsage,
} from './workerEfficiency';

const NOW = 100 * DAY_MS;

function makeUsage(overrides: Partial<Usage> = {}): Usage {
  return {
    input: 600,
    output: 300,
    thinking: 100,
    cached: 0,
    total: 1000,
    ...overrides,
  };
}

function makeRun(overrides: Partial<Run> = {}): Run {
  const start = overrides.start ?? NOW - DAY_MS - 30_000;
  const end = overrides.end === undefined ? start + 30_000 : overrides.end;
  return {
    id: 'run-1',
    name: 'Test run',
    project: 'proj-a',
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

test('empty runs produce honest zero-denominator and no_runs states', () => {
  const report = computeWorkerEfficiency({
    runs: [],
    windowDays: 7,
    now: NOW,
  });

  assert.equal(report.overall.current.totalRuns, 0);
  assert.equal(report.overall.previous.totalRuns, 0);
  assert.equal(report.overall.current.successRate, null);
  assert.equal(report.overall.current.medianLatencySeconds, null);
  assert.equal(report.overall.current.tokensPerSuccess, null);
  assert.equal(report.overall.current.tokensPerSuccessStatus, 'no_runs');
  assert.equal(report.overall.deltas.completedRuns, 0);
  assert.equal(report.overall.deltas.successRatePp, null);
  assert.equal(report.overall.deltas.medianLatencySeconds, null);
  assert.equal(report.overall.deltas.tokensPerSuccess, null);
  assert.equal(report.overall.sampleSize.confidence, 'none');
  assert.equal(report.cohorts.length, 0);
  assert.equal(report.heliumComparisons.length, 0);
  assert.deepEqual(report.projectOptions, [
    { id: ALL_PROJECTS, label: 'All projects', totalRuns: 0 },
  ]);
});

test('window boundaries use non-overlapping half-open intervals for 7d and 30d', () => {
  const runs: Run[] = [
    makeRun({ id: 'at-now', start: NOW - 10_000, end: NOW }),
    makeRun({ id: 'cur-min', start: NOW - 7 * DAY_MS - 1000, end: NOW - 7 * DAY_MS + 1 }),
    makeRun({ id: 'seam', start: NOW - 7 * DAY_MS - 1000, end: NOW - 7 * DAY_MS }),
    makeRun({ id: 'prev-min', start: NOW - 14 * DAY_MS - 1000, end: NOW - 14 * DAY_MS + 1 }),
    makeRun({ id: 'too-old', start: NOW - 14 * DAY_MS - 1000, end: NOW - 14 * DAY_MS }),
    makeRun({ id: 'future', start: NOW - 1000, end: NOW + 1 }),
    makeRun({ id: 'no-ts', start: 0, end: null }),
  ];

  const report7 = computeWorkerEfficiency({ runs, windowDays: 7, now: NOW });
  assert.deepEqual(
    report7.overall.current.runs.map((r) => r.id),
    ['at-now', 'cur-min'],
  );
  assert.deepEqual(
    report7.overall.previous.runs.map((r) => r.id),
    ['seam', 'prev-min'],
  );
  assert.equal(report7.excludedOutOfWindowCount, 1);
  assert.equal(report7.excludedFutureCount, 1);
  assert.equal(report7.excludedNoTimestampCount, 1);

  const report30 = computeWorkerEfficiency({
    runs: [
      makeRun({ id: 'cur-30', start: NOW - 30 * DAY_MS, end: NOW - 30 * DAY_MS + 1 }),
      makeRun({ id: 'seam-30', start: NOW - 30 * DAY_MS - 10, end: NOW - 30 * DAY_MS }),
      makeRun({ id: 'prev-30', start: NOW - 60 * DAY_MS, end: NOW - 60 * DAY_MS + 1 }),
      makeRun({ id: 'old-30', start: NOW - 60 * DAY_MS - 10, end: NOW - 60 * DAY_MS }),
    ],
    windowDays: 30,
    now: NOW,
  });
  assert.deepEqual(
    report30.overall.current.runs.map((r) => r.id),
    ['cur-30'],
  );
  assert.deepEqual(
    report30.overall.previous.runs.map((r) => r.id),
    ['seam-30', 'prev-30'],
  );
  assert.equal(report30.excludedOutOfWindowCount, 1);
});

test('in-flight runs are excluded and duplicate run IDs are deduplicated', () => {
  const runs: Run[] = [
    makeRun({ id: 'dup-1', status: 'running', start: NOW - 5_000, end: null }),
    makeRun({
      id: 'dup-1',
      status: 'success',
      start: NOW - 5_000,
      end: NOW - 1_000,
      usage: makeUsage({ total: 2000, input: 1200, output: 600, thinking: 200 }),
    }),
    makeRun({
      id: 'dup-term',
      status: 'failed',
      start: NOW - 10_000,
      end: NOW - 8_000,
      usage: makeUsage({ total: 500, input: 300, output: 200, thinking: 0 }),
    }),
    makeRun({
      id: 'dup-term',
      status: 'failed',
      start: NOW - 10_000,
      end: NOW - 7_000,
      usage: makeUsage({ total: 800, input: 500, output: 300, thinking: 0 }),
    }),
    makeRun({ id: 'queued-1', status: 'queued', start: NOW - 2_000, end: null }),
    makeRun({ id: 'running-1', status: 'running', start: NOW - 1_000, end: null }),
  ];

  const report = computeWorkerEfficiency({ runs, windowDays: 7, now: NOW });
  assert.equal(report.duplicateRunsRemoved, 2);
  assert.equal(report.excludedInFlightCount, 2);
  assert.equal(report.overall.current.totalRuns, 2);
  assert.equal(report.overall.current.successCount, 1);
  assert.equal(report.overall.current.failedCount, 1);
  assert.equal(report.overall.current.knownTotalTokens, 2800);
  assert.equal(report.overall.current.tokensPerSuccess, 2800);
});

test('parseEfficiencyUsage prevents thinking/cached double counting and flags missing usage', () => {
  const withCachedExcluded = parseEfficiencyUsage({
    input: 100,
    output: 50,
    thinking: 30,
    cached: 40,
    total: 180,
  });
  assert.deepEqual(withCachedExcluded, {
    kind: 'ok',
    total: 180,
    input: 100,
    output: 50,
    thinking: 30,
    other: 0,
    cached: 40,
    thinkingFolded: false,
  });

  const foldedThinking = parseEfficiencyUsage({
    input: 100,
    output: 80,
    thinking: 50,
    cached: 0,
    total: 180,
  });
  assert.deepEqual(foldedThinking, {
    kind: 'ok',
    total: 180,
    input: 100,
    output: 30,
    thinking: 50,
    other: 0,
    cached: 0,
    thinkingFolded: true,
  });

  const withOther = parseEfficiencyUsage({
    input: 100,
    output: 50,
    thinking: 30,
    cached: 20,
    total: 200,
  });
  assert.deepEqual(withOther, {
    kind: 'ok',
    total: 200,
    input: 100,
    output: 50,
    thinking: 30,
    other: 20,
    cached: 20,
    thinkingFolded: false,
  });

  const foldedWithCached = parseEfficiencyUsage({
    input: 100,
    output: 80,
    thinking: 50,
    cached: 20,
    total: 200,
  });
  assert.deepEqual(foldedWithCached, {
    kind: 'ok',
    total: 200,
    input: 100,
    output: 30,
    thinking: 50,
    other: 20,
    cached: 20,
    thinkingFolded: true,
  });

  const derivedFromZeroTotal = parseEfficiencyUsage({
    input: 100,
    output: 80,
    thinking: 50,
    cached: 0,
    total: 0,
  });
  assert.deepEqual(derivedFromZeroTotal, {
    kind: 'ok',
    total: 180,
    input: 100,
    output: 30,
    thinking: 50,
    other: 0,
    cached: 0,
    thinkingFolded: true,
  });

  assert.equal(
    parseEfficiencyUsage({ input: 0, output: 0, thinking: 0, cached: 0, total: 0 }).kind,
    'zero',
  );
  assert.deepEqual(
    parseEfficiencyUsage({ input: 0, output: 0, thinking: 0, cached: 500, total: 0 }),
    { kind: 'missing', reason: 'invalid' },
  );
  assert.deepEqual(parseEfficiencyUsage(undefined), { kind: 'missing', reason: 'absent' });
  assert.deepEqual(
    parseEfficiencyUsage({ input: Number.NaN, output: 0, thinking: 0, cached: 0, total: 0 }),
    { kind: 'missing', reason: 'invalid' },
  );
  assert.deepEqual(
    parseEfficiencyUsage({ input: -5, output: 10, thinking: 0, cached: 0, total: 5 }),
    { kind: 'missing', reason: 'invalid' },
  );
});

test('tokens per successful run includes failed spend and handles partial, missing, zero, and zero-denominator cases', () => {
  const missingUsage = {
    input: Number.NaN,
    output: 0,
    thinking: 0,
    cached: 0,
    total: Number.NaN,
  };
  const zeroUsage = { input: 0, output: 0, thinking: 0, cached: 0, total: 0 };

  const runs: Run[] = [
    // Cohort helium:medium (ok, includes failed + cancelled spend)
    makeRun({ id: 'm1', effort: 'medium', status: 'success', usage: makeUsage({ total: 10_000, input: 10_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'm2', effort: 'medium', status: 'success', usage: makeUsage({ total: 10_000, input: 10_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'm3', effort: 'medium', status: 'failed', usage: makeUsage({ total: 8_000, input: 8_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'm4', effort: 'medium', status: 'cancelled', usage: makeUsage({ total: 2_000, input: 2_000, output: 0, thinking: 0 }) }),

    // Cohort helium:high (zero denominator)
    makeRun({ id: 'h1', effort: 'high', status: 'failed', usage: makeUsage({ total: 15_000, input: 15_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'h2', effort: 'high', status: 'interrupted', usage: makeUsage({ total: 5_000, input: 5_000, output: 0, thinking: 0 }) }),

    // Cohort helium:low (all missing usage)
    makeRun({ id: 'l1', effort: 'low', status: 'success', usage: missingUsage }),

    // Cohort helium:xhigh (partial usage)
    makeRun({ id: 'x1', effort: 'xhigh', status: 'success', usage: makeUsage({ total: 10_000, input: 10_000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'x2', effort: 'xhigh', status: 'failed', usage: missingUsage }),

    // Cohort opus:medium (explicit zero usage)
    makeRun({ id: 'o1', model: 'opus', effort: 'medium', status: 'success', usage: zeroUsage }),
  ];

  const report = computeWorkerEfficiency({ runs, windowDays: 7, now: NOW });
  const byKey = new Map(report.cohorts.map((c) => [c.key, c]));

  const med = byKey.get('helium:medium');
  assert.ok(med);
  assert.equal(med.current.totalRuns, 4);
  assert.equal(med.current.successCount, 2);
  assert.equal(med.current.nonSuccessCount, 2);
  assert.equal(med.current.knownTotalTokens, 30_000);
  assert.equal(med.current.failedKnownTokens, 10_000);
  assert.equal(med.current.tokensPerSuccess, 15_000);
  assert.equal(med.current.tokensPerSuccessStatus, 'ok');
  assert.equal(med.current.successRate, 50);

  const high = byKey.get('helium:high');
  assert.ok(high);
  assert.equal(high.current.tokensPerSuccess, null);
  assert.equal(high.current.tokensPerSuccessStatus, 'no_success');
  assert.equal(high.current.failedKnownTokens, 20_000);
  assert.equal(high.current.successRate, 0);

  const low = byKey.get('helium:low');
  assert.ok(low);
  assert.equal(low.current.tokensPerSuccess, null);
  assert.equal(low.current.tokensPerSuccessStatus, 'no_usage');
  assert.equal(low.current.missingUsageCount, 1);

  const xhigh = byKey.get('helium:xhigh');
  assert.ok(xhigh);
  assert.equal(xhigh.current.tokensPerSuccess, 10_000);
  assert.equal(xhigh.current.tokensPerSuccessStatus, 'partial');
  assert.equal(xhigh.current.missingUsageCount, 1);
  assert.equal(xhigh.current.failedMissingUsageCount, 1);

  const opus = byKey.get('opus:medium');
  assert.ok(opus);
  assert.equal(opus.current.tokensPerSuccess, 0);
  assert.equal(opus.current.tokensPerSuccessStatus, 'ok');
  assert.equal(opus.current.zeroUsageCount, 1);
  assert.equal(opus.current.missingUsageCount, 0);
});

test('median latency excludes missing and clock-skewed durations', () => {
  assert.equal(computeMedian([]), null);
  assert.equal(computeMedian([30, 10, 20]), 20);
  assert.equal(computeMedian([40, 10, 30, 20]), 25);

  const runs: Run[] = [
    makeRun({ id: 'd1', start: NOW - 100_000, end: NOW - 90_000 }), // 10s
    makeRun({ id: 'd2', start: NOW - 100_000, end: NOW - 70_000 }), // 30s
    makeRun({ id: 'd3', start: NOW - 100_000, end: null }), // missing duration
    makeRun({ id: 'd4', start: NOW - 50_000, end: NOW - 60_000 }), // negative duration (clock skew)
  ];

  const report = computeWorkerEfficiency({ runs, windowDays: 7, now: NOW });
  assert.equal(report.overall.current.durationKnownCount, 2);
  assert.equal(report.overall.current.durationMissingCount, 2);
  assert.equal(report.overall.current.medianLatencySeconds, 20);
});

test('project filter scopes metrics while keeping all project options available', () => {
  const projects: Project[] = [
    { id: 'p1', name: 'Studio', path: '/tmp/studio' },
    { id: 'p2', name: 'Beta', path: '/tmp/beta' },
  ];
  const runs: Run[] = [
    makeRun({ id: 'r1', project: 'p1', usage: makeUsage({ total: 1000, input: 1000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'r2', project: 'p2', usage: makeUsage({ total: 5000, input: 5000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'r3', project: 'external', usage: makeUsage({ total: 9000, input: 9000, output: 0, thinking: 0 }) }),
  ];

  const report = computeWorkerEfficiency({
    runs,
    projects,
    windowDays: 7,
    projectFilter: 'p1',
    now: NOW,
  });

  assert.equal(report.overall.current.totalRuns, 1);
  assert.equal(report.overall.current.knownTotalTokens, 1000);
  assert.deepEqual(report.projectOptions, [
    { id: ALL_PROJECTS, label: 'All projects', totalRuns: 3 },
    { id: 'p2', label: 'Beta', totalRuns: 1 },
    { id: 'external', label: 'Imported runs', totalRuns: 1 },
    { id: 'p1', label: 'Studio', totalRuns: 1 },
  ]);
});

test('deltas, sample-size caveats, and Helium effort comparisons are accurate', () => {
  const curBase = NOW - DAY_MS;
  const prevBase = NOW - 9 * DAY_MS;
  const runs: Run[] = [
    // Preceding helium:medium: 1/2 ok (50%), median 30s, 4000 tok / 1 ok = 4000 tok/ok
    makeRun({ id: 'pm1', effort: 'medium', status: 'success', start: prevBase, end: prevBase + 20_000, usage: makeUsage({ total: 2000, input: 2000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'pm2', effort: 'medium', status: 'failed', start: prevBase + 1000, end: prevBase + 41_000, usage: makeUsage({ total: 2000, input: 2000, output: 0, thinking: 0 }) }),

    // Current helium:medium: 2/2 ok (100%), median 20s, 6000 tok / 2 ok = 3000 tok/ok
    makeRun({ id: 'cm1', effort: 'medium', status: 'success', start: curBase, end: curBase + 10_000, usage: makeUsage({ total: 3000, input: 3000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'cm2', effort: 'medium', status: 'success', start: curBase + 1000, end: curBase + 31_000, usage: makeUsage({ total: 3000, input: 3000, output: 0, thinking: 0 }) }),

    // Current helium:high: 1/2 ok (50%), median 50s, 10000 tok / 1 ok = 10000 tok/ok (more tokens, lower success)
    makeRun({ id: 'ch1', effort: 'high', status: 'success', start: curBase, end: curBase + 40_000, usage: makeUsage({ total: 5000, input: 5000, output: 0, thinking: 0 }) }),
    makeRun({ id: 'ch2', effort: 'high', status: 'failed', start: curBase + 1000, end: curBase + 61_000, usage: makeUsage({ total: 5000, input: 5000, output: 0, thinking: 0 }) }),
  ];

  const report = computeWorkerEfficiency({ runs, windowDays: 7, now: NOW });
  const med = report.cohorts.find((c) => c.key === 'helium:medium');
  assert.ok(med);
  assert.equal(med.deltas.completedRuns, 0);
  assert.equal(med.deltas.successRatePp, 50);
  assert.equal(med.deltas.medianLatencySeconds, -10);
  assert.equal(med.deltas.tokensPerSuccess, -1000);
  assert.equal(med.deltas.tokensPerSuccessPartial, false);

  assert.equal(report.heliumComparisons.length, 1);
  const cmp = report.heliumComparisons[0];
  assert.ok(cmp);
  assert.equal(cmp.fromEffort, 'medium');
  assert.equal(cmp.toEffort, 'high');
  assert.equal(cmp.successRateDeltaPp, -50);
  assert.equal(cmp.tokensPerSuccessDelta, 7000);
  assert.equal(cmp.medianLatencyDeltaSeconds, 30);
  assert.equal(cmp.lowSample, true);
  assert.equal(cmp.verdict, 'lower_or_flat_success_higher_cost');

  assert.equal(assessSampleSize(0, 0).confidence, 'none');
  assert.equal(assessSampleSize(0, 3).confidence, 'tiny');
  assert.equal(assessSampleSize(3, 0).confidence, 'tiny');
  assert.equal(assessSampleSize(4, 10).confidence, 'tiny');
  assert.equal(assessSampleSize(5, 9).confidence, 'small');
  assert.equal(assessSampleSize(10, 10).confidence, 'adequate');
  assert.equal(assessSampleSize(10, 10).message, null);
});

test('formatters produce clear units and handle null honestly', () => {
  assert.equal(formatTokensCompact(null), '—');
  assert.equal(formatTokensCompact(0), '0');
  assert.equal(formatTokensCompact(1500), '1.5k');
  assert.equal(formatTokensCompact(12_400), '12k');
  assert.equal(formatDurationSeconds(null), '—');
  assert.equal(formatDurationSeconds(4.2), '4.2s');
  assert.equal(formatDurationSeconds(125), '2m 05s');
  assert.equal(formatRatePercent(null), '—');
  assert.equal(formatRatePercent(66.666), '66.7%');
  assert.equal(formatDeltaRuns(0), '0 runs');
  assert.equal(formatDeltaRuns(1), '+1 run');
  assert.equal(formatDeltaRuns(-3), '−3 runs');
  assert.equal(formatDeltaPp(null), '—');
  assert.equal(formatDeltaPp(12.5), '+12.5 pp');
  assert.equal(formatDeltaPp(-0.01), '0 pp');
  assert.equal(formatDeltaLatency(-12), '−12s');
  assert.equal(formatDeltaTokensPerSuccess(2500, true), '+2.5k tok/ok*');
  assert.equal(formatDeltaTokensPerSuccess(null), '—');
});
