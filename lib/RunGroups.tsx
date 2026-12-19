'use client'

import { useEffect, useId, useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Clock3,
  Folder,
  Inbox,
  Search,
  Terminal,
  X,
} from 'lucide-react'
import { Provider } from './Timeline'
import {
  active,
  activityTime,
  cap,
  clock,
  compact,
  date,
  duration,
  fmt,
  label,
  model,
  projectKey,
  projectKind,
  projectTitle,
  relativeStamp,
  statuses,
  time,
} from './view'
import type { Project, Run, Snapshot } from './types'

const GROUP_PAGE_SIZE = 12
const OVERVIEW_MAX_RUNS = 5
const OVERVIEW_MAX_GROUPS = 3
const DEFAULT_OPEN_GROUPS = 2

export interface RunGroup {
  key: string
  title: string
  kind: 'managed' | 'folder' | 'external'
  runs: Run[]
  total: number
  activeCount: number
  runningCount: number
  queuedCount: number
  issueCount: number
  successCount: number
  tokens: number
  latest: number
}

function runRecency(r: Run): number {
  const act = activityTime(r)
  return act > r.start ? act : r.start
}

export function sortRunsActiveFirst(runs: Run[]): Run[] {
  return [...runs].sort((a, b) => {
    const rankA = a.status === 'running' ? 0 : a.status === 'queued' ? 1 : 2
    const rankB = b.status === 'running' ? 0 : b.status === 'queued' ? 1 : 2
    if (rankA !== rankB) return rankA - rankB
    const recDiff = runRecency(b) - runRecency(a)
    if (recDiff !== 0) return recDiff
    if (b.start !== a.start) return b.start - a.start
    return b.id.localeCompare(a.id)
  })
}

export function filterRuns(
  runs: Run[],
  projects: Pick<Project, 'id' | 'name'>[],
  query: string,
  status: string,
): Run[] {
  const needle = query.trim().toLowerCase()
  return runs.filter((r) => {
    if (status !== 'all' && r.status !== status) return false
    if (!needle) return true
    const safeRawName =
      r.source === 'studio' || (!r.name.includes('/') && !r.name.includes('\\') && r.name.length <= 42)
        ? r.name
        : ''
    const haystack = [
      label(r),
      safeRawName,
      model(r),
      r.effort,
      r.status,
      statuses[r.status],
      projectTitle(r, projects),
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

export function groupRunsByProject(
  runs: Run[],
  projects: Pick<Project, 'id' | 'name'>[],
): RunGroup[] {
  const buckets = new Map<
    string,
    { key: string; title: string; kind: 'managed' | 'folder' | 'external'; runs: Run[] }
  >()

  for (const r of runs) {
    const key = projectKey(r)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = {
        key,
        title: projectTitle(r, projects),
        kind: projectKind(r, projects),
        runs: [],
      }
      buckets.set(key, bucket)
    }
    bucket.runs.push(r)
  }

  const out: RunGroup[] = []
  for (const bucket of buckets.values()) {
    const sorted = sortRunsActiveFirst(bucket.runs)
    let activeCount = 0
    let runningCount = 0
    let queuedCount = 0
    let issueCount = 0
    let successCount = 0
    let tokens = 0
    let latest = 0

    for (const r of sorted) {
      if (r.status === 'running') {
        activeCount++
        runningCount++
      } else if (r.status === 'queued') {
        activeCount++
        queuedCount++
      } else if (r.status === 'failed' || r.status === 'interrupted') {
        issueCount++
      } else if (r.status === 'success') {
        successCount++
      }
      tokens += r.usage.total
      const rec = runRecency(r)
      if (rec > latest) latest = rec
    }

    out.push({
      key: bucket.key,
      title: bucket.title,
      kind: bucket.kind,
      runs: sorted,
      total: sorted.length,
      activeCount,
      runningCount,
      queuedCount,
      issueCount,
      successCount,
      tokens,
      latest,
    })
  }

  out.sort((a, b) => {
    const aHas = a.activeCount > 0 ? 1 : 0
    const bHas = b.activeCount > 0 ? 1 : 0
    if (aHas !== bHas) return bHas - aHas
    if (a.runningCount !== b.runningCount) return b.runningCount - a.runningCount
    if (a.activeCount !== b.activeCount) return b.activeCount - a.activeCount
    if (b.latest !== a.latest) return b.latest - a.latest
    return a.title.localeCompare(b.title)
  })

  return out
}

function buildOverviewGroups(groups: RunGroup[]): { items: Array<{ group: RunGroup; shown: Run[] }>; shownCount: number } {
  const picked = groups.slice(0, OVERVIEW_MAX_GROUPS)
  const slots = picked.map((group) => ({ group, shown: [] as Run[] }))
  let budget = OVERVIEW_MAX_RUNS

  // Give each top group at least one row so overview reflects active & recent projects.
  for (const slot of slots) {
    if (budget <= 0) break
    const first = slot.group.runs[0]
    if (first) {
      slot.shown.push(first)
      budget--
    }
  }

  // Fill remaining rows in priority order across top groups.
  let idx = 1
  while (budget > 0) {
    let added = false
    for (const slot of slots) {
      if (budget <= 0) break
      const candidate = slot.group.runs[idx]
      if (candidate) {
        slot.shown.push(candidate)
        budget--
        added = true
      }
    }
    if (!added) break
    idx++
  }

  return {
    items: slots.filter((s) => s.shown.length > 0),
    shownCount: slots.reduce((n, s) => n + s.shown.length, 0),
  }
}

function safeDomId(prefix: string, key: string): string {
  const slug = key.replace(/[^a-zA-Z0-9_-]/g, '_')
  return `${prefix}-${slug}`
}

export default function RunGroups({
  runs,
  inspect,
  more,
  projects,
}: {
  runs: Run[]
  inspect: (id: string) => void
  more?: () => void
  projects: Snapshot['projects']
}) {
  const uid = useId()
  const isOverview = Boolean(more)
  const [status, setStatus] = useState('all')
  const [query, setQuery] = useState('')
  const [toggles, setToggles] = useState<Record<string, boolean>>({})
  const [limits, setLimits] = useState<Record<string, number>>({})
  const [now, setNow] = useState(() => Date.now())

  const hasLive = useMemo(() => runs.some(active), [runs])
  useEffect(() => {
    const intervalMs = hasLive ? 5000 : 30_000
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [hasLive])

  const filtered = useMemo(
    () => (isOverview ? runs : filterRuns(runs, projects, query, status)),
    [isOverview, runs, projects, query, status],
  )
  const grouped = useMemo(
    () => groupRunsByProject(filtered, projects),
    [filtered, projects],
  )

  const overview = useMemo(
    () => (isOverview ? buildOverviewGroups(grouped) : null),
    [isOverview, grouped],
  )

  const filtering = !isOverview && (query.trim().length > 0 || status !== 'all')
  const totalActive = useMemo(() => runs.filter(active).length, [runs])
  const totalIssues = useMemo(
    () => filtered.filter((r) => r.status === 'failed' || r.status === 'interrupted').length,
    [filtered],
  )

  function isExpanded(group: RunGroup, index: number): boolean {
    if (Object.prototype.hasOwnProperty.call(toggles, group.key)) {
      return Boolean(toggles[group.key])
    }
    if (isOverview || filtering) return true
    if (group.activeCount > 0) return true
    return index < DEFAULT_OPEN_GROUPS
  }

  function toggleGroup(key: string, current: boolean) {
    setToggles((prev) => ({ ...prev, [key]: !current }))
  }

  const allExpanded =
    grouped.length > 0 && grouped.every((g, i) => isExpanded(g, i))

  function setAllGroups(open: boolean) {
    const next: Record<string, boolean> = {}
    for (const g of grouped) next[g.key] = open
    setToggles(next)
  }

  function clearFilters() {
    setQuery('')
    setStatus('all')
    setToggles({})
  }

  function renderRunRow(r: Run, compactRow: boolean) {
    const title = label(r)
    const ts = runRecency(r)
    const fullTime = ts > 0 ? `${date(ts)} at ${clock(ts)}` : ''
    const relTime = relativeStamp(ts, now)
    const durMs = duration(r, now)
    const durText = durMs > 0 ? time(durMs) : '—'
    const tokText = r.usage.total > 0 ? compact(r.usage.total) : '—'
    const tokTitle = r.usage.total > 0 ? `${fmt(r.usage.total)} tokens` : undefined
    const isRunActive = active(r)

    return (
      <button
        key={r.id}
        type="button"
        className={compactRow ? 'rg-row rg-row-compact' : 'rg-row'}
        onClick={() => inspect(r.id)}
        title={fullTime || undefined}
      >
        <span className="rg-main">
          <span className="rg-prov">
            <Provider kind={r.model} />
          </span>
          <span className="rg-text">
            <span className="rg-title-line">
              <span className="rg-title">{title}</span>
            </span>
            <span className="rg-meta">
              <span>
                {model(r)} {cap(r.effort)}
              </span>
              <span className={compactRow ? 'rg-dot' : 'rg-dot rg-meta-time-sep'} aria-hidden="true">
                ·
              </span>
              <span
                className={compactRow ? 'rg-stamp' : 'rg-stamp rg-meta-time'}
                title={fullTime || undefined}
              >
                {relTime}
              </span>
              {!compactRow && (
                <span className="rg-mobile-stats">
                  <span className="rg-dot" aria-hidden="true">
                    ·
                  </span>
                  <span>{tokText === '—' ? durText : `${tokText} tok`}</span>
                </span>
              )}
            </span>
          </span>
        </span>

        <span className={`pill rg-pill ${r.status}`}>
          {isRunActive ? (
            <CircleDashed className={r.status === 'running' ? 'rg-spin' : undefined} aria-hidden="true" />
          ) : r.status === 'success' ? (
            <Check aria-hidden="true" />
          ) : (
            <AlertCircle aria-hidden="true" />
          )}
          {statuses[r.status]}
        </span>

        {!compactRow && (
          <>
            <span className="rg-num rg-col-tok" title={tokTitle}>
              {tokText}
            </span>
            <span className="rg-num rg-col-dur">{durText}</span>
            <span className="rg-num rg-col-time" title={fullTime || undefined}>
              {relTime}
            </span>
          </>
        )}

        <ChevronRight className="rg-chev-right" size={15} aria-hidden="true" />
      </button>
    )
  }

  return (
    <section
      className={isOverview ? 'surface rg-root rg-overview' : 'surface rg-root'}
      aria-label={isOverview ? 'Recent runs summary' : 'Grouped run history'}
    >
      <style>{RUN_GROUPS_CSS}</style>

      <div className="rg-head">
        <div className="rg-head-left">
          <h2>{isOverview ? 'Recent runs' : 'Run history'}</h2>
          {isOverview ? (
            <span className="rg-count">{runs.length}</span>
          ) : (
            <span className="rg-summary">
              {filtered.length} run{filtered.length === 1 ? '' : 's'}
              {grouped.length > 0 && ` · ${grouped.length} group${grouped.length === 1 ? '' : 's'}`}
            </span>
          )}
          {!isOverview && totalActive > 0 && (
            <span className="rg-badge rg-badge-active">{totalActive} active</span>
          )}
          {!isOverview && totalIssues > 0 && (
            <span className="rg-badge rg-badge-issue">{totalIssues} issue{totalIssues === 1 ? '' : 's'}</span>
          )}
        </div>

        {more ? (
          <button type="button" className="textbtn rg-view-all" onClick={more}>
            View all <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        ) : (
          grouped.length > 1 && (
            <button
              type="button"
              className="rg-link-btn"
              onClick={() => setAllGroups(!allExpanded)}
            >
              {allExpanded ? 'Collapse all' : 'Expand all'}
            </button>
          )
        )}
      </div>

      {!isOverview && (
        <div className="rg-toolbar">
          <div className="searchbox rg-search">
            <Search aria-hidden="true" />
            <input
              type="search"
              aria-label="Search runs"
              placeholder="Search task, project, model or effort"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="rg-clear-btn"
                aria-label="Clear search"
                onClick={() => setQuery('')}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <select
            className="rg-select"
            aria-label="Filter status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="all">All statuses</option>
            {Object.entries(statuses).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
      )}

      {isOverview ? (
        overview && overview.items.length > 0 ? (
          <div className="rg-groups rg-groups-compact">
            {overview.items.map(({ group, shown }, index) => {
              const open = isExpanded(group, index)
              const headId = safeDomId(`${uid}-ov-h`, group.key)
              const panelId = safeDomId(`${uid}-ov-p`, group.key)
              return (
                <div
                  key={group.key}
                  className={group.activeCount > 0 ? 'rg-group rg-group-active' : 'rg-group'}
                >
                  <button
                    type="button"
                    id={headId}
                    className="rg-group-btn rg-group-btn-compact"
                    aria-expanded={open}
                    aria-controls={panelId}
                    onClick={() => toggleGroup(group.key, open)}
                  >
                    <ChevronDown
                      className={open ? 'rg-arrow rg-arrow-open' : 'rg-arrow'}
                      size={14}
                      aria-hidden="true"
                    />
                    <span className={`rg-folder rg-folder-${group.kind}`} aria-hidden="true">
                      {group.kind === 'managed' ? <Folder size={13} /> : <Terminal size={13} />}
                    </span>
                    <span className="rg-group-name">{group.title}</span>
                    {group.kind !== 'managed' && <span className="rg-cli-tag">CLI</span>}
                    <span className="rg-count">{group.total}</span>
                    {group.activeCount > 0 && (
                      <span className="rg-badge rg-badge-active">{group.activeCount} live</span>
                    )}
                    <span className="rg-group-right">
                      <span className="rg-group-time">{relativeStamp(group.latest, now)}</span>
                    </span>
                  </button>
                  {open && (
                    <div id={panelId} role="region" aria-labelledby={headId} className="rg-list">
                      {shown.map((r) => renderRunRow(r, true))}
                    </div>
                  )}
                </div>
              )
            })}
            {runs.length > overview.shownCount && more && (
              <button type="button" className="rg-more-footer" onClick={more}>
                Showing {overview.shownCount} of {runs.length} runs · View full history
              </button>
            )}
          </div>
        ) : (
          <div className="noData rg-empty">
            <Inbox aria-hidden="true" />
            <span>No runs yet</span>
          </div>
        )
      ) : grouped.length > 0 ? (
        <div className="rg-groups">
          {grouped.map((group, index) => {
            const open = isExpanded(group, index)
            const headId = safeDomId(`${uid}-h`, group.key)
            const panelId = safeDomId(`${uid}-p`, group.key)
            const limit = limits[group.key] ?? GROUP_PAGE_SIZE
            const visibleRuns = group.runs.slice(0, limit)
            const remaining = group.runs.length - visibleRuns.length

            return (
              <div
                key={group.key}
                className={group.activeCount > 0 ? 'rg-group rg-group-active' : 'rg-group'}
              >
                <button
                  type="button"
                  id={headId}
                  className="rg-group-btn"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggleGroup(group.key, open)}
                >
                  <ChevronDown
                    className={open ? 'rg-arrow rg-arrow-open' : 'rg-arrow'}
                    size={15}
                    aria-hidden="true"
                  />
                  <span className={`rg-folder rg-folder-${group.kind}`} aria-hidden="true">
                    {group.kind === 'managed' ? <Folder size={14} /> : <Terminal size={14} />}
                  </span>
                  <span className="rg-group-name">{group.title}</span>
                  {group.kind !== 'managed' && <span className="rg-cli-tag">CLI</span>}
                  <span className="rg-count" aria-label={`${group.total} runs`}>
                    {group.total}
                  </span>
                  {group.activeCount > 0 && (
                    <span className="rg-badge rg-badge-active">{group.activeCount} active</span>
                  )}
                  {group.issueCount > 0 && (
                    <span className="rg-badge rg-badge-issue">
                      {group.issueCount} issue{group.issueCount === 1 ? '' : 's'}
                    </span>
                  )}
                  <span className="rg-group-right">
                    {group.tokens > 0 && (
                      <span className="rg-group-tok" title={`${fmt(group.tokens)} total tokens`}>
                        {compact(group.tokens)} tok
                      </span>
                    )}
                    <span
                      className="rg-group-time"
                      title={group.latest > 0 ? `${date(group.latest)} at ${clock(group.latest)}` : undefined}
                    >
                      <Clock3 size={12} aria-hidden="true" />
                      {relativeStamp(group.latest, now)}
                    </span>
                  </span>
                </button>

                {open && (
                  <div id={panelId} role="region" aria-labelledby={headId} className="rg-list">
                    <div className="rg-cols-head" aria-hidden="true">
                      <span>Task</span>
                      <span>Status</span>
                      <span className="rg-num">Tokens</span>
                      <span className="rg-num">Duration</span>
                      <span className="rg-num">Activity</span>
                      <span />
                    </div>
                    {visibleRuns.map((r) => renderRunRow(r, false))}
                    {remaining > 0 && (
                      <button
                        type="button"
                        className="rg-show-more"
                        onClick={() =>
                          setLimits((prev) => ({
                            ...prev,
                            [group.key]: limit + GROUP_PAGE_SIZE,
                          }))
                        }
                      >
                        Show {Math.min(remaining, GROUP_PAGE_SIZE)} more in {group.title} ({remaining} remaining)
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="noData rg-empty">
          <Inbox aria-hidden="true" />
          <span>No matching runs</span>
          {filtering && (
            <button type="button" className="secondary rg-reset-btn" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}
    </section>
  )
}

const RUN_GROUPS_CSS = `
.rg-root {
  padding: 18px 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.rg-overview {
  padding: 16px 18px 14px;
  gap: 10px;
}
.rg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.rg-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.rg-head h2 {
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.4px;
}
.rg-summary {
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.rg-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 19px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--bg);
  color: var(--muted);
  font-size: 11px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--line);
}
.rg-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.rg-badge-active {
  background: var(--lav);
  color: var(--purple);
}
.rg-badge-issue {
  background: var(--err-bg);
  color: var(--err);
}
.rg-link-btn {
  font-size: 12px;
  font-weight: 600;
  color: var(--purple);
  padding: 4px 8px;
  border-radius: 7px;
}
.rg-link-btn:hover {
  background: var(--lav);
}
.rg-view-all {
  white-space: nowrap;
}
.rg-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.rg-search {
  flex: 1 1 220px;
  min-width: 0;
  padding: 7px 10px;
  border-radius: 10px;
  gap: 7px;
  background: var(--panel, #fff);
  border: 1px solid var(--line);
}
.rg-search input {
  font-size: 13px;
  background: transparent;
}
.rg-clear-btn {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  flex-shrink: 0;
}
.rg-clear-btn:hover {
  background: var(--bg);
  color: var(--ink);
}
.rg-select {
  border: 1px solid var(--line);
  background: var(--panel, #fff);
  color: var(--ink);
  border-radius: 10px;
  padding: 8px 11px;
  font-size: 13px;
  font-weight: 500;
  min-height: 36px;
  cursor: pointer;
}
.rg-groups {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.rg-groups-compact {
  gap: 7px;
}
.rg-group {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
  background: var(--panel, #fff);
}
.rg-group-active {
  border-color: color-mix(in srgb, var(--purple) 36%, var(--line));
}
.rg-group-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  text-align: left;
  background: color-mix(in srgb, var(--bg) 65%, transparent);
  min-width: 0;
  transition: background 0.14s ease;
}
.rg-group-btn:hover {
  background: color-mix(in srgb, var(--lav) 55%, var(--bg));
}
.rg-group-active > .rg-group-btn {
  background: color-mix(in srgb, var(--lav) 62%, var(--panel, #fff));
}
.rg-group-btn-compact {
  padding: 7px 10px;
  gap: 6px;
}
.rg-arrow {
  color: var(--muted);
  transform: rotate(-90deg);
  transition: transform 0.16s ease;
  flex-shrink: 0;
}
.rg-arrow-open {
  transform: rotate(0deg);
}
.rg-folder {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--lav);
  color: var(--purple);
}
.rg-folder-folder,
.rg-folder-external {
  background: color-mix(in srgb, var(--bg) 85%, var(--line));
  color: var(--muted);
}
.rg-group-btn-compact .rg-folder {
  width: 21px;
  height: 21px;
  border-radius: 6px;
}
.rg-group-name {
  font-family: var(--display);
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.2px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.rg-group-btn-compact .rg-group-name {
  font-size: 12.5px;
}
.rg-cli-tag {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 1px 5px;
  flex-shrink: 0;
}
.rg-group-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.rg-group-tok {
  white-space: nowrap;
  font-weight: 550;
}
.rg-group-time {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.rg-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
}
.rg-cols-head {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 104px 74px 72px 92px 16px;
  gap: 10px;
  padding: 6px 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  background: color-mix(in srgb, var(--bg) 42%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
}
.rg-row {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 104px 74px 72px 92px 16px;
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 9px 12px;
  text-align: left;
  font-size: 13px;
  border-top: 1px solid color-mix(in srgb, var(--line) 68%, transparent);
  transition: background 0.12s ease;
  min-width: 0;
}
.rg-cols-head + .rg-row,
.rg-list > .rg-row:first-child {
  border-top: 0;
}
.rg-row:hover {
  background: color-mix(in srgb, var(--lav) 45%, transparent);
}
.rg-row-compact {
  grid-template-columns: minmax(120px, 1fr) auto 14px;
  padding: 7px 10px;
  gap: 8px;
}
.rg-main {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.rg-prov {
  flex-shrink: 0;
  display: inline-flex;
}
.rg-prov .provider {
  width: 26px;
  height: 26px;
  border-radius: 8px;
}
.rg-prov .provider svg {
  width: 14px;
  height: 14px;
}
.rg-row-compact .rg-prov .provider {
  width: 24px;
  height: 24px;
  border-radius: 7px;
}
.rg-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}
.rg-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.rg-title {
  font-size: 13px;
  font-weight: 620;
  letter-spacing: -0.15px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rg-row-compact .rg-title {
  font-size: 12.5px;
}
.rg-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.rg-dot {
  opacity: 0.6;
}
.rg-mobile-stats {
  display: none;
  align-items: center;
  gap: 4px;
}
.rg-meta-time,
.rg-meta-time-sep {
  display: none;
}
.rg-pill {
  justify-self: start;
  white-space: nowrap;
}
.rg-num {
  text-align: right;
  font-size: 12px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.rg-col-time {
  color: var(--muted);
}
.rg-chev-right {
  color: var(--muted);
  justify-self: end;
  opacity: 0.72;
}
.rg-row:hover .rg-chev-right {
  color: var(--purple);
  opacity: 1;
}
.rg-show-more {
  width: 100%;
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--purple);
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--bg) 50%, transparent);
}
.rg-show-more:hover {
  background: var(--lav);
}
.rg-more-footer {
  width: 100%;
  padding: 6px 8px 2px;
  font-size: 12px;
  font-weight: 550;
  color: var(--purple);
  text-align: center;
}
.rg-more-footer:hover {
  text-decoration: underline;
}
.rg-empty {
  min-height: 150px;
}
.rg-reset-btn {
  padding: 7px 13px;
  min-height: 34px;
  font-size: 12px;
}
.rg-spin {
  animation: rg-rotate 1.4s linear infinite;
}
@keyframes rg-rotate {
  to {
    transform: rotate(360deg);
  }
}

/* Dark theme purple harmony */
[data-theme='dark'] .rg-group {
  background: var(--panel, #131222);
  border-color: var(--line, #28233f);
}
[data-theme='dark'] .rg-group-active {
  border-color: var(--lav-border, #4d287a);
}
[data-theme='dark'] .rg-group-btn {
  background: #181629;
}
[data-theme='dark'] .rg-group-btn:hover {
  background: #211d36;
}
[data-theme='dark'] .rg-group-active > .rg-group-btn {
  background: var(--lav, #24143a);
}
[data-theme='dark'] .rg-folder-folder,
[data-theme='dark'] .rg-folder-external {
  background: #221d36;
  color: var(--muted);
}
[data-theme='dark'] .rg-cols-head {
  background: #100f1e;
  border-bottom-color: var(--line, #28233f);
}
[data-theme='dark'] .rg-row {
  border-top-color: #211d36;
}
[data-theme='dark'] .rg-row:hover {
  background: #1a172b;
}
[data-theme='dark'] .rg-search,
[data-theme='dark'] .rg-select {
  background: #100f1e;
  border-color: var(--line, #28233f);
  color: var(--ink);
}
[data-theme='dark'] .rg-count {
  background: #201c34;
  border-color: var(--line, #28233f);
  color: var(--muted);
}
[data-theme='dark'] .rg-badge-issue,
[data-theme='dark'] .rg-pill.failed,
[data-theme='dark'] .rg-pill.interrupted {
  background: var(--err-bg, #33181e);
  color: var(--err, #f58a8a);
}
[data-theme='dark'] .rg-pill.queued {
  background: var(--warn-bg, #2c2010);
  color: var(--warn, #f2ba5c);
}
[data-theme='dark'] .rg-pill.cancelled {
  background: #201c34;
  color: var(--muted);
}
[data-theme='dark'] .rg-pill.running {
  background: var(--lav);
  color: var(--purple);
}
[data-theme='dark'] .rg-show-more {
  background: #100f1e;
  border-top-color: var(--line, #28233f);
}
[data-theme='dark'] .rg-show-more:hover {
  background: var(--lav, #24143a);
}

@media (max-width: 860px) {
  .rg-cols-head,
  .rg-row:not(.rg-row-compact) {
    grid-template-columns: minmax(150px, 1fr) 98px 70px 68px 14px;
  }
  .rg-cols-head > span:nth-child(5),
  .rg-col-time {
    display: none;
  }
  .rg-meta-time,
  .rg-meta-time-sep {
    display: inline;
  }
  .rg-group-tok {
    display: none;
  }
}

@media (max-width: 600px) {
  .rg-root {
    padding: 14px 12px 12px;
  }
  .rg-overview {
    padding: 13px 12px 10px;
  }
  .rg-toolbar {
    flex-direction: column;
    align-items: stretch;
  }
  .rg-search {
    flex: 1 1 auto;
    width: 100%;
  }
  .rg-select {
    width: 100%;
  }
  .rg-group-btn {
    flex-wrap: wrap;
    row-gap: 5px;
    padding: 9px 10px;
  }
  .rg-group-right {
    margin-left: 0;
  }
  .rg-cols-head {
    display: none;
  }
  .rg-row:not(.rg-row-compact) {
    grid-template-columns: minmax(0, 1fr) auto 14px;
    padding: 9px 10px;
    gap: 7px;
  }
  .rg-col-tok,
  .rg-col-dur {
    display: none;
  }
  .rg-mobile-stats {
    display: inline-flex;
  }
  .rg-prov .provider {
    width: 22px;
    height: 22px;
    border-radius: 6px;
  }
  .rg-pill {
    font-size: 10.5px;
    padding: 3px 7px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rg-arrow,
  .rg-group-btn,
  .rg-row,
  .rg-spin {
    transition: none;
    animation: none;
  }
}
`
