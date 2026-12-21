'use client'
import {useMemo,useState,type RefObject} from 'react'
import {ChevronDown,ChevronRight} from 'lucide-react'
import type {Access,Provider as ProviderId,Usage} from './types'
import {accessLabel,fmt} from './view'

export type ContextUsageInput={
 mode:'home'|'session'
 usage?:Usage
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
 capacityTokens:null
 percentUsed:null
 freeTokens:null
 autoCompactSupported:false
}

function safeCount(v:unknown):number{
 return typeof v==='number'&&Number.isFinite(v)&&v>0?Math.round(v):0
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
     Window capacity and auto-compact are not exposed by Studio.
    </p>
   </div>}
  </div>
 </div>
}
