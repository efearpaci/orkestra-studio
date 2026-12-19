'use client'
import {useEffect,useRef,useState,useCallback,useMemo} from 'react'
import {
 Moon,
 Sun,
 Activity,
 BarChart3,
 Brain,
 ChevronDown,
 ChevronRight,
 Columns3,
 Folder,
 FolderOpen,
 GitCompareArrows,
 Inbox,
 LayoutDashboard,
 Menu,
 Plus,
 Search,
 Settings2,
 Workflow,
 ArrowRight,
 Monitor,
 CheckCheck,
 MessagesSquare,
 Pause,
 Upload,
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
import Chat from '../lib/Chat'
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

const pages=[
 ['Overview',LayoutDashboard],
 ['Runs',Activity],
 ['Attention',Inbox],
 ['Compare',GitCompareArrows],
 ['Projects',Folder],
 ['Task board',Columns3],
 ['Analytics',BarChart3],
 ['Memory',Brain],
 ['Settings',Settings2],
 ['Managers',MessagesSquare],
] as const

const titles=[
 'Overview',
 'Runs',
 'Needs attention',
 'Compare runs',
 'Projects',
 'Task board',
 'Analytics',
 'Learning memory',
 'Settings',
 'Manager sessions',
]

export default function Studio(){
 const [s,update]=useState<Snapshot>()
 const [live,connect]=useState(false)
 const [lastSync,setLastSync]=useState(0)
 const [now,tick]=useState(()=>Date.now())
 const [page,set]=useState(0)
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
 const [dark,theme]=useState(true)
 const [expanded,expand]=useState(false)
 const [more,tools]=useState(false)
 const [targetSession,setTargetSession]=useState('')
 const [startNewKey,setStartNewKey]=useState(0)
 const [pushTarget,setPushTarget]=useState<{project:string;locked:boolean}|null>(null)

 useEffect(()=>{
  theme(localStorage.getItem('theme')!=='light')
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

 function go(n:number,opts?:{keepSession?:boolean;keepNewManager?:boolean}){
  set(n)
  open(false)
  find(false)
  inspect('')
  compare('')
  if(n!==9||!opts?.keepSession)setTargetSession('')
  if(n!==9||!opts?.keepNewManager)setStartNewKey(0)
  window.scrollTo(0,0)
 }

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

 if(!s)return <main className="loading"><img src="/icon.svg?v=04" width={48} height={48} alt=""/><span>{error||'Connecting to Orkestra…'}</span></main>

 const allRuns=s.runs as LiveRun[]
 const runs=allRuns.filter(r=>matchesProjectScope(r,project))
 const busy=runs.filter(active)
 const queued=busy.filter(r=>r.status==='queued')
 const running=busy.filter(r=>r.status==='running')
 const attention=runs.filter(r=>!ack.includes(r.id)&&(['failed','interrupted'].includes(r.status)||r.warn||(active(r)&&now-r.start>900000)))
 const isExternalScope=project===EXTERNAL_SCOPE||project.startsWith(EXT_GROUP_PREFIX)
 const target=isExternalScope?'':project
 const selectedProj=s.projects.find(p=>p.id===target)
 const working=s.sessions.filter(x=>x.status==='running'&&(!target||x.project===target)).length
 const allWorking=s.sessions.filter(x=>x.status==='running').length
 const paused=isPausedConfig(s.config)
 const conn=computeConnectionState({live,error,lastSync,now})
 const pinnedRuns=new Set(s.config.pinnedRuns||[])
 const pinRun=(id:string,pinned:boolean)=>{void send({action:'runPin',id,pinned}).catch(e=>fail(e instanceof Error?e.message:'Could not update pinned run.'))}
 const removeRun=async(id:string)=>{await send({action:'runRemove',id});inspect(cur=>cur===id?'':cur)}
 const matched=allRuns.filter(r=>[r.name,label(r),model(r),r.effort,r.status,projectLabelForRun(r,s.projects)].join(' ').toLowerCase().includes(q.toLowerCase()))

 const add=()=>launch({project:target})
 const addFor=(projectId:string)=>launch({project:projectId})
 const manage=()=>go(9)
 const openManager=(sessionId:string,projectId:string)=>{
  if(project&&project!==projectId)scope(projectId)
  setTargetSession(sessionId)
  go(9,{keepSession:true})
 }
 const startManager=(projectId:string)=>{
  if(projectId&&project!==projectId)scope(projectId)
  setTargetSession('')
  setStartNewKey(k=>k+1)
  go(9,{keepNewManager:true})
 }

 const overviewSummaryParts:string[]=[]
 if(running.length)overviewSummaryParts.push(`${running.length} running`)
 if(queued.length)overviewSummaryParts.push(`${queued.length} queued`)
 if(!isExternalScope&&working)overviewSummaryParts.push(`${working} ${working===1?'manager':'managers'}`)
 const overviewSummary=overviewSummaryParts.length?overviewSummaryParts.join(' · '):'Workspace idle'

 return <div className={'shell '+(menu?'opened':'')}>
 {menu&&<button className="shade" onClick={()=>open(false)} aria-label="Close menu"/>}
 <aside className="sidebar">
  <button className="brand" onClick={()=>go(0)}><img src="/icon.svg?v=04" width={30} height={30} alt=""/>Orkestra<span>Studio</span></button>
  <nav aria-label="Main navigation">{[0,9,1,2,4,5,3,6,7,8].map(i=>{
   const [name,Icon]=pages[i]
   return <div key={name}>
    {i===3&&<button aria-expanded={more} onClick={()=>tools(!more)}><ChevronDown/>{more?'Fewer tools':'More tools'}</button>}
    {(![3,6,7].includes(i)||more||page===i)&&<button className={i===page?'selected':''} aria-current={i===page?'page':undefined} onClick={()=>go(i)}>
     <Icon/>
     <span>{name}</span>
     {i===2&&!!attention.length&&<b>{attention.length}</b>}
     {i===1&&!!busy.length&&<em>{busy.length}</em>}
     {i===9&&!!allWorking&&<em>{allWorking}</em>}
    </button>}
   </div>
  })}</nav>
  <div className="sidefoot">
   {paused&&<button className="side-paused" onClick={()=>go(0)}><Pause size={13}/><span>Dispatch paused</span></button>}
   <button className="agent" onClick={manage}>
    <Provider kind="astra"/>
    <div><b>Manager chat</b><small>{allWorking?allWorking+' working':s.sessions.length+' sessions'}</small></div>
    <ChevronRight size={15}/>
   </button>
   <span className="machine"><Monitor size={13}/>Local workspace</span>
  </div>
 </aside>

 <main className="desk">
  <header className="topbar">
   <button className="icon mobile" aria-label="Open menu" onClick={()=>open(true)}><Menu/></button>
   <div className="chooser" title={selectedProj?.path}>
    <Folder size={15}/>
    <span>{scopeLabel(project,s.projects)}</span>
    <ChevronDown size={14}/>
    <select aria-label="Project scope" value={project} onChange={e=>{
     const next=e.target.value
     scope(next)
     if([4,7,8].includes(page)||((next===EXTERNAL_SCOPE||next.startsWith(EXT_GROUP_PREFIX))&&page===5))go(0)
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
   </div>

   <div className="right">
    <button className="icon" title={dark?'Light mode':'Dark mode'} aria-label={dark?'Light mode':'Dark mode'} onClick={()=>{localStorage.setItem('theme',dark?'light':'dark');theme(!dark)}}>{dark?<Sun/>:<Moon/>}</button>
    <button className="quick" onClick={()=>{query('');find(true)}}><Search size={15}/><span>Search</span><kbd>⌘ K</kbd></button>
    <span className={'online online-'+conn.kind} title={conn.detail} aria-label={`Connection status: ${conn.label}. ${conn.detail}`}><i/>{conn.label}</span>
   </div>
  </header>

  <div className="content">
   {error&&page!==0&&<p className="warn">{error}</p>}
   <div className="spread headline">
    <div>
     <h1>{titles[page]}</h1>
     {page===0&&<p className="headline-sub">{overviewSummary}{paused?' · dispatch paused':''}</p>}
    </div>
    <div className="headline-actions">
     {page===0&&<>
      <button className="secondary" onClick={()=>create(true)}><FolderOpen size={15}/><span>Choose folder</span></button>
      {!isExternalScope&&s.projects.length>0&&<button className="secondary" onClick={()=>setPushTarget({project:target,locked:false})}><Upload size={15}/><span>Push to GitHub</span></button>}
      <button className="secondary" onClick={()=>startManager(target)}><MessagesSquare size={15}/><span>Start manager</span></button>
      <button className="primary" onClick={add}><Plus size={15}/><span>New run</span></button>
     </>}
     {page===4&&<button className="primary" onClick={()=>create(true)}><FolderOpen size={15}/><span>Choose folder</span></button>}
     {page!==0&&page!==4&&page!==7&&page!==8&&page!==9&&<button className="primary" onClick={add}><Plus size={15}/><span>New run</span></button>}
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
    {expanded&&<Timeline key={project} runs={runs} inspect={inspect} launch={add} manager={manage}/>}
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
      <small>{s.tasks.filter(t=>t.project===p.id).length} tasks · {s.runs.filter(t=>t.project===p.id).length} runs</small>
     </div>
     <button className="secondary" onClick={()=>setPushTarget({project:p.id,locked:true})}><Upload size={14}/><span>Push to GitHub</span></button>
     <button className="secondary" onClick={()=>{scope(p.id);go(5)}}>Board</button>
     <button className="textbtn" onClick={()=>{scope(p.id);go(0)}}>Open <ArrowRight/></button>
    </article>)}
   </section>}

   {page===5&&<Board tasks={s.tasks} projects={s.projects} runs={s.runs} project={target} save={async t=>{await send({...t,action:'task'})}} remove={async id=>{await send({action:'deleteTask',id})}} launch={task=>launch({task})} inspect={inspect}/>}
   {page===6&&<Analytics runs={runs} projects={s.projects} astra={s.astra} inspect={inspect}/>}
   {page===7&&<Memory s={s}/>}
   {page===8&&<Settings s={s} save={send}/>}
   {page===9&&<Chat s={s} project={target} send={send} onSelectProject={id=>{if(id)scope(id)}} initialSession={targetSession} onSessionChange={setTargetSession} startNewKey={startNewKey}/>}
  </div>
 </main>

 {search&&<Dialog title="Find a run or page" close={()=>find(false)}>
  <div className="searchbox"><Search/><input autoFocus data-autofocus placeholder="Search runs, projects, models and pages" value={q} onChange={e=>query(e.target.value)}/></div>
  <div className="commands">
   {pages.map(([n,I],i)=>n.toLowerCase().includes(q.toLowerCase())&&<button key={i} onClick={()=>go(i)}><I/>{n}</button>)}
   {matched.slice(0,25).map(r=><button key={r.id} onClick={()=>{find(false);inspect(r.id)}}><Provider kind={r.model}/><span>{label(r)}</span><small>{projectLabelForRun(r,s.projects)} · {model(r)} {cap(r.effort)}</small></button>)}
   {!matched.length&&!pages.some(([n])=>n.toLowerCase().includes(q.toLowerCase()))&&<p className="quiet">No results</p>}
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
