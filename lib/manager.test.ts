import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseEvent,newSession,info,validChoice,buildPrompt,engineCmd,enginePath,heliumCmd,commandForRole} from './manager'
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
