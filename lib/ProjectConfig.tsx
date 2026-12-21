'use client'
import {useId,useState} from 'react'
import {ArrowLeftRight,Eye,Folder,Shield} from 'lucide-react'
import {ModelPicker} from './ModelPicker'
import {
 PROVIDER_LABELS,
 effortLabel,
 formatModelLabel,
 offlineManagers,
 validateCustomModelId,
} from './models'
import type {
 Manager,
 ModelEffortMemory,
 Project,
 ProjectDefaultAccess,
 ProjectDefaultCeo,
 RoleDefault,
 TeamRoleDefaults,
} from './types'

export type ProjectAccess=ProjectDefaultAccess
export type ProjectCeo=ProjectDefaultCeo
export type ProjectWorkflowMode='solo'|'team'

export type ProjectMeta=Project

export type ProjectConfigDraft={
 name:string
 instructions:string
 defaultAccess:ProjectAccess
 workflow:ProjectWorkflowMode
 defaultCeo:ProjectCeo
 defaultManager?:RoleDefault
 defaultTeam?:TeamRoleDefaults
}

export const PROJECT_NAME_MAX=60
export const PROJECT_INSTRUCTIONS_MAX=4000

const MODEL_INFO:Record<ProjectCeo,{provider:string;model:string;modelId:string}>={
 codex:{provider:'Codex',model:'Astra 6.3',modelId:'gpt-6.3-astra'},
 claude:{provider:'Claude',model:'Opus 5.5',modelId:'claude-opus-5-5'},
}

export function oppositeProvider(ceo:ProjectCeo):ProjectCeo{
 return ceo==='codex'?'claude':'codex'
}

export function teamRoles(ceo:ProjectCeo){
 const pm=oppositeProvider(ceo)
 return {
  ceo:{id:ceo,...MODEL_INFO[ceo]},
  pm:{id:pm,...MODEL_INFO[pm]},
 }
}

function defaultTeamForCeo(ceo:ProjectCeo):TeamRoleDefaults{
 const pm=oppositeProvider(ceo)
 return {
  ceo:{provider:ceo,model:MODEL_INFO[ceo].modelId,effort:'high'},
  pm:{provider:pm,model:MODEL_INFO[pm].modelId,effort:'high'},
 }
}

export function projectConfigFrom(project?:ProjectMeta,fallbackName=''):ProjectConfigDraft{
 const defaultCeo:ProjectCeo=project?.defaultCeo==='claude'?'claude':'codex'
 const hasTeam=Boolean(project?.defaultTeam)||project?.defaultCeo==='codex'||project?.defaultCeo==='claude'
 return {
  name:project?.name||fallbackName||'',
  instructions:typeof project?.instructions==='string'?project.instructions:'',
  defaultAccess:project?.defaultAccess==='read'?'read':'edit',
  workflow:hasTeam?'team':'solo',
  defaultCeo,
  ...(project?.defaultManager?{defaultManager:{...project.defaultManager}}:{}),
  ...(project?.defaultTeam?{defaultTeam:{ceo:{...project.defaultTeam.ceo},pm:{...project.defaultTeam.pm}}}:{}),
 }
}

export function validateProjectConfig(draft:ProjectConfigDraft):string{
 const name=draft.name.trim()
 if(!name)return 'Enter a project name.'
 if(name.length>PROJECT_NAME_MAX)return `Project name must be ${PROJECT_NAME_MAX} characters or fewer.`
 const instructions=draft.instructions.trim()
 if(instructions.length>PROJECT_INSTRUCTIONS_MAX)return `Instructions must be ${PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters or fewer.`
 if(draft.workflow==='solo'&&draft.defaultManager){
  const check=validateCustomModelId(draft.defaultManager.model,draft.defaultManager.provider)
  if(!check.ok)return `Default manager: ${check.error}`
 }
 if(draft.workflow==='team'&&draft.defaultTeam){
  const ceoCheck=validateCustomModelId(draft.defaultTeam.ceo.model,draft.defaultTeam.ceo.provider)
  if(!ceoCheck.ok)return `CEO: ${ceoCheck.error}`
  const pmCheck=validateCustomModelId(draft.defaultTeam.pm.model,draft.defaultTeam.pm.provider)
  if(!pmCheck.ok)return `Project Manager: ${pmCheck.error}`
 }
 return ''
}

export function buildProjectFieldsPayload(
 draft:ProjectConfigDraft,
 mode:'create'|'update',
):Record<string,unknown>{
 const name=draft.name.trim()
 const instructions=draft.instructions.trim()
 const defaultAccess:ProjectAccess=draft.defaultAccess==='read'?'read':'edit'
 const teamCeo=draft.workflow==='team'?draft.defaultTeam?.ceo.provider??draft.defaultCeo:undefined
 const legacyCeo=teamCeo==='codex'||teamCeo==='claude'?teamCeo:''
 if(mode==='update'){
  return {
   name,
   instructions,
   defaultAccess,
   defaultCeo:legacyCeo,
   defaultManager:draft.workflow==='solo'&&draft.defaultManager?draft.defaultManager:'',
   defaultTeam:draft.workflow==='team'&&draft.defaultTeam?draft.defaultTeam:'',
  }
 }
 const payload:Record<string,unknown>={name,defaultAccess}
 if(instructions)payload.instructions=instructions
 if(draft.workflow==='team'){
  if(legacyCeo)payload.defaultCeo=legacyCeo
  if(draft.defaultTeam)payload.defaultTeam=draft.defaultTeam
 }else if(draft.defaultManager){
  payload.defaultManager=draft.defaultManager
 }
 return payload
}

export function projectSummaryLine(project:ProjectMeta):string{
 const access=project.defaultAccess==='read'?'Read only':'Edit + workers'
 const mode=project.defaultTeam
  ?`Team (${formatModelLabel(undefined,project.defaultTeam.ceo.provider,project.defaultTeam.ceo.model)} → ${formatModelLabel(undefined,project.defaultTeam.pm.provider,project.defaultTeam.pm.model)})`
  :project.defaultCeo==='codex'||project.defaultCeo==='claude'
   ?(()=>{
    const roles=teamRoles(project.defaultCeo)
    return `Team (${roles.ceo.model} → ${roles.pm.model})`
   })()
   :project.defaultManager
    ?`Solo (${formatModelLabel(undefined,project.defaultManager.provider,project.defaultManager.model)})`
    :'Solo'
 const parts=[mode,access]
 if(typeof project.instructions==='string'&&project.instructions.trim())parts.push('Instructions')
 return parts.join(' · ')
}

export function ProjectConfigFields({
 value,
 onChange,
 disabled=false,
 readOnlyPath,
 nameId:nameIdProp,
 compact=false,
 namePlaceholder='My project',
 autoFocusName=false,
 managers:rawManagers,
}:{
 value:ProjectConfigDraft
 onChange:(next:ProjectConfigDraft)=>void
 disabled?:boolean
 readOnlyPath?:string
 nameId?:string
 compact?:boolean
 namePlaceholder?:string
 autoFocusName?:boolean
 managers?:readonly Manager[]
}){
 const autoId=useId()
 const nameId=nameIdProp||`${autoId}-name`
 const instrId=`${autoId}-instructions`
 const instrHelpId=`${autoId}-instructions-help`
 const managers=rawManagers&&rawManagers.length>0?rawManagers:offlineManagers({})
 const [effortMemory,setEffortMemory]=useState<ModelEffortMemory>({})
 const isListedRole=(role:RoleDefault)=>Boolean(managers.find(m=>m.provider===role.provider)?.models.some(m=>m.id===role.model))
 const trimmedLen=value.instructions.trim().length
 const overLimit=trimmedLen>PROJECT_INSTRUCTIONS_MAX
 const isTeam=value.workflow==='team'
 const activeTeam:TeamRoleDefaults=value.defaultTeam??defaultTeamForCeo(value.defaultCeo)
 const [pathExpanded,setPathExpanded]=useState(false)
 const canExpandPath=Boolean(readOnlyPath&&readOnlyPath.length>36)
 const agyEditWarn=(isTeam&&activeTeam.pm.provider==='agy'&&value.defaultAccess==='edit')
  ||(!isTeam&&value.defaultManager?.provider==='agy'&&value.defaultAccess==='edit')

 const mergeMem=(patch?:ModelEffortMemory)=>{
  if(patch)setEffortMemory(prev=>({...prev,...patch}))
 }

 return <div className={'pcfg'+(compact?' pcfg-compact':'')}>
  {readOnlyPath&&<div className="pcfg-path" role="group" aria-label="Folder path (cannot be changed)">
   <Folder size={13} aria-hidden="true"/>
   <code className={'pcfg-path-code'+(pathExpanded?' is-expanded':'')} title={readOnlyPath}>{readOnlyPath}</code>
   <span className="pcfg-path-lock">Locked</span>
   {canExpandPath&&<button
    type="button"
    className="pcfg-path-toggle"
    aria-expanded={pathExpanded}
    aria-label={pathExpanded?'Collapse full folder path':'Show full folder path'}
    onClick={()=>setPathExpanded(v=>!v)}
   >
    {pathExpanded?'Less':'Full path'}
   </button>}
  </div>}

  <label htmlFor={nameId} className="pcfg-field">
   <span className="pcfg-label">Project name</span>
   <input
    id={nameId}
    type="text"
    autoFocus={autoFocusName}
    data-autofocus={autoFocusName?true:undefined}
    maxLength={PROJECT_NAME_MAX}
    required
    disabled={disabled}
    value={value.name}
    placeholder={namePlaceholder}
    onChange={e=>onChange({...value,name:e.target.value})}
    onKeyDown={e=>{
     if(compact&&e.key==='Enter'){
      e.preventDefault()
      e.stopPropagation()
     }
    }}
   />
  </label>

  <div className="pcfg-field">
   <span className="pcfg-label">Default access</span>
   <div className="tabs" role="group" aria-label="Default access">
    <button
     type="button"
     className={value.defaultAccess==='read'?'picked':''}
     aria-pressed={value.defaultAccess==='read'}
     disabled={disabled}
     onClick={()=>onChange({...value,defaultAccess:'read'})}
    >
     <span className="pcfg-tab-inner"><Eye size={13}/><span>Read only</span></span>
    </button>
    <button
     type="button"
     className={value.defaultAccess==='edit'?'picked':''}
     aria-pressed={value.defaultAccess==='edit'}
     disabled={disabled}
     onClick={()=>onChange({...value,defaultAccess:'edit'})}
    >
     <span className="pcfg-tab-inner"><Shield size={13}/><span>Edit + workers</span></span>
    </button>
   </div>
   {!isTeam&&<small className="pcfg-note">
    {value.defaultAccess==='read'
     ?'Answers questions without editing files or launching workers.'
     :'Can edit files and propose workers.'}
   </small>}
   {agyEditWarn&&<small className="pcfg-note mp-note-warn">
    Google (Antigravity) supports only Read only or Full auto. New chats will start Read only unless you pick Full auto.
   </small>}
  </div>

  <div className="pcfg-field">
   <span className="pcfg-label">Default workflow</span>
   <div className="tabs" role="group" aria-label="Default workflow">
    <button
     type="button"
     className={!isTeam?'picked':''}
     aria-pressed={!isTeam}
     disabled={disabled}
     onClick={()=>onChange({...value,workflow:'solo'})}
    >
     Solo manager
    </button>
    <button
     type="button"
     className={isTeam?'picked':''}
     aria-pressed={isTeam}
     disabled={disabled}
     onClick={()=>onChange({...value,workflow:'team'})}
    >
     CEO + Project Manager
    </button>
   </div>
   {!isTeam&&<div className="pcfg-panel">
    <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
     <small className="pcfg-note">
      {value.defaultManager
       ?`Override: ${PROVIDER_LABELS[value.defaultManager.provider]} · ${formatModelLabel(managers,value.defaultManager.provider,value.defaultManager.model)} (${effortLabel(value.defaultManager.effort)})`
       :'Using Studio default manager model and effort.'}
     </small>
     {value.defaultManager
      ?<button type="button" className="textbtn" disabled={disabled} onClick={()=>onChange({...value,defaultManager:undefined})}>Use Studio default</button>
      :<button type="button" className="textbtn" disabled={disabled} onClick={()=>{
       const first=managers.find(m=>m.available)||managers[0]
       const mdl=first?.models[0]
       onChange({...value,defaultManager:{provider:first?.provider||'codex',model:mdl?.id||'gpt-6.3-astra',effort:mdl?.efforts.includes('medium')?'medium':(mdl?.efforts[0]||'')}})
      }}>Customize model</button>}
    </div>
    {value.defaultManager&&<ModelPicker
     managers={managers}
     value={{...value.defaultManager,customModel:!isListedRole(value.defaultManager)}}
     effortMemory={effortMemory}
     disabled={disabled}
     compact
     idPrefix={`${autoId}-solo`}
     showDiscoveryNote={false}
     onChange={(next,patch)=>{
      mergeMem(patch)
      onChange({...value,defaultManager:{provider:next.provider,model:next.model,effort:next.effort}})
     }}
    />}
   </div>}
   {isTeam&&<div className="pcfg-team-box">
    <div className="pcfg-roles">
     <div className="pcfg-role-card">
      <div className="pcfg-role-head">
       <span>CEO</span>
       <small>Read-only</small>
      </div>
      <ModelPicker
       managers={managers}
       value={{...activeTeam.ceo,customModel:!isListedRole(activeTeam.ceo)}}
       effortMemory={effortMemory}
       disabled={disabled}
       compact
       idPrefix={`${autoId}-ceo`}
       showDiscoveryNote={false}
       onChange={(next,patch)=>{
        mergeMem(patch)
        const nextTeam:TeamRoleDefaults={
         ceo:{provider:next.provider,model:next.model,effort:next.effort},
         pm:activeTeam.pm,
        }
        onChange({
         ...value,
         defaultCeo:next.provider==='claude'?'claude':'codex',
         defaultTeam:nextTeam,
        })
       }}
      />
     </div>
     <div className="pcfg-role-card">
      <div className="pcfg-role-head">
       <span>Project Manager</span>
       <small>{value.defaultAccess==='read'?'Read-only':'Edit + workers'}</small>
      </div>
      <ModelPicker
       managers={managers}
       value={{...activeTeam.pm,customModel:!isListedRole(activeTeam.pm)}}
       effortMemory={effortMemory}
       disabled={disabled}
       compact
       idPrefix={`${autoId}-pm`}
       showDiscoveryNote={false}
       onChange={(next,patch)=>{
        mergeMem(patch)
        const nextTeam:TeamRoleDefaults={
         ceo:activeTeam.ceo,
         pm:{provider:next.provider,model:next.model,effort:next.effort},
        }
        onChange({...value,defaultTeam:nextTeam})
       }}
      />
     </div>
    </div>
    <button
     type="button"
     className="secondary pcfg-swap-btn"
     disabled={disabled}
     onClick={()=>{
      const swapped:TeamRoleDefaults={ceo:activeTeam.pm,pm:activeTeam.ceo}
      onChange({
       ...value,
       defaultCeo:swapped.ceo.provider==='claude'?'claude':'codex',
       defaultTeam:swapped,
      })
     }}
    >
     <ArrowLeftRight size={13}/>
     <span>Swap CEO &amp; Project Manager</span>
    </button>
   </div>}
  </div>

  <div className="pcfg-field">
   <div className="pcfg-label-row">
    <label htmlFor={instrId} className="pcfg-label">Instructions <small>(optional)</small></label>
    <small className={'pcfg-counter'+(overLimit?' is-over':'')} id={instrHelpId}>
     {trimmedLen.toLocaleString('en-US')} / {PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')}
    </small>
   </div>
   <textarea
    id={instrId}
    rows={compact?2:3}
    maxLength={PROJECT_INSTRUCTIONS_MAX}
    disabled={disabled}
    value={value.instructions}
    aria-describedby={instrHelpId}
    placeholder="Conventions, scope, or constraints for new chats…"
    onChange={e=>onChange({...value,instructions:e.target.value})}
   />
  </div>

  <p className="pcfg-disclosure">
   {isTeam
    ?`New chats only. You can edit defaults before sending, and Full auto is never a default. The CEO stays read-only and access applies to the Project Manager. ${activeTeam.ceo.provider===activeTeam.pm.provider?PROVIDER_LABELS[activeTeam.ceo.provider]:`${PROVIDER_LABELS[activeTeam.ceo.provider]} and ${PROVIDER_LABELS[activeTeam.pm.provider]}`} see prompts, instructions, and accessed files and use quota. Avoid secrets.`
    :'New chats only. You can edit defaults before sending, and Full auto is never a default. Prompts, instructions, and accessed files go to the selected provider. Avoid secrets.'}
  </p>
 </div>
}
