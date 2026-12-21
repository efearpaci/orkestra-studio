'use client'
import {memo,type ReactNode} from 'react'
import {
 AlertTriangle,
 Eye,
 GitCompareArrows,
 Loader2,
 Network,
 Shield,
} from 'lucide-react'
import type {
 Access,
 Manager,
 ManagerModel,
 MessageAgent,
 Project,
 ProjectDefaultCeo,
 SessionPhase,
 TeamPlan,
} from './types'
import {accessLabel,cap,clock,managerKind} from './view'
import {Provider} from './Timeline'

export type TeamProvider=ProjectDefaultCeo
export type TeamEffort=TeamPlan['ceoEffort']
export type TeamPhase=SessionPhase
export type TeamAgent=MessageAgent
export type {TeamPlan}

export type TeamRoleMeta={
 provider:TeamProvider
 providerLabel:string
 model:string
 modelLabel:string
}

export type TeamAvailability={
 ready:boolean
 ceoReady:boolean
 pmReady:boolean
 ceoMeta:TeamRoleMeta
 pmMeta:TeamRoleMeta
 ceoManager?:Manager
 pmManager?:Manager
 ceoModelObj?:ManagerModel
 pmModelObj?:ManagerModel
 ceoEffortSupported:boolean
 pmEffortSupported:boolean
 issues:string[]
 missingProviders:TeamProvider[]
}

export const TEAM_EFFORTS:readonly TeamEffort[]=['high','xhigh']

export const TEAM_MODELS:Record<TeamProvider,TeamRoleMeta>={
 codex:{
  provider:'codex',
  providerLabel:'Codex',
  model:'gpt-6.3-astra',
  modelLabel:'Astra 6.3',
 },
 claude:{
  provider:'claude',
  providerLabel:'Claude',
  model:'claude-opus-5-5',
  modelLabel:'Opus 5.5',
 },
}

export const DEFAULT_TEAM_PLAN:TeamPlan={ceo:'codex',ceoEffort:'high'}

export function isTeamProvider(v:unknown):v is TeamProvider{
 return v==='codex'||v==='claude'
}

export function isTeamEffort(v:unknown):v is TeamEffort{
 return v==='high'||v==='xhigh'
}

export function oppositeProvider(p:TeamProvider):TeamProvider{
 return p==='codex'?'claude':'codex'
}

export function normalizeTeamEffort(v:unknown):TeamEffort{
 return v==='xhigh'?'xhigh':'high'
}

export function normalizeTeamPlan(raw:unknown):TeamPlan|null{
 if(!raw||typeof raw!=='object')return null
 const obj=raw as {ceo?:unknown;ceoEffort?:unknown}
 if(!isTeamProvider(obj.ceo))return null
 return {
  ceo:obj.ceo,
  ceoEffort:normalizeTeamEffort(obj.ceoEffort),
 }
}

export function getTeamRoles(plan:TeamPlan):{ceo:TeamRoleMeta;pm:TeamRoleMeta}{
 return {
  ceo:TEAM_MODELS[plan.ceo],
  pm:TEAM_MODELS[oppositeProvider(plan.ceo)],
 }
}

export function readProjectDefaults(proj?:Project):{defaultCeo?:TeamProvider;defaultAccess?:'read'|'edit'}{
 if(!proj)return {}
 const out:{defaultCeo?:TeamProvider;defaultAccess?:'read'|'edit'}={}
 if(isTeamProvider(proj.defaultCeo))out.defaultCeo=proj.defaultCeo
 if(proj.defaultAccess==='read'||proj.defaultAccess==='edit')out.defaultAccess=proj.defaultAccess
 return out
}

export function resolveTeamAvailability(
 managers:Manager[],
 plan:TeamPlan,
 pmEffort:TeamEffort,
):TeamAvailability{
 const {ceo:ceoMeta,pm:pmMeta}=getTeamRoles(plan)
 const ceoManager=managers.find(m=>m.provider===ceoMeta.provider)
 const pmManager=managers.find(m=>m.provider===pmMeta.provider)
 const ceoModelObj=ceoManager?.models.find(m=>m.id===ceoMeta.model)
 const pmModelObj=pmManager?.models.find(m=>m.id===pmMeta.model)

 const ceoEffortSupported=!ceoModelObj||!ceoModelObj.efforts.length||ceoModelObj.efforts.includes(plan.ceoEffort)
 const pmEffortSupported=!pmModelObj||!pmModelObj.efforts.length||pmModelObj.efforts.includes(pmEffort)

 const ceoHasAnyTeamEffort=!ceoModelObj||!ceoModelObj.efforts.length||ceoModelObj.efforts.some(e=>e==='high'||e==='xhigh')
 const pmHasAnyTeamEffort=!pmModelObj||!pmModelObj.efforts.length||pmModelObj.efforts.some(e=>e==='high'||e==='xhigh')

 const issues:string[]=[]
 const missingProviders:TeamProvider[]=[]

 if(!ceoManager||!ceoManager.available){
  missingProviders.push(ceoMeta.provider)
  issues.push(
   ceoManager?.note
    ?`CEO ${ceoMeta.providerLabel} (${ceoMeta.modelLabel}) is unavailable. ${ceoManager.note}`
    :`CEO ${ceoMeta.providerLabel} (${ceoMeta.modelLabel}) is unavailable.`,
  )
 }else if(!ceoModelObj){
  missingProviders.push(ceoMeta.provider)
  issues.push(`CEO model ${ceoMeta.modelLabel} (${ceoMeta.model}) is missing on ${ceoMeta.providerLabel}.`)
 }else if(!ceoHasAnyTeamEffort){
  issues.push(`CEO ${ceoMeta.providerLabel} (${ceoMeta.modelLabel}) does not support High or XHigh effort.`)
 }else if(!ceoEffortSupported){
  issues.push(`CEO ${ceoMeta.providerLabel} (${ceoMeta.modelLabel}) does not support ${cap(plan.ceoEffort)} effort.`)
 }

 if(!pmManager||!pmManager.available){
  missingProviders.push(pmMeta.provider)
  issues.push(
   pmManager?.note
    ?`PM ${pmMeta.providerLabel} (${pmMeta.modelLabel}) is unavailable. ${pmManager.note}`
    :`PM ${pmMeta.providerLabel} (${pmMeta.modelLabel}) is unavailable.`,
  )
 }else if(!pmModelObj){
  missingProviders.push(pmMeta.provider)
  issues.push(`PM model ${pmMeta.modelLabel} (${pmMeta.model}) is missing on ${pmMeta.providerLabel}.`)
 }else if(!pmHasAnyTeamEffort){
  issues.push(`PM ${pmMeta.providerLabel} (${pmMeta.modelLabel}) does not support High or XHigh effort.`)
 }else if(!pmEffortSupported){
  issues.push(`PM ${pmMeta.providerLabel} (${pmMeta.modelLabel}) does not support ${cap(pmEffort)} effort.`)
 }

 const ceoReady=Boolean(ceoManager?.available&&ceoModelObj&&ceoHasAnyTeamEffort&&ceoEffortSupported)
 const pmReady=Boolean(pmManager?.available&&pmModelObj&&pmHasAnyTeamEffort&&pmEffortSupported)

 return {
  ready:ceoReady&&pmReady,
  ceoReady,
  pmReady,
  ceoMeta,
  pmMeta,
  ceoManager,
  pmManager,
  ceoModelObj,
  pmModelObj,
  ceoEffortSupported,
  pmEffortSupported,
  issues,
  missingProviders,
 }
}

export function teamPhaseLabel(phase:TeamPhase|undefined,plan:TeamPlan):string{
 const {ceo,pm}=getTeamRoles(plan)
 if(phase==='ceo')return `${ceo.providerLabel} (${ceo.modelLabel}) is deciding…`
 if(phase==='pm')return `${pm.providerLabel} (${pm.modelLabel}) is managing…`
 return 'Team working…'
}

export function teamButtonSummary(plan:TeamPlan):string{
 const {ceo,pm}=getTeamRoles(plan)
 return `Team · ${ceo.providerLabel} → ${pm.providerLabel}`
}

export function TeamModeSwitch({
 mode,
 onChange,
}:{
 mode:'single'|'team'
 onChange:(next:'single'|'team')=>void
}){
 return <div className="team-mode-switch" role="group" aria-label="Conversation mode" data-testid="composer-mode-switch">
  <button
   type="button"
   data-testid="mode-single"
   aria-pressed={mode==='single'}
   className={'team-mode-btn'+(mode==='single'?' is-active':'')}
   onClick={()=>onChange('single')}
  >
   <span>Single</span>
  </button>
  <button
   type="button"
   data-testid="mode-team"
   aria-pressed={mode==='team'}
   className={'team-mode-btn'+(mode==='team'?' is-active':'')}
   onClick={()=>onChange('team')}
  >
   <Network size={13} aria-hidden="true"/>
   <span>Team</span>
  </button>
 </div>
}

export function TeamPopoverForm({
 plan,
 pmEffort,
 access,
 ceoEffortId,
 pmEffortId,
 availability,
 onSwap,
 onChangeCeoEffort,
 onChangePmEffort,
}:{
 plan:TeamPlan
 pmEffort:TeamEffort
 access:Access
 ceoEffortId:string
 pmEffortId:string
 availability:TeamAvailability
 onSwap:()=>void
 onChangeCeoEffort:(next:TeamEffort)=>void
 onChangePmEffort:(next:TeamEffort)=>void
}){
 const {ceoMeta,pmMeta}=availability
 return <div className="team-pop-form">
  <div className="team-pop-roles">
   <div className={'team-pop-role'+(!availability.ceoReady?' is-unavailable':'')}>
    <div className="team-pop-role-top">
     <span className="team-role-tag team-role-ceo">CEO</span>
     <span className="team-role-perm"><Eye size={11} aria-hidden="true"/>Read-only</span>
    </div>
    <div className="team-pop-role-model">
     <Provider kind={managerKind(ceoMeta.provider)}/>
     <span className="team-pop-role-copy">
      <b>{ceoMeta.modelLabel}</b>
      <small>{ceoMeta.providerLabel}{!availability.ceoReady?' · unavailable':''}</small>
     </span>
    </div>
    <label className="team-pop-effort" htmlFor={ceoEffortId}>
     <span>Effort</span>
     <select
      id={ceoEffortId}
      data-testid="team-ceo-effort"
      value={plan.ceoEffort}
      onChange={e=>onChangeCeoEffort(normalizeTeamEffort(e.target.value))}
     >
      {TEAM_EFFORTS.map(ef=><option key={ef} value={ef}>{cap(ef)}</option>)}
     </select>
    </label>
   </div>

   <div className="team-pop-swap-row">
    <button
     type="button"
     data-testid="team-pop-swap-btn"
     className="team-swap-btn"
     aria-label={`Swap CEO and PM (currently ${ceoMeta.providerLabel} CEO, ${pmMeta.providerLabel} PM)`}
     onClick={onSwap}
    >
     <GitCompareArrows size={13} aria-hidden="true"/>
     <span>Swap roles</span>
    </button>
   </div>

   <div className={'team-pop-role'+(!availability.pmReady?' is-unavailable':'')}>
    <div className="team-pop-role-top">
     <span className="team-role-tag team-role-pm">PM</span>
     <span className="team-role-perm">
      {access==='auto'?<AlertTriangle size={11} aria-hidden="true"/>:access==='read'?<Eye size={11} aria-hidden="true"/>:<Shield size={11} aria-hidden="true"/>}
      {accessLabel[access]}
     </span>
    </div>
    <div className="team-pop-role-model">
     <Provider kind={managerKind(pmMeta.provider)}/>
     <span className="team-pop-role-copy">
      <b>{pmMeta.modelLabel}</b>
      <small>{pmMeta.providerLabel}{!availability.pmReady?' · unavailable':''}</small>
     </span>
    </div>
    <label className="team-pop-effort" htmlFor={pmEffortId}>
     <span>Effort</span>
     <select
      id={pmEffortId}
      data-testid="team-pm-effort"
      value={pmEffort}
      onChange={e=>onChangePmEffort(normalizeTeamEffort(e.target.value))}
     >
      {TEAM_EFFORTS.map(ef=><option key={ef} value={ef}>{cap(ef)}</option>)}
     </select>
    </label>
   </div>
  </div>

  <p className="team-pop-note">
   Access controls the Project Manager. The CEO is always read-only.
  </p>
  <p className="team-pop-quota">
   Both {ceoMeta.providerLabel} and {pmMeta.providerLabel} receive each request and use quota.
  </p>
 </div>
}

export function TeamSetupStrip({
 plan,
 pmEffort,
 access,
 availability,
 onSwap,
 onBackToSingle,
 onConfigure,
}:{
 plan:TeamPlan
 pmEffort:TeamEffort
 access:Access
 availability:TeamAvailability
 onSwap:()=>void
 onBackToSingle:()=>void
 onConfigure:()=>void
}){
 const {ceoMeta,pmMeta}=availability
 return <div className="team-strip" data-testid="team-setup-strip" role="region" aria-label="Team plan roles">
  <div className="team-strip-roles">
   <button
    type="button"
    className={'team-strip-chip'+(!availability.ceoReady?' is-unavailable':'')}
    title="Configure CEO effort"
    onClick={onConfigure}
   >
    <Provider kind={managerKind(ceoMeta.provider)}/>
    <span className="team-role-tag team-role-ceo">CEO</span>
    <span className="team-strip-name">{ceoMeta.modelLabel}</span>
    <span className="team-strip-meta">{cap(plan.ceoEffort)} · Read-only</span>
   </button>

   <button
    type="button"
    data-testid="team-swap-btn"
    className="team-strip-swap"
    title={`Swap CEO and PM (${pmMeta.providerLabel} as CEO, ${ceoMeta.providerLabel} as PM)`}
    aria-label="Swap CEO and PM"
    onClick={onSwap}
   >
    <GitCompareArrows size={13} aria-hidden="true"/>
    <span>Swap</span>
   </button>

   <button
    type="button"
    className={'team-strip-chip'+(!availability.pmReady?' is-unavailable':'')}
    title="Configure PM effort"
    onClick={onConfigure}
   >
    <Provider kind={managerKind(pmMeta.provider)}/>
    <span className="team-role-tag team-role-pm">PM</span>
    <span className="team-strip-name">{pmMeta.modelLabel}</span>
    <span className="team-strip-meta">{cap(pmEffort)} · {accessLabel[access]}</span>
   </button>

   <button
    type="button"
    data-testid="team-back-single-btn"
    className="team-strip-exit"
    aria-label="Switch back to single manager"
    onClick={onBackToSingle}
   >
    Single
   </button>
  </div>
  <p className="team-strip-quota" data-testid="team-quota-notice">
   Both {ceoMeta.providerLabel} and {pmMeta.providerLabel} see your message and use quota. Access applies to the PM, and the CEO stays read-only.
  </p>
 </div>
}

export function TeamLockedPopover({
 plan,
 pmEffort,
 access,
}:{
 plan:TeamPlan
 pmEffort:TeamEffort
 access:Access
}){
 const {ceo,pm}=getTeamRoles(plan)
 return <div className="team-locked-pop" data-testid="chat-team-locked-model">
  <div className="composer-pop-head">Team plan (fixed)</div>
  <div className="team-locked-row">
   <Provider kind={managerKind(ceo.provider)}/>
   <span className="team-pop-role-copy">
    <b><span className="team-role-tag team-role-ceo">CEO</span> {ceo.modelLabel}</b>
    <small>{ceo.providerLabel} · {cap(plan.ceoEffort)} · Read-only</small>
   </span>
  </div>
  <div className="team-locked-row">
   <Provider kind={managerKind(pm.provider)}/>
   <span className="team-pop-role-copy">
    <b><span className="team-role-tag team-role-pm">PM</span> {pm.modelLabel}</b>
    <small>{pm.providerLabel} · {cap(pmEffort)} · {accessLabel[access]}</small>
   </span>
  </div>
  <p className="team-pop-note">
   Providers and models cannot be changed mid-session.
  </p>
 </div>
}

export function TeamThreadHeader({
 plan,
 pmEffort,
 access,
 status,
 phase,
}:{
 plan:TeamPlan
 pmEffort:TeamEffort
 access:Access
 status:'idle'|'running'|'failed'|undefined
 phase?:TeamPhase
}){
 const {ceo,pm}=getTeamRoles(plan)
 const ceoActive=status==='running'&&phase==='ceo'
 const pmActive=status==='running'&&phase==='pm'
 return <section
  className="chat-team-bar"
  data-testid="chat-team-header"
  aria-label="Team roles"
 >
  <div className="chat-team-roles">
   <span className={'chat-team-role-pill'+(ceoActive?' is-phase-active':'')}>
    <Provider kind={managerKind(ceo.provider)}/>
    <span className="team-role-tag team-role-ceo">CEO</span>
    <b>{ceo.modelLabel}</b>
    <small>{cap(plan.ceoEffort)} · Read-only</small>
    {ceoActive&&<span className="chat-team-phase-dot" aria-label="Deciding"/>}
   </span>
   <span className="chat-team-arrow" aria-hidden="true">→</span>
   <span className={'chat-team-role-pill'+(pmActive?' is-phase-active':'')}>
    <Provider kind={managerKind(pm.provider)}/>
    <span className="team-role-tag team-role-pm">PM</span>
    <b>{pm.modelLabel}</b>
    <small>{cap(pmEffort)} · {accessLabel[access]}</small>
    {pmActive&&<span className="chat-team-phase-dot" aria-label="Managing"/>}
   </span>
  </div>
  <span className="chat-team-lock-note">
   {status==='running'
    ?(phase==='ceo'?'CEO deciding':phase==='pm'?'PM managing':'Running')
    :'Fixed for this chat'}
  </span>
 </section>
}

export type TeamMessageBlockProps={
 agent:TeamAgent
 plan:TeamPlan
 access:Access
 at:number
 children:ReactNode
}

export const TeamMessageBlock=memo(function TeamMessageBlock({
 agent,
 plan,
 access,
 at,
 children,
}:TeamMessageBlockProps){
 const {ceo,pm}=getTeamRoles(plan)
 const meta=agent==='ceo'?ceo:pm
 const isCeo=agent==='ceo'
 const roleTitle=isCeo?'CEO decision':'PM answer'
 const permText=isCeo?'Read-only':accessLabel[access]
 return <article
  className={'chat-msg-team '+(isCeo?'chat-msg-ceo':'chat-msg-pm')}
  data-testid={isCeo?'chat-msg-ceo':'chat-msg-pm'}
  data-agent={agent}
  aria-label={`${isCeo?'CEO decision':'Project Manager answer'} from ${meta.providerLabel} ${meta.modelLabel}`}
 >
  <header className="chat-msg-team-head">
   <span className="chat-msg-team-identity">
    <Provider kind={managerKind(meta.provider)}/>
    <span className={'team-role-tag '+(isCeo?'team-role-ceo':'team-role-pm')}>{roleTitle}</span>
    <span className="chat-msg-team-model">{meta.providerLabel} · {meta.modelLabel}</span>
    <span className="chat-msg-team-perm">{permText}</span>
   </span>
   <span className="chat-msg-team-time">{clock(at)}</span>
  </header>
  <div className="chat-msg-assistant">{children}</div>
 </article>
},(prev,next)=>prev.agent===next.agent
 &&prev.at===next.at
 &&prev.plan.ceo===next.plan.ceo
 &&prev.plan.ceoEffort===next.plan.ceoEffort
 &&(prev.agent==='ceo'||prev.access===next.access)
 &&prev.children===next.children)

export function TeamPhaseStatus({
 plan,
 phase,
}:{
 plan:TeamPlan
 phase?:TeamPhase
}){
 const label=teamPhaseLabel(phase,plan)
 return <div className="chat-working chat-team-working" data-testid="chat-team-phase" role="status" aria-live="polite">
  <Loader2 size={14} className="spin"/>
  <span className={'team-role-tag '+(phase==='ceo'?'team-role-ceo':phase==='pm'?'team-role-pm':'team-role-neutral')}>
   {phase==='ceo'?'CEO':phase==='pm'?'PM':'Team'}
  </span>
  <span>{label}</span>
 </div>
}
