'use client'
import {useEffect,useMemo,useState} from 'react'
import {
 AlertCircle,
 AlertTriangle,
 Check,
 CheckCircle2,
 CircleDashed,
 Clock3,
 Eye,
 Folder,
 FolderPlus,
 MessagesSquare,
 Network,
 Pause,
 Play,
 RefreshCw,
 Square,
 Terminal,
 Wifi,
 WifiOff,
 X,
} from 'lucide-react'
import type {Project,Provider as ProviderId,Run,SessionInfo,Snapshot} from './types'
import {active,accessLabel,cap,duration,label,managerKind,model,providerIconKind,runEffort,statuses,time} from './view'
import {effortLabel} from './models'
import {Provider} from './Timeline'
import {getTeamRoles,normalizeTeamPlan,teamPhaseLabel} from './TeamChat'

export type RunValidation={state:string;summary:string;attempts:number}
export type LiveRun=Run&{
 lastActivity?:number
 projectLabel?:string
 validation?:RunValidation
}
export type ConfigWithPause=Snapshot['config']&{paused?:boolean}

export type ConnectionKind='live'|'stale'|'offline'
export type ConnectionInfo={kind:ConnectionKind;label:string;detail:string}

export const EXTERNAL_SCOPE='external'
export const EXT_GROUP_PREFIX='ext:'
export const STALE_ACTIVITY_MS=180_000
export const STALE_SYNC_MS=32_000

export function isPausedConfig(config:Snapshot['config']|undefined):boolean{
 return Boolean((config as ConfigWithPause|undefined)?.paused)
}

export function isExternalRun(r:LiveRun):boolean{
 return r.source==='external'||r.project===EXTERNAL_SCOPE
}

export function isManagedActiveRun(r:LiveRun):boolean{
 return r.source==='studio'&&active(r)
}

export function externalProjectLabel(r:LiveRun):string{
 const raw=typeof r.projectLabel==='string'?r.projectLabel.trim():''
 return raw||'Imported CLI'
}

export function projectLabelForRun(r:LiveRun,projects:Project[]):string{
 if(isExternalRun(r))return externalProjectLabel(r)
 return projects.find(p=>p.id===r.project)?.name||(typeof r.projectLabel==='string'&&r.projectLabel.trim())||r.project||'Workspace'
}

export function buildScopeOptions(projects:Project[],runs:LiveRun[]):{managed:Project[];externalLabels:string[]}{
 const seen=new Set<string>()
 for(const r of runs){
  if(isExternalRun(r))seen.add(externalProjectLabel(r))
 }
 const externalLabels=[...seen].sort((a,b)=>a.toLowerCase().localeCompare(b.toLowerCase())||a.localeCompare(b))
 return {managed:projects,externalLabels}
}

export function matchesProjectScope(r:LiveRun,scope:string):boolean{
 if(!scope)return true
 if(scope===EXTERNAL_SCOPE)return isExternalRun(r)
 if(scope.startsWith(EXT_GROUP_PREFIX)){
  const target=scope.slice(EXT_GROUP_PREFIX.length)
  return isExternalRun(r)&&externalProjectLabel(r)===target
 }
 return !isExternalRun(r)&&r.project===scope
}

export function scopeLabel(scope:string,projects:Project[]):string{
 if(!scope)return 'All projects'
 if(scope===EXTERNAL_SCOPE)return 'Imported runs'
 if(scope.startsWith(EXT_GROUP_PREFIX))return scope.slice(EXT_GROUP_PREFIX.length)
 return projects.find(p=>p.id===scope)?.name||'Selected project'
}

export function isActiveManager(s:SessionInfo):boolean{
 return s.status==='running'
}

export function sessionModelLabel(s:Snapshot,provider:ProviderId,id:string):string{
 const own=s.managers.find(m=>m.provider===provider)?.models.find(x=>x.id===id)
 if(own)return own.label
 for(const m of s.managers){
  const hit=m.models.find(x=>x.id===id)
  if(hit)return hit.label
 }
 return id
}

export type ActiveSessionDisplay={
 isTeam:boolean
 phase?:'ceo'|'pm'
 roleLabel:string
 roleTagClass:string
 statusLabel:string
 providerKind:string
 isNeutralTeamIcon:boolean
 modelLabel:string
 detailLabel:string
 secondaryLabel?:string
 secondaryTitle?:string
 fullSummary?:string
 eventFallback:string
}

export function resolveManagerDisplay(s:Snapshot,sess:SessionInfo):ActiveSessionDisplay{
 const team=normalizeTeamPlan(sess.team)
 if(!team){
  return {
   isTeam:false,
   roleLabel:'Manager',
   roleTagClass:'live-chip live-chip-mgr',
   statusLabel:'Running',
   providerKind:managerKind(sess.provider),
   isNeutralTeamIcon:false,
   modelLabel:sessionModelLabel(s,sess.provider,sess.model),
   detailLabel:sess.effort?cap(sess.effort):'Default',
   eventFallback:'Turn in progress…',
  }
 }
 const {ceo,pm}=getTeamRoles(team,{provider:sess.provider,model:sess.model},s.managers)
 const ceoEffort=effortLabel(team.ceoEffort)
 const pmEffort=effortLabel(sess.effort)
 const pmAccess=accessLabel[sess.access]
 const eventFallback=teamPhaseLabel(sess.phase,team,{provider:sess.provider,model:sess.model},s.managers)
 if(sess.phase==='ceo'){
  const otherTitle=`Next: PM ${pm.providerLabel} ${pm.modelLabel} (${pmEffort} · ${pmAccess})`
  return {
   isTeam:true,
   phase:'ceo',
   roleLabel:'CEO',
   roleTagClass:'team-role-tag team-role-ceo',
   statusLabel:'Running',
   providerKind:managerKind(ceo.provider),
   isNeutralTeamIcon:false,
   modelLabel:ceo.modelLabel,
   detailLabel:`${ceoEffort} · Read-only`,
   secondaryLabel:`Next: PM ${pm.modelLabel}`,
   secondaryTitle:otherTitle,
   fullSummary:`Team session, CEO deciding. Active: CEO ${ceo.providerLabel} ${ceo.modelLabel}, ${ceoEffort}, Read-only. Next: PM ${pm.providerLabel} ${pm.modelLabel}, ${pmEffort}, ${pmAccess}.`,
   eventFallback,
  }
 }
 if(sess.phase==='pm'){
  const otherTitle=`CEO: ${ceo.providerLabel} ${ceo.modelLabel} (${ceoEffort} · Read-only)`
  return {
   isTeam:true,
   phase:'pm',
   roleLabel:'PM',
   roleTagClass:'team-role-tag team-role-pm',
   statusLabel:'Running',
   providerKind:managerKind(pm.provider),
   isNeutralTeamIcon:false,
   modelLabel:pm.modelLabel,
   detailLabel:`${pmEffort} · ${pmAccess}`,
   secondaryLabel:`CEO: ${ceo.modelLabel}`,
   secondaryTitle:otherTitle,
   fullSummary:`Team session, PM managing. Active: PM ${pm.providerLabel} ${pm.modelLabel}, ${pmEffort}, ${pmAccess}. CEO: ${ceo.providerLabel} ${ceo.modelLabel}, ${ceoEffort}, Read-only.`,
   eventFallback,
  }
 }
 return {
  isTeam:true,
  roleLabel:'Team',
  roleTagClass:'team-role-tag team-role-neutral',
  statusLabel:'Running',
  providerKind:'team',
  isNeutralTeamIcon:true,
  modelLabel:`${ceo.modelLabel} → ${pm.modelLabel}`,
  detailLabel:`CEO ${ceoEffort} · Read-only`,
  secondaryLabel:`PM ${pm.providerLabel}: ${pmEffort} · ${pmAccess}`,
  secondaryTitle:`PM: ${pm.providerLabel} ${pm.modelLabel} (${pmEffort} · ${pmAccess})`,
  fullSummary:`Team session running. CEO: ${ceo.providerLabel} ${ceo.modelLabel}, ${ceoEffort}, Read-only. PM: ${pm.providerLabel} ${pm.modelLabel}, ${pmEffort}, ${pmAccess}.`,
  eventFallback,
 }
}

export function lastEventText(r:LiveRun):string{
 if(Array.isArray(r.events)){
  for(let i=r.events.length-1;i>=0;i--){
   const line=r.events[i]?.trim()
   if(line)return line
  }
 }
 if(r.status==='queued')return 'Waiting for dispatch slot'
 return 'No events observed yet'
}

export type ActivityInfo={
 timestamp:number|null
 ageMs:number|null
 stale:boolean
 label:string
}

export function activityInfo(
 item:{status:string;lastActivity?:number},
 now:number,
 thresholdMs=STALE_ACTIVITY_MS,
):ActivityInfo{
 if(item.status==='queued'){
  return {timestamp:null,ageMs:null,stale:false,label:'Queued'}
 }
 const ts=item.lastActivity
 if(typeof ts==='number'&&Number.isFinite(ts)&&ts>0){
  const ageMs=Math.max(0,now-ts)
  const stale=ageMs>=thresholdMs
  const ago=ageMs<2000?'just now':`${time(ageMs)} ago`
  return {
   timestamp:ts,
   ageMs,
   stale,
   label:stale?`Stale · ${ago}`:`Seen ${ago}`,
  }
 }
 return {timestamp:null,ageMs:null,stale:false,label:'Activity unknown'}
}

export function computeConnectionState({
 live,
 error,
 lastSync,
 now,
 staleAfterMs=STALE_SYNC_MS,
}:{
 live:boolean
 error:string
 lastSync:number
 now:number
 staleAfterMs?:number
}):ConnectionInfo{
 const syncAge=lastSync>0?Math.max(0,now-lastSync):null
 const ageLabel=syncAge===null?'':syncAge<2000?'synced just now':`synced ${time(syncAge)} ago`
 const syncFresh=syncAge!==null&&syncAge<=staleAfterMs

 if(error){
  if(syncFresh)return {kind:'stale',label:'Stale',detail:`Refresh failed · ${ageLabel}`}
  return {kind:'offline',label:'Disconnected',detail:ageLabel?`Lost connection · ${ageLabel}`:'Lost connection · retrying'}
 }
 if(!live){
  if(syncFresh)return {kind:'stale',label:'Reconnecting',detail:`Socket offline · ${ageLabel}`}
  return {kind:'offline',label:'Disconnected',detail:ageLabel?`Socket offline · ${ageLabel}`:'Socket offline · retrying'}
 }
 if(syncAge!==null&&!syncFresh){
  return {kind:'stale',label:'Stale',detail:`Socket open · ${ageLabel}`}
 }
 return {kind:'live',label:'Live',detail:ageLabel||'Connected'}
}

export type LiveGroup={
 key:string
 label:string
 kind:'managed'|'external'
 projectId?:string
 path?:string
 workers:LiveRun[]
 managers:SessionInfo[]
}

export function buildLiveGroups({
 projects,
 runs,
 sessions,
 scope,
}:{
 projects:Project[]
 runs:LiveRun[]
 sessions:SessionInfo[]
 scope:string
}):LiveGroup[]{
 const map=new Map<string,LiveGroup>()
 const ensure=(key:string,init:Omit<LiveGroup,'workers'|'managers'>)=>{
  let g=map.get(key)
  if(!g){g={...init,workers:[],managers:[]};map.set(key,g)}
  return g
 }

 for(const r of runs){
  if(!active(r)||!matchesProjectScope(r,scope))continue
  if(isExternalRun(r)){
   const name=externalProjectLabel(r)
   ensure(`ext:${name}`,{key:`ext:${name}`,label:name,kind:'external'}).workers.push(r)
  }else{
   const proj=projects.find(p=>p.id===r.project)
   const name=proj?.name||(typeof r.projectLabel==='string'&&r.projectLabel.trim())||r.project||'Workspace'
   ensure(`proj:${r.project}`,{key:`proj:${r.project}`,label:name,kind:'managed',projectId:r.project,path:proj?.path}).workers.push(r)
  }
 }

 const includeManagers=scope!==EXTERNAL_SCOPE&&!scope.startsWith(EXT_GROUP_PREFIX)
 if(includeManagers){
  for(const sess of sessions){
   if(!isActiveManager(sess))continue
   if(scope&&sess.project!==scope)continue
   const proj=projects.find(p=>p.id===sess.project)
   const name=proj?.name||sess.project||'Workspace'
   ensure(`proj:${sess.project}`,{key:`proj:${sess.project}`,label:name,kind:'managed',projectId:sess.project,path:proj?.path}).managers.push(sess)
  }
 }

 const rank=(r:LiveRun)=>r.status==='running'?0:1
 const groups=[...map.values()]
 for(const g of groups){
  g.workers.sort((a,b)=>rank(a)-rank(b)||b.start-a.start)
  g.managers.sort((a,b)=>b.updated-a.updated)
 }
 groups.sort((a,b)=>{
  if(a.kind!==b.kind)return a.kind==='managed'?-1:1
  return a.label.localeCompare(b.label)
 })
 return groups
}

function validationTone(state:string):'pass'|'fail'|'pending'{
 const s=state.toLowerCase()
 if(['pass','passed','ok','success','verified','valid'].includes(s))return 'pass'
 if(['fail','failed','error','invalid','rejected'].includes(s))return 'fail'
 return 'pending'
}

export interface LiveRosterProps{
 s:Snapshot
 runs:LiveRun[]
 scope:string
 live:boolean
 error:string
 lastSync:number
 now:number
 inspect:(id:string)=>void
 stopRun:(id:string)=>Promise<void>
 stopManager:(id:string)=>Promise<void>
 openManager:(sessionId:string,projectId:string)=>void
 startManager:(projectId:string)=>void
 newRun:(projectId:string)=>void
 connectFolder:()=>void
 togglePause:(paused:boolean)=>Promise<void>
}

export default function LiveRoster({
 s,
 runs,
 scope,
 live,
 error,
 lastSync,
 now,
 inspect,
 stopRun,
 stopManager,
 openManager,
 startManager,
 newRun,
 connectFolder,
 togglePause,
}:LiveRosterProps){
 const [confirmKey,setConfirmKey]=useState('')
 const [busyKey,setBusyKey]=useState('')
 const [pausing,setPausing]=useState(false)
 const [actionError,setActionError]=useState('')

 const paused=isPausedConfig(s.config)
 const conn=computeConnectionState({live,error,lastSync,now})
 const groups=useMemo(
  ()=>buildLiveGroups({projects:s.projects,runs,sessions:s.sessions,scope}),
  [s.projects,runs,s.sessions,scope],
 )

 const counts=useMemo(()=>{
  let running=0,queued=0,external=0,managers=0
  for(const g of groups){
   managers+=g.managers.length
   for(const w of g.workers){
    if(w.status==='queued')queued++
    else running++
    if(isExternalRun(w))external++
   }
  }
  return {running,queued,external,managers,total:running+queued+managers}
 },[groups])

 useEffect(()=>{
  if(!confirmKey)return
  const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')setConfirmKey('')}
  document.addEventListener('keydown',onKey)
  return()=>document.removeEventListener('keydown',onKey)
 },[confirmKey])

 useEffect(()=>{
  if(!confirmKey)return
  const alive=groups.some(g=>
   g.workers.some(w=>`run:${w.id}`===confirmKey&&isManagedActiveRun(w))||
   g.managers.some(m=>`mgr:${m.id}`===confirmKey&&isActiveManager(m)),
  )
  if(!alive)setConfirmKey('')
 },[confirmKey,groups])

 const targetProject=scope===EXTERNAL_SCOPE||scope.startsWith(EXT_GROUP_PREFIX)?'':scope
 const activeScopeName=scopeLabel(scope,s.projects)
 const hasProjects=s.projects.length>0

 async function handleStop(key:string,fn:()=>Promise<void>){
  if(busyKey)return
  setBusyKey(key)
  setActionError('')
  try{
   await fn()
   setConfirmKey('')
  }catch(err){
   setActionError(err instanceof Error?err.message:String(err))
  }finally{
   setBusyKey('')
  }
 }

 async function handleTogglePause(){
  if(pausing)return
  setPausing(true)
  setActionError('')
  try{
   await togglePause(!paused)
  }catch(err){
   setActionError(err instanceof Error?err.message:String(err))
  }finally{
   setPausing(false)
  }
 }

 return <section className="live-panel" aria-label="Live roster">
  <div className="live-toolbar">
   <div className="live-metrics" role="status" aria-live="polite">
    <span className={'live-conn live-conn-'+conn.kind} title={conn.detail}>
     {conn.kind==='offline'?<WifiOff size={13}/>:conn.kind==='stale'?<AlertTriangle size={13}/>:<Wifi size={13}/>}
     <b>{conn.label}</b>
     <small>{conn.detail}</small>
    </span>
    <span className="live-sep" aria-hidden/>
    <span className="live-stat"><b>{counts.running}</b> running</span>
    <span className="live-stat"><b>{counts.queued}</b> queued</span>
    <span className="live-stat"><b>{counts.managers}</b> managers</span>
    {counts.external>0&&<span className="live-stat live-stat-ext"><b>{counts.external}</b> external</span>}
   </div>

   <div className="live-controls">
    <button
     type="button"
     className={'live-pause-btn'+(paused?' is-paused':'')}
     aria-pressed={paused}
     disabled={pausing}
     title={paused?'Dispatch is paused; running workers continue. Click to resume queue dispatch.':'Pause dispatching new and queued workers. Running workers continue.'}
     onClick={()=>void handleTogglePause()}
    >
     {pausing?<RefreshCw size={13} className="spin"/>:paused?<Play size={13}/>:<Pause size={13}/>}
     <span>{paused?'Resume dispatch':'Pause dispatch'}</span>
    </button>
    <button type="button" className="secondary live-btn-sm" onClick={connectFolder}>
     <FolderPlus size={14}/><span>Connect folder</span>
    </button>
   </div>
  </div>

  {paused&&<div className="live-notice live-notice-warn" role="status">
   <Pause size={14}/>
   <span><b>Dispatch paused</b> — queued and new runs wait until resumed. Running workers continue.</span>
   <button type="button" className="live-notice-action" disabled={pausing} onClick={()=>void handleTogglePause()}>Resume</button>
  </div>}

  {conn.kind!=='live'&&<div className={'live-notice live-notice-'+conn.kind} role="status">
   {conn.kind==='offline'?<WifiOff size={14}/>:<AlertTriangle size={14}/>}
   <span><b>{conn.label}</b> — {conn.detail}. Showing last known roster; controls may be delayed until reconnected.</span>
  </div>}

  {actionError&&<div className="live-notice live-notice-err" role="alert">
   <AlertCircle size={14}/>
   <span>{actionError}</span>
   <button type="button" className="live-icon-dismiss" aria-label="Dismiss error" onClick={()=>setActionError('')}><X size={14}/></button>
  </div>}

  {groups.length===0?<div className="live-empty">
   <div className="live-empty-copy">
    <CircleDashed size={18} className="live-empty-icon"/>
    <div>
     <h3>No live work{scope?` in ${activeScopeName}`:''}</h3>
     <p>{paused?'Dispatch is paused. Connect a folder, start a manager, or queue a run when ready.':'Active workers, queued runs, and running managers will appear here grouped by project.'}</p>
    </div>
   </div>
   <div className="live-empty-actions">
    <button type="button" className="secondary live-btn-sm" onClick={connectFolder}><FolderPlus size={14}/>Connect folder</button>
    <button type="button" className="secondary live-btn-sm" disabled={!hasProjects} onClick={()=>startManager(targetProject)}><MessagesSquare size={14}/>Start manager</button>
    <button type="button" className="primary live-btn-sm" disabled={!hasProjects} onClick={()=>newRun(targetProject)}><Play size={14}/>New run</button>
   </div>
  </div>:<div className="live-groups">
   {groups.map(group=>{
    const isExt=group.kind==='external'
    const runCount=group.workers.filter(w=>w.status==='running').length
    const queueCount=group.workers.filter(w=>w.status==='queued').length
    const mgrCount=group.managers.length
    const metaParts:string[]=[]
    if(runCount)metaParts.push(`${runCount} running`)
    if(queueCount)metaParts.push(`${queueCount} queued`)
    if(mgrCount)metaParts.push(`${mgrCount} ${mgrCount===1?'manager':'managers'}`)
    return <section className={'live-group'+(isExt?' is-external':'')} key={group.key} aria-label={group.label}>
     <header className="live-group-head">
      <div className="live-group-title">
       {isExt?<Terminal size={14}/>:<Folder size={14}/>}
       <b>{group.label}</b>
       <span className={'live-origin '+(isExt?'live-origin-ext':'live-origin-managed')}>{isExt?'External · read-only':'Managed'}</span>
       <span className="live-group-meta">{metaParts.join(' · ')}</span>
      </div>
      {!isExt&&group.projectId&&<div className="live-group-actions">
       <button type="button" className="live-link-btn" onClick={()=>startManager(group.projectId!)}>
        <MessagesSquare size={13}/><span>Start manager</span>
       </button>
       <button type="button" className="live-link-btn" onClick={()=>newRun(group.projectId!)}>
        <Play size={13}/><span>New run</span>
       </button>
      </div>}
     </header>

     <div className="live-cols" aria-hidden>
      <span>Work &amp; last event</span>
      <span>Model / effort</span>
      <span>Elapsed</span>
      <span>Activity</span>
      <span className="live-cols-act">Controls</span>
     </div>

     <div className="live-rows" role="list">
      {group.managers.map(sess=>{
       const key=`mgr:${sess.id}`
       const confirming=confirmKey===key
       const busy=busyKey===key
       const act=activityInfo({status:sess.status,lastActivity:sess.updated},now)
       const display=resolveManagerDisplay(s,sess)
       const titleText=sess.title||'Untitled session'
       const eventText=sess.preview||display.eventFallback
       const mainAriaLabel=display.isTeam?`${titleText}. ${display.fullSummary} ${eventText}`:undefined
       const mainTitle=display.isTeam?`${titleText} — ${display.fullSummary}`:undefined
       const elapsedMs=Math.max(0,now-sess.created)
       return <div className={'live-row live-row-mgr'+(act.stale?' is-stale':'')} role="listitem" key={key}>
        <button type="button" className="live-main" onClick={()=>openManager(sess.id,sess.project)} aria-label={mainAriaLabel} title={mainTitle}>
         {display.isNeutralTeamIcon
          ?<span className="provider team" aria-hidden="true"><Network size={15}/></span>
          :<Provider kind={display.providerKind}/>}
         <span className="live-main-text">
          <span className="live-task-line">
           <b>{titleText}</b>
           <span className={display.roleTagClass}>{display.roleLabel}</span>
           <span className="pill running">{display.statusLabel}</span>
          </span>
          <small className="live-event">{eventText}</small>
         </span>
        </button>
        <span className="live-cell live-model" title={display.isTeam?display.fullSummary:undefined}>
         <b>{display.modelLabel}</b>
         <small>{display.detailLabel}</small>
         {display.secondaryLabel&&<small className="live-event" title={display.secondaryTitle}>{display.secondaryLabel}</small>}
        </span>
        <span className="live-cell live-elapsed" title={`Started ${new Date(sess.created).toLocaleString()}`}>
         {time(elapsedMs)}
        </span>
        <span className={'live-cell live-activity'+(act.stale?' is-stale':'')}>
         {act.stale&&<Clock3 size={12}/>}
         <span>{act.label}</span>
        </span>
        <div className="live-actions">
         {confirming?<div className="live-confirm" role="group" aria-label="Confirm stop manager">
          <button type="button" className="live-btn-danger-solid" disabled={busy} onClick={()=>void handleStop(key,()=>stopManager(sess.id))}>
           {busy?<RefreshCw size={12} className="spin"/>:<Check size={12}/>}Confirm stop
          </button>
          <button type="button" className="live-btn-ghost" disabled={busy} onClick={()=>setConfirmKey('')}>Cancel</button>
         </div>:<>
          <button type="button" className="live-act-btn" onClick={()=>openManager(sess.id,sess.project)}>
           <MessagesSquare size={13}/><span>Open thread</span>
          </button>
          <button type="button" className="live-act-btn live-act-stop" onClick={()=>setConfirmKey(key)}>
           <Square size={12}/><span>Stop</span>
          </button>
         </>}
        </div>
       </div>
      })}

      {group.workers.map(r=>{
       const key=`run:${r.id}`
       const ext=isExternalRun(r)
       const canStop=isManagedActiveRun(r)
       const confirming=canStop&&confirmKey===key
       const busy=busyKey===key
       const queued=r.status==='queued'
       const act=activityInfo({status:r.status,lastActivity:r.lastActivity},now)
       const ev=lastEventText(r)
       const elapsedMs=duration(r,now)
       const v=r.validation
       const vTone=v?validationTone(v.state):null
       return <div className={'live-row'+(ext?' is-ext':'')+(act.stale?' is-stale':'')+(queued?' is-queued':'')} role="listitem" key={key}>
        <button type="button" className="live-main" onClick={()=>inspect(r.id)}>
         <Provider kind={providerIconKind(r)}/>
         <span className="live-main-text">
          <span className="live-task-line">
           <b>{label(r)}</b>
           <span className={'pill '+r.status}>{queued?<Clock3 size={11}/>:<CircleDashed size={11}/>}{statuses[r.status]}</span>
           <span className="live-mode">{r.mode==='edit'?'Edit':'Read'}</span>
           {v&&vTone&&<span className={'live-val live-val-'+vTone} title={v.summary||`Validation: ${v.state}`}>
            {vTone==='pass'?<CheckCircle2 size={11}/>:vTone==='fail'?<AlertCircle size={11}/>:<RefreshCw size={11}/>}
            {`${cap(v.state)}${v.attempts>1?` ×${v.attempts}`:''}`}
           </span>}
          </span>
          <small className="live-event" title={ev}>{ev}</small>
         </span>
        </button>
        <span className="live-cell live-model">
         <b>{model(r)}</b>
         <small>{runEffort(r)}</small>
        </span>
        <span className="live-cell live-elapsed">
         {queued?(paused?'Paused':'Queued'):elapsedMs?time(elapsedMs):'0s'}
        </span>
        <span className={'live-cell live-activity'+(act.stale?' is-stale':'')}>
         {act.stale&&<Clock3 size={12}/>}
         <span>{queued&&paused?'Waiting (paused)':act.label}</span>
        </span>
        <div className="live-actions">
         {confirming?<div className="live-confirm" role="group" aria-label="Confirm stop worker">
          <button type="button" className="live-btn-danger-solid" disabled={busy} onClick={()=>void handleStop(key,()=>stopRun(r.id))}>
           {busy?<RefreshCw size={12} className="spin"/>:<Check size={12}/>}Confirm stop
          </button>
          <button type="button" className="live-btn-ghost" disabled={busy} onClick={()=>setConfirmKey('')}>Cancel</button>
         </div>:<>
          <button type="button" className="live-act-btn" onClick={()=>inspect(r.id)}>
           <Eye size={13}/><span>Inspect</span>
          </button>
          {canStop?<button type="button" className="live-act-btn live-act-stop" onClick={()=>setConfirmKey(key)}>
           <Square size={12}/><span>Stop</span>
          </button>:<span className="live-ro-badge">Read-only</span>}
         </>}
        </div>
       </div>
      })}
     </div>
    </section>
   })}
  </div>}
 </section>
}
