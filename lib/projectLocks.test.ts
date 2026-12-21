import test from 'node:test'
import assert from 'node:assert/strict'
import {createProjectLocks} from './projectLocks'

test('projectLocks enforces exclusive per-project acquire and releases cleanly',()=>{
 const locks=createProjectLocks()
 assert.equal(locks.isHeld('proj-a'),false)
 assert.equal(locks.isHeld('proj-b'),false)

 const releaseA=locks.acquire('proj-a')
 assert.ok(releaseA)
 assert.equal(locks.isHeld('proj-a'),true)
 assert.equal(locks.acquire('proj-a'),null)

 // Other projects remain independent
 assert.equal(locks.isHeld('proj-b'),false)
 const releaseB=locks.acquire('proj-b')
 assert.ok(releaseB)
 assert.equal(locks.isHeld('proj-b'),true)

 releaseA()
 assert.equal(locks.isHeld('proj-a'),false)
 assert.equal(locks.isHeld('proj-b'),true)

 // Re-acquiring succeeds after release; stale release is idempotent
 const releaseA2=locks.acquire('proj-a')
 assert.ok(releaseA2)
 assert.equal(locks.isHeld('proj-a'),true)
 releaseA()
 assert.equal(locks.isHeld('proj-a'),true)

 releaseA2()
 releaseB()
 assert.equal(locks.isHeld('proj-a'),false)
 assert.equal(locks.isHeld('proj-b'),false)
})

test('separate createProjectLocks instances do not share state',()=>{
 const first=createProjectLocks()
 const second=createProjectLocks()
 const release=first.acquire('proj-1')
 assert.ok(release)
 assert.equal(first.isHeld('proj-1'),true)
 assert.equal(second.isHeld('proj-1'),false)
 const releaseSecond=second.acquire('proj-1')
 assert.ok(releaseSecond)
 release()
 releaseSecond()
})
