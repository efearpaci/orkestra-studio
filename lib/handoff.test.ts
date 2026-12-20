import test from 'node:test'
import assert from 'node:assert/strict'
import {
 proposal,
 handoff,
 isDispatch,
 dispatchPrompt,
 MAX_HANDOFF_CHARS,
 MAX_PROPOSAL_BRIEF,
 MAX_PROPOSAL_NAME,
 type HandoffRun,
} from './handoff'
import type {Access,Message,Project,Session,Task} from './types'

const zeroUsage=()=>({input:0,output:0,thinking:0,cached:0,total:0})

function makeSession(
 messages:Array<{role:Message['role'];text:string;agent?:Message['agent']}>,
 opts:{status?:Session['status'];access?:Access;team?:Session['team'];phase?:Session['phase']}={},
):Session{
 return {
  id:'sess-1',
  title:'Test',
  project:'proj-1',
  provider:opts.team?.ceo==='codex'?'claude':'codex',
  model:opts.team?.ceo==='codex'?'claude-opus-5-5':'gpt-6.3-astra',
  effort:opts.team?'high':'medium',
  access:opts.access??'edit',
  status:opts.status??'idle',
  ...(opts.team?{team:opts.team}:{}),
  ...(opts.phase?{phase:opts.phase}:{}),
  created:1,
  updated:2,
  usage:zeroUsage(),
  messages:messages.map((m,i)=>({id:`m-${i}`,role:m.role,text:m.text,at:i+1,...(m.agent?{agent:m.agent}:{})})),
 }
}

const validObj=(overrides:Record<string,unknown>={})=>JSON.stringify({
 kind:'helium',
 name:'Add retry tests',
 brief:'Scope: lib/retry.test.ts. Constraints: offline only. Acceptance: npm test passes.',
 mode:'edit',
 effort:'high',
 ...overrides,
})

function makeProject(overrides:Partial<Project>={}):Project{
 return {id:'proj-1',name:'Orkestra Studio',path:'/Users/alice/private/Orkestra-Studio',...overrides}
}

function makeRun(overrides:Partial<HandoffRun>={}):HandoffRun{
 return {
  id:'run-1',
  name:'Implement handoff',
  project:'proj-1',
  model:'helium',
  effort:'high',
  mode:'edit',
  status:'success',
  start:100,
  end:200,
  usage:zeroUsage(),
  events:['SECRET_TRANSCRIPT_EVENT sk-1234567890abcdefghijklmnop'],
  report:'RAW_REPORT /Users/alice/secret/report.md',
  files:['/Users/alice/private/file.ts'],
  diff:'+++ RAW_DIFF_MARKER',
  source:'studio',
  brief:'RAW_PROMPT_MARKER',
  cwd:'/Users/alice/private/cwd',
  ...overrides,
 }
}

function makeTask(overrides:Partial<Task>={}):Task{
 return {
  id:'task-1',
  project:'proj-1',
  title:'Wire queue handoff',
  description:'RAW_TASK_DESCRIPTION_MARKER token=abc123456789',
  stage:'doing',
  runId:'run-1',
  ...overrides,
 }
}

test('proposal: accepts strict standalone JSON on idle edit/auto session with /dispatch prefix',()=>{
 for(const access of ['edit','auto'] as const){
  for(const mode of ['plan','edit'] as const){
   for(const effort of ['medium','high','xhigh'] as const){
    const raw=validObj({mode,effort})
    const s=makeSession([{role:'user',text:'/dispatch ship feature'},{role:'assistant',text:`\n  ${raw}  \n`}],{access})
    const p=proposal(s)
    assert.deepEqual(p,{
     name:'Add retry tests',
     brief:'Scope: lib/retry.test.ts. Constraints: offline only. Acceptance: npm test passes.',
     mode,
     effort,
    })
    assert.ok(p)
    assert.deepEqual(Object.keys(p).sort(),['brief','effort','mode','name'])
   }
  }
 }
})

test('proposal: accepts boundary sizes and multiline brief after earlier chat/tools',()=>{
 const name='n'.repeat(MAX_PROPOSAL_NAME)
 const brief='Line 1\n\t' + 'b'.repeat(MAX_PROPOSAL_BRIEF-8)
 const s=makeSession([
  {role:'user',text:'normal chat'},
  {role:'tool',text:'read_file: a.ts'},
  {role:'assistant',text:'ok'},
  {role:'user',text:'/dispatch build boundary case'},
  {role:'assistant',text:validObj({name,brief})},
 ])
 assert.deepEqual(proposal(s),{name,brief,mode:'edit',effort:'high'})
})

test('proposal: rejects wrong session status, access, prefix, or message sequence',()=>{
 const ok=validObj()
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'assistant',text:ok}],{status:'running'})),undefined)
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'assistant',text:ok}],{status:'failed'})),undefined)
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'assistant',text:ok}],{access:'read'})),undefined)

 // Strict /dispatch followed by space and non-empty request.
 for(const badUser of [
  '/dispatch',
  '/dispatchfoo',
  ' /dispatch foo',
  '/dispatch\nfoo',
  'please /dispatch foo',
  '/dispatch    ',
  'fix this bug',
 ]){
  assert.equal(proposal(makeSession([{role:'user',text:badUser},{role:'assistant',text:ok}])),undefined,badUser)
 }

 // Stale /dispatch followed by a newer normal turn.
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch old'},
  {role:'assistant',text:ok},
  {role:'user',text:'actually just explain'},
  {role:'assistant',text:ok},
 ])),undefined)

 // Tool/error/user after latest user message.
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'}])),undefined)
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'tool',text:'bash'},{role:'assistant',text:ok}])),undefined)
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'error',text:'boom'},{role:'assistant',text:ok}])),undefined)
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'assistant',text:ok},{role:'tool',text:'bash'}])),undefined)
 assert.equal(proposal(makeSession([{role:'user',text:'/dispatch x'},{role:'assistant',text:ok},{role:'error',text:'err'}])),undefined)
})

test('proposal: rejects non-standalone JSON and malicious payloads',()=>{
 const ok=validObj()
 const badReplies=[
  `Here is your proposal:\n${ok}`,
  `${ok}\nConfirm?`,
  '```json\n'+ok+'\n```',
  `[${ok}]`,
  '"hello"',
  '42',
  'null',
  'true',
  '{kind:"helium"}',
  JSON.stringify({kind:'opus',name:'n',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'shell',name:'n',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({name:'n',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'edit',effort:'low'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'edit',effort:'max'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'auto',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'read',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'edit',effort:'high',cmd:'rm -rf /'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'edit',effort:'high',cwd:'/etc'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b',mode:'edit',effort:'high',autoLaunch:true}),
  `{"__proto__":{"polluted":true},"kind":"helium","name":"n","brief":"b","mode":"edit","effort":"high"}`,
  JSON.stringify({constructor:{},kind:'helium',name:'n',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'   ',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'a'.repeat(MAX_PROPOSAL_NAME+1),brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'bad\nname',brief:'b',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'   ',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'b'.repeat(MAX_PROPOSAL_BRIEF+1),mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'has\0null',mode:'edit',effort:'high'}),
  JSON.stringify({kind:'helium',name:'n',brief:'x'.repeat(50000),mode:'edit',effort:'high'}),
 ]
 for(const text of badReplies){
  assert.equal(proposal(makeSession([{role:'user',text:'/dispatch run'},{role:'assistant',text}])),undefined,text.slice(0,80))
 }
})

test('handoff: deterministic, includes status, run ids, evidence, caveat, and fingerprint',()=>{
 const p=makeProject()
 const runs=[
  makeRun({id:'run-1',start:100,status:'failed',validation:{state:'failed',summary:'2 tests failed',attempts:2,hash:'ABCDEF1234567890abcdef'}}),
  makeRun({id:'run-2',start:200,status:'success',validation:{state:'passed',summary:'clean gate ok',attempts:1,hash:'1234567890abcdef'}}),
  makeRun({id:'run-other',project:'other',name:'OTHER_PROJECT_RUN'}),
 ]
 const tasks=[
  makeTask({id:'task-1',stage:'backlog',title:'Later task',runId:'run-1'}),
  makeTask({id:'task-2',stage:'doing',title:'Active task',runId:'run-2'}),
  makeTask({id:'task-other',project:'other',title:'OTHER_PROJECT_TASK'}),
 ]

 const out1=handoff(p,runs,tasks)
 const out2=handoff(p,[...runs].reverse(),[...tasks].reverse())
 assert.equal(out1,out2)
 assert.match(out1,/Project handoff: Orkestra Studio \(proj-1\)/)
 assert.match(out1,/Fingerprint: sha256:[a-f0-9]{16}/)
 assert.match(out1,/may be stale/i)
 assert.match(out1,/\[doing\] Active task \(run run-2\)/)
 assert.match(out1,/\[backlog\] Later task \(run run-1\)/)
 assert.match(out1,/run-2 \[success\] helium\/high\/edit/)
 assert.match(out1,/evidence: passed \(attempts=1, hash=1234567890ab\): clean gate ok/)
 assert.match(out1,/run-1 \[failed\] helium\/high\/edit/)
 assert.match(out1,/evidence: failed \(attempts=2, hash=abcdef123456\): 2 tests failed/)
 assert.doesNotMatch(out1,/OTHER_PROJECT_/)
 // Active task appears before backlog task.
 assert.ok(out1.indexOf('Active task')<out1.indexOf('Later task'))
 // Fingerprint changes when metadata changes, not when raw prompt/diff/path changes.
 const changedRaw=handoff(
  makeProject({path:'/Different/Path'}),
  runs.map(r=>({...r,brief:'OTHER_BRIEF',diff:'OTHER_DIFF',events:['OTHER_EVENT'],report:'OTHER_REPORT',cwd:'/other/cwd',files:['/other/file']})),
  tasks.map(t=>({...t,description:'OTHER_DESC'})),
 )
 assert.equal(changedRaw,out1)
 const changedMeta=handoff(p,[{...runs[0],status:'success'},runs[1]],tasks)
 assert.notEqual(changedMeta.match(/sha256:[a-f0-9]{16}/)?.[0],out1.match(/sha256:[a-f0-9]{16}/)?.[0])
})

test('handoff: excludes raw prompts, diffs, transcripts, secrets, and filesystem paths',()=>{
 const p=makeProject({name:'App /Users/alice/secret',path:'/Users/alice/private/root'})
 const runs=[
  makeRun({
   id:'run-sec',
   name:'Fix token=supersecret123 in C:\\Users\\alice\\app\\cfg.ts',
   brief:'SECRET_BRIEF_TEXT',
   diff:'SECRET_DIFF_TEXT',
   events:['SECRET_TRANSCRIPT_TEXT'],
   report:'SECRET_REPORT_TEXT',
   cwd:'/Users/alice/private/cwd',
   files:['/Users/alice/private/a.ts'],
   validation:{
    state:'failed',
    summary:'Bearer abcdefghijklmnop at /Users/alice/.env and ../secret/key.pem with sk-1234567890abcdefghij',
    attempts:-5,
    hash:'not-a-hex-secret-sk-1234567890abcdef',
   },
  }),
 ]
 const tasks=[
  makeTask({
   id:'task-sec',
   title:'Rotate ghp_1234567890abcdefghij in ~/keys/prod.pem',
   description:'SECRET_TASK_DESC',
   runId:'run-sec',
  }),
 ]
 const out=handoff(p,runs,tasks)
 for(const forbidden of [
  'SECRET_BRIEF_TEXT',
  'SECRET_DIFF_TEXT',
  'SECRET_TRANSCRIPT_TEXT',
  'SECRET_REPORT_TEXT',
  'SECRET_TASK_DESC',
  'supersecret123',
  'abcdefghijklmnop',
  'sk-1234567890',
  'ghp_1234567890',
  '/Users/alice',
  'C:\\Users\\alice',
  '../secret/key.pem',
  '~/keys/prod.pem',
  'not-a-hex-secret',
 ]){
  assert.equal(out.includes(forbidden),false,`leaked: ${forbidden}`)
 }
 assert.match(out,/attempts=0/)
 assert.match(out,/\[redacted\]/)
 assert.match(out,/\[path\]/)
})

test('handoff: bounds output size deterministically and handles empty state',()=>{
 const p=makeProject()
 const emptyOut=handoff(p,[],[])
 assert.match(emptyOut,/Tasks: none \(showing 0\/0\)/)
 assert.match(emptyOut,/Runs: none \(showing 0\/0\)/)
 assert.match(emptyOut,/may be stale/i)
 assert.match(emptyOut,/Fingerprint: sha256:[a-f0-9]{16}/)

 const manyTasks=Array.from({length:40},(_,i)=>makeTask({
  id:`t-${String(i).padStart(2,'0')}`,
  title:`Task ${i} `+ 'x'.repeat(120),
  stage:i%2===0?'doing':'backlog',
  runId:`r-${String(i).padStart(2,'0')}`,
 }))
 const manyRuns=Array.from({length:40},(_,i)=>makeRun({
  id:`r-${String(i).padStart(2,'0')}`,
  name:`Run ${i} `+ 'y'.repeat(120),
  start:i*10,
  validation:{state:'passed',summary:'s'.repeat(200),attempts:1,hash:'deadbeefcafe1234'},
 }))
 const bounded=handoff(p,manyRuns,manyTasks)
 assert.ok(bounded.length<=MAX_HANDOFF_CHARS,`length ${bounded.length} > ${MAX_HANDOFF_CHARS}`)
 assert.match(bounded,/may be stale/i)
 assert.match(bounded,/Fingerprint: sha256:[a-f0-9]{16}/)
 assert.match(bounded,/more tasks? omitted/)
 assert.match(bounded,/more runs? omitted/)
})

test('isDispatch and dispatchPrompt: strict prefix and tool-free JSON instructions',()=>{
 assert.equal(isDispatch('/dispatch build it'),true)
 assert.equal(isDispatch('/dispatch'),false)
 assert.equal(isDispatch('/dispatch   '),false)
 assert.equal(isDispatch('/dispatchbuild'),false)
 assert.equal(isDispatch(' /dispatch build it'),false)

 const initial=dispatchPrompt('/dispatch add tests',true,'/proj')
 assert.match(initial,/DO NOT execute tools/i)
 assert.match(initial,/standalone raw JSON object/i)
 assert.match(initial,/"kind":"helium"/)
 assert.match(initial,/add tests/)

 const follow=dispatchPrompt('/dispatch add tests',false,'/proj')
 assert.match(follow,/DO NOT execute tools/i)
 assert.match(follow,/standalone raw JSON object/i)
 assert.match(follow,/"kind":"helium"/)
 assert.match(follow,/add tests/)
})

test('proposal: team mode enforces PM-only proposals after CEO framing and blocks running phase',()=>{
 const ok=validObj()
 const team={ceo:'codex' as const,ceoEffort:'high' as const}

 // CEO-only proposal JSON must be rejected both with and without session.team
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:ok},
 ],{team})),undefined)
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:ok},
 ])),undefined)

 // Team session with PM JSON missing a CEO assistant message must be rejected
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'pm',text:ok},
 ],{team})),undefined)

 // Team session still running (phase set) must be rejected
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:'framing'},
  {role:'assistant',agent:'pm',text:ok},
 ],{team,phase:'pm'})),undefined)

 // Valid team session: CEO framing + PM standalone raw JSON on idle edit/auto session
 const parsed=proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:'Use edit mode and high effort.'},
  {role:'assistant',agent:'pm',text:ok},
 ],{team,access:'edit'}))
 assert.deepEqual(parsed,{
  name:'Add retry tests',
  brief:'Scope: lib/retry.test.ts. Constraints: offline only. Acceptance: npm test passes.',
  mode:'edit',
  effort:'high',
 })

 // CEO error or PM tool in team /dispatch blocks proposal
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:'framing'},
  {role:'error',agent:'ceo',text:'failed'},
  {role:'assistant',agent:'pm',text:ok},
 ],{team})),undefined)
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:'framing'},
  {role:'tool',agent:'pm',text:'read_file: a.ts'},
  {role:'assistant',agent:'pm',text:ok},
 ],{team})),undefined)
 assert.equal(proposal(makeSession([
  {role:'user',text:'/dispatch ship it'},
  {role:'assistant',agent:'ceo',text:'framing'},
  {role:'assistant',agent:'pm',text:ok},
 ],{team,access:'read'})),undefined)
})
