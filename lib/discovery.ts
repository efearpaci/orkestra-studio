// Bounded, safe, read-only, cached provider-native model/effort discovery.
// Never performs live generations or reads credential files.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { agy, claude, codex, isUncPath } from './platform'
import { stripClaudeCredentialEnv, type EnvMap } from './team'
import {
  AGY_ACCESS_NOTE,
  KNOWN_EFFORT_ORDER,
  MAX_CODEX_CACHE_BYTES,
  OFFLINE_MODELS,
  PROVIDER_ACCESS,
  PROVIDER_FALLBACK_NOTE,
  PROVIDER_MANAGER_LABELS,
  SAFE_EFFORT_RE,
  buildCustomModelOption,
  humanizeModelId,
  isBelowMinHeliumEffort,
  mergeModelsForProvider,
  parseAgyModelsOutput,
  parseCodexModelsCache,
  validateCustomModelId,
} from './models'
import type { Astra, DiscoveryInfo, Manager, ManagerModel, Provider } from './types'

export const DEFAULT_DISCOVERY_TTL_MS = 300_000
export const DEFAULT_DISCOVERY_COOLDOWN_MS = 15_000
export const DEFAULT_DISCOVERY_TIMEOUT_MS = 6_000
export const DEFAULT_DISCOVERY_MAX_BUFFER = 64 * 1024
export const CODEX_CACHE_FILENAME = 'models_cache.json'
const OPEN_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

const STRIP_DISCOVERY_ENV_KEYS = new Set([
  'ORKESTRA_STUDIO_TOKEN',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITLAB_TOKEN',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'HF_TOKEN',
  'HUGGING_FACE_HUB_TOKEN',
  'AZURE_CLIENT_SECRET',
  'AZURE_OPENAI_API_KEY',
  'SLACK_BOT_TOKEN',
  'STRIPE_SECRET_KEY',
  'DATABASE_URL',
])

export function buildDiscoveryEnv(sourceEnv: EnvMap, provider: Provider): NodeJS.ProcessEnv {
  const base = provider === 'claude' ? stripClaudeCredentialEnv(sourceEnv) : sourceEnv
  const out: EnvMap = {}
  for (const [k, v] of Object.entries(base)) {
    const upper = k.toUpperCase()
    if (STRIP_DISCOVERY_ENV_KEYS.has(upper)) continue
    out[k] = v
  }
  out.NO_COLOR = '1'
  return out as NodeJS.ProcessEnv
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: {
    timeout: number
    maxBuffer: number
    env: NodeJS.ProcessEnv
    windowsHide: boolean
    encoding: 'utf8'
  },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown

export type CodexCacheReadResult =
  | { status: 'loaded'; models: ManagerModel[] }
  | { status: 'absent' }
  | { status: 'malformed'; reason: 'not-regular-file' | 'too-large' | 'unreadable' | 'empty' | 'invalid-json' | 'invalid-schema' }
  | { status: 'invalid-home' }

export type DiscoveryOptions = {
  execFileImpl?: ExecFileFn
  available?: Partial<Record<Provider, boolean>>
  binaries?: Partial<Record<Provider, string | undefined>>
  env?: EnvMap
  codexHome?: string
  codexCacheMaxBytes?: number
  readCodexCacheImpl?: () => Promise<CodexCacheReadResult>
  ttlMs?: number
  cooldownMs?: number
  timeoutMs?: number
  maxBuffer?: number
  testing?: boolean
  now?: () => number
}

export function resolveCodexCachePath(env: EnvMap, codexHomeOverride?: string): string | null {
  const raw = codexHomeOverride !== undefined ? codexHomeOverride : env.CODEX_HOME
  if (raw === undefined || (codexHomeOverride === undefined && raw.trim() === '')) {
    return join(homedir(), '.codex', CODEX_CACHE_FILENAME)
  }
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    /[\r\n]/.test(trimmed) ||
    isUncPath(trimmed) ||
    !isAbsolute(trimmed)
  ) {
    return null
  }
  return join(trimmed, CODEX_CACHE_FILENAME)
}

export async function readCodexModelsCache(
  env: EnvMap,
  options?: { codexHome?: string; maxBytes?: number },
): Promise<CodexCacheReadResult> {
  const cachePath = resolveCodexCachePath(env, options?.codexHome)
  if (!cachePath) return { status: 'invalid-home' }
  const maxBytes = Math.min(
    Math.max(1, options?.maxBytes ?? MAX_CODEX_CACHE_BYTES),
    MAX_CODEX_CACHE_BYTES,
  )

  const dirPath = dirname(cachePath)
  const dirStat = await lstat(dirPath).catch((err: NodeJS.ErrnoException) => {
    if (err?.code === 'ENOENT') return null
    return 'error' as const
  })
  if (dirStat === null) return { status: 'absent' }
  if (dirStat === 'error') return { status: 'malformed', reason: 'unreadable' }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { status: 'malformed', reason: 'not-regular-file' }
  }

  const fileStat = await lstat(cachePath).catch((err: NodeJS.ErrnoException) => {
    if (err?.code === 'ENOENT') return null
    return 'error' as const
  })
  if (fileStat === null) return { status: 'absent' }
  if (fileStat === 'error') return { status: 'malformed', reason: 'unreadable' }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    return { status: 'malformed', reason: 'not-regular-file' }
  }
  if (fileStat.size > maxBytes) {
    return { status: 'malformed', reason: 'too-large' }
  }

  const fh = await open(cachePath, OPEN_NOFOLLOW).catch((err: NodeJS.ErrnoException) => {
    if (err?.code === 'ENOENT') return null
    return 'error' as const
  })
  if (fh === null) return { status: 'absent' }
  if (fh === 'error') return { status: 'malformed', reason: 'unreadable' }
  try {
    const st = await fh.stat()
    if (!st.isFile()) return { status: 'malformed', reason: 'not-regular-file' }
    if (st.size > maxBytes) return { status: 'malformed', reason: 'too-large' }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let totalRead = 0
    while (totalRead <= maxBytes) {
      const { bytesRead } = await fh.read(buf, totalRead, maxBytes + 1 - totalRead, totalRead)
      if (bytesRead === 0) break
      totalRead += bytesRead
    }
    if (totalRead > maxBytes) return { status: 'malformed', reason: 'too-large' }
    const text = buf.subarray(0, totalRead).toString('utf8')
    const parsed = parseCodexModelsCache(text)
    if (!parsed.ok) return { status: 'malformed', reason: parsed.reason }
    return { status: 'loaded', models: parsed.models }
  } catch {
    return { status: 'malformed', reason: 'unreadable' }
  } finally {
    await fh.close().catch(() => undefined)
  }
}

function runBoundedExec(
  execImpl: ExecFileFn,
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  maxBuffer: number,
): Promise<{ ok: true; stdout: string } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (res: { ok: true; stdout: string } | { ok: false; reason: string }) => {
      if (!settled) {
        settled = true
        resolve(res)
      }
    }
    try {
      execImpl(
        file,
        args,
        {
          timeout: timeoutMs,
          maxBuffer,
          env,
          windowsHide: true,
          encoding: 'utf8',
        },
        (error, stdout) => {
          if (error) {
            const msg = error.message || 'Command failed'
            finish({
              ok: false,
              reason: /timeout|killed|ETIMEDOUT/i.test(msg)
                ? 'Model discovery timed out'
                : 'Model discovery command failed',
            })
            return
          }
          finish({ ok: true, stdout: typeof stdout === 'string' ? stdout : '' })
        },
      )
    } catch {
      finish({ ok: false, reason: 'Could not start model discovery command' })
    }
  })
}

function buildCodexObservedModel(astra?: Astra): ManagerModel | undefined {
  if (!astra || !astra.model || astra.model === 'unknown') return undefined
  const check = validateCustomModelId(astra.model, 'codex')
  if (!check.ok) return undefined
  const ef = typeof astra.effort === 'string' ? astra.effort.trim().toLowerCase() : ''
  const isValidEf = Boolean(ef && SAFE_EFFORT_RE.test(ef))
  const offlineMatch = OFFLINE_MODELS.codex.find(
    (m) => m.id.toLowerCase() === check.id.toLowerCase(),
  )
  const observedEfforts = offlineMatch
    ? isValidEf && !offlineMatch.efforts.includes(ef)
      ? KNOWN_EFFORT_ORDER.filter((x) => offlineMatch.efforts.includes(x) || x === ef)
      : [...offlineMatch.efforts]
    : isValidEf
      ? [ef]
      : ['low', 'medium', 'high', 'xhigh']
  return {
    id: check.id,
    label: offlineMatch?.label || humanizeModelId(check.id),
    efforts: observedEfforts,
    source: 'discovered',
    effortsConfirmed: false,
    supportsDefaultEffort: true,
    available: true,
    note: 'Seen in latest local Codex session; not a complete model catalog.',
  }
}

export function createModelDiscovery(options?: DiscoveryOptions) {
  const execImpl = options?.execFileImpl ?? (execFile as unknown as ExecFileFn)
  const ttlMs = options?.ttlMs ?? DEFAULT_DISCOVERY_TTL_MS
  const cooldownMs = options?.cooldownMs ?? DEFAULT_DISCOVERY_COOLDOWN_MS
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS
  const maxBuffer = options?.maxBuffer ?? DEFAULT_DISCOVERY_MAX_BUFFER
  const nowFn = options?.now ?? (() => Date.now())

  let cache: {
    at: number
    agyModels: ManagerModel[]
    agyInfo: DiscoveryInfo
  } | null = null
  let codexCache: {
    at: number
    result: CodexCacheReadResult
  } | null = null
  let inFlight: Promise<void> | null = null
  let codexInFlight: Promise<void> | null = null

  function resolveAvail(): Record<Provider, boolean> {
    if (options?.available) {
      return {
        codex: Boolean(options.available.codex),
        claude: Boolean(options.available.claude),
        agy: Boolean(options.available.agy),
      }
    }
    return {
      codex: Boolean(codex),
      claude: Boolean(claude),
      agy: Boolean(agy),
    }
  }

  function resolveBin(provider: Provider): string | undefined {
    if (options?.binaries && provider in options.binaries) return options.binaries[provider]
    return provider === 'codex' ? codex : provider === 'claude' ? claude : agy
  }

  async function refreshAgy(force: boolean): Promise<void> {
    const now = nowFn()
    if (options?.testing) {
      cache = {
        at: now,
        agyModels: [],
        agyInfo: {
          status: 'fallback',
          method: 'offline-fallback',
          checkedAt: now,
          message: 'Discovery disabled in test mode; showing offline fallback options.',
        },
      }
      return
    }
    const agyBin = resolveBin('agy')
    if (!agyBin) {
      cache = {
        at: now,
        agyModels: [],
        agyInfo: {
          status: 'unavailable',
          method: 'agy models',
          checkedAt: now,
          message: PROVIDER_FALLBACK_NOTE.agy,
        },
      }
      return
    }
    if (cache) {
      const age = now - cache.at
      if (!force && age < ttlMs) return
      if (force && age < cooldownMs) return
    }
    if (inFlight) return inFlight

    inFlight = (async () => {
      const env = buildDiscoveryEnv(options?.env ?? process.env, 'agy')
      const res = await runBoundedExec(execImpl, agyBin, ['models'], env, timeoutMs, maxBuffer)
      const checkedAt = nowFn()
      if (!res.ok) {
        cache = {
          at: checkedAt,
          agyModels: [],
          agyInfo: {
            status: 'fallback',
            method: 'agy models',
            checkedAt,
            message: `${res.reason}. Showing offline fallback options; verify with \`agy models\`.`,
          },
        }
        return
      }
      const parsed = parseAgyModelsOutput(res.stdout).filter(
        (m) => !isBelowMinHeliumEffort(m.id, ''),
      )
      if (parsed.length === 0) {
        cache = {
          at: checkedAt,
          agyModels: [],
          agyInfo: {
            status: 'fallback',
            method: 'agy models',
            checkedAt,
            message:
              'Could not parse models from `agy models`. Showing offline fallback options plus custom model ID.',
          },
        }
        return
      }
      cache = {
        at: checkedAt,
        agyModels: parsed,
        agyInfo: {
          status: 'confirmed',
          method: 'agy models',
          source: 'Antigravity CLI',
          checkedAt,
          message: `Confirmed ${parsed.length} model${parsed.length === 1 ? '' : 's'} via \`agy models\`.`,
        },
      }
    })().finally(() => {
      inFlight = null
    })

    return inFlight
  }

  async function refreshCodex(force: boolean): Promise<void> {
    const now = nowFn()
    if (options?.testing && !options?.codexHome && !options?.readCodexCacheImpl) {
      codexCache = { at: now, result: { status: 'absent' } }
      return
    }
    const avail = resolveAvail()
    if (!avail.codex && !options?.readCodexCacheImpl && !options?.codexHome) {
      codexCache = { at: now, result: { status: 'absent' } }
      return
    }
    if (codexCache) {
      const age = now - codexCache.at
      if (!force && age < ttlMs) return
      if (force && age < cooldownMs) return
    }
    if (codexInFlight) return codexInFlight

    codexInFlight = (async () => {
      const result = options?.readCodexCacheImpl
        ? await options.readCodexCacheImpl().catch(() => ({ status: 'malformed' as const, reason: 'unreadable' as const }))
        : await readCodexModelsCache(options?.env ?? process.env, {
            codexHome: options?.codexHome,
            maxBytes: options?.codexCacheMaxBytes,
          })
      codexCache = {
        at: nowFn(),
        result,
      }
    })().finally(() => {
      codexInFlight = null
    })

    return codexInFlight
  }

  async function refreshAll(force: boolean): Promise<void> {
    await Promise.all([refreshAgy(force), refreshCodex(force)])
  }

  function buildManagers(params?: {
    customModels?: Partial<Record<Provider, string[]>>
    astra?: Astra
  }): Manager[] {
    const avail = resolveAvail()
    const customModels = params?.customModels
    const checkedAt = cache?.at
    const codexCheckedAt = codexCache?.at ?? checkedAt

    // Codex: optional bounded read-only import of local models_cache.json, merged with latest
    // observed session model (if any), offline fallback, and custom IDs.
    const cacheResult = avail.codex ? codexCache?.result : undefined
    const cachedModels = cacheResult?.status === 'loaded' ? cacheResult.models : []
    const observedCodex = avail.codex ? buildCodexObservedModel(params?.astra) : undefined
    const codexDiscovered: ManagerModel[] = [...cachedModels]
    const observedOnly =
      observedCodex && !cachedModels.some((m) => m.id.toLowerCase() === observedCodex.id.toLowerCase())
        ? observedCodex
        : undefined
    if (observedOnly) codexDiscovered.push(observedOnly)

    let codexInfo: DiscoveryInfo
    if (!avail.codex) {
      codexInfo = {
        status: 'unavailable',
        method: 'offline-fallback',
        message: PROVIDER_FALLBACK_NOTE.codex,
      }
    } else if (cachedModels.length > 0) {
      codexInfo = {
        status: 'confirmed',
        method: 'local-models-cache',
        source: 'Codex models_cache.json',
        ...(codexCheckedAt ? { checkedAt: codexCheckedAt } : {}),
        message: `Loaded ${cachedModels.length} selectable model${cachedModels.length === 1 ? '' : 's'} from local Codex models_cache.json.${observedOnly ? ` Also observed "${observedOnly.id}" in latest local session.` : ''} Other options are offline fallback or custom IDs.`,
      }
    } else if (cacheResult?.status === 'malformed' || cacheResult?.status === 'invalid-home') {
      const cacheNote =
        cacheResult.status === 'invalid-home'
          ? 'CODEX_HOME is invalid; skipped local models_cache.json.'
          : cacheResult.reason === 'too-large'
            ? 'Local Codex models_cache.json exceeded size limit and was ignored.'
            : 'Local Codex models_cache.json was unreadable or malformed and was ignored.'
      codexInfo = observedCodex
        ? {
            status: 'confirmed',
            method: 'local-session-metadata',
            source: 'Codex session metadata',
            ...(codexCheckedAt ? { checkedAt: codexCheckedAt } : {}),
            message: `${cacheNote} Observed "${observedCodex.id}" in latest local Codex session; other options are offline fallback or custom IDs.`,
          }
        : {
            status: 'fallback',
            method: 'offline-fallback',
            ...(codexCheckedAt ? { checkedAt: codexCheckedAt } : {}),
            message: `${cacheNote} Showing offline fallback options plus custom model ID.`,
          }
    } else if (cacheResult?.status === 'loaded' && cachedModels.length === 0) {
      codexInfo = observedCodex
        ? {
            status: 'confirmed',
            method: 'local-session-metadata',
            source: 'Codex session metadata',
            ...(codexCheckedAt ? { checkedAt: codexCheckedAt } : {}),
            message: `No selectable models found in local Codex models_cache.json. Observed "${observedCodex.id}" in latest local Codex session; other options are offline fallback or custom IDs.`,
          }
        : {
            status: 'fallback',
            method: 'offline-fallback',
            ...(codexCheckedAt ? { checkedAt: codexCheckedAt } : {}),
            message:
              'No selectable models found in local Codex models_cache.json. Showing offline fallback options plus custom model ID.',
          }
    } else {
      codexInfo = {
        status: observedCodex ? 'confirmed' : 'fallback',
        method: observedCodex ? 'local-session-metadata' : 'offline-fallback',
        ...(observedCodex ? { source: 'Codex session metadata' } : {}),
        ...(codexCheckedAt ? { checkedAt: codexCheckedAt } : {}),
        message: observedCodex
          ? `Observed "${observedCodex.id}" in latest local Codex session. Codex CLI does not expose a full read-only model list; other options are offline fallback or custom IDs.`
          : 'Codex CLI does not expose a guaranteed read-only local model list. Showing offline fallback options plus custom model ID.',
      }
    }

    // Claude Code: no local read-only model list command without live generations.
    const claudeInfo: DiscoveryInfo = !avail.claude
      ? {
          status: 'unavailable',
          method: 'offline-fallback',
          message: PROVIDER_FALLBACK_NOTE.claude,
        }
      : {
          status: 'fallback',
          method: 'offline-fallback',
          ...(checkedAt ? { checkedAt } : {}),
          message:
            'Claude Code does not expose a local read-only model list without making an API/generation call. Showing offline fallback options plus custom model ID.',
        }

    // Google Antigravity: uses bounded `agy models` read-only CLI discovery when available.
    const agyDiscovered = avail.agy && cache ? cache.agyModels : []
    const agyInfo: DiscoveryInfo = !avail.agy
      ? {
          status: 'unavailable',
          method: 'agy models',
          message: PROVIDER_FALLBACK_NOTE.agy,
        }
      : cache
        ? cache.agyInfo
        : {
            status: 'fallback',
            method: 'agy models',
            message:
              'Model list not queried yet. Showing offline fallback options; click Refresh to run `agy models`.',
          }

    const codexModels = mergeModelsForProvider(
      'codex',
      codexDiscovered,
      OFFLINE_MODELS.codex,
      customModels?.codex,
    )
    const claudeModels = mergeModelsForProvider(
      'claude',
      [],
      OFFLINE_MODELS.claude,
      customModels?.claude,
    )
    const agyModels = mergeModelsForProvider(
      'agy',
      agyDiscovered,
      OFFLINE_MODELS.agy,
      customModels?.agy,
    )

    // Ensure custom IDs outside fallback/discovery keep explicit unconfirmed status.
    const normalizeCustom = (provider: Provider, list: ManagerModel[]) =>
      list.map((m) => (m.source === 'custom' ? buildCustomModelOption(provider, m.id) : m))

    return [
      {
        provider: 'codex',
        label: PROVIDER_MANAGER_LABELS.codex,
        available: avail.codex,
        access: [...PROVIDER_ACCESS.codex],
        models: normalizeCustom('codex', codexModels),
        note: avail.codex ? undefined : PROVIDER_FALLBACK_NOTE.codex,
        discovery: codexInfo,
      },
      {
        provider: 'claude',
        label: PROVIDER_MANAGER_LABELS.claude,
        available: avail.claude,
        access: [...PROVIDER_ACCESS.claude],
        models: normalizeCustom('claude', claudeModels),
        note: avail.claude ? undefined : PROVIDER_FALLBACK_NOTE.claude,
        discovery: claudeInfo,
      },
      {
        provider: 'agy',
        label: PROVIDER_MANAGER_LABELS.agy,
        available: avail.agy,
        access: [...PROVIDER_ACCESS.agy],
        models: normalizeCustom('agy', agyModels),
        note: avail.agy ? AGY_ACCESS_NOTE : PROVIDER_FALLBACK_NOTE.agy,
        discovery: agyInfo,
      },
    ]
  }

  return {
    refresh: refreshAll,
    getManagers: buildManagers,
    clearCache: () => {
      cache = null
      codexCache = null
    },
  }
}
