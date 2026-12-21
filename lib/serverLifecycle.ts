import {redactText} from './engineStudio'
import type {Session} from './types'

export const SHUTDOWN_KILL_GRACE_MS=2500
export const SHUTDOWN_CHAIN_TIMEOUT_MS=2500

export type CloseableChild={
 exitCode:number|null
 signalCode:NodeJS.Signals|null
 once:(event:string,listener:(...args:any[])=>void)=>unknown
 removeListener:(event:string,listener:(...args:any[])=>void)=>unknown
}

export function isJsonContentType(contentType:unknown):boolean{
 if(typeof contentType!=='string')return false
 return contentType.split(';')[0].trim().toLowerCase()==='application/json'
}

export function safeErrorText(err:unknown,fallback='Unknown error.'):string{
 const raw=err instanceof Error?err.message:String(err??'')
 const redacted=redactText(raw.replace(/[\x00-\x1f\x7f]/g,' ').trim(),300)
 return redacted||fallback
}

export async function waitWithTimeout<T>(
 promise:Promise<T>,
 timeoutMs:number,
 delayImpl?:(ms:number)=>Promise<void>,
):Promise<{settled:true;value:T}|{settled:false}>{
 if(timeoutMs<=0)return {settled:false}
 if(delayImpl){
  return Promise.race([
   promise.then(value=>({settled:true as const,value})),
   delayImpl(timeoutMs).then(()=>({settled:false as const})),
  ])
 }
 let timer:ReturnType<typeof setTimeout>|undefined
 try{
  return await Promise.race([
   promise.then(value=>({settled:true as const,value})),
   new Promise<{settled:false}>(resolve=>{
    timer=setTimeout(()=>resolve({settled:false}),timeoutMs)
   }),
  ])
 }finally{
  if(timer!==undefined)clearTimeout(timer)
 }
}

export function waitForChildClose(child:CloseableChild):Promise<void>{
 if(child.exitCode!==null||child.signalCode!==null)return Promise.resolve()
 return new Promise<void>(resolve=>{
  let settled=false
  const done=()=>{
   if(settled)return
   settled=true
   child.removeListener('close',done)
   child.removeListener('exit',done)
   child.removeListener('error',done)
   resolve()
  }
  child.once('close',done)
  child.once('exit',done)
  child.once('error',done)
  if(child.exitCode!==null||child.signalCode!==null)done()
 })
}

export type ShutdownDeps={
 clearTimers:()=>void
 cancelActive:()=>void
 cancelRunning:()=>void
 closeServer:()=>void
 terminateSockets:()=>void
 pendingChain:Promise<unknown>
 closeDb:()=>Promise<void>
 exit:(code:number)=>void
 runningChildren?:readonly CloseableChild[]
 hasActiveWorkers?:boolean
 hasRunningWithoutChild?:boolean
 killGraceMs?:number
 chainTimeoutMs?:number
 delayImpl?:(ms:number)=>Promise<void>
 logError?:(msg:string)=>void
}

export async function shutdownGracefully(deps:ShutdownDeps):Promise<void>{
 const killGraceMs=deps.killGraceMs??SHUTDOWN_KILL_GRACE_MS
 const chainTimeoutMs=deps.chainTimeoutMs??SHUTDOWN_CHAIN_TIMEOUT_MS
 const delayFn=deps.delayImpl??((ms:number)=>new Promise<void>(resolve=>{
  setTimeout(resolve,ms)
 }))
 deps.clearTimers()
 const children=deps.runningChildren??[]
 const hasActive=deps.hasActiveWorkers??false
 const hasRunningWithoutChild=deps.hasRunningWithoutChild??false
 const closePromise=!hasActive&&!hasRunningWithoutChild&&children.length>0
  ?Promise.all(children.map(waitForChildClose))
  :undefined
 deps.cancelActive()
 deps.cancelRunning()
 deps.closeServer()
 deps.terminateSockets()
 if(hasActive||hasRunningWithoutChild){
  await delayFn(killGraceMs)
 }else if(closePromise){
  await waitWithTimeout(closePromise,killGraceMs,deps.delayImpl)
 }
 await waitWithTimeout(deps.pendingChain.then(()=>{},()=>{}),chainTimeoutMs,deps.delayImpl)
 try{
  await deps.closeDb()
 }catch(e){
  deps.logError?.(`Database close failed: ${safeErrorText(e)}`)
 }
 deps.exit(0)
}

export type StartCreatedSessionDeps={
 startTurn:(
  s:Session,
  dir:string,
  text:string,
  attachments:undefined,
  opts:{onPreClaimError:(err:unknown)=>Promise<void>},
 )=>Promise<boolean>
 save:(s:Session)=>Promise<void>
 notify:()=>void
 now?:()=>number
 logError?:(msg:string)=>void
}

export async function startCreatedSession(
 s:Session,
 dir:string,
 text:string,
 deps:StartCreatedSessionDeps,
):Promise<{id:string}>{
 const now=deps.now??(()=>Date.now())
 const handlePreClaimError=async(err:unknown)=>{
  const msg=safeErrorText(err,'Could not start the manager.')
  s.status='failed'
  s.phase=undefined
  s.error=msg
  s.updated=now()
  try{
   await deps.save(s)
  }catch(saveErr){
   deps.logError?.(`Session pre-claim save failed: ${safeErrorText(saveErr)}`)
  }
  deps.notify()
 }
 let started=false
 try{
  started=await deps.startTurn(s,dir,text,undefined,{
   onPreClaimError:handlePreClaimError,
  })
 }catch(err){
  await handlePreClaimError(err)
  throw Error(s.error||'Could not start the manager.')
 }
 if(!started){
  throw Error(s.error||'Could not start the manager.')
 }
 return {id:s.id}
}
