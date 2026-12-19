import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createFolderPicker,FolderPickerError,MAC_SCRIPT,WIN_SCRIPT,pickerCommand,DEFAULT_TIMEOUT_MS} from './folder-picker'
import {listDeviceFolders,listRoots,validateProjectDirectory} from './DeviceFolders'
import {allowed,canBrowsePath,overlaps} from './platform'
import {buildEnginePlan,createEngineStudio} from './engineStudio'
import type {Run} from './types'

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

async function createAllowedTempBase(prefix:string){
 const realOsHome=await realpath(homedir())
 const rawCandidates=[tmpdir(),process.env.RUNNER_TEMP,process.env.GITHUB_WORKSPACE,process.cwd()]
 const seen=new Set<string>()
 for(const dir of rawCandidates){
  if(!dir)continue
  let realDir:string
  try{
   realDir=await realpath(dir)
  }catch{
   continue
  }
  const key=process.platform==='win32'?realDir.toLowerCase():realDir
  if(seen.has(key))continue
  seen.add(key)
  const probe=join(realDir,`${prefix}probe`,'external-projects','alpha-app')
  if(
   overlaps(realOsHome,probe)||
   overlaps(probe,realOsHome)||
   !allowed(realOsHome,probe)||
   !canBrowsePath(realOsHome,dirname(probe))
  ){
   continue
  }
  let base:string
  try{
   base=await mkdtemp(join(process.platform==='darwin'?dir:realDir,prefix))
  }catch{
   continue
  }
  return {base,realBase:await realpath(base),realOsHome}
 }
 throw new Error(`No allowed external temp directory found outside home (${realOsHome})`)
}

test('device folder navigator browses real temp dirs outside home, filters entries, caps, and blocks traversal',async()=>{
 const {base,realBase,realOsHome}=await createAllowedTempBase('orkestra-fp-')
 const fakeHome=join(realBase,'fake-home')
 const otherUser=join(realBase,'other-user')
 const externalRoot=join(realBase,'external-projects')
 const externalApp=join(externalRoot,'alpha-app')
 const externalChild=join(externalApp,'nested')
 const volumesDir=join(realBase,'Volumes')
 const mountedVol=join(volumesDir,'WorkDrive')

 await Promise.all([
  mkdir(join(fakeHome,'MyProj'),{recursive:true}),
  mkdir(join(fakeHome,'.ssh'),{recursive:true}),
  mkdir(join(fakeHome,'Library'),{recursive:true}),
  mkdir(join(fakeHome,'AppData'),{recursive:true}),
  mkdir(otherUser,{recursive:true}),
  mkdir(externalChild,{recursive:true}),
  mkdir(join(externalRoot,'beta-app'),{recursive:true}),
  mkdir(join(externalRoot,'.hidden'),{recursive:true}),
  mkdir(join(externalRoot,'Library'),{recursive:true}),
  mkdir(mountedVol,{recursive:true}),
 ])
 await writeFile(join(externalRoot,'notes.txt'),'file should be hidden')

 let symlinksOk=false
 const linkOut=join(externalRoot,'symlink-out')
 const linkVol=join(volumesDir,'BootLink')
 try{
  await symlink(otherUser,linkOut,process.platform==='win32'?'dir':undefined)
  await symlink(realBase,linkVol,process.platform==='win32'?'dir':undefined)
  symlinksOk=true
 }catch{
  if(process.platform==='win32'){
   try{
    await symlink(otherUser,linkOut,'junction')
    await symlink(realBase,linkVol,'junction')
    symlinksOk=true
   }catch{}
  }
 }

 try{
  // Real temp directory is outside the OS user's home directory and allowed by policy
  assert.equal(overlaps(realOsHome,externalApp),false)
  assert.equal(overlaps(externalApp,realOsHome),false)
  assert.equal(allowed(realOsHome,externalApp),true)

  // Default opens fakeHome and excludes hidden/settings dirs; home itself is not selectable
  const homeView=await listDeviceFolders(undefined,{home:fakeHome,volumesDir,nativePickerAvailable:false})
  assert.equal(homeView.path,fakeHome)
  assert.equal(homeView.canSelect,false)
  assert.deepEqual(homeView.entries.map(e=>e.name),['MyProj'])
  assert.ok(homeView.roots.some(r=>r.kind==='home'&&r.path===fakeHome))
  if(process.platform==='win32'){
   assert.ok(homeView.roots.some(r=>r.kind==='drive'&&/^[a-zA-Z]:\\$/.test(r.path)),'Expected Windows drive root in roots')
  }else{
   assert.ok(homeView.roots.some(r=>r.path===mountedVol),`Expected mounted volume ${mountedVol} in roots`)
   assert.equal(homeView.roots.some(r=>r.path===linkVol),false)
  }

  // Parent of home exposes only the current user's home folder
  if(homeView.parent){
   const parentView=await listDeviceFolders(homeView.parent,{home:fakeHome,volumesDir})
   assert.deepEqual(parentView.entries.map(e=>e.name),['fake-home'])
  }

  // External folder lists directories only (no files, no hidden, no Library, no symlinks)
  const extView=await listDeviceFolders(externalRoot,{home:fakeHome,volumesDir})
  assert.equal(extView.path,externalRoot)
  assert.equal(extView.canSelect,true)
  assert.deepEqual(extView.entries.map(e=>e.name),['alpha-app','beta-app'])

  // Entry cap sets truncated flag
  const capRoot=join(realBase,'cap-dir')
  await mkdir(capRoot,{recursive:true})
  for(let i=1;i<=8;i++)await mkdir(join(capRoot,`folder-${i}`))
  const capped=await listDeviceFolders(capRoot,{home:fakeHome,volumesDir,maxEntries:5})
  assert.equal(capped.entries.length,5)
  assert.equal(capped.truncated,true)

  // Exact match reuse & non-exact overlap detection
  const existingProjects=[{id:'proj-ext-1',name:'Alpha App',path:externalApp}]
  const exactView=await listDeviceFolders(externalApp,{home:fakeHome,volumesDir,projects:existingProjects})
  assert.equal(exactView.canSelect,true)
  assert.deepEqual(exactView.existingProject,{id:'proj-ext-1',name:'Alpha App'})

  const childView=await listDeviceFolders(externalChild,{home:fakeHome,volumesDir,projects:existingProjects})
  assert.equal(childView.canSelect,false)
  assert.deepEqual(childView.overlapsProject,{id:'proj-ext-1',name:'Alpha App'})

  // Validation accepts real external folder outside OS homedir (including raw /var/folders form on darwin)
  const validated=await validateProjectDirectory(join(base,'external-projects','alpha-app'),{
   home:homedir(),
   projects:existingProjects,
   allowExisting:true,
  })
  assert.equal(validated.path,externalApp)
  assert.deepEqual(validated.existingProject,{id:'proj-ext-1',name:'Alpha App'})

  await assert.rejects(()=>validateProjectDirectory(externalChild,{home:homedir(),projects:existingProjects}))
  await assert.rejects(()=>validateProjectDirectory('\\\\server\\share\\proj',{home:fakeHome}))
  await assert.rejects(()=>validateProjectDirectory('//server/share/proj',{home:fakeHome}))
  await assert.rejects(()=>validateProjectDirectory(fakeHome,{home:fakeHome}))
  await assert.rejects(()=>validateProjectDirectory(dirname(fakeHome),{home:fakeHome}))
  await assert.rejects(()=>validateProjectDirectory(join(fakeHome,'.ssh'),{home:fakeHome}))
  await assert.rejects(()=>validateProjectDirectory(join(fakeHome,'AppData'),{home:fakeHome}))
  if(process.platform==='win32'){
   await assert.rejects(()=>validateProjectDirectory('C:\\',{home:fakeHome}))
   await assert.rejects(()=>validateProjectDirectory('C:\\Windows',{home:fakeHome}))
   await assert.rejects(()=>listDeviceFolders('C:\\Windows',{home:fakeHome}))
  }else{
   await assert.rejects(()=>validateProjectDirectory('/',{home:fakeHome}))
   await assert.rejects(()=>validateProjectDirectory('/etc',{home:fakeHome}))
  }
  if(symlinksOk){
   await assert.rejects(()=>validateProjectDirectory(linkOut,{home:fakeHome}))
   await assert.rejects(()=>listDeviceFolders(linkOut,{home:fakeHome}))
  }

  // listRoots returns home cleanly and filters invalid Windows drive specs
  const roots=await listRoots({home:fakeHome,volumesDir})
  assert.equal(roots[0]?.kind,'home')
  assert.equal(roots[0]?.path,fakeHome)
  if(process.platform==='win32'){
   assert.ok(roots.some(r=>r.kind==='drive'&&/^[a-zA-Z]:\\$/.test(r.path)))
  }
  const winRoots=await listRoots({home:fakeHome,platform:'win32',drives:['invalid','\\\\server\\share\\',externalRoot.slice(0,3)]})
  assert.equal(winRoots.filter(r=>r.kind==='drive').length,process.platform==='win32'?1:0)

  // Verify job plan cwd routing targets the external project folder (never Playground)
  const runId=randomUUID()
  const run:Run={
   id:runId,
   name:'External task',
   project:'proj-ext-1',
   model:'helium',
   effort:'medium',
   mode:'plan',
   status:'running',
   start:Date.now(),
   end:null,
   usage:{input:0,output:0,thinking:0,cached:0,total:0},
   events:[],
   files:[],
   report:'',
   diff:'',
   source:'studio',
   brief:'Check external folder',
   cwd:validated.path,
  }
  const directPlan=buildEnginePlan(run,validated.path)
  assert.equal(directPlan.workspaceRoot,externalApp)

  const planDir=join(realBase,'plans')
  const regPath=join(realBase,'registry.json')
  let capturedWorkspace=''
  const engine=createEngineStudio({
   registryPath:regPath,
   planDir,
   cliPath:join(realBase,'engine.mjs'),
   execSubmit:async(_execPath,args)=>{
    assert.equal(args[1],'submit')
    const raw=await readFile(args[2],'utf8')
    capturedWorkspace=JSON.parse(raw).workspaceRoot
    return {stdout:JSON.stringify({jobId:runId}),stderr:''}
   },
  })
  await engine.submit(run,run.cwd!)
  assert.equal(capturedWorkspace,externalApp)
 }finally{
  await rm(base,{recursive:true,force:true})
 }
})

test('managed projects allow selecting ancestors but still block descendants',async()=>{
 const {base,realBase}=await createAllowedTempBase('orkestra-fp-managed-')
 const fakeHome=join(realBase,'fake-home')
 const volumesDir=join(realBase,'Volumes')
 const managedApp=join(realBase,'app')
 const managedPlayground=join(managedApp,'.studio','projects','Playground')
 const nonHiddenManaged=join(realBase,'managed-root','projects','Playground')
 const nonHiddenManagedChild=join(nonHiddenManaged,'nested')

 await Promise.all([
  mkdir(fakeHome,{recursive:true}),
  mkdir(volumesDir,{recursive:true}),
  mkdir(managedPlayground,{recursive:true}),
  mkdir(nonHiddenManagedChild,{recursive:true}),
 ])

 try{
  // a) Managed project inside <tmp>/app/.studio/projects/Playground does not block selecting <tmp>/app
  const managedProjects=[{id:'proj-playground',name:'Playground',path:managedPlayground,managed:true}]
  const ancestorView=await listDeviceFolders(managedApp,{home:fakeHome,volumesDir,projects:managedProjects})
  assert.equal(ancestorView.canSelect,true)
  assert.equal(ancestorView.overlapsProject,undefined)

  const validatedAncestor=await validateProjectDirectory(managedApp,{
   home:homedir(),
   projects:managedProjects,
  })
  assert.equal(validatedAncestor.path,managedApp)
  assert.equal(validatedAncestor.overlapsProject,undefined)

  // b) Selecting a folder inside a managed project is still reported as overlapping
  // (use a non-hidden path because hidden segments like .studio are blocked before overlap checks)
  const nonHiddenManagedProjects=[{id:'proj-managed-2',name:'Managed Playground',path:nonHiddenManaged,managed:true}]
  const insideView=await listDeviceFolders(nonHiddenManagedChild,{home:fakeHome,volumesDir,projects:nonHiddenManagedProjects})
  assert.equal(insideView.canSelect,false)
  assert.deepEqual(insideView.overlapsProject,{id:'proj-managed-2',name:'Managed Playground'})
  await assert.rejects(
   ()=>validateProjectDirectory(nonHiddenManagedChild,{home:homedir(),projects:nonHiddenManagedProjects}),
   /overlaps existing project "Managed Playground"/,
  )

  // c) Same layout with managed omitted still blocks <tmp>/app
  const unmanagedProjects=[{id:'proj-playground',name:'Playground',path:managedPlayground}]
  const blockedAncestorView=await listDeviceFolders(managedApp,{home:fakeHome,volumesDir,projects:unmanagedProjects})
  assert.equal(blockedAncestorView.canSelect,false)
  assert.deepEqual(blockedAncestorView.overlapsProject,{id:'proj-playground',name:'Playground'})
  await assert.rejects(
   ()=>validateProjectDirectory(managedApp,{home:homedir(),projects:unmanagedProjects}),
   /overlaps existing project "Playground"/,
  )
 }finally{
  await rm(base,{recursive:true,force:true})
 }
})
