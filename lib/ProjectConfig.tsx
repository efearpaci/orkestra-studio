'use client'
import {useId,useState} from 'react'
import {ArrowLeftRight,Eye,Folder,Shield} from 'lucide-react'
import type {Project,ProjectDefaultAccess,ProjectDefaultCeo} from './types'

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

export function projectConfigFrom(project?:ProjectMeta,fallbackName=''):ProjectConfigDraft{
 const defaultCeo:ProjectCeo=project?.defaultCeo==='claude'?'claude':'codex'
 return {
  name:project?.name||fallbackName||'',
  instructions:typeof project?.instructions==='string'?project.instructions:'',
  defaultAccess:project?.defaultAccess==='read'?'read':'edit',
  workflow:project?.defaultCeo==='codex'||project?.defaultCeo==='claude'?'team':'solo',
  defaultCeo,
 }
}

export function validateProjectConfig(draft:ProjectConfigDraft):string{
 const name=draft.name.trim()
 if(!name)return 'Enter a project name.'
 if(name.length>PROJECT_NAME_MAX)return `Project name must be ${PROJECT_NAME_MAX} characters or fewer.`
 const instructions=draft.instructions.trim()
 if(instructions.length>PROJECT_INSTRUCTIONS_MAX)return `Instructions must be ${PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters or fewer.`
 return ''
}

export function buildProjectFieldsPayload(
 draft:ProjectConfigDraft,
 mode:'create'|'update',
):Record<string,string>{
 const name=draft.name.trim()
 const instructions=draft.instructions.trim()
 const defaultAccess:ProjectAccess=draft.defaultAccess==='read'?'read':'edit'
 if(mode==='update'){
  return {
   name,
   instructions,
   defaultAccess,
   defaultCeo:draft.workflow==='team'?draft.defaultCeo:'',
  }
 }
 const payload:Record<string,string>={name,defaultAccess}
 if(instructions)payload.instructions=instructions
 if(draft.workflow==='team')payload.defaultCeo=draft.defaultCeo
 return payload
}

export function projectSummaryLine(project:ProjectMeta):string{
 const access=project.defaultAccess==='read'?'Read only':'Edit + workers'
 const mode=project.defaultCeo==='codex'||project.defaultCeo==='claude'
  ?(()=>{
   const roles=teamRoles(project.defaultCeo)
   return `Team (${roles.ceo.model} → ${roles.pm.model})`
  })()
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
}:{
 value:ProjectConfigDraft
 onChange:(next:ProjectConfigDraft)=>void
 disabled?:boolean
 readOnlyPath?:string
 nameId?:string
 compact?:boolean
 namePlaceholder?:string
 autoFocusName?:boolean
}){
 const autoId=useId()
 const nameId=nameIdProp||`${autoId}-name`
 const instrId=`${autoId}-instructions`
 const instrHelpId=`${autoId}-instructions-help`
 const roles=teamRoles(value.defaultCeo)
 const trimmedLen=value.instructions.trim().length
 const overLimit=trimmedLen>PROJECT_INSTRUCTIONS_MAX
 const isTeam=value.workflow==='team'
 const [pathExpanded,setPathExpanded]=useState(false)
 const canExpandPath=Boolean(readOnlyPath&&readOnlyPath.length>36)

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
     :'Can edit files and propose Helium workers.'}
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
   {isTeam&&<div className="pcfg-team-box">
    <div className="pcfg-roles">
     <div className="pcfg-role-card">
      <div className="pcfg-role-head">
       <span>CEO</span>
       <small>Read-only</small>
      </div>
      <b>{roles.ceo.model}</b>
      <small>{roles.ceo.provider}</small>
     </div>
     <div className="pcfg-role-card">
      <div className="pcfg-role-head">
       <span>Project Manager</span>
       <small>{value.defaultAccess==='read'?'Read-only':'Edit + workers'}</small>
      </div>
      <b>{roles.pm.model}</b>
      <small>{roles.pm.provider}</small>
     </div>
    </div>
    <button
     type="button"
     className="secondary pcfg-swap-btn"
     disabled={disabled}
     onClick={()=>onChange({...value,defaultCeo:oppositeProvider(value.defaultCeo)})}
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
    ?'New chats only. You can edit defaults before sending, and Full auto is never a default. The CEO stays read-only and access applies to the Project Manager. Both OpenAI Codex and Claude Code see prompts, instructions, and accessed files and use quota. Avoid secrets.'
    :'New chats only. You can edit defaults before sending, and Full auto is never a default. Prompts, instructions, and accessed files go to the selected provider. Avoid secrets.'}
  </p>
 </div>
}
