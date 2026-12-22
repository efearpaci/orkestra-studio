// Pure shared model catalog, validation, effort memory, and policy helpers (no Node-only imports).
import type {
  Access,
  Effort,
  Manager,
  ManagerModel,
  Model,
  ModelEffortMemory,
  ModelSource,
  Provider,
  RoleDefault,
  Run,
  TeamRoleDefaults,
  WorkerChoice,
} from './types'

export const ALL_PROVIDERS: readonly Provider[] = ['codex', 'claude', 'agy']
export const PROVIDER_LABELS: Record<Provider, string> = {
  codex: 'Codex',
  claude: 'Claude',
  agy: 'Google',
}
export const PROVIDER_MANAGER_LABELS: Record<Provider, string> = {
  codex: 'Astra (Codex)',
  claude: 'Claude (Claude Code)',
  agy: 'Gemini (Antigravity)',
}
export const PROVIDER_ACCESS: Record<Provider, readonly Access[]> = {
  codex: ['read', 'edit', 'auto'],
  claude: ['read', 'edit', 'auto'],
  agy: ['read', 'auto'],
}

export const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const
export const HELIUM_MIN_EFFORTS = ['medium', 'high', 'xhigh'] as const
export const KNOWN_EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export const CUSTOM_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,95}$/
export const AGY_EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i
export const HELIUM_MODEL_RE = /^gemini-helium(?:-(low|medium|high|xhigh|max))?$/i
export const SAFE_EFFORT_RE = /^(?:none|minimal|low|medium|high|xhigh|max)$/
export const MAX_CUSTOM_MODELS_PER_PROVIDER = 30
export const MAX_EFFORT_MEMORY_ENTRIES = 120
export const MAX_CODEX_CACHE_BYTES = 2 * 1024 * 1024
export const MAX_CODEX_CACHE_ENTRIES = 500
export const MAX_CODEX_CACHE_MODELS = 120
export const MAX_CODEX_EFFORT_ENTRIES = 16

const AGY_HEADER_WORDS = new Set([
  'id',
  'ids',
  'model',
  'models',
  'name',
  'names',
  'available',
  'error',
  'warning',
  'warn',
  'usage',
  'please',
  'note',
  'run',
  'failed',
  'fetching',
  'loading',
  'none',
  'default',
  'status',
  'provider',
])

const KNOWN_LABELS: Record<string, string> = {
  'gpt-6.3-astra': 'Astra 6.3',
  'claude-opus-5-5': 'Opus 5.5',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-opus-5-6': 'Opus 5.6',
  'claude-sonnet-5-6': 'Sonnet 5.6',
  'gemini-helium': 'Gemini Helium',
  'gemini-4-neon': 'Gemini Neon',
  'gemini-4-carbon': 'Gemini Carbon',
}

export const OFFLINE_MODELS: Record<Provider, readonly ManagerModel[]> = {
  codex: [
    {
      id: 'gpt-6.3-astra',
      label: 'Astra 6.3',
      efforts: [...CODEX_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: true,
      available: false,
      note: 'Offline fallback — availability unconfirmed.',
    },
  ],
  claude: [
    {
      id: 'claude-opus-5-5',
      label: 'Opus 5.5',
      efforts: [...CLAUDE_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: true,
      available: false,
      note: 'Offline fallback — availability unconfirmed.',
    },
    {
      id: 'claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      efforts: [...CLAUDE_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: true,
      available: false,
      note: 'Offline fallback — availability unconfirmed.',
    },
    {
      id: 'claude-opus-5-6',
      label: 'Opus 5.6',
      efforts: [...CLAUDE_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: true,
      available: false,
      note: 'Offline fallback — availability unconfirmed.',
    },
    {
      id: 'claude-sonnet-5-6',
      label: 'Sonnet 5.6',
      efforts: [...CLAUDE_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: true,
      available: false,
      note: 'Offline fallback — availability unconfirmed.',
    },
  ],
  agy: [
    {
      id: 'gemini-helium',
      label: 'Gemini Helium',
      efforts: [...HELIUM_MIN_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: false,
      available: false,
      note: 'Offline fallback — minimum effort is Medium. Confirm with agy models.',
    },
    {
      id: 'gemini-4-neon',
      label: 'Gemini Neon',
      efforts: [...AGY_EFFORTS],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: false,
      available: false,
      note: 'Offline fallback — confirm availability with agy models.',
    },
    {
      id: 'gemini-4-carbon',
      label: 'Gemini Carbon',
      efforts: ['low', 'medium', 'high'],
      source: 'fallback',
      effortsConfirmed: false,
      supportsDefaultEffort: false,
      available: false,
      note: 'Offline fallback — confirm availability with agy models.',
    },
  ],
}

export const PROVIDER_FALLBACK_NOTE: Record<Provider, string> = {
  codex: 'Install the ChatGPT desktop app or the Codex CLI and sign in.',
  claude: 'Install Claude Code and run: claude auth login --claudeai',
  agy: 'Install Google Antigravity CLI and run: agy login',
}

export const AGY_ACCESS_NOTE =
  'Antigravity cannot allow only worker commands, so Gemini managers are Read only or Full auto.'

export function isProvider(v: unknown): v is Provider {
  return v === 'codex' || v === 'claude' || v === 'agy'
}

export function isEffortValue(v: unknown): v is Effort {
  return (
    v === 'default' ||
    v === 'none' ||
    v === 'minimal' ||
    v === 'low' ||
    v === 'medium' ||
    v === 'high' ||
    v === 'xhigh' ||
    v === 'max'
  )
}

export function isHeliumModelId(modelId: string): boolean {
  return HELIUM_MODEL_RE.test(modelId.trim())
}

export function isOpusModelId(modelId: string): boolean {
  return modelId.trim().toLowerCase().includes('opus')
}

export function isLegacyOpusLauncher(
  provider: Provider,
  modelId: string,
  effort: string,
): boolean {
  return (
    provider === 'claude' &&
    modelId.trim().toLowerCase() === 'claude-opus-5-5' &&
    normalizeEffortToken(effort) === 'medium'
  )
}

export function agyEffortSuffix(modelId: string): string | undefined {
  const m = AGY_EFFORT_SUFFIX_RE.exec(modelId.trim())
  return m?.[1]?.toLowerCase()
}

export function hasAgyEffortSuffix(modelId: string): boolean {
  return agyEffortSuffix(modelId) !== undefined
}

export function isBelowMinHeliumEffort(modelId: string, effort: string): boolean {
  const id = modelId.trim().toLowerCase()
  const ef = normalizeEffortToken(effort)
  if (!isHeliumModelId(id)) return false
  if (id === 'gemini-helium-low') return true
  return ef === 'low' || ef === 'minimal' || ef === 'none'
}

export function normalizeEffortToken(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') return String(raw)
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === '' || trimmed === 'default') return ''
  return trimmed
}

export function effortLabel(effort: string): string {
  const norm = normalizeEffortToken(effort)
  if (!norm) return 'Default'
  if (norm === 'xhigh') return 'XHigh'
  return norm[0]!.toUpperCase() + norm.slice(1)
}

export function modelSourceBadge(source?: ModelSource): string {
  if (source === 'discovered') return 'Confirmed'
  if (source === 'custom') return 'Custom'
  return 'Fallback'
}

export function modelSourceHint(m: Pick<ManagerModel, 'source' | 'effortsConfirmed' | 'available'>): string {
  if (m.source === 'discovered') {
    return m.effortsConfirmed ? 'Confirmed locally' : 'Confirmed model'
  }
  if (m.source === 'custom') {
    return 'Custom ID (unconfirmed)'
  }
  return 'Fallback (unconfirmed)'
}

export function validateCustomModelId(
  raw: unknown,
  provider?: Provider,
): { ok: true; id: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Model ID must be text.' }
  }
  const id = raw.trim()
  if (!id) {
    return { ok: false, error: 'Enter a model ID.' }
  }
  if (id.length < 2 || id.length > 96) {
    return { ok: false, error: 'Model ID must be 2 to 96 characters.' }
  }
  if (id.startsWith('-') || id.startsWith('.')) {
    return { ok: false, error: 'Model ID cannot start with "-" or ".".' }
  }
  if (id.includes('..')) {
    return { ok: false, error: 'Model ID cannot contain "..".' }
  }
  if (!CUSTOM_MODEL_ID_RE.test(id)) {
    return {
      ok: false,
      error: 'Model ID may contain only letters, numbers, ".", "_", and "-", with no spaces or flags.',
    }
  }
  if ((provider === 'agy' || provider === undefined) && id.toLowerCase() === 'gemini-helium-low') {
    return {
      ok: false,
      error: 'Helium minimum effort is Medium. Use "gemini-helium" with Medium, High, or XHigh.',
    }
  }
  return { ok: true, id }
}

export function humanizeModelId(id: string): string {
  const known = KNOWN_LABELS[id.toLowerCase()]
  if (known) return known
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^(gpt|cli|ai|pro|mini|exp|v\d+)$/i.test(part)) return part.toUpperCase()
      if (/^\d/.test(part)) return part
      return part[0]!.toUpperCase() + part.slice(1)
    })
    .join(' ')
}

export function providerDefaultEfforts(provider: Provider, modelId: string): string[] {
  if (provider === 'codex') return [...CODEX_EFFORTS]
  if (provider === 'claude') return [...CLAUDE_EFFORTS]
  if (hasAgyEffortSuffix(modelId)) return []
  if (isHeliumModelId(modelId)) return [...HELIUM_MIN_EFFORTS]
  return [...AGY_EFFORTS]
}

export function buildCustomModelOption(provider: Provider, modelId: string): ManagerModel {
  const trimmed = modelId.trim()
  const agyHasSuffix = provider === 'agy' && hasAgyEffortSuffix(trimmed)
  const efforts = providerDefaultEfforts(provider, trimmed)
  const supportsDefaultEffort =
    provider !== 'agy' || agyHasSuffix || !isHeliumModelId(trimmed)
  const note = agyHasSuffix
    ? 'Custom model ID with built-in effort suffix — availability is unconfirmed until run.'
    : isHeliumModelId(trimmed)
      ? 'Custom Helium model ID — minimum effort is Medium. Availability is unconfirmed.'
      : 'Custom model ID — availability and effort support are unconfirmed until run.'
  return {
    id: trimmed,
    label: KNOWN_LABELS[trimmed.toLowerCase()] || trimmed,
    efforts,
    source: 'custom',
    effortsConfirmed: false,
    supportsDefaultEffort,
    available: false,
    note,
  }
}

export function mergeProviderModels(
  discovered: readonly ManagerModel[],
  fallback: readonly ManagerModel[],
  customIds?: readonly string[],
): ManagerModel[] {
  const seen = new Set<string>()
  const out: ManagerModel[] = []
  for (const m of discovered) {
    const key = m.id.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      ...m,
      efforts: [...m.efforts],
      source: m.source ?? 'discovered',
      effortsConfirmed: m.effortsConfirmed ?? true,
      available: m.available ?? true,
    })
  }
  for (const m of fallback) {
    const key = m.id.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      ...m,
      efforts: [...m.efforts],
      source: m.source ?? 'fallback',
      effortsConfirmed: m.effortsConfirmed ?? false,
      available: m.available ?? false,
    })
  }
  if (customIds) {
    for (const raw of customIds) {
      const check = validateCustomModelId(raw)
      if (!check.ok) continue
      const key = check.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const providerGuess: Provider = key.startsWith('claude')
        ? 'claude'
        : key.startsWith('gemini')
          ? 'agy'
          : 'codex'
      out.push(buildCustomModelOption(providerGuess, check.id))
    }
  }
  return out
}

export function mergeModelsForProvider(
  provider: Provider,
  discovered: readonly ManagerModel[],
  fallback: readonly ManagerModel[],
  customIds?: readonly string[],
): ManagerModel[] {
  const merged = mergeProviderModels(discovered, fallback)
  const seen = new Set(merged.map((m) => m.id.toLowerCase()))
  if (customIds) {
    for (const raw of customIds) {
      const check = validateCustomModelId(raw, provider)
      if (!check.ok) continue
      const key = check.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(buildCustomModelOption(provider, check.id))
    }
  }
  return merged
}

export function offlineManagers(
  avail: Partial<Record<Provider, boolean>>,
  customModels?: Partial<Record<Provider, string[]>>,
): Manager[] {
  return ALL_PROVIDERS.map((provider) => {
    const isAvailable = Boolean(avail[provider])
    const baseNote = isAvailable
      ? provider === 'agy'
        ? AGY_ACCESS_NOTE
        : undefined
      : PROVIDER_FALLBACK_NOTE[provider]
    return {
      provider,
      label: PROVIDER_MANAGER_LABELS[provider],
      available: isAvailable,
      access: [...PROVIDER_ACCESS[provider]],
      models: mergeModelsForProvider(provider, [], OFFLINE_MODELS[provider], customModels?.[provider]),
      note: baseNote,
      discovery: {
        status: isAvailable ? 'fallback' : 'unavailable',
        method: 'offline-fallback',
        message: isAvailable
          ? provider === 'agy'
            ? 'Showing offline fallback options. Run `agy models` or click Refresh to confirm availability.'
            : `${PROVIDER_LABELS[provider]} CLI does not expose a guaranteed read-only local model list. Showing offline fallback options plus custom model ID.`
          : PROVIDER_FALLBACK_NOTE[provider],
      },
    }
  })
}

export function withCustomModels(
  managers: readonly Manager[],
  customModels?: Partial<Record<Provider, string[]>>,
): Manager[] {
  const byProvider = new Map(managers.map((m) => [m.provider, m]))
  return ALL_PROVIDERS.map((provider) => {
    const existing = byProvider.get(provider)
    const customList = customModels?.[provider] || []
    if (!existing) {
      return {
        provider,
        label: PROVIDER_MANAGER_LABELS[provider],
        available: false,
        access: [...PROVIDER_ACCESS[provider]],
        models: mergeModelsForProvider(provider, [], OFFLINE_MODELS[provider], customList),
        note: PROVIDER_FALLBACK_NOTE[provider],
        discovery: {
          status: 'unavailable',
          method: 'offline-fallback',
          message: PROVIDER_FALLBACK_NOTE[provider],
        },
      }
    }
    const seen = new Set(existing.models.map((m) => m.id.toLowerCase()))
    const extras: ManagerModel[] = []
    for (const raw of customList) {
      const check = validateCustomModelId(raw, provider)
      if (!check.ok) continue
      const key = check.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      extras.push(buildCustomModelOption(provider, check.id))
    }
    if (!extras.length) return existing
    return {
      ...existing,
      models: [...existing.models, ...extras],
    }
  })
}

export function modelEffortKey(provider: Provider, modelId: string): string {
  return `${provider}:${modelId.trim()}`
}

export function rememberEffortForModel(
  memory: ModelEffortMemory | undefined,
  provider: Provider,
  modelId: string,
  effort: string,
): ModelEffortMemory {
  const id = modelId.trim()
  if (!id) return memory ? { ...memory } : {}
  const key = modelEffortKey(provider, id)
  const norm = normalizeEffortToken(effort)
  const next: ModelEffortMemory = { ...(memory || {}) }
  delete next[key]
  next[key] = norm
  const keys = Object.keys(next)
  if (keys.length > MAX_EFFORT_MEMORY_ENTRIES) {
    for (const oldKey of keys.slice(0, keys.length - MAX_EFFORT_MEMORY_ENTRIES)) {
      delete next[oldKey]
    }
  }
  return next
}

export function effortOptionsForModel(model?: ManagerModel): Array<{ value: string; label: string }> {
  if (!model) return [{ value: '', label: 'Default (provider)' }]
  const opts: Array<{ value: string; label: string }> = []
  if (model.supportsDefaultEffort) {
    opts.push({ value: '', label: 'Default (provider)' })
  }
  for (const ef of model.efforts) {
    if (isBelowMinHeliumEffort(model.id, ef)) continue
    opts.push({ value: ef, label: effortLabel(ef) })
  }
  if (opts.length === 0) {
    opts.push({ value: '', label: 'Default (provider)' })
  }
  return opts
}

export function isEffortSupportedByModel(model: ManagerModel | undefined, effort: string): boolean {
  const norm = normalizeEffortToken(effort)
  if (!model) return false
  if (isBelowMinHeliumEffort(model.id, norm)) return false
  if (norm === '') {
    return Boolean(model.supportsDefaultEffort || model.efforts.length === 0)
  }
  return model.efforts.includes(norm)
}

export function recallEffortForModel(
  memory: ModelEffortMemory | undefined,
  provider: Provider,
  modelId: string,
  modelObj: ManagerModel | undefined,
  fallbackEffort?: string,
): string {
  const key = modelEffortKey(provider, modelId)
  if (memory && Object.prototype.hasOwnProperty.call(memory, key)) {
    const saved = normalizeEffortToken(memory[key])
    if (modelObj && isEffortSupportedByModel(modelObj, saved)) {
      return saved
    }
  }
  if (fallbackEffort !== undefined) {
    const normFallback = normalizeEffortToken(fallbackEffort)
    if (modelObj && isEffortSupportedByModel(modelObj, normFallback)) {
      return normFallback
    }
  }
  if (!modelObj) return ''
  if (modelObj.defaultEffort && isEffortSupportedByModel(modelObj, modelObj.defaultEffort)) {
    return modelObj.defaultEffort
  }
  if (modelObj.source === 'custom' && modelObj.supportsDefaultEffort) return ''
  if (modelObj.efforts.includes('medium')) return 'medium'
  if (modelObj.efforts.length > 0) return modelObj.efforts[0]!
  return modelObj.supportsDefaultEffort ? '' : ''
}

export function buildAgyModelArg(modelId: string, effort: string): string {
  const id = modelId.trim()
  const norm = normalizeEffortToken(effort)
  if (!norm || hasAgyEffortSuffix(id)) return id
  return `${id}-${norm}`
}

export function resolveWorkerModelKind(provider: Provider, modelId: string): Model {
  const lower = modelId.trim().toLowerCase()
  if (provider === 'codex') return 'codex'
  if (provider === 'claude') return isOpusModelId(lower) ? 'opus' : 'claude'
  return isHeliumModelId(lower) ? 'helium' : 'google'
}

export function runProvider(r: Pick<Run, 'model' | 'provider'>): Provider {
  if (r.provider && isProvider(r.provider)) return r.provider
  if (r.model === 'opus' || r.model === 'claude') return 'claude'
  if (r.model === 'codex') return 'codex'
  return 'agy'
}

export function runModelId(r: Pick<Run, 'model' | 'modelId'>): string {
  if (typeof r.modelId === 'string' && r.modelId.trim()) return r.modelId.trim()
  if (r.model === 'opus') return 'claude-opus-5-5'
  if (r.model === 'helium') return 'gemini-helium'
  return r.model
}

export function isHeliumEngineRun(r: Pick<Run, 'model' | 'modelId' | 'provider'>): boolean {
  if (r.model !== 'helium') return false
  if (r.provider && r.provider !== 'agy') return false
  if (r.modelId && r.modelId.trim().toLowerCase() !== 'gemini-helium') return false
  return true
}

export function toRunEffort(effort: string): Effort {
  const norm = normalizeEffortToken(effort)
  if (norm === '') return 'default'
  if (isEffortValue(norm)) return norm
  return 'default'
}

export function formatRunEffort(r: Pick<Run, 'effort' | 'requestedEffort'>): string {
  const raw = r.requestedEffort !== undefined ? r.requestedEffort : r.effort
  return effortLabel(raw)
}

export function formatModelLabel(
  managers: readonly Manager[] | undefined,
  provider: Provider,
  id: string,
): string {
  if (managers) {
    const own = managers.find((m) => m.provider === provider)?.models.find((x) => x.id === id)
    if (own) return own.label
    for (const m of managers) {
      const hit = m.models.find((x) => x.id === id)
      if (hit) return hit.label
    }
  }
  return KNOWN_LABELS[id.toLowerCase()] || id
}

export type ValidationResult =
  | { ok: true; manager: Manager; modelObj: ManagerModel; effort: string; isCustom: boolean }
  | { ok: false; error: string }

export function validateModelEffortSelection(input: {
  provider: unknown
  model: unknown
  effort: unknown
  access?: unknown
  customModel?: boolean
  managers: readonly Manager[]
  savedCustomModels?: Partial<Record<Provider, string[]>>
  requireAvailable?: boolean
}): ValidationResult {
  if (!isProvider(input.provider)) {
    return { ok: false, error: 'Choose a valid provider (codex, claude, or agy).' }
  }
  const provider = input.provider
  const requireAvailable = input.requireAvailable !== false
  const manager = input.managers.find((m) => m.provider === provider)
  if (!manager) {
    return { ok: false, error: `Provider (${provider}) is unavailable.` }
  }
  if (requireAvailable && !manager.available) {
    return {
      ok: false,
      error: `${manager.label} is unavailable.${manager.note ? ` ${manager.note}` : ''}`,
    }
  }
  if (input.access !== undefined) {
    if (
      (input.access !== 'read' && input.access !== 'edit' && input.access !== 'auto') ||
      !manager.access.includes(input.access)
    ) {
      return {
        ok: false,
        error: `Access level "${String(input.access)}" is not supported for ${PROVIDER_LABELS[provider]}.`,
      }
    }
  }
  const idCheck = validateCustomModelId(input.model, provider)
  if (!idCheck.ok) return idCheck
  const modelId = idCheck.id
  if (provider !== 'claude' && isOpusModelId(modelId)) {
    return {
      ok: false,
      error: `Model/provider mismatch: Claude Opus model "${modelId}" must use the claude provider.`,
    }
  }

  const effortNorm =
    input.effort === undefined || input.effort === null
      ? ''
      : typeof input.effort === 'string'
        ? normalizeEffortToken(input.effort)
        : '__invalid__'
  if (effortNorm === '__invalid__') {
    return { ok: false, error: 'Effort must be text or empty for provider default.' }
  }
  if (effortNorm !== '' && !SAFE_EFFORT_RE.test(effortNorm)) {
    return { ok: false, error: `Unsupported effort "${effortNorm}".` }
  }
  if (isBelowMinHeliumEffort(modelId, effortNorm)) {
    return {
      ok: false,
      error: 'Helium minimum effort is Medium. Low effort is not allowed.',
    }
  }

  const catalogModel = manager.models.find((m) => m.id === modelId)
  const savedList = input.savedCustomModels?.[provider] || []
  const isSavedCustom = savedList.some((x) => x.trim() === modelId)

  if (catalogModel) {
    if (catalogModel.source === 'custom') {
      if (!isEffortSupportedByModel(catalogModel, effortNorm)) {
        return {
          ok: false,
          error: effortNorm
            ? `Effort "${effortLabel(effortNorm)}" is not supported for ${modelId}.`
            : `${modelId} requires an explicit effort.`,
        }
      }
      return { ok: true, manager, modelObj: catalogModel, effort: effortNorm, isCustom: true }
    }
    if (!isEffortSupportedByModel(catalogModel, effortNorm)) {
      const allowed = [
        ...(catalogModel.supportsDefaultEffort ? ['Default'] : []),
        ...catalogModel.efforts.map(effortLabel),
      ].join(', ')
      return {
        ok: false,
        error: `Effort "${effortLabel(effortNorm)}" is not supported for ${catalogModel.label}. Supported: ${allowed || 'Default'}.`,
      }
    }
    return { ok: true, manager, modelObj: catalogModel, effort: effortNorm, isCustom: false }
  }

  if (input.customModel !== true && !isSavedCustom) {
    return {
      ok: false,
      error: `Model "${modelId}" is not in the ${PROVIDER_LABELS[provider]} catalog. Choose a listed model or use Custom model ID.`,
    }
  }

  const customObj = buildCustomModelOption(provider, modelId)
  if (!isEffortSupportedByModel(customObj, effortNorm)) {
    return {
      ok: false,
      error:
        provider === 'agy' && hasAgyEffortSuffix(modelId)
          ? `Model "${modelId}" already specifies its effort suffix; choose Default effort.`
          : effortNorm
            ? `Effort "${effortLabel(effortNorm)}" is not supported for custom ${PROVIDER_LABELS[provider]} model "${modelId}".`
            : `Custom ${PROVIDER_LABELS[provider]} model "${modelId}" requires an explicit effort.`,
    }
  }
  return { ok: true, manager, modelObj: customObj, effort: effortNorm, isCustom: true }
}

export function stripAnsi(raw: string): string {
  return raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
}

export function parseAgyModelsOutput(stdout: string): ManagerModel[] {
  if (typeof stdout !== 'string' || !stdout.trim()) return []
  const cleaned = stripAnsi(stdout)
  const grouped = new Map<string, { label?: string; efforts: Set<string>; plain: boolean }>()
  const order: string[] = []
  let lineCount = 0

  for (const rawLine of cleaned.split(/\r?\n/)) {
    if (lineCount >= 2000) break
    lineCount++
    const line = rawLine.trim()
    if (!line || /^[-=*_`]{3,}$/.test(line)) continue
    const stripped = line.replace(/^[-*•]\s+/, '').trim()
    if (!stripped) continue
    const cols = stripped.split(/\t+|\s{2,}/).map((c) => c.trim()).filter(Boolean)
    const firstPart = cols[0] || ''
    const firstToken = firstPart.split(/\s+/)[0] || ''
    if (!firstToken) continue
    const idCheck = validateCustomModelId(firstToken)
    if (!idCheck.ok) continue
    const id = idCheck.id
    if (AGY_HEADER_WORDS.has(id.toLowerCase())) continue
    // Require real model-like token shape so plain English sentences are skipped.
    if (!/[-_.\d]/.test(id)) continue

    const rawLabel =
      cols.length > 1
        ? cols[1]!.replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/i, '').trim()
        : undefined
    const suffixMatch = AGY_EFFORT_SUFFIX_RE.exec(id)
    if (suffixMatch) {
      const effort = suffixMatch[1]!.toLowerCase()
      const base = id.slice(0, -suffixMatch[0].length)
      if (!base || base.length < 2) continue
      if (isHeliumModelId(base) && effort === 'low') continue
      let entry = grouped.get(base)
      if (!entry) {
        entry = { label: rawLabel, efforts: new Set(), plain: false }
        grouped.set(base, entry)
        order.push(base)
      } else if (!entry.label && rawLabel) {
        entry.label = rawLabel
      }
      entry.efforts.add(effort)
    } else {
      let entry = grouped.get(id)
      if (!entry) {
        entry = { label: rawLabel, efforts: new Set(), plain: true }
        grouped.set(id, entry)
        order.push(id)
      } else if (!entry.label && rawLabel) {
        entry.label = rawLabel
      }
    }
    if (order.length >= 120) break
  }

  const out: ManagerModel[] = []
  for (const id of order) {
    const entry = grouped.get(id)!
    const efforts = KNOWN_EFFORT_ORDER.filter((ef) => entry.efforts.has(ef))
    const label = KNOWN_LABELS[id.toLowerCase()] || entry.label || humanizeModelId(id)
    const hasConfirmedEfforts = efforts.length > 0
    out.push({
      id,
      label,
      efforts,
      source: 'discovered',
      effortsConfirmed: hasConfirmedEfforts,
      supportsDefaultEffort: !hasConfirmedEfforts,
      available: true,
    })
  }
  return out
}

export function parseCodexModelsCache(
  raw: string,
): { ok: true; models: ManagerModel[] } | { ok: false; reason: 'empty' | 'too-large' | 'invalid-json' | 'invalid-schema' } {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'empty' }
  if (raw.length > MAX_CODEX_CACHE_BYTES) return { ok: false, reason: 'too-large' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid-schema' }
  }
  const modelsRaw = (parsed as Record<string, unknown>).models
  if (!Array.isArray(modelsRaw)) {
    return { ok: false, reason: 'invalid-schema' }
  }

  const out: ManagerModel[] = []
  const seen = new Set<string>()
  const entryLimit = Math.min(modelsRaw.length, MAX_CODEX_CACHE_ENTRIES)

  for (let i = 0; i < entryLimit && out.length < MAX_CODEX_CACHE_MODELS; i++) {
    const item = modelsRaw[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>

    if (typeof entry.slug !== 'string') continue
    const idCheck = validateCustomModelId(entry.slug, 'codex')
    if (!idCheck.ok) continue
    const id = idCheck.id
    const key = id.toLowerCase()
    if (seen.has(key)) continue

    // Validate visible/selectable status strictly; exclude hidden or API-unsupported entries.
    if (
      entry.hidden === true ||
      entry.visible === false ||
      entry.selectable === false ||
      entry.enabled === false
    ) {
      continue
    }
    if (entry.supported_in_api !== undefined && entry.supported_in_api !== true) continue
    if (typeof entry.visibility !== 'string' || entry.visibility.trim().toLowerCase() !== 'list') {
      continue
    }

    const rawLevels = entry.supported_reasoning_levels
    const hasLevelsField = rawLevels !== undefined
    if (hasLevelsField && !Array.isArray(rawLevels)) continue

    const effortSet = new Set<string>()
    if (Array.isArray(rawLevels)) {
      const levelLimit = Math.min(rawLevels.length, MAX_CODEX_EFFORT_ENTRIES)
      for (let j = 0; j < levelLimit; j++) {
        const lvl = rawLevels[j]
        let rawEffort: string | undefined
        if (typeof lvl === 'string') {
          rawEffort = lvl
        } else if (lvl && typeof lvl === 'object' && !Array.isArray(lvl)) {
          const objEffort = (lvl as Record<string, unknown>).effort
          if (typeof objEffort === 'string') rawEffort = objEffort
        }
        if (rawEffort === undefined) continue
        const ef = rawEffort.trim().toLowerCase()
        if (!SAFE_EFFORT_RE.test(ef)) continue
        effortSet.add(ef)
      }
    }

    let defaultEffort: string | undefined
    const rawDefault = entry.default_reasoning_level
    if (typeof rawDefault === 'string') {
      const def = rawDefault.trim().toLowerCase()
      if (SAFE_EFFORT_RE.test(def)) {
        if (hasLevelsField) {
          if (effortSet.has(def)) defaultEffort = def
        } else {
          defaultEffort = def
        }
      }
    }

    const efforts = hasLevelsField
      ? KNOWN_EFFORT_ORDER.filter((ef) => effortSet.has(ef))
      : defaultEffort
        ? [defaultEffort]
        : []
    const effortsConfirmed = hasLevelsField && efforts.length > 0

    // Never expose raw metadata (display_name, description, base_instructions, etag, etc.).
    const label = KNOWN_LABELS[key] || humanizeModelId(id)
    const note = effortsConfirmed
      ? `Loaded from local Codex models_cache.json.${defaultEffort ? ` Default effort: ${effortLabel(defaultEffort)}.` : ''}`
      : 'Loaded from local Codex models_cache.json (effort options unconfirmed).'

    seen.add(key)
    out.push({
      id,
      label,
      efforts,
      ...(defaultEffort ? { defaultEffort } : {}),
      source: 'discovered',
      effortsConfirmed,
      supportsDefaultEffort: true,
      available: true,
      note,
    })
  }

  return { ok: true, models: out }
}

export function parseCustomModelsMap(raw: unknown): Partial<Record<Provider, string[]>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Partial<Record<Provider, string[]>> = {}
  const obj = raw as Record<string, unknown>
  for (const provider of ALL_PROVIDERS) {
    const list = obj[provider]
    if (!Array.isArray(list)) continue
    const seen = new Set<string>()
    const cleanList: string[] = []
    for (const item of list) {
      if (cleanList.length >= MAX_CUSTOM_MODELS_PER_PROVIDER) break
      const check = validateCustomModelId(item, provider)
      if (!check.ok) continue
      const key = check.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      cleanList.push(check.id)
    }
    if (cleanList.length > 0) out[provider] = cleanList
  }
  return out
}

export function addCustomModelToMap(
  current: Partial<Record<Provider, string[]>> | undefined,
  provider: Provider,
  modelId: string,
): Partial<Record<Provider, string[]>> {
  const check = validateCustomModelId(modelId, provider)
  if (!check.ok) return current ? { ...current } : {}
  const next: Partial<Record<Provider, string[]>> = { ...(current || {}) }
  const prev = next[provider] || []
  if (prev.some((x) => x.toLowerCase() === check.id.toLowerCase())) {
    return next
  }
  next[provider] = [...prev, check.id].slice(-MAX_CUSTOM_MODELS_PER_PROVIDER)
  return next
}

export function parseModelEffortMemory(raw: unknown): ModelEffortMemory {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: ModelEffortMemory = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_EFFORT_MEMORY_ENTRIES) break
    const colon = k.indexOf(':')
    if (colon <= 0) continue
    const provider = k.slice(0, colon)
    const modelId = k.slice(colon + 1)
    if (!isProvider(provider)) continue
    const idCheck = validateCustomModelId(modelId, provider)
    if (!idCheck.ok) continue
    if (typeof v !== 'string') continue
    const norm = normalizeEffortToken(v)
    if (norm !== '' && !SAFE_EFFORT_RE.test(norm)) continue
    if (isBelowMinHeliumEffort(idCheck.id, norm)) continue
    out[`${provider}:${idCheck.id}`] = norm
    count++
  }
  return out
}

export function parseRoleDefault(
  raw: unknown,
  label = 'Role default',
): RoleDefault {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error(`${label} must specify provider, model, and effort.`)
  }
  const obj = raw as Record<string, unknown>
  if (!isProvider(obj.provider)) {
    throw Error(`${label} provider must be codex, claude, or agy.`)
  }
  const idCheck = validateCustomModelId(obj.model, obj.provider)
  if (!idCheck.ok) {
    throw Error(`${label} model is invalid: ${idCheck.error}`)
  }
  if (obj.provider !== 'claude' && isOpusModelId(idCheck.id)) {
    throw Error(`${label}: Model/provider mismatch — Opus models must use the claude provider.`)
  }
  const effort =
    obj.effort === undefined || obj.effort === null ? '' : normalizeEffortToken(obj.effort)
  if (typeof obj.effort !== 'string' && obj.effort !== undefined && obj.effort !== null) {
    throw Error(`${label} effort must be text.`)
  }
  if (effort !== '' && !SAFE_EFFORT_RE.test(effort)) {
    throw Error(`${label} effort "${effort}" is unsupported.`)
  }
  if (isBelowMinHeliumEffort(idCheck.id, effort)) {
    throw Error(`${label}: Helium minimum effort is Medium.`)
  }
  return { provider: obj.provider, model: idCheck.id, effort }
}

export function parseTeamRoleDefaults(raw: unknown): TeamRoleDefaults {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error('Team defaults must include ceo and pm roles.')
  }
  const obj = raw as Record<string, unknown>
  return {
    ceo: parseRoleDefault(obj.ceo, 'Team CEO default'),
    pm: parseRoleDefault(obj.pm, 'Team PM default'),
  }
}

export function safeParseRoleDefault(raw: unknown): RoleDefault | undefined {
  try {
    return parseRoleDefault(raw)
  } catch {
    return undefined
  }
}

export function safeParseTeamRoleDefaults(raw: unknown): TeamRoleDefaults | undefined {
  try {
    return parseTeamRoleDefaults(raw)
  } catch {
    return undefined
  }
}

// Safe client-side persistence across reloads (no-op in SSR or restricted storage).
const PREFS_KEY = 'orkestra.modelPrefs.v1'
const SESSION_OVERRIDES_KEY = 'orkestra.chatModelOverrides.v1'

export type ClientModelPrefs = {
  workerDefault?: RoleDefault
  workerEffortByModel?: ModelEffortMemory
  managerDefault?: RoleDefault
  managerEffortByModel?: ModelEffortMemory
  teamDefault?: TeamRoleDefaults
  customModels?: Partial<Record<Provider, string[]>>
}

export type SessionModelOverride = {
  model: string
  effort: string
  customModel?: boolean
}

export function parseClientModelPrefs(raw: unknown): ClientModelPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const obj = raw as Record<string, unknown>
  const workerDefault = safeParseRoleDefault(obj.workerDefault)
  const managerDefault = safeParseRoleDefault(obj.managerDefault)
  const teamDefault = safeParseTeamRoleDefaults(obj.teamDefault)
  const workerEffortByModel = parseModelEffortMemory(obj.workerEffortByModel)
  const managerEffortByModel = parseModelEffortMemory(obj.managerEffortByModel)
  const customModels = parseCustomModelsMap(obj.customModels)
  return {
    ...(workerDefault ? { workerDefault } : {}),
    ...(Object.keys(workerEffortByModel).length ? { workerEffortByModel } : {}),
    ...(managerDefault ? { managerDefault } : {}),
    ...(Object.keys(managerEffortByModel).length ? { managerEffortByModel } : {}),
    ...(teamDefault ? { teamDefault } : {}),
    ...(Object.keys(customModels).length ? { customModels } : {}),
  }
}

export function loadClientModelPrefs(): ClientModelPrefs {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return {}
    return parseClientModelPrefs(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function saveClientModelPrefs(patch: Partial<ClientModelPrefs>): void {
  try {
    if (typeof localStorage === 'undefined') return
    const current = loadClientModelPrefs()
    const merged: ClientModelPrefs = {
      ...current,
      ...patch,
      workerEffortByModel: patch.workerEffortByModel
        ? { ...(current.workerEffortByModel || {}), ...patch.workerEffortByModel }
        : current.workerEffortByModel,
      managerEffortByModel: patch.managerEffortByModel
        ? { ...(current.managerEffortByModel || {}), ...patch.managerEffortByModel }
        : current.managerEffortByModel,
      customModels: patch.customModels
        ? parseCustomModelsMap({
            codex: [...(current.customModels?.codex || []), ...(patch.customModels.codex || [])],
            claude: [...(current.customModels?.claude || []), ...(patch.customModels.claude || [])],
            agy: [...(current.customModels?.agy || []), ...(patch.customModels.agy || [])],
          })
        : current.customModels,
    }
    localStorage.setItem(PREFS_KEY, JSON.stringify(parseClientModelPrefs(merged)))
  } catch {}
}

export function parseSessionModelOverrides(raw: unknown): Record<string, SessionModelOverride> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, SessionModelOverride> = {}
  let count = 0
  for (const [sid, val] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 200) break
    if (!sid || sid.length > 128 || !val || typeof val !== 'object' || Array.isArray(val)) continue
    const o = val as Record<string, unknown>
    const idCheck = validateCustomModelId(o.model)
    if (!idCheck.ok) continue
    const effort = o.effort === undefined ? '' : normalizeEffortToken(o.effort)
    if (effort !== '' && !SAFE_EFFORT_RE.test(effort)) continue
    if (isBelowMinHeliumEffort(idCheck.id, effort)) continue
    out[sid] = {
      model: idCheck.id,
      effort,
      ...(o.customModel === true ? { customModel: true } : {}),
    }
    count++
  }
  return out
}

export function loadSessionModelOverrides(): Record<string, SessionModelOverride> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(SESSION_OVERRIDES_KEY)
    if (!raw) return {}
    return parseSessionModelOverrides(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function saveSessionModelOverrides(map: Record<string, SessionModelOverride>): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(SESSION_OVERRIDES_KEY, JSON.stringify(parseSessionModelOverrides(map)))
  } catch {}
}

// Per-chat Team worker selection validation, routing, and formatting helpers.
const WORKER_CHOICE_ALLOWED_KEYS = new Set(['provider', 'model', 'effort', 'customModel'])

export type WorkerRouteKind =
  | 'helium-engine'
  | 'opus-launcher'
  | 'claude-direct'
  | 'codex-direct'
  | 'agy-direct'

export function workerRouteKind(
  worker: Pick<WorkerChoice, 'provider' | 'model' | 'effort'>,
): WorkerRouteKind {
  const kind = resolveWorkerModelKind(worker.provider, worker.model)
  if (isHeliumEngineRun({ model: kind, provider: worker.provider, modelId: worker.model })) {
    return 'helium-engine'
  }
  if (isLegacyOpusLauncher(worker.provider, worker.model, worker.effort)) {
    return 'opus-launcher'
  }
  if (worker.provider === 'claude') return 'claude-direct'
  if (worker.provider === 'codex') return 'codex-direct'
  return 'agy-direct'
}

export function workerRequiresAuthorization(
  worker: Pick<WorkerChoice, 'provider' | 'model'>,
): boolean {
  return worker.provider === 'claude' || isOpusModelId(worker.model)
}

export function workerRouteNote(
  worker: Pick<WorkerChoice, 'provider' | 'model' | 'effort'>,
): string {
  const route = workerRouteKind(worker)
  if (route === 'helium-engine') {
    return 'Runs via the Orkestra engine (minimum effort: Medium).'
  }
  if (route === 'opus-launcher') {
    return 'Uses the legacy opus-worker subscription helper (never engine). Requires separate per-task authorization.'
  }
  if (route === 'claude-direct') {
    return 'Runs directly via Claude Code CLI (never engine). Requires subscription sign-in and separate per-task authorization.'
  }
  if (route === 'codex-direct') {
    return 'Runs directly via Codex CLI with workspace sandbox (never engine).'
  }
  return 'Runs directly via Google Antigravity CLI (never engine).'
}

export function defaultWorkerChoice(
  config?: { effort?: string; workerDefault?: RoleDefault },
  _managers?: readonly Manager[],
): WorkerChoice {
  const def = config?.workerDefault
  if (def) {
    const parsed = safeParseRoleDefault(def)
    if (parsed) {
      return {
        provider: parsed.provider,
        model: parsed.model,
        effort: parsed.effort,
      }
    }
  }
  const rawEf = normalizeEffortToken(config?.effort)
  const safeEf = rawEf === 'high' || rawEf === 'xhigh' ? rawEf : 'medium'
  return {
    provider: 'agy',
    model: 'gemini-helium',
    effort: safeEf,
  }
}

export function parseWorkerChoice(
  raw: unknown,
  options?: {
    managers?: readonly Manager[]
    savedCustomModels?: Partial<Record<Provider, string[]>>
    requireAvailable?: boolean
  },
):
  | { ok: true; worker: WorkerChoice; manager: Manager; modelObj: ManagerModel; isCustom: boolean }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
    return { ok: false, error: 'Team worker must be an object with provider, model, and effort.' }
  }
  const obj = raw as Record<string, unknown>
  const keys = Object.getOwnPropertyNames(obj)
  for (const k of keys) {
    if (!WORKER_CHOICE_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Unexpected Team worker field "${k}".` }
    }
  }
  if (obj.customModel !== undefined && typeof obj.customModel !== 'boolean') {
    return { ok: false, error: 'Team worker customModel flag must be a boolean.' }
  }
  const catalog = options?.managers ?? offlineManagers({}, options?.savedCustomModels)
  const validation = validateModelEffortSelection({
    provider: obj.provider,
    model: obj.model,
    effort: obj.effort,
    customModel: obj.customModel === true,
    managers: catalog,
    savedCustomModels: options?.savedCustomModels,
    requireAvailable: options?.requireAvailable ?? false,
  })
  if (!validation.ok) return validation
  const provider = obj.provider as Provider
  if (isHeliumModelId(validation.modelObj.id)) {
    const suffix = agyEffortSuffix(validation.modelObj.id)
    const effective = suffix || normalizeEffortToken(validation.effort)
    if (effective !== 'medium' && effective !== 'high' && effective !== 'xhigh') {
      return {
        ok: false,
        error: 'Helium workers require explicit Medium, High, or XHigh effort.',
      }
    }
  }
  if (
    isOpusModelId(validation.modelObj.id) &&
    !isLegacyOpusLauncher(provider, validation.modelObj.id, validation.effort)
  ) {
    return {
      ok: false,
      error: 'Only Opus 5.5 at Medium effort via the Claude Code subscription helper is supported for Team workers (never agy or direct).',
    }
  }
  const worker: WorkerChoice = {
    provider,
    model: validation.modelObj.id,
    effort: validation.effort,
    ...(validation.isCustom ? { customModel: true } : {}),
  }
  return {
    ok: true,
    worker,
    manager: validation.manager,
    modelObj: validation.modelObj,
    isCustom: validation.isCustom,
  }
}

export function workerChoiceEqual(
  a?: WorkerChoice | null,
  b?: WorkerChoice | null,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    normalizeEffortToken(a.effort) === normalizeEffortToken(b.effort) &&
    Boolean(a.customModel) === Boolean(b.customModel)
  )
}

export function shortWorkerModelLabel(
  managers: readonly Manager[] | undefined,
  worker: Pick<WorkerChoice, 'provider' | 'model'>,
): string {
  const lower = worker.model.trim().toLowerCase()
  if (lower === 'gemini-helium') return 'Helium'
  if (lower === 'gemini-4-neon') return 'Neon'
  if (lower === 'gemini-4-carbon') return 'Carbon'
  return formatModelLabel(managers, worker.provider, worker.model)
}

export function formatWorkerPillText(
  worker: WorkerChoice | null | undefined,
  managers?: readonly Manager[],
): string {
  if (!worker) return 'Team'
  return `Team · ${shortWorkerModelLabel(managers, worker)} · ${effortLabel(worker.effort)}`
}

export function formatWorkerSummary(
  worker: Pick<WorkerChoice, 'provider' | 'model' | 'effort'>,
  managers?: readonly Manager[],
): string {
  return `${shortWorkerModelLabel(managers, worker)} · ${effortLabel(worker.effort)}`
}
