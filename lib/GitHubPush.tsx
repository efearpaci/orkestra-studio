'use client'
import {useCallback,useEffect,useId,useRef,useState} from 'react'
import {ArrowUpRight,Check,Folder,GitBranch,Loader2,RefreshCw,Upload} from 'lucide-react'
import {Dialog} from './Dialogs'
import type {GitPushPreview,GitPushResult} from './gitPush'
import type {Project} from './types'

const styles=`
.ghp{display:flex;flex-direction:column;gap:12px;min-width:0}
.ghp-card{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:var(--radius-md);border:1px solid var(--line);background:var(--bg)}
.ghp-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.ghp-stat{display:flex;flex-direction:column;gap:3px;min-width:0;padding:8px 9px;border-radius:var(--radius-sm);border:1px solid var(--line);background:var(--panel)}
.ghp-stat small{font-size:11px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.03em}
.ghp-stat b,.ghp-stat a{font-size:12.5px;font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.ghp-stat a{color:var(--purple);display:inline-flex;align-items:center;gap:3px;text-decoration:none}
.ghp-stat a:hover{text-decoration:underline}
.ghp-mono{font:550 12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace}
.ghp-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:650;background:var(--lav);color:var(--purple);white-space:nowrap}
.ghp-badge.is-ok{background:var(--ok-bg);color:var(--ok)}
.ghp-badge.is-warn{background:var(--warn-bg);color:var(--warn)}
.ghp-commits{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--panel);max-height:190px;overflow-y:auto}
.ghp-commit{display:flex;align-items:baseline;gap:8px;padding:7px 10px;border-bottom:1px solid var(--line);font-size:12.5px;min-width:0}
.ghp-commit:last-child{border-bottom:0}
.ghp-commit code{flex-shrink:0;color:var(--purple);font:550 11.5px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace}
.ghp-commit span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
.ghp-note{padding:9px 11px;border-radius:var(--radius-sm);border:1px solid var(--line);background:var(--panel);font-size:12px;color:var(--muted);line-height:1.45}
.ghp-note b{color:var(--ink)}
.ghp-note.is-warn{border-color:color-mix(in srgb,var(--warn) 40%,var(--line));background:var(--warn-bg);color:var(--warn)}
.ghp-note.is-warn b{color:var(--warn)}
.ghp-ok{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:var(--radius-md);border:1px solid color-mix(in srgb,var(--ok) 45%,var(--line));background:var(--ok-bg);color:var(--ok)}
.ghp-ok-head{display:flex;align-items:center;gap:6px;font-weight:700;font-size:13.5px}
.ghp-ok p{font-size:12.5px;color:var(--ink);line-height:1.45}
.ghp-ok a{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:650;color:var(--ok);text-decoration:none;width:fit-content}
.ghp-ok a:hover{text-decoration:underline}
.ghp-confirm{display:flex;align-items:flex-start;gap:8px;padding:10px 11px;border-radius:var(--radius-sm);border:1px solid var(--lav-border);background:var(--lav);font-size:12.5px;font-weight:550;line-height:1.45;color:var(--ink);cursor:pointer}
.ghp-confirm input{width:auto;margin-top:2px;flex-shrink:0}
.ghp-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.ghp-empty{display:grid;place-items:center;min-height:84px;padding:14px;border:1px dashed var(--line);border-radius:var(--radius-md);color:var(--muted);font-size:12.5px;text-align:center}
@media(max-width:520px){
 .ghp-grid{grid-template-columns:1fr}
 .ghp-actions>button{flex:1}
}
`

function errMsg(e:unknown):string{
 return e instanceof Error?e.message:String(e)
}

function uncommittedBreakdown(u:GitPushPreview['uncommitted']):string{
 const parts:string[]=[]
 if(u.staged)parts.push(`${u.staged} staged`)
 if(u.unstaged)parts.push(`${u.unstaged} unstaged`)
 if(u.untracked)parts.push(`${u.untracked} untracked`)
 if(u.conflicted)parts.push(`${u.conflicted} conflicted`)
 return parts.length?parts.join(' · '):'Working tree clean'
}

export function GitHubPushDialog({
 projects,
 initialProject='',
 locked=false,
 send,
 close,
}:{
 projects:Project[]
 initialProject?:string
 locked?:boolean
 send:(b:object)=>Promise<any>
 close:()=>void
}){
 const selectId=useId()
 const confirmId=useId()
 const mountedRef=useRef(true)
 const reqSeqRef=useRef(0)
 const pushingRef=useRef(false)

 const initialValid=projects.some(p=>p.id===initialProject)?initialProject:''
 const [selectedProject,setSelectedProject]=useState(initialValid)
 const [preview,setPreview]=useState<GitPushPreview|null>(null)
 const [result,setResult]=useState<GitPushResult|null>(null)
 const [loading,setLoading]=useState(false)
 const [pushing,setPushing]=useState(false)
 const [confirmed,setConfirmed]=useState(false)
 const [error,setError]=useState('')

 useEffect(()=>{
  mountedRef.current=true
  return()=>{mountedRef.current=false}
 },[])

 const loadPreview=useCallback(async(projectId:string)=>{
  if(!projectId){
   setPreview(null)
   setError('')
   setConfirmed(false)
   return
  }
  const seq=++reqSeqRef.current
  setLoading(true)
  setError('')
  setConfirmed(false)
  setResult(null)
  setPreview(null)
  try{
   const data=await send({action:'gitPushPreview',project:projectId}) as GitPushPreview
   if(!mountedRef.current||seq!==reqSeqRef.current)return
   setPreview(data)
  }catch(e){
   if(!mountedRef.current||seq!==reqSeqRef.current)return
   setError(errMsg(e))
  }finally{
   if(mountedRef.current&&seq===reqSeqRef.current)setLoading(false)
  }
 },[send])

 useEffect(()=>{
  if(selectedProject)void loadPreview(selectedProject)
 },[selectedProject,loadPreview])

 async function handlePush(){
  if(!preview||!preview.canPush||!confirmed||loading||pushing||pushingRef.current)return
  pushingRef.current=true
  setPushing(true)
  setError('')
  try{
   const res=await send({
    action:'gitPush',
    project:selectedProject,
    expectedRepo:preview.repo,
    expectedBranch:preview.branch,
    expectedSha:preview.headSha,
    confirmed:true,
   }) as GitPushResult
   if(!mountedRef.current)return
   setResult(res)
   setConfirmed(false)
  }catch(e){
   if(!mountedRef.current)return
   setError(errMsg(e))
   setConfirmed(false)
  }finally{
   pushingRef.current=false
   if(mountedRef.current)setPushing(false)
  }
 }

 const activeProject=projects.find(p=>p.id===selectedProject)
 const canSubmit=Boolean(preview&&preview.canPush&&confirmed&&!loading&&!pushing&&!result)

 return <Dialog title="Push to GitHub" close={()=>{if(!pushing)close()}}>
  <div className="ghp stack">
   <style>{styles}</style>

   <div className="stack" style={{gap:5}}>
    <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
     <label htmlFor={selectId} style={{margin:0}}>Connected project</label>
     {selectedProject&&!result&&<button
      type="button"
      className="textbtn"
      disabled={loading||pushing}
      onClick={()=>void loadPreview(selectedProject)}
     >
      <RefreshCw size={13} className={loading?'spin':undefined}/>
      <span>{loading?'Checking…':'Refresh preview'}</span>
     </button>}
    </div>
    <select
     id={selectId}
     value={selectedProject}
     disabled={locked||pushing}
     onChange={e=>{
      const next=e.target.value
      setSelectedProject(next)
      setError('')
      setConfirmed(false)
      setResult(null)
     }}
    >
     <option value="" disabled>Select a project to preview…</option>
     {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    {activeProject&&<small className="path" style={{display:'flex',alignItems:'center',gap:5}}>
     <Folder size={13} style={{flexShrink:0}}/>{activeProject.path}
    </small>}
   </div>

   {!selectedProject&&<div className="ghp-empty">
    Choose a connected project above to preview its GitHub remote, branch, and commits to push.
   </div>}

   {selectedProject&&loading&&<div className="ghp-empty" role="status" aria-live="polite">
    <span className="row" style={{gap:7}}><Loader2 size={15} className="spin"/>Inspecting repository status…</span>
   </div>}

   {result&&<div className="ghp-ok" role="status" aria-live="polite">
    <div className="ghp-ok-head"><Check size={16}/><span>{result.status==='up-to-date'?'Already up to date':'Pushed to GitHub'}</span></div>
    <p>{result.summary}</p>
    <p className="ghp-mono">{result.repo} · {result.branch} @ {result.shortSha}</p>
    <a href={result.commitUrl} target="_blank" rel="noopener noreferrer">
     <span>View commit {result.shortSha} on GitHub</span>
     <ArrowUpRight size={14}/>
    </a>
   </div>}

   {preview&&!loading&&!result&&<div className="ghp-card">
    <div className="spread" style={{gap:8,flexWrap:'wrap'}}>
     <div className="row" style={{gap:6,flexWrap:'wrap'}}>
      <span className="ghp-badge">{preview.transport.toUpperCase()}</span>
      {preview.isFirstPush&&<span className="ghp-badge is-warn">First push</span>}
      {!preview.isFirstPush&&preview.commitsToPush>0&&<span className="ghp-badge is-ok">{preview.commitsToPush} to push</span>}
     </div>
     <small>{preview.uncommitted.total===0?'Clean working tree':`${preview.uncommitted.total} uncommitted ${preview.uncommitted.total===1?'change':'changes'}`}</small>
    </div>

    <div className="ghp-grid">
     <div className="ghp-stat">
      <small>Origin repo</small>
      <a href={preview.webUrl} target="_blank" rel="noopener noreferrer">
       <span>{preview.repo}</span>
       <ArrowUpRight size={12}/>
      </a>
     </div>
     <div className="ghp-stat">
      <small>Branch</small>
      <b style={{display:'flex',alignItems:'center',gap:4}}><GitBranch size={13}/>{preview.branch}</b>
     </div>
     <div className="ghp-stat">
      <small>HEAD commit</small>
      <b className="ghp-mono">{preview.shortSha}</b>
     </div>
    </div>

    {preview.recentCommits.length>0?<div className="stack" style={{gap:5}}>
     <small style={{fontWeight:600,color:'var(--ink)'}}>
      {preview.commitsToPush>preview.recentCommits.length
       ?`Showing ${preview.recentCommits.length} of ${preview.commitsToPush} commits to push`
       :`Commits to push (${preview.commitsToPush})`}
     </small>
     <div className="ghp-commits" role="list" aria-label="Commits to push">
      {preview.recentCommits.map(c=><div className="ghp-commit" role="listitem" key={c.sha}>
       <code>{c.shortSha}</code>
       <span title={c.subject}>{c.subject}</span>
      </div>)}
     </div>
    </div>:<div className="ghp-note">
     {preview.isFirstPush
      ?<>No unpushed commits relative to known remote refs. Confirming will create <b>origin/{preview.branch}</b> at <code>{preview.shortSha}</code>.</>
      :<>No new local commits ahead of <b>origin/{preview.branch}</b>.</>}
    </div>}

    <div className={'ghp-note'+(preview.uncommitted.total>0?' is-warn':'')}>
     <b>Commit-first:</b> Only committed HEAD (<code>{preview.shortSha}</code>) is pushed.{' '}
     {preview.uncommitted.total>0
      ?<><b>{preview.uncommitted.total} uncommitted {preview.uncommitted.total===1?'change':'changes'}</b> ({uncommittedBreakdown(preview.uncommitted)}) will stay local and will not be staged, committed, or pushed.</>
      :<>No uncommitted or untracked files detected.</>}
    </div>

    <div className="ghp-note">
     <b>Preview &amp; hooks:</b> Compares against your local <code>origin/{preview.branch}</code> tracking ref; run <code>git fetch</code> first to check the latest remote state. Pushes omit local Git hooks—if pre-push checks or Git LFS are required, run <code>git push</code> directly.
    </div>

    {preview.blockedReason&&<p className="warn" role="alert" style={{margin:0}}>{preview.blockedReason}</p>}

    {preview.canPush&&<label className="ghp-confirm" htmlFor={confirmId}>
     <input
      id={confirmId}
      type="checkbox"
      checked={confirmed}
      disabled={pushing}
      onChange={e=>{setConfirmed(e.target.checked);setError('')}}
     />
     <span>Confirm non-force push of <b>{preview.branch}</b> (<code>{preview.shortSha}</code>) to <b>{preview.repo}</b> using your local Git credentials. Local uncommitted edits are excluded.</span>
    </label>}
   </div>}

   {error&&<p className="warn" role="alert" style={{margin:0}}>{error}</p>}

   <div className="ghp-actions">
    <button type="button" className="secondary" disabled={pushing} onClick={close}>
     {result?'Done':'Cancel'}
    </button>
    {!result&&<button
     type="button"
     className="primary"
     disabled={!canSubmit}
     onClick={()=>void handlePush()}
    >
     {pushing
      ?<><Loader2 size={15} className="spin"/><span>Pushing…</span></>
      :<><Upload size={15}/><span>Push to GitHub</span></>}
    </button>}
   </div>
  </div>
 </Dialog>
}
