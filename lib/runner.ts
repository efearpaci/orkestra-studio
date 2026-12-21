import {windows,python,agy,claude} from './platform'
import {spawn,type ChildProcess} from 'node:child_process'
import {constants} from 'node:fs'
import {lstat,open,readdir,writeFile,rm,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {capture,compare,type Frame} from './changes'
import {parseHelium} from './history'
import {redactSecrets} from './redact'
import {
 MIN_REPAIR_TIME_MS,
 TOTAL_VALIDATION_TIMEOUT_MS,
 buildRepairBrief,
 validateChanges,
 withValidationAttempts,
 type ValidationOptions,
} from './validation'
import type {Run,Usage} from './types'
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
 const isH=r.model==='helium'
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
  await writeFile(spec.briefFile,spec.briefText,{mode:0o600,flag:'wx'})
  createdFiles.push(spec.briefFile)
  if(cancelled)return {code:null,stdout:'',err:'',problem:[],report:'',files:[],usage:empty()}
  const args=['-C',cwd,'-M',r.mode,'-f',spec.briefFile]
  const script=isH?helium:opus
  const command=windows?(isH?process.execPath:python):script
  if(!command)throw Error('Install Python 3 to launch this worker.')
  const params=isH?[...args,'-E',r.effort,'-n',spec.tag]:['--authorized-for-task',...args]
  const spawned=spawnImpl(command,windows?[script,...params]:params,{cwd,detached:!windows,windowsHide:true,
   env:{...process.env,HELIUM_AGY:agy,ORK_CLAUDE:claude,PYTHONUTF8:'1'},stdio:['ignore','pipe','pipe']})
  child=spawned
  if(cancelled)stopChild(spawned)
  let stdout='',err='',polling=false,attemptDone=false,lastSig='',lastChunkNotify=0
  let attemptUsage=empty(),attemptReport='',attemptFiles:string[]=[],attemptEvents:string[]=[]
  const onChunk=()=>{
   const now=Date.now()
   r.lastActivity=now
   if(now-lastChunkNotify>=1000){lastChunkNotify=now;notify()}
  }
  spawned.stdout?.on('data',b=>{stdout=(stdout+b).slice(-60000);onChunk()})
  spawned.stderr?.on('data',b=>{err=(err+b).slice(-4000);onChunk()})
  async function poll(final=false){
   if(!isH||(!final&&polling))return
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
  if(!isH&&initial.code===0){
   const lines=initial.stdout.trim().split('\n')
   const info=JSON.parse(lines.pop()||'{}'),u=info.usage
   if(!u||info.model!=='claude-opus-5-5')throw Error('Cannot verify Opus result')
   r.usage=parseOpusUsage(u)
   r.report=clean(lines.join('\n'))
   pushPhaseEvent('Claude Code returned a verified model result')
  }
  const initialProblems=classifyProblems(initial.code,initial.problem)
  if(initial.problem.length)r.warn=appendWarn(r.warn,clean(initial.problem.join('\n').slice(-650)))
  if(!r.report||initial.code!==0)r.report=clean((initial.err||initial.stdout||'No report received').slice(-4500))
  const initialSucceeded=initial.code===0&&!initialProblems.hard.length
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
