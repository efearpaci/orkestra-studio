'use client'
import {useMemo,useState,type RefObject} from 'react'
import {ChevronDown,ChevronRight} from 'lucide-react'
import type {Access,Message,ModelUsageMap,Provider as ProviderId,Run,Usage} from './types'
import {accessLabel,fmt} from './view'

const LINKED_RUN_ID_RE=/\bRun ID:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi

export type ModelUsageRow={
 key:string
 label:string
 total:number
 input:number
 output:number
 cached:number
 thinking:number
 unattributed?:boolean
 hasManager?:boolean
 hasWorker?:boolean
 configuredOnly?:boolean
}

export type ContextUsageInput={
 mode:'home'|'session'
 usage?:Usage
 usageByModel?:ModelUsageMap
 sessionId?:string
 runs?:readonly Run[]
 linkedRunIds?:readonly string[]
 provider?:ProviderId
 modelLabel?:string
 effort?:string
 access?:Access
 isTeam?:boolean
 messageCount?:number
 queuedCount?:number
 draftText:string
 pendingImageCount:number
 projectName?:string
}

export type ContextUsageSummary={
 hasRecordedUsage:boolean
 inputTokens:number
 outputTokens:number
 cachedTokens:number
 thinkingTokens:number
 reportedTotal:number
 inputSharePct:number|null
 outputSharePct:number|null
 draftChars:number
 draftEstTokens:number
 modelRows:ModelUsageRow[]
 hasWorkerUsage:boolean
 capacityTokens:null
 percentUsed:null
 freeTokens:null
 autoCompactSupported:false
}

function safeCount(v:unknown):number{
 return typeof v==='number'&&Number.isFinite(v)&&v>0?Math.round(v):0
}

export function extractLinkedRunIds(messages?:readonly Message[]):string[]{
 if(!messages?.length)return []
 const seen=new Set<string>()
 const out:string[]=[]
 for(const m of messages){
  if(m.role!=='assistant'||typeof m.text!=='string')continue
  LINKED_RUN_ID_RE.lastIndex=0
  let match:RegExpExecArray|null
  while((match=LINKED_RUN_ID_RE.exec(m.text))!==null){
   const id=match[1]!.toLowerCase()
   if(seen.has(id))continue
   seen.add(id)
   out.push(id)
  }
 }
 return out
}

function workerModelName(r:Run):string{
 if(typeof r.reportedModel==='string'&&r.reportedModel.trim())return r.reportedModel.trim()
 if(typeof r.modelId==='string'&&r.modelId.trim())return r.modelId.trim()
 if(r.model==='opus')return 'claude-opus-5-5'
 if(r.model==='helium')return 'gemini-helium'
 return typeof r.model==='string'?r.model.trim():''
}

function mergeBucket(
 buckets:Map<string,ModelUsageRow>,
 opts:{
  rawModel:string
  input:number
  output:number
  cached:number
  thinking:number
  total:number
  role:'manager'|'worker'
  source?:'reported'|'configured'
 },
){
 const trimmed=opts.rawModel.trim()
 const isUnattributed=!trimmed
 const key=isUnattributed?'__unattributed__':trimmed.toLowerCase()
 const prev=buckets.get(key)
 if(prev){
  prev.input+=opts.input
  prev.output+=opts.output
  prev.cached+=opts.cached
  prev.thinking+=opts.thinking
  prev.total+=opts.total
  if(opts.role==='manager')prev.hasManager=true
  if(opts.role==='worker')prev.hasWorker=true
  if(opts.source==='reported'&&prev.configuredOnly)prev.configuredOnly=false
  if(!isUnattributed&&opts.source==='reported')prev.label=trimmed
  return
 }
 buckets.set(key,{
  key,
  label:isUnattributed?'Unattributed':trimmed,
  total:opts.total,
  input:opts.input,
  output:opts.output,
  cached:opts.cached,
  thinking:opts.thinking,
  ...(isUnattributed?{unattributed:true}:{}),
  ...(opts.role==='manager'?{hasManager:true}:{}),
  ...(opts.role==='worker'?{hasWorker:true}:{}),
  ...(opts.source==='configured'?{configuredOnly:true}:{}),
 })
}

export function computeModelUsageRows(input:{
 managerTotal:number
 usageByModel?:ModelUsageMap
 sessionId?:string
 runs?:readonly Run[]
 linkedRunIds?:readonly string[]
}):{modelRows:ModelUsageRow[];hasWorkerUsage:boolean}{
 const buckets=new Map<string,ModelUsageRow>()
 let attributedManagerTotal=0

 if(input.usageByModel&&typeof input.usageByModel==='object'){
  for(const [mapKey,entry] of Object.entries(input.usageByModel)){
   if(!entry||typeof entry!=='object'||Array.isArray(entry))continue
   const inTok=safeCount(entry.input)
   const outTok=safeCount(entry.output)
   const cachedTok=safeCount(entry.cached)
   const thinkTok=safeCount(entry.thinking)
   const rawTot=safeCount(entry.total)
   // Never add cached or thinking tokens onto total.
   const total=rawTot>0?rawTot:(inTok+outTok)
   if(total===0&&cachedTok===0&&thinkTok===0)continue
   const rawModel=typeof entry.model==='string'&&entry.model.trim()?entry.model.trim():mapKey.trim()
   mergeBucket(buckets,{
    rawModel,
    input:inTok,
    output:outTok,
    cached:cachedTok,
    thinking:thinkTok,
    total,
    role:'manager',
    source:entry.source,
   })
   attributedManagerTotal+=total
  }
 }

 const unattributedDelta=Math.max(0,safeCount(input.managerTotal)-attributedManagerTotal)
 if(unattributedDelta>0){
  mergeBucket(buckets,{
   rawModel:'',
   input:0,
   output:0,
   cached:0,
   thinking:0,
   total:unattributedDelta,
   role:'manager',
  })
 }

 let hasWorkerUsage=false
 if(input.runs?.length){
  const linkedSet=new Set((input.linkedRunIds||[]).map(id=>id.toLowerCase()))
  const seenRunIds=new Set<string>()
  for(const r of input.runs){
   if(!r||typeof r.id!=='string')continue
   const rid=r.id.toLowerCase()
   if(seenRunIds.has(rid))continue
   const matchBySession=Boolean(input.sessionId&&r.sessionId===input.sessionId)
   const matchByMsg=linkedSet.has(rid)
   if(!matchBySession&&!matchByMsg)continue
   seenRunIds.add(rid)
   const inTok=safeCount(r.usage?.input)
   const outTok=safeCount(r.usage?.output)
   const cachedTok=safeCount(r.usage?.cached)
   const thinkTok=safeCount(r.usage?.thinking)
   const rawTot=safeCount(r.usage?.total)
   // Never add cached or thinking tokens onto total.
   const total=rawTot>0?rawTot:(inTok+outTok)
   if(total===0&&cachedTok===0&&thinkTok===0)continue
   const isReported=typeof r.reportedModel==='string'&&Boolean(r.reportedModel.trim())
   mergeBucket(buckets,{
    rawModel:workerModelName(r),
    input:inTok,
    output:outTok,
    cached:cachedTok,
    thinking:thinkTok,
    total,
    role:'worker',
    source:isReported?'reported':'configured',
   })
   hasWorkerUsage=true
  }
 }

 const modelRows=[...buckets.values()].sort((a,b)=>{
  if(Boolean(a.unattributed)!==Boolean(b.unattributed))return a.unattributed?1:-1
  if(b.total!==a.total)return b.total-a.total
  return a.label.localeCompare(b.label)
 })

 return {modelRows,hasWorkerUsage}
}

export function computeContextUsage(input:ContextUsageInput):ContextUsageSummary{
 const u=input.mode==='session'?input.usage:undefined
 const inputTokens=safeCount(u?.input)
 const outputTokens=safeCount(u?.output)
 const cachedTokens=safeCount(u?.cached)
 const thinkingTokens=safeCount(u?.thinking)
 const sumIO=inputTokens+outputTokens
 const rawTotal=safeCount(u?.total)
 const reportedTotal=rawTotal>0?rawTotal:sumIO
 const hasRecordedUsage=sumIO>0||cachedTokens>0||thinkingTokens>0||rawTotal>0

 const inputSharePct=sumIO>0?Math.round((inputTokens/sumIO)*100):null
 const outputSharePct=sumIO>0?Math.max(0,100-(inputSharePct??0)):null

 const draftChars=input.draftText.length
 const draftEstTokens=draftChars>0?Math.ceil(draftChars/4):0

 const {modelRows,hasWorkerUsage}=input.mode==='session'
  ?computeModelUsageRows({
   managerTotal:reportedTotal,
   usageByModel:input.usageByModel,
   sessionId:input.sessionId,
   runs:input.runs,
   linkedRunIds:input.linkedRunIds,
  })
  :{modelRows:[],hasWorkerUsage:false}

 return {
  hasRecordedUsage,
  inputTokens,
  outputTokens,
  cachedTokens,
  thinkingTokens,
  reportedTotal,
  inputSharePct,
  outputSharePct,
  draftChars,
  draftEstTokens,
  modelRows,
  hasWorkerUsage,
  capacityTokens:null,
  percentUsed:null,
  freeTokens:null,
  autoCompactSupported:false,
 }
}

export function ContextUsageRing({
 summary,
 open,
 onClick,
 buttonRef,
 mode,
}:{
 summary:ContextUsageSummary
 open:boolean
 onClick:()=>void
 buttonRef:RefObject<HTMLButtonElement|null>
 mode:'home'|'session'
}){
 const hasActivity=summary.hasRecordedUsage||summary.draftEstTokens>0
 const label=mode==='home'
  ?(summary.draftEstTokens>0
   ?`Context usage: ~${fmt(summary.draftEstTokens)} estimated draft tokens, capacity unavailable`
   :'Context usage: no active session, capacity unavailable')
  :(summary.hasRecordedUsage
   ?`Context usage: ${fmt(summary.reportedTotal)} reported session tokens, capacity unavailable`
   :'Context usage: no tokens recorded yet, capacity unavailable')
 const title=mode==='home'
  ?'Context (draft estimate · capacity unavailable)'
  :(summary.hasRecordedUsage
   ?`Context · ${fmt(summary.reportedTotal)} tokens · capacity unavailable`
   :'Context · capacity unavailable')

 return <button
  type="button"
  ref={buttonRef}
  className={'composer-context-btn'+(hasActivity?' has-activity':'')}
  aria-label={label}
  aria-haspopup="dialog"
  aria-expanded={open}
  title={title}
  onClick={onClick}
 >
  <svg
   className="composer-context-ring"
   width={18}
   height={18}
   viewBox="0 0 20 20"
   aria-hidden="true"
  >
   <circle
    className="composer-context-track"
    cx={10}
    cy={10}
    r={7}
    fill="none"
    strokeWidth={2.2}
   />
   {hasActivity&&<circle
    className="composer-context-dot"
    cx={10}
    cy={10}
    r={2.2}
   />}
  </svg>
 </button>
}

export function ContextUsagePopover({
 input,
 summary:providedSummary,
}:{
 input:ContextUsageInput
 summary?:ContextUsageSummary
}){
 const [detailsOpen,setDetailsOpen]=useState(false)
 const summary=useMemo(()=>providedSummary??computeContextUsage(input),[providedSummary,input])
 const isHome=input.mode==='home'
 const sumIO=summary.inputTokens+summary.outputTokens
 const inputBarPct=sumIO>0?(summary.inputTokens/sumIO)*100:0
 const outputBarPct=sumIO>0?(summary.outputTokens/sumIO)*100:0

 return <div className="ctx-pop" data-testid="context-popover">
  <div className="ctx-pop-head">
   <span className="ctx-pop-title">Context</span>
   <span className="ctx-pop-badge">{isHome?'Not started':'Capacity unavailable'}</span>
  </div>

  <div className="ctx-pop-summary">
   <div className="ctx-pop-pct">—</div>
   <div className="ctx-pop-fraction">
    {isHome
     ?'Session not started'
     :`${fmt(summary.reportedTotal)} tokens / —`}
   </div>
  </div>
  <div className="ctx-pop-sub">
   {isHome
    ?'Capacity unavailable · draft shown as estimate'
    :'Percent used unavailable (no window capacity metadata)'}
  </div>

  <div
   className="ctx-bar"
   role="img"
   aria-label={sumIO>0
    ?`Reported session token split: ${summary.inputSharePct}% input, ${summary.outputSharePct}% output. Window capacity unavailable.`
    :'No reported session tokens yet. Window capacity unavailable.'}
  >
   {sumIO>0&&<>
    <span className="ctx-bar-seg ctx-bar-input" style={{width:`${inputBarPct}%`}}/>
    <span className="ctx-bar-seg ctx-bar-output" style={{width:`${outputBarPct}%`}}/>
   </>}
  </div>
  <div className="ctx-bar-caption">
   {sumIO>0
    ?'Reported session input/output split (not window fill)'
    :(isHome?'No session usage yet':'No token usage recorded yet')}
  </div>

  <div className="ctx-legend">
   {!isHome&&<>
    <div className="ctx-row">
     <span className="ctx-row-label"><span className="ctx-swatch ctx-swatch-input"/>Input</span>
     <span className="ctx-row-val">{fmt(summary.inputTokens)}</span>
     <span className="ctx-row-pct">{summary.inputSharePct!==null?`${summary.inputSharePct}%`:'—'}</span>
    </div>
    <div className="ctx-row">
     <span className="ctx-row-label"><span className="ctx-swatch ctx-swatch-output"/>Output</span>
     <span className="ctx-row-val">{fmt(summary.outputTokens)}</span>
     <span className="ctx-row-pct">{summary.outputSharePct!==null?`${summary.outputSharePct}%`:'—'}</span>
    </div>
    <div className="ctx-row">
     <span className="ctx-row-label"><span className="ctx-swatch ctx-swatch-cached"/>Cached</span>
     <span className="ctx-row-val">{fmt(summary.cachedTokens)}</span>
     <span className="ctx-row-pct">sep.</span>
    </div>
    <div className="ctx-row">
     <span className="ctx-row-label"><span className="ctx-swatch ctx-swatch-thinking"/>Thinking</span>
     <span className="ctx-row-val">{fmt(summary.thinkingTokens)}</span>
     <span className="ctx-row-pct">sep.</span>
    </div>
   </>}
   {(isHome||summary.draftChars>0)&&<div className="ctx-row">
    <span className="ctx-row-label"><span className="ctx-swatch ctx-swatch-draft"/>Draft (est.)</span>
    <span className="ctx-row-val">~{fmt(summary.draftEstTokens)}</span>
    <span className="ctx-row-pct">est.</span>
   </div>}
   <div className="ctx-row ctx-row-free">
    <span className="ctx-row-label"><span className="ctx-swatch ctx-swatch-free"/>Free space</span>
    <span className="ctx-row-val">Unavailable</span>
    <span className="ctx-row-pct">—</span>
   </div>
  </div>

  {!isHome&&summary.modelRows.length>0&&<div className="ctx-models" data-testid="context-models">
   <div className="ctx-models-head">
    <span>Tokens by model</span>
    {summary.hasWorkerUsage&&<span className="ctx-models-sub">incl. workers</span>}
   </div>
   <div className="ctx-models-list">
    {summary.modelRows.map(row=>{
     const roleTag=row.unattributed
      ?null
      :(row.hasManager&&row.hasWorker?'M+W':row.hasWorker?'W':null)
     const roleNote=row.unattributed
      ?'Tokens recorded without model attribution'
      :`${row.label}: ${fmt(row.total)} tokens${row.hasManager&&row.hasWorker?' (manager + workers)':row.hasWorker?' (worker)':' (manager)'}${row.configuredOnly?' · model unverified':''}`
     return <div
      className={'ctx-model-row'+(row.unattributed?' is-unattributed':'')}
      key={row.key}
      title={roleNote}
     >
      <span className="ctx-model-name">
       <span className="ctx-model-id">{row.label}</span>
       {roleTag&&<span className="ctx-model-role">{roleTag}</span>}
      </span>
      <span className="ctx-model-val">{fmt(row.total)}</span>
     </div>
    })}
   </div>
  </div>}

  <div className="ctx-details-wrap">
   <button
    type="button"
    className="ctx-details-toggle"
    aria-expanded={detailsOpen}
    onClick={()=>setDetailsOpen(v=>!v)}
   >
    {detailsOpen?<ChevronDown size={13}/>:<ChevronRight size={13}/>}
    <span>Details</span>
   </button>
   {detailsOpen&&<div className="ctx-details">
    <div className="ctx-detail-row">
     <span>Model</span>
     <b>{input.modelLabel||'Unavailable'}{input.effort?` · ${input.effort}`:''}</b>
    </div>
    {input.projectName&&<div className="ctx-detail-row">
     <span>Project</span>
     <b>{input.projectName}</b>
    </div>}
    {input.access&&<div className="ctx-detail-row">
     <span>Access</span>
     <b>{accessLabel[input.access]}</b>
    </div>}
    {!isHome&&input.messageCount!==undefined&&<div className="ctx-detail-row">
     <span>Messages</span>
     <b>{fmt(input.messageCount)}</b>
    </div>}
    {!isHome&&Boolean(input.queuedCount)&&<div className="ctx-detail-row">
     <span>Queued</span>
     <b>{fmt(input.queuedCount||0)}</b>
    </div>}
    {input.pendingImageCount>0&&<div className="ctx-detail-row">
     <span>Attachments</span>
     <b>{fmt(input.pendingImageCount)} image{input.pendingImageCount===1?'':'s'} (tokens n/a)</b>
    </div>}
    <div className="ctx-detail-row">
     <span>Auto-compact</span>
     <b>Not supported</b>
    </div>
    <p className="ctx-detail-note">
     {input.isTeam?'Team sessions combine CEO and PM reported tokens. ':''}
     Session totals sum provider-reported input and output tokens across turns; cached and thinking tokens are shown separately because providers may report them as subsets.
     Tokens by model groups repeated manager and linked worker calls by actual reported model without adding cached or thinking twice; unattributed tokens appear separately when attribution is missing.
     Window capacity and auto-compact are not exposed by Studio.
    </p>
   </div>}
  </div>
 </div>
}
