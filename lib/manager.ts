// Manager sessions: a project-manager model (Astra via Codex, Claude via Claude Code, Gemini via
// Antigravity) chatting with the user inside Studio and delegating to Orkestra workers.
import {spawn,type ChildProcess} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mkdir} from 'node:fs/promises'
import {windows,agy,claude,codex} from './platform'
import {empty,clean} from './runner'
import {isDispatch,dispatchPrompt} from './handoff'
import type {Session,Manager,Message,Access,Provider,Usage} from './types'

const home=homedir()
const skill=join(home,'.agents','skills','orkestra')
export const enginePath=join(skill,'engine.mjs')
export const engineCmd=`node "${enginePath}"`
export const heliumCmd=windows?`node "${join(home,'.local','bin','helium.mjs')}"`:join(home,'.local','bin','helium')
const efforts4=['low','medium','high','xhigh'],efforts5=[...efforts4,'max']

export function managers():Manager[]{
 return [
  {provider:'codex',label:'Astra (Codex)',available:!!codex,access:['read','edit','auto'],
   models:[{id:'gpt-6.3-astra',label:'Astra 6.3',efforts:efforts4}],
   note:codex?undefined:'Install the ChatGPT desktop app or the Codex CLI and sign in.'},
  {provider:'claude',label:'Claude (Claude Code)',available:!!claude,access:['read','edit','auto'],
   models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:efforts5},{id:'claude-sonnet-5-5',label:'Sonnet 5.5',efforts:efforts5}],
   note:claude?undefined:'Install Claude Code and run: claude auth login --claudeai'},
  {provider:'agy',label:'Gemini (Antigravity)',available:!!agy,access:['read','auto'],
   models:[{id:'gemini-helium',label:'Gemini Helium',efforts:efforts4},{id:'gemini-4-neon',label:'Gemini Neon',efforts:efforts4},{id:'gemini-4-carbon',label:'Gemini Carbon',efforts:['low','medium','high']}],
   note:agy?'Antigravity cannot allow only worker commands, so Gemini managers are Read only or Full auto.':'Install Google Antigravity CLI and run: agy login'},
 ]
}
export function validChoice(provider:Provider,model:string,effort:string,access?:Access){
 const m=managers().find(m=>m.provider===provider)
 const mm=m?.models.find(x=>x.id===model)
 return !!(m&&m.available&&mm&&mm.efforts.includes(effort)&&(!access||m.access.includes(access)))
}

const accessText={
 read:'READ ONLY: you may read files and answer, but must not edit files or launch workers. Use only your built-in file read/search tools; shell commands are blocked and will end your turn.',
 edit:'EDIT + WORKERS: you may launch Orkestra workers with the commands below and, only if the user explicitly asks, edit files inside the project. Other shell commands may be denied.',
 auto:'FULL AUTO: you may run commands without approval. Stay inside the project folder and the worker briefs folder.',
}
const followupPolicy='Reminder: management-only default to conserve GPT/Claude quota — answer conversation/status directly; for work or fixes write a concise private Helium engine plan (scope, constraints, acceptance tests, effort medium|high|xhigh, no shell commands in plans) and run one blocking engine call (no polling unless asked), review concise receipt/evidence only, send specific feedback to Helium and request verification instead of taking over even small fixes unless explicitly asked, avoid repeated context, stop unproductive retries and report blockers. Opus only if explicitly allowed (never via engine).'
export function buildPrompt(s:Session,dir:string,briefs:string,text:string,first:boolean){
 if(s.access!=='read'&&isDispatch(text))return dispatchPrompt(text,first,dir)
 if(!first){
  const reminder=s.access==='read'?'Reminder: READ ONLY — no edits or workers. Keep replies direct and concise.':followupPolicy
  return `${reminder}\n\nUser message:\n${text}`
 }
 return preamble(s,dir,briefs)+text
}
function preamble(s:Session,dir:string,briefs:string){
 return `You are the project manager in Orkestra Studio, chatting with the user in a side panel. Project folder: ${dir}
Access for this session — ${accessText[s.access]}
${s.access==='read'?'':`Follow the Orkestra skill (${join(skill,'SKILL.md')}): read it before your first delegation. Default to management-only to conserve GPT and Claude quota: answer conversation and status questions directly; for work requests translate the user's intent into a concise, improved Helium plan with exact scope, constraints, and acceptance tests. Delegate all implementation, hard work, integration, tests, and corrections to Gemini Helium workers via the Orkestra engine (sequential assignments in one plan; split independent work across separate plans with disjoint files when needed). Review concise evidence and targeted findings only; send specific feedback to Helium and request verification — do not take over even small fixes unless the user explicitly asks. Avoid repeating context, stop unproductive retries, and report blockers. Only use Opus workers if the user explicitly allows it in this chat (never route Opus through the engine).
Write private plan JSON files in ${briefs} (exact schema: {"version":1,"workspaceRoot":${JSON.stringify(dir)},"assignments":[{"id":"a1","name":"<name>","instructions":"<concise brief>","mode":"edit","effort":"medium"}]}, optional wallMs, tokenBudget (best-effort, not hard enforcement), verify, checks[{path,contains}]; mode "plan" for read-only; effort medium|high|xhigh, minimum medium; no shell commands in plans; stops on failure) and launch with one blocking call (no polling unless asked):
  ${engineCmd} run "${join(briefs,'<name>.json')}"
Use submit PLAN.json then wait JOBID (or status/cancel JOBID) only when detached execution is needed. Keep full artifacts private; summarize only the compact final receipt.
`}Keep replies concise and direct; summarize what each worker did and what you verified.

User message:
`}

type Live={child:ChildProcess;cancel:()=>void}
export const running=new Map<string,Live>()

function killTree(child:ChildProcess){
 if(!child.pid||child.exitCode!==null)return
 if(windows){
  const k=spawn(join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/pid',String(child.pid),'/T','/F'],{windowsHide:true})
  k.on('error',()=>child.kill());return
 }
 try{process.kill(-child.pid,'SIGTERM')}catch{}
 setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL')}catch{}},2000)
}

function command(s:Session,dir:string,briefs:string,text:string,first:boolean):{cmd:string;args:string[];stdin?:string;env?:Record<string,string>}{
 const prompt=buildPrompt(s,dir,briefs,text,first)
 if(s.provider==='claude'){
  const allow=[engineCmd,join(skill,'opus-worker'),`python3 ${join(skill,'learn.py')}`,'git status','git diff','git log','ls']
  const perm=s.access==='read'?['--permission-mode','plan']:s.access==='edit'?['--permission-mode','acceptEdits','--allowedTools',...allow.map(c=>`Bash(${c}:*)`)]:['--dangerously-skip-permissions']
  return {cmd:claude!,stdin:prompt,args:['-p','--output-format','stream-json','--verbose','--model',s.model,'--effort',s.effort,
   ...(s.thread?['--resume',s.thread]:['--session-id',s.thread=randomUUID()]),'--add-dir',briefs,skill,...perm],
   env:{BASH_DEFAULT_TIMEOUT_MS:'1800000',BASH_MAX_TIMEOUT_MS:'3600000'}}
 }
 if(s.provider==='codex'){
  const roots=[briefs,join(home,'.claude','helium'),join(home,'.gemini'),skill]
  const sandbox=s.access==='read'?['-c','sandbox_mode="read-only"']:s.access==='edit'?['-c','sandbox_mode="workspace-write"','-c','sandbox_workspace_write.network_access=true','-c','sandbox_workspace_write.writable_roots='+JSON.stringify(roots)]:['--dangerously-bypass-approvals-and-sandbox']
  const common=['--json','--skip-git-repo-check','-m',s.model,'-c',`model_reasoning_effort="${s.effort}"`,'-c','approval_policy="never"',...sandbox]
  return {cmd:codex!,stdin:prompt,args:s.thread?['exec','resume',s.thread,...common,'-']:['exec','-C',dir,...common,'-']}
 }
 const mode=s.access==='read'?['--mode','plan']:['--mode','accept-edits','--dangerously-skip-permissions','--sandbox']
 return {cmd:agy!,args:['-p',prompt,'--model',`${s.model}-${s.effort}`,'--output-format','stream-json','--add-dir',briefs,'--add-dir',skill,...mode,...(s.thread?['--conversation',s.thread]:[])]}
}

const short=(v:unknown,n=160)=>{const t=String(v??'').replace(/\s+/g,' ').trim();return t.length>n?t.slice(0,n-1)+'…':t}
function toolLine(name:string,input:any){
 const i=input||{}
 const arg=i.command||i.CommandLine||i.file_path||i.Path||i.TargetFile||i.path||i.pattern||i.query||i.url||i.description||''
 return short(`${name}${arg?': '+arg:''}`,220)
}

// Parses one JSON event from any provider into message/usage updates.
export function parseEvent(s:Session,ev:any,add:(role:Message['role'],text:string,append?:boolean)=>void,usage:(u:Partial<Usage>)=>void){
 if(s.provider==='claude'){
  if(ev.type==='system'&&ev.subtype==='init'&&ev.session_id)s.thread=ev.session_id
  else if(ev.type==='assistant')for(const c of ev.message?.content||[]){
   if(c.type==='text'&&c.text?.trim())add('assistant',c.text)
   else if(c.type==='tool_use')add('tool',toolLine(c.name,c.input))
  }
  else if(ev.type==='user')for(const c of ev.message?.content||[]){if(c.type==='tool_result'&&c.is_error)add('tool','↳ '+short(typeof c.content==='string'?c.content:JSON.stringify(c.content),200))}
  else if(ev.type==='result'){
   const u=ev.usage||{}
   usage({input:(u.input_tokens||0)+(u.cache_creation_input_tokens||0),output:u.output_tokens||0,cached:u.cache_read_input_tokens||0,thinking:u.output_tokens_details?.thinking_tokens||0})
   if(ev.is_error)add('error',short(ev.result||ev.subtype||'Claude reported an error',600))
  }
 }else if(s.provider==='codex'){
  const it=ev.item||{}
  if(ev.type==='thread.started'&&ev.thread_id)s.thread=ev.thread_id
  else if(ev.type==='item.completed'){
   if(it.type==='agent_message'&&it.text?.trim())add('assistant',it.text)
   else if(it.type==='command_execution')add('tool',short(`$ ${it.command}${it.exit_code?` (exit ${it.exit_code})`:''}`,220))
   else if(it.type==='file_change')add('tool','Edited: '+short((it.changes||[]).map((c:any)=>c.path).join(', '),200))
   else if(it.type==='mcp_tool_call')add('tool',short(`${it.server}.${it.tool}`))
   else if(it.type==='web_search')add('tool','Search: '+short(it.query))
   else if(it.type==='error')add('error',short(it.message,600))
  }
  else if(ev.type==='turn.completed'){const u=ev.usage||{};usage({input:u.input_tokens||0,output:u.output_tokens||0,cached:u.cached_input_tokens||0,thinking:u.reasoning_output_tokens||0})}
  else if(ev.type==='turn.failed')add('error',short(ev.error?.message||'Codex turn failed',600))
  else if(ev.type==='error')add('error',short(ev.message,600))
 }else{
  const st=ev.step_update||{}
  if(ev.event==='init'&&ev.conversation_id)s.thread=ev.conversation_id
  else if(ev.event==='step_update'){
   if(st.step_type==='agent_response'&&st.text_delta)add('assistant',st.text_delta,true)
   else if(st.step_type==='tool'&&st.state==='DONE')add('tool',toolLine(st.tool_name,st.tool_info?.parameters))
   else if(st.step_type==='tool'&&st.state==='ERROR')add('tool','↳ '+short(`${st.tool_name}: ${st.tool_info?.error?.message||'failed'}`,200))
  }else if(ev.event==='result'){
   const u=ev.result?.usage||{}
   usage({input:u.input_tokens||0,output:u.output_tokens||0,cached:u.cache_read_tokens||0,thinking:u.thinking_tokens||0})
   if(ev.result?.status!=='SUCCESS')add('error',short(ev.result?.error||`Antigravity ended with status ${ev.result?.status}`,600))
   else if(!String(ev.result?.response||'').trim()&&ev.result?.denied_actions?.length)add('error',`The manager tried a blocked action (${ev.result.denied_actions.map((d:any)=>d.display_name||d.action).join(', ')}) and stopped without answering. Ask again, or start a Full auto session if it needs to run commands.`)
  }
 }
}

// Runs one user turn. Resolves when the CLI exits.
export async function turn(s:Session,dir:string,dataDir:string,text:string,changed:(final?:boolean)=>void){
 const briefs=join(dataDir,'sessions',s.id)
 await mkdir(briefs,{recursive:true,mode:0o700})
 const first=!s.thread
 const now=()=>Date.now()
 s.messages.push({id:randomUUID(),role:'user',text,at:now()})
 s.status='running';s.error=undefined;s.updated=now();changed()
 const {cmd,args,stdin,env}=command(s,dir,briefs,text,first)
 const base:Record<string,string|undefined>={...process.env,...env,NO_COLOR:'1',ORKESTRA_SESSION:s.id}
 for(const k of ['CLAUDECODE','CLAUDE_CODE_ENTRYPOINT','CLAUDE_CODE_SSE_PORT'])delete base[k]
 const child:ChildProcess=spawn(cmd,args,{cwd:dir,detached:!windows,windowsHide:true,env:base as NodeJS.ProcessEnv,stdio:[stdin===undefined?'ignore':'pipe','pipe','pipe']})
 let cancelled=false,streaming=false,buf='',err='',tick=0
 running.set(s.id,{child,cancel:()=>{cancelled=true;killTree(child)}})
 if(stdin!==undefined){child.stdin!.on('error',()=>{});child.stdin!.end(stdin)}
 const add=(role:Message['role'],t:string,append=false)=>{
  const last=s.messages.at(-1)
  if(role==='error'&&last?.role==='error'&&last.text===clean(t).slice(0,40000))return
  if(append&&streaming&&last?.role===role)last.text=(last.text+t).slice(-40000)
  else s.messages.push({id:randomUUID(),role,text:clean(t).slice(0,40000),at:now()})
  streaming=append
  if(s.messages.length>600)s.messages.splice(0,s.messages.length-600)
  s.updated=now();if(now()-tick>250){tick=now();changed()}
 }
 const usage=(u:Partial<Usage>)=>{for(const k of ['input','output','cached','thinking'] as const)s.usage[k]+=u[k]||0;s.usage.total=s.usage.input+s.usage.output}
 const line=(l:string)=>{l=l.trim();if(!l.startsWith('{'))return;try{parseEvent(s,JSON.parse(l),add,usage)}catch{}}
 child.stdout!.setEncoding('utf8').on('data',(d:string)=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){line(buf.slice(0,i));buf=buf.slice(i+1)}})
 child.stderr!.setEncoding('utf8').on('data',(d:string)=>{err=(err+d).slice(-3000)})
 const code=await new Promise<number|null>(res=>{child.on('error',e=>{err+=String(e);res(-1)});child.on('close',c=>res(c))})
 if(buf)line(buf)
 running.delete(s.id)
 if(cancelled){s.messages.push({id:randomUUID(),role:'error',text:'Stopped by you.',at:now()});s.status='idle'}
 else if(code!==0){
  const tail=clean(err).split('\n').filter(l=>l.trim()&&!/^\s*(WARN|INFO|DEBUG)|rmcp::|codex_mcp_startup/.test(l)).slice(-6).join('\n')
  if(!s.messages.slice(-3).some(m=>m.role==='error'))s.messages.push({id:randomUUID(),role:'error',text:short(tail||`The manager exited with code ${code}.`,900),at:now()})
  s.status='failed'
 }else s.status='idle'
 if(first&&s.provider==='claude'&&code!==0&&!s.messages.some(m=>m.role==='assistant'))s.thread=undefined
 s.updated=now();changed(true)
}

export function newSession(b:{project:string;provider:Provider;model:string;effort:string;access:Access;title?:string},text:string):Session{
 const t=Date.now()
 return {id:randomUUID(),title:(b.title||text).replace(/\s+/g,' ').trim().slice(0,60)||'New session',project:b.project,provider:b.provider,model:b.model,effort:b.effort,access:b.access,status:'idle',created:t,updated:t,usage:empty(),messages:[]}
}
export function info(s:Session){
 const {messages,...rest}=s
 const last=[...messages].reverse().find(m=>m.role==='assistant'||m.role==='user')
 return {...rest,preview:(last?.text||'').replace(/\s+/g,' ').slice(0,140),count:messages.length}
}
