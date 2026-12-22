import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import {
  defaultWorkerChoice,
  formatWorkerPillText,
  formatWorkerSummary,
  offlineManagers,
  parseWorkerChoice,
  shortWorkerModelLabel,
  workerChoiceEqual,
  workerRequiresAuthorization,
  workerRouteKind,
  workerRouteNote,
  withCustomModels,
} from './models'
import {
  PreClaimError,
  buildCeoPrompt,
  buildPmPrompt,
  buildPrompt,
  contextHashFor,
  info,
  newSession,
  running,
  turn,
} from './manager'
import { dispatchPrompt, proposal } from './handoff'
import { buildEnginePlan } from './engineStudio'
import { TeamWorkerPopover } from './TeamChat'
import {
  applyProjectDefaultsToHome,
  createInitialHomeState,
  hasMeaningfulDraft,
  switchHomeProjectState,
} from './Chat'
import type { Manager, Project, Run, Session, WorkerChoice } from './types'

const noop = () => {}

function makeManagers(customModels?: Partial<Record<'codex' | 'claude' | 'agy', string[]>>): Manager[] {
  return withCustomModels(offlineManagers({ codex: true, claude: true, agy: true }), customModels)
}

function makeRun(patch?: Partial<Run>): Run {
  return {
    id: '11111111-2222-4333-8444-555555555555',
    name: 'Worker task',
    project: 'p1',
    model: 'helium',
    effort: 'medium',
    mode: 'plan',
    status: 'queued',
    start: 1_700_000_000_000,
    end: null,
    usage: { input: 0, output: 0, thinking: 0, cached: 0, total: 0 },
    events: [],
    report: '',
    files: [],
    diff: '',
    source: 'studio',
    brief: 'Inspect fixture.',
    ...patch,
  }
}

function makeSessionWithWorker(
  worker: WorkerChoice | undefined,
  opts?: {
    access?: Session['access']
    team?: Session['team']
    messages?: Session['messages']
    status?: Session['status']
  },
): Session {
  const s = newSession(
    {
      project: 'p1',
      provider: 'codex',
      model: 'gpt-6.3-astra',
      effort: 'medium',
      access: opts?.access ?? 'edit',
      ...(opts?.team ? { team: opts.team } : {}),
      ...(worker ? { worker } : {}),
    },
    'Build feature',
  )
  if (opts?.status) s.status = opts.status
  if (opts?.messages) s.messages = opts.messages
  return s
}

describe('Team worker selection, routing metadata, and popover rendering', () => {
  it('classifies worker routes, authorization rules, and pill labels independently of Astra', () => {
    const mgrs = makeManagers({ codex: ['gpt-7-preview'] })

    const heliumMed: WorkerChoice = { provider: 'agy', model: 'gemini-helium', effort: 'medium' }
    const heliumXHigh: WorkerChoice = { provider: 'agy', model: 'gemini-helium', effort: 'xhigh' }
    const opus55Med: WorkerChoice = { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }
    const opus56High: WorkerChoice = { provider: 'claude', model: 'claude-opus-5-6', effort: 'high' }
    const sonnet55Max: WorkerChoice = { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'max' }
    const codexDef: WorkerChoice = { provider: 'codex', model: 'gpt-6.3-astra', effort: '' }
    const neonHigh: WorkerChoice = { provider: 'agy', model: 'gemini-4-neon', effort: 'high' }

    assert.equal(workerRouteKind(heliumMed), 'helium-engine')
    assert.equal(workerRequiresAuthorization(heliumMed), false)
    assert.match(workerRouteNote(heliumMed), /Orkestra engine/i)

    assert.equal(workerRouteKind(opus55Med), 'opus-launcher')
    assert.equal(workerRequiresAuthorization(opus55Med), true)
    assert.match(workerRouteNote(opus55Med), /opus-worker/i)
    assert.match(workerRouteNote(opus55Med), /never engine/i)
    assert.match(workerRouteNote(opus55Med), /separate per-task authorization/i)

    assert.equal(workerRouteKind(opus56High), 'claude-direct')
    assert.equal(workerRequiresAuthorization(opus56High), true)
    assert.match(workerRouteNote(opus56High), /Claude Code CLI/i)
    assert.match(workerRouteNote(opus56High), /never engine/i)

    assert.equal(workerRouteKind(sonnet55Max), 'claude-direct')
    assert.equal(workerRequiresAuthorization(sonnet55Max), true)

    assert.equal(workerRouteKind(codexDef), 'codex-direct')
    assert.equal(workerRequiresAuthorization(codexDef), false)
    assert.match(workerRouteNote(codexDef), /Codex CLI/i)
    assert.match(workerRouteNote(codexDef), /never engine/i)

    assert.equal(workerRouteKind(neonHigh), 'agy-direct')
    assert.equal(workerRequiresAuthorization(neonHigh), false)
    assert.match(workerRouteNote(neonHigh), /Antigravity CLI/i)
    assert.match(workerRouteNote(neonHigh), /never engine/i)

    assert.equal(formatWorkerPillText(null, mgrs), 'Team')
    assert.equal(formatWorkerPillText(undefined, mgrs), 'Team')
    assert.equal(formatWorkerPillText(heliumXHigh, mgrs), 'Team · Helium · XHigh')
    assert.equal(formatWorkerPillText(opus55Med, mgrs), 'Team · Opus 5.5 · Medium')
    assert.equal(formatWorkerPillText(opus56High, mgrs), 'Team · Opus 5.6 · High')
    assert.equal(formatWorkerPillText(codexDef, mgrs), 'Team · Astra 6.3 · Default')
    assert.equal(formatWorkerPillText(neonHigh, mgrs), 'Team · Neon · High')
    assert.equal(shortWorkerModelLabel(mgrs, heliumMed), 'Helium')
    assert.equal(formatWorkerSummary(opus55Med, mgrs), 'Opus 5.5 · Medium')

    assert.equal(workerChoiceEqual(heliumMed, { provider: 'agy', model: 'gemini-helium', effort: 'medium' }), true)
    assert.equal(workerChoiceEqual(heliumMed, heliumXHigh), false)
    assert.equal(workerChoiceEqual(null, heliumMed), false)
  })

  it('derives safe defaults and clamps Helium effort up to Medium', () => {
    assert.deepEqual(defaultWorkerChoice(undefined), {
      provider: 'agy',
      model: 'gemini-helium',
      effort: 'medium',
    })
    assert.deepEqual(defaultWorkerChoice({ effort: 'low' }), {
      provider: 'agy',
      model: 'gemini-helium',
      effort: 'medium',
    })
    assert.deepEqual(defaultWorkerChoice({ effort: 'default' }), {
      provider: 'agy',
      model: 'gemini-helium',
      effort: 'medium',
    })
    assert.deepEqual(defaultWorkerChoice({ effort: 'xhigh' }), {
      provider: 'agy',
      model: 'gemini-helium',
      effort: 'xhigh',
    })
    assert.deepEqual(
      defaultWorkerChoice({
        effort: 'medium',
        workerDefault: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
      }),
      { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
    )
    // Invalid saved workerDefault falls back safely to Helium Medium
    assert.deepEqual(
      defaultWorkerChoice({
        effort: 'high',
        workerDefault: { provider: 'agy', model: 'gemini-helium', effort: 'low' },
      }),
      { provider: 'agy', model: 'gemini-helium', effort: 'high' },
    )
  })

  it('renders TeamWorkerPopover with independent worker controls, route notes, Opus auth warning, and CEO+PM link', () => {
    const mgrs = makeManagers()
    const opus55: WorkerChoice = { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }

    const opusHtml = render(
      React.createElement(TeamWorkerPopover, {
        value: opus55,
        effectiveWorker: opus55,
        managers: mgrs,
        idPrefix: 'tw-opus',
        showCeoPmSection: true,
        isTeamMode: false,
        onChange: noop,
        onReset: noop,
        onToggleTeamMode: noop,
      }),
    )
    assert.ok(opusHtml.includes('team-worker-popover'))
    assert.ok(opusHtml.includes('team-worker-provider'))
    assert.ok(opusHtml.includes('team-worker-model'))
    assert.ok(opusHtml.includes('team-worker-effort'))
    assert.ok(opusHtml.includes('team-worker-reset'))
    assert.ok(opusHtml.includes('team-worker-auth-note'))
    assert.ok(opusHtml.includes('opus-worker'))
    assert.ok(opusHtml.includes('does not authorize'))
    assert.ok(opusHtml.includes('Two-provider chat (CEO + PM)'))
    assert.equal(opusHtml.includes('claude-opus-5-6'), false)
    assert.ok(opusHtml.includes('value="medium"'))
    assert.equal(opusHtml.includes('value="high"'), false)
    assert.equal(opusHtml.includes('value="low"'), false)

    const defaultHelium: WorkerChoice = { provider: 'agy', model: 'gemini-helium', effort: 'medium' }
    const defHtml = render(
      React.createElement(TeamWorkerPopover, {
        value: null,
        effectiveWorker: defaultHelium,
        managers: mgrs,
        idPrefix: 'tw-def',
        showCeoPmSection: false,
        onChange: noop,
        onReset: noop,
      }),
    )
    assert.ok(defHtml.includes('Direct'))
    assert.ok(defHtml.includes('No Team worker selected'))
    assert.ok(defHtml.includes('works directly'))
    assert.ok(defHtml.includes('optional worker (not active until selected)'))
    assert.ok(defHtml.includes('team-worker-provider'))
    assert.ok(defHtml.includes('team-worker-model'))
    assert.ok(defHtml.includes('team-worker-effort'))
    assert.ok(defHtml.includes('value="agy"'))
    assert.ok(defHtml.includes('value="claude"'))
    assert.ok(defHtml.includes('value="codex"'))
    assert.ok(defHtml.includes('value="gemini-helium"'))
    assert.ok(defHtml.includes('value="gemini-4-neon"'))
    assert.ok(defHtml.includes('value="medium"'))
    assert.ok(defHtml.includes('value="high"'))
    assert.ok(defHtml.includes('value="xhigh"'))
    assert.ok(defHtml.includes('team-worker-enable'))
    assert.ok(defHtml.includes('>Delegate to Helium · Medium</button>'))
    assert.equal(defHtml.includes('team-worker-reset'), false)
    assert.equal(defHtml.includes('team-worker-auth-note'), false)
    assert.equal(defHtml.includes('team-ceo-pm-toggle'), false)
    assert.equal(defHtml.includes('Orkestra engine'), false)
    assert.equal(defHtml.includes('value="low"'), false)
    assert.equal(defHtml.includes('Default (provider)'), false)

    const savingDefHtml = render(
      React.createElement(TeamWorkerPopover, {
        value: null,
        effectiveWorker: defaultHelium,
        managers: mgrs,
        idPrefix: 'tw-def-save',
        saving: true,
        showCeoPmSection: false,
        onChange: noop,
        onReset: noop,
      }),
    )
    assert.ok(savingDefHtml.includes('Saving…'))
    assert.ok(savingDefHtml.includes('data-testid="team-worker-enable" class="composer-guidance-action team-worker-enable" disabled=""'))
    assert.ok(savingDefHtml.includes('data-testid="team-worker-model" disabled=""'))
    assert.ok(savingDefHtml.includes('data-testid="team-worker-effort" disabled=""'))

    const heliumSelectedHtml = render(
      React.createElement(TeamWorkerPopover, {
        value: defaultHelium,
        effectiveWorker: defaultHelium,
        managers: mgrs,
        idPrefix: 'tw-he',
        showCeoPmSection: false,
        onChange: noop,
        onReset: noop,
      }),
    )
    assert.ok(heliumSelectedHtml.includes('Clear worker'))
    assert.ok(heliumSelectedHtml.includes('Orkestra engine'))
    assert.ok(heliumSelectedHtml.includes('team-worker-provider'))
    assert.ok(heliumSelectedHtml.includes('team-worker-model'))
    assert.ok(heliumSelectedHtml.includes('team-worker-effort'))
    assert.equal(heliumSelectedHtml.includes('team-worker-enable'), false)
    assert.equal(heliumSelectedHtml.includes('team-worker-default-tag'), false)

    const errHtml = render(
      React.createElement(TeamWorkerPopover, {
        value: defaultHelium,
        effectiveWorker: defaultHelium,
        managers: mgrs,
        idPrefix: 'tw-err',
        error: 'Helium minimum effort is Medium.',
        providerAvailable: false,
        unavailableMessage: 'Antigravity CLI missing.',
        onChange: noop,
        onReset: noop,
      }),
    )
    assert.ok(errHtml.includes('team-worker-error'))
    assert.ok(errHtml.includes('Helium minimum effort is Medium.'))
    assert.ok(errHtml.includes('Antigravity CLI missing.'))
  })
})

describe('Team worker persistence and per-chat draft isolation', () => {
  it('persists worker independently on sessions, exposes it in info(), and rotates contextHash on change', () => {
    const opus55: WorkerChoice = { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }
    const heliumXHigh: WorkerChoice = { provider: 'agy', model: 'gemini-helium', effort: 'xhigh' }

    const sDefault = makeSessionWithWorker(undefined)
    assert.equal(sDefault.worker, undefined)
    assert.equal('worker' in info(sDefault), false)

    const sOpus = makeSessionWithWorker(opus55)
    assert.equal(sOpus.provider, 'codex')
    assert.equal(sOpus.model, 'gpt-6.3-astra')
    assert.equal(sOpus.effort, 'medium')
    assert.deepEqual(sOpus.worker, opus55)
    assert.deepEqual(info(sOpus).worker, opus55)

    // Changing worker changes context hash so the next manager turn receives updated routing instructions.
    const hNone = contextHashFor('edit', undefined, 't1', 'single', undefined)
    const hHelium = contextHashFor('edit', undefined, 't1', 'single', heliumXHigh)
    const hOpus = contextHashFor('edit', undefined, 't1', 'single', opus55)
    assert.notEqual(hNone, hHelium)
    assert.notEqual(hHelium, hOpus)
    assert.notEqual(hNone, hOpus)
    assert.equal(contextHashFor('edit', undefined, 't1', 'single', undefined), hNone)
  })

  it('preserves worker choice per project draft and carries unscoped worker selection into a new project', () => {
    const mgrs = makeManagers()
    const p1: Project = { id: 'p1', name: 'One', path: '/one' }
    const p2: Project = { id: 'p2', name: 'Two', path: '/two' }
    const opus: WorkerChoice = { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }

    const unscoped = {
      ...createInitialHomeState(''),
      provider: 'codex' as const,
      model: 'gpt-6.3-astra',
      effort: 'medium',
      worker: opus,
    }
    assert.equal(hasMeaningfulDraft(unscoped), true)

    const intoP1 = switchHomeProjectState(unscoped, '', 'p1', p1, mgrs)
    assert.deepEqual(intoP1.worker, opus)
    assert.equal(intoP1.model, 'gpt-6.3-astra')

    const intoP2 = switchHomeProjectState(intoP1, 'p1', 'p2', p2, mgrs)
    assert.equal(intoP2.worker, null)

    const backToP1 = switchHomeProjectState(intoP2, 'p2', 'p1', p1, mgrs)
    assert.deepEqual(backToP1.worker, opus)

    const reset = applyProjectDefaultsToHome(backToP1, p1, mgrs)
    assert.equal(reset.worker, null)
  })
})

describe('Team worker dispatch prompts, proposal gates, and engine boundaries', () => {
  it('applies selected worker to manager and PM prompts while preserving read-only and Opus guardrails', () => {
    const heliumXHigh = makeSessionWithWorker({ provider: 'agy', model: 'gemini-helium', effort: 'xhigh' })
    const hp = buildPrompt(heliumXHigh, '/proj', '/briefs', 'refactor module', true)
    assert.ok(hp.includes('engine.mjs'))
    assert.ok(hp.includes('"effort":"xhigh"'))
    assert.match(hp, /minimum medium/i)

    const opus55Med = makeSessionWithWorker({ provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' })
    const op = buildPrompt(opus55Med, '/proj', '/briefs', 'review security', true)
    assert.ok(op.includes('opus-worker'))
    assert.ok(op.includes('--authorized-for-task'))
    assert.match(op, /does NOT authorize running it/i)
    assert.match(op, /NEVER route Opus or Claude workers through/i)

    const opus56High = makeSessionWithWorker({ provider: 'claude', model: 'claude-opus-5-6', effort: 'high' })
    const o56p = buildPrompt(opus56High, '/proj', '/briefs', 'audit auth', true)
    assert.ok(o56p.includes('--model claude-opus-5-6'))
    assert.ok(o56p.includes('--effort high'))
    assert.match(o56p, /NEVER route Claude or Opus workers through/i)
    assert.match(o56p, /separate explicit user permission/i)

    const codexW = makeSessionWithWorker({ provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' })
    const cp = buildPrompt(codexW, '/proj', '/briefs', 'write tests', true)
    assert.ok(cp.includes('codex exec'))
    assert.ok(cp.includes('-m gpt-6.3-astra'))
    assert.ok(cp.includes('model_reasoning_effort="high"'))
    assert.match(cp, /NEVER route Codex workers through/i)

    const neonW = makeSessionWithWorker({ provider: 'agy', model: 'gemini-4-neon', effort: 'medium' })
    const np = buildPrompt(neonW, '/proj', '/briefs', 'analyze perf', true)
    assert.ok(np.includes('--model gemini-4-neon-medium'))
    assert.match(np, /NEVER route non-Helium Google workers through/i)

    // Follow-up turn keeps selected worker reminder
    opus55Med.thread = 't-1'
    opus55Med.contextHash = contextHashFor('edit', undefined, 't-1', 'single', opus55Med.worker)
    const follow = buildPrompt(opus55Med, '/proj', '/briefs', 'continue', false)
    assert.ok(follow.includes('Selected Team worker: Opus 5.5'))
    assert.match(follow, /legacy opus-worker subscription helper only/i)

    // Read-only session never includes worker launch commands
    const readOnly = makeSessionWithWorker(
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
      { access: 'read' },
    )
    const roPrompt = buildPrompt(readOnly, '/proj', '/briefs', 'explain code', true)
    assert.match(roPrompt, /READ ONLY/)
    assert.equal(roPrompt.includes('--authorized-for-task'), false)

    // Team CEO + PM sessions respect selected worker on PM and keep CEO read-only
    const teamOpus = newSession(
      {
        project: 'p1',
        provider: 'claude',
        model: 'claude-opus-5-5',
        effort: 'high',
        access: 'edit',
        team: { ceo: 'codex', ceoEffort: 'high' },
        worker: { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
      },
      'plan task',
    )
    const ceoP = buildCeoPrompt(teamOpus, '/proj', 'plan task', true)
    assert.match(ceoP, /READ ONLY/)
    assert.match(ceoP, /does NOT authorize/i)
    const pmP = buildPmPrompt(teamOpus, '/proj', '/briefs', 'plan task', true, 'Do minimal scope.')
    assert.ok(pmP.includes('opus-worker'))
    assert.ok(pmP.includes('--authorized-for-task'))
    assert.match(pmP, /NEVER route Opus or Claude workers through/i)
  })

  it('validates /dispatch prompts and proposals strictly against the chat Team worker and never allows LLM self-auth', () => {
    const mgrs = makeManagers()

    // Helium (default) preserves exact 4-key contract
    const heliumDisp = dispatchPrompt('/dispatch fix bug', true, '/proj', {
      provider: 'agy',
      model: 'gemini-helium',
      effort: 'xhigh',
    })
    assert.ok(heliumDisp.includes('"kind":"helium"'))
    assert.ok(heliumDisp.includes('xhigh'))

    // Non-Helium Opus 5.5 Medium proposal
    const opusDisp = dispatchPrompt('/dispatch audit auth', true, '/proj', {
      provider: 'claude',
      model: 'claude-opus-5-5',
      effort: 'medium',
    })
    assert.ok(opusDisp.includes('"kind":"opus"'))
    assert.match(opusDisp, /Do NOT include any "authorized" field/i)
    assert.match(opusDisp, /legacy opus-worker subscription helper only/i)

    const validOpusJson = JSON.stringify({
      kind: 'opus',
      name: 'Auth audit',
      brief: 'Audit auth flow read-only.',
      mode: 'plan',
      effort: 'medium',
    })
    const opusSess = makeSessionWithWorker(
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
      {
        messages: [
          { id: 'u1', role: 'user', text: '/dispatch audit auth', at: 1 },
          { id: 'a1', role: 'assistant', text: validOpusJson, at: 2 },
        ],
      },
    )
    const parsedOpus = proposal(opusSess, mgrs)
    assert.deepEqual(parsedOpus, {
      name: 'Auth audit',
      brief: 'Audit auth flow read-only.',
      mode: 'plan',
      effort: 'medium',
      kind: 'opus',
      provider: 'claude',
      modelId: 'claude-opus-5-5',
    })
    assert.equal('authorized' in (parsedOpus || {}), false)

    // LLM attempting to smuggle authorized:true must be rejected
    const smuggledOpus = makeSessionWithWorker(
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
      {
        messages: [
          { id: 'u1', role: 'user', text: '/dispatch audit auth', at: 1 },
          {
            id: 'a1',
            role: 'assistant',
            text: JSON.stringify({
              kind: 'opus',
              name: 'Auth audit',
              brief: 'Audit auth flow.',
              mode: 'plan',
              effort: 'medium',
              authorized: true,
            }),
            at: 2,
          },
        ],
      },
    )
    assert.equal(proposal(smuggledOpus, mgrs), undefined)

    // Stale kind mismatch after user changed chat Team worker must be rejected
    const staleHelium = makeSessionWithWorker(
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
      {
        messages: [
          { id: 'u1', role: 'user', text: '/dispatch audit auth', at: 1 },
          {
            id: 'a1',
            role: 'assistant',
            text: JSON.stringify({
              kind: 'helium',
              name: 'Old proposal',
              brief: 'Wrong worker kind.',
              mode: 'plan',
              effort: 'high',
            }),
            at: 2,
          },
        ],
      },
    )
    assert.equal(proposal(staleHelium, mgrs), undefined)

    // Unsupported effort for selected Codex worker must be rejected
    const badCodexEffort = makeSessionWithWorker(
      { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
      {
        messages: [
          { id: 'u1', role: 'user', text: '/dispatch run checks', at: 1 },
          {
            id: 'a1',
            role: 'assistant',
            text: JSON.stringify({
              kind: 'codex',
              name: 'Checks',
              brief: 'Run checks.',
              mode: 'plan',
              effort: 'max',
            }),
            at: 2,
          },
        ],
      },
    )
    assert.equal(proposal(badCodexEffort, mgrs), undefined)

    // Engine guard continues to block non-Helium workers
    assert.throws(() => buildEnginePlan(makeRun({ model: 'opus', provider: 'claude', modelId: 'claude-opus-5-5' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'claude', provider: 'claude', modelId: 'claude-sonnet-5-5' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'codex', provider: 'codex', modelId: 'gpt-6.3-astra' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'google', provider: 'agy', modelId: 'gemini-4-neon' }), '/ws'), /Only Helium/)
  })
})

describe('Team worker invalid value rejection', () => {
  it('rejects malformed payloads, extra fields, Helium below Medium, Opus provider mismatches, and unsupported efforts', () => {
    const mgrs = makeManagers()

    // Valid selections
    assert.equal(parseWorkerChoice({ provider: 'agy', model: 'gemini-helium', effort: 'medium' }, { managers: mgrs }).ok, true)
    assert.equal(parseWorkerChoice({ provider: 'agy', model: 'gemini-helium', effort: 'high' }, { managers: mgrs }).ok, true)
    assert.equal(parseWorkerChoice({ provider: 'agy', model: 'gemini-helium', effort: 'xhigh' }, { managers: mgrs }).ok, true)
    assert.equal(parseWorkerChoice({ provider: 'claude', model: 'claude-opus-5-5', effort: 'medium' }, { managers: mgrs }).ok, true)
    assert.equal(parseWorkerChoice({ provider: 'claude', model: 'claude-sonnet-5-5', effort: 'max' }, { managers: mgrs }).ok, true)
    assert.equal(parseWorkerChoice({ provider: 'codex', model: 'gpt-6.3-astra', effort: '' }, { managers: mgrs }).ok, true)
    assert.equal(parseWorkerChoice({ provider: 'codex', model: 'gpt-7-preview', effort: 'high', customModel: true }, { managers: mgrs }).ok, true)

    const badValues: unknown[] = [
      null,
      undefined,
      'helium',
      [],
      { provider: 'agy', model: 'gemini-helium', effort: 'medium', authorized: true },
      JSON.parse('{"provider":"agy","model":"gemini-helium","effort":"medium","__proto__":{"x":1}}'),
      { provider: 'agy', model: 'gemini-helium', effort: 'medium', customModel: 'yes' },
      { provider: 'unknown', model: 'gemini-helium', effort: 'medium' },
      { provider: 'agy', model: 'gemini-helium', effort: 'low' },
      { provider: 'agy', model: 'gemini-helium', effort: 'minimal' },
      { provider: 'agy', model: 'gemini-helium', effort: 'none' },
      { provider: 'agy', model: 'gemini-helium', effort: '' },
      { provider: 'agy', model: 'gemini-helium', effort: 'default' },
      { provider: 'agy', model: 'gemini-helium-low', effort: 'default', customModel: true },
      { provider: 'agy', model: 'gemini-helium-minimal', effort: 'default', customModel: true },
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'low' },
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' },
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' },
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'max' },
      { provider: 'claude', model: 'claude-opus-5-5', effort: '' },
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'default' },
      { provider: 'claude', model: 'claude-opus-5-6', effort: 'medium' },
      { provider: 'claude', model: 'claude-opus-5-6', effort: 'max' },
      { provider: 'codex', model: 'claude-opus-5-5', effort: 'medium' },
      { provider: 'agy', model: 'claude-opus-5-6', effort: 'high', customModel: true },
      { provider: 'codex', model: 'gpt-6.3-astra', effort: 'max' },
      { provider: 'agy', model: 'gemini-4-neon', effort: 'max' },
      { provider: 'claude', model: 'claude-opus-5-5', effort: 'minimal' },
      { provider: 'codex', model: '-bad-flag', effort: 'high', customModel: true },
      { provider: 'codex', model: 'unlisted-model', effort: 'high' },
    ]
    for (const bad of badValues) {
      const res = parseWorkerChoice(bad, { managers: mgrs })
      assert.equal(res.ok, false, `expected invalid: ${JSON.stringify(bad)}`)
    }
  })

  it('rejects an invalid persisted worker before claiming a turn or spawning any CLI', async () => {
    const s = makeSessionWithWorker({ provider: 'agy', model: 'gemini-helium', effort: 'low' })
    await assert.rejects(
      () =>
        turn(s, '/nonexistent-test-dir', '/nonexistent-data-dir', 'hi', noop, {
          available: { codex: true, claude: true, agy: true },
          binaries: { codex: '/fake/codex' },
        }),
      (err) => err instanceof PreClaimError && /Medium/i.test(err.message),
    )
    assert.equal(running.has(s.id), false)
    assert.equal(s.status, 'idle')
    assert.equal(s.messages.length, 0)
  })
})
