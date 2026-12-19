import {windows,python,agy,claude} from './platform'
import {spawn,type ChildProcess} from 'node:child_process'
import {readFile,readdir,writeFile,rm,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {capture,compare} from './changes'
import {parseHelium} from './history'
import type { Run } from './types'
export const helium=join(homedir(),windows?'.local/bin/helium.mjs':'.local/bin/helium'), opus=join(homedir(),'.agents/skills/orkestra/opus-worker')
export const logDir=join(homedir(),'.claude/helium/runs')
export const empty=()=>({input:0,output:0,thinking:0,cached:0,total:0})
export const clean=(s:string)=>s.replace(/(?:sk-|ghp_|github_pat_|AIza)[\w-]{15,}/g,'[redacted]').replace(/((?:api[_-]?key|password|token|secret|authorization)\s*[:=]\s*)[^\n]+/gi,'$1[redacted]')
export const active=new Map<string,{cancel:()=>void}>()
export async function execute(r:Run,dir:string,notify:()=>void){
 let child:ChildProcess|undefined, cancelled=false,killTimer:NodeJS.Timeout|undefined,timeout=false
 function cancel(){
  cancelled=true
  if(!child?.pid||child.exitCode!==null||child.signalCode)return
  const pid=child.pid
  if(windows){
   const killer=spawn(join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/pid',String(pid),'/T','/F'],{windowsHide:true})
   killer.on('error',()=>child?.kill())
   killer.on('exit',code=>{if(code)child?.kill()})
   return
  }
  try{process.kill(-pid,'SIGTERM')}catch{}
  killTimer=setTimeout(()=>{try{process.kill(-pid,'SIGKILL')}catch{}},1600)
 }
 active.set(r.id,{cancel})
 const file=join(dir,r.id+'.txt')
 const tag='osjob_'+r.id
 const isH=r.model==='helium'
 const deadline=setTimeout(()=>{timeout=true;cancel()},1200000)
 let timer:NodeJS.Timeout|undefined,done=false
 let before:Awaited<ReturnType<typeof capture>>|undefined
 try{
  const cwd=r.cwd!
  if(await realpath(cwd)!==cwd)throw Error('Project location changed. Reconnect the project.')
  if(r.mode==='edit')before=await capture(cwd)
  await writeFile(file,'Work only inside the assigned project. Do not access secrets, credentials or other directories. No delegation. '+(r.mode==='plan'?'Read only. Do not edit. ':'')+'Report changes and limitations briefly.\n'+r.brief,{mode:0o600,flag:'wx'})
  if(cancelled)return
  const args=['-C',cwd,'-M',r.mode,'-f',file]
  const script=isH?helium:opus
  const command=windows?(isH?process.execPath:python):script
  if(!command)throw Error('Install Python 3 to launch this worker.')
  const params=isH?[...args,'-E',r.effort,'-n',tag]:['--authorized-for-task',...args]
  child=spawn(command,windows?[script,...params]:params,{cwd,detached:!windows,windowsHide:true,
   env:{...process.env,HELIUM_AGY:agy,ORK_CLAUDE:claude,PYTHONUTF8:'1'},stdio:['ignore','pipe','pipe']})
  let stdout='',err='',polling=false
  child.stdout?.on('data',b=>stdout=(stdout+b).slice(-60000))
  child.stderr?.on('data',b=>err=(err+b).slice(-4000))
  async function poll(final=false){
   if(!isH||(!final&&polling))return
   polling=true
   try{
    const f=(await readdir(logDir)).find(x=>x.includes('-'+tag+'-')&&x.endsWith('.jsonl'))
    if(!f)return
    const event=parseHelium(await readFile(join(logDir,f),'utf8'),f,!final)
    if(done&&!final)return
    r.usage=event.usage;r.events=event.events
    if(final){r.files=event.files;r.report=event.report}
    else notify()
   }catch{}finally{polling=false}
  }
  timer=setInterval(()=>void poll(),1200)
  const code=await new Promise<number|null>((resolve,reject)=>{
   child!.once('error',reject);child!.once('close',resolve)
  })
  done=true;clearInterval(timer)
  await poll(true)
  if(!isH&&code===0){
   const lines=stdout.trim().split('\n')
   const info=JSON.parse(lines.pop()||'{}'),u=info.usage
   if(!u||info.model!=='claude-opus-5-5')throw Error('Cannot verify Opus result')
   const cached=u.cache_read_input_tokens||0, input=(u.input_tokens||0)+(u.cache_creation_input_tokens||0)+cached
   r.usage={input,output:u.output_tokens,thinking:u.output_tokens_details?.thinking_tokens||0,cached,total:input+u.output_tokens}
   r.report=clean(lines.join('\n')); r.events.push('Claude Code returned a verified model result')
  }
  const problem=stdout.split('\n').filter(l=>/^DENIED:|^tool error:/.test(l))
  if(problem.length)r.warn=clean(problem.join('\n').slice(-650))
  if(!r.report||code!==0)r.report=clean((err||stdout||'No report received').slice(-4500))
  r.status=code===0&&!problem.length?'success':'failed'
 }catch(e){r.status='failed';r.report=clean(String(e))}
 finally{
  done=true;clearTimeout(deadline);clearInterval(timer);clearTimeout(killTimer)
  if(cancelled){r.status=timeout?'failed':'cancelled';r.report=timeout?'Time limit reached. Inspect possible partial edits.':'Cancelled. Check for partial work.'}
  if(before)try{
   const changes=compare(before,await capture(r.cwd!))
   r.files=changes.files;r.diff=clean(changes.diff);r.warn=[r.warn,changes.warn].filter(Boolean).join(' ')
  }catch{r.warn='Snapshot unavailable. Check your project for changes.'}
  r.end=Date.now();active.delete(r.id)
  await rm(file,{force:true}).catch(()=>{})
 }
}
