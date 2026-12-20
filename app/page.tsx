'use client'
import {useEffect,useRef,useState,useCallback,useMemo} from 'react'
import {
 Activity,
 ArrowLeft,
 ArrowRight,
 BarChart3,
 Brain,
 CheckCheck,
 ChevronDown,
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
 Settings2,
 SlidersHorizontal,
 SquarePen,
 Sun,
 Upload,
 WifiOff,
 Workflow,
 X,
} from 'lucide-react'
import type {Snapshot} from '../lib/types'
import {active,api,cap,label,model} from '../lib/view'
import Timeline,{Provider} from '../lib/Timeline'
import {Dialog,Inspector,Launch,ProjectForm,type Draft} from '../lib/Dialogs'
import {Memory,Settings,Usage} from '../lib/Panels'
import RunGroups from '../lib/RunGroups'
import Analytics from '../lib/Analytics'
import Board from '../lib/Board'
import Compare from '../lib/Compare'
import Chat,{
 ChatRailHistory,
 createInitialHomeState,
 filterSessions,
 modelLabel,
 type HomeComposerState,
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

 const [project,scope]=useState('')
 const [menu,open]=useState(false)
 const [draft,launch]=useState<Draft>()
 const [newProject,create]=useState(false)
 const [detail,inspect]=useState('')
 const [search,find]=useState(false)
 const [q,query]=useState('')
 const [error,fail]=useState('')
 const [pair,compare]=useState('')
 const [ack,read]=useState<string[]>([])
 const [dark,theme]=useState(false)
 const [expanded,expand]=useState(false)
 const [toolsOpen,setToolsOpen]=useState(false)
 const [pushTarget,setPushTarget]=useState<{project:string;locked:boolean}|null>(null)

 useEffect(()=>{
  const saved=localStorage.getItem('theme')
  if(saved==='dark'||saved==='light'){
   theme(saved==='dark')
  }else if(typeof window!=='undefined'&&window.matchMedia?.('(prefers-color-scheme: dark)').matches){
   theme(true)
  }else{
   theme(false)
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
  }catch{
   if(id===seq.current)fail('Studio lost connection. Retrying…')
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

 const startNewChat=useCallback((scopedProjectId?:string)=>{
  setActiveChatId('')
  if(scopedProjectId){
   setHomeState(prev=>({...prev,project:scopedProjectId,projectTouched:true,error:''}))
  }
  setFocusHomeKey(k=>k+1)
  set(CHAT_VIEW)
  open(false)
  find(false)
  inspect('')
  compare('')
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
  const start=()=>{
   const proto=location.protocol==='https:'?'wss://':'ws://'
   socket=new WebSocket(proto+location.host+'/live')
   socket.onopen=()=>connect(true)
   socket.onmessage=()=>void refresh()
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
  void refresh()
  const poll=setInterval(refresh,12000)
  document.addEventListener('keydown',keys)
  try{read(JSON.parse(localStorage.getItem('ack')||'[]'))}catch{}
  return()=>{
   ended=true
   if(t)clearTimeout(t)
   clearInterval(poll)
   socket?.close()
   document.removeEventListener('keydown',keys)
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

 const isExternalScope=project===EXTERNAL_SCOPE||project.startsWith(EXT_GROUP_PREFIX)
 const target=isExternalScope?'':project
 const selectedProj=s.projects.find(p=>p.id===target)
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
   <ChatRailHistory
    sessions={s.sessions}
    projects={s.projects}
    selected={isChatView?activeChatId:''}
    send={send}
    onSelect={openChat}
    onDeleted={id=>{
     setSessionDrafts(prev=>{
      if(!(id in prev))return prev
      const next={...prev}
      delete next[id]
      return next
     })
     if(activeChatId===id)setActiveChatId('')
    }}
   />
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

  {isChatView?<Chat
   s={s}
   project={target}
   send={send}
   initialSession={activeChatId}
   onSessionChange={setActiveChatId}
   homeState={homeState}
   setHomeState={setHomeState}
   sessionDrafts={sessionDrafts}
   setSessionDrafts={setSessionDrafts}
   focusHomeKey={focusHomeKey}
   onOpenActivity={()=>go(0)}
   onOpenSettings={()=>go(8)}
   onOpenBoard={projectId=>{if(projectId)scope(projectId);go(5)}}
  />:<>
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
       scope(next)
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
    {error&&page!==0&&<p className="warn" role="alert">{error}</p>}
    <div className="spread headline">
     <div>
      <h1>{titles[page]}</h1>
      {page===0&&<p className="headline-sub">{overviewSummary}{paused?' · dispatch paused':''}</p>}
     </div>
     <div className="headline-actions">
      {page===0&&<>
       <button className="secondary" onClick={()=>create(true)}><FolderOpen size={15}/><span>Choose folder</span></button>
       {!isExternalScope&&s.projects.length>0&&<button className="secondary" onClick={()=>setPushTarget({project:target,locked:false})}><Upload size={15}/><span>Push to GitHub</span></button>}
       <button className="primary" onClick={add}><Plus size={15}/><span>New run</span></button>
      </>}
      {page===4&&<button className="primary" onClick={()=>create(true)}><FolderOpen size={15}/><span>Choose folder</span></button>}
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
      connectFolder={()=>create(true)}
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
      <button className="secondary" onClick={()=>create(true)}><FolderOpen size={15}/><span>Choose folder</span></button>
     </div>
     {s.projects.map(p=><article key={p.id}>
      <Folder/>
      <div>
       <b>{p.name}</b>
       <small className="path">{p.path}</small>
       <small>{s.tasks.filter(t=>t.project===p.id).length} tasks · {s.runs.filter(r=>r.project===p.id).length} runs</small>
      </div>
      <button className="secondary" onClick={()=>setPushTarget({project:p.id,locked:true})}><Upload size={14}/><span>Push to GitHub</span></button>
      <button className="secondary" onClick={()=>startNewChat(p.id)}>Chat</button>
      <button className="secondary" onClick={()=>{scope(p.id);go(5)}}>Board</button>
      <button className="textbtn" onClick={()=>{scope(p.id);go(0)}}>Activity <ArrowRight/></button>
     </article>)}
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
     <Provider kind={r.model}/>
     <span>{label(r)}</span>
     <small>{projectLabelForRun(r,s.projects)} · {model(r)} {cap(r.effort)}</small>
    </button>)}
   </>}

   {!hasAnySearchResult&&<p className="quiet" style={{padding:'12px 10px'}}>No matching chats, runs, or pages.</p>}
  </div>
 </Dialog>}

 {newProject&&<ProjectForm send={send} close={()=>create(false)} onSelected={p=>{if(p?.id)scope(p.id);create(false)}}/>}

 {draft&&<Launch draft={draft} s={s} send={send} onSelectProject={id=>{if(id)scope(id)}} close={()=>launch(undefined)} submit={async b=>{
  const result=await send(b)
  launch(undefined)
  if(b.project)scope(b.project)
  go(0)
  if(result?.id)inspect(result.id)
 }}/>}

 {detail&&<Inspector key={detail} id={detail} s={s} close={()=>inspect('')} retry={run=>{inspect('');launch({run})}} stop={id=>send({action:'cancel',id})} inspect={inspect} compare={()=>{scope('');go(3);compare(detail)}}/>}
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
