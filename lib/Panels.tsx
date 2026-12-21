'use client'
import {useMemo,useState} from 'react'
import {ArrowLeftRight,RefreshCw,Search,Brain} from 'lucide-react'
import {Provider} from './Timeline'
import RunGroups from './RunGroups'
import {ModelPicker,type ModelPickerValue} from './ModelPicker'
import {
 addCustomModelToMap,
 offlineManagers,
 saveClientModelPrefs,
 validateModelEffortSelection,
 withCustomModels,
} from './models'
import {cap,clock,fmt} from './view'
import type {Snapshot,Run,Meter,ModelEffortMemory,RoleDefault,TeamRoleDefaults} from './types'
export function Limit({title,kind,five,week,at}:{title:string;kind:string;five?:Meter;week?:Meter;at?:number}){
 return <article className="limit"><div className="row"><Provider kind={kind}/><b>{title}</b></div>
 {([['5 hours',five],['Weekly',week]] as const).map(([k,v])=><div key={k} className="gauge" title={v?'Resets '+new Date(v.reset).toLocaleString():undefined}><div className="spread"><span>{k}</span><b>{v?v.remaining+'%':'—'}</b></div><div className="bar"><span style={{width:(v?.remaining||0)+'%',background:kind==='helium'?'#a334fc':'#8d47ff'}}/></div></div>)}
 <small>{at?'Updated '+clock(at):'Waiting for usage data'}</small></article>
}
export function Usage({s,refresh}:{s:Snapshot;refresh:()=>void}){
 const [spin,set]=useState(false)
 return <section className="surface usage"><div className="spread"><h2>Quota left</h2><button className="icon" aria-label="Refresh usage" title="Refresh usage (15s cooldown)" onClick={()=>{refresh();set(true);setTimeout(()=>set(false),2300)}}><RefreshCw className={spin?'spin':''}/></button></div>
 <Limit title="Codex" kind="astra" {...s.astra}/><Limit title="Google Gemini" kind="helium" {...s.google}/>
 {s.error&&<small>{s.error}</small>}</section>
}
export function Runs({runs,inspect,more,projects}:{runs:Run[];inspect:(id:string)=>void;more?:()=>void;projects:Snapshot['projects']}){
 return <RunGroups runs={runs} inspect={inspect} more={more} projects={projects}/>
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
function toRole(v:ModelPickerValue):RoleDefault{
 return {provider:v.provider,model:v.model,effort:v.effort}
}
export function Settings({s,save}:{s:Snapshot;save:(v:any)=>Promise<void>}){
 const [message,set]=useState('')
 const [saving,setSaving]=useState(false)
 const managers=useMemo(()=>{
  const base=s.managers.length>0?s.managers:offlineManagers({agy:s.helium,claude:s.claude},s.config.customModels)
  return withCustomModels(base,s.config.customModels)
 },[s.managers,s.helium,s.claude,s.config.customModels])
 const [workerMem,setWorkerMem]=useState<ModelEffortMemory>(()=>({...s.config.workerEffortByModel}))
 const [mgrMem,setMgrMem]=useState<ModelEffortMemory>(()=>({...s.config.managerEffortByModel}))
 const [workerDef,setWorkerDef]=useState<ModelPickerValue>(()=>s.config.workerDefault
  ?{...s.config.workerDefault,customModel:!managers.find(m=>m.provider===s.config.workerDefault!.provider)?.models.some(x=>x.id===s.config.workerDefault!.model)}
  :{provider:'agy',model:'gemini-helium',effort:s.config.effort==='low'||s.config.effort==='default'?'medium':s.config.effort,customModel:false})
 const [mgrDef,setMgrDef]=useState<ModelPickerValue>(()=>s.config.managerDefault
  ?{...s.config.managerDefault,customModel:!managers.find(m=>m.provider===s.config.managerDefault!.provider)?.models.some(x=>x.id===s.config.managerDefault!.model)}
  :{provider:'codex',model:'gpt-6.3-astra',effort:'medium',customModel:false})
 const [teamDef,setTeamDef]=useState<TeamRoleDefaults>(()=>s.config.teamDefault||{
  ceo:{provider:'codex',model:'gpt-6.3-astra',effort:'high'},
  pm:{provider:'claude',model:'claude-opus-5-5',effort:'high'},
 })
 const isListed=(role:RoleDefault)=>Boolean(managers.find(m=>m.provider===role.provider)?.models.some(x=>x.id===role.model))
 const mergeWorkerMem=(patch?:ModelEffortMemory)=>{
  if(patch)setWorkerMem(prev=>({...prev,...patch}))
 }
 const mergeMgrMem=(patch?:ModelEffortMemory)=>{
  if(patch)setMgrMem(prev=>({...prev,...patch}))
 }
 return <div className="lower"><form className="surface stack" onSubmit={async e=>{
  e.preventDefault()
  if(saving)return
  const f=new FormData(e.currentTarget)
  for(const [lbl,role] of [['Default worker',workerDef],['Default manager',mgrDef],['Team CEO',teamDef.ceo],['Team PM',teamDef.pm]] as const){
   const check=validateModelEffortSelection({
    provider:role.provider,
    model:role.model,
    effort:role.effort,
    customModel:!isListed(role),
    managers,
    savedCustomModels:s.config.customModels,
    requireAvailable:false,
   })
   if(!check.ok){set(`${lbl}: ${check.error}`);return}
  }
  setSaving(true);set('')
  let customModels=s.config.customModels
  for(const role of [workerDef,mgrDef,teamDef.ceo,teamDef.pm]){
   if(!isListed(role))customModels=addCustomModelToMap(customModels,role.provider,role.model)
  }
  try{
   const workerDefault=toRole(workerDef)
   const managerDefault=toRole(mgrDef)
   const teamDefault:TeamRoleDefaults={ceo:toRole(teamDef.ceo),pm:toRole(teamDef.pm)}
   await save({
    action:'settings',
    effort:f.get('effort'),
    limit:Number(f.get('limit')),
    budget:Number(f.get('budget')),
    workerDefault,
    managerDefault,
    teamDefault,
    workerEffortByModel:workerMem,
    managerEffortByModel:mgrMem,
    ...(customModels?{customModels}:{}),
   })
   saveClientModelPrefs({workerDefault,managerDefault,teamDefault,workerEffortByModel:workerMem,managerEffortByModel:mgrMem,...(customModels?{customModels}:{})})
   set('Saved locally.')
  }catch(e){set(String(e))}finally{setSaving(false)}
 }}>
 <h2>Worker defaults</h2>
 <label>Helium effort<select name="effort" defaultValue={s.config.effort==='low'||s.config.effort==='default'?'medium':s.config.effort}>{['medium','high','xhigh'].map(v=><option value={v} key={v}>{cap(v)}</option>)}</select></label>
 <label>Concurrent Studio workers<select name="limit" defaultValue={s.config.limit}>{[1,2,3,4,5].map(n=><option key={n}>{n}</option>)}</select><small>Each project runs one Studio worker at a time to keep edits separate.</small></label>
 <label>Daily worker token warning<input name="budget" type="number" min={0} max={9999999999} defaultValue={s.config.budget}/><small>Zero disables warnings. Includes imported runs from today. This is a soft warning, not a spending limit.</small></label>
 <hr/><h2>Role model defaults</h2>
 <div className="pcfg-panel">
  <b>Default worker</b>
  <ModelPicker
   managers={managers}
   value={workerDef}
   effortMemory={workerMem}
   compact
   idPrefix="set-worker"
   onChange={(next,patch)=>{mergeWorkerMem(patch);setWorkerDef(next)}}
  />
 </div>
 <div className="pcfg-panel">
  <b>Default single manager</b>
  <ModelPicker
   managers={managers}
   value={mgrDef}
   effortMemory={mgrMem}
   compact
   idPrefix="set-mgr"
   onChange={(next,patch)=>{mergeMgrMem(patch);setMgrDef(next)}}
  />
 </div>
 <div className="pcfg-panel">
  <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
   <b>Default Team roles</b>
   <button type="button" className="secondary pcfg-swap-btn" onClick={()=>setTeamDef(prev=>({ceo:prev.pm,pm:prev.ceo}))}>
    <ArrowLeftRight size={13}/><span>Swap CEO &amp; PM</span>
   </button>
  </div>
  <div className="pcfg-roles">
   <div className="pcfg-role-card">
    <div className="pcfg-role-head"><span>CEO</span><small>Read-only</small></div>
    <ModelPicker
     managers={managers}
     value={{...teamDef.ceo,customModel:!isListed(teamDef.ceo)}}
     effortMemory={mgrMem}
     compact
     idPrefix="set-team-ceo"
     showDiscoveryNote={false}
     onChange={(next,patch)=>{mergeMgrMem(patch);setTeamDef(prev=>({...prev,ceo:toRole(next)}))}}
    />
   </div>
   <div className="pcfg-role-card">
    <div className="pcfg-role-head"><span>PM</span><small>Session access</small></div>
    <ModelPicker
     managers={managers}
     value={{...teamDef.pm,customModel:!isListed(teamDef.pm)}}
     effortMemory={mgrMem}
     compact
     idPrefix="set-team-pm"
     showDiscoveryNote={false}
     onChange={(next,patch)=>{mergeMgrMem(patch);setTeamDef(prev=>({...prev,pm:toRole(next)}))}}
    />
   </div>
  </div>
 </div>
 <div className="row"><button className="primary" disabled={saving}>{saving?'Saving…':'Save settings'}</button>{message&&<span>{message}</span>}</div>
 <hr/><div className="spread" style={{gap:8,flexWrap:'wrap'}}><h2>Connections &amp; discovery</h2><button type="button" className="secondary" onClick={()=>void save({action:'refresh'})}><RefreshCw size={13}/><span>Refresh models</span></button></div>
 <p><b>Workers</b></p>
 <p>Helium (engine) · {s.helium?'Launcher installed':'Launcher unavailable'}</p>
 <p>Claude workers · {s.claude?'Subscription connected':'Sign in with claude auth login --claudeai'}</p>
 <small>Claude workers (including Opus) require per-run consent and never route through the Orkestra engine. Codex and non-Helium Google workers run directly via their CLIs.</small>
 <p><b>Providers &amp; models</b></p>
 {managers.map(m=><div className="mp-conn-row" key={m.provider}>
  <div className="row" style={{gap:6,flexWrap:'wrap'}}>
   <b>{m.label}</b>
   <span className={'mp-badge mp-badge-'+(m.discovery?.status==='confirmed'?'discovered':m.available?'fallback':'unavailable')}>
    {m.discovery?.status==='confirmed'?'Confirmed':m.available?'Fallback':'Unavailable'}
   </span>
  </div>
  <small>{m.models.map(x=>`${x.label} (${x.source==='discovered'?'confirmed':x.source==='custom'?'custom':'fallback'})`).join(', ')}</small>
  {(m.discovery?.message||m.note)&&<small>{m.discovery?.message||m.note}</small>}
 </div>)}
 <small>Runs, briefs and previews stay in the local .studio database. Workers send task content to the selected provider. Only use trusted folders and avoid private credentials.</small>
 </form><div><Usage s={s} refresh={()=>void save({action:'refresh'})}/>{s.astra&&<div className="surface manager"><h2>Latest Codex session</h2><p>{s.astra.model} · {cap(s.astra.effort)}</p><p>{fmt(s.astra.usage.total)} total tokens</p><p>{fmt(s.astra.usage.cached)} cached input</p><p>{fmt(s.astra.usage.output)} output</p><small>Latest local session snapshot across projects.</small></div>}</div></div>
}
