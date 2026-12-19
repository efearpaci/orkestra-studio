import assert from 'node:assert/strict'
import test from 'node:test'
import {renderToStaticMarkup} from 'react-dom/server'
import type {Project,SessionInfo,Snapshot,Usage} from './types'
import LiveRoster,{
 EXTERNAL_SCOPE,
 EXT_GROUP_PREFIX,
 STALE_ACTIVITY_MS,
 STALE_SYNC_MS,
 activityInfo,
 buildLiveGroups,
 buildScopeOptions,
 computeConnectionState,
 isManagedActiveRun,
 isPausedConfig,
 lastEventText,
 matchesProjectScope,
 projectLabelForRun,
 type LiveRun,
} from './LiveRoster'

const NOW=1_700_000_000_000

const emptyUsage:Usage={input:10,output:5,thinking:0,cached:0,total:15}

const projects:Project[]=[
 {id:'proj-a',name:'Alpha App',path:'/work/alpha'},
 {id:'proj-b',name:'Beta API',path:'/work/beta'},
]

function makeRun(overrides:Partial<LiveRun>={}):LiveRun{
 return {
  id:'r-1',
  name:'Implement auth',
  project:'proj-a',
  model:'helium',
  effort:'high',
  mode:'edit',
  status:'running',
  start:NOW-60_000,
  end:null,
  usage:emptyUsage,
  events:['Started','Editing auth.ts'],
  report:'',
  files:[],
  diff:'',
  source:'studio',
  ...overrides,
 }
}

function makeSession(overrides:Partial<SessionInfo>={}):SessionInfo{
 return {
  id:'s-1',
  title:'Review architecture',
  project:'proj-a',
  provider:'codex',
  model:'gpt-5',
  effort:'high',
  access:'edit',
  status:'running',
  created:NOW-120_000,
  updated:NOW-15_000,
  usage:emptyUsage,
  preview:'Checking routing layers',
  count:3,
  ...overrides,
 }
}

function makeSnapshot(overrides:Partial<Snapshot>={}):Snapshot{
 return {
  sessions:[],
  managers:[
   {
    provider:'codex',
    label:'Codex',
    available:true,
    models:[{id:'gpt-5',label:'Codex GPT-5',efforts:['medium','high']}],
    access:['read','edit','auto'],
   },
  ],
  runs:[],
  projects,
  tasks:[],
  lessons:[],
  config:{effort:'high',limit:2,budget:0},
  claude:true,
  helium:true,
  now:NOW,
  ...overrides,
 }
}

const noop=async()=>{}
const noopSync=()=>{}

test('external projectLabel scoping and deduplication',()=>{
 const ext1=makeRun({id:'e1',source:'external',project:'external',projectLabel:'cli-alpha'})
 const ext2=makeRun({id:'e2',source:'external',project:'external',projectLabel:'cli-beta'})
 const ext3=makeRun({id:'e3',source:'external',project:'external',projectLabel:'cli-alpha'})
 const extAnon=makeRun({id:'e4',source:'external',project:'external'})
 const managed=makeRun({id:'m1',source:'studio',project:'proj-a'})

 const opts=buildScopeOptions(projects,[ext1,ext2,ext3,extAnon,managed])
 assert.deepEqual(opts.externalLabels,['cli-alpha','cli-beta','Imported CLI'])

 assert.equal(matchesProjectScope(ext1,''),true)
 assert.equal(matchesProjectScope(ext1,EXTERNAL_SCOPE),true)
 assert.equal(matchesProjectScope(managed,EXTERNAL_SCOPE),false)
 assert.equal(matchesProjectScope(ext1,EXT_GROUP_PREFIX+'cli-alpha'),true)
 assert.equal(matchesProjectScope(ext2,EXT_GROUP_PREFIX+'cli-alpha'),false)
 assert.equal(matchesProjectScope(extAnon,EXT_GROUP_PREFIX+'Imported CLI'),true)
 assert.equal(matchesProjectScope(managed,'proj-a'),true)
 assert.equal(matchesProjectScope(managed,'proj-b'),false)

 assert.equal(projectLabelForRun(managed,projects),'Alpha App')
 assert.equal(projectLabelForRun(ext1,projects),'cli-alpha')
 assert.equal(projectLabelForRun(extAnon,projects),'Imported CLI')
})

test('buildLiveGroups groups active workers and managers and excludes inactive items',()=>{
 const runs=[
  makeRun({id:'m-run',project:'proj-a',status:'running',start:NOW-20_000}),
  makeRun({id:'m-queue',project:'proj-a',status:'queued',start:NOW-10_000}),
  makeRun({id:'m-done',project:'proj-a',status:'success',end:NOW-5_000}),
  makeRun({id:'e-run',source:'external',project:'external',projectLabel:'night-api',status:'running'}),
 ]
 const sessions=[
  makeSession({id:'s-live',project:'proj-b',status:'running'}),
  makeSession({id:'s-idle',project:'proj-a',status:'idle'}),
 ]

 const allGroups=buildLiveGroups({projects,runs,sessions,scope:''})
 assert.equal(allGroups.length,3)
 assert.equal(allGroups[0].kind,'managed')
 assert.equal(allGroups[0].label,'Alpha App')
 assert.deepEqual(allGroups[0].workers.map(w=>w.id),['m-run','m-queue'])
 assert.equal(allGroups[1].label,'Beta API')
 assert.deepEqual(allGroups[1].managers.map(m=>m.id),['s-live'])
 assert.equal(allGroups[2].kind,'external')
 assert.equal(allGroups[2].label,'night-api')
 assert.deepEqual(allGroups[2].workers.map(w=>w.id),['e-run'])

 const extOnly=buildLiveGroups({projects,runs,sessions,scope:EXT_GROUP_PREFIX+'night-api'})
 assert.equal(extOnly.length,1)
 assert.equal(extOnly[0].kind,'external')
 assert.equal(extOnly[0].managers.length,0)
})

test('activityInfo detects stale activity and never invents fake timestamps',()=>{
 const fresh=activityInfo({status:'running',lastActivity:NOW-10_000},NOW)
 assert.equal(fresh.stale,false)
 assert.equal(fresh.label,'Seen 10s ago')

 const stale=activityInfo({status:'running',lastActivity:NOW-STALE_ACTIVITY_MS-5_000},NOW)
 assert.equal(stale.stale,true)
 assert.match(stale.label,/^Stale · /)

 const unknown=activityInfo({status:'running'},NOW)
 assert.equal(unknown.stale,false)
 assert.equal(unknown.timestamp,null)
 assert.equal(unknown.label,'Activity unknown')

 const queued=activityInfo({status:'queued',lastActivity:NOW-600_000},NOW)
 assert.equal(queued.stale,false)
 assert.equal(queued.label,'Queued')
})

test('computeConnectionState distinguishes live, stale, and disconnected',()=>{
 assert.equal(computeConnectionState({live:true,error:'',lastSync:NOW-4_000,now:NOW}).kind,'live')
 assert.equal(computeConnectionState({live:false,error:'',lastSync:NOW-4_000,now:NOW}).kind,'stale')
 assert.equal(computeConnectionState({live:true,error:'',lastSync:NOW-STALE_SYNC_MS-5_000,now:NOW}).kind,'stale')
 assert.equal(computeConnectionState({live:false,error:'lost',lastSync:NOW-STALE_SYNC_MS-5_000,now:NOW}).kind,'offline')
 assert.equal(computeConnectionState({live:true,error:'lost',lastSync:NOW-4_000,now:NOW}).kind,'stale')
})

test('lastEventText and managed-active guard',()=>{
 assert.equal(lastEventText(makeRun({events:['First','  ','Latest event  ']})),'Latest event')
 assert.equal(lastEventText(makeRun({status:'queued',events:[]})),'Waiting for dispatch slot')
 assert.equal(lastEventText(makeRun({status:'running',events:[]})),'No events observed yet')

 assert.equal(isManagedActiveRun(makeRun({source:'studio',status:'running'})),true)
 assert.equal(isManagedActiveRun(makeRun({source:'studio',status:'queued'})),true)
 assert.equal(isManagedActiveRun(makeRun({source:'studio',status:'success'})),false)
 assert.equal(isManagedActiveRun(makeRun({source:'external',status:'running'})),false)
 assert.equal(isPausedConfig({effort:'high',limit:2,budget:0,paused:true} as Snapshot['config']),true)
})

test('LiveRoster renders real controls, read-only external items, validation, and paused banner',()=>{
 const managedRun=makeRun({
  id:'run-managed',
  name:'Fix billing bug',
  project:'proj-a',
  source:'studio',
  status:'running',
  lastActivity:NOW-STALE_ACTIVITY_MS-30_000,
  events:['Running targeted check'],
  validation:{state:'passed',summary:'All checks passed',attempts:2},
 })
 const externalRun=makeRun({
  id:'run-ext',
  name:'External scan',
  project:'external',
  projectLabel:'cli-ops',
  source:'external',
  status:'running',
  events:['Reading manifest'],
 })
 const mgr=makeSession({id:'mgr-1',project:'proj-a',status:'running',title:'Coordinate fix'})
 const s=makeSnapshot({
  runs:[managedRun,externalRun],
  sessions:[mgr],
  config:{effort:'high',limit:2,budget:0,paused:true} as Snapshot['config'],
 })

 const html=renderToStaticMarkup(
  <LiveRoster
   s={s}
   runs={s.runs as LiveRun[]}
   scope=""
   live={false}
   error=""
   lastSync={NOW-5_000}
   now={NOW}
   inspect={noopSync}
   stopRun={noop}
   stopManager={noop}
   openManager={noopSync}
   startManager={noopSync}
   newRun={noopSync}
   connectFolder={noopSync}
   togglePause={noop}
  />,
 )

 assert.match(html,/Dispatch paused/)
 assert.match(html,/Resume dispatch/)
 assert.match(html,/Reconnecting/)
 assert.match(html,/Connect folder/)
 assert.match(html,/Open thread/)
 assert.match(html,/Inspect/)
 assert.match(html,/Read-only/)
 assert.match(html,/External · read-only/)
 assert.match(html,/cli-ops/)
 assert.match(html,/Running targeted check/)
 assert.match(html,/Passed ×2/)
 assert.match(html,/Stale ·/)
 // Two stop buttons: one for managed worker, one for active manager; none for external run
 const stopMatches=html.match(/>Stop</g)||[]
 assert.equal(stopMatches.length,2)
})

test('LiveRoster empty state exposes connect folder, start manager, and new run',()=>{
 const s=makeSnapshot({runs:[],sessions:[]})
 const html=renderToStaticMarkup(
  <LiveRoster
   s={s}
   runs={[]}
   scope=""
   live={true}
   error=""
   lastSync={NOW-1_000}
   now={NOW}
   inspect={noopSync}
   stopRun={noop}
   stopManager={noop}
   openManager={noopSync}
   startManager={noopSync}
   newRun={noopSync}
   connectFolder={noopSync}
   togglePause={noop}
  />,
 )

 assert.match(html,/No live work/)
 assert.match(html,/Connect folder/)
 assert.match(html,/Start manager/)
 assert.match(html,/New run/)
 assert.match(html,/Pause dispatch/)
 assert.doesNotMatch(html,/Dispatch paused/)
})
