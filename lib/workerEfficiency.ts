import type { Effort, Model, Project, Run, Status, Usage } from './types';

export type EfficiencyWindowDays = 7 | 30;
export type TerminalRunStatus = 'success' | 'failed' | 'cancelled' | 'interrupted';
export type MetricAvailability = 'ok' | 'partial' | 'no_success' | 'no_usage' | 'no_runs';
export type SampleSizeConfidence = 'none' | 'tiny' | 'small' | 'adequate';

export type ParsedTokenUsage =
  | { kind: 'missing'; reason: 'absent' | 'invalid' }
  | {
      kind: 'ok' | 'zero';
      total: number;
      input: number;
      output: number;
      thinking: number;
      other: number;
      cached: number;
      thinkingFolded: boolean;
    };

export interface ContributingRun {
  id: string;
  name: string;
  project: string;
  model: Model;
  effort: Effort;
  status: TerminalRunStatus;
  timestamp: number;
  durationSeconds: number | null;
  usage: ParsedTokenUsage;
  period: 'current' | 'previous';
}

export interface PeriodMetrics {
  totalRuns: number;
  successCount: number;
  failedCount: number;
  cancelledCount: number;
  interruptedCount: number;
  nonSuccessCount: number;
  successRate: number | null; // 0..100, null when totalRuns === 0
  medianLatencySeconds: number | null;
  durationKnownCount: number;
  durationMissingCount: number;
  knownUsageCount: number;
  zeroUsageCount: number;
  missingUsageCount: number;
  knownTotalTokens: number;
  failedKnownTokens: number;
  failedKnownUsageCount: number;
  failedMissingUsageCount: number;
  tokensPerSuccess: number | null;
  tokensPerSuccessStatus: MetricAvailability;
  runs: ContributingRun[];
}

export interface MetricDeltas {
  completedRuns: number;
  successRatePp: number | null;
  medianLatencySeconds: number | null;
  tokensPerSuccess: number | null;
  tokensPerSuccessPartial: boolean;
}

export interface SampleSizeAssessment {
  confidence: SampleSizeConfidence;
  currentRuns: number;
  previousRuns: number;
  message: string | null;
}

export interface EfficiencyCohort {
  key: string;
  model: Model;
  effort: Effort;
  current: PeriodMetrics;
  previous: PeriodMetrics;
  deltas: MetricDeltas;
  sampleSize: SampleSizeAssessment;
}

export type EffortComparisonVerdict =
  | 'better_and_cheaper'
  | 'higher_success_higher_cost'
  | 'lower_or_flat_success_higher_cost'
  | 'lower_success_lower_cost'
  | 'flat'
  | 'insufficient_data';

export interface HeliumEffortComparison {
  key: string;
  fromEffort: Effort;
  toEffort: Effort;
  fromRuns: number;
  toRuns: number;
  successRateDeltaPp: number | null;
  tokensPerSuccessDelta: number | null;
  medianLatencyDeltaSeconds: number | null;
  lowSample: boolean;
  partialUsage: boolean;
  verdict: EffortComparisonVerdict;
}

export interface ProjectOption {
  id: string;
  label: string;
  totalRuns: number;
}

export interface EfficiencyWindowBounds {
  windowDays: EfficiencyWindowDays;
  previousStart: number; // exclusive
  currentStart: number; // inclusive in previous, exclusive in current
  currentEnd: number; // inclusive
}

export interface EfficiencyReport {
  bounds: EfficiencyWindowBounds;
  projectFilter: string;
  overall: {
    current: PeriodMetrics;
    previous: PeriodMetrics;
    deltas: MetricDeltas;
    sampleSize: SampleSizeAssessment;
  };
  cohorts: EfficiencyCohort[];
  heliumComparisons: HeliumEffortComparison[];
  excludedInFlightCount: number;
  excludedNoTimestampCount: number;
  excludedFutureCount: number;
  excludedOutOfWindowCount: number;
  excludedUnknownStatusCount: number;
  duplicateRunsRemoved: number;
  projectOptions: ProjectOption[];
}

export interface ComputeEfficiencyOptions {
  runs: Run[];
  projects?: Project[];
  windowDays: EfficiencyWindowDays;
  projectFilter?: string;
  now: number;
}

export const DAY_MS = 86_400_000;
export const ALL_PROJECTS = 'all';

const TERMINAL_STATUSES = new Set<Status>([
  'success',
  'failed',
  'cancelled',
  'interrupted',
]);

const MODEL_ORDER: Record<Model, number> = {
  helium: 0,
  opus: 1,
  codex: 2,
  claude: 3,
  google: 4,
};

const EFFORT_ORDER: Record<Effort, number> = {
  default: -3,
  none: -2,
  minimal: -1,
  low: 0,
  medium: 1,
  high: 2,
  xhigh: 3,
  max: 4,
};

const MIN_ADEQUATE_RUNS = 10;
const MIN_SMALL_RUNS = 5;

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

export function isTerminalRunStatus(status: Status): status is TerminalRunStatus {
  return TERMINAL_STATUSES.has(status);
}

export function isInFlightStatus(status: Status): boolean {
  return status === 'queued' || status === 'running';
}

export function getRunTimestamp(run: Run): number | null {
  if (typeof run.end === 'number' && Number.isFinite(run.end) && run.end > 0) {
    return run.end;
  }
  if (typeof run.start === 'number' && Number.isFinite(run.start) && run.start > 0) {
    return run.start;
  }
  return null;
}

export function getRunDurationSeconds(run: Run): number | null {
  if (
    typeof run.end === 'number' &&
    Number.isFinite(run.end) &&
    typeof run.start === 'number' &&
    Number.isFinite(run.start) &&
    run.end >= run.start
  ) {
    return (run.end - run.start) / 1000;
  }
  return null;
}

export function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid];
  if (hi === undefined) return null;
  if (sorted.length % 2 === 1) return hi;
  const lo = sorted[mid - 1];
  if (lo === undefined) return hi;
  return (lo + hi) / 2;
}

/**
 * Parse token usage strictly without guessing missing values or double-counting
 * thinking/cached tokens.
 */
export function parseEfficiencyUsage(raw: Usage | undefined | null): ParsedTokenUsage {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'missing', reason: 'absent' };
  }
  const record = raw as unknown as Record<string, unknown>;
  const input = record['input'];
  const output = record['output'];
  const thinking = record['thinking'];
  const cached = record['cached'];
  const total = record['total'];

  if (
    !isFiniteNonNeg(total) ||
    !isFiniteNonNeg(input) ||
    !isFiniteNonNeg(output) ||
    !isFiniteNonNeg(thinking) ||
    !isFiniteNonNeg(cached)
  ) {
    return { kind: 'missing', reason: 'invalid' };
  }

  if (total === 0 && input === 0 && output === 0 && thinking === 0 && cached === 0) {
    return {
      kind: 'zero',
      total: 0,
      input: 0,
      output: 0,
      thinking: 0,
      other: 0,
      cached: 0,
      thinkingFolded: false,
    };
  }

  if (total > 0) {
    if (input + output + thinking === total) {
      return {
        kind: 'ok',
        total,
        input,
        output,
        thinking,
        other: 0,
        cached,
        thinkingFolded: false,
      };
    }
    if (input + output + thinking + cached === total) {
      return {
        kind: 'ok',
        total,
        input,
        output,
        thinking,
        other: cached,
        cached,
        thinkingFolded: false,
      };
    }
    if (input + output === total) {
      const thk = Math.min(thinking, output);
      return {
        kind: 'ok',
        total,
        input,
        output: Math.max(0, output - thk),
        thinking: thk,
        other: 0,
        cached,
        thinkingFolded: thk > 0,
      };
    }
    if (input + output + cached === total) {
      const thk = Math.min(thinking, output);
      return {
        kind: 'ok',
        total,
        input,
        output: Math.max(0, output - thk),
        thinking: thk,
        other: cached,
        cached,
        thinkingFolded: thk > 0,
      };
    }
    if (input + output + thinking < total) {
      return {
        kind: 'ok',
        total,
        input,
        output,
        thinking,
        other: total - (input + output + thinking),
        cached,
        thinkingFolded: false,
      };
    }
    const thk = Math.min(thinking, output);
    const outAdj = Math.max(0, output - thk);
    const base = input + outAdj + thk;
    return {
      kind: 'ok',
      total,
      input,
      output: outAdj,
      thinking: thk,
      other: Math.max(0, total - base),
      cached,
      thinkingFolded: thk > 0,
    };
  }

  // total === 0 while component fields are positive
  const thk = Math.min(thinking, output);
  const thinkingFolded = thinking > 0 && thinking <= output;
  const outAdj = thinkingFolded ? Math.max(0, output - thk) : output;
  const thkAdj = thinkingFolded ? thk : thinking;
  const derivedTotal = input + outAdj + thkAdj;

  // Avoid falsely reporting 0 tokens when only cached tokens are present
  if (derivedTotal === 0 && cached > 0) {
    return { kind: 'missing', reason: 'invalid' };
  }

  return {
    kind: 'ok',
    total: derivedTotal,
    input,
    output: outAdj,
    thinking: thkAdj,
    other: 0,
    cached,
    thinkingFolded,
  };
}

/**
 * Deduplicate runs by `id` so repeated snapshots never inflate counts or spend.
 * Prefers terminal runs over non-terminal ones, then newer timestamp.
 */
export function deduplicateRuns(runs: readonly Run[]): {
  runs: Run[];
  removedCount: number;
} {
  const byId = new Map<string, Run>();
  const noId: Run[] = [];
  let removedCount = 0;

  for (const run of runs) {
    if (!run.id) {
      noId.push(run);
      continue;
    }
    const existing = byId.get(run.id);
    if (!existing) {
      byId.set(run.id, run);
      continue;
    }
    removedCount += 1;
    const existingTerminal = isTerminalRunStatus(existing.status);
    const nextTerminal = isTerminalRunStatus(run.status);
    if (nextTerminal && !existingTerminal) {
      byId.set(run.id, run);
      continue;
    }
    if (existingTerminal && !nextTerminal) {
      continue;
    }
    const existingTs = getRunTimestamp(existing) ?? -1;
    const nextTs = getRunTimestamp(run) ?? -1;
    if (nextTs > existingTs) {
      byId.set(run.id, run);
    }
  }

  return {
    runs: [...byId.values(), ...noId],
    removedCount,
  };
}

export function buildProjectOptions(
  runs: readonly Run[],
  projects?: readonly Project[],
): ProjectOption[] {
  const nameById = new Map<string, string>();
  if (projects) {
    for (const p of projects) {
      if (p.id) nameById.set(p.id, p.name || p.id);
    }
  }

  const counts = new Map<string, number>();
  for (const run of runs) {
    const key = run.project || 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const options: ProjectOption[] = [];
  for (const [id, totalRuns] of counts) {
    const label =
      nameById.get(id) ??
      (id === 'external' ? 'Imported runs' : id === 'unknown' ? 'Unassigned' : id);
    options.push({ id, label, totalRuns });
  }

  options.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return [{ id: ALL_PROJECTS, label: 'All projects', totalRuns: runs.length }, ...options];
}

function sortContributingRuns(runs: ContributingRun[]): ContributingRun[] {
  return [...runs].sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id));
}

function aggregatePeriod(runs: readonly ContributingRun[]): PeriodMetrics {
  let successCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;
  let interruptedCount = 0;
  let knownUsageCount = 0;
  let zeroUsageCount = 0;
  let missingUsageCount = 0;
  let knownTotalTokens = 0;
  let failedKnownTokens = 0;
  let failedKnownUsageCount = 0;
  let failedMissingUsageCount = 0;
  let durationMissingCount = 0;
  const durations: number[] = [];

  for (const run of runs) {
    const isSuccess = run.status === 'success';
    if (run.status === 'success') successCount += 1;
    else if (run.status === 'failed') failedCount += 1;
    else if (run.status === 'cancelled') cancelledCount += 1;
    else interruptedCount += 1;

    if (run.durationSeconds !== null) {
      durations.push(run.durationSeconds);
    } else {
      durationMissingCount += 1;
    }

    if (run.usage.kind === 'missing') {
      missingUsageCount += 1;
      if (!isSuccess) failedMissingUsageCount += 1;
    } else {
      knownUsageCount += 1;
      if (run.usage.kind === 'zero') zeroUsageCount += 1;
      knownTotalTokens += run.usage.total;
      if (!isSuccess) {
        failedKnownTokens += run.usage.total;
        failedKnownUsageCount += 1;
      }
    }
  }

  const totalRuns = runs.length;
  const nonSuccessCount = totalRuns - successCount;
  const successRate = totalRuns > 0 ? (successCount / totalRuns) * 100 : null;

  let tokensPerSuccess: number | null = null;
  let tokensPerSuccessStatus: MetricAvailability;

  if (totalRuns === 0) {
    tokensPerSuccessStatus = 'no_runs';
  } else if (successCount === 0) {
    tokensPerSuccessStatus = 'no_success';
  } else if (knownUsageCount === 0) {
    tokensPerSuccessStatus = 'no_usage';
  } else {
    tokensPerSuccess = knownTotalTokens / successCount;
    tokensPerSuccessStatus = missingUsageCount > 0 ? 'partial' : 'ok';
  }

  return {
    totalRuns,
    successCount,
    failedCount,
    cancelledCount,
    interruptedCount,
    nonSuccessCount,
    successRate,
    medianLatencySeconds: computeMedian(durations),
    durationKnownCount: durations.length,
    durationMissingCount,
    knownUsageCount,
    zeroUsageCount,
    missingUsageCount,
    knownTotalTokens,
    failedKnownTokens,
    failedKnownUsageCount,
    failedMissingUsageCount,
    tokensPerSuccess,
    tokensPerSuccessStatus,
    runs: sortContributingRuns([...runs]),
  };
}

function computeDeltas(current: PeriodMetrics, previous: PeriodMetrics): MetricDeltas {
  const tokensPerSuccessDelta =
    current.tokensPerSuccess !== null && previous.tokensPerSuccess !== null
      ? current.tokensPerSuccess - previous.tokensPerSuccess
      : null;

  return {
    completedRuns: current.totalRuns - previous.totalRuns,
    successRatePp:
      current.successRate !== null && previous.successRate !== null
        ? current.successRate - previous.successRate
        : null,
    medianLatencySeconds:
      current.medianLatencySeconds !== null && previous.medianLatencySeconds !== null
        ? current.medianLatencySeconds - previous.medianLatencySeconds
        : null,
    tokensPerSuccess: tokensPerSuccessDelta,
    tokensPerSuccessPartial:
      tokensPerSuccessDelta !== null &&
      (current.tokensPerSuccessStatus === 'partial' ||
        previous.tokensPerSuccessStatus === 'partial'),
  };
}

export function assessSampleSize(
  currentRuns: number,
  previousRuns: number,
): SampleSizeAssessment {
  if (currentRuns === 0 && previousRuns === 0) {
    return {
      confidence: 'none',
      currentRuns,
      previousRuns,
      message: 'No finished runs in either period.',
    };
  }
  if (currentRuns === 0) {
    return {
      confidence: 'tiny',
      currentRuns,
      previousRuns,
      message: 'No finished runs in the current period; showing prior period baseline only.',
    };
  }
  if (previousRuns === 0) {
    return {
      confidence: 'tiny',
      currentRuns,
      previousRuns,
      message: 'No finished runs in the preceding period; period deltas are unavailable.',
    };
  }
  if (currentRuns < MIN_SMALL_RUNS || previousRuns < MIN_SMALL_RUNS) {
    return {
      confidence: 'tiny',
      currentRuns,
      previousRuns,
      message: `Small sample (${currentRuns} current vs ${previousRuns} prior runs); treat shifts as directional only.`,
    };
  }
  if (currentRuns < MIN_ADEQUATE_RUNS || previousRuns < MIN_ADEQUATE_RUNS) {
    return {
      confidence: 'small',
      currentRuns,
      previousRuns,
      message: `Moderate sample (${currentRuns} current vs ${previousRuns} prior runs); a few outcomes can swing rates.`,
    };
  }
  return {
    confidence: 'adequate',
    currentRuns,
    previousRuns,
    message: null,
  };
}

function classifyEffortVerdict(
  successRateDeltaPp: number | null,
  tokensPerSuccessDelta: number | null,
): EffortComparisonVerdict {
  if (successRateDeltaPp === null || tokensPerSuccessDelta === null) {
    return 'insufficient_data';
  }
  const rateEps = 0.05;
  const tokEps = 1;
  if (successRateDeltaPp > rateEps && tokensPerSuccessDelta <= tokEps) {
    return 'better_and_cheaper';
  }
  if (successRateDeltaPp > rateEps && tokensPerSuccessDelta > tokEps) {
    return 'higher_success_higher_cost';
  }
  if (successRateDeltaPp <= rateEps && tokensPerSuccessDelta > tokEps) {
    return 'lower_or_flat_success_higher_cost';
  }
  if (successRateDeltaPp < -rateEps && tokensPerSuccessDelta <= -tokEps) {
    return 'lower_success_lower_cost';
  }
  return 'flat';
}

function buildHeliumComparisons(cohorts: readonly EfficiencyCohort[]): HeliumEffortComparison[] {
  const heliumRows = cohorts
    .filter((c) => c.model === 'helium' && c.current.totalRuns > 0)
    .sort((a, b) => EFFORT_ORDER[a.effort] - EFFORT_ORDER[b.effort]);

  const comparisons: HeliumEffortComparison[] = [];
  for (let i = 0; i < heliumRows.length - 1; i += 1) {
    const from = heliumRows[i];
    const to = heliumRows[i + 1];
    if (!from || !to) continue;

    const successRateDeltaPp =
      from.current.successRate !== null && to.current.successRate !== null
        ? to.current.successRate - from.current.successRate
        : null;
    const tokensPerSuccessDelta =
      from.current.tokensPerSuccess !== null && to.current.tokensPerSuccess !== null
        ? to.current.tokensPerSuccess - from.current.tokensPerSuccess
        : null;
    const medianLatencyDeltaSeconds =
      from.current.medianLatencySeconds !== null && to.current.medianLatencySeconds !== null
        ? to.current.medianLatencySeconds - from.current.medianLatencySeconds
        : null;

    comparisons.push({
      key: `helium:${from.effort}->${to.effort}`,
      fromEffort: from.effort,
      toEffort: to.effort,
      fromRuns: from.current.totalRuns,
      toRuns: to.current.totalRuns,
      successRateDeltaPp,
      tokensPerSuccessDelta,
      medianLatencyDeltaSeconds,
      lowSample: from.current.totalRuns < MIN_SMALL_RUNS || to.current.totalRuns < MIN_SMALL_RUNS,
      partialUsage:
        from.current.tokensPerSuccessStatus === 'partial' ||
        to.current.tokensPerSuccessStatus === 'partial',
      verdict: classifyEffortVerdict(successRateDeltaPp, tokensPerSuccessDelta),
    });
  }

  return comparisons;
}

export function getWindowBounds(
  now: number,
  windowDays: EfficiencyWindowDays,
): EfficiencyWindowBounds {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const windowMs = windowDays * DAY_MS;
  const currentEnd = safeNow;
  const currentStart = safeNow - windowMs;
  const previousStart = currentStart - windowMs;
  return {
    windowDays,
    previousStart,
    currentStart,
    currentEnd,
  };
}

/**
 * Pure aggregation engine for the Worker Efficiency Lab.
 *
 * Window semantics (half-open intervals to prevent overlap and gaps):
 *   - Current period:   (currentStart, currentEnd]
 *   - Preceding period: (previousStart, currentStart]
 *
 * Guarantees:
 *   - In-flight runs (`queued`, `running`) are strictly excluded.
 *   - Runs are deduplicated by `id` before counting or summing spend.
 *   - Token usage is never double-counted or coerced from missing to zero.
 *   - `tokensPerSuccess` includes spend from failed/cancelled/interrupted runs
 *     divided by successful runs; zero denominator returns `null` honestly.
 */
export function computeWorkerEfficiency({
  runs,
  projects,
  windowDays,
  projectFilter = ALL_PROJECTS,
  now,
}: ComputeEfficiencyOptions): EfficiencyReport {
  const bounds = getWindowBounds(now, windowDays);
  const { runs: uniqueRuns, removedCount: duplicateRunsRemoved } = deduplicateRuns(runs);
  const projectOptions = buildProjectOptions(uniqueRuns, projects);

  const normalizedFilter = projectFilter || ALL_PROJECTS;
  const filteredRuns =
    normalizedFilter === ALL_PROJECTS
      ? uniqueRuns
      : uniqueRuns.filter((run) => (run.project || 'unknown') === normalizedFilter);

  let excludedInFlightCount = 0;
  let excludedNoTimestampCount = 0;
  let excludedFutureCount = 0;
  let excludedOutOfWindowCount = 0;
  let excludedUnknownStatusCount = 0;

  const currentAll: ContributingRun[] = [];
  const previousAll: ContributingRun[] = [];
  const cohortBuckets = new Map<
    string,
    {
      model: Model;
      effort: Effort;
      current: ContributingRun[];
      previous: ContributingRun[];
    }
  >();

  for (const run of filteredRuns) {
    if (isInFlightStatus(run.status)) {
      excludedInFlightCount += 1;
      continue;
    }
    if (!isTerminalRunStatus(run.status)) {
      excludedUnknownStatusCount += 1;
      continue;
    }

    const timestamp = getRunTimestamp(run);
    if (timestamp === null) {
      excludedNoTimestampCount += 1;
      continue;
    }

    if (timestamp > bounds.currentEnd) {
      excludedFutureCount += 1;
      continue;
    }

    let period: 'current' | 'previous';
    if (timestamp > bounds.currentStart && timestamp <= bounds.currentEnd) {
      period = 'current';
    } else if (timestamp > bounds.previousStart && timestamp <= bounds.currentStart) {
      period = 'previous';
    } else {
      excludedOutOfWindowCount += 1;
      continue;
    }

    const contributing: ContributingRun = {
      id: run.id,
      name: run.name,
      project: run.project || 'unknown',
      model: run.model,
      effort: run.effort,
      status: run.status,
      timestamp,
      durationSeconds: getRunDurationSeconds(run),
      usage: parseEfficiencyUsage(run.usage),
      period,
    };

    if (period === 'current') currentAll.push(contributing);
    else previousAll.push(contributing);

    const key = `${run.model}:${run.effort}`;
    let bucket = cohortBuckets.get(key);
    if (!bucket) {
      bucket = { model: run.model, effort: run.effort, current: [], previous: [] };
      cohortBuckets.set(key, bucket);
    }
    if (period === 'current') bucket.current.push(contributing);
    else bucket.previous.push(contributing);
  }

  const overallCurrent = aggregatePeriod(currentAll);
  const overallPrevious = aggregatePeriod(previousAll);
  const overallDeltas = computeDeltas(overallCurrent, overallPrevious);
  const overallSampleSize = assessSampleSize(overallCurrent.totalRuns, overallPrevious.totalRuns);

  const cohorts: EfficiencyCohort[] = [];
  for (const [key, bucket] of cohortBuckets) {
    const current = aggregatePeriod(bucket.current);
    const previous = aggregatePeriod(bucket.previous);
    cohorts.push({
      key,
      model: bucket.model,
      effort: bucket.effort,
      current,
      previous,
      deltas: computeDeltas(current, previous),
      sampleSize: assessSampleSize(current.totalRuns, previous.totalRuns),
    });
  }

  cohorts.sort((a, b) => {
    const modelDiff = (MODEL_ORDER[a.model] ?? 99) - (MODEL_ORDER[b.model] ?? 99);
    if (modelDiff !== 0) return modelDiff;
    const effortDiff = (EFFORT_ORDER[a.effort] ?? 99) - (EFFORT_ORDER[b.effort] ?? 99);
    if (effortDiff !== 0) return effortDiff;
    return a.key.localeCompare(b.key);
  });

  return {
    bounds,
    projectFilter: normalizedFilter,
    overall: {
      current: overallCurrent,
      previous: overallPrevious,
      deltas: overallDeltas,
      sampleSize: overallSampleSize,
    },
    cohorts,
    heliumComparisons: buildHeliumComparisons(cohorts),
    excludedInFlightCount,
    excludedNoTimestampCount,
    excludedFutureCount,
    excludedOutOfWindowCount,
    excludedUnknownStatusCount,
    duplicateRunsRemoved,
    projectOptions,
  };
}

export function formatTokensCompact(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs === 0) return '0';
  if (abs < 1000) return `${sign}${Math.round(abs)}`;
  if (abs < 10_000) return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (abs < 1_000_000) return `${sign}${Math.round(abs / 1000)}k`;
  if (abs < 10_000_000) return `${sign}${(abs / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const abs = Math.abs(seconds);
  const sign = seconds < 0 ? '−' : '';
  if (abs < 10) return `${sign}${abs.toFixed(1).replace(/\.0$/, '')}s`;
  if (abs < 60) return `${sign}${Math.round(abs)}s`;
  if (abs < 3600) {
    let mins = Math.floor(abs / 60);
    let secs = Math.round(abs % 60);
    if (secs === 60) {
      mins += 1;
      secs = 0;
    }
    return `${sign}${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  return `${sign}${hrs}h ${mins}m`;
}

export function formatRatePercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—';
  return `${rate.toFixed(1).replace(/\.0$/, '')}%`;
}

export function formatDeltaRuns(delta: number): string {
  if (delta === 0) return '0 runs';
  const unit = Math.abs(delta) === 1 ? 'run' : 'runs';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta)} ${unit}`;
}

export function formatDeltaPp(delta: number | null): string {
  if (delta === null || !Number.isFinite(delta)) return '—';
  if (Math.abs(delta) < 0.05) return '0 pp';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1).replace(/\.0$/, '')} pp`;
}

export function formatDeltaLatency(deltaSeconds: number | null): string {
  if (deltaSeconds === null || !Number.isFinite(deltaSeconds)) return '—';
  if (Math.abs(deltaSeconds) < 0.05) return '0s';
  const sign = deltaSeconds > 0 ? '+' : '−';
  return `${sign}${formatDurationSeconds(Math.abs(deltaSeconds))}`;
}

export function formatDeltaTokensPerSuccess(
  delta: number | null,
  partial = false,
): string {
  if (delta === null || !Number.isFinite(delta)) return '—';
  if (Math.abs(delta) < 0.5) return partial ? '0 tok/ok*' : '0 tok/ok';
  const sign = delta > 0 ? '+' : '−';
  return `${sign}${formatTokensCompact(Math.abs(delta))} tok/ok${partial ? '*' : ''}`;
}

export function describeTokensPerSuccessStatus(status: MetricAvailability): string {
  switch (status) {
    case 'ok':
      return 'Includes failed spend';
    case 'partial':
      return 'Partial usage data';
    case 'no_success':
      return '0 succeeded';
    case 'no_usage':
      return 'Missing usage';
    case 'no_runs':
      return 'No runs';
  }
}
