import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {spawn,spawnSync,type ChildProcess} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseEvent,newSession,info,validChoice,buildPrompt,engineCmd,enginePath,heliumCmd,commandForRole,turn,running,injectIntoSession,formatStreamJsonUserMessage,decideResultStdinAction} from './manager'
import {uploadsDirFor} from './uploads'
import type {Message,Usage,Provider} from './types'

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

test('prompts enforce management-only default with engine on initial and follow-up turns',()=>{
 const edit=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'fix bug')
 const first=buildPrompt(edit,'/proj','/briefs','fix bug',true)
 assert.match(first,/management-only/i)
 assert.match(first,/scope, constraints, and acceptance tests/i)
 assert.match(first,/do not take over even small fixes unless the user explicitly asks/i)
 assert.match(first,/minimum medium/i)
 assert.match(first,/Opus workers if the user explicitly allows/i)
 assert.match(first,/never route Opus through the engine/i)
 assert.match(first,/stop unproductive retries/i)
 assert.match(first,/engine\.mjs/)
 assert.match(first,/one blocking call \(no polling unless asked\)/i)
 assert.match(first,/submit PLAN\.json then wait JOBID/i)
 assert.match(first,/"version":1/)
 assert.match(first,/"workspaceRoot":"\/proj"/)
 assert.match(first,/not hard enforcement/i)
 assert.match(first,/no shell commands in plans/i)
 assert.match(first,/stops on failure/i)
 assert.ok(first.includes(engineCmd))
 const winFirst=buildPrompt(edit,'C:\\proj\\demo','C:\\briefs','fix bug',true)
 assert.ok(winFirst.includes('"workspaceRoot":"C:\\\\proj\\\\demo"'))
 const follow=buildPrompt(edit,'/proj','/briefs','also update docs',false)
 assert.match(follow,/management-only/i)
 assert.match(follow,/engine plan/i)
 assert.match(follow,/no polling unless asked/i)
 assert.match(follow,/specific feedback to Helium/i)
 assert.match(follow,/explicitly asked/i)
 assert.match(follow,/never via engine/i)
 assert.match(follow,/also update docs/)
 assert.doesNotMatch(follow,/Write private plan JSON files/)
 const ro=newSession({project:'p',provider:'claude',model:'claude-sonnet-5-5',effort:'medium',access:'read'},'explain')
 const roFirst=buildPrompt(ro,'/proj','/briefs','explain',true)
 assert.match(roFirst,/READ ONLY/)
 assert.doesNotMatch(roFirst,/Write private plan JSON files/)
 assert.doesNotMatch(roFirst,/engine\.mjs/)
 const roFollow=buildPrompt(ro,'/proj','/briefs','more detail',false)
 assert.match(roFollow,/READ ONLY/)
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
  assert.match(buildPrompt(s,'/proj','/briefs','/dispatchship',true),/Write private plan JSON files/)
  assert.match(buildPrompt(s,'/proj','/briefs','/dispatch   ',false),/management-only/i)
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
