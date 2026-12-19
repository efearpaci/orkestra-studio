import test from 'node:test'
import assert from 'node:assert/strict'
import {createFolderPicker,FolderPickerError,MAC_SCRIPT,WIN_SCRIPT,pickerCommand,DEFAULT_TIMEOUT_MS} from './folder-picker'

test('pickerCommand returns fixed platform scripts with no interpolation',()=>{
 const mac=pickerCommand('darwin')
 assert.deepEqual(mac,{file:'/usr/bin/osascript',args:['-e',MAC_SCRIPT]})

 const win=pickerCommand('win32',{NODE_ENV:'test',SystemRoot:'D:\\Win'})
 assert.deepEqual(win,{
  file:'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  args:['-NoProfile','-NonInteractive','-Sta','-Command',WIN_SCRIPT]
 })

 assert.equal(pickerCommand('linux'),null)
})

test('macOS picker normalizes path and handles cancel and errors',async()=>{
 let seenTimeout=0
 const ok=createFolderPicker({
  platform:'darwin',
  runner:async(spec,timeoutMs)=>{
   seenTimeout=timeoutMs
   assert.equal(spec.file,'/usr/bin/osascript')
   assert.deepEqual(spec.args,['-e',MAC_SCRIPT])
   return {stdout:'/Users/alice/my-project/\n',stderr:''}
  }
 })
 assert.deepEqual(await ok.pick(),{cancelled:false,path:'/Users/alice/my-project'})
 assert.equal(seenTimeout,DEFAULT_TIMEOUT_MS)

 const cancel=createFolderPicker({
  platform:'darwin',
  runner:async()=>{
   throw Object.assign(new Error('Command failed'),{code:1,stderr:'execution error: User canceled. (-128)'})
  }
 })
 assert.deepEqual(await cancel.pick(),{cancelled:true})

 const fail=createFolderPicker({
  platform:'darwin',
  runner:async()=>{
   throw Object.assign(new Error('Not authorized'),{code:1,stderr:'execution error: Not authorized (-1743)'})
  }
 })
 await assert.rejects(()=>fail.pick(),(e:unknown)=>e instanceof FolderPickerError&&e.code==='failed')
})

test('Windows picker normalizes path, preserves drive root, and handles cancel',async()=>{
 const ok=createFolderPicker({
  platform:'win32',
  env:{NODE_ENV:'test',SystemRoot:'C:\\Windows'},
  runner:async()=>({stdout:'C:\\Users\\Alice\\My App\\\r\n',stderr:''})
 })
 assert.deepEqual(await ok.pick(),{cancelled:false,path:'C:\\Users\\Alice\\My App'})

 const drive=createFolderPicker({
  platform:'win32',
  runner:async()=>({stdout:'C:\\\r\n',stderr:''})
 })
 assert.deepEqual(await drive.pick(),{cancelled:false,path:'C:\\'})

 const cancel=createFolderPicker({
  platform:'win32',
  runner:async()=>{throw Object.assign(new Error('Cancelled'),{code:2,stderr:''})}
 })
 assert.deepEqual(await cancel.pick(),{cancelled:true})
})

test('picker rejects concurrent calls, timeouts, disabled mode and unsupported platforms',async()=>{
 let release!:()=>void
 const started=new Promise<void>(r=>{release=r})
 let finish!:()=>void
 const wait=new Promise<void>(r=>{finish=r})
 const picker=createFolderPicker({
  platform:'darwin',
  timeoutMs:5000,
  runner:async()=>{
   release()
   await wait
   return {stdout:'/Users/alice/app\n',stderr:''}
  }
 })
 const first=picker.pick()
 await started
 assert.equal(picker.isInFlight(),true)
 await assert.rejects(()=>picker.pick(),(e:unknown)=>e instanceof FolderPickerError&&e.code==='busy')
 finish()
 assert.deepEqual(await first,{cancelled:false,path:'/Users/alice/app'})
 assert.equal(picker.isInFlight(),false)

 const timedOut=createFolderPicker({
  platform:'darwin',
  runner:async()=>{throw Object.assign(new Error('timeout'),{killed:true,signal:'SIGTERM'})}
 })
 await assert.rejects(()=>timedOut.pick(),(e:unknown)=>e instanceof FolderPickerError&&e.code==='timeout')

 let called=false
 const disabled=createFolderPicker({
  platform:'darwin',
  disabled:true,
  runner:async()=>{called=true;return {stdout:'/Users/alice/app\n',stderr:''}}
 })
 await assert.rejects(()=>disabled.pick(),(e:unknown)=>e instanceof FolderPickerError&&e.code==='disabled')
 assert.equal(called,false)

 const linux=createFolderPicker({platform:'linux',runner:async()=>{called=true;return {stdout:'',stderr:''}}})
 await assert.rejects(()=>linux.pick(),(e:unknown)=>e instanceof FolderPickerError&&e.code==='unsupported')
 assert.equal(called,false)
})

test('picker treats empty output or malformed newline output as cancelled',async()=>{
 const empty=createFolderPicker({platform:'darwin',runner:async()=>({stdout:'\n',stderr:''})})
 assert.deepEqual(await empty.pick(),{cancelled:true})

 const newline=createFolderPicker({platform:'darwin',runner:async()=>({stdout:'/a\n/b\n',stderr:''})})
 assert.deepEqual(await newline.pick(),{cancelled:true})
})
