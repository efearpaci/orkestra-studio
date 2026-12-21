'use client'
import {useEffect,useRef,useState,useCallback,useMemo,type Dispatch,type SetStateAction} from 'react'
import {
 Activity,
 ArrowLeft,
 ArrowRight,
 BarChart3,
 Brain,
 CheckCheck,
 ChevronDown,
 ChevronRight,
 Columns3,
 Folder,
 FolderOpen,
 GitCompareArrows,
 Inbox,
 Menu,
 MessagesSquare,
 Moon,
 Pause,
 Pin,
 Plus,
 Search,
 Settings as ProjectGearIcon,
 Settings2,
 SlidersHorizontal,
 SquarePen,
 Sun,
 Upload,
 WifiOff,
 Workflow,
 X,
} from 'lucide-react'
import type {Manager,Project,SessionInfo,Snapshot} from '../lib/types'
import {AUTH_REQUIRED_MESSAGE,active,api,label,model,providerIconKind,runEffort} from '../lib/view'
import {createRefreshThrottle} from '../lib/refreshThrottle'
import Timeline,{Provider} from '../lib/Timeline'
import {Dialog,Inspector,Launch,ProjectForm,ProjectSettingsDialog,type Draft} from '../lib/Dialogs'
import {projectSummaryLine} from '../lib/ProjectConfig'
import {Memory,Settings,Usage} from '../lib/Panels'
import RunGroups from '../lib/RunGroups'
import Analytics from '../lib/Analytics'
import Board from '../lib/Board'
import Compare from '../lib/Compare'
import Chat,{
 ChatRailHistory,
 applyProjectDefaultsToHome,
 applyUnscopedDraftChoice,
 createInitialHomeState,
 filterSessions,
 findUnscopedDraftConflict,
 hasMeaningfulDraft,
 modelLabel,
 resolveEffectiveHomeProject,
 stripProjectMeta,
 switchHomeProjectState,
 type HomeComposerState,
 type UnscopedDraftConflict,
} from '../lib/Chat'
import {GitHubPushDialog} from '../lib/GitHubPush'
import LiveRoster,{
 EXTERNAL_SCOPE,
 EXT_GROUP_PREFIX,
 buildScopeOptions,
 computeConnectionState,
 isPausedConfig,
 matchesProjectScope,
 projectLabelForRun,
 scopeLabel,
 type LiveRun,
} from '../lib/LiveRoster'

const CHAT_VIEW=9
const TOOL_INDICES=[1,2,3,4,5,6,7,8] as const
const SCOPED_PAGES=new Set([0,1,2,3,5,6])

const pages=[
 ['Activity',Activity],
 ['Runs',Workflow],
 ['Attention',Inbox],
 ['Compare',GitCompareArrows],
 ['Projects',Folder],
 ['Task board',Columns3],
 ['Analytics',BarChart3],
 ['Memory',Brain],
 ['Settings',Settings2],
 ['Chat',MessagesSquare],
] as const

const titles=[
 'Activity',
 'Runs',
 'Needs attention',
 'Compare runs',
 'Projects',
 'Task board',
 'Analytics',
 'Learning memory',
 'Settings',
 'Chat',
]

const UNKNOWN_PROJECT_KEY='__unknown__'
const EXPANDED_PROJECTS_KEY='expandedProjects'

function loadExpandedProjects():Record<string,boolean>{
 try{
  const raw=localStorage.getItem(EXPANDED_PROJECTS_KEY)
  if(!raw)return {}
  const parsed=JSON.parse(raw)
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {}
  const out:Record<string,boolean>={}
  for(const [k,v] of Object.entries(parsed)){
   if(typeof v==='boolean')out[k]=v
  }
  return out
 }catch{
  return {}
 }
}

function persistExpandedProjects(next:Record<string,boolean>){
 try{localStorage.setItem(EXPANDED_PROJECTS_KEY,JSON.stringify(next))}catch{}
}

export default function Studio(){
 const [s,update]=useState<Snapshot>()
 const [live,connect]=useState(false)
 const [lastSync,setLastSync]=useState(0)
 const [now,tick]=useState(()=>Date.now())
 // Default '/' to fresh New chat even when history exists.
 const [page,set]=useState<number>(CHAT_VIEW)
 const [activeChatId,setActiveChatId]=useState('')
 const [homeState,setHomeState]=useState<HomeComposerState>(()=>createInitialHomeState())
 const [sessionDrafts,setSessionDrafts]=useState<Record<string,string>>({})
 const [focusHomeKey,setFocusHomeKey]=useState(0)
 const [pendingDraftMove,setPendingDraftMove]=useState<UnscopedDraftConflict|null>(null)

 const [project,scope]=useState('')
 const [menu,open]=useState(false)
 const [draft,launch]=useState<Draft>()
 const [newProjectOrigin,setNewProjectOrigin]=useState<'sidebar'|'page'|null>(null)
 const [editingProjectId,setEditingProjectId]=useState('')
 const [expandedProjects,setExpandedProjects]=useState<Record<string,boolean>>({})
 const [detail,inspect]=useState('')
 const [search,find]=useState(false)
 const [q,query]=useState('')
 const [error,fail]=useState('')
 const [pair,compare]=useState('')
 const [ack,read]=useState<string[]>([])
 const [dark,theme]=useState(true)
 const [expanded,expand]=useState(false)
 const [toolsOpen,setToolsOpen]=useState(false)
 const [pushTarget,setPushTarget]=useState<{project:string;locked:boolean}|null>(null)

 const homeStateRef=useRef(homeState)
 homeStateRef.current=homeState
 const isExternalScope=project===EXTERNAL_SCOPE||project.startsWith(EXT_GROUP_PREFIX)
 const target=isExternalScope?'':project
 const targetRef=useRef(target)
 targetRef.current=target
 const projectsRef=useRef<Project[]>(s?.projects||[])
 projectsRef.current=s?.projects||[]
 const managersRef=useRef<Manager[]>(s?.managers||[])
 managersRef.current=s?.managers||[]

 const draftProjectIds=useMemo(()=>{
  const next:Record<string,boolean>={}
  if(homeState.draftsByProject){
   for(const [k,snap] of Object.entries(homeState.draftsByProject)){
    if(k&&snap.text.trim())next[k]=true
   }
  }
  if(s){
   const eff=resolveEffectiveHomeProject(homeState,target,s.projects)
   if(eff){
    if(homeState.text.trim())next[eff]=true
    else delete next[eff]
   }
  }
  return next
 },[homeState,target,s])

 const handleSetHomeState=useCallback<Dispatch<SetStateAction<HomeComposerState>>>(action=>{
  setHomeState(prev=>{
   const next=typeof action==='function'?action(prev):action
   homeStateRef.current=next
   return next
  })
 },[])

 const changeScope=useCallback((nextScope:string)=>{
  const prevTarget=targetRef.current
  const curProjects=projectsRef.current
  const hs=homeStateRef.current
  const nextIsExternal=nextScope===EXTERNAL_SCOPE||nextScope.startsWith(EXT_GROUP_PREFIX)
  const nextTarget=nextIsExternal?'':nextScope
  if(prevTarget!==nextTarget&&hasMeaningfulDraft(hs)&&!hs.project&&!hs.projectTouched){
   const prevKey=resolveEffectiveHomeProject(hs,prevTarget,curProjects)
   if(prevKey){
    const pinned={...hs,project:prevKey,projectTouched:true}
    homeStateRef.current=pinned
    setHomeState(pinned)
   }
  }
  targetRef.current=nextTarget
  scope(nextScope)
 },[])

 useEffect(()=>{
  const saved=loadExpandedProjects()
  if(Object.keys(saved).length>0){
   setExpandedProjects(prev=>({...saved,...prev}))
  }
 },[])

 useEffect(()=>{
  const saved=localStorage.getItem('theme')
  if(saved==='dark'||saved==='light'){
   theme(saved==='dark')
  }else{
   theme(true)
  }
 },[])
 useEffect(()=>{document.documentElement.dataset.theme=dark?'dark':'light'},[dark])

 const seq=useRef(0)
 const refresh=useCallback(async()=>{
  const id=++seq.current
  try{
   const data=await api()
   if(id===seq.current){
    update(data)
    setLastSync(Date.now())
    fail('')
   }
  }catch(e){
   if(id===seq.current)fail(e instanceof Error&&e.message===AUTH_REQUIRED_MESSAGE?e.message:'Studio lost connection. Retrying…')
  }
 },[])

 const go=useCallback((n:number)=>{
  set(n)
  open(false)
  find(false)
  inspect('')
  compare('')
  if((TOOL_INDICES as readonly number[]).includes(n))setToolsOpen(true)
  if(n!==CHAT_VIEW)window.scrollTo(0,0)
 },[])

 const openChat=useCallback((id:string)=>{
  setActiveChatId(id)
  set(CHAT_VIEW)
  open(false)
  find(false)
  inspect('')
  compare('')
 },[])

 const startNewChat=useCallback((scopedProjectId?:string,createdProject?:Project)=>{
  const curTarget=targetRef.current
  const curProjects=projectsRef.current
  const curManagers=managersRef.current
  const prev=homeStateRef.current
  const prevKey=resolveEffectiveHomeProject(prev,curTarget,curProjects)
  const prevOwner=prev.defaultsForProject!==undefined?prev.defaultsForProject:prevKey
  const targetKey=scopedProjectId
   ?scopedProjectId
   :curTarget&&curProjects.some(p=>p.id===curTarget)
    ?curTarget
    :curProjects.length===1
     ?curProjects[0].id
     :''

  if(prevOwner!==targetKey){
   const nextObj=createdProject&&createdProject.id===targetKey
    ?createdProject
    :curProjects.find(p=>p.id===targetKey)
     ||(prev.extraProject?.id===targetKey?prev.extraProject:undefined)
   const conflict=findUnscopedDraftConflict(prev,prevOwner,targetKey)
   if(conflict){
    setPendingDraftMove({
     toProjectId:targetKey,
     toProject:nextObj,
     fromText:conflict.fromText,
     existingText:conflict.existingText,
    })
    setActiveChatId('')
    setFocusHomeKey(k=>k+1)
    set(CHAT_VIEW)
    open(false)
    find(false)
    inspect('')
    compare('')
    return
   }
   const next=switchHomeProjectState(prev,prevOwner,targetKey,nextObj,curManagers,createdProject)
   homeStateRef.current=next
   setHomeState(next)
  }else if(prev.error||createdProject){
   const next={
    ...prev,
    error:'',
    ...(createdProject?{extraProject:stripProjectMeta(createdProject)}:{}),
   }
   homeStateRef.current=next
   setHomeState(next)
  }
  setActiveChatId('')
  setFocusHomeKey(k=>k+1)
  set(CHAT_VIEW)
  open(false)
  find(false)
  inspect('')
  compare('')
 },[])

 const selectProject=useCallback((projectId:string)=>{
  const activeSess=activeChatId?s?.sessions.find(x=>x.id===activeChatId):undefined
  if(page===CHAT_VIEW&&activeSess&&activeSess.project===projectId){
   open(false)
   find(false)
   inspect('')
   compare('')
   return
  }
  startNewChat(projectId)
 },[activeChatId,page,s,startNewChat])

 const toggleProjectRow=useCallback((id:string,currentlyOpen:boolean)=>{
  setExpandedProjects(prev=>{
   const next={...prev,[id]:!currentlyOpen}
   persistExpandedProjects(next)
   return next
  })
 },[])

 const handleChatDeleted=useCallback((id:string)=>{
  setSessionDrafts(prev=>{
   if(!(id in prev))return prev
   const next={...prev}
   delete next[id]
   return next
  })
  setActiveChatId(cur=>cur===id?'':cur)
 },[])

 const returnToChat=useCallback(()=>{
  set(CHAT_VIEW)
  open(false)
  find(false)
  inspect('')
  compare('')
  if(!activeChatId)setFocusHomeKey(k=>k+1)
 },[activeChatId])

 useEffect(()=>{
  let socket:WebSocket|undefined
  let t:ReturnType<typeof setTimeout>|undefined
  let ended=false
  const throttle=createRefreshThrottle(refresh,{
   intervalMs:400,
   isHidden:()=>document.hidden,
  })
  const onVisibility=()=>{
   if(!document.hidden)throttle.flush()
  }
  const start=()=>{
   const proto=location.protocol==='https:'?'wss://':'ws://'
   socket=new WebSocket(proto+location.host+'/live')
   socket.onopen=()=>connect(true)
   socket.onmessage=()=>throttle.trigger()
   socket.onerror=()=>{connect(false)}
   socket.onclose=()=>{
    connect(false)
    if(!ended)t=setTimeout(start,2300)
   }
  }
  const keys=(e:KeyboardEvent)=>{
   if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){
    e.preventDefault()
    query('')
    find(true)
   }
   if(e.key==='Escape')open(false)
  }
  start()
  throttle.flush()
  const poll=setInterval(()=>throttle.trigger(),12000)
  document.addEventListener('keydown',keys)
  document.addEventListener('visibilitychange',onVisibility)
  try{read(JSON.parse(localStorage.getItem('ack')||'[]'))}catch{}
  return()=>{
   ended=true
   throttle.dispose()
   if(t)clearTimeout(t)
   clearInterval(poll)
   socket?.close()
   document.removeEventListener('keydown',keys)
   document.removeEventListener('visibilitychange',onVisibility)
  }
 },[refresh])

 const hasActive=Boolean(
  s&&(s.runs.some(active)||s.sessions.some(x=>x.status==='running')),
 )

 useEffect(()=>{
  const interval=page===0||hasActive?1000:10000
  const id=setInterval(()=>tick(Date.now()),interval)
  return()=>clearInterval(id)
 },[page,hasActive])

 const send=useCallback(async(b:object)=>{
  const result=await api(b)
  await refresh()
  return result
 },[refresh])

 const scopeOptions=useMemo(
  ()=>s?buildScopeOptions(s.projects,s.runs as LiveRun[]):{managed:[],externalLabels:[]},
  [s],
 )

 const {sessionsByProject,unknownSessions}=useMemo(()=>{
  const byProj=new Map<string,SessionInfo[]>()
  const unknown:SessionInfo[]=[]
  if(!s)return {sessionsByProject:byProj,unknownSessions:unknown}
  const knownIds=new Set(s.projects.map(p=>p.id))
  for(const sess of s.sessions){
   if(knownIds.has(sess.project)){
    const list=byProj.get(sess.project)
    if(list)list.push(sess)
    else byProj.set(sess.project,[sess])
   }else{
    unknown.push(sess)
   }
  }
  return {sessionsByProject:byProj,unknownSessions:unknown}
 },[s])

 const matchedChats=useMemo(()=>{
  if(!s)return []
  const hits=filterSessions(s.sessions,s.projects,s.managers,q)
  return [...hits].sort((a,b)=>{
   if(Boolean(a.pinned)!==Boolean(b.pinned))return a.pinned?-1:1
   return b.updated-a.updated
  })
 },[s,q])

 if(!s)return <main className="loading"><img src="/icon.svg?v=04" width={40} height={40} alt=""/><span>{error||'Connecting to Orkestra…'}</span></main>

 const allRuns=s.runs as LiveRun[]
 const runs=allRuns.filter(r=>matchesProjectScope(r,project))
 const busy=runs.filter(active)
 const queued=busy.filter(r=>r.status==='queued')
 const running=busy.filter(r=>r.status==='running')
 const attention=runs.filter(r=>!ack.includes(r.id)&&(['failed','interrupted'].includes(r.status)||r.warn||(active(r)&&now-r.start>900000)))

 const globalBusy=allRuns.filter(active)
 const globalAttention=allRuns.filter(r=>!ack.includes(r.id)&&(['failed','interrupted'].includes(r.status)||r.warn||(active(r)&&now-r.start>900000)))
 const allWorking=s.sessions.filter(x=>x.status==='running').length
 const globalLiveTotal=globalBusy.length+allWorking

 const selectedProj=s.projects.find(p=>p.id===target)
 const editingProject=editingProjectId?s.projects.find(p=>p.id===editingProjectId):undefined
 const effectiveHomeProject=resolveEffectiveHomeProject(homeState,target,s.projects)
 const unknownHasActive=Boolean(page===CHAT_VIEW&&activeChatId&&unknownSessions.some(x=>x.id===activeChatId))
 const unknownOpen=unknownHasActive||(expandedProjects[UNKNOWN_PROJECT_KEY]??true)
 const working=s.sessions.filter(x=>x.status==='running'&&(!target||x.project===target)).length
 const paused=isPausedConfig(s.config)
 const conn=computeConnectionState({live,error,lastSync,now})
 const pinnedRuns=new Set(s.config.pinnedRuns||[])
 const pinRun=(id:string,pinned:boolean)=>{void send({action:'runPin',id,pinned}).catch(e=>fail(e instanceof Error?e.message:'Could not update pinned run.'))}
 const removeRun=async(id:string)=>{await send({action:'runRemove',id});inspect(cur=>cur===id?'':cur)}

 const trimmedQ=q.trim().toLowerCase()
 const matchedRuns=allRuns.filter(r=>[r.name,label(r),model(r),r.effort,r.status,projectLabelForRun(r,s.projects)].join(' ').toLowerCase().includes(trimmedQ))
 const matchedPages=[0,1,2,3,4,5,6,7,8].filter(i=>!trimmedQ||pages[i][0].toLowerCase().includes(trimmedQ)||titles[i].toLowerCase().includes(trimmedQ))
 const showNewChatInSearch=!trimmedQ||'new chat'.includes(trimmedQ)
 const visibleChats=trimmedQ?matchedChats.slice(0,16):matchedChats.slice(0,6)
 const visibleRuns=trimmedQ?matchedRuns.slice(0,16):matchedRuns.slice(0,5)
 const visiblePages=trimmedQ?matchedPages:[0,4,5,8]
 const hasAnySearchResult=showNewChatInSearch||visibleChats.length>0||visiblePages.length>0||visibleRuns.length>0

 const add=()=>launch({project:target})
 const addFor=(projectId:string)=>launch({project:projectId})
 const openManager=(sessionId:string)=>{openChat(sessionId)}
 const startManager=(projectId:string)=>{startNewChat(projectId)}

 const activeChatObj=activeChatId?s.sessions.find(x=>x.id===activeChatId):undefined
 const isChatView=page===CHAT_VIEW
 const isHomeChat=isChatView&&!activeChatId
 const mobileTitle=isHomeChat?'New chat':'Orkestra'
 const backLabel=activeChatObj
  ?(activeChatObj.title||'Untitled chat')
  :homeState.text.trim()
   ?'Back to draft'
   :'New chat'

 const overviewSummaryParts:string[]=[]
 if(running.length)overviewSummaryParts.push(`${running.length} running`)
 if(queued.length)overviewSummaryParts.push(`${queued.length} queued`)
 if(!isExternalScope&&working)overviewSummaryParts.push(`${working} ${working===1?'manager':'managers'}`)
 const overviewSummary=overviewSummaryParts.length?overviewSummaryParts.join(' · '):'Workspace idle'

 return <div className={'shell '+(menu?'opened':'')}>
 {menu&&<button className="shade" onClick={()=>open(false)} aria-label="Close navigation"/>}

 <aside className="sidebar" aria-label="Navigation">
  <div className="rail-brand-row">
   <button className="brand" onClick={()=>startNewChat()}>
    <img src="/icon.svg?v=04" width={22} height={22} alt=""/>
    <span>Orkestra</span>
   </button>
   <button
    type="button"
    className="rail-theme-btn"
    title={dark?'Switch to light mode':'Switch to dark mode'}
    aria-label={dark?'Switch to light mode':'Switch to dark mode'}
    onClick={()=>{localStorage.setItem('theme',dark?'light':'dark');theme(!dark)}}
   >
    {dark?<Sun size={15}/>:<Moon size={15}/>}
   </button>
   <button type="button" className="rail-close-btn" aria-label="Close menu" onClick={()=>open(false)}>
    <X size={16}/>
   </button>
  </div>

  <div className="rail-primary-actions">
   <button
    type="button"
    className={'rail-action-btn'+(isHomeChat?' is-active':'')}
    aria-current={isHomeChat?'page':undefined}
    onClick={()=>startNewChat()}
   >
    <SquarePen size={15}/>
    <span>New chat</span>
   </button>
   <button
    type="button"
    className="rail-action-btn rail-search-btn"
    onClick={()=>{open(false);query('');find(true)}}
   >
    <Search size={15}/>
    <span>Search</span>
    <kbd>⌘K</kbd>
   </button>
  </div>

  <div className="rail-history">
   <section className="rail-projects" aria-label="Projects">
    <div className="rail-section-head">
     <span className="rail-section-label">Projects</span>
     <button
      type="button"
      className="rail-section-add"
      aria-label="New project"
      title="New project"
      onClick={()=>setNewProjectOrigin('sidebar')}
     >
      <Plus size={14}/>
     </button>
    </div>

    {s.projects.length===0&&unknownSessions.length===0
     ?<p className="rail-projects-empty">No projects yet.</p>
     :<div className="rail-projects-list">
      {s.projects.map(p=>{
       const projSessions=sessionsByProject.get(p.id)||[]
       const hasActive=Boolean(isChatView&&activeChatId&&projSessions.some(x=>x.id===activeChatId))
       const isOpen=hasActive||(expandedProjects[p.id]??projSessions.length>0)
       const isCurrentHome=isHomeChat&&effectiveHomeProject===p.id
       const hasDraft=Boolean(draftProjectIds[p.id])
       const hasRunning=projSessions.some(x=>x.status==='running')
       return <div className="rail-project" key={p.id} data-project-id={p.id} data-expanded={isOpen?'true':'false'}>
        <div className={'rail-project-row'+(isCurrentHome?' is-active':'')}>
         <button
          type="button"
          className="rail-project-toggle"
          aria-expanded={isOpen}
          aria-label={`${isOpen?'Collapse':'Expand'} ${p.name}`}
          disabled={hasActive}
          title={hasActive?'Contains active chat':isOpen?`Collapse ${p.name}`:`Expand ${p.name}`}
          onClick={()=>toggleProjectRow(p.id,isOpen)}
         >
          {isOpen?<ChevronDown size={13}/>:<ChevronRight size={13}/>}
         </button>
         <button
          type="button"
          className="rail-project-main"
          title={p.path}
          aria-current={isCurrentHome?'true':undefined}
          onClick={()=>selectProject(p.id)}
         >
          <Folder size={14}/>
          <span className="rail-project-name">{p.name}</span>
          {hasRunning&&<span className="chat-dot chat-dot-running" aria-label="Running"/>}
          {!hasRunning&&hasDraft&&!isCurrentHome&&<span className="rail-draft-dot" aria-label="Saved draft" title="Saved draft"/>}
         </button>
         <div className="rail-project-actions">
          <button
           type="button"
           className="rail-project-act"
           aria-label={`New chat in ${p.name}`}
           title={`New chat in ${p.name}`}
           onClick={()=>startNewChat(p.id)}
          >
           <SquarePen size={13}/>
          </button>
          <button
           type="button"
           className="rail-project-act"
           aria-label={`Project settings for ${p.name}`}
           title={`Project settings for ${p.name}`}
           onClick={()=>setEditingProjectId(p.id)}
          >
           <ProjectGearIcon size={13}/>
          </button>
         </div>
        </div>
        {isOpen&&<div className="rail-project-chats">
         <ChatRailHistory
          sessions={projSessions}
          projects={s.projects}
          selected={isChatView?activeChatId:''}
          send={send}
          onSelect={openChat}
          flat
          emptyText="No chats yet."
          onDeleted={handleChatDeleted}
         />
        </div>}
       </div>
      })}

      {unknownSessions.length>0&&<div className="rail-project" data-project-id={UNKNOWN_PROJECT_KEY} data-expanded={unknownOpen?'true':'false'}>
       <div className="rail-project-row rail-project-row-unknown">
        <button
         type="button"
         className="rail-project-toggle"
         aria-expanded={unknownOpen}
         aria-label={`${unknownOpen?'Collapse':'Expand'} Unknown project`}
         disabled={unknownHasActive}
         onClick={()=>toggleProjectRow(UNKNOWN_PROJECT_KEY,unknownOpen)}
        >
         {unknownOpen?<ChevronDown size={13}/>:<ChevronRight size={13}/>}
        </button>
        <span className="rail-project-main rail-project-static">
         <Folder size={14}/>
         <span className="rail-project-name">Unknown project</span>
        </span>
       </div>
       {unknownOpen&&<div className="rail-project-chats">
        <ChatRailHistory
         sessions={unknownSessions}
         projects={s.projects}
         selected={isChatView?activeChatId:''}
         send={send}
         onSelect={openChat}
         flat
         onDeleted={handleChatDeleted}
        />
       </div>}
      </div>}
     </div>}
   </section>
  </div>

  <div className="rail-foot">
   {paused&&<button type="button" className="rail-status-note rail-status-warn" onClick={()=>go(0)}>
    <Pause size={13}/>
    <span>Dispatch paused</span>
   </button>}
   {!paused&&conn.kind!=='live'&&<button type="button" className={'rail-status-note '+(conn.kind==='offline'?'rail-status-err':'rail-status-warn')} title={conn.detail} onClick={()=>go(0)}>
    <WifiOff size={13}/>
    <span>{conn.label}</span>
   </button>}

   <button
    type="button"
    className={'rail-nav-btn'+(page===0?' selected':'')}
    aria-current={page===0?'page':undefined}
    onClick={()=>go(0)}
   >
    <Activity size={15}/>
    <span>Activity</span>
    {(globalLiveTotal>0||globalAttention.length>0)&&<span className="rail-badges">
     {globalLiveTotal>0&&<span className="rail-badge rail-badge-live" aria-label={`${globalLiveTotal} live`}>{globalLiveTotal}</span>}
     {globalAttention.length>0&&<span className="rail-badge rail-badge-attn" aria-label={`${globalAttention.length} needing attention`}>{globalAttention.length}</span>}
    </span>}
   </button>

   <button
    type="button"
    className="rail-nav-btn"
    aria-expanded={toolsOpen}
    onClick={()=>setToolsOpen(v=>!v)}
   >
    <SlidersHorizontal size={15}/>
    <span>Tools</span>
    <ChevronDown className={'rail-chev'+(toolsOpen?' is-open':'')}/>
   </button>

   {toolsOpen&&<div className="rail-tools-list" role="group" aria-label="Tools and settings">
    {TOOL_INDICES.map(i=>{
     const [name,Icon]=pages[i]
     return <button
      key={name}
      type="button"
      className={'rail-nav-btn'+(page===i?' selected':'')}
      aria-current={page===i?'page':undefined}
      onClick={()=>go(i)}
     >
      <Icon size={14}/>
      <span>{name}</span>
      {i===2&&globalAttention.length>0&&<span className="rail-badges"><span className="rail-badge rail-badge-attn">{globalAttention.length}</span></span>}
      {i===1&&globalBusy.length>0&&<span className="rail-badges"><span className="rail-badge rail-badge-live">{globalBusy.length}</span></span>}
     </button>
    })}
   </div>}
  </div>
 </aside>

 <main className={'desk'+(isChatView?' is-chat':'')}>
  {/* Single slim mobile bar (hidden on desktop) */}
  <div className="mobile-bar">
   <button type="button" className="icon" aria-label="Open menu" onClick={()=>open(true)}><Menu size={18}/></button>
   <span className="mobile-bar-title">{mobileTitle}</span>
   <button type="button" className="icon" aria-label="New chat" onClick={()=>startNewChat()}><SquarePen size={17}/></button>
  </div>

  {isChatView?<>{error===AUTH_REQUIRED_MESSAGE&&<p className="warn" role="alert" style={{margin:'8px 16px 0'}}>{error}</p>}<Chat
   s={s}
   project={target}
   send={send}
   initialSession={activeChatId}
   onSessionChange={setActiveChatId}
   onDraftConflict={setPendingDraftMove}
   homeState={homeState}
   setHomeState={handleSetHomeState}
   sessionDrafts={sessionDrafts}
   setSessionDrafts={setSessionDrafts}
   focusHomeKey={focusHomeKey}
   onOpenActivity={()=>go(0)}
   onOpenSettings={()=>go(8)}
   onOpenBoard={projectId=>{if(projectId)changeScope(projectId);go(5)}}
  /></>:<>
   <header className="page-bar">
    <div className="page-bar-left">
     <button type="button" className="back-chat-btn" onClick={returnToChat} title={`Return to ${backLabel}`}>
      <ArrowLeft size={15}/>
      <span>{backLabel}</span>
     </button>
    </div>
    <div className="page-bar-right">
     {SCOPED_PAGES.has(page)&&<div className="chooser" title={selectedProj?.path}>
      <Folder size={14}/>
      <span>{scopeLabel(project,s.projects)}</span>
      <ChevronDown size={13}/>
      <select aria-label="Project scope" value={project} onChange={e=>{
       const next=e.target.value
       changeScope(next)
       if((next===EXTERNAL_SCOPE||next.startsWith(EXT_GROUP_PREFIX))&&page===5)go(0)
      }}>
       <option value="">All projects</option>
       {scopeOptions.managed.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
       {page!==5&&<>
        <option value={EXTERNAL_SCOPE}>Imported runs (all)</option>
        {scopeOptions.externalLabels.length>0&&<optgroup label="Imported by project">
         {scopeOptions.externalLabels.map(lbl=><option key={lbl} value={EXT_GROUP_PREFIX+lbl}>{lbl}</option>)}
        </optgroup>}
       </>}
      </select>
     </div>}
    </div>
   </header>

   <div className="content">
    {error&&(page!==0||error===AUTH_REQUIRED_MESSAGE)&&<p className="warn" role="alert">{error}</p>}
    <div className="spread headline">
     <div>
      <h1>{titles[page]}</h1>
      {page===0&&<p className="headline-sub">{overviewSummary}{paused?' · dispatch paused':''}</p>}
     </div>
     <div className="headline-actions">
      {page===0&&<>
       <button className="secondary" onClick={()=>setNewProjectOrigin('page')}><FolderOpen size={15}/><span>Choose folder</span></button>
       {!isExternalScope&&s.projects.length>0&&<button className="secondary" onClick={()=>setPushTarget({project:target,locked:false})}><Upload size={15}/><span>Push to GitHub</span></button>}
       <button className="primary" onClick={add}><Plus size={15}/><span>New run</span></button>
      </>}
      {page===4&&<button className="primary" onClick={()=>setNewProjectOrigin('page')}><FolderOpen size={15}/><span>Choose folder</span></button>}
      {page!==0&&page!==4&&page!==7&&page!==8&&<button className="primary" onClick={add}><Plus size={15}/><span>New run</span></button>}
     </div>
    </div>

    {page===0&&<>
     <LiveRoster
      s={s}
      runs={runs}
      scope={project}
      live={live}
      error={error}
      lastSync={lastSync}
      now={now}
      inspect={inspect}
      stopRun={async id=>{await send({action:'cancel',id})}}
      stopManager={async id=>{await send({action:'sessionStop',id})}}
      openManager={openManager}
      startManager={startManager}
      newRun={addFor}
      connectFolder={()=>setNewProjectOrigin('page')}
      togglePause={async nextPaused=>{await send({action:'queuePause',paused:nextPaused})}}
     />
     <button className="mapToggle" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
      <Workflow size={16}/><span>Execution map</span><ChevronDown size={15}/>
     </button>
     {expanded&&<Timeline key={project} runs={runs} inspect={inspect} launch={add} manager={returnToChat}/>}
     <div className="lower">
      <RunGroups runs={runs} inspect={inspect} projects={s.projects} pinned={pinnedRuns} onPin={pinRun} onRemove={removeRun} more={()=>go(1)}/>
      <Usage s={s} refresh={()=>void send({action:'refresh'})}/>
     </div>
    </>}

    {page===1&&<RunGroups projects={s.projects} runs={runs} inspect={inspect} pinned={pinnedRuns} onPin={pinRun} onRemove={removeRun}/>}

    {page===2&&<>
     <div className="spread sub">
      <span>Failures, warnings and runs open for over 15 minutes</span>
      <button className="textbtn" onClick={()=>{
       const ids=attention.length?[...ack,...attention.map(r=>r.id)]:[]
       read(ids)
       localStorage.setItem('ack',JSON.stringify(ids))
      }}><CheckCheck/>{attention.length?'Acknowledge all':'Show acknowledged'}</button>
     </div>
     <RunGroups projects={s.projects} runs={attention} inspect={inspect} pinned={pinnedRuns} onPin={pinRun} onRemove={removeRun}/>
    </>}

    {page===3&&<Compare runs={runs} initial={pair}/>}

    {page===4&&<section className="surface projects">
     <div className="spread">
      <div>
       <h2>Managed folders</h2>
       <p className="quiet">New workers run in these folders. Imported CLI runs are read-only and grouped by project label.</p>
      </div>
      <button className="secondary" onClick={()=>setNewProjectOrigin('page')}><FolderOpen size={15}/><span>Choose folder</span></button>
     </div>
     {s.projects.length===0&&<p className="quiet" style={{padding:'14px 0',borderTop:'1px solid var(--line)'}}>No projects yet. Choose a folder or create an empty workspace to get started.</p>}
     {s.projects.map(p=>{
      const summary=projectSummaryLine(p)
      return <article key={p.id}>
       <Folder/>
       <div>
        <b>{p.name}</b>
        <small className="path">{p.path}</small>
        <small>{s.tasks.filter(t=>t.project===p.id).length} tasks · {s.runs.filter(r=>r.project===p.id).length} runs · {summary}</small>
       </div>
       <div className="project-card-actions">
        <button className="secondary" onClick={()=>setEditingProjectId(p.id)}><ProjectGearIcon size={14}/><span>Settings</span></button>
        <button className="secondary" onClick={()=>setPushTarget({project:p.id,locked:true})}><Upload size={14}/><span>Push to GitHub</span></button>
        <button className="secondary" onClick={()=>startNewChat(p.id)}>Chat</button>
        <button className="secondary" onClick={()=>{changeScope(p.id);go(5)}}>Board</button>
        <button className="textbtn" onClick={()=>{changeScope(p.id);go(0)}}>Activity <ArrowRight/></button>
       </div>
      </article>
     })}
    </section>}

    {page===5&&<Board tasks={s.tasks} projects={s.projects} runs={s.runs} project={target} save={async t=>{await send({...t,action:'task'})}} remove={async id=>{await send({action:'deleteTask',id})}} launch={task=>launch({task})} inspect={inspect}/>}
    {page===6&&<Analytics runs={runs} projects={s.projects} astra={s.astra} inspect={inspect}/>}
    {page===7&&<Memory s={s}/>}
    {page===8&&<Settings s={s} save={send}/>}
   </div>
  </>}
 </main>

 {search&&<Dialog title="Search" close={()=>find(false)}>
  <div className="searchbox">
   <Search size={15}/>
   <input
    autoFocus
    data-autofocus
    placeholder="Search chats, runs, projects, and pages"
    value={q}
    onChange={e=>query(e.target.value)}
   />
   {q&&<button type="button" className="search-clear-btn" aria-label="Clear search" onClick={()=>query('')}>
    <X size={14}/>
   </button>}
  </div>
  <div className="commands">
   {showNewChatInSearch&&<button type="button" onClick={()=>startNewChat()}>
    <SquarePen size={15}/>
    <span>New chat</span>
   </button>}

   {visibleChats.length>0&&<>
    <div className="cmd-group-label">Chats</div>
    {visibleChats.map(c=>{
     const pName=s.projects.find(p=>p.id===c.project)?.name||'Project'
     const mName=modelLabel(s.managers,c.provider,c.model)
     return <button key={c.id} type="button" onClick={()=>openChat(c.id)}>
      {c.pinned?<Pin size={14}/>:(c.status==='running'||c.status==='failed')?<span className={'chat-dot chat-dot-'+c.status}/>:<MessagesSquare size={14}/>}
      <span>{c.title||'Untitled chat'}</span>
      <small>{pName} · {mName}</small>
     </button>
    })}
   </>}

   {visiblePages.length>0&&<>
    <div className="cmd-group-label">Pages</div>
    {visiblePages.map(i=>{
     const [n,I]=pages[i]
     return <button key={i} type="button" onClick={()=>go(i)}>
      <I size={15}/>
      <span>{n}</span>
     </button>
    })}
   </>}

   {visibleRuns.length>0&&<>
    <div className="cmd-group-label">Runs</div>
    {visibleRuns.map(r=><button key={r.id} type="button" onClick={()=>{find(false);inspect(r.id)}}>
     <Provider kind={providerIconKind(r)}/>
     <span>{label(r)}</span>
     <small>{projectLabelForRun(r,s.projects)} · {model(r)} {runEffort(r)}</small>
    </button>)}
   </>}

   {!hasAnySearchResult&&<p className="quiet" style={{padding:'12px 10px'}}>No matching chats, runs, or pages.</p>}
  </div>
 </Dialog>}

 {newProjectOrigin&&<ProjectForm managers={s.managers} send={send} close={()=>setNewProjectOrigin(null)} onSelected={p=>{
  const fromSidebar=newProjectOrigin==='sidebar'
  setNewProjectOrigin(null)
  if(p?.id){
   changeScope(p.id)
   setExpandedProjects(prev=>{
    if(p.id in prev)return prev
    const next={...prev,[p.id]:false}
    persistExpandedProjects(next)
    return next
   })
   if(fromSidebar){
    startNewChat(p.id,p)
   }
  }
 }}/>}

 {editingProject&&<ProjectSettingsDialog
  key={editingProject.id}
  project={editingProject}
  managers={s.managers}
  send={send}
  close={()=>setEditingProjectId('')}
  onSaved={updated=>{
   const prev=homeStateRef.current
   const curProjects=projectsRef.current
   const curManagers=managersRef.current
   const eff=resolveEffectiveHomeProject(prev,targetRef.current,curProjects)
   if(eff===updated.id&&!prev.text.trim()){
    const next=applyProjectDefaultsToHome(prev,updated,curManagers)
    homeStateRef.current=next
    setHomeState(next)
    return
   }
   let changed=false
   let next=prev
   if(prev.extraProject?.id===updated.id){
    next={...next,extraProject:stripProjectMeta(updated)}
    changed=true
   }
   const saved=next.draftsByProject?.[updated.id]
   if(eff!==updated.id&&saved&&!saved.text.trim()){
    const drafts={...next.draftsByProject}
    delete drafts[updated.id]
    next={...next,draftsByProject:drafts}
    changed=true
   }
   if(changed){
    homeStateRef.current=next
    setHomeState(next)
   }
  }}
 />}

 {pendingDraftMove&&<Dialog title="Switch project draft?" close={()=>setPendingDraftMove(null)}>
  <div className="stack">
   <p className="quiet">
    <b>{pendingDraftMove.toProject?.name||s.projects.find(p=>p.id===pendingDraftMove.toProjectId)?.name||'This project'}</b> already has an unsent draft. Choose which draft to open without losing your text.
   </p>
   <div className="project-draft-choice">
    <div className="project-draft-preview">
     <small>Saved draft in {pendingDraftMove.toProject?.name||s.projects.find(p=>p.id===pendingDraftMove.toProjectId)?.name||'project'}</small>
     <p>{pendingDraftMove.existingText.slice(0,140)}{pendingDraftMove.existingText.length>140?'…':''}</p>
    </div>
    <div className="project-draft-preview">
     <small>Current unscoped draft</small>
     <p>{pendingDraftMove.fromText.slice(0,140)}{pendingDraftMove.fromText.length>140?'…':''}</p>
    </div>
   </div>
   <div className="row" style={{justifyContent:'flex-end',flexWrap:'wrap'}}>
    <button type="button" className="secondary" onClick={()=>setPendingDraftMove(null)}>Cancel</button>
    <button type="button" className="secondary" onClick={()=>{
     const m=pendingDraftMove
     const nextObj=m.toProject||projectsRef.current.find(p=>p.id===m.toProjectId)
     const next=applyUnscopedDraftChoice(homeStateRef.current,m.toProjectId,nextObj,managersRef.current,'current',m.toProject)
     homeStateRef.current=next
     setHomeState(next)
     setFocusHomeKey(k=>k+1)
     setPendingDraftMove(null)
    }}>Use current draft</button>
    <button type="button" className="primary" onClick={()=>{
     const m=pendingDraftMove
     const nextObj=m.toProject||projectsRef.current.find(p=>p.id===m.toProjectId)
     const next=applyUnscopedDraftChoice(homeStateRef.current,m.toProjectId,nextObj,managersRef.current,'saved',m.toProject)
     homeStateRef.current=next
     setHomeState(next)
     setFocusHomeKey(k=>k+1)
     setPendingDraftMove(null)
    }}>Open saved draft</button>
   </div>
  </div>
 </Dialog>}

 {draft&&<Launch draft={draft} s={s} send={send} onSelectProject={id=>{if(id)changeScope(id)}} close={()=>launch(undefined)} submit={async b=>{
  const result=await send(b)
  launch(undefined)
  if(b.project)changeScope(b.project)
  go(0)
  if(result?.id)inspect(result.id)
 }}/>}

 {detail&&<Inspector key={detail} id={detail} s={s} close={()=>inspect('')} retry={run=>{inspect('');launch({run})}} stop={id=>send({action:'cancel',id})} inspect={inspect} compare={()=>{changeScope('');go(3);compare(detail)}}/>}
 {pushTarget&&<GitHubPushDialog
  key={pushTarget.project||'all'}
  projects={s.projects}
  initialProject={pushTarget.project}
  locked={pushTarget.locked}
  send={api}
  close={()=>setPushTarget(null)}
 />}
 </div>
}
