import {windows,agy,claude,python,overlaps} from './lib/platform'
import next from 'next'
import {createServer} from 'node:http'
import {WebSocketServer} from 'ws'
import {join,resolve,basename,dirname,sep,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {homedir} from 'node:os'
import {constants as fsConstants} from 'node:fs'
import {access,realpath,mkdir,open,rm} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {connect,MAX_RUN_CACHE,buildSnapshot,createRunLru,summarizeRun} from './lib/database'
import {active,execute,empty,clean,helium,opus,logDir} from './lib/runner'
import {scanHelium,externalDirectory} from './lib/history'
import {managers,providerAvailability,validChoice,newSession,turn,info,running,injectIntoSession,PreClaimError,type Live,type TurnAttachments,type TurnOutcome} from './lib/manager'
import {createModelDiscovery} from './lib/discovery'
import {
 addCustomModelToMap,
 effortLabel,
 formatModelLabel,
 isHeliumEngineRun,
 isLegacyOpusLauncher,
 isOpusModelId,
 isProvider,
 parseCustomModelsMap,
 parseModelEffortMemory,
 parseRoleDefault,
 parseTeamRoleDefaults,
 parseWorkerChoice,
 resolveWorkerModelKind,
 runModelId,
 runProvider,
 toRunEffort,
 validateModelEffortSelection,
 workerRequiresAuthorization,
} from './lib/models'
import {enqueueMessage,removeQueuedMessage,restoreQueuedMessages,shiftQueuedMessage} from './lib/messageQueue'
import {decideDelivery,restoreAfterPreClaimFailure,shouldFlushAfterEnqueue} from './lib/sessionSend'
import {EXT_TO_MIME,MAX_IMAGE_BYTES,formatAttachmentFallbackTitle,isSafeUploadFilename,isSafeUuid} from './lib/attachments'
import {persistImageUpload,resolveMessageAttachments,resolveUploadPath,verifiedUploadsDir} from './lib/uploads'
import {parseClaudeAuthStatus,parseProjectOptions,stripClaudeCredentialEnv,validateProjectName,validateTeamChoice,verifyClaudeSubscription} from './lib/team'
import {proposal,handoff} from './lib/handoff'
import {readLessons,readAstra,parseGoogle} from './lib/telemetry'
import {createFolderPicker,pickerCommand} from './lib/folder-picker'
import {listDeviceFolders,validateProjectDirectory} from './lib/DeviceFolders'
import {createEngineStudio} from './lib/engineStudio'
import {AUTH_MESSAGE,authRequiredHtml,authorize,isApiPath,isPublicAsset,resolveBootToken,serializeAuthCookie,stripTokenParam} from './lib/auth'
import {isJsonContentType,safeErrorText,shutdownGracefully,startCreatedSession} from './lib/serverLifecycle'
import {previewGitPush,executeGitPush,executeGitCommit,DEFAULT_PUSH_LOCKS} from './lib/gitPush'
import {createProjectLocks} from './lib/projectLocks'
import type {Snapshot,Run,Task,Session,Project,Provider,Access,TeamPlan,QueuedMessage,WorkerChoice} from './lib/types'

const authToken=resolveBootToken(process.env.ORKESTRA_STUDIO_TOKEN)
delete process.env.ORKESTRA_STUDIO_TOKEN
const port=Number(process.env.PORT||4317),host='127.0.0.1',base=process.cwd(),home=homedir()
const realHome=await realpath(home).catch(()=>home)
const testing=process.env.STUDIO_TEST==='1'
const root=resolve(process.env.STUDIO_DATA||'.studio')
const temp=join(root,'briefs')
const sandbox=join(root,'projects','Playground')
await mkdir(temp,{recursive:true,mode:0o700}); await mkdir(sandbox,{recursive:true})
const app=next({dev:process.env.STUDIO_DEV==='1',hostname:host,port})
await app.prepare()
const handler=app.getRequestHandler()
const {state,db,save,remove,getRun}=await connect(join(root,'postgres'))
const serverDir=dirname(fileURLToPath(import.meta.url))
let closing=false
const engine=createEngineStudio({
 registryPath:join(root,'engine-jobs.json'),
 planDir:temp,
 cliPath:resolve(serverDir,'setup','engine.mjs'),
})
await engine.load()
const exec=promisify(execFile)
const picker=createFolderPicker({disabled:testing})
const ws=new WebSocketServer({noServer:true,maxPayload:512})
const uid=()=>crypto.randomUUID()
const wait=(r:Pick<Run,'status'>)=>r.status==='queued'||r.status==='running'
const activeFullRuns=new Map<string,Run>()
const runLru=createRunLru(MAX_RUN_CACHE)
const externalHashes=new Map<string,string>()
const runHash=(r:Run)=>createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0,16)
function syncRunSummary(r:Run){
 const summary=summarizeRun(r)
 const idx=state.runs.findIndex(x=>x.id===r.id)
 if(idx>=0)state.runs[idx]=summary
 else state.runs.push(summary)
}
async function saveRun(r:Run){
 await save('runs',r)
 if(runLru.has(r.id))runLru.set(r.id,r)
 if(r.source==='external')externalHashes.set(r.id,runHash(r))
 syncRunSummary(r)
}
function finalizeRun(r:Run){
 activeFullRuns.delete(r.id)
 runLru.set(r.id,r)
 syncRunSummary(r)
}
async function loadRun(id:string):Promise<Run|undefined>{
 const live=activeFullRuns.get(id)
 if(live)return live
 const cached=runLru.get(id)
 if(cached)return cached
 if(!state.runs.some(r=>r.id===id))return undefined
 const loaded=await getRun(id)
 if(!loaded)return undefined
 if(!wait(loaded))runLru.set(id,loaded)
 return loaded
}
if(!state.projects.length){
 const p={id:uid(),name:'Playground',path:sandbox};await save('projects',p);state.projects.push(p)
}
for(const summary of state.runs)if(summary.source==='studio'&&wait(summary)){
 const r=await getRun(summary.id)
 if(!r)continue
 if(isHeliumEngineRun(r)){
  const jobId=await engine.resolveExistingJob(r)
  if(jobId){
   if(r.status==='queued'){r.status='running';await saveRun(r)}
   else syncRunSummary(r)
   activeFullRuns.set(r.id,r)
   continue
  }
 }
 r.status='interrupted';r.warn='Studio restarted. Inspect the work folder before retrying.';r.end=Date.now();await saveRun(r)
}
for(const s of state.sessions){
 if(s.status==='running'){
  s.status='idle';s.phase=undefined;s.messages.push({id:uid(),role:'error',text:'Studio restarted during this turn. Check the project folder, then continue.',at:Date.now()});await save('sessions',s)
 }else if(s.phase!==undefined){
  s.phase=undefined;await save('sessions',s)
 }
}
const discovery=createModelDiscovery({testing})
function currentManagers(){
 return discovery.getManagers({
  customModels:state.config.customModels,
  astra:snap.astra,
 })
}
const snap:Snapshot=Object.assign(state,{lessons:[],now:Date.now(),helium:false,claude:false,managers:managers()}) as unknown as Snapshot
let revision=0
function notify(){
 revision++
 for(const c of ws.clients)if(c.readyState===1)c.send(String(revision))
}
const approvedProposals=new Set<string>()
const approvingSessions=new Set<string>()
const flushingSessions=new Set<string>()
const lastTurnOutcome=new Map<string,TurnOutcome>()
const projectGitLocks=createProjectLocks()
const GIT_OP_LOCK_ERROR='Git operation in progress for this project. Wait for it to finish and try again.'
function snapshot(){
 return buildSnapshot(snap,state.sessions,state.runs,info,Date.now(),currentManagers())
}
async function persistCustomModel(provider:Provider,modelId:string){
 const nextMap=addCustomModelToMap(state.config.customModels,provider,modelId)
 if(JSON.stringify(nextMap)===JSON.stringify(state.config.customModels||{}))return
 const c={...state.config,customModels:nextMap}
 await save('config',c)
 state.config=c
}
function safeProjectLabel(raw:unknown):string|undefined{
 if(typeof raw!=='string')return undefined
 const trimmed=raw.trim()
 if(!trimmed||trimmed==='.'||trimmed==='..'||trimmed.length>64)return undefined
 if(/[\x00-\x1f\x7f/\\]/.test(trimmed)||/^[a-zA-Z]:$/.test(trimmed))return undefined
 const cleaned=clean(trimmed).trim()
 if(!cleaned||cleaned==='.'||cleaned==='..'||cleaned.length>64)return undefined
 if(/[\x00-\x1f\x7f/\\]/.test(cleaned)||/^[a-zA-Z]:$/.test(cleaned))return undefined
 return cleaned
}
function normPath(p:string){
 const abs=resolve(p)
 return windows?abs.toLowerCase():abs
}
function mapExternalRun(r:Run):Run{
 const {cwd:_cwd,projectLabel:rawLabel,...rest}=r
 const base:Run={
  ...rest,
  usage:{...rest.usage},
  events:[...rest.events],
  files:[...rest.files],
  source:'external',
 }
 const rawCwd=externalDirectory(r)
 if(typeof rawCwd==='string'&&rawCwd&&isAbsolute(rawCwd)&&(!windows||/^[a-z]:[\\/]/i.test(rawCwd)||rawCwd.startsWith('\\\\'))){
  const target=normPath(rawCwd)
  const matched=state.projects.find(p=>p.path&&normPath(p.path)===target)
  if(matched)return {...base,project:matched.id}
  const fallback=rawCwd.replace(/\\/g,'/').replace(/\/+$/,'').split('/').pop()||''
  const label=safeProjectLabel(rawLabel)??safeProjectLabel(fallback)
  return label?{...base,project:'external',projectLabel:label}:{...base,project:'external'}
 }
 const label=safeProjectLabel(rawLabel)
 return label?{...base,project:'external',projectLabel:label}:{...base,project:'external'}
}
let reading=false
async function sync(){
 if(reading||testing||closing)return
 reading=true
 try{
  const studioRunIds=new Set(state.runs.filter(r=>r.source==='studio').map(r=>r.id))
  const [runs,engineRuns,astra,lessons]=await Promise.all([
   scanHelium(logDir),
   engine.scanExternal(state.projects,studioRunIds),
   readAstra(join(home,'.codex/sessions')),
   readLessons(join(home,'.agents/skills/orkestra/experience.json')),
  ])
  let changed=JSON.stringify([astra,lessons])!==JSON.stringify([snap.astra,snap.lessons])
  snap.astra=astra;snap.lessons=lessons
  const hiddenRunIds=new Set(state.config.hiddenRuns||[])
  for(const r of runs){
   if(hiddenRunIds.has(r.id))continue
   const old=state.runs.find(x=>x.id===r.id)
   if(old&&old.source!=='external')continue
   const mapped=mapExternalRun(r)
   const nextHash=runHash(mapped)
   const prevHash=externalHashes.get(mapped.id)
   if(prevHash===nextHash)continue
   if(!prevHash&&old){
    const existing=await getRun(mapped.id)
    if(existing&&runHash(existing)===nextHash){externalHashes.set(mapped.id,nextHash);continue}
   }
   await saveRun(mapped)
   changed=true
  }
  for(const r of engineRuns){
   if(hiddenRunIds.has(r.id))continue
   const old=state.runs.find(x=>x.id===r.id)
   if(old&&old.source!=='external')continue
   const nextHash=runHash(r)
   const prevHash=externalHashes.get(r.id)
   if(prevHash===nextHash)continue
   if(!prevHash&&old){
    const existing=await getRun(r.id)
    if(existing&&runHash(existing)===nextHash){externalHashes.set(r.id,nextHash);continue}
   }
   await saveRun(r)
   changed=true
  }
  if(changed)notify()
 }catch(e){console.error('Telemetry unavailable',String(e))}finally{reading=false}
}
let checking=false,lastCheck=0
async function quota(){
 if(checking||testing||Date.now()-lastCheck<15000)return
 lastCheck=Date.now();checking=true
 try{
  snap.helium=!!agy&&await access(helium,windows?0:1).then(()=>true,()=>false)
  const opts={timeout:18000,maxBuffer:64000}
  await Promise.all([
   exec(agy||join(home,'.gemini/bin/agy'),['usage'],opts).then(v=>{
    const report=parseGoogle(v.stdout)
    if(report){snap.google=report;snap.error=undefined}else snap.error='Google usage is currently unavailable.'
   }).catch(()=>{snap.error='Google usage unavailable. Check your Antigravity login.'}),
   exec(claude||join(home,'.local/bin/claude'),['--safe-mode','--setting-sources','','auth','status','--json'],{...opts,env:stripClaudeCredentialEnv(process.env)}).then(async v=>{
    await access(opus,windows?0:1)
    snap.claude=!!(python&&parseClaudeAuthStatus(v.stdout).ok)
   }).catch(()=>{snap.claude=false})
  ])
 }finally{checking=false;notify()}
}
let pollingEngine=false
async function pollEngine(){
 if(pollingEngine||closing)return
 pollingEngine=true
 try{
  const updates=await engine.pollActive([...activeFullRuns.values()])
  let changed=false
  let terminal=false
  for(const upd of updates){
   const r=activeFullRuns.get(upd.runId)
   if(!r)continue
   if(upd.changed){
    await saveRun(r)
    changed=true
   }
   const task=state.tasks.find(t=>t.runId===r.id)
   if(task&&(task.stage==='doing'||(upd.receiptSeen&&upd.statusChanged&&(task.stage==='done'||task.stage==='ready')))){
    if(!wait(r)){
     const nextStage=r.status==='success'?'done':'ready'
     if(task.stage!==nextStage){
      task.stage=nextStage
      await save('tasks',task)
      changed=true
     }
    }
   }
   if(upd.completed&&!wait(r))finalizeRun(r)
   if(upd.becameTerminal)terminal=true
  }
  if(terminal)void quota()
  if(changed){notify();pump()}
 }catch(e){console.error('Engine polling failed',String(e))}finally{pollingEngine=false}
}
function runningCount(){
 return active.size+state.runs.filter(r=>r.source==='studio'&&isHeliumEngineRun(r)&&r.status==='running').length
}
function pump(){
 if(state.config.paused||closing){notify();return}
 const taken=new Set(state.runs.filter(r=>r.status==='running'&&r.source==='studio').map(r=>r.project))
 for(const summary of state.runs.filter(r=>r.status==='queued').sort((a,b)=>a.start-b.start)){
  if(runningCount()>=state.config.limit)break
  if(taken.has(summary.project)||projectGitLocks.isHeld(summary.project))continue
  const r=activeFullRuns.get(summary.id)
  if(!r){
   void loadRun(summary.id).then(loaded=>{
    if(!loaded||loaded.status!=='queued')return
    activeFullRuns.set(loaded.id,loaded)
    pump()
   }).catch(e=>console.error('Worker load failed',safeErrorText(e)))
   continue
  }
  taken.add(r.project)
  r.status='running';r.start=Date.now();r.lastActivity=r.start;r.events=['Worker starting']
  syncRunSummary(r)
  void saveRun(r).catch(e=>console.error('Worker start persistence failed',safeErrorText(e)))
  if(isHeliumEngineRun(r)){
   const cwd=r.cwd||state.projects.find(p=>p.id===r.project)?.path
   if(!cwd){
    r.status='failed';r.end=Date.now();r.lastActivity=r.end;r.report='Project folder unavailable.'
    void saveRun(r).then(async()=>{
     finalizeRun(r)
     const task=state.tasks.find(t=>t.runId===r.id)
     if(task&&task.stage==='doing'){task.stage='ready';await save('tasks',task)}
     notify();pump()
    }).catch(e=>console.error('Worker persistence failed',String(e)))
    continue
   }
   void engine.submit(r,cwd).then(async()=>{
    notify()
    await pollEngine()
   }).catch(async e=>{
    r.status=engine.wasCancelledBeforeTrack(r.id)?'cancelled':'failed'
    r.end=Date.now();r.lastActivity=r.end
    r.report=clean(e instanceof Error?e.message:String(e)).slice(-4500)
    await saveRun(r);finalizeRun(r)
    const task=state.tasks.find(t=>t.runId===r.id)
    if(task&&task.stage==='doing'){task.stage='ready';await save('tasks',task)}
    notify();pump();void quota()
   }).catch(e=>console.error('Worker persistence failed',String(e)))
   continue
  }
  const runProv=runProvider(r)
  const runMgr=currentManagers().find(m=>m.provider===runProv)
  const runMdl=runMgr?.models.find(m=>m.id===runModelId(r))
  const execOpts=runProv==='codex'&&runMdl?.source==='discovered'&&(runMdl.effortsConfirmed||runMdl.efforts.length>0)
   ?{supportedEfforts:runMdl.efforts}
   :undefined
  void execute(r,temp,()=>{syncRunSummary(r);notify()},execOpts).then(async()=>{
   await saveRun(r);finalizeRun(r)
   const task=state.tasks.find(t=>t.runId===r.id)
   if(task&&task.stage==='doing'){task.stage=r.status==='success'?'done':'ready';await save('tasks',task)}
   notify();pump();void quota()
  }).catch(e=>console.error('Worker persistence failed',String(e)))
 }
 notify()
}
function publicSession(s:Session){
 const prop=running.has(s.id)||flushingSessions.has(s.id)||s.phase!==undefined||!state.projects.some(p=>p.id===s.project)?undefined:proposal(s,currentManagers())
 const last=s.messages.at(-1)
 const {instructions:_instructions,...rest}=s
 return prop&&last&&!approvedProposals.has(`${s.id}:${last.id}`)&&!approvingSessions.has(s.id)
  ?{...rest,proposal:prop,proposalMessageId:last.id}
  :rest
}
async function flushQueuedTurn(s:Session):Promise<boolean>{
 if(closing||running.has(s.id)||(s.status!=='idle'&&s.status!=='failed'))return false
 if(projectGitLocks.isHeld(s.project))return false
 if(!s.queue?.length)return false
 const p=state.projects.find(x=>x.id===s.project)
 if(!p){
  s.error='This session\'s project was removed.'
  await save('sessions',s);notify()
  return false
 }
 if(running.size>=4)return false
 const next=shiftQueuedMessage(s)
 if(!next){
  await save('sessions',s);notify()
  return false
 }
 const text=next.text.trim()
 const imgList=next.images??[]
 if(!text&&imgList.length===0){
  await save('sessions',s);notify()
  return false
 }
 let nextModel=next.model??s.model
 let nextEffort=next.effort??s.effort
 try{
  if(s.team)validateTeamInput(s.team,s.provider,nextModel,nextEffort,s.access,next.customModel===true,Boolean(s.team.ceoModel))
  else if(next.model!==undefined||next.effort!==undefined){
   const checkRes=validateModelEffortSelection({
    provider:s.provider,
    model:nextModel,
    effort:nextEffort,
    access:s.access,
    customModel:next.customModel===true,
    managers:currentManagers(),
    savedCustomModels:state.config.customModels,
    requireAvailable:true,
   })
   check(checkRes.ok,checkRes.ok?'':checkRes.error)
   nextModel=checkRes.modelObj.id
   nextEffort=checkRes.effort
  }
 }catch(e){
  restoreQueuedMessages(s,[next])
  s.error=e instanceof Error?e.message:'Queued model or effort is no longer available.'
  await save('sessions',s);notify()
  return false
 }
 let resolved:TurnAttachments|undefined
 if(imgList.length>0){
  try{
   resolved=await resolveMessageAttachments(root,s.id,imgList)
  }catch(e){
   restoreQueuedMessages(s,[next])
   s.error=e instanceof Error?e.message:'Could not load queued image attachment.'
   await save('sessions',s);notify()
   return false
  }
 }
 if(closing||running.has(s.id)||(s.status!=='idle'&&s.status!=='failed')||running.size>=4||projectGitLocks.isHeld(s.project)){
  restoreQueuedMessages(s,[next])
  await save('sessions',s).catch(()=>{});notify()
  return false
 }
 const prevModel=s.model,prevEffort=s.effort,prevTitle=s.title
 if(s.messages.length===0&&!text&&resolved?.items.length&&(s.title==='New chat'||s.title==='New session')){
  s.title=formatAttachmentFallbackTitle(resolved.items.length,resolved.items[0]?.name)
 }
 s.model=nextModel;s.effort=nextEffort
 try{
  await save('sessions',s)
 }catch(e){
  s.model=prevModel;s.effort=prevEffort;s.title=prevTitle
  restoreQueuedMessages(s,[next])
  s.error=e instanceof Error?e.message:'Could not send queued message.'
  notify()
  return false
 }
 try{
  const started=await startTurn(s,p.path,text,resolved&&resolved.items.length>0?resolved:undefined,{
   onPreClaimError:async e=>{
    restoreAfterPreClaimFailure(s,next,{model:prevModel,effort:prevEffort,title:prevTitle},e)
    await save('sessions',s).catch(()=>{});notify()
   },
  })
  return started
 }catch(e){
  restoreAfterPreClaimFailure(s,next,{model:prevModel,effort:prevEffort,title:prevTitle},e)
  await save('sessions',s).catch(()=>{});notify()
  return false
 }
}
function startTurn(
 s:Session,
 dir:string,
 text:string,
 attachments?:TurnAttachments,
 opts?:{onPreClaimError?:(err:unknown)=>Promise<void>|void},
):Promise<boolean>{
 if(projectGitLocks.isHeld(s.project)){
  const err=new PreClaimError(GIT_OP_LOCK_ERROR)
  return Promise.resolve()
   .then(()=>opts?.onPreClaimError?.(err))
   .catch(hookErr=>{console.error('Pre-claim rollback failed',String(hookErr))})
   .then(()=>false)
 }
 let saving=0
 let claimed=false
 let claimedLive:Live|undefined
 let scheduledFlush=false
 let settleStarted:((started:boolean)=>void)|undefined
 const started=new Promise<boolean>(r=>{settleStarted=r})
 const finishStarted=(ok:boolean)=>{
  const fn=settleStarted
  if(fn){settleStarted=undefined;fn(ok)}
 }
 void turn(s,dir,root,text,final=>{
  notify()
  if(final||Date.now()-saving>2000){saving=Date.now();void save('sessions',s).catch(e=>console.error('Session save failed',String(e)))}
 },{
  managers:currentManagers(),
  savedCustomModels:state.config.customModels,
  onClaim:live=>{
   claimed=true
   claimedLive=live
   lastTurnOutcome.delete(s.id)
   finishStarted(true)
  },
  onBeforeRelease:outcome=>{
   lastTurnOutcome.set(s.id,outcome)
   if(outcome==='completed'&&!closing&&s.status==='idle'&&s.queue?.length&&!flushingSessions.has(s.id)){
    scheduledFlush=true
    flushingSessions.add(s.id)
   }
  },
 },attachments).then(outcome=>{
  lastTurnOutcome.set(s.id,outcome)
  finishStarted(true)
  const shouldFlush=scheduledFlush||(outcome==='completed'&&!closing&&!running.has(s.id)&&!flushingSessions.has(s.id)&&s.status==='idle'&&Boolean(s.queue?.length))
  if(shouldFlush){
   flushingSessions.add(s.id)
   const task=chain.then(async()=>{
    try{
     await flushQueuedTurn(s)
    }finally{
     flushingSessions.delete(s.id)
     notify()
    }
   })
   chain=task.then(()=>{},()=>{})
  }
 }).catch(async e=>{
  if(!claimed||e instanceof PreClaimError){
   try{
    await opts?.onPreClaimError?.(e)
   }catch(hookErr){
    console.error('Pre-claim rollback failed',String(hookErr))
   }finally{
    finishStarted(false)
   }
   return
  }
  const currentLive=running.get(s.id)
  if(currentLive&&currentLive!==claimedLive)return
  if(currentLive===claimedLive)running.delete(s.id)
  lastTurnOutcome.set(s.id,'failed')
  flushingSessions.delete(s.id)
  s.status='failed';s.phase=undefined;s.error=String(e)
  s.messages.push({id:uid(),role:'error',text:'Could not start the manager: '+String(e),at:Date.now()})
  await save('sessions',s).catch(()=>{});notify()
 })
 return started
}
function validateTeamInput(
 teamRaw:unknown,
 provider:unknown,
 model:unknown,
 effort:unknown,
 access:unknown,
 customModel?:boolean,
 ceoCustomModel?:boolean,
):TeamPlan{
 const res=validateTeamChoice(teamRaw,provider,model,effort,access,providerAvailability(),{
  managers:currentManagers(),
  savedCustomModels:state.config.customModels,
  customModel,
  ceoCustomModel,
 })
 if(!res.ok)throw Error(res.error)
 return res.team
}
function validateWorkerInput(raw:unknown):{worker:WorkerChoice;isCustom:boolean}{
 const res=parseWorkerChoice(raw,{
  managers:currentManagers(),
  savedCustomModels:state.config.customModels,
  requireAvailable:false,
 })
 if(!res.ok)throw Error(res.error)
 return {worker:res.worker,isCustom:res.isCustom}
}
function check(v:unknown,msg:string):asserts v{if(!v)throw Error(msg)}
function field(s:unknown,max=100){check(typeof s==='string'&&s.trim()&&s.trim().length<=max&&!s.includes('\0'),'Enter a valid value up to '+max+' characters.');return s.trim()}
async function projectRefsForValidation(){
 const realRoot=await realpath(root).catch(()=>root)
 return Promise.all(state.projects.map(async p=>{
  const realProjectPath=await realpath(p.path).catch(()=>p.path)
  return {
   id:p.id,
   name:p.name,
   path:realProjectPath,
   ...(overlaps(realRoot,realProjectPath)?{managed:true}:{}),
  }
 }))
}
async function handleListDirs(b:any){
 return listDeviceFolders(b?.path,{
  home:realHome,
  projects:await projectRefsForValidation(),
  nativePickerAvailable:!testing&&!!pickerCommand(),
 })
}
async function handlePickFolder(){
 check(!testing,'Native folder picker is disabled in test mode. Enter an absolute folder path manually.')
 const picked=await picker.pick()
 if(picked.cancelled)return {cancelled:true}
 const validated=await validateProjectDirectory(picked.path,{
  home:realHome,
  projects:await projectRefsForValidation(),
  allowExisting:true,
 })
 check(!validated.overlapsProject,`This folder overlaps existing project "${validated.overlapsProject?.name||'another project'}".`)
 return {
  cancelled:false,
  path:validated.path,
  name:validated.name,
  ...(validated.existingProject?{existingProject:validated.existingProject}:{}),
 }
}
function hasActiveManagedWork(projectId:string){
 return state.runs.some(r=>r.source==='studio'&&r.project===projectId&&wait(r))
  ||state.sessions.some(s=>s.project===projectId&&(s.status==='running'||running.has(s.id)||flushingSessions.has(s.id)))
}
function resolveManagedProject(b:any){
 check(b&&typeof b==='object','Invalid request')
 check(b.path===undefined&&b.url===undefined&&b.remote===undefined&&b.remoteUrl===undefined,'Custom paths and remote URLs are not allowed.')
 const projectId=typeof b.project==='string'?b.project.trim():''
 check(projectId,'Choose a connected project.')
 const project=state.projects.find(p=>p.id===projectId)
 check(project,'Choose a connected project.')
 return project
}
async function handleGitPushPreview(b:any){
 const project=resolveManagedProject(b)
 return previewGitPush(project.id,project.path,{
  isManagedWorkActive:hasActiveManagedWork,
  locks:DEFAULT_PUSH_LOCKS,
 })
}
async function handleGitPush(b:any){
 const project=resolveManagedProject(b)
 check(b.confirmed===true,'Explicit confirmation is required before pushing to GitHub.')
 const release=projectGitLocks.acquire(project.id)
 check(release,GIT_OP_LOCK_ERROR)
 try{
  return await executeGitPush(
   {
    project:project.id,
    expectedRepo:typeof b.expectedRepo==='string'?b.expectedRepo:'',
    expectedBranch:typeof b.expectedBranch==='string'?b.expectedBranch:'',
    expectedSha:typeof b.expectedSha==='string'?b.expectedSha:'',
    confirmed:b.confirmed===true,
   },
   project.path,
   {
    isManagedWorkActive:hasActiveManagedWork,
    locks:DEFAULT_PUSH_LOCKS,
   },
  )
 }finally{
  release()
  pump()
 }
}
async function handleGitCommit(b:any){
 const project=resolveManagedProject(b)
 check(b.confirmed===true,'Explicit confirmation is required before committing.')
 const release=projectGitLocks.acquire(project.id)
 check(release,GIT_OP_LOCK_ERROR)
 try{
  return await executeGitCommit(
   {
    project:project.id,
    message:typeof b.message==='string'?b.message:'',
    files:Array.isArray(b.files)?b.files:[],
    expectedSha:typeof b.expectedSha==='string'?b.expectedSha:'',
    confirmed:b.confirmed===true,
   },
   project.path,
   {
    isManagedWorkActive:hasActiveManagedWork,
    locks:DEFAULT_PUSH_LOCKS,
   },
  )
 }finally{
  release()
  pump()
 }
}
const choices=['medium','high','xhigh']
async function change(b:any):Promise<any>{
 check(b&&typeof b==='object','Invalid request')
 const project=state.projects.find(p=>p.id===b.project)
 switch(b.action){
 case 'listDirs':return handleListDirs(b)
 case 'pickFolder':return handlePickFolder()
 case 'project':{
  if(b.path!==undefined&&b.path!==''){
   check(typeof b.path==='string','Enter a valid folder path.')
   const opts=parseProjectOptions(b)
   const refs=await projectRefsForValidation()
   const validated=await validateProjectDirectory(b.path,{home:realHome,projects:refs,allowExisting:true})
   if(validated.existingProject){
    const existing=state.projects.find(p=>p.id===validated.existingProject!.id)
    if(existing){notify();return {...existing,reused:true}}
   }
   check(!validated.overlapsProject,`This folder overlaps existing project "${validated.overlapsProject?.name||'another project'}".`)
   const name=validateProjectName(b.name)
   check(!state.projects.some(p=>p.name.toLowerCase()===name.toLowerCase()),'Choose a unique project name.')
   const id=uid()
   const p:Project={id,name,path:validated.path,...opts};await save('projects',p);state.projects.push(p);notify();return p
  }
  const opts=parseProjectOptions(b)
  const name=validateProjectName(b.name)
  check(!state.projects.some(p=>p.name.toLowerCase()===name.toLowerCase()),'Choose a unique project name.')
  const id=uid()
  const path=join(root,'projects',id)
  await mkdir(path,{mode:0o700})
  const p:Project={id,name,path,...opts};await save('projects',p);state.projects.push(p);notify();return p
 }
 case 'projectUpdate':{
  check(project,'Choose a connected project.')
  check(b.path===undefined,'Project path cannot be changed.')
  const name=validateProjectName(b.name)
  check(!state.projects.some(p=>p.id!==project.id&&p.name.toLowerCase()===name.toLowerCase()),'Choose a unique project name.')
  const opts=parseProjectOptions(b)
  const updated:Project={id:project.id,name,path:project.path,...opts}
  await save('projects',updated)
  const idx=state.projects.findIndex(p=>p.id===project.id)
  if(idx>=0)state.projects[idx]=updated
  notify();return updated
 }
 case 'settings':{
  check(choices.includes(b.effort)&&Number.isInteger(b.limit)&&b.limit>=1&&b.limit<=5&&Number.isInteger(b.budget)&&b.budget>=0&&b.budget<1e10,'Invalid settings.')
  const c={...state.config,effort:b.effort,limit:b.limit,budget:b.budget}
  if(b.workerDefault!==undefined){
   if(b.workerDefault===null)delete c.workerDefault
   else c.workerDefault=parseRoleDefault(b.workerDefault,'Default worker')
  }
  if(b.managerDefault!==undefined){
   if(b.managerDefault===null)delete c.managerDefault
   else c.managerDefault=parseRoleDefault(b.managerDefault,'Default manager')
  }
  if(b.teamDefault!==undefined){
   if(b.teamDefault===null)delete c.teamDefault
   else c.teamDefault=parseTeamRoleDefaults(b.teamDefault)
  }
  if(b.workerEffortByModel!==undefined){
   c.workerEffortByModel=parseModelEffortMemory(b.workerEffortByModel)
  }
  if(b.managerEffortByModel!==undefined){
   c.managerEffortByModel=parseModelEffortMemory(b.managerEffortByModel)
  }
  if(b.customModels!==undefined){
   c.customModels=parseCustomModelsMap(b.customModels)
  }
  await save('config',c);state.config=c;pump();break
 }
 case 'queuePause':{
  check(typeof b.paused==='boolean','Invalid pause state.')
  const c={...state.config,paused:b.paused};await save('config',c);state.config=c
  if(!c.paused)pump();else notify()
  return {paused:c.paused}
 }
 case 'task':{
  check(project&&/^[a-f0-9-]{36}$/.test(b.id)&&['backlog','ready','doing','done'].includes(b.stage),'Invalid task or project.')
  const old=state.tasks.find(x=>x.id===b.id)
  const t:Task={id:b.id,title:field(b.title),description:b.description?field(b.description,4000):'',project:b.project,stage:b.stage,runId:old&&old.project===b.project?old.runId:undefined}
  await save('tasks',t)
  if(old)Object.assign(old,t);else state.tasks.push(t)
  notify();break
 }
 case 'deleteTask':{
  const i=state.tasks.findIndex(t=>t.id===b.id);check(i>=0,'Task not found.')
  await remove('tasks',b.id);state.tasks.splice(i,1);notify();break
 }
 case 'launch':{
  check(!testing&&project,'Choose a managed project.')
  check(b.customModel===undefined||typeof b.customModel==='boolean','Invalid custom model option.')
  let provider:Provider
  let rawModelId:unknown
  if(b.provider!==undefined){
   check(isProvider(b.provider),'Choose a valid provider (codex, claude, or agy).')
   provider=b.provider
   rawModelId=b.model
  }else if(b.model==='helium'){
   provider='agy'
   rawModelId='gemini-helium'
  }else if(b.model==='opus'){
   provider='claude'
   rawModelId='claude-opus-5-5'
  }else{
   throw Error('Provider unavailable or permission missing.')
  }
  const selection=validateModelEffortSelection({
   provider,
   model:rawModelId,
   effort:b.effort,
   customModel:b.customModel===true,
   managers:currentManagers(),
   savedCustomModels:state.config.customModels,
   requireAvailable:true,
  })
  check(selection.ok,selection.ok?'':selection.error)
  if(provider!=='claude'&&isOpusModelId(selection.modelObj.id)){
   throw Error('Model/provider mismatch: Claude and Opus workers must use the claude provider.')
  }
  const modelKind=resolveWorkerModelKind(provider,selection.modelObj.id)
  const runEffort=toRunEffort(selection.effort)
  const engineEligible=isHeliumEngineRun({model:modelKind,provider,modelId:selection.modelObj.id})
  if(engineEligible){
   check(snap.helium&&choices.includes(selection.effort),'Helium launcher unavailable or effort below Medium.')
  }
  if(provider==='claude'){
   check(b.authorized===true,'Authorize your Claude subscription for this run before launching.')
   const isLegacyOpus=isLegacyOpusLauncher(provider,selection.modelObj.id,selection.effort)
   if(isLegacyOpus){
    check(snap.claude,'Claude Code subscription unavailable. Run: claude auth login --claudeai')
   }else{
    check(selection.manager.available,'Claude Code CLI is unavailable.')
   }
   check(claude,'Claude Code CLI is unavailable.')
   const authRes=await verifyClaudeSubscription({claudePath:claude,env:stripClaudeCredentialEnv(process.env)})
   check(authRes.ok,authRes.ok?'':authRes.error)
  }
  check(['plan','edit'].includes(b.mode),'Choose a worker mode.')
  check(b.verify===undefined||typeof b.verify==='boolean','Invalid validation option.')
  const verify=b.verify===true
  check(!verify||(engineEligible&&b.mode==='edit'),'Syntax validation is only available for Helium edit runs.')
  check(state.runs.filter(wait).length<35,'Queue full.')
  if(selection.isCustom)await persistCustomModel(provider,selection.modelObj.id)
  const task=state.tasks.find(t=>t.id===b.taskId)
  if(b.taskId)check(task&&task.project===project.id&&!state.runs.some(r=>r.id===task.runId&&wait(r)),'Task already running or project changed.')
  const parent=state.runs.find(r=>r.id===b.parent&&r.source==='studio'&&!wait(r))
  const linkedSession=typeof b.sessionId==='string'&&b.sessionId.trim()
   ?state.sessions.find(x=>x.id===b.sessionId.trim()&&x.project===project.id)
   :undefined
  const r:Run={
   id:uid(),
   name:field(b.name),
   project:project.id,
   model:modelKind,
   effort:runEffort,
   mode:b.mode,
   status:'queued',
   start:Date.now(),
   end:null,
   usage:empty(),
   events:[],
   files:[],
   report:'',
   diff:'',
   source:'studio',
   parent:parent?.id,
   brief:field(b.brief,8000),
   cwd:project.path,
   provider,
   modelId:selection.modelObj.id,
   requestedEffort:selection.effort,
   modelSource:selection.isCustom?'custom':(selection.modelObj.source??'fallback'),
   ...(provider==='claude'?{authorized:true}:{}),
   ...(verify?{verify:true}:{}),
   ...(linkedSession?{sessionId:linkedSession.id}:{}),
  }
  await save('runs',r);activeFullRuns.set(r.id,r);state.runs.push(summarizeRun(r))
  if(task){task.runId=r.id;task.stage='doing';await save('tasks',task)}
  pump();return {id:r.id}
 }
 case 'cancel':{
  const summary=state.runs.find(r=>r.id===b.id&&r.source==='studio'&&wait(r))
  check(summary,'Can only stop a Studio job that is still active.')
  if(summary.status==='queued'){
   const run=await loadRun(summary.id)
   check(run,'Run not found.')
   run.status='cancelled';run.end=Date.now();run.lastActivity=run.end;await saveRun(run);finalizeRun(run)
   const card=state.tasks.find(t=>t.runId===run.id&&t.stage==='doing')
   if(card){card.stage='ready';card.runId=undefined;await save('tasks',card)}
  }else if(isHeliumEngineRun(summary)){
   const res=await engine.cancel(summary.id)
   if(res==='missing'){
    const run=await loadRun(summary.id)
    if(run){
     run.status='cancelled';run.end=Date.now();run.lastActivity=run.end
     run.warn=run.warn||'Engine job folder was not found; stopped tracking in Studio.'
     await saveRun(run);finalizeRun(run)
    }
    const card=state.tasks.find(t=>t.runId===summary.id&&t.stage==='doing')
    if(card){card.stage='ready';await save('tasks',card)}
    pump()
   }else if(res==='requested'){
    void pollEngine()
   }
  }else active.get(summary.id)?.cancel()
  notify();break
 }
 case 'sessionCreate':{
  check(project,'Choose a managed project.')
  check(b.customModel===undefined||typeof b.customModel==='boolean','Invalid custom model option.')
  check(b.ceoCustomModel===undefined||typeof b.ceoCustomModel==='boolean','Invalid custom CEO model option.')
  const team=b.team!==undefined?validateTeamInput(b.team,b.provider,b.model,b.effort,b.access,b.customModel===true,b.ceoCustomModel===true):undefined
  const parsedWorker=b.worker!==undefined&&b.worker!==null?validateWorkerInput(b.worker):undefined
  let chosenModel=b.model
  let chosenEffort=b.effort
  if(!team){
   check(typeof b.access==='string','Choose a valid access level.')
   const checkRes=validateModelEffortSelection({
    provider:b.provider,
    model:b.model,
    effort:b.effort,
    access:b.access as Access,
    customModel:b.customModel===true,
    managers:currentManagers(),
    savedCustomModels:state.config.customModels,
    requireAvailable:true,
   })
   check(checkRes.ok,checkRes.ok?'':checkRes.error)
   chosenModel=checkRes.modelObj.id
   chosenEffort=checkRes.effort
   if(checkRes.isCustom)await persistCustomModel(b.provider,chosenModel)
  }else{
   if(team.ceoModel&&b.ceoCustomModel===true)await persistCustomModel(team.ceo,team.ceoModel)
   if(b.customModel===true&&typeof b.model==='string')await persistCustomModel(b.provider,b.model.trim())
  }
  if(parsedWorker?.isCustom)await persistCustomModel(parsedWorker.worker.provider,parsedWorker.worker.model)
  check(state.sessions.length<200,'Too many sessions. Delete some first.')
  check(running.size<4,'Four managers are already working. Wait for one to finish.')
  const deferTurn=b.deferTurn===true
  check(b.deferTurn===undefined||typeof b.deferTurn==='boolean','Invalid deferTurn option.')
  let text:string
  if(deferTurn){
   check(b.text===undefined||(typeof b.text==='string'&&b.text.length<=12000&&!b.text.includes('\0')),'Enter a valid value up to 12000 characters.')
   text=typeof b.text==='string'?b.text.trim():''
  }else{
   text=field(b.text,12000)
  }
  if(!deferTurn)check(!projectGitLocks.isHeld(project.id),GIT_OP_LOCK_ERROR)
  const title=b.title?field(b.title,60):undefined
  const s=newSession({
   project:project.id,
   provider:b.provider,
   model:chosenModel,
   effort:chosenEffort,
   access:b.access,
   title:title||(deferTurn&&!text?'New chat':undefined),
   ...(team?{team}:{}),
   ...(parsedWorker?{worker:parsedWorker.worker}:{}),
   ...(project.instructions?{instructions:project.instructions}:{}),
  },text)
  await save('sessions',s);state.sessions.push(s)
  if(deferTurn){notify();return {id:s.id}}
  return await startCreatedSession(s,project.path,text,{
   startTurn,
   save:sess=>save('sessions',sess),
   notify,
   logError:msg=>console.error(msg),
  })
 }
 case 'sessionSend':{
  const s=state.sessions.find(x=>x.id===b.id);check(s,'Session not found.')
  check(!approvingSessions.has(s.id),'An approval is already in progress for this session.')
  const p=state.projects.find(x=>x.id===s.project);check(p,'This session\'s project was removed.')
  check(b.team===undefined&&b.ceoEffort===undefined,'Team settings cannot be changed on an existing session.')
  check(b.provider===undefined||b.provider===s.provider,'Manager provider cannot be changed on an existing session.')
  check(b.customModel===undefined||typeof b.customModel==='boolean','Invalid custom model option.')
  let nextModel=b.model===undefined?s.model:b.model
  let nextEffort=b.effort===undefined?s.effort:b.effort
  const modelOrEffortChanged=(b.model!==undefined&&nextModel!==s.model)||(b.effort!==undefined&&nextEffort!==s.effort)
  if(s.team){
   validateTeamInput(s.team,s.provider,nextModel,nextEffort,s.access,b.customModel===true,Boolean(s.team.ceoModel))
  }else if(b.model!==undefined||b.effort!==undefined){
   const checkRes=validateModelEffortSelection({
    provider:s.provider,
    model:nextModel,
    effort:nextEffort,
    access:s.access,
    customModel:b.customModel===true,
    managers:currentManagers(),
    savedCustomModels:state.config.customModels,
    requireAvailable:true,
   })
   check(checkRes.ok,checkRes.ok?'':checkRes.error)
   nextModel=checkRes.modelObj.id
   nextEffort=checkRes.effort
   if(checkRes.isCustom)await persistCustomModel(s.provider,nextModel)
  }
  const attachments=await resolveMessageAttachments(root,s.id,b.attachments)
  let text:string
  if(attachments.items.length>0){
   check(b.text===undefined||(typeof b.text==='string'&&b.text.length<=12000&&!b.text.includes('\0')),'Enter a valid value up to 12000 characters.')
   text=typeof b.text==='string'?b.text.trim():''
  }else{
   text=field(b.text,12000)
  }
  const isBusy=running.has(s.id)||flushingSessions.has(s.id)||s.status==='running'
  const action=decideDelivery({
   busy:isBusy,
   hasQueue:Boolean(s.queue?.length),
   canInject:running.has(s.id)&&!flushingSessions.has(s.id),
   modelOrEffortChanged,
  })
  if(action==='inject'){
   const delivered=await injectIntoSession(s,{
    text,
    items:attachments.items,
    images:attachments.paths,
   })
   if(delivered){
    await save('sessions',s)
    notify()
    return {ok:true,delivery:'delivered',messageId:delivered.id,session:publicSession(s)}
   }
  }
  if(action==='inject'||action==='queue'||action==='queue-and-flush'){
   const qItem:QueuedMessage={
    id:uid(),
    text,
    at:Date.now(),
    ...(attachments.items.length>0?{images:attachments.items}:{}),
    ...(b.model!==undefined?{model:nextModel as string}:{}),
    ...(b.effort!==undefined?{effort:nextEffort as string}:{}),
    ...(b.customModel===true?{customModel:true}:{}),
   }
   const enq=enqueueMessage(s,qItem)
   check(enq.ok,enq.ok?'':enq.error)
   s.updated=Date.now()
   await save('sessions',s)
   if(shouldFlushAfterEnqueue({
    running:running.has(s.id),
    flushing:flushingSessions.has(s.id),
    status:s.status,
    lastOutcome:lastTurnOutcome.get(s.id),
    closing,
   })){
    flushingSessions.add(s.id)
    try{
     await flushQueuedTurn(s)
    }finally{
     flushingSessions.delete(s.id)
    }
   }
   notify()
   return {ok:true,delivery:'queued',messageId:qItem.id,session:publicSession(s)}
  }
  check(!projectGitLocks.isHeld(p.id),GIT_OP_LOCK_ERROR)
  check(running.size<4,'Four managers are already working. Wait for one to finish.')
  const prevModel=s.model,prevEffort=s.effort,prevTitle=s.title
  if(s.messages.length===0&&!text&&attachments.items.length>0&&(s.title==='New chat'||s.title==='New session')){
   s.title=formatAttachmentFallbackTitle(attachments.items.length,attachments.items[0]?.name)
  }
  s.model=nextModel as string;s.effort=nextEffort as string
  const started=await startTurn(s,p.path,text,attachments.items.length>0?attachments:undefined,{
   onPreClaimError:async e=>{
    s.model=prevModel;s.effort=prevEffort;s.title=prevTitle
    s.error=e instanceof Error?e.message:String(e)
    await save('sessions',s).catch(()=>{});notify()
   },
  })
  check(started,s.error||'Could not start the manager.')
  return {ok:true,delivery:'started',session:publicSession(s)}
 }
 case 'sessionQueueRemove':{
  const s=state.sessions.find(x=>x.id===b.id);check(s,'Session not found.')
  check(typeof b.messageId==='string'&&b.messageId.trim().length>0&&b.messageId.length<=128,'Missing queued message ID.')
  const removed=removeQueuedMessage(s,b.messageId)
  check(removed,'That queued message was already sent or removed.')
  s.updated=Date.now()
  await save('sessions',s)
  notify()
  return {ok:true,session:publicSession(s)}
 }
 case 'sessionQueueFlush':{
  const s=state.sessions.find(x=>x.id===b.id);check(s,'Session not found.')
  check(!running.has(s.id)&&!flushingSessions.has(s.id)&&s.status!=='running','The manager is still working.')
  check(!approvingSessions.has(s.id),'An approval is already in progress for this session.')
  const p=state.projects.find(x=>x.id===s.project);check(p,'This session\'s project was removed.')
  check(!projectGitLocks.isHeld(p.id),GIT_OP_LOCK_ERROR)
  check(Boolean(s.queue?.length),'No queued messages to send.')
  check(running.size<4,'Four managers are already working. Wait for one to finish.')
  flushingSessions.add(s.id)
  let ok=false
  try{
   ok=await flushQueuedTurn(s)
  }finally{
   flushingSessions.delete(s.id)
  }
  check(ok,s.error||'Could not send queued message.')
  return {ok:true,session:publicSession(s)}
 }
 case 'sessionStop':{const s=state.sessions.find(x=>x.id===b.id);check(s&&running.has(s.id),'This manager is not working.');running.get(s.id)!.cancel();break}
 case 'runPin':{
  check(typeof b.id==='string'&&b.id.trim()&&typeof b.pinned==='boolean','Invalid pin request.')
  const run=state.runs.find(r=>r.id===b.id);check(run,'Run not found.')
  const prev=[...new Set((state.config.pinnedRuns||[]).filter(id=>typeof id==='string'&&id!==b.id))]
  const pinnedRuns=b.pinned?[...prev,b.id].slice(-500):prev.slice(-500)
  const c={...state.config,pinnedRuns};await save('config',c);state.config=c;notify();break
 }
 case 'runRemove':{
  check(typeof b.id==='string'&&b.id.trim(),'Invalid run ID.')
  const run=state.runs.find(r=>r.id===b.id);check(run,'Run not found.')
  check(!wait(run),'Stop the run before removing it.')
  const pinnedRuns=(state.config.pinnedRuns||[]).filter(id=>id!==run.id)
  const hiddenPrev=(state.config.hiddenRuns||[]).filter(id=>id!==run.id)
  const hiddenRuns=run.source==='external'?[...hiddenPrev,run.id].slice(-5000):hiddenPrev.slice(-5000)
  const c={...state.config,pinnedRuns,hiddenRuns}
  await save('config',c);state.config=c
  await remove('runs',run.id)
  activeFullRuns.delete(run.id)
  runLru.delete(run.id)
  externalHashes.delete(run.id)
  const idx=state.runs.findIndex(r=>r.id===run.id)
  if(idx>=0)state.runs.splice(idx,1)
  for(const t of state.tasks)if(t.runId===run.id){t.runId=undefined;await save('tasks',t)}
  notify();break
 }
 case 'sessionUpdate':{
  const s=state.sessions.find(x=>x.id===b.id);check(s,'Session not found.')
  check(b.team===undefined&&b.ceoEffort===undefined,'Team settings cannot be changed on an existing session.')
  let touched=false
  let nextTitle:string|undefined
  let nextAccess:Access|undefined
  let workerChanged=false
  let nextWorker:WorkerChoice|undefined
  let nextWorkerCustom=false
  if(b.title){nextTitle=field(b.title,60)}
  if(b.access){
   check(!running.has(s.id)&&!flushingSessions.has(s.id)&&s.status!=='running','Stop the manager before changing access.')
   check(!approvingSessions.has(s.id),'An approval is already in progress for this session.')
   if(s.team)validateTeamInput(s.team,s.provider,s.model,s.effort,b.access,true,Boolean(s.team.ceoModel))
   else check(typeof b.access==='string'&&validChoice(s.provider,s.model,s.effort,b.access as Access,{managers:currentManagers(),savedCustomModels:state.config.customModels,customModel:true}),'Invalid access level.')
   nextAccess=b.access as Access
  }
  if(b.worker!==undefined){
   check(!approvingSessions.has(s.id),'An approval is already in progress for this session.')
   if(b.worker===null){
    workerChanged=true
    nextWorker=undefined
   }else{
    const validated=validateWorkerInput(b.worker)
    workerChanged=true
    nextWorker=validated.worker
    nextWorkerCustom=validated.isCustom
   }
  }
  if(b.pinned!==undefined)check(typeof b.pinned==='boolean','Invalid pin state.')
  if(nextTitle!==undefined){s.title=nextTitle;touched=true}
  if(nextAccess!==undefined){s.access=nextAccess;touched=true}
  if(workerChanged){
   if(nextWorker){
    if(nextWorkerCustom)await persistCustomModel(nextWorker.provider,nextWorker.model)
    s.worker=nextWorker
   }else{
    delete s.worker
   }
   touched=true
  }
  if(typeof b.pinned==='boolean')s.pinned=b.pinned
  if(touched)s.updated=Date.now()
  await save('sessions',s);notify()
  return {ok:true,session:publicSession(s)}
 }
 case 'handoff':{
  check(project,'Choose a managed project.')
  return {project:project.id,text:handoff(project,state.runs,state.tasks)}
 }
 case 'dispatchApprove':{
  const s=state.sessions.find(x=>x.id===b.id);check(s,'Session not found.')
  check(typeof b.messageId==='string'&&b.messageId.trim().length>0&&b.messageId.length<=128,'Missing proposal message ID.')
  check(b.verify===undefined||typeof b.verify==='boolean','Invalid validation option.')
  check(b.authorized===undefined||typeof b.authorized==='boolean','Invalid authorization option.')
  check(b.project===undefined||b.project===s.project,'Proposal does not match this session project.')
  check(!approvingSessions.has(s.id),'An approval is already in progress for this session.')
  check(!running.has(s.id)&&!flushingSessions.has(s.id)&&s.status==='idle'&&s.phase===undefined&&!s.queue?.length,'The manager is still working or this session is not idle.')
  const p=state.projects.find(x=>x.id===s.project);check(p,'This session\'s project was removed.')
  const latest=s.messages.at(-1)
  check(latest&&latest.id===b.messageId,'This proposal is stale. Refresh the session before approving.')
  const key=`${s.id}:${latest.id}`
  check(!approvedProposals.has(key),'This proposal was already approved.')
  const mgrs=currentManagers()
  const prop=proposal(s,mgrs)
  check(prop,'No valid worker proposal is available for approval.')
  const targetProvider:Provider=prop.provider??'agy'
  const targetModel:string=prop.modelId??'gemini-helium'
  const targetCustom=prop.customModel===true
  const targetKind=resolveWorkerModelKind(targetProvider,targetModel)
  const targetEngineEligible=isHeliumEngineRun({model:targetKind,provider:targetProvider,modelId:targetModel})
  const needsAuth=workerRequiresAuthorization({provider:targetProvider,model:targetModel})
  const verify=b.verify===true
  check(!verify||(targetEngineEligible&&prop.mode==='edit'),'Syntax validation is only available for Helium edit runs.')
  if(needsAuth){
   check(b.authorized===true,'Authorize your Claude subscription for this task before launching.')
  }
  approvingSessions.add(s.id)
  try{
   const launched=await change({
    action:'launch',
    project:p.id,
    name:prop.name,
    brief:prop.brief,
    provider:targetProvider,
    model:targetModel,
    effort:prop.effort,
    customModel:targetCustom,
    mode:prop.mode,
    verify,
    authorized:needsAuth&&b.authorized===true,
    sessionId:s.id,
   }) as {id:string}
   approvedProposals.add(key)
   const verifyNote=verify?' · syntax validation enabled':''
   const workerLabel=targetEngineEligible?'Helium':formatModelLabel(mgrs,targetProvider,targetModel)
   s.messages.push({
    id:uid(),
    role:'assistant',
    text:`Dispatched ${workerLabel} worker "${prop.name}" (${prop.mode}, ${effortLabel(prop.effort)}${verifyNote}) for this project. Run ID: ${launched.id}`,
    at:Date.now(),
    ...(s.team?{agent:'pm' as const}:{}),
   })
   if(s.messages.length>600)s.messages.splice(0,s.messages.length-600)
   s.updated=Date.now()
   await save('sessions',s)
   notify()
   return {id:launched.id,project:p.id,name:prop.name,mode:prop.mode,effort:prop.effort,verify,provider:targetProvider,model:targetModel}
  }finally{
   approvingSessions.delete(s.id)
  }
 }
 case 'sessionDelete':{
  const i=state.sessions.findIndex(x=>x.id===b.id);check(i>=0,'Session not found.')
  check(!running.has(b.id)&&!flushingSessions.has(b.id)&&state.sessions[i].status!=='running','Stop the manager before deleting this session.')
  check(!approvingSessions.has(b.id),'An approval is already in progress for this session.')
  const deletedId=state.sessions[i].id
  await remove('sessions',b.id);state.sessions.splice(i,1)
  lastTurnOutcome.delete(b.id)
  for(const k of approvedProposals)if(k.startsWith(b.id+':'))approvedProposals.delete(k)
  const uploadsDir=await verifiedUploadsDir(root,deletedId).catch(()=>null)
  if(uploadsDir){
   await rm(uploadsDir,{recursive:true,force:true}).catch(()=>{})
  }
  notify();break
 }
 case 'refresh':void quota();void sync();void discovery.refresh(true).then(()=>notify());break
 default:throw Error('Unknown command.')
 }
 return {ok:true}
}
const valid=(s?:string)=>[host+':'+port,'localhost:'+port].includes(s||'')
let chain=Promise.resolve()
const server=createServer(async(req,res)=>{
 const rawUrl=req.url||'/'
 let url:URL
 try{
  if(!rawUrl.startsWith('/')||rawUrl.startsWith('//')||rawUrl.includes('\\'))throw Error('Invalid URL')
  url=new URL(rawUrl,'http://'+host)
  if(url.origin!=='http://'+host)throw Error('Invalid URL')
 }catch{res.writeHead(400);res.end();return}
 const origin='http://'+req.headers.host
 if(!valid(req.headers.host)||req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site'){res.writeHead(403);res.end();return}
 res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer')
 const isApi=isApiPath(url.pathname)
 const isRead=req.method==='GET'||req.method==='HEAD'
 if(isApi||!isRead||!isPublicAsset(url.pathname)){
  const auth=authorize(req,authToken)
  if(auth==='exchange'){
   res.writeHead(302,{
    'Set-Cookie':serializeAuthCookie(authToken),
    Location:stripTokenParam(rawUrl),
    'Cache-Control':'no-store',
   })
   res.end()
   return
  }
  if(auth!=='ok'){
   if(isApi){
    res.writeHead(401,{'Content-Type':'application/json','Cache-Control':'no-store'})
    res.end(req.method==='HEAD'?'':JSON.stringify({error:AUTH_MESSAGE}))
   }else{
    res.writeHead(401,{
     'Content-Type':'text/html; charset=utf-8',
     'Cache-Control':'no-store',
     'X-Content-Type-Options':'nosniff',
     'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'",
    })
    res.end(req.method==='HEAD'?'':authRequiredHtml(url.searchParams.has('token')))
   }
   return
  }
 }
 if(url.pathname.startsWith('/api/studio/uploads/')){
  const fetchSite=req.headers['sec-fetch-site']
  if(fetchSite!==undefined&&fetchSite!=='same-origin'&&fetchSite!=='none'){res.writeHead(403);res.end();return}
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return}
  const m=url.pathname.match(/^\/api\/studio\/uploads\/([^/]+)\/([^/]+)$/)
  if(!m){res.writeHead(404);res.end();return}
  let sid='',filename=''
  try{sid=decodeURIComponent(m[1]!);filename=decodeURIComponent(m[2]!)}catch{res.writeHead(400);res.end();return}
  if(!isSafeUuid(sid)||!isSafeUploadFilename(filename)||!state.sessions.some(x=>x.id.toLowerCase()===sid.toLowerCase())){res.writeHead(404);res.end();return}
  const filePath=await resolveUploadPath(root,sid,filename)
  if(!filePath){res.writeHead(404);res.end();return}
  const openFlags=fsConstants.O_RDONLY|(fsConstants.O_NOFOLLOW??0)
  const handle=await open(filePath,openFlags).catch(()=>null)
  if(!handle){res.writeHead(404);res.end();return}
  let handleClosed=false
  const closeHandle=()=>{if(!handleClosed){handleClosed=true;void handle.close().catch(()=>{})}}
  try{
   const st=await handle.stat().catch(()=>null)
   if(!st||!st.isFile()){closeHandle();res.writeHead(404);res.end();return}
   const ext=filename.slice(filename.lastIndexOf('.')+1).toLowerCase() as keyof typeof EXT_TO_MIME
   const mime=EXT_TO_MIME[ext]
   if(!mime){closeHandle();res.writeHead(404);res.end();return}
   res.writeHead(200,{
    'Content-Type':mime,
    'Content-Length':String(st.size),
    'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy':'same-origin',
    'Cache-Control':'private, max-age=31536000, immutable',
   })
   if(req.method==='HEAD'){closeHandle();res.end();return}
   const stream=handle.createReadStream({autoClose:true})
   handleClosed=true
   stream.on('error',()=>{if(!res.headersSent)res.writeHead(404);res.end()})
   res.on('close',()=>{if(!stream.destroyed)stream.destroy()})
   stream.pipe(res)
  }catch{
   closeHandle()
   if(!res.headersSent)res.writeHead(404)
   res.end()
  }
  return
 }
 if(url.pathname==='/api/studio/upload'){
  res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store')
  let tooLarge=false
  let notFound=false
  try{
   check(req.headers['x-orkestra']==='1','Invalid client')
   check(req.method==='POST'&&req.headers.origin===origin,'Invalid origin or method')
   const sid=url.searchParams.get('session')||''
   if(closing||!isSafeUuid(sid)||!state.sessions.some(x=>x.id.toLowerCase()===sid.toLowerCase())){
    notFound=true;throw Error('Session not found.')
   }
   const rawName=url.searchParams.get('name')||'image'
   const contentType=String(req.headers['content-type']||'')
   const declaredLen=Number(req.headers['content-length']||0)
   if(declaredLen>MAX_IMAGE_BYTES){tooLarge=true;throw Error('Image exceeds the 20 MB limit.')}
   const chunks:Buffer[]=[]
   let total=0
   for await(const part of req){
    const buf=Buffer.isBuffer(part)?part:Buffer.from(part)
    total+=buf.length
    if(total>MAX_IMAGE_BYTES){tooLarge=true;throw Error('Image exceeds the 20 MB limit.')}
    chunks.push(buf)
   }
   if(closing||!state.sessions.some(x=>x.id.toLowerCase()===sid.toLowerCase())){
    notFound=true;throw Error('Session not found.')
   }
   const saved=await persistImageUpload(root,sid,Buffer.concat(chunks),contentType,rawName)
   res.end(JSON.stringify(saved))
  }catch(e){
   if(tooLarge){
    res.statusCode=413
    res.setHeader('Connection','close')
   }else if(notFound){
    res.statusCode=404
   }else{
    res.statusCode=400
   }
   res.end(JSON.stringify({error:e instanceof Error?e.message:'Image upload failed.'}))
  }
  return
 }
 if(url.pathname!=='/api/studio'){
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return}
  return handler(req,res)
 }
 res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store')
 try{
  check(req.headers['x-orkestra']==='1','Invalid client')
  if(req.method==='GET'){
   const id=url.searchParams.get('id'),sid=url.searchParams.get('session')
   if(sid){
    const s=state.sessions.find(x=>x.id===sid)
    check(s,'Session not found.')
    res.end(JSON.stringify(publicSession(s)));return
   }
   const data=id?await loadRun(id):snapshot()
   check(data,'Run not found.');res.end(JSON.stringify(data));return
  }
  check(req.method==='POST'&&req.headers.origin===origin&&isJsonContentType(req.headers['content-type']),'Invalid origin or method')
  let raw='';req.setEncoding('utf8')
  for await(const part of req){raw+=part;check(raw.length<512000,'Request too large')}
  const b=JSON.parse(raw)
  if(b&&typeof b==='object'&&b.action==='listDirs'){
   res.end(JSON.stringify(await handleListDirs(b)));return
  }
  if(b&&typeof b==='object'&&b.action==='pickFolder'){
   res.end(JSON.stringify(await handlePickFolder()));return
  }
  if(b&&typeof b==='object'&&b.action==='gitPushPreview'){
   res.end(JSON.stringify(await handleGitPushPreview(b)));return
  }
  if(b&&typeof b==='object'&&b.action==='gitPush'){
   res.end(JSON.stringify(await handleGitPush(b)));return
  }
  if(b&&typeof b==='object'&&b.action==='gitCommit'){
   res.end(JSON.stringify(await handleGitCommit(b)));return
  }
  const result=chain.then(()=>change(b));chain=result.then(()=>{},()=>{})
  res.end(JSON.stringify(await result))
 }catch(e){res.statusCode=400;res.end(JSON.stringify({error:e instanceof Error?e.message:'Request failed.'}))}
})
server.on('upgrade',(req,socket,head)=>{
 if(!valid(req.headers.host)||req.headers.origin!=='http://'+req.headers.host||req.url!=='/live')return socket.destroy()
 if(authorize(req,authToken)!=='ok'){
  socket.on('error',()=>{})
  socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  return
 }
 ws.handleUpgrade(req,socket,head,c=>{c.on('error',()=>{});c.send(String(revision))})
})
await pollEngine()
await sync()
server.listen(port,host,()=>console.log(`Studio URL: http://${host}:${port}/?token=${authToken}`))
void quota()
void discovery.refresh(false).then(()=>notify())
const syncTimer=setInterval(()=>void sync(),3500)
const engineTimer=setInterval(()=>{if(engine.hasActive())void pollEngine()},1500)
const quotaTimer=setInterval(()=>{if(ws.clients.size)void quota()},180000)
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{
 if(closing)return
 closing=true
 const runningEntries=[...running.values()]
 const runningChildren=runningEntries.map(m=>m.child).filter((c):c is NonNullable<typeof c>=>Boolean(c))
 await shutdownGracefully({
  clearTimers:()=>{clearInterval(syncTimer);clearInterval(engineTimer);clearInterval(quotaTimer)},
  cancelActive:()=>{for(const a of active.values())a.cancel()},
  cancelRunning:()=>{for(const m of runningEntries)m.cancel()},
  closeServer:()=>server.close(),
  terminateSockets:()=>{for(const c of ws.clients)c.terminate()},
  pendingChain:chain,
  runningChildren,
  hasActiveWorkers:active.size>0,
  hasRunningWithoutChild:runningEntries.some(m=>!m.child),
  closeDb:()=>db.close(),
  exit:code=>process.exit(code),
  logError:msg=>console.error(msg),
 })
})
