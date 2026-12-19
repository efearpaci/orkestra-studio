'use client'
import {useEffect,useMemo,useRef,useState} from 'react'
import {Plus,Pencil,Trash2,Send,Square,ChevronRight,ChevronDown,Check,X,MessageSquare,Loader2} from 'lucide-react'
import type {Access,Manager,Message,Provider as ProviderId,Session,SessionInfo,Snapshot} from './types'
import {accessLabel,cap,clock,fmt,managerKind,session as loadSession} from './view'
import {Dialog} from './Dialogs'
import {Provider} from './Timeline'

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

function NewSessionDialog({s,defaultProject,send,close,onCreated}:{
 s:Snapshot
 defaultProject:string
 send:(b:object)=>Promise<any>
 close:()=>void
 onCreated:(id:string)=>void
}){
 const firstManager=s.managers.find(m=>m.available)||s.managers[0]
 const [proj,setProj]=useState(()=>defaultProject||s.projects[0]?.id||'')
 const [provider,setProvider]=useState<ProviderId|''>(firstManager?.provider||'')
 const manager=s.managers.find(m=>m.provider===provider)||firstManager
 const [model,setModel]=useState(()=>manager?.models[0]?.id||'')
 const currentModel=manager?.models.find(m=>m.id===model)||manager?.models[0]
 const [effort,setEffort]=useState(()=>pickEffort(currentModel?.efforts||[]))
 const [access,setAccess]=useState<Access>(()=>manager?.access.includes('edit')?'edit':manager?.access[0]||'read')
 const [text,setText]=useState('')
 const [sending,setSending]=useState(false)
 const [error,setError]=useState('')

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

 const canSubmit=!sending&&!!manager?.available&&!!currentModel&&!!proj&&!!text.trim()

 return <Dialog title="New manager session" close={close}>
  <form className="stack" onSubmit={async e=>{
   e.preventDefault()
   if(!canSubmit||!manager||!currentModel)return
   setSending(true);setError('')
   try{
    const res=await send({action:'sessionCreate',project:proj,provider:manager.provider,model:currentModel.id,effort,access,text:text.trim()})
    if(res?.id)onCreated(String(res.id))
    close()
   }catch(err){
    setError(errMsg(err))
    setSending(false)
   }
  }}>
   <label>Project
    <select required value={proj} onChange={e=>setProj(e.target.value)}>
     {s.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
   </label>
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
   <label>First message
    <textarea autoFocus required rows={4} maxLength={12000} value={text} onChange={e=>setText(e.target.value)} placeholder="Ask the manager to review the codebase, plan a change, or start a task."/>
   </label>
   {error&&<p className="warn chat-inline-err">{error}</p>}
   <button type="submit" className="primary full" disabled={!canSubmit}>
    {sending?<><Loader2 size={16} className="spin"/>Starting…</>:'Start session'}
   </button>
  </form>
 </Dialog>
}

export default function Chat({s,project,send}:{s:Snapshot;project:string;send:(b:object)=>Promise<any>}){
 const filtered=useMemo(()=>{
  const base=project?s.sessions.filter(x=>x.project===project):s.sessions
  return [...base].sort((a,b)=>b.updated-a.updated)
 },[s.sessions,project])

 const [selected,setSelected]=useState('')
 const [full,setFull]=useState<Session|null>(null)
 const [loadError,setLoadError]=useState('')
 const [actionError,setActionError]=useState('')
 const [showNew,setShowNew]=useState(false)

 const [editingTitle,setEditingTitle]=useState(false)
 const [titleDraft,setTitleDraft]=useState('')
 const [savingTitle,setSavingTitle]=useState(false)

 const [draft,setDraft]=useState('')
 const [sending,setSending]=useState(false)
 const [stopping,setStopping]=useState(false)
 const [nextModel,setNextModel]=useState('')
 const [nextEffort,setNextEffort]=useState('')

 const transcriptRef=useRef<HTMLDivElement>(null)
 const nearBottomRef=useRef(true)
 const prevProjectRef=useRef(project)
 const prevSessionRef=useRef('')

 useEffect(()=>{
  if(prevProjectRef.current!==project){
   prevProjectRef.current=project
   setSelected('')
   setFull(null)
   setEditingTitle(false)
   setActionError('')
   setLoadError('')
  }
 },[project])

 const info:SessionInfo|undefined=selected?filtered.find(x=>x.id===selected):undefined
 const activeSession:Session|null=full&&full.id===selected?full:null
 const headerData=info||activeSession
 const status=headerData?.status
 const updated=info?.updated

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
  if(selected&&prevSessionRef.current!==selected){
   nearBottomRef.current=true
   prevSessionRef.current=selected
  }
 },[selected])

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

 async function handleSend(){
  const text=draft.trim()
  if(!selected||!text||sending||status==='running')return
  setSending(true);setActionError('')
  nearBottomRef.current=true
  try{
   await send({action:'sessionSend',id:selected,text,model:nextModel||headerData?.model||'',effort:nextEffort||headerData?.effort||'medium'})
   setDraft('')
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
   setSelected('')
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
      onClick={()=>setSelected(item.id)}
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

    <div className="chat-composer">
     {actionError&&<p className="warn chat-inline-err">{actionError}</p>}
     <textarea
      className="chat-composer-input"
      rows={2}
      maxLength={12000}
      value={draft}
      placeholder="Message the manager… (Enter to send, Shift+Enter for newline)"
      onChange={e=>setDraft(e.target.value)}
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
       :<button type="button" className="primary chat-send-btn" disabled={!draft.trim()||sending} onClick={()=>void handleSend()}>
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
   close={()=>setShowNew(false)}
   onCreated={id=>{
    setSelected(id)
    nearBottomRef.current=true
   }}
  />}
 </div>
}
