'use client'
import {useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {X,ArrowUpRight,RotateCcw,FolderPlus,FolderOpen,Square,Play,Copy,Check,CornerDownRight} from 'lucide-react'
import {active,api,cap,date,clock,duration,fmt,label,model,statuses,time} from './view'
import type {Project,Run,Snapshot,Task} from './types'
import {Provider} from './Timeline'
import {DeviceFolderDialog,DeviceFolderPicker,type SelectedProject} from './DeviceFolderPicker'
import {
 ProjectConfigFields,
 buildProjectFieldsPayload,
 projectConfigFrom,
 validateProjectConfig,
 type ProjectConfigDraft,
 type ProjectMeta,
} from './ProjectConfig'
const errMsg=(e:unknown)=>e instanceof Error?e.message:String(e)
const defaultSend=(b:object)=>api(b)
export function Dialog({title,children,close,drawer=false}:{title:string,children:ReactNode,close:()=>void,drawer?:boolean}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{const d=ref.current!;d.showModal();const target=d.querySelector<HTMLElement>('[data-autofocus]');target?.focus();return()=>d.close()},[])
 return <dialog ref={ref} aria-label={title} className={drawer?'drawer modal':'modal'} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===ref.current)close()}}><div className="inner"><div className="spread dialogtitle"><h2>{title}</h2><button className="icon" aria-label="Close dialog" onClick={close}><X/></button></div>{children}</div></dialog>
}
export type Draft={task?:Task;run?:Run;project?:string}
export function Launch({draft,s,close,submit,send:sendProp,onSelectProject}:{draft:Draft;s:Snapshot;close:()=>void;submit:(v:any)=>Promise<void>;send?:(b:object)=>Promise<any>;onSelectProject?:(projectId:string)=>void}){
 const {run,task}=draft
 const sendReq=sendProp||defaultSend
 const [provider,select]=useState(run?.model||'helium'),[effort,setEffort]=useState(run&&run.effort!=='low'?run.effort:s.config.effort)
 const [mode,setMode]=useState(run?.mode||'plan'),[error,fail]=useState(''),[sending,send]=useState(false)
 const [project,setProject]=useState(task?.project||run?.project||draft.project||'')
 const [extraProject,setExtraProject]=useState<Project|undefined>(undefined)
 const [choosingFolder,setChoosingFolder]=useState(false)
 const [consent,agree]=useState(false),[verify,setVerify]=useState(false)
 const locked=!!task||!!run
 const selectedProject=s.projects.find(p=>p.id===project)||(extraProject&&extraProject.id===project?extraProject:undefined)
 const opus=provider==='opus'
 const canVerify=!opus&&mode==='edit'
 const cost=s.runs.filter(r=>r.model===provider&&r.effort===(opus?'medium':effort)&&r.status==='success').map(r=>r.usage.total).filter(Boolean).sort((a,b)=>a-b)
 const expected=cost.length?cost[Math.floor(cost.length/2)]:0
 const today=s.runs.filter(r=>new Date(r.start).toDateString()===new Date().toDateString()).reduce((a,r)=>a+r.usage.total,0)
 const over=s.config.budget>0&&today+expected>=s.config.budget
 return <>
 <Dialog title={run?'Retry assignment':'New run'} close={close}><form className="stack" onSubmit={async e=>{
  e.preventDefault();if(sending)return
  if(!project){fail('Select a project or choose a folder on this device.');return}
  send(true);fail('')
  try{await submit({...Object.fromEntries(new FormData(e.currentTarget)),action:'launch',project,mode,model:provider,effort:opus?'medium':effort,authorized:opus&&consent,verify:canVerify&&verify,parent:run?.id,taskId:task?.id||s.tasks.find(t=>t.runId===run?.id)?.id})}catch(e){fail(errMsg(e));send(false)}
 }}>
 <div className="stack" style={{gap:5}}>
  <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
   <label htmlFor="launch-project-select" style={{margin:0}}>Project folder</label>
   {!locked&&<button type="button" className="secondary" onClick={()=>setChoosingFolder(true)} style={{minHeight:28,padding:'4px 10px',fontSize:12}}><FolderOpen size={14}/><span>Choose folder</span></button>}
  </div>
  <select id="launch-project-select" required value={project} disabled={locked} onChange={e=>{const id=e.target.value;setProject(id);fail('');if(id)onSelectProject?.(id)}}>
   <option value="" disabled>Choose a project folder…</option>
   {s.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
   {extraProject&&!s.projects.some(p=>p.id===extraProject.id)&&<option value={extraProject.id}>{extraProject.name}</option>}
  </select>
  <small className="path">{selectedProject?selectedProject.path:'No folder selected. Choose an existing project or browse this device.'}</small>
 </div>
 <label>Assignment<input autoFocus data-autofocus name="name" required maxLength={100} defaultValue={task?.title||run?.name} placeholder="Review the checkout flow"/></label>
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
 <button type="submit" className="primary full" disabled={sending||!project||!(opus?s.claude:s.helium)}><Play size={16}/>{sending?'Queueing…':'Start worker'}</button>
 </form></Dialog>
 {choosingFolder&&<DeviceFolderDialog
  send={sendReq}
  initialPath={selectedProject?.path}
  close={()=>setChoosingFolder(false)}
  onConfirm={p=>{
   setExtraProject({id:p.id,name:p.name,path:p.path})
   setProject(p.id)
   fail('')
   onSelectProject?.(p.id)
   setChoosingFolder(false)
  }}
 />}
 </>
}
export function ProjectForm({submit,close,send,onSelected}:{submit?:(v:any)=>Promise<void>;close:()=>void;send:(b:object)=>Promise<any>;onSelected?:(project:SelectedProject)=>void}){
 const nameId=useId(),errId=useId()
 const mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const [showEmpty,setShowEmpty]=useState(false)
 const [config,setConfig]=useState<ProjectConfigDraft>(()=>projectConfigFrom())
 const [submitting,setSubmitting]=useState(false)
 const [err,setErr]=useState('')
 async function handlePicked(p:SelectedProject){
  if(onSelected){onSelected(p);return}
  if(submit){await submit({action:'project',name:p.name,path:p.path})}
 }
 return <Dialog title="Choose folder" close={close}>
  <div className="stack">
   <DeviceFolderPicker send={send} onConfirm={handlePicked}/>
   <hr/>
   {!showEmpty
    ?<button type="button" className="textbtn" onClick={()=>{setShowEmpty(true);setConfig(projectConfigFrom());setErr('')}} style={{alignSelf:'flex-start'}}>Or create a new empty workspace inside Studio</button>
    :<form className="stack" onSubmit={async e=>{
     e.preventDefault()
     if(submitting)return
     const validationErr=validateProjectConfig(config)
     if(validationErr){setErr(validationErr);return}
     const payload={action:'project',...buildProjectFieldsPayload(config,'create')}
     setSubmitting(true);setErr('')
     try{
      if(onSelected){
       const created=await send(payload) as SelectedProject
       if(!mounted.current)return
       onSelected(created)
      }else if(submit){
       await submit(payload)
      }
     }catch(e){
      if(mounted.current){setErr(errMsg(e));setSubmitting(false)}
     }
    }}>
     <div className="pcfg-panel">
      <b>New empty Studio workspace</b>
      <ProjectConfigFields
       nameId={nameId}
       namePlaceholder="Scratch workspace"
       value={config}
       disabled={submitting}
       onChange={next=>{setConfig(next);setErr('')}}
      />
     </div>
     {err&&<p id={errId} className="warn" role="alert">{err}</p>}
     <div className="row" style={{justifyContent:'flex-end'}}>
      <button type="button" className="secondary" disabled={submitting} onClick={()=>{setShowEmpty(false);setErr('')}}>Cancel</button>
      <button type="submit" className="primary" disabled={submitting||!config.name.trim()}><FolderPlus size={15}/>{submitting?'Creating…':'Create empty workspace'}</button>
     </div>
    </form>}
  </div>
 </Dialog>
}
export function ProjectSettingsDialog({
 project,
 send,
 close,
 onSaved,
}:{
 project:ProjectMeta
 send:(b:object)=>Promise<any>
 close:()=>void
 onSaved?:(project:ProjectMeta)=>void
}){
 const errId=useId()
 const mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const [config,setConfig]=useState<ProjectConfigDraft>(()=>projectConfigFrom(project))
 const [saving,setSaving]=useState(false)
 const [err,setErr]=useState('')
 return <Dialog title="Project settings" close={close}>
  <form className="stack pcfg-settings-form" onSubmit={async e=>{
   e.preventDefault()
   if(saving)return
   const validationErr=validateProjectConfig(config)
   if(validationErr){setErr(validationErr);return}
   setSaving(true);setErr('')
   try{
    const updated=await send({
     action:'projectUpdate',
     project:project.id,
     ...buildProjectFieldsPayload(config,'update'),
    }) as ProjectMeta
    if(!mounted.current)return
    onSaved?.(updated)
    close()
   }catch(e){
    if(mounted.current){setErr(errMsg(e));setSaving(false)}
   }
  }}>
   <ProjectConfigFields
    autoFocusName
    readOnlyPath={project.path}
    value={config}
    disabled={saving}
    onChange={next=>{setConfig(next);setErr('')}}
   />
   {err&&<p id={errId} className="warn" role="alert">{err}</p>}
   <div className="row pcfg-dialog-footer">
    <button type="button" className="secondary" disabled={saving} onClick={close}>Cancel</button>
    <button type="submit" className="primary" disabled={saving||!config.name.trim()}><Check size={15}/>{saving?'Saving…':'Save settings'}</button>
   </div>
  </form>
 </Dialog>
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
