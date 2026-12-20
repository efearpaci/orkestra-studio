import React from 'react'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {renderToStaticMarkup as render} from 'react-dom/server'
import {parseHelium} from './history'
import Timeline from './Timeline'
import Analytics from './Analytics'
import Board from './Board'
import Compare from './Compare'
import {Runs,Memory,Settings} from './Panels'
import {Launch} from './Dialogs'
import Chat,{
 ChatRailHistory,
 createInitialHomeState,
 filterSessions,
 groupSessions,
 pickDefaultProject,
 pickSafeAccess,
 reconcileDraftAfterSend,
 resolveHomeManager,
 splitPinned,
} from './Chat'
import type {Manager,SessionInfo,Snapshot} from './types'
import {groups} from './view'
const noop=()=>{}
const run=parseHelium([JSON.stringify({event:'init',init:{model:'gemini-helium-low'}}),JSON.stringify({event:'result',result:{duration_seconds:12,status:'SUCCESS',response:'ok',usage:{input_tokens:100,output_tokens:30,thinking_tokens:20,cache_read_tokens:40}}})].join('\n'),'20261219-030000-legacy-123.jsonl',false)
const runs=[{...run,name:'Verification',id:'2',start:run.start+5000},run]
const s:Snapshot={sessions:[],managers:[],runs,projects:[{id:'p',name:'Project',path:'/test'}],lessons:[],tasks:[],config:{effort:'medium',budget:0,limit:2},now:Date.now(),helium:true,claude:false}
test('legacy effort is retained, no double count, launch never offers low',()=>{
 assert.equal(run.effort,'low');assert.equal(run.usage.total,130)
 const form=render(<Launch draft={{}} s={s} close={noop} submit={async()=>{}}/>)
 assert(!form.includes('value="low"'));assert(form.includes('value="medium"'))
})
test('concurrent work groups and dashboard panels render with real shape data',()=>{
 assert.equal(groups(runs).length,1)
 assert.match(render(<Timeline runs={runs} inspect={noop} manager={noop} launch={noop}/>),/Verification/)
 assert.match(render(<Runs runs={runs} projects={s.projects} inspect={noop}/>),/Completed/)
 for(const element of [<Board tasks={[]} projects={s.projects} runs={runs} project="" save={async()=>{}} remove={async()=>{}} launch={noop} inspect={noop}/>,<Compare runs={runs}/>,<Analytics runs={runs} inspect={noop}/>,<Memory s={s}/>,<Settings s={s} save={async()=>{}}/>]){
  assert(render(element).length>100)
 }
})
test('manager sessions group by project, order desc, and label unknown projects',()=>{
 const mkSession=(id:string,project:string,updated:number):SessionInfo=>({id,title:`S-${id}`,project,provider:'codex',model:'gpt-5',effort:'medium',access:'edit',status:'idle',created:updated-1000,updated,usage:{input:0,output:0,thinking:0,cached:0,total:0},preview:'hi',count:1})
 const projects=[{id:'p1',name:'Alpha',path:'/alpha'},{id:'p2',name:'Beta',path:'/beta'}]
 const sessions=[mkSession('a1','p1',100),mkSession('b1','p2',300),mkSession('a2','p1',200),mkSession('u1','missing',250),mkSession('b2','p2',50)]
 const grouped=groupSessions(sessions,projects)
 assert.deepEqual(grouped.map(g=>[g.project,g.label,g.sessions.map(x=>x.id)]),[
  ['p2','Beta',['b1','b2']],
  ['missing','Unknown project',['u1']],
  ['p1','Alpha',['a2','a1']],
 ])
 assert.deepEqual(groupSessions([],projects),[])
 const html=render(<ChatRailHistory sessions={sessions} projects={projects} selected="" send={async()=>({})} onSelect={noop}/>)
 assert(html.includes('role="group" aria-label="Beta"'))
 assert(html.includes('role="group" aria-label="Unknown project"'))
 assert(html.includes('aria-expanded="true"'))
 assert(!html.includes('role="listitem"'))
 assert(!html.includes('role="list"'))
 assert(html.indexOf('aria-label="Beta"')<html.indexOf('aria-label="Unknown project"'))
 assert(html.indexOf('aria-label="Unknown project"')<html.indexOf('aria-label="Alpha"'))
 const scopedSessions=sessions.filter(x=>x.project==='p1')
 const scoped=render(<ChatRailHistory sessions={scopedSessions} projects={projects} selected="" send={async()=>({})} onSelect={noop}/>)
 assert(scoped.includes('role="group" aria-label="Alpha"'))
 assert(!scoped.includes('role="group" aria-label="Beta"'))
 assert(!html.includes('role="group" aria-label="Pinned"'))
 const chatHtml=render(<Chat s={{...s,projects,sessions}} project="" send={async()=>({})}/>)
 assert(!chatHtml.includes('class="chat-sidebar"'))
 assert(!chatHtml.includes('class="chat-shell"'))
 assert(!chatHtml.includes('placeholder="Search chats"'))
})
test('filterSessions matches title, preview, project name, and model label case-insensitively',()=>{
 const mkSession=(id:string,patch:Partial<SessionInfo>):SessionInfo=>({id,title:`S-${id}`,project:'p1',provider:'codex',model:'gpt-5',effort:'medium',access:'edit',status:'idle',created:0,updated:100,usage:{input:0,output:0,thinking:0,cached:0,total:0},preview:'hi',count:1,...patch})
 const projects=[{id:'p1',name:'Alpha',path:'/alpha'},{id:'p2',name:'Beta',path:'/beta'}]
 const managers:Manager[]=[
  {provider:'codex',label:'Codex',available:true,access:['read','edit'],models:[{id:'gpt-5',label:'Astra Prime',efforts:['medium']}]},
  {provider:'claude',label:'Claude',available:true,access:['read','edit'],models:[{id:'sonnet-4',label:'Claude Sonnet',efforts:['medium']}]},
 ]
 const sessions=[
  mkSession('t',{title:'Refactor Auth'}),
  mkSession('pv',{preview:'Fix flaky snapshot'}),
  mkSession('pr',{project:'p2'}),
  mkSession('m',{provider:'claude',model:'sonnet-4'}),
 ]
 assert.deepEqual(filterSessions(sessions,projects,managers,'').map(x=>x.id),['t','pv','pr','m'])
 assert.deepEqual(filterSessions(sessions,projects,managers,'   ').map(x=>x.id),['t','pv','pr','m'])
 assert.deepEqual(filterSessions(sessions,projects,managers,'refactor').map(x=>x.id),['t'])
 assert.deepEqual(filterSessions(sessions,projects,managers,'FLAKY').map(x=>x.id),['pv'])
 assert.deepEqual(filterSessions(sessions,projects,managers,'beta').map(x=>x.id),['pr'])
 assert.deepEqual(filterSessions(sessions,projects,managers,'sonnet').map(x=>x.id),['m'])
 assert.deepEqual(filterSessions(sessions,projects,managers,'no-hit'),[])
 const filteredRail=render(<ChatRailHistory sessions={filterSessions(sessions,projects,managers,'beta')} projects={projects} selected="" send={async()=>({})} onSelect={noop} forceExpanded={true}/>)
 assert(filteredRail.includes('role="group" aria-label="Beta"'))
 assert(!filteredRail.includes('role="group" aria-label="Alpha"'))
 assert(filteredRail.includes('title="Expanded while searching"'))
})
test('splitPinned separates pinned desc and avoids duplication in project groups',()=>{
 const mkSession=(id:string,project:string,updated:number,pinned?:boolean):SessionInfo=>({id,title:`S-${id}`,project,provider:'codex',model:'gpt-5',effort:'medium',access:'edit',status:'idle',created:updated-1000,updated,usage:{input:0,output:0,thinking:0,cached:0,total:0},preview:'hi',count:1,pinned})
 const projects=[{id:'p1',name:'Alpha',path:'/alpha'},{id:'p2',name:'Beta',path:'/beta'}]
 const sessions=[
  mkSession('a1','p1',100,true),
  mkSession('b1','p2',300,false),
  mkSession('a2','p1',400,true),
  mkSession('b2','p2',200),
 ]
 const {pinned,rest}=splitPinned(sessions)
 assert.deepEqual(pinned.map(x=>x.id),['a2','a1'])
 assert.deepEqual(rest.map(x=>x.id),['b1','b2'])
 const grouped=groupSessions(rest,projects)
 assert.deepEqual(grouped.map(g=>[g.project,g.sessions.map(x=>x.id)]),[['p2',['b1','b2']]])
 const html=render(<ChatRailHistory sessions={sessions} projects={projects} selected="" send={async()=>({})} onSelect={noop}/>)
 assert(html.includes('role="group" aria-label="Pinned"'))
 assert(html.indexOf('aria-label="Pinned"')<html.indexOf('aria-label="Beta"'))
 assert.equal(html.match(/>S-a2</g)?.length,1)
 assert.equal(html.match(/>S-a1</g)?.length,1)
 assert(!html.includes('role="group" aria-label="Alpha"'))
 assert(html.includes('aria-label="Chat actions for S-b1"'))
 assert(html.includes('aria-haspopup="menu"'))
 assert(html.includes('aria-expanded="false"'))
})
test('safe project selection, access defaults, explicit provider pinning, and draft protection',()=>{
 const p1={id:'p1',name:'Alpha',path:'/alpha'}
 const p2={id:'p2',name:'Beta',path:'/beta'}
 assert.equal(pickDefaultProject('p2',[p1,p2]),'p2')
 assert.equal(pickDefaultProject('missing',[p1,p2]),'')
 assert.equal(pickDefaultProject('',[p1,p2]),'')
 assert.equal(pickDefaultProject('',[p1]),'p1')
 assert.equal(pickDefaultProject('missing',[p1]),'p1')
 assert.equal(pickDefaultProject('',[]),'')

 assert.equal(pickSafeAccess(['read','edit','auto']),'edit')
 assert.equal(pickSafeAccess(['read','edit','auto'],'auto'),'edit')
 assert.equal(pickSafeAccess(['read','edit'],'read'),'read')
 assert.equal(pickSafeAccess(['read','auto'],'auto'),'read')
 assert.equal(pickSafeAccess(['auto']),'read')
 assert.equal(pickSafeAccess([]),'read')

 const codexDown:Manager={provider:'codex',label:'Codex',available:false,note:'Signed out',access:['read','edit','auto'],models:[{id:'gpt-5',label:'GPT-5',efforts:['medium']}]}
 const claudeUp:Manager={provider:'claude',label:'Claude',available:true,access:['read','edit','auto'],models:[{id:'sonnet-4',label:'Sonnet',efforts:['medium']}]}
 const explicitDown=resolveHomeManager([codexDown,claudeUp],'codex')
 assert.equal(explicitDown.selectedManager?.provider,'codex')
 assert.equal(explicitDown.explicitUnavailable,true)
 assert.equal(explicitDown.hasAvailableManager,true)
 const explicitMissing=resolveHomeManager([claudeUp],'codex')
 assert.equal(explicitMissing.selectedManager,undefined)
 assert.equal(explicitMissing.explicitUnavailable,true)
 assert.equal(explicitMissing.hasAvailableManager,true)
 const implicitPick=resolveHomeManager([codexDown,claudeUp],'')
 assert.equal(implicitPick.selectedManager?.provider,'claude')
 assert.equal(implicitPick.explicitUnavailable,false)

 const home={...createInitialHomeState('p1'),text:'Ship fix',provider:'codex' as const,model:'gpt-5',effort:'medium',access:'auto' as const}
 const htmlDown=render(<Chat s={{...s,projects:[p1,p2],managers:[codexDown,claudeUp],sessions:[]}} project="p1" send={async()=>({})} homeState={home} setHomeState={noop}/>)
 assert(!htmlDown.includes('class="chat-sidebar"'))
 assert(!htmlDown.includes('class="chat-shell"'))
 assert(htmlDown.includes('role="alert"'))
 assert(htmlDown.includes('Codex is currently unavailable. Signed out'))
 assert(htmlDown.includes('Use Claude'))
 assert(htmlDown.includes('Codex (unavailable)'))
 assert(htmlDown.includes('Selected manager is unavailable'))
 assert(htmlDown.includes('aria-label="Send message"')&&/<button[^>]*disabled=""[^>]*aria-label="Send message"/.test(htmlDown))

 const htmlMissing=render(<Chat s={{...s,projects:[p1,p2],managers:[claudeUp],sessions:[]}} project="p1" send={async()=>({})} homeState={home} setHomeState={noop}/>)
 assert(htmlMissing.includes('Selected provider (codex) is currently unavailable.'))
 assert(htmlMissing.includes('Use Claude'))
 assert(htmlMissing.includes('aria-label="Access: Read only"'))
 assert(/<button[^>]*disabled=""[^>]*aria-label="Send message"/.test(htmlMissing))

 // Multiple projects first use prompts to open project menu; Browse direct only when no folders.
 const htmlMultiUnselected=render(<Chat s={{...s,projects:[p1,p2],managers:[claudeUp],sessions:[]}} project="" send={async()=>({})} homeState={createInitialHomeState()} setHomeState={noop}/>)
 assert(htmlMultiUnselected.includes('Pick a project to start.'))
 assert(htmlMultiUnselected.includes('>Choose project</button>'))
 assert(!htmlMultiUnselected.includes('Browse folder…'))

 const htmlNoFolders=render(<Chat s={{...s,projects:[],managers:[claudeUp],sessions:[]}} project="" send={async()=>({})} homeState={createInitialHomeState()} setHomeState={noop}/>)
 assert(htmlNoFolders.includes('Choose a project folder to start.'))
 assert(htmlNoFolders.includes('Browse folder…'))

 // Explicit draft project label and folder path stay consistent across scope changes and refresh.
 const draftScoped=render(<Chat s={{...s,projects:[p1,p2],managers:[claudeUp],sessions:[]}} project="p2" send={async()=>({})} homeState={{...createInitialHomeState('p1'),text:'Keep alpha'}} setHomeState={noop}/>)
 assert(draftScoped.includes('aria-label="Project folder: Alpha"'))
 assert(draftScoped.includes('title="/alpha"'))

 const extraDraft={...createInitialHomeState('px'),extraProject:{id:'px',name:'Old Extra',path:'/old'},text:'Keep extra'}
 const extraSynced=render(<Chat s={{...s,projects:[{id:'px',name:'Synced Extra',path:'/real/extra'}],managers:[claudeUp],sessions:[]}} project="" send={async()=>({})} homeState={extraDraft} setHomeState={noop}/>)
 assert(extraSynced.includes('aria-label="Project folder: Synced Extra"'))
 assert(extraSynced.includes('title="/real/extra"'))

 assert.equal(reconcileDraftAfterSend('hello','hello'),'')
 assert.equal(reconcileDraftAfterSend('hello world','hello'),'hello world')
 assert.equal(reconcileDraftAfterSend('new text','hello'),'new text')
 assert.equal(reconcileDraftAfterSend('','hello'),'')
})
