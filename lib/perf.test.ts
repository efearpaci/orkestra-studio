import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import React,{type ReactElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {
 MAX_RUN_CACHE,
 buildSnapshot,
 connect,
 createRunLru,
 projectRunsSnapshot,
 summarizeRun,
} from './database'
import {
 ChatMessageRow,
 ChatTranscript,
 ToolGroup,
 groupMessages,
 type ChatTranscriptProps,
} from './Chat'
import {Markdown} from './Markdown'
import {TeamMessageBlock} from './TeamChat'
import type {Attachment,Message,Run,Session,SessionInfo,TeamPlan} from './types'

const RUN_COUNT=300
const MSG_COUNT=300
const DIFF_40K='+const value = 42; '.repeat(Math.ceil((40*1024)/19)).slice(0,40*1024)
const BRIEF_4K='Implement bounded snapshot summaries cleanly. '.repeat(Math.ceil((4*1024)/46)).slice(0,4*1024)
const REPORT_8K='Completed task and verified expected behavior. '.repeat(Math.ceil((8*1024)/47)).slice(0,8*1024)
const REACT_MEMO_TYPE=Symbol.for('react.memo')

// Baseline reasoning (before A-16):
// - Old lib/database.ts loaded all full Run bodies into state.runs:
//   300 * (~40KB diff + ~4KB brief + ~8KB report + ~0.9KB events/meta) ~= 16.2 MB JSON in RAM.
// - Old lib/Chat.tsx rendered all blocks inline with unmemoized ReactMarkdown and TeamMessageBlock:
//   updating only the last message text re-rendered all 300 rows (300/300 = 100%).

type MemoComponent<P=Record<string,unknown>>={
 $$typeof:symbol
 type:(props:P)=>ReactElement|null
 compare:((prev:P,next:P)=>boolean)|null
}

function isMemoComponent(v:unknown):v is MemoComponent{
 return Boolean(v&&typeof v==='object'&&(v as {$$typeof?:unknown}).$$typeof===REACT_MEMO_TYPE)
}

function shallowEqual(a:Record<string,unknown>,b:Record<string,unknown>):boolean{
 if(Object.is(a,b))return true
 const ka=Object.keys(a),kb=Object.keys(b)
 if(ka.length!==kb.length)return false
 for(const k of ka){
  if(!Object.prototype.hasOwnProperty.call(b,k)||!Object.is(a[k],b[k]))return false
 }
 return true
}

function makeFullRuns(count:number):Run[]{
 const baseStart=1_700_000_000_000
 return Array.from({length:count},(_,i)=>{
  const active=i===0
  return {
   id:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,
   name:`Synthetic run ${i}`,
   project:'proj-perf',
   model:i%2===0?'helium':'opus',
   effort:i%3===0?'high':'medium',
   mode:'edit',
   status:active?'running':'success',
   start:baseStart+i*1000,
   end:active?null:baseStart+i*1000+5000,
   usage:{input:100+i,output:40+i,thinking:10,cached:20,total:140+i*2},
   events:Array.from({length:40},(_,j)=>j===39&&active?'sk-secret1234567890abcdefgh':'read_file done'),
   files:['src/index.ts','src/app.ts'],
   report:REPORT_8K,
   diff:DIFF_40K,
   brief:BRIEF_4K,
   cwd:'/work/project',
   source:'studio',
   lastActivity:baseStart+i*1000+5000,
  }
 })
}

function makeMessages(count:number,team:boolean):Message[]{
 const sampleImg:Attachment={
  id:'img-1',
  name:'shot.png',
  mime:'image/png',
  ext:'png',
  size:1234,
  url:'/api/studio/uploads/00000000-0000-4000-8000-000000000001/shot.png',
 }
 return Array.from({length:count},(_,i)=>{
  const id=`msg-${String(i).padStart(3,'0')}`
  const at=1_700_000_000_000+i*1000
  if(team){
   const slot=i%3
   if(slot===0)return {id,role:'user',text:`User turn ${i}`,at,delivery:i%2===0?'delivered':'queued',...(i===0?{images:[sampleImg]}:{})}
   if(slot===1)return {id,role:'assistant',agent:'ceo',text:`CEO framing ${i} with **bold** and \`code\`.`,at}
   return {id,role:'assistant',agent:'pm',text:`PM answer ${i} with [docs](https://example.com) and \`code\`.`,at}
  }
  if(i%2===0){
   return {id,role:'user',text:`User turn ${i}`,at,delivery:i===0?'delivered':i===4?'queued':undefined,...(i===0||i===6?{images:[sampleImg]}:{})}
  }
  return {id,role:'assistant',text:`Assistant message ${i} with **bold** and \`code\`.`,at}
 })
}

function cloneMessagesWithLastUpdated(messages:readonly Message[],nextText:string):Message[]{
 return messages.map((m,i)=>{
  const cloned:Message={
   ...m,
   ...(m.images?{images:m.images.map(img=>({...img}))}:{}),
  }
  if(i===messages.length-1)cloned.text=nextText
  return cloned
 })
}

function getTranscriptChildren(props:ChatTranscriptProps):ReactElement[]{
 const inner=isMemoComponent(ChatTranscript)
  ?(ChatTranscript as unknown as MemoComponent<ChatTranscriptProps>).type
  :(ChatTranscript as unknown as (p:ChatTranscriptProps)=>ReactElement)
 const frag=inner(props) as ReactElement<{children?:ReactElement[]|ReactElement}>
 const ch=frag?.props?.children
 if(Array.isArray(ch))return ch
 return ch?[ch]:[]
}

function measureTranscriptRerenders(
 initialProps:ChatTranscriptProps,
 updatedProps:ChatTranscriptProps,
){
 const initialChildren=getTranscriptChildren(initialProps)
 const prevByKey=new Map<string,ReactElement<Record<string,unknown>>>()
 let initialHtmlLen=0
 for(const el of initialChildren){
  const typed=el as ReactElement<Record<string,unknown>>
  prevByKey.set(String(typed.key??''),typed)
  initialHtmlLen+=renderToStaticMarkup(typed).length
 }

 const nextChildren=getTranscriptChildren(updatedProps)
 const rerenderedKeys:string[]=[]
 for(const el of nextChildren){
  const nextEl=el as ReactElement<Record<string,unknown>>
  const key=String(nextEl.key??'')
  const prevEl=prevByKey.get(key)
  let shouldRender=true
  if(prevEl&&prevEl.type===nextEl.type&&isMemoComponent(nextEl.type)){
   const cmp=nextEl.type.compare??shallowEqual
   shouldRender=!cmp(prevEl.props,nextEl.props)
  }
  if(shouldRender){
   rerenderedKeys.push(key)
   renderToStaticMarkup(nextEl)
  }
 }

 return {
  initialCount:initialChildren.length,
  rerenderCount:rerenderedKeys.length,
  rerenderedKeys,
  initialHtmlLen,
 }
}

test('snapshot run projection shrinks 300 full runs below 10% and LRU bounds full details',t=>{
 const fullRuns=makeFullRuns(RUN_COUNT)
 const fullBytes=Buffer.byteLength(JSON.stringify(fullRuns))
 const summaryRuns=projectRunsSnapshot(fullRuns)
 const summaryBytes=Buffer.byteLength(JSON.stringify(summaryRuns))
 const ratio=summaryBytes/fullBytes

 const sessionInfo=(s:Session):SessionInfo=>{
  const {messages,instructions:_i,queue,...rest}=s
  return {...rest,preview:messages.at(-1)?.text||'',count:messages.length,queuedCount:queue?.length||0}
 }
 const snap=buildSnapshot(
  {projects:[],tasks:[],lessons:[],config:{effort:'medium',limit:3,budget:0},helium:true,claude:false},
  [],
  fullRuns,
  sessionInfo,
  1_700_000_500_000,
  [],
 )
 const snapRunsBytes=Buffer.byteLength(JSON.stringify(snap.runs))
 const msg=`[perf:runs] count=${RUN_COUNT} fullBytes=${fullBytes} summaryBytes=${summaryBytes} snapRunsBytes=${snapRunsBytes} ratio=${(ratio*100).toFixed(2)}%`
 console.log(msg)
 t.diagnostic(msg)

 assert.equal(summaryRuns.length,RUN_COUNT)
 assert.equal(snapRunsBytes,summaryBytes)
 assert.ok(summaryBytes<fullBytes*0.1,`Expected summary payload < 10% of full payload, got ${(ratio*100).toFixed(2)}%`)
 assert.ok(summaryRuns[0].start>summaryRuns[1].start,'Snapshot runs must be sorted descending by start')

 for(const r of summaryRuns){
  assert.equal(r.diff,'')
  assert.equal(r.report,'')
  assert.equal('brief' in r,false)
  assert.equal('cwd' in r,false)
  if(r.status==='running'||r.status==='queued'){
   assert.deepEqual(r.events,['read_file done'])
  }else{
   assert.deepEqual(r.events,[])
  }
 }

 const lru=createRunLru(MAX_RUN_CACHE)
 for(let i=0;i<MAX_RUN_CACHE+5;i++)lru.set(fullRuns[i].id,fullRuns[i])
 assert.equal(lru.size,MAX_RUN_CACHE)
 assert.equal(lru.has(fullRuns[0].id),false)
 assert.equal(lru.has(fullRuns[4].id),false)
 // Touch oldest remaining entry so it becomes MRU.
 assert.equal(lru.get(fullRuns[5].id)?.id,fullRuns[5].id)
 lru.set(fullRuns[20].id,fullRuns[20])
 assert.equal(lru.size,MAX_RUN_CACHE)
 assert.equal(lru.has(fullRuns[5].id),true)
 assert.equal(lru.has(fullRuns[6].id),false)
 assert.equal(lru.delete(fullRuns[5].id),true)
 assert.equal(lru.size,MAX_RUN_CACHE-1)
})

test('database connect loads run summaries only and getRun loads full details from PGlite',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'orkestra-perf-db-'))
 const pgDir=join(dir,'pg')
 const fullRuns=makeFullRuns(RUN_COUNT)
 const fullBytes=Buffer.byteLength(JSON.stringify(fullRuns))
 let db1:Awaited<ReturnType<typeof connect>>['db']|undefined
 let db2:Awaited<ReturnType<typeof connect>>['db']|undefined
 try{
  const seeded=await connect(pgDir)
  db1=seeded.db
  await db1.exec('BEGIN')
  for(const r of fullRuns){
   await db1.query('INSERT INTO objects VALUES ($1,$2,$3::jsonb)',['runs',r.id,JSON.stringify(r)])
  }
  await db1.exec('COMMIT')
  await db1.close()
  db1=undefined

  const reopened=await connect(pgDir)
  db2=reopened.db
  const stateBytes=Buffer.byteLength(JSON.stringify(reopened.state.runs))
  const ratio=stateBytes/fullBytes
  const msg=`[perf:db] count=${RUN_COUNT} fullBytes=${fullBytes} inMemoryStateRunsBytes=${stateBytes} ratio=${(ratio*100).toFixed(2)}%`
  console.log(msg)
  t.diagnostic(msg)

  assert.equal(reopened.state.runs.length,RUN_COUNT)
  assert.ok(stateBytes<fullBytes*0.1,`Expected in-memory state.runs < 10% of full payload, got ${(ratio*100).toFixed(2)}%`)
  for(const r of reopened.state.runs){
   assert.equal(r.diff,'')
   assert.equal(r.report,'')
   assert.equal('brief' in r,false)
   assert.equal('cwd' in r,false)
  }

  const target=fullRuns[42]
  const loaded=await reopened.getRun(target.id)
  assert.ok(loaded)
  assert.equal(loaded.diff.length,DIFF_40K.length)
  assert.equal(loaded.brief?.length,BRIEF_4K.length)
  assert.equal(loaded.report.length,REPORT_8K.length)
  assert.equal(loaded.cwd,'/work/project')
  assert.equal(loaded.events.length,40)
  assert.equal(await reopened.getRun('missing-run-id'),undefined)
  assert.equal(summarizeRun(loaded).diff,'')
 }finally{
  await db1?.close().catch(()=>{})
  await db2?.close().catch(()=>{})
  await rm(dir,{recursive:true,force:true})
 }
})

test('memoized ChatTranscript re-renders only 1 row out of 300 on streaming last-message update',t=>{
 assert.equal(isMemoComponent(ChatMessageRow),true,'ChatMessageRow must be wrapped in React.memo')
 assert.equal(isMemoComponent(ChatTranscript),true,'ChatTranscript must be wrapped in React.memo')
 assert.equal(isMemoComponent(ToolGroup),true,'ToolGroup must be wrapped in React.memo')
 assert.equal(isMemoComponent(TeamMessageBlock),true,'TeamMessageBlock must be wrapped in React.memo')
 assert.equal(isMemoComponent(Markdown),true,'Markdown must be wrapped in React.memo')

 // Solo 300-message transcript (all messages cloned with fresh object & image references on update)
 const soloMsgs=makeMessages(MSG_COUNT,false)
 const soloNext=cloneMessagesWithLastUpdated(soloMsgs,'Assistant message 299 streaming chunk...')
 const renderedSolo:string[]=[]
 const onSoloRender=(id:string)=>{renderedSolo.push(id)}
 const soloInitial=measureTranscriptRerenders(
  {blocks:groupMessages(soloMsgs),isRunning:true,access:'edit',teamPlan:null,onRowRender:onSoloRender},
  {blocks:groupMessages(soloNext),isRunning:true,access:'edit',teamPlan:null,onRowRender:onSoloRender},
 )
 const soloMsg=`[perf:chat-solo] messages=${MSG_COUNT} initialRenders=${soloInitial.initialCount} updateRenders=${soloInitial.rerenderCount} keys=${soloInitial.rerenderedKeys.join(',')}`
 console.log(soloMsg)
 t.diagnostic(soloMsg)
 assert.equal(soloInitial.initialCount,MSG_COUNT)
 assert.equal(soloInitial.rerenderCount,1)
 assert.deepEqual(soloInitial.rerenderedKeys,[soloMsgs[MSG_COUNT-1].id])
 assert.equal(renderedSolo.length,MSG_COUNT+1)
 assert.ok(soloInitial.initialHtmlLen>1000)

 // Team 300-message transcript (fresh teamPlan object on every tick)
 const teamMsgs=makeMessages(MSG_COUNT,true)
 const teamNext=cloneMessagesWithLastUpdated(teamMsgs,'PM answer 299 streaming chunk...')
 const renderedTeam:string[]=[]
 const onTeamRender=(id:string)=>{renderedTeam.push(id)}
 const planA:TeamPlan={ceo:'codex',ceoEffort:'high'}
 const planB:TeamPlan={ceo:'codex',ceoEffort:'high'}
 const teamResult=measureTranscriptRerenders(
  {blocks:groupMessages(teamMsgs),isRunning:true,access:'edit',teamPlan:planA,onRowRender:onTeamRender},
  {blocks:groupMessages(teamNext),isRunning:true,access:'edit',teamPlan:planB,onRowRender:onTeamRender},
 )
 const teamMsg=`[perf:chat-team] messages=${MSG_COUNT} initialRenders=${teamResult.initialCount} updateRenders=${teamResult.rerenderCount} keys=${teamResult.rerenderedKeys.join(',')}`
 console.log(teamMsg)
 t.diagnostic(teamMsg)
 assert.equal(teamResult.initialCount,MSG_COUNT)
 assert.equal(teamResult.rerenderCount,1)
 assert.deepEqual(teamResult.rerenderedKeys,[teamMsgs[MSG_COUNT-1].id])
 assert.equal(renderedTeam.length,MSG_COUNT+1)

 // ToolGroup stays skipped when cloned tool messages are unchanged
 const withTools:Message[]=[
  {id:'t1',role:'tool',text:'read_file a.ts',at:1},
  {id:'t2',role:'tool',text:'edit_file b.ts',at:2},
  {id:'a1',role:'assistant',text:'Initial',at:3},
 ]
 const withToolsNext=cloneMessagesWithLastUpdated(withTools,'Streaming update')
 const toolResult=measureTranscriptRerenders(
  {blocks:groupMessages(withTools),isRunning:true,access:'edit',teamPlan:null},
  {blocks:groupMessages(withToolsNext),isRunning:true,access:'edit',teamPlan:null},
 )
 assert.equal(toolResult.initialCount,2)
 assert.equal(toolResult.rerenderCount,1)
 assert.deepEqual(toolResult.rerenderedKeys,['a1'])
})
