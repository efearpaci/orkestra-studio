'use client'
import {useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {X,ArrowUpRight,RotateCcw,FolderPlus,FolderOpen,Square,Play,Copy,Check,CornerDownRight} from 'lucide-react'
import {active,api,cap,date,clock,duration,fmt,label,model,statuses,time} from './view'
import type {Run,Snapshot,Task} from './types'
import {Provider} from './Timeline'
const errMsg=(e:unknown)=>e instanceof Error?e.message:String(e)
function suggestProjectName(folderPath:string){
 const cleaned=folderPath.trim().replace(/[\\/]+$/,'')
 if(!cleaned)return ''
 const last=cleaned.split(/[\\/]+/).filter(Boolean).at(-1)||''
 if(/^[a-z]:$/i.test(last))return ''
 return last.slice(0,60)
}
export function Dialog({title,children,close,drawer=false}:{title:string,children:ReactNode,close:()=>void,drawer?:boolean}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{const d=ref.current!;d.showModal();return()=>d.close()},[])
 return <dialog ref={ref} aria-label={title} className={drawer?'drawer modal':'modal'} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current)close()}}><div className="inner"><div className="spread dialogtitle"><h2>{title}</h2><button className="icon" aria-label="Close dialog" onClick={close}><X/></button></div>{children}</div></dialog>
}
export type Draft={task?:Task;run?:Run;project?:string}
export function Launch({draft,s,close,submit}:{draft:Draft;s:Snapshot;close:()=>void;submit:(v:any)=>Promise<void>}){
 const {run,task}=draft
 const [provider,select]=useState(run?.model||'helium'),[effort,setEffort]=useState(run&&run.effort!=='low'?run.effort:s.config.effort)
 const [mode,setMode]=useState(run?.mode||'plan'),[error,fail]=useState(''),[sending,send]=useState(false)
 const [project,setProject]=useState(task?.project||run?.project||draft.project||s.projects[0]?.id)
 const [consent,agree]=useState(false),[verify,setVerify]=useState(false)
 const opus=provider==='opus'
 const canVerify=!opus&&mode==='edit'
 const cost=s.runs.filter(r=>r.model===provider&&r.effort===(opus?'medium':effort)&&r.status==='success').map(r=>r.usage.total).filter(Boolean).sort((a,b)=>a-b)
 const expected=cost.length?cost[Math.floor(cost.length/2)]:0
 const today=s.runs.filter(r=>new Date(r.start).toDateString()===new Date().toDateString()).reduce((a,r)=>a+r.usage.total,0)
 const over=s.config.budget>0&&today+expected>=s.config.budget
 return <Dialog title={run?'Retry assignment':'New run'} close={close}><form className="stack" onSubmit={async e=>{
  e.preventDefault();if(sending)return;send(true);fail('')
  try{await submit({...Object.fromEntries(new FormData(e.currentTarget)),action:'launch',project,mode,model:provider,effort:opus?'medium':effort,authorized:opus&&consent,verify:canVerify&&verify,parent:run?.id,taskId:task?.id||s.tasks.find(t=>t.runId===run?.id)?.id})}catch(e){fail(errMsg(e));send(false)}
 }}>
 <label>Project<select required value={project} disabled={!!task||!!run} onChange={e=>setProject(e.target.value)}>{s.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><small className="path">{s.projects.find(p=>p.id===project)?.path}</small></label>
 <label>Assignment<input autoFocus name="name" required maxLength={100} defaultValue={task?.title||run?.name} placeholder="Review the checkout flow"/></label>
 <label>Brief<textarea name="brief" required rows={4} maxLength={8000} placeholder="Describe the goal, files in scope and how to verify the result." defaultValue={task?.description||task?.title||run?.brief}/></label>
 <div className="split"><label>Worker<select value={provider} onChange={e=>{const next=e.target.value as Run['model'];select(next);agree(false);if(next==='opus')setVerify(false)}}><option value="helium">Gemini Helium</option><option disabled={!s.claude} value="opus">Opus 5.5{!s.claude?' (sign in)':''}</option></select></label>
 <label>Effort<select value={opus?'medium':effort} disabled={opus} onChange={e=>setEffort(e.target.value as Run['effort'])}>{['medium','high','xhigh'].map(v=><option value={v} key={v}>{cap(v)}</option>)}</select></label></div>
 <div className="tabs">{(['plan','edit'] as const).map(v=><button type="button" className={v===mode?'picked':''} key={v} onClick={()=>{setMode(v);if(v!=='edit')setVerify(false)}}>{v==='plan'?'Read only':'Allow edits'}</button>)}</div>
 <small>{mode==='edit'?'This allows local file changes. Scope is prompt-enforced. Review the diff afterward. ':'Use a trusted project. '}The brief and accessed files go to {opus?'Claude Code':'Google Antigravity'}. Avoid secrets.</small>
 {canVerify&&<label className="check"><input type="checkbox" checked={verify} onChange={e=>setVerify(e.target.checked)}/>Validate changed JS/JSON syntax after edits (may run one Helium correction using extra quota).</label>}
 {opus&&<label className="check"><input type="checkbox" required checked={consent} onChange={e=>agree(e.target.checked)}/>Authorize my Claude subscription for this run only.</label>}
 {expected>0&&<small>Typical {cap(opus?'medium':effort)} usage · {fmt(expected)} tokens across {cost.length} comparable runs (median)</small>}
 {over&&<label className="check warn"><input type="checkbox" required/>Continue despite the daily token warning.</label>}
 {error&&<p className="warn" role="alert">{error}</p>}
 <button type="submit" className="primary full" disabled={sending||!(opus?s.claude:s.helium)}><Play size={16}/>{sending?'Queueing…':'Start worker'}</button>
 </form></Dialog>
}
export function ProjectForm({submit,close,send}:{submit:(v:any)=>Promise<void>;close:()=>void;send:(b:object)=>Promise<any>}){
 const nameId=useId(),pathId=useId(),hintId=useId(),errId=useId(),confirmId=useId()
 const mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const [name,setName]=useState(''),[nameEdited,setNameEdited]=useState(false)
 const [path,setPath]=useState(''),[confirmed,setConfirmed]=useState(false)
 const [picking,setPicking]=useState(false),[submitting,setSubmitting]=useState(false)
 const [err,setErr]=useState(''),[status,setStatus]=useState('')
 const trimmedPath=path.trim(),trimmedName=name.trim()
 function updatePath(next:string){
  setPath(next)
  setConfirmed(false)
  setErr('')
  if(!nameEdited||!name.trim()){
   setName(suggestProjectName(next))
  }
 }
 async function chooseFolder(){
  if(picking||submitting)return
  setPicking(true);setErr('');setStatus('Opening folder dialog…')
  try{
   const res=await send({action:'pickFolder'})
   if(!mounted.current)return
   if(res?.cancelled){
    setStatus('Folder selection cancelled.')
    return
   }
   const picked=typeof res?.path==='string'?res.path:''
   if(!picked){
    setErr('No folder path returned. Enter an absolute folder path manually.')
    setStatus('')
    return
   }
   setPath(picked)
   setConfirmed(false)
   const suggested=typeof res?.name==='string'&&res.name.trim()?res.name.trim().slice(0,60):suggestProjectName(picked)
   if(!nameEdited||!name.trim()){
    setName(suggested)
   }
   setStatus('Folder selected. Review the details and confirm before adding.')
  }catch(e){
   if(!mounted.current)return
   setErr(errMsg(e))
   setStatus('')
  }finally{
   if(mounted.current)setPicking(false)
  }
 }
 return <Dialog title="Add project" close={close}><form className="stack" onSubmit={async e=>{
  e.preventDefault()
  if(picking||submitting)return
  if(!trimmedName){setErr('Enter a project name.');return}
  if(trimmedPath&&!confirmed){setErr('Confirm the selected folder before adding this project.');return}
  setSubmitting(true);setErr('')
  try{
   await submit({action:'project',name:trimmedName,...(trimmedPath?{path:trimmedPath}:{})})
  }catch(e){
   if(mounted.current){setErr(errMsg(e));setSubmitting(false)}
  }
 }}>
 <label htmlFor={nameId}>Project name<input id={nameId} autoFocus required name="name" maxLength={60} value={name} onChange={e=>{const v=e.target.value;setName(v);setNameEdited(v.trim().length>0);setErr('')}} placeholder="Mobile app" aria-invalid={err&&!trimmedName?true:undefined} aria-describedby={err?errId:undefined} disabled={submitting}/></label>
 <div className="stack">
  <label htmlFor={pathId}>Existing folder (optional)</label>
  <div className="row">
   <input id={pathId} name="path" value={path} onChange={e=>updatePath(e.target.value)} placeholder="~/my-project" aria-invalid={err&&trimmedPath?true:undefined} aria-describedby={err?hintId+' '+errId:hintId} disabled={picking||submitting} style={{flex:1}}/>
   <button type="button" className="secondary" onClick={()=>void chooseFolder()} disabled={picking||submitting} aria-busy={picking||undefined}><FolderOpen size={16}/>{picking?'Opening…':'Choose folder'}</button>
  </div>
  <small id={hintId}>Choose a trusted folder or enter an absolute path manually. Leave blank for a new empty workspace inside Studio.</small>
 </div>
 {trimmedPath&&<label className="check" htmlFor={confirmId}><input id={confirmId} type="checkbox" required checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setErr('')}} disabled={picking||submitting}/>Confirm adding trusted folder <span className="path">{trimmedPath}</span> as <b>{trimmedName||'this project'}</b>.</label>}
 {status&&<p className="quiet" role="status" aria-live="polite">{status}</p>}
 {err&&<p id={errId} className="warn" role="alert">{err}</p>}
 <button type="submit" className="primary full" disabled={picking||submitting||(!!trimmedPath&&!confirmed)}><FolderPlus/>{submitting?'Adding…':'Add project'}</button>
 </form></Dialog>
}
export function Inspector({id,close,s,retry,stop,inspect,compare}:{compare:()=>void;id:string;close:()=>void;s:Snapshot;retry:(r:Run)=>void;stop:(id:string)=>Promise<void>;inspect:(id:string)=>void}){
 const [r,set]=useState<Run>(),[tab,pick]=useState('Report'),[error,fail]=useState(''),[copied,copy]=useState(false)
 const status=s.runs.find(a=>a.id===id)?.status
 useEffect(()=>{let on=true;async function load(){try{const v=await api(undefined,id);if(on)set(v)}catch(e){if(on)fail(errMsg(e))}}void load()
 const i=setInterval(()=>{if(status==='running'||status==='queued')void load()},1800)
 return()=>{on=false;clearInterval(i)}},[id,status])
 const original=s.runs.find(a=>a.id===r?.parent)
 const valState=r?.validation?.state||''
 const valPill=/pass|ok|success|clean|valid/i.test(valState)?'success':/fail|error|invalid/i.test(valState)?'failed':''
 return <Dialog title="Run details" close={close} drawer>{error&&<p className="warn" role="alert">{error}</p>}{r&&<>
 <div className="row"><Provider kind={r.model}/>{model(r)} {cap(r.effort)}<span className={'pill '+r.status}>{statuses[r.status]}</span></div>
 <h2 className="bigtitle">{label(r)}</h2>
 <p className="quiet">{r.name} · {date(r.start)}, {clock(r.start)} · {r.mode==='plan'?'Read only':'Edit'} · {r.source==='studio'?'Studio':'Imported CLI run'}{r.projectLabel?' · '+r.projectLabel:''}{r.verify?' · Validation requested':''}</p>
 {original&&<button className="textbtn" onClick={()=>inspect(original.id)}><CornerDownRight/>Retry of {original.name} <ArrowUpRight/></button>}
 <div className="facts">{[['Total tokens',fmt(r.usage.total)],['Input',fmt(r.usage.input)],['Output',fmt(r.usage.output)],['Time',time(duration(r,Date.now()))]].map(([k,v])=><div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
 <small>{fmt(r.usage.thinking)} thinking tokens · {fmt(r.usage.cached)} cache reads. Providers count cache usage differently.</small>
 {r.warn&&<p className="warn" role="alert">{r.warn}</p>}
 {r.validation&&<section className="stack" aria-label="Syntax validation">
  <div className="row"><b>Syntax validation</b><span className={'pill '+valPill}>{valState?cap(valState.replace(/[_-]+/g,' ')):'Unknown'}</span><small>{r.validation.attempts} {r.validation.attempts===1?'attempt':'attempts'}</small></div>
  {r.validation.summary&&<p className={valPill==='failed'?'warn':undefined} role={valPill==='failed'?'alert':undefined}>{r.validation.summary}</p>}
  {r.validation.hash&&<small className="path">Hash: {r.validation.hash}</small>}
 </section>}
 {r.source==='studio'&&<div className="row actionrow">{active(r)?<button className="secondary danger" onClick={()=>stop(r.id).catch(e=>fail(errMsg(e)))}><Square/>Cancel run</button>:<button className="secondary" onClick={()=>retry(r)}><RotateCcw/>Review & retry</button>}</div>}
 <button className="textbtn" onClick={compare}>Compare with another run <ArrowUpRight/></button><div className="navtabs">{['Report','Events','Changes',...(r.brief?['Brief']:[])].map(k=><button className={tab===k?'current':''} key={k} onClick={()=>{pick(k);copy(false)}}>{k}</button>)}</div>
 {tab==='Events'?<ol className="events">{r.events.length?r.events.map((ev,i)=><li key={i}>{ev}</li>):<li>Waiting for worker events</li>}</ol>:tab==='Changes'?<>
 {r.files.map(f=><div className="filename" key={f}>{f}</div>)}
 {r.diff?<><small>Changes observed during this run, including any concurrent edits. Some files may be omitted.</small><pre className="diff">{r.diff.split('\n').map((l,i)=><div key={i} className={l.startsWith('+')?'add':l.startsWith('-')?'del':''}>{l||' '}</div>)}</pre></>:<p className="quiet">{r.source==='external'?'Imported runs include reported filenames only. Diffs are captured for edits launched in Studio.':'No file diff available.'}</p>}</>:<>
 <button className="copy textbtn" onClick={async()=>{try{await navigator.clipboard.writeText((tab==='Brief'?r.brief:r.report)||'');copy(true)}catch{fail('Clipboard unavailable')}}}>{copied?<Check/>:<Copy/>}{copied?'Copied':'Copy'}</button>
 <pre>{tab==='Brief'?r.brief:r.report||(active(r)?'Worker in progress. Check Events for updates.':'No written report.')}</pre></>}
 </>}</Dialog>
}
