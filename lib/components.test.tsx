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
import type {Snapshot} from './types'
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
