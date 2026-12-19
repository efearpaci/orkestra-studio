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
import Chat,{filterSessions,groupSessions,splitPinned} from './Chat'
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
 const chatSnap:Snapshot={...s,projects,sessions}
 const html=render(<Chat s={chatSnap} project="" send={async()=>({})}/>)
 assert(html.includes('role="group" aria-label="Beta"'))
 assert(html.includes('role="group" aria-label="Unknown project"'))
 assert(html.includes('aria-expanded="true"'))
 assert(!html.includes('role="listitem"'))
 assert(!html.includes('role="list"'))
 assert(html.indexOf('aria-label="Beta"')<html.indexOf('aria-label="Unknown project"'))
 assert(html.indexOf('aria-label="Unknown project"')<html.indexOf('aria-label="Alpha"'))
 const scoped=render(<Chat s={chatSnap} project="p1" send={async()=>({})}/>)
 assert(scoped.includes('role="group" aria-label="Alpha"'))
 assert(!scoped.includes('role="group" aria-label="Beta"'))
 assert(!html.includes('role="group" aria-label="Pinned"'))
 assert(html.includes('placeholder="Search chats"'))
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
 const html=render(<Chat s={{...s,projects,sessions}} project="" send={async()=>({})}/>)
 assert(html.includes('role="group" aria-label="Pinned"'))
 assert(html.indexOf('aria-label="Pinned"')<html.indexOf('aria-label="Beta"'))
 assert.equal(html.match(/>S-a2</g)?.length,1)
 assert.equal(html.match(/>S-a1</g)?.length,1)
 assert(!html.includes('role="group" aria-label="Alpha"'))
 assert(html.includes('Chat actions for S-b1'))
})
