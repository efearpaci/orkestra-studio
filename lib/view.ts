import type {Run} from './types'
export const fmt=(n:number)=>n.toLocaleString('en-US')
export const compact=(n:number)=>Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(n)
export const cap=(s:string)=>s==='xhigh'?'XHigh':s[0]?.toUpperCase()+s.slice(1)
export const clock=(n:number)=>new Date(n).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'})
export const date=(n:number)=>new Date(n).toLocaleString('en-US',{month:'short',day:'numeric'})
export const time=(ms:number)=>{const s=Math.max(0,Math.round(ms/1000));return s>=3600?Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m':s>=60?Math.floor(s/60)+'m '+s%60+'s':s+'s'}
export const active=(r:Run)=>r.status==='queued'||r.status==='running'
export const duration=(r:Run,now:number)=>r.status==='queued'?0:Math.max(0,(r.end||(active(r)?now:r.start))-r.start)
export const label=(r:Run)=>r.source==='studio'?r.name:({'studio-analytics':'Usage analytics','studio-board':'Project board','studio-meters':'Quota telemetry','studio-diff':'File change tracking','studio-history':'Run history','studio-council':'Product design review','orkestra-tests':'Memory tests','night-store':'Ticket artwork','night-http':'Booking API','night-tests':'Booking tests'} as Record<string,string>)[r.name]||r.name.replace(/[-_]/g,' ').replace(/^./,s=>s.toUpperCase())
export const model=(r:Run)=>r.model==='opus'?'Opus 5.5':'Helium'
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
export async function api(data?:object,id?:string){
 const res=await fetch('/api/studio'+(id?'?id='+encodeURIComponent(id):''),{method:data?'POST':'GET',headers:{'X-Orkestra':'1','Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(data)})
 const r=await res.json();if(!res.ok)throw Error(r.error);return r
}
export async function session(id:string){
 const res=await fetch('/api/studio?session='+encodeURIComponent(id),{headers:{'X-Orkestra':'1'},cache:'no-store'})
 const r=await res.json();if(!res.ok)throw Error(r.error);return r as import('./types').Session
}
export const managerKind=(p:string)=>p==='codex'?'astra':p==='claude'?'opus':'helium'
export const accessLabel={read:'Read only',edit:'Edit + workers',auto:'Full auto'} as const
