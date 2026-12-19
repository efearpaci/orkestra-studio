import test from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {allowed,overlaps,windows} from './platform'
test('Native project paths and private directories',()=>{
 const home=resolve('User Name'),project=join(home,'My Documents','My Project')
 assert.ok(allowed(home,project))
 for(const p of ['.config','Library','APPDATA','..'])assert.equal(allowed(home,join(home,p,'stuff')),false)
 assert.equal(allowed(home+'2',project),false)
 assert.equal(overlaps(project,project+'2'),false)
 assert.ok(overlaps(project,join(project,'src')))
 if(windows)assert.ok(overlaps(project.toUpperCase(),project))
})
