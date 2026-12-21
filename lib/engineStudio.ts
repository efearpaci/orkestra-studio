import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {lstat,mkdir,open,readdir,realpath,rename,rm,type FileHandle} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {basename,dirname,isAbsolute,join,resolve} from 'node:path'
import {promisify} from 'node:util'
import {windows} from './platform'
import type {Effort,Mode,Run,Status,Usage} from './types'

const execFileAsync=promisify(execFile)

export const ENGINE_PLAN_VERSION=1
export const DEFAULT_WALL_MS=1_200_000
export const DEFAULT_SUBMIT_TIMEOUT_MS=15_000
export const MAX_EVENTS=60
export const MAX_EVENT_CHARS=160
export const MAX_REPORT_CHARS=4_500
export const MAX_EXTERNAL_REPORT_CHARS=5_000
export const MAX_DIFF_CHARS=200_000
export const MAX_WARN_CHARS=900
export const MAX_FILES=200
export const MAX_FILE_PATH_CHARS=240
export const MAX_SCAN_DIRS=500
export const MAX_EXTERNAL_JOBS=200
export const MAX_ACTIVE_POLL=50
export const MAX_CACHE_ENTRIES=1_000
export const RECEIPT_GRACE_MS=5_000

const MAX_REGISTRY_BYTES=1024*1024
const MAX_PLAN_BYTES=256*1024
const MAX_PROGRESS_BYTES=2*1024*1024
const MAX_RECEIPT_BYTES=512*1024
const MAX_EVENTS_BYTES=512*1024
const MAX_SUBMIT_BUFFER=16*1024
const MAX_SUBMIT_STDOUT_CHARS=4_096
const MAX_REDACT_INPUT=250_000

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HEX_HASH_RE=/^[a-fA-F0-9]{7,64}$/
const CTRL_TEST_RE=/[\x00-\x1f\x7f]/
const CTRL_REPLACE_RE=/[\x00-\x1f\x7f]/g
const SAFE_SHORT_TOKEN_RE=/^[a-zA-Z0-9_.:-]{1,48}$/
const WIN_ABS_RE=/^(?:[a-zA-Z]:[\\/]|\\\\)/

const VALID_STATUSES=new Set<Status>(['queued','running','success','failed','cancelled','interrupted'])
const TERMINAL_STATUSES=new Set<Status>(['success','failed','cancelled','interrupted'])
const VALID_EFFORTS=new Set<Effort>(['low','medium','high','xhigh'])
const VALID_MODES=new Set<Mode>(['plan','edit'])
const O_NOFOLLOW=constants.O_NOFOLLOW??0

const PRIVATE_EVENT_KEYS=new Set([
 'brief','instructions','diff','prompt','cwd','workspaceroot','checks','content','stdout','stderr',
 'apikey','api_key','token','secret','password','passwd','authorization','cookie','credential','privatekey','private_key',
])

const SECRET_PATTERNS:ReadonlyArray<readonly [RegExp,string]>=[
 [/-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----|$)/g,'[redacted]'],
 [/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,})\b/g,'[redacted]'],
 [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,'[redacted]'],
 [/(\b(?:Authorization\s*:\s*)?(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi,'$1[redacted]'],
 [/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]{1,64}:)[^/\s@]{1,128}(@)/gi,'$1[redacted]$2'],
 [/(\b(?:api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key|secret|token|password|passwd|authorization)\b["']?\s*[:=]\s*["']?)(?!(?:Bearer|Basic)\s+\[redacted\])[^\s"',;}{]{4,}/gi,'$1[redacted]'],
]

export type EngineCheck={path:string;contains:string}
export type EngineAssignment={
 id:string
 name:string
 instructions:string
 mode:'plan'|'edit'
 effort:'medium'|'high'|'xhigh'
 verify?:boolean
 checks?:EngineCheck[]
}
export type EnginePlan={
 version:1
 jobId?:string
 workspaceRoot:string
 wallMs?:number
 tokenBudget?:number
 assignments:EngineAssignment[]
}
export type EngineReceiptAssignment={
 id:string
 status:string
 tokens:number
 summary:string
 files:string[]
 hash?:string
}
export type EngineReceipt={
 jobId:string
 status:'success'|'failed'|'cancelled'|'interrupted'
 tokens:number
 retriesUsed:number
 summary:string
 assignments:EngineReceiptAssignment[]
 started:number
 ended:number
}
export type TrackedEngineJob={
 runId:string
 jobId:string
 projectId:string
 submittedAt:number
 completed:boolean
 cancelRequested?:boolean
 receiptSeen?:boolean
 terminalSeenAt?:number
}
export type EngineProjectRef={id:string;name:string;path:string}
export type EnginePollUpdate={
 runId:string
 jobId:string
 changed:boolean
 becameTerminal:boolean
 statusChanged:boolean
 receiptSeen:boolean
 completed:boolean
}
export type EngineCancelResult='requested'|'pending'|'missing'

export type EngineStudioOptions={
 registryPath:string
 planDir:string
 cliPath:string
 env?:NodeJS.ProcessEnv
 submitTimeoutMs?:number
 wallMs?:number
 tokenBudget?:number
 maxScanDirs?:number
 maxExternalJobs?:number
 receiptGraceMs?:number
 now?:()=>number
 execSubmit?:(execPath:string,args:string[],timeoutMs:number,env:NodeJS.ProcessEnv)=>Promise<{stdout:string;stderr:string}>
}

type FileReadResult={text:string;mtimeMs:number;size:number;ino:number}
type ParsedPlan={jobId?:string;workspaceRoot?:string;assignmentIds:string[];firstName?:string}
type ParsedProgress={
 id?:string
 name?:string
 model?:string
 effort?:Effort
 mode?:Mode
 status?:Status
 start?:number
 end?:number|null
 usage?:Usage
 hasUsage:boolean
 events:string[]
 report?:string
 files:string[]
 diff?:string
 warn?:string
 lastActivity?:number
 validation?:{state:string;summary:string;attempts:number;hash?:string}
 cwd?:string
}
type ExternalCacheEntry={
 key:string
 projectKey:string
 run:Run
 completed:boolean
 linkedIds:string[]
}

export function isUuid(value:unknown):value is string{
 return typeof value==='string'&&UUID_RE.test(value)
}

function isRecord(value:unknown):value is Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value)
}

function isAbsPath(raw:string):boolean{
 if(!raw||CTRL_TEST_RE.test(raw))return false
 if(!isAbsolute(raw))return false
 return !windows||WIN_ABS_RE.test(raw)
}

function normPath(p:string):string{
 const abs=resolve(p)
 return windows?abs.toLowerCase():abs
}

function toNonNegInt(value:unknown):number{
 return typeof value==='number'&&Number.isFinite(value)&&value>=0?Math.trunc(value):0
}

function toPosMs(value:unknown):number|undefined{
 return typeof value==='number'&&Number.isFinite(value)&&value>0?Math.trunc(value):undefined
}

function isTerminal(status:Status):boolean{
 return TERMINAL_STATUSES.has(status)
}

export function redactText(raw:string,maxChars:number):string{
 let out=raw.length>MAX_REDACT_INPUT?raw.slice(0,MAX_REDACT_INPUT):raw
 for(const [re,rep] of SECRET_PATTERNS)out=out.replace(re,rep)
 return out.length>maxChars?out.slice(0,maxChars):out
}

function sanitizeLine(raw:string,maxChars:number):string{
 const cleaned=redactText(raw.replace(CTRL_REPLACE_RE,' ').replace(/\s+/g,' ').trim(),maxChars)
 return cleaned.trim()
}

function sanitizeName(raw:unknown,fallback:string):string{
 if(typeof raw!=='string')return fallback
 const s=sanitizeLine(raw,80)
 return s||fallback
}

function sanitizeProjectLabel(raw:unknown):string|undefined{
 if(typeof raw!=='string')return undefined
 const trimmed=raw.trim()
 if(!trimmed||trimmed==='.'||trimmed==='..'||trimmed.length>64)return undefined
 if(/[\x00-\x1f\x7f/\\]/.test(trimmed)||/^[a-zA-Z]:$/.test(trimmed))return undefined
 const cleaned=sanitizeLine(trimmed,64)
 if(!cleaned||cleaned==='.'||cleaned==='..'||/[/\\]/.test(cleaned)||/^[a-zA-Z]:$/.test(cleaned))return undefined
 return cleaned
}

function sanitizeFiles(raw:unknown):string[]{
 if(!Array.isArray(raw))return []
 const seen=new Set<string>()
 const out:string[]=[]
 for(const item of raw){
  if(out.length>=MAX_FILES)break
  if(typeof item!=='string')continue
  const trimmed=item.trim()
  if(!trimmed||trimmed.length>MAX_FILE_PATH_CHARS||CTRL_TEST_RE.test(trimmed))continue
  if(trimmed.startsWith('/')||trimmed.startsWith('\\')||/^[a-zA-Z]:/.test(trimmed))continue
  const normalized=trimmed.replace(/\\/g,'/')
  const parts=normalized.split('/')
  if(!parts.length||parts.some(p=>!p||p==='.'||p==='..'))continue
  const safe=redactText(normalized,MAX_FILE_PATH_CHARS)
  if(!safe||seen.has(safe))continue
  seen.add(safe)
  out.push(safe)
 }
 return out
}

function sanitizeUsage(raw:unknown):{usage:Usage;hasUsage:boolean}{
 if(!isRecord(raw))return {usage:{input:0,output:0,thinking:0,cached:0,total:0},hasUsage:false}
 const has=
  (typeof raw.input==='number'&&Number.isFinite(raw.input))||
  (typeof raw.output==='number'&&Number.isFinite(raw.output))||
  (typeof raw.thinking==='number'&&Number.isFinite(raw.thinking))||
  (typeof raw.cached==='number'&&Number.isFinite(raw.cached))||
  (typeof raw.total==='number'&&Number.isFinite(raw.total))
 if(!has)return {usage:{input:0,output:0,thinking:0,cached:0,total:0},hasUsage:false}
 const input=toNonNegInt(raw.input)
 const output=toNonNegInt(raw.output)
 const thinking=toNonNegInt(raw.thinking)
 const cached=toNonNegInt(raw.cached)
 const total=typeof raw.total==='number'&&Number.isFinite(raw.total)&&raw.total>=0?Math.trunc(raw.total):input+output
 return {usage:{input,output,thinking,cached,total},hasUsage:true}
}

function sanitizeValidation(raw:unknown):Run['validation']|undefined{
 if(!isRecord(raw))return undefined
 const state=typeof raw.state==='string'?sanitizeLine(raw.state,32):''
 if(!state)return undefined
 const summary=typeof raw.summary==='string'?sanitizeLine(raw.summary,MAX_WARN_CHARS):''
 const attempts=toNonNegInt(raw.attempts)
 const hash=typeof raw.hash==='string'&&HEX_HASH_RE.test(raw.hash.trim())?raw.hash.trim().toLowerCase():undefined
 return hash?{state,summary,attempts,hash}:{state,summary,attempts}
}

function sanitizeEventsArray(raw:unknown):string[]{
 if(!Array.isArray(raw))return []
 const out:string[]=[]
 for(const item of raw){
  if(typeof item!=='string')continue
  const line=sanitizeLine(item,MAX_EVENT_CHARS)
  if(line)out.push(line)
 }
 return out.length>MAX_EVENTS?out.slice(out.length-MAX_EVENTS):out
}

function formatEventLine(obj:unknown):string|undefined{
 if(typeof obj==='string'){
  const s=sanitizeLine(obj,MAX_EVENT_CHARS)
  return s||undefined
 }
 if(!isRecord(obj))return undefined
 const pickShort=(key:string):string|undefined=>{
  const v=obj[key]
  if(typeof v!=='string'||PRIVATE_EVENT_KEYS.has(key.toLowerCase()))return undefined
  const t=v.trim()
  return SAFE_SHORT_TOKEN_RE.test(t)?t:undefined
 }
 const pickMsg=(keys:readonly string[]):string|undefined=>{
  for(const key of keys){
   if(PRIVATE_EVENT_KEYS.has(key.toLowerCase()))continue
   const v=obj[key]
   if(typeof v==='string'){
    const s=sanitizeLine(v,120)
    if(s)return s
   }
  }
  return undefined
 }
 const msg=pickMsg(['label','message','summary','text'])
 if(msg){
  return sanitizeLine(msg,MAX_EVENT_CHARS)||undefined
 }
 const parts:string[]=[]
 for(const key of ['event','type','phase','tool','name','state','status']){
  const tok=pickShort(key)
  if(tok&&!parts.includes(tok))parts.push(tok)
 }
 if(!parts.length)return undefined
 return sanitizeLine(parts.join(' '),MAX_EVENT_CHARS)||undefined
}

export function parseEventsNdjson(text:string):string[]{
 const cleaned=text.startsWith('\uFEFF')?text.slice(1):text
 const out:string[]=[]
 for(const rawLine of cleaned.split(/\r?\n/)){
  const line=rawLine.trim()
  if(!line)continue
  let parsed:unknown
  try{parsed=JSON.parse(line)}catch{continue}
  const label=formatEventLine(parsed)
  if(!label)continue
  if(out.at(-1)!==label)out.push(label)
 }
 return out.length>MAX_EVENTS?out.slice(out.length-MAX_EVENTS):out
}

function mergeEventLists(progressEvents:string[],ndjsonEvents:string[]):string[]{
 if(!progressEvents.length)return ndjsonEvents.slice(-MAX_EVENTS)
 if(!ndjsonEvents.length)return progressEvents.slice(-MAX_EVENTS)
 const merged=[...progressEvents]
 const seen=new Set(progressEvents.slice(-20))
 for(const ev of ndjsonEvents){
  if(seen.has(ev))continue
  if(merged.at(-1)!==ev){
   merged.push(ev)
   seen.add(ev)
  }
 }
 return merged.length>MAX_EVENTS?merged.slice(merged.length-MAX_EVENTS):merged
}

export function resolveJobsRoot(env:NodeJS.ProcessEnv=process.env):string{
 const raw=env.ORKESTRA_JOBS
 if(raw===undefined||raw.trim()==='')return join(homedir(),'.orkestra','jobs')
 const trimmed=raw.trim()
 if(!isAbsPath(trimmed))throw Error('ORKESTRA_JOBS must be an absolute path.')
 return resolve(trimmed)
}

export function buildEnginePlan(
 run:Pick<Run,'id'|'name'|'brief'|'model'|'effort'|'mode'|'verify'>,
 workspaceRoot:string,
 options?:{wallMs?:number;tokenBudget?:number},
):EnginePlan{
 if(run.model!=='helium')throw Error('Only Helium runs may be submitted to the engine.')
 if(!isUuid(run.id))throw Error('Run ID must be a valid UUID.')
 if(!isAbsPath(workspaceRoot))throw Error('Workspace root must be an absolute path.')
 const absRoot=resolve(workspaceRoot)
 const name=sanitizeLine(run.name,100)
 if(!name)throw Error('Assignment name is required.')
 const instructions=typeof run.brief==='string'?run.brief.trim():''
 if(!instructions)throw Error('Assignment instructions are required.')
 if(!VALID_MODES.has(run.mode))throw Error('Invalid assignment mode.')
 const effort:EngineAssignment['effort']=run.effort==='high'||run.effort==='xhigh'?run.effort:'medium'
 const assignment:EngineAssignment={
  id:run.id,
  name,
  instructions,
  mode:run.mode,
  effort,
  ...(run.verify===true&&run.mode==='edit'?{verify:true}:{}),
 }
 const plan:EnginePlan={
  version:ENGINE_PLAN_VERSION,
  jobId:run.id,
  workspaceRoot:absRoot,
  assignments:[assignment],
 }
 if(typeof options?.wallMs==='number'&&Number.isInteger(options.wallMs)&&options.wallMs>0){
  plan.wallMs=options.wallMs
 }
 if(typeof options?.tokenBudget==='number'&&Number.isInteger(options.tokenBudget)&&options.tokenBudget>0){
  plan.tokenBudget=options.tokenBudget
 }
 return plan
}

function isEnoent(err:unknown):boolean{
 return typeof err==='object'&&err!==null&&(err as NodeJS.ErrnoException).code==='ENOENT'
}

async function openConfinedJobDir(jobsRoot:string,jobId:string):Promise<{dir:string|null;missing:boolean}>{
 if(!isUuid(jobId))return {dir:null,missing:true}
 let rootStat
 try{rootStat=await lstat(jobsRoot)}catch(err){return {dir:null,missing:isEnoent(err)}}
 if(rootStat.isSymbolicLink()||!rootStat.isDirectory())return {dir:null,missing:false}
 let realRoot:string
 try{realRoot=await realpath(jobsRoot)}catch(err){return {dir:null,missing:isEnoent(err)}}
 const candidate=join(realRoot,jobId)
 let st
 try{st=await lstat(candidate)}catch(err){return {dir:null,missing:isEnoent(err)}}
 if(st.isSymbolicLink()||!st.isDirectory())return {dir:null,missing:false}
 let realDir:string
 try{realDir=await realpath(candidate)}catch(err){return {dir:null,missing:isEnoent(err)}}
 const parentMatch=normPath(dirname(realDir))===normPath(realRoot)
 const baseMatch=windows?basename(realDir).toLowerCase()===jobId.toLowerCase():basename(realDir)===jobId
 if(!parentMatch||!baseMatch)return {dir:null,missing:false}
 return {dir:realDir,missing:false}
}

async function readChunk(fh:FileHandle,position:number,length:number):Promise<Buffer>{
 if(length<=0)return Buffer.alloc(0)
 const buf=Buffer.allocUnsafe(length)
 let offset=0
 while(offset<length){
  const {bytesRead}=await fh.read(buf,offset,length-offset,position+offset)
  if(bytesRead===0)break
  offset+=bytesRead
 }
 return offset===length?buf:buf.subarray(0,offset)
}

async function readConfinedFile(
 jobDir:string,
 filename:'plan.json'|'progress.json'|'receipt.json'|'events.ndjson',
 maxBytes:number,
 tail=false,
):Promise<FileReadResult|null>{
 const full=join(jobDir,filename)
 let st
 try{st=await lstat(full)}catch{return null}
 if(st.isSymbolicLink()||!st.isFile())return null
 let fh:FileHandle|undefined
 try{
  fh=await open(full,constants.O_RDONLY|O_NOFOLLOW)
  const fst=await fh.stat()
  if(!fst.isFile())return null
  let text:string
  if(tail&&fst.size>maxBytes){
   const buf=await readChunk(fh,fst.size-maxBytes,maxBytes)
   const raw=buf.toString('utf8')
   const firstNl=raw.indexOf('\n')
   text=firstNl>=0?raw.slice(firstNl+1):raw
  }else{
   const buf=await readChunk(fh,0,Math.min(fst.size,maxBytes))
   text=buf.toString('utf8')
  }
  return {text,mtimeMs:fst.mtimeMs,size:fst.size,ino:fst.ino}
 }catch{
  return null
 }finally{
  if(fh)await fh.close().catch(()=>{})
 }
}

async function readSafeRegularFile(filePath:string,maxBytes:number):Promise<string|null>{
 let st
 try{st=await lstat(filePath)}catch{return null}
 if(st.isSymbolicLink()||!st.isFile())return null
 let fh:FileHandle|undefined
 try{
  fh=await open(filePath,constants.O_RDONLY|O_NOFOLLOW)
  const fst=await fh.stat()
  if(!fst.isFile())return null
  const buf=await readChunk(fh,0,Math.min(fst.size,maxBytes))
  return buf.toString('utf8')
 }catch{
  return null
 }finally{
  if(fh)await fh.close().catch(()=>{})
 }
}

const TRANSIENT_RENAME_CODES=new Set(['EPERM','EBUSY','EACCES'])

export type RetryRenameOptions={
 attempts?:number
 baseDelayMs?:number
 delay?:(ms:number)=>Promise<void>
}

export async function retryTransientRename<T>(
 fn:()=>Promise<T>,
 options?:RetryRenameOptions,
):Promise<T>{
 const attempts=Math.max(1,Math.trunc(options?.attempts??5))
 const baseDelayMs=Math.max(0,options?.baseDelayMs??15)
 const sleep=options?.delay??(ms=>new Promise<void>(r=>setTimeout(r,ms)))
 let lastErr:unknown
 for(let i=0;i<attempts;i++){
  try{
   return await fn()
  }catch(err){
   lastErr=err
   const code=typeof err==='object'&&err!==null?(err as NodeJS.ErrnoException).code:undefined
   if(i<attempts-1&&code&&TRANSIENT_RENAME_CODES.has(code)){
    await sleep(baseDelayMs*(i+1))
    continue
   }
   throw err
  }
 }
 throw lastErr
}

export async function atomicWritePrivateFile(
 targetPath:string,
 content:string,
 options?:RetryRenameOptions&{renameImpl?:(oldPath:string,newPath:string)=>Promise<void>},
):Promise<void>{
 const dir=dirname(targetPath)
 await mkdir(dir,{recursive:true,mode:0o700})
 const dirStat=await lstat(dir)
 if(dirStat.isSymbolicLink()||!dirStat.isDirectory())throw Error('Tracking directory must not be a symlink.')
 const existing=await lstat(targetPath).catch(()=>null)
 if(existing&&(existing.isSymbolicLink()||!existing.isFile()))throw Error('Tracking file must not be a symlink.')
 const tmp=join(dir,`.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`)
 const renameFn=options?.renameImpl??rename
 let fh:FileHandle|undefined
 try{
  fh=await open(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|O_NOFOLLOW,0o600)
  await fh.writeFile(content,'utf8')
  await fh.sync()
  await fh.close()
  fh=undefined
  await retryTransientRename(()=>renameFn(tmp,targetPath),options)
 }catch(err){
  if(fh)await fh.close().catch(()=>{})
  await rm(tmp,{force:true}).catch(()=>{})
  throw err
 }
}

function parseSubmitJobId(stdout:string):string{
 const trimmed=stdout.trim()
 if(!trimmed||trimmed.length>MAX_SUBMIT_STDOUT_CHARS)throw Error('Engine submit returned invalid output.')
 let parsed:unknown
 try{
  parsed=JSON.parse(trimmed)
 }catch{
  const lines=trimmed.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
  const last=lines.at(-1)
  if(!last)throw Error('Engine submit returned empty output.')
  try{parsed=JSON.parse(last)}catch{throw Error('Engine submit returned non-JSON output.')}
 }
 if(!isRecord(parsed)||!isUuid(parsed.jobId))throw Error('Engine submit did not return a valid job UUID.')
 return parsed.jobId
}

function parsePlan(text:string):ParsedPlan|null{
 let parsed:unknown
 try{parsed=JSON.parse(text)}catch{return null}
 if(!isRecord(parsed)||parsed.version!==ENGINE_PLAN_VERSION)return null
 const jobId=isUuid(parsed.jobId)?parsed.jobId:undefined
 const workspaceRoot=typeof parsed.workspaceRoot==='string'&&isAbsPath(parsed.workspaceRoot)?parsed.workspaceRoot:undefined
 const assignmentIds:string[]=[]
 let firstName:string|undefined
 if(Array.isArray(parsed.assignments)){
  for(const item of parsed.assignments.slice(0,50)){
   if(!isRecord(item))continue
   if(typeof item.id==='string'&&item.id.trim()&&item.id.length<=128)assignmentIds.push(item.id.trim())
   if(firstName===undefined&&typeof item.name==='string'){
    const safe=sanitizeLine(item.name,80)
    if(safe)firstName=safe
   }
  }
 }
 return {jobId,workspaceRoot,assignmentIds,firstName}
}

function parseReceipt(text:string,expectedJobId:string):EngineReceipt|null{
 let parsed:unknown
 try{parsed=JSON.parse(text)}catch{return null}
 if(!isRecord(parsed))return null
 if(parsed.jobId!==expectedJobId)return null
 if(typeof parsed.status!=='string'||!TERMINAL_STATUSES.has(parsed.status as Status))return null
 const status=parsed.status as EngineReceipt['status']
 const tokens=toNonNegInt(parsed.tokens)
 const retriesUsed=toNonNegInt(parsed.retriesUsed)
 const summary=typeof parsed.summary==='string'?redactText(parsed.summary,MAX_REPORT_CHARS):''
 const started=toPosMs(parsed.started)??0
 const ended=toPosMs(parsed.ended)??0
 const assignments:EngineReceiptAssignment[]=[]
 if(Array.isArray(parsed.assignments)){
  for(const item of parsed.assignments.slice(0,100)){
   if(!isRecord(item))continue
   const id=typeof item.id==='string'&&item.id.length<=128?sanitizeLine(item.id,128):''
   const aStatus=typeof item.status==='string'?sanitizeLine(item.status,24):'unknown'
   const aTokens=toNonNegInt(item.tokens)
   const aSummary=typeof item.summary==='string'?redactText(item.summary,1000):''
   const files=sanitizeFiles(item.files)
   const hash=typeof item.hash==='string'&&HEX_HASH_RE.test(item.hash.trim())?item.hash.trim().toLowerCase():undefined
   assignments.push({id,status:aStatus,tokens:aTokens,summary:aSummary,files,...(hash?{hash}:{})})
  }
 }
 return {jobId:expectedJobId,status,tokens,retriesUsed,summary,assignments,started,ended}
}

function parseProgress(text:string):ParsedProgress|null{
 let parsed:unknown
 try{parsed=JSON.parse(text)}catch{return null}
 if(!isRecord(parsed))return null
 const id=typeof parsed.id==='string'&&parsed.id.trim()&&parsed.id.length<=128?parsed.id.trim():undefined
 const name=typeof parsed.name==='string'?sanitizeLine(parsed.name,80)||undefined:undefined
 const model=typeof parsed.model==='string'?parsed.model:undefined
 const effort=typeof parsed.effort==='string'&&VALID_EFFORTS.has(parsed.effort as Effort)?parsed.effort as Effort:undefined
 const mode=typeof parsed.mode==='string'&&VALID_MODES.has(parsed.mode as Mode)?parsed.mode as Mode:undefined
 const status=typeof parsed.status==='string'&&VALID_STATUSES.has(parsed.status as Status)?parsed.status as Status:undefined
 const start=toPosMs(parsed.start)
 const end=parsed.end===null?null:toPosMs(parsed.end)
 const {usage,hasUsage}=sanitizeUsage(parsed.usage)
 const events=sanitizeEventsArray(parsed.events)
 const report=typeof parsed.report==='string'?redactText(parsed.report,MAX_EXTERNAL_REPORT_CHARS):undefined
 const files=sanitizeFiles(parsed.files)
 const diff=typeof parsed.diff==='string'?redactText(parsed.diff,MAX_DIFF_CHARS):undefined
 const warn=typeof parsed.warn==='string'?sanitizeLine(parsed.warn,MAX_WARN_CHARS)||undefined:undefined
 const lastActivity=toPosMs(parsed.lastActivity)
 const validation=sanitizeValidation(parsed.validation)
 const cwd=typeof parsed.cwd==='string'&&isAbsPath(parsed.cwd)?parsed.cwd:undefined
 return {id,name,model,effort,mode,status,start,end,usage:hasUsage?usage:undefined,hasUsage,events,report,files,diff,warn,lastActivity,validation,cwd}
}

function mergeUniqueFiles(a:string[],b:string[]):string[]{
 if(!b.length)return a.slice(0,MAX_FILES)
 const seen=new Set(a)
 const out=[...a]
 for(const f of b){
  if(out.length>=MAX_FILES)break
  if(!seen.has(f)){seen.add(f);out.push(f)}
 }
 return out
}

function cloneRun(run:Run):Run{
 return {
  ...run,
  usage:{...run.usage},
  events:[...run.events],
  files:[...run.files],
  ...(run.validation?{validation:{...run.validation}}:{}),
 }
}

function sameRunState(a:string,b:Run):boolean{
 return a===JSON.stringify(b)
}

function applyStudioUpdate(
 target:Run,
 progress:ParsedProgress|null,
 receipt:EngineReceipt|null,
 ndjsonEvents:string[],
 latestMtimeMs:number,
 now:number,
):{changed:boolean;becameTerminal:boolean;statusChanged:boolean}{
 const beforeJson=JSON.stringify(target)
 const prevStatus=target.status
 const wasActive=!isTerminal(prevStatus)

 // Never overwrite original Studio identity/context fields:
 // id, name, project, brief, parent, source, model, effort, mode, cwd, verify.
 if(receipt){
  target.status=receipt.status
 }else if(progress?.status){
  target.status=progress.status
 }

 if(isTerminal(target.status)){
  const nextEnd=
   (receipt&&receipt.ended>0?receipt.ended:undefined)??
   (progress?.end&&progress.end>0?progress.end:undefined)??
   (target.end&&target.end>0?target.end:undefined)??
   now
  target.end=nextEnd
 }else if(progress?.end===null){
  target.end=null
 }

 if(progress?.usage&&progress.hasUsage){
  if(receipt&&receipt.tokens>progress.usage.total){
   target.usage={...progress.usage,total:receipt.tokens}
  }else{
   target.usage={...progress.usage}
  }
 }else if(receipt&&receipt.tokens>=0){
  if(receipt.tokens>target.usage.total){
   target.usage={...target.usage,total:receipt.tokens}
  }
 }

 const mergedEvents=mergeEventLists(progress?.events??[],ndjsonEvents)
 if(mergedEvents.length>0)target.events=mergedEvents

 const receiptFiles=receipt?receipt.assignments.flatMap(a=>a.files):[]
 const nextFiles=mergeUniqueFiles(progress?.files??[],receiptFiles)
 if(nextFiles.length>0)target.files=nextFiles

 if(progress?.diff!==undefined&&(progress.diff.length>0||!target.diff)){
  target.diff=progress.diff
 }

 const reportCandidate=progress?.report?.trim()?progress.report:(receipt?.summary||'')
 if(reportCandidate)target.report=redactText(reportCandidate,MAX_REPORT_CHARS)

 if(progress?.warn)target.warn=progress.warn
 if(progress?.validation)target.validation=progress.validation

 const candidateActivity=Math.max(
  target.lastActivity??0,
  progress?.lastActivity??0,
  progress?.end??0,
  receipt?.ended??0,
  latestMtimeMs>0?Math.trunc(latestMtimeMs):0,
 )
 if(candidateActivity>0)target.lastActivity=candidateActivity

 const changed=!sameRunState(beforeJson,target)
 const becameTerminal=wasActive&&isTerminal(target.status)
 const statusChanged=prevStatus!==target.status
 return {changed,becameTerminal,statusChanged}
}

export async function writeCancelMarker(
 jobId:string,
 env:NodeJS.ProcessEnv=process.env,
):Promise<'requested'|'missing'>{
 if(!isUuid(jobId))return 'missing'
 const jobsRoot=resolveJobsRoot(env)
 const confined=await openConfinedJobDir(jobsRoot,jobId)
 if(!confined.dir){
  if(confined.missing)return 'missing'
  throw Error('Engine job directory is unsafe.')
 }
 const cancelPath=join(confined.dir,'cancel')
 const existing=await lstat(cancelPath).catch(()=>null)
 if(existing){
  if(existing.isSymbolicLink()||!existing.isFile())throw Error('Cancel marker path is unsafe.')
  return 'requested'
 }
 let fh:FileHandle|undefined
 try{
  fh=await open(cancelPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|O_NOFOLLOW,0o600)
  await fh.writeFile(`${Date.now()}\n`,'utf8')
  await fh.sync()
  return 'requested'
 }catch(err){
  if(typeof err==='object'&&err!==null&&(err as NodeJS.ErrnoException).code==='EEXIST'){
   const after=await lstat(cancelPath).catch(()=>null)
   if(after&&!after.isSymbolicLink()&&after.isFile())return 'requested'
   throw Error('Cancel marker path is unsafe.')
  }
  throw err
 }finally{
  if(fh)await fh.close().catch(()=>{})
 }
}

function buildExternalRun(
 jobId:string,
 project:EngineProjectRef,
 plan:ParsedPlan|null,
 progress:ParsedProgress,
 receipt:EngineReceipt|null,
 ndjsonEvents:string[],
 fallbackMtimeMs:number,
):Run{
 const status:Status=receipt?.status??progress.status??'interrupted'
 const start=progress.start??(receipt&&receipt.started>0?receipt.started:undefined)??Math.max(1,Math.trunc(fallbackMtimeMs))
 const end=isTerminal(status)
  ?((receipt&&receipt.ended>0?receipt.ended:undefined)??(progress.end&&progress.end>0?progress.end:undefined)??null)
  :null
 let usage:Usage=progress.usage?{...progress.usage}:{input:0,output:0,thinking:0,cached:0,total:0}
 if(receipt&&receipt.tokens>usage.total){
  usage={...usage,total:receipt.tokens}
 }
 const events=mergeEventLists(progress.events,ndjsonEvents)
 const receiptFiles=receipt?receipt.assignments.flatMap(a=>a.files):[]
 const files=mergeUniqueFiles(progress.files,receiptFiles)
 const reportSource=progress.report?.trim()?progress.report:(receipt?.summary??'')
 const report=redactText(reportSource,MAX_EXTERNAL_REPORT_CHARS)
 const projectLabel=sanitizeProjectLabel(project.name)
 const lastActivity=Math.max(
  progress.lastActivity??0,
  end??0,
  fallbackMtimeMs>0?Math.trunc(fallbackMtimeMs):0,
 )||start
 const name=sanitizeName(progress.name??plan?.firstName,'CLI job')

 // Explicitly omit private fields: brief, cwd, parent; keep diff empty and source external.
 const run:Run={
  id:`ext-job-${jobId}`,
  name,
  project:project.id,
  model:'helium',
  effort:progress.effort??'medium',
  mode:progress.mode??'plan',
  status,
  start,
  end,
  usage,
  events,
  report,
  files,
  diff:'',
  source:'external',
  lastActivity,
  ...(projectLabel?{projectLabel}:{}),
  ...(progress.warn?{warn:progress.warn}:{}),
  ...(progress.validation?{validation:progress.validation}:{}),
 }
 return run
}

async function defaultExecSubmit(
 execPath:string,
 args:string[],
 timeoutMs:number,
 env:NodeJS.ProcessEnv,
):Promise<{stdout:string;stderr:string}>{
 const cwd=args[0]&&isAbsPath(args[0])?dirname(args[0]):homedir()
 const res=await execFileAsync(execPath,args,{
  cwd,
  env,
  timeout:timeoutMs,
  maxBuffer:MAX_SUBMIT_BUFFER,
  windowsHide:true,
 })
 return {stdout:res.stdout,stderr:res.stderr}
}

export function createEngineStudio(options:EngineStudioOptions){
 const registryPath=resolve(options.registryPath)
 const planDir=resolve(options.planDir)
 const cliPath=resolve(options.cliPath)
 const env=options.env??process.env
 const submitTimeoutMs=options.submitTimeoutMs??DEFAULT_SUBMIT_TIMEOUT_MS
 const maxScanDirs=options.maxScanDirs??MAX_SCAN_DIRS
 const maxExternalJobs=options.maxExternalJobs??MAX_EXTERNAL_JOBS
 const receiptGraceMs=options.receiptGraceMs??RECEIPT_GRACE_MS
 const now=options.now??(()=>Date.now())
 const execSubmit=options.execSubmit??defaultExecSubmit

 const trackedByRun=new Map<string,TrackedEngineJob>()
 const trackedByJob=new Map<string,TrackedEngineJob>()
 const submitting=new Set<string>()
 const pendingCancels=new Set<string>()
 const cancelledBeforeTrack=new Set<string>()
 const externalCache=new Map<string,ExternalCacheEntry>()
 let writeChain=Promise.resolve()
 let polling=false

 function setTracked(entry:TrackedEngineJob){
  const prev=trackedByRun.get(entry.runId)
  if(prev&&prev.jobId!==entry.jobId)trackedByJob.delete(prev.jobId)
  trackedByRun.set(entry.runId,entry)
  trackedByJob.set(entry.jobId,entry)
 }

 function serializeRegistry():string{
  const entries=[...trackedByRun.values()].map(e=>({
   runId:e.runId,
   jobId:e.jobId,
   projectId:typeof e.projectId==='string'?e.projectId.slice(0,128):'',
   submittedAt:toNonNegInt(e.submittedAt),
   completed:Boolean(e.completed),
   ...(e.cancelRequested?{cancelRequested:true}:{}),
   ...(e.receiptSeen?{receiptSeen:true}:{}),
   ...(e.terminalSeenAt?{terminalSeenAt:toNonNegInt(e.terminalSeenAt)}:{}),
  }))
  return JSON.stringify({version:1,jobs:entries})
 }

 function persistRegistry():Promise<void>{
  const payload=serializeRegistry()
  const next=writeChain.then(()=>atomicWritePrivateFile(registryPath,payload))
  writeChain=next.then(()=>{},()=>{})
  return next
 }

 async function load():Promise<void>{
  trackedByRun.clear()
  trackedByJob.clear()
  const raw=await readSafeRegularFile(registryPath,MAX_REGISTRY_BYTES)
  if(!raw)return
  let parsed:unknown
  try{parsed=JSON.parse(raw)}catch{return}
  if(!isRecord(parsed)||parsed.version!==1||!Array.isArray(parsed.jobs))return
  for(const item of parsed.jobs.slice(0,2_000)){
   if(!isRecord(item))continue
   // Strictly ignore any path or unknown fields stored on disk.
   if(!isUuid(item.runId)||!isUuid(item.jobId))continue
   const projectId=typeof item.projectId==='string'&&!CTRL_TEST_RE.test(item.projectId)&&item.projectId.length<=128?item.projectId:''
   const entry:TrackedEngineJob={
    runId:item.runId,
    jobId:item.jobId,
    projectId,
    submittedAt:toNonNegInt(item.submittedAt),
    completed:item.completed===true,
    ...(item.cancelRequested===true?{cancelRequested:true}:{}),
    ...(item.receiptSeen===true?{receiptSeen:true}:{}),
    ...(toPosMs(item.terminalSeenAt)?{terminalSeenAt:toPosMs(item.terminalSeenAt)}:{}),
   }
   setTracked(entry)
  }
 }

 function getTrackedJobId(runId:string):string|undefined{
  return trackedByRun.get(runId)?.jobId
 }

 function hasActive():boolean{
  if(submitting.size>0)return true
  for(const entry of trackedByRun.values()){
   if(!entry.completed)return true
  }
  return false
 }

 function wasCancelledBeforeTrack(runId:string):boolean{
  return cancelledBeforeTrack.delete(runId)
 }

 async function findMatchingJobDirByRunId(runId:string):Promise<string|null>{
  if(!isUuid(runId))return null
  let jobsRoot:string
  try{jobsRoot=resolveJobsRoot(env)}catch{return null}
  const confined=await openConfinedJobDir(jobsRoot,runId)
  if(!confined.dir)return null
  const planFile=await readConfinedFile(confined.dir,'plan.json',MAX_PLAN_BYTES)
  const plan=planFile?parsePlan(planFile.text):null
  if(plan&&(plan.jobId===runId||plan.assignmentIds.includes(runId)))return runId
  const receiptFile=await readConfinedFile(confined.dir,'receipt.json',MAX_RECEIPT_BYTES)
  const receipt=receiptFile?parseReceipt(receiptFile.text,runId):null
  if(receipt&&receipt.jobId===runId)return runId
  return null
 }

 async function resolveExistingJob(run:Pick<Run,'id'|'project'|'start'|'status'|'model'>):Promise<string|null>{
  if(run.model!=='helium'||!isUuid(run.id))return null
  const existing=trackedByRun.get(run.id)
  if(existing){
   if(existing.completed&&(run.status==='queued'||run.status==='running')){
    existing.completed=false
    existing.terminalSeenAt=undefined
    await persistRegistry()
   }
   return existing.jobId
  }
  if(run.status!=='queued'&&run.status!=='running')return null
  const found=await findMatchingJobDirByRunId(run.id)
  if(!found)return null
  setTracked({
   runId:run.id,
   jobId:found,
   projectId:run.project,
   submittedAt:toNonNegInt(run.start),
   completed:false,
  })
  await persistRegistry()
  return found
 }

 async function submit(run:Run,workspaceRoot:string):Promise<string>{
  if(run.model!=='helium')throw Error('Only Helium runs may be submitted to the engine.')
  if(!isUuid(run.id))throw Error('Run ID must be a valid UUID.')
  if(submitting.has(run.id))throw Error('Run submission already in progress.')
  const existing=trackedByRun.get(run.id)
  if(existing){
   if(existing.completed&&(run.status==='queued'||run.status==='running')){
    existing.completed=false
    existing.terminalSeenAt=undefined
    await persistRegistry()
   }
   return existing.jobId
  }
  submitting.add(run.id)
  cancelledBeforeTrack.delete(run.id)
  let planFilePath:string|undefined
  try{
   const rootCheck=await lstat(workspaceRoot)
   if(rootCheck.isSymbolicLink()||!rootCheck.isDirectory())throw Error('Project folder is unavailable.')
   const realWorkspace=await realpath(workspaceRoot)
   const plan=buildEnginePlan(run,realWorkspace,{
    wallMs:options.wallMs??DEFAULT_WALL_MS,
    ...(options.tokenBudget&&options.tokenBudget>0?{tokenBudget:options.tokenBudget}:{}),
   })
   planFilePath=join(planDir,`${run.id}.${randomUUID()}.plan.json`)
   await atomicWritePrivateFile(planFilePath,JSON.stringify(plan))
   const childEnv:NodeJS.ProcessEnv={...env}
   const result=await execSubmit(process.execPath,[cliPath,'submit',planFilePath],submitTimeoutMs,childEnv)
   const jobId=parseSubmitJobId(result.stdout)
   const cancelNow=pendingCancels.has(run.id)
   pendingCancels.delete(run.id)
   const entry:TrackedEngineJob={
    runId:run.id,
    jobId,
    projectId:run.project,
    submittedAt:now(),
    completed:false,
    ...(cancelNow?{cancelRequested:true}:{}),
   }
   setTracked(entry)
   await persistRegistry()
   if(cancelNow){
    await writeCancelMarker(jobId,env).catch(()=>{})
   }
   return jobId
  }catch(err){
   if(pendingCancels.has(run.id)){
    pendingCancels.delete(run.id)
    cancelledBeforeTrack.add(run.id)
    const fallback=await findMatchingJobDirByRunId(run.id).catch(()=>null)
    if(fallback)await writeCancelMarker(fallback,env).catch(()=>{})
   }
   throw err
  }finally{
   submitting.delete(run.id)
   if(planFilePath)await rm(planFilePath,{force:true}).catch(()=>{})
  }
 }

 async function cancel(runId:string):Promise<EngineCancelResult>{
  if(!isUuid(runId))return 'missing'
  if(submitting.has(runId)){
   pendingCancels.add(runId)
   return 'pending'
  }
  let entry=trackedByRun.get(runId)
  if(!entry){
   const found=await findMatchingJobDirByRunId(runId)
   if(!found)return 'missing'
   entry={runId,jobId:found,projectId:'',submittedAt:now(),completed:false}
   setTracked(entry)
  }
  const outcome=await writeCancelMarker(entry.jobId,env)
  if(outcome==='missing'){
   entry.completed=true
   await persistRegistry()
   return 'missing'
  }
  entry.cancelRequested=true
  await persistRegistry()
  return 'requested'
 }

 async function pollActive(runs:Run[]):Promise<EnginePollUpdate[]>{
  if(polling)return []
  polling=true
  try{
   let jobsRoot:string
   try{jobsRoot=resolveJobsRoot(env)}catch{return []}
   const updates:EnginePollUpdate[]=[]
   let dirty=false
   let polled=0
   const currentNow=now()
   for(const entry of trackedByRun.values()){
    if(entry.completed)continue
    if(polled>=MAX_ACTIVE_POLL)break
    const target=runs.find(r=>r.id===entry.runId&&r.source==='studio')
    if(!target){
     entry.completed=true
     dirty=true
     continue
    }
    polled++
    const confined=await openConfinedJobDir(jobsRoot,entry.jobId)
    if(!confined.dir){
     if(confined.missing){
      if(target.status==='queued'||target.status==='running'){
       target.status='interrupted'
       target.end=currentNow
       target.lastActivity=currentNow
       target.warn=target.warn||'Engine job folder not found. Inspect the project folder before retrying.'
       entry.completed=true
       dirty=true
       updates.push({
        runId:entry.runId,
        jobId:entry.jobId,
        changed:true,
        becameTerminal:true,
        statusChanged:true,
        receiptSeen:false,
        completed:true,
       })
      }else{
       entry.completed=true
       dirty=true
      }
     }
     continue
    }
    const [progressFile,receiptFile,eventsFile]=await Promise.all([
     readConfinedFile(confined.dir,'progress.json',MAX_PROGRESS_BYTES),
     readConfinedFile(confined.dir,'receipt.json',MAX_RECEIPT_BYTES),
     readConfinedFile(confined.dir,'events.ndjson',MAX_EVENTS_BYTES,true),
    ])
    const progress=progressFile?parseProgress(progressFile.text):null
    const receipt=receiptFile?parseReceipt(receiptFile.text,entry.jobId):null
    const ndjsonEvents=eventsFile?parseEventsNdjson(eventsFile.text):[]
    if(!progress&&!receipt&&!ndjsonEvents.length){
     if(target.status!=='queued'&&target.status!=='running'){
      entry.completed=true
      dirty=true
     }
     continue
    }
    const latestMtimeMs=Math.max(progressFile?.mtimeMs??0,receiptFile?.mtimeMs??0,eventsFile?.mtimeMs??0)
    const applied=applyStudioUpdate(target,progress,receipt,ndjsonEvents,latestMtimeMs,currentNow)
    if(receipt){
     entry.receiptSeen=true
     entry.completed=true
     dirty=true
    }else if(isTerminal(target.status)){
     if(!entry.terminalSeenAt){
      entry.terminalSeenAt=currentNow
      dirty=true
     }else if(currentNow-entry.terminalSeenAt>=receiptGraceMs){
      entry.completed=true
      dirty=true
     }
    }
    if(applied.changed||entry.completed){
     updates.push({
      runId:entry.runId,
      jobId:entry.jobId,
      changed:applied.changed,
      becameTerminal:applied.becameTerminal,
      statusChanged:applied.statusChanged,
      receiptSeen:Boolean(receipt),
      completed:entry.completed,
     })
    }
   }
   if(dirty)await persistRegistry()
   return updates
  }finally{
   polling=false
  }
 }

 async function scanExternal(projects:EngineProjectRef[],studioRunIds:ReadonlySet<string>):Promise<Run[]>{
  if(!projects.length)return []
  let jobsRoot:string
  try{jobsRoot=resolveJobsRoot(env)}catch{return []}
  let rootStat
  try{rootStat=await lstat(jobsRoot)}catch{return []}
  if(rootStat.isSymbolicLink()||!rootStat.isDirectory())return []
  let dirEntries
  try{dirEntries=await readdir(jobsRoot,{withFileTypes:true})}catch{return []}

  // Precompute normalized paths for trusted Studio projects only (never stat disk workspaceRoot).
  const projectMap=new Map<string,EngineProjectRef>()
  for(const p of projects){
   if(!p.path||!isAbsPath(p.path))continue
   projectMap.set(normPath(p.path),p)
   const real=await realpath(p.path).catch(()=>null)
   if(real&&isAbsPath(real))projectMap.set(normPath(real),p)
  }
  if(!projectMap.size)return []

  const candidates:Array<{jobId:string;mtimeMs:number}>=[]
  let inspected=0
  for(const entry of dirEntries){
   if(inspected>=maxScanDirs)break
   if(entry.isSymbolicLink()||!entry.isDirectory())continue
   const jobId=entry.name
   if(!isUuid(jobId))continue
   inspected++
   if(trackedByJob.has(jobId)||studioRunIds.has(jobId)||pendingCancels.has(jobId)||submitting.has(jobId))continue
   const st=await lstat(join(jobsRoot,jobId)).catch(()=>null)
   if(!st||st.isSymbolicLink()||!st.isDirectory())continue
   candidates.push({jobId,mtimeMs:st.mtimeMs})
  }
  candidates.sort((a,b)=>b.mtimeMs-a.mtimeMs||b.jobId.localeCompare(a.jobId))
  const selected=candidates.slice(0,maxExternalJobs)

  const seenIds=new Set<string>()
  const out:Run[]=[]
  for(const item of selected){
   seenIds.add(item.jobId)
   const confined=await openConfinedJobDir(jobsRoot,item.jobId)
   if(!confined.dir)continue
   const [progressMeta,receiptMeta,planMeta,eventsMeta]=await Promise.all([
    lstat(join(confined.dir,'progress.json')).catch(()=>null),
    lstat(join(confined.dir,'receipt.json')).catch(()=>null),
    lstat(join(confined.dir,'plan.json')).catch(()=>null),
    lstat(join(confined.dir,'events.ndjson')).catch(()=>null),
   ])
   if(!progressMeta||progressMeta.isSymbolicLink()||!progressMeta.isFile())continue
   const pKey=`${progressMeta.ino}:${progressMeta.size}:${progressMeta.mtimeMs}`
   const rKey=receiptMeta&&!receiptMeta.isSymbolicLink()&&receiptMeta.isFile()?`${receiptMeta.ino}:${receiptMeta.size}:${receiptMeta.mtimeMs}`:'-'
   const plKey=planMeta&&!planMeta.isSymbolicLink()&&planMeta.isFile()?`${planMeta.ino}:${planMeta.size}:${planMeta.mtimeMs}`:'-'
   const eKey=eventsMeta&&!eventsMeta.isSymbolicLink()&&eventsMeta.isFile()?`${eventsMeta.ino}:${eventsMeta.size}:${eventsMeta.mtimeMs}`:'-'
   const cacheKey=`${pKey}|${rKey}|${plKey}|${eKey}`
   const cached=externalCache.get(item.jobId)
   if(cached&&cached.key===cacheKey){
    const collides=cached.linkedIds.some(lid=>studioRunIds.has(lid)||trackedByRun.has(lid)||submitting.has(lid))
    if(collides){
     externalCache.delete(item.jobId)
     continue
    }
    const matched=projects.find(p=>p.id===cached.run.project)
    if(matched&&cached.projectKey===normPath(matched.path)){
     out.push(cloneRun(cached.run))
     continue
    }
   }

   const [progressFile,planFile,receiptFile,eventsFile]=await Promise.all([
    readConfinedFile(confined.dir,'progress.json',MAX_PROGRESS_BYTES),
    readConfinedFile(confined.dir,'plan.json',MAX_PLAN_BYTES),
    readConfinedFile(confined.dir,'receipt.json',MAX_RECEIPT_BYTES),
    readConfinedFile(confined.dir,'events.ndjson',MAX_EVENTS_BYTES,true),
   ])
   if(!progressFile)continue
   const progress=parseProgress(progressFile.text)
   if(!progress)continue
   const plan=planFile?parsePlan(planFile.text):null
   const receipt=receiptFile?parseReceipt(receiptFile.text,item.jobId):null

   // Skip any job belonging to Studio (even if Run.id differs from jobId).
   if(
    (plan?.jobId&&(studioRunIds.has(plan.jobId)||trackedByRun.has(plan.jobId)||submitting.has(plan.jobId)))||
    (progress.id&&(studioRunIds.has(progress.id)||trackedByRun.has(progress.id)||submitting.has(progress.id)))||
    (plan&&plan.assignmentIds.some(aid=>studioRunIds.has(aid)||trackedByRun.has(aid)||submitting.has(aid)))
   ){
    externalCache.delete(item.jobId)
    continue
   }

   const wsRaw=plan?.workspaceRoot??progress.cwd
   if(!wsRaw||!isAbsPath(wsRaw)){
    externalCache.delete(item.jobId)
    continue
   }
   const matched=projectMap.get(normPath(wsRaw))
   if(!matched){
    externalCache.delete(item.jobId)
    continue
   }

   const ndjsonEvents=eventsFile?parseEventsNdjson(eventsFile.text):[]
   const latestMtimeMs=Math.max(progressFile.mtimeMs,receiptFile?.mtimeMs??0,eventsFile?.mtimeMs??0,item.mtimeMs)
   const run=buildExternalRun(item.jobId,matched,plan,progress,receipt,ndjsonEvents,latestMtimeMs)
   const linkedIds:string[]=[]
   if(plan?.jobId)linkedIds.push(plan.jobId)
   if(progress.id)linkedIds.push(progress.id)
   if(plan)for(const aid of plan.assignmentIds)linkedIds.push(aid)
   externalCache.set(item.jobId,{
    key:cacheKey,
    projectKey:normPath(matched.path),
    run:cloneRun(run),
    completed:isTerminal(run.status),
    linkedIds,
   })
   out.push(run)
  }

  for(const key of externalCache.keys()){
   if(!seenIds.has(key))externalCache.delete(key)
  }
  while(externalCache.size>MAX_CACHE_ENTRIES){
   const oldest=externalCache.keys().next().value
   if(oldest===undefined)break
   externalCache.delete(oldest)
  }
  out.sort((a,b)=>b.start-a.start||b.id.localeCompare(a.id))
  return out
 }

 return {
  load,
  submit,
  cancel,
  pollActive,
  scanExternal,
  resolveExistingJob,
  getTrackedJobId,
  hasActive,
  wasCancelledBeforeTrack,
 }
}
