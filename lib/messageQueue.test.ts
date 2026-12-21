import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import type {ChildProcess,spawn} from 'node:child_process'
import {existsSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
 DELIVERED_BADGE,
 MAX_QUEUED_MESSAGES,
 QUEUED_BADGE,
 QUEUED_PAUSED_BADGE,
 drainQueuedMessages,
 enqueueMessage,
 removeQueuedMessage,
 restoreQueuedMessages,
 shiftQueuedMessage,
} from './messageQueue'
import {
 commandForRole,
 formatStreamJsonUserMessage,
 info,
 injectIntoSession,
 newSession,
 running,
 supportsLiveInput,
 turn,
 type TurnDeps,
 type TurnOutcome,
} from './manager'
import {uploadsDirFor} from './uploads'
import type {Attachment,Provider,QueuedMessage,Session} from './types'

type MockProc={
 cmd:string
 args:string[]
 stdinData:string
 stdinEnded:boolean
 killed:boolean
 emit:(ev:unknown)=>void
 exit:(code:number|null)=>void
 close:(code:number|null)=>void
 emitStdinError:(err:Error)=>void
}

function makeStreamingFakeSpawn(onCreate?:(proc:MockProc,index:number)=>void){
 const procs:MockProc[]=[]
 const spawnImpl=((cmd:string,args:readonly string[]=[])=>{
  const stdin=new PassThrough()
  const stdout=new PassThrough()
  const stderr=new PassThrough()
  let closed=false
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

  const close=(code:number|null)=>{
   if(closed)return
   closed=true
   child.exitCode=code
   stdout.end()
   stderr.end()
   child.emit('close',code)
  }
  const emit=(ev:unknown)=>{
   if(closed)return
   stdout.write(JSON.stringify(ev)+'\n')
  }
  const exit=(code:number|null)=>{
   child.exitCode=code
   child.emit('exit',code)
  }
  const emitStdinError=(err:Error)=>{
   stdin.emit('error',err)
  }
  const proc:MockProc={
   cmd,
   args:[...args],
   stdinData:'',
   stdinEnded:false,
   killed:false,
   emit,
   exit,
   close,
   emitStdinError,
  }
  stdin.setEncoding('utf8')
  stdin.on('data',(d:string|Buffer)=>{proc.stdinData+=String(d)})
  stdin.on('end',()=>{proc.stdinEnded=true})
  child.kill=(sig:NodeJS.Signals='SIGTERM')=>{
   proc.killed=true
   child.signalCode=sig
   setImmediate(()=>close(null))
   return true
  }
  const index=procs.length
  procs.push(proc)
  setImmediate(()=>onCreate?.(proc,index))
  return child as unknown as ChildProcess
 }) as unknown as typeof spawn
 return {spawnImpl,procs}
}

async function waitFor(predicate:()=>boolean,timeoutMs=2000){
 const deadline=Date.now()+timeoutMs
 while(!predicate()){
  if(Date.now()>deadline)throw new Error('Timed out waiting for condition')
  await new Promise<void>(r=>setTimeout(r,5))
 }
}

const nextTick=()=>new Promise<void>(r=>setImmediate(r))
const queueOf=(s:Session):QueuedMessage[]|undefined=>s.queue
const queueIds=(s:Session):string[]|undefined=>s.queue?.map(q=>q.id)
const hasAddDir=(args:readonly string[],dir:string)=>args.some((arg,idx)=>arg==='--add-dir'&&args[idx+1]===dir)

function makeAttachment(id:string,name:string):Attachment{
 return {
  id,
  name,
  mime:'image/png',
  ext:'png',
  size:128,
  url:`/api/studio/uploads/11111111-1111-4111-8111-111111111111/${id}.png`,
 }
}

function makeDeps(spawnImpl:typeof spawn,overrides:Partial<TurnDeps>={}):TurnDeps{
 return {
  spawn:spawnImpl,
  verifyClaudeAuth:async()=>({ok:true}),
  available:{codex:true,claude:true,agy:true},
  binaries:{codex:'/fake/codex',claude:'/fake/claude',agy:'/fake/agy'},
  skillDir:'/fake/skill',
  env:{PATH:'/usr/bin:/bin',HOME:'/fake/home'},
  ...overrides,
 }
}

test('badge labels match spec text',()=>{
 assert.equal(DELIVERED_BADGE,'Delivered to running agent')
 assert.equal(QUEUED_BADGE,'Queued')
 assert.equal(QUEUED_PAUSED_BADGE,'Queued (paused)')
})

test('queue ordering preserves FIFO shiftQueuedMessage order and enforces max size cap',()=>{
 const s=newSession({project:'p1',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'initial')
 const img1=makeAttachment('11111111-1111-4111-8111-000000000001','one.png')
 const img2=makeAttachment('11111111-1111-4111-8111-000000000002','two.png')

 assert.equal(enqueueMessage(s,{id:'q1',text:'  First note  ',at:1,images:[img1],model:'gpt-6.3-astra',effort:'medium'}).ok,true)
 assert.equal(enqueueMessage(s,{id:'q2',text:'Second note',at:2,images:[img1,img2],effort:'high'}).ok,true)
 assert.equal(enqueueMessage(s,{id:'q3',text:'Third note',at:3}).ok,true)

 assert.deepEqual(queueIds(s),['q1','q2','q3'])
 const first=shiftQueuedMessage(s)
 assert.equal(first?.id,'q1')
 assert.equal(first?.text,'  First note  ')
 assert.deepEqual(first?.images?.map(a=>a.id),[img1.id])
 assert.equal(first?.model,'gpt-6.3-astra')
 assert.equal(first?.effort,'medium')
 assert.deepEqual(queueIds(s),['q2','q3'])

 const second=shiftQueuedMessage(s)
 assert.equal(second?.id,'q2')
 assert.equal(second?.effort,'high')
 assert.deepEqual(queueIds(s),['q3'])

 const third=shiftQueuedMessage(s)
 assert.equal(third?.id,'q3')
 assert.equal(queueOf(s),undefined)
 assert.equal(shiftQueuedMessage(s),undefined)

 const capped={queue:[] as QueuedMessage[]}
 for(let i=0;i<MAX_QUEUED_MESSAGES;i++){
  assert.equal(enqueueMessage(capped,{id:`m-${i}`,text:`msg ${i}`,at:i}).ok,true)
 }
 const overflow=enqueueMessage(capped,{id:'overflow',text:'too many',at:999})
 assert.equal(overflow.ok,false)
 if(!overflow.ok)assert.match(overflow.error,new RegExp(`maximum ${MAX_QUEUED_MESSAGES} messages`))
})

test('removeQueuedMessage removes targeted item, returns false when missing, and clears empty queue',()=>{
 const s=newSession({project:'p1',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'initial')
 enqueueMessage(s,{id:'q1',text:'first',at:1})
 enqueueMessage(s,{id:'q2',text:'second',at:2})
 enqueueMessage(s,{id:'q3',text:'third',at:3})

 assert.equal(removeQueuedMessage(s,'missing'),false)
 assert.equal(removeQueuedMessage(s,'q2'),true)
 assert.deepEqual(queueIds(s),['q1','q3'])
 assert.equal(removeQueuedMessage(s,'q1'),true)
 assert.equal(removeQueuedMessage(s,'q3'),true)
 assert.equal(queueOf(s),undefined)
 assert.equal(removeQueuedMessage(s,'q3'),false)
})

test('per-chat isolation keeps queues independent and info() hides raw queue items',()=>{
 const chatA=newSession({project:'p1',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'chat A')
 const chatB=newSession({project:'p2',provider:'agy',model:'gemini-helium',effort:'high',access:'read'},'chat B')

 enqueueMessage(chatA,{id:'a1',text:'only for A',at:1})
 enqueueMessage(chatA,{id:'a2',text:'also for A',at:2})
 enqueueMessage(chatB,{id:'b1',text:'only for B',at:3})

 assert.equal(removeQueuedMessage(chatA,'b1'),false)
 assert.notEqual(queueOf(chatA),queueOf(chatB))
 assert.deepEqual(queueIds(chatA),['a1','a2'])
 assert.deepEqual(queueIds(chatB),['b1'])

 const infoA=info(chatA)
 assert.equal(infoA.queuedCount,2)
 assert.equal('queue' in infoA,false)

 const drainedA=drainQueuedMessages(chatA)
 assert.deepEqual(drainedA.map(q=>q.text),['only for A','also for A'])
 assert.equal(queueOf(chatA),undefined)
 assert.equal(info(chatA).queuedCount,undefined)
 assert.deepEqual(queueIds(chatB),['b1'])
})

test('restoreQueuedMessages prepends shifted item ahead of newly queued items on failed flush',()=>{
 const s=newSession({project:'p1',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'chat')
 enqueueMessage(s,{id:'q1',text:'first',at:1})
 enqueueMessage(s,{id:'q2',text:'second',at:2})

 const shifted=shiftQueuedMessage(s)
 assert.equal(shifted?.id,'q1')
 enqueueMessage(s,{id:'q3',text:'arrived during failed flush',at:3})
 if(shifted)restoreQueuedMessages(s,[shifted])

 assert.deepEqual(queueIds(s),['q1','q2','q3'])
})

test('formatStreamJsonUserMessage emits exact single-line stream-json user message format',()=>{
 const raw=formatStreamJsonUserMessage('Line 1\n"Line 2" \\ done')
 assert.equal(raw.endsWith('\n'),true)
 assert.equal(raw.slice(0,-1).includes('\n'),false)
 assert.deepEqual(JSON.parse(raw),{
  type:'user',
  message:{
   role:'user',
   content:'Line 1\n"Line 2" \\ done',
  },
 })
})

test('supportsLiveInput and commandForRole enable --input-format stream-json only for Claude single-manager',()=>{
 assert.equal(supportsLiveInput('claude',false),true)
 assert.equal(supportsLiveInput('claude',true),false)
 assert.equal(supportsLiveInput('codex',false),false)
 assert.equal(supportsLiveInput('agy',false),false)

 const singleClaude=commandForRole({
  role:'single',
  provider:'claude',
  model:'claude-opus-5-5',
  effort:'high',
  access:'edit',
  dir:'/proj',
  briefs:'/briefs',
  prompt:'hello',
  skillDir:'/skill',
  bin:'/fake/claude',
  teamMode:false,
 })
 assert.equal(singleClaude.streamInput,true)
 const fmtIdx=singleClaude.args.indexOf('--input-format')
 assert.ok(fmtIdx>=0&&singleClaude.args[fmtIdx+1]==='stream-json')
 assert.deepEqual(JSON.parse(singleClaude.stdin||''),{
  type:'user',
  message:{role:'user',content:'hello'},
 })

 const teamCeo=commandForRole({
  role:'ceo',
  provider:'claude',
  model:'claude-opus-5-5',
  effort:'high',
  access:'read',
  dir:'/proj',
  briefs:'/briefs',
  prompt:'hello',
  skillDir:'/skill',
  bin:'/fake/claude',
  teamMode:true,
 })
 assert.equal(teamCeo.streamInput,undefined)
 assert.equal(teamCeo.args.includes('--input-format'),false)
 assert.equal(teamCeo.stdin,'hello')

 const teamPm=commandForRole({
  role:'pm',
  provider:'claude',
  model:'claude-opus-5-5',
  effort:'high',
  access:'edit',
  dir:'/proj',
  briefs:'/briefs',
  prompt:'hello',
  skillDir:'/skill',
  bin:'/fake/claude',
  teamMode:true,
 })
 assert.equal(teamPm.streamInput,undefined)
 assert.equal(teamPm.args.includes('--input-format'),false)
 assert.equal(teamPm.stdin,'hello')

 const codexCmd=commandForRole({
  role:'single',
  provider:'codex',
  model:'gpt-6.3-astra',
  effort:'medium',
  access:'edit',
  dir:'/proj',
  briefs:'/briefs',
  prompt:'hello',
  skillDir:'/skill',
  bin:'/fake/codex',
  teamMode:false,
 })
 assert.equal(codexCmd.streamInput,undefined)
 assert.equal(codexCmd.args.includes('--input-format'),false)
})

test('Claude single-manager keeps stdin open, injects mid-turn text and images as stream-json, and closes stdin cleanly after final result',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-stream-in-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'start task')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  const turnPromise=turn(s,tmp,tmp,'start task',()=>{},makeDeps(spawnImpl,{claudeResultGraceMs:2000}))

  await waitFor(()=>procs.length===1&&procs[0].stdinData.includes('\n'))
  const proc=procs[0]
  assert.equal(proc.stdinEnded,false)
  const firstPayload=JSON.parse(proc.stdinData.trim().split('\n')[0])
  assert.equal(firstPayload.type,'user')
  assert.equal(firstPayload.message.role,'user')
  assert.match(firstPayload.message.content,/start task/)

  const img=makeAttachment('22222222-2222-4222-8222-222222222222','shot.png')
  const delivered=await injectIntoSession(s,{
   text:'also check screenshot',
   items:[img],
   images:[{path:'/tmp/shot.png',name:'shot.png'}],
  })
  assert.ok(delivered)
  assert.equal(delivered.delivery,'delivered')
  assert.equal(delivered.text,'also check screenshot')
  assert.deepEqual(delivered.images,[img])
  assert.equal(s.messages.at(-1)?.id,delivered.id)

  await waitFor(()=>proc.stdinData.trim().split('\n').length===2)
  const secondPayload=JSON.parse(proc.stdinData.trim().split('\n')[1])
  assert.equal(secondPayload.type,'user')
  assert.equal(secondPayload.message.role,'user')
  assert.match(secondPayload.message.content,/also check screenshot/)
  assert.match(secondPayload.message.content,/Read tool/)
  assert.ok(secondPayload.message.content.includes('/tmp/shot.png'))

  // First result keeps stdin open briefly because one mid-turn message was injected.
  proc.emit({type:'system',subtype:'init',session_id:'claude-live-1'})
  proc.emit({type:'assistant',message:{content:[{type:'text',text:'First reply.'}]}})
  proc.emit({type:'result',is_error:false,usage:{input_tokens:10,output_tokens:5}})
  await nextTick()
  assert.equal(proc.stdinEnded,false)

  // Second turn completes and closes stdin immediately.
  proc.emit({type:'assistant',message:{content:[{type:'text',text:'Checked screenshot too.'}]}})
  proc.emit({type:'result',is_error:false,usage:{input_tokens:8,output_tokens:4}})
  await waitFor(()=>proc.stdinEnded)
  proc.close(0)

  const outcome=await turnPromise
  assert.equal(outcome,'completed')
  assert.equal(s.status,'idle')
  assert.equal(s.thread,'claude-live-1')
  assert.equal(s.usage.total,27)
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('Codex, Antigravity, and Team mode do not expose live stdin injection and fall back to queue',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-no-live-'))
 try{
  const cases:Array<{provider:Provider;model:string;team?:{ceo:'codex'|'claude';ceoEffort:'high'}}>=[
   {provider:'codex',model:'gpt-6.3-astra'},
   {provider:'agy',model:'gemini-helium'},
   {provider:'claude',model:'claude-opus-5-5',team:{ceo:'codex',ceoEffort:'high'}},
  ]
  for(const c of cases){
   const s=newSession({project:'p1',provider:c.provider,model:c.model,effort:'high',access:'read',...(c.team?{team:c.team}:{})},'hi')
   const {spawnImpl,procs}=makeStreamingFakeSpawn()
   const p=turn(s,tmp,tmp,'hi',()=>{},makeDeps(spawnImpl))
   await waitFor(()=>procs.length===1)
   assert.equal(await injectIntoSession(s,{text:'mid-turn'}),null)
   if(c.provider==='codex'||c.team){
    procs[0].emit({type:'thread.started',thread_id:'t-1'})
    procs[0].emit({type:'item.completed',item:{type:'agent_message',text:'ok'}})
   }else{
    procs[0].emit({event:'init',conversation_id:'c-1'})
    procs[0].emit({event:'step_update',step_update:{step_type:'agent_response',text_delta:'ok'}})
    procs[0].emit({event:'result',result:{status:'SUCCESS',usage:{}}})
   }
   procs[0].close(0)
   if(c.team){
    await waitFor(()=>procs.length===2)
    assert.equal(await injectIntoSession(s,{text:'during pm'}),null)
    procs[1].emit({type:'system',subtype:'init',session_id:'pm-1'})
    procs[1].emit({type:'assistant',message:{content:[{type:'text',text:'pm ok'}]}})
    procs[1].emit({type:'result',is_error:false,usage:{input_tokens:5,output_tokens:2}})
    procs[1].close(0)
   }
   assert.equal(await p,'completed')
  }
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('flush on turn end sends queued messages one-by-one in FIFO order; cancel and failure keep queue intact',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-flush-'))
 try{
  const s=newSession({project:'p1',provider:'codex',model:'gpt-6.3-astra',effort:'medium',access:'edit'},'turn one')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  let sawRunningInHook=false
  let hookOutcome:TurnOutcome|undefined
  let pendingFlush=false

  const p1=turn(s,tmp,tmp,'turn one',()=>{},makeDeps(spawnImpl,{
   onBeforeRelease:outcome=>{
    hookOutcome=outcome
    sawRunningInHook=running.has(s.id)
    if(outcome==='completed'&&queueOf(s)?.length)pendingFlush=true
   },
  }))

  await waitFor(()=>procs.length===1)
  enqueueMessage(s,{id:'q1',text:'first queued',at:1,effort:'high'})
  enqueueMessage(s,{id:'q2',text:'second queued',at:2,images:[makeAttachment('33333333-3333-4333-8333-333333333333','diagram.png')]})
  procs[0].emit({type:'thread.started',thread_id:'codex-t1'})
  procs[0].emit({type:'item.completed',item:{type:'agent_message',text:'done one'}})
  procs[0].close(0)
  const outcome1=await p1

  assert.equal(outcome1,'completed')
  assert.equal(hookOutcome,'completed')
  assert.equal(sawRunningInHook,true)
  assert.equal(pendingFlush,true)

  const first=shiftQueuedMessage(s)
  assert.equal(first?.id,'q1')
  assert.deepEqual(queueIds(s),['q2'])

  if(first?.effort)s.effort=first.effort
  const p2=turn(s,tmp,tmp,first!.text,()=>{},makeDeps(spawnImpl))
  await waitFor(()=>procs.length===2&&procs[1].stdinEnded)
  assert.ok(procs[1].stdinData.includes('first queued'))
  assert.equal(procs[1].stdinData.includes('second queued'),false)
  assert.ok(procs[1].args.some(a=>a.includes('model_reasoning_effort="high"')))
  procs[1].emit({type:'item.completed',item:{type:'agent_message',text:'done two'}})
  procs[1].close(0)
  assert.equal(await p2,'completed')

  const second=shiftQueuedMessage(s)
  assert.equal(second?.id,'q2')
  assert.equal(queueOf(s),undefined)

  const p2b=turn(s,tmp,tmp,second!.text,()=>{},makeDeps(spawnImpl),{
   items:second!.images||[],
   paths:[{path:'/tmp/diagram.png',name:'diagram.png'}],
  })
  await waitFor(()=>procs.length===3&&procs[2].stdinEnded)
  assert.ok(procs[2].stdinData.includes('second queued'))
  assert.ok(procs[2].stdinData.includes('/tmp/diagram.png'))
  procs[2].emit({type:'item.completed',item:{type:'agent_message',text:'done two b'}})
  procs[2].close(0)
  assert.equal(await p2b,'completed')
  assert.equal(queueOf(s),undefined)

  // Cancelled turn preserves queued items without auto-flush.
  let cancelledOutcome:TurnOutcome|undefined
  const p3=turn(s,tmp,tmp,'turn three',()=>{},makeDeps(spawnImpl,{
   onBeforeRelease:outcome=>{cancelledOutcome=outcome},
  }))
  await waitFor(()=>procs.length===4)
  enqueueMessage(s,{id:'q3',text:'keep after stop',at:3})
  running.get(s.id)?.cancel()
  assert.equal(await p3,'cancelled')
  assert.equal(cancelledOutcome,'cancelled')
  assert.deepEqual(queueIds(s),['q3'])

  // Failed turn also preserves queued items without auto-flush.
  let failedOutcome:TurnOutcome|undefined
  const p4=turn(s,tmp,tmp,'turn four',()=>{},makeDeps(spawnImpl,{
   onBeforeRelease:outcome=>{failedOutcome=outcome},
  }))
  await waitFor(()=>procs.length===5)
  procs[4].close(1)
  assert.equal(await p4,'failed')
  assert.equal(failedOutcome,'failed')
  assert.deepEqual(queueIds(s),['q3'])
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('stopping a Claude single-manager turn closes stdin immediately and returns cancelled',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-claude-stop-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'long task')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  const p=turn(s,tmp,tmp,'long task',()=>{},makeDeps(spawnImpl,{claudeResultGraceMs:10000}))
  await waitFor(()=>procs.length===1&&procs[0].stdinData.includes('\n'))
  running.get(s.id)?.cancel()
  assert.equal(await p,'cancelled')
  await waitFor(()=>procs[0].stdinEnded)
  assert.equal(procs[0].stdinEnded,true)
  assert.equal(procs[0].killed,true)
  assert.equal(s.status,'idle')
  assert.equal(running.has(s.id),false)
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('uploads --add-dir is present on Claude spawn args even for text-only first message',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-upload-add-dir-'))
 try{
  const single=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'text only')
  const expectedSingleDir=uploadsDirFor(tmp,single.id)
  const {spawnImpl:spawnSingle,procs:singleProcs}=makeStreamingFakeSpawn()
  const pSingle=turn(single,tmp,tmp,'text only',()=>{},makeDeps(spawnSingle))
  await waitFor(()=>singleProcs.length===1&&singleProcs[0].stdinData.includes('\n'))
  assert.equal(existsSync(expectedSingleDir),true)
  assert.equal(hasAddDir(singleProcs[0].args,realpathSync(expectedSingleDir)),true)
  singleProcs[0].emit({type:'system',subtype:'init',session_id:'claude-add-dir-1'})
  singleProcs[0].emit({type:'assistant',message:{content:[{type:'text',text:'ok'}]}})
  singleProcs[0].emit({type:'result',is_error:false,usage:{input_tokens:1,output_tokens:1}})
  singleProcs[0].close(0)
  assert.equal(await pSingle,'completed')

  const team=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit',team:{ceo:'codex',ceoEffort:'high'}},'team text only')
  const expectedTeamDir=uploadsDirFor(tmp,team.id)
  const {spawnImpl:spawnTeam,procs:teamProcs}=makeStreamingFakeSpawn()
  const pTeam=turn(team,tmp,tmp,'team text only',()=>{},makeDeps(spawnTeam))
  await waitFor(()=>teamProcs.length===1)
  teamProcs[0].emit({type:'thread.started',thread_id:'ceo-t1'})
  teamProcs[0].emit({type:'item.completed',item:{type:'agent_message',text:'Proceed.'}})
  teamProcs[0].close(0)
  await waitFor(()=>teamProcs.length===2)
  assert.equal(existsSync(expectedTeamDir),true)
  assert.equal(hasAddDir(teamProcs[1].args,realpathSync(expectedTeamDir)),true)
  teamProcs[1].emit({type:'system',subtype:'init',session_id:'pm-add-dir-1'})
  teamProcs[1].emit({type:'assistant',message:{content:[{type:'text',text:'done'}]}})
  teamProcs[1].emit({type:'result',is_error:false,usage:{input_tokens:1,output_tokens:1}})
  teamProcs[1].close(0)
  assert.equal(await pTeam,'completed')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('injectIntoSession refuses messages with images when role lacks upload access',async()=>{
 const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'start')
 let calls=0
 running.set(s.id,{
  cancel:()=>{},
  inject:async()=>{calls++;return true},
  canReadUploads:false,
 })
 try{
  const img=makeAttachment('44444444-4444-4444-8444-444444444444','shot.png')
  assert.equal(await injectIntoSession(s,{text:'check image',items:[img],images:[{path:'/tmp/shot.png',name:'shot.png'}]}),null)
  assert.equal(calls,0)
  const textOnly=await injectIntoSession(s,{text:'text only'})
  assert.ok(textOnly)
  assert.equal(calls,1)
 }finally{
  running.delete(s.id)
 }
})

test('injectIntoSession after final result returns null with zero stdin writes',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-after-result-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'first')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  const p=turn(s,tmp,tmp,'first',()=>{},makeDeps(spawnImpl,{claudeResultGraceMs:500}))
  await waitFor(()=>procs.length===1&&procs[0].stdinData.includes('\n'))
  procs[0].emit({type:'system',subtype:'init',session_id:'claude-done-1'})
  procs[0].emit({type:'assistant',message:{content:[{type:'text',text:'Finished.'}]}})
  procs[0].emit({type:'result',is_error:false,usage:{input_tokens:3,output_tokens:2}})
  await waitFor(()=>procs[0].stdinEnded)
  const before=procs[0].stdinData
  assert.equal(await injectIntoSession(s,{text:'too late'}),null)
  await nextTick()
  assert.equal(procs[0].stdinData,before)
  procs[0].close(0)
  assert.equal(await p,'completed')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('injectIntoSession after child exit returns null with zero stdin writes',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-after-exit-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'first')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  const p=turn(s,tmp,tmp,'first',()=>{},makeDeps(spawnImpl))
  await waitFor(()=>procs.length===1&&procs[0].stdinData.includes('\n'))
  const before=procs[0].stdinData
  procs[0].exit(0)
  assert.equal(await injectIntoSession(s,{text:'after exit'}),null)
  await nextTick()
  assert.equal(procs[0].stdinData,before)
  procs[0].emit({type:'assistant',message:{content:[{type:'text',text:'done'}]}})
  procs[0].close(0)
  assert.equal(await p,'completed')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('injectIntoSession after stdin error returns null with zero stdin writes',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-stdin-error-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'first')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  const p=turn(s,tmp,tmp,'first',()=>{},makeDeps(spawnImpl))
  await waitFor(()=>procs.length===1&&procs[0].stdinData.includes('\n'))
  const before=procs[0].stdinData
  procs[0].emitStdinError(new Error('EPIPE'))
  assert.equal(await injectIntoSession(s,{text:'after stdin error'}),null)
  await waitFor(()=>procs[0].stdinEnded)
  assert.equal(procs[0].stdinData,before)
  procs[0].emit({type:'assistant',message:{content:[{type:'text',text:'done'}]}})
  procs[0].close(0)
  assert.equal(await p,'completed')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})

test('injectIntoSession on async stdin write error returns null without transcript entry so caller queues message',async()=>{
 const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'first')
 running.set(s.id,{
  cancel:()=>{},
  inject:async()=>{
   await new Promise<void>(r=>setImmediate(r))
   return false
  },
  canReadUploads:true,
 })
 try{
  const delivered=await injectIntoSession(s,{text:'queued on async fail'})
  assert.equal(delivered,null)
  assert.equal(s.messages.length,0)
  if(!delivered){
   const enq=enqueueMessage(s,{id:'fallback-1',text:'queued on async fail',at:1})
   assert.equal(enq.ok,true)
  }
  assert.deepEqual(queueIds(s),['fallback-1'])
  assert.equal(s.messages.some(m=>m.delivery==='delivered'),false)
 }finally{
  running.delete(s.id)
 }
})

test('folded Claude result closes stdin via grace timer after one result for initial and injected message',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-inject-folded-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'first')
  const {spawnImpl,procs}=makeStreamingFakeSpawn()
  const p=turn(s,tmp,tmp,'first',()=>{},makeDeps(spawnImpl,{claudeResultGraceMs:40}))
  await waitFor(()=>procs.length===1&&procs[0].stdinData.includes('\n'))
  assert.ok(await injectIntoSession(s,{text:'folded follow-up'}))
  await waitFor(()=>procs[0].stdinData.trim().split('\n').length===2)
  procs[0].emit({type:'system',subtype:'init',session_id:'claude-folded-1'})
  procs[0].emit({type:'assistant',message:{content:[{type:'text',text:'Handled both.'}]}})
  procs[0].emit({type:'result',is_error:false,usage:{input_tokens:5,output_tokens:3}})
  await nextTick()
  assert.equal(procs[0].stdinEnded,false)
  await waitFor(()=>procs[0].stdinEnded,1000)
  assert.equal(procs[0].stdinEnded,true)
  procs[0].close(0)
  assert.equal(await p,'completed')
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})
