'use client'
import {
 useEffect,
 useId,
 useMemo,
 useRef,
 useState,
 type Dispatch,
 type KeyboardEvent as ReactKeyboardEvent,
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
 Manager,
 Message,
 Project,
 Provider as ProviderId,
 Session,
 SessionInfo,
 Snapshot,
} from './types'
import {
 accessLabel,
 active as isRunActive,
 cap,
 clock,
 fmt,
 session as loadSession,
} from './view'
import {DeviceFolderDialog} from './DeviceFolderPicker'
import {isPausedConfig} from './LiveRoster'

export const DISPATCH_PREFIX='/dispatch '
const TITLE_MAX=60
const MAX_DRAFT_LEN=12000

type DispatchProposal={name:string;brief:string;mode:'plan'|'edit';effort:'medium'|'high'|'xhigh'}
type SessionWithProposal=Session&{proposal?:DispatchProposal;proposalMessageId?:string}
type PopoverKind=''|'plus'|'project'|'model'|'access'

export type SessionGroup={project:string;label:string;sessions:SessionInfo[];latest:number}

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
 edit:'Edit project files and propose Helium/Opus workers.',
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

type TranscriptBlock=
 |{kind:'msg';msg:Message}
 |{kind:'tools';id:string;items:Message[]}

function groupMessages(messages:Message[]):TranscriptBlock[]{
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

type Part={type:'text'|'code';content:string}
function parseFences(text:string):Part[]{
 const parts:Part[]=[]
 const re=/```[^\n]*\n?([\s\S]*?)```/g
 let last=0
 let m:RegExpExecArray|null
 function pushText(raw:string){
  const t=raw.replace(/^\n/,'').replace(/\n$/,'')
  if(t.trim())parts.push({type:'text',content:t})
 }
 while((m=re.exec(text))!==null){
  if(m.index>last)pushText(text.slice(last,m.index))
  parts.push({type:'code',content:m[1].replace(/\n$/,'')})
  last=m.index+m[0].length
 }
 const rest=text.slice(last)
 if(rest){
  const open=rest.indexOf('```')
  if(open>=0){
   if(open>0)pushText(rest.slice(0,open))
   const after=rest.slice(open+3).replace(/^[^\n]*\n/,'')
   parts.push({type:'code',content:after})
  }else{
   pushText(rest)
  }
 }
 return parts
}

function ToolGroup({items}:{items:Message[]}){
 const [open,setOpen]=useState(false)
 return <div className={'chat-tools'+(open?' chat-tools-open':'')}>
  <button type="button" className="chat-tools-toggle" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
   {open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}
   <span>{items.length} {items.length===1?'action':'actions'}</span>
  </button>
  {open&&<div className="chat-tools-list">
   {items.map(t=><div className="chat-tool-line" key={t.id}>{t.text}</div>)}
  </div>}
 </div>
}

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
}){
 const sorted=useMemo(()=>[...sessions].sort((a,b)=>b.updated-a.updated),[sessions])
 const {pinned:pinnedSessions,rest:unpinnedSessions}=useMemo(()=>splitPinned(sorted),[sorted])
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
 useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false}},[])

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
  {!sorted.length?<p className="chat-rail-empty">{emptyText}</p>:<div className="chat-rail-list">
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
 const [actionError,setActionError]=useState('')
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
 const [choosingFolder,setChoosingFolder]=useState(false)

 const [sending,setSending]=useState(false)
 const [stopping,setStopping]=useState(false)
 const [insertingHandoff,setInsertingHandoff]=useState(false)
 const [verifyEdit,setVerifyEdit]=useState(false)
 const [approving,setApproving]=useState(false)
 const [dispatchError,setDispatchError]=useState('')
 const [dispatchNotice,setDispatchNotice]=useState('')
 const [nextModel,setNextModel]=useState('')
 const [nextEffort,setNextEffort]=useState('')

 const transcriptRef=useRef<HTMLDivElement>(null)
 const composerRef=useRef<HTMLTextAreaElement>(null)
 const controlsRef=useRef<HTMLDivElement>(null)
 const plusBtnRef=useRef<HTMLButtonElement>(null)
 const projectBtnRef=useRef<HTMLButtonElement>(null)
 const modelBtnRef=useRef<HTMLButtonElement>(null)
 const accessBtnRef=useRef<HTMLButtonElement>(null)
 const headMenuWrapRef=useRef<HTMLDivElement>(null)
 const headMenuBtnRef=useRef<HTMLButtonElement>(null)
 const composingRef=useRef(false)
 const sendingRef=useRef(false)
 const approvingRef=useRef(false)
 const nearBottomRef=useRef(true)
 const prevInitialRef=useRef(initialSession)
 const prevSessionRef=useRef('')
 const prevFocusHomeKeyRef=useRef(focusHomeKey)
 const selectedRef=useRef(selected)
 selectedRef.current=selected
 const mountedRef=useRef(true)
 useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false}},[])

 const providerSelectId=useId()
 const modelSelectId=useId()
 const effortSelectId=useId()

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
  setActionError('')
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
 const managedProjectIds=useMemo(()=>new Set(s.projects.map(p=>p.id)),[s.projects])
 const validExtraProject=home.extraProject&&home.extraProject.id===home.project?home.extraProject:undefined
 const hasChosenHomeProject=Boolean(home.project&&(managedProjectIds.has(home.project)||validExtraProject))
 const effectiveHomeProject=hasChosenHomeProject
  ?home.project
  :home.projectTouched
   ?''
   :pickDefaultProject(project,s.projects)
 const selectedHomeProject=s.projects.find(p=>p.id===effectiveHomeProject)
  ||(home.extraProject&&home.extraProject.id===effectiveHomeProject?home.extraProject:undefined)
 const homeProjectRef=useRef(effectiveHomeProject)
 homeProjectRef.current=effectiveHomeProject

 const {
  availableManagers,
  selectedManager:homeManager,
  explicitUnavailable:explicitProviderUnavailable,
  hasAvailableManager,
 }=useMemo(()=>resolveHomeManager(s.managers,home.provider),[s.managers,home.provider])
 const homeModels=homeManager?.models||[]
 const homeModel=homeModels.find(m=>m.id===home.model)||homeModels[0]
 const homeEfforts=homeModel?.efforts||[]
 const effectiveHomeEffort=pickEffort(homeEfforts,home.effort)
 const effectiveHomeAccess:Access=(home.access&&homeManager?.access.includes(home.access))
  ?home.access
  :pickSafeAccess(homeManager?.access||[])

 const homeTextRef=useRef(home.text)
 homeTextRef.current=home.text

 // Active session derived state.
 const info:SessionInfo|undefined=selected?s.sessions.find(x=>x.id===selected):undefined
 const activeSession:SessionWithProposal|null=full&&full.id===selected?full:null
 const headerData=info||activeSession
 const status=headerData?.status
 const updated=info?.updated
 const sessionDraft=selected?(sessionDrafts[selected]||''):''
 const sessionDraftRef=useRef(sessionDraft)
 sessionDraftRef.current=sessionDraft
 const composerValue=selected?sessionDraft:home.text

 const activeProposal=useMemo(()=>{
  if(!activeSession||!activeSession.proposal||!activeSession.proposalMessageId)return null
  if(status!=='idle'||headerData?.access==='read')return null
  return {proposal:activeSession.proposal,messageId:activeSession.proposalMessageId}
 },[activeSession,status,headerData?.access])
 const activeProposalId=activeProposal?.messageId||''

 // Load active session transcript and poll while running.
 useEffect(()=>{
  if(!selected){setFull(null);setLoadError('');return}
  let alive=true
  async function refresh(){
   try{
    const data=await loadSession(selected)
    if(alive){setFull(data);setLoadError('')}
   }catch(err){
    if(alive)setLoadError(errMsg(err))
   }
  }
  void refresh()
  const timer=status==='running'?setInterval(()=>{void refresh()},1500):null
  return()=>{alive=false;if(timer)clearInterval(timer)}
 },[selected,updated,status])

 useEffect(()=>{
  setEditingTitle(false)
  setHeadMenuOpen(false)
  setConfirmHeadDelete(false)
  setOpenPop('')
  setActionError('')
  setDispatchError('')
  setDispatchNotice('')
  setHandoffNotice('')
  setVerifyEdit(false)
  if(selected&&prevSessionRef.current!==selected){
   nearBottomRef.current=true
   prevSessionRef.current=selected
  }
 },[selected])

 useEffect(()=>{
  setVerifyEdit(false)
  setDispatchError('')
 },[activeProposalId])

 const sessionManager=headerData?s.managers.find(m=>m.provider===headerData.provider):undefined
 const composerModels=sessionManager?.models||[]
 const managersRef=useRef(s.managers)
 managersRef.current=s.managers
 const headerProvider=headerData?.provider
 const headerModel=headerData?.model
 const headerEffort=headerData?.effort
 useEffect(()=>{
  if(!headerProvider||!headerModel)return
  const mgr=managersRef.current.find(m=>m.provider===headerProvider)
  const mdl=mgr?.models.find(x=>x.id===headerModel)||mgr?.models[0]
  setNextModel(mdl?.id||headerModel)
  setNextEffort(pickEffort(mdl?.efforts||[],headerEffort))
 },[selected,headerProvider,headerModel,headerEffort])

 const activeComposerModel=composerModels.find(m=>m.id===nextModel)||composerModels[0]
 const composerEfforts=activeComposerModel?.efforts||[]

 const messages=activeSession?.messages||[]
 const blocks=useMemo(()=>groupMessages(messages),[messages])
 const lastMsgLen=messages.at(-1)?.text.length||0

 useEffect(()=>{
  const el=transcriptRef.current
  if(!el||!nearBottomRef.current)return
  el.scrollTop=el.scrollHeight
 },[selected,messages.length,lastMsgLen,status,activeProposalId])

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
   setSessionDrafts(prev=>prev[selected]===next?prev:{...prev,[selected]:next})
   if(handoffNotice)setHandoffNotice('')
  }else{
   setHome(prev=>({...prev,text:next,error:''}))
   if(homeHandoffNotice)setHomeHandoffNotice('')
  }
 }

 const isDispatchDraft=composerValue.startsWith(DISPATCH_PREFIX)
 const emptyDispatch=isDispatchDraft&&!composerValue.slice(DISPATCH_PREFIX.length).trim()
 const activeAccess:Access=selected?(headerData?.access||'read'):effectiveHomeAccess
 const readOnlyDispatch=activeAccess==='read'

 const canSendHome=!sending
  &&hasAvailableManager
  &&!explicitProviderUnavailable
  &&Boolean(homeManager?.available)
  &&Boolean(homeModel)
  &&Boolean(effectiveHomeProject)
  &&Boolean(home.text.trim())
  &&!emptyDispatch

 const canSendSession=!sending
  &&Boolean(selected)
  &&status!=='running'
  &&Boolean(sessionDraft.trim())
  &&!emptyDispatch

 function handleHomeProviderChange(next:ProviderId){
  const mgr=s.managers.find(m=>m.provider===next)
  const mdl=mgr?.models[0]
  setHome(prev=>({
   ...prev,
   provider:next,
   model:mdl?.id||'',
   effort:pickEffort(mdl?.efforts||[]),
   // Never carry over or default to 'auto' when changing provider.
   access:prev.access&&prev.access!=='auto'&&mgr?.access.includes(prev.access)?prev.access:'',
   error:'',
  }))
 }

 function handleHomeModelChange(next:string){
  const mdl=homeManager?.models.find(m=>m.id===next)
  setHome(prev=>({
   ...prev,
   provider:prev.provider||homeManager?.provider||'',
   model:next,
   effort:pickEffort(mdl?.efforts||[],prev.effort),
   error:'',
  }))
 }

 function insertDispatchShortcut(){
  if(readOnlyDispatch||status==='running')return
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
  if(insertingHandoff||sending)return
  const targetProj=selected?headerData?.project:effectiveHomeProject
  const targetSession=selected
  if(!targetProj)return
  setOpenPop('')
  setInsertingHandoff(true)
  if(targetSession){setActionError('');setHandoffNotice('')}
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
     const cur=prev.text
     const next=cur.trim()?`${cur.trimEnd()}\n\n${handoffText}`:handoffText
     return {...prev,project:targetProj,projectTouched:true,text:next.slice(0,MAX_DRAFT_LEN)}
    })
    setHomeHandoffNotice('Project handoff inserted.')
   }
   composerRef.current?.focus()
  }catch(err){
   if(!mountedRef.current)return
   if(targetSession&&selectedRef.current===targetSession)setActionError(errMsg(err))
   else if(!targetSession&&homeProjectRef.current===targetProj)setHome(prev=>({...prev,error:errMsg(err)}))
  }finally{
   if(mountedRef.current)setInsertingHandoff(false)
  }
 }

 async function handleHomeSend(){
  if(sendingRef.current||!canSendHome||!homeManager||!homeManager.available||explicitProviderUnavailable||!homeModel)return
  const sentRaw=home.text
  const text=sentRaw.trim()
  if(!text)return
  sendingRef.current=true
  setSending(true)
  setOpenPop('')
  setHome(prev=>({...prev,error:''}))
  try{
   const res=await send({
    action:'sessionCreate',
    project:effectiveHomeProject,
    provider:homeManager.provider,
    model:homeModel.id,
    effort:effectiveHomeEffort,
    access:effectiveHomeAccess,
    text,
   })
   if(!mountedRef.current)return
   if(homeTextRef.current===sentRaw)setHomeHandoffNotice('')
   setHome(prev=>({
    ...prev,
    text:reconcileDraftAfterSend(prev.text,sentRaw),
    error:'',
    // Reset explicit Full auto after starting so a future chat never inherits it unexpectedly.
    access:prev.access==='auto'?'':prev.access,
   }))
   if(res?.id){
    pickSession(String(res.id))
    nearBottomRef.current=true
   }
  }catch(err){
   if(mountedRef.current)setHome(prev=>({...prev,error:errMsg(err)}))
  }finally{
   sendingRef.current=false
   if(mountedRef.current)setSending(false)
  }
 }

 async function handleSessionSend(){
  const sentRaw=sessionDraft
  const text=sentRaw.trim()
  if(sendingRef.current||!selected||!text||emptyDispatch||sending||status==='running')return
  const targetSession=selected
  sendingRef.current=true
  setSending(true)
  setOpenPop('')
  setActionError('')
  nearBottomRef.current=true
  try{
   await send({
    action:'sessionSend',
    id:targetSession,
    text,
    model:nextModel||headerData?.model||'',
    effort:nextEffort||headerData?.effort||'medium',
   })
   if(!mountedRef.current)return
   setSessionDrafts(prev=>{
    if(!(targetSession in prev))return prev
    const remaining=reconcileDraftAfterSend(prev[targetSession],sentRaw)
    if(remaining===prev[targetSession])return prev
    const next={...prev}
    if(!remaining)delete next[targetSession]
    else next[targetSession]=remaining
    return next
   })
   if(selectedRef.current===targetSession&&sessionDraftRef.current===sentRaw)setHandoffNotice('')
   const data=await loadSession(targetSession)
   if(mountedRef.current&&selectedRef.current===targetSession)setFull(data)
  }catch(err){
   if(mountedRef.current&&selectedRef.current===targetSession)setActionError(errMsg(err))
  }finally{
   sendingRef.current=false
   if(mountedRef.current)setSending(false)
  }
 }

 async function handleStop(){
  if(!selected||stopping)return
  const targetSession=selected
  setStopping(true);setActionError('')
  try{
   await send({action:'sessionStop',id:targetSession})
   const data=await loadSession(targetSession)
   if(mountedRef.current&&selectedRef.current===targetSession)setFull(data)
  }catch(err){
   if(mountedRef.current&&selectedRef.current===targetSession)setActionError(errMsg(err))
  }finally{
   if(mountedRef.current)setStopping(false)
  }
 }

 async function approveProposal(){
  if(approvingRef.current||!selected||!headerData||!activeProposal||approving||status!=='idle'||!s.helium)return
  const targetSession=selected
  const {proposal:prop,messageId}=activeProposal
  const wantVerify=prop.mode==='edit'&&verifyEdit
  approvingRef.current=true
  setApproving(true);setDispatchError('');setDispatchNotice('')
  try{
   const res=await send({
    action:'dispatchApprove',
    id:targetSession,
    project:headerData.project,
    messageId,
    verify:wantVerify,
   })
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   const data=await loadSession(targetSession)
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   setFull(data)
   setVerifyEdit(false)
   nearBottomRef.current=true
   setDispatchNotice(res?.id?`Queued Helium run "${prop.name}" (ID: ${String(res.id)}).`:`Queued Helium run "${prop.name}".`)
  }catch(err){
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   setDispatchError(errMsg(err))
   try{
    const data=await loadSession(targetSession)
    if(mountedRef.current&&selectedRef.current===targetSession)setFull(data)
   }catch{}
  }finally{
   approvingRef.current=false
   if(mountedRef.current)setApproving(false)
  }
 }

 async function saveTitle(){
  if(!selected||savingTitle)return
  const raw=titleDraft.trim()
  if(!raw||raw===headerData?.title){setEditingTitle(false);return}
  const {value,error}=validateTitle(titleDraft)
  if(error){setActionError(error);return}
  setSavingTitle(true);setActionError('')
  try{
   await send({action:'sessionUpdate',id:selected,title:value})
   setFull(prev=>prev&&prev.id===selected?{...prev,title:value}:prev)
   setEditingTitle(false)
  }catch(err){
   setActionError(errMsg(err))
  }finally{
   setSavingTitle(false)
  }
 }

 async function handleHeadPin(){
  if(!selected||!headerData||pinningHead)return
  setHeadMenuOpen(false)
  setPinningHead(true)
  setActionError('')
  const pinned=Boolean(info?.pinned)
  try{
   await send({action:'sessionUpdate',id:selected,pinned:!pinned})
  }catch(err){
   setActionError(errMsg(err))
  }finally{
   setPinningHead(false)
  }
 }

 async function handleHeadDeleteConfirm(){
  if(!selected||!headerData||status==='running'||deletingHead)return
  const targetSession=selected
  setDeletingHead(true)
  setActionError('')
  try{
   await send({action:'sessionDelete',id:targetSession})
   setConfirmHeadDelete(false)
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
   setActionError(errMsg(err))
  }finally{
   setDeletingHead(false)
  }
 }

 function togglePop(kind:PopoverKind){
  setOpenPop(prev=>prev===kind?'':kind)
 }

 function renderComposer(mode:'home'|'session'){
  const isHome=mode==='home'
  const currentModelObj=isHome?homeModel:activeComposerModel
  const currentEffort=isHome?effectiveHomeEffort:nextEffort
  const modelButtonText=isHome&&explicitProviderUnavailable
   ?`${homeManager?.label||home.provider} (unavailable)`
   :currentModelObj
    ?`${currentModelObj.label}${currentEffort?' · '+cap(currentEffort):''}`
    :isHome
     ?(homeManager?.label||'Model')
     :modelLabel(s.managers,headerData!.provider,headerData!.model)
  const canInsertHandoff=Boolean(isHome?effectiveHomeProject:headerData?.project)&&!insertingHandoff&&!sending
  const canSubmit=isHome?canSendHome:canSendSession
  const contextNote=isDispatchDraft
   ?(readOnlyDispatch
    ?'/dispatch needs Edit + workers or Full auto access.'
    :emptyDispatch
     ?'Add a task description after /dispatch.'
     :'Proposal mode: returns one Helium job for your review before launching.')
   :isHome?homeHandoffNotice:handoffNotice
  const isContextWarn=isDispatchDraft&&(readOnlyDispatch||emptyDispatch)
  const isContextOk=!isDispatchDraft&&Boolean(contextNote)
  const activeError=isHome?home.error:actionError
  const placeholder=isHome
   ?'Ask anything, or describe a task…'
   :'Message…'

  return <>
   {activeError&&<div className="composer-guidance composer-guidance-err" role="alert">
    <span>{activeError}</span>
    <button
     type="button"
     className="composer-guidance-dismiss"
     aria-label="Dismiss error"
     onClick={()=>isHome?setHome(prev=>({...prev,error:''})):setActionError('')}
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

   {isHome&&explicitProviderUnavailable&&<div className="composer-guidance composer-guidance-warn" role="alert">
    <span>
     {homeManager
      ?`${homeManager.label} is currently unavailable.${homeManager.note?` ${homeManager.note}`:''}`
      :`Selected provider (${home.provider}) is currently unavailable.`}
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

   {isHome&&!explicitProviderUnavailable&&!hasAvailableManager&&<div className="composer-guidance composer-guidance-warn" role="status">
    <span>No manager is currently available.{homeManager?.note?` ${homeManager.note}`:' Check Connections in Settings.'}</span>
    {onOpenSettings&&<button type="button" className="composer-guidance-action" onClick={onOpenSettings}>Open Settings</button>}
   </div>}

   {isHome&&!explicitProviderUnavailable&&hasAvailableManager&&!effectiveHomeProject&&openPop!=='project'&&<div className="composer-guidance" role="status">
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

   <div className={'composer'+(isHome?' composer-home':'')}>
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

    <div className="composer-bar" ref={controlsRef}>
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
        title="Insert handoff or propose a Helium task"
        onClick={()=>togglePop('plus')}
       >
        {insertingHandoff?<Loader2 size={15} className="spin"/>:<Plus size={16}/>}
       </button>
       {openPop==='plus'&&<div className="composer-popover" role="menu" aria-label="Composer actions" onKeyDown={focusMenuByKey}>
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
         disabled={readOnlyDispatch||status==='running'}
         onClick={insertDispatchShortcut}
        >
         <Terminal size={15}/>
         <span className="composer-pop-copy">
          <b>Propose Helium task</b>
          <small>{readOnlyDispatch?'Requires Edit + workers or Full auto':'Draft /dispatch for approval before launch'}</small>
         </span>
        </button>
       </div>}
      </div>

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
       {openPop==='project'&&<div className="composer-popover" role="menu" aria-label="Select project folder" onKeyDown={focusMenuByKey}>
        <div className="composer-pop-head">Project folder</div>
        <div className="composer-pop-list">
         {s.projects.map(p=>{
          const active=p.id===effectiveHomeProject
          return <button
           key={p.id}
           type="button"
           role="menuitem"
           className={'composer-pop-item'+(active?' is-selected':'')}
           onClick={()=>{
            setHome(prev=>({...prev,project:p.id,projectTouched:true,error:''}))
            onSelectProject?.(p.id)
            setOpenPop('')
           }}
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
          onClick={()=>{
           const p=home.extraProject!
           setHome(prev=>({...prev,project:p.id,projectTouched:true,error:''}))
           onSelectProject?.(p.id)
           setOpenPop('')
          }}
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

      {/* Compact model control (reveals provider / model / effort) */}
      <div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={modelBtnRef}
        className="composer-pill composer-pill-set"
        aria-label={`Model: ${modelButtonText}`}
        aria-haspopup="dialog"
        aria-expanded={openPop==='model'}
        onClick={()=>togglePop('model')}
       >
        <SlidersHorizontal size={14}/>
        <span>{modelButtonText}</span>
        <ChevronDown className="composer-pill-chev"/>
       </button>
       {openPop==='model'&&<div className="composer-popover" role="dialog" aria-label="Model settings">
        <div className="composer-pop-form">
         {isHome?<label className="composer-pop-field" htmlFor={providerSelectId}>Provider
          <select
           id={providerSelectId}
           value={home.provider||homeManager?.provider||''}
           onChange={e=>handleHomeProviderChange(e.target.value as ProviderId)}
          >
           {home.provider&&!s.managers.some(m=>m.provider===home.provider)&&<option value={home.provider} disabled>
            {home.provider} (unavailable)
           </option>}
           {s.managers.map(m=><option key={m.provider} value={m.provider} disabled={!m.available}>
            {m.label}{!m.available?' (unavailable)':''}
           </option>)}
          </select>
          {homeManager?.note&&<span className="composer-pop-note">{homeManager.note}</span>}
         </label>:<div className="composer-pop-field">
          <span>Provider</span>
          <span className="composer-pop-readonly">{sessionManager?.label||headerData!.provider}</span>
         </div>}
         <label className="composer-pop-field" htmlFor={modelSelectId}>Model
          {isHome?<select
           id={modelSelectId}
           value={homeModel?.id||''}
           disabled={!homeModels.length}
           onChange={e=>handleHomeModelChange(e.target.value)}
          >
           {homeModels.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}
          </select>:<select
           id={modelSelectId}
           value={activeComposerModel?.id||nextModel}
           disabled={!composerModels.length}
           onChange={e=>{
            const next=e.target.value
            setNextModel(next)
            const mdl=composerModels.find(x=>x.id===next)
            setNextEffort(pickEffort(mdl?.efforts||[],nextEffort))
           }}
          >
           {composerModels.length
            ?composerModels.map(m=><option key={m.id} value={m.id}>{m.label}</option>)
            :<option value={headerData!.model}>{modelLabel(s.managers,headerData!.provider,headerData!.model)}</option>}
          </select>}
         </label>
         <label className="composer-pop-field" htmlFor={effortSelectId}>Effort
          {isHome?<select
           id={effortSelectId}
           value={effectiveHomeEffort}
           disabled={!homeEfforts.length}
           onChange={e=>setHome(prev=>({...prev,provider:prev.provider||homeManager?.provider||'',effort:e.target.value,error:''}))}
          >
           {homeEfforts.map(ef=><option key={ef} value={ef}>{cap(ef)}</option>)}
          </select>:<select
           id={effortSelectId}
           value={nextEffort}
           disabled={!composerEfforts.length}
           onChange={e=>setNextEffort(e.target.value)}
          >
           {composerEfforts.length
            ?composerEfforts.map(ef=><option key={ef} value={ef}>{cap(ef)}</option>)
            :<option value={headerData!.effort}>{headerData!.effort?cap(headerData!.effort):'Default'}</option>}
          </select>}
         </label>
        </div>
       </div>}
      </div>

      {/* Home-only visible access control (never defaults to Full auto) */}
      {isHome&&<div className="composer-ctrl-wrap">
       <button
        type="button"
        ref={accessBtnRef}
        className={'composer-pill'+(effectiveHomeAccess==='auto'?' composer-pill-warn':'')}
        aria-label={`Access: ${accessLabel[effectiveHomeAccess]}`}
        aria-haspopup="menu"
        aria-expanded={openPop==='access'}
        title={accessHelp[effectiveHomeAccess]}
        onClick={()=>togglePop('access')}
       >
        {effectiveHomeAccess==='auto'?<AlertTriangle size={14}/>:effectiveHomeAccess==='read'?<Eye size={14}/>:<Shield size={14}/>}
        <span>{accessLabel[effectiveHomeAccess]}</span>
        <ChevronDown className="composer-pill-chev"/>
       </button>
       {openPop==='access'&&<div className="composer-popover" role="menu" aria-label="Access level" onKeyDown={focusMenuByKey}>
        <div className="composer-pop-head">Access</div>
        {(homeManager?.access||['read']).map(a=>{
         const active=a===effectiveHomeAccess
         return <button
          key={a}
          type="button"
          role="menuitem"
          className={'composer-pop-item'+(active?' is-selected':'')}
          onClick={()=>{
           setHome(prev=>({...prev,provider:prev.provider||homeManager?.provider||'',access:a,error:''}))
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

     {!isHome&&status==='running'?<button
      type="button"
      className="composer-stop"
      disabled={stopping}
      onClick={()=>void handleStop()}
      aria-label="Stop manager"
     >
      <Square size={12}/>
      <span>{stopping?'Stopping…':'Stop'}</span>
     </button>:<button
      type="button"
      className="composer-send"
      disabled={!canSubmit}
      aria-label="Send message"
      title={isHome&&explicitProviderUnavailable
       ?'Selected manager is unavailable'
       :isHome&&!hasAvailableManager
        ?'No manager available'
        :isHome&&!effectiveHomeProject
         ?'Choose a project folder first'
         :sending
          ?'Sending…'
          :'Send message'}
      onClick={()=>isHome?void handleHomeSend():void handleSessionSend()}
     >
      {sending?<Loader2 size={16} className="spin"/>:<ArrowUp size={17}/>}
     </button>}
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
 const lastIsSameErr=sessionErr&&messages.some(m=>m.role==='error'&&m.text===sessionErr)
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
     <span className={'chat-head-chip'+(headerData.access==='auto'?' chat-head-chip-auto':'')} title={accessHelp[headerData.access]}>
      {headerData.access==='auto'&&<AlertTriangle size={12}/>}
      <span>{accessLabel[headerData.access]}</span>
     </span>
     {status==='running'&&<span className="chat-head-chip chat-head-chip-running">Running</span>}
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
     {blocks.map(b=>{
      if(b.kind==='tools')return <ToolGroup key={b.id} items={b.items}/>
      const m=b.msg
      if(m.role==='user')return <div className="chat-msg-user-wrap" key={m.id}>
       <div className="chat-msg-user">{m.text}</div>
       <span className="chat-msg-time">{clock(m.at)}</span>
      </div>
      if(m.role==='error')return <p className="chat-msg-error" key={m.id}>{m.text}</p>
      const parts=parseFences(m.text)
      return <div className="chat-msg-assistant" key={m.id}>
       {parts.map((p,i)=>p.type==='code'
        ?<pre className="chat-code" key={i}><code>{p.content}</code></pre>
        :<p className="chat-text" key={i}>{p.content}</p>
       )}
      </div>
     })}
     {sessionErr&&!lastIsSameErr&&<p className="chat-msg-error" role="alert">{sessionErr}</p>}
     {status==='running'&&<div className="chat-working" role="status" aria-live="polite">
      <Loader2 size={14} className="spin"/>
      <span>Working…</span>
     </div>}

     {activeProposal&&<section className="chat-proposal" aria-label="Proposed Helium assignment">
      <div className="chat-proposal-head">
       <div className="row" style={{gap:6,flexWrap:'wrap',minWidth:0}}>
        <span className="chat-proposal-title">Proposed Helium assignment</span>
        <span className="pill">Helium</span>
        <span className="pill">{cap(activeProposal.proposal.effort)}</span>
        <span className="pill">{activeProposal.proposal.mode==='edit'?'Edit':'Read only'}</span>
       </div>
       <small>Review before launching</small>
      </div>
      <div className="chat-proposal-name">{activeProposal.proposal.name}</div>
      <pre className="chat-proposal-brief">{activeProposal.proposal.brief}</pre>
      {activeProposal.proposal.mode==='edit'&&<label className="chat-proposal-check">
       <input
        type="checkbox"
        checked={verifyEdit}
        disabled={approving}
        onChange={e=>setVerifyEdit(e.target.checked)}
       />
       <span>Validate changed JS/JSON syntax after edits (optional; may run one Helium correction using extra quota).</span>
      </label>}
      {!s.helium&&<p className="chat-msg-error">Gemini Helium is currently unavailable. Check your Antigravity setup before approving.</p>}
      {dispatchError&&<p className="chat-msg-error" role="alert">{dispatchError}</p>}
      <div className="chat-proposal-foot">
       <small>Nothing runs until you approve. Launches in {sessionProjectObj?.name||'this project'}.</small>
       <button
        type="button"
        className="primary"
        disabled={approving||!s.helium||status!=='idle'}
        onClick={()=>void approveProposal()}
       >
        {approving?<Loader2 size={14} className="spin"/>:<Play size={14}/>}
        <span>{approving?'Launching…':'Approve & launch Helium'}</span>
       </button>
      </div>
     </section>}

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
    setHome(prev=>({
     ...prev,
     extraProject:{id:p.id,name:p.name,path:p.path},
     project:p.id,
     projectTouched:true,
     error:'',
    }))
    onSelectProject?.(p.id)
    setChoosingFolder(false)
    requestAnimationFrame(()=>composerRef.current?.focus())
   }}
  />}
 </div>
}
