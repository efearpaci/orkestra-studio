import type { Project, Run, Status, Task } from './types';
import { formatModelLabel, runModelId, runProvider } from './models';

export type Stage = Task['stage'];
export type BoardRun = Run;
export type BoardFilter = 'all' | 'active' | 'failed' | 'completed';

export interface StageDefinition {
  id: Stage;
  label: string;
  emptyHint: string;
}

export const STAGES: ReadonlyArray<StageDefinition> = [
  {
    id: 'backlog',
    label: 'Backlog',
    emptyHint: 'Capture upcoming work or drop a task here.',
  },
  {
    id: 'ready',
    label: 'Ready',
    emptyHint: 'Queue tasks here to launch a worker.',
  },
  {
    id: 'doing',
    label: 'Doing',
    emptyHint: 'Active worker runs show here automatically.',
  },
  {
    id: 'done',
    label: 'Done',
    emptyHint: 'Successful doing tasks move here automatically.',
  },
];

export const STATUS_LABEL: Record<Status, string> = {
  queued: 'Queued',
  running: 'Running',
  success: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

export const MODEL_LABEL: Record<Run['model'], string> = {
  helium: 'Helium',
  opus: 'Opus 5.5',
  codex: 'Codex',
  claude: 'Claude',
  google: 'Google',
};

export const TITLE_MAX = 100;
export const DESC_MAX = 4000;
export const STALE_RUNNING_MS = 15 * 60 * 1000;
export const MAX_RECENT_UNLINKED = 8;

export interface TaskCardView {
  task: Task;
  projectName: string;
  linkedRun?: BoardRun;
  isActiveRun: boolean;
  isFailedRun: boolean;
  isCompletedRun: boolean;
  returnedToReady: boolean;
  needsAttention: boolean;
  activityAt: number;
  originalIndex: number;
}

export interface UnlinkedRunView {
  run: BoardRun;
  projectName: string;
  isActive: boolean;
  isFailed: boolean;
  isCompleted: boolean;
  needsAttention: boolean;
  activityAt: number;
}

export interface StageCounts {
  total: number;
  active: number;
  failed: number;
  completed: number;
}

export interface BoardMetrics {
  totalTasks: number;
  doneTasks: number;
  doingTasks: number;
  readyTasks: number;
  backlogTasks: number;
  activeTasks: number;
  failedTasks: number;
  completedTasks: number;
  completionPct: number;
  activePct: number;
  failedPct: number;
  activeRuns: number;
  runningRuns: number;
  queuedRuns: number;
  failedRuns: number;
  completedRuns: number;
  unlinkedTotal: number;
  unlinkedActive: number;
  unlinkedFailed: number;
}

export interface WorkBoardModel {
  projectMap: Map<string, Project>;
  scopedTasks: TaskCardView[];
  filteredTaskCount: number;
  grouped: Record<Stage, TaskCardView[]>;
  stageCounts: Record<Stage, StageCounts>;
  unlinkedRuns: UnlinkedRunView[];
  allUnlinkedRuns: UnlinkedRunView[];
  metrics: BoardMetrics;
  hasActiveRuns: boolean;
  hasActiveFilter: boolean;
  isProjectMissing: boolean;
}

function validEpoch(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

export function isActiveStatus(status: Status): boolean {
  return status === 'running' || status === 'queued';
}

export function isFailedStatus(status: Status): boolean {
  return status === 'failed' || status === 'interrupted';
}

export function isCompletedStatus(status: Status): boolean {
  return status === 'success';
}

export function getRunActivity(run: BoardRun): number {
  const lastActivity = validEpoch(run.lastActivity);
  const end = validEpoch(run.end);
  const start = validEpoch(run.start);
  return Math.max(lastActivity, end, start);
}

export function getRunPriority(run?: BoardRun): number {
  if (!run) return 4;
  switch (run.status) {
    case 'running':
      return 0;
    case 'queued':
      return 1;
    case 'failed':
      return 2;
    case 'interrupted':
      return 2;
    case 'cancelled':
      return 3;
    case 'success':
      return 5;
  }
}

export function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000;
    return `${val >= 10 ? Math.round(val) : Number(val.toFixed(1))}M`;
  }
  if (tokens >= 1_000) {
    const val = tokens / 1_000;
    return `${val >= 10 ? Math.round(val) : Number(val.toFixed(1))}k`;
  }
  return String(Math.round(tokens));
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.round(ms / 1000);
  if (totalSec >= 3600) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (totalSec >= 60) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  return `${totalSec}s`;
}

export function formatRelativeTime(at: number, now: number): string {
  if (!validEpoch(at) || !validEpoch(now)) return '';
  const diffSec = Math.max(0, Math.round((now - at) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function formatClockTime(at: number): string {
  if (!validEpoch(at)) return '';
  return new Date(at).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatEffort(effort: Run['effort'] | ''): string {
  if (!effort || effort === 'default') return 'Default';
  if (effort === 'xhigh') return 'XHigh';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function runDurationMs(run: BoardRun, now: number): number {
  if (run.status === 'queued') return 0;
  const start = validEpoch(run.start);
  if (!start) return 0;
  const end = validEpoch(run.end);
  if (end) return Math.max(0, end - start);
  if (isActiveStatus(run.status) && validEpoch(now)) {
    return Math.max(0, now - start);
  }
  const activity = validEpoch(run.lastActivity);
  return activity ? Math.max(0, activity - start) : 0;
}

export function compareTasksInStage(a: TaskCardView, b: TaskCardView): number {
  const prioDiff = getRunPriority(a.linkedRun) - getRunPriority(b.linkedRun);
  if (prioDiff !== 0) return prioDiff;

  if (a.activityAt !== b.activityAt) {
    return b.activityAt - a.activityAt;
  }

  return a.originalIndex - b.originalIndex;
}

export function compareUnlinkedRuns(a: UnlinkedRunView, b: UnlinkedRunView): number {
  const prioDiff = getRunPriority(a.run) - getRunPriority(b.run);
  if (prioDiff !== 0) return prioDiff;
  if (a.activityAt !== b.activityAt) {
    return b.activityAt - a.activityAt;
  }
  return a.run.id.localeCompare(b.run.id);
}

function deduplicateTasks(tasks: Task[]): Task[] {
  const indexById = new Map<string, number>();
  const result: Task[] = [];
  for (const task of tasks) {
    const existingIdx = indexById.get(task.id);
    if (existingIdx !== undefined) {
      result[existingIdx] = task;
    } else {
      indexById.set(task.id, result.length);
      result.push(task);
    }
  }
  return result;
}

function matchesTaskFilter(card: TaskCardView, filter: BoardFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'active':
      return card.isActiveRun || card.task.stage === 'doing';
    case 'failed':
      return card.isFailedRun;
    case 'completed':
      return card.isCompletedRun || card.task.stage === 'done';
  }
}

function matchesRunFilter(item: UnlinkedRunView, filter: BoardFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'active':
      return item.isActive;
    case 'failed':
      return item.isFailed;
    case 'completed':
      return item.isCompleted;
  }
}

function matchesQuery(parts: ReadonlyArray<string | undefined>, needle: string): boolean {
  if (!needle) return true;
  for (const part of parts) {
    if (part && part.toLowerCase().includes(needle)) return true;
  }
  return false;
}

export function buildWorkBoardModel(input: {
  tasks: Task[];
  projects: Project[];
  runs: BoardRun[];
  project: string;
  filter?: BoardFilter;
  query?: string;
  now?: number;
}): WorkBoardModel {
  const {
    tasks,
    projects,
    runs,
    project,
    filter = 'all',
    query = '',
    now = 0,
  } = input;

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const isProjectMissing = project !== '' && !projectMap.has(project);
  const runMap = new Map<string, BoardRun>();
  for (const run of runs) {
    runMap.set(run.id, run);
  }

  const uniqueTasks = deduplicateTasks(tasks);
  const linkedRunIds = new Set<string>();
  for (const task of uniqueTasks) {
    if (task.runId) {
      linkedRunIds.add(task.runId);
    }
  }

  const scopedTasks: TaskCardView[] = [];
  const stageCounts: Record<Stage, StageCounts> = {
    backlog: { total: 0, active: 0, failed: 0, completed: 0 },
    ready: { total: 0, active: 0, failed: 0, completed: 0 },
    doing: { total: 0, active: 0, failed: 0, completed: 0 },
    done: { total: 0, active: 0, failed: 0, completed: 0 },
  };

  let doneTasks = 0;
  let doingTasks = 0;
  let readyTasks = 0;
  let backlogTasks = 0;
  let activeTasks = 0;
  let failedTasks = 0;
  let completedTasks = 0;

  uniqueTasks.forEach((task, originalIndex) => {
    if (project !== '' && task.project !== project) return;

    const linkedRun = task.runId ? runMap.get(task.runId) : undefined;
    const isActiveRun = linkedRun ? isActiveStatus(linkedRun.status) : false;
    const isFailedRun = linkedRun ? isFailedStatus(linkedRun.status) : false;
    const isCompletedRun = linkedRun ? isCompletedStatus(linkedRun.status) : false;
    const activityAt = linkedRun ? getRunActivity(linkedRun) : 0;
    const staleRunning =
      linkedRun !== undefined &&
      linkedRun.status === 'running' &&
      validEpoch(now) > 0 &&
      now - validEpoch(linkedRun.start) > STALE_RUNNING_MS;
    const needsAttention =
      isFailedRun || Boolean(linkedRun?.warn) || staleRunning;
    const returnedToReady = task.stage === 'ready' && isFailedRun;
    const projectName = projectMap.get(task.project)?.name ?? task.project;

    const card: TaskCardView = {
      task,
      projectName,
      linkedRun,
      isActiveRun,
      isFailedRun,
      isCompletedRun,
      returnedToReady,
      needsAttention,
      activityAt,
      originalIndex,
    };

    scopedTasks.push(card);

    const sc = stageCounts[task.stage];
    sc.total += 1;
    if (isActiveRun) sc.active += 1;
    if (isFailedRun) sc.failed += 1;
    if (isCompletedRun || task.stage === 'done') sc.completed += 1;

    if (task.stage === 'done') doneTasks += 1;
    else if (task.stage === 'doing') doingTasks += 1;
    else if (task.stage === 'ready') readyTasks += 1;
    else backlogTasks += 1;

    if (isActiveRun || task.stage === 'doing') activeTasks += 1;
    if (isFailedRun) failedTasks += 1;
    if (isCompletedRun || task.stage === 'done') completedTasks += 1;
  });

  const allUnlinkedRuns: UnlinkedRunView[] = [];
  let runningRuns = 0;
  let queuedRuns = 0;
  let failedRuns = 0;
  let completedRuns = 0;
  let unlinkedActive = 0;
  let unlinkedFailed = 0;

  for (const run of runMap.values()) {
    if (run.source !== 'studio') continue;
    if (project !== '' && run.project !== project) continue;

    if (run.status === 'running') runningRuns += 1;
    else if (run.status === 'queued') queuedRuns += 1;
    else if (isFailedStatus(run.status)) failedRuns += 1;
    else if (isCompletedStatus(run.status)) completedRuns += 1;

    if (linkedRunIds.has(run.id)) continue;

    const isActive = isActiveStatus(run.status);
    const isFailed = isFailedStatus(run.status);
    const isCompleted = isCompletedStatus(run.status);
    const staleRunning =
      run.status === 'running' &&
      validEpoch(now) > 0 &&
      now - validEpoch(run.start) > STALE_RUNNING_MS;
    const needsAttention = isFailed || Boolean(run.warn) || staleRunning;
    const projectName = projectMap.get(run.project)?.name ?? run.project;

    if (isActive) unlinkedActive += 1;
    if (isFailed) unlinkedFailed += 1;

    allUnlinkedRuns.push({
      run,
      projectName,
      isActive,
      isFailed,
      isCompleted,
      needsAttention,
      activityAt: getRunActivity(run),
    });
  }

  allUnlinkedRuns.sort(compareUnlinkedRuns);

  const needle = query.trim().toLowerCase();
  const hasActiveFilter = filter !== 'all' || needle !== '';

  const grouped: Record<Stage, TaskCardView[]> = {
    backlog: [],
    ready: [],
    doing: [],
    done: [],
  };

  let filteredTaskCount = 0;
  for (const card of scopedTasks) {
    if (!matchesTaskFilter(card, filter)) continue;
    const statusText = card.linkedRun ? STATUS_LABEL[card.linkedRun.status] : '';
    const modelText = card.linkedRun ? MODEL_LABEL[card.linkedRun.model] : '';
    const modelIdText = card.linkedRun ? runModelId(card.linkedRun) : '';
    const modelLabelText = card.linkedRun
      ? formatModelLabel(undefined, runProvider(card.linkedRun), modelIdText)
      : '';
    const effortText = card.linkedRun ? card.linkedRun.effort : '';
    if (
      !matchesQuery(
        [
          card.task.title,
          card.task.description,
          card.projectName,
          card.linkedRun?.name,
          statusText,
          modelText,
          modelIdText,
          modelLabelText,
          effortText,
          card.task.stage,
        ],
        needle
      )
    ) {
      continue;
    }
    grouped[card.task.stage].push(card);
    filteredTaskCount += 1;
  }

  for (const stage of STAGES) {
    grouped[stage.id].sort(compareTasksInStage);
  }

  const unlinkedRuns = allUnlinkedRuns.filter((item) => {
    if (!matchesRunFilter(item, filter)) return false;
    return matchesQuery(
      [
        item.run.name,
        item.run.brief,
        item.projectName,
        STATUS_LABEL[item.run.status],
        MODEL_LABEL[item.run.model],
        runModelId(item.run),
        formatModelLabel(undefined, runProvider(item.run), runModelId(item.run)),
        item.run.effort,
        item.run.mode,
      ],
      needle
    );
  });

  const totalTasks = scopedTasks.length;
  const completionPct =
    totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
  const activeCountForBar = scopedTasks.filter(
    (c) => c.task.stage !== 'done' && (c.isActiveRun || c.task.stage === 'doing')
  ).length;
  const failedCountForBar = scopedTasks.filter(
    (c) =>
      c.task.stage !== 'done' &&
      !c.isActiveRun &&
      c.task.stage !== 'doing' &&
      c.isFailedRun
  ).length;
  const rawActivePct =
    totalTasks > 0 ? Math.round((activeCountForBar / totalTasks) * 100) : 0;
  const activePct = Math.min(rawActivePct, Math.max(0, 100 - completionPct));
  const rawFailedPct =
    totalTasks > 0 ? Math.round((failedCountForBar / totalTasks) * 100) : 0;
  const failedPct = Math.min(
    rawFailedPct,
    Math.max(0, 100 - completionPct - activePct)
  );

  return {
    projectMap,
    scopedTasks,
    filteredTaskCount,
    grouped,
    stageCounts,
    unlinkedRuns,
    allUnlinkedRuns,
    metrics: {
      totalTasks,
      doneTasks,
      doingTasks,
      readyTasks,
      backlogTasks,
      activeTasks,
      failedTasks,
      completedTasks,
      completionPct,
      activePct,
      failedPct,
      activeRuns: runningRuns + queuedRuns,
      runningRuns,
      queuedRuns,
      failedRuns,
      completedRuns,
      unlinkedTotal: allUnlinkedRuns.length,
      unlinkedActive,
      unlinkedFailed,
    },
    hasActiveRuns: runningRuns > 0 || queuedRuns > 0,
    hasActiveFilter,
    isProjectMissing,
  };
}
