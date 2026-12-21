import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import type { ChildProcess } from 'node:child_process'
import React from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import {
  ALL_PROVIDERS,
  OFFLINE_MODELS,
  addCustomModelToMap,
  buildAgyModelArg,
  formatModelLabel,
  formatRunEffort,
  isHeliumEngineRun,
  isLegacyOpusLauncher,
  isOpusModelId,
  loadClientModelPrefs,
  loadSessionModelOverrides,
  mergeModelsForProvider,
  offlineManagers,
  parseAgyModelsOutput,
  parseClientModelPrefs,
  parseCodexModelsCache,
  parseModelEffortMemory,
  parseRoleDefault,
  parseSessionModelOverrides,
  recallEffortForModel,
  rememberEffortForModel,
  resolveWorkerModelKind,
  runModelId,
  runProvider,
  saveClientModelPrefs,
  saveSessionModelOverrides,
  toRunEffort,
  validateCustomModelId,
  validateModelEffortSelection,
  withCustomModels,
} from './models'
import {
  buildDiscoveryEnv,
  createModelDiscovery,
  readCodexModelsCache,
  resolveCodexCachePath,
  type ExecFileFn,
} from './discovery'
import { parseProjectOptions, validateTeamChoice, validateTeamPlan } from './team'
import { commandForRole } from './manager'
import { buildWorkerCommand, execute } from './runner'
import { buildEnginePlan, createEngineStudio } from './engineStudio'
import { resolveEffectiveHomeDraft, resolveSessionSendModel, createInitialHomeState, switchHomeProjectState } from './Chat'
import { ModelPicker, resolveModelPickerCustomState } from './ModelPicker'
import { TeamPopoverForm, getTeamRoles, normalizeTeamPlan, resolveTeamAvailability } from './TeamChat'
import { Inspector, Launch } from './Dialogs'
import { Settings } from './Panels'
import { ProjectConfigFields, projectConfigFrom, projectSummaryLine, validateProjectConfig } from './ProjectConfig'
import { resolveManagerDisplay } from './LiveRoster'
import { buildWorkBoardModel } from './WorkBoardModel'
import { model as viewModel, providerIconKind, runEffort } from './view'
import type { Astra, Manager, Project, Run, SessionInfo, Snapshot } from './types'

const noop = () => {}

function makeRun(patch?: Partial<Run>): Run {
  return {
    id: '11111111-2222-4333-8444-555555555555',
    name: 'Test task',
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
    brief: 'Check fixture behavior.',
    ...patch,
  }
}

function makeFakeSpawn(stdoutText: string, exitCode = 0, stderrText = '') {
  const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv; stdin: string }> = []
  const spawnImpl = (cmd: string, args: readonly string[] = [], opts: { env?: NodeJS.ProcessEnv } = {}) => {
    const child = new EventEmitter() as ChildProcess
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const stdin = new PassThrough()
    const rec: { cmd: string; args: string[]; env: NodeJS.ProcessEnv; stdin: string } = { cmd, args: [...args], env: opts.env || ({} as NodeJS.ProcessEnv), stdin: '' }
    calls.push(rec)
    stdin.on('data', (chunk) => { rec.stdin += String(chunk) })
    Object.assign(child, {
      pid: 4242,
      stdout,
      stderr,
      stdin,
      exitCode: null,
      signalCode: null,
      kill: () => true,
    })
    queueMicrotask(() => {
      if (stdoutText) stdout.write(stdoutText)
      if (stderrText) stderr.write(stderrText)
      stdout.end()
      stderr.end()
      ;(child as unknown as { exitCode: number }).exitCode = exitCode
      child.emit('close', exitCode)
    })
    return child
  }
  return { spawnImpl: spawnImpl as unknown as typeof import('node:child_process').spawn, calls }
}

function withMockStorage(fn: () => void) {
  const store = new Map<string, string>()
  const prev = (globalThis as { localStorage?: Storage }).localStorage
  const mock: Storage = {
    get length() { return store.size },
    clear() { store.clear() },
    getItem(k: string) { return store.has(k) ? store.get(k)! : null },
    key(i: number) { return [...store.keys()][i] ?? null },
    removeItem(k: string) { store.delete(k) },
    setItem(k: string, v: string) { store.set(k, String(v)) },
  }
  ;(globalThis as { localStorage?: Storage }).localStorage = mock
  try {
    fn()
  } finally {
    if (prev === undefined) delete (globalThis as { localStorage?: Storage }).localStorage
    else (globalThis as { localStorage?: Storage }).localStorage = prev
  }
}

describe('per-role model catalog and discovery', () => {
  it('merges offline fallbacks for all three providers and distinguishes sources', () => {
    const mgrs = offlineManagers({ codex: true, claude: true, agy: true })
    assert.deepEqual(mgrs.map((m) => m.provider), [...ALL_PROVIDERS])
    for (const m of mgrs) {
      assert.ok(m.models.length > 0)
      assert.equal(m.discovery?.status, 'fallback')
      assert.ok(m.models.every((x) => x.source === 'fallback' && x.effortsConfirmed === false))
    }
    const agyMgr = mgrs.find((m) => m.provider === 'agy')!
    assert.deepEqual(agyMgr.access, ['read', 'auto'])
    const helium = agyMgr.models.find((x) => x.id === 'gemini-helium')!
    assert.equal(helium.efforts.includes('low'), false)
    assert.deepEqual(helium.efforts, ['medium', 'high', 'xhigh'])

    const merged = mergeModelsForProvider(
      'agy',
      [{ id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['medium', 'high'], source: 'discovered', effortsConfirmed: true, available: true }],
      OFFLINE_MODELS.agy,
      ['gemini-9-preview', 'gemini-helium-low', '-bad-flag'],
    )
    const neon = merged.find((x) => x.id === 'gemini-4-neon')!
    const carbon = merged.find((x) => x.id === 'gemini-4-carbon')!
    const custom = merged.find((x) => x.id === 'gemini-9-preview')!
    assert.equal(neon.source, 'discovered')
    assert.equal(carbon.source, 'fallback')
    assert.equal(custom.source, 'custom')
    assert.equal(merged.some((x) => x.id === 'gemini-helium-low'), false)
    assert.equal(merged.some((x) => x.id === '-bad-flag'), false)
  })

  it('parses agy models fixtures safely, strips ANSI/prose/helium-low, and caches with cooldown', async () => {
    const fixture = [
      '\x1b[1mAvailable models:\x1b[0m',
      '---',
      'gemini-helium-low     Gemini Helium (Low)',
      'gemini-helium-medium  Gemini Helium (Medium)',
      'gemini-helium-high    Gemini Helium (High)',
      'gemini-4-neon-medium  Gemini Neon (Medium)',
      'gemini-4-neon-xhigh   Gemini Neon (XHigh)',
      'gemini-custom-plain   Gemini Plain',
      'Note please run agy login if missing',
    ].join('\n')

    const parsed = parseAgyModelsOutput(fixture)
    assert.deepEqual(parsed.map((m) => m.id), ['gemini-helium', 'gemini-4-neon', 'gemini-custom-plain'])
    assert.deepEqual(parsed[0]!.efforts, ['medium', 'high'])
    assert.deepEqual(parsed[1]!.efforts, ['medium', 'xhigh'])
    assert.equal(parsed[2]!.supportsDefaultEffort, true)
    assert.equal(parsed[2]!.effortsConfirmed, false)

    let calls = 0
    let clock = 1_000_000
    const execFileImpl: ExecFileFn = (_file, _args, _opts, cb) => {
      calls++
      cb(null, fixture, '')
    }
    const discovery = createModelDiscovery({
      execFileImpl,
      readCodexCacheImpl: async () => ({ status: 'absent' }),
      available: { codex: true, claude: true, agy: true },
      binaries: { codex: '/bin/codex', claude: '/bin/claude', agy: '/bin/agy' },
      ttlMs: 300_000,
      cooldownMs: 15_000,
      now: () => clock,
    })

    await discovery.refresh(false)
    assert.equal(calls, 1)
    // TTL cache hit
    clock += 10_000
    await discovery.refresh(false)
    assert.equal(calls, 1)
    // Cooldown prevents immediate forced re-run
    await discovery.refresh(true)
    assert.equal(calls, 1)
    // Past cooldown forced refresh succeeds
    clock += 20_000
    await discovery.refresh(true)
    assert.equal(calls, 2)

    const astra: Astra = {
      at: clock,
      model: 'gpt-6.3-astra',
      effort: 'high',
      usage: { input: 10, output: 5, thinking: 0, cached: 0, total: 15 },
    }
    const mgrs = discovery.getManagers({ astra, customModels: { claude: ['claude-future-1'] } })
    const codexMgr = mgrs.find((m) => m.provider === 'codex')!
    const claudeMgr = mgrs.find((m) => m.provider === 'claude')!
    const agyMgr = mgrs.find((m) => m.provider === 'agy')!
    assert.equal(codexMgr.discovery?.method, 'local-session-metadata')
    assert.match(codexMgr.discovery?.message || '', /full read-only model list/i)
    assert.equal(claudeMgr.discovery?.status, 'fallback')
    assert.equal(claudeMgr.models.some((m) => m.id === 'claude-future-1' && m.source === 'custom'), true)
    assert.equal(agyMgr.discovery?.status, 'confirmed')
    assert.equal(agyMgr.models.find((m) => m.id === 'gemini-helium')?.source, 'discovered')
    assert.equal(agyMgr.models.find((m) => m.id === 'gemini-4-carbon')?.source, 'fallback')
  })

  it('falls back on discovery errors/timeouts, skips spawn in testing mode, and strips secrets from env', async () => {
    const failing = createModelDiscovery({
      execFileImpl: (_file, _args, _opts, cb) => cb(new Error('ETIMEDOUT'), '', ''),
      available: { agy: true },
      binaries: { agy: '/bin/agy' },
    })
    await failing.refresh(true)
    const mgr = failing.getManagers().find((m) => m.provider === 'agy')!
    assert.equal(mgr.discovery?.status, 'fallback')
    assert.match(mgr.discovery?.message || '', /timed out/i)

    let spawned = 0
    const testDisc = createModelDiscovery({
      testing: true,
      execFileImpl: (_f, _a, _o, cb) => { spawned++; cb(null, '', '') },
      available: { agy: true },
      binaries: { agy: '/bin/agy' },
    })
    await testDisc.refresh(true)
    assert.equal(spawned, 0)

    const env = buildDiscoveryEnv({
      PATH: '/usr/bin',
      ORKESTRA_STUDIO_TOKEN: 'secret-tok',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      GITHUB_TOKEN: 'gh-secret',
      ANTHROPIC_API_KEY: 'ant-secret',
    }, 'claude')
    assert.equal(env.PATH, '/usr/bin')
    assert.equal(env.ORKESTRA_STUDIO_TOKEN, undefined)
    assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined)
    assert.equal(env.GITHUB_TOKEN, undefined)
    assert.equal(env.ANTHROPIC_API_KEY, undefined)
  })

  it('imports valid local Codex models_cache.json safely without exposing raw metadata and tolerates absent/malformed caches', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orkestra-codex-cache-')))
    const emptyDir = await realpath(await mkdtemp(join(tmpdir(), 'orkestra-codex-empty-')))
    const symDir = await realpath(await mkdtemp(join(tmpdir(), 'orkestra-codex-sym-')))
    try {
      const secretMarker = 'SECRET_BASE_INSTRUCTIONS_DO_NOT_LEAK'
      const rawDesc = 'RAW_REASONING_DESC_DO_NOT_LEAK'
      const rawDisplay = 'RAW_DISPLAY_NAME_DO_NOT_LEAK'
      const validFixture = {
        fetched_at: '2026-12-21T01:00:00Z',
        etag: 'W/"etag-secret-123"',
        client_version: '0.99.0',
        models: [
          {
            slug: 'gpt-5.4-codex',
            display_name: rawDisplay,
            visibility: 'list',
            supported_in_api: true,
            default_reasoning_level: 'minimal',
            supported_reasoning_levels: [
              { effort: 'none', description: rawDesc },
              { effort: 'minimal', description: rawDesc },
              'low',
              { effort: 'high', description: rawDesc },
              { effort: 'max', description: rawDesc },
              { effort: 'bogus-effort', description: rawDesc },
            ],
            base_instructions: secretMarker,
          },
          {
            slug: 'gpt-5.4-codex',
            visibility: 'list',
            supported_in_api: true,
            supported_reasoning_levels: [{ effort: 'medium' }],
          },
          {
            slug: 'gpt-hidden-1',
            visibility: 'hide',
            supported_in_api: true,
            supported_reasoning_levels: [{ effort: 'medium' }],
          },
          {
            slug: 'gpt-none-vis',
            visibility: 'none',
            supported_in_api: true,
          },
          {
            slug: 'gpt-no-vis-field',
            supported_in_api: true,
          },
          {
            slug: 'gpt-api-false',
            visibility: 'list',
            supported_in_api: false,
          },
          {
            slug: 'gpt-hidden-flag',
            visibility: 'list',
            hidden: true,
          },
          {
            slug: 'gpt-not-selectable',
            visibility: 'list',
            selectable: false,
          },
          {
            slug: '-bad-slug',
            visibility: 'list',
            supported_in_api: true,
          },
          {
            slug: 'gpt-bad-levels-type',
            visibility: 'list',
            supported_reasoning_levels: 'high',
          },
          {
            slug: 'gpt-empty-levels',
            visibility: 'list',
            supported_reasoning_levels: [],
            default_reasoning_level: 'high',
          },
          {
            slug: 'gpt-mismatch-default',
            visibility: 'list',
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }],
            default_reasoning_level: 'max',
          },
        ],
      }

      const directParsed = parseCodexModelsCache(JSON.stringify(validFixture))
      assert.equal(directParsed.ok, true)
      if (!directParsed.ok) return
      assert.deepEqual(
        directParsed.models.map((m) => m.id),
        ['gpt-5.4-codex', 'gpt-empty-levels', 'gpt-mismatch-default'],
      )
      const primary = directParsed.models[0]!
      assert.equal(primary.source, 'discovered')
      assert.equal(primary.effortsConfirmed, true)
      assert.equal(primary.supportsDefaultEffort, true)
      assert.equal(primary.defaultEffort, 'minimal')
      assert.deepEqual(primary.efforts, ['none', 'minimal', 'low', 'high', 'max'])
      assert.equal(primary.label.includes(rawDisplay), false)

      const emptyLevels = directParsed.models[1]!
      assert.deepEqual(emptyLevels.efforts, [])
      assert.equal(emptyLevels.defaultEffort, undefined)
      assert.equal(emptyLevels.effortsConfirmed, false)

      const mismatchDef = directParsed.models[2]!
      assert.deepEqual(mismatchDef.efforts, ['low', 'medium'])
      assert.equal(mismatchDef.defaultEffort, undefined)

      // No raw metadata leaked anywhere in serialized models
      const serialized = JSON.stringify(directParsed.models)
      assert.equal(serialized.includes(secretMarker), false)
      assert.equal(serialized.includes(rawDesc), false)
      assert.equal(serialized.includes(rawDisplay), false)
      assert.equal(serialized.includes('etag-secret-123'), false)

      // Write valid fixture to CODEX_HOME/models_cache.json and verify via discovery
      const cacheFile = join(dir, 'models_cache.json')
      await writeFile(cacheFile, JSON.stringify(validFixture), 'utf8')
      const disc = createModelDiscovery({
        env: { CODEX_HOME: dir },
        available: { codex: true, claude: true, agy: true },
        binaries: { codex: '/bin/codex', claude: '/bin/claude', agy: undefined },
      })
      await disc.refresh(true)
      const mgrs = disc.getManagers({ customModels: { codex: ['gpt-custom-9'] } })
      const codexMgr = mgrs.find((m) => m.provider === 'codex')!
      assert.equal(codexMgr.discovery?.status, 'confirmed')
      assert.equal(codexMgr.discovery?.method, 'local-models-cache')
      assert.equal(codexMgr.discovery?.message?.includes(dir), false)
      assert.equal(codexMgr.discovery?.message?.includes(secretMarker), false)
      assert.equal(codexMgr.models.some((m) => m.id === 'gpt-5.4-codex' && m.source === 'discovered'), true)
      assert.equal(codexMgr.models.some((m) => m.id === 'gpt-6.3-astra' && m.source === 'fallback'), true)
      assert.equal(codexMgr.models.some((m) => m.id === 'gpt-custom-9' && m.source === 'custom'), true)

      // Other providers preserved
      assert.equal(mgrs.find((m) => m.provider === 'claude')?.discovery?.status, 'fallback')
      assert.equal(mgrs.find((m) => m.provider === 'agy')?.available, true)

      // recallEffortForModel honors default_reasoning_level
      assert.equal(recallEffortForModel(undefined, 'codex', 'gpt-5.4-codex', primary), 'minimal')

      // Validation & command building accept new effort options without silent substitution
      for (const ef of ['none', 'minimal', 'max'] as const) {
        assert.equal(validateModelEffortSelection({ provider: 'codex', model: 'gpt-5.4-codex', effort: ef, managers: mgrs }).ok, true)
        const w = buildWorkerCommand({
          provider: 'codex',
          modelId: 'gpt-5.4-codex',
          effort: ef,
          mode: 'plan',
          cwd: '/ws',
          briefFile: '/b.txt',
          briefText: 'inspect',
          tag: 't',
          binaries: { codex: '/bin/codex' },
          supportedEfforts: primary.efforts,
        })
        assert.ok(w.args.includes(`model_reasoning_effort="${ef}"`))
        const roleCmd = commandForRole({
          role: 'single',
          provider: 'codex',
          model: 'gpt-5.4-codex',
          effort: ef,
          access: 'read',
          dir: '/ws',
          briefs: '/b',
          prompt: 'hi',
          skillDir: '/sk',
          bin: '/bin/codex',
          teamMode: false,
        })
        assert.ok(roleCmd.args.includes(`model_reasoning_effort="${ef}"`))
      }
      // Unsupported effort for that discovered model rejected without silent substitution
      assert.equal(validateModelEffortSelection({ provider: 'codex', model: 'gpt-5.4-codex', effort: 'medium', managers: mgrs }).ok, false)
      assert.equal(validateModelEffortSelection({ provider: 'codex', model: 'gpt-6.3-astra', effort: 'minimal', managers: mgrs }).ok, false)
      assert.equal(validateModelEffortSelection({ provider: 'agy', model: 'gemini-helium', effort: 'none', managers: mgrs }).ok, false)
      assert.equal(validateModelEffortSelection({ provider: 'agy', model: 'gemini-helium', effort: 'minimal', managers: mgrs }).ok, false)
      assert.equal(validateModelEffortSelection({ provider: 'claude', model: 'claude-sonnet-5-5', effort: 'minimal', managers: mgrs }).ok, false)
      assert.throws(() => commandForRole({
        role: 'single', provider: 'codex', model: 'gpt-5.4-codex', effort: 'bogus', access: 'read',
        dir: '/ws', briefs: '/b', prompt: 'hi', skillDir: '/sk', bin: '/bin/codex', teamMode: false,
      }), /Unsupported Codex effort/)

      // ModelPicker renders new effort options and marks unsupported effort without substitution
      const mpOk = render(React.createElement(ModelPicker, {
        managers: mgrs,
        value: { provider: 'codex', model: 'gpt-5.4-codex', effort: 'minimal', customModel: false },
        onChange: noop,
        idPrefix: 'codex-cache-ok',
      }))
      assert.ok(mpOk.includes('None'))
      assert.ok(mpOk.includes('Minimal'))
      assert.ok(mpOk.includes('Max'))
      const mpUnsupported = render(React.createElement(ModelPicker, {
        managers: mgrs,
        value: { provider: 'codex', model: 'gpt-5.4-codex', effort: 'medium', customModel: false },
        onChange: noop,
        idPrefix: 'codex-cache-bad',
      }))
      assert.ok(mpUnsupported.includes('medium (unsupported)'))

      // Default-only Codex cache entry (no supported_reasoning_levels) keeps effort unconfirmed with discovered wording
      const defaultOnlyParsed = parseCodexModelsCache(JSON.stringify({
        models: [{ slug: 'gpt-default-only', visibility: 'list', supported_in_api: true, default_reasoning_level: 'minimal' }],
      }))
      assert.equal(defaultOnlyParsed.ok, true)
      if (defaultOnlyParsed.ok) {
        const defOnly = defaultOnlyParsed.models[0]!
        assert.equal(defOnly.source, 'discovered')
        assert.equal(defOnly.effortsConfirmed, false)
        assert.deepEqual(defOnly.efforts, ['minimal'])
        const defOnlyHtml = render(React.createElement(ModelPicker, {
          managers: [{ provider: 'codex', label: 'Astra (Codex)', available: true, access: ['read', 'edit', 'auto'], models: [defOnly] }],
          value: { provider: 'codex', model: 'gpt-default-only', effort: 'minimal', customModel: false },
          onChange: noop,
          idPrefix: 'codex-default-only',
        }))
        assert.ok(defOnlyHtml.includes('unconfirmed for this discovered model'))
        const defOnlyCmd = buildWorkerCommand({
          provider: 'codex',
          modelId: 'gpt-default-only',
          effort: 'minimal',
          mode: 'plan',
          cwd: '/ws',
          briefFile: '/b.txt',
          briefText: 'inspect',
          tag: 't',
          binaries: { codex: '/bin/codex' },
          supportedEfforts: defOnly.efforts,
        })
        assert.ok(defOnlyCmd.args.includes('model_reasoning_effort="minimal"'))
      }

      // resolveSessionSendModel preserves provider default effort on discovered Codex models without substituting 'none'
      assert.deepEqual(
        resolveSessionSendModel([primary], '', '', primary.id, ''),
        { model: 'gpt-5.4-codex', effort: '' },
      )
      assert.deepEqual(
        resolveSessionSendModel([primary], '', '', primary.id, 'default'),
        { model: 'gpt-5.4-codex', effort: '' },
      )

      // Absent cache falls back cleanly
      const absentRes = await readCodexModelsCache({ CODEX_HOME: emptyDir })
      assert.equal(absentRes.status, 'absent')

      // Invalid/relative CODEX_HOME rejected cleanly
      assert.equal(resolveCodexCachePath({ CODEX_HOME: 'relative/path' }), null)
      assert.equal((await readCodexModelsCache({ CODEX_HOME: 'relative/path' })).status, 'invalid-home')

      // Symlinked models_cache.json rejected cleanly
      await symlink(cacheFile, join(symDir, 'models_cache.json'))
      const symRes = await readCodexModelsCache({ CODEX_HOME: symDir })
      assert.equal(symRes.status, 'malformed')
      if (symRes.status === 'malformed') assert.equal(symRes.reason, 'not-regular-file')

      // Malformed JSON, invalid schema, and oversized cache tolerated cleanly
      assert.equal(parseCodexModelsCache('{not json').ok, false)
      assert.equal(parseCodexModelsCache('[]').ok, false)
      assert.equal(parseCodexModelsCache('{"models":{}}').ok, false)
      await writeFile(cacheFile, '{not valid json', 'utf8')
      const badDisc = createModelDiscovery({
        env: { CODEX_HOME: dir },
        available: { codex: true },
        binaries: { codex: '/bin/codex' },
      })
      await badDisc.refresh(true)
      const badCodex = badDisc.getManagers().find((m) => m.provider === 'codex')!
      assert.equal(badCodex.discovery?.status, 'fallback')
      assert.equal(badCodex.discovery?.message?.includes(dir), false)
      assert.equal(badCodex.models.some((m) => m.id === 'gpt-6.3-astra' && m.source === 'fallback'), true)

      const tooBig = await readCodexModelsCache({ CODEX_HOME: dir }, { maxBytes: 8 })
      assert.equal(tooBig.status, 'malformed')
      if (tooBig.status === 'malformed') assert.equal(tooBig.reason, 'too-large')

      // Valid JSON with zero selectable models falls back cleanly
      await writeFile(cacheFile, JSON.stringify({ models: [{ slug: 'gpt-hidden', visibility: 'hide' }] }), 'utf8')
      const emptyDisc = createModelDiscovery({
        env: { CODEX_HOME: dir },
        available: { codex: true },
        binaries: { codex: '/bin/codex' },
      })
      await emptyDisc.refresh(true)
      const emptyCodex = emptyDisc.getManagers().find((m) => m.provider === 'codex')!
      assert.equal(emptyCodex.discovery?.status, 'fallback')
      assert.match(emptyCodex.discovery?.message || '', /No selectable models/i)
    } finally {
      await rm(dir, { recursive: true, force: true })
      await rm(emptyDir, { recursive: true, force: true })
      await rm(symDir, { recursive: true, force: true })
    }
  })
})

describe('custom model validation, effort memory, and persistence', () => {
  it('rejects flag injection, malformed IDs, and gemini-helium-low; accepts valid custom IDs', () => {
    for (const bad of ['', '-x', '--model', '.hidden', 'a..b', 'bad id', 'a/b', 'a:b', 'x'.repeat(97)]) {
      assert.equal(validateCustomModelId(bad, 'codex').ok, false, `expected invalid: ${bad}`)
    }
    assert.equal(validateCustomModelId('gemini-helium-low', 'agy').ok, false)
    assert.equal(validateCustomModelId('gpt-7-preview', 'codex').ok, true)
    assert.equal(validateCustomModelId('claude-opus-6-0', 'claude').ok, true)
    assert.equal(validateCustomModelId('gemini-9-preview-high', 'agy').ok, true)

    const mgrs = offlineManagers({ codex: true, claude: true, agy: true })
    // Unlisted model rejected unless customModel=true
    assert.equal(validateModelEffortSelection({ provider: 'codex', model: 'gpt-7-preview', effort: 'medium', managers: mgrs }).ok, false)
    assert.equal(validateModelEffortSelection({ provider: 'codex', model: 'gpt-7-preview', effort: '', customModel: true, managers: mgrs }).ok, true)
    // Suffixed Google custom ID requires default effort (no double suffix)
    assert.equal(validateModelEffortSelection({ provider: 'agy', model: 'gemini-9-preview-high', effort: 'default', customModel: true, managers: mgrs }).ok, true)
    assert.equal(validateModelEffortSelection({ provider: 'agy', model: 'gemini-9-preview-high', effort: 'low', customModel: true, managers: mgrs }).ok, false)
    assert.equal(buildAgyModelArg('gemini-9-preview-high', 'medium'), 'gemini-9-preview-high')
    assert.equal(buildAgyModelArg('gemini-4-neon', 'xhigh'), 'gemini-4-neon-xhigh')
    assert.equal(buildAgyModelArg('gemini-4-neon', 'default'), 'gemini-4-neon')
  })

  it('remembers effort per model across switches and roundtrips localStorage safely', () => {
    const mgrs = withCustomModels(offlineManagers({ codex: true, claude: true, agy: true }), { codex: ['gpt-7-preview'] })
    const codexAstra = mgrs.find((m) => m.provider === 'codex')!.models.find((x) => x.id === 'gpt-6.3-astra')!
    const claudeSonnet = mgrs.find((m) => m.provider === 'claude')!.models.find((x) => x.id === 'claude-sonnet-5-5')!
    let mem = rememberEffortForModel(undefined, 'codex', 'gpt-6.3-astra', 'xhigh')
    mem = rememberEffortForModel(mem, 'claude', 'claude-sonnet-5-5', '')
    assert.equal(recallEffortForModel(mem, 'codex', 'gpt-6.3-astra', codexAstra), 'xhigh')
    assert.equal(recallEffortForModel(mem, 'claude', 'claude-sonnet-5-5', claudeSonnet), '')

    assert.deepEqual(
      parseModelEffortMemory({
        'codex:gpt-6.3-astra': 'xhigh',
        'agy:gemini-helium': 'low',
        'bad:id': 'high',
        'claude:-flag': 'high',
      }),
      { 'codex:gpt-6.3-astra': 'xhigh' },
    )

    withMockStorage(() => {
      saveClientModelPrefs({
        workerDefault: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
        managerDefault: { provider: 'claude', model: 'claude-sonnet-5-5', effort: '' },
        teamDefault: {
          ceo: { provider: 'agy', model: 'gemini-4-neon', effort: 'high' },
          pm: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium' },
        },
        workerEffortByModel: { 'codex:gpt-6.3-astra': 'high' },
        managerEffortByModel: { 'claude:claude-sonnet-5-5': '' },
        customModels: addCustomModelToMap(undefined, 'claude', 'claude-future-1'),
      })
      const loaded = loadClientModelPrefs()
      assert.deepEqual(loaded.workerDefault, { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' })
      assert.deepEqual(loaded.managerDefault, { provider: 'claude', model: 'claude-sonnet-5-5', effort: '' })
      assert.equal(loaded.teamDefault?.ceo.provider, 'agy')
      assert.deepEqual(loaded.customModels, { claude: ['claude-future-1'] })

      saveSessionModelOverrides({
        's1': { model: 'claude-future-1', effort: '', customModel: true },
        's2': { model: 'gemini-helium-low', effort: 'low' },
      })
      assert.deepEqual(loadSessionModelOverrides(), {
        's1': { model: 'claude-future-1', effort: '', customModel: true },
      })
    })

    // Corrupted prefs ignored safely
    assert.deepEqual(parseClientModelPrefs({ workerDefault: { provider: 'agy', model: 'gemini-helium', effort: 'low' } }), {})
    assert.deepEqual(parseSessionModelOverrides({ s1: { model: '-bad', effort: 'high' } }), {})

    // Custom override preserved in resolveSessionSendModel without silent substitution
    assert.deepEqual(
      resolveSessionSendModel(
        [{ id: 'claude-opus-5-5', efforts: ['medium', 'high'], supportsDefaultEffort: true }],
        'claude-future-1',
        '',
        'claude-opus-5-5',
        'medium',
        true,
      ),
      { model: 'claude-future-1', effort: '', customModel: true },
    )
    // Empty custom model draft must not silently snap back to fallbackModel
    assert.deepEqual(
      resolveSessionSendModel(
        [{ id: 'claude-opus-5-5', efforts: ['medium', 'high'], supportsDefaultEffort: true }],
        '',
        '',
        'claude-opus-5-5',
        'medium',
        true,
      ),
      { model: '', effort: '', customModel: true },
    )
  })
})

describe('old settings, per-role independence, team policy, and swaps', () => {
  it('preserves legacy project and run formats while supporting explicit per-role defaults', () => {
    const legacyProj = parseProjectOptions({ defaultCeo: 'codex', defaultAccess: 'read' })
    assert.deepEqual(legacyProj, { defaultCeo: 'codex', defaultAccess: 'read' })
    assert.throws(() => parseProjectOptions({ defaultCeo: 'agy' }), /Default CEO/)

    const explicitProj = parseProjectOptions({
      defaultAccess: 'read',
      defaultManager: { provider: 'agy', model: 'gemini-4-neon', effort: 'medium' },
      defaultTeam: {
        ceo: { provider: 'agy', model: 'gemini-4-neon', effort: 'high' },
        pm: { provider: 'codex', model: 'gpt-6.3-astra', effort: '' },
      },
    })
    assert.equal(explicitProj.defaultManager?.provider, 'agy')
    assert.equal(explicitProj.defaultTeam?.pm.effort, '')

    const mgrs = offlineManagers({ codex: true, claude: true, agy: true })
    const pExplicit: Project = { id: 'p1', name: 'P1', path: '/p1', ...explicitProj }
    const draft = resolveEffectiveHomeDraft(createInitialHomeState('p1'), 'p1', pExplicit, mgrs)
    assert.equal(draft.mode, 'team')
    assert.equal(draft.team.ceo, 'agy')
    assert.equal(draft.team.ceoModel, 'gemini-4-neon')
    assert.equal(draft.pmProvider, 'codex')
    assert.equal(draft.pmModel, 'gpt-6.3-astra')
    assert.equal(draft.pmEffort, '')

    // agy PM access excludes edit on switch
    const pAgyPm: Project = {
      id: 'p2',
      name: 'P2',
      path: '/p2',
      defaultAccess: 'edit',
      defaultTeam: {
        ceo: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
        pm: { provider: 'agy', model: 'gemini-4-neon', effort: 'medium' },
      },
    }
    const switched = switchHomeProjectState(createInitialHomeState('p1'), 'p1', 'p2', pAgyPm, mgrs)
    assert.equal(switched.access, 'read')

    // Legacy run compatibility
    const legacyRun = makeRun({ model: 'helium', effort: 'low' })
    assert.equal(runProvider(legacyRun), 'agy')
    assert.equal(runModelId(legacyRun), 'gemini-helium')
    assert.equal(formatRunEffort(legacyRun), 'Low')
    assert.equal(runEffort(legacyRun), 'Low')
    assert.equal(viewModel(legacyRun), 'Helium')
    assert.equal(providerIconKind(makeRun({ model: 'codex', provider: 'codex', modelId: 'gpt-6.3-astra' })), 'astra')
    assert.equal(providerIconKind(makeRun({ model: 'claude', provider: 'claude', modelId: 'claude-sonnet-5-5' })), 'opus')
  })

  it('enforces dual-schema team validation, same-provider teams, and agy no-edit policy', () => {
    const mgrs = offlineManagers({ codex: true, claude: true, agy: true })
    const avail = { codex: true, claude: true, agy: true }

    // Legacy 2-key rejections preserved
    assert.equal(validateTeamPlan({ ceo: 'agy', ceoEffort: 'xhigh' }).ok, false)
    assert.equal(validateTeamChoice({ ceo: 'codex', ceoEffort: 'high' }, 'claude', 'claude-sonnet-5-5', 'high', 'read', avail).ok, false)
    assert.equal(validateTeamChoice({ ceo: 'codex', ceoEffort: 'high' }, 'claude', 'claude-opus-5-5', 'medium', 'read', avail).ok, false)

    // Explicit 3-key allows Google CEO + Claude Sonnet PM and same-provider teams
    const cross = validateTeamChoice(
      { ceo: 'agy', ceoEffort: 'high', ceoModel: 'gemini-4-neon' },
      'claude',
      'claude-sonnet-5-5',
      'max',
      'edit',
      avail,
      { managers: mgrs },
    )
    assert.equal(cross.ok, true)
    const same = validateTeamChoice(
      { ceo: 'codex', ceoEffort: 'xhigh', ceoModel: 'gpt-6.3-astra' },
      'codex',
      'gpt-6.3-astra',
      '',
      'read',
      avail,
      { managers: mgrs },
    )
    assert.equal(same.ok, true)

    // agy PM cannot use edit; agy CEO cannot use helium low
    assert.equal(
      validateTeamChoice(
        { ceo: 'codex', ceoEffort: 'high', ceoModel: 'gpt-6.3-astra' },
        'agy',
        'gemini-4-neon',
        'medium',
        'edit',
        avail,
        { managers: mgrs },
      ).ok,
      false,
    )
    assert.equal(
      validateTeamChoice(
        { ceo: 'agy', ceoEffort: 'low', ceoModel: 'gemini-helium' },
        'codex',
        'gpt-6.3-astra',
        'high',
        'read',
        avail,
        { managers: mgrs },
      ).ok,
      false,
    )

    assert.equal(normalizeTeamPlan({ ceo: 'agy', ceoEffort: 'high', ceoModel: 'gemini-4-neon' })?.ceoModel, 'gemini-4-neon')
    assert.equal(normalizeTeamPlan({ ceo: 'agy', ceoEffort: 'high' }), null)
    const roles = getTeamRoles(
      { ceo: 'agy', ceoEffort: 'high', ceoModel: 'gemini-4-neon' },
      { provider: 'claude', model: 'claude-sonnet-5-5' },
      mgrs,
    )
    assert.equal(roles.ceo.modelLabel, 'Gemini Neon')
    assert.equal(roles.pm.modelLabel, 'Sonnet 5.5')
  })
})

describe('dispatch arguments, engine scope, and execution guardrails', () => {
  it('omits effort flags on provider default and blocks helium low across manager and worker builders', () => {
    const codexDef = commandForRole({
      role: 'single', provider: 'codex', model: 'gpt-6.3-astra', effort: 'default', access: 'read',
      dir: '/ws', briefs: '/b', prompt: 'hi', skillDir: '/sk', bin: '/bin/codex', teamMode: false,
    })
    assert.equal(codexDef.args.includes('-m'), true)
    assert.equal(codexDef.args.some((a) => a.includes('model_reasoning_effort')), false)

    const claudeDef = commandForRole({
      role: 'single', provider: 'claude', model: 'claude-sonnet-5-5', effort: '', access: 'read',
      dir: '/ws', briefs: '/b', prompt: 'hi', skillDir: '/sk', bin: '/bin/claude', teamMode: false,
    })
    assert.equal(claudeDef.args.includes('--effort'), false)

    assert.throws(() => commandForRole({
      role: 'single', provider: 'agy', model: 'gemini-helium', effort: 'low', access: 'read',
      dir: '/ws', briefs: '/b', prompt: 'hi', skillDir: '/sk', bin: '/bin/agy', teamMode: false,
    }), /Medium/)

    const bins = { codex: '/bin/codex', claude: '/bin/claude', agy: '/bin/agy' }
    const codexW = buildWorkerCommand({ provider: 'codex', modelId: 'gpt-6.3-astra', effort: '', mode: 'edit', cwd: '/ws', briefFile: '/b.txt', briefText: 'do work', tag: 't', binaries: bins })
    assert.equal(codexW.kind, 'codex-direct')
    assert.equal(codexW.args.some((a) => a.includes('model_reasoning_effort')), false)
    assert.equal(codexW.args.includes('--dangerously-bypass-approvals-and-sandbox'), false)
    assert.equal(codexW.stdin, 'do work')

    const claudeW = buildWorkerCommand({ provider: 'claude', modelId: 'claude-sonnet-5-5', effort: 'max', mode: 'plan', cwd: '/ws', briefFile: '/b.txt', briefText: 'inspect', tag: 't', binaries: bins })
    assert.equal(claudeW.kind, 'claude-direct')
    assert.equal(claudeW.args.includes('--effort'), true)
    assert.equal(claudeW.args[claudeW.args.indexOf('--tools') + 1], 'Read,Glob,Grep')
    assert.equal(claudeW.stdin, 'inspect')

    const agyW = buildWorkerCommand({ provider: 'agy', modelId: 'gemini-4-neon', effort: 'high', mode: 'edit', cwd: '/ws', briefFile: '/b.txt', briefText: 'edit', tag: 't', binaries: bins })
    assert.equal(agyW.kind, 'agy-direct')
    assert.equal(agyW.args[agyW.args.indexOf('--model') + 1], 'gemini-4-neon-high')
    assert.equal(agyW.args.includes('--dangerously-skip-permissions'), false)

    assert.equal(isHeliumEngineRun({ model: 'helium', provider: 'agy', modelId: 'gemini-helium' }), true)
    assert.equal(isHeliumEngineRun({ model: 'helium', provider: 'agy', modelId: 'gemini-helium-high' }), false)
    assert.equal(isOpusModelId('opus'), true)
    assert.equal(isOpusModelId('CLAUDE-OPUS-5-5'), true)
    assert.equal(isOpusModelId('claude-sonnet-5-5'), false)
    assert.equal(isLegacyOpusLauncher('claude', 'CLAUDE-OPUS-5-5', 'medium'), true)
    assert.equal(isLegacyOpusLauncher('claude', 'claude-opus-5-5', 'high'), false)
    assert.equal(isLegacyOpusLauncher('claude', 'opus', 'medium'), false)
    assert.equal(resolveWorkerModelKind('claude', 'claude-sonnet-5-5'), 'claude')
    assert.equal(resolveWorkerModelKind('claude', 'opus'), 'opus')
    assert.equal(toRunEffort(''), 'default')

    // Case-insensitive legacy Opus launcher and effort rejection for Codex/Agy
    const opusUpper = buildWorkerCommand({ provider: 'claude', modelId: 'CLAUDE-OPUS-5-5', effort: 'medium', mode: 'plan', cwd: '/ws', briefFile: '/b.txt', briefText: 'inspect', tag: 't', binaries: bins })
    assert.equal(opusUpper.kind, 'opus-launcher')
    assert.throws(() => buildWorkerCommand({ provider: 'codex', modelId: 'gpt-6.3-astra', effort: 'max', mode: 'plan', cwd: '/ws', briefFile: '/b.txt', briefText: 'inspect', tag: 't', binaries: bins }), /Unsupported Codex effort/)
    assert.throws(() => buildWorkerCommand({ provider: 'agy', modelId: 'gemini-4-neon', effort: 'max', mode: 'plan', cwd: '/ws', briefFile: '/b.txt', briefText: 'inspect', tag: 't', binaries: bins }), /Unsupported Antigravity effort/)

    assert.throws(() => buildEnginePlan(makeRun({ model: 'opus', provider: 'claude', modelId: 'claude-opus-5-5' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'helium', provider: 'claude', modelId: 'opus' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'helium', provider: 'agy', modelId: 'claude-opus-5-5' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'codex', provider: 'codex', modelId: 'gpt-6.3-astra' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'helium', provider: 'agy', modelId: 'gemini-helium-high' }), '/ws'), /Only Helium/)
  })

  it('blocks spoofed Opus runs from engineStudio submit/resolveExistingJob and verifies Codex/Claude/Opus gates', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orkestra-gates-test-')))
    try {
      const studio = createEngineStudio({
        registryPath: join(dir, 'reg.json'),
        planDir: dir,
        cliPath: join(dir, 'unused.mjs'),
        env: { ...process.env, ORKESTRA_JOBS: join(dir, 'jobs') },
      })
      const spoofedOpus = makeRun({
        id: '55555555-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'helium',
        provider: 'claude',
        modelId: 'opus',
      })
      assert.equal(await studio.resolveExistingJob(spoofedOpus), null)
      await assert.rejects(() => studio.submit(spoofedOpus, dir), /Only Helium/)

      // Spoofed non-Claude provider carrying an Opus model ID is rejected before spawn
      const spoofedSpawn = makeFakeSpawn('{}')
      const rSpoof = makeRun({
        id: '66666666-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'opus',
        provider: 'agy',
        modelId: 'claude-opus-5-5',
        requestedEffort: 'high',
        authorized: true,
      })
      await execute(rSpoof, dir, noop, { spawn: spoofedSpawn.spawnImpl, binaries: { agy: '/bin/agy' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rSpoof.status, 'failed')
      assert.equal(spoofedSpawn.calls.length, 0)
      assert.match(rSpoof.report, /mismatch/i)

      // Legacy Opus launcher requires subscription verification and rejects auth failure before spawn
      let opusAuthChecked = 0
      const opusAuthFail = makeFakeSpawn('{}')
      const rOpusAuth = makeRun({
        id: '77777777-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'opus',
        provider: 'claude',
        modelId: 'CLAUDE-OPUS-5-5',
        requestedEffort: 'medium',
        authorized: true,
      })
      await execute(rOpusAuth, dir, noop, {
        spawn: opusAuthFail.spawnImpl,
        binaries: { claude: '/bin/claude' },
        verifyClaudeAuth: async () => { opusAuthChecked++; return { ok: false, error: 'subscription required' } },
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(opusAuthChecked, 1)
      assert.equal(opusAuthFail.calls.length, 0)
      assert.equal(rOpusAuth.status, 'failed')
      assert.match(rOpusAuth.report, /subscription required/i)

      // Claude alias family mismatch rejected (opus alias returning sonnet)
      const aliasMismatch = makeFakeSpawn(JSON.stringify({
        subtype: 'success',
        is_error: false,
        result: 'ok',
        usage: { input_tokens: 5, output_tokens: 2 },
        modelUsage: { 'claude-sonnet-5-5': { inputTokens: 5 } },
      }))
      const rAlias = makeRun({
        id: '88888888-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'opus',
        provider: 'claude',
        modelId: 'opus',
        requestedEffort: 'high',
        authorized: true,
      })
      await execute(rAlias, dir, noop, {
        spawn: aliasMismatch.spawnImpl,
        binaries: { claude: '/bin/claude' },
        verifyClaudeAuth: async () => ({ ok: true }),
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(rAlias.status, 'failed')
      assert.match(rAlias.report, /Model mismatch/)

      // Codex worker: model mismatch rejected
      const codexMismatch = makeFakeSpawn([
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-other', effort: 'high' } }),
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
      ].join('\n'))
      const rCodexBad = makeRun({
        id: '99999999-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'codex',
        provider: 'codex',
        modelId: 'gpt-6.3-astra',
        requestedEffort: 'high',
      })
      await execute(rCodexBad, dir, noop, { spawn: codexMismatch.spawnImpl, binaries: { codex: '/bin/codex' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rCodexBad.status, 'failed')
      assert.equal(rCodexBad.reportedModel, 'gpt-other')
      assert.match(rCodexBad.report, /Model mismatch/)

      // Codex worker: multiple reported models rejected
      const codexMulti = makeFakeSpawn([
        JSON.stringify({ type: 'thread.started', thread_id: 't1', model: 'gpt-6.3-astra' }),
        JSON.stringify({ type: 'turn.completed', model: 'gpt-other', usage: { input_tokens: 10, output_tokens: 5 } }),
      ].join('\n'))
      const rCodexMulti = makeRun({
        id: 'aaaaaaaa-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'codex',
        provider: 'codex',
        modelId: 'gpt-6.3-astra',
        requestedEffort: 'high',
      })
      await execute(rCodexMulti, dir, noop, { spawn: codexMulti.spawnImpl, binaries: { codex: '/bin/codex' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rCodexMulti.status, 'failed')
      assert.match(rCodexMulti.report, /multiple models/)

      // Codex worker: effort mismatch rejected
      const codexEffortBad = makeFakeSpawn([
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra', effort: 'low' } }),
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
      ].join('\n'))
      const rCodexEf = makeRun({
        id: 'bbbbbbbb-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'codex',
        provider: 'codex',
        modelId: 'gpt-6.3-astra',
        requestedEffort: 'high',
      })
      await execute(rCodexEf, dir, noop, { spawn: codexEffortBad.spawnImpl, binaries: { codex: '/bin/codex' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rCodexEf.status, 'failed')
      assert.equal(rCodexEf.reportedEffort, 'low')
      assert.match(rCodexEf.report, /Effort mismatch/)

      // Codex worker: matching model/effort succeeds cleanly
      const codexOk = makeFakeSpawn([
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra', effort: 'high' } }),
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'verified' } }),
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
      ].join('\n'))
      const rCodexOk = makeRun({
        id: 'cccccccc-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'codex',
        provider: 'codex',
        modelId: 'gpt-6.3-astra',
        requestedEffort: 'high',
      })
      await execute(rCodexOk, dir, noop, { spawn: codexOk.spawnImpl, binaries: { codex: '/bin/codex' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rCodexOk.status, 'success')
      assert.equal(rCodexOk.reportedModel, 'gpt-6.3-astra')
      assert.equal(rCodexOk.reportedEffort, 'high')
      assert.equal(rCodexOk.warn, undefined)

      // Codex worker: missing reported model emits explicit warning instead of pretending verified
      const codexNoModel = makeFakeSpawn([
        JSON.stringify({ type: 'thread.started', thread_id: 't2' }),
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
      ].join('\n'))
      const rCodexNoModel = makeRun({
        id: 'dddddddd-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'codex',
        provider: 'codex',
        modelId: 'gpt-6.3-astra',
        requestedEffort: 'high',
      })
      await execute(rCodexNoModel, dir, noop, { spawn: codexNoModel.spawnImpl, binaries: { codex: '/bin/codex' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rCodexNoModel.status, 'success')
      assert.match(rCodexNoModel.warn || '', /did not report the executed model/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('requires Claude consent, checks subscription auth, and rejects model mismatches in execute()', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orkestra-models-test-')))
    try {
      // Missing explicit authorization rejects before spawn
      const unauth = makeFakeSpawn('{}')
      const rUnauth = makeRun({
        id: '22222222-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'claude',
        provider: 'claude',
        modelId: 'claude-sonnet-5-5',
        requestedEffort: 'high',
        authorized: false,
      })
      await execute(rUnauth, dir, noop, { spawn: unauth.spawnImpl, binaries: { claude: '/bin/claude' }, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rUnauth.status, 'failed')
      assert.equal(unauth.calls.length, 0)
      assert.match(rUnauth.report, /authorization/i)

      // Claude modelUsage mismatch rejected (no silent substitution)
      const mismatchStdout = JSON.stringify({
        subtype: 'success',
        is_error: false,
        result: 'ok',
        usage: { input_tokens: 10, output_tokens: 5 },
        modelUsage: { 'claude-opus-5-5': { inputTokens: 10 } },
      })
      const badClaude = makeFakeSpawn(mismatchStdout)
      const rBadClaude = makeRun({
        id: '33333333-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'claude',
        provider: 'claude',
        modelId: 'claude-sonnet-5-5',
        requestedEffort: 'high',
        authorized: true,
      })
      await execute(rBadClaude, dir, noop, {
        spawn: badClaude.spawnImpl,
        binaries: { claude: '/bin/claude' },
        env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'should-strip', ORKESTRA_STUDIO_TOKEN: 'should-strip' },
        verifyClaudeAuth: async () => ({ ok: true }),
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(rBadClaude.status, 'failed')
      assert.equal(rBadClaude.reportedModel, 'claude-opus-5-5')
      assert.match(rBadClaude.report, /Model mismatch/)
      assert.equal(badClaude.calls[0]?.env.ANTHROPIC_API_KEY, undefined)
      assert.equal(badClaude.calls[0]?.env.ORKESTRA_STUDIO_TOKEN, undefined)

      // agy-direct init.model mismatch rejected
      const badAgyStdout = [
        JSON.stringify({ event: 'init', init: { model: 'gemini-4-carbon-high' } }),
        JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'done', usage: { input_tokens: 10, output_tokens: 5 } } }),
      ].join('\n')
      const badAgy = makeFakeSpawn(badAgyStdout)
      const rBadAgy = makeRun({
        id: '44444444-2222-4333-8444-555555555555',
        cwd: dir,
        model: 'google',
        provider: 'agy',
        modelId: 'gemini-4-neon',
        requestedEffort: 'high',
      })
      await execute(rBadAgy, dir, noop, {
        spawn: badAgy.spawnImpl,
        binaries: { agy: '/bin/agy' },
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(rBadAgy.status, 'failed')
      assert.equal(rBadAgy.reportedModel, 'gemini-4-carbon-high')
      assert.match(rBadAgy.report, /Model mismatch/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('accessible UI components render actual models, sources, and custom states', () => {
  it('renders ModelPicker, TeamPopoverForm, Launch, Settings, ProjectConfigFields, and LiveRoster display accurately', () => {
    const mgrs: Manager[] = withCustomModels(offlineManagers({ codex: true, claude: true, agy: true }), {
      codex: ['gpt-7-preview'],
    })
    const pickerHtml = render(React.createElement(ModelPicker, {
      managers: mgrs,
      value: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'max', customModel: false },
      onChange: noop,
      idPrefix: 'test-mp',
    }))
    assert.ok(pickerHtml.includes('Fallback'))
    assert.ok(pickerHtml.includes('Custom model ID…'))
    assert.ok(pickerHtml.includes('max (unsupported)'))

    const customPickerHtml = render(React.createElement(ModelPicker, {
      managers: mgrs,
      value: { provider: 'codex', model: '-bad', effort: '', customModel: true },
      onChange: noop,
      idPrefix: 'test-custom',
    }))
    assert.ok(customPickerHtml.includes('role="alert"'))
    assert.ok(customPickerHtml.includes('cannot start with'))

    // Unlisted non-custom model renders explicitly instead of silently falling back to models[0]
    const unlistedPickerHtml = render(React.createElement(ModelPicker, {
      managers: mgrs,
      value: { provider: 'codex', model: 'gpt-unknown-x', effort: 'high', customModel: false },
      onChange: noop,
      idPrefix: 'test-unlisted',
    }))
    assert.ok(unlistedPickerHtml.includes('gpt-unknown-x (unlisted)'))

    // ModelPicker prop-sync clears stale custom state when roles/providers/models change
    assert.deepEqual(
      resolveModelPickerCustomState(
        { active: true, draft: 'stale-custom', provider: 'codex', model: 'stale-custom', customModel: true },
        { provider: 'claude', model: 'claude-sonnet-5-5', customModel: false },
        true,
      ),
      { propsChanged: true, active: false, draft: '' },
    )
    assert.deepEqual(
      resolveModelPickerCustomState(
        { active: false, draft: '', provider: 'codex', model: 'gpt-6.3-astra', customModel: false },
        { provider: 'claude', model: 'claude-custom-x', customModel: true },
        false,
      ),
      { propsChanged: true, active: true, draft: 'claude-custom-x' },
    )
    assert.deepEqual(
      resolveModelPickerCustomState(
        { active: true, draft: 'gpt-7 ', provider: 'codex', model: 'gpt-7', customModel: true },
        { provider: 'codex', model: 'gpt-7', customModel: true },
        false,
      ),
      { propsChanged: false, active: true, draft: 'gpt-7 ' },
    )
    assert.deepEqual(
      resolveModelPickerCustomState(
        { active: true, draft: 'old-custom', provider: 'codex', model: 'old-custom', customModel: true },
        { provider: 'codex', model: 'new-custom', customModel: true },
        false,
      ),
      { propsChanged: true, active: true, draft: 'new-custom' },
    )

    const plan = { ceo: 'agy' as const, ceoEffort: 'high', ceoModel: 'gemini-4-neon' }
    const avail = resolveTeamAvailability(mgrs, plan, 'max', { provider: 'claude', model: 'claude-sonnet-5-5' })
    assert.equal(avail.ready, true)
    const teamFormHtml = render(React.createElement(TeamPopoverForm, {
      plan,
      pmEffort: 'max',
      access: 'edit',
      ceoEffortId: 'ceo',
      pmEffortId: 'pm',
      availability: avail,
      onSwap: noop,
      onChangeCeoEffort: noop,
      onChangePmEffort: noop,
      managers: mgrs,
      onChangeCeoRole: noop,
      onChangePmRole: noop,
    }))
    assert.ok(teamFormHtml.includes('team-ceo-provider'))
    assert.ok(teamFormHtml.includes('team-pm-provider'))

    const snap: Snapshot = {
      sessions: [],
      managers: mgrs,
      runs: [],
      projects: [{ id: 'p1', name: 'Alpha', path: '/alpha' }],
      lessons: [],
      tasks: [],
      config: { effort: 'medium', limit: 2, budget: 0 },
      now: Date.now(),
      helium: true,
      claude: true,
    }
    const launchHtml = render(React.createElement(Launch, { draft: {}, s: snap, close: noop, submit: async () => {} }))
    assert.ok(launchHtml.includes('Worker provider'))
    assert.ok(launchHtml.includes('Worker model'))

    const settingsHtml = render(React.createElement(Settings, { s: snap, save: async () => {} }))
    assert.ok(settingsHtml.includes('Role model defaults'))
    assert.ok(settingsHtml.includes('Refresh models'))
    assert.ok(settingsHtml.includes('Connections &amp; discovery'))

    const pcfgDraft = projectConfigFrom({
      id: 'p1',
      name: 'Alpha',
      path: '/alpha',
      defaultAccess: 'edit',
      defaultTeam: {
        ceo: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
        pm: { provider: 'agy', model: 'gemini-4-neon', effort: 'medium' },
      },
    })
    assert.equal(validateProjectConfig(pcfgDraft), '')
    const pcfgHtml = render(React.createElement(ProjectConfigFields, {
      value: pcfgDraft,
      onChange: noop,
      managers: mgrs,
    }))
    assert.ok(pcfgHtml.includes('supports only Read only or Full auto'))
    assert.match(projectSummaryLine({ id: 'p1', name: 'Alpha', path: '/alpha', defaultTeam: pcfgDraft.defaultTeam }), /Gemini Neon/)

    const sess: SessionInfo = {
      id: 's1',
      title: 'Explicit Team',
      project: 'p1',
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'max',
      access: 'edit',
      status: 'running',
      phase: 'pm',
      team: plan,
      created: 1000,
      updated: 2000,
      usage: { input: 0, output: 0, thinking: 0, cached: 0, total: 0 },
      preview: 'working',
      count: 1,
    }
    const display = resolveManagerDisplay(snap, sess)
    assert.equal(display.modelLabel, 'Sonnet 5.5')
    assert.equal(display.detailLabel, 'Max · Edit + workers')
    assert.equal(display.secondaryLabel, 'CEO: Gemini Neon')
    assert.equal(formatModelLabel(mgrs, 'codex', 'gpt-6.3-astra'), 'Astra 6.3')

    const inspectorHtml = render(React.createElement(Inspector, {
      id: 'missing',
      s: snap,
      close: noop,
      retry: noop,
      stop: async () => {},
      inspect: noop,
      compare: noop,
    }))
    assert.ok(inspectorHtml.includes('Run details'))
  })
})

describe('Claude Opus 5.6 and Sonnet 5.6 catalogs, worker independence, authorization, and legacy defaults', () => {
  it('exposes claude-opus-5-6 and claude-sonnet-5-6 in fallback/discovery catalogs while preserving 5.5 defaults', async () => {
    const claudeFallback = OFFLINE_MODELS.claude
    assert.deepEqual(
      claudeFallback.map((m) => m.id),
      ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6'],
    )
    assert.equal(claudeFallback[0]!.id, 'claude-opus-5-5')
    assert.equal(formatModelLabel(undefined, 'claude', 'claude-opus-5-6'), 'Opus 5.6')
    assert.equal(formatModelLabel(undefined, 'claude', 'claude-sonnet-5-6'), 'Sonnet 5.6')
    assert.equal(formatModelLabel(undefined, 'claude', 'claude-opus-5-5'), 'Opus 5.5')
    assert.equal(formatModelLabel(undefined, 'claude', 'claude-sonnet-5-5'), 'Sonnet 5.5')

    const discovery = createModelDiscovery({
      testing: true,
      available: { codex: true, claude: true, agy: true },
    })
    await discovery.refresh(false)
    const mgrs = discovery.getManagers()
    const claudeMgr = mgrs.find((m) => m.provider === 'claude')!
    assert.equal(claudeMgr.discovery?.status, 'fallback')
    for (const [id, label] of [
      ['claude-opus-5-6', 'Opus 5.6'],
      ['claude-sonnet-5-6', 'Sonnet 5.6'],
    ] as const) {
      const entry = claudeMgr.models.find((m) => m.id === id)
      assert.ok(entry, `missing ${id}`)
      assert.equal(entry.label, label)
      assert.equal(entry.source, 'fallback')
      assert.equal(entry.effortsConfirmed, false)
      assert.equal(entry.supportsDefaultEffort, true)
      for (const ef of ['low', 'medium', 'high', 'xhigh', 'max', 'default', ''] as const) {
        const res = validateModelEffortSelection({ provider: 'claude', model: id, effort: ef, managers: mgrs })
        assert.equal(res.ok, true, `${id} effort=${ef}`)
        if (res.ok) assert.equal(res.isCustom, false)
      }
      assert.equal(validateModelEffortSelection({ provider: 'claude', model: id, effort: 'minimal', managers: mgrs }).ok, false)
      assert.equal(validateModelEffortSelection({ provider: 'claude', model: id, effort: 'none', managers: mgrs }).ok, false)
    }

    // Cross-provider Opus spoofing rejected by shared validation and parseRoleDefault even when customModel=true
    assert.equal(
      validateModelEffortSelection({ provider: 'codex', model: 'claude-opus-5-6', effort: 'high', customModel: true, managers: mgrs }).ok,
      false,
    )
    assert.equal(
      validateModelEffortSelection({ provider: 'agy', model: 'claude-opus-5-6', effort: 'high', customModel: true, managers: mgrs }).ok,
      false,
    )
    assert.throws(() => parseRoleDefault({ provider: 'codex', model: 'claude-opus-5-6', effort: 'high' }, 'Default worker'), /mismatch/i)
    assert.throws(() => parseRoleDefault({ provider: 'agy', model: 'claude-opus-5-6', effort: 'medium' }, 'Default worker'), /mismatch/i)
    assert.deepEqual(
      parseRoleDefault({ provider: 'claude', model: 'claude-opus-5-6', effort: 'max' }, 'Default worker'),
      { provider: 'claude', model: 'claude-opus-5-6', effort: 'max' },
    )

    // Explicit 3-field team accepts 5.6 models; legacy 2-field team stays locked to 5.5 + Astra
    const avail = { codex: true, claude: true, agy: true }
    assert.equal(
      validateTeamChoice(
        { ceo: 'claude', ceoEffort: 'high', ceoModel: 'claude-opus-5-6' },
        'claude',
        'claude-sonnet-5-6',
        'max',
        'edit',
        avail,
        { managers: mgrs },
      ).ok,
      true,
    )
    assert.equal(
      validateTeamChoice(
        { ceo: 'codex', ceoEffort: 'high' },
        'claude',
        'claude-opus-5-6',
        'high',
        'read',
        avail,
        { managers: mgrs },
      ).ok,
      false,
    )
    assert.equal(
      validateTeamChoice(
        { ceo: 'codex', ceoEffort: 'high' },
        'claude',
        'claude-sonnet-5-6',
        'high',
        'read',
        avail,
        { managers: mgrs },
      ).ok,
      false,
    )
  })

  it('persists independent worker choice alongside manager and preserves legacy run/display defaults', () => {
    const mgrs = offlineManagers({ codex: true, claude: true, agy: true })
    withMockStorage(() => {
      saveClientModelPrefs({
        workerDefault: { provider: 'claude', model: 'claude-opus-5-6', effort: 'high' },
        managerDefault: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium' },
        workerEffortByModel: { 'claude:claude-opus-5-6': 'high' },
        managerEffortByModel: { 'codex:gpt-6.3-astra': 'medium' },
      })
      const loaded = loadClientModelPrefs()
      assert.deepEqual(loaded.workerDefault, { provider: 'claude', model: 'claude-opus-5-6', effort: 'high' })
      assert.deepEqual(loaded.managerDefault, { provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium' })
      assert.deepEqual(loaded.workerEffortByModel, { 'claude:claude-opus-5-6': 'high' })
      assert.deepEqual(loaded.managerEffortByModel, { 'codex:gpt-6.3-astra': 'medium' })
    })

    // Legacy run without modelId remains Opus 5.5; new 5.6 runs render their exact labels
    const legacyOpus = makeRun({ model: 'opus', effort: 'medium' })
    assert.equal(runProvider(legacyOpus), 'claude')
    assert.equal(runModelId(legacyOpus), 'claude-opus-5-5')
    assert.equal(viewModel(legacyOpus), 'Opus 5.5')

    const opus56Run = makeRun({
      id: 'eeeeeeee-2222-4333-8444-555555555555',
      name: 'Opus 5.6 audit',
      model: 'opus',
      provider: 'claude',
      modelId: 'claude-opus-5-6',
      requestedEffort: 'high',
      effort: 'high',
      reportedModel: 'claude-opus-5-6',
      status: 'success',
    })
    const sonnet56Run = makeRun({
      id: 'ffffffff-2222-4333-8444-555555555555',
      name: 'Sonnet 5.6 review',
      model: 'claude',
      provider: 'claude',
      modelId: 'claude-sonnet-5-6',
      requestedEffort: 'max',
      effort: 'max',
      reportedModel: 'claude-sonnet-5-6',
      status: 'success',
    })
    assert.equal(viewModel(opus56Run), 'Opus 5.6')
    assert.equal(viewModel(sonnet56Run), 'Sonnet 5.6')
    assert.equal(providerIconKind(opus56Run), 'opus')
    assert.equal(providerIconKind(sonnet56Run), 'opus')

    // Work board search matches explicit 5.6 model labels and IDs
    const board = buildWorkBoardModel({
      tasks: [],
      projects: [{ id: 'p1', name: 'Alpha', path: '/alpha' }],
      runs: [opus56Run, sonnet56Run],
      project: 'p1',
      query: 'Opus 5.6',
    })
    assert.deepEqual(board.unlinkedRuns.map((x) => x.run.id), [opus56Run.id])
    const boardId = buildWorkBoardModel({
      tasks: [],
      projects: [{ id: 'p1', name: 'Alpha', path: '/alpha' }],
      runs: [opus56Run, sonnet56Run],
      project: 'p1',
      query: 'claude-sonnet-5-6',
    })
    assert.deepEqual(boardId.unlinkedRuns.map((x) => x.run.id), [sonnet56Run.id])

    // Launch honors workerDefault independently of managerDefault and shows Claude direct subscription consent copy
    const snap: Snapshot = {
      sessions: [],
      managers: mgrs,
      runs: [opus56Run, sonnet56Run],
      projects: [{ id: 'p1', name: 'Alpha', path: '/alpha' }],
      lessons: [],
      tasks: [],
      config: {
        effort: 'medium',
        limit: 2,
        budget: 0,
        workerDefault: { provider: 'claude', model: 'claude-opus-5-6', effort: 'high' },
        managerDefault: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium' },
      },
      now: Date.now(),
      helium: true,
      claude: true,
    }
    const launchHtml = render(React.createElement(Launch, { draft: {}, s: snap, close: noop, submit: async () => {} }))
    assert.match(launchHtml, /<option(?=[^>]*\bvalue="claude-opus-5-6")(?=[^>]*\bselected\b)[^>]*>/)
    assert.ok(launchHtml.includes('Authorize my Claude subscription for this run only'))
    assert.ok(launchHtml.includes('directly via Claude Code CLI'))
    assert.ok(launchHtml.includes('never routed through the Orkestra engine'))

    const settingsHtml = render(React.createElement(Settings, { s: snap, save: async () => {} }))
    assert.ok(settingsHtml.includes('Default worker'))
    assert.ok(settingsHtml.includes('Default single manager'))
    assert.ok(settingsHtml.includes('Opus 5.6'))
    assert.ok(settingsHtml.includes('Sonnet 5.6'))
  })

  it('dispatches Opus 5.6 and Sonnet 5.6 via claude-direct only (never legacy launcher or engine) with strict auth and modelUsage verification', async () => {
    const bins = { codex: '/bin/codex', claude: '/bin/claude', agy: '/bin/agy' }
    assert.equal(isOpusModelId('claude-opus-5-6'), true)
    assert.equal(isOpusModelId('claude-sonnet-5-6'), false)
    assert.equal(resolveWorkerModelKind('claude', 'claude-opus-5-6'), 'opus')
    assert.equal(resolveWorkerModelKind('claude', 'claude-sonnet-5-6'), 'claude')
    assert.equal(isLegacyOpusLauncher('claude', 'claude-opus-5-6', 'medium'), false)
    assert.equal(isLegacyOpusLauncher('claude', 'claude-opus-5-5', 'medium'), true)
    assert.equal(isHeliumEngineRun({ model: 'opus', provider: 'claude', modelId: 'claude-opus-5-6' }), false)
    assert.equal(isHeliumEngineRun({ model: 'claude', provider: 'claude', modelId: 'claude-sonnet-5-6' }), false)
    assert.equal(isHeliumEngineRun({ model: 'helium', provider: 'claude', modelId: 'claude-opus-5-6' }), false)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'opus', provider: 'claude', modelId: 'claude-opus-5-6' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'helium', provider: 'agy', modelId: 'claude-opus-5-6' }), '/ws'), /Only Helium/)
    assert.throws(() => buildEnginePlan(makeRun({ model: 'claude', provider: 'claude', modelId: 'claude-sonnet-5-6' }), '/ws'), /Only Helium/)

    const opus56Med = buildWorkerCommand({
      provider: 'claude',
      modelId: 'claude-opus-5-6',
      effort: 'medium',
      mode: 'plan',
      cwd: '/ws',
      briefFile: '/b.txt',
      briefText: 'audit',
      tag: 't',
      binaries: bins,
    })
    assert.equal(opus56Med.kind, 'claude-direct')
    assert.equal(opus56Med.expectedModel, 'claude-opus-5-6')
    assert.equal(opus56Med.args[opus56Med.args.indexOf('--model') + 1], 'claude-opus-5-6')
    assert.equal(opus56Med.args[opus56Med.args.indexOf('--effort') + 1], 'medium')
    assert.equal(opus56Med.args.includes('--safe-mode'), true)
    assert.equal(opus56Med.args[opus56Med.args.indexOf('--permission-mode') + 1], 'dontAsk')
    assert.equal(opus56Med.args[opus56Med.args.indexOf('--tools') + 1], 'Read,Glob,Grep')

    const sonnet56Def = buildWorkerCommand({
      provider: 'claude',
      modelId: 'claude-sonnet-5-6',
      effort: 'default',
      mode: 'edit',
      cwd: '/ws',
      briefFile: '/b.txt',
      briefText: 'edit',
      tag: 't',
      binaries: bins,
    })
    assert.equal(sonnet56Def.kind, 'claude-direct')
    assert.equal(sonnet56Def.expectedModel, 'claude-sonnet-5-6')
    assert.equal(sonnet56Def.args[sonnet56Def.args.indexOf('--model') + 1], 'claude-sonnet-5-6')
    assert.equal(sonnet56Def.args.includes('--effort'), false)
    assert.equal(sonnet56Def.args[sonnet56Def.args.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write')

    const mgrOpus56 = commandForRole({
      role: 'single', provider: 'claude', model: 'claude-opus-5-6', effort: 'xhigh', access: 'read',
      dir: '/ws', briefs: '/b', prompt: 'hi', skillDir: '/sk', bin: '/bin/claude', teamMode: false,
    })
    assert.equal(mgrOpus56.args[mgrOpus56.args.indexOf('--model') + 1], 'claude-opus-5-6')
    assert.equal(mgrOpus56.args[mgrOpus56.args.indexOf('--effort') + 1], 'xhigh')

    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orkestra-claude-56-')))
    try {
      // Missing explicit authorization rejects before spawn
      const unauth = makeFakeSpawn('{}')
      const rUnauth = makeRun({
        id: '12345678-2222-4333-8444-555555555551',
        cwd: dir,
        model: 'opus',
        provider: 'claude',
        modelId: 'claude-opus-5-6',
        requestedEffort: 'high',
        authorized: false,
      })
      await execute(rUnauth, dir, noop, { spawn: unauth.spawnImpl, binaries: bins, logDir: dir, pollIntervalMs: 10 })
      assert.equal(rUnauth.status, 'failed')
      assert.equal(unauth.calls.length, 0)
      assert.match(rUnauth.report, /authorization/i)

      // Exact Opus 5.6 match succeeds and strips API-key/auth-token/third-party env vars
      const okOpus = makeFakeSpawn(JSON.stringify({
        subtype: 'success',
        is_error: false,
        result: 'opus 5.6 done',
        usage: { input_tokens: 12, output_tokens: 6 },
        modelUsage: { 'claude-opus-5-6': { inputTokens: 12 } },
      }))
      const rOkOpus = makeRun({
        id: '12345678-2222-4333-8444-555555555552',
        cwd: dir,
        model: 'opus',
        provider: 'claude',
        modelId: 'claude-opus-5-6',
        requestedEffort: 'high',
        authorized: true,
      })
      await execute(rOkOpus, dir, noop, {
        spawn: okOpus.spawnImpl,
        binaries: bins,
        env: {
          PATH: '/usr/bin',
          ANTHROPIC_API_KEY: 'sk-ant-strip',
          ANTHROPIC_AUTH_TOKEN: 'tok-strip',
          ANTHROPIC_BASE_URL: 'https://proxy.invalid',
          CLAUDE_CODE_USE_BEDROCK: '1',
          ORKESTRA_STUDIO_TOKEN: 'studio-strip',
        },
        verifyClaudeAuth: async () => ({ ok: true }),
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(rOkOpus.status, 'success')
      assert.equal(rOkOpus.reportedModel, 'claude-opus-5-6')
      assert.equal(okOpus.calls[0]?.env.ANTHROPIC_API_KEY, undefined)
      assert.equal(okOpus.calls[0]?.env.ANTHROPIC_AUTH_TOKEN, undefined)
      assert.equal(okOpus.calls[0]?.env.ANTHROPIC_BASE_URL, undefined)
      assert.equal(okOpus.calls[0]?.env.CLAUDE_CODE_USE_BEDROCK, undefined)
      assert.equal(okOpus.calls[0]?.env.ORKESTRA_STUDIO_TOKEN, undefined)

      // Silent fallback from Opus 5.6 -> Opus 5.5 rejected
      const fallbackOpus = makeFakeSpawn(JSON.stringify({
        subtype: 'success',
        is_error: false,
        result: 'downgraded',
        usage: { input_tokens: 10, output_tokens: 5 },
        modelUsage: { 'claude-opus-5-5': { inputTokens: 10 } },
      }))
      const rFallbackOpus = makeRun({
        id: '12345678-2222-4333-8444-555555555553',
        cwd: dir,
        model: 'opus',
        provider: 'claude',
        modelId: 'claude-opus-5-6',
        requestedEffort: 'high',
        authorized: true,
      })
      await execute(rFallbackOpus, dir, noop, {
        spawn: fallbackOpus.spawnImpl,
        binaries: bins,
        verifyClaudeAuth: async () => ({ ok: true }),
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(rFallbackOpus.status, 'failed')
      assert.equal(rFallbackOpus.reportedModel, 'claude-opus-5-5')
      assert.match(rFallbackOpus.report, /Model mismatch/)

      // Silent fallback from Sonnet 5.6 -> Sonnet 5.5 rejected
      const fallbackSonnet = makeFakeSpawn(JSON.stringify({
        subtype: 'success',
        is_error: false,
        result: 'downgraded',
        usage: { input_tokens: 10, output_tokens: 5 },
        modelUsage: { 'claude-sonnet-5-5': { inputTokens: 10 } },
      }))
      const rFallbackSonnet = makeRun({
        id: '12345678-2222-4333-8444-555555555554',
        cwd: dir,
        model: 'claude',
        provider: 'claude',
        modelId: 'claude-sonnet-5-6',
        requestedEffort: 'medium',
        authorized: true,
      })
      await execute(rFallbackSonnet, dir, noop, {
        spawn: fallbackSonnet.spawnImpl,
        binaries: bins,
        verifyClaudeAuth: async () => ({ ok: true }),
        logDir: dir,
        pollIntervalMs: 10,
      })
      assert.equal(rFallbackSonnet.status, 'failed')
      assert.equal(rFallbackSonnet.reportedModel, 'claude-sonnet-5-5')
      assert.match(rFallbackSonnet.report, /Model mismatch/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
