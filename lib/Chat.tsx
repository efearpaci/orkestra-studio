'use client'
import {Markdown} from './Markdown'
import {
 memo,
 useCallback,
 useEffect,
 useId,
 useLayoutEffect,
 useMemo,
 useRef,
 useState,
 type CSSProperties,
 type ClipboardEvent as ReactClipboardEvent,
 type Dispatch,
 type DragEvent as ReactDragEvent,
 type KeyboardEvent as ReactKeyboardEvent,
 type MouseEvent as ReactMouseEvent,
 type SetStateAction,
} from 'react'
import {
 Activity,
 AlertTriangle,
 ArrowUp,
 Check,
 ChevronDown,
 ChevronRight,
 Columns3,
 Eye,
 Folder,
 FolderOpen,
 Loader2,
 MoreHorizontal,
 Network,
 Paperclip,
 Pause,
 Pencil,
 Pin,
 PinOff,
 Play,
 Plus,
 Shield,
 SlidersHorizontal,
 Square,
 Terminal,
 Trash2,
 X,
} from 'lucide-react'
import type {
 Access,
 Attachment,
 Manager,
 ManagerModel,
 Message,
 MessageDelivery,
 Model as WorkerModelKind,
 ModelEffortMemory,
 Project,
 Provider as ProviderId,
 QueuedMessage,
 RoleDefault,
 Session,
 SessionInfo,
 Snapshot,
 TeamRoleDefaults,
 WorkerChoice,
} from './types'
import {
 accessLabel,
 active as isRunActive,
 cap,
 clock,
 fmt,
 session as loadSession,
 uploadImage,
} from './view'
import {
 addCustomModelToMap,
 buildCustomModelOption,
 defaultWorkerChoice,
 effortLabel,
 formatWorkerPillText,
 formatWorkerSummary,
 isEffortSupportedByModel,
 isHeliumEngineRun,
 isLegacyOpusLauncher,
 loadClientModelPrefs,
 loadSessionModelOverrides,
 parseWorkerChoice,
 recallEffortForModel,
 resolveWorkerModelKind,
 saveClientModelPrefs,
 saveSessionModelOverrides,
 shortWorkerModelLabel,
 validateCustomModelId,
 withCustomModels,
 workerRequiresAuthorization,
 type SessionModelOverride,
} from './models'
import {ModelPicker,type ModelPickerValue} from './ModelPicker'
import {
 IMAGE_ACCEPT,
 formatAttachmentFallbackTitle,
 mimeFromFilename,
 validateClientImageFile,
} from './attachments'
import {
 DELIVERED_BADGE,
 QUEUED_BADGE,
 QUEUED_PAUSED_BADGE,
} from './messageQueue'
import {DeviceFolderDialog} from './DeviceFolderPicker'
import {ContextUsagePopover,ContextUsageRing,computeContextUsage,extractLinkedRunIds,type ContextUsageInput} from './ContextUsage'
import {isPausedConfig} from './LiveRoster'
import {createRefreshThrottle,type RefreshThrottle} from './refreshThrottle'
import {
 DEFAULT_TEAM_PLAN,
 TeamLockedPopover,
 TeamMessageBlock,
 TeamModeSwitch,
 TeamPhaseStatus,
 TeamPopoverForm,
 TeamSetupStrip,
 TeamThreadHeader,
 TeamWorkerPopover,
 getTeamRoles,
 normalizeTeamEffort,
 normalizeTeamPlan,
 oppositeProvider,
 readProjectDefaults,
 resolveTeamAvailability,
 teamButtonSummary,
 type TeamAgent,
 type TeamEffort,
 type TeamPhase,
 type TeamPlan,
} from './TeamChat'

export const DISPATCH_PREFIX='/dispatch '
const TITLE_MAX=60
const MAX_DRAFT_LEN=12000

type DispatchProposal={name:string;brief:string;mode:'plan'|'edit';effort:string;kind?:WorkerModelKind;provider?:ProviderId;modelId?:string;customModel?:boolean}
type SessionWithProposal=Session&{proposal?:DispatchProposal;proposalMessageId?:string}
type PopoverKind=''|'plus'|'project'|'model'|'team'|'access'|'context'
type PendingImage={key:string;file:File;name:string;mime:string;size:number;previewUrl:string}

export type SessionGroup={project:string;label:string;sessions:SessionInfo[];latest:number}

export type DraftSnapshot={
 text:string
 provider:ProviderId|''
 model:string
 effort:string
 access:Access|''
 mode?:'single'|'team'
 team?:TeamPlan|null
 worker?:WorkerChoice|null
 customModel?:boolean
 ceoCustomModel?:boolean
 pmCustomModel?:boolean
 userTouchedModel?:boolean
 userTouchedAccess?:boolean
}

export type HomeComposerState={
 text:string
 project:string
 projectTouched:boolean
 extraProject?:Project
 provider:ProviderId|''
 model:string
 effort:string
 access:Access|''
 error:string
 mode?:'single'|'team'
 team?:TeamPlan|null
 worker?:WorkerChoice|null
 workerError?:string
 customModel?:boolean
 ceoCustomModel?:boolean
 pmCustomModel?:boolean
 effortMemory?:ModelEffortMemory
 customModels?:Partial<Record<ProviderId,string[]>>
 defaultsForProject?:string
 userTouchedModel?:boolean
 userTouchedAccess?:boolean
 draftsByProject?:Record<string,DraftSnapshot>
}

export function createInitialHomeState(project=''):HomeComposerState{
 return {
  text:'',
  project,
  projectTouched:Boolean(project),
  provider:'',
  model:'',
  effort:'',
  access:'',
  error:'',
 }
}

export function stripProjectMeta(p:Project):Project{
 const defaults=readProjectDefaults(p)
 return {
  id:p.id,
  name:p.name,
  path:p.path,
  ...(defaults.defaultAccess?{defaultAccess:defaults.defaultAccess}:{}),
  ...(defaults.defaultCeo?{defaultCeo:defaults.defaultCeo}:{}),
  ...(defaults.defaultManager?{defaultManager:defaults.defaultManager}:{}),
  ...(defaults.defaultTeam?{defaultTeam:defaults.defaultTeam}:{}),
 }
}

function snapshotFromHome(home:HomeComposerState):DraftSnapshot{
 const safeAccess:Access|''=(home.access==='read'||home.access==='edit')?home.access:''
 return {
  text:home.text,
  provider:home.provider,
  model:home.model,
  effort:home.effort,
  // Never persist 'auto' in saved per-project drafts.
  access:safeAccess,
  mode:home.mode,
  team:home.team??undefined,
  ...(home.worker!==undefined?{worker:home.worker}:{}),
  ...(home.customModel?{customModel:true}:{}),
  ...(home.ceoCustomModel?{ceoCustomModel:true}:{}),
  ...(home.pmCustomModel?{pmCustomModel:true}:{}),
  userTouchedModel:home.userTouchedModel,
  userTouchedAccess:home.userTouchedAccess,
 }
}

export function hasMeaningfulDraft(home:HomeComposerState):boolean{
 return Boolean(home.text.trim()||home.userTouchedModel||home.userTouchedAccess||home.worker)
}

export function resolveEffectiveHomeProject(hs:HomeComposerState,scopedProject:string,projects:Project[]):string{
 if(hs.project&&(projects.some(p=>p.id===hs.project)||hs.extraProject?.id===hs.project))return hs.project
 if(hs.projectTouched)return ''
 return pickDefaultProject(scopedProject,projects)
}

export type UnscopedDraftConflict={
 toProjectId:string
 toProject?:Project
 fromText:string
 existingText:string
}

export function findUnscopedDraftConflict(
 home:HomeComposerState,
 fromProjectId:string,
 toProjectId:string,
):{fromText:string;existingText:string}|null{
 if(fromProjectId||!toProjectId)return null
 const fromText=home.text
 const existingText=home.draftsByProject?.[toProjectId]?.text||''
 if(fromText.trim()&&existingText.trim()&&fromText!==existingText){
  return {fromText,existingText}
 }
 return null
}

function isExplicitTeamDraft(
 plan:TeamPlan,
 pmProvider:ProviderId|'',
 pmModel:string,
 pmEffort:string,
 ceoCustom?:boolean,
 pmCustom?:boolean,
):boolean{
 if(plan.ceoModel||ceoCustom||pmCustom)return true
 if(plan.ceo!=='codex'&&plan.ceo!=='claude')return true
 if(plan.ceoEffort!=='high'&&plan.ceoEffort!=='xhigh')return true
 if(pmEffort!=='high'&&pmEffort!=='xhigh')return true
 const legacyRoles=getTeamRoles({ceo:plan.ceo,ceoEffort:plan.ceoEffort})
 if(pmProvider&&pmProvider!==legacyRoles.pm.provider)return true
 if(pmModel&&pmModel!==legacyRoles.pm.model)return true
 return false
}

export type ResolvedHomeDraft={
 mode:'single'|'team'
 team:TeamPlan
 pmEffort:TeamEffort
 pmProvider:ProviderId|''
 pmModel:string
 singleProvider:ProviderId|''
 singleModel:string
 singleEffort:string
 customModel:boolean
 ceoCustomModel:boolean
 pmCustomModel:boolean
 access:Access
 hasExplicitAccess:boolean
 explicitAccess:Access|''
}

export function resolveEffectiveHomeDraft(
 home:HomeComposerState,
 effectiveProject:string,
 selectedProject:Project|undefined,
 managers:Manager[],
 studioDefaults?:{managerDefault?:RoleDefault;teamDefault?:TeamRoleDefaults},
):ResolvedHomeDraft{
 const projectChanged=home.defaultsForProject!==undefined&&home.defaultsForProject!==effectiveProject
 const fromNoProject=home.defaultsForProject===''
 const saved=projectChanged&&!fromNoProject?home.draftsByProject?.[effectiveProject]:undefined
 const defaults=readProjectDefaults(selectedProject)

 const sourceTouchedModel=saved
  ?Boolean(saved.userTouchedModel)
  :projectChanged&&!fromNoProject
   ?false
   :Boolean(home.userTouchedModel)
 const sourceTouchedAccess=saved
  ?Boolean(saved.userTouchedAccess)
  :projectChanged&&!fromNoProject
   ?false
   :Boolean(home.userTouchedAccess)

 const ignoreUnscopedDefaults=fromNoProject&&!saved&&projectChanged
 const sourceMode=saved
  ?saved.mode
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?undefined
   :home.mode
 const sourceTeam=saved
  ?saved.team
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?undefined
   :home.team
 const sourceProvider=saved
  ?saved.provider
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?''
   :home.provider
 const sourceModel=saved
  ?saved.model
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?''
   :home.model
 const sourceEffort=saved
  ?saved.effort
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?''
   :home.effort
 const sourceCustomModel=saved
  ?Boolean(saved.customModel)
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?false
   :Boolean(home.customModel)
 const sourceCeoCustomModel=saved
  ?Boolean(saved.ceoCustomModel)
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?false
   :Boolean(home.ceoCustomModel)
 const sourcePmCustomModel=saved
  ?Boolean(saved.pmCustomModel)
  :projectChanged&&(!fromNoProject||!sourceTouchedModel)
   ?false
   :Boolean(home.pmCustomModel)
 const sourceAccess:Access|''=saved
  ?(saved.access==='auto'?'':saved.access)
  :projectChanged&&(!fromNoProject||!sourceTouchedAccess)
   ?''
   :home.access

 const hasExplicitModel=Boolean(sourceTouchedModel||(!ignoreUnscopedDefaults&&(sourceMode||sourceTeam||sourceProvider)))
 const normalizedSourceTeam=normalizeTeamPlan(sourceTeam)

 let mode:'single'|'team'='single'
 let team:TeamPlan=DEFAULT_TEAM_PLAN
 let pmEffort:TeamEffort='high'
 let pmProvider:ProviderId|''=''
 let pmModel=''
 let singleProvider:ProviderId|''=sourceProvider
 let singleModel=sourceModel
 let singleEffort=sourceEffort
 let customModel=sourceCustomModel
 let ceoCustomModel=sourceCeoCustomModel
 let pmCustomModel=sourcePmCustomModel

 if(sourceMode==='team'||(sourceMode!=='single'&&normalizedSourceTeam)){
  mode='team'
  team=normalizedSourceTeam||DEFAULT_TEAM_PLAN
  const fallbackRoles=getTeamRoles(team,sourceProvider||sourceModel?{provider:sourceProvider||undefined,model:sourceModel||undefined}:undefined,managers)
  pmProvider=sourceProvider||fallbackRoles.pm.provider
  pmModel=sourcePmCustomModel?sourceModel:(sourceModel||fallbackRoles.pm.model)
  const explicit=isExplicitTeamDraft(team,pmProvider,pmModel,sourceEffort,sourceCeoCustomModel,sourcePmCustomModel)
  pmEffort=explicit?sourceEffort:normalizeTeamEffort(sourceEffort)
 }else if(!hasExplicitModel&&defaults.defaultTeam){
  mode='team'
  team={ceo:defaults.defaultTeam.ceo.provider,ceoEffort:defaults.defaultTeam.ceo.effort,ceoModel:defaults.defaultTeam.ceo.model}
  pmProvider=defaults.defaultTeam.pm.provider
  pmModel=defaults.defaultTeam.pm.model
  pmEffort=defaults.defaultTeam.pm.effort
  ceoCustomModel=false
  pmCustomModel=false
 }else if(!hasExplicitModel&&defaults.defaultCeo){
  mode='team'
  team={ceo:defaults.defaultCeo,ceoEffort:'high'}
  const legacyRoles=getTeamRoles(team,undefined,managers)
  pmProvider=legacyRoles.pm.provider
  pmModel=legacyRoles.pm.model
  pmEffort='high'
  ceoCustomModel=false
  pmCustomModel=false
 }else if(!hasExplicitModel&&defaults.defaultManager){
  singleProvider=defaults.defaultManager.provider
  singleModel=defaults.defaultManager.model
  singleEffort=defaults.defaultManager.effort
  customModel=false
 }else if(!hasExplicitModel&&!singleProvider&&studioDefaults?.managerDefault){
  singleProvider=studioDefaults.managerDefault.provider
  singleModel=studioDefaults.managerDefault.model
  singleEffort=studioDefaults.managerDefault.effort
  customModel=false
 }

 const resolvedPmProvider=pmProvider||(team.ceo==='codex'?'claude':'codex')
 const activeAccessList=mode==='team'
  ?(managers.find(m=>m.provider===resolvedPmProvider)?.access||(resolvedPmProvider==='agy'?['read','auto']:['read']))
  :(resolveHomeManager(managers,singleProvider).selectedManager?.access||[])

 const hasExplicitAccess=Boolean(sourceAccess&&(sourceTouchedAccess||!projectChanged||Boolean(saved)||fromNoProject))
 const access:Access=(sourceAccess&&activeAccessList.includes(sourceAccess))
  ?sourceAccess
  :pickSafeAccess(activeAccessList,defaults.defaultAccess)

 return {
  mode,
  team,
  pmEffort,
  pmProvider,
  pmModel,
  singleProvider,
  singleModel,
  singleEffort,
  customModel,
  ceoCustomModel,
  pmCustomModel,
  access,
  hasExplicitAccess,
  explicitAccess:sourceAccess,
 }
}

export function switchHomeProjectState(
 prev:HomeComposerState,
 prevProjectId:string,
 nextProjectId:string,
 nextProjectObj:Project|undefined,
 managers:Manager[],
 extraProject?:Project,
):HomeComposerState{
 const drafts:Record<string,DraftSnapshot>={...(prev.draftsByProject||{})}
 const saved=drafts[nextProjectId]
 const defaults=readProjectDefaults(nextProjectObj)
 const fromNoProject=prevProjectId===''
 if(prevProjectId){
  if(hasMeaningfulDraft(prev))drafts[prevProjectId]=snapshotFromHome(prev)
  else delete drafts[prevProjectId]
 }else if(nextProjectId){
  if(saved&&prev.text.trim()&&saved.text.trim()&&prev.text!==saved.text){
   // Never silently discard an unscoped draft when restoring a different project draft.
   drafts['']=snapshotFromHome(prev)
  }else{
   delete drafts['']
  }
 }
 const baseText=saved?saved.text:(fromNoProject?prev.text:'')

 let nextMode:'single'|'team'='single'
 let nextTeam:TeamPlan|null=null
 let nextWorker:WorkerChoice|null=null
 let nextProvider:ProviderId|''=''
 let nextModel=''
 let nextEffort=''
 let nextCustomModel=false
 let nextCeoCustomModel=false
 let nextPmCustomModel=false
 let nextAccess:Access|''=''
 let nextTouchedModel=false
 let nextTouchedAccess=false

 if(saved){
  nextMode=saved.mode==='team'||(saved.mode!=='single'&&normalizeTeamPlan(saved.team))?'team':'single'
  nextTeam=nextMode==='team'?(normalizeTeamPlan(saved.team)||DEFAULT_TEAM_PLAN):null
  nextWorker=saved.worker??null
  nextProvider=saved.provider
  nextModel=saved.model
  nextEffort=saved.effort
  nextCustomModel=Boolean(saved.customModel)
  nextCeoCustomModel=Boolean(saved.ceoCustomModel)
  nextPmCustomModel=Boolean(saved.pmCustomModel)
  // Never restore 'auto' on project switch.
  nextAccess=saved.access==='auto'?'':saved.access
  nextTouchedModel=Boolean(saved.userTouchedModel)
  nextTouchedAccess=Boolean(saved.userTouchedAccess)
 }else if(fromNoProject&&(prev.userTouchedModel||prev.userTouchedAccess||prev.worker)){
  nextWorker=prev.worker??null
  if(prev.userTouchedModel){
   nextMode=prev.mode==='team'?'team':'single'
   nextTeam=nextMode==='team'?(normalizeTeamPlan(prev.team)||DEFAULT_TEAM_PLAN):null
   nextProvider=prev.provider
   nextModel=prev.model
   nextEffort=prev.effort
   nextCustomModel=Boolean(prev.customModel)
   nextCeoCustomModel=Boolean(prev.ceoCustomModel)
   nextPmCustomModel=Boolean(prev.pmCustomModel)
   nextTouchedModel=true
  }else if(defaults.defaultTeam){
   nextMode='team'
   nextTeam={ceo:defaults.defaultTeam.ceo.provider,ceoEffort:defaults.defaultTeam.ceo.effort,ceoModel:defaults.defaultTeam.ceo.model}
   nextProvider=defaults.defaultTeam.pm.provider
   nextModel=defaults.defaultTeam.pm.model
   nextEffort=defaults.defaultTeam.pm.effort
  }else if(defaults.defaultCeo){
   const roles=getTeamRoles({ceo:defaults.defaultCeo,ceoEffort:'high'})
   nextMode='team'
   nextTeam={ceo:defaults.defaultCeo,ceoEffort:'high'}
   nextProvider=roles.pm.provider
   nextModel=roles.pm.model
   nextEffort='high'
  }else if(defaults.defaultManager){
   nextProvider=defaults.defaultManager.provider
   nextModel=defaults.defaultManager.model
   nextEffort=defaults.defaultManager.effort
  }
  if(prev.userTouchedAccess&&prev.access!=='auto'){
   nextAccess=prev.access
   nextTouchedAccess=true
  }else{
   const pmProv=nextProvider||(nextTeam&&nextTeam.ceo==='codex'?'claude':'codex')
   const allowed=nextMode==='team'
    ?(managers.find(m=>m.provider===pmProv)?.access||(pmProv==='agy'?['read','auto']:['read']))
    :(resolveHomeManager(managers,nextProvider).selectedManager?.access||[])
   nextAccess=nextProjectObj&&allowed.length?pickSafeAccess(allowed,defaults.defaultAccess):''
  }
 }else{
  if(defaults.defaultTeam){
   nextMode='team'
   nextTeam={ceo:defaults.defaultTeam.ceo.provider,ceoEffort:defaults.defaultTeam.ceo.effort,ceoModel:defaults.defaultTeam.ceo.model}
   nextProvider=defaults.defaultTeam.pm.provider
   nextModel=defaults.defaultTeam.pm.model
   nextEffort=defaults.defaultTeam.pm.effort
  }else if(defaults.defaultCeo){
   const roles=getTeamRoles({ceo:defaults.defaultCeo,ceoEffort:'high'})
   nextMode='team'
   nextTeam={ceo:defaults.defaultCeo,ceoEffort:'high'}
   nextProvider=roles.pm.provider
   nextModel=roles.pm.model
   nextEffort='high'
  }else if(defaults.defaultManager){
   nextProvider=defaults.defaultManager.provider
   nextModel=defaults.defaultManager.model
   nextEffort=defaults.defaultManager.effort
  }
  const pmProv=nextProvider||(nextTeam&&nextTeam.ceo==='codex'?'claude':'codex')
  const allowed=nextMode==='team'
   ?(managers.find(m=>m.provider===pmProv)?.access||(pmProv==='agy'?['read','auto']:['read']))
   :(resolveHomeManager(managers,nextProvider).selectedManager?.access||[])
  nextAccess=nextProjectObj&&allowed.length?pickSafeAccess(allowed,defaults.defaultAccess):''
 }

 return {
  ...prev,
  text:baseText,
  project:nextProjectId,
  projectTouched:Boolean(nextProjectId),
  ...(extraProject?{extraProject:stripProjectMeta(extraProject)}:{}),
  provider:nextProvider,
  model:nextModel,
  effort:nextEffort,
  customModel:nextCustomModel,
  ceoCustomModel:nextCeoCustomModel,
  pmCustomModel:nextPmCustomModel,
  access:nextAccess,
  error:'',
  mode:nextMode,
  team:nextTeam,
  worker:nextWorker,
  workerError:'',
  defaultsForProject:nextProjectId,
  userTouchedModel:nextTouchedModel,
  userTouchedAccess:nextTouchedAccess,
  draftsByProject:drafts,
 }
}

export function applyUnscopedDraftChoice(
 prev:HomeComposerState,
 toProjectId:string,
 toProjectObj:Project|undefined,
 managers:Manager[],
 choice:'current'|'saved',
 extraProject?:Project,
):HomeComposerState{
 if(choice==='saved'){
  return switchHomeProjectState(prev,'',toProjectId,toProjectObj,managers,extraProject)
 }
 const drafts:Record<string,DraftSnapshot>={...(prev.draftsByProject||{})}
 delete drafts[toProjectId]
 delete drafts['']
 return switchHomeProjectState({...prev,draftsByProject:drafts},'',toProjectId,toProjectObj,managers,extraProject)
}

export function applyProjectDefaultsToHome(
 prev:HomeComposerState,
 project:Project,
 managers:Manager[],
):HomeComposerState{
 const defaults=readProjectDefaults(project)
 const drafts=prev.draftsByProject?{...prev.draftsByProject}:undefined
 if(drafts)delete drafts[project.id]
 let nextMode:'single'|'team'='single'
 let nextTeam:TeamPlan|null=null
 let nextProvider:ProviderId|''=''
 let nextModel=''
 let nextEffort=''
 if(defaults.defaultTeam){
  nextMode='team'
  nextTeam={ceo:defaults.defaultTeam.ceo.provider,ceoEffort:defaults.defaultTeam.ceo.effort,ceoModel:defaults.defaultTeam.ceo.model}
  nextProvider=defaults.defaultTeam.pm.provider
  nextModel=defaults.defaultTeam.pm.model
  nextEffort=defaults.defaultTeam.pm.effort
 }else if(defaults.defaultCeo){
  const roles=getTeamRoles({ceo:defaults.defaultCeo,ceoEffort:'high'})
  nextMode='team'
  nextTeam={ceo:defaults.defaultCeo,ceoEffort:'high'}
  nextProvider=roles.pm.provider
  nextModel=roles.pm.model
  nextEffort='high'
 }else if(defaults.defaultManager){
  nextProvider=defaults.defaultManager.provider
  nextModel=defaults.defaultManager.model
  nextEffort=defaults.defaultManager.effort
 }
 const pmProv=nextProvider||(nextTeam&&nextTeam.ceo==='codex'?'claude':'codex')
 const allowed=nextMode==='team'
  ?(managers.find(m=>m.provider===pmProv)?.access||(pmProv==='agy'?['read','auto']:['read']))
  :(resolveHomeManager(managers,nextProvider).selectedManager?.access||[])
 const nextAccess=allowed.length?pickSafeAccess(allowed,defaults.defaultAccess):''
 return {
  ...prev,
  project:project.id,
  projectTouched:true,
  ...(prev.extraProject?.id===project.id?{extraProject:stripProjectMeta(project)}:{}),
  mode:nextMode,
  team:nextTeam,
  worker:null,
  workerError:'',
  provider:nextProvider,
  model:nextModel,
  effort:nextEffort,
  customModel:false,
  ceoCustomModel:false,
  pmCustomModel:false,
  access:nextAccess,
  error:'',
  defaultsForProject:project.id,
  userTouchedModel:false,
  userTouchedAccess:false,
  ...(drafts?{draftsByProject:drafts}:{}),
 }
}

export function groupSessions(sessions:SessionInfo[],projects:Project[]):SessionGroup[]{
 const names=new Map(projects.map(p=>[p.id,p.name]))
 const byProject=new Map<string,SessionInfo[]>()
 for(const item of sessions){
  const list=byProject.get(item.project)
  if(list)list.push(item)
  else byProject.set(item.project,[item])
 }
 const out:SessionGroup[]=[]
 for(const [project,items] of byProject){
  items.sort((a,b)=>b.updated-a.updated)
  out.push({project,label:names.get(project)||'Unknown project',sessions:items,latest:items[0].updated})
 }
 return out.sort((a,b)=>b.latest-a.latest)
}

export function filterSessions(sessions:SessionInfo[],projects:Project[],managers:Manager[],query:string):SessionInfo[]{
 const q=query.trim().toLowerCase()
 if(!q)return sessions
 const names=new Map(projects.map(p=>[p.id,p.name.toLowerCase()]))
 return sessions.filter(item=>{
  if((item.title||'').toLowerCase().includes(q))return true
  if((item.preview||'').toLowerCase().includes(q))return true
  if((names.get(item.project)||'').includes(q))return true
  if(modelLabel(managers,item.provider,item.model).toLowerCase().includes(q))return true
  return false
 })
}

export function splitPinned(sessions:SessionInfo[]):{pinned:SessionInfo[];rest:SessionInfo[]}{
 const pinned:SessionInfo[]=[]
 const rest:SessionInfo[]=[]
 for(const item of sessions){
  if(item.pinned===true)pinned.push(item)
  else rest.push(item)
 }
 pinned.sort((a,b)=>b.updated-a.updated)
 return {pinned,rest}
}

export function pickDefaultProject(scopedProject:string,projects:Project[]):string{
 if(scopedProject&&projects.some(p=>p.id===scopedProject))return scopedProject
 if(projects.length===1)return projects[0].id
 return ''
}

export function pickSafeAccess(allowed:Access[],preferred?:Access|''):Access{
 if(preferred&&preferred!=='auto'&&allowed.includes(preferred))return preferred
 if(allowed.includes('edit'))return 'edit'
 if(allowed.includes('read'))return 'read'
 return 'read'
}

export function resolveHomeManager(managers:Manager[],preferredProvider:ProviderId|''):{
 availableManagers:Manager[]
 selectedManager?:Manager
 explicitUnavailable:boolean
 hasAvailableManager:boolean
}{
 const availableManagers=managers.filter(m=>m.available)
 const hasAvailableManager=availableManagers.length>0
 if(preferredProvider){
  const preferred=managers.find(m=>m.provider===preferredProvider)
  return {
   availableManagers,
   selectedManager:preferred,
   explicitUnavailable:!preferred||!preferred.available,
   hasAvailableManager,
  }
 }
 return {
  availableManagers,
  selectedManager:availableManagers[0]||managers[0],
  explicitUnavailable:false,
  hasAvailableManager,
 }
}

export function reconcileDraftAfterSend(currentDraft:string,sentRaw:string):string{
 return currentDraft===sentRaw?'':currentDraft
}

export type PendingImageLike={key:string;previewUrl:string}

export type DeliveryBadgeInfo={
 kind:'delivered'|'queued'|'queued-paused'
 label:string
}

export function chatDraftKey(sessionId:string):string{
 return sessionId||'home'
}

export function homePendingImageKey(projectId:string):string{
 return projectId?`home:${projectId}`:'home'
}

export function pendingImageKey(sessionId:string,homeProjectId:string):string{
 return sessionId||homePendingImageKey(homeProjectId)
}

export function supportsLiveInput(provider:ProviderId|undefined,isTeam:boolean):boolean{
 return provider==='claude'&&!isTeam
}

export function getSendButtonLabel(opts:{
 isHome:boolean
 status?:SessionInfo['status']
 provider?:ProviderId
 isTeam:boolean
 queueLength:number
}):string{
 if(!opts.isHome&&opts.status==='running'){
  return supportsLiveInput(opts.provider,opts.isTeam)&&opts.queueLength===0
   ?'Send to running agent'
   :'Queue message'
 }
 return 'Send message'
}

export function formatQueuedRemoveLabel(index:number,text:string,imageCount=0):string{
 const pos=index+1
 const clean=text.replace(/\s+/g,' ').trim()
 if(clean){
  const maxLen=36
  const snippet=clean.length>maxLen?`${clean.slice(0,maxLen-3).trimEnd()}...`:clean
  return `Remove queued message ${pos}: ${snippet}`
 }
 if(imageCount>0){
  return `Remove queued message ${pos}: ${imageCount===1?'1 image':`${imageCount} images`}`
 }
 return `Remove queued message ${pos}`
}

export function resolveSessionSendModel(
 models:readonly {id:string;efforts:readonly string[];supportsDefaultEffort?:boolean}[],
 candidateModel:string,
 candidateEffort:string,
 fallbackModel:string,
 fallbackEffort:string,
 customModel?:boolean,
):{model:string;effort:string;customModel?:boolean}{
 if(customModel){
  const id=candidateModel.trim()
  const normEf=candidateEffort.trim().toLowerCase()==='default'?'':candidateEffort.trim().toLowerCase()
  return {model:id,effort:normEf,customModel:true}
 }
 const matchedCandidate=candidateModel?models.find(m=>m.id===candidateModel):undefined
 const matchedFallback=fallbackModel?models.find(m=>m.id===fallbackModel):undefined
 const chosen=matchedCandidate||matchedFallback
 const model=chosen?chosen.id:(fallbackModel||'')
 const efforts=chosen?.efforts||[]
 const allowCandidateDefault=Boolean(matchedCandidate&&candidateEffort===''&&matchedCandidate.supportsDefaultEffort)
 const normFallbackEffort=fallbackEffort==='default'?'':fallbackEffort
 const allowFallbackDefault=Boolean(!matchedCandidate&&candidateEffort===''&&normFallbackEffort===''&&chosen?.supportsDefaultEffort)
 const allowCandidateEffort=Boolean(candidateEffort)&&(!candidateModel||Boolean(matchedCandidate))
 const effort=allowCandidateDefault||allowFallbackDefault
  ?''
  :(allowCandidateEffort&&efforts.includes(candidateEffort))
   ?candidateEffort
   :(normFallbackEffort&&(efforts.length===0||efforts.includes(normFallbackEffort)))
    ?normFallbackEffort
    :pickEffort([...efforts],normFallbackEffort)
 return {model,effort}
}

export function appendPendingImages<T extends PendingImageLike>(
 store:Record<string,T[]>,
 key:string,
 added:readonly T[],
):Record<string,T[]>{
 if(!added.length)return store
 return {...store,[key]:[...(store[key]||[]),...added]}
}

export function removePendingImageByKey<T extends PendingImageLike>(
 store:Record<string,T[]>,
 key:string,
 imageKey:string,
):{next:Record<string,T[]>;revoked:string[]}{
 const list=store[key]
 if(!list)return {next:store,revoked:[]}
 const revoked:string[]=[]
 const nextList:T[]=[]
 for(const item of list){
  if(item.key===imageKey)revoked.push(item.previewUrl)
  else nextList.push(item)
 }
 if(!revoked.length)return {next:store,revoked:[]}
 const next={...store}
 if(nextList.length>0)next[key]=nextList
 else delete next[key]
 return {next,revoked}
}

export function reconcilePendingImagesAfterSend<T extends PendingImageLike>(
 store:Record<string,T[]>,
 key:string,
 sentKeys:ReadonlySet<string>,
):{next:Record<string,T[]>;revoked:string[]}{
 const list=store[key]
 if(!list||!sentKeys.size)return {next:store,revoked:[]}
 const revoked:string[]=[]
 const nextList:T[]=[]
 for(const item of list){
  if(sentKeys.has(item.key))revoked.push(item.previewUrl)
  else nextList.push(item)
 }
 if(!revoked.length)return {next:store,revoked:[]}
 const next={...store}
 if(nextList.length>0)next[key]=nextList
 else delete next[key]
 return {next,revoked}
}

export function pruneStalePendingImages<T extends PendingImageLike>(
 store:Record<string,T[]>,
 aliveSessionIds:ReadonlySet<string>,
 activeKey:string,
 aliveProjectIds?:ReadonlySet<string>,
):{next:Record<string,T[]>;revoked:string[]}{
 const revoked:string[]=[]
 let changed=false
 const next={...store}
 for(const [k,list] of Object.entries(store)){
  if(k==='home'||k===activeKey||aliveSessionIds.has(k))continue
  if(k.startsWith('home:')){
   if(!aliveProjectIds||aliveProjectIds.has(k.slice(5)))continue
  }
  changed=true
  for(const item of list)revoked.push(item.previewUrl)
  delete next[k]
 }
 return {next:changed?next:store,revoked}
}

export function setSessionDraftValue(
 drafts:Record<string,string>,
 sessionId:string,
 text:string,
):Record<string,string>{
 if(!sessionId)return drafts
 if(text===''){
  if(!(sessionId in drafts))return drafts
  const next={...drafts}
  delete next[sessionId]
  return next
 }
 if(drafts[sessionId]===text)return drafts
 return {...drafts,[sessionId]:text}
}

export function reconcileSessionDraftsAfterSend(
 drafts:Record<string,string>,
 targetSessionId:string,
 sentRaw:string,
):Record<string,string>{
 if(!targetSessionId||!(targetSessionId in drafts))return drafts
 const remaining=reconcileDraftAfterSend(drafts[targetSessionId],sentRaw)
 if(remaining===drafts[targetSessionId])return drafts
 const next={...drafts}
 if(!remaining)delete next[targetSessionId]
 else next[targetSessionId]=remaining
 return next
}

export function reconcilePerChatErrors(
 errors:Record<string,string>,
 key:string,
 message:string,
):Record<string,string>{
 const cur=errors[key]||''
 if(cur===message)return errors
 if(!message){
  if(!(key in errors))return errors
  const next={...errors}
  delete next[key]
  return next
 }
 return {...errors,[key]:message}
}

export function deliveryBadge(
 delivery:MessageDelivery|'started'|undefined,
 isRunning=true,
):DeliveryBadgeInfo|null{
 if(delivery==='delivered')return {kind:'delivered',label:DELIVERED_BADGE}
 if(delivery==='queued'){
  return isRunning
   ?{kind:'queued',label:QUEUED_BADGE}
   :{kind:'queued-paused',label:QUEUED_PAUSED_BADGE}
 }
 return null
}

export function orderQueuedMessages(queue:readonly QueuedMessage[]|undefined):QueuedMessage[]{
 return queue&&queue.length>0?[...queue]:[]
}

export function validateTitle(raw:string):{value:string;error:string}{
 const value=raw.trim()
 if(!value)return {value,error:'Title cannot be empty.'}
 if(value.length>TITLE_MAX)return {value,error:`Title must be ${TITLE_MAX} characters or fewer.`}
 return {value,error:''}
}

export function modelLabel(managers:Manager[],provider:ProviderId,id:string):string{
 const own=managers.find(m=>m.provider===provider)?.models.find(x=>x.id===id)
 if(own)return own.label
 for(const m of managers){const hit=m.models.find(x=>x.id===id);if(hit)return hit.label}
 return id
}

function pickEffort(efforts:string[],preferred?:string){
 if(preferred&&efforts.includes(preferred))return preferred
 if(efforts.includes('medium'))return 'medium'
 return efforts[0]||preferred||'medium'
}

const accessHelp:Record<Access,string>={
 read:'Read files and answer; no edits or workers.',
 edit:'Edit project files directly, or delegate to a selected Team worker.',
 auto:'Run commands without asking. Use only in trusted folders.',
}

const sessionStatusLabel={idle:'Idle',running:'Running',failed:'Failed'} as const

function errMsg(e:unknown){return e instanceof Error?e.message:String(e)}

function isImeEnter(e:ReactKeyboardEvent<HTMLTextAreaElement>,composing:boolean){
 return composing||e.nativeEvent.isComposing||e.keyCode===229
}

function focusMenuByKey(e:ReactKeyboardEvent<HTMLDivElement>){
 if(e.key!=='ArrowDown'&&e.key!=='ArrowUp'&&e.key!=='Home'&&e.key!=='End')return
 const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
 if(!items.length)return
 e.preventDefault()
 const idx=items.indexOf(document.activeElement as HTMLButtonElement)
 let next=0
 if(e.key==='ArrowDown')next=idx<0?0:(idx+1)%items.length
 else if(e.key==='ArrowUp')next=idx<=0?items.length-1:idx-1
 else if(e.key==='End')next=items.length-1
 items[next].focus()
}

const EMPTY_MESSAGES:Message[]=[]

function areAttachmentsEqual(a?:readonly Attachment[],b?:readonly Attachment[]):boolean{
 if(a===b)return true
 if(!a||!b||a.length!==b.length)return false
 for(let i=0;i<a.length;i++){
  const x=a[i],y=b[i]
  if(x===y)continue
  if(x.id!==y.id||x.url!==y.url||x.name!==y.name||x.mime!==y.mime||x.ext!==y.ext||x.size!==y.size)return false
 }
 return true
}

function areTeamPlansEqual(a?:TeamPlan|null,b?:TeamPlan|null):boolean{
 if(a===b)return true
 if(!a||!b)return false
 return a.ceo===b.ceo&&a.ceoEffort===b.ceoEffort&&a.ceoModel===b.ceoModel
}

function areToolItemsEqual(a:readonly Message[],b:readonly Message[]):boolean{
 if(a===b)return true
 if(a.length!==b.length)return false
 for(let i=0;i<a.length;i++){
  if(a[i].id!==b[i].id||a[i].text!==b[i].text)return false
 }
 return true
}

export type TranscriptBlock=
 |{kind:'msg';msg:Message}
 |{kind:'tools';id:string;items:Message[]}

export function groupMessages(messages:readonly Message[]):TranscriptBlock[]{
 const blocks:TranscriptBlock[]=[]
 for(const msg of messages){
  if(msg.role==='tool'){
   const last=blocks.at(-1)
   if(last&&last.kind==='tools')last.items.push(msg)
   else blocks.push({kind:'tools',id:msg.id,items:[msg]})
  }else{
   blocks.push({kind:'msg',msg})
  }
 }
 return blocks
}

export const ToolGroup=memo(function ToolGroup({items}:{items:readonly Message[]}){
 const [open,setOpen]=useState(false)
 const toggle=useCallback(()=>setOpen(v=>!v),[])
 return <div className={'chat-tools'+(open?' chat-tools-open':'')}>
  <button type="button" className="chat-tools-toggle" aria-expanded={open} onClick={toggle}>
   {open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}
   <span>{items.length} {items.length===1?'action':'actions'}</span>
  </button>
  {open&&<div className="chat-tools-list">
   {items.map(t=><div className="chat-tool-line" key={t.id}>{t.text}</div>)}
  </div>}
 </div>
},(prev,next)=>areToolItemsEqual(prev.items,next.items))

export type ChatMessageRowProps={
 id:string
 role:Message['role']
 text:string
 at:number
 agent?:TeamAgent
 delivery?:MessageDelivery
 images?:readonly Attachment[]
 isRunning:boolean
 access?:Access
 teamPlan:TeamPlan|null
 pmProvider?:ProviderId
 pmModel?:string
 managers?:readonly Manager[]
 onRender?:(id:string)=>void
}

function areChatMessageRowPropsEqual(prev:ChatMessageRowProps,next:ChatMessageRowProps):boolean{
 return prev.id===next.id
  &&prev.role===next.role
  &&prev.text===next.text
  &&prev.at===next.at
  &&prev.agent===next.agent
  &&prev.delivery===next.delivery
  &&prev.isRunning===next.isRunning
  &&prev.access===next.access
  &&prev.pmProvider===next.pmProvider
  &&prev.pmModel===next.pmModel
  &&prev.managers===next.managers
  &&prev.onRender===next.onRender
  &&areTeamPlansEqual(prev.teamPlan,next.teamPlan)
  &&areAttachmentsEqual(prev.images,next.images)
}

export const ChatMessageRow=memo(function ChatMessageRow({
 id,
 role,
 text,
 at,
 agent,
 delivery,
 images,
 isRunning,
 access,
 teamPlan,
 pmProvider,
 pmModel,
 managers,
 onRender,
}:ChatMessageRowProps){
 onRender?.(id)
 if(role==='user'){
  const badge=deliveryBadge(delivery,isRunning)
  return <div className="chat-msg-user-wrap">
   {images&&images.length>0&&<div className="chat-msg-images" role="list" aria-label="Attached images">
    {images.map(img=><div className="chat-msg-thumb-item" role="listitem" key={img.id}>
     <a
      className="chat-msg-thumb"
      href={img.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open ${img.name} in new tab`}
      title={img.name}
     >
      <img src={img.url} alt={img.name} loading="lazy"/>
     </a>
    </div>)}
   </div>}
   {text&&<div className="chat-msg-user">{text}</div>}
   <div className={'chat-msg-meta'+(badge?' chat-msg-meta-always':'')}>
    {badge&&<span
     className={'chat-msg-badge '+(badge.kind==='delivered'?'chat-msg-badge-delivered':badge.kind==='queued-paused'?'chat-msg-badge-queued chat-msg-badge-paused':'chat-msg-badge-queued')}
     data-delivery={badge.kind==='delivered'?'delivered':'queued'}
    >{badge.label}</span>}
    <span className="chat-msg-time">{clock(at)}</span>
   </div>
  </div>
 }
 if(role==='error')return <p className="chat-msg-error">{text}</p>
 if(teamPlan&&agent){
  return <TeamMessageBlock agent={agent} plan={teamPlan} access={access||'read'} at={at} pmProvider={pmProvider} pmModel={pmModel} managers={managers}>
   <Markdown text={text}/>
  </TeamMessageBlock>
 }
 return <div className="chat-msg-assistant">
  <Markdown text={text}/>
 </div>
},areChatMessageRowPropsEqual)

export type ChatTranscriptProps={
 blocks:readonly TranscriptBlock[]
 isRunning:boolean
 access?:Access
 teamPlan:TeamPlan|null
 pmProvider?:ProviderId
 pmModel?:string
 managers?:readonly Manager[]
 onRowRender?:(id:string)=>void
}

export const ChatTranscript=memo(function ChatTranscript({
 blocks,
 isRunning,
 access,
 teamPlan,
 pmProvider,
 pmModel,
 managers,
 onRowRender,
}:ChatTranscriptProps){
 return <>{blocks.map(b=>{
  if(b.kind==='tools')return <ToolGroup key={b.id} items={b.items}/>
  const m=b.msg
  const rowIsRunning=m.role==='user'&&m.delivery==='queued'?isRunning:false
  const rowTeamPlan=m.role==='assistant'&&m.agent?teamPlan:null
  const rowAccess=rowTeamPlan&&m.agent==='pm'?access:undefined
  return <ChatMessageRow
   key={m.id}
   id={m.id}
   role={m.role}
   text={m.text}
   at={m.at}
   agent={m.agent}
   delivery={m.delivery}
   images={m.images}
   isRunning={rowIsRunning}
   access={rowAccess}
   teamPlan={rowTeamPlan}
   pmProvider={rowTeamPlan?pmProvider:undefined}
   pmModel={rowTeamPlan?pmModel:undefined}
   managers={rowTeamPlan?managers:undefined}
   onRender={onRowRender}
  />
 })}</>
},(prev,next)=>prev.blocks===next.blocks
 &&prev.isRunning===next.isRunning
 &&prev.access===next.access
 &&prev.pmProvider===next.pmProvider
 &&prev.pmModel===next.pmModel
 &&prev.managers===next.managers
 &&prev.onRowRender===next.onRowRender
 &&areTeamPlansEqual(prev.teamPlan,next.teamPlan))

type QueuedMessageRowProps={
 item:QueuedMessage
 index:number
 isRunning:boolean
 isRemoving:boolean
 isFlushing:boolean
 onRemove:(id:string)=>void
 onRegisterRemoveRef:(id:string,el:HTMLButtonElement|null)=>void
}

const QueuedMessageRow=memo(function QueuedMessageRow({
 item,
 index,
 isRunning,
 isRemoving,
 isFlushing,
 onRemove,
 onRegisterRemoveRef,
}:QueuedMessageRowProps){
 const qBadge=deliveryBadge('queued',isRunning)
 const handleClick=useCallback(()=>{onRemove(item.id)},[onRemove,item.id])
 const handleRef=useCallback((el:HTMLButtonElement|null)=>{onRegisterRemoveRef(item.id,el)},[onRegisterRemoveRef,item.id])
 return <div className="chat-msg-user-wrap chat-msg-queued-wrap" data-queued-id={item.id}>
  {item.images&&item.images.length>0&&<div className="chat-msg-images" role="list" aria-label="Attached images">
   {item.images.map(img=><div className="chat-msg-thumb-item" role="listitem" key={img.id}>
    <a
     className="chat-msg-thumb"
     href={img.url}
     target="_blank"
     rel="noopener noreferrer"
     aria-label={`Open ${img.name} in new tab`}
     title={img.name}
    >
     <img src={img.url} alt={img.name} loading="lazy"/>
    </a>
   </div>)}
  </div>}
  {item.text&&<div className="chat-msg-user chat-msg-user-queued">{item.text}</div>}
  <div className="chat-msg-meta chat-msg-meta-always">
   {qBadge&&<span
    className={'chat-msg-badge '+(qBadge.kind==='queued-paused'?'chat-msg-badge-queued chat-msg-badge-paused':'chat-msg-badge-queued')}
    data-delivery="queued"
   >
    {qBadge.label}
   </span>}
   <button
    type="button"
    ref={handleRef}
    className="chat-queued-remove"
    disabled={isRemoving||isFlushing}
    aria-label={formatQueuedRemoveLabel(index,item.text,item.images?.length||0)}
    onClick={handleClick}
   >
    <X size={11}/>
    <span>{isRemoving?'Removing…':'Remove'}</span>
   </button>
   <span className="chat-msg-time">{clock(item.at)}</span>
  </div>
 </div>
},(prev,next)=>prev.index===next.index
 &&prev.isRunning===next.isRunning
 &&prev.isRemoving===next.isRemoving
 &&prev.isFlushing===next.isFlushing
 &&prev.onRemove===next.onRemove
 &&prev.onRegisterRemoveRef===next.onRegisterRemoveRef
 &&prev.item.id===next.item.id
 &&prev.item.text===next.item.text
 &&prev.item.at===next.item.at
 &&areAttachmentsEqual(prev.item.images,next.item.images))

export function ChatRailHistory({
 sessions,
 projects,
 selected,
 send,
 onSelect,
 onDeleted,
 onRenamed,
 emptyText='No chats yet.',
 forceExpanded=false,
 flat=false,
}:{
 sessions:SessionInfo[]
 projects:Project[]
 selected:string
 send:(b:object)=>Promise<any>
 onSelect:(id:string)=>void
 onDeleted?:(id:string)=>void
 onRenamed?:(id:string,title:string)=>void
 emptyText?:string
 forceExpanded?:boolean
 flat?:boolean
}){
 const sorted=useMemo(()=>[...sessions].sort((a,b)=>b.updated-a.updated),[sessions])
 const {pinned:pinnedSessions,rest:unpinnedSessions}=useMemo(()=>splitPinned(sorted),[sorted])
 const flatRows=useMemo(()=>[...pinnedSessions,...unpinnedSessions],[pinnedSessions,unpinnedSessions])
 const sessionGroups=useMemo(()=>groupSessions(unpinnedSessions,projects),[unpinnedSessions,projects])

 const [collapsed,setCollapsed]=useState<Record<string,boolean>>({})
 const [menuId,setMenuId]=useState('')
 const [renamingId,setRenamingId]=useState('')
 const [renameDraft,setRenameDraft]=useState('')
 const [renameSaving,setRenameSaving]=useState(false)
 const [renameError,setRenameError]=useState('')
 const [confirmDeleteId,setConfirmDeleteId]=useState('')
 const [deletingId,setDeletingId]=useState('')
 const [deleteError,setDeleteError]=useState('')
 const [pinningId,setPinningId]=useState('')
 const [sideError,setSideError]=useState('')

 const menuWrapRef=useRef<HTMLDivElement>(null)
 const menuBtnRef=useRef<HTMLButtonElement>(null)
 const renameCancelledRef=useRef(false)
 const renameInFlightRef=useRef(false)
 const mountedRef=useRef(true)
 useEffect(()=>{
  mountedRef.current=true
  return()=>{mountedRef.current=false}
 },[])

 const selectedGroup=useMemo(()=>{
  if(!selected)return undefined
  return sessions.find(x=>x.id===selected)?.project
 },[selected,sessions])

 useEffect(()=>{
  if(!selectedGroup)return
  setCollapsed(prev=>prev[selectedGroup]?{...prev,[selectedGroup]:false}:prev)
 },[selected,selectedGroup])

 useEffect(()=>{
  if(!menuId)return
  function onPointerDown(e:PointerEvent){
   if(!menuWrapRef.current?.contains(e.target as Node))setMenuId('')
  }
  function onKeyDown(e:KeyboardEvent){
   if(e.key==='Escape'){
    e.preventDefault()
    e.stopPropagation()
    setMenuId('')
    menuBtnRef.current?.focus()
   }
  }
  document.addEventListener('pointerdown',onPointerDown)
  document.addEventListener('keydown',onKeyDown,true)
  return()=>{
   document.removeEventListener('pointerdown',onPointerDown)
   document.removeEventListener('keydown',onKeyDown,true)
  }
 },[menuId])

 function toggleGroup(proj:string){
  setCollapsed(prev=>({...prev,[proj]:!prev[proj]}))
 }

 async function handlePinToggle(item:SessionInfo){
  if(pinningId===item.id)return
  setMenuId('')
  setPinningId(item.id)
  setSideError('')
  try{
   await send({action:'sessionUpdate',id:item.id,pinned:!item.pinned})
  }catch(err){
   if(mountedRef.current)setSideError(errMsg(err))
  }finally{
   if(mountedRef.current)setPinningId(prev=>prev===item.id?'':prev)
  }
 }

 function startRowRename(item:SessionInfo){
  renameCancelledRef.current=false
  renameInFlightRef.current=false
  setMenuId('')
  setConfirmDeleteId('')
  setDeleteError('')
  setSideError('')
  setRenameError('')
  setRenameDraft(item.title||'')
  setRenamingId(item.id)
 }

 function cancelRowRename(){
  renameCancelledRef.current=true
  setRenamingId('')
  setRenameError('')
 }

 async function saveRowRename(item:SessionInfo){
  if(renameCancelledRef.current||renameInFlightRef.current||renamingId!==item.id)return
  const raw=renameDraft.trim()
  if(raw===(item.title||'')){setRenamingId('');setRenameError('');return}
  const {value,error}=validateTitle(renameDraft)
  if(error){setRenameError(error);return}
  renameInFlightRef.current=true
  setRenameSaving(true);setRenameError('')
  try{
   await send({action:'sessionUpdate',id:item.id,title:value})
   if(mountedRef.current){
    setRenamingId('')
    setRenameDraft('')
    onRenamed?.(item.id,value)
   }
  }catch(err){
   if(mountedRef.current)setRenameError(errMsg(err))
  }finally{
   renameInFlightRef.current=false
   if(mountedRef.current)setRenameSaving(false)
  }
 }

 function startRowDelete(item:SessionInfo){
  if(item.status==='running')return
  setMenuId('')
  setRenamingId('')
  setRenameError('')
  setSideError('')
  setDeleteError('')
  setConfirmDeleteId(item.id)
 }

 async function confirmRowDelete(id:string){
  if(deletingId===id)return
  setDeletingId(id);setDeleteError('')
  try{
   await send({action:'sessionDelete',id})
   if(mountedRef.current){
    setConfirmDeleteId('')
    setDeleteError('')
    onDeleted?.(id)
   }
  }catch(err){
   if(mountedRef.current)setDeleteError(errMsg(err))
  }finally{
   if(mountedRef.current)setDeletingId(prev=>prev===id?'':prev)
  }
 }

 function renderRow(item:SessionInfo){
  const isActive=item.id===selected
  const isMenuOpen=menuId===item.id
  const isRenaming=renamingId===item.id
  const isConfirming=confirmDeleteId===item.id
  const isRunning=item.status==='running'
  const label=item.title||'Untitled chat'

  return <div
   key={item.id}
   className={'chat-item-row'+(isActive?' chat-item-row-active':'')+(isMenuOpen?' chat-item-row-open':'')}
  >
   {isRenaming?<div className="chat-item-rename">
    <input
     autoFocus
     onFocus={e=>e.currentTarget.select()}
     type="text"
     className="chat-item-rename-input"
     aria-label="Rename chat"
     value={renameDraft}
     disabled={renameSaving}
     onChange={e=>{setRenameDraft(e.target.value);if(renameError)setRenameError('')}}
     onKeyDown={e=>{
      if(e.key==='Enter'){e.preventDefault();void saveRowRename(item)}
      else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancelRowRename()}
     }}
     onBlur={()=>{void saveRowRename(item)}}
    />
    {renameError&&<p className="chat-row-err" role="alert">{renameError}</p>}
   </div>:isConfirming?<div className="chat-item-confirm" role="alertdialog" aria-label={`Delete ${label}`}>
    <span className="chat-item-confirm-text">Delete this chat?</span>
    {deleteError&&<p className="chat-row-err" role="alert">{deleteError}</p>}
    <div className="chat-item-confirm-actions">
     <button
      type="button"
      className="chat-confirm-btn chat-confirm-danger"
      disabled={deletingId===item.id}
      onClick={()=>void confirmRowDelete(item.id)}
     >
      {deletingId===item.id?'Deleting…':'Delete'}
     </button>
     <button
      type="button"
      className="chat-confirm-btn"
      disabled={deletingId===item.id}
      onClick={()=>{setConfirmDeleteId('');setDeleteError('')}}
     >
      Cancel
     </button>
    </div>
   </div>:<>
    <button
     type="button"
     className="chat-item"
     aria-current={isActive?'true':undefined}
     title={label}
     onClick={()=>onSelect(item.id)}
    >
     {(item.status==='running'||item.status==='failed')&&<span
      className={'chat-dot chat-dot-'+item.status}
      aria-label={sessionStatusLabel[item.status]}
     />}
     {flat&&item.pinned&&<Pin size={11} className="chat-item-pin" aria-label="Pinned"/>}
     <span className="chat-item-title">{label}</span>
    </button>
    <div className="chat-item-menu" ref={isMenuOpen?menuWrapRef:undefined}>
     <button
      type="button"
      ref={isMenuOpen?menuBtnRef:undefined}
      className="chat-item-menu-btn"
      aria-label={`Chat actions for ${label}`}
      aria-haspopup="menu"
      aria-expanded={isMenuOpen}
      onClick={e=>{
       e.stopPropagation()
       setMenuId(prev=>prev===item.id?'':item.id)
      }}
     >
      <MoreHorizontal size={14}/>
     </button>
     {isMenuOpen&&<div className="chat-menu-popover" role="menu" aria-label={`Actions for ${label}`} onKeyDown={focusMenuByKey}>
      <button type="button" role="menuitem" disabled={pinningId===item.id} onClick={()=>void handlePinToggle(item)}>
       {item.pinned?<PinOff size={13}/>:<Pin size={13}/>}
       <span>{item.pinned?'Unpin':'Pin'}</span>
      </button>
      <button type="button" role="menuitem" onClick={()=>startRowRename(item)}>
       <Pencil size={13}/>
       <span>Rename</span>
      </button>
      <button
       type="button"
       role="menuitem"
       className="chat-menu-danger"
       disabled={isRunning}
       title={isRunning?'Stop the manager before deleting this chat.':undefined}
       onClick={()=>startRowDelete(item)}
      >
       <Trash2 size={13}/>
       <span>Delete</span>
      </button>
     </div>}
    </div>
   </>}
  </div>
 }

 return <div className="chat-rail-wrap">
  {sideError&&<p className="chat-rail-err" role="alert">{sideError}</p>}
  {!sorted.length?<p className="chat-rail-empty">{emptyText}</p>:flat?<div className="chat-rail-list chat-rail-flat" data-testid="chat-rail-flat">
   {flatRows.map(renderRow)}
  </div>:<div className="chat-rail-list">
   {pinnedSessions.length>0&&<div className="chat-group" role="group" aria-label="Pinned">
    <div className="chat-group-head">
     <span className="chat-group-label chat-group-pin"><Pin size={11} aria-hidden="true"/><span>Pinned</span></span>
     <span className="chat-group-count">{pinnedSessions.length}</span>
    </div>
    {pinnedSessions.map(renderRow)}
   </div>}
   {sessionGroups.map(group=>{
    const hasSelected=Boolean(selected&&group.sessions.some(item=>item.id===selected))
    const isCollapsed=!forceExpanded&&Boolean(collapsed[group.project])&&!hasSelected
    const lockExpand=hasSelected||forceExpanded
    return <div className="chat-group" role="group" aria-label={group.label} key={group.project}>
     <div className="chat-group-head">
      <button
       type="button"
       className="chat-group-toggle-btn"
       aria-expanded={!isCollapsed}
       aria-label={`${isCollapsed?'Expand':'Collapse'} ${group.label} chats`}
       title={forceExpanded?'Expanded while searching':hasSelected?'Contains active chat':isCollapsed?'Expand project':'Collapse project'}
       disabled={lockExpand}
       onClick={()=>toggleGroup(group.project)}
      >
       {isCollapsed?<ChevronRight size={12}/>:<ChevronDown size={12}/>}
       <span className="chat-group-label">{group.label}</span>
      </button>
      <span className="chat-group-count">{group.sessions.length}</span>
     </div>
     {!isCollapsed&&group.sessions.map(renderRow)}
    </div>
   })}
  </div>}
 </div>
}

export default function Chat({
 s,
 project,
 send,
 initialSession,
 onSessionChange,
 onSelectProject,
 onDraftConflict,
 homeState:controlledHome,
 setHomeState:setControlledHome,
 sessionDrafts:controlledDrafts,
 setSessionDrafts:setControlledDrafts,
 focusHomeKey=0,
 onOpenActivity,
 onOpenSettings,
 onOpenBoard,
}:{
 s:Snapshot
 project:string
 send:(b:object)=>Promise<any>
 initialSession?:string
 onSessionChange?:(id:string)=>void
 onSelectProject?:(projectId:string)=>void
 onDraftConflict?:(conflict:UnscopedDraftConflict)=>void
 homeState?:HomeComposerState
 setHomeState?:Dispatch<SetStateAction<HomeComposerState>>
 sessionDrafts?:Record<string,string>
 setSessionDrafts?:Dispatch<SetStateAction<Record<string,string>>>
 focusHomeKey?:number
 onOpenActivity?:()=>void
 onOpenSettings?:()=>void
 onOpenBoard?:(projectId:string)=>void
}){
 const [localHome,setLocalHome]=useState<HomeComposerState>(()=>createInitialHomeState())
 const home=controlledHome??localHome
 const setHome=setControlledHome??setLocalHome

 const [localDrafts,setLocalDrafts]=useState<Record<string,string>>({})
 const sessionDrafts=controlledDrafts??localDrafts
 const setSessionDrafts=setControlledDrafts??setLocalDrafts

 const [selected,setSelected]=useState(()=>initialSession||'')
 const [full,setFull]=useState<SessionWithProposal|null>(null)
 const [loadError,setLoadError]=useState('')
 const [actionErrorsByKey,setActionErrorsByKey]=useState<Record<string,string>>({})
 const [handoffNotice,setHandoffNotice]=useState('')
 const [homeHandoffNotice,setHomeHandoffNotice]=useState('')

 const [editingTitle,setEditingTitle]=useState(false)
 const [titleDraft,setTitleDraft]=useState('')
 const [savingTitle,setSavingTitle]=useState(false)
 const [headMenuOpen,setHeadMenuOpen]=useState(false)
 const [confirmHeadDelete,setConfirmHeadDelete]=useState(false)
 const [deletingHead,setDeletingHead]=useState(false)
 const [pinningHead,setPinningHead]=useState(false)

 const [openPop,setOpenPop]=useState<PopoverKind>('')
 const [popStyle,setPopStyle]=useState<CSSProperties|undefined>(undefined)
 const [choosingFolder,setChoosingFolder]=useState(false)

 const [sendingByKey,setSendingByKey]=useState<Record<string,boolean>>({})
 const [stoppingByKey,setStoppingByKey]=useState<Record<string,boolean>>({})
 const [removingQueueByKey,setRemovingQueueByKey]=useState<Record<string,string>>({})
 const [flushingByKey,setFlushingByKey]=useState<Record<string,boolean>>({})
 const [insertingHandoff,setInsertingHandoff]=useState(false)
 const [verifyEdit,setVerifyEdit]=useState(false)
 const [authClaudeProposal,setAuthClaudeProposal]=useState(false)
 const [approving,setApproving]=useState(false)
 const [dispatchError,setDispatchError]=useState('')
 const [dispatchNotice,setDispatchNotice]=useState('')
 const [deliveryAnnouncement,setDeliveryAnnouncement]=useState('')
 const [modelOverrideByKey,setModelOverrideByKey]=useState<Record<string,SessionModelOverride>>({})
 const [teamWorkerSaving,setTeamWorkerSaving]=useState(false)
 const [teamWorkerErrorByKey,setTeamWorkerErrorByKey]=useState<Record<string,string>>({})
 const [sessionWorkerDraftByKey,setSessionWorkerDraftByKey]=useState<Record<string,WorkerChoice>>({})
 const [clientPrefs,setClientPrefs]=useState<{
  workerEffortByModel:ModelEffortMemory
  managerEffortByModel:ModelEffortMemory
  customModels:Partial<Record<ProviderId,string[]>>
  workerDefault?:RoleDefault
  managerDefault?:RoleDefault
  teamDefault?:TeamRoleDefaults
 }>({workerEffortByModel:{},managerEffortByModel:{},customModels:{}})
 const [pendingByKey,setPendingByKey]=useState<Record<string,PendingImage[]>>({})
 const [attachErrorsByKey,setAttachErrorsByKey]=useState<Record<string,string>>({})
 const [dragOver,setDragOver]=useState(false)

 const transcriptRef=useRef<HTMLDivElement>(null)
 const composerRef=useRef<HTMLTextAreaElement>(null)
 const fileInputRef=useRef<HTMLInputElement>(null)
 const pendingRemoveRefs=useRef<Map<string,HTMLButtonElement>>(new Map())
 const queuedRemoveRefs=useRef<Map<string,HTMLButtonElement>>(new Map())
 const deliveryAnnounceSeqRef=useRef(0)
 const dragDepthRef=useRef(0)
 const pendingByKeyRef=useRef(pendingByKey)
 pendingByKeyRef.current=pendingByKey
 const sendRef=useRef(send)
 sendRef.current=send
 const activeQueueRef=useRef<QueuedMessage[]|undefined>(undefined)
 const removingQueueRef=useRef<Set<string>>(new Set())
 const controlsRef=useRef<HTMLDivElement>(null)
 const popRef=useRef<HTMLDivElement>(null)
 const plusBtnRef=useRef<HTMLButtonElement>(null)
 const projectBtnRef=useRef<HTMLButtonElement>(null)
 const modelBtnRef=useRef<HTMLButtonElement>(null)
 const teamBtnRef=useRef<HTMLButtonElement>(null)
 const accessBtnRef=useRef<HTMLButtonElement>(null)
 const contextBtnRef=useRef<HTMLButtonElement>(null)
 const headMenuWrapRef=useRef<HTMLDivElement>(null)
 const headMenuBtnRef=useRef<HTMLButtonElement>(null)
 const composingRef=useRef(false)
 const sendingKeysRef=useRef<Set<string>>(new Set())
 const approvingRef=useRef(false)
 const loadSeqRef=useRef(0)
 const nearBottomRef=useRef(true)
 const prevInitialRef=useRef(initialSession)
 const prevSessionRef=useRef('')
 const prevFocusHomeKeyRef=useRef(focusHomeKey)
 const selectedRef=useRef(selected)
 selectedRef.current=selected
 const mountedRef=useRef(true)
 useEffect(()=>{
  mountedRef.current=true
  return()=>{
   mountedRef.current=false
   for(const list of Object.values(pendingByKeyRef.current)){
    for(const img of list)URL.revokeObjectURL(img.previewUrl)
   }
  }
 },[])

 const draftKey=chatDraftKey(selected)
 const actionError=selected?(actionErrorsByKey[draftKey]||''):''
 const isSending=Boolean(sendingByKey[draftKey])
 const isStopping=Boolean(selected&&stoppingByKey[selected])
 const removingQueueId=selected?(removingQueueByKey[selected]||''):''
 const isFlushingQueue=Boolean(selected&&flushingByKey[selected])

 function announceDelivery(delivery:MessageDelivery|'started'|undefined){
  const text=delivery==='delivered'
   ?'Delivered to running agent'
   :delivery==='queued'
    ?'Queued'
    :''
  if(!text)return
  const seq=++deliveryAnnounceSeqRef.current
  setDeliveryAnnouncement('')
  requestAnimationFrame(()=>{
   if(mountedRef.current&&deliveryAnnounceSeqRef.current===seq){
    setDeliveryAnnouncement(text)
   }
  })
 }

 const reloadSession=useCallback(async(targetSession:string):Promise<boolean>=>{
  if(!mountedRef.current||selectedRef.current!==targetSession)return false
  const seq=++loadSeqRef.current
  const data=await loadSession(targetSession)
  if(!mountedRef.current||selectedRef.current!==targetSession||seq!==loadSeqRef.current)return false
  setFull(data)
  setLoadError('')
  return true
 },[])

 function setChatSending(key:string,active:boolean){
  if(active)sendingKeysRef.current.add(key)
  else sendingKeysRef.current.delete(key)
  if(!mountedRef.current)return
  setSendingByKey(prev=>{
   const cur=Boolean(prev[key])
   if(cur===active)return prev
   if(active)return {...prev,[key]:true}
   const next={...prev}
   delete next[key]
   return next
  })
 }

 const setChatError=useCallback((key:string,message:string)=>{
  setActionErrorsByKey(prev=>reconcilePerChatErrors(prev,key,message))
 },[])

 const registerQueuedRemoveRef=useCallback((id:string,el:HTMLButtonElement|null)=>{
  if(el)queuedRemoveRefs.current.set(id,el)
  else queuedRemoveRefs.current.delete(id)
 },[])

 function setChatAttachError(key:string,message:string){
  setAttachErrorsByKey(prev=>reconcilePerChatErrors(prev,key,message))
 }

 useEffect(()=>{
  const prefs=loadClientModelPrefs()
  setClientPrefs({
   workerEffortByModel:prefs.workerEffortByModel||{},
   managerEffortByModel:prefs.managerEffortByModel||{},
   customModels:prefs.customModels||{},
   workerDefault:prefs.workerDefault,
   managerDefault:prefs.managerDefault,
   teamDefault:prefs.teamDefault,
  })
  const savedOverrides=loadSessionModelOverrides()
  if(Object.keys(savedOverrides).length>0){
   setModelOverrideByKey(prev=>({...savedOverrides,...prev}))
  }
 },[])

 const mergedCustomModels=useMemo<Partial<Record<ProviderId,string[]>>>(()=>{
  const out:Partial<Record<ProviderId,string[]>>={}
  const sources=[s.config.customModels,clientPrefs.customModels,home.customModels]
  for(const p of ['codex','claude','agy'] as const){
   const seen=new Set<string>()
   const list:string[]=[]
   for(const src of sources){
    for(const raw of src?.[p]||[]){
     const check=validateCustomModelId(raw,p)
     if(!check.ok)continue
     const key=check.id.toLowerCase()
     if(seen.has(key))continue
     seen.add(key)
     list.push(check.id)
    }
   }
   if(list.length)out[p]=list
  }
  return out
 },[s.config.customModels,clientPrefs.customModels,home.customModels])

 const effectiveManagers=useMemo(
  ()=>withCustomModels(s.managers,mergedCustomModels),
  [s.managers,mergedCustomModels],
 )

 const effortMemory=useMemo<ModelEffortMemory>(
  ()=>({
   ...(s.config.managerEffortByModel||{}),
   ...(clientPrefs.managerEffortByModel||{}),
   ...(home.effortMemory||{}),
  }),
  [s.config.managerEffortByModel,clientPrefs.managerEffortByModel,home.effortMemory],
 )

 const persistEffortMemory=useCallback((patch?:ModelEffortMemory)=>{
  if(!patch||!Object.keys(patch).length)return
  setClientPrefs(prev=>({
   ...prev,
   managerEffortByModel:{...prev.managerEffortByModel,...patch},
  }))
  saveClientModelPrefs({managerEffortByModel:patch})
 },[])

 const workerEffortMemory=useMemo<ModelEffortMemory>(
  ()=>({
   ...(s.config.workerEffortByModel||{}),
   ...(clientPrefs.workerEffortByModel||{}),
  }),
  [s.config.workerEffortByModel,clientPrefs.workerEffortByModel],
 )

 const persistWorkerEffortMemory=useCallback((patch?:ModelEffortMemory)=>{
  if(!patch||!Object.keys(patch).length)return
  setClientPrefs(prev=>({
   ...prev,
   workerEffortByModel:{...prev.workerEffortByModel,...patch},
  }))
  saveClientModelPrefs({workerEffortByModel:patch})
 },[])

 const persistCustomModelId=useCallback((provider:ProviderId,rawId:string)=>{
  const check=validateCustomModelId(rawId,provider)
  if(!check.ok)return
  setClientPrefs(prev=>({
   ...prev,
   customModels:addCustomModelToMap(prev.customModels,provider,check.id),
  }))
  saveClientModelPrefs({customModels:{[provider]:[check.id]}})
 },[])

 const teamCeoEffortId=useId()
 const teamPmEffortId=useId()
 const teamWorkerId=useId()

 function pickSession(id:string){
  prevInitialRef.current=id
  setSelected(id)
  onSessionChange?.(id)
 }

 // Sync controlled session switches, including switching back to '' (New chat).
 useEffect(()=>{
  if(initialSession===undefined||initialSession===prevInitialRef.current)return
  prevInitialRef.current=initialSession
  if(initialSession===selectedRef.current)return
  setSelected(initialSession)
  setFull(null)
  setEditingTitle(false)
  setHeadMenuOpen(false)
  setConfirmHeadDelete(false)
  setOpenPop('')
  setLoadError('')
  setHandoffNotice('')
  nearBottomRef.current=true
 },[initialSession])

 // Focus fresh home composer when arriving on New chat (without clearing drafts).
 useEffect(()=>{
  if(selected)return
  if(focusHomeKey!==prevFocusHomeKeyRef.current){
   prevFocusHomeKeyRef.current=focusHomeKey
  }
  if(document.querySelector('dialog[open]'))return
  const raf=requestAnimationFrame(()=>{
   if(!document.querySelector('dialog[open]')&&window.innerWidth>900){
    composerRef.current?.focus()
   }
  })
  return()=>cancelAnimationFrame(raf)
 },[selected,focusHomeKey])

 // Close composer popover on outside pointer or Escape.
 useEffect(()=>{
  if(!openPop)return
  const activeKind=openPop
  function onPointerDown(e:PointerEvent){
   if(!controlsRef.current?.contains(e.target as Node))setOpenPop('')
  }
  function onKeyDown(e:KeyboardEvent){
   if(e.key==='Escape'){
    e.preventDefault()
    e.stopPropagation()
    setOpenPop('')
    const ref=activeKind==='plus'
     ?plusBtnRef
     :activeKind==='project'
      ?projectBtnRef
      :activeKind==='model'
       ?modelBtnRef
       :activeKind==='team'
        ?teamBtnRef
        :activeKind==='context'
         ?contextBtnRef
         :accessBtnRef
    ref.current?.focus()
   }
  }
  document.addEventListener('pointerdown',onPointerDown)
  document.addEventListener('keydown',onKeyDown,true)
  return()=>{
   document.removeEventListener('pointerdown',onPointerDown)
   document.removeEventListener('keydown',onKeyDown,true)
  }
 },[openPop])

 // Close header overflow menu on outside pointer or Escape.
 useEffect(()=>{
  if(!headMenuOpen)return
  function onPointerDown(e:PointerEvent){
   if(!headMenuWrapRef.current?.contains(e.target as Node))setHeadMenuOpen(false)
  }
  function onKeyDown(e:KeyboardEvent){
   if(e.key==='Escape'){
    e.preventDefault()
    e.stopPropagation()
    setHeadMenuOpen(false)
    headMenuBtnRef.current?.focus()
   }
  }
  document.addEventListener('pointerdown',onPointerDown)
  document.addEventListener('keydown',onKeyDown,true)
  return()=>{
   document.removeEventListener('pointerdown',onPointerDown)
   document.removeEventListener('keydown',onKeyDown,true)
  }
 },[headMenuOpen])

 // Home composer derived state (respects live availability updates).
 const homeRef=useRef(home)
 homeRef.current=home
 const effectiveHomeProject=useMemo(
  ()=>resolveEffectiveHomeProject(home,project,s.projects),
  [home,project,s.projects],
 )
 const selectedHomeProject=s.projects.find(p=>p.id===effectiveHomeProject)
  ||(home.extraProject&&home.extraProject.id===effectiveHomeProject?home.extraProject:undefined)
 const homeProjectRef=useRef(effectiveHomeProject)
 homeProjectRef.current=effectiveHomeProject

 const imageKey=pendingImageKey(selected,effectiveHomeProject)
 const pendingImages=pendingByKey[imageKey]||[]
 const attachError=attachErrorsByKey[imageKey]||''

 useEffect(()=>{
  const aliveIds=new Set(s.sessions.map(x=>x.id))
  const activeKey=pendingImageKey(selectedRef.current,homeProjectRef.current)
  const {next,revoked}=pruneStalePendingImages(pendingByKeyRef.current,aliveIds,activeKey)
  if(!revoked.length&&next===pendingByKeyRef.current)return
  pendingByKeyRef.current=next
  setPendingByKey(next)
  for(const url of revoked)URL.revokeObjectURL(url)
 },[s.sessions])

 useEffect(()=>{
  setDragOver(false)
  dragDepthRef.current=0
 },[imageKey])

 const studioDefaults=useMemo(
  ()=>({
   managerDefault:s.config.managerDefault||clientPrefs.managerDefault,
   teamDefault:s.config.teamDefault||clientPrefs.teamDefault,
  }),
  [s.config.managerDefault,clientPrefs.managerDefault,s.config.teamDefault,clientPrefs.teamDefault],
 )

 const defaultWorker=useMemo(
  ()=>defaultWorkerChoice({effort:s.config.effort,workerDefault:s.config.workerDefault||clientPrefs.workerDefault},effectiveManagers),
  [s.config.effort,s.config.workerDefault,clientPrefs.workerDefault,effectiveManagers],
 )

 const homeWorkerOverride=home.worker??null
 const effectiveHomeWorker=homeWorkerOverride??defaultWorker
 const homeWorkerValidation=useMemo(
  ()=>homeWorkerOverride
   ?parseWorkerChoice(homeWorkerOverride,{
    managers:effectiveManagers,
    savedCustomModels:mergedCustomModels,
    requireAvailable:false,
   })
   :null,
  [homeWorkerOverride,effectiveManagers,mergedCustomModels],
 )
 const homeWorkerError=home.workerError||(homeWorkerValidation&&!homeWorkerValidation.ok?homeWorkerValidation.error:'')

 const resolvedHome=useMemo(
  ()=>resolveEffectiveHomeDraft(home,effectiveHomeProject,selectedHomeProject,s.managers,studioDefaults),
  [home,effectiveHomeProject,selectedHomeProject,s.managers,studioDefaults],
 )
 const homeMode=resolvedHome.mode
 const effectiveTeam=resolvedHome.team
 const effectiveTeamPmEffort=resolvedHome.pmEffort
 const homeProjectMismatch=Boolean(home.defaultsForProject&&home.defaultsForProject!==effectiveHomeProject)
 const displayedHomeText=homeProjectMismatch
  ?(home.draftsByProject?.[effectiveHomeProject]?.text||'')
  :home.text

 const homeTeamPmOverride=useMemo(()=>{
  if(homeMode!=='team')return undefined
  const isExplicit=isExplicitTeamDraft(
   effectiveTeam,
   resolvedHome.pmProvider,
   resolvedHome.pmModel,
   effectiveTeamPmEffort,
   resolvedHome.ceoCustomModel,
   resolvedHome.pmCustomModel,
  )
  if(!isExplicit)return undefined
  const baseRoles=getTeamRoles(effectiveTeam,resolvedHome.pmProvider||resolvedHome.pmModel?{provider:resolvedHome.pmProvider||undefined,model:resolvedHome.pmModel||undefined}:undefined,effectiveManagers)
  return {
   provider:resolvedHome.pmProvider||baseRoles.pm.provider,
   model:resolvedHome.pmCustomModel?resolvedHome.pmModel:(resolvedHome.pmModel||baseRoles.pm.model),
   ...(resolvedHome.pmCustomModel?{customModel:true}:{}),
  }
 },[homeMode,effectiveTeam,resolvedHome.pmProvider,resolvedHome.pmModel,effectiveTeamPmEffort,resolvedHome.ceoCustomModel,resolvedHome.pmCustomModel,effectiveManagers])

 const teamAvailability=useMemo(
  ()=>resolveTeamAvailability(
   homeTeamPmOverride?effectiveManagers:s.managers,
   effectiveTeam,
   effectiveTeamPmEffort,
   homeTeamPmOverride,
   {ceoCustomModel:resolvedHome.ceoCustomModel,savedCustomModels:mergedCustomModels},
  ),
  [homeTeamPmOverride,effectiveManagers,s.managers,effectiveTeam,effectiveTeamPmEffort,resolvedHome.ceoCustomModel,mergedCustomModels],
 )

 const {
  availableManagers,
  selectedManager:homeManager,
  explicitUnavailable:explicitProviderUnavailable,
  hasAvailableManager,
 }=useMemo(()=>resolveHomeManager(s.managers,resolvedHome.singleProvider),[s.managers,resolvedHome.singleProvider])
 const homeEffectiveMgr=useMemo(
  ()=>homeManager?effectiveManagers.find(m=>m.provider===homeManager.provider)||homeManager:undefined,
  [effectiveManagers,homeManager],
 )
 const homeModels=homeEffectiveMgr?.models||[]
 const isHomeCustomModel=Boolean(resolvedHome.customModel)
 const homeListedModel=resolvedHome.singleModel?homeModels.find(m=>m.id===resolvedHome.singleModel):undefined
 const homeCustomCheck=isHomeCustomModel&&homeEffectiveMgr
  ?validateCustomModelId(resolvedHome.singleModel,homeEffectiveMgr.provider)
  :null
 const homeModel:ManagerModel|undefined=isHomeCustomModel
  ?(homeCustomCheck&&homeCustomCheck.ok
   ?(homeListedModel||buildCustomModelOption(homeEffectiveMgr!.provider,homeCustomCheck.id))
   :undefined)
  :(resolvedHome.singleModel
   ?homeListedModel
   :homeModels[0])
 const effectiveHomeEffort:string=useMemo(()=>{
  if(!homeModel)return resolvedHome.singleEffort
  const raw=resolvedHome.singleEffort==='default'?'':resolvedHome.singleEffort
  if(raw!=='')return raw
  if(home.userTouchedModel||isHomeCustomModel||Boolean(studioDefaults.managerDefault)||Boolean(selectedHomeProject?.defaultManager)){
   if(homeModel.supportsDefaultEffort)return ''
  }
  return recallEffortForModel(effortMemory,homeEffectiveMgr!.provider,homeModel.id,homeModel)
 },[homeModel,resolvedHome.singleEffort,home.userTouchedModel,isHomeCustomModel,studioDefaults.managerDefault,selectedHomeProject?.defaultManager,effortMemory,homeEffectiveMgr])
 const homeEffortSupported=homeModel?isEffortSupportedByModel(homeModel,effectiveHomeEffort):false
 const homeSelectionError:string=homeMode!=='single'||!homeManager?.available||explicitProviderUnavailable
  ?''
  :isHomeCustomModel&&homeCustomCheck&&!homeCustomCheck.ok
   ?homeCustomCheck.error
   :!homeModel&&resolvedHome.singleModel
    ?`Model "${resolvedHome.singleModel}" is not in the ${homeManager.label} catalog. Pick a listed model or use Custom model ID.`
    :homeModel&&!homeEffortSupported
     ?`Effort "${effortLabel(effectiveHomeEffort)}" is not supported for ${homeModel.label}.`
     :''
 const effectiveHomeAccess:Access=resolvedHome.access

 const homeTextRef=useRef(displayedHomeText)
 homeTextRef.current=displayedHomeText

 // Apply project defaults once per selected project for new drafts; preserve user edits on refreshes.
 // Also isolate per-project drafts and prevent role/permission carryover if project changes externally.
 const managersRef=useRef(s.managers)
 managersRef.current=s.managers
 const studioDefaultsRef=useRef(studioDefaults)
 studioDefaultsRef.current=studioDefaults
 useEffect(()=>{
  if(selected)return
  if(home.defaultsForProject===effectiveHomeProject)return
  const projObj=selectedHomeProject
  const mgrs=managersRef.current
  const stDef=studioDefaultsRef.current
  setHome(prev=>{
   if(prev.defaultsForProject===effectiveHomeProject)return prev
   if(prev.defaultsForProject!==undefined){
    return switchHomeProjectState(prev,prev.defaultsForProject,effectiveHomeProject,projObj,mgrs)
   }
   const resolved=resolveEffectiveHomeDraft(prev,effectiveHomeProject,projObj,mgrs,stDef)
   const defaults=readProjectDefaults(projObj)
   if(resolved.mode==='team'){
    const roles=getTeamRoles(resolved.team,resolved.pmProvider||resolved.pmModel?{provider:resolved.pmProvider||undefined,model:resolved.pmModel||undefined}:undefined,mgrs)
    return {
     ...prev,
     mode:'team',
     team:resolved.team,
     provider:roles.pm.provider,
     model:roles.pm.model,
     effort:resolved.pmEffort,
     access:prev.access||(defaults.defaultAccess?resolved.access:''),
     defaultsForProject:effectiveHomeProject,
    }
   }
   return {
    ...prev,
    mode:prev.mode||(defaults.defaultCeo||defaults.defaultTeam?'team':'single'),
    team:prev.team??null,
    access:prev.access||(defaults.defaultAccess?resolved.access:''),
    defaultsForProject:effectiveHomeProject,
   }
  })
 },[selected,effectiveHomeProject,selectedHomeProject,home.defaultsForProject,setHome])

 // Active session derived state.
 const info:SessionInfo|undefined=selected?s.sessions.find(x=>x.id===selected):undefined
 const activeSession:SessionWithProposal|null=full&&full.id===selected?full:null
 const headerData=info||activeSession
 const status=headerData?.status
 const updated=info?.updated
 const sessionDraft=selected?(sessionDrafts[selected]||''):''
 const sessionDraftRef=useRef(sessionDraft)
 sessionDraftRef.current=sessionDraft
 const composerValue=selected?sessionDraft:displayedHomeText
 const rawTeamCeo=headerData?.team?.ceo
 const rawTeamCeoEffort=headerData?.team?.ceoEffort
 const rawTeamCeoModel=headerData?.team?.ceoModel
 const sessionTeam=useMemo(
  ()=>rawTeamCeo?normalizeTeamPlan({ceo:rawTeamCeo,ceoEffort:rawTeamCeoEffort,...(rawTeamCeoModel?{ceoModel:rawTeamCeoModel}:{})}):null,
  [rawTeamCeo,rawTeamCeoEffort,rawTeamCeoModel],
 )
 const sessionPhase:TeamPhase|undefined=headerData?.phase
 const sessionTeamPmEffort:TeamEffort=sessionTeam?.ceoModel?(headerData?.effort??''):normalizeTeamEffort(headerData?.effort)

 const activeProposal=useMemo(()=>{
  if(!activeSession||!activeSession.proposal||!activeSession.proposalMessageId)return null
  if(status!=='idle'||headerData?.access==='read')return null
  return {proposal:activeSession.proposal,messageId:activeSession.proposalMessageId}
 },[activeSession,status,headerData?.access])
 const activeProposalId=activeProposal?.messageId||''

 const transcriptThrottleRef=useRef<RefreshThrottle|null>(null)
 const transcriptSyncRef=useRef<{id:string;updated?:number;status?:string}>({id:''})

 // Create a per-session throttled transcript loader and refresh on visibility restore.
 useEffect(()=>{
  if(!selected){
   loadSeqRef.current++
   transcriptThrottleRef.current=null
   setFull(null)
   setLoadError('')
   return
  }
  let alive=true
  const targetSession=selected
  const refresh=async()=>{
   const seq=++loadSeqRef.current
   try{
    const data=await loadSession(targetSession)
    if(alive&&seq===loadSeqRef.current){setFull(data);setLoadError('')}
   }catch(err){
    if(alive&&seq===loadSeqRef.current)setLoadError(errMsg(err))
   }
  }
  const throttle=createRefreshThrottle(refresh,{
   intervalMs:400,
   isHidden:()=>document.hidden,
  })
  transcriptThrottleRef.current=throttle
  const onVisibility=()=>{
   if(!document.hidden)throttle.flush()
  }
  throttle.flush()
  document.addEventListener('visibilitychange',onVisibility)
  return()=>{
   alive=false
   throttle.dispose()
   if(transcriptThrottleRef.current===throttle)transcriptThrottleRef.current=null
   document.removeEventListener('visibilitychange',onVisibility)
  }
 },[selected])

 // Keep a stable 1.5s fallback polling interval while running (not recreated on `updated`).
 useEffect(()=>{
  if(!selected||status!=='running')return
  const timer=setInterval(()=>{
   transcriptThrottleRef.current?.trigger()
  },1500)
  return()=>clearInterval(timer)
 },[selected,status])

 // Coalesce `updated` and `status` changes through the same throttle.
 useEffect(()=>{
  if(!selected){
   transcriptSyncRef.current={id:''}
   return
  }
  const prev=transcriptSyncRef.current
  const changed=prev.id===selected&&(prev.updated!==updated||prev.status!==status)
  transcriptSyncRef.current={id:selected,updated,status}
  if(changed)transcriptThrottleRef.current?.trigger()
 },[selected,updated,status])

 useEffect(()=>{
  setEditingTitle(false)
  setHeadMenuOpen(false)
  setConfirmHeadDelete(false)
  setOpenPop('')
  setDispatchError('')
  setDispatchNotice('')
  setDeliveryAnnouncement('')
  setHandoffNotice('')
  setVerifyEdit(false)
  setAuthClaudeProposal(false)
  if(selected&&prevSessionRef.current!==selected){
   nearBottomRef.current=true
   prevSessionRef.current=selected
  }
 },[selected])

 useEffect(()=>{
  setVerifyEdit(false)
  setAuthClaudeProposal(false)
  setDispatchError('')
 },[activeProposalId])

 const sessionManager=headerData?effectiveManagers.find(m=>m.provider===headerData.provider):undefined
 const composerModels=sessionManager?.models||[]
 const headerModel=headerData?.model
 const headerEffort=headerData?.effort
 const sessionModelOverride=selected?modelOverrideByKey[selected]:undefined
 const resolvedSessionModel=useMemo(
  ()=>resolveSessionSendModel(
   composerModels,
   sessionModelOverride?.model||'',
   sessionModelOverride?.effort??'',
   headerModel||'',
   headerEffort??'',
   sessionModelOverride?.customModel,
  ),
  [composerModels,sessionModelOverride?.model,sessionModelOverride?.effort,sessionModelOverride?.customModel,headerModel,headerEffort],
 )
 const effectiveSessionModel=resolvedSessionModel.model
 const effectiveSessionEffort=resolvedSessionModel.effort
 const isSessionCustomModel=Boolean(resolvedSessionModel.customModel)
 const sessionCustomCheck=isSessionCustomModel&&headerData
  ?validateCustomModelId(effectiveSessionModel,headerData.provider)
  :null

 const activeComposerModel=isSessionCustomModel
  ?(sessionCustomCheck&&sessionCustomCheck.ok&&headerData?buildCustomModelOption(headerData.provider,sessionCustomCheck.id):undefined)
  :(effectiveSessionModel?composerModels.find(m=>m.id===effectiveSessionModel):composerModels[0])
 const sessionOverrideError=!sessionTeam&&isSessionCustomModel&&sessionCustomCheck&&!sessionCustomCheck.ok
  ?sessionCustomCheck.error
  :!sessionTeam&&!isSessionCustomModel&&effectiveSessionModel&&composerModels.length>0&&!activeComposerModel
   ?`Model "${effectiveSessionModel}" is not in the ${sessionManager?.label||headerData?.provider||'provider'} catalog. Pick a listed model or use Custom model ID.`
   :''
 const workerSource=activeSession&&(!info||activeSession.updated>=info.updated)?activeSession:headerData
 const sessionWorkerOverride:WorkerChoice|null=workerSource?.worker??null
 const sessionWorkerDraft=selected?sessionWorkerDraftByKey[selected]:undefined
 const effectiveSessionWorker:WorkerChoice=sessionWorkerDraft??sessionWorkerOverride??defaultWorker
 const sessionWorkerError=selected?(teamWorkerErrorByKey[selected]||''):''

 const messages=useMemo(()=>activeSession?.messages||EMPTY_MESSAGES,[activeSession?.messages])
 activeQueueRef.current=activeSession?.queue
 const queuedMessages=useMemo(()=>orderQueuedMessages(activeSession?.queue),[activeSession?.queue])
 const blocks=useMemo(()=>groupMessages(messages),[messages])
 const lastMsgLen=messages.at(-1)?.text.length||0

 useEffect(()=>{
  const el=transcriptRef.current
  if(!el||!nearBottomRef.current)return
  el.scrollTop=el.scrollHeight
 },[selected,messages.length,lastMsgLen,queuedMessages.length,status,activeProposalId])

 // Auto-grow multiline composer textarea.
 useEffect(()=>{
  const el=composerRef.current
  if(!el)return
  el.style.height='auto'
  const maxH=220
  const nextH=Math.min(el.scrollHeight,maxH)
  el.style.height=`${nextH}px`
  el.style.overflowY=el.scrollHeight>maxH?'auto':'hidden'
 },[composerValue,selected])

 function handleScroll(){
  const el=transcriptRef.current
  if(!el)return
  nearBottomRef.current=el.scrollHeight-el.scrollTop-el.clientHeight<96
 }

 function updateDraft(next:string){
  if(selected){
   setSessionDrafts(prev=>setSessionDraftValue(prev,selected,next))
   if(handoffNotice)setHandoffNotice('')
  }else{
   setHome(prev=>{
    if(prev.defaultsForProject!==undefined&&prev.defaultsForProject!==effectiveHomeProject){
     const base=switchHomeProjectState(prev,prev.defaultsForProject,effectiveHomeProject,selectedHomeProject,s.managers)
     return {...base,text:next,error:''}
    }
    return {...prev,text:next,error:''}
   })
   if(homeHandoffNotice)setHomeHandoffNotice('')
  }
 }

 const isDispatchDraft=composerValue.startsWith(DISPATCH_PREFIX)
 const emptyDispatch=isDispatchDraft&&!composerValue.slice(DISPATCH_PREFIX.length).trim()
 const activeAccess:Access=selected?(headerData?.access||'read'):effectiveHomeAccess
 const readOnlyDispatch=activeAccess==='read'

 // Position-aware desktop popover clamping (upward preference on home, viewport-bounded with internal scroll).
 // Mobile (<=640px) leaves popStyle undefined so CSS fixed bottom-sheet drawers win.
 useLayoutEffect(()=>{
  if(!openPop){setPopStyle(undefined);return}
  function measure(){
   const pop=popRef.current
   const trigger=openPop==='plus'
    ?plusBtnRef.current
    :openPop==='project'
     ?projectBtnRef.current
     :openPop==='model'
      ?modelBtnRef.current
      :openPop==='team'
       ?teamBtnRef.current
       :openPop==='context'
        ?contextBtnRef.current
        :accessBtnRef.current
   if(!pop||!trigger||window.innerWidth<=640){
    setPopStyle(undefined)
    return
   }
   const margin=12
   const gap=8
   const tr=trigger.getBoundingClientRect()
   const spaceAbove=Math.max(0,tr.top-margin-gap)
   const spaceBelow=Math.max(0,window.innerHeight-tr.bottom-margin-gap)
   const borderY=Math.max(0,pop.offsetHeight-pop.clientHeight)
   const naturalH=pop.scrollHeight+borderY
   const openUp=openPop==='context'
    ?(spaceAbove>=Math.min(naturalH,240)||spaceAbove>=spaceBelow)
    :(spaceAbove>=Math.min(naturalH,320)||spaceAbove>=spaceBelow)
   const available=openUp?spaceAbove:spaceBelow
   const maxHeight=Math.max(0,Math.min(440,Math.floor(available)))
   const maxW=Math.max(0,window.innerWidth-margin*2)
   const measuredW=openPop==='context'
    ?Math.min(Math.max(pop.offsetWidth,268),308,maxW)
    :Math.min(Math.max(pop.offsetWidth,236),320,maxW)
   const preferredLeft=openPop==='context'?tr.right-measuredW:tr.left
   const left=Math.max(margin,Math.min(preferredLeft,window.innerWidth-margin-measuredW))
   const next:CSSProperties=openUp
    ?{
     position:'fixed',
     top:'auto',
     bottom:`${Math.round(Math.max(margin,Math.min(window.innerHeight-margin,window.innerHeight-tr.top+gap)))}px`,
     left:`${Math.round(left)}px`,
     right:'auto',
     maxHeight:`${maxHeight}px`,
    }
    :{
     position:'fixed',
     top:`${Math.round(Math.max(margin,Math.min(window.innerHeight-margin,tr.bottom+gap)))}px`,
     bottom:'auto',
     left:`${Math.round(left)}px`,
     right:'auto',
     maxHeight:`${maxHeight}px`,
    }
   setPopStyle(prev=>{
    if(prev
     &&prev.top===next.top
     &&prev.bottom===next.bottom
     &&prev.left===next.left
     &&prev.maxHeight===next.maxHeight
     &&prev.position===next.position)return prev
    return next
   })
  }
  function onScroll(e:Event){
   if(popRef.current&&e.target instanceof Node&&popRef.current.contains(e.target))return
   measure()
  }
  measure()
  window.addEventListener('resize',measure)
  document.addEventListener('scroll',onScroll,true)
  return()=>{
   window.removeEventListener('resize',measure)
   document.removeEventListener('scroll',onScroll,true)
  }
 },[openPop,selected,homeMode,effectiveHomeProject,s.projects.length,home.extraProject?.id,home.error,actionError,teamAvailability.ready,composerValue.length])

 const canSendHome=!sendingByKey['home']
  &&Boolean(effectiveHomeProject)
  &&(Boolean(displayedHomeText.trim())||pendingImages.length>0)
  &&!emptyDispatch
  &&!homeWorkerError
  &&(homeMode==='team'
   ?teamAvailability.ready
   :(hasAvailableManager
    &&!explicitProviderUnavailable
    &&Boolean(homeManager?.available)
    &&Boolean(homeModel)
    &&homeEffortSupported))

 const canSendSession=!isSending
  &&Boolean(selected)
  &&(Boolean(sessionDraft.trim())||pendingImages.length>0)
  &&!emptyDispatch
  &&!sessionOverrideError

 function addPendingImages(files:File[],targetKey=imageKey){
  if(!files.length)return
  const accepted:PendingImage[]=[]
  const errors:string[]=[]
  for(const file of files){
   const check=validateClientImageFile(file)
   if(!check.ok){
    errors.push(check.error)
    continue
   }
   accepted.push({
    key:crypto.randomUUID(),
    file,
    name:check.name,
    mime:check.mime,
    size:file.size,
    previewUrl:URL.createObjectURL(file),
   })
  }
  if(accepted.length>0){
   setPendingByKey(prev=>{
    const next=appendPendingImages(prev,targetKey,accepted)
    pendingByKeyRef.current=next
    return next
   })
  }
  setChatAttachError(targetKey,errors.join(' '))
 }

 function removePendingImage(key:string,targetKey=imageKey,restoreFocus=false){
  const list=pendingByKeyRef.current[targetKey]||[]
  const idx=list.findIndex(item=>item.key===key)
  const nextFocusKey=idx>=0?(list[idx+1]?.key??list[idx-1]?.key):undefined
  const {next,revoked}=removePendingImageByKey(pendingByKeyRef.current,targetKey,key)
  if(!revoked.length&&next===pendingByKeyRef.current)return
  pendingByKeyRef.current=next
  setPendingByKey(next)
  for(const url of revoked)URL.revokeObjectURL(url)
  if(restoreFocus&&idx>=0){
   requestAnimationFrame(()=>{
    if(!mountedRef.current)return
    const btn=nextFocusKey?pendingRemoveRefs.current.get(nextFocusKey):undefined
    if(btn&&!btn.disabled)btn.focus()
    else composerRef.current?.focus()
   })
  }
 }

 function clearSentImages(targetKey:string,sentKeys:Set<string>){
  const {next,revoked}=reconcilePendingImagesAfterSend(pendingByKeyRef.current,targetKey,sentKeys)
  if(!revoked.length&&next===pendingByKeyRef.current)return
  pendingByKeyRef.current=next
  setPendingByKey(next)
  for(const url of revoked)URL.revokeObjectURL(url)
 }

 function hasDraggedFiles(dt:DataTransfer|null):boolean{
  return Boolean(dt&&Array.from(dt.types).includes('Files'))
 }

 function handleComposerPaste(e:ReactClipboardEvent<HTMLDivElement>){
  const cd=e.clipboardData
  if(!cd)return
  const files:File[]=[]
  if(cd.items){
   for(const item of Array.from(cd.items)){
    if(item.kind!=='file')continue
    const f=item.getAsFile()
    if(!f)continue
    if(item.type.startsWith('image/')||(!item.type&&mimeFromFilename(f.name)))files.push(f)
   }
  }
  if(files.length===0&&cd.files){
   for(const f of Array.from(cd.files)){
    if(f.type.startsWith('image/')||(!f.type&&mimeFromFilename(f.name)))files.push(f)
   }
  }
  if(files.length===0)return
  const hasText=Boolean(cd.getData('text/plain'))
  if(!hasText)e.preventDefault()
  addPendingImages(files)
 }

 function handleComposerDragEnter(e:ReactDragEvent<HTMLDivElement>){
  if(!hasDraggedFiles(e.dataTransfer))return
  e.preventDefault()
  dragDepthRef.current++
  setDragOver(true)
 }

 function handleComposerDragOver(e:ReactDragEvent<HTMLDivElement>){
  if(!hasDraggedFiles(e.dataTransfer))return
  e.preventDefault()
  e.dataTransfer.dropEffect='copy'
 }

 function handleComposerDragLeave(e:ReactDragEvent<HTMLDivElement>){
  if(!hasDraggedFiles(e.dataTransfer))return
  dragDepthRef.current=Math.max(0,dragDepthRef.current-1)
  if(dragDepthRef.current===0)setDragOver(false)
 }

 function handleComposerDrop(e:ReactDragEvent<HTMLDivElement>){
  if(!hasDraggedFiles(e.dataTransfer))return
  e.preventDefault()
  dragDepthRef.current=0
  setDragOver(false)
  const files=Array.from(e.dataTransfer.files||[])
  if(files.length>0)addPendingImages(files)
 }

 function handleHomeModeChange(nextMode:'single'|'team',pickAvailable=false){
  setHome(prev=>{
   const base=prev.defaultsForProject!==undefined&&prev.defaultsForProject!==effectiveHomeProject
    ?switchHomeProjectState(prev,prev.defaultsForProject,effectiveHomeProject,selectedHomeProject,s.managers)
    :prev
   if(nextMode==='team'){
    const defTeam=studioDefaults.teamDefault
    const existingPlan=normalizeTeamPlan(base.team)
    const plan=existingPlan||(defTeam?{ceo:defTeam.ceo.provider,ceoEffort:defTeam.ceo.effort,ceoModel:defTeam.ceo.model}:DEFAULT_TEAM_PLAN)
    const roles=getTeamRoles(plan,defTeam&&!existingPlan?defTeam.pm:undefined,effectiveManagers)
    const pmProvider=roles.pm.provider
    const pmModel=roles.pm.model
    const pmEffort=existingPlan
     ?(base.mode==='team'?base.effort:'high')
     :(defTeam?defTeam.pm.effort:'high')
    const pmMgr=effectiveManagers.find(m=>m.provider===pmProvider)
    const safePrevAccess:Access|''=base.access&&base.access!=='auto'&&pmMgr?.access.includes(base.access)?base.access:''
    return {
     ...base,
     mode:'team',
     team:plan,
     provider:pmProvider,
     model:pmModel,
     effort:pmEffort,
     ceoCustomModel:existingPlan?Boolean(base.ceoCustomModel):false,
     pmCustomModel:existingPlan?Boolean(base.pmCustomModel):false,
     access:safePrevAccess,
     userTouchedModel:true,
     defaultsForProject:effectiveHomeProject,
     error:'',
    }
   }
   const fallbackMgr=pickAvailable
    ?effectiveManagers.find(m=>m.available)
    :(effectiveManagers.find(m=>m.provider===base.provider&&m.available)||effectiveManagers.find(m=>m.available))
   const mdl=fallbackMgr?.models[0]
   const keepCurrent=!pickAvailable&&base.provider&&effectiveManagers.some(m=>m.provider===base.provider&&m.available)
   const nextProvider:ProviderId|''=keepCurrent?base.provider:(fallbackMgr?.provider||'')
   const nextModel=keepCurrent?(base.model||mdl?.id||''):(mdl?.id||'')
   const nextMgr=effectiveManagers.find(m=>m.provider===nextProvider)
   const nextObj=nextMgr?.models.find(m=>m.id===nextModel)
   const nextEffort=nextProvider&&nextModel
    ?recallEffortForModel(effortMemory,nextProvider,nextModel,nextObj,keepCurrent?base.effort:undefined)
    :''
   const safeAccess:Access|''=base.access&&base.access!=='auto'&&nextMgr?.access.includes(base.access)?base.access:''
   return {
    ...base,
    mode:'single',
    team:null,
    provider:nextProvider,
    model:nextModel,
    effort:nextEffort,
    customModel:keepCurrent?Boolean(base.customModel):false,
    ceoCustomModel:false,
    pmCustomModel:false,
    access:safeAccess,
    userTouchedModel:true,
    defaultsForProject:effectiveHomeProject,
    error:'',
   }
  })
 }

 function handleHomeTeamSwap(){
  setHome(prev=>{
   const resolved=resolveEffectiveHomeDraft(prev,effectiveHomeProject,selectedHomeProject,s.managers,studioDefaults)
   const curRoles=getTeamRoles(resolved.team,resolved.pmProvider||resolved.pmModel?{provider:resolved.pmProvider||undefined,model:resolved.pmModel||undefined}:undefined,effectiveManagers)
   const nextCeoProvider=curRoles.pm.provider
   const nextCeoModel=curRoles.pm.model
   const nextCeoEffort=resolved.pmEffort
   const nextPmProvider=curRoles.ceo.provider
   const nextPmModel=curRoles.ceo.model
   const nextPmEffort=resolved.team.ceoEffort
   const nextCeoCustom=resolved.pmCustomModel
   const nextPmCustom=resolved.ceoCustomModel
   const explicit=isExplicitTeamDraft({ceo:nextCeoProvider,ceoEffort:nextCeoEffort,ceoModel:nextCeoModel},nextPmProvider,nextPmModel,nextPmEffort,nextCeoCustom,nextPmCustom)
   const nextTeam:TeamPlan=explicit
    ?{ceo:nextCeoProvider,ceoEffort:nextCeoEffort,ceoModel:nextCeoModel}
    :{ceo:nextCeoProvider as 'codex'|'claude',ceoEffort:normalizeTeamEffort(nextCeoEffort)}
   const nextPmMgr=effectiveManagers.find(m=>m.provider===nextPmProvider)
   // Never carry 'auto' across a CEO/PM swap.
   const safeAccess:Access|''=prev.access&&prev.access!=='auto'&&nextPmMgr?.access.includes(prev.access)?prev.access:''
   return {
    ...prev,
    mode:'team',
    team:nextTeam,
    provider:nextPmProvider,
    model:nextPmModel,
    effort:nextPmEffort,
    ceoCustomModel:nextCeoCustom,
    pmCustomModel:nextPmCustom,
    access:safeAccess,
    userTouchedModel:true,
    defaultsForProject:effectiveHomeProject,
    error:'',
   }
  })
 }

 function handleHomeTeamEffort(role:'ceo'|'pm',next:TeamEffort){
  const safeEffort=normalizeTeamEffort(next)
  setHome(prev=>{
   const resolved=resolveEffectiveHomeDraft(prev,effectiveHomeProject,selectedHomeProject,s.managers,studioDefaults)
   const nextTeam:TeamPlan=role==='ceo'
    ?{...resolved.team,ceoEffort:safeEffort}
    :resolved.team
   const roles=getTeamRoles(nextTeam,resolved.pmProvider||resolved.pmModel?{provider:resolved.pmProvider||undefined,model:resolved.pmModel||undefined}:undefined,effectiveManagers)
   const nextPmEffort=role==='pm'?safeEffort:resolved.pmEffort
   return {
    ...prev,
    mode:'team',
    team:nextTeam,
    provider:roles.pm.provider,
    model:roles.pm.model,
    effort:nextPmEffort,
    userTouchedModel:true,
    defaultsForProject:effectiveHomeProject,
    error:'',
   }
  })
 }

 function handleHomeTeamRoleChange(role:'ceo'|'pm',next:ModelPickerValue,memoryPatch?:ModelEffortMemory){
  persistEffortMemory(memoryPatch)
  setHome(prev=>{
   const resolved=resolveEffectiveHomeDraft(prev,effectiveHomeProject,selectedHomeProject,s.managers,studioDefaults)
   const curRoles=getTeamRoles(resolved.team,resolved.pmProvider||resolved.pmModel?{provider:resolved.pmProvider||undefined,model:resolved.pmModel||undefined}:undefined,effectiveManagers)
   const ceoProvider=role==='ceo'?next.provider:curRoles.ceo.provider
   const ceoModel=role==='ceo'?next.model:curRoles.ceo.model
   const ceoEffort=role==='ceo'?next.effort:resolved.team.ceoEffort
   const ceoCustom=role==='ceo'?Boolean(next.customModel):resolved.ceoCustomModel
   const pmProvider=role==='pm'?next.provider:curRoles.pm.provider
   const pmModel=role==='pm'?next.model:curRoles.pm.model
   const pmEffort=role==='pm'?next.effort:resolved.pmEffort
   const pmCustom=role==='pm'?Boolean(next.customModel):resolved.pmCustomModel
   const nextPmMgr=effectiveManagers.find(m=>m.provider===pmProvider)
   const safeAccess:Access|''=prev.access&&prev.access!=='auto'&&nextPmMgr?.access.includes(prev.access)?prev.access:''
   return {
    ...prev,
    mode:'team',
    team:{ceo:ceoProvider,ceoEffort,ceoModel},
    provider:pmProvider,
    model:pmModel,
    effort:pmEffort,
    ceoCustomModel:ceoCustom,
    pmCustomModel:pmCustom,
    access:safeAccess,
    effortMemory:memoryPatch?{...(prev.effortMemory||{}),...memoryPatch}:prev.effortMemory,
    userTouchedModel:true,
    defaultsForProject:effectiveHomeProject,
    error:'',
   }
  })
 }

 function handleHomeSinglePickerChange(next:ModelPickerValue,memoryPatch?:ModelEffortMemory){
  persistEffortMemory(memoryPatch)
  const mgr=effectiveManagers.find(m=>m.provider===next.provider)
  setHome(prev=>({
   ...prev,
   mode:'single',
   team:null,
   provider:next.provider,
   model:next.model,
   effort:next.effort,
   customModel:Boolean(next.customModel),
   ceoCustomModel:false,
   pmCustomModel:false,
   effortMemory:memoryPatch?{...(prev.effortMemory||{}),...memoryPatch}:prev.effortMemory,
   // Never carry over or default to 'auto' when changing provider.
   access:prev.provider!==next.provider
    ?(prev.access&&prev.access!=='auto'&&mgr?.access.includes(prev.access)?prev.access:'')
    :prev.access,
   userTouchedModel:true,
   defaultsForProject:effectiveHomeProject,
   error:'',
  }))
 }

 function handleHomeWorkerChange(next:ModelPickerValue,memoryPatch?:ModelEffortMemory){
  persistWorkerEffortMemory(memoryPatch)
  const checked=parseWorkerChoice({
   provider:next.provider,
   model:next.model,
   effort:next.effort,
   ...(next.customModel?{customModel:true}:{}),
  },{
   managers:effectiveManagers,
   savedCustomModels:mergedCustomModels,
   requireAvailable:false,
  })
  const choice:WorkerChoice=checked.ok
   ?checked.worker
   :{
    provider:next.provider,
    model:next.model,
    effort:next.effort,
    ...(next.customModel?{customModel:true}:{}),
   }
  setHome(prev=>({
   ...prev,
   worker:choice,
   workerError:checked.ok?'':checked.error,
   defaultsForProject:effectiveHomeProject,
   error:'',
  }))
 }

 function handleHomeWorkerReset(){
  setHome(prev=>({
   ...prev,
   worker:null,
   workerError:'',
   defaultsForProject:effectiveHomeProject,
  }))
 }

 async function handleSessionWorkerChange(next:ModelPickerValue,memoryPatch?:ModelEffortMemory){
  const targetSession=selected
  if(!targetSession||teamWorkerSaving)return
  persistWorkerEffortMemory(memoryPatch)
  const checked=parseWorkerChoice({
   provider:next.provider,
   model:next.model,
   effort:next.effort,
   ...(next.customModel?{customModel:true}:{}),
  },{
   managers:effectiveManagers,
   savedCustomModels:mergedCustomModels,
   requireAvailable:false,
  })
  if(!checked.ok){
   setSessionWorkerDraftByKey(prev=>({
    ...prev,
    [targetSession]:{
     provider:next.provider,
     model:next.model,
     effort:next.effort,
     ...(next.customModel?{customModel:true}:{}),
    },
   }))
   setTeamWorkerErrorByKey(prev=>reconcilePerChatErrors(prev,targetSession,checked.error))
   return
  }
  setSessionWorkerDraftByKey(prev=>{
   if(!(targetSession in prev))return prev
   const copy={...prev}
   delete copy[targetSession]
   return copy
  })
  setTeamWorkerErrorByKey(prev=>reconcilePerChatErrors(prev,targetSession,''))
  setTeamWorkerSaving(true)
  try{
   const res=await send({action:'sessionUpdate',id:targetSession,worker:checked.worker})
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   if(checked.isCustom)persistCustomModelId(checked.worker.provider,checked.worker.model)
   if(res?.session&&res.session.id===targetSession){
    loadSeqRef.current++
    setFull(res.session as SessionWithProposal)
    setLoadError('')
   }else{
    await reloadSession(targetSession)
   }
  }catch(err){
   if(mountedRef.current){
    setTeamWorkerErrorByKey(prev=>reconcilePerChatErrors(prev,targetSession,errMsg(err)))
   }
  }finally{
   if(mountedRef.current)setTeamWorkerSaving(false)
  }
 }

 async function handleSessionWorkerReset(){
  const targetSession=selected
  if(!targetSession||teamWorkerSaving)return
  setSessionWorkerDraftByKey(prev=>{
   if(!(targetSession in prev))return prev
   const copy={...prev}
   delete copy[targetSession]
   return copy
  })
  setTeamWorkerErrorByKey(prev=>reconcilePerChatErrors(prev,targetSession,''))
  setTeamWorkerSaving(true)
  try{
   const res=await send({action:'sessionUpdate',id:targetSession,worker:null})
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   if(res?.session&&res.session.id===targetSession){
    loadSeqRef.current++
    setFull(res.session as SessionWithProposal)
    setLoadError('')
   }else{
    await reloadSession(targetSession)
   }
  }catch(err){
   if(mountedRef.current){
    setTeamWorkerErrorByKey(prev=>reconcilePerChatErrors(prev,targetSession,errMsg(err)))
   }
  }finally{
   if(mountedRef.current)setTeamWorkerSaving(false)
  }
 }

 function handleHomeProviderChange(next:ProviderId){
  const mgr=effectiveManagers.find(m=>m.provider===next)
  const mdl=mgr?.models[0]
  const nextEffort=mdl?recallEffortForModel(effortMemory,next,mdl.id,mdl):''
  handleHomeSinglePickerChange({provider:next,model:mdl?.id||'',effort:nextEffort,customModel:false})
 }

 function handleHomeModelChange(next:string){
  const prov=homeManager?.provider
  if(!prov)return
  const mdl=homeModels.find(m=>m.id===next)
  const nextEffort=recallEffortForModel(effortMemory,prov,next,mdl,resolvedHome.singleEffort)
  handleHomeSinglePickerChange({provider:prov,model:next,effort:nextEffort,customModel:mdl?.source==='custom'})
 }

 function handleHomeSelectProject(nextId:string){
  if(nextId===effectiveHomeProject){setOpenPop('');return}
  const nextObj=s.projects.find(p=>p.id===nextId)
   ||(homeRef.current.extraProject&&homeRef.current.extraProject.id===nextId?homeRef.current.extraProject:undefined)
  const conflict=findUnscopedDraftConflict(homeRef.current,effectiveHomeProject,nextId)
  if(conflict&&onDraftConflict){
   setOpenPop('')
   onDraftConflict({
    toProjectId:nextId,
    toProject:nextObj,
    fromText:conflict.fromText,
    existingText:conflict.existingText,
   })
   return
  }
  setHome(prev=>switchHomeProjectState(prev,effectiveHomeProject,nextId,nextObj,s.managers))
  setHomeHandoffNotice('')
  onSelectProject?.(nextId)
  setOpenPop('')
 }

 function insertDispatchShortcut(){
  if(readOnlyDispatch)return
  setOpenPop('')
  if(selected){
   setHandoffNotice('')
   setSessionDrafts(prev=>{
    const cur=prev[selected]||''
    let next=cur
    if(cur.startsWith(DISPATCH_PREFIX))return prev
    if(!cur.trim())next=DISPATCH_PREFIX
    else if(cur.startsWith('/dispatch'))next=`${DISPATCH_PREFIX}${cur.slice('/dispatch'.length).trimStart()}`.slice(0,MAX_DRAFT_LEN)
    else next=`${DISPATCH_PREFIX}${cur}`.slice(0,MAX_DRAFT_LEN)
    return {...prev,[selected]:next}
   })
  }else{
   setHomeHandoffNotice('')
   setHome(prev=>{
    const cur=prev.text
    let next=cur
    if(cur.startsWith(DISPATCH_PREFIX))return prev
    if(!cur.trim())next=DISPATCH_PREFIX
    else if(cur.startsWith('/dispatch'))next=`${DISPATCH_PREFIX}${cur.slice('/dispatch'.length).trimStart()}`.slice(0,MAX_DRAFT_LEN)
    else next=`${DISPATCH_PREFIX}${cur}`.slice(0,MAX_DRAFT_LEN)
    return {...prev,text:next,error:''}
   })
  }
  composerRef.current?.focus()
 }

 async function insertHandoff(){
  if(insertingHandoff||sendingKeysRef.current.has(draftKey))return
  const targetProj=selected?headerData?.project:effectiveHomeProject
  const targetSession=selected
  if(!targetProj)return
  setOpenPop('')
  setInsertingHandoff(true)
  if(targetSession){setChatError(targetSession,'');setHandoffNotice('')}
  else{setHome(prev=>({...prev,error:''}));setHomeHandoffNotice('')}
  try{
   const res=await send({action:'handoff',project:targetProj})
   if(!mountedRef.current)return
   if(targetSession&&selectedRef.current!==targetSession)return
   if(!targetSession&&homeProjectRef.current!==targetProj)return
   const handoffText=typeof res?.text==='string'?res.text:''
   if(!handoffText)throw Error('No project handoff returned.')
   if(targetSession){
    setSessionDrafts(prev=>{
     const cur=prev[targetSession]||''
     const next=cur.trim()?`${cur.trimEnd()}\n\n${handoffText}`:handoffText
     return {...prev,[targetSession]:next.slice(0,MAX_DRAFT_LEN)}
    })
    setHandoffNotice('Project handoff inserted.')
   }else{
    setHome(prev=>{
     if(prev.defaultsForProject!==undefined&&prev.defaultsForProject!==targetProj)return prev
     const cur=prev.text
     const next=cur.trim()?`${cur.trimEnd()}\n\n${handoffText}`:handoffText
     return {...prev,project:targetProj,projectTouched:true,defaultsForProject:targetProj,text:next.slice(0,MAX_DRAFT_LEN)}
    })
    setHomeHandoffNotice('Project handoff inserted.')
   }
   composerRef.current?.focus()
  }catch(err){
   if(!mountedRef.current)return
   if(targetSession)setChatError(targetSession,errMsg(err))
   else if(homeProjectRef.current===targetProj)setHome(prev=>({...prev,error:errMsg(err)}))
  }finally{
   if(mountedRef.current)setInsertingHandoff(false)
  }
 }

 async function handleHomeSend(){
  const sentKey='home'
  if(sendingKeysRef.current.has(sentKey)||!canSendHome)return
  if(homeMode==='team'&&!teamAvailability.ready)return
  if(homeMode==='single'&&(!homeManager||!homeManager.available||explicitProviderUnavailable||!homeModel))return
  const sentRaw=displayedHomeText
  const text=sentRaw.trim()
  const targetProj=effectiveHomeProject
  const sentImageKey=homePendingImageKey(targetProj)
  const sentImages=[...(pendingByKeyRef.current[sentImageKey]||[])]
  if(!text&&sentImages.length===0)return
  setChatSending(sentKey,true)
  setOpenPop('')
  setChatAttachError(sentImageKey,'')
  setHome(prev=>({...prev,error:''}))
  let createdSessionId=''
  try{
   const isExplicitTeam=homeMode==='team'&&isExplicitTeamDraft(
    effectiveTeam,
    teamAvailability.pmMeta.provider,
    teamAvailability.pmMeta.model,
    effectiveTeamPmEffort,
    resolvedHome.ceoCustomModel,
    resolvedHome.pmCustomModel,
   )
   const basePayload=homeMode==='team'
    ?{
     action:'sessionCreate',
     project:targetProj,
     provider:teamAvailability.pmMeta.provider,
     model:teamAvailability.pmMeta.model,
     effort:effectiveTeamPmEffort,
     access:effectiveHomeAccess,
     ...(resolvedHome.pmCustomModel?{customModel:true}:{}),
     ...(isExplicitTeam&&resolvedHome.ceoCustomModel?{ceoCustomModel:true}:{}),
     ...(home.worker&&homeWorkerValidation?.ok?{worker:homeWorkerValidation.worker}:{}),
     team:isExplicitTeam
      ?{
       ceo:effectiveTeam.ceo,
       ceoEffort:effectiveTeam.ceoEffort,
       ceoModel:teamAvailability.ceoMeta.model,
      }
      :{
       ceo:effectiveTeam.ceo,
       ceoEffort:effectiveTeam.ceoEffort,
      },
     text,
    }
    :{
     action:'sessionCreate',
     project:targetProj,
     provider:homeManager!.provider,
     model:homeModel!.id,
     effort:effectiveHomeEffort,
     access:effectiveHomeAccess,
     ...(isHomeCustomModel?{customModel:true}:{}),
     ...(home.worker&&homeWorkerValidation?.ok?{worker:homeWorkerValidation.worker}:{}),
     text,
    }
   let res:any
   if(sentImages.length>0){
    const created=await send({
     ...basePayload,
     title:text?undefined:formatAttachmentFallbackTitle(sentImages.length,sentImages[0]?.name),
     deferTurn:true,
    })
    createdSessionId=String(created?.id||'')
    if(!createdSessionId)throw Error('Could not create session.')
    const uploaded:Attachment[]=[]
    for(const img of sentImages){
     uploaded.push(await uploadImage(createdSessionId,img.file))
    }
    await send({
     action:'sessionSend',
     id:createdSessionId,
     text,
     attachments:uploaded,
     model:basePayload.model,
     effort:basePayload.effort,
     ...(basePayload.customModel?{customModel:true}:{}),
    })
    res={id:createdSessionId}
    createdSessionId=''
   }else{
    res=await send(basePayload)
   }
   if(!mountedRef.current)return
   if(sentImages.length>0)clearSentImages(sentImageKey,new Set(sentImages.map(x=>x.key)))
   if(homeMode==='team'){
    if(resolvedHome.pmCustomModel)persistCustomModelId(teamAvailability.pmMeta.provider,teamAvailability.pmMeta.model)
    if(isExplicitTeam&&resolvedHome.ceoCustomModel)persistCustomModelId(teamAvailability.ceoMeta.provider,teamAvailability.ceoMeta.model)
   }else if(isHomeCustomModel&&homeModel){
    persistCustomModelId(homeManager!.provider,homeModel.id)
   }
   if(home.worker&&homeWorkerValidation?.ok&&homeWorkerValidation.isCustom){
    persistCustomModelId(homeWorkerValidation.worker.provider,homeWorkerValidation.worker.model)
   }
   if(homeTextRef.current===sentRaw)setHomeHandoffNotice('')
   setHome(prev=>{
    const drafts=prev.draftsByProject?{...prev.draftsByProject}:undefined
    if(drafts&&targetProj&&(!drafts[targetProj]||drafts[targetProj].text===sentRaw)){
     delete drafts[targetProj]
    }
    const prevOwner=prev.defaultsForProject!==undefined?prev.defaultsForProject:prev.project
    const sameProject=prevOwner===targetProj
    if(!sameProject){
     return drafts?{...prev,draftsByProject:drafts}:prev
    }
    const remaining=reconcileDraftAfterSend(prev.text,sentRaw)
    const resetAuto=remaining===''&&prev.access==='auto'
    return {
     ...prev,
     text:remaining,
     error:'',
     // Reset explicit Full auto after starting so a future chat never inherits it unexpectedly.
     access:resetAuto?'':prev.access,
     userTouchedAccess:resetAuto?false:prev.userTouchedAccess,
     ...(drafts?{draftsByProject:drafts}:{}),
    }
   })
   if(res?.id&&selectedRef.current===''){
    pickSession(String(res.id))
    nearBottomRef.current=true
   }
  }catch(err){
   let cleanupFailed=false
   if(createdSessionId){
    try{await send({action:'sessionDelete',id:createdSessionId})}catch{cleanupFailed=true}
   }
   if(mountedRef.current){
    const msg=cleanupFailed?`${errMsg(err)} (An empty draft chat could not be removed automatically.)`:errMsg(err)
    setHome(prev=>({...prev,error:msg}))
   }
  }finally{
   setChatSending(sentKey,false)
  }
 }

 async function handleSessionSend(){
  const targetSession=selected
  const sentKey=chatDraftKey(targetSession)
  const sentRaw=sessionDraft
  const text=sentRaw.trim()
  const sentImages=[...(pendingByKeyRef.current[sentKey]||[])]
  if(sendingKeysRef.current.has(sentKey)||!targetSession||(!text&&sentImages.length===0)||emptyDispatch||sendingByKey[sentKey]||sessionOverrideError)return
  const validatedChoice=sessionTeam
   ?{model:headerData!.model,effort:headerData!.effort,customModel:false}
   :resolveSessionSendModel(
    composerModels,
    modelOverrideByKey[targetSession]?.model||'',
    modelOverrideByKey[targetSession]?.effort??'',
    headerData?.model||'',
    headerData?.effort??'',
    modelOverrideByKey[targetSession]?.customModel,
   )
  setChatSending(sentKey,true)
  setOpenPop('')
  setChatAttachError(sentKey,'')
  setChatError(sentKey,'')
  nearBottomRef.current=true
  try{
   const uploaded:Attachment[]=[]
   for(const img of sentImages){
    uploaded.push(await uploadImage(targetSession,img.file))
   }
   const res=await send({
    action:'sessionSend',
    id:targetSession,
    text,
    ...(uploaded.length>0?{attachments:uploaded}:{}),
    model:validatedChoice.model,
    effort:validatedChoice.effort,
    ...(validatedChoice.customModel?{customModel:true}:{}),
   })
   if(!mountedRef.current)return
   if(sentImages.length>0)clearSentImages(sentKey,new Set(sentImages.map(x=>x.key)))
   if(!sessionTeam&&validatedChoice.customModel&&headerData){
    persistCustomModelId(headerData.provider,validatedChoice.model)
   }
   setSessionDrafts(prev=>reconcileSessionDraftsAfterSend(prev,targetSession,sentRaw))
   if(selectedRef.current===targetSession&&sessionDraftRef.current===sentRaw)setHandoffNotice('')
   if(mountedRef.current&&selectedRef.current===targetSession){
    announceDelivery(res?.delivery)
    if(res?.session&&res.session.id===targetSession){
     loadSeqRef.current++
     setFull(res.session as SessionWithProposal)
     setLoadError('')
    }else{
     await reloadSession(targetSession)
    }
   }
  }catch(err){
   if(mountedRef.current)setChatError(sentKey,errMsg(err))
  }finally{
   setChatSending(sentKey,false)
  }
 }

 const handleRemoveQueued=useCallback(async(messageId:string)=>{
  const targetSession=selectedRef.current
  if(!targetSession||removingQueueRef.current.has(targetSession))return
  const prevQueue=orderQueuedMessages(activeQueueRef.current)
  const idx=prevQueue.findIndex(item=>item.id===messageId)
  const nextFocusId=idx>=0?(prevQueue[idx+1]?.id??prevQueue[idx-1]?.id):undefined
  removingQueueRef.current.add(targetSession)
  setRemovingQueueByKey(prev=>({...prev,[targetSession]:messageId}))
  setChatError(targetSession,'')
  try{
   const res=await sendRef.current({action:'sessionQueueRemove',id:targetSession,messageId})
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   if(res?.session&&res.session.id===targetSession){
    loadSeqRef.current++
    setFull(res.session as SessionWithProposal)
    setLoadError('')
   }else{
    await reloadSession(targetSession)
   }
   if(mountedRef.current&&selectedRef.current===targetSession){
    requestAnimationFrame(()=>{
     if(!mountedRef.current||selectedRef.current!==targetSession)return
     const btn=nextFocusId?queuedRemoveRefs.current.get(nextFocusId):undefined
     if(btn&&!btn.disabled)btn.focus()
     else composerRef.current?.focus()
    })
   }
  }catch(err){
   if(mountedRef.current)setChatError(targetSession,errMsg(err))
  }finally{
   removingQueueRef.current.delete(targetSession)
   if(mountedRef.current)setRemovingQueueByKey(prev=>{
    if(prev[targetSession]!==messageId)return prev
    const next={...prev}
    delete next[targetSession]
    return next
   })
  }
 },[reloadSession,setChatError])

 async function handleFlushQueued(){
  const targetSession=selected
  if(!targetSession||flushingByKey[targetSession]||status==='running')return
  setFlushingByKey(prev=>({...prev,[targetSession]:true}))
  setChatError(targetSession,'')
  nearBottomRef.current=true
  try{
   const res=await send({action:'sessionQueueFlush',id:targetSession})
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   if(res?.session&&res.session.id===targetSession){
    loadSeqRef.current++
    setFull(res.session as SessionWithProposal)
    setLoadError('')
   }else{
    await reloadSession(targetSession)
   }
  }catch(err){
   if(mountedRef.current)setChatError(targetSession,errMsg(err))
  }finally{
   if(mountedRef.current)setFlushingByKey(prev=>{
    if(!prev[targetSession])return prev
    const next={...prev}
    delete next[targetSession]
    return next
   })
  }
 }

 async function handleStop(){
  const targetSession=selected
  if(!targetSession||stoppingByKey[targetSession])return
  setStoppingByKey(prev=>({...prev,[targetSession]:true}))
  setChatError(targetSession,'')
  try{
   await send({action:'sessionStop',id:targetSession})
   await reloadSession(targetSession)
  }catch(err){
   if(mountedRef.current)setChatError(targetSession,errMsg(err))
  }finally{
   if(mountedRef.current)setStoppingByKey(prev=>{
    if(!prev[targetSession])return prev
    const next={...prev}
    delete next[targetSession]
    return next
   })
  }
 }

 async function approveProposal(){
  if(approvingRef.current||!selected||!headerData||!activeProposal||approving||status!=='idle')return
  const targetSession=selected
  const {proposal:prop,messageId}=activeProposal
  const propProvider:ProviderId=prop.provider??'agy'
  const propModel=prop.modelId??'gemini-helium'
  const propKind=resolveWorkerModelKind(propProvider,propModel)
  const propEngineEligible=isHeliumEngineRun({model:propKind,provider:propProvider,modelId:propModel})
  const propLegacyOpus=isLegacyOpusLauncher(propProvider,propModel,prop.effort)
  const propNeedsAuth=workerRequiresAuthorization({provider:propProvider,model:propModel})
  const propMgr=effectiveManagers.find(m=>m.provider===propProvider)
  const propAvailable=propEngineEligible?s.helium:(propLegacyOpus?s.claude:Boolean(propMgr?.available))
  if(!propAvailable)return
  if(propNeedsAuth&&!authClaudeProposal)return
  const wantVerify=propEngineEligible&&prop.mode==='edit'&&verifyEdit
  const propLabel=propEngineEligible?'Helium':shortWorkerModelLabel(effectiveManagers,{provider:propProvider,model:propModel})
  approvingRef.current=true
  setApproving(true);setDispatchError('');setDispatchNotice('')
  try{
   const res=await send({
    action:'dispatchApprove',
    id:targetSession,
    project:headerData.project,
    messageId,
    verify:wantVerify,
    ...(propNeedsAuth?{authorized:authClaudeProposal}:{}),
   })
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   await reloadSession(targetSession)
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   setVerifyEdit(false)
   setAuthClaudeProposal(false)
   nearBottomRef.current=true
   setDispatchNotice(res?.id?`Queued ${propLabel} run "${prop.name}" (ID: ${String(res.id)}).`:`Queued ${propLabel} run "${prop.name}".`)
  }catch(err){
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   setDispatchError(errMsg(err))
   try{
    await reloadSession(targetSession)
   }catch{}
  }finally{
   approvingRef.current=false
   if(mountedRef.current)setApproving(false)
  }
 }

 async function saveTitle(){
  if(!selected||savingTitle)return
  const targetSession=selected
  const raw=titleDraft.trim()
  if(!raw||raw===headerData?.title){setEditingTitle(false);return}
  const {value,error}=validateTitle(titleDraft)
  if(error){setChatError(targetSession,error);return}
  setSavingTitle(true);setChatError(targetSession,'')
  try{
   await send({action:'sessionUpdate',id:targetSession,title:value})
   setFull(prev=>prev&&prev.id===targetSession?{...prev,title:value}:prev)
   setEditingTitle(false)
  }catch(err){
   setChatError(targetSession,errMsg(err))
  }finally{
   setSavingTitle(false)
  }
 }

 async function handleHeadPin(){
  if(!selected||!headerData||pinningHead)return
  const targetSession=selected
  setHeadMenuOpen(false)
  setPinningHead(true)
  setChatError(targetSession,'')
  const pinned=Boolean(info?.pinned)
  try{
   await send({action:'sessionUpdate',id:targetSession,pinned:!pinned})
  }catch(err){
   setChatError(targetSession,errMsg(err))
  }finally{
   setPinningHead(false)
  }
 }

 async function handleHeadDeleteConfirm(){
  if(!selected||!headerData||status==='running'||deletingHead)return
  const targetSession=selected
  setDeletingHead(true)
  setChatError(targetSession,'')
  try{
   await send({action:'sessionDelete',id:targetSession})
   setConfirmHeadDelete(false)
   const {next,revoked}=pruneStalePendingImages(
    pendingByKeyRef.current,
    new Set(s.sessions.map(x=>x.id).filter(id=>id!==targetSession)),
    targetSession===selectedRef.current?homePendingImageKey(homeProjectRef.current):pendingImageKey(selectedRef.current,homeProjectRef.current),
   )
   if(revoked.length||next!==pendingByKeyRef.current){
    pendingByKeyRef.current=next
    setPendingByKey(next)
    for(const url of revoked)URL.revokeObjectURL(url)
   }
   setChatError(targetSession,'')
   setChatAttachError(targetSession,'')
   setTeamWorkerErrorByKey(prev=>reconcilePerChatErrors(prev,targetSession,''))
   setSessionWorkerDraftByKey(prev=>{
    if(!(targetSession in prev))return prev
    const next={...prev}
    delete next[targetSession]
    return next
   })
   setSessionDrafts(prev=>{
    if(!(targetSession in prev))return prev
    const next={...prev}
    delete next[targetSession]
    return next
   })
   if(selectedRef.current===targetSession){
    pickSession('')
    setFull(null)
   }
  }catch(err){
   setChatError(targetSession,errMsg(err))
  }finally{
   setDeletingHead(false)
  }
 }

 function togglePop(kind:PopoverKind){
  setOpenPop(prev=>prev===kind?'':kind)
 }

 function renderComposer(mode:'home'|'session'){
  const isHome=mode==='home'
  const isTeamHome=isHome&&homeMode==='team'
  const isTeamSession=!isHome&&Boolean(sessionTeam)
  const isTeamActive=isTeamHome||isTeamSession
  const currentModelObj=isHome?homeModel:activeComposerModel
  const currentEffort=isHome?effectiveHomeEffort:effectiveSessionEffort
  const modelButtonText=isTeamHome
   ?teamButtonSummary(effectiveTeam,homeTeamPmOverride,effectiveManagers)
   :isTeamSession
    ?teamButtonSummary(sessionTeam!,{provider:headerData!.provider,model:headerData!.model},effectiveManagers)
    :isHome&&explicitProviderUnavailable
     ?`${homeManager?.label||resolvedHome.singleProvider} (unavailable)`
     :currentModelObj
      ?`${currentModelObj.label}${currentModelObj.source==='custom'?' (custom)':''} · ${effortLabel(currentEffort)}`
      :isHome&&isHomeCustomModel&&resolvedHome.singleModel
       ?`${resolvedHome.singleModel} (invalid)`
       :!isHome&&isSessionCustomModel&&effectiveSessionModel
        ?`${effectiveSessionModel} (invalid)`
        :!isHome&&!isSessionCustomModel&&effectiveSessionModel
         ?`${effectiveSessionModel} (unlisted)`
         :isHome
          ?(homeManager?.label||'Model')
          :modelLabel(effectiveManagers,headerData!.provider,headerData!.model)
  const accessOptions:Access[]=isTeamHome
   ?(teamAvailability.pmManager?.access||(teamAvailability.pmMeta.provider==='agy'?['read','auto']:['read']))
   :(homeManager?.access||['read'])
  const canInsertHandoff=Boolean(isHome?effectiveHomeProject:headerData?.project)&&!insertingHandoff&&!isSending
  const canSubmit=isHome?canSendHome:canSendSession
  const explicitWorker=isHome?homeWorkerOverride:(sessionWorkerDraft??sessionWorkerOverride)
  const activeWorker=isHome?effectiveHomeWorker:effectiveSessionWorker
  const activeWorkerError=isHome?homeWorkerError:sessionWorkerError
  const explicitWorkerLabel=explicitWorker?shortWorkerModelLabel(effectiveManagers,explicitWorker):''
  const contextNote=isDispatchDraft
   ?(readOnlyDispatch
    ?'/dispatch needs Edit + workers or Full auto access.'
    :emptyDispatch
     ?'Add a task description after /dispatch.'
     :`Proposal mode: returns one ${explicitWorkerLabel||'Helium'} job for your review before launching.`)
   :isHome?homeHandoffNotice:handoffNotice
  const isContextWarn=isDispatchDraft&&(readOnlyDispatch||emptyDispatch)
  const isContextOk=!isDispatchDraft&&Boolean(contextNote)
  const activeError=isHome?(home.error||homeSelectionError||homeWorkerError):(actionError||sessionOverrideError||sessionWorkerError)
  const activeWorkerMgr=effectiveManagers.find(m=>m.provider===activeWorker.provider)
  const activeWorkerKind=resolveWorkerModelKind(activeWorker.provider,activeWorker.model)
  const activeWorkerEngine=isHeliumEngineRun({model:activeWorkerKind,provider:activeWorker.provider,modelId:activeWorker.model})
  const activeWorkerLegacyOpus=isLegacyOpusLauncher(activeWorker.provider,activeWorker.model,activeWorker.effort)
  const activeWorkerAvailable=activeWorkerEngine?s.helium:(activeWorkerLegacyOpus?s.claude:Boolean(activeWorkerMgr?.available))
  const teamButtonLabel=formatWorkerPillText(explicitWorker,effectiveManagers)
  const teamWorkerSummary=formatWorkerSummary(activeWorker,effectiveManagers)
  const teamButtonAria=explicitWorker
   ?`Team worker: ${teamWorkerSummary}`
   :'Team worker: none (selected model works directly)'
  const teamButtonTitle=explicitWorker
   ?`${teamButtonAria}. Click to change or clear the Team worker.`
   :'No Team worker selected — the selected model works directly at its chosen effort. Click to delegate to a Team worker or configure CEO + PM.'
  const sendActionLabel=getSendButtonLabel({
   isHome,
   status,
   provider:headerData?.provider,
   isTeam:Boolean(sessionTeam),
   queueLength:queuedMessages.length,
  })
  const sendButtonTitle=isTeamHome&&!teamAvailability.ready
   ?'Both required team providers and models must be available'
   :isHome&&!isTeamHome&&explicitProviderUnavailable
    ?'Selected manager is unavailable'
    :isHome&&!isTeamHome&&!hasAvailableManager
     ?'No manager available'
     :isHome&&!effectiveHomeProject
      ?'Choose a project folder first'
      :isSending
       ?'Sending…'
       :sendActionLabel
  const placeholder=isHome
   ?'Ask anything, or describe a task…'
   :status==='running'
    ?'Add a message…'
    :'Message…'
  const contextProjectName=isHome
   ?selectedHomeProject?.name
   :(s.projects.find(p=>p.id===headerData?.project)?.name
    ||(home.extraProject&&home.extraProject.id===headerData?.project?home.extraProject.name:undefined))
  const contextInput:ContextUsageInput={
   mode:isHome?'home':'session',
   usage:isHome?undefined:(activeSession?.usage||headerData?.usage),
   usageByModel:isHome?undefined:(activeSession?.usageByModel||headerData?.usageByModel),
   sessionId:isHome?undefined:headerData?.id,
   runs:isHome?undefined:s.runs,
   linkedRunIds:isHome?undefined:extractLinkedRunIds(activeSession?.messages),
   provider:isHome
    ?(isTeamHome?teamAvailability.pmMeta.provider:(resolvedHome.singleProvider||homeManager?.provider))
    :headerData?.provider,
   modelLabel:modelButtonText,
   access:activeAccess,
   isTeam:isTeamActive,
   messageCount:isHome?undefined:(activeSession?.messages.length??info?.count),
   queuedCount:isHome?undefined:queuedMessages.length,
   draftText:composerValue,
   pendingImageCount:pendingImages.length,
   projectName:contextProjectName,
  }
  const contextSummary=computeContextUsage(contextInput)
  const handleToolbarGapClick=(e:ReactMouseEvent<HTMLDivElement>)=>{
   const target=e.target
   if(!(target instanceof Element))return
   if(target.closest('button,a,input,select,textarea,label,[role="dialog"],[role="menu"],.composer-popover,.composer-ctrl-wrap'))return
   togglePop('context')
  }

  return <>
   {activeError&&<div className="composer-guidance composer-guidance-err" role="alert">
    <span>{activeError}</span>
    <button
     type="button"
     className="composer-guidance-dismiss"
     aria-label="Dismiss error"
     onClick={()=>isHome?setHome(prev=>({...prev,error:''})):setChatError(draftKey,'')}
    >
     <X size={13}/>
    </button>
   </div>}

   {attachError&&<div className="composer-guidance composer-guidance-err" role="alert" aria-live="assertive">
    <span>{attachError}</span>
    <button
     type="button"
     className="composer-guidance-dismiss"
     aria-label="Dismiss attachment error"
     onClick={()=>setChatAttachError(imageKey,'')}
    >
     <X size={13}/>
    </button>
   </div>}

   {contextNote&&<div className={'composer-guidance'+(isContextWarn?' composer-guidance-warn':isContextOk?' composer-guidance-ok':'')} role="status" aria-live="polite">
    <span>{contextNote}</span>
    {isContextOk&&<button
     type="button"
     className="composer-guidance-dismiss"
     aria-label="Dismiss notice"
     onClick={()=>isHome?setHomeHandoffNotice(''):setHandoffNotice('')}
    >
     <X size={13}/>
    </button>}
   </div>}

   {isTeamHome&&!teamAvailability.ready&&<div className="composer-guidance composer-guidance-warn" role="alert" data-testid="team-missing-alert">
    <div className="team-missing-copy">
     {teamAvailability.issues.map((issue,i)=><span key={i}>{issue}</span>)}
     <small>Team mode requires both selected CEO and PM models to be available and will not switch automatically.</small>
    </div>
    {hasAvailableManager?<button
     type="button"
     className="composer-guidance-action"
     onClick={()=>handleHomeModeChange('single',true)}
    >
     Switch to Single manager
    </button>:onOpenSettings&&<button type="button" className="composer-guidance-action" onClick={onOpenSettings}>Open Settings</button>}
   </div>}

   {isHome&&!isTeamHome&&explicitProviderUnavailable&&<div className="composer-guidance composer-guidance-warn" role="alert">
    <span>
     {homeManager
      ?`${homeManager.label} is currently unavailable.${homeManager.note?` ${homeManager.note}`:''}`
      :`Selected provider (${resolvedHome.singleProvider}) is currently unavailable.`}
     {hasAvailableManager?' Choose an available manager to continue.':''}
    </span>
    {hasAvailableManager?<div className="composer-guidance-actions" style={{display:'flex',gap:6,flexWrap:'wrap'}}>
     {availableManagers.map(m=><button
      key={m.provider}
      type="button"
      className="composer-guidance-action"
      onClick={()=>handleHomeProviderChange(m.provider)}
     >
      Use {m.label}
     </button>)}
    </div>:onOpenSettings&&<button type="button" className="composer-guidance-action" onClick={onOpenSettings}>Open Settings</button>}
   </div>}

   {isHome&&!isTeamHome&&!explicitProviderUnavailable&&!hasAvailableManager&&<div className="composer-guidance composer-guidance-warn" role="status">
    <span>No manager is currently available.{homeManager?.note?` ${homeManager.note}`:' Check Connections in Settings.'}</span>
    {onOpenSettings&&<button type="button" className="composer-guidance-action" onClick={onOpenSettings}>Open Settings</button>}
   </div>}

   {isHome&&(isTeamHome||(!explicitProviderUnavailable&&hasAvailableManager))&&!effectiveHomeProject&&openPop!=='project'&&<div className="composer-guidance" role="status">
    {(s.projects.length>0||Boolean(home.extraProject))?<>
     <span>Pick a project to start.</span>
     <button
      type="button"
      className="composer-guidance-action"
      onClick={()=>{setOpenPop('project');projectBtnRef.current?.focus()}}
     >
      Choose project
     </button>
    </>:<>
     <span>Choose a project folder to start.</span>
     <button
      type="button"
      className="composer-guidance-action"
      onClick={()=>{setOpenPop('');setChoosingFolder(true)}}
     >
      Browse folder…
     </button>
    </>}
   </div>}

   <div
    className={'composer'+(isHome?' composer-home':'')+(dragOver?' is-drag-over':'')}
    onPaste={handleComposerPaste}
    onDragEnter={handleComposerDragEnter}
    onDragOver={handleComposerDragOver}
    onDragLeave={handleComposerDragLeave}
    onDrop={handleComposerDrop}
   >
    <div
     className={'composer-drop-hint'+(dragOver?' is-active':'')}
     role="status"
     aria-live="polite"
    >
     {dragOver?'Drop images to attach (PNG, JPEG, GIF, WebP)':''}
    </div>

    <input
     ref={fileInputRef}
     type="file"
     multiple
     accept={IMAGE_ACCEPT}
     className="composer-file-input"
     aria-hidden="true"
     tabIndex={-1}
     onChange={e=>{
      const files=Array.from(e.currentTarget.files||[])
      e.currentTarget.value=''
      if(files.length>0)addPendingImages(files)
     }}
    />

    {pendingImages.length>0&&<div className="composer-attachments" role="list" aria-label="Attached images">
     {pendingImages.map(img=><div className="composer-thumb" role="listitem" key={img.key}>
      <img src={img.previewUrl} alt={img.name}/>
      <button
       type="button"
       ref={el=>{
        if(el)pendingRemoveRefs.current.set(img.key,el)
        else pendingRemoveRefs.current.delete(img.key)
       }}
       className="composer-thumb-remove"
       aria-label={`Remove ${img.name}`}
       title={`Remove ${img.name}`}
       disabled={isSending}
       onClick={()=>removePendingImage(img.key,imageKey,true)}
      >
       <X size={12}/>
      </button>
     </div>)}
    </div>}

    <textarea
     ref={composerRef}
     className="composer-input"
     rows={isHome?2:1}
     maxLength={MAX_DRAFT_LEN}
     value={composerValue}
     placeholder={placeholder}
     aria-label={isHome?'Message':'Reply to manager'}
     onChange={e=>updateDraft(e.target.value)}
     onCompositionStart={()=>{composingRef.current=true}}
     onCompositionEnd={()=>{composingRef.current=false}}
     onKeyDown={e=>{
      if(e.key==='Enter'&&!e.shiftKey){
       if(isImeEnter(e,composingRef.current))return
       e.preventDefault()
       if(isHome){
        if(canSendHome)void handleHomeSend()
       }else if(canSendSession){
        void handleSessionSend()
       }
      }
     }}
    />

    {isTeamHome&&<TeamSetupStrip
     plan={effectiveTeam}
     pmEffort={effectiveTeamPmEffort}
     access={effectiveHomeAccess}
     availability={teamAvailability}
     onSwap={handleHomeTeamSwap}
     onBackToSingle={()=>handleHomeModeChange('single')}
     onConfigure={()=>{setOpenPop('model');modelBtnRef.current?.focus()}}
    />}

    <div className="composer-bar" ref={controlsRef} onClick={handleToolbarGapClick} data-context-gap="true">
     <div className="composer-controls">
      {/* + Menu (handoff & /dispatch shortcut) */}
      <div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={plusBtnRef}
        className="composer-plus-btn"
        aria-label="Add context or action"
        aria-haspopup="menu"
        aria-expanded={openPop==='plus'}
        title="Insert handoff or propose a worker task"
        onClick={()=>togglePop('plus')}
       >
        {insertingHandoff?<Loader2 size={15} className="spin"/>:<Plus size={16}/>}
       </button>
       {openPop==='plus'&&<div ref={popRef} style={popStyle} className="composer-popover" role="menu" aria-label="Composer actions" onKeyDown={focusMenuByKey}>
        <button
         type="button"
         role="menuitem"
         className="composer-pop-item"
         disabled={!canInsertHandoff}
         onClick={()=>void insertHandoff()}
        >
         <Plus size={15}/>
         <span className="composer-pop-copy">
          <b>Insert handoff</b>
          <small>{(isHome?effectiveHomeProject:headerData?.project)?'Add tasks & recent runs summary':'Select a project folder first'}</small>
         </span>
        </button>
        <button
         type="button"
         role="menuitem"
         className="composer-pop-item"
         disabled={readOnlyDispatch}
         onClick={insertDispatchShortcut}
        >
         <Terminal size={15}/>
         <span className="composer-pop-copy">
          <b>{explicitWorkerLabel?`Propose ${explicitWorkerLabel} task`:'Propose worker task'}</b>
          <small>{readOnlyDispatch?'Requires Edit + workers or Full auto':'Draft /dispatch for approval before launch'}</small>
         </span>
        </button>
       </div>}
      </div>

      {/* Attach images button */}
      <button
       type="button"
       className="composer-attach-btn"
       aria-label="Attach images"
       title="Attach images (PNG, JPEG, GIF, WebP · max 20 MB each)"
       disabled={isSending}
       onClick={()=>fileInputRef.current?.click()}
      >
       <Paperclip size={15}/>
      </button>

      {/* Home-only single project selector incl. Browse folder */}
      {isHome&&<div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={projectBtnRef}
        className={'composer-pill'+(selectedHomeProject?' composer-pill-set':' composer-pill-missing')}
        aria-label={`Project folder: ${selectedHomeProject?selectedHomeProject.name:'none selected'}`}
        aria-haspopup="menu"
        aria-expanded={openPop==='project'}
        title={selectedHomeProject?.path||'Choose a project folder'}
        onClick={()=>togglePop('project')}
       >
        <Folder size={14}/>
        <span>{selectedHomeProject?selectedHomeProject.name:'Choose project'}</span>
        <ChevronDown className="composer-pill-chev"/>
       </button>
       {openPop==='project'&&<div ref={popRef} style={popStyle} className="composer-popover" role="menu" aria-label="Select project folder" onKeyDown={focusMenuByKey}>
        <div className="composer-pop-head">Project folder</div>
        <div className="composer-pop-list">
         {s.projects.map(p=>{
          const active=p.id===effectiveHomeProject
          return <button
           key={p.id}
           type="button"
           role="menuitem"
           className={'composer-pop-item'+(active?' is-selected':'')}
           onClick={()=>handleHomeSelectProject(p.id)}
          >
           <Folder size={14}/>
           <span className="composer-pop-copy">
            <b>{p.name}</b>
            <small>{p.path}</small>
           </span>
           {active&&<Check size={14} className="composer-pop-check"/>}
          </button>
         })}
         {home.extraProject&&!s.projects.some(p=>p.id===home.extraProject?.id)&&<button
          type="button"
          role="menuitem"
          className={'composer-pop-item'+(home.extraProject.id===effectiveHomeProject?' is-selected':'')}
          onClick={()=>handleHomeSelectProject(home.extraProject!.id)}
         >
          <Folder size={14}/>
          <span className="composer-pop-copy">
           <b>{home.extraProject.name}</b>
           <small>{home.extraProject.path}</small>
          </span>
          {home.extraProject.id===effectiveHomeProject&&<Check size={14} className="composer-pop-check"/>}
         </button>}
        </div>
        {(s.projects.length>0||home.extraProject)&&<div className="composer-pop-sep"/>}
        <button
         type="button"
         role="menuitem"
         className="composer-pop-item"
         onClick={()=>{
          setOpenPop('')
          setChoosingFolder(true)
         }}
        >
         <FolderOpen size={14}/>
         <span className="composer-pop-copy">
          <b>Browse folder…</b>
          <small>Choose or add a folder on this device</small>
         </span>
        </button>
       </div>}
      </div>}

      {/* Compact model control (reveals single or team plan controls) */}
      <div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={modelBtnRef}
        className={'composer-pill composer-pill-set'+(isTeamActive?' composer-pill-team':'')}
        aria-label={isTeamActive?`Team plan: ${modelButtonText}`:`Model: ${modelButtonText}`}
        aria-haspopup="dialog"
        aria-expanded={openPop==='model'}
        onClick={()=>togglePop('model')}
       >
        {isTeamActive?<Network size={14}/>:<SlidersHorizontal size={14}/>}
        <span>{modelButtonText}</span>
        <ChevronDown className="composer-pill-chev"/>
       </button>
       {openPop==='model'&&<div ref={popRef} style={popStyle} className="composer-popover" role="dialog" aria-label={isTeamActive?'Team plan settings':'Model settings'}>
        {isTeamSession?<TeamLockedPopover
         plan={sessionTeam!}
         pmEffort={sessionTeamPmEffort}
         access={headerData!.access}
         pmProvider={headerData!.provider}
         pmModel={headerData!.model}
         managers={effectiveManagers}
        />:<div className="composer-pop-form">
         {isHome&&<TeamModeSwitch mode={homeMode} onChange={next=>handleHomeModeChange(next)}/>}
         {isTeamHome?<TeamPopoverForm
          plan={effectiveTeam}
          pmEffort={effectiveTeamPmEffort}
          access={effectiveHomeAccess}
          ceoEffortId={teamCeoEffortId}
          pmEffortId={teamPmEffortId}
          availability={teamAvailability}
          onSwap={handleHomeTeamSwap}
          onChangeCeoEffort={next=>handleHomeTeamEffort('ceo',next)}
          onChangePmEffort={next=>handleHomeTeamEffort('pm',next)}
          managers={effectiveManagers}
          effortMemory={effortMemory}
          ceoCustomModel={resolvedHome.ceoCustomModel}
          pmCustomModel={resolvedHome.pmCustomModel}
          onChangeCeoRole={(next,patch)=>handleHomeTeamRoleChange('ceo',next,patch)}
          onChangePmRole={(next,patch)=>handleHomeTeamRoleChange('pm',next,patch)}
         />:isHome?<ModelPicker
          managers={effectiveManagers}
          value={{
           provider:resolvedHome.singleProvider||homeManager?.provider||'codex',
           model:homeModel?.id||resolvedHome.singleModel,
           effort:effectiveHomeEffort,
           customModel:isHomeCustomModel,
          }}
          effortMemory={effortMemory}
          onChange={handleHomeSinglePickerChange}
          compact
          idPrefix={teamCeoEffortId}
          testIdPrefix="home-single"
         />:<ModelPicker
          managers={effectiveManagers}
          value={{
           provider:headerData!.provider,
           model:effectiveSessionModel,
           effort:effectiveSessionEffort,
           customModel:isSessionCustomModel,
          }}
          effortMemory={effortMemory}
          lockProvider
          providerReadOnlyLabel={sessionManager?.label||headerData!.provider}
          compact
          idPrefix={teamPmEffortId}
          testIdPrefix="session-single"
          onChange={(next,patch)=>{
           persistEffortMemory(patch)
           setModelOverrideByKey(prev=>{
            const updated={
             ...prev,
             [selected]:{
              model:next.model,
              effort:next.effort,
              ...(next.customModel?{customModel:true}:{}),
             },
            }
            saveSessionModelOverrides(updated)
            return updated
           })
          }}
         />}
        </div>}
       </div>}
      </div>

      {/* Team worker control (independent of Astra manager; also hosts CEO + PM toggle on New chat) */}
      <div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={teamBtnRef}
        data-testid="team-mode-toggle"
        className={'composer-pill composer-team-toggle'+(explicitWorker?' composer-pill-team':'')}
        aria-haspopup="dialog"
        aria-expanded={openPop==='team'}
        aria-label={teamButtonAria}
        title={teamButtonTitle}
        onClick={()=>togglePop('team')}
       >
        <Network size={14} aria-hidden="true"/>
        <span>{teamButtonLabel}</span>
        <ChevronDown className="composer-pill-chev"/>
       </button>
       {openPop==='team'&&<div ref={popRef} style={popStyle} className="composer-popover" role="dialog" aria-label="Team worker settings">
        <TeamWorkerPopover
         value={explicitWorker}
         effectiveWorker={activeWorker}
         managers={effectiveManagers}
         effortMemory={workerEffortMemory}
         saving={!isHome&&teamWorkerSaving}
         idPrefix={teamWorkerId}
         error={activeWorkerError}
         providerAvailable={activeWorkerAvailable}
         unavailableMessage={activeWorkerMgr?.note}
         showCeoPmSection={isHome}
         isTeamMode={isTeamHome}
         onChange={(next,patch)=>{
          if(isHome)handleHomeWorkerChange(next,patch)
          else void handleSessionWorkerChange(next,patch)
         }}
         onReset={()=>{
          if(isHome)handleHomeWorkerReset()
          else void handleSessionWorkerReset()
         }}
         onToggleTeamMode={()=>{
          handleHomeModeChange(isTeamHome?'single':'team')
          setOpenPop('')
         }}
        />
       </div>}
      </div>

      {/* Home-only visible access control (controls PM in Team mode; never defaults to Full auto) */}
      {isHome&&<div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={accessBtnRef}
        className={'composer-pill'+(effectiveHomeAccess==='auto'?' composer-pill-warn':'')}
        aria-label={`${isTeamHome?'PM access':'Access'}: ${accessLabel[effectiveHomeAccess]}`}
        aria-haspopup="menu"
        aria-expanded={openPop==='access'}
        title={isTeamHome?`PM: ${accessHelp[effectiveHomeAccess]} CEO is always read-only.`:accessHelp[effectiveHomeAccess]}
        onClick={()=>togglePop('access')}
       >
        {effectiveHomeAccess==='auto'?<AlertTriangle size={14}/>:effectiveHomeAccess==='read'?<Eye size={14}/>:<Shield size={14}/>}
        <span>{accessLabel[effectiveHomeAccess]}</span>
        <ChevronDown className="composer-pill-chev"/>
       </button>
       {openPop==='access'&&<div ref={popRef} style={popStyle} className="composer-popover" role="menu" aria-label={isTeamHome?'PM access level':'Access level'} onKeyDown={focusMenuByKey}>
        <div className="composer-pop-head">{isTeamHome?'PM access (CEO is read-only)':'Access'}</div>
        {accessOptions.map(a=>{
         const active=a===effectiveHomeAccess
         return <button
          key={a}
          type="button"
          role="menuitem"
          className={'composer-pop-item'+(active?' is-selected':'')}
          onClick={()=>{
           setHome(prev=>({
            ...prev,
            provider:isTeamHome?teamAvailability.pmMeta.provider:(prev.provider||homeManager?.provider||''),
            access:a,
            userTouchedAccess:true,
            defaultsForProject:effectiveHomeProject,
            error:'',
           }))
           setOpenPop('')
          }}
         >
          {a==='auto'?<AlertTriangle size={14}/>:a==='read'?<Eye size={14}/>:<Shield size={14}/>}
          <span className="composer-pop-copy">
           <b>{accessLabel[a]}</b>
           <small>{accessHelp[a]}</small>
          </span>
          {active&&<Check size={14} className="composer-pop-check"/>}
         </button>
        })}
       </div>}
      </div>}
     </div>

     <div className="composer-actions">
      {!isHome&&status==='running'&&<button
       type="button"
       className="composer-stop"
       disabled={isStopping}
       onClick={()=>void handleStop()}
       aria-label="Stop manager"
      >
       <Square size={12}/>
       <span>{isStopping?'Stopping…':'Stop'}</span>
      </button>}
      <div className="composer-ctrl-wrap composer-context-wrap">
       <ContextUsageRing
        summary={contextSummary}
        open={openPop==='context'}
        buttonRef={contextBtnRef}
        mode={isHome?'home':'session'}
        onClick={()=>togglePop('context')}
       />
       {openPop==='context'&&<div
        ref={popRef}
        style={popStyle}
        className="composer-popover composer-popover-context"
        role="dialog"
        aria-label="Context usage"
       >
        <ContextUsagePopover input={contextInput} summary={contextSummary}/>
       </div>}
      </div>
      <button
       type="button"
       className="composer-send"
       disabled={!canSubmit}
       aria-label={sendActionLabel}
       title={sendButtonTitle}
       onClick={()=>isHome?void handleHomeSend():void handleSessionSend()}
      >
       {isSending?<Loader2 size={16} className="spin"/>:<ArrowUp size={17}/>}
      </button>
     </div>
    </div>
   </div>
  </>
 }

 const paused=isPausedConfig(s.config)
 const liveWorkersCount=s.runs.filter(isRunActive).length
 const otherLiveManagers=s.sessions.filter(x=>x.status==='running'&&x.id!==selected).length
 const otherLiveCount=liveWorkersCount+otherLiveManagers
 const sessionProjectObj=headerData
  ?(s.projects.find(p=>p.id===headerData.project)
   ||(home.extraProject&&home.extraProject.id===headerData.project?home.extraProject:undefined))
  :undefined
 const sessionErr=activeSession?.error||info?.error
 const lastIsSameErr=useMemo(
  ()=>Boolean(sessionErr&&messages.some(m=>m.role==='error'&&m.text===sessionErr)),
  [sessionErr,messages],
 )
 const tokenTotal=(activeSession?.usage||headerData?.usage)?.total||0

 return <div className="chat-canvas">
  {!selected?<div className="chat-home">
   <div className="chat-home-inner">
    <h1 className="chat-home-title">What would you like to work on?</h1>
    {renderComposer('home')}
   </div>
  </div>:!headerData?<div className="chat-empty">
   {loadError?<p className="chat-msg-error" role="alert">{loadError}</p>:<><Loader2 size={20} className="spin"/><span>Loading conversation…</span></>}
  </div>:<>
   <header className="chat-head">
    <div className="chat-head-left">
     {editingTitle?<form className="chat-title-form" onSubmit={e=>{e.preventDefault();void saveTitle()}}>
      <input
       autoFocus
       className="chat-title-input"
       maxLength={120}
       value={titleDraft}
       disabled={savingTitle}
       onChange={e=>setTitleDraft(e.target.value)}
       onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setEditingTitle(false)}}}
       aria-label="Chat title"
      />
      <button type="submit" className="icon" aria-label="Save title" disabled={savingTitle}><Check size={15}/></button>
      <button type="button" className="icon" aria-label="Cancel rename" onClick={()=>setEditingTitle(false)}><X size={15}/></button>
     </form>:<div className="chat-title-wrap">
      <span className="chat-title" title={headerData.title||'Untitled chat'}>{headerData.title||'Untitled chat'}</span>
      <button
       type="button"
       className="chat-title-edit-btn"
       aria-label="Rename chat"
       title="Rename chat"
       onClick={()=>{setTitleDraft(headerData.title);setEditingTitle(true)}}
      >
       <Pencil size={13}/>
      </button>
     </div>}
    </div>

    <div className="chat-head-meta">
     <span className="chat-head-chip" title={sessionProjectObj?.path||headerData.project}>
      <Folder size={12}/>
      <span>{sessionProjectObj?.name||'Project'}</span>
     </span>
     {sessionTeam&&<span className="chat-head-chip chat-head-chip-team">
      <Network size={12}/>
      <span>Team</span>
     </span>}
     <span
      className={'chat-head-chip'+(headerData.access==='auto'?' chat-head-chip-auto':'')}
      title={sessionTeam?`PM access: ${accessHelp[headerData.access]} CEO is always read-only.`:accessHelp[headerData.access]}
     >
      {headerData.access==='auto'&&<AlertTriangle size={12}/>}
      <span>{sessionTeam?`PM: ${accessLabel[headerData.access]}`:accessLabel[headerData.access]}</span>
     </span>
     {status==='running'&&<span className="chat-head-chip chat-head-chip-running">
      {sessionTeam?(sessionPhase==='ceo'?'CEO deciding':sessionPhase==='pm'?'PM managing':'Running'):'Running'}
     </span>}
     {status==='failed'&&<span className="chat-head-chip chat-head-chip-failed">Failed</span>}
    </div>

    <div className="chat-head-right">
     {onOpenActivity&&(paused||otherLiveCount>0)&&<button
      type="button"
      className={'chat-live-link'+(paused?' chat-live-link-paused':'')}
      title={paused?'Dispatch is paused — open Activity to resume':'Open Activity to monitor, pause, or stop live work'}
      onClick={onOpenActivity}
     >
      {paused?<Pause size={12}/>:<Activity size={12}/>}
      <span>{paused?'Paused':`Live · ${otherLiveCount}`}</span>
     </button>}

     <div className="chat-head-menu-wrap" ref={headMenuWrapRef}>
      <button
       type="button"
       ref={headMenuBtnRef}
       className="icon"
       aria-label="Chat options"
       aria-haspopup="menu"
       aria-expanded={headMenuOpen}
       onClick={()=>setHeadMenuOpen(v=>!v)}
      >
       <MoreHorizontal size={16}/>
      </button>
      {headMenuOpen&&<div className="chat-menu-popover" role="menu" aria-label="Chat options" onKeyDown={focusMenuByKey}>
       <button type="button" role="menuitem" disabled={pinningHead} onClick={()=>void handleHeadPin()}>
        {info?.pinned?<PinOff size={13}/>:<Pin size={13}/>}
        <span>{info?.pinned?'Unpin':'Pin'}</span>
       </button>
       <button type="button" role="menuitem" onClick={()=>{setHeadMenuOpen(false);setTitleDraft(headerData.title);setEditingTitle(true)}}>
        <Pencil size={13}/>
        <span>Rename</span>
       </button>
       {onOpenBoard&&<button type="button" role="menuitem" onClick={()=>{setHeadMenuOpen(false);onOpenBoard(headerData.project)}}>
        <Columns3 size={13}/>
        <span>Project board</span>
       </button>}
       {onOpenActivity&&<button type="button" role="menuitem" onClick={()=>{setHeadMenuOpen(false);onOpenActivity()}}>
        <Activity size={13}/>
        <span>Activity</span>
       </button>}
       <div className="chat-menu-sep"/>
       <div className="chat-menu-info">{fmt(tokenTotal)} tokens</div>
       <button
        type="button"
        role="menuitem"
        className="chat-menu-danger"
        disabled={status==='running'}
        title={status==='running'?'Stop the manager before deleting this chat.':undefined}
        onClick={()=>{setHeadMenuOpen(false);setConfirmHeadDelete(true)}}
       >
        <Trash2 size={13}/>
        <span>Delete chat</span>
       </button>
      </div>}
     </div>
    </div>
   </header>

   {sessionTeam&&<TeamThreadHeader
    plan={sessionTeam}
    pmEffort={sessionTeamPmEffort}
    access={headerData.access}
    status={status}
    phase={sessionPhase}
    pmProvider={headerData.provider}
    pmModel={headerData.model}
    managers={effectiveManagers}
   />}

   {confirmHeadDelete&&<div className="chat-head-delete-bar" role="alertdialog" aria-label="Confirm delete chat">
    <span>Delete &ldquo;{headerData.title||'this chat'}&rdquo;? This cannot be undone.</span>
    <div className="chat-item-confirm-actions">
     <button type="button" className="chat-confirm-btn" disabled={deletingHead} onClick={()=>setConfirmHeadDelete(false)}>Cancel</button>
     <button type="button" className="chat-confirm-btn chat-confirm-danger" disabled={deletingHead} onClick={()=>void handleHeadDeleteConfirm()}>
      {deletingHead?'Deleting…':'Delete'}
     </button>
    </div>
   </div>}

   <div className="chat-transcript" ref={transcriptRef} onScroll={handleScroll}>
    <div className="chat-transcript-inner">
     {loadError&&<p className="chat-msg-error" role="alert">{loadError}</p>}
     <ChatTranscript
      blocks={blocks}
      isRunning={status==='running'}
      access={headerData.access}
      teamPlan={sessionTeam}
      pmProvider={headerData.provider}
      pmModel={headerData.model}
      managers={effectiveManagers}
     />
     {sessionErr&&!lastIsSameErr&&<p className="chat-msg-error" role="alert">{sessionErr}</p>}
     {status==='running'&&(sessionTeam?<TeamPhaseStatus plan={sessionTeam} phase={sessionPhase} pmProvider={headerData.provider} pmModel={headerData.model} managers={effectiveManagers}/>:<div className="chat-working" role="status" aria-live="polite">
      <Loader2 size={14} className="spin"/>
      <span>Working…</span>
     </div>)}

     {queuedMessages.map((qm,idx)=><QueuedMessageRow
      key={qm.id}
      item={qm}
      index={idx}
      isRunning={status==='running'}
      isRemoving={removingQueueId===qm.id}
      isFlushing={isFlushingQueue}
      onRemove={handleRemoveQueued}
      onRegisterRemoveRef={registerQueuedRemoveRef}
     />)}

     {status!=='running'&&queuedMessages.length>0&&<div className="chat-queued-flush-row">
      <button
       type="button"
       className="composer-guidance-action"
       disabled={isFlushingQueue||Boolean(removingQueueId)}
       onClick={()=>void handleFlushQueued()}
      >
       {isFlushingQueue?'Sending…':`Send queued (${queuedMessages.length})`}
      </button>
     </div>}

     {activeProposal&&(()=>{
      const prop=activeProposal.proposal
      const propProvider:ProviderId=prop.provider??'agy'
      const propModel=prop.modelId??'gemini-helium'
      const propKind=resolveWorkerModelKind(propProvider,propModel)
      const propEngineEligible=isHeliumEngineRun({model:propKind,provider:propProvider,modelId:propModel})
      const propLegacyOpus=isLegacyOpusLauncher(propProvider,propModel,prop.effort)
      const propNeedsAuth=workerRequiresAuthorization({provider:propProvider,model:propModel})
      const propMgr=effectiveManagers.find(m=>m.provider===propProvider)
      const propAvailable=propEngineEligible?s.helium:(propLegacyOpus?s.claude:Boolean(propMgr?.available))
      const propLabel=propEngineEligible?'Helium':shortWorkerModelLabel(effectiveManagers,{provider:propProvider,model:propModel})
      return <section className="chat-proposal" aria-label={`Proposed ${propLabel} assignment`}>
       <div className="chat-proposal-head">
        <div className="row" style={{gap:6,flexWrap:'wrap',minWidth:0}}>
         <span className="chat-proposal-title">Proposed {propLabel} assignment</span>
         <span className="pill">{propLabel}</span>
         <span className="pill">{cap(prop.effort)}</span>
         <span className="pill">{prop.mode==='edit'?'Edit':'Read only'}</span>
        </div>
        <small>Review before launching</small>
       </div>
       <div className="chat-proposal-name">{prop.name}</div>
       <pre className="chat-proposal-brief">{prop.brief}</pre>
       {propEngineEligible&&prop.mode==='edit'&&<label className="chat-proposal-check">
        <input
         type="checkbox"
         checked={verifyEdit}
         disabled={approving}
         onChange={e=>setVerifyEdit(e.target.checked)}
        />
        <span>Validate changed JS/JSON syntax after edits (optional; may run one Helium correction using extra quota).</span>
       </label>}
       {propNeedsAuth&&<label className="chat-proposal-check">
        <input
         type="checkbox"
         data-testid="dispatch-claude-auth"
         checked={authClaudeProposal}
         disabled={approving}
         onChange={e=>setAuthClaudeProposal(e.target.checked)}
        />
        <span>Authorize my Claude subscription for this task only ({propLegacyOpus?'legacy opus-worker helper':'direct Claude Code CLI'}; never routed through the Orkestra engine).</span>
       </label>}
       {!propAvailable&&<p className="chat-msg-error">{propLabel} is currently unavailable.{propMgr?.note?` ${propMgr.note}`:''}</p>}
       {dispatchError&&<p className="chat-msg-error" role="alert">{dispatchError}</p>}
       <div className="chat-proposal-foot">
        <small>Nothing runs until you approve. Launches in {sessionProjectObj?.name||'this project'}.</small>
        <button
         type="button"
         className="primary"
         disabled={approving||!propAvailable||status!=='idle'||(propNeedsAuth&&!authClaudeProposal)}
         onClick={()=>void approveProposal()}
        >
         {approving?<Loader2 size={14} className="spin"/>:<Play size={14}/>}
         <span>{approving?'Launching…':`Approve & launch ${propLabel}`}</span>
        </button>
       </div>
      </section>
     })()}

     {dispatchNotice&&<div className="chat-dispatch-notice" role="status" aria-live="polite">
      <span>{dispatchNotice}</span>
      <div className="chat-dispatch-notice-actions">
       {onOpenActivity&&<button type="button" className="chat-dispatch-link" onClick={onOpenActivity}>View Activity</button>}
       <button type="button" className="composer-guidance-dismiss" aria-label="Dismiss launch notice" onClick={()=>setDispatchNotice('')}>
        <X size={13}/>
       </button>
      </div>
     </div>}
    </div>
   </div>

   <div className="chat-dock">
    <div className="chat-dock-inner">
     <div className="chat-sr-only" role="status" aria-live="polite" aria-atomic="true">
      {deliveryAnnouncement}
     </div>
     {renderComposer('session')}
    </div>
   </div>
  </>}

  {choosingFolder&&<DeviceFolderDialog
   send={send}
   initialPath={selectedHomeProject?.path}
   close={()=>{
    setChoosingFolder(false)
    composerRef.current?.focus()
   }}
   onConfirm={p=>{
    const extra=stripProjectMeta(p)
    const conflict=findUnscopedDraftConflict(homeRef.current,effectiveHomeProject,extra.id)
    setChoosingFolder(false)
    if(conflict&&onDraftConflict){
     onDraftConflict({
      toProjectId:extra.id,
      toProject:extra,
      fromText:conflict.fromText,
      existingText:conflict.existingText,
     })
     return
    }
    setHome(prev=>switchHomeProjectState(prev,effectiveHomeProject,extra.id,extra,s.managers,extra))
    setHomeHandoffNotice('')
    onSelectProject?.(extra.id)
    requestAnimationFrame(()=>composerRef.current?.focus())
   }}
  />}
 </div>
}
