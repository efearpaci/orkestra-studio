import {execFile} from 'node:child_process'
import {realpath,stat} from 'node:fs/promises'
import {resolve} from 'node:path'
import {redactSecrets as baseRedactSecrets} from './redact'

const GITHUB_OWNER_RE=/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const GITHUB_REPO_RE=/^[A-Za-z0-9._-]+$/
const SHA_RE=/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const CTRL_RE=/[\x00-\x1f\x7f]/
const ANSI_RE=/\x1b\[[0-9;]*[A-Za-z]/g
const SECRET_RE=/(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{8,}|glpat-[A-Za-z0-9_-]+|xox[baprs]-[A-Za-z0-9_-]+|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|hf_[A-Za-z0-9]{10,}|npm_[A-Za-z0-9]{10,})/g
const AUTH_HEADER_RE=/\b(authorization\s*:\s*\S+(?:\s+\S+)?|bearer\s+\S+|basic\s+\S+)/gi
const URL_CRED_RE=/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi
const KV_SECRET_RE=/\b(password|passwd|token|secret|api[_-]?key)\s*([=:])\s*[^\s,;]+/gi
const MAX_PREVIEW_COMMITS=10
const MAX_PREVIEW_CHANGES=300
const INSPECT_TIMEOUT_MS=10_000
const PUSH_TIMEOUT_MS=60_000
const MAX_BUFFER_BYTES=1024*1024
const ENV_SAFE_NAMES=new Set(['.env.example','.env.sample','.env.template'])
const SENSITIVE_DIRS=new Set(['.ssh','.aws','.gnupg','secrets'])
const SENSITIVE_FILES=new Set(['.envrc','.git-credentials','.netrc','.npmrc','.pypirc'])
const SENSITIVE_EXT_RE=/\.(?:pem|key|p12|pfx|keystore)$/
const SENSITIVE_KEY_RE=/^(?:id_rsa|id_ed25519)/
const SENSITIVE_CREDS_RE=/^credentials.*\.json$/

export const DEFAULT_PUSH_LOCKS=new Set<string>()

export type GitHubRemote={
 owner:string
 repo:string
 slug:string
 transport:'https'|'ssh'
 canonicalUrl:string
 webUrl:string
}

export type GitPushCommit={
 sha:string
 shortSha:string
 subject:string
 date:string
}

export type GitUncommittedCounts={
 total:number
 staged:number
 unstaged:number
 untracked:number
 conflicted:number
}

export type GitStatusChange={
 path:string
 origPath?:string
 status:string
 sensitive:boolean
}

export type GitPushPreview={
 project:string
 repo:string
 owner:string
 repoName:string
 webUrl:string
 transport:'https'|'ssh'
 branch:string
 headSha:string
 shortSha:string
 isFirstPush:boolean
 hasUpstreamRef:boolean
 commitsToPush:number
 behindCount:number
 recentCommits:GitPushCommit[]
 uncommitted:GitUncommittedCounts
 changes:GitStatusChange[]
 changesTruncated:boolean
 canPush:boolean
 blockedReason?:string
 activeWork:boolean
}

export type GitCommitRequest={
 project:string
 message:string
 files:string[]
 expectedSha:string
 confirmed:boolean
}

export type GitCommitResult={
 ok:true
 sha:string
 shortSha:string
 summary:string
}

export type GitPushRequest={
 project:string
 expectedRepo:string
 expectedBranch:string
 expectedSha:string
 confirmed:boolean
}

export type GitPushResult={
 ok:true
 repo:string
 branch:string
 sha:string
 shortSha:string
 commitUrl:string
 status:'pushed'|'created'|'up-to-date'
 summary:string
}

export type GitRunResult={
 stdout:string
 stderr:string
 code:number
 timedOut?:boolean
}

export type GitRunner=(
 args:string[],
 opts:{cwd:string;timeoutMs:number;env?:NodeJS.ProcessEnv},
)=>Promise<GitRunResult>

export type GitPushDeps={
 execGit?:GitRunner
 realpathFn?:(p:string)=>Promise<string>
 statFn?:(p:string)=>Promise<{isDirectory():boolean}>
 isManagedWorkActive?:(projectId:string)=>boolean
 locks?:Set<string>
 platform?:NodeJS.Platform
}

function stripTrailingNewline(s:string):string{
 return s.replace(/\r?\n$/,'')
}

export function canonicalPathsEqual(
 a:string,
 b:string,
 platform:NodeJS.Platform=process.platform,
):boolean{
 if(!a||!b)return false
 const na=resolve(a).replace(/[\\/]+$/,'')||(platform==='win32'?resolve(a):'/')
 const nb=resolve(b).replace(/[\\/]+$/,'')||(platform==='win32'?resolve(b):'/')
 return platform==='win32'?na.toLowerCase()===nb.toLowerCase():na===nb
}

function validateOwnerAndRepo(rawOwner:string,rawRepo:string):{owner:string;repo:string}{
 if(!rawOwner||!rawRepo||rawOwner.includes('%')||rawRepo.includes('%')){
  throw Error('Invalid GitHub repository owner or name.')
 }
 if(!GITHUB_OWNER_RE.test(rawOwner)||rawOwner.includes('..')){
  throw Error('Invalid GitHub repository owner.')
 }
 if(rawRepo.endsWith('.git.git')){
  throw Error('Invalid GitHub repository name.')
 }
 const repo=rawRepo.endsWith('.git')?rawRepo.slice(0,-4):rawRepo
 if(!repo||repo==='.'||repo==='..'||repo.endsWith('.')||repo.includes('..')||!GITHUB_REPO_RE.test(repo)){
  throw Error('Invalid GitHub repository name.')
 }
 return {owner:rawOwner,repo}
}

export function parseGitHubRemoteUrl(raw:string):GitHubRemote{
 if(typeof raw!=='string'||!raw||CTRL_RE.test(raw)||raw!==raw.trim()||raw.startsWith('-')){
  throw Error('Origin push URL is missing or invalid.')
 }
 if(/[?#\\]/.test(raw)||/\s/.test(raw)){
  throw Error('Origin push URL must be a plain GitHub repository URL without query parameters.')
 }

 // Reject embedded credentials or non-GitHub hosts early for SCP-like SSH remotes.
 const scpMatch=raw.match(/^([A-Za-z0-9._%+-]+)@([^/:]+):([^/:]+)\/([^/:]+)$/)
 if(scpMatch){
  const [,user,host,rawOwner,rawRepo]=scpMatch
  if(host.toLowerCase()!=='github.com'){
   throw Error('Only GitHub remotes (github.com) are supported.')
  }
  if(user!=='git'){
   throw Error('SSH origin URL must use git@github.com without embedded credentials.')
  }
  const {owner,repo}=validateOwnerAndRepo(rawOwner,rawRepo)
  const slug=`${owner}/${repo}`
  return {
   owner,
   repo,
   slug,
   transport:'ssh',
   canonicalUrl:`git@github.com:${slug}.git`,
   webUrl:`https://github.com/${slug}`,
  }
 }

 if(!/^https:\/\//i.test(raw)&&!/^ssh:\/\//i.test(raw)){
  throw Error('Only GitHub HTTPS or SSH origin URLs are supported.')
 }

 let parsed:URL
 try{
  parsed=new URL(raw)
 }catch{
  throw Error('Origin push URL is not a valid URL.')
 }

 if(parsed.search||parsed.hash){
  throw Error('Origin push URL must not include query strings or fragments.')
 }

 if(parsed.protocol==='https:'){
  if(!/^https:\/\/github\.com\//i.test(raw)||parsed.username||parsed.password||parsed.port){
   throw Error('HTTPS origin URL must point to github.com with no embedded credentials or custom port.')
  }
  if(parsed.hostname.toLowerCase()!=='github.com'){
   throw Error('Only GitHub remotes (github.com) are supported.')
  }
  const pathMatch=parsed.pathname.match(/^\/([^/]+)\/([^/]+)$/)
  if(!pathMatch){
   throw Error('Origin URL must match https://github.com/owner/repo.')
  }
  const {owner,repo}=validateOwnerAndRepo(pathMatch[1],pathMatch[2])
  const slug=`${owner}/${repo}`
  return {
   owner,
   repo,
   slug,
   transport:'https',
   canonicalUrl:`https://github.com/${slug}.git`,
   webUrl:`https://github.com/${slug}`,
  }
 }

 if(parsed.protocol==='ssh:'){
  if(!/^ssh:\/\/git@github\.com(?::22)?\//i.test(raw)||parsed.username!=='git'||parsed.password||(parsed.port&&parsed.port!=='22')){
   throw Error('SSH origin URL must use ssh://git@github.com/owner/repo without embedded credentials.')
  }
  if(parsed.hostname.toLowerCase()!=='github.com'){
   throw Error('Only GitHub remotes (github.com) are supported.')
  }
  const pathMatch=parsed.pathname.match(/^\/([^/]+)\/([^/]+)$/)
  if(!pathMatch){
   throw Error('Origin URL must match ssh://git@github.com/owner/repo.')
  }
  const {owner,repo}=validateOwnerAndRepo(pathMatch[1],pathMatch[2])
  const slug=`${owner}/${repo}`
  return {
   owner,
   repo,
   slug,
   transport:'ssh',
   canonicalUrl:`git@github.com:${slug}.git`,
   webUrl:`https://github.com/${slug}`,
  }
 }

 throw Error('Only GitHub HTTPS or SSH origin URLs are supported.')
}

export function validateBranchName(raw:string):string{
 if(typeof raw!=='string'||!raw||raw.length>255||CTRL_RE.test(raw)||/\s/.test(raw)){
  throw Error('Current branch name is invalid.')
 }
 if(
  raw==='HEAD'||
  raw.startsWith('-')||
  raw.startsWith('/')||
  raw.endsWith('/')||
  raw.endsWith('.')||
  raw.endsWith('.lock')||
  raw.includes('..')||
  raw.includes('@{')||
  raw.includes('//')||
  /[~^:?*[\\]/.test(raw)||
  raw.split('/').some(seg=>!seg||seg==='.'||seg.startsWith('.')||seg.endsWith('.lock'))
 ){
  throw Error('Current branch name is invalid.')
 }
 return raw
}

export function validateSha(raw:string):string{
 if(typeof raw!=='string'||!SHA_RE.test(raw)){
  throw Error('Commit SHA is invalid.')
 }
 return raw.toLowerCase()
}

export function redactSecrets(raw:string):string{
 return baseRedactSecrets(
  raw
   .replace(ANSI_RE,'')
   .replace(URL_CRED_RE,'$1***@')
   .replace(SECRET_RE,'[redacted]')
   .replace(AUTH_HEADER_RE,'[redacted]')
   .replace(KV_SECRET_RE,'$1$2[redacted]')
   .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,' '),
 )
}

export function sanitizeCommitSubject(raw:string):string{
 const cleaned=redactSecrets(raw).replace(/\s+/g,' ').trim()
 if(!cleaned)return '(no subject)'
 return cleaned.length>120?cleaned.slice(0,119)+'…':cleaned
}

export function sanitizeGitError(raw:string,timedOut=false):string{
 if(timedOut)return 'Git operation timed out. Check your connection and try again.'
 const text=redactSecrets(raw||'').replace(/\s+/g,' ').trim()
 if(!text)return 'Git push failed.'
 if(/non-fast-forward|fetch first|tip of your current branch is behind|updates were rejected/i.test(text)){
  return 'Remote branch has newer commits. Pull or rebase locally before pushing (force push is disabled).'
 }
 if(/authentication failed|could not read username|terminal prompts disabled|invalid username or password|bad credentials|no anonymous write access/i.test(text)){
  return 'Git authentication failed in non-interactive mode. Check your local Git credential helper or SSH agent.'
 }
 if(/permission denied \(publickey\)|host key verification failed|publickey/i.test(text)){
  return 'SSH authentication failed. Check your local SSH key, agent, and GitHub host verification.'
 }
 if(/repository not found/i.test(text)){
  return 'GitHub repository not found or your local account does not have push access.'
 }
 if(/protected branch|gh006|rule violation/i.test(text)){
  return 'GitHub rejected the push because of branch protection rules.'
 }
 if(/pre-receive hook declined/i.test(text)){
  return 'GitHub rejected the push (remote hook declined).'
 }
 if(/could not resolve host|unable to access|failed to connect|network is unreachable|connection reset/i.test(text)){
  return 'Could not reach GitHub. Check your network connection.'
 }
 if(/remote .* does not appear to be a git repository/i.test(text)){
  return 'Origin remote is unavailable or inaccessible.'
 }
 if(/failed to push some refs/i.test(text)){
  return 'Git push failed because the remote rejected one or more refs.'
 }
 const safeText=text
  .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'")]+/gi,'[remote]')
  .replace(/\b[A-Za-z0-9._%+-]+@[^\s/:]+:[^\s'")]+/g,'[remote]')
  .replace(/(?:^|[\s'"])(?:\/[^\s'"]+){2,}/g,' [path]')
  .replace(/(?:^|[\s'"])[A-Za-z]:\\[^\s'"]+/g,' [path]')
  .replace(/\s+/g,' ')
  .trim()
 if(!safeText)return 'Git push failed.'
 return safeText.length>220?safeText.slice(0,219)+'…':safeText
}

export function isSensitivePath(filePath:string):boolean{
 if(typeof filePath!=='string'||!filePath)return false
 const segments=filePath.split(/[\\/]+/).filter(seg=>Boolean(seg)&&seg!=='.').map(seg=>seg.toLowerCase())
 if(segments.length===0)return false
 for(let i=0;i<segments.length;i++){
  const seg=segments[i]
  const next=segments[i+1]
  if(SENSITIVE_DIRS.has(seg))return true
  if(seg==='.docker'&&next==='config.json')return true
  if(seg==='.kube'&&next==='config')return true
  if(seg==='.env')return true
  if(seg.startsWith('.env.')&&!ENV_SAFE_NAMES.has(seg))return true
  if(SENSITIVE_FILES.has(seg))return true
  if(SENSITIVE_EXT_RE.test(seg))return true
  if(SENSITIVE_KEY_RE.test(seg))return true
  if(SENSITIVE_CREDS_RE.test(seg))return true
  if(seg.startsWith('secrets.'))return true
 }
 return false
}

function isConflictedStatus(status:string):boolean{
 return status.includes('U')||status==='AA'||status==='DD'
}

function parseStatusEntries(output:string):{
 counts:GitUncommittedCounts
 changes:GitStatusChange[]
 changesTruncated:boolean
}{
 const counts:GitUncommittedCounts={
  total:0,
  staged:0,
  unstaged:0,
  untracked:0,
  conflicted:0,
 }
 const changes:GitStatusChange[]=[]
 let changesTruncated=false
 if(!output)return {counts,changes,changesTruncated}
 const parts=output.split('\0')
 for(let i=0;i<parts.length;i++){
  const entry=parts[i]
  if(!entry||entry.length<3||entry[2]!==' ')continue
  const x=entry[0]
  const y=entry[1]
  if(x==='!'&&y==='!')continue
  const path=entry.slice(3)
  let origPath:string|undefined
  if(x==='R'||x==='C'||y==='R'||y==='C'){
   if(i+1<parts.length)origPath=parts[++i]
  }
  if(x==='?'&&y==='?'){
   counts.untracked++
   counts.total++
  }else{
   counts.total++
   if(x==='U'||y==='U'||(x==='A'&&y==='A')||(x==='D'&&y==='D')){
    counts.conflicted++
   }
   if(x!==' ')counts.staged++
   if(y!==' ')counts.unstaged++
  }
  if(!path)continue
  if(changes.length<MAX_PREVIEW_CHANGES){
   changes.push({
    path,
    ...(origPath?{origPath}:{}),
    status:(x+y).trim(),
    sensitive:isSensitivePath(path)||(origPath?isSensitivePath(origPath):false),
   })
  }else{
   changesTruncated=true
  }
 }
 return {counts,changes,changesTruncated}
}

export function parseStatusPorcelainZ(output:string):GitUncommittedCounts{
 return parseStatusEntries(output).counts
}

export function parsePushPorcelain(
 output:string,
 branch:string,
):{status:'pushed'|'created'|'up-to-date';summary:string}{
 const lines=output.split(/\r?\n/)
 for(const line of lines){
  const m=line.match(/^([ *=!-])\t([^\t]+)\t(.*)$/)
  if(!m)continue
  const [,flag,,detail]=m
  if(flag==='*'){
   return {status:'created',summary:`Created origin/${branch} and pushed committed HEAD.`}
  }
  if(flag===' '){
   return {status:'pushed',summary:`Pushed committed HEAD to origin/${branch}.`}
  }
  if(flag==='='){
   return {status:'up-to-date',summary:`origin/${branch} is already up to date with HEAD.`}
  }
  if(flag==='!'){
   throw Error(sanitizeGitError(detail||'Push rejected by remote.'))
  }
  if(flag==='-'){
   throw Error('Unexpected delete reported by Git push.')
  }
 }
 return {status:'pushed',summary:`Pushed committed HEAD to origin/${branch}.`}
}

export function buildGitEnv(
 hasCustomSshCommand:boolean,
 baseEnv:NodeJS.ProcessEnv=process.env,
):NodeJS.ProcessEnv{
 const env:NodeJS.ProcessEnv={
  ...baseEnv,
  LC_ALL:'C',
  GIT_TERMINAL_PROMPT:'0',
  GCM_INTERACTIVE:'never',
  GIT_ASKPASS:'',
  SSH_ASKPASS:'',
  SSH_ASKPASS_REQUIRE:'never',
 }
 if(!hasCustomSshCommand&&!baseEnv.GIT_SSH_COMMAND){
  env.GIT_SSH_COMMAND='ssh -o BatchMode=yes'
 }
 return env
}

function nullHooksPath(platform:NodeJS.Platform=process.platform):string{
 return platform==='win32'?'NUL':'/dev/null'
}

export function buildHardenedGitArgs(
 args:string[],
 opts:{disableHooks?:boolean;platform?:NodeJS.Platform}={},
):string[]{
 const prefix=[
  '-c','core.fsmonitor=false',
  '-c','core.pager=cat',
  '-c','diff.external=',
 ]
 if(opts.disableHooks){
  prefix.push('-c',`core.hooksPath=${nullHooksPath(opts.platform)}`)
 }
 return [...prefix,...args]
}

export function buildPushArgs(
 branch:string,
 sha:string,
 platform:NodeJS.Platform=process.platform,
):string[]{
 const safeBranch=validateBranchName(branch)
 const safeSha=validateSha(sha)
 return buildHardenedGitArgs(
  [
   'push',
   '--no-verify',
   '--no-follow-tags',
   '--porcelain',
   '--',
   'origin',
   `${safeSha}:refs/heads/${safeBranch}`,
  ],
  {disableHooks:true,platform},
 )
}

export const defaultGitRunner:GitRunner=(args,opts)=>
 new Promise<GitRunResult>(resolvePromise=>{
  execFile(
   'git',
   args,
   {
    cwd:opts.cwd,
    timeout:opts.timeoutMs,
    maxBuffer:MAX_BUFFER_BYTES,
    encoding:'utf8',
    shell:false,
    windowsHide:true,
    env:opts.env,
   },
   (err,stdout,stderr)=>{
    if(!err){
     resolvePromise({stdout:stdout||'',stderr:stderr||'',code:0})
     return
    }
    const e=err as NodeJS.ErrnoException&{code?:number|string;killed?:boolean;signal?:NodeJS.Signals}
    const timedOut=Boolean(e.killed&&e.signal==='SIGTERM')||e.code==='ETIMEDOUT'
    const code=typeof e.code==='number'?e.code:1
    const fallbackErr=stderr||(e.code==='ENOENT'?'Git executable not found on PATH.':e.message||'')
    resolvePromise({stdout:stdout||'',stderr:fallbackErr,code,timedOut})
   },
  )
 })

function parseCommitLog(output:string):GitPushCommit[]{
 if(!output)return []
 const commits:GitPushCommit[]=[]
 for(const rawRecord of output.split('\x1e')){
  const rec=rawRecord.replace(/^[\r\n]+/,'').replace(/[\r\n]+$/,'')
  if(!rec)continue
  const parts=rec.split('\x00')
  if(parts.length<4)continue
  const [sha,shortSha,subject,date]=parts
  if(!SHA_RE.test(sha))continue
  commits.push({
   sha:sha.toLowerCase(),
   shortSha:/^[0-9a-f]{4,16}$/i.test(shortSha)?shortSha.toLowerCase():sha.slice(0,7).toLowerCase(),
   subject:sanitizeCommitSubject(subject),
   date:typeof date==='string'?date.trim().slice(0,40):'',
  })
 }
 return commits
}

function splitNonEmptyLines(output:string):string[]{
 const stripped=stripTrailingNewline(output)
 if(!stripped)return []
 return stripped.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
}

type InspectedRepo={
 canonicalRoot:string
 remote:GitHubRemote
 branch:string
 headSha:string
 shortSha:string
 isFirstPush:boolean
 hasUpstreamRef:boolean
 commitsToPush:number
 behindCount:number
 recentCommits:GitPushCommit[]
 uncommitted:GitUncommittedCounts
 changes:GitStatusChange[]
 changesTruncated:boolean
 hasCustomSshCommand:boolean
}

async function inspectRepoForPush(
 projectPath:string,
 deps:GitPushDeps,
):Promise<InspectedRepo>{
 if(typeof projectPath!=='string'||!projectPath||CTRL_RE.test(projectPath)){
  throw Error('Project folder path is invalid.')
 }
 const execGit=deps.execGit||defaultGitRunner
 const realpathFn=deps.realpathFn||realpath
 const statFn=deps.statFn||stat
 const platform=deps.platform||process.platform
 const env=buildGitEnv(true)

 let canonicalProject:string
 try{
  canonicalProject=await realpathFn(projectPath)
 }catch{
  throw Error('Project folder is unavailable.')
 }
 const info=await statFn(canonicalProject).catch(()=>{throw Error('Project folder is unavailable.')})
 if(!info.isDirectory()){
  throw Error('Project path is not a directory.')
 }

 const run=(args:string[])=>execGit(args,{cwd:canonicalProject,timeoutMs:INSPECT_TIMEOUT_MS,env})

 const insideRes=await run(['rev-parse','--is-inside-work-tree'])
 if(insideRes.code!==0||insideRes.stdout.trim()!=='true'){
  throw Error('This project folder is not a Git repository.')
 }

 const topRes=await run(['rev-parse','--show-toplevel'])
 if(topRes.code!==0||!topRes.stdout.trim()){
  throw Error('Could not verify the Git repository root.')
 }
 let canonicalTop:string
 try{
  canonicalTop=await realpathFn(stripTrailingNewline(topRes.stdout))
 }catch{
  throw Error('Could not verify the Git repository root.')
 }
 if(!canonicalPathsEqual(canonicalProject,canonicalTop,platform)){
  throw Error('Project folder must be the exact root of the Git repository.')
 }

 const mirrorRes=await run(['config','--bool','--get','remote.origin.mirror'])
 if(mirrorRes.code===0&&mirrorRes.stdout.trim().toLowerCase()==='true'){
  throw Error('Mirror remotes are not supported. Configure a normal GitHub origin remote.')
 }

 const pushUrlsRes=await run(['remote','get-url','--push','--all','origin'])
 if(pushUrlsRes.code!==0){
  throw Error('No GitHub "origin" remote is configured for this repository.')
 }
 const pushUrls=splitNonEmptyLines(pushUrlsRes.stdout)
 if(pushUrls.length===0){
  throw Error('No GitHub "origin" remote is configured for this repository.')
 }
 if(pushUrls.length>1){
  throw Error('Multiple push URLs are configured for origin. Use a single GitHub push target.')
 }

 // Defense in depth against multiple configured pushurl / url entries.
 const rawPushCfg=await run(['config','--get-all','remote.origin.pushurl'])
 if(rawPushCfg.code===0){
  const cfgPushUrls=splitNonEmptyLines(rawPushCfg.stdout)
  if(cfgPushUrls.length>1){
   throw Error('Multiple push URLs are configured for origin. Use a single GitHub push target.')
  }
 }else{
  const rawUrlCfg=await run(['config','--get-all','remote.origin.url'])
  if(rawUrlCfg.code===0&&splitNonEmptyLines(rawUrlCfg.stdout).length>1){
   throw Error('Multiple origin URLs are configured. Use a single GitHub push target.')
  }
 }

 const remote=parseGitHubRemoteUrl(pushUrls[0])

 const branchRes=await run(['symbolic-ref','--quiet','--short','HEAD'])
 if(branchRes.code!==0||!branchRes.stdout.trim()){
  throw Error('Detached HEAD is not supported. Check out a branch before pushing.')
 }
 const branch=validateBranchName(stripTrailingNewline(branchRes.stdout))

 const shaRes=await run(['rev-parse','--verify','--quiet','HEAD^{commit}'])
 if(shaRes.code!==0||!shaRes.stdout.trim()){
  throw Error('This repository has no commits yet. Commit changes before pushing.')
 }
 const headSha=validateSha(stripTrailingNewline(shaRes.stdout))
 const shortSha=headSha.slice(0,7)

 const statusRes=await run(buildHardenedGitArgs(['status','--porcelain=v1','-z','--untracked-files=all']))
 if(statusRes.code!==0){
  throw Error(sanitizeGitError(statusRes.stderr,statusRes.timedOut))
 }
 const {counts:uncommitted,changes,changesTruncated}=parseStatusEntries(statusRes.stdout)

 const remoteRef=`refs/remotes/origin/${branch}`
 const refRes=await run(['rev-parse','--verify','--quiet',`${remoteRef}^{commit}`])
 const hasUpstreamRef=refRes.code===0&&Boolean(refRes.stdout.trim())
 const isFirstPush=!hasUpstreamRef

 let commitsToPush=0
 let behindCount=0
 let recentCommits:GitPushCommit[]=[]

 if(hasUpstreamRef){
  const aheadRes=await run(['rev-list','--count',`${remoteRef}..${headSha}`])
  if(aheadRes.code===0){
   commitsToPush=Number.parseInt(aheadRes.stdout.trim(),10)||0
  }
  const behindRes=await run(['rev-list','--count',`${headSha}..${remoteRef}`])
  if(behindRes.code===0){
   behindCount=Number.parseInt(behindRes.stdout.trim(),10)||0
  }
  if(commitsToPush>0){
   const logRes=await run(buildHardenedGitArgs([
    'log',
    '-n',String(MAX_PREVIEW_COMMITS),
    '--format=%H%x00%h%x00%s%x00%cI%x1e',
    `${remoteRef}..${headSha}`,
   ]))
   if(logRes.code===0)recentCommits=parseCommitLog(logRes.stdout)
  }
 }else{
  const aheadRes=await run(['rev-list','--count',headSha,'--not','--remotes=origin'])
  if(aheadRes.code===0){
   commitsToPush=Number.parseInt(aheadRes.stdout.trim(),10)||0
  }
  const logRes=await run(buildHardenedGitArgs([
   'log',
   '-n',String(MAX_PREVIEW_COMMITS),
   '--format=%H%x00%h%x00%s%x00%cI%x1e',
   headSha,
   '--not',
   '--remotes=origin',
  ]))
  if(logRes.code===0)recentCommits=parseCommitLog(logRes.stdout)
 }

 const sshCmdRes=await run(['config','--get','core.sshCommand'])
 const hasCustomSshCommand=sshCmdRes.code===0&&Boolean(sshCmdRes.stdout.trim())

 return {
  canonicalRoot:canonicalTop,
  remote,
  branch,
  headSha,
  shortSha,
  isFirstPush,
  hasUpstreamRef,
  commitsToPush,
  behindCount,
  recentCommits,
  uncommitted,
  changes,
  changesTruncated,
  hasCustomSshCommand,
 }
}

export async function previewGitPush(
 projectId:string,
 projectPath:string,
 deps:GitPushDeps={},
):Promise<GitPushPreview>{
 const inspected=await inspectRepoForPush(projectPath,deps)
 const activeWork=Boolean(deps.isManagedWorkActive?.(projectId))
 let blockedReason:string|undefined
 if(activeWork){
  blockedReason='Wait for active runs and manager sessions in this project to finish before pushing.'
 }else if(inspected.uncommitted.conflicted>0){
  blockedReason='Resolve merge conflicts and commit the result before pushing.'
 }else if(!inspected.isFirstPush&&inspected.behindCount>0){
  blockedReason=inspected.commitsToPush>0
   ?`Branch has diverged from origin/${inspected.branch}. Pull or rebase locally before pushing (force push is disabled).`
   :`origin/${inspected.branch} has newer commits. Pull locally before pushing.`
 }else if(!inspected.isFirstPush&&inspected.commitsToPush===0){
  blockedReason=inspected.uncommitted.total>0
   ?'Commit your changes below, then push.'
   :`Already up to date with origin/${inspected.branch}. Commit changes locally before pushing.`
 }

 return {
  project:projectId,
  repo:inspected.remote.slug,
  owner:inspected.remote.owner,
  repoName:inspected.remote.repo,
  webUrl:inspected.remote.webUrl,
  transport:inspected.remote.transport,
  branch:inspected.branch,
  headSha:inspected.headSha,
  shortSha:inspected.shortSha,
  isFirstPush:inspected.isFirstPush,
  hasUpstreamRef:inspected.hasUpstreamRef,
  commitsToPush:inspected.commitsToPush,
  behindCount:inspected.behindCount,
  recentCommits:inspected.recentCommits,
  uncommitted:inspected.uncommitted,
  changes:inspected.changes,
  changesTruncated:inspected.changesTruncated,
  canPush:!blockedReason,
  ...(blockedReason?{blockedReason}:{}),
  activeWork,
 }
}

export async function executeGitCommit(
 req:GitCommitRequest,
 projectPath:string,
 deps:GitPushDeps={},
):Promise<GitCommitResult>{
 if(!req||typeof req!=='object'){
  throw Error('Invalid commit request.')
 }
 if(req.confirmed!==true){
  throw Error('Explicit confirmation is required before committing.')
 }
 if(typeof req.project!=='string'||!req.project.trim()){
  throw Error('Choose a connected project.')
 }
 if(typeof req.message!=='string'||req.message.includes('\0')){
  throw Error('Commit message is invalid.')
 }
 const message=req.message.replace(/\r\n?/g,'\n').trim()
 if(!message||message.length>500){
  throw Error('Commit message must be between 1 and 500 characters.')
 }
 if(!Array.isArray(req.files)||req.files.length===0){
  throw Error('Select at least one file to commit.')
 }
 if(req.files.length>MAX_PREVIEW_CHANGES){
  throw Error(`You can commit at most ${MAX_PREVIEW_CHANGES} files at a time.`)
 }
 const seen=new Set<string>()
 const files:string[]=[]
 for(const file of req.files){
  if(typeof file!=='string'||!file||file.includes('\0')){
   throw Error('Selected file path is invalid.')
  }
  if(seen.has(file))continue
  seen.add(file)
  files.push(file)
 }
 const expectedSha=validateSha(req.expectedSha)

 if(deps.isManagedWorkActive?.(req.project)){
  throw Error('Wait for active runs and manager sessions in this project to finish before committing.')
 }

 const locks=deps.locks||DEFAULT_PUSH_LOCKS
 const projectLock=`project:${req.project}`
 if(locks.has(projectLock)){
  throw Error('A Git operation is already in progress for this project.')
 }
 locks.add(projectLock)
 let pathLock=''
 try{
  const inspected=await inspectRepoForPush(projectPath,deps)
  const platform=deps.platform||process.platform
  pathLock=`path:${platform==='win32'?inspected.canonicalRoot.toLowerCase():inspected.canonicalRoot}`
  if(locks.has(pathLock)){
   throw Error('A Git operation is already in progress for this repository.')
  }
  locks.add(pathLock)

  if(deps.isManagedWorkActive?.(req.project)){
   throw Error('Wait for active runs and manager sessions in this project to finish before committing.')
  }
  if(inspected.headSha!==expectedSha){
   throw Error('Repository state changed since preview. Refresh the preview and confirm again.')
  }

  const changeMap=new Map(inspected.changes.map(c=>[c.path,c]))
  const stageSeen=new Set<string>()
  const stagePaths:string[]=[]
  const addStagePath=(p:string)=>{
   if(!stageSeen.has(p)){
    stageSeen.add(p)
    stagePaths.push(p)
   }
  }
  for(const file of files){
   const entry=changeMap.get(file)
   if(!entry){
    throw Error('One or more selected files are not in the current list of changes. Refresh the preview and try again.')
   }
   if(entry.sensitive||isSensitivePath(file)||(entry.origPath?isSensitivePath(entry.origPath):false)){
    throw Error('Secret-like files cannot be committed from Studio.')
   }
   if(isConflictedStatus(entry.status)){
    throw Error('Resolve merge conflicts before committing.')
   }
   if(entry.origPath&&entry.status.includes('R')){
    addStagePath(entry.origPath)
   }
   addStagePath(file)
  }

  const execGit=deps.execGit||defaultGitRunner
  const env=buildGitEnv(inspected.hasCustomSshCommand)
  const addArgs=buildHardenedGitArgs(
   [
    '--literal-pathspecs',
    'add','-A','--',
    ...stagePaths,
   ],
   {disableHooks:true,platform},
  )
  const addRes=await execGit(addArgs,{
   cwd:inspected.canonicalRoot,
   timeoutMs:PUSH_TIMEOUT_MS,
   env,
  })
  if(addRes.code!==0){
   const combined=[addRes.stderr,addRes.stdout].filter(Boolean).join('\n')
   throw Error(sanitizeGitError(combined,addRes.timedOut))
  }

  const commitArgs=buildHardenedGitArgs(
   [
    '--literal-pathspecs',
    'commit','--no-verify','--only','-m',message,'--',
    ...stagePaths,
   ],
   {disableHooks:true,platform},
  )
  const commitRes=await execGit(commitArgs,{
   cwd:inspected.canonicalRoot,
   timeoutMs:PUSH_TIMEOUT_MS,
   env,
  })
  if(commitRes.code!==0){
   const combined=[commitRes.stderr,commitRes.stdout].filter(Boolean).join('\n')
   throw Error(sanitizeGitError(combined,commitRes.timedOut))
  }

  const revRes=await execGit(['rev-parse','HEAD'],{
   cwd:inspected.canonicalRoot,
   timeoutMs:INSPECT_TIMEOUT_MS,
   env,
  })
  if(revRes.code!==0||!revRes.stdout.trim()){
   const combined=[revRes.stderr,revRes.stdout].filter(Boolean).join('\n')
   throw Error(sanitizeGitError(combined,revRes.timedOut))
  }
  const sha=validateSha(stripTrailingNewline(revRes.stdout))
  const shortSha=sha.slice(0,7)
  const count=files.length
  return {
   ok:true,
   sha,
   shortSha,
   summary:`Committed ${count} ${count===1?'file':'files'} as ${shortSha}.`,
  }
 }finally{
  if(pathLock)locks.delete(pathLock)
  locks.delete(projectLock)
 }
}

export async function executeGitPush(
 req:GitPushRequest,
 projectPath:string,
 deps:GitPushDeps={},
):Promise<GitPushResult>{
 if(!req||typeof req!=='object'){
  throw Error('Invalid push request.')
 }
 if(req.confirmed!==true){
  throw Error('Explicit confirmation is required before pushing to GitHub.')
 }
 if(typeof req.project!=='string'||!req.project.trim()){
  throw Error('Choose a connected project.')
 }
 if(typeof req.expectedRepo!=='string'||!req.expectedRepo.trim()){
  throw Error('Preview the repository before pushing.')
 }
 const expectedBranch=validateBranchName(req.expectedBranch)
 const expectedSha=validateSha(req.expectedSha)

 if(deps.isManagedWorkActive?.(req.project)){
  throw Error('Wait for active runs and manager sessions in this project to finish before pushing.')
 }

 const locks=deps.locks||DEFAULT_PUSH_LOCKS
 const projectLock=`project:${req.project}`
 if(locks.has(projectLock)){
  throw Error('A push is already in progress for this project.')
 }
 locks.add(projectLock)
 let pathLock=''
 try{
  const inspected=await inspectRepoForPush(projectPath,deps)
  const platform=deps.platform||process.platform
  pathLock=`path:${platform==='win32'?inspected.canonicalRoot.toLowerCase():inspected.canonicalRoot}`
  if(locks.has(pathLock)){
   throw Error('A push is already in progress for this repository.')
  }
  locks.add(pathLock)

  if(deps.isManagedWorkActive?.(req.project)){
   throw Error('Wait for active runs and manager sessions in this project to finish before pushing.')
  }
  if(inspected.uncommitted.conflicted>0){
   throw Error('Resolve merge conflicts and commit the result before pushing.')
  }
  if(
   inspected.remote.slug!==req.expectedRepo||
   inspected.branch!==expectedBranch||
   inspected.headSha!==expectedSha
  ){
   throw Error('Repository state changed since preview. Refresh the preview and confirm again.')
  }
  if(!inspected.isFirstPush&&inspected.behindCount>0){
   throw Error(
    inspected.commitsToPush>0
     ?`Branch has diverged from origin/${inspected.branch}. Pull or rebase locally before pushing (force push is disabled).`
     :`origin/${inspected.branch} has newer commits. Pull locally before pushing.`,
   )
  }

  const execGit=deps.execGit||defaultGitRunner
  const env=buildGitEnv(inspected.hasCustomSshCommand)
  const pushArgs=buildPushArgs(inspected.branch,inspected.headSha,platform)
  const pushRes=await execGit(pushArgs,{
   cwd:inspected.canonicalRoot,
   timeoutMs:PUSH_TIMEOUT_MS,
   env,
  })
  if(pushRes.code!==0){
   const combined=[pushRes.stderr,pushRes.stdout].filter(Boolean).join('\n')
   throw Error(sanitizeGitError(combined,pushRes.timedOut))
  }
  const parsed=parsePushPorcelain(pushRes.stdout,inspected.branch)
  return {
   ok:true,
   repo:inspected.remote.slug,
   branch:inspected.branch,
   sha:inspected.headSha,
   shortSha:inspected.shortSha,
   commitUrl:`${inspected.remote.webUrl}/commit/${inspected.headSha}`,
   status:parsed.status,
   summary:parsed.summary,
  }
 }finally{
  if(pathLock)locks.delete(pathLock)
  locks.delete(projectLock)
 }
}
