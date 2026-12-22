// Deterministic bridge between manager conversations and the Studio queue.
import {createHash} from 'node:crypto'
import {
 effortLabel,
 isHeliumEngineRun,
 offlineManagers,
 parseWorkerChoice,
 resolveWorkerModelKind,
 validateModelEffortSelection,
 workerRequiresAuthorization,
 workerRouteKind,
} from './models'
import type {Manager,Model,Project,Provider,Run,Session,Task,WorkerChoice} from './types'

export const DISPATCH_PREFIX='/dispatch '
export const MAX_PROPOSAL_NAME=80
export const MAX_PROPOSAL_BRIEF=7000
export const MAX_PROPOSAL_RAW=48000
export const MAX_HANDOFF_CHARS=3000
export const MAX_HANDOFF_TASKS=10
export const MAX_HANDOFF_RUNS=8

export type Proposal={
 name:string
 brief:string
 mode:'plan'|'edit'
 effort:string
 kind?:Model
 provider?:Provider
 modelId?:string
 customModel?:boolean
}

export type RunValidation={
 state:string
 summary:string
 attempts:number
 hash?:string
}

export type HandoffRun=Run&{validation?:RunValidation}

const PROPOSAL_KEYS=new Set(['kind','name','brief','mode','effort'])
const PROPOSAL_MODES=new Set(['plan','edit'])
const PROPOSAL_EFFORTS=new Set(['medium','high','xhigh'])
const NAME_CTRL_RE=/[\x00-\x1f\x7f]/
const BRIEF_CTRL_RE=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const HEX_HASH_RE=/^[a-fA-F0-9]{7,64}$/
const STAGE_ORDER=['doing','ready','backlog','done'] as const
const STAGE_RANK:Record<string,number>={doing:0,ready:1,backlog:2,done:3}
const STATUS_ORDER=['queued','running','success','failed','cancelled','interrupted'] as const

const cmpAsc=(a:string,b:string)=>a<b?-1:a>b?1:0
const cmpDesc=(a:string,b:string)=>a>b?-1:a<b?1:0

function truncate(s:string,max:number):string{
 if(max<=0)return ''
 if(s.length<=max)return s
 return max===1?s.slice(0,1):s.slice(0,max-1)+'…'
}

function cleanText(raw:unknown,max:number):string{
 if(typeof raw!=='string')return ''
 let s=raw.replace(/[\x00-\x1f\x7f]+/g,' ').replace(/\s+/g,' ').trim()
 // Strip PEM blocks, tokens, credentials, and key-value secrets.
 s=s.replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g,'[redacted]')
 s=s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,'$1 [redacted]')
 s=s.replace(/(?:sk-|ghp_|gho_|ghs_|ghu_|github_pat_|AIza|xox[baprs]-|AKIA)[A-Za-z0-9_-]{8,}/g,'[redacted]')
 s=s.replace(/((?:api[_-]?key|password|passwd|token|secret|authorization|credential|private[_-]?key|client[_-]?secret|cookie)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1[redacted]')
 s=s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi,'$1[redacted]@')
 // Strip Windows, home-relative, dot-relative, and Unix filesystem paths.
 s=s.replace(/\b[A-Za-z]:\\[^\s,;'"()\]>]*/g,'[path]')
 s=s.replace(/\b[A-Za-z]:\/[^\s,;'"()\]>]*/g,'[path]')
 s=s.replace(/(^|[\s"'(\[=:;,])~\/[^\s,;'"()\]>]*/g,'$1[path]')
 s=s.replace(/(^|[\s"'(\[=:;,])\.\.?\/[^\s,;'"()\]>]*/g,'$1[path]')
 s=s.replace(/(^|[\s"'(\[=:;,])\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g,'$1[path]')
 s=s.replace(/(^|[\s"'(\[=:;,])\/(?:Users|home|var|etc|tmp|opt|usr|root|private|Volumes|Library|System|Applications|mnt|srv)\b/g,'$1[path]')
 return truncate(s.replace(/\s+/g,' ').trim(),max)
}

function cleanId(raw:unknown,max=64):string{
 return cleanText(raw,max)||'unknown'
}

function cleanHash(raw:unknown):string|undefined{
 if(typeof raw!=='string')return undefined
 const trimmed=raw.trim()
 if(!HEX_HASH_RE.test(trimmed))return undefined
 return trimmed.toLowerCase().slice(0,12)
}

function cleanValidation(raw:unknown):RunValidation|undefined{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return undefined
 const v=raw as Record<string,unknown>
 const state=cleanText(v.state,24)||'unknown'
 const summary=cleanText(v.summary,140)
 const attempts=typeof v.attempts==='number'&&Number.isFinite(v.attempts)&&v.attempts>=0?Math.floor(v.attempts):0
 const hash=cleanHash(v.hash)
 return hash?{state,summary,attempts,hash}:{state,summary,attempts}
}

export function isDispatch(text:string):boolean{
 return typeof text==='string'&&text.startsWith(DISPATCH_PREFIX)&&text.slice(DISPATCH_PREFIX.length).trim().length>0
}

export function dispatchPrompt(text:string,first:boolean,dir?:string,worker?:WorkerChoice):string{
 const request=text.startsWith(DISPATCH_PREFIX)?text.slice(DISPATCH_PREFIX.length).trim():text.trim()
 const isDefaultHelium=!worker||isHeliumEngineRun({
  model:resolveWorkerModelKind(worker.provider,worker.model),
  provider:worker.provider,
  modelId:worker.model,
 })
 if(isDefaultHelium){
  const schema='{"kind":"helium","name":"<short name, max 80 chars>","brief":"<complete job brief, max 7000 chars>","mode":"plan"|"edit","effort":"medium"|"high"|"xhigh"}'
  const selectedHint=worker?`\nSelected chat Team worker effort: "${worker.effort}".`:''
  const rules=`Rules: kind must be "helium"; effort must be "medium", "high", or "xhigh" (minimum medium); mode is "plan" (read-only) or "edit"; no extra fields.${selectedHint}`
  if(first){
   const context=dir?`Project folder: ${dir}\n`:''
   return `You are the project manager in Orkestra Studio preparing a single explanatory Helium job proposal for user confirmation before launch.
${context}DO NOT execute tools, run commands, edit files, or launch workers.
Design exactly one explanatory Helium job with clear scope, constraints, and acceptance tests.
Reply with ONLY a standalone raw JSON object (no prose before or after, no markdown code fences) using exactly these 5 fields:
${schema}
${rules}

User request:
${request}`
  }
  return `Proposal mode for this turn only: DO NOT execute tools, run commands, edit files, or launch workers.
Design exactly one explanatory Helium job for user confirmation before launch, with clear scope, constraints, and acceptance tests.
Reply with ONLY a standalone raw JSON object (no prose before or after, no markdown code fences) using exactly these 5 fields:
${schema}
${rules}

User request:
${request}`
 }
 const kind=resolveWorkerModelKind(worker.provider,worker.model)
 const route=workerRouteKind(worker)
 const preferredEffort=worker.effort||'default'
 const schema=`{"kind":"${kind}","name":"<short name, max 80 chars>","brief":"<complete job brief, max 7000 chars>","mode":"plan"|"edit","effort":"${preferredEffort}"}`
 const authNote=workerRequiresAuthorization(worker)
  ?` Never route through the Orkestra engine (${route==='opus-launcher'?'legacy opus-worker subscription helper only':'direct Claude Code CLI with subscription sign-in only'}). Do NOT include any "authorized" field; the user must separately authorize subscription execution on the proposal card.`
  :' Never route through the Orkestra engine; runs directly via its provider CLI.'
 const rules=`Rules: kind must be "${kind}"; model is "${worker.model}" on provider "${worker.provider}"; effort should be "${preferredEffort}" (must be supported for "${worker.model}"); mode is "plan" (read-only) or "edit"; no extra fields.${authNote}`
 if(first){
  const context=dir?`Project folder: ${dir}\n`:''
  return `You are the project manager in Orkestra Studio preparing a single explanatory ${kind} worker proposal for user confirmation before launch.
${context}DO NOT execute tools, run commands, edit files, or launch workers.
Design exactly one explanatory ${kind} job (${worker.provider}/${worker.model}, ${effortLabel(worker.effort)}) with clear scope, constraints, and acceptance tests.
Reply with ONLY a standalone raw JSON object (no prose before or after, no markdown code fences) using exactly these 5 fields:
${schema}
${rules}

User request:
${request}`
 }
 return `Proposal mode for this turn only: DO NOT execute tools, run commands, edit files, or launch workers.
Design exactly one explanatory ${kind} job (${worker.provider}/${worker.model}, ${effortLabel(worker.effort)}) for user confirmation before launch, with clear scope, constraints, and acceptance tests.
Reply with ONLY a standalone raw JSON object (no prose before or after, no markdown code fences) using exactly these 5 fields:
${schema}
${rules}

User request:
${request}`
}

export function proposal(s:Session,managers?:readonly Manager[]):Proposal|undefined{
 if(!s||s.status!=='idle'||s.phase!==undefined||s.error)return undefined
 if(s.access!=='edit'&&s.access!=='auto')return undefined
 if(!Array.isArray(s.messages)||s.messages.length===0)return undefined

 let lastUserIdx=-1
 for(let i=s.messages.length-1;i>=0;i--){
  if(s.messages[i]?.role==='user'){lastUserIdx=i;break}
 }
 if(lastUserIdx<0)return undefined
 if(!isDispatch(s.messages[lastUserIdx].text))return undefined

 const after=s.messages.slice(lastUserIdx+1)
 if(after.length===0)return undefined
 if(after.some(m=>m.role==='tool'||m.role==='error'))return undefined
 const last=after[after.length-1]
 if(last.role!=='assistant'||typeof last.text!=='string')return undefined
 if(last.agent==='ceo')return undefined
 if(s.team){
  if(last.agent!=='pm')return undefined
  if(!after.some(m=>m.role==='assistant'&&m.agent==='ceo'))return undefined
 }

 const raw=last.text.trim()
 if(!raw||raw.length>MAX_PROPOSAL_RAW)return undefined
 if(!raw.startsWith('{')||!raw.endsWith('}'))return undefined

 let parsed:unknown
 try{parsed=JSON.parse(raw)}catch{return undefined}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return undefined
 if(Object.getPrototypeOf(parsed)!==Object.prototype)return undefined

 const keys=Object.getOwnPropertyNames(parsed)
 if(keys.length!==PROPOSAL_KEYS.size||!keys.every(k=>PROPOSAL_KEYS.has(k)))return undefined

 const obj=parsed as Record<string,unknown>
 if(typeof obj.name!=='string'||obj.name.length>MAX_PROPOSAL_NAME||NAME_CTRL_RE.test(obj.name))return undefined
 const name=obj.name.trim()
 if(!name)return undefined

 if(typeof obj.brief!=='string'||obj.brief.length>MAX_PROPOSAL_BRIEF||BRIEF_CTRL_RE.test(obj.brief))return undefined
 const brief=obj.brief.trim()
 if(!brief)return undefined

 if(typeof obj.mode!=='string'||!PROPOSAL_MODES.has(obj.mode))return undefined
 if(typeof obj.effort!=='string')return undefined

 const worker=s.worker
 const isNonHeliumWorker=Boolean(worker&&!isHeliumEngineRun({
  model:resolveWorkerModelKind(worker.provider,worker.model),
  provider:worker.provider,
  modelId:worker.model,
 }))
 if(isNonHeliumWorker&&worker){
  const catalog=managers??offlineManagers({})
  const workerCheck=parseWorkerChoice(worker,{managers:catalog,requireAvailable:false})
  if(!workerCheck.ok)return undefined
  const validW=workerCheck.worker
  const expectedKind=resolveWorkerModelKind(validW.provider,validW.model)
  if(obj.kind!==expectedKind)return undefined
  const effortCheck=validateModelEffortSelection({
   provider:validW.provider,
   model:validW.model,
   effort:obj.effort,
   customModel:Boolean(validW.customModel),
   managers:catalog,
   requireAvailable:false,
  })
  if(!effortCheck.ok)return undefined
  return {
   name,
   brief,
   mode:obj.mode as Proposal['mode'],
   effort:effortCheck.effort,
   kind:expectedKind,
   provider:validW.provider,
   modelId:validW.model,
   ...(validW.customModel?{customModel:true}:{}),
  }
 }

 if(obj.kind!=='helium')return undefined
 if(!PROPOSAL_EFFORTS.has(obj.effort))return undefined

 return {
  name,
  brief,
  mode:obj.mode as Proposal['mode'],
  effort:obj.effort as 'medium'|'high'|'xhigh',
 }
}

function summarizeCounts(items:{key:string}[],order:readonly string[]):string{
 if(items.length===0)return 'none'
 const counts=new Map<string,number>()
 for(const item of items)counts.set(item.key,(counts.get(item.key)||0)+1)
 const parts:string[]=[]
 for(const k of order){const c=counts.get(k);if(c){parts.push(`${c} ${k}`);counts.delete(k)}}
 for(const k of [...counts.keys()].sort(cmpAsc))parts.push(`${counts.get(k)} ${k}`)
 return parts.join(', ')
}

export function handoff(project:Project,runs:HandoffRun[],tasks:Task[]):string{
 const projectId=cleanId(project.id,64)
 const projectName=cleanText(project.name,60)||projectId

 const safeTasks=tasks
  .filter(t=>t.project===project.id)
  .map(t=>({
   id:cleanId(t.id,64),
   stage:cleanText(t.stage,16)||'unknown',
   title:cleanText(t.title,80)||'(untitled)',
   runId:t.runId?cleanId(t.runId,64):undefined,
  }))
  .sort((a,b)=>{
   const ra=STAGE_RANK[a.stage]??9,rb=STAGE_RANK[b.stage]??9
   if(ra!==rb)return ra-rb
   return cmpDesc(a.id,b.id)||cmpAsc(a.title,b.title)||cmpAsc(a.runId||'',b.runId||'')
  })

 const safeRuns=runs
  .filter(r=>r.project===project.id)
  .map(r=>({
   id:cleanId(r.id,64),
   name:cleanText(r.name,60)||'(unnamed)',
   status:cleanText(r.status,16)||'unknown',
   model:cleanText(r.model,16)||'unknown',
   effort:cleanText(r.effort,16)||'unknown',
   mode:cleanText(r.mode,16)||'unknown',
   start:typeof r.start==='number'&&Number.isFinite(r.start)?r.start:0,
   end:typeof r.end==='number'&&Number.isFinite(r.end)?r.end:null,
   validation:cleanValidation(r.validation),
  }))
  .sort((a,b)=>{
   if(a.start!==b.start)return b.start-a.start
   const ea=a.end??-1,eb=b.end??-1
   if(ea!==eb)return eb-ea
   return cmpDesc(a.id,b.id)||cmpAsc(a.name,b.name)
  })

 const fingerprint=createHash('sha256').update(JSON.stringify({
  project:{id:projectId,name:projectName},
  tasks:safeTasks.map(t=>({id:t.id,stage:t.stage,title:t.title,runId:t.runId??null})),
  runs:safeRuns.map(r=>({
   id:r.id,name:r.name,status:r.status,model:r.model,effort:r.effort,mode:r.mode,start:r.start,end:r.end,
   validation:r.validation?{state:r.validation.state,summary:r.validation.summary,attempts:r.validation.attempts,hash:r.validation.hash??null}:null,
  })),
 })).digest('hex').slice(0,16)

 const taskSummary=summarizeCounts(safeTasks.map(t=>({key:t.stage})),STAGE_ORDER)
 const runSummary=summarizeCounts(safeRuns.map(r=>({key:r.status})),STATUS_ORDER)

 const taskLines=safeTasks.slice(0,MAX_HANDOFF_TASKS).map(t=>`- [${t.stage}] ${t.title}${t.runId?` (run ${t.runId})`:''}`)
 const runLines=safeRuns.slice(0,MAX_HANDOFF_RUNS).map(r=>{
  const base=`- ${r.id} [${r.status}] ${r.model}/${r.effort}/${r.mode} ${r.name}`
  if(!r.validation)return base
  const v=r.validation
  const meta=`attempts=${v.attempts}${v.hash?`, hash=${v.hash}`:''}`
  return `${base} | evidence: ${v.state} (${meta})${v.summary?`: ${v.summary}`:''}`
 })

 const header=[
  `Project handoff: ${projectName} (${projectId})`,
  `Fingerprint: sha256:${fingerprint}`,
  'Evidence caveat: validation evidence may be stale; verify before relying on it.',
 ]

 const render=(tCount:number,rCount:number)=>{
  const tOmit=safeTasks.length-tCount
  const rOmit=safeRuns.length-rCount
  return [
   ...header,
   `Tasks: ${taskSummary} (showing ${tCount}/${safeTasks.length})`,
   ...taskLines.slice(0,tCount),
   ...(tOmit>0?[`(+${tOmit} more task${tOmit===1?'':'s'} omitted)`]:[]),
   `Runs: ${runSummary} (showing ${rCount}/${safeRuns.length})`,
   ...runLines.slice(0,rCount),
   ...(rOmit>0?[`(+${rOmit} more run${rOmit===1?'':'s'} omitted)`]:[]),
  ].join('\n')
 }

 let tCount=taskLines.length,rCount=runLines.length
 let out=render(tCount,rCount)
 while(out.length>MAX_HANDOFF_CHARS&&(tCount>0||rCount>0)){
  if(tCount>rCount)tCount--
  else rCount--
  out=render(tCount,rCount)
 }
 return truncate(out,MAX_HANDOFF_CHARS)
}
