import test from 'node:test'
import assert from 'node:assert/strict'
import {
 computeContextUsage,
 computeModelUsageRows,
 extractLinkedRunIds,
} from './ContextUsage'
import {recordSessionModelUsage} from './manager'
import type {Message,Run,Session} from './types'

function makeRun(overrides:Partial<Run>&{id:string}):Run{
 return {
  name:'worker',
  project:'p1',
  model:'helium',
  effort:'medium',
  mode:'edit',
  status:'success',
  start:1,
  end:2,
  usage:{input:0,output:0,thinking:0,cached:0,total:0},
  events:[],
  report:'',
  files:[],
  diff:'',
  source:'studio',
  ...overrides,
 }
}

test('recordSessionModelUsage groups repeated calls and excludes cached/thinking from total',()=>{
 const s:Pick<Session,'usageByModel'>={}
 recordSessionModelUsage(s,{
  provider:'codex',
  configuredModel:'gpt-6.3-astra',
  reportedModel:'GPT-6.3-Astra',
  usage:{input:1000,output:250,cached:800,thinking:300},
 })
 recordSessionModelUsage(s,{
  provider:'codex',
  configuredModel:'gpt-6.3-astra',
  reportedModel:'gpt-6.3-astra',
  usage:{input:500,output:150,cached:400,thinking:100},
 })
 assert.deepEqual(Object.keys(s.usageByModel||{}),['gpt-6.3-astra'])
 assert.deepEqual(s.usageByModel?.['gpt-6.3-astra'],{
  model:'GPT-6.3-Astra',
  provider:'codex',
  input:1500,
  output:400,
  cached:1200,
  thinking:400,
  total:1900,
  source:'reported',
 })
})

test('recordSessionModelUsage guards against cumulative Claude modelUsage double counting',()=>{
 const s:Pick<Session,'usageByModel'>={}

 // Per-turn multi-model map matching turn usage: safe to attribute each model.
 recordSessionModelUsage(s,{
  provider:'claude',
  configuredModel:'claude-opus-5-5',
  usage:{input:1000,output:200,cached:500,thinking:100},
  modelUsage:{
   'claude-opus-5-5':{input:700,output:150,cached:400,thinking:100},
   'claude-haiku-4-5':{input:300,output:50,cached:100,thinking:0},
  },
 })
 assert.equal(s.usageByModel?.['claude-opus-5-5']?.total,850)
 assert.equal(s.usageByModel?.['claude-haiku-4-5']?.total,350)

 // Single-key cumulative modelUsage: uses actual model name with THIS turn delta only.
 recordSessionModelUsage(s,{
  provider:'claude',
  configuredModel:'claude-opus-5-5',
  usage:{input:400,output:100,cached:200,thinking:50},
  modelUsage:{
   'claude-opus-5-5':{input:5000,output:1200,cached:3000,thinking:500},
  },
 })
 assert.equal(s.usageByModel?.['claude-opus-5-5']?.total,1350)

 // Multi-key cumulative modelUsage whose sum disagrees with turn usage: skipped honestly.
 recordSessionModelUsage(s,{
  provider:'claude',
  configuredModel:'claude-opus-5-5',
  usage:{input:600,output:100,cached:0,thinking:0},
  modelUsage:{
   'claude-opus-5-5':{input:8000,output:2000,cached:0,thinking:0},
   'claude-haiku-4-5':{input:2000,output:500,cached:0,thinking:0},
  },
 })
 assert.equal(s.usageByModel?.['claude-opus-5-5']?.total,1350)
 assert.equal(s.usageByModel?.['claude-haiku-4-5']?.total,350)
})

test('extractLinkedRunIds deduplicates assistant Run ID references',()=>{
 const runA='11111111-1111-4111-8111-111111111111'
 const runB='22222222-2222-4222-8222-222222222222'
 const runUser='33333333-3333-4333-8333-333333333333'
 const msgs:Message[]=[
  {id:'m1',role:'user',text:`Run ID: ${runUser}`,at:1},
  {id:'m2',role:'assistant',text:`Dispatched worker. Run ID: ${runA}`,at:2},
  {id:'m3',role:'assistant',text:`Follow-up Run ID: ${runA.toUpperCase()} and Run ID: ${runB}`,at:3},
 ]
 assert.deepEqual(extractLinkedRunIds(msgs),[runA,runB])
})

test('mixed model worked example preserves stats, deduplicates workers, and stays honest on missing attribution',()=>{
 const run1='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
 const run2='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
 const runUnrelated='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
 const runSameModelAsMgr='dddddddd-dddd-4ddd-8ddd-dddddddddddd'

 const summary=computeContextUsage({
  mode:'session',
  sessionId:'sess-1',
  // Total manager usage is 3,900 (3,000 in + 900 out), while usageByModel attributes 3,400 -> 500 unattributed.
  usage:{input:3000,output:900,cached:1500,thinking:600,total:3900},
  usageByModel:{
   'claude-opus-5-5':{model:'claude-opus-5-5',provider:'claude',input:1800,output:400,cached:900,thinking:350,total:2200,source:'reported'},
   'gpt-6.3-astra':{model:'gpt-6.3-astra',provider:'codex',input:900,output:300,cached:400,thinking:150,total:1200,source:'reported'},
  },
  runs:[
   // Matched by BOTH sessionId and linkedRunIds -> must only be counted once!
   makeRun({
    id:run1,
    sessionId:'sess-1',
    reportedModel:'gemini-helium-medium',
    usage:{input:4000,output:1000,cached:2000,thinking:700,total:5000},
   }),
   // Second Helium call matched via Run ID message -> groups with run1.
   makeRun({
    id:run2,
    reportedModel:'gemini-helium-medium',
    usage:{input:1500,output:500,cached:600,thinking:200,total:2000},
   }),
   // Worker using the same model as the PM -> groups with PM and flags both manager+worker.
   makeRun({
    id:runSameModelAsMgr,
    sessionId:'sess-1',
    provider:'claude',
    model:'opus',
    reportedModel:'claude-opus-5-5',
    usage:{input:600,output:200,cached:100,thinking:0,total:800},
   }),
   // Unrelated run from another session -> excluded.
   makeRun({
    id:runUnrelated,
    sessionId:'other-session',
    reportedModel:'gemini-4-neon-high',
    usage:{input:9999,output:1,cached:0,thinking:0,total:10000},
   }),
  ],
  linkedRunIds:[run1,run2],
  draftText:'hello world',
  pendingImageCount:0,
  isTeam:true,
 })

 // Existing stats preserved unchanged.
 assert.equal(summary.inputTokens,3000)
 assert.equal(summary.outputTokens,900)
 assert.equal(summary.cachedTokens,1500)
 assert.equal(summary.thinkingTokens,600)
 assert.equal(summary.reportedTotal,3900)
 assert.equal(summary.capacityTokens,null)
 assert.equal(summary.freeTokens,null)
 assert.equal(summary.hasWorkerUsage,true)

 assert.deepEqual(
  summary.modelRows.map(r=>({
   label:r.label,
   total:r.total,
   hasManager:Boolean(r.hasManager),
   hasWorker:Boolean(r.hasWorker),
   unattributed:Boolean(r.unattributed),
  })),
  [
   {label:'gemini-helium-medium',total:7000,hasManager:false,hasWorker:true,unattributed:false},
   {label:'claude-opus-5-5',total:3000,hasManager:true,hasWorker:true,unattributed:false},
   {label:'gpt-6.3-astra',total:1200,hasManager:true,hasWorker:false,unattributed:false},
   {label:'Unattributed',total:500,hasManager:true,hasWorker:false,unattributed:true},
  ],
 )
})

test('computeModelUsageRows returns empty rows when home mode or zero usage',()=>{
 const home=computeContextUsage({
  mode:'home',
  usage:{input:500,output:100,cached:0,thinking:0,total:600},
  draftText:'',
  pendingImageCount:0,
 })
 assert.deepEqual(home.modelRows,[])
 assert.equal(home.hasWorkerUsage,false)

 const emptySession=computeModelUsageRows({managerTotal:0})
 assert.deepEqual(emptySession.modelRows,[])
})
