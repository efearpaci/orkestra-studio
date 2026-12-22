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
 ModelEffortMemory,
 Project,
 ProjectDefaultCeo,
 Provider as ProviderId,
 RoleDefault,
 SessionPhase,
 TeamPlan,
 TeamRoleDefaults,
 WorkerChoice,
} from './types'
import {accessLabel,cap,clock,managerKind} from './view'
import {
 PROVIDER_LABELS,
 agyEffortSuffix,
 effortLabel,
 formatModelLabel,
 formatWorkerSummary,
 isBelowMinHeliumEffort,
 isHeliumModelId,
 isOpusModelId,
 isProvider,
 validateModelEffortSelection,
 workerRequiresAuthorization,
 workerRouteNote,
} from './models'
import {ModelPicker,type ModelPickerValue} from './ModelPicker'
import {Provider} from './Timeline'

export type TeamProvider=ProjectDefaultCeo
export type TeamEffort=string
export type TeamPhase=SessionPhase
export type TeamAgent=MessageAgent
export type {TeamPlan}

export type TeamRoleMeta={
 provider:ProviderId
 providerLabel:string
 model:string
 modelLabel:string
}

export type TeamPmOverride={
 provider:ProviderId
 model:string
 customModel?:boolean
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
 missingProviders:ProviderId[]
}

export const TEAM_EFFORTS:readonly ('high'|'xhigh')[]=['high','xhigh']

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

export function isTeamEffort(v:unknown):v is 'high'|'xhigh'{
 return v==='high'||v==='xhigh'
}

export function oppositeProvider(p:TeamProvider):TeamProvider{
 return p==='codex'?'claude':'codex'
}

export function normalizeTeamEffort(v:unknown):'high'|'xhigh'{
 return v==='xhigh'?'xhigh':'high'
}

export function normalizeTeamPlan(raw:unknown):TeamPlan|null{
 if(!raw||typeof raw!=='object')return null
 const obj=raw as {ceo?:unknown;ceoEffort?:unknown;ceoModel?:unknown}
 if(typeof obj.ceoModel==='string'&&obj.ceoModel.trim()){
  if(!isProvider(obj.ceo))return null
  const ef=typeof obj.ceoEffort==='string'?(obj.ceoEffort.trim().toLowerCase()==='default'?'':obj.ceoEffort.trim().toLowerCase()):'high'
  return {
   ceo:obj.ceo,
   ceoEffort:ef,
   ceoModel:obj.ceoModel.trim(),
  }
 }
 if(!isTeamProvider(obj.ceo))return null
 return {
  ceo:obj.ceo,
  ceoEffort:normalizeTeamEffort(obj.ceoEffort),
 }
}

export function getTeamRoles(
 plan:TeamPlan,
 pmOverride?:{provider?:ProviderId;model?:string},
 managers?:readonly Manager[],
):{ceo:TeamRoleMeta;pm:TeamRoleMeta}{
 const legacyCeo=isTeamProvider(plan.ceo)?TEAM_MODELS[plan.ceo]:undefined
 const ceoModel=plan.ceoModel!==undefined?plan.ceoModel:(legacyCeo?.model||'gemini-helium')
 const ceoMeta:TeamRoleMeta={
  provider:plan.ceo,
  providerLabel:PROVIDER_LABELS[plan.ceo],
  model:ceoModel,
  modelLabel:formatModelLabel(managers,plan.ceo,ceoModel),
 }
 const fallbackPmProvider:ProviderId=isTeamProvider(plan.ceo)?oppositeProvider(plan.ceo):'codex'
 const pmProvider:ProviderId=pmOverride?.provider&&isProvider(pmOverride.provider)?pmOverride.provider:fallbackPmProvider
 const legacyPm=isTeamProvider(pmProvider)?TEAM_MODELS[pmProvider]:undefined
 const pmModel=pmOverride?.model||legacyPm?.model||'gemini-helium'
 const pmMeta:TeamRoleMeta={
  provider:pmProvider,
  providerLabel:PROVIDER_LABELS[pmProvider],
  model:pmModel,
  modelLabel:formatModelLabel(managers,pmProvider,pmModel),
 }
 return {ceo:ceoMeta,pm:pmMeta}
}

export function readProjectDefaults(proj?:Project):{
 defaultCeo?:TeamProvider
 defaultAccess?:'read'|'edit'
 defaultManager?:RoleDefault
 defaultTeam?:TeamRoleDefaults
}{
 if(!proj)return {}
 const out:{defaultCeo?:TeamProvider;defaultAccess?:'read'|'edit';defaultManager?:RoleDefault;defaultTeam?:TeamRoleDefaults}={}
 if(isTeamProvider(proj.defaultCeo))out.defaultCeo=proj.defaultCeo
 if(proj.defaultAccess==='read'||proj.defaultAccess==='edit')out.defaultAccess=proj.defaultAccess
 if(proj.defaultManager)out.defaultManager=proj.defaultManager
 if(proj.defaultTeam)out.defaultTeam=proj.defaultTeam
 return out
}

export function resolveTeamAvailability(
 managers:Manager[],
 plan:TeamPlan,
 pmEffort:string,
 pmOverride?:TeamPmOverride,
 options?:{ceoCustomModel?:boolean;savedCustomModels?:Partial<Record<ProviderId,string[]>>},
):TeamAvailability{
 const isExplicit=Boolean(plan.ceoModel||pmOverride)
 const {ceo:ceoMeta,pm:pmMeta}=getTeamRoles(plan,pmOverride,managers)
 const ceoManager=managers.find(m=>m.provider===ceoMeta.provider)
 const pmManager=managers.find(m=>m.provider===pmMeta.provider)
 const ceoModelObj=ceoManager?.models.find(m=>m.id===ceoMeta.model)
 const pmModelObj=pmManager?.models.find(m=>m.id===pmMeta.model)

 if(isExplicit){
  const ceoVal=validateModelEffortSelection({
   provider:ceoMeta.provider,
   model:ceoMeta.model,
   effort:plan.ceoEffort,
   access:'read',
   customModel:Boolean(options?.ceoCustomModel),
   managers,
   savedCustomModels:options?.savedCustomModels,
   requireAvailable:true,
  })
  const pmVal=validateModelEffortSelection({
   provider:pmMeta.provider,
   model:pmMeta.model,
   effort:pmEffort,
   customModel:Boolean(pmOverride?.customModel),
   managers,
   savedCustomModels:options?.savedCustomModels,
   requireAvailable:true,
  })
  const issues:string[]=[]
  const missingProviders:ProviderId[]=[]
  if(!ceoVal.ok){
   if(!ceoManager?.available)missingProviders.push(ceoMeta.provider)
   issues.push(`CEO ${ceoMeta.providerLabel}: ${ceoVal.error}`)
  }
  if(!pmVal.ok){
   if(!pmManager?.available)missingProviders.push(pmMeta.provider)
   issues.push(`PM ${pmMeta.providerLabel}: ${pmVal.error}`)
  }
  return {
   ready:ceoVal.ok&&pmVal.ok,
   ceoReady:ceoVal.ok,
   pmReady:pmVal.ok,
   ceoMeta,
   pmMeta,
   ceoManager,
   pmManager,
   ceoModelObj:ceoVal.ok?ceoVal.modelObj:ceoModelObj,
   pmModelObj:pmVal.ok?pmVal.modelObj:pmModelObj,
   ceoEffortSupported:ceoVal.ok,
   pmEffortSupported:pmVal.ok,
   issues,
   missingProviders,
  }
 }

 const ceoEffortSupported=!ceoModelObj||!ceoModelObj.efforts.length||ceoModelObj.efforts.includes(plan.ceoEffort)
 const pmEffortSupported=!pmModelObj||!pmModelObj.efforts.length||pmModelObj.efforts.includes(pmEffort)

 const ceoHasAnyTeamEffort=!ceoModelObj||!ceoModelObj.efforts.length||ceoModelObj.efforts.some(e=>e==='high'||e==='xhigh')
 const pmHasAnyTeamEffort=!pmModelObj||!pmModelObj.efforts.length||pmModelObj.efforts.some(e=>e==='high'||e==='xhigh')

 const issues:string[]=[]
 const missingProviders:ProviderId[]=[]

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

export function teamPhaseLabel(
 phase:TeamPhase|undefined,
 plan:TeamPlan,
 pmOverride?:{provider?:ProviderId;model?:string},
 managers?:readonly Manager[],
):string{
 const {ceo,pm}=getTeamRoles(plan,pmOverride,managers)
 if(phase==='ceo')return `${ceo.providerLabel} (${ceo.modelLabel}) is deciding…`
 if(phase==='pm')return `${pm.providerLabel} (${pm.modelLabel}) is managing…`
 return 'Team working…'
}

export function teamButtonSummary(
 plan:TeamPlan,
 pmOverride?:{provider?:ProviderId;model?:string},
 managers?:readonly Manager[],
):string{
 const {ceo,pm}=getTeamRoles(plan,pmOverride,managers)
 return `Team · ${ceo.providerLabel} → ${pm.providerLabel}`
}

function teamQuotaCopy(ceoProviderLabel:string,pmProviderLabel:string):string{
 if(ceoProviderLabel===pmProviderLabel){
  return `Both roles use ${ceoProviderLabel} and consume its quota on each request.`
 }
 return `Both ${ceoProviderLabel} and ${pmProviderLabel} receive each request and use quota.`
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
 managers,
 effortMemory,
 ceoCustomModel,
 pmCustomModel,
 onChangeCeoRole,
 onChangePmRole,
}:{
 plan:TeamPlan
 pmEffort:string
 access:Access
 ceoEffortId:string
 pmEffortId:string
 availability:TeamAvailability
 onSwap:()=>void
 onChangeCeoEffort:(next:'high'|'xhigh')=>void
 onChangePmEffort:(next:'high'|'xhigh')=>void
 managers?:readonly Manager[]
 effortMemory?:ModelEffortMemory
 ceoCustomModel?:boolean
 pmCustomModel?:boolean
 onChangeCeoRole?:(next:ModelPickerValue,memoryPatch?:ModelEffortMemory)=>void
 onChangePmRole?:(next:ModelPickerValue,memoryPatch?:ModelEffortMemory)=>void
}){
 const {ceoMeta,pmMeta}=availability
 const fullMode=Boolean(managers&&onChangeCeoRole&&onChangePmRole)
 return <div className="team-pop-form">
  <div className="team-pop-roles">
   <div className={'team-pop-role'+(!availability.ceoReady?' is-unavailable':'')}>
    <div className="team-pop-role-top">
     <span className="team-role-tag team-role-ceo">CEO</span>
     <span className="team-role-perm"><Eye size={11} aria-hidden="true"/>Read-only</span>
    </div>
    {fullMode?<ModelPicker
     managers={managers!}
     value={{provider:ceoMeta.provider,model:ceoMeta.model,effort:plan.ceoEffort,customModel:ceoCustomModel}}
     effortMemory={effortMemory}
     onChange={onChangeCeoRole!}
     compact
     idPrefix={ceoEffortId}
     testIdPrefix="team-ceo"
     showDiscoveryNote={!availability.ceoReady}
    />:<>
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
    </>}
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
    {fullMode?<ModelPicker
     managers={managers!}
     value={{provider:pmMeta.provider,model:pmMeta.model,effort:pmEffort,customModel:pmCustomModel}}
     effortMemory={effortMemory}
     onChange={onChangePmRole!}
     compact
     idPrefix={pmEffortId}
     testIdPrefix="team-pm"
     showDiscoveryNote={!availability.pmReady}
    />:<>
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
    </>}
   </div>
  </div>

  <p className="team-pop-note">
   Access controls the Project Manager. The CEO is always read-only.
  </p>
  <p className="team-pop-quota">
   {teamQuotaCopy(ceoMeta.providerLabel,pmMeta.providerLabel)}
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
 pmEffort:string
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
    title="Configure CEO model and effort"
    onClick={onConfigure}
   >
    <Provider kind={managerKind(ceoMeta.provider)}/>
    <span className="team-role-tag team-role-ceo">CEO</span>
    <span className="team-strip-name">{ceoMeta.modelLabel}</span>
    <span className="team-strip-meta">{effortLabel(plan.ceoEffort)} · Read-only</span>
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
    title="Configure PM model and effort"
    onClick={onConfigure}
   >
    <Provider kind={managerKind(pmMeta.provider)}/>
    <span className="team-role-tag team-role-pm">PM</span>
    <span className="team-strip-name">{pmMeta.modelLabel}</span>
    <span className="team-strip-meta">{effortLabel(pmEffort)} · {accessLabel[access]}</span>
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
   {teamQuotaCopy(ceoMeta.providerLabel,pmMeta.providerLabel)} Access applies to the PM, and the CEO stays read-only.
  </p>
 </div>
}

export function TeamLockedPopover({
 plan,
 pmEffort,
 access,
 pmProvider,
 pmModel,
 managers,
}:{
 plan:TeamPlan
 pmEffort:string
 access:Access
 pmProvider?:ProviderId
 pmModel?:string
 managers?:readonly Manager[]
}){
 const {ceo,pm}=getTeamRoles(plan,pmProvider||pmModel?{provider:pmProvider,model:pmModel}:undefined,managers)
 return <div className="team-locked-pop" data-testid="chat-team-locked-model">
  <div className="composer-pop-head">Team plan (fixed)</div>
  <div className="team-locked-row">
   <Provider kind={managerKind(ceo.provider)}/>
   <span className="team-pop-role-copy">
    <b><span className="team-role-tag team-role-ceo">CEO</span> {ceo.modelLabel}</b>
    <small>{ceo.providerLabel} · {effortLabel(plan.ceoEffort)} · Read-only</small>
   </span>
  </div>
  <div className="team-locked-row">
   <Provider kind={managerKind(pm.provider)}/>
   <span className="team-pop-role-copy">
    <b><span className="team-role-tag team-role-pm">PM</span> {pm.modelLabel}</b>
    <small>{pm.providerLabel} · {effortLabel(pmEffort)} · {accessLabel[access]}</small>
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
 pmProvider,
 pmModel,
 managers,
}:{
 plan:TeamPlan
 pmEffort:string
 access:Access
 status:'idle'|'running'|'failed'|undefined
 phase?:TeamPhase
 pmProvider?:ProviderId
 pmModel?:string
 managers?:readonly Manager[]
}){
 const {ceo,pm}=getTeamRoles(plan,pmProvider||pmModel?{provider:pmProvider,model:pmModel}:undefined,managers)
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
    <small>{effortLabel(plan.ceoEffort)} · Read-only</small>
    {ceoActive&&<span className="chat-team-phase-dot" aria-label="Deciding"/>}
   </span>
   <span className="chat-team-arrow" aria-hidden="true">→</span>
   <span className={'chat-team-role-pill'+(pmActive?' is-phase-active':'')}>
    <Provider kind={managerKind(pm.provider)}/>
    <span className="team-role-tag team-role-pm">PM</span>
    <b>{pm.modelLabel}</b>
    <small>{effortLabel(pmEffort)} · {accessLabel[access]}</small>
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
 pmProvider?:ProviderId
 pmModel?:string
 managers?:readonly Manager[]
 children:ReactNode
}

export const TeamMessageBlock=memo(function TeamMessageBlock({
 agent,
 plan,
 access,
 at,
 pmProvider,
 pmModel,
 managers,
 children,
}:TeamMessageBlockProps){
 const {ceo,pm}=getTeamRoles(plan,pmProvider||pmModel?{provider:pmProvider,model:pmModel}:undefined,managers)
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
 &&prev.plan.ceoModel===next.plan.ceoModel
 &&prev.pmProvider===next.pmProvider
 &&prev.pmModel===next.pmModel
 &&prev.managers===next.managers
 &&(prev.agent==='ceo'||prev.access===next.access)
 &&prev.children===next.children)

export function TeamPhaseStatus({
 plan,
 phase,
 pmProvider,
 pmModel,
 managers,
}:{
 plan:TeamPlan
 phase?:TeamPhase
 pmProvider?:ProviderId
 pmModel?:string
 managers?:readonly Manager[]
}){
 const label=teamPhaseLabel(phase,plan,pmProvider||pmModel?{provider:pmProvider,model:pmModel}:undefined,managers)
 return <div className="chat-working chat-team-working" data-testid="chat-team-phase" role="status" aria-live="polite">
  <Loader2 size={14} className="spin"/>
  <span className={'team-role-tag '+(phase==='ceo'?'team-role-ceo':phase==='pm'?'team-role-pm':'team-role-neutral')}>
   {phase==='ceo'?'CEO':phase==='pm'?'PM':'Team'}
  </span>
  <span>{label}</span>
 </div>
}

function filterWorkerManagers(managers:readonly Manager[]):Manager[]{
 return managers.map(m=>({
  ...m,
  models:m.models.flatMap(model=>{
   const idLower=model.id.trim().toLowerCase()
   if(isOpusModelId(idLower)){
    if(m.provider!=='claude'||idLower!=='claude-opus-5-5')return []
    return [{...model,efforts:['medium'],supportsDefaultEffort:false}]
   }
   if(isHeliumModelId(idLower)){
    const suf=agyEffortSuffix(idLower)
    if(suf){
     return suf==='medium'||suf==='high'||suf==='xhigh'
      ?[{...model,supportsDefaultEffort:true}]
      :[]
    }
    const efforts=model.efforts.filter(ef=>!isBelowMinHeliumEffort(idLower,ef)&&(ef==='medium'||ef==='high'||ef==='xhigh'))
    return [{...model,efforts:efforts.length?efforts:['medium','high','xhigh'],supportsDefaultEffort:false}]
   }
   return [model]
  }),
 }))
}

export function TeamWorkerPopover({
 value,
 effectiveWorker,
 managers,
 effortMemory,
 disabled=false,
 saving=false,
 idPrefix,
 error='',
 providerAvailable=true,
 unavailableMessage='',
 showCeoPmSection=false,
 isTeamMode=false,
 onChange,
 onReset,
 onToggleTeamMode,
}:{
 value:WorkerChoice|null
 effectiveWorker:WorkerChoice
 managers:readonly Manager[]
 effortMemory?:ModelEffortMemory
 disabled?:boolean
 saving?:boolean
 idPrefix:string
 error?:string
 providerAvailable?:boolean
 unavailableMessage?:string
 showCeoPmSection?:boolean
 isTeamMode?:boolean
 onChange:(next:ModelPickerValue,memoryPatch?:ModelEffortMemory)=>void
 onReset:()=>void
 onToggleTeamMode?:()=>void
}){
 const needsAuth=Boolean(value)&&workerRequiresAuthorization(effectiveWorker)
 const routeNote=workerRouteNote(effectiveWorker)
 const summary=formatWorkerSummary(effectiveWorker,managers)
 const workerManagers=filterWorkerManagers(managers)
 return <div className="team-worker-pop" data-testid="team-worker-popover">
  <div className="team-worker-head">
   <span className="composer-pop-head" style={{padding:0}}>Team worker</span>
   {value?<button
    type="button"
    data-testid="team-worker-reset"
    className="team-worker-reset"
    disabled={disabled||saving}
    onClick={onReset}
   >
    Clear worker
   </button>:<span className="team-worker-default-tag">Direct</span>}
  </div>
  <ModelPicker
   managers={workerManagers}
   value={{
    provider:effectiveWorker.provider,
    model:effectiveWorker.model,
    effort:effectiveWorker.effort,
    customModel:Boolean(effectiveWorker.customModel),
   }}
   effortMemory={effortMemory}
   disabled={disabled||saving}
   compact
   idPrefix={idPrefix}
   testIdPrefix="team-worker"
   providerLabel="Worker provider"
   modelLabel="Worker model"
   effortLabel="Worker effort"
   showDiscoveryNote={false}
   onChange={onChange}
  />
  <p className="team-worker-route" data-testid="team-worker-route">
   {value
    ?<><b>{summary}.</b> {routeNote}</>
    :<><b>No Team worker selected.</b> Your selected model works directly at its chosen effort. The picker above configures an optional worker (not active until selected).</>}
  </p>
  {!value&&<button
   type="button"
   data-testid="team-worker-enable"
   className="composer-guidance-action team-worker-enable"
   disabled={disabled||saving}
   onClick={()=>onChange({
    provider:effectiveWorker.provider,
    model:effectiveWorker.model,
    effort:effectiveWorker.effort,
    ...(effectiveWorker.customModel?{customModel:true}:{}),
   })}
  >
   {`Delegate to ${summary}`}
  </button>}
  {needsAuth&&<p className="team-worker-auth-note" data-testid="team-worker-auth-note">
   Selecting here does not authorize a Claude/Opus run. Each task requires separate explicit authorization.
  </p>}
  {Boolean(value)&&!providerAvailable&&<p className="mp-note mp-note-warn" role="alert">
   {unavailableMessage||`${PROVIDER_LABELS[effectiveWorker.provider]} worker provider is currently unavailable.`}
  </p>}
  {error&&<p className="mp-err" role="alert" data-testid="team-worker-error">{error}</p>}
  {saving&&<p className="team-worker-saving" role="status">Saving…</p>}
  {showCeoPmSection&&onToggleTeamMode&&<>
   <div className="composer-pop-sep"/>
   <button
    type="button"
    data-testid="team-ceo-pm-toggle"
    className="composer-pop-item team-worker-mode-link"
    onClick={onToggleTeamMode}
   >
    <Network size={14} aria-hidden="true"/>
    <span className="composer-pop-copy">
     <b>{isTeamMode?'Switch to Single manager':'Two-provider chat (CEO + PM)'}</b>
     <small>{isTeamMode?'Exit read-only CEO + PM mode for this new chat':'Run a read-only CEO before the Project Manager'}</small>
    </span>
   </button>
  </>}
 </div>
}
