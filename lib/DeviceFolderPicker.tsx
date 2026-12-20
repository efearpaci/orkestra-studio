'use client'
import {useCallback,useEffect,useId,useRef,useState} from 'react'
import {
 ArrowUp,
 Check,
 ChevronRight,
 Folder,
 FolderOpen,
 HardDrive,
 Home,
 Loader2,
 X,
} from 'lucide-react'
import type {Project} from './types'
import {
 ProjectConfigFields,
 buildProjectFieldsPayload,
 projectConfigFrom,
 validateProjectConfig,
 type ProjectConfigDraft,
} from './ProjectConfig'

export type FolderRoot={
 label:string
 path:string
 kind:'home'|'volume'|'drive'|'root'
}
export type FolderEntry={
 name:string
 path:string
}
export type ExistingProjectMatch={
 id:string
 name:string
}
export type BrowseFolderResponse={
 path:string
 parent:string|null
 roots:FolderRoot[]
 entries:FolderEntry[]
 truncated:boolean
 canSelect:boolean
 blockedReason?:string
 existingProject?:ExistingProjectMatch
 overlapsProject?:ExistingProjectMatch
 suggestedName:string
 nativePickerAvailable:boolean
}
export type SelectedProject=Project&{reused?:boolean}

export function suggestProjectName(folderPath:string):string{
 const cleaned=folderPath.trim().replace(/[\\/]+$/,'')
 if(!cleaned)return ''
 const last=cleaned.split(/[\\/]+/).filter(Boolean).at(-1)||''
 if(/^[a-z]:$/i.test(last))return ''
 return last.slice(0,60)
}

function errMsg(e:unknown){return e instanceof Error?e.message:String(e)}

const styles=`
.dfp{display:flex;flex-direction:column;gap:12px;min-width:0}
.dfp-roots{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dfp-chip{display:inline-flex;align-items:center;gap:5px;min-height:29px;padding:4px 9px;border-radius:var(--radius-sm);border:1px solid var(--line);background:var(--bg);color:var(--ink);font-size:12px;font-weight:580;white-space:nowrap}
.dfp-chip:hover:not(:disabled){background:var(--lav);color:var(--purple);border-color:color-mix(in srgb,var(--purple) 35%,var(--line))}
.dfp-chip.is-active{background:var(--lav);color:var(--purple);border-color:var(--purple)}
.dfp-chip svg{width:13px;height:13px;flex-shrink:0}
.dfp-pathbar{display:flex;gap:6px;align-items:stretch}
.dfp-pathbar input{flex:1;min-width:0;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:var(--radius-sm);padding:7px 10px;font:450 12.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}
.dfp-current{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:var(--radius-sm);background:var(--bg);border:1px solid var(--line);font-size:12px}
.dfp-current code{font:500 12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--ink);overflow-wrap:anywhere;min-width:0;flex:1}
.dfp-list{display:flex;flex-direction:column;max-height:230px;min-height:92px;overflow-y:auto;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel)}
.dfp-item{display:flex;align-items:center;gap:8px;width:100%;padding:8px 11px;text-align:left;font-size:13px;font-weight:520;color:var(--ink);border-bottom:1px solid color-mix(in srgb,var(--line) 75%,transparent)}
.dfp-item:last-child{border-bottom:0}
.dfp-item:hover:not(:disabled){background:var(--lav);color:var(--purple)}
.dfp-item svg:first-child{color:var(--purple);width:15px;height:15px;flex-shrink:0}
.dfp-item span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dfp-item svg:last-child{color:var(--muted);width:14px;height:14px;flex-shrink:0}
.dfp-empty{display:grid;place-items:center;min-height:90px;padding:14px;color:var(--muted);font-size:12.5px;text-align:center}
.dfp-select-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 11px;border-radius:var(--radius-sm);background:var(--bg);border:1px solid var(--line)}
.dfp-select-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dfp-select-copy b{font-size:12.5px;color:var(--ink)}
.dfp-select-copy small{font-size:11.5px;color:var(--muted);overflow-wrap:anywhere}
.dfp-confirm{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:var(--radius-md);border:1px solid var(--purple);background:var(--lav)}
.dfp-confirm label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:var(--ink)}
.dfp-confirm input[type="text"],.dfp-confirm input:not([type]){border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:var(--radius-sm);padding:7px 10px;font:450 13px/1.4 var(--sans);width:100%}
.dfp-confirm .dfp-check{flex-direction:row;align-items:flex-start;gap:8px;font-weight:520;font-size:12px;line-height:1.45;cursor:pointer}
.dfp-confirm .dfp-check input{width:auto;margin-top:2px;flex-shrink:0}
.dfp-confirm-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dfp-confirm-head b{font-size:12.5px;color:var(--ink)}
.dfp-path-pill{font:500 11.5px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--ink);background:var(--panel);border:1px solid var(--line);padding:6px 8px;border-radius:6px;overflow-wrap:anywhere}
.dfp-ok-note{color:var(--ok);background:var(--ok-bg);padding:7px 10px;border-radius:var(--radius-sm);font-size:12px;font-weight:550}
.dfp-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.dfp-modal{width:min(620px,95vw)}
@media(max-width:520px){
 .dfp-pathbar{flex-direction:column}
 .dfp-select-row{flex-direction:column;align-items:stretch}
 .dfp-actions>button{flex:1}
}
`

export function DeviceFolderPicker({
 send,
 onConfirm,
 onCancel,
 initialPath,
}:{
 send:(b:object)=>Promise<any>
 onConfirm:(project:SelectedProject)=>void|Promise<void>
 onCancel?:()=>void
 initialPath?:string
}){
 const pathInputId=useId()
 const nameInputId=useId()
 const confirmCheckId=useId()
 const mountedRef=useRef(true)
 const reqSeqRef=useRef(0)

 const [current,setCurrent]=useState<BrowseFolderResponse|null>(null)
 const [manualPath,setManualPath]=useState(initialPath||'')
 const [loading,setLoading]=useState(false)
 const [picking,setPicking]=useState(false)
 const [submitting,setSubmitting]=useState(false)
 const [error,setError]=useState('')
 const [status,setStatus]=useState('')

 const [stagedPath,setStagedPath]=useState('')
 const [stagedExisting,setStagedExisting]=useState<ExistingProjectMatch|undefined>(undefined)
 const [config,setConfig]=useState<ProjectConfigDraft>(()=>projectConfigFrom())
 const [nameEdited,setNameEdited]=useState(false)
 const [confirmed,setConfirmed]=useState(false)

 useEffect(()=>{
  mountedRef.current=true
  return()=>{mountedRef.current=false}
 },[])

 const loadDir=useCallback(async(target?:string)=>{
  const seq=++reqSeqRef.current
  setLoading(true)
  setError('')
  try{
   const payload:Record<string,string>={action:'listDirs'}
   if(typeof target==='string'&&target.trim())payload.path=target.trim()
   const res=await send(payload) as BrowseFolderResponse
   if(!mountedRef.current||seq!==reqSeqRef.current)return
   setCurrent(res)
   setManualPath(res.path)
   setStatus('')
  }catch(e){
   if(!mountedRef.current||seq!==reqSeqRef.current)return
   setError(errMsg(e))
  }finally{
   if(mountedRef.current&&seq===reqSeqRef.current)setLoading(false)
  }
 },[send])

 useEffect(()=>{
  void loadDir(initialPath)
 },[loadDir,initialPath])

 function stageFolder(path:string,suggested:string,existing?:ExistingProjectMatch){
  const changed=stagedPath!==path||stagedExisting?.id!==existing?.id
  setStagedPath(path)
  setStagedExisting(existing)
  setConfirmed(false)
  setError('')
  if(existing){
   setConfig(projectConfigFrom(undefined,existing.name))
   setNameEdited(true)
   setStatus(`Already connected as "${existing.name}". Confirm to reuse this folder without changing its settings.`)
  }else{
   const nextName=suggested||suggestProjectName(path)
   if(changed){
    setConfig(projectConfigFrom(undefined,nextName))
    setNameEdited(false)
   }else if(!nameEdited||!config.name.trim()){
    setConfig(prev=>({...prev,name:nextName}))
    setNameEdited(false)
   }
   setStatus('Review settings and confirm the folder before adding it.')
  }
 }

 async function openNativePicker(){
  if(picking||submitting)return
  setPicking(true)
  setError('')
  setStatus('Opening system folder dialog…')
  try{
   const res=await send({action:'pickFolder'})
   if(!mountedRef.current)return
   if(res?.cancelled){
    setStatus('System folder dialog cancelled.')
    return
   }
   const picked=typeof res?.path==='string'?res.path:''
   if(!picked){
    setError('No folder path returned. Browse above or enter an absolute path.')
    setStatus('')
    return
   }
   const existing=res?.existingProject&&typeof res.existingProject.id==='string'
    ?{id:String(res.existingProject.id),name:String(res.existingProject.name||'')}
    :undefined
   const suggested=typeof res?.name==='string'&&res.name.trim()?res.name.trim().slice(0,60):suggestProjectName(picked)
   setManualPath(picked)
   stageFolder(picked,suggested,existing)
   void loadDir(picked)
  }catch(e){
   if(!mountedRef.current)return
   setError(errMsg(e))
   setStatus('')
  }finally{
   if(mountedRef.current)setPicking(false)
  }
 }

 async function submitStaged(){
  if(!stagedPath||!confirmed||submitting||picking)return
  let payload:Record<string,string>
  if(stagedExisting){
   payload={action:'project',name:stagedExisting.name.trim(),path:stagedPath}
  }else{
   const validationErr=validateProjectConfig(config)
   if(validationErr){
    setError(validationErr)
    return
   }
   payload={action:'project',path:stagedPath,...buildProjectFieldsPayload(config,'create')}
  }
  setSubmitting(true)
  setError('')
  try{
   const res=await send(payload) as SelectedProject
   if(!mountedRef.current)return
   if(!res||typeof res.id!=='string'||!res.id){
    throw Error('Project folder could not be selected.')
   }
   await onConfirm(res)
  }catch(e){
   if(!mountedRef.current)return
   setError(errMsg(e))
   setSubmitting(false)
  }
 }

 const busy=loading||picking||submitting
 const trimmedName=(stagedExisting?.name||config.name).trim()

 return <div className="dfp" data-testid="device-folder-picker">
  <style>{styles}</style>

  <div className="dfp-roots" role="toolbar" aria-label="Folder shortcuts">
   <button
    type="button"
    className="dfp-chip"
    disabled={busy||!current?.parent}
    onClick={()=>{if(current?.parent)void loadDir(current.parent)}}
    title="Go to parent folder"
   >
    <ArrowUp size={13}/><span>Parent</span>
   </button>
   {(current?.roots||[]).map(r=><button
    key={r.path}
    type="button"
    className={'dfp-chip'+(current?.path===r.path?' is-active':'')}
    disabled={busy}
    onClick={()=>void loadDir(r.path)}
    title={r.path}
   >
    {r.kind==='home'?<Home size={13}/>:r.kind==='root'?<Folder size={13}/>:<HardDrive size={13}/>}
    <span>{r.label}</span>
   </button>)}
   {current?.nativePickerAvailable&&<button
    type="button"
    className="dfp-chip"
    disabled={busy}
    onClick={()=>void openNativePicker()}
    title="Open optional native system folder dialog"
    style={{marginLeft:'auto'}}
   >
    <FolderOpen size={13}/><span>{picking?'Opening…':'System dialog'}</span>
   </button>}
  </div>

  <div className="dfp-pathbar">
   <input
    id={pathInputId}
    aria-label="Absolute folder path"
    value={manualPath}
    disabled={submitting||picking}
    placeholder="/path/to/project or D:\Projects\app"
    onChange={e=>setManualPath(e.target.value)}
    onKeyDown={e=>{
     if(e.key==='Enter'){
      e.preventDefault()
      e.stopPropagation()
      void loadDir(manualPath)
     }
    }}
   />
   <button
    type="button"
    className="secondary"
    disabled={busy||!manualPath.trim()}
    onClick={()=>void loadDir(manualPath)}
   >
    Open
   </button>
  </div>

  {current&&<div className="dfp-current" aria-label="Current folder">
   <Folder size={14} style={{color:'var(--purple)',flexShrink:0}}/>
   <code>{current.path}</code>
  </div>}

  <div className="dfp-list" role="listbox" aria-label="Subfolders">
   {loading&&!current?<div className="dfp-empty">
    <span className="row" style={{gap:6}}><Loader2 size={14} className="spin"/>Loading folders…</span>
   </div>:current&&current.entries.length>0?current.entries.map(entry=><button
    key={entry.path}
    type="button"
    role="option"
    aria-selected={stagedPath===entry.path}
    className="dfp-item"
    disabled={busy}
    onClick={()=>void loadDir(entry.path)}
   >
    <Folder size={15}/>
    <span>{entry.name}</span>
    <ChevronRight size={14}/>
   </button>):<div className="dfp-empty">
    {loading?<span className="row" style={{gap:6}}><Loader2 size={14} className="spin"/>Loading folders…</span>:'No visible subfolders here.'}
   </div>}
  </div>

  {current?.truncated&&<small className="quiet">Showing the first {current.entries.length} folders. Enter an exact path above to jump deeper.</small>}

  {current&&<div className="dfp-select-row">
   <div className="dfp-select-copy">
    {current.existingProject
     ?<><b>Already connected as {current.existingProject.name}</b><small>{current.path}</small></>
     :current.canSelect
      ?<><b>Ready to use this folder</b><small>{current.path}</small></>
      :<><b>Open a project subfolder</b><small>{current.blockedReason||'This folder cannot be used directly as a project.'}</small></>}
   </div>
   <button
    type="button"
    className={current.canSelect?'primary':'secondary'}
    disabled={busy||!current.canSelect}
    onClick={()=>stageFolder(current.path,current.suggestedName,current.existingProject)}
   >
    <Check size={14}/><span>Use this folder</span>
   </button>
  </div>}

  {stagedPath&&<div className="dfp-confirm" role="region" aria-label="Confirm selected folder">
   <div className="dfp-confirm-head">
    <b>{stagedExisting?'Switch to existing project folder':'Confirm project folder'}</b>
    <button
     type="button"
     className="icon"
     aria-label="Clear selected folder"
     disabled={submitting}
     onClick={()=>{setStagedPath('');setStagedExisting(undefined);setConfig(projectConfigFrom());setNameEdited(false);setConfirmed(false);setStatus('')}}
     style={{width:24,height:24}}
    >
     <X size={13}/>
    </button>
   </div>
   <div className="dfp-path-pill">{stagedPath}</div>
   {stagedExisting
    ?<div className="dfp-ok-note">Exact folder match found. Confirm to reuse <b>{stagedExisting.name}</b> without creating a duplicate or changing its existing settings.</div>
    :<ProjectConfigFields
     compact
     nameId={nameInputId}
     value={config}
     disabled={submitting}
     onChange={next=>{
      if(next.name!==config.name)setNameEdited(next.name.trim().length>0)
      setConfig(next)
      setError('')
     }}
    />}
   <label className="dfp-check" htmlFor={confirmCheckId}>
    <input
     id={confirmCheckId}
     type="checkbox"
     checked={confirmed}
     disabled={submitting}
     onChange={e=>{setConfirmed(e.target.checked);setError('')}}
    />
    <span>{stagedExisting
     ?`Confirm using existing trusted folder ${stagedPath} (${stagedExisting.name}).`
     :`Confirm adding trusted folder ${stagedPath} as ${trimmedName||'this project'}.`}</span>
   </label>
   <div className="dfp-actions">
    {onCancel&&<button type="button" className="secondary" disabled={submitting} onClick={onCancel}>Cancel</button>}
    <button
     type="button"
     className="primary"
     disabled={submitting||picking||!confirmed||!trimmedName}
     onClick={()=>void submitStaged()}
    >
     {submitting?<><Loader2 size={14} className="spin"/>Saving…</>:stagedExisting?'Use project':'Add & use folder'}
    </button>
   </div>
  </div>}

  {status&&!error&&<p className="quiet" role="status" aria-live="polite">{status}</p>}
  {error&&<p className="warn" role="alert">{error}</p>}
  {!stagedPath&&onCancel&&<div className="dfp-actions">
   <button type="button" className="secondary" disabled={submitting} onClick={onCancel}>Close</button>
  </div>}
 </div>
}

export function DeviceFolderDialog({
 send,
 onConfirm,
 close,
 initialPath,
 title='Choose folder',
}:{
 send:(b:object)=>Promise<any>
 onConfirm:(project:SelectedProject)=>void|Promise<void>
 close:()=>void
 initialPath?:string
 title?:string
}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{const d=ref.current!;d.showModal();return()=>d.close()},[])
 return <dialog
  ref={ref}
  aria-label={title}
  className="modal dfp-modal"
  onCancel={e=>{e.preventDefault();close()}}
  onClick={e=>{if(e.target===ref.current)close()}}
 >
  <div className="inner">
   <div className="spread dialogtitle">
    <h2>{title}</h2>
    <button type="button" className="icon" aria-label="Close dialog" onClick={close}><X/></button>
   </div>
   <DeviceFolderPicker send={send} onConfirm={onConfirm} onCancel={close} initialPath={initialPath}/>
  </div>
 </dialog>
}