import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const home = homedir()
const skillDir = join(home, '.agents', 'skills', 'orkestra')
const studioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const upgradeEngine = process.argv.includes('--upgrade-engine')

const ENGINE_START = '<!-- orkestra-engine:start -->'
const ENGINE_END = '<!-- orkestra-engine:end -->'

const ENGINE_BLOCK_LINES = [
  ENGINE_START,
  '## Orkestra Engine (Default for Helium Work)',
  '',
  'Use the Orkestra engine by default for substantive Helium work. These instructions take priority over any older direct `helium` / `helium.mjs` commands below.',
  '',
  '- Write a private JSON plan file outside tracked repository files (never commit private plans).',
  '- Launch with one blocking call (no polling unless the user asks):',
  '  - macOS / Linux: `node "$HOME/.agents/skills/orkestra/engine.mjs" run /absolute/private/plan.json`',
  '  - Windows PowerShell: `node "$env:USERPROFILE\\.agents\\skills\\orkestra\\engine.mjs" run C:\\absolute\\private\\plan.json`',
  '- Use `submit PLAN.json` (prints `{"jobId":"..."}` immediately) followed by `wait JOBID`, `status JOBID`, or `cancel JOBID` only when detached execution is needed.',
  '- Exact plan schema: `{"version":1,"workspaceRoot":"/abs/path","assignments":[{"id":"a1","name":"task","instructions":"...","mode":"plan"|"edit","effort":"medium"|"high"|"xhigh"}]}` (optional: `jobId` for Studio, `wallMs`, `tokenBudget`, `verify`, `checks:[{"path":"rel/file","contains":"text"}]`). Plans run sequentially, stop on failure, and cannot execute arbitrary shell commands.',
  '- `run` and `wait` print only a compact final receipt JSON (`jobId`, `status`, `tokens`, `retriesUsed`, `summary`, `assignments`, `started`, `ended`); full job artifacts (`plan.json`, `progress.json`, `events.ndjson`, `receipt.json`, `cancel`) stay privately under `~/.orkestra/jobs/<jobId>/` (`ORKESTRA_JOBS` overrides with an absolute path).',
  '- Never route Opus through the engine. Helium Medium is the minimum effort; never select Low.',
  '- `tokenBudget` is best-effort stop control between assignments or retries, not hard provider-side token enforcement. Checks inspect relative files only. Scope restrictions are prompt-enforced, not an OS sandbox.',
  '- If the Orkestra Studio directory is moved, run `npm ci` in the new Studio directory and then `node setup/install.mjs --upgrade-engine` to refresh `engine.mjs` and `engine-root.txt`.',
  '- Preserve local user preferences, account settings, `learn.py` experience workflow, read-only restrictions, and existing `/dispatch` approval policies below.',
  ENGINE_END,
]

function writeAtomic(dst, data, mode) {
  mkdirSync(dirname(dst), { recursive: true, mode: 0o700 })
  const tmp = join(dirname(dst), `.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, data, { mode, flag: 'wx' })
    chmodSync(tmp, mode)
    renameSync(tmp, dst)
  } catch (e) {
    try {
      rmSync(tmp, { force: true })
    } catch {}
    throw e
  }
}

function backupSkillFile(skillDst, originalBuf) {
  const backupDir = join(dirname(skillDst), '.backups')
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (let i = 0; i < 10; i++) {
    const suffix = i === 0 ? '' : `-${randomBytes(3).toString('hex')}`
    const backupPath = join(backupDir, `SKILL.md.${stamp}${suffix}.bak`)
    try {
      writeFileSync(backupPath, originalBuf, { mode: 0o600, flag: 'wx' })
      chmodSync(backupPath, 0o600)
      return backupPath
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  throw new Error('Could not create unique SKILL.md backup file.')
}

function upgradeSkillContent(content) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const block = ENGINE_BLOCK_LINES.join(eol)
  const startIdx = content.indexOf(ENGINE_START)
  const endIdx = content.indexOf(ENGINE_END)

  if (startIdx !== -1 || endIdx !== -1) {
    if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
      throw new Error('Existing SKILL.md has malformed orkestra-engine markers; refusing to overwrite.')
    }
    const afterStart = content.indexOf(ENGINE_START, startIdx + ENGINE_START.length)
    const afterEnd = content.indexOf(ENGINE_END, endIdx + ENGINE_END.length)
    if (afterStart !== -1 || afterEnd !== -1) {
      throw new Error('Existing SKILL.md has duplicate orkestra-engine markers; refusing to overwrite.')
    }
    return content.slice(0, startIdx) + block + content.slice(endIdx + ENGINE_END.length)
  }

  // Insert immediately after valid leading YAML frontmatter so frontmatter stays intact.
  const fmMatch = content.match(/^(\uFEFF?---[ \t]*\r?\n(?:(?!---[ \t]*(?:\r?\n|$)).*\r?\n)*---[ \t]*(?:\r?\n|$))/)
  if (fmMatch) {
    const prefix = fmMatch[1]
    const rest = content.slice(prefix.length)
    const leadSep = prefix.endsWith('\n') ? eol : eol + eol
    const trimmedRest = rest.replace(/^(?:\r?\n)+/, '')
    if (!trimmedRest) return prefix + leadSep + block + eol
    return prefix + leadSep + block + eol + eol + trimmedRest
  }

  // No YAML frontmatter: place the block at the top of the file.
  const trimmed = content.replace(/^(?:\r?\n)+/, '')
  if (!trimmed) return block + eol
  return block + eol + eol + trimmed
}

function checkOptionalProviders() {
  for (const path of ['.gemini/bin/agy', '.local/bin/claude']) {
    if (!existsSync(join(home, path + (process.platform === 'win32' ? '.exe' : '')))) {
      console.log('Optional provider CLI missing:', path)
    }
  }
}

function runUpgradeEngine() {
  const engineSrc = new URL('engine.mjs', import.meta.url)
  const engineBuf = readFileSync(engineSrc)
  const engineDst = join(skillDir, 'engine.mjs')
  const engineRootDst = join(skillDir, 'engine-root.txt')
  const skillDst = join(skillDir, 'SKILL.md')
  const skillExists = existsSync(skillDst)
  let originalBuf = null
  let original = null
  let updated = null
  let freshSkillBuf = null

  if (skillExists) {
    originalBuf = readFileSync(skillDst)
    original = originalBuf.toString('utf8')
    updated = upgradeSkillContent(original)
  } else {
    freshSkillBuf = readFileSync(new URL('orkestra/SKILL.md', import.meta.url))
  }

  mkdirSync(skillDir, { recursive: true, mode: 0o700 })
  writeAtomic(engineDst, engineBuf, 0o700)
  console.log('Updated', engineDst)
  writeAtomic(engineRootDst, studioRoot + '\n', 0o600)
  console.log('Updated', engineRootDst)

  if (!skillExists) {
    try {
      writeFileSync(skillDst, freshSkillBuf, { mode: 0o600, flag: 'wx' })
      chmodSync(skillDst, 0o600)
      console.log('Installed', skillDst)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      console.log('Kept existing', skillDst)
    }
  } else if (updated === original) {
    console.log('SKILL.md engine block already up to date:', skillDst)
  } else {
    const backupPath = backupSkillFile(skillDst, originalBuf)
    writeAtomic(skillDst, updated, 0o600)
    console.log('Backed up SKILL.md to', backupPath)
    console.log('Updated', skillDst)
  }
}

function runInstall() {
  const binFile = process.platform === 'win32' ? 'helium.mjs' : 'helium'
  const items = [
    { src: binFile, dst: join(home, '.local/bin', binFile), mode: 0o700 },
    { src: 'orkestra/learn.py', dst: join(skillDir, 'learn.py'), mode: 0o700 },
    { src: 'orkestra/opus-worker', dst: join(skillDir, 'opus-worker'), mode: 0o700 },
    { src: 'orkestra/astra-review', dst: join(skillDir, 'astra-review'), mode: 0o700 },
    { src: 'orkestra/agents/openai.yaml', dst: join(skillDir, 'agents/openai.yaml'), mode: 0o600 },
    { src: 'orkestra/SKILL.md', dst: join(skillDir, 'SKILL.md'), mode: 0o600 },
    { src: 'engine.mjs', dst: join(skillDir, 'engine.mjs'), mode: 0o700 },
  ]
  for (const item of items) {
    mkdirSync(dirname(item.dst), { recursive: true, mode: 0o700 })
    try {
      copyFileSync(new URL(item.src, import.meta.url), item.dst, constants.COPYFILE_EXCL)
      chmodSync(item.dst, item.mode)
      console.log('Installed', item.dst)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      console.log('Kept existing', item.dst)
    }
  }
  const engineRootDst = join(skillDir, 'engine-root.txt')
  mkdirSync(skillDir, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(engineRootDst, studioRoot + '\n', { mode: 0o600, flag: 'wx' })
    chmodSync(engineRootDst, 0o600)
    console.log('Installed', engineRootDst)
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    console.log('Kept existing', engineRootDst)
  }
}

if (upgradeEngine) runUpgradeEngine()
else runInstall()
checkOptionalProviders()
