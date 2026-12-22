import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {spawn,spawnSync,type ChildProcess} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {appendMessage,parseEvent,newSession,info,validChoice,buildPrompt,buildCeoPrompt,buildPmPrompt,contextHashFor,engineCmd,enginePath,heliumCmd,commandForRole,buildManagerEnv,EDIT_DEV_COMMANDS,turn,running,injectIntoSession,formatStreamJsonUserMessage,decideResultStdinAction,PreClaimError} from './manager'
import {uploadsDirFor} from './uploads'
import type {Access,Message,Usage,Provider} from './types'

function run(provider:Provider,events:any[]){
 const s=newSession({project:'p',provider,model:'m',effort:'low',access:'read'},'hello there')
 const out:{role:Message['role'];text:string;append?:boolean}[]=[]
 const usage:Partial<Usage>[]=[]
 for(const e of events)parseEvent(s,e,(role,text,append)=>out.push({role,text,append}),u=>usage.push(u))
 return {s,out,usage}
}

test('Claude stream-json: thread, text, tools, usage and errors',()=>{
 const {s,out,usage}=run('claude',[
  {type:'system',subtype:'init',session_id:'abc'},
  {type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'helium -C x'}},{type:'text',text:'Done.'}]}},
  {type:'user',message:{content:[{type:'tool_result',is_error:true,content:'denied'}]}},
  {type:'result',is_error:false,usage:{input_tokens:4,cache_creation_input_tokens:96,cache_read_input_tokens:50,output_tokens:10}},
  {type:'result',subtype:'error_max_turns',is_error:false,usage:{}},
 ])
 assert.equal(s.thread,'abc')
 assert.deepEqual(out.map(o=>o.role),['tool','assistant','tool','error'])
 assert.equal(out[0].text,'Bash: helium -C x')
 assert.equal(out[3].text,'error_max_turns')
 assert.deepEqual(usage[0],{input:100,output:10,cached:50,thinking:0})
})

test('Codex exec --json: thread, commands, messages and failures',()=>{
 const {s,out,usage}=run('codex',[
  {type:'thread.started',thread_id:'t1'},
  {type:'item.completed',item:{type:'command_execution',command:'ls',exit_code:1}},
  {type:'item.completed',item:{type:'agent_message',text:'Hi'}},
  {type:'turn.completed',usage:{input_tokens:20,cached_input_tokens:5,output_tokens:3}},
  {type:'turn.failed',error:{message:'limit'}},
 ])
 assert.equal(s.thread,'t1')
 assert.deepEqual(out.map(o=>[o.role,o.text]),[['tool','$ ls (exit 1)'],['assistant','Hi'],['error','limit']])
 assert.equal(usage[0].input,20)
})

test('Antigravity stream-json: streamed deltas append, blocked turns explain themselves',()=>{
 const {s,out}=run('agy',[
  {event:'init',conversation_id:'c1'},
  {event:'step_update',step_update:{step_type:'agent_response',text_delta:'Hel'}},
  {event:'step_update',step_update:{step_type:'agent_response',text_delta:'lo'}},
  {event:'step_update',step_update:{step_type:'tool',state:'DONE',tool_name:'read_file',tool_info:{parameters:{Path:'/a.py'}}}},
  {event:'result',result:{status:'SUCCESS',response:'',denied_actions:[{display_name:'Bash'}],usage:{}}},
 ])
 assert.equal(s.thread,'c1')
 assert.deepEqual(out.slice(0,2).map(o=>o.append),[true,true])
 assert.equal(out[2].text,'read_file: /a.py')
 assert.match(out[3].text,/blocked action \(Bash\)/)
})

test('session info hides messages and validates choices',()=>{
 const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'  Plan   the release ')
 s.messages.push({id:'1',role:'user',text:'Plan the release',at:1})
 const i=info(s)
 assert.equal(i.title,'Plan the release');assert.equal(i.count,1);assert.equal('messages' in i,false)
 assert.equal(validChoice('agy','gemini-helium','medium','edit'),false)
 assert.equal(validChoice('claude','claude-opus-5-5','ultra'),false)
})

test('engine command points strictly to engine.mjs without broad wildcards',()=>{
 assert.ok(enginePath.endsWith(join('.agents','skills','orkestra','engine.mjs')))
 assert.equal(engineCmd,`node "${enginePath}"`)
 assert.ok(heliumCmd.length>0)
})

test('prompts run selected model directly without worker and enforce engine when Helium worker is explicitly selected',()=>{
 // Solo non-Helium (no explicit Team worker): works directly at selected effort, never forced to Helium.
 const edit=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'xhigh',access:'edit'},'fix bug')
 const first=buildPrompt(edit,'/proj','/briefs','fix bug',true)
 assert.match(first,/Direct execution mode \(no Team worker selected\)/i)
 assert.match(first,/Astra 6\.3 \(codex\/gpt-6\.3-astra, XHigh\)/)
 assert.match(first,/XHigh effort/i)
 assert.match(first,/Do NOT delegate to Gemini Helium/i)
 assert.match(first,/even if earlier turns in this thread mentioned delegation/i)
 assert.match(first,/Opus workers if the user explicitly allows/i)
 assert.match(first,/never route Opus through the engine/i)
 assert.doesNotMatch(first,/Write private plan JSON files/)
 assert.doesNotMatch(first,/management-only/i)
 edit.thread='t1'
 edit.contextHash=contextHashFor(edit.access,edit.instructions,edit.thread,'single',edit.worker,{provider:edit.provider,model:edit.model,effort:edit.effort})
 const follow=buildPrompt(edit,'/proj','/briefs','also update docs',false)
 assert.match(follow,/EDIT \+ WORKERS/)
 assert.match(follow,/no Team worker selected/i)
 assert.match(follow,/Astra 6\.3 \(codex\/gpt-6\.3-astra, XHigh\) works directly at XHigh effort/i)
 assert.match(follow,/no Helium\/engine delegation/i)
 assert.match(follow,/Opus requires explicit user permission in this chat/i)
 assert.match(follow,/never routed through the engine/i)
 assert.match(follow,/also update docs/)
 assert.doesNotMatch(follow,/management-only/i)
 assert.doesNotMatch(follow,/Write private plan JSON files/)

 // Solo Helium (no explicit Team worker): works directly itself at High, never delegates via engine.mjs.
 const heliumSolo=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'high',access:'auto'},'refactor helper')
 const hFirst=buildPrompt(heliumSolo,'/proj','/briefs','refactor helper',true)
 assert.match(hFirst,/FULL AUTO:/)
 assert.match(hFirst,/Direct execution mode \(no Team worker selected\)/i)
 assert.match(hFirst,/Gemini Helium \(agy\/gemini-helium, High\)/)
 assert.match(hFirst,/High effort/i)
 assert.match(hFirst,/Do NOT delegate to Gemini Helium/i)
 assert.doesNotMatch(hFirst,/Write private plan JSON files/)
 heliumSolo.thread='h-t1'
 heliumSolo.contextHash=contextHashFor(heliumSolo.access,heliumSolo.instructions,heliumSolo.thread,'single',heliumSolo.worker,{provider:heliumSolo.provider,model:heliumSolo.model,effort:heliumSolo.effort})
 const hFollow=buildPrompt(heliumSolo,'/proj','/briefs','add edge case check',false)
 assert.match(hFollow,/FULL AUTO — no Team worker selected/i)
 assert.match(hFollow,/Gemini Helium \(agy\/gemini-helium, High\) works directly at High effort/i)
 assert.match(hFollow,/no Helium\/engine delegation/i)
 assert.doesNotMatch(hFollow,/management-only/i)

 // Effort change on resumed session rotates contextHash and resends full preamble with new effort.
 edit.effort='medium'
 const effortChanged=buildPrompt(edit,'/proj','/briefs','switch effort',false)
 assert.match(effortChanged,/Direct execution mode \(no Team worker selected\)/i)
 assert.match(effortChanged,/Astra 6\.3 \(codex\/gpt-6\.3-astra, Medium\)/)
 assert.match(effortChanged,/Medium effort/i)
 const effortCmd=commandForRole({role:'single',provider:edit.provider,model:edit.model,effort:edit.effort,access:edit.access,thread:edit.thread,dir:'/proj',briefs:'/briefs',prompt:'x',skillDir:'/s',bin:'codex',teamMode:false})
 assert.ok(effortCmd.args.includes('model_reasoning_effort="medium"'))

 // Explicit Helium Team worker still enforces management-only default with engine on initial and follow-up turns.
 const delegated=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit',worker:{provider:'agy',model:'gemini-helium',effort:'high'}},'fix bug')
 const dFirst=buildPrompt(delegated,'/proj','/briefs','fix bug',true)
 assert.match(dFirst,/management-only/i)
 assert.match(dFirst,/scope, constraints, and acceptance tests/i)
 assert.match(dFirst,/do not take over even small fixes unless the user explicitly asks/i)
 assert.match(dFirst,/minimum medium/i)
 assert.match(dFirst,/Opus workers if the user explicitly allows/i)
 assert.match(dFirst,/never route Opus through the engine/i)
 assert.match(dFirst,/stop unproductive retries/i)
 assert.match(dFirst,/engine\.mjs/)
 assert.match(dFirst,/one blocking call \(no polling unless asked\)/i)
 assert.match(dFirst,/submit PLAN\.json then wait JOBID/i)
 assert.match(dFirst,/"version":1/)
 assert.match(dFirst,/"workspaceRoot":"\/proj"/)
 assert.match(dFirst,/not hard enforcement/i)
 assert.match(dFirst,/no shell commands in plans/i)
 assert.match(dFirst,/stops on failure/i)
 assert.ok(dFirst.includes(engineCmd))
 const winFirst=buildPrompt(delegated,'C:\\proj\\demo','C:\\briefs','fix bug',true)
 assert.ok(winFirst.includes('"workspaceRoot":"C:\\\\proj\\\\demo"'))
 delegated.thread='d1'
 delegated.contextHash=contextHashFor(delegated.access,delegated.instructions,delegated.thread,'single',delegated.worker,{provider:delegated.provider,model:delegated.model,effort:delegated.effort})
 const dFollow=buildPrompt(delegated,'/proj','/briefs','also update docs',false)
 assert.match(dFollow,/EDIT \+ WORKERS/)
 assert.match(dFollow,/management-only/i)
 assert.match(dFollow,/engine plan/i)
 assert.match(dFollow,/explicitly asked/i)
 assert.match(dFollow,/Selected Team worker: Gemini Helium/i)
 assert.match(dFollow,/Opus requires explicit user permission in this chat/i)
 assert.match(dFollow,/never routed through the engine/i)
 assert.match(dFollow,/also update docs/)
 assert.doesNotMatch(dFollow,/Write private plan JSON files/)

 // Clearing explicit worker rotates contextHash and resends direct execution preamble.
 delete delegated.worker
 const afterClear=buildPrompt(delegated,'/proj','/briefs','now do it yourself',false)
 assert.match(afterClear,/Direct execution mode \(no Team worker selected\)/i)
 assert.match(afterClear,/Astra 6\.3 \(codex\/gpt-6\.3-astra, Medium\)/)
 assert.match(afterClear,/even if earlier turns in this thread mentioned delegation/i)
 assert.doesNotMatch(afterClear,/Write private plan JSON files/)

 // Read-only solo session stays strictly read-only on first and follow-up turns.
 const ro=newSession({project:'p',provider:'claude',model:'claude-sonnet-5-5',effort:'medium',access:'read'},'explain')
 const roFirst=buildPrompt(ro,'/proj','/briefs','explain',true)
 assert.match(roFirst,/READ ONLY/)
 assert.match(roFirst,/Sonnet 5\.5 \(claude\/claude-sonnet-5-5, Medium\)/)
 assert.doesNotMatch(roFirst,/Write private plan JSON files/)
 ro.thread='ro1'
 ro.contextHash=contextHashFor(ro.access,ro.instructions,ro.thread,'single',ro.worker,{provider:ro.provider,model:ro.model,effort:ro.effort})
 const roFollow=buildPrompt(ro,'/proj','/briefs','more detail',false)
 assert.match(roFollow,/READ ONLY/)
 assert.match(roFollow,/Sonnet 5\.5 \(claude\/claude-sonnet-5-5, Medium\) answers directly at Medium effort/i)
 assert.match(roFollow,/Opus requires explicit user permission in this chat/i)
 assert.match(roFollow,/never routed through the engine/i)
 assert.doesNotMatch(roFollow,/engine plan/)
 assert.doesNotMatch(roFollow,/Helium brief/)
})

test('/dispatch overrides initial and follow-up prompts for edit/auto only',()=>{
 for(const access of ['edit','auto'] as const){
  const s=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access},'/dispatch ship it')
  for(const first of [true,false]){
   const prompt=buildPrompt(s,'/proj','/briefs','/dispatch ship it',first)
   assert.match(prompt,/DO NOT execute tools/i)
   assert.match(prompt,/standalone raw JSON object/i)
   assert.match(prompt,/"kind":"helium"/)
   assert.match(prompt,/ship it/)
   assert.doesNotMatch(prompt,/Write private plan JSON files/)
   assert.doesNotMatch(prompt,/engine\.mjs/)
  }
  assert.match(buildPrompt(s,'/proj','/briefs','/dispatchship',true),/Direct execution mode \(no Team worker selected\)/i)
  assert.match(buildPrompt(s,'/proj','/briefs','/dispatch   ',false),/Direct execution mode \(no Team worker selected\)/i)
  const sw=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access,worker:{provider:'agy',model:'gemini-helium',effort:'high'}},'/dispatch ship it')
  assert.match(buildPrompt(sw,'/proj','/briefs','/dispatchship',true),/Write private plan JSON files/)
  assert.match(buildPrompt(sw,'/proj','/briefs','/dispatch   ',false),/management-only/i)
 }
 const ro=newSession({project:'p',provider:'claude',model:'claude-sonnet-5-5',effort:'medium',access:'read'},'/dispatch read')
 assert.match(buildPrompt(ro,'/proj','/briefs','/dispatch read',true),/READ ONLY/)
 assert.doesNotMatch(buildPrompt(ro,'/proj','/briefs','/dispatch read',true),/"kind":"helium"/)
 assert.match(buildPrompt(ro,'/proj','/briefs','/dispatch read',false),/READ ONLY/)
 assert.doesNotMatch(buildPrompt(ro,'/proj','/briefs','/dispatch read',false),/"kind":"helium"/)
})

test('installer installs engine without clobbering custom files and upgrades SKILL.md idempotently',()=>{
 const repoRoot=resolve(fileURLToPath(new URL('..',import.meta.url)))
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-install-test-'))
 try{
  const fakeStudio=join(tmp,'studio')
  const fakeHome=join(tmp,'home')
  const setupDir=join(fakeStudio,'setup')
  const orkDir=join(setupDir,'orkestra')
  mkdirSync(join(orkDir,'agents'),{recursive:true})
  mkdirSync(fakeHome,{recursive:true})
  copyFileSync(join(repoRoot,'setup','install.mjs'),join(setupDir,'install.mjs'))
  copyFileSync(join(repoRoot,'setup','orkestra','SKILL.md'),join(orkDir,'SKILL.md'))
  writeFileSync(join(setupDir,'engine.mjs'),'// engine v1\n')
  writeFileSync(join(setupDir,process.platform==='win32'?'helium.mjs':'helium'),'// helium stub\n')
  for(const f of ['learn.py','opus-worker','astra-review','agents/openai.yaml'])writeFileSync(join(orkDir,f),'stub\n')

  const skillDir=join(fakeHome,'.agents','skills','orkestra')
  const skillFile=join(skillDir,'SKILL.md')
  const customFile=join(skillDir,'custom.txt')
  const expFile=join(skillDir,'experience.json')
  mkdirSync(skillDir,{recursive:true})
  const customSkill='---\nname: orkestra\ndescription: custom desc\n---\n\n# Orkestra Custom\n\nKeep my account preference and learn.py notes.\n\nOld command: "$HOME/.local/bin/helium" -C /p\n'
  writeFileSync(skillFile,customSkill)
  writeFileSync(customFile,'do not touch')
  writeFileSync(expFile,'{"entries":[1]}')

  const env={...process.env,HOME:fakeHome,USERPROFILE:fakeHome,HOMEDRIVE:'',HOMEPATH:''}
  const run=(...args:string[])=>spawnSync(process.execPath,[join(setupDir,'install.mjs'),...args],{env,encoding:'utf8'})

  const canonicalStudio=realpathSync(fakeStudio)
  const r1=run()
  assert.equal(r1.status,0,r1.stderr)
  assert.equal(readFileSync(join(skillDir,'engine.mjs'),'utf8'),'// engine v1\n')
  assert.equal(readFileSync(join(skillDir,'engine-root.txt'),'utf8'),canonicalStudio+'\n')
  assert.equal(readFileSync(skillFile,'utf8'),customSkill)
  assert.equal(readFileSync(customFile,'utf8'),'do not touch')
  assert.equal(readFileSync(expFile,'utf8'),'{"entries":[1]}')

  writeFileSync(join(setupDir,'engine.mjs'),'// engine v2\n')
  const r2=run('--upgrade-engine')
  assert.equal(r2.status,0,r2.stderr)
  assert.equal(readFileSync(join(skillDir,'engine.mjs'),'utf8'),'// engine v2\n')
  assert.equal(readFileSync(join(skillDir,'engine-root.txt'),'utf8'),canonicalStudio+'\n')
  const upgraded=readFileSync(skillFile,'utf8')
  assert.ok(upgraded.startsWith('---\nname: orkestra\ndescription: custom desc\n---\n\n<!-- orkestra-engine:start -->'))
  assert.ok(upgraded.includes('Keep my account preference and learn.py notes.'))
  assert.ok(upgraded.includes('Old command: "$HOME/.local/bin/helium" -C /p'))
  assert.ok(upgraded.indexOf('<!-- orkestra-engine:end -->')<upgraded.indexOf('Old command:'))
  assert.equal(readFileSync(customFile,'utf8'),'do not touch')
  assert.equal(readFileSync(expFile,'utf8'),'{"entries":[1]}')
  const backups=readdirSync(join(skillDir,'.backups'))
  assert.equal(backups.length,1)
  assert.equal(readFileSync(join(skillDir,'.backups',backups[0]),'utf8'),customSkill)

  const r3=run('--upgrade-engine')
  assert.equal(r3.status,0,r3.stderr)
  assert.equal(readFileSync(skillFile,'utf8'),upgraded)
  assert.equal(readdirSync(join(skillDir,'.backups')).length,1)

  const broken='---\nname: orkestra\n---\n<!-- orkestra-engine:start -->\nunclosed\n'
  writeFileSync(skillFile,broken)
  const r4=run('--upgrade-engine')
  assert.notEqual(r4.status,0)
  assert.equal(readFileSync(skillFile,'utf8'),broken)
  assert.ok(existsSync(join(skillDir,'engine.mjs')))
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('Claude Edit + workers can build, test, commit and push without approval prompts',()=>{
 const base={role:'single' as const,provider:'claude' as Provider,model:'claude-opus-5-5',effort:'high',dir:'/p',briefs:'/b',prompt:'x',skillDir:'/s',bin:'claude',teamMode:false}
 const edit=commandForRole({...base,access:'edit'}).args
 assert.ok(edit.includes('acceptEdits'))
 for(const c of ['npm','npx','node','git'])assert.ok(edit.includes(`Bash(${c}:*)`),`missing ${c}`)
 assert.equal(edit.includes('--dangerously-skip-permissions'),false)
 const read=commandForRole({...base,access:'read'}).args
 assert.equal(read.some(a=>a.startsWith('Bash(')),false)
})

type StreamFakeChild={
 cmd:string
 args:string[]
 writes:string[]
 stdinEnded:()=>boolean
 emit:(ev:any)=>void
 emitError:(err:Error)=>void
 emitExit:(code:number|null,signal?:NodeJS.Signals|null)=>void
 close:(code:number|null)=>void
 rawStdin:PassThrough
}

function makeStreamFakeSpawn(onSpawn:(fc:StreamFakeChild)=>void|Promise<void>){
 const pendingErrors:unknown[]=[]
 const spawnImpl=((cmd:string,args:readonly string[]=[])=>{
  const stdin=new PassThrough()
  const stdout=new PassThrough()
  const stderr=new PassThrough()
  const writes:string[]=[]
  let ended=false
  let closed=false
  const origWrite=stdin.write.bind(stdin)
  stdin.write=((chunk:any,...rest:any[])=>{
   if(chunk!==undefined)writes.push(String(chunk))
   return (origWrite as (...a:any[])=>boolean)(chunk,...rest)
  }) as typeof stdin.write
  stdin.on('finish',()=>{ended=true})
  const child=new EventEmitter() as EventEmitter&{
   stdin:PassThrough
   stdout:PassThrough
   stderr:PassThrough
   exitCode:number|null
   signalCode:NodeJS.Signals|null
   pid:number|undefined
   kill:(sig?:NodeJS.Signals)=>boolean
  }
  child.stdin=stdin
  child.stdout=stdout
  child.stderr=stderr
  child.exitCode=null
  child.signalCode=null
  child.pid=undefined
  const emit=(ev:any)=>{if(!closed)stdout.write(JSON.stringify(ev)+'\n')}
  const emitExit=(code:number|null,signal:NodeJS.Signals|null=null)=>{
   child.exitCode=code
   child.signalCode=signal
   child.emit('exit',code,signal)
  }
  const close=(code:number|null)=>{
   if(closed)return
   closed=true
   child.exitCode=code
   stdout.end()
   stderr.end()
   child.emit('close',code)
  }
  child.kill=(sig:NodeJS.Signals='SIGTERM')=>{
   child.signalCode=sig
   setImmediate(()=>close(null))
   return true
  }
  const fc:StreamFakeChild={
   cmd,
   args:[...args],
   writes,
   stdinEnded:()=>ended||stdin.writableEnded,
   emit,
   emitError:(err:Error)=>{stdin.emit('error',err)},
   emitExit,
   close,
   rawStdin:stdin,
  }
  setImmediate(()=>{
   Promise.resolve()
    .then(()=>onSpawn(fc))
    .catch(err=>{pendingErrors.push(err);close(-1)})
  })
  return child as unknown as ChildProcess
 }) as unknown as typeof spawn
 return {spawnImpl,assertNoSpawnErrors:()=>{if(pendingErrors.length>0)throw pendingErrors[0]}}
}

test('Claude live inject writes single-line stream-json, attaches uploads --add-dir on text-only turn, and formats injected images with Read instruction',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-ok-'))
 try{
  const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hello text only')
  const expectedUploads=uploadsDirFor(tmp,s.id)
  const imgPath=join(expectedUploads,'11111111-1111-1111-1111-111111111111.png')
  let sawAddDir=false
  const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
   assert.equal(existsSync(expectedUploads),true)
   const realExpectedUploads=realpathSync(expectedUploads)
   const addDirValues=fc.args.reduce<string[]>((acc,a,i)=>a==='--add-dir'&&fc.args[i+1]?[...acc,fc.args[i+1]]:acc,[])
   assert.ok(addDirValues.includes(realExpectedUploads))
   sawAddDir=true
   fc.emit({type:'system',subtype:'init',session_id:'cl-ok'})
   const m1=await injectIntoSession(s,{text:'follow up'})
   assert.ok(m1)
   assert.equal(m1.delivery,'delivered')
   assert.equal(fc.writes.length,2)
   assert.equal(fc.writes[1],formatStreamJsonUserMessage('follow up'))
   assert.ok(fc.writes[1].endsWith('\n'))
   assert.equal(fc.writes[1].slice(0,-1).includes('\n'),false)
   const m2=await injectIntoSession(s,{text:'check screenshot',images:[{path:imgPath,name:'shot.png'}]})
   assert.ok(m2)
   assert.equal(m2.delivery,'delivered')
   assert.equal(fc.writes.length,3)
   assert.ok(fc.writes[2].endsWith('\n'))
   assert.equal(fc.writes[2].slice(0,-1).includes('\n'),false)
   const parsed=JSON.parse(fc.writes[2])
   assert.equal(parsed.type,'user')
   assert.equal(parsed.message.role,'user')
   assert.match(parsed.message.content,/Read tool/)
   assert.ok(parsed.message.content.includes(imgPath))
   assert.ok(parsed.message.content.includes('shot.png'))
   fc.emit({type:'assistant',message:{content:[{type:'text',text:'Done.'}]}})
   fc.emit({type:'result',is_error:false,usage:{input_tokens:4,output_tokens:2}})
   fc.rawStdin.once('finish',()=>fc.close(0))
  })
  const outcome=await turn(s,tmp,tmp,'hello text only',()=>{},{
   spawn:spawnImpl,
   available:{claude:true},
   binaries:{claude:'/fake/claude'},
   skillDir:'/fake/skill',
   claudeResultGraceMs:25,
  })
  assertNoSpawnErrors()
  assert.equal(outcome,'completed')
  assert.equal(sawAddDir,true)
  assert.equal(running.has(s.id),false)
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('Claude inject returns false with zero writes after final result, after exit, after cancel, and after stdin error',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-guards-'))
 try{
  // 1. After final result
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    const savedInject=running.get(s.id)!.inject!
    fc.emit({type:'system',subtype:'init',session_id:'cl-res'})
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'Done.'}]}})
    fc.emit({type:'result',is_error:false,usage:{input_tokens:1,output_tokens:1}})
    const writesBefore=fc.writes.length
    assert.equal(await savedInject({text:'after result'}),false)
    assert.equal(await injectIntoSession(s,{text:'after result'}),null)
    assert.equal(fc.writes.length,writesBefore)
    assert.equal(fc.stdinEnded(),true)
    fc.close(0)
   })
   assert.equal(await turn(s,tmp,tmp,'hi',()=>{},{spawn:spawnImpl,available:{claude:true},binaries:{claude:'/fake/claude'},skillDir:'/fake/skill'}),'completed')
   assertNoSpawnErrors()
  }
  // 2. After exit (before close)
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    const savedInject=running.get(s.id)!.inject!
    fc.emit({type:'system',subtype:'init',session_id:'cl-exit'})
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'Bye.'}]}})
    fc.emitExit(0)
    const writesBefore=fc.writes.length
    assert.equal(await savedInject({text:'after exit'}),false)
    assert.equal(await injectIntoSession(s,{text:'after exit'}),null)
    assert.equal(fc.writes.length,writesBefore)
    fc.close(0)
   })
   assert.equal(await turn(s,tmp,tmp,'hi',()=>{},{spawn:spawnImpl,available:{claude:true},binaries:{claude:'/fake/claude'},skillDir:'/fake/skill'}),'completed')
   assertNoSpawnErrors()
  }
  // 3. After cancel
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    const savedInject=running.get(s.id)!.inject!
    running.get(s.id)!.cancel()
    const writesBefore=fc.writes.length
    assert.equal(await savedInject({text:'after cancel'}),false)
    assert.equal(await injectIntoSession(s,{text:'after cancel'}),null)
    assert.equal(fc.writes.length,writesBefore)
    assert.equal(fc.stdinEnded(),true)
   })
   assert.equal(await turn(s,tmp,tmp,'hi',()=>{},{spawn:spawnImpl,available:{claude:true},binaries:{claude:'/fake/claude'},skillDir:'/fake/skill'}),'cancelled')
   assertNoSpawnErrors()
  }
  // 4. After stdin error
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    const savedInject=running.get(s.id)!.inject!
    fc.emit({type:'system',subtype:'init',session_id:'cl-err'})
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'Still ok.'}]}})
    fc.emitError(new Error('EPIPE'))
    const writesBefore=fc.writes.length
    assert.equal(await savedInject({text:'after error'}),false)
    assert.equal(await injectIntoSession(s,{text:'after error'}),null)
    assert.equal(fc.writes.length,writesBefore)
    assert.equal(fc.stdinEnded(),true)
    fc.close(0)
   })
   assert.equal(await turn(s,tmp,tmp,'hi',()=>{},{spawn:spawnImpl,available:{claude:true},binaries:{claude:'/fake/claude'},skillDir:'/fake/skill'}),'completed')
   assertNoSpawnErrors()
  }
  // 5. Role without upload access rejects image injection
  {
   const s=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'read'},'hi')
   let called=false
   running.set(s.id,{cancel:()=>{},inject:async()=>{called=true;return true},canReadUploads:false})
   try{
    assert.equal(await injectIntoSession(s,{text:'img',images:[{path:'/abs/a.png',name:'a.png'}]}),null)
    assert.equal(called,false)
    assert.equal(s.messages.length,0)
   }finally{
    running.delete(s.id)
   }
  }
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('Claude async stdin.write error closes stdin, does not append delivered message, and allows caller fallback enqueue',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-async-err-'))
 try{
  const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
  const queued:string[]=[]
  const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
   fc.emit({type:'system',subtype:'init',session_id:'cl-async-err'})
   const origWrite=fc.rawStdin.write.bind(fc.rawStdin)
   fc.rawStdin.write=((chunk:any,...rest:any[])=>{
    const cb=typeof rest[0]==='function'?rest[0]:typeof rest[1]==='function'?rest[1]:undefined
    if(cb){
     setImmediate(()=>cb(new Error('EPIPE')))
     return false
    }
    return (origWrite as (...a:any[])=>boolean)(chunk,...rest)
   }) as typeof fc.rawStdin.write

   const countBefore=s.messages.length
   const delivered=await injectIntoSession(s,{text:'async failing note'})
   assert.equal(delivered,null)
   assert.equal(s.messages.length,countBefore)
   assert.equal(fc.stdinEnded(),true)
   // Caller fallback enqueues instead of claiming delivery
   if(!delivered)queued.push('async failing note')
   assert.equal(await injectIntoSession(s,{text:'after async failure'}),null)
   fc.emit({type:'assistant',message:{content:[{type:'text',text:'Done.'}]}})
   fc.emit({type:'result',is_error:false,usage:{input_tokens:2,output_tokens:1}})
   fc.close(0)
  })
  const outcome=await turn(s,tmp,tmp,'hi',()=>{},{spawn:spawnImpl,available:{claude:true},binaries:{claude:'/fake/claude'},skillDir:'/fake/skill'})
  assertNoSpawnErrors()
  assert.equal(outcome,'completed')
  assert.deepEqual(queued,['async failing note'])
  assert.equal(s.messages.some(m=>m.text==='async failing note'),false)
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('turn skips --add-dir and refuses image injection when session dir is a symlink',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-turn-symlink-'))
 try{
  const otherDir=join(tmp,'sessions','other-target')
  mkdirSync(join(otherDir,'uploads'),{recursive:true})
  const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
  symlinkSync(otherDir,join(tmp,'sessions',s.id),'dir')
  const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
   assert.equal(fc.args.includes('--add-dir'),true)
   const addDirValues=fc.args.reduce<string[]>((acc,a,i)=>a==='--add-dir'&&fc.args[i+1]?[...acc,fc.args[i+1]]:acc,[])
   assert.equal(addDirValues.some(v=>v.endsWith('uploads')),false)
   assert.equal(await injectIntoSession(s,{text:'img',images:[{path:'/abs/a.png',name:'a.png'}]}),null)
   fc.emit({type:'system',subtype:'init',session_id:'cl-sym'})
   fc.emit({type:'assistant',message:{content:[{type:'text',text:'Ok.'}]}})
   fc.emit({type:'result',is_error:false,usage:{input_tokens:1,output_tokens:1}})
   fc.rawStdin.once('finish',()=>fc.close(0))
  })
  const outcome=await turn(s,tmp,tmp,'hi',()=>{},{spawn:spawnImpl,available:{claude:true},binaries:{claude:'/fake/claude'},skillDir:'/fake/skill',claudeResultGraceMs:25})
  assertNoSpawnErrors()
  assert.equal(outcome,'completed')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('Claude folded single result closes stdin via grace timer and per-message results close after last result',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-results-'))
 try{
  // Folded: 1 injection, only 1 result emitted -> grace timer closes stdin
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   let closedByGrace=false
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    fc.emit({type:'system',subtype:'init',session_id:'cl-fold'})
    assert.ok(await injectIntoSession(s,{text:'folded msg'}))
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'Handled both.'}]}})
    fc.emit({type:'result',is_error:false,usage:{input_tokens:5,output_tokens:2}})
    assert.equal(fc.stdinEnded(),false)
    fc.rawStdin.once('finish',()=>{closedByGrace=true;fc.close(0)})
   })
   const outcome=await turn(s,tmp,tmp,'hi',()=>{},{
    spawn:spawnImpl,
    available:{claude:true},
    binaries:{claude:'/fake/claude'},
    skillDir:'/fake/skill',
    claudeResultGraceMs:25,
   })
   assertNoSpawnErrors()
   assert.equal(outcome,'completed')
   assert.equal(closedByGrace,true)
   assert.equal(running.has(s.id),false)
  }
  // Per-message: 1 injection, 2 results emitted -> stays open after 1st, closes immediately after 2nd
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   let openAfterFirst=false
   let closedAfterSecond=false
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    fc.emit({type:'system',subtype:'init',session_id:'cl-multi'})
    assert.ok(await injectIntoSession(s,{text:'second msg'}))
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'First reply.'}]}})
    fc.emit({type:'result',is_error:false,usage:{input_tokens:5,output_tokens:2}})
    openAfterFirst=!fc.stdinEnded()
    fc.rawStdin.once('finish',()=>{fc.close(0)})
    setImmediate(()=>{
     fc.emit({type:'assistant',message:{content:[{type:'text',text:'Second reply.'}]}})
     fc.emit({type:'result',is_error:false,usage:{input_tokens:6,output_tokens:3}})
     closedAfterSecond=fc.stdinEnded()
    })
   })
   const outcome=await turn(s,tmp,tmp,'hi',()=>{},{
    spawn:spawnImpl,
    available:{claude:true},
    binaries:{claude:'/fake/claude'},
    skillDir:'/fake/skill',
    claudeResultGraceMs:5000,
   })
   assertNoSpawnErrors()
   assert.equal(outcome,'completed')
   assert.equal(openAfterFirst,true)
   assert.equal(closedAfterSecond,true)
   assert.equal(s.usage.input,11)
   assert.equal(s.usage.output,5)
   assert.equal(s.messages.filter(m=>m.role==='assistant').length,2)
  }
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('decideResultStdinAction closes on error or exhausted submitted writes and waits during in-flight write',()=>{
 assert.equal(decideResultStdinAction({isError:false,resultsSeen:1,submittedCount:0}),'close')
 assert.equal(decideResultStdinAction({isError:false,resultsSeen:1,submittedCount:1}),'grace')
 assert.equal(decideResultStdinAction({isError:false,resultsSeen:2,submittedCount:1}),'close')
 assert.equal(decideResultStdinAction({isError:true,resultsSeen:1,submittedCount:1}),'close')
})

test('Claude result emitted while stdin.write callback is deferred keeps stdin open and avoids re-queueing',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-race-'))
 try{
  // 1. In-flight write succeeds after result arrives -> stdin stays open, prompt delivered once, not re-queued
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   const queued:string[]=[]
   let closedByGrace=false
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    fc.emit({type:'system',subtype:'init',session_id:'cl-race-ok'})
    const origWrite=fc.rawStdin.write.bind(fc.rawStdin)
    let deferredCb:((err?:Error|null)=>void)|undefined
    fc.rawStdin.write=((chunk:any,...rest:any[])=>{
     const cb=typeof rest[0]==='function'?rest[0]:typeof rest[1]==='function'?rest[1]:undefined
     if(cb){
      fc.writes.push(String(chunk))
      deferredCb=cb
      return true
     }
     return (origWrite as (...a:any[])=>boolean)(chunk,...rest)
    }) as typeof fc.rawStdin.write

    const injectPromise=injectIntoSession(s,{text:'in-flight note'})
    assert.ok(deferredCb)
    assert.equal(fc.writes.length,2)
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'First reply.'}]}})
    fc.emit({type:'result',is_error:false,usage:{input_tokens:4,output_tokens:2}})
    assert.equal(fc.stdinEnded(),false)

    deferredCb!(null)
    const delivered=await injectPromise
    assert.ok(delivered)
    assert.equal(delivered.delivery,'delivered')
    if(!delivered)queued.push('in-flight note')
    assert.deepEqual(queued,[])
    assert.equal(fc.writes.length,2)
    fc.rawStdin.once('finish',()=>{closedByGrace=true;fc.close(0)})
   })
   const outcome=await turn(s,tmp,tmp,'hi',()=>{},{
    spawn:spawnImpl,
    available:{claude:true},
    binaries:{claude:'/fake/claude'},
    skillDir:'/fake/skill',
    claudeResultGraceMs:25,
   })
   assertNoSpawnErrors()
   assert.equal(outcome,'completed')
   assert.equal(closedByGrace,true)
   assert.deepEqual(queued,[])
  }
  // 2. Normal single-turn close still ends stdin immediately on result
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   let closedImmediately=false
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    fc.emit({type:'system',subtype:'init',session_id:'cl-single-close'})
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'Done.'}]}})
    fc.emit({type:'result',is_error:false,usage:{input_tokens:3,output_tokens:1}})
    closedImmediately=fc.stdinEnded()
    fc.close(0)
   })
   const outcome=await turn(s,tmp,tmp,'hi',()=>{},{
    spawn:spawnImpl,
    available:{claude:true},
    binaries:{claude:'/fake/claude'},
    skillDir:'/fake/skill',
    claudeResultGraceMs:5000,
   })
   assertNoSpawnErrors()
   assert.equal(outcome,'completed')
   assert.equal(closedImmediately,true)
  }
  // 3. Deferred write callback reporting an error still closes stdin and resolves false
  {
   const s=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
   const queued:string[]=[]
   const {spawnImpl,assertNoSpawnErrors}=makeStreamFakeSpawn(async fc=>{
    fc.emit({type:'system',subtype:'init',session_id:'cl-race-err'})
    const origWrite=fc.rawStdin.write.bind(fc.rawStdin)
    let deferredCb:((err?:Error|null)=>void)|undefined
    fc.rawStdin.write=((chunk:any,...rest:any[])=>{
     const cb=typeof rest[0]==='function'?rest[0]:typeof rest[1]==='function'?rest[1]:undefined
     if(cb){
      fc.writes.push(String(chunk))
      deferredCb=cb
      return true
     }
     return (origWrite as (...a:any[])=>boolean)(chunk,...rest)
    }) as typeof fc.rawStdin.write

    const injectPromise=injectIntoSession(s,{text:'failing in-flight note'})
    assert.ok(deferredCb)
    fc.emit({type:'assistant',message:{content:[{type:'text',text:'First reply.'}]}})
    fc.emit({type:'result',is_error:false,usage:{input_tokens:2,output_tokens:1}})
    assert.equal(fc.stdinEnded(),false)

    deferredCb!(new Error('EPIPE'))
    const delivered=await injectPromise
    assert.equal(delivered,null)
    assert.equal(fc.stdinEnded(),true)
    if(!delivered)queued.push('failing in-flight note')
    fc.close(0)
   })
   const outcome=await turn(s,tmp,tmp,'hi',()=>{},{
    spawn:spawnImpl,
    available:{claude:true},
    binaries:{claude:'/fake/claude'},
    skillDir:'/fake/skill',
    claudeResultGraceMs:5000,
   })
   assertNoSpawnErrors()
   assert.equal(outcome,'completed')
   assert.deepEqual(queued,['failing in-flight note'])
   assert.equal(s.messages.some(m=>m.text==='failing in-flight note'),false)
  }
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('appendMessage re-redacts split secrets when streaming, preserves prose, and dedupes identical errors',()=>{
 // ghp_ + 36 chars split across two streaming chunks
 const ghpSecret='ghp_1234567890abcdefghijklmnopqrstuvwxyz'
 const sGhp=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'low',access:'read'},'hi')
 let streaming=appendMessage(sGhp,'assistant','Here is ghp_1234567890ab',undefined,true,false,()=>1)
 streaming=appendMessage(sGhp,'assistant','cdefghijklmnopqrstuvwxyz done.',undefined,true,streaming,()=>2)
 assert.equal(streaming,true)
 assert.equal(sGhp.messages.length,1)
 assert.equal(sGhp.messages[0]!.text,'Here is [redacted] done.')
 assert.equal(sGhp.messages[0]!.text.includes(ghpSecret),false)
 assert.equal(sGhp.messages[0]!.text.includes('ghp_1234567890ab'),false)
 assert.equal(sGhp.messages[0]!.text.includes('cdefghijklmnopqrstuvwxyz'),false)

 // sk-ant- key split across two streaming chunks
 const skAntSecret='sk-ant-api03-1234567890abcdef'
 const sSk=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'low',access:'read'},'hi')
 let skStreaming=appendMessage(sSk,'assistant','Key sk-ant-api03',undefined,true,false,()=>1)
 skStreaming=appendMessage(sSk,'assistant','-1234567890abcdef done.',undefined,true,skStreaming,()=>2)
 assert.equal(skStreaming,true)
 assert.equal(sSk.messages.length,1)
 assert.equal(sSk.messages[0]!.text,'Key [redacted] done.')
 assert.equal(sSk.messages[0]!.text.includes(skAntSecret),false)
 assert.equal(sSk.messages[0]!.text.includes('sk-ant-api03'),false)
 assert.equal(sSk.messages[0]!.text.includes('-1234567890abcdef'),false)

 // Ordinary split prose is preserved exactly
 const sProse=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'low',access:'read'},'hi')
 let proseStreaming=appendMessage(sProse,'assistant','Ordinary split ',undefined,true,false,()=>1)
 proseStreaming=appendMessage(sProse,'assistant','prose stays exact.',undefined,true,proseStreaming,()=>2)
 assert.equal(proseStreaming,true)
 assert.equal(sProse.messages.length,1)
 assert.equal(sProse.messages[0]!.text,'Ordinary split prose stays exact.')

 // Repeated identical error messages are deduped
 const sErr=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'low',access:'read'},'hi')
 assert.equal(appendMessage(sErr,'error','Boom failed',undefined,false,false,()=>10),false)
 assert.equal(appendMessage(sErr,'error','Boom failed',undefined,false,false,()=>20),false)
 assert.equal(appendMessage(sErr,'error','Boom failed',undefined,false,true,()=>25),true)
 assert.equal(sErr.messages.length,1)
 assert.equal(sErr.messages[0]!.text,'Boom failed')
 assert.equal(appendMessage(sErr,'error','Different error',undefined,false,false,()=>30),false)
 assert.equal(sErr.messages.length,2)
 assert.equal(sErr.messages[1]!.text,'Different error')
})

test('prompt context hash elides unchanged instructions/policy on resumed turns and resends on changes or resets',()=>{
 const inst='PROJECT_RULE_ALPHA: Keep changes minimal and offline.'
 const inst2='PROJECT_RULE_BETA: Prefer strict validation.'

 // Hash shape and sensitivity
 const h1=contextHashFor('edit',inst,'t1')
 assert.match(h1,/^[a-f0-9]{12}$/)
 assert.equal(contextHashFor('edit','a\r\nb','t1'),contextHashFor('edit','a\nb','t1'))
 assert.notEqual(h1,contextHashFor('read',inst,'t1'))
 assert.notEqual(h1,contextHashFor('auto',inst,'t1'))
 assert.notEqual(h1,contextHashFor('edit',inst2,'t1'))
 assert.notEqual(h1,contextHashFor('edit',undefined,'t1'))
 assert.notEqual(h1,contextHashFor('edit',inst,'t2'))
 assert.notEqual(h1,contextHashFor('edit',inst,'t1','ceo'))
 assert.notEqual(h1,contextHashFor('edit',inst,'t1','pm'))
 assert.notEqual(contextHashFor('edit',inst,'t1','ceo'),contextHashFor('edit',inst,'t1','pm'))

 // Single session: first turn full, unchanged resumed compact, changed instructions/access/thread/effort full
 const s=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit',instructions:inst},'start')
 const pFirst=buildPrompt(s,'/proj','/briefs','start',true)
 assert.match(pFirst,/Direct execution mode \(no Team worker selected\)/i)
 assert.ok(pFirst.includes(inst))
 assert.match(pFirst,/<<<PROJECT_INSTRUCTIONS/)

 s.thread='t1'
 s.contextHash=contextHashFor(s.access,s.instructions,s.thread,'single',s.worker,{provider:s.provider,model:s.model,effort:s.effort})
 const pFollow=buildPrompt(s,'/proj','/briefs','next step',false)
 assert.equal(pFollow.includes(inst),false)
 assert.doesNotMatch(pFollow,/<<<PROJECT_INSTRUCTIONS/)
 assert.doesNotMatch(pFollow,/Direct execution mode/)
 assert.match(pFollow,/EDIT \+ WORKERS/)
 assert.match(pFollow,/Astra 6\.3 \(codex\/gpt-6\.3-astra, Medium\) works directly at Medium effort/i)
 assert.match(pFollow,/Opus requires explicit user permission in this chat/i)
 assert.match(pFollow,/never routed through the engine/i)
 assert.ok(pFollow.split('\n\n')[0].split('\n').length<=2)
 assert.match(pFollow,/next step/)

 // Resumed /dispatch with unchanged context omits instructions body
 const pDispatch=buildPrompt(s,'/proj','/briefs','/dispatch add tests',false)
 assert.equal(pDispatch.includes(inst),false)
 assert.doesNotMatch(pDispatch,/<<<PROJECT_INSTRUCTIONS/)
 assert.match(pDispatch,/standalone raw JSON object/i)

 // Changed instructions resends full
 s.instructions=inst2
 const pInstChanged=buildPrompt(s,'/proj','/briefs','after inst edit',false)
 assert.match(pInstChanged,/Direct execution mode \(no Team worker selected\)/i)
 assert.ok(pInstChanged.includes(inst2))

 // Changed access resends full
 s.contextHash=contextHashFor(s.access,s.instructions,s.thread,'single',s.worker,{provider:s.provider,model:s.model,effort:s.effort})
 s.access='auto'
 const pAccessChanged=buildPrompt(s,'/proj','/briefs','after access change',false)
 assert.match(pAccessChanged,/FULL AUTO:/)
 assert.match(pAccessChanged,/Direct execution mode \(no Team worker selected\)/i)
 assert.ok(pAccessChanged.includes(inst2))

 // Changed effort resends full even with matching old hash
 s.contextHash=contextHashFor(s.access,s.instructions,s.thread,'single',s.worker,{provider:s.provider,model:s.model,effort:s.effort})
 s.effort='xhigh'
 const pEffortChanged=buildPrompt(s,'/proj','/briefs','after effort change',false)
 assert.match(pEffortChanged,/Direct execution mode \(no Team worker selected\)/i)
 assert.match(pEffortChanged,/XHigh effort/i)
 assert.ok(pEffortChanged.includes(inst2))

 // New/reset thread resends full even with matching old hash
 s.contextHash=contextHashFor(s.access,s.instructions,s.thread,'single',s.worker,{provider:s.provider,model:s.model,effort:s.effort})
 s.thread=undefined
 const pReset=buildPrompt(s,'/proj','/briefs','after reset',false)
 assert.match(pReset,/Direct execution mode \(no Team worker selected\)/i)
 assert.ok(pReset.includes(inst2))

 // Replaced thread ID resends full even without clearing hash
 s.thread='t1'
 s.contextHash=contextHashFor(s.access,s.instructions,s.thread,'single',s.worker,{provider:s.provider,model:s.model,effort:s.effort})
 s.thread='t2'
 const pNewThread=buildPrompt(s,'/proj','/briefs','on new thread',false)
 assert.match(pNewThread,/Direct execution mode \(no Team worker selected\)/i)
 assert.ok(pNewThread.includes(inst2))

 // Team CEO and PM tracked independently
 const team=newSession({
  project:'p',
  provider:'claude',
  model:'claude-opus-5-5',
  effort:'high',
  access:'edit',
  team:{ceo:'codex',ceoEffort:'high'},
  instructions:inst,
 },'plan feature')
 const ceoFirst=buildCeoPrompt(team,'/proj','plan feature',true)
 const pmFirst=buildPmPrompt(team,'/proj','/briefs','plan feature',true,'Focus on tests.')
 assert.ok(ceoFirst.includes(inst))
 assert.match(ceoFirst,/HARD RULES: READ ONLY/)
 assert.ok(pmFirst.includes(inst))
 assert.match(pmFirst,/Direct execution mode \(no Team worker selected\)/i)

 team.ceoThread='ceo-1'
 team.ceoContextHash=contextHashFor(team.access,team.instructions,team.ceoThread,'ceo')
 team.thread='pm-1'
 team.contextHash=contextHashFor(team.access,team.instructions,team.thread,'pm',team.worker,{provider:team.provider,model:team.model,effort:team.effort})

 const ceoFollow=buildCeoPrompt(team,'/proj','continue',false,'Prev PM answer')
 const pmFollow=buildPmPrompt(team,'/proj','/briefs','continue',false,'Next CEO decision.')
 assert.equal(ceoFollow.includes(inst),false)
 assert.doesNotMatch(ceoFollow,/HARD RULES: READ ONLY/)
 assert.match(ceoFollow,/READ ONLY/)
 assert.match(ceoFollow,/PM access is EDIT/)
 assert.match(ceoFollow,/Opus requires explicit user permission in this chat/i)
 assert.match(ceoFollow,/never routed through the engine/i)
 assert.ok(ceoFollow.split('\n\n')[0].split('\n').length<=2)
 assert.ok(ceoFollow.includes('<<<LAST_PM_ANSWER'))
 assert.equal(pmFollow.includes(inst),false)
 assert.doesNotMatch(pmFollow,/Direct execution mode/)
 assert.match(pmFollow,/EDIT \+ WORKERS/)
 assert.match(pmFollow,/Opus 5\.5 \(claude\/claude-opus-5-5, High\) works directly at High effort/i)
 assert.match(pmFollow,/Opus requires explicit user permission in this chat/i)
 assert.match(pmFollow,/never routed through the engine/i)
 assert.ok(pmFollow.split('\n\n')[0].split('\n').length<=2)
 assert.ok(pmFollow.includes('<<<CEO_DECISION'))

 // Resetting only CEO thread resends full CEO prompt while PM remains compact
 team.ceoThread=undefined
 assert.ok(buildCeoPrompt(team,'/proj','ceo reset',true).includes(inst))
 assert.equal(buildPmPrompt(team,'/proj','/briefs','pm stays compact',false,'Decision').includes(inst),false)

 // Resetting only PM thread resends full PM prompt while CEO remains compact
 team.ceoThread='ceo-1'
 team.thread=undefined
 assert.equal(buildCeoPrompt(team,'/proj','ceo stays compact',false).includes(inst),false)
 assert.ok(buildPmPrompt(team,'/proj','/briefs','pm reset',true,'Decision').includes(inst))

 // Access change triggers full resend on both CEO and PM
 team.thread='pm-1'
 team.access='read'
 const ceoAccess=buildCeoPrompt(team,'/proj','access changed',false)
 const pmAccess=buildPmPrompt(team,'/proj','/briefs','access changed',false,'Decision')
 assert.match(ceoAccess,/HARD RULES: READ ONLY/)
 assert.ok(ceoAccess.includes(inst))
 assert.match(pmAccess,/READ ONLY:/)
 assert.ok(pmAccess.includes(inst))
})

test('turn() persists independent context hashes for single and team roles and skips hash on /dispatch or failure',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-ctx-hash-'))
 try{
  const prompts:string[]=[]
  const makeSpawn=(respond:(index:number)=>any[])=>((_cmd:string,_args:readonly string[]=[])=>{
   const stdin=new PassThrough()
   const stdout=new PassThrough()
   const stderr=new PassThrough()
   let stdinBuf=''
   const child=new EventEmitter() as EventEmitter&{
    stdin:PassThrough;stdout:PassThrough;stderr:PassThrough
    exitCode:number|null;signalCode:NodeJS.Signals|null;pid:number|undefined
    kill:()=>boolean
   }
   child.stdin=stdin;child.stdout=stdout;child.stderr=stderr
   child.exitCode=null;child.signalCode=null;child.pid=undefined
   child.kill=()=>true
   stdin.on('data',d=>{stdinBuf+=String(d)})
   stdin.on('end',()=>{
    const idx=prompts.length
    prompts.push(stdinBuf)
    setImmediate(()=>{
     for(const ev of respond(idx))stdout.write(JSON.stringify(ev)+'\n')
     child.exitCode=0
     stdout.end();stderr.end()
     child.emit('close',0)
    })
   })
   return child as unknown as ChildProcess
  }) as unknown as typeof spawn

  const inst='PERSISTED_RULE_123'
  const deps=(sp:typeof spawn)=>({
   spawn:sp,
   verifyClaudeAuth:async()=>({ok:true as const}),
   available:{codex:true,claude:true},
   binaries:{codex:'/fake/codex',claude:'/fake/claude'},
   skillDir:'/fake/skill',
  })

  // Single session: Turn 1 persists hash, Turn 2 omits instructions
  const single=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit',instructions:inst},'hi')
  await turn(single,tmp,tmp,'hi',()=>{},deps(makeSpawn(()=>[
   {type:'thread.started',thread_id:'s-t1'},
   {type:'item.completed',item:{type:'agent_message',text:'ok 1'}},
   {type:'turn.completed',usage:{}},
  ])))
  assert.ok(prompts[0].includes(inst))
  assert.equal(single.contextHash,contextHashFor('edit',inst,'s-t1','single',undefined,{provider:'codex',model:'gpt-6.3-astra',effort:'medium'}))
  prompts.length=0
  await turn(single,tmp,tmp,'next',()=>{},deps(makeSpawn(()=>[
   {type:'thread.started',thread_id:'s-t1'},
   {type:'item.completed',item:{type:'agent_message',text:'ok 2'}},
   {type:'turn.completed',usage:{}},
  ])))
  assert.equal(prompts[0].includes(inst),false)

  // Changing effort on resumed turn resends full preamble with the new effort
  single.effort='xhigh'
  prompts.length=0
  await turn(single,tmp,tmp,'higher effort',()=>{},deps(makeSpawn(()=>[
   {type:'thread.started',thread_id:'s-t1'},
   {type:'item.completed',item:{type:'agent_message',text:'ok 3'}},
   {type:'turn.completed',usage:{}},
  ])))
  assert.ok(prompts[0].includes(inst))
  assert.match(prompts[0],/XHigh effort/i)
  assert.equal(single.contextHash,contextHashFor('edit',inst,'s-t1','single',undefined,{provider:'codex',model:'gpt-6.3-astra',effort:'xhigh'}))

  // Team session: first turn /dispatch sends instructions without saving hashes
  prompts.length=0
  const team=newSession({
   project:'p',
   provider:'claude',
   model:'claude-opus-5-5',
   effort:'high',
   access:'edit',
   team:{ceo:'codex',ceoEffort:'high'},
   instructions:inst,
  },'first')
  await turn(team,tmp,tmp,'/dispatch ship it',()=>{},deps(makeSpawn(idx=>idx===0
   ?[{type:'thread.started',thread_id:'ceo-t1'},{type:'item.completed',item:{type:'agent_message',text:'framing'}},{type:'turn.completed',usage:{}}]
   :[{type:'system',subtype:'init',session_id:team.thread},{type:'assistant',message:{content:[{type:'text',text:'{"kind":"helium","name":"n","brief":"b","mode":"edit","effort":"high"}'}]}},{type:'result',is_error:false,usage:{}}]
  )))
  assert.equal(team.ceoContextHash,undefined)
  assert.equal(team.contextHash,undefined)
  assert.ok(prompts[0].includes(inst))
  assert.ok(prompts[1].includes(inst))

  // First normal turn: sends full preamble + instructions and saves separate hashes
  prompts.length=0
  await turn(team,tmp,tmp,'normal turn',()=>{},deps(makeSpawn(idx=>idx===0
   ?[{type:'thread.started',thread_id:'ceo-t1'},{type:'item.completed',item:{type:'agent_message',text:'decision 1'}},{type:'turn.completed',usage:{}}]
   :[{type:'system',subtype:'init',session_id:team.thread},{type:'assistant',message:{content:[{type:'text',text:'pm reply 1'}]}},{type:'result',is_error:false,usage:{}}]
  )))
  assert.ok(prompts[0].includes(inst))
  assert.ok(prompts[1].includes(inst))
  assert.equal(team.ceoContextHash,contextHashFor('edit',inst,team.ceoThread,'ceo'))
  assert.equal(team.contextHash,contextHashFor('edit',inst,team.thread,'pm',undefined,{provider:'claude',model:'claude-opus-5-5',effort:'high'}))

  // Resumed unchanged follow-up: omits instructions on both CEO and PM
  prompts.length=0
  await turn(team,tmp,tmp,'follow up',()=>{},deps(makeSpawn(idx=>idx===0
   ?[{type:'thread.started',thread_id:'ceo-t1'},{type:'item.completed',item:{type:'agent_message',text:'decision 2'}},{type:'turn.completed',usage:{}}]
   :[{type:'system',subtype:'init',session_id:team.thread},{type:'assistant',message:{content:[{type:'text',text:'pm reply 2'}]}},{type:'result',is_error:false,usage:{}}]
  )))
  assert.equal(prompts[0].includes(inst),false)
  assert.equal(prompts[1].includes(inst),false)

  // PM failure after CEO success with updated instructions saves CEO hash only
  const updated='PERSISTED_RULE_456'
  team.instructions=updated
  prompts.length=0
  await turn(team,tmp,tmp,'updated rule',()=>{},deps(makeSpawn(idx=>idx===0
   ?[{type:'thread.started',thread_id:'ceo-t1'},{type:'item.completed',item:{type:'agent_message',text:'decision 3'}},{type:'turn.completed',usage:{}}]
   :[{type:'system',subtype:'init',session_id:team.thread},{type:'result',is_error:true,result:'boom'}]
  )))
  assert.ok(prompts[0].includes(updated))
  assert.ok(prompts[1].includes(updated))
  assert.equal(team.ceoContextHash,contextHashFor('edit',updated,team.ceoThread,'ceo'))
  assert.equal(team.contextHash,contextHashFor('edit',inst,team.thread,'pm',undefined,{provider:'claude',model:'claude-opus-5-5',effort:'high'}))
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('turn() rejects symlinked, symlink-traversed, missing, and non-directory project dirs pre-claim',async()=>{
 const tmp=realpathSync(mkdtempSync(join(tmpdir(),'orkestra-dir-check-')))
 try{
  const realDir=join(tmp,'real-proj')
  const nestedReal=join(realDir,'sub')
  mkdirSync(nestedReal,{recursive:true})
  const linkDir=join(tmp,'link-proj')
  symlinkSync(realDir,linkDir,'dir')
  const linkSubDir=join(linkDir,'sub')
  const missingDir=join(tmp,'missing-proj')
  const filePath=join(tmp,'not-a-dir.txt')
  writeFileSync(filePath,'hello')

  let spawnCount=0
  let claimCount=0
  const spawnImpl=(()=>{
   spawnCount++
   throw Error('spawn must not be called for invalid project dir')
  }) as unknown as typeof spawn

  const cases:{label:string;dir:string;pattern:RegExp}[]=[
   {label:'direct symlink dir',dir:linkDir,pattern:/symlink|directory/i},
   {label:'symlink parent traversal',dir:linkSubDir,pattern:/symlink|changed/i},
   {label:'missing dir',dir:missingDir,pattern:/exist|access/i},
   {label:'regular file',dir:filePath,pattern:/directory/i},
  ]

  for(const c of cases){
   const s=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'hi')
   await assert.rejects(
    ()=>turn(s,c.dir,tmp,'hi',()=>{},{
     spawn:spawnImpl,
     available:{codex:true},
     binaries:{codex:'/fake/codex'},
     skillDir:'/fake/skill',
     onClaim:()=>{claimCount++},
    }),
    (err:unknown)=>err instanceof PreClaimError&&err.preClaim===true&&c.pattern.test(err.message),
    c.label,
   )
   assert.equal(running.has(s.id),false,`${c.label}: running map stays clean`)
   assert.equal(s.status,'idle',`${c.label}: session stays idle`)
   assert.equal(s.messages.length,0,`${c.label}: no user message appended`)
  }
  assert.equal(spawnCount,0)
  assert.equal(claimCount,0)
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('buildManagerEnv enforces provider x access credential stripping matrix',()=>{
 const commonKeys=[
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITLAB_TOKEN',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'HF_TOKEN',
  'HUGGING_FACE_HUB_TOKEN',
  'AZURE_CLIENT_SECRET',
  'AZURE_OPENAI_API_KEY',
  'SLACK_BOT_TOKEN',
  'STRIPE_SECRET_KEY',
  'DATABASE_URL',
 ]
 const keptKeys:Record<string,string>={
  HOME:'/tmp/home',
  PATH:'/usr/bin:/bin',
  USER:'tester',
  SHELL:'/bin/zsh',
  TMPDIR:'/tmp',
  LANG:'en_US.UTF-8',
  LC_ALL:'en_US.UTF-8',
  TERM:'xterm-256color',
  CODEX_HOME:'/tmp/codex',
  CLAUDE_CONFIG_DIR:'/tmp/claude',
  CLAUDE_CODE_USE_BEDROCK:'1',
  ANTHROPIC_BASE_URL:'https://anthropic.example',
  OPENAI_BASE_URL:'https://openai.example',
  GEMINI_MODEL:'gemini-helium',
  GOOGLE_CLOUD_PROJECT:'demo-proj',
 }
 const baseEnv:Record<string,string>={
  ...keptKeys,
  ORKESTRA_STUDIO_TOKEN:'studio-secret',
  OPENAI_API_KEY:'openai-secret',
  ANTHROPIC_API_KEY:'anthropic-secret',
  ANTHROPIC_AUTH_TOKEN:'anthropic-auth-secret',
  GEMINI_API_KEY:'gemini-secret',
  GOOGLE_API_KEY:'google-secret',
 }
 for(const k of commonKeys)baseEnv[k]=`val-${k}`
 const snapshot={...baseEnv}
 const providers:Provider[]=['codex','claude','agy']
 const accesses:Access[]=['read','edit','auto']

 for(const provider of providers){
  for(const access of accesses){
   const out=buildManagerEnv(baseEnv,provider,access)
   assert.deepEqual(baseEnv,snapshot,`${provider}/${access}: baseEnv must not be mutated`)
   assert.equal('ORKESTRA_STUDIO_TOKEN' in out,false,`${provider}/${access}: token removed`)

   for(const [k,v] of Object.entries(keptKeys)){
    assert.equal(out[k],v,`${provider}/${access}: keeps ${k}`)
   }

   if(access==='auto'){
    const expected={...snapshot}
    delete (expected as Record<string,string|undefined>).ORKESTRA_STUDIO_TOKEN
    assert.deepEqual(out,expected,`${provider}/auto: unchanged except token`)
   }else{
    for(const k of commonKeys){
     assert.equal(k in out,false,`${provider}/${access}: removes ${k}`)
    }
    assert.equal(out.OPENAI_API_KEY,provider==='codex'?'openai-secret':undefined,`${provider}/${access}: OPENAI_API_KEY`)
    assert.equal('OPENAI_API_KEY' in out,provider==='codex',`${provider}/${access}: OPENAI_API_KEY presence`)
    assert.equal(out.ANTHROPIC_API_KEY,provider==='claude'?'anthropic-secret':undefined,`${provider}/${access}: ANTHROPIC_API_KEY`)
    assert.equal('ANTHROPIC_API_KEY' in out,provider==='claude',`${provider}/${access}: ANTHROPIC_API_KEY presence`)
    assert.equal(out.ANTHROPIC_AUTH_TOKEN,provider==='claude'?'anthropic-auth-secret':undefined,`${provider}/${access}: ANTHROPIC_AUTH_TOKEN`)
    assert.equal('ANTHROPIC_AUTH_TOKEN' in out,provider==='claude',`${provider}/${access}: ANTHROPIC_AUTH_TOKEN presence`)
    const keepsGemini=provider==='agy'||access==='edit'
    assert.equal(out.GEMINI_API_KEY,keepsGemini?'gemini-secret':undefined,`${provider}/${access}: GEMINI_API_KEY`)
    assert.equal('GEMINI_API_KEY' in out,keepsGemini,`${provider}/${access}: GEMINI_API_KEY presence`)
    assert.equal(out.GOOGLE_API_KEY,keepsGemini?'google-secret':undefined,`${provider}/${access}: GOOGLE_API_KEY`)
    assert.equal('GOOGLE_API_KEY' in out,keepsGemini,`${provider}/${access}: GOOGLE_API_KEY presence`)
   }
  }
 }
})

test('buildManagerEnv keeps GEMINI_API_KEY and GOOGLE_API_KEY on claude edit and removes them on claude read',()=>{
 const baseEnv:Record<string,string>={
  HOME:'/tmp/home',
  ANTHROPIC_API_KEY:'anthropic-secret',
  GEMINI_API_KEY:'gemini-secret',
  GOOGLE_API_KEY:'google-secret',
  ORKESTRA_STUDIO_TOKEN:'studio-secret',
 }
 const editOut=buildManagerEnv(baseEnv,'claude','edit')
 assert.equal(editOut.GEMINI_API_KEY,'gemini-secret')
 assert.equal(editOut.GOOGLE_API_KEY,'google-secret')
 assert.equal('ORKESTRA_STUDIO_TOKEN' in editOut,false)
 const readOut=buildManagerEnv(baseEnv,'claude','read')
 assert.equal('GEMINI_API_KEY' in readOut,false)
 assert.equal('GOOGLE_API_KEY' in readOut,false)
 assert.equal('ORKESTRA_STUDIO_TOKEN' in readOut,false)
})

test('commandForRole enforces disallowedTools on Claude read without changing edit or auto args',()=>{
 const base={role:'single' as const,provider:'claude' as Provider,model:'claude-opus-5-5',effort:'high',thread:'th-1',dir:'/p',briefs:'/b',prompt:'x',skillDir:'/s',bin:'claude',teamMode:false}
 const prefix=['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--model','claude-opus-5-5','--effort','high','--resume','th-1','--add-dir','/b','/s']
 const py=process.platform==='win32'?'python':'python3'
 const engCmd=`node "${join('/s','engine.mjs')}"`
 const allow=[engCmd,join('/s','opus-worker'),`${py} ${join('/s','learn.py')}`,...EDIT_DEV_COMMANDS]

 const read=commandForRole({...base,access:'read'})
 assert.deepEqual(read.args,[...prefix,'--permission-mode','plan','--disallowedTools','Bash,Edit,Write,MultiEdit,NotebookEdit'])

 const edit=commandForRole({...base,access:'edit'})
 assert.deepEqual(edit.args,[...prefix,'--permission-mode','acceptEdits','--allowedTools',...allow.map(c=>`Bash(${c}:*)`)])

 const auto=commandForRole({...base,access:'auto'})
 assert.deepEqual(auto.args,[...prefix,'--dangerously-skip-permissions'])
})

test('turn() applies buildManagerEnv and preserves team-mode Claude credential stripping',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-env-hardening-'))
 try{
  const sourceEnv:Record<string,string>={
   HOME:'/tmp/home',
   PATH:'/usr/bin:/bin',
   ORKESTRA_STUDIO_TOKEN:'studio-secret',
   GITHUB_TOKEN:'gh-secret',
   OPENAI_API_KEY:'openai-secret',
   ANTHROPIC_API_KEY:'anthropic-secret',
   ANTHROPIC_AUTH_TOKEN:'anthropic-auth-secret',
   ANTHROPIC_BASE_URL:'https://anthropic.example',
   CLAUDE_CODE_USE_BEDROCK:'1',
   GEMINI_API_KEY:'gemini-secret',
  }
  const spawnEnvs:(NodeJS.ProcessEnv|undefined)[]=[]
  const makeSpawn=(respond:(idx:number)=>any[])=>((_cmd:string,_args:readonly string[]=[],opts?:{env?:NodeJS.ProcessEnv})=>{
   const idx=spawnEnvs.length
   spawnEnvs.push(opts?.env)
   const stdin=new PassThrough()
   const stdout=new PassThrough()
   const stderr=new PassThrough()
   const child=new EventEmitter() as EventEmitter&{
    stdin:PassThrough;stdout:PassThrough;stderr:PassThrough
    exitCode:number|null;signalCode:NodeJS.Signals|null;pid:number|undefined
    kill:()=>boolean
   }
   child.stdin=stdin;child.stdout=stdout;child.stderr=stderr
   child.exitCode=null;child.signalCode=null;child.pid=undefined
   child.kill=()=>true
   setImmediate(()=>{
    for(const ev of respond(idx))stdout.write(JSON.stringify(ev)+'\n')
    child.exitCode=0
    stdout.end();stderr.end()
    child.emit('close',0)
   })
   return child as unknown as ChildProcess
  }) as unknown as typeof spawn

  let authEnv:NodeJS.ProcessEnv|undefined
  const team=newSession({
   project:'p',
   provider:'claude',
   model:'claude-opus-5-5',
   effort:'high',
   access:'edit',
   team:{ceo:'codex',ceoEffort:'high'},
  },'check env')
  const outcome=await turn(team,tmp,tmp,'check env',()=>{},{
   spawn:makeSpawn(idx=>idx===0
    ?[{type:'thread.started',thread_id:'ceo-env'},{type:'item.completed',item:{type:'agent_message',text:'decision'}},{type:'turn.completed',usage:{}}]
    :[{type:'system',subtype:'init',session_id:team.thread},{type:'assistant',message:{content:[{type:'text',text:'pm ok'}]}},{type:'result',is_error:false,usage:{}}]
   ),
   verifyClaudeAuth:async(_bin,env)=>{authEnv=env;return {ok:true as const}},
   available:{codex:true,claude:true},
   binaries:{codex:'/fake/codex',claude:'/fake/claude'},
   env:sourceEnv,
   skillDir:'/fake/skill',
  })
  assert.equal(outcome,'completed')
  assert.ok(authEnv)
  assert.equal(spawnEnvs.length,2)
  for(const k of ['ORKESTRA_STUDIO_TOKEN','GITHUB_TOKEN','OPENAI_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','CLAUDE_CODE_USE_BEDROCK']){
   assert.equal(k in authEnv!,false,`authEnv strips ${k}`)
   assert.equal(k in spawnEnvs[1]!,false,`pm env strips ${k}`)
  }
  assert.equal('GEMINI_API_KEY' in authEnv!,false,'authEnv strips GEMINI_API_KEY')
  assert.equal(spawnEnvs[1]!.GEMINI_API_KEY,'gemini-secret','pm edit env keeps GEMINI_API_KEY')
  assert.equal(spawnEnvs[0]!.OPENAI_API_KEY,'openai-secret')
  for(const k of ['ORKESTRA_STUDIO_TOKEN','GITHUB_TOKEN','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','GEMINI_API_KEY','ORKESTRA_SESSION']){
   assert.equal(k in spawnEnvs[0]!,false,`ceo env strips ${k}`)
  }
  assert.equal(spawnEnvs[1]!.ORKESTRA_SESSION,team.id)
  assert.equal(spawnEnvs[0]!.PATH,'/usr/bin:/bin')
  assert.equal(spawnEnvs[1]!.HOME,'/tmp/home')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})
