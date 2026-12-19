'use client'
import {useEffect,useRef,useState,useCallback} from 'react'
import {Moon,Sun,Activity,BarChart3,PanelLeft,Brain,ChevronDown,ChevronRight,Columns3,Folder,GitCompareArrows,Inbox,LayoutDashboard,Menu,Plus,Search,Settings2,Terminal,Workflow,X,ArrowRight,Monitor,CheckCheck,MessagesSquare} from 'lucide-react'
import type {Snapshot,Run,Task} from '../lib/types'
import {active,api,cap,compact,label,model,fmt} from '../lib/view'
import Timeline,{Provider} from '../lib/Timeline'
import {Dialog,Inspector,Launch,ProjectForm,type Draft} from '../lib/Dialogs'
import {Memory,Runs,Settings,Usage} from '../lib/Panels'
import Analytics from '../lib/Analytics'
import Board from '../lib/Board'
import Compare from '../lib/Compare'
import Chat from '../lib/Chat'

const pages=[
 ['Overview',LayoutDashboard],['Runs',Activity],['Attention',Inbox],['Compare',GitCompareArrows],
 ['Projects',Folder],['Task board',Columns3],['Analytics',BarChart3],['Memory',Brain],['Settings',Settings2],['Managers',MessagesSquare]
] as const
const titles=['Overview','Runs','Needs attention','Compare runs','Projects','Task board','Analytics','Learning memory','Settings','Manager sessions']
export default function Studio(){
 const [s,update]=useState<Snapshot>(),[live,connect]=useState(false),[page,set]=useState(0),[project,scope]=useState('')
 const [menu,open]=useState(false),[draft,launch]=useState<Draft>(),[newProject,create]=useState(false),[detail,inspect]=useState(''),[search,find]=useState(false),[q,query]=useState(''),[error,fail]=useState(''),[pair,compare]=useState(''),[ack,read]=useState<string[]>([])
 const [dark,theme]=useState(false),[expanded,expand]=useState(false),[more,tools]=useState(false)
 useEffect(()=>{theme(localStorage.getItem('theme')==='dark'||(!localStorage.getItem('theme')&&matchMedia('(prefers-color-scheme: dark)').matches))},[])
 useEffect(()=>{document.documentElement.dataset.theme=dark?'dark':'light'},[dark])
 const seq=useRef(0)
 const refresh=useCallback(async()=>{const id=++seq.current;try{const data=await api();if(id===seq.current){update(data);fail('')}}catch{if(id===seq.current)fail('Studio lost connection. Retrying…')}},[])
 function go(n:number){set(n);open(false);find(false);inspect('');compare('');window.scrollTo(0,0)}
 useEffect(()=>{
  let socket:WebSocket,t:ReturnType<typeof setTimeout>,ended=false
  const start=()=>{socket=new WebSocket('ws://'+location.host+'/live');socket.onopen=()=>connect(true);socket.onmessage=()=>void refresh();socket.onclose=()=>{connect(false);if(!ended)t=setTimeout(start,2300)}}
  const keys=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){e.preventDefault();query('');find(true)}if(e.key==='Escape')open(false)}
  start();void refresh();const poll=setInterval(refresh,12000);document.addEventListener('keydown',keys)
  try{read(JSON.parse(localStorage.getItem('ack')||'[]'))}catch{}
  return()=>{ended=true;clearTimeout(t);clearInterval(poll);socket.close();document.removeEventListener('keydown',keys)}
 },[refresh])
 async function send(b:object){const result=await api(b);await refresh();return result}
 if(!s)return <main className="loading"><img src="/icon.svg" width={52} alt=""/>{error||'Connecting to Orkestra…'}</main>
 const selected=s.projects.find(p=>p.id===project),runs=s.runs.filter(r=>!project||r.project===project),busy=runs.filter(active)
 const attention=runs.filter(r=>!ack.includes(r.id)&&(['failed','interrupted'].includes(r.status)||r.warn||active(r)&&Date.now()-r.start>900000))
 const total=runs.reduce((a,r)=>a+r.usage.total,0)
 const target=project==='external'?'':project
 const matched=s.runs.filter(r=>[r.name,label(r),model(r),r.effort,r.status].join(' ').toLowerCase().includes(q.toLowerCase()))
 const add=()=>launch({project:target})
 const manage=()=>go(9)
 const working=s.sessions.filter(x=>x.status==='running').length
 const sections=['Workspace','','','','Organize','','Insights','','']
 return <div className={'shell '+(menu?'opened':'')}>
 {menu&&<button className="shade" onClick={()=>open(false)} aria-label="Close menu"/>}
 <aside className="sidebar">
 <button className="brand" onClick={()=>go(0)}><img src="/icon.svg" width={34} height={34} alt=""/>Orkestra<span>Studio</span></button>
 <nav>{[0,9,1,2,4,5,3,6,7,8].map(i=>{const [name,Icon]=pages[i];return <div key={name}>{i===3&&<button aria-expanded={more} onClick={()=>tools(!more)}><ChevronDown/>{more?'Fewer tools':'More tools'}</button>}{(![3,6,7].includes(i)||more||page===i)&&<button className={i===page?'selected':''} onClick={()=>go(i)}><Icon/>{name}{i===2&&!!attention.length&&<b>{attention.length}</b>}{i===1&&!!busy.length&&<em>{busy.length}</em>}{i===9&&!!working&&<em>{working}</em>}</button>}</div>})}</nav>
 <div className="sidefoot"><button className="agent" onClick={manage}><Provider kind="astra"/><div><b>Manager chat</b><small>{working?working+' working':s.sessions.length+' sessions'}</small></div><ChevronRight size={16}/></button><span className="machine"><Monitor size={14}/>Local workspace</span></div>
 </aside>
 <main className="desk">
 <header><button className="icon mobile" aria-label="Open menu" onClick={()=>open(true)}><Menu/></button>
 <div className="chooser"><Folder size={17}/><span>{selected?.name||(project?'Imported runs':'All projects')}</span><ChevronDown size={15}/><select aria-label="Project scope" value={project} onChange={e=>{scope(e.target.value);if([4,7,8].includes(page)||e.target.value==='external'&&page===5)go(0)}}><option value="">All projects</option>{s.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}{page!==5&&<option value="external">Imported runs</option>}</select></div>
 <div className="right"><button className="icon" title={dark?'Light mode':'Dark mode'} aria-label={dark?'Light mode':'Dark mode'} onClick={()=>{localStorage.setItem('theme',dark?'light':'dark');theme(!dark)}}>{dark?<Sun/>:<Moon/>}</button><button className="quick" onClick={()=>{query('');find(true)}}><Search size={16}/><span>Search</span><kbd>⌘ K</kbd></button><span className={'online '+(live?'':'offline')}><i/>{live?'Live':'Offline'}</span></div>
 </header>
 <div className="content">
 {error&&<p className="warn">{error}</p>}
 <div className="spread headline"><div><h1>{titles[page]}</h1>{page===0&&<p>{busy.length?busy.length+" active workers":"No active workers"}</p>}</div>
 {page===4?<button className="primary" onClick={()=>create(true)}><Plus/>Add project</button>:page!==8&&page!==7&&page!==9&&<button className="primary" onClick={add}><Plus/>New run</button>}</div>
 {page===0&&<>
 <button className="mapToggle" aria-expanded={expanded} onClick={()=>expand(!expanded)}><Workflow/>Execution map<ChevronDown/></button>
 {expanded&&<Timeline key={project} runs={runs} inspect={inspect} launch={add} manager={manage}/>}
 <div className="lower"><Runs runs={runs} inspect={inspect} projects={s.projects} more={()=>go(1)}/><Usage s={s} refresh={()=>void send({action:'refresh'})}/></div>
 </>}
 {page===1&&<Runs projects={s.projects} runs={runs} inspect={inspect}/>}
 {page===2&&<><div className="spread sub"><span>Failures, warnings and runs open for over 15 minutes</span><button className="textbtn" onClick={()=>{const ids=attention.length?[...ack,...attention.map(r=>r.id)]:[];read(ids);localStorage.setItem('ack',JSON.stringify(ids))}}><CheckCheck/>{attention.length?'Acknowledge all':'Show acknowledged'}</button></div><Runs projects={s.projects} runs={attention} inspect={inspect}/></>}
 {page===3&&<Compare runs={runs} initial={pair}/>}
 {page===4&&<section className="surface projects"><h2>Managed folders</h2><p className="quiet">New workers can run in these folders. Imported CLI runs are read-only.</p>{s.projects.map(p=><article key={p.id}><Folder/><div><b>{p.name}</b><small className="path">{p.path}</small><small>{s.tasks.filter(t=>t.project===p.id).length} tasks · {s.runs.filter(t=>t.project===p.id).length} runs</small></div><button className="secondary" onClick={()=>{scope(p.id);go(5)}}>Board</button><button className="textbtn" onClick={()=>{scope(p.id);go(0)}}>Open <ArrowRight/></button></article>)}</section>}
 {page===5&&<Board tasks={s.tasks} projects={s.projects} runs={s.runs} project={target} save={async t=>{await send({...t,action:'task'})}} remove={async id=>{await send({action:'deleteTask',id})}} launch={task=>launch({task})} inspect={inspect}/>}
 {page===6&&<Analytics runs={runs} astra={s.astra} inspect={inspect}/>}
 {page===7&&<Memory s={s}/>}
 {page===8&&<Settings s={s} save={send}/>}
 {page===9&&<Chat s={s} project={target} send={send}/>}
 </div></main>
 {search&&<Dialog title="Find a run or page" close={()=>find(false)}><div className="searchbox"><Search/><input autoFocus placeholder="Search runs, models and pages" value={q} onChange={e=>query(e.target.value)}/></div><div className="commands">{pages.map(([n,I],i)=>n.toLowerCase().includes(q.toLowerCase())&&<button key={i} onClick={()=>go(i)}><I/>{n}</button>)}{matched.slice(0,25).map(r=><button key={r.id} onClick={()=>{find(false);inspect(r.id)}}><Provider kind={r.model}/>{label(r)}<small>{model(r)} {cap(r.effort)}</small></button>)}{!matched.length&&!pages.some(([n])=>n.toLowerCase().includes(q.toLowerCase()))&&<p>No results</p>}</div></Dialog>}
 {newProject&&<ProjectForm close={()=>create(false)} submit={async b=>{const p=await send(b);scope(p.id);create(false);go(5)}}/>}
 {draft&&<Launch draft={draft} s={s} close={()=>launch(undefined)} submit={async b=>{const result=await send(b);launch(undefined);scope(b.project);go(0);inspect(result.id)}}/>}
 {detail&&<Inspector key={detail} id={detail} s={s} close={()=>inspect('')} retry={run=>{inspect('');launch({run})}} stop={id=>send({action:'cancel',id})} inspect={inspect} compare={()=>{scope('');go(3);compare(detail)}}/>}
 </div>
}
