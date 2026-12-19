import test from 'node:test'
import assert from 'node:assert/strict'
import {parseEvent,newSession,info,validChoice,buildPrompt} from './manager'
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
 ])
 assert.equal(s.thread,'abc')
 assert.deepEqual(out.map(o=>o.role),['tool','assistant','tool'])
 assert.equal(out[0].text,'Bash: helium -C x')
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

test('prompts enforce management-only default on initial and follow-up turns',()=>{
 const edit=newSession({project:'p',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'fix bug')
 const first=buildPrompt(edit,'/proj','/briefs','fix bug',true)
 assert.match(first,/management-only/i)
 assert.match(first,/scope, constraints, and acceptance tests/i)
 assert.match(first,/do not take over even small fixes unless the user explicitly asks/i)
 assert.match(first,/minimum medium/i)
 assert.match(first,/Opus workers if the user explicitly allows/i)
 assert.match(first,/stop unproductive retries/i)
 const follow=buildPrompt(edit,'/proj','/briefs','also update docs',false)
 assert.match(follow,/management-only/i)
 assert.match(follow,/specific feedback to Helium/i)
 assert.match(follow,/explicitly asked/i)
 assert.match(follow,/also update docs/)
 assert.doesNotMatch(follow,/Write worker briefs as files/)
 const ro=newSession({project:'p',provider:'claude',model:'claude-sonnet-5-5',effort:'medium',access:'read'},'explain')
 const roFirst=buildPrompt(ro,'/proj','/briefs','explain',true)
 assert.match(roFirst,/READ ONLY/)
 assert.doesNotMatch(roFirst,/Write worker briefs as files/)
 const roFollow=buildPrompt(ro,'/proj','/briefs','more detail',false)
 assert.match(roFollow,/READ ONLY/)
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
   assert.doesNotMatch(prompt,/Write worker briefs as files/)
  }
  assert.match(buildPrompt(s,'/proj','/briefs','/dispatchship',true),/Write worker briefs as files/)
  assert.match(buildPrompt(s,'/proj','/briefs','/dispatch   ',false),/management-only/i)
 }
 const ro=newSession({project:'p',provider:'claude',model:'claude-sonnet-5-5',effort:'medium',access:'read'},'/dispatch read')
 assert.match(buildPrompt(ro,'/proj','/briefs','/dispatch read',true),/READ ONLY/)
 assert.doesNotMatch(buildPrompt(ro,'/proj','/briefs','/dispatch read',true),/"kind":"helium"/)
 assert.match(buildPrompt(ro,'/proj','/briefs','/dispatch read',false),/READ ONLY/)
 assert.doesNotMatch(buildPrompt(ro,'/proj','/briefs','/dispatch read',false),/"kind":"helium"/)
})
