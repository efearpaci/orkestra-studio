import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {describe,it} from 'node:test'
import {
 SHUTDOWN_KILL_GRACE_MS,
 isJsonContentType,
 safeErrorText,
 shutdownGracefully,
 startCreatedSession,
 type CloseableChild,
} from './serverLifecycle'
import type {Session} from './types'

function makeSession(overrides?:Partial<Session>):Session{
 return {
  id:'11111111-1111-1111-1111-111111111111',
  title:'New session',
  project:'22222222-2222-2222-2222-222222222222',
  provider:'claude',
  model:'claude-opus-5-5',
  effort:'medium',
  access:'read',
  status:'idle',
  created:1_700_000_000_000,
  updated:1_700_000_000_000,
  usage:{input:0,output:0,thinking:0,cached:0,total:0},
  messages:[],
  ...overrides,
 }
}

function makeMockChild():CloseableChild&EventEmitter{
 return Object.assign(new EventEmitter(),{
  exitCode:null as number|null,
  signalCode:null as NodeJS.Signals|null,
 })
}

describe('serverLifecycle',()=>{
 it('accepts application/json media type with optional parameters and rejects other types',()=>{
  assert.equal(isJsonContentType('application/json'),true)
  assert.equal(isJsonContentType('application/json; charset=utf-8'),true)
  assert.equal(isJsonContentType('APPLICATION/JSON;charset=UTF-8'),true)
  assert.equal(isJsonContentType('  application/json ; charset=utf-8  '),true)
  assert.equal(isJsonContentType('text/plain'),false)
  assert.equal(isJsonContentType('text/plain; charset=utf-8'),false)
  assert.equal(isJsonContentType('application/x-www-form-urlencoded'),false)
  assert.equal(isJsonContentType('application/json-patch+json'),false)
  assert.equal(isJsonContentType(''),false)
  assert.equal(isJsonContentType(undefined),false)
  assert.equal(isJsonContentType(null),false)
  assert.equal(isJsonContentType(['application/json']),false)
 })

 it('redacts secrets and strips control characters from error logs',()=>{
  const text=safeErrorText(new Error('DB failed\nAuthorization: Bearer supersecret.jwt.token api_key=abc12345'))
  assert.equal(text.includes('supersecret'),false)
  assert.equal(text.includes('abc12345'),false)
  assert.equal(text.includes('\n'),false)
  assert.equal(safeErrorText(new Error(''),'Fallback'),'Fallback')
 })

 it('waits for a stubborn child to close after SIGKILL escalation and drains chain before closing DB',async()=>{
  const child=makeMockChild()
  const events:string[]=[]
  let sigkillTimer:ReturnType<typeof setTimeout>|undefined
  let chainResolved=false
  const pendingChain=new Promise<void>(resolve=>{
   setTimeout(()=>{
    chainResolved=true
    events.push('chain-done')
    resolve()
   },30)
  })

  await shutdownGracefully({
   clearTimers:()=>{events.push('timers')},
   cancelActive:()=>{events.push('cancel-active')},
   cancelRunning:()=>{
    events.push('cancel-running')
    // Simulate killTree ignoring SIGTERM and escalating to SIGKILL shortly after.
    sigkillTimer=setTimeout(()=>{
     events.push('sigkill')
     child.signalCode='SIGKILL'
     child.emit('close',null,'SIGKILL')
    },20)
   },
   closeServer:()=>{events.push('server-close')},
   terminateSockets:()=>{events.push('ws-close')},
   runningChildren:[child],
   pendingChain,
   killGraceMs:SHUTDOWN_KILL_GRACE_MS,
   chainTimeoutMs:500,
   closeDb:async()=>{
    assert.equal(child.signalCode,'SIGKILL')
    assert.equal(chainResolved,true)
    events.push('db-close')
   },
   exit:code=>{events.push(`exit:${code}`)},
  })
  if(sigkillTimer)clearTimeout(sigkillTimer)

  assert.ok(events.indexOf('sigkill')<events.indexOf('db-close'))
  assert.ok(events.indexOf('chain-done')<events.indexOf('db-close'))
  assert.equal(events.at(-1),'exit:0')
 })

 it('waits the full kill grace when active workers exist and bounds a hung chain',async()=>{
  const delays:number[]=[]
  let exited=false
  await shutdownGracefully({
   clearTimers:()=>{},
   cancelActive:()=>{},
   cancelRunning:()=>{},
   closeServer:()=>{},
   terminateSockets:()=>{},
   hasActiveWorkers:true,
   pendingChain:new Promise<void>(()=>{}),
   killGraceMs:2500,
   chainTimeoutMs:120,
   delayImpl:async ms=>{delays.push(ms)},
   closeDb:async()=>{},
   exit:code=>{assert.equal(code,0);exited=true},
  })
  assert.equal(exited,true)
  assert.deepEqual(delays,[2500,120])
 })

 it('returns session id when startCreatedSession succeeds',async()=>{
  const s=makeSession()
  const res=await startCreatedSession(s,'/tmp/proj','Hello',{
   startTurn:async()=>true,
   save:async()=>{assert.fail('should not save on success pre-claim path')},
   notify:()=>{assert.fail('should not notify on success pre-claim path')},
  })
  assert.deepEqual(res,{id:s.id})
  assert.equal(s.status,'idle')
  assert.equal(s.error,undefined)
 })

 it('records error, sets failed status, saves, notifies, and rejects on pre-claim error',async()=>{
  const s=makeSession({phase:'ceo'})
  let savedCount=0
  let notifiedCount=0
  const logged:string[]=[]
  await assert.rejects(()=>startCreatedSession(s,'/tmp/proj','First prompt',{
   now:()=>1_700_000_005_000,
   startTurn:async(_s,_dir,_text,_att,opts)=>{
    await opts.onPreClaimError(new Error('Provider unavailable token=sk-1234567890abcdefghijklmnop'))
    return false
   },
   save:async sess=>{
    savedCount++
    assert.equal(sess.status,'failed')
    assert.equal(sess.phase,undefined)
    throw new Error('disk full')
   },
   notify:()=>{notifiedCount++},
   logError:msg=>{logged.push(msg)},
  }),/Provider unavailable/)

  assert.equal(s.status,'failed')
  assert.equal(s.phase,undefined)
  assert.equal(s.updated,1_700_000_005_000)
  assert.ok(s.error?.includes('Provider unavailable'))
  assert.equal(s.error?.includes('sk-123456'),false)
  assert.equal(savedCount,1)
  assert.equal(notifiedCount,1)
  assert.equal(logged.length,1)
 })

 it('records error and rejects when startTurn rejects directly',async()=>{
  const s=makeSession()
  let saved=false
  let notified=false
  await assert.rejects(()=>startCreatedSession(s,'/tmp/proj','First prompt',{
   startTurn:async()=>{throw new Error('boom before claim')},
   save:async()=>{saved=true},
   notify:()=>{notified=true},
  }),/boom before claim/)
  assert.equal(s.status,'failed')
  assert.equal(s.error,'boom before claim')
  assert.equal(saved,true)
  assert.equal(notified,true)
 })
})
