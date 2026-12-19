'use client'
import {useEffect,useId,useMemo,useRef,useState} from 'react'
import {Plus,Pencil,Trash2,Send,Square,ChevronRight,ChevronDown,Check,X,MessageSquare,Loader2,Terminal,Play,FolderOpen} from 'lucide-react'
import type {Access,Manager,Message,Project,Provider as ProviderId,Session,SessionInfo,Snapshot} from './types'
import {accessLabel,cap,clock,fmt,managerKind,session as loadSession} from './view'
import {Dialog} from './Dialogs'
import {DeviceFolderDialog} from './DeviceFolderPicker'
import {Provider} from './Timeline'

const DISPATCH_PREFIX='/dispatch '
type DispatchProposal={name:string;brief:string;mode:'plan'|'edit';effort:'medium'|'high'|'xhigh'}
type SessionWithProposal=Session&{proposal?:DispatchProposal;proposalMessageId?:string}

const accessHelp:Record<Access,string>={
 read:'Can read the project and answer; no edits or workers.',
 edit:'Can edit files in the project and launch Helium/Opus workers.',
 auto:'Can run any command without asking. Use only in trusted projects.',
}
const sessionStatusLabel={idle:'Idle',running:'Running',failed:'Failed'} as const

function errMsg(e:unknown){return e instanceof Error?e.message:String(e)}
function modelLabel(managers:Manager[],provider:ProviderId,id:string){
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

function NewSessionDialog({s,defaultProject,send,close,onCreated,onSelectProject}:{
 s:Snapshot
 defaultProject:string
 send:(b:object)=>Promise<any>
 close:()=>void
 onCreated:(id:string)=>void
 onSelectProject?:(projectId:string)=>void
}){
 const firstManager=s.managers.find(m=>m.available)||s.managers[0]
 const [proj,setProj]=useState(()=>defaultProject||'')
 const [extraProject,setExtraProject]=useState<Project|undefined>(undefined)
 const [choosingFolder,setChoosingFolder]=useState(false)
 const [provider,setProvider]=useState<ProviderId|''>(firstManager?.provider||'')
 const manager=s.managers.find(m=>m.provider===provider)||firstManager
 const [model,setModel]=useState(()=>manager?.models[0]?.id||'')
 const currentModel=manager?.models.find(m=>m.id===model)||manager?.models[0]
 const [effort,setEffort]=useState(()=>pickEffort(currentModel?.efforts||[]))
 const [access,setAccess]=useState<Access>(()=>manager?.access.includes('edit')?'edit':manager?.access[0]||'read')
 const [text,setText]=useState('')
 const [sending,setSending]=useState(false)
 const [insertingHandoff,setInsertingHandoff]=useState(false)
 const [error,setError]=useState('')
 const firstMsgId=useId()
 const firstMsgRef=useRef<HTMLTextAreaElement>(null)
 const mountedRef=useRef(true)
 const projRef=useRef(proj)
 projRef.current=proj
 useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false}},[])

 async function insertHandoff(){
  if(!proj||insertingHandoff||sending)return
  const targetProj=proj
  setInsertingHandoff(true);setError('')
  try{
   const res=await send({action:'handoff',project:targetProj})
   if(!mountedRef.current||projRef.current!==targetProj)return
   const handoffText=typeof res?.text==='string'?res.text:''
   if(!handoffText)throw Error('No project handoff returned.')
   setText(prev=>{
    const next=prev.trim()?`${prev.trimEnd()}\n\n${handoffText}`:handoffText
    return next.slice(0,12000)
   })
   firstMsgRef.current?.focus()
  }catch(err){
   if(mountedRef.current&&projRef.current===targetProj)setError(errMsg(err))
  }finally{
   if(mountedRef.current)setInsertingHandoff(false)
  }
 }

 function handleProvider(next:ProviderId){
  setProvider(next)
  const mgr=s.managers.find(m=>m.provider===next)
  const mdl=mgr?.models[0]
  setModel(mdl?.id||'')
  setEffort(pickEffort(mdl?.efforts||[]))
  if(mgr&&!mgr.access.includes(access))setAccess(mgr.access.includes('edit')?'edit':mgr.access[0]||'read')
 }
 function handleModel(next:string){
  setModel(next)
  const mdl=manager?.models.find(m=>m.id===next)
  setEffort(pickEffort(mdl?.efforts||[],effort))
 }

 const selectedProject=s.projects.find(p=>p.id===proj)||(extraProject&&extraProject.id===proj?extraProject:undefined)
 const canSubmit=!sending&&!!manager?.available&&!!currentModel&&!!proj&&!!text.trim()

 return <>
 <Dialog title="New manager session" close={close}>
  <form className="stack" onSubmit={async e=>{
   e.preventDefault()
   if(!canSubmit||!manager||!currentModel)return
   setSending(true);setError('')
   try{
    const res=await send({action:'sessionCreate',project:proj,provider:manager.provider,model:currentModel.id,effort,access,text:text.trim()})
    onSelectProject?.(proj)
    if(res?.id)onCreated(String(res.id))
    close()
   }catch(err){
    setError(errMsg(err))
    setSending(false)
   }
  }}>
   <div className="stack" style={{gap:5}}>
    <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
     <label htmlFor="session-project-select" style={{margin:0}}>Project folder</label>
     <button type="button" className="secondary" onClick={()=>setChoosingFolder(true)} style={{minHeight:28,padding:'4px 10px',fontSize:12}}>
      <FolderOpen size={14}/><span>Choose folder</span>
     </button>
    </div>
    <select id="session-project-select" required value={proj} onChange={e=>{const id=e.target.value;setProj(id);setError('');if(id)onSelectProject?.(id)}}>
     <option value="" disabled>Choose a project folder…</option>
     {s.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
     {extraProject&&!s.projects.some(p=>p.id===extraProject.id)&&<option value={extraProject.id}>{extraProject.name}</option>}
    </select>
    <small className="path">{selectedProject?selectedProject.path:'No folder selected. Choose an existing project or browse this device.'}</small>
   </div>
   <label>Manager
    <select required value={manager?.provider||''} onChange={e=>handleProvider(e.target.value as ProviderId)}>
     {s.managers.map(m=><option key={m.provider} value={m.provider} disabled={!m.available}>
      {m.label}{!m.available?' (unavailable)':''}
     </option>)}
    </select>
    {manager?.note&&<small className="chat-note">{manager.note}</small>}
   </label>
   <div className="split">
    <label>Model
     <select required value={currentModel?.id||''} onChange={e=>handleModel(e.target.value)} disabled={!manager?.models.length}>
      {(manager?.models||[]).map(m=><option key={m.id} value={m.id}>{m.label}</option>)}
     </select>
    </label>
    <label>Effort
     <select value={effort} onChange={e=>setEffort(e.target.value)} disabled={!currentModel?.efforts.length}>
      {(currentModel?.efforts||[]).map(ef=><option key={ef} value={ef}>{cap(ef)}</option>)}
     </select>
    </label>
   </div>
   <label>Access
    <div className="tabs chat-access-tabs">
     {(manager?.access||[]).map(a=><button type="button" key={a} className={a===access?'picked':''} onClick={()=>setAccess(a)}>
      {accessLabel[a]}
     </button>)}
    </div>
    <small className="chat-note">{accessHelp[access]}</small>
   </label>
   <div className="stack" style={{gap:5}}>
    <div className="spread" style={{gap:8}}>
     <label htmlFor={firstMsgId} style={{margin:0}}>First message</label>
     <button type="button" className="textbtn" disabled={!proj||insertingHandoff||sending} onClick={()=>void insertHandoff()} title="Insert a sanitized summary of this project's tasks and recent runs">
      {insertingHandoff?<Loader2 size={13} className="spin"/>:<Plus size={13}/>}
      {insertingHandoff?'Inserting…':'Insert handoff'}
     </button>
    </div>
    <textarea id={firstMsgId} ref={firstMsgRef} autoFocus data-autofocus required rows={4} maxLength={12000} value={text} onChange={e=>setText(e.target.value)} placeholder="Ask the manager to review the codebase, start with /dispatch <task>, or insert a project handoff."/>
   </div>
   {error&&<p className="warn chat-inline-err">{error}</p>}
   <button type="submit" className="primary full" disabled={!canSubmit}>
    {sending?<><Loader2 size={16} className="spin"/>Starting…</>:'Start session'}
   </button>
  </form>
 </Dialog>
 {choosingFolder&&<DeviceFolderDialog
  send={send}
  initialPath={selectedProject?.path}
  close={()=>setChoosingFolder(false)}
  onConfirm={p=>{
   setExtraProject({id:p.id,name:p.name,path:p.path})
   setProj(p.id)
   setError('')
   onSelectProject?.(p.id)
   setChoosingFolder(false)
  }}
 />}
 </>
}

export default function Chat({
 s,
 project,
 send,
 initialSession,
 onSessionChange,
 startNewKey,
 onSelectProject,
}:{
 s:Snapshot
 project:string
 send:(b:object)=>Promise<any>
 initialSession?:string
 onSessionChange?:(id:string)=>void
 startNewKey?:number
 onSelectProject?:(projectId:string)=>void
}){
 const filtered=useMemo(()=>{
  const base=project?s.sessions.filter(x=>x.project===project):s.sessions
  return [...base].sort((a,b)=>b.updated-a.updated)
 },[s.sessions,project])

 const [selected,setSelected]=useState(()=>initialSession||'')
 const [full,setFull]=useState<SessionWithProposal|null>(null)
 const [loadError,setLoadError]=useState('')
 const [actionError,setActionError]=useState('')
 const [showNew,setShowNew]=useState(false)

 const [editingTitle,setEditingTitle]=useState(false)
 const [titleDraft,setTitleDraft]=useState('')
 const [savingTitle,setSavingTitle]=useState(false)

 const [draft,setDraft]=useState('')
 const [sending,setSending]=useState(false)
 const [stopping,setStopping]=useState(false)
 const [verifyEdit,setVerifyEdit]=useState(false)
 const [approving,setApproving]=useState(false)
 const [dispatchError,setDispatchError]=useState('')
 const [dispatchNotice,setDispatchNotice]=useState('')
 const [insertingHandoff,setInsertingHandoff]=useState(false)
 const [handoffNotice,setHandoffNotice]=useState('')
 const [nextModel,setNextModel]=useState('')
 const [nextEffort,setNextEffort]=useState('')

 const transcriptRef=useRef<HTMLDivElement>(null)
 const composerRef=useRef<HTMLTextAreaElement>(null)
 const nearBottomRef=useRef(true)
 const prevProjectRef=useRef(project)
 const prevSessionRef=useRef('')
 const prevInitialRef=useRef(initialSession||'')
 const prevStartNewRef=useRef(0)
 const selectedRef=useRef(selected)
 selectedRef.current=selected
 const mountedRef=useRef(true)
 useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false}},[])

 function pickSession(id:string){
  setSelected(id)
  onSessionChange?.(id)
 }

 useEffect(()=>{
  if(initialSession&&initialSession!==prevInitialRef.current){
   prevInitialRef.current=initialSession
   setSelected(initialSession)
   setFull(null)
   setEditingTitle(false)
   setActionError('')
   setLoadError('')
   nearBottomRef.current=true
  }
 },[initialSession])

 useEffect(()=>{
  if(startNewKey&&startNewKey!==prevStartNewRef.current){
   prevStartNewRef.current=startNewKey
   setShowNew(true)
  }
 },[startNewKey])

 useEffect(()=>{
  if(prevProjectRef.current!==project){
   prevProjectRef.current=project
   if(initialSession&&s.sessions.some(x=>x.id===initialSession&&(!project||x.project===project))){
    setSelected(initialSession)
   }else{
    setSelected('')
    onSessionChange?.('')
   }
   setFull(null)
   setEditingTitle(false)
   setActionError('')
   setLoadError('')
  }
 },[project,initialSession,s.sessions,onSessionChange])

 const info:SessionInfo|undefined=selected?(filtered.find(x=>x.id===selected)||s.sessions.find(x=>x.id===selected)):undefined
 const activeSession:SessionWithProposal|null=full&&full.id===selected?full:null
 const headerData=info||activeSession
 const status=headerData?.status
 const updated=info?.updated
 const activeProposal=useMemo(()=>{
  if(!activeSession||!activeSession.proposal||!activeSession.proposalMessageId)return null
  if(status!=='idle'||headerData?.access==='read')return null
  return {proposal:activeSession.proposal,messageId:activeSession.proposalMessageId}
 },[activeSession,status,headerData?.access])
 const activeProposalId=activeProposal?.messageId||''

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
 },[selected,messages.length,lastMsgLen,status])

 function handleScroll(){
  const el=transcriptRef.current
  if(!el)return
  nearBottomRef.current=el.scrollHeight-el.scrollTop-el.clientHeight<96
 }

 const isDispatchDraft=draft.startsWith(DISPATCH_PREFIX)
 const emptyDispatch=isDispatchDraft&&!draft.slice(DISPATCH_PREFIX.length).trim()

 function insertDispatchShortcut(){
  if(!headerData||headerData.access==='read')return
  setHandoffNotice('')
  setDraft(prev=>{
   if(prev.startsWith(DISPATCH_PREFIX))return prev
   if(!prev.trim())return DISPATCH_PREFIX
   if(prev.startsWith('/dispatch'))return `${DISPATCH_PREFIX}${prev.slice('/dispatch'.length).trimStart()}`.slice(0,12000)
   return `${DISPATCH_PREFIX}${prev}`.slice(0,12000)
  })
  composerRef.current?.focus()
 }

 async function insertHandoff(){
  if(!selected||!headerData||insertingHandoff)return
  const targetSession=selected
  const targetProject=headerData.project
  setInsertingHandoff(true);setActionError('');setHandoffNotice('')
  try{
   const res=await send({action:'handoff',project:targetProject})
   if(!mountedRef.current||selectedRef.current!==targetSession)return
   const text=typeof res?.text==='string'?res.text:''
   if(!text)throw Error('No project handoff returned.')
   setDraft(prev=>{
    const next=prev.trim()?`${prev.trimEnd()}\n\n${text}`:text
    return next.slice(0,12000)
   })
   setHandoffNotice('Project handoff inserted into composer.')
   composerRef.current?.focus()
  }catch(err){
   if(mountedRef.current&&selectedRef.current===targetSession)setActionError(errMsg(err))
  }finally{
   if(mountedRef.current)setInsertingHandoff(false)
  }
 }

 async function approveProposal(){
  if(!selected||!headerData||!activeProposal||approving||status!=='idle'||!s.helium)return
  const targetSession=selected
  const {proposal:prop,messageId}=activeProposal
  const wantVerify=prop.mode==='edit'&&verifyEdit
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
   if(mountedRef.current)setApproving(false)
  }
 }

 async function handleSend(){
  const text=draft.trim()
  if(!selected||!text||emptyDispatch||sending||status==='running')return
  setSending(true);setActionError('')
  nearBottomRef.current=true
  try{
   await send({action:'sessionSend',id:selected,text,model:nextModel||headerData?.model||'',effort:nextEffort||headerData?.effort||'medium'})
   setDraft('')
   setHandoffNotice('')
   const data=await loadSession(selected)
   setFull(data)
  }catch(err){
   setActionError(errMsg(err))
  }finally{
   setSending(false)
  }
 }

 async function handleStop(){
  if(!selected||stopping)return
  setStopping(true);setActionError('')
  try{
   await send({action:'sessionStop',id:selected})
   const data=await loadSession(selected)
   setFull(data)
  }catch(err){
   setActionError(errMsg(err))
  }finally{
   setStopping(false)
  }
 }

 async function saveTitle(){
  if(!selected||savingTitle)return
  const next=titleDraft.trim()
  if(!next||next===headerData?.title){setEditingTitle(false);return}
  setSavingTitle(true);setActionError('')
  try{
   await send({action:'sessionUpdate',id:selected,title:next})
   setFull(prev=>prev&&prev.id===selected?{...prev,title:next}:prev)
   setEditingTitle(false)
  }catch(err){
   setActionError(errMsg(err))
  }finally{
   setSavingTitle(false)
  }
 }

 async function handleDelete(){
  if(!selected||!headerData)return
  if(!window.confirm(`Delete session "${headerData.title}"? This cannot be undone.`))return
  setActionError('')
  try{
   const id=selected
   await send({action:'sessionDelete',id})
   pickSession('')
   setFull(null)
  }catch(err){
   setActionError(errMsg(err))
  }
 }

 const sessionErr=activeSession?.error||info?.error
 const lastIsSameErr=sessionErr&&messages.some(m=>m.role==='error'&&m.text===sessionErr)

 return <div className="chat-shell">
  <aside className="chat-sidebar" aria-label="Manager sessions">
   <div className="chat-side-head">
    <button type="button" className="primary full" onClick={()=>setShowNew(true)}>
     <Plus size={16}/>New session
    </button>
   </div>
   {!filtered.length?<div className="chat-empty">
    <MessageSquare size={26}/>
    <p>No manager sessions yet.</p>
    <button type="button" className="secondary" onClick={()=>setShowNew(true)}>New session</button>
   </div>:<div className="chat-list" role="list">
    {filtered.map(item=>{
     const isActive=item.id===selected
     const mLabel=modelLabel(s.managers,item.provider,item.model)
     return <button
      type="button"
      role="listitem"
      key={item.id}
      className={'chat-item'+(isActive?' chat-item-active':'')}
      aria-current={isActive?'true':undefined}
      onClick={()=>pickSession(item.id)}
     >
      <div className="chat-item-top">
       <span className={'chat-dot chat-dot-'+item.status} aria-label={sessionStatusLabel[item.status]}/>
       <span className="chat-item-title">{item.title||'Untitled session'}</span>
      </div>
      <div className="chat-item-meta">{mLabel}{item.effort?' · '+cap(item.effort):''}</div>
      <div className="chat-item-preview">{item.preview||'No messages yet'}</div>
     </button>
    })}
   </div>}
  </aside>

  <section className="chat-main" aria-label="Session conversation">
   {!selected?<div className="chat-empty">
    <MessageSquare size={30}/>
    <p>{filtered.length?'Select a session or start a new one':'Start a manager session to chat with Astra, Claude, or Gemini.'}</p>
    {!filtered.length&&<button type="button" className="primary" onClick={()=>setShowNew(true)}><Plus size={16}/>New session</button>}
   </div>:!headerData?<div className="chat-empty">
    {loadError?<p className="warn chat-inline-err">{loadError}</p>:<><Loader2 size={22} className="spin"/><p>Loading session…</p></>}
   </div>:<>
    <div className="chat-head">
     <div className="chat-head-top">
      <Provider kind={managerKind(headerData.provider)}/>
      {editingTitle?<form className="chat-title-form" onSubmit={e=>{e.preventDefault();void saveTitle()}}>
       <input
        autoFocus
        className="chat-title-input"
        maxLength={120}
        value={titleDraft}
        disabled={savingTitle}
        onChange={e=>setTitleDraft(e.target.value)}
        onKeyDown={e=>{if(e.key==='Escape')setEditingTitle(false)}}
        aria-label="Session title"
       />
       <button type="submit" className="icon" aria-label="Save title" disabled={savingTitle}><Check size={15}/></button>
       <button type="button" className="icon" aria-label="Cancel rename" onClick={()=>setEditingTitle(false)}><X size={15}/></button>
      </form>:<div className="chat-title-wrap">
       <h2 className="chat-title">{headerData.title||'Untitled session'}</h2>
       <button type="button" className="icon" aria-label="Edit title" title="Rename session" onClick={()=>{setTitleDraft(headerData.title);setEditingTitle(true)}}>
        <Pencil size={14}/>
       </button>
      </div>}
      <button type="button" className="icon chat-del-btn" aria-label="Delete session" title="Delete session" onClick={()=>void handleDelete()}>
       <Trash2 size={15}/>
      </button>
     </div>
     <div className="chat-head-meta">
      <span>{modelLabel(s.managers,headerData.provider,headerData.model)}{headerData.effort?' · '+cap(headerData.effort):''}</span>
      <span className="pill">{accessLabel[headerData.access]}</span>
      <span className={'pill '+headerData.status}>{sessionStatusLabel[headerData.status]}</span>
      <span className="chat-tokens">{fmt((activeSession?.usage||headerData.usage).total)} tokens</span>
     </div>
    </div>

    <div className="chat-transcript" ref={transcriptRef} onScroll={handleScroll}>
     {loadError&&<p className="warn chat-inline-err">{loadError}</p>}
     {blocks.map(b=>{
      if(b.kind==='tools')return <ToolGroup key={b.id} items={b.items}/>
      const m=b.msg
      if(m.role==='user')return <div className="chat-msg-user-wrap" key={m.id}>
       <div className="chat-msg-user">{m.text}</div>
       <span className="chat-msg-time">{clock(m.at)}</span>
      </div>
      if(m.role==='error')return <p className="warn chat-msg-error" key={m.id}>{m.text}</p>
      const parts=parseFences(m.text)
      return <div className="chat-msg-assistant" key={m.id}>
       {parts.map((p,i)=>p.type==='code'
        ?<pre className="chat-code" key={i}><code>{p.content}</code></pre>
        :<p className="chat-text" key={i}>{p.content}</p>
       )}
      </div>
     })}
     {sessionErr&&!lastIsSameErr&&<p className="warn chat-msg-error">{sessionErr}</p>}
     {status==='running'&&<div className="chat-working" role="status" aria-live="polite">
      <Loader2 size={14} className="spin"/>
      <span>Working…</span>
     </div>}
    </div>

    {activeProposal&&<section
     aria-label="Proposed Helium assignment"
     style={{
      margin:'0 16px 10px',
      padding:'12px 14px',
      border:'1px solid var(--purple)',
      borderRadius:12,
      background:'var(--lav)',
      display:'flex',
      flexDirection:'column',
      gap:8,
      flexShrink:0,
     }}
    >
     <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
      <div className="row" style={{gap:6,flexWrap:'wrap',minWidth:0}}>
       <strong style={{fontSize:13,color:'var(--ink)'}}>Proposed Helium assignment</strong>
       <span className="pill">Helium</span>
       <span className="pill">{cap(activeProposal.proposal.effort)}</span>
       <span className="pill">{activeProposal.proposal.mode==='edit'?'Edit':'Read only'}</span>
      </div>
      <small style={{color:'var(--muted)',fontSize:11.5}}>Review before launching</small>
     </div>
     <div style={{fontSize:13.5,fontWeight:650,color:'var(--ink)',overflowWrap:'anywhere'}}>
      {activeProposal.proposal.name}
     </div>
     <pre style={{
      margin:0,
      padding:'9px 11px',
      maxHeight:150,
      overflowY:'auto',
      borderRadius:8,
      border:'1px solid var(--line)',
      background:'var(--panel)',
      color:'var(--ink)',
      font:'12px/1.5 var(--sans)',
      whiteSpace:'pre-wrap',
      overflowWrap:'anywhere',
     }}>{activeProposal.proposal.brief}</pre>
     {activeProposal.proposal.mode==='edit'&&<label className="check" style={{display:'flex',alignItems:'flex-start',gap:8,fontSize:12,fontWeight:500,color:'var(--ink)',cursor:'pointer'}}>
      <input
       type="checkbox"
       checked={verifyEdit}
       disabled={approving}
       onChange={e=>setVerifyEdit(e.target.checked)}
       style={{width:'auto',marginTop:2}}
      />
      <span>Validate changed JS/JSON syntax after edits (optional; may run one Helium correction using extra quota).</span>
     </label>}
     {!s.helium&&<p className="warn chat-inline-err">Gemini Helium is currently unavailable. Check your Antigravity setup before approving.</p>}
     {dispatchError&&<p className="warn chat-inline-err" role="alert">{dispatchError}</p>}
     <div className="row" style={{gap:10,flexWrap:'wrap',justifyContent:'space-between'}}>
      <small style={{color:'var(--muted)',fontSize:11.5}}>
       Nothing runs until you approve. Launches in {s.projects.find(p=>p.id===headerData.project)?.name||'this project'}.
      </small>
      <button
       type="button"
       className="primary"
       disabled={approving||!s.helium||status!=='idle'}
       onClick={()=>void approveProposal()}
       style={{minHeight:32,padding:'6px 12px',fontSize:12.5}}
      >
       {approving?<Loader2 size={14} className="spin"/>:<Play size={14}/>}
       {approving?'Launching…':'Approve & launch Helium'}
      </button>
     </div>
    </section>}
    {dispatchNotice&&<div
     role="status"
     aria-live="polite"
     style={{
      margin:'0 16px 10px',
      padding:'8px 12px',
      borderRadius:9,
      background:'var(--ok-bg)',
      color:'var(--ok)',
      fontSize:12.5,
      fontWeight:550,
      display:'flex',
      alignItems:'center',
      justifyContent:'space-between',
      gap:8,
      flexShrink:0,
     }}
    >
     <span>{dispatchNotice}</span>
     <button type="button" className="icon" aria-label="Dismiss launch notice" onClick={()=>setDispatchNotice('')} style={{width:24,height:24,color:'inherit'}}>
      <X size={13}/>
     </button>
    </div>}

    <div className="chat-composer">
     {actionError&&<p className="warn chat-inline-err">{actionError}</p>}
     <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
      <div className="row" style={{gap:6,flexWrap:'wrap'}}>
       <button
        type="button"
        className="secondary"
        disabled={headerData.access==='read'||status==='running'}
        onClick={insertDispatchShortcut}
        title={headerData.access==='read'?'/dispatch requires Edit + workers or Full auto access':'Insert /dispatch to request a Helium job proposal for review before launching'}
        style={{minHeight:26,padding:'3px 9px',fontSize:12,gap:5}}
       >
        <Terminal size={13}/>/dispatch
       </button>
       <button
        type="button"
        className="secondary"
        disabled={insertingHandoff}
        onClick={()=>void insertHandoff()}
        title="Insert a sanitized summary of this project's tasks and recent runs into the composer"
        style={{minHeight:26,padding:'3px 9px',fontSize:12,gap:5}}
       >
        {insertingHandoff?<Loader2 size={13} className="spin"/>:<Plus size={13}/>}
        {insertingHandoff?'Inserting…':'Insert handoff'}
       </button>
      </div>
      <small className="chat-note" style={{fontSize:11.5}}>
       {headerData.access==='read'
        ?'/dispatch needs Edit + workers or Full auto access.'
        :emptyDispatch
         ?'Add a task description after /dispatch.'
         :isDispatchDraft
          ?'Proposal mode: manager returns one Helium job for your approval.'
          :handoffNotice||'Use /dispatch <task> to propose a Helium run before launching.'}
      </small>
     </div>
     <textarea
      ref={composerRef}
      className="chat-composer-input"
      rows={2}
      maxLength={12000}
      value={draft}
      placeholder="Message the manager… (/dispatch <task> to propose a Helium job; Enter to send, Shift+Enter for newline)"
      onChange={e=>{setDraft(e.target.value);if(handoffNotice)setHandoffNotice('')}}
      onKeyDown={e=>{
       if(e.key==='Enter'&&!e.shiftKey){
        e.preventDefault()
        void handleSend()
       }
      }}
     />
     <div className="chat-composer-bar">
      <div className="chat-composer-selects">
       <select
        className="chat-select-sm"
        aria-label="Model for next message"
        value={activeComposerModel?.id||nextModel}
        onChange={e=>{
         const next=e.target.value
         setNextModel(next)
         const mdl=composerModels.find(x=>x.id===next)
         setNextEffort(pickEffort(mdl?.efforts||[],nextEffort))
        }}
        disabled={!composerModels.length}
       >
        {composerModels.length
         ?composerModels.map(m=><option key={m.id} value={m.id}>{m.label}</option>)
         :<option value={headerData.model}>{modelLabel(s.managers,headerData.provider,headerData.model)}</option>}
       </select>
       <select
        className="chat-select-sm"
        aria-label="Effort for next message"
        value={nextEffort}
        onChange={e=>setNextEffort(e.target.value)}
        disabled={!composerEfforts.length}
       >
        {composerEfforts.length
         ?composerEfforts.map(ef=><option key={ef} value={ef}>{cap(ef)}</option>)
         :<option value={headerData.effort}>{headerData.effort?cap(headerData.effort):'Default'}</option>}
       </select>
      </div>
      {status==='running'
       ?<button type="button" className="secondary chat-stop-btn" disabled={stopping} onClick={()=>void handleStop()}>
        <Square size={14}/>{stopping?'Stopping…':'Stop'}
       </button>
       :<button type="button" className="primary chat-send-btn" disabled={!draft.trim()||emptyDispatch||sending} onClick={()=>void handleSend()}>
        {sending?<Loader2 size={15} className="spin"/>:<Send size={15}/>}
        {sending?'Sending…':'Send'}
       </button>}
     </div>
    </div>
   </>}
  </section>

  {showNew&&<NewSessionDialog
   s={s}
   defaultProject={project}
   send={send}
   onSelectProject={onSelectProject}
   close={()=>setShowNew(false)}
   onCreated={id=>{
    pickSession(id)
    nearBottomRef.current=true
   }}
  />}
 </div>
}
