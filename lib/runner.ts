import {windows,python,agy,claude,codex} from './platform'
import {spawn,type ChildProcess} from 'node:child_process'
import {constants} from 'node:fs'
import {lstat,open,readdir,writeFile,rm,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {capture,compare,type Frame} from './changes'
import {parseHelium} from './history'
import {redactSecrets} from './redact'
import {stripClaudeCredentialEnv,verifyClaudeSubscription,type EnvMap} from './team'
import {
 AGY_EFFORTS,
 CODEX_EFFORTS,
 buildAgyModelArg,
 isBelowMinHeliumEffort,
 isEffortValue,
 isHeliumModelId,
 isLegacyOpusLauncher,
 isOpusModelId,
 normalizeEffortToken,
 runModelId,
 runProvider,
 validateCustomModelId,
} from './models'
import {
 MIN_REPAIR_TIME_MS,
 TOTAL_VALIDATION_TIMEOUT_MS,
 buildRepairBrief,
 validateChanges,
 withValidationAttempts,
 type ValidationOptions,
} from './validation'
import type {Provider,Run,Usage} from './types'
export const helium=join(homedir(),windows?'.local/bin/helium.mjs':'.local/bin/helium'), opus=join(homedir(),'.agents/skills/orkestra/opus-worker')
export const logDir=join(homedir(),'.claude/helium/runs')
export const empty=():Usage=>({input:0,output:0,thinking:0,cached:0,total:0})
export const clean=(s:string)=>redactSecrets(s).replace(/((?:api[_-]?key|password|token|secret|authorization)\s*[:=]\s*)[^\n]+/gi,'$1[redacted]')
export function parseOpusUsage(u:Record<string,any>):Usage{
 const cached=u.cache_read_input_tokens||0
 const input=(u.input_tokens||0)+(u.cache_creation_input_tokens||0)
 const output=u.output_tokens||0
 return {input,output,thinking:u.output_tokens_details?.thinking_tokens||0,cached,total:input+output}
}
export const active=new Map<string,{cancel:()=>void}>()
export type ExecuteOptions={
 spawn?:typeof spawn;
 logDir?:string;
 timeoutMs?:number;
 tokenBudget?:number;
 minRepairTimeMs?:number;
 pollIntervalMs?:number;
 validationOptions?:ValidationOptions;
 binaries?:Partial<Record<Provider,string|undefined>>;
 env?:EnvMap;
 supportedEfforts?:readonly string[];
 verifyClaudeAuth?:(claudePath:string,env:NodeJS.ProcessEnv,signal:AbortSignal)=>Promise<{ok:true}|{ok:false;error:string}>;
}
const WORKER_STRIP_COMMON_ENV_KEYS=[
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
] as const
function buildWorkerEnv(sourceEnv:EnvMap,provider:Provider):NodeJS.ProcessEnv{
 const base=provider==='claude'?stripClaudeCredentialEnv(sourceEnv):sourceEnv
 const blocked=new Set<string>(WORKER_STRIP_COMMON_ENV_KEYS)
 if(provider!=='codex')blocked.add('OPENAI_API_KEY')
 if(provider!=='claude'){blocked.add('ANTHROPIC_API_KEY');blocked.add('ANTHROPIC_AUTH_TOKEN')}
 if(provider!=='agy'){blocked.add('GEMINI_API_KEY');blocked.add('GOOGLE_API_KEY')}
 const out:EnvMap={}
 for(const [k,v] of Object.entries(base)){
  if(blocked.has(k.toUpperCase()))continue
  out[k]=v
 }
 out.PYTHONUTF8='1'
 out.NO_COLOR='1'
 return out as NodeJS.ProcessEnv
}
export function buildWorkerCommand(spec:{
 provider:Provider
 modelId:string
 effort:string
 mode:'plan'|'edit'
 cwd:string
 briefFile:string
 briefText:string
 tag:string
 binaries?:Partial<Record<Provider,string|undefined>>
 supportedEfforts?:readonly string[]
}):{
 kind:'helium-launcher'|'opus-launcher'|'codex-direct'|'claude-direct'|'agy-direct'
 cmd:string
 args:string[]
 stdin?:string
 expectedModel?:string
}{
 const {provider,modelId,effort,mode,cwd,briefFile,briefText,tag,binaries}=spec
 const idCheck=validateCustomModelId(modelId,provider)
 if(!idCheck.ok)throw Error(idCheck.error)
 const safeModelId=idCheck.id
 const normEffort=normalizeEffortToken(effort)
 if(normEffort!==''&&!isEffortValue(normEffort))throw Error(`Unsupported worker effort "${effort}".`)
 if(isBelowMinHeliumEffort(safeModelId,normEffort))throw Error('Helium minimum effort is Medium. Low effort is not allowed.')

 if(provider==='agy'&&isHeliumModelId(safeModelId)&&safeModelId.toLowerCase()==='gemini-helium'){
  if(normEffort!=='medium'&&normEffort!=='high'&&normEffort!=='xhigh'){
   throw Error('Gemini Helium workers require Medium, High, or XHigh effort.')
  }
  const baseArgs=['-C',cwd,'-M',mode,'-f',briefFile,'-E',normEffort,'-n',tag]
  const cmd=windows?process.execPath:helium
  return {
   kind:'helium-launcher',
   cmd,
   args:windows?[helium,...baseArgs]:baseArgs,
   expectedModel:`gemini-helium-${normEffort}`,
  }
 }
 if(isLegacyOpusLauncher(provider,safeModelId,normEffort)){
  const baseArgs=['--authorized-for-task','-C',cwd,'-M',mode,'-f',briefFile]
  const cmd=windows?python:opus
  if(!cmd)throw Error('Install Python 3 to launch this worker.')
  return {
   kind:'opus-launcher',
   cmd,
   args:windows?[opus,...baseArgs]:baseArgs,
   expectedModel:'claude-opus-5-5',
  }
 }
 if(provider==='codex'){
  const allowed=spec.supportedEfforts!==undefined?spec.supportedEfforts:CODEX_EFFORTS
  if(normEffort&&!allowed.includes(normEffort)){
   const allowedText=allowed.length?`${allowed.join(', ')} or default`:'default'
   throw Error(`Unsupported Codex effort "${effort}". Supported: ${allowedText}.`)
  }
  const bin=binaries&&'codex' in binaries?binaries.codex:codex
  if(!bin)throw Error('Codex CLI is unavailable. Install the ChatGPT desktop app or Codex CLI and sign in.')
  const effortArgs=normEffort?['-c',`model_reasoning_effort="${normEffort}"`]:[]
  const sandbox=['-c',mode==='edit'?'sandbox_mode="workspace-write"':'sandbox_mode="read-only"']
  return {
   kind:'codex-direct',
   cmd:bin,
   args:['exec','-C',cwd,'--json','--skip-git-repo-check','-m',safeModelId,...effortArgs,'-c','approval_policy="never"',...sandbox,'-'],
   stdin:briefText,
   expectedModel:safeModelId,
  }
 }
 if(provider==='claude'){
  const bin=binaries&&'claude' in binaries?binaries.claude:claude
  if(!bin)throw Error('Claude Code is unavailable. Install Claude Code and run: claude auth login --claudeai')
  const tools=mode==='edit'?'Read,Glob,Grep,Edit,Write':'Read,Glob,Grep'
  const effortArgs=normEffort?['--effort',normEffort]:[]
  return {
   kind:'claude-direct',
   cmd:bin,
   args:[
    '--safe-mode','--setting-sources','',
    '-p','--model',safeModelId,...effortArgs,
    '--output-format','json',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--permission-mode','dontAsk',
    '--tools',tools,
    '--allowedTools',tools,
    '--append-system-prompt','You are a Claude worker managed by Orkestra Studio. Stay inside the project, only touch assigned files. Avoid secrets. No delegation. Report changes and blockers briefly.',
   ],
   stdin:briefText,
   expectedModel:safeModelId,
  }
 }
 if(normEffort&&!(AGY_EFFORTS as readonly string[]).includes(normEffort)){
  throw Error(`Unsupported Antigravity effort "${effort}". Supported: ${AGY_EFFORTS.join(', ')} or default.`)
 }
 const bin=binaries&&'agy' in binaries?binaries.agy:agy
 if(!bin)throw Error('Google Antigravity CLI is unavailable. Install it and run: agy login')
 const agyModel=buildAgyModelArg(safeModelId,normEffort)
 const modeFlags=mode==='edit'?['--mode','accept-edits']:['--mode','plan']
 return {
  kind:'agy-direct',
  cmd:bin,
  args:['-p',briefText,'--model',agyModel,'--output-format','stream-json',...modeFlags],
  expectedModel:agyModel,
 }
}
function parseCodexWorkerOutput(stdout:string):{usage:Usage;report:string;events:string[];error?:string;reportedModel?:string;reportedModels:string[];reportedEffort?:string}{
 const usage=empty()
 const messages:string[]=[]
 const events:string[]=[]
 const reportedModels:string[]=[]
 const seenModels=new Set<string>()
 let error:string|undefined
 let reportedEffort:string|undefined
 const recordModel=(raw:unknown)=>{
  if(typeof raw!=='string')return
  const trimmed=raw.trim()
  if(!trimmed)return
  const key=trimmed.toLowerCase()
  if(seenModels.has(key))return
  seenModels.add(key)
  reportedModels.push(trimmed)
 }
 for(const rawLine of stdout.split(/\r?\n/)){
  const line=rawLine.trim()
  if(!line||line[0]!=='{')continue
  let ev:any
  try{ev=JSON.parse(line)}catch{continue}
  const it=ev.item||{}
  if(ev.type==='turn_context'){
   recordModel(ev.payload?.model??ev.model)
   const ef=ev.payload?.effort??ev.effort
   if(typeof ef==='string'&&ef.trim())reportedEffort=ef.trim()
  }else if(ev.type==='session.configured'||ev.type==='thread.started'||ev.type==='turn.started'){
   recordModel(ev.payload?.model??ev.model)
  }else if(ev.type==='item.completed'){
   if(it.type==='agent_message'&&typeof it.text==='string'&&it.text.trim())messages.push(it.text.trim())
   else if(it.type==='command_execution')events.push(clean(`$ ${it.command||''}${it.exit_code?` (exit ${it.exit_code})`:''}`).slice(0,160))
   else if(it.type==='file_change')events.push(clean('Edited: '+((it.changes||[]).map((c:any)=>c.path).join(', '))).slice(0,160))
   else if(it.type==='error'&&it.message)error=clean(String(it.message)).slice(0,600)
  }else if(ev.type==='turn.completed'){
   recordModel(ev.payload?.model??ev.model)
   if(ev.usage){
    const u=ev.usage
    usage.input+=u.input_tokens||0
    usage.output+=u.output_tokens||0
    usage.cached+=u.cached_input_tokens||0
    usage.thinking+=u.reasoning_output_tokens||0
    usage.total=usage.input+usage.output
   }
  }else if(ev.type==='turn.failed'){
   error=clean(String(ev.error?.message||'Codex turn failed')).slice(0,600)
  }else if(ev.type==='error'&&ev.message){
   error=clean(String(ev.message)).slice(0,600)
  }
 }
 return {
  usage,
  report:clean(messages.join('\n\n')).slice(-4500),
  events:events.slice(-MAX_EVENTS),
  error,
  reportedModel:reportedModels[0],
  reportedModels,
  reportedEffort,
 }
}
function parseAgyDirectOutput(stdout:string,expectedModel:string):{usage:Usage;report:string;files:string[];events:string[];reportedModel?:string;error?:string;denied:string[]}{
 const usage=empty()
 const chunks:string[]=[]
 const files=new Set<string>()
 const events:string[]=[]
 const denied:string[]=[]
 let reportedModel:string|undefined
 let error:string|undefined
 let sawResult=false
 const EDIT_TOOLS=new Set(['edit_file','write_file','write_to_file','replace_file_content','multi_replace_file_content','sed_file','notebook_edit'])
 for(const rawLine of stdout.split(/\r?\n/)){
  const line=rawLine.trim()
  if(!line||line[0]!=='{')continue
  let ev:any
  try{ev=JSON.parse(line)}catch{continue}
  if(ev.event==='init'&&typeof ev.init?.model==='string'){
   reportedModel=ev.init.model
   if(reportedModel!==expectedModel){
    error=`Model mismatch: requested ${expectedModel}, Antigravity started ${reportedModel}.`
   }
  }else if(ev.event==='step_update'){
   const st=ev.step_update||{}
   if(st.step_type==='agent_response'&&st.text_delta)chunks.push(String(st.text_delta))
   else if(st.step_type==='tool'&&st.state==='DONE'){
    const name=String(st.tool_name||'tool')
    events.push(clean(name).slice(0,120))
    const p=st.tool_info?.parameters||{}
    const fp=p.Path||p.TargetFile
    if(typeof fp==='string'&&fp&&EDIT_TOOLS.has(name))files.add(fp)
   }else if(st.step_type==='tool'&&st.state==='ERROR'){
    events.push(clean(`tool error: ${st.tool_name||'tool'}`).slice(0,120))
   }
  }else if(ev.event==='result'&&ev.result){
   sawResult=true
   const res=ev.result
   const u=res.usage||{}
   usage.input=u.input_tokens||0
   usage.output=u.output_tokens||0
   usage.cached=u.cache_read_tokens||0
   usage.thinking=u.thinking_tokens||0
   usage.total=typeof u.total_tokens==='number'&&Number.isFinite(u.total_tokens)?u.total_tokens:usage.input+usage.output
   if(typeof res.response==='string'&&res.response.trim())chunks.push('\n'+res.response.trim())
   if(Array.isArray(res.denied_actions)){
    for(const d of res.denied_actions)denied.push(`DENIED: ${d?.display_name||d?.action||'action'}`)
   }
   if(res.status!=='SUCCESS'){
    error=clean(String(res.error||`Antigravity ended with status ${res.status}`)).slice(0,600)
   }
  }
 }
 if(!sawResult&&!error)error='No result received from Antigravity.'
 return {usage,report:clean(chunks.join('')).slice(-4500),files:[...files],events:events.slice(-MAX_EVENTS),reportedModel,error,denied}
}
const MAX_EVENTS=60
const DEFAULT_TIMEOUT_MS=1200000
const ROOT_ERROR='Project location changed. Reconnect the project.'
const OPEN_NOFOLLOW=constants.O_RDONLY|(constants.O_NOFOLLOW||0)
const addUsage=(a:Usage,b:Usage):Usage=>({
 input:a.input+b.input,
 output:a.output+b.output,
 thinking:a.thinking+b.thinking,
 cached:a.cached+b.cached,
 total:a.total+b.total,
})
const RECOVERABLE_READ_ERROR=/^tool error: read_file: file does not exist\r?$/
function classifyProblems(code:number|null,lines:ReadonlyArray<string>){
 const hard=code===0?lines.filter(l=>!RECOVERABLE_READ_ERROR.test(l)):[...lines]
 const warnings=code===0?lines.filter(l=>RECOVERABLE_READ_ERROR.test(l)):[]
 return {hard,warnings}
}
function appendWarn(existing:string|undefined,next:string|undefined):string|undefined{
 const parts=[existing,next].filter((x):x is string=>Boolean(x&&x.trim()))
 if(!parts.length)return undefined
 return Array.from(new Set(parts)).join(' ')
}
function appendEvents(base:ReadonlyArray<string>,extra:ReadonlyArray<string>):string[]{
 const merged=[...base,...extra]
 return merged.length>MAX_EVENTS?merged.slice(merged.length-MAX_EVENTS):merged
}
function mergeEvents(phase:ReadonlyArray<string>,worker:ReadonlyArray<string>):string[]{
 const keepPhase=phase.length>16?phase.slice(phase.length-16):phase
 const room=Math.max(0,MAX_EVENTS-keepPhase.length)
 const keepWorker=worker.length>room?worker.slice(worker.length-room):worker
 return [...keepPhase,...keepWorker]
}
async function assertRoot(cwd:string,expected?:string):Promise<string>{
 const st=await lstat(cwd)
 if(st.isSymbolicLink()||!st.isDirectory())throw Error(ROOT_ERROR)
 if(await realpath(cwd)!==cwd)throw Error(ROOT_ERROR)
 const id=`${st.dev}:${st.ino}`
 if(expected&&id!==expected)throw Error(ROOT_ERROR)
 return id
}
function isRootError(err:unknown):boolean{
 return err instanceof Error&&err.message.includes('Project location changed')
}
async function readLogNoFollow(path:string):Promise<string>{
 const fh=await open(path,OPEN_NOFOLLOW)
 try{return await fh.readFile('utf8')}finally{await fh.close().catch(()=>{})}
}
type AttemptResult={
 code:number|null;
 stdout:string;
 err:string;
 problem:string[];
 report:string;
 files:string[];
 usage:Usage;
}
export async function execute(r:Run,dir:string,notify:()=>void,options?:ExecuteOptions){
 let child:ChildProcess|undefined,cancelled=false,killTimer:NodeJS.Timeout|undefined,timeout=false
 const abortController=new AbortController()
 function stopChild(target:ChildProcess|undefined){
  if(!target||target.exitCode!==null||target.signalCode!==null)return
  if(options?.spawn){
   try{target.kill('SIGTERM')}catch{}
   return
  }
  if(!target.pid)return
  const pid=target.pid
  if(windows){
   const killer=spawn(join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/pid',String(pid),'/T','/F'],{windowsHide:true})
   killer.on('error',()=>target.kill())
   killer.on('exit',code=>{if(code)target.kill()})
   return
  }
  try{process.kill(-pid,'SIGTERM')}catch{}
  if(killTimer)clearTimeout(killTimer)
  killTimer=setTimeout(()=>{try{process.kill(-pid,'SIGKILL')}catch{}},1600)
  killTimer.unref?.()
 }
 function cancel(){
  cancelled=true
  abortController.abort()
  stopChild(child)
 }
 active.set(r.id,{cancel})
 const timeoutMs=options?.timeoutMs??DEFAULT_TIMEOUT_MS
 const deadlineAt=Date.now()+timeoutMs
 const deadline=setTimeout(()=>{timeout=true;cancel()},timeoutMs)
 const runLogDir=options?.logDir??logDir
 const spawnImpl=options?.spawn??spawn
 const pollMs=options?.pollIntervalMs??1200
 const tokenBudget=options?.tokenBudget??0
 const minRepairTimeMs=options?.minRepairTimeMs??MIN_REPAIR_TIME_MS
 const provider=runProvider(r)
 const targetModelId=runModelId(r)
 const reqEffort=normalizeEffortToken(r.requestedEffort!==undefined?r.requestedEffort:r.effort)
 const isH=provider==='agy'&&isHeliumModelId(targetModelId)&&targetModelId.toLowerCase()==='gemini-helium'
 const isLegacyOpus=isLegacyOpusLauncher(provider,targetModelId,reqEffort)
 const sourceEnv=options?.env??process.env
 const tag='osjob_'+r.id
 const cwd=r.cwd!
 const createdFiles:string[]=[]
 let phaseEvents:string[]=Array.isArray(r.events)?[...r.events]:[]
 let rootId:string|undefined
 let rootBroken=false
 let before:Frame|undefined
 let lastAfter:Frame|undefined
 let validationStarted=false
 let validationAttempts=0
 let lastHash:string|undefined
 r.lastActivity=Date.now()
 function pushPhaseEvent(label:string){
  phaseEvents=appendEvents(phaseEvents,[label])
  r.events=[...phaseEvents]
  r.lastActivity=Date.now()
  notify()
 }
 async function runAttempt(spec:{tag:string;briefFile:string;briefText:string;baseUsage:Usage}):Promise<AttemptResult>{
  rootId=await assertRoot(cwd,rootId)
  if((r.model==='opus'||r.model==='claude'||isOpusModelId(targetModelId))&&provider!=='claude'){
   throw Error('Model/provider mismatch: Claude and Opus workers must use the claude provider.')
  }
  if((provider==='claude'||r.model==='opus'||r.model==='claude'||isOpusModelId(targetModelId))&&r.authorized!==true){
   throw Error('Explicit per-run Claude subscription authorization is required.')
  }
  const built=buildWorkerCommand({
   provider,
   modelId:targetModelId,
   effort:reqEffort,
   mode:r.mode,
   cwd,
   briefFile:spec.briefFile,
   briefText:spec.briefText,
   tag:spec.tag,
   binaries:options?.binaries,
   supportedEfforts:options?.supportedEfforts,
  })
  if(built.kind==='claude-direct'||built.kind==='opus-launcher'){
   const claudeBin=built.kind==='claude-direct'
    ?built.cmd
    :(options?.binaries&&'claude' in options.binaries?options.binaries.claude:claude)
   if(!claudeBin){
    throw Error('Claude Code is unavailable. Install Claude Code and run: claude auth login --claudeai')
   }
   const verifyAuth=options?.verifyClaudeAuth??((path:string,env:NodeJS.ProcessEnv,signal:AbortSignal)=>verifyClaudeSubscription({claudePath:path,env,signal}))
   const authRes=await verifyAuth(claudeBin,buildWorkerEnv(sourceEnv,'claude'),abortController.signal)
   if(cancelled)return {code:null,stdout:'',err:'',problem:[],report:'',files:[],usage:empty()}
   if(!authRes.ok)throw Error(authRes.error)
  }
  await writeFile(spec.briefFile,spec.briefText,{mode:0o600,flag:'wx'})
  createdFiles.push(spec.briefFile)
  if(cancelled)return {code:null,stdout:'',err:'',problem:[],report:'',files:[],usage:empty()}
  const workerEnv=built.kind==='helium-launcher'||built.kind==='opus-launcher'
   ?{...buildWorkerEnv(sourceEnv,provider),HELIUM_AGY:(options?.binaries&&'agy' in options.binaries?options.binaries.agy:agy),ORK_CLAUDE:(options?.binaries&&'claude' in options.binaries?options.binaries.claude:claude)}
   :buildWorkerEnv(sourceEnv,provider)
  const spawned=spawnImpl(built.cmd,built.args,{cwd,detached:!windows,windowsHide:true,
   env:workerEnv,stdio:[built.stdin!==undefined?'pipe':'ignore','pipe','pipe']})
  if(built.stdin!==undefined){
   spawned.stdin?.on('error',()=>{})
   spawned.stdin?.end(built.stdin)
  }
  child=spawned
  if(cancelled)stopChild(spawned)
  let stdout='',err='',polling=false,attemptDone=false,lastSig='',lastChunkNotify=0
  let attemptUsage=empty(),attemptReport='',attemptFiles:string[]=[],attemptEvents:string[]=[]
  const onChunk=()=>{
   const now=Date.now()
   r.lastActivity=now
   if(now-lastChunkNotify>=1000){lastChunkNotify=now;notify()}
  }
  spawned.stdout?.on('data',b=>{stdout=(stdout+b).slice(-200000);onChunk()})
  spawned.stderr?.on('data',b=>{err=(err+b).slice(-4000);onChunk()})
  async function poll(final=false){
   if(built.kind!=='helium-launcher'||(!final&&polling))return
   polling=true
   try{
    const entries=await readdir(runLogDir,{withFileTypes:true})
    const entry=entries.find(x=>x.isFile()&&!x.isSymbolicLink()&&x.name.includes('-'+spec.tag+'-')&&x.name.endsWith('.jsonl'))
    if(!entry)return
    const raw=await readLogNoFollow(join(runLogDir,entry.name))
    const event=parseHelium(raw,entry.name,!final)
    if(attemptDone&&!final)return
    attemptUsage=event.usage
    attemptEvents=event.events
    r.usage=addUsage(spec.baseUsage,attemptUsage)
    r.events=mergeEvents(phaseEvents,event.events)
    const sig=`${event.events.join('\n')}|${attemptUsage.input}:${attemptUsage.output}:${attemptUsage.thinking}:${attemptUsage.cached}:${attemptUsage.total}`
    if(final){
     attemptFiles=event.files
     attemptReport=event.report
     if(sig!==lastSig){r.lastActivity=Date.now();lastSig=sig}
    }else if(sig!==lastSig){
     lastSig=sig
     r.lastActivity=Date.now()
     notify()
    }
   }catch{}finally{polling=false}
  }
  const timer=setInterval(()=>void poll(),pollMs)
  let code:number|null=null
  try{
   code=await new Promise<number|null>((resolve,reject)=>{
    spawned.once('error',reject);spawned.once('close',resolve)
   })
  }finally{
   attemptDone=true
   clearInterval(timer)
   if(child===spawned)child=undefined
  }
  await poll(true)
  if(attemptEvents.length)phaseEvents=mergeEvents(phaseEvents,attemptEvents)
  const problem=stdout.split('\n').filter(l=>/^DENIED:|^tool error:/.test(l))
  return {code,stdout,err,problem,report:attemptReport,files:attemptFiles,usage:attemptUsage}
 }
 async function runValidationPass(base:Frame,current:Frame){
  const remaining=Math.max(0,deadlineAt-Date.now())
  const totalTimeoutMs=Math.min(options?.validationOptions?.totalTimeoutMs??TOTAL_VALIDATION_TIMEOUT_MS,remaining)
  return validateChanges(base,current,{...options?.validationOptions,totalTimeoutMs,signal:abortController.signal})
 }
 function failValidation(summary:string,state:'failed'|'escalated',attempts:number,hash?:string,reportBase?:string){
  const bounded=clean(summary).slice(0,900)
  r.validation={state,summary:bounded,attempts,...(hash?{hash}:{})}
  r.status='failed'
  r.warn=appendWarn(r.warn,clean(bounded.slice(0,400)))
  r.report=clean([reportBase??r.report,`[validation] ${bounded}`].filter(Boolean).join('\n').slice(-4500))
 }
 try{
  rootId=await assertRoot(cwd)
  if(r.mode==='edit'){
   before=await capture(cwd)
   r.lastActivity=Date.now()
  }
  const initialBrief='Work only inside the assigned project. Do not access secrets, credentials or other directories. No delegation. '+(r.mode==='plan'?'Read only. Do not edit. ':'')+'Report changes and limitations briefly.\n'+r.brief
  const initial=await runAttempt({tag,briefFile:join(dir,r.id+'.txt'),briefText:initialBrief,baseUsage:empty()})
  if(cancelled)return
  r.files=initial.files
  r.report=initial.report
  let parsedError:string|undefined
  let extraProblems:string[]=[...initial.problem]
  if(isLegacyOpus&&initial.code===0){
   const lines=initial.stdout.trim().split('\n')
   const info=JSON.parse(lines.pop()||'{}'),u=info.usage
   if(!u||typeof info.model!=='string'||info.model.toLowerCase()!=='claude-opus-5-5')throw Error('Cannot verify Opus result')
   r.reportedModel=info.model
   r.reportedEffort=info.effort||'medium'
   r.usage=parseOpusUsage(u)
   r.report=clean(lines.join('\n'))
   pushPhaseEvent('Claude Code returned a verified model result')
  }else if(provider==='claude'&&!isLegacyOpus&&initial.code===0){
   const data=JSON.parse(initial.stdout.trim()||'{}')
   const modelUsage=(data.modelUsage&&typeof data.modelUsage==='object'?data.modelUsage:{}) as Record<string,unknown>
   const usedModels=Object.keys(modelUsage)
   if(usedModels.length===1)r.reportedModel=usedModels[0]
   if(usedModels.length!==1){
    throw Error(`Unexpected or missing model usage (${usedModels.join(', ')||'none'}). Inspect any partial edits.`)
   }
   const usedLower=usedModels[0]!.toLowerCase()
   const targetLower=targetModelId.toLowerCase()
   const concreteId=/^claude-/i.test(targetModelId)
   if(concreteId&&usedLower!==targetLower){
    throw Error(`Model mismatch: requested ${targetModelId}, Claude Code used ${usedModels[0]}. No substitution accepted.`)
   }
   if(!concreteId&&isOpusModelId(targetModelId)&&!isOpusModelId(usedLower)){
    throw Error(`Model mismatch: requested ${targetModelId}, Claude Code used ${usedModels[0]}. No substitution accepted.`)
   }
   if(!concreteId&&targetLower.includes('sonnet')&&!usedLower.includes('sonnet')){
    throw Error(`Model mismatch: requested ${targetModelId}, Claude Code used ${usedModels[0]}. No substitution accepted.`)
   }
   if(!concreteId&&targetLower.includes('haiku')&&!usedLower.includes('haiku')){
    throw Error(`Model mismatch: requested ${targetModelId}, Claude Code used ${usedModels[0]}. No substitution accepted.`)
   }
   if(data.is_error||data.subtype!=='success'||(Array.isArray(data.permission_denials)&&data.permission_denials.length>0)){
    throw Error(clean(String(data.result||data.subtype||'Claude reported an error or denied action.')).slice(0,600))
   }
   r.usage=parseOpusUsage(data.usage||{})
   r.report=clean(String(data.result||'')).slice(-4500)
   pushPhaseEvent('Claude Code returned a verified model result')
  }else if(provider==='codex'){
   const parsed=parseCodexWorkerOutput(initial.stdout)
   if(parsed.reportedModel)r.reportedModel=parsed.reportedModel
   if(parsed.reportedEffort)r.reportedEffort=parsed.reportedEffort
   r.usage=parsed.usage
   if(parsed.events.length){phaseEvents=mergeEvents(phaseEvents,parsed.events);r.events=[...phaseEvents]}
   if(parsed.report)r.report=parsed.report
   if(parsed.error)parsedError=parsed.error
   else if(initial.code===0){
    if(parsed.reportedModels.length>1){
     parsedError=`Model mismatch: requested ${targetModelId}, Codex reported multiple models (${parsed.reportedModels.join(', ')}). No substitution accepted.`
    }else if(parsed.reportedModels.length===1&&parsed.reportedModels[0]!.toLowerCase()!==targetModelId.toLowerCase()){
     parsedError=`Model mismatch: requested ${targetModelId}, Codex used ${parsed.reportedModels[0]}. No substitution accepted.`
    }else if(parsed.reportedModels.length===1&&reqEffort&&parsed.reportedEffort&&parsed.reportedEffort.toLowerCase()!==reqEffort.toLowerCase()){
     parsedError=`Effort mismatch: requested ${reqEffort}, Codex used ${parsed.reportedEffort}. No substitution accepted.`
    }else if(parsed.reportedModels.length===0){
     r.warn=appendWarn(r.warn,`Codex CLI did not report the executed model; requested ${targetModelId} could not be verified from stdout.`)
    }
   }
  }else if(provider==='agy'&&!isH){
   const expectedAgy=buildAgyModelArg(targetModelId,reqEffort)
   const parsed=parseAgyDirectOutput(initial.stdout,expectedAgy)
   if(parsed.reportedModel)r.reportedModel=parsed.reportedModel
   r.usage=parsed.usage
   if(parsed.files.length)r.files=parsed.files
   if(parsed.events.length){phaseEvents=mergeEvents(phaseEvents,parsed.events);r.events=[...phaseEvents]}
   if(parsed.report)r.report=parsed.report
   if(parsed.denied.length)extraProblems=[...extraProblems,...parsed.denied]
   if(parsed.error)parsedError=parsed.error
  }
  const initialProblems=classifyProblems(initial.code,extraProblems)
  if(extraProblems.length)r.warn=appendWarn(r.warn,clean(extraProblems.join('\n').slice(-650)))
  if(parsedError)r.warn=appendWarn(r.warn,clean(parsedError.slice(0,400)))
  if(!r.report||initial.code!==0||parsedError)r.report=clean((parsedError||initial.err||initial.stdout||'No report received').slice(-4500))
  const initialSucceeded=initial.code===0&&!parsedError&&!initialProblems.hard.length
  const shouldValidate=Boolean(r.verify&&r.source==='studio'&&isH&&r.mode==='edit'&&initialSucceeded&&before)
  if(!shouldValidate||!before||cancelled){
   if(!cancelled)r.status=initialSucceeded?'success':'failed'
   return
  }

  try{
   rootId=await assertRoot(cwd,rootId)
  }catch{
   rootBroken=true
   failValidation('Project location changed; validation skipped. Not a full validation.','escalated',0)
   pushPhaseEvent('Validation escalated (project root changed)')
   return
  }

  const after1=await capture(cwd)
  lastAfter=after1
  if(cancelled)return

  validationStarted=true
  validationAttempts=1
  pushPhaseEvent('Validation started')
  const pass1=await runValidationPass(before,after1)
  lastHash=pass1.hash
  if(cancelled)return

  if(pass1.state==='passed'||pass1.state==='partial'||pass1.state==='skipped'){
   r.validation=withValidationAttempts(pass1,pass1.attempts)
   r.status='success'
   pushPhaseEvent(`Validation ${pass1.state} (${pass1.checked} checked)`)
   return
  }

  if(!pass1.canAutoRepair){
   const res=withValidationAttempts(pass1,pass1.attempts)
   failValidation(res.summary,res.state==='failed'?'failed':'escalated',res.attempts,res.hash)
   pushPhaseEvent('Validation escalated')
   return
  }

  if(tokenBudget>0&&r.usage.total>=tokenBudget){
   failValidation(`Token budget reached; automatic correction skipped. ${pass1.summary}`,'escalated',1,pass1.hash)
   pushPhaseEvent('Validation escalated (token budget)')
   return
  }

  if(Date.now()+minRepairTimeMs>=deadlineAt){
   failValidation(`Time budget insufficient; automatic correction skipped. ${pass1.summary}`,'escalated',1,pass1.hash)
   pushPhaseEvent('Validation escalated (time budget)')
   return
  }

  pushPhaseEvent(`Validation failed (${pass1.failures.length} syntax error(s)); starting correction 1/1`)
  const repairBaseUsage={...r.usage}
  let repair:AttemptResult|undefined
  let repairError:string|undefined
  try{
   lastAfter=undefined
   repair=await runAttempt({
    tag:tag+'_fix1',
    briefFile:join(dir,r.id+'_fix1.txt'),
    briefText:buildRepairBrief(pass1.failures),
    baseUsage:repairBaseUsage,
   })
  }catch(e){
   if(isRootError(e))rootBroken=true
   repairError=clean(String(e))
  }
  if(cancelled)return

  const repairProblems=repair?classifyProblems(repair.code,repair.problem):{hard:[],warnings:[]}
  if(repair?.problem.length)r.warn=appendWarn(r.warn,clean(repair.problem.join('\n').slice(-650)))
  if(repairError||!repair||repair.code!==0||repairProblems.hard.length>0){
   const reason=repairError
    ? (rootBroken?'Project location changed during correction.':'Correction could not start.')
    : repairProblems.hard.length
     ? 'Correction hit worker/tool errors.'
     : 'Correction worker failed.'
   const detail=repairError||repair?.report||repair?.err||repair?.stdout||reason
   failValidation(`${reason} No further retries. ${pass1.summary}`,'escalated',1,pass1.hash,detail.slice(-3500))
   pushPhaseEvent('Correction failed; escalated without retry')
   return
  }

  try{
   rootId=await assertRoot(cwd,rootId)
  }catch{
   rootBroken=true
   failValidation(`Project location changed before revalidation; stopped. ${pass1.summary}`,'escalated',1,pass1.hash,repair.report||r.report)
   pushPhaseEvent('Revalidation escalated (project root changed)')
   return
  }

  const after2=await capture(cwd)
  lastAfter=after2
  if(cancelled)return

  validationAttempts=2
  pushPhaseEvent('Revalidation started (attempt 2)')
  const pass2=await runValidationPass(before,after2)
  lastHash=pass2.hash
  if(cancelled)return

  const failedFiles=Array.from(new Set(pass1.failures.map(f=>f.rel)))
  const missingFailed=failedFiles.filter(rel=>!Object.hasOwn(after2.files,rel))
  if(missingFailed.length>0||pass2.checked===0){
   const detail=missingFailed.length>0
    ? `Invalid file(s) missing or removed after correction (${missingFailed.slice(0,8).join(', ')}); cannot verify.`
    : 'No checked files remained after correction; cannot verify.'
   const res=withValidationAttempts(pass2,2,`Escalated after 1 correction: ${detail}`)
   failValidation(res.summary,'escalated',2,res.hash,repair.report||r.report)
   pushPhaseEvent('Revalidation escalated (invalid file(s) removed or nothing checked)')
   return
  }

  if(pass2.state==='passed'||pass2.state==='partial'){
   r.validation=withValidationAttempts(pass2,2,'Resolved after 1 correction:')
   r.status='success'
   r.report=clean([repair.report||r.report,`[validation] ${r.validation.summary}`].filter(Boolean).join('\n').slice(-4500))
   pushPhaseEvent(`Revalidation ${pass2.state} (after 1 correction)`)
   return
  }

  const res=withValidationAttempts(pass2,2,'Unresolved after 1 correction:')
  failValidation(res.summary,pass2.ambiguous?'escalated':'failed',2,res.hash,repair.report||r.report)
  pushPhaseEvent(`Revalidation ${res.state}; escalated after 1 correction`)
 }catch(e){
  if(isRootError(e))rootBroken=true
  r.status='failed'
  r.report=clean(String(e))
 }finally{
  clearTimeout(deadline);clearTimeout(killTimer)
  if(cancelled){
   r.status=timeout?'failed':'cancelled'
   r.report=timeout?'Time limit reached. Inspect possible partial edits.':'Cancelled. Check for partial work.'
   if(validationStarted){
    r.validation={
     state:'escalated',
     summary:timeout
      ? 'Validation or correction timed out; inspect possible partial edits. Not a full validation.'
      : 'Validation or correction cancelled; inspect possible partial edits. Not a full validation.',
     attempts:validationAttempts,
     ...(lastHash?{hash:lastHash}:{}),
    }
   }
  }
  if(before&&!rootBroken)try{
   const finalAfter=lastAfter??await(async()=>{await assertRoot(cwd,rootId);return capture(cwd)})()
   const changes=compare(before,finalAfter)
   r.files=changes.files;r.diff=clean(changes.diff);r.warn=appendWarn(r.warn,changes.warn)
  }catch(e){
   r.warn=appendWarn(r.warn,isRootError(e)?'Project location changed. Snapshot skipped.':'Snapshot unavailable. Check your project for changes.')
  }
  r.end=Date.now();r.lastActivity=r.end;active.delete(r.id)
  await Promise.all(createdFiles.map(f=>rm(f,{force:true}).catch(()=>{})))
 }
}
