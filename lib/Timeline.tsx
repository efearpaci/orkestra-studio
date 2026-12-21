'use client'
import {useState,useEffect} from 'react'
import {ChevronLeft,ChevronRight,Clock3,Layers3,Waypoints,Orbit,GitFork,Network,Timer} from 'lucide-react'
import {fmt,compact,clock,date,time,duration,label,model,providerIconKind,runEffort,groups,active} from './view'
import type {Run} from './types'
export function Provider({kind}:{kind:string}){return <span className={'provider '+kind}>{kind==='opus'?<span>✳</span>:kind==='astra'?<Orbit size={17}/>:<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path fill="currentColor" d="M8 0Q9 7 16 8Q9 9 8 16Q7 9 0 8Q7 7 8 0"/></svg>}</span>}
const hues=['#c683ff','#5dd9ad','#a36bff','#ffba81','#ec93cd','#df9dff','#d4e186']
export default function Timeline({runs,inspect,launch,manager}:{runs:Run[],inspect:(id:string)=>void,launch:()=>void,manager:()=>void}){
 const [pinned,pin]=useState(()=>runs.some(active)?'':groups(runs).find(g=>g.length>1)?.[0].id||''),[mode,set]=useState('Time'),[now,tick]=useState(Date.now)
 useEffect(()=>{const t=setInterval(()=>tick(Date.now()),1000);return()=>clearInterval(t)},[])
 const batches=groups(runs), i=Math.max(0,batches.findIndex(g=>g.some(r=>r.id===pinned))),g=batches[i]||[]
 const rows=[...g].reverse(),start=rows[0]?.start||0,ms=Math.max(1000,...rows.map(r=>r.start-start+duration(r,now)))
 const peak=Math.max(1,...rows.map(r=>r.usage.total)), live=rows.some(active),tokens=mode==='Tokens'
 const total=g.reduce((n,r)=>n+r.usage.total,0)
 const prev=(n:number)=>pin(n?batches[n][0].id:'')
 return <section className="timeline">
 <div className="linehead"><div className="row"><Waypoints size={20}/><h2>Execution map</h2></div>
 <div className="seg">{['Time','Tokens','Tree'].map((m,j)=><button key={m} className={m===mode?'chosen':''} onClick={()=>set(m)}>{j===0?<Clock3/>:j===1?<Layers3/>:<Network/>}{m}</button>)}</div></div>
 {!g.length?<div className="noData">Your first worker will appear here.<button className="primary" onClick={launch}>Start a run</button></div>:<>
 <div className="mapmeta"><button className="mgr" title="View manager telemetry" onClick={manager}><Provider kind="astra"/>Astra <span>Manager</span></button>
 <span>{g.length} worker{g.length!==1?'s':''}</span><span className="divider"/><span>{compact(total)} tokens</span><span className="divider"/><span>{time(ms)} span</span></div>
 {mode==='Tree'?<div className="tree"><button onClick={manager}><Provider kind="astra"/><b>Astra</b><small>Manager</small></button><div>{rows.map((r,j)=><button key={r.id} onClick={()=>inspect(r.id)} style={{'--lane':hues[j]} as React.CSSProperties}><Provider kind={providerIconKind(r)}/><b>{label(r)}</b><small>{model(r)} {runEffort(r)} · {r.status}</small></button>)}</div></div>:
 <div className="chartwrap"><div className="timegrid">
 <div className="axis"><span>Assignment</span><div className="ticks">{[0,1,2,3,4].map(t=><span key={t} style={{left:t*25+'%'}}>{tokens?compact(peak*t/4):clock(start+ms*t/4)}</span>)}</div><span>{tokens?'Tokens':'Duration'}</span></div>
 {rows.map((r,j)=>{
 const len=duration(r,now),left=tokens?0:100*(r.start-start)/ms,width=tokens?100*r.usage.total/peak:100*len/ms
 return <button className={'lane '+r.status} key={r.id} onClick={()=>inspect(r.id)} title={label(r)+' · '+model(r)+' '+runEffort(r)+' · '+fmt(r.usage.total)+' tokens · '+r.status} style={{'--lane':hues[j]} as React.CSSProperties}>
 <span className="laneName"><span className="branch"/><Provider kind={providerIconKind(r)}/><span>{label(r)}</span></span>
 <span className="track"><span className="band" style={{left:Math.min(99,left)+'%',width:Math.min(100-left,Math.max(0,width))+'%'}}>{width>32&&<small>{model(r)} {runEffort(r)}</small>}</span></span>
 <span className="stat">{r.status==='queued'?'Queued':tokens?compact(r.usage.total):len?time(len):'—'}</span></button>})}
 </div></div>}
 <footer><span className="row"><Timer size={15}/>{date(start)}, {clock(start)}{live?' · In progress':''}</span><div className="row">{i>0&&<button onClick={()=>pin('')}>Latest</button>}<span>Group {batches.length-i} of {batches.length}</span><button aria-label="Older group" disabled={i===batches.length-1} onClick={()=>prev(i+1)}><ChevronLeft/></button><button aria-label="Newer group" disabled={!i} onClick={()=>prev(i-1)}><ChevronRight/></button></div></footer>
 </>}
 </section>
}
