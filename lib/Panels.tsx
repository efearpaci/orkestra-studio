'use client'
import {useState} from 'react'
import {ArrowUpRight, ChevronRight,Check, CircleDashed,AlertCircle,RefreshCw,Search,Clock3,Brain,Plus,Inbox} from 'lucide-react'
import {Provider} from './Timeline'
import {active,cap,clock,compact,date,duration,fmt,label,model,statuses,time} from './view'
import type {Snapshot,Run,Meter} from './types'
export function Limit({title,kind,five,week,at}:{title:string;kind:string;five?:Meter;week?:Meter;at?:number}){
 return <article className="limit"><div className="row"><Provider kind={kind}/><b>{title}</b></div>
 {([['5 hours',five],['Weekly',week]] as const).map(([k,v])=><div key={k} className="gauge" title={v?'Resets '+new Date(v.reset).toLocaleString():undefined}><div className="spread"><span>{k}</span><b>{v?v.remaining+'%':'—'}</b></div><div className="bar"><span style={{width:(v?.remaining||0)+'%',background:kind==='helium'?'#19a58d':'#7562ea'}}/></div></div>)}
 <small>{at?'Updated '+clock(at):'Waiting for usage data'}</small></article>
}
export function Usage({s,refresh}:{s:Snapshot;refresh:()=>void}){
 const [spin,set]=useState(false)
 return <section className="surface usage"><div className="spread"><h2>Quota left</h2><button className="icon" title="Refresh usage (15s cooldown)" onClick={()=>{refresh();set(true);setTimeout(()=>set(false),2300)}}><RefreshCw className={spin?'spin':''}/></button></div>
 <Limit title="Codex" kind="astra" {...s.astra}/><Limit title="Google Gemini" kind="helium" {...s.google}/>
 {s.error&&<small>{s.error}</small>}</section>
}
export function Runs({runs,inspect,more,projects}:{runs:Run[];inspect:(id:string)=>void;more?:()=>void;projects:Snapshot['projects']}){
 const [status,set]=useState('all'),[q,query]=useState(''),[n,count]=useState(40)
 const filtered=runs.filter(r=>(status==='all'||r.status===status)&&[label(r),r.name,model(r),r.effort,r.status].join(' ').toLowerCase().includes(q.toLowerCase()))
 return <section className="surface runs"><div className="spread"><h2>{more?'Recent runs':'Run history'}</h2>{more?<button className="textbtn" onClick={more}>View all <ArrowUpRight/></button>:<span className="quiet">{filtered.length} runs</span>}</div>
 {!more&&<div className="row filter"><div className="searchbox"><Search/><input placeholder="Filter by name, model or effort" value={q} onChange={e=>query(e.target.value)}/></div><select aria-label="Filter status" value={status} onChange={e=>set(e.target.value)}><option value="all">All statuses</option>{Object.entries(statuses).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>}
 <div className="runline tableheader"><span>Assignment</span><span>Status</span><span>Tokens</span><span>Time</span><span/></div>
 {filtered.slice(0,more?5:n).map(r=><button key={r.id} className="runline" onClick={()=>inspect(r.id)} title={date(r.start)+' at '+clock(r.start)}>
 <span className="row resiz"><Provider kind={r.model}/><span className="runtext"><b>{label(r)}</b><small>{model(r)} {cap(r.effort)}{!more?' · '+(projects.find(p=>p.id===r.project)?.name||'CLI')+' · '+date(r.start)+' '+clock(r.start):''}</small></span></span>
 <span className={'pill '+r.status}>{active(r)?<CircleDashed/>:r.status==='success'?<Check/>:<AlertCircle/>}{statuses[r.status]}</span><span>{r.usage.total?fmt(r.usage.total):'—'}</span><span>{duration(r,Date.now())?time(duration(r,Date.now())):'—'}</span><ChevronRight size={16}/>
 </button>)}
 {!filtered.length&&<div className="noData"><Inbox/>No matching runs</div>}
 {!more&&n<filtered.length&&<button className="secondary" onClick={()=>count(n+40)}>Show more</button>}</section>
}
export function Memory({s}:{s:Snapshot}){
 const [q,set]=useState(''),[m,modelSet]=useState('all')
 const ls=s.lessons.filter(x=>(m==='all'||x.model===m)&&[x.lesson,x.effort,x.result,x.area].join(' ').toLowerCase().includes(q.toLowerCase()))
 return <section className="surface memory"><div className="spread"><h2>{ls.length} observations</h2><small>Local Orkestra skill</small></div>
 <div className="row filter"><div className="searchbox"><Search/><input value={q} onChange={e=>set(e.target.value)} placeholder="Search lessons, outcome or area"/></div>
 <select aria-label="Filter lessons" value={m} onChange={e=>modelSet(e.target.value)}><option value="all">All agents</option>{['astra','helium','opus'].map(a=><option key={a} value={a}>{cap(a)}</option>)}</select></div>
 {ls.map((x,i)=><div className="observation" key={i}><Provider kind={x.model}/><div><div className="row"><b>{cap(x.area)}</b><small>{cap(x.model)} {cap(x.effort)}</small><span className={'pill '+(x.result==='pass'?'success':'')}>{cap(x.result)}</span></div><p>{x.lesson||'Outcome recorded without a note.'}</p><small>{x.date}{x.seconds?' · '+x.seconds+'s':''}{x.tokens?' · '+fmt(x.tokens)+' tokens':''}</small></div></div>)}
 {!ls.length&&<div className="noData"><Brain/>No matching lessons</div>}</section>
}
export function Settings({s,save}:{s:Snapshot;save:(v:any)=>Promise<void>}){
 const [message,set]=useState('')
 return <div className="lower"><form className="surface stack" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget)
 try{await save({action:'settings',effort:f.get('effort'),limit:Number(f.get('limit')),budget:Number(f.get('budget'))});set('Saved locally.')}catch(e){set(String(e))}}}>
 <h2>Worker defaults</h2>
 <label>Helium effort<select name="effort" defaultValue={s.config.effort}>{['medium','high','xhigh'].map(v=><option value={v} key={v}>{cap(v)}</option>)}</select></label>
 <label>Concurrent Studio workers<select name="limit" defaultValue={s.config.limit}>{[1,2,3,4,5].map(n=><option key={n}>{n}</option>)}</select><small>Each project runs one Studio worker at a time to keep edits separate.</small></label>
 <label>Daily worker token warning<input name="budget" type="number" min={0} max={9999999999} defaultValue={s.config.budget}/><small>Zero disables warnings. Includes imported runs from today. This is a soft warning, not a spending limit.</small></label>
 <div className="row"><button className="primary">Save settings</button>{message}</div>
 <hr/><h2>Connections</h2><p><b>Workers</b></p><p>Helium · {s.helium?'Launcher installed':'Launcher unavailable'}</p><p>Opus 5.5 · {s.claude?'Subscription connected':'Sign in with claude auth login --claudeai'}</p>
 <small>Studio uses Opus 5.5 Medium workers only with permission for each job.</small>
 <p><b>Managers</b></p>{s.managers.map(m=><p key={m.provider}>{m.label} · {m.available?m.models.map(x=>x.label).join(', '):m.note||'Unavailable'}</p>)}
 <small>Pick the manager, model, effort and access for each chat under Managers → New session.</small>
 <small>Runs, briefs and previews stay in the local .studio database. Workers send task content to the selected provider. Only use trusted folders and avoid private credentials.</small>
 </form><div><Usage s={s} refresh={()=>void save({action:'refresh'})}/>{s.astra&&<div className="surface manager"><h2>Latest Codex session</h2><p>{s.astra.model} · {cap(s.astra.effort)}</p><p>{fmt(s.astra.usage.total)} total tokens</p><p>{fmt(s.astra.usage.cached)} cached input</p><p>{fmt(s.astra.usage.output)} output</p><small>Latest local session snapshot across projects.</small></div>}</div></div>
}
