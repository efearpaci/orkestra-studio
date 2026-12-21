import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {decideDelivery,restoreAfterPreClaimFailure,shouldFlushAfterEnqueue} from './sessionSend'
import {enqueueMessage,shiftQueuedMessage} from './messageQueue'
import {PreClaimError,injectIntoSession,newSession,running,turn,type TurnOutcome} from './manager'
import type {Session} from './types'

test('decideDelivery handles all combinations of busy, hasQueue, canInject, and modelOrEffortChanged',()=>{
 for(const busy of [false,true]){
  for(const hasQueue of [false,true]){
   for(const canInject of [false,true]){
    for(const modelOrEffortChanged of [false,true]){
     const got=decideDelivery({busy,hasQueue,canInject,modelOrEffortChanged})
     if(busy){
      const expected=canInject&&!hasQueue&&!modelOrEffortChanged?'inject':'queue'
      assert.equal(got,expected,`busy=${busy} hasQueue=${hasQueue} canInject=${canInject} changed=${modelOrEffortChanged}`)
     }else{
      const expected=hasQueue?'queue-and-flush':'start'
      assert.equal(got,expected,`busy=${busy} hasQueue=${hasQueue} canInject=${canInject} changed=${modelOrEffortChanged}`)
     }
    }
   }
  }
 }
 // Explicit checks for key findings (#3 and #7)
 assert.equal(decideDelivery({busy:false,hasQueue:true,canInject:false,modelOrEffortChanged:false}),'queue-and-flush')
 assert.equal(decideDelivery({busy:true,hasQueue:false,canInject:true,modelOrEffortChanged:true}),'queue')
 assert.equal(decideDelivery({busy:true,hasQueue:false,canInject:true,modelOrEffortChanged:false}),'inject')
 assert.equal(decideDelivery({busy:true,hasQueue:true,canInject:true,modelOrEffortChanged:false}),'queue')
 assert.equal(decideDelivery({busy:false,hasQueue:false,canInject:false,modelOrEffortChanged:false}),'start')
})

test('shouldFlushAfterEnqueue handles all branches of running, flushing, status, lastOutcome, and closing',()=>{
 const statuses:readonly Session['status'][]=['idle','running','failed']
 const outcomes:readonly (TurnOutcome|undefined)[]=[undefined,'completed','cancelled','failed']
 for(const isRunning of [false,true]){
  for(const flushing of [false,true]){
   for(const status of statuses){
    for(const lastOutcome of outcomes){
     for(const closing of [false,true]){
      const got=shouldFlushAfterEnqueue({running:isRunning,flushing,status,lastOutcome,closing})
      const expected=!closing&&!isRunning&&!flushing&&status==='idle'&&lastOutcome==='completed'
      assert.equal(got,expected,`running=${isRunning} flushing=${flushing} status=${status} lastOutcome=${String(lastOutcome)} closing=${closing}`)
     }
    }
   }
  }
 }
})

test('turn ended during injection await flushes only when outcome was completed',async()=>{
 const cases:Array<{
  outcome:TurnOutcome
  endStatus:Session['status']
  closing?:boolean
  flushing?:boolean
  expected:boolean
 }>=[
  {outcome:'completed',endStatus:'idle',expected:true},
  {outcome:'completed',endStatus:'idle',closing:true,expected:false},
  {outcome:'completed',endStatus:'idle',flushing:true,expected:false},
  {outcome:'cancelled',endStatus:'idle',expected:false},
  {outcome:'failed',endStatus:'failed',expected:false},
 ]
 for(const c of cases){
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'initial')
  s.status='running'
  const lastTurnOutcome=new Map<string,TurnOutcome>()
  const flushingSessions=new Set<string>()
  let onBeforeReleaseSawEmptyQueue=false
  let releaseTurnScheduledFlush=false

  running.set(s.id,{
   cancel:()=>{},
   inject:async()=>{
    // Turn finishes while injectIntoSession is awaiting live.inject(...)
    s.status=c.endStatus
    lastTurnOutcome.set(s.id,c.outcome)
    onBeforeReleaseSawEmptyQueue=!s.queue?.length
    if(c.outcome==='completed'&&!c.closing&&s.status==='idle'&&s.queue?.length){
     releaseTurnScheduledFlush=true
     flushingSessions.add(s.id)
    }
    running.delete(s.id)
    if(c.flushing)flushingSessions.add(s.id)
    return false
   },
   canReadUploads:true,
  })

  const action=decideDelivery({
   busy:running.has(s.id)||flushingSessions.has(s.id)||s.status==='running',
   hasQueue:Boolean(s.queue?.length),
   canInject:running.has(s.id)&&!flushingSessions.has(s.id),
   modelOrEffortChanged:false,
  })
  assert.equal(action,'inject')

  try{
   const delivered=await injectIntoSession(s,{text:'follow-up'})
   assert.equal(delivered,null)
   assert.equal(onBeforeReleaseSawEmptyQueue,true)
   assert.equal(releaseTurnScheduledFlush,false)
   assert.equal(running.has(s.id),false)

   const enq=enqueueMessage(s,{id:`q-${c.outcome}`,text:'follow-up',at:Date.now()})
   assert.equal(enq.ok,true)

   const flush=shouldFlushAfterEnqueue({
    running:running.has(s.id),
    flushing:flushingSessions.has(s.id),
    status:s.status,
    lastOutcome:lastTurnOutcome.get(s.id),
    closing:Boolean(c.closing),
   })
   assert.equal(flush,c.expected,`outcome=${c.outcome} status=${c.endStatus} closing=${Boolean(c.closing)} flushing=${Boolean(c.flushing)}`)
  }finally{
   running.delete(s.id)
  }
 }
})

test('restoreAfterPreClaimFailure restores shifted item to front and reverts model, effort, title, and sets error',()=>{
 const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'medium',access:'edit'},'New chat')
 const prev={model:s.model,effort:s.effort,title:s.title}
 enqueueMessage(s,{id:'q1',text:'first queued',at:1,model:'claude-sonnet-5-5',effort:'high'})
 enqueueMessage(s,{id:'q2',text:'second queued',at:2})

 const shifted=shiftQueuedMessage(s)!
 assert.equal(shifted.id,'q1')
 s.model='claude-sonnet-5-5'
 s.effort='high'
 s.title='Image: shot.png'
 enqueueMessage(s,{id:'q3',text:'arrived later',at:3})

 restoreAfterPreClaimFailure(s,shifted,prev,new PreClaimError('Provider unavailable.'))
 assert.deepEqual(s.queue?.map(q=>q.id),['q1','q2','q3'])
 assert.equal(s.model,'claude-opus-5-5')
 assert.equal(s.effort,'medium')
 assert.equal(s.title,'New chat')
 assert.equal(s.error,'Provider unavailable.')

 restoreAfterPreClaimFailure(s,shifted,prev,'plain string error')
 assert.equal(s.error,'plain string error')
})

test('turn throws PreClaimError without claiming running or appending message when already running or team invalid',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'orkestra-preclaim-'))
 try{
  const s=newSession({project:'p1',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'edit'},'hi')
  const sentinel={cancel:()=>{}}
  running.set(s.id,sentinel)
  try{
   await assert.rejects(
    ()=>turn(s,tmp,tmp,'should not start',()=>{},{available:{claude:true},binaries:{claude:'/fake/claude'}}),
    err=>err instanceof PreClaimError,
   )
   assert.equal(running.get(s.id),sentinel)
   assert.equal(s.messages.length,0)
  }finally{
   running.delete(s.id)
  }

  const team=newSession({
   project:'p1',
   provider:'claude',
   model:'claude-opus-5-5',
   effort:'high',
   access:'edit',
   team:{ceo:'codex',ceoEffort:'high'},
  },'hi')
  await assert.rejects(
   ()=>turn(team,tmp,tmp,'should fail team check',()=>{},{available:{codex:false,claude:true},binaries:{claude:'/fake/claude'}}),
   err=>err instanceof PreClaimError,
  )
  assert.equal(running.has(team.id),false)
  assert.equal(team.status,'idle')
  assert.equal(team.messages.length,0)
 }finally{
  rmSync(tmp,{recursive:true,force:true})
 }
})
