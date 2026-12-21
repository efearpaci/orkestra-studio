import React from 'react'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {renderToStaticMarkup as render} from 'react-dom/server'
import {parseHelium} from './history'
import Timeline from './Timeline'
import Analytics from './Analytics'
import Board from './Board'
import Compare from './Compare'
import {Runs,Memory,Settings,Usage} from './Panels'
import {Launch} from './Dialogs'
import Chat,{
 ChatRailHistory,
 applyProjectDefaultsToHome,
 applyUnscopedDraftChoice,
 createInitialHomeState,
 filterSessions,
 findUnscopedDraftConflict,
 groupSessions,
 pickDefaultProject,
 pickSafeAccess,
 reconcileDraftAfterSend,
 resolveEffectiveHomeDraft,
 resolveEffectiveHomeProject,
 resolveHomeManager,
 splitPinned,
 switchHomeProjectState,
} from './Chat'
import {
 TeamLockedPopover,
 TeamMessageBlock,
 TeamPhaseStatus,
 TeamPopoverForm,
 TeamThreadHeader,
 getTeamRoles,
 normalizeTeamEffort,
 normalizeTeamPlan,
 readProjectDefaults,
 resolveTeamAvailability,
} from './TeamChat'
import type {Manager,Project,SessionInfo,Snapshot} from './types'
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
test('quota refresh button exposes accessible name and tooltip',()=>{
 const html=render(<Usage s={s} refresh={noop}/>)
 assert(html.includes('aria-label="Refresh usage"'))
 assert(html.includes('title="Refresh usage (15s cooldown)"'))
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
test('ChatRailHistory flat=true removes group headers and retains pin order and actions',()=>{
 const mkSession=(id:string,project:string,updated:number,pinned?:boolean):SessionInfo=>({id,title:`Flat-${id}`,project,provider:'codex',model:'gpt-6.3-astra',effort:'high',access:'read',status:'idle',created:updated-1000,updated,usage:{input:0,output:0,thinking:0,cached:0,total:0},preview:'hi',count:1,pinned})
 const projects=[{id:'p1',name:'Alpha',path:'/alpha'},{id:'p2',name:'Beta',path:'/beta'}]
 const sessions=[mkSession('u1','p1',100),mkSession('p1','p2',200,true),mkSession('u2','p2',300),mkSession('p2','p1',150,true)]
 const html=render(<ChatRailHistory sessions={sessions} projects={projects} selected="" send={async()=>({})} onSelect={noop} flat={true}/>)
 assert(html.includes('data-testid="chat-rail-flat"'))
 assert(!html.includes('role="group"'))
 assert(!html.includes('class="chat-group-head"'))
 assert(html.indexOf('Flat-p1')<html.indexOf('Flat-p2'))
 assert(html.indexOf('Flat-p2')<html.indexOf('Flat-u2'))
 assert(html.indexOf('Flat-u2')<html.indexOf('Flat-u1'))
 assert.equal(html.match(/aria-label="Pinned"/g)?.length,2)
 assert(html.includes('aria-label="Chat actions for Flat-u2"'))
})
test('team helpers enforce exact models, high/xhigh efforts, and strict availability',()=>{
 const codexOk:Manager={provider:'codex',label:'Codex',available:true,access:['read','edit','auto'],models:[{id:'gpt-6.3-astra',label:'Astra 6.3',efforts:['high','xhigh']}]}
 const claudeOk:Manager={provider:'claude',label:'Claude',available:true,access:['read','edit'],models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:['high','xhigh']}]}
 const claudeSonnetOnly:Manager={provider:'claude',label:'Claude',available:true,access:['read','edit'],models:[{id:'claude-sonnet-4',label:'Sonnet',efforts:['medium','high']}]}
 const claudeDown:Manager={provider:'claude',label:'Claude',available:false,note:'Signed out',access:['read','edit'],models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:['high','xhigh']}]}

 assert.deepEqual(getTeamRoles({ceo:'codex',ceoEffort:'high'}).ceo,{provider:'codex',providerLabel:'Codex',model:'gpt-6.3-astra',modelLabel:'Astra 6.3'})
 assert.deepEqual(getTeamRoles({ceo:'codex',ceoEffort:'high'}).pm,{provider:'claude',providerLabel:'Claude',model:'claude-opus-5-5',modelLabel:'Opus 5.5'})
 assert.deepEqual(getTeamRoles({ceo:'claude',ceoEffort:'xhigh'}).pm,{provider:'codex',providerLabel:'Codex',model:'gpt-6.3-astra',modelLabel:'Astra 6.3'})
 assert.equal(normalizeTeamEffort('low'),'high')
 assert.equal(normalizeTeamEffort('medium'),'high')
 assert.equal(normalizeTeamEffort('xhigh'),'xhigh')
 assert.equal(normalizeTeamPlan({ceo:'agy',ceoEffort:'xhigh'}),null)
 assert.deepEqual(normalizeTeamPlan({ceo:'claude',ceoEffort:'low'}),{ceo:'claude',ceoEffort:'high'})

 const ready=resolveTeamAvailability([codexOk,claudeOk],{ceo:'codex',ceoEffort:'high'},'high')
 assert.equal(ready.ready,true)
 assert.deepEqual(ready.issues,[])

 const sonnet=resolveTeamAvailability([codexOk,claudeSonnetOnly],{ceo:'codex',ceoEffort:'high'},'high')
 assert.equal(sonnet.ready,false)
 assert(sonnet.issues.some(i=>i.includes('claude-opus-5-5')))

 const missing=resolveTeamAvailability([codexOk,claudeDown],{ceo:'codex',ceoEffort:'high'},'high')
 assert.equal(missing.ready,false)
 assert.deepEqual(missing.missingProviders,['claude'])
 assert(missing.issues.some(i=>i.includes('Signed out')))

 const badProject={id:'p1',name:'Alpha',path:'/alpha',instructions:'SECRET HIDDEN TEXT',defaultAccess:'auto',defaultCeo:'claude'} as unknown as Project
 assert.deepEqual(readProjectDefaults(badProject),{defaultCeo:'claude'})
})
test('New chat prefills project defaults safely, isolates per-project drafts, and exposes team controls',()=>{
 const codexOk:Manager={provider:'codex',label:'Codex',available:true,access:['read','edit','auto'],models:[{id:'gpt-6.3-astra',label:'Astra 6.3',efforts:['medium','high','xhigh']}]}
 const claudeOk:Manager={provider:'claude',label:'Claude',available:true,access:['read','edit'],models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:['high','xhigh']}]}
 const claudeDown:Manager={provider:'claude',label:'Claude',available:false,note:'Login needed',access:['read','edit'],models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:['high','xhigh']}]}
 const pTeam={id:'pt',name:'TeamProj',path:'/team',instructions:'NEVER_EXPOSE_INSTRUCTIONS',defaultCeo:'claude',defaultAccess:'read'} as unknown as Project
 const pSingle={id:'ps',name:'SingleProj',path:'/single'} as Project

 // Single mode default includes compact discoverable Team toggle.
 const singleHtml=render(<Chat s={{...s,projects:[pSingle],managers:[codexOk,claudeOk],sessions:[]}} project="" send={async()=>({})} homeState={createInitialHomeState()} setHomeState={noop}/>)
 assert(singleHtml.includes('data-testid="team-mode-toggle"'))
 assert(!singleHtml.includes('data-testid="team-setup-strip"'))

 // Sole default project with defaultCeo & defaultAccess prefills team mode with read-only access, never exposing instructions.
 const prefilledHtml=render(<Chat s={{...s,projects:[pTeam],managers:[codexOk,claudeOk],sessions:[]}} project="" send={async()=>({})} homeState={createInitialHomeState()} setHomeState={noop}/>)
 assert(prefilledHtml.includes('data-testid="team-setup-strip"'))
 assert(prefilledHtml.includes('data-testid="team-quota-notice"'))
 assert(prefilledHtml.includes('data-testid="team-swap-btn"'))
 assert(prefilledHtml.includes('data-testid="team-back-single-btn"'))
 assert(prefilledHtml.includes('Opus 5.5'))
 assert(prefilledHtml.includes('Astra 6.3'))
 assert(prefilledHtml.includes('aria-label="PM access: Read only"'))
 assert(!prefilledHtml.includes('NEVER_EXPOSE_INSTRUCTIONS'))

 // Missing team provider disables send, explains issue, and offers explicit switch to single.
 const missingHtml=render(<Chat s={{...s,projects:[pTeam],managers:[codexOk,claudeDown],sessions:[]}} project="pt" send={async()=>({})} homeState={{...createInitialHomeState('pt'),text:'Run team'}} setHomeState={noop}/>)
 assert(missingHtml.includes('data-testid="team-missing-alert"'))
 assert(missingHtml.includes('Login needed'))
 assert(missingHtml.includes('Switch to Single manager'))
 assert(/<button[^>]*disabled=""[^>]*aria-label="Send message"/.test(missingHtml))

 // Snapshot refresh preserves user choices once defaultsForProject is stamped.
 const customized={...createInitialHomeState('pt'),mode:'single' as const,team:null,provider:'codex' as const,model:'gpt-6.3-astra',effort:'medium',access:'edit' as const,userTouchedModel:true,userTouchedAccess:true,defaultsForProject:'pt',text:'My draft'}
 const afterRefresh=resolveEffectiveHomeDraft(customized,'pt',pTeam,[codexOk,claudeOk])
 assert.equal(afterRefresh.mode,'single')
 assert.equal(afterRefresh.access,'edit')

 // Switching projects isolates drafts, never carries text or auto permissions, and restores prior draft.
 const withAuto={...customized,access:'auto' as const,mode:'team' as const,team:{ceo:'claude' as const,ceoEffort:'xhigh' as const},effort:'xhigh',text:'Team draft'}
 const toSingle=switchHomeProjectState(withAuto,'pt','ps',pSingle,[codexOk,claudeOk])
 assert.equal(toSingle.text,'')
 assert.equal(toSingle.mode,'single')
 assert.equal(toSingle.access,'edit')
 assert.equal(toSingle.draftsByProject?.pt?.text,'Team draft')
 assert.equal(toSingle.draftsByProject?.pt?.access,'')
 const withSingleDraft={...toSingle,text:'Single draft'}
 const backToTeam=switchHomeProjectState(withSingleDraft,'ps','pt',pTeam,[codexOk,claudeOk])
 assert.equal(backToTeam.text,'Team draft')
 assert.equal(backToTeam.mode,'team')
 assert.equal(backToTeam.access,'')
 assert.equal(backToTeam.draftsByProject?.ps?.text,'Single draft')
})
test('team thread components show fixed roles, quiet phase, attribution, and high/xhigh only',()=>{
 const codexOk:Manager={provider:'codex',label:'Codex',available:true,access:['read','edit','auto'],models:[{id:'gpt-6.3-astra',label:'Astra 6.3',efforts:['high','xhigh']}]}
 const claudeOk:Manager={provider:'claude',label:'Claude',available:true,access:['read','edit'],models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:['high','xhigh']}]}
 const plan={ceo:'codex' as const,ceoEffort:'high' as const}
 const avail=resolveTeamAvailability([codexOk,claudeOk],plan,'xhigh')

 const formHtml=render(<TeamPopoverForm plan={plan} pmEffort="xhigh" access="edit" ceoEffortId="ceo-ef" pmEffortId="pm-ef" availability={avail} onSwap={noop} onChangeCeoEffort={noop} onChangePmEffort={noop}/>)
 assert(formHtml.includes('value="high"'))
 assert(formHtml.includes('value="xhigh"'))
 assert(!formHtml.includes('value="low"'))
 assert(!formHtml.includes('value="medium"'))
 assert(formHtml.includes('receive each request and use quota'))

 const lockedHtml=render(<TeamLockedPopover plan={plan} pmEffort="xhigh" access="read"/>)
 assert(lockedHtml.includes('data-testid="chat-team-locked-model"'))
 assert(!lockedHtml.includes('<select'))
 assert(lockedHtml.includes('cannot be changed mid-session'))

 const headHtml=render(<TeamThreadHeader plan={plan} pmEffort="xhigh" access="edit" status="running" phase="ceo"/>)
 assert(headHtml.includes('data-testid="chat-team-header"'))
 assert(headHtml.includes('CEO deciding'))
 assert(headHtml.includes('Read-only'))
 assert(headHtml.includes('Edit + workers'))

 const phaseHtml=render(<TeamPhaseStatus plan={plan} phase="pm"/>)
 assert(phaseHtml.includes('data-testid="chat-team-phase"'))
 assert(phaseHtml.includes('Claude (Opus 5.5) is managing'))

 const ceoMsgHtml=render(<TeamMessageBlock agent="ceo" plan={plan} access="edit" at={1700000000000}><p>Decision</p></TeamMessageBlock>)
 const pmMsgHtml=render(<TeamMessageBlock agent="pm" plan={plan} access="edit" at={1700000001000}><p>Answer</p></TeamMessageBlock>)
 assert(ceoMsgHtml.includes('data-testid="chat-msg-ceo"'))
 assert(ceoMsgHtml.includes('CEO decision'))
 assert(ceoMsgHtml.includes('Read-only'))
 assert(pmMsgHtml.includes('data-testid="chat-msg-pm"'))
 assert(pmMsgHtml.includes('PM answer'))
 assert(pmMsgHtml.includes('Edit + workers'))
})
test('unified draft helpers carry first-project plain text, prevent silent loss, preserve read-only roundtrips, and apply edited defaults',()=>{
 const codexOk:Manager={provider:'codex',label:'Codex',available:true,access:['read','edit','auto'],models:[{id:'gpt-6.3-astra',label:'Astra 6.3',efforts:['medium','high','xhigh']}]}
 const claudeOk:Manager={provider:'claude',label:'Claude',available:true,access:['read','edit'],models:[{id:'claude-opus-5-5',label:'Opus 5.5',efforts:['high','xhigh']}]}
 const pAlpha:Project={id:'pa',name:'Alpha',path:'/alpha',defaultAccess:'edit'}
 const pTeam:Project={id:'pt',name:'TeamProj',path:'/team',defaultCeo:'claude',defaultAccess:'read',instructions:'HIDDEN_INSTR'}

 // Unscoped plain text typed with no project selected carries into first project and applies its defaults
 // even if mount stamped mode='single' with userTouchedModel unset.
 const unscoped={...createInitialHomeState(),text:'First task',mode:'single' as const,team:null,defaultsForProject:''}
 const previewResolved=resolveEffectiveHomeDraft(unscoped,'pt',pTeam,[codexOk,claudeOk])
 assert.equal(previewResolved.mode,'team')
 assert.equal(previewResolved.team.ceo,'claude')
 assert.equal(previewResolved.access,'read')
 const carriedToFirst=switchHomeProjectState(unscoped,'','pt',pTeam,[codexOk,claudeOk],pTeam)
 assert.equal(carriedToFirst.text,'First task')
 assert.equal(carriedToFirst.project,'pt')
 assert.equal(carriedToFirst.mode,'team')
 assert.equal(carriedToFirst.access,'read')
 assert.equal(carriedToFirst.defaultsForProject,'pt')
 assert.equal(carriedToFirst.extraProject?.instructions,undefined)

 // Empty managers must not prematurely lock access to 'read'.
 const pendingMgrs=switchHomeProjectState(createInitialHomeState(),'','pa',pAlpha,[])
 assert.equal(pendingMgrs.access,'')

 // Explicit read-only choice survives roundtrips between projects and never leaks to the other project.
 const alphaRead={...createInitialHomeState('pa'),text:'Alpha read draft',mode:'single' as const,provider:'codex' as const,model:'gpt-6.3-astra',effort:'high',access:'read' as const,userTouchedAccess:true,userTouchedModel:true,defaultsForProject:'pa'}
 const toTeam=switchHomeProjectState(alphaRead,'pa','pt',pTeam,[codexOk,claudeOk])
 assert.equal(toTeam.text,'')
 assert.equal(toTeam.mode,'team')
 assert.equal(toTeam.access,'read')
 assert.equal(toTeam.draftsByProject?.pa?.text,'Alpha read draft')
 assert.equal(toTeam.draftsByProject?.pa?.access,'read')
 assert.equal(toTeam.draftsByProject?.pa?.userTouchedAccess,true)
 const backToAlpha=switchHomeProjectState(toTeam,'pt','pa',pAlpha,[codexOk,claudeOk])
 assert.equal(backToAlpha.text,'Alpha read draft')
 assert.equal(backToAlpha.access,'read')
 assert.equal(backToAlpha.userTouchedAccess,true)

 // Project-specific draft never silently overwrites or sends to another project; unscoped conflict preserves both.
 const withUnscopedAndSaved={...createInitialHomeState(),text:'Unscoped note',defaultsForProject:'',draftsByProject:{pa:{text:'Alpha saved',provider:'codex' as const,model:'gpt-6.3-astra',effort:'high',access:'read' as const,mode:'single' as const,userTouchedAccess:true}}}
 const conflict=findUnscopedDraftConflict(withUnscopedAndSaved,'','pa')
 assert.deepEqual(conflict,{fromText:'Unscoped note',existingText:'Alpha saved'})
 const choseSaved=applyUnscopedDraftChoice(withUnscopedAndSaved,'pa',pAlpha,[codexOk,claudeOk],'saved')
 assert.equal(choseSaved.text,'Alpha saved')
 assert.equal(choseSaved.access,'read')
 assert.equal(choseSaved.draftsByProject?.['']?.text,'Unscoped note')
 const backToUnscoped=switchHomeProjectState(choseSaved,'pa','',undefined,[codexOk,claudeOk])
 assert.equal(backToUnscoped.text,'Unscoped note')
 const choseCurrent=applyUnscopedDraftChoice(withUnscopedAndSaved,'pa',pAlpha,[codexOk,claudeOk],'current')
 assert.equal(choseCurrent.text,'Unscoped note')
 assert.equal(choseCurrent.project,'pa')
 assert.equal(choseCurrent.draftsByProject?.[''],undefined)

 // Editing current project's settings applies new defaults immediately while preserving other project drafts.
 const updatedAlpha:Project={...pAlpha,defaultCeo:'codex',defaultAccess:'read',instructions:'NEW_HIDDEN'}
 const onEmptyTeam={...toTeam,text:'',draftsByProject:{pa:{text:'Keep alpha',provider:'codex' as const,model:'gpt-6.3-astra',effort:'high',access:'read' as const,mode:'single' as const,userTouchedAccess:true}}}
 const afterTeamEdit=applyProjectDefaultsToHome(onEmptyTeam,{...pTeam,defaultCeo:undefined,defaultAccess:'edit'},[codexOk,claudeOk])
 assert.equal(afterTeamEdit.mode,'single')
 assert.equal(afterTeamEdit.team,null)
 assert.equal(afterTeamEdit.access,'edit')
 assert.equal(afterTeamEdit.defaultsForProject,'pt')
 assert.equal(afterTeamEdit.draftsByProject?.pa?.text,'Keep alpha')
 assert.equal(afterTeamEdit.draftsByProject?.pa?.access,'read')
 const afterAlphaEdit=applyProjectDefaultsToHome({...alphaRead,text:''},updatedAlpha,[codexOk,claudeOk])
 assert.equal(afterAlphaEdit.mode,'team')
 assert.equal(afterAlphaEdit.team?.ceo,'codex')
 assert.equal(afterAlphaEdit.access,'read')

 // resolveEffectiveHomeProject respects explicit project, extraProject, and projectTouched.
 assert.equal(resolveEffectiveHomeProject(createInitialHomeState('pa'),'',[pAlpha,pTeam]),'pa')
 assert.equal(resolveEffectiveHomeProject({...createInitialHomeState(),projectTouched:true},'pa',[pAlpha,pTeam]),'')
 assert.equal(resolveEffectiveHomeProject({...createInitialHomeState('px'),extraProject:{id:'px',name:'Extra',path:'/extra'}},'',[pAlpha,pTeam]),'px')
})
