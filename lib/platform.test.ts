import test from 'node:test'
import assert from 'node:assert/strict'
import {dirname,join,resolve} from 'node:path'
import {allowed,overlaps,windows} from './platform'
test('Native project paths and private directories',()=>{
 const home=resolve('User Name'),direct=join(home,'My Project'),project=join(home,'My Documents','My Project')
 assert.ok(allowed(home,direct))
 assert.ok(allowed(home,join(home,'my.project')))
 assert.ok(allowed(home,project))
 assert.equal(allowed(home,home),false)
 assert.equal(allowed(home,dirname(home)),false)
 assert.equal(allowed(home,resolve('/')),false)
 for(const p of ['.config','.ssh','Library','APPDATA','Application Data','Local Settings','ProgramData','Program Files','Program Files (x86)','Windows','System32','System','Applications','..']){
  assert.equal(allowed(home,join(home,p)),false)
  if(p==='.config'||p==='Library'||p==='APPDATA'||p==='..')assert.equal(allowed(home,join(home,p,'stuff')),false)
 }
 assert.equal(allowed(home,join(home,'Projects','.hidden','app')),false)
 assert.equal(allowed(home+'2',project),false)
 assert.equal(overlaps(project,project+'2'),false)
 assert.ok(overlaps(project,project))
 assert.ok(overlaps(project,join(project,'src')))
 assert.equal(overlaps(join(project,'src'),project),false)
 assert.ok(overlaps(project,join(project,'src'))||overlaps(join(project,'src'),project))
 assert.ok(overlaps(home,direct))
 if(windows)assert.ok(overlaps(project.toUpperCase(),project))
})
