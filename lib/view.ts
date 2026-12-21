import type {Project,Run} from './types'
import {formatModelLabel,formatRunEffort,runModelId,runProvider} from './models'
export type ExternalRun=Run&{projectLabel?:string;lastActivity?:number}
export const fmt=(n:number)=>n.toLocaleString('en-US')
export const compact=(n:number)=>Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(n)
export const cap=(s:string)=>!s||s==='default'?'Default':s==='xhigh'?'XHigh':s[0]!.toUpperCase()+s.slice(1)
export const clock=(n:number)=>new Date(n).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'})
export const date=(n:number)=>new Date(n).toLocaleString('en-US',{month:'short',day:'numeric'})
export const time=(ms:number)=>{const s=Math.max(0,Math.round(ms/1000));return s>=3600?Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m':s>=60?Math.floor(s/60)+'m '+s%60+'s':s+'s'}
export const active=(r:Run)=>r.status==='queued'||r.status==='running'
export const duration=(r:Run,now:number)=>r.status==='queued'?0:Math.max(0,(r.end||(active(r)?now:r.start))-r.start)

const SLUG_LABELS:Record<string,string>={
 'studio-analytics':'Usage analytics',
 'studio-board':'Project board',
 'studio-meters':'Quota telemetry',
 'studio-diff':'File change tracking',
 'studio-history':'Run history',
 'studio-council':'Product design review',
 'orkestra-tests':'Memory tests',
 'night-store':'Ticket artwork',
 'night-http':'Booking API',
 'night-tests':'Booking tests',
 efficiency:'Compare worker efficiency',
 'pm-policy':'Update manager delegation policy',
 'chat-ui':'Build manager chat interface',
 'run-history':'Refine run history',
 'run-groups':'Group run history by project',
 history:'Refine run history',
 analytics:'Build usage analytics',
 board:'Build project board',
 compare:'Compare run outputs',
 meters:'Add quota telemetry',
 diff:'Track file changes',
 policy:'Update delegation policy',
 delegation:'Update delegation workflow',
 security:'Audit security safeguards',
 audit:'Audit workspace changes',
 review:'Review project changes',
 tests:'Add automated tests',
 smoke:'Run smoke verification',
 docs:'Update documentation',
 readme:'Update project guide',
 cleanup:'Clean up workspace files',
 refactor:'Refactor implementation',
 fix:'Fix reported issue',
 bugfix:'Fix reported issue',
}

const GENERIC_SLUGS=new Set([
 'run','job','task','work','worker','tmp','temp','untitled','default','cli','agent','helium','opus','external','misc','new','draft','test','demo','sample','prompt','chat','session','query','check','osjob','output','result','script','exec','cmd','log','logs','main','index','app','proj','project','folder','dir',
])

const ACRONYMS:Record<string,string>={
 api:'API',ui:'UI',ux:'UX',cli:'CLI',pr:'PR',ts:'TS',tsx:'TSX',js:'JS',jsx:'JSX',css:'CSS',html:'HTML',json:'JSON',sql:'SQL',id:'ID',pid:'PID',url:'URL',http:'HTTP',pm:'PM',ws:'WS',db:'DB',ci:'CI',
}

const SAFE_EXT_MAP:Record<string,string>={
 ts:'.ts',tsx:'.tsx',mts:'.ts',cts:'.ts',
 js:'.js',jsx:'.jsx',mjs:'.js',cjs:'.js',
 css:'.css',scss:'.css',sass:'.css',
 html:'.html',htm:'.html',
 json:'.json',md:'.md',mdx:'.md',
 py:'.py',rs:'.rs',go:'.go',sql:'.sql',
 svg:'.svg',png:'.png',jpg:'.jpg',jpeg:'.jpg',webp:'.webp',
 yml:'.yml',yaml:'.yml',toml:'.toml',
 sh:'.sh',bash:'.sh',zsh:'.sh',txt:'.txt',
}

const SENSITIVE_NAME_RE=/(?:\.env(?:$|\.)|secret|cred|passw|token|private|id_rsa|id_ed25519|auth|apikey|api[-_]?key|\.pem$|\.key$|\.crt$|\.p12$|\.pfx$|\.kdbx$|\.sqlite$|\.db$)/i
const UNSAFE_SLUG_RE=/(?:[/\\@:=?&$%<>'"`;|*]|[.]{2}|\b(?:sk-[a-z0-9]|gh[pousr]_|github_pat_|glpat-|aiza|akia|asia|xox[baprs]-|bearer|passwd|password|secret|token|apikey|api[-_]?key|creds?|credential|private[-_]?key|http|https|users-|home-|c-users|desktop-|documents-|downloads-|osjob_)|\b[0-9a-f]{8,}\b|\.env\b)/i
const UUID_OR_HEX_RE=/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})$/i
const GENERIC_NUMBERED_RE=/^(?:run|job|task|worker|work|tmp|temp|osjob|session|chat|prompt|test)[-_]?\d+$/i

const EDIT_ACTION_RE=/^(?:write_file|edit_file|create_file|modify_file|replace_in_file|apply_patch|multi_edit|delete_file|patch_file|str_replace|str_replace_editor|update_file)\b/i
const RUN_ACTION_RE=/^(?:run_command|bash|shell|exec|terminal|command)\b/i
const SEARCH_ACTION_RE=/^(?:search_web|web_search|fetch_url|browse)\b/i
const READ_ACTION_RE=/^(?:read_file|view_file|list_dir|find_by_name|grep_search|glob|ls|search)\b/i

function normalizeSlug(raw:string):string{
 return raw.trim().toLowerCase().replace(/[_\s]+/g,'-').replace(/^-+|-+$/g,'')
}

function isSafeDescriptiveSlug(raw:string):boolean{
 const s=normalizeSlug(raw)
 if(!s||s.length<2||s.length>80)return false
 if(!/^[a-z0-9-]+$/.test(s))return false
 if(/^\d/.test(s))return false
 if(GENERIC_SLUGS.has(s)||GENERIC_NUMBERED_RE.test(s)||UUID_OR_HEX_RE.test(s))return false
 if(UNSAFE_SLUG_RE.test(raw)||UNSAFE_SLUG_RE.test(s))return false
 const parts=s.split('-').filter(Boolean)
 if(!parts.length||parts.length>12)return false
 if(parts.every(p=>/^\d+$/.test(p)||p.length<=1))return false
 return true
}

function truncateTitle(s:string,max=60):string{
 if(s.length<=max)return s
 const slice=s.slice(0,max-1)
 const boundary=s[max-1]===' '?slice.length:slice.lastIndexOf(' ')
 const head=(boundary>0?slice.slice(0,boundary):slice).trimEnd()
 return head+'…'
}

function formatSafeSlug(raw:string):string{
 const parts=normalizeSlug(raw).split('-').filter(Boolean)
 return parts.map((p,i)=>ACRONYMS[p]||(i===0?p[0]!.toUpperCase()+p.slice(1):p)).join(' ')
}

function safeFileSummary(files:string[]):{count:number;exts:string[]}{
 const counts=new Map<string,number>()
 let safeCount=0
 for(const file of files){
  if(typeof file!=='string'||!file)continue
  const base=file.split(/[/\\]/).pop()?.trim()||''
  if(!base||base==='.'||base==='..')continue
  if(SENSITIVE_NAME_RE.test(base))continue
  safeCount++
  const dot=base.lastIndexOf('.')
  if(dot>0&&dot<base.length-1){
   const rawExt=base.slice(dot+1).toLowerCase()
   const mapped=SAFE_EXT_MAP[rawExt]
   if(mapped)counts.set(mapped,(counts.get(mapped)||0)+1)
  }
 }
 const exts=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,2).map(([e])=>e)
 return {count:safeCount,exts}
}

function describeFromActivity(r:Run):string{
 let hasEdit=false,hasRun=false,hasSearch=false,hasRead=false
 for(const ev of r.events){
  if(typeof ev!=='string')continue
  const e=ev.trim()
  if(EDIT_ACTION_RE.test(e))hasEdit=true
  else if(RUN_ACTION_RE.test(e))hasRun=true
  else if(SEARCH_ACTION_RE.test(e))hasSearch=true
  else if(READ_ACTION_RE.test(e))hasRead=true
 }
 const {count,exts}=safeFileSummary(r.files)
 const extText=exts.join('/')
 const plural=count===1?'file':'files'
 if(hasEdit||r.mode==='edit'||count>0){
  if(count>0&&extText)return `Edit ${count} ${extText} ${plural}`
  if(count>0)return `Edit ${count} ${plural}`
  if(hasRun)return 'Update workspace and run checks'
  return 'Edit workspace files'
 }
 if(hasRun)return 'Run checks and commands'
 if(hasSearch)return 'Research web references'
 if(hasRead)return 'Review workspace files'
 return r.status==='running'||r.status==='queued'?'Active CLI task':'Review workspace files'
}

export function label(r:Run):string{
 if(r.source==='studio'){
  const title=typeof r.name==='string'?r.name.trim():''
  return title||'Untitled run'
 }
 const rawName=typeof r.name==='string'?r.name.trim():''
 const slug=normalizeSlug(rawName)
 const known=SLUG_LABELS[slug]
 if(known)return known
 if(isSafeDescriptiveSlug(rawName))return truncateTitle(formatSafeSlug(rawName))
 return describeFromActivity(r)
}

export function safeBasename(raw:unknown):string|undefined{
 if(typeof raw!=='string')return undefined
 const cleaned=raw.trim()
 if(!cleaned||cleaned==='.'||cleaned==='..'||cleaned.length>64)return undefined
 if(/[\x00-\x1f\x7f/\\]/.test(cleaned)||/^[a-zA-Z]:$/.test(cleaned))return undefined
 return cleaned
}

export function projectKey(r:Run):string{
 if(r.project&&r.project!=='external')return r.project
 const ext=safeBasename((r as ExternalRun).projectLabel)
 return ext?'extdir:'+ext.toLowerCase():'external'
}

export function projectTitle(r:Run,projects:Pick<Project,'id'|'name'>[]):string{
 const match=projects.find(p=>p.id===r.project)
 if(match)return match.name
 const ext=safeBasename((r as ExternalRun).projectLabel)
 return ext||'CLI runs'
}

export function projectKind(r:Run,projects:Pick<Project,'id'|'name'>[]):'managed'|'folder'|'external'{
 if(projects.some(p=>p.id===r.project))return 'managed'
 return safeBasename((r as ExternalRun).projectLabel)?'folder':'external'
}

export function activityTime(r:Run):number{
 const la=(r as ExternalRun).lastActivity
 if(typeof la==='number'&&Number.isFinite(la)&&la>0)return la
 return r.end||r.start
}

export function relativeStamp(ts:number,now:number):string{
 if(!Number.isFinite(ts)||ts<=0)return '—'
 const diff=now-ts
 if(diff>=0&&diff<60_000)return 'Just now'
 if(diff>=0&&diff<3_600_000)return Math.max(1,Math.floor(diff/60_000))+'m ago'
 if(diff>=0&&diff<86_400_000)return Math.floor(diff/3_600_000)+'h ago'
 return date(ts)+', '+clock(ts).slice(0,5)
}

export const model=(r:Run)=>r.modelId?formatModelLabel(undefined,runProvider(r),runModelId(r)):r.model==='opus'?'Opus 5.5':r.model==='helium'?'Helium':formatModelLabel(undefined,runProvider(r),runModelId(r))
export const runEffort=(r:Pick<Run,'effort'|'requestedEffort'>)=>formatRunEffort(r)
export const providerIconKind=(r:Pick<Run,'model'|'provider'>):'astra'|'opus'|'helium'=>managerKind(runProvider(r))
export const statuses={queued:'Queued',running:'Running',success:'Completed',failed:'Failed',cancelled:'Cancelled',interrupted:'Interrupted'}
export function groups(runs:Run[]){
 const groups:Run[][]=[]
 for(const r of runs){
  const g=groups.at(-1)
  if(g&&g.length<7&&g[0].start-r.start<=120000&&g[0].source===r.source&&g[0].project===r.project)g.push(r)
  else groups.push([r])
 }
 return groups
}
export const AUTH_REQUIRED_MESSAGE='Studio needs to be opened from the launcher. If Studio was restarted, open it again with Start Studio, or use the Studio URL printed in its terminal.'
async function readJson(res:Response){
 try{return await res.json()}catch{return null}
}
export async function api(data?:object,id?:string){
 const res=await fetch('/api/studio'+(id?'?id='+encodeURIComponent(id):''),{method:data?'POST':'GET',headers:{'X-Orkestra':'1','Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(data)})
 if(res.status===401)throw Error(AUTH_REQUIRED_MESSAGE)
 const r=await readJson(res);if(!res.ok)throw Error(r?.error||'Request failed.');return r
}
export async function session(id:string){
 const res=await fetch('/api/studio?session='+encodeURIComponent(id),{headers:{'X-Orkestra':'1'},cache:'no-store'})
 if(res.status===401)throw Error(AUTH_REQUIRED_MESSAGE)
 const r=await readJson(res);if(!res.ok)throw Error(r?.error||'Request failed.');return r as import('./types').Session
}
export async function uploadImage(sessionId:string,file:File){
 const url='/api/studio/upload?session='+encodeURIComponent(sessionId)+'&name='+encodeURIComponent(file.name||'image')
 const res=await fetch(url,{
  method:'POST',
  headers:{'X-Orkestra':'1','Content-Type':file.type||'application/octet-stream'},
  cache:'no-store',
  body:file,
 })
 if(res.status===401)throw Error(AUTH_REQUIRED_MESSAGE)
 const r=await readJson(res)
 if(!res.ok)throw Error(r?.error||'Image upload failed.')
 return r as import('./types').Attachment
}
export const managerKind=(p:string)=>p==='codex'?'astra':p==='claude'?'opus':'helium'
export const accessLabel={read:'Read only',edit:'Edit + workers',auto:'Full auto'} as const
