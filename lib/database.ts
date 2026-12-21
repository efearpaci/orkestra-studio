import { PGlite } from '@electric-sql/pglite'
import type { Run, Task, Project, Config, Session, SessionInfo, Snapshot } from './types'
export type State={runs:Run[],tasks:Task[],projects:Project[],sessions:Session[],config:Config}
export const MAX_RUN_CACHE=8
const SECRET_ACTIVITY_RE=/(?:sk-|gh[pousr]_|github_pat_|glpat-|aiza|xox[baprs]-|akia|asia|hf_|npm_|eyj|\bbearer\b|\bbasic\b|\.env\b|\.\.|[0-9a-f]{16,})/i
const SAFE_ACTIVITY_PATTERNS:readonly RegExp[]=[
 /^Worker starting$/,
 /^Claude Code returned a verified model result$/,
 /^init (?:helium|opus|codex|claude|google) (?:default|none|minimal|low|medium|high|xhigh|max) (?:plan|edit)$/,
 /^(?:error|tool|thinking)$/,
 /^[a-zA-Z][a-zA-Z0-9_.-]{0,40} [a-z_]{1,20}$/,
 /^response [a-z_]{1,20}(?: \(\d{1,12} tok\))?$/,
 /^result [a-z_]{1,20}(?: \(\d{1,9}(?:\.\d{1,3})?s\))?(?: \d{1,12} tok)?$/,
 /^(?:Validation|Revalidation) (?:started|escalated)(?: \((?:attempt \d{1,2}|project root changed|token budget|time budget)\))?$/,
 /^(?:Validation|Revalidation) (?:passed|partial|skipped|failed) \((?:\d{1,6} checked|after \d{1,2} correction)\)$/,
 /^Validation failed \(\d{1,6} syntax error\(s\)\); starting correction \d{1,2}\/\d{1,2}$/,
 /^Revalidation [a-z_]{1,20}; escalated after \d{1,2} correction$/,
 /^Correction failed; escalated without retry$/,
]
const isActiveRun=(r:Pick<Run,'status'>)=>r.status==='queued'||r.status==='running'
export function sanitizeActivity(raw:unknown):string|undefined{
 if(typeof raw!=='string'||/[\x00-\x1f\x7f]/.test(raw))return undefined
 const text=raw.replace(/\s+/g,' ').trim()
 if(!text||text.length>120||SECRET_ACTIVITY_RE.test(text))return undefined
 if(!SAFE_ACTIVITY_PATTERNS.some(re=>re.test(text)))return undefined
 return text
}
export function recentActivity(events:unknown):string[]{
 if(!Array.isArray(events))return []
 for(let i=events.length-1;i>=0;i--){
  const safe=sanitizeActivity(events[i])
  if(safe)return [safe]
 }
 return []
}
export function summarizeRun(run:Run):Run{
 const {diff:_diff,brief:_brief,report:_report,events,cwd:_cwd,...rest}=run
 return {...rest,events:isActiveRun(rest)?recentActivity(events):[],report:'',diff:''}
}
export function projectRunsSnapshot(runs:readonly Run[]):Run[]{
 return runs.map(summarizeRun).sort((a,b)=>b.start-a.start)
}
export function buildSnapshot(
 base:Omit<Snapshot,'sessions'|'runs'|'now'|'managers'>,
 sessions:readonly Session[],
 runs:readonly Run[],
 sessionInfo:(s:Session)=>SessionInfo,
 now=Date.now(),
 mgrs:Snapshot['managers']=[],
):Snapshot{
 return {...base,now,managers:mgrs,sessions:sessions.map(sessionInfo).sort((a,b)=>b.updated-a.updated),runs:projectRunsSnapshot(runs)}
}
export type RunLru={
 get:(id:string)=>Run|undefined
 set:(id:string,run:Run)=>void
 has:(id:string)=>boolean
 delete:(id:string)=>boolean
 clear:()=>void
 readonly size:number
}
export function createRunLru(maxSize=MAX_RUN_CACHE):RunLru{
 const cap=Math.max(0,Math.trunc(maxSize))
 const map=new Map<string,Run>()
 return {
  get(id){
   const value=map.get(id)
   if(value===undefined)return undefined
   map.delete(id);map.set(id,value)
   return value
  },
  set(id,run){
   if(cap===0)return
   if(map.has(id))map.delete(id)
   map.set(id,run)
   while(map.size>cap){
    const oldest=map.keys().next().value
    if(oldest===undefined)break
    map.delete(oldest)
   }
  },
  has:id=>map.has(id),
  delete:id=>map.delete(id),
  clear:()=>{map.clear()},
  get size(){return map.size},
 }
}
const LOAD_OBJECTS_SQL=`SELECT kind,
 CASE
  WHEN kind='runs' THEN
   (body - 'diff' - 'brief' - 'report' - 'cwd' - 'events') ||
   CASE
    WHEN body->>'status' IN ('queued','running') AND jsonb_typeof(body->'events')='array'
     THEN jsonb_build_object('events', body->'events')
    ELSE '{"events":[]}'::jsonb
   END
  ELSE body
 END AS body
FROM objects`
export async function connect(path:string){
 const db=new PGlite(path)
 await db.exec('CREATE TABLE IF NOT EXISTS objects(kind text, id text, body jsonb NOT NULL, PRIMARY KEY(kind,id))')
 async function save(kind:string,obj:{id:string}|Config){
  const id='id' in obj?obj.id:'settings'
  await db.query('INSERT INTO objects VALUES ($1,$2,$3::jsonb) ON CONFLICT(kind,id) DO UPDATE SET body=EXCLUDED.body',[kind,id,JSON.stringify(obj)])
 }
 async function remove(kind:string,id:string){await db.query('DELETE FROM objects WHERE kind=$1 AND id=$2',[kind,id])}
 async function getRun(id:string):Promise<Run|undefined>{
  const res=await db.query<{body:Run}>('SELECT body FROM objects WHERE kind=$1 AND id=$2',['runs',id])
  return res.rows[0]?.body
 }
 const state:State={runs:[],projects:[],tasks:[],sessions:[],config:{effort:'medium',limit:3,budget:0}}
 for (const {kind,body} of (await db.query<{kind:string,body:any}>(LOAD_OBJECTS_SQL)).rows){
  if(kind==='config')state.config=body
  else if(kind==='runs')state.runs.push(summarizeRun(body as Run))
  else if(kind==='tasks'||kind==='projects'||kind==='sessions')state[kind].push(body)
 }
 return {db,state,save,remove,getRun}
}
