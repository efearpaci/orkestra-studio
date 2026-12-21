import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chmod,lstat,mkdtemp,readFile,readdir,rm,rename,symlink,utimes,writeFile,mkdir} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {describe,it} from 'node:test'
import {
 atomicWritePrivateFile,
 buildEnginePlan,
 createEngineStudio,
 isUuid,
 parseEventsNdjson,
 resolveJobsRoot,
 retryTransientRename,
 writeCancelMarker,
} from './engineStudio'
import type {EngineProjectRef} from './engineStudio'
import type {Run} from './types'

async function withTempDir(fn:(dir:string)=>Promise<void>):Promise<void>{
 const dir=await mkdtemp(join(tmpdir(),'orkestra-engine-studio-'))
 try{
  await fn(dir)
 }finally{
  await rm(dir,{recursive:true,force:true})
 }
}

function makeRun(overrides?:Partial<Run>):Run{
 return {
  id:randomUUID(),
  name:'Refactor parser',
  project:randomUUID(),
  model:'helium',
  effort:'high',
  mode:'edit',
  status:'running',
  start:1_700_000_000_000,
  end:null,
  usage:{input:0,output:0,thinking:0,cached:0,total:0},
  events:[],
  report:'',
  files:[],
  diff:'',
  source:'studio',
  parent:randomUUID(),
  brief:'Update parser cleanly without changing unrelated files.',
  verify:true,
  ...overrides,
 }
}

function envFor(jobsRoot:string):NodeJS.ProcessEnv{
 return {...process.env,ORKESTRA_JOBS:jobsRoot}
}

describe('engineStudio helpers',()=>{
 it('validates canonical lowercase UUIDs strictly',()=>{
  const id=randomUUID()
  assert.equal(isUuid(id),true)
  assert.equal(isUuid(id.toUpperCase()),false)
  assert.equal(isUuid(`../${id}`),false)
  assert.equal(isUuid('not-a-uuid'),false)
  assert.equal(isUuid(''),false)
  assert.equal(isUuid(123),false)
 })

 it('resolves ORKESTRA_JOBS override and rejects non-absolute values',()=>{
  assert.equal(resolveJobsRoot({NODE_ENV:'test'}),join(homedir(),'.orkestra','jobs'))
  assert.equal(resolveJobsRoot({NODE_ENV:'test',ORKESTRA_JOBS:'   '}),join(homedir(),'.orkestra','jobs'))
  const custom=resolve(tmpdir(),'custom-orkestra-jobs')
  assert.equal(resolveJobsRoot({NODE_ENV:'test',ORKESTRA_JOBS:custom}),custom)
  assert.throws(()=>resolveJobsRoot({NODE_ENV:'test',ORKESTRA_JOBS:'relative/jobs'}),/absolute/)
  assert.throws(()=>resolveJobsRoot({NODE_ENV:'test',ORKESTRA_JOBS:`${custom}\0bad`}),/absolute/)
 })

 it('builds exact schema engine plans and refuses Opus or invalid fields',()=>{
  const ws=resolve(tmpdir(),'ws-plan-test')
  const run=makeRun({effort:'low',mode:'edit',verify:true})
  const plan=buildEnginePlan(run,ws,{wallMs:60_000,tokenBudget:50_000})
  assert.deepEqual(Object.keys(plan).sort(),['assignments','jobId','tokenBudget','version','wallMs','workspaceRoot'])
  assert.equal(plan.version,1)
  assert.equal(plan.jobId,run.id)
  assert.equal(plan.workspaceRoot,ws)
  assert.equal(plan.wallMs,60_000)
  assert.equal(plan.tokenBudget,50_000)
  assert.equal(plan.assignments.length,1)
  const assignment=plan.assignments[0]!
  assert.deepEqual(Object.keys(assignment).sort(),['effort','id','instructions','mode','name','verify'])
  assert.equal(assignment.id,run.id)
  assert.equal(assignment.name,run.name)
  assert.equal(assignment.instructions,run.brief)
  assert.equal(assignment.mode,'edit')
  assert.equal(assignment.effort,'medium')
  assert.equal(assignment.verify,true)

  const planOnly=buildEnginePlan(makeRun({mode:'plan',verify:true}),ws)
  assert.equal('verify' in planOnly.assignments[0]!,false)
  assert.equal('tokenBudget' in planOnly,false)

  assert.throws(()=>buildEnginePlan(makeRun({model:'opus',effort:'medium'}),ws),/Only Helium/)
  assert.throws(()=>buildEnginePlan(makeRun({id:'bad-id'}),ws),/UUID/)
  assert.throws(()=>buildEnginePlan(makeRun(),'relative/dir'),/absolute/)
 })

 it('parses and redacts events.ndjson safely',()=>{
  const ndjson=[
   'not-json',
   JSON.stringify({event:'step',label:'Validation started'}),
   JSON.stringify({type:'tool',name:'edit_file',state:'done',brief:'PRIVATE',token:'sk-1234567890abcdefghijklmnop'}),
   JSON.stringify('api_key=supersecret1234 finished'),
   JSON.stringify({event:'log',message:'Authorization: Bearer secret.bearer.value'}),
  ].join('\n')
  const events=parseEventsNdjson(ndjson)
  assert.deepEqual(events,[
   'Validation started',
   'tool edit_file done',
   'api_key=[redacted] finished',
   'Authorization: Bearer [redacted]',
  ])
  assert.equal(events.join('\n').includes('PRIVATE'),false)
  assert.equal(events.join('\n').includes('sk-123456'),false)
  assert.equal(events.join('\n').includes('supersecret1234'),false)
  assert.equal(events.join('\n').includes('secret.bearer.value'),false)
 })
})

describe('engineStudio lifecycle and restart recovery',()=>{
 it('submits via process.execPath and absolute CLI path, tracks atomically, handles distinct progress.id, preserves UI fields, and reconnects on restart',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const stateDir=join(dir,'state')
   const planDir=join(stateDir,'briefs')
   const wsDir=join(dir,'workspace')
   const registryPath=join(stateDir,'engine-jobs.json')
   const cliPath=join(dir,'fake-engine.mjs')
   const returnedJobId=randomUUID()
   const progressRunId=randomUUID()
   assert.notEqual(returnedJobId,progressRunId)

   await mkdir(jobsRoot,{recursive:true})
   await mkdir(wsDir,{recursive:true})

   const fakeCli=`
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {join,isAbsolute} from 'node:path'
const [cmd,planPath]=process.argv.slice(2)
if(cmd!=='submit'||!isAbsolute(planPath))process.exit(2)
const plan=JSON.parse(readFileSync(planPath,'utf8'))
if(plan.version!==1||plan.assignments.length!==1)process.exit(3)
const jobDir=join(process.env.ORKESTRA_JOBS,${JSON.stringify(returnedJobId)})
mkdirSync(jobDir,{recursive:true})
writeFileSync(join(jobDir,'plan.json'),JSON.stringify(plan))
writeFileSync(join(jobDir,'events.ndjson'),JSON.stringify({event:'step',label:'read_file done'})+'\\n')
writeFileSync(join(jobDir,'progress.json'),JSON.stringify({
 id:${JSON.stringify(progressRunId)},
 name:'ENGINE_GENERATED_NAME',
 project:'wrong-project',
 model:'helium',
 effort:'high',
 mode:'edit',
 status:'running',
 start:1700000000001,
 end:null,
 usage:{input:100,output:40,thinking:10,cached:20,total:150},
 events:['Worker starting'],
 report:'Working on changes',
 files:['src/parser.ts'],
 diff:'--- a/src/parser.ts\\n+++ b/src/parser.ts\\n+const ok = true',
 source:'studio',
 parent:'wrong-parent',
 brief:'WRONG_BRIEF',
 cwd:'/wrong/disk/path',
 lastActivity:1700000005000
}))
process.stdout.write(JSON.stringify({jobId:${JSON.stringify(returnedJobId)}})+'\\n')
`
   await writeFile(cliPath,fakeCli,'utf8')

   const env=envFor(jobsRoot)
   const run=makeRun({cwd:wsDir})
   const originalId=run.id
   const originalName=run.name
   const originalProject=run.project
   const originalBrief=run.brief
   const originalParent=run.parent
   const originalCwd=run.cwd

   const studio1=createEngineStudio({registryPath,planDir,cliPath,env})
   await studio1.load()

   const jobId=await studio1.submit(run,wsDir)
   assert.equal(jobId,returnedJobId)
   assert.equal(studio1.getTrackedJobId(run.id),returnedJobId)
   assert.equal(studio1.hasActive(),true)

   // Registry file exists, is private mode on POSIX, and stores no raw filesystem paths.
   const rawRegistry=await readFile(registryPath,'utf8')
   assert.equal(rawRegistry.includes(jobsRoot),false)
   assert.equal(rawRegistry.includes(wsDir),false)
   assert.equal(rawRegistry.includes(cliPath),false)
   if(process.platform!=='win32'){
    const regStat=await lstat(registryPath)
    assert.equal(regStat.mode&0o077,0)
   }

   // Poll live progress.
   const liveUpdates=await studio1.pollActive([run])
   assert.equal(liveUpdates.length,1)
   assert.equal(liveUpdates[0]?.changed,true)
   assert.equal(liveUpdates[0]?.becameTerminal,false)
   assert.equal(run.id,originalId)
   assert.equal(run.name,originalName)
   assert.equal(run.project,originalProject)
   assert.equal(run.brief,originalBrief)
   assert.equal(run.parent,originalParent)
   assert.equal(run.cwd,originalCwd)
   assert.equal(run.source,'studio')
   assert.equal(run.status,'running')
   assert.deepEqual(run.usage,{input:100,output:40,thinking:10,cached:20,total:150})
   assert.deepEqual(run.events,['Worker starting','read_file done'])
   assert.deepEqual(run.files,['src/parser.ts'])
   assert.ok(run.diff.includes('+const ok = true'))

   // Simulate Studio restart while engine job finishes offline.
   const jobDir=join(jobsRoot,returnedJobId)
   await writeFile(join(jobDir,'progress.json'),JSON.stringify({
    id:progressRunId,
    name:'ENGINE_NAME_FINAL',
    project:'wrong-project',
    model:'helium',
    effort:'high',
    mode:'edit',
    status:'success',
    start:1_700_000_000_001,
    end:1_700_000_010_000,
    usage:{input:220,output:80,thinking:20,cached:30,total:300},
    events:['Worker starting','Validation passed (1 checked)'],
    report:'Completed parser update.',
    files:['src/parser.ts'],
    diff:'--- a/src/parser.ts\n+++ b/src/parser.ts\n+export const ok = true',
    source:'studio',
    validation:{state:'passed',summary:'Checked 1 file(s) passed.',attempts:1,hash:'abcdef123456'},
    lastActivity:1_700_000_010_000,
   }))
   await writeFile(join(jobDir,'receipt.json'),JSON.stringify({
    jobId:returnedJobId,
    status:'success',
    tokens:340,
    retriesUsed:0,
    summary:'Done.',
    assignments:[{id:run.id,status:'success',tokens:340,summary:'Done.',files:['src/parser.ts','src/extra.ts'],hash:'abcdef123456'}],
    started:1_700_000_000_001,
    ended:1_700_000_012_000,
   }))

   const studio2=createEngineStudio({registryPath,planDir,cliPath,env})
   await studio2.load()
   const reconnectedJobId=await studio2.resolveExistingJob(run)
   assert.equal(reconnectedJobId,returnedJobId)

   const finalUpdates=await studio2.pollActive([run])
   assert.equal(finalUpdates.length,1)
   assert.equal(finalUpdates[0]?.becameTerminal,true)
   assert.equal(finalUpdates[0]?.receiptSeen,true)
   assert.equal(finalUpdates[0]?.completed,true)
   assert.equal(studio2.hasActive(),false)

   assert.equal(run.id,originalId)
   assert.equal(run.name,originalName)
   assert.equal(run.project,originalProject)
   assert.equal(run.brief,originalBrief)
   assert.equal(run.parent,originalParent)
   assert.equal(run.status,'success')
   assert.equal(run.end,1_700_000_012_000)
   assert.deepEqual(run.usage,{input:220,output:80,thinking:20,cached:30,total:340})
   assert.deepEqual(run.files,['src/parser.ts','src/extra.ts'])
   assert.ok(run.diff.includes('+export const ok = true'))
   assert.equal(run.report,'Completed parser update.')
   assert.deepEqual(run.validation,{state:'passed',summary:'Checked 1 file(s) passed.',attempts:1,hash:'abcdef123456'})

   // Subsequent polls are bounded no-ops for completed jobs.
   assert.deepEqual(await studio2.pollActive([run]),[])

   // Studio job is NOT duplicated as external even after restart and with different progress.id.
   const projects:EngineProjectRef[]=[{id:originalProject,name:'Demo',path:wsDir}]
   assert.deepEqual(await studio2.scanExternal(projects,new Set([originalId])),[])
  })
 })

 it('reconnects by run.id fallback and marks missing job dirs interrupted',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const stateDir=join(dir,'state')
   const run=makeRun()
   const jobDir=join(jobsRoot,run.id)
   await mkdir(jobDir,{recursive:true})
   await writeFile(join(jobDir,'plan.json'),JSON.stringify({
    version:1,
    jobId:run.id,
    workspaceRoot:join(dir,'ws'),
    assignments:[{id:run.id,name:run.name,instructions:run.brief,mode:'edit',effort:'high'}],
   }))

   const studio=createEngineStudio({
    registryPath:join(stateDir,'engine-jobs.json'),
    planDir:join(stateDir,'briefs'),
    cliPath:join(dir,'unused.mjs'),
    env:envFor(jobsRoot),
   })
   await studio.load()
   assert.equal(await studio.resolveExistingJob(run),run.id)

   await rm(jobDir,{recursive:true,force:true})
   const updates=await studio.pollActive([run])
   assert.equal(updates.length,1)
   assert.equal(updates[0]?.becameTerminal,true)
   assert.equal(run.status,'interrupted')
   assert.equal(studio.hasActive(),false)
  })
 })

 it('recovers when registry says completed before DB run was saved',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const stateDir=join(dir,'state')
   const registryPath=join(stateDir,'engine-jobs.json')
   const run=makeRun({status:'running'})
   const jobId=randomUUID()
   const jobDir=join(jobsRoot,jobId)
   await mkdir(jobDir,{recursive:true})
   await mkdir(stateDir,{recursive:true})
   await writeFile(registryPath,JSON.stringify({
    version:1,
    jobs:[{runId:run.id,jobId,projectId:run.project,submittedAt:run.start,completed:true,receiptSeen:true}],
   }))
   await writeFile(join(jobDir,'receipt.json'),JSON.stringify({
    jobId,
    status:'success',
    tokens:55,
    retriesUsed:0,
    summary:'Finished before crash.',
    assignments:[],
    started:run.start,
    ended:run.start+5000,
   }))
   const studio=createEngineStudio({
    registryPath,
    planDir:join(stateDir,'briefs'),
    cliPath:join(dir,'unused.mjs'),
    env:envFor(jobsRoot),
   })
   await studio.load()
   assert.equal(await studio.resolveExistingJob(run),jobId)
   const updates=await studio.pollActive([run])
   assert.equal(updates.length,1)
   assert.equal(run.status,'success')
   assert.equal(run.usage.total,55)
  })
 })

 it('cancels via cancel marker, handles pending cancel during submit, and refuses symlink/disk-path tampering',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const outsideDir=join(dir,'outside')
   const stateDir=join(dir,'state')
   const registryPath=join(stateDir,'engine-jobs.json')
   const planDir=join(stateDir,'briefs')
   const wsDir=join(dir,'ws')
   await mkdir(jobsRoot,{recursive:true})
   await mkdir(outsideDir,{recursive:true})
   await mkdir(wsDir,{recursive:true})

   const env=envFor(jobsRoot)
   const run=makeRun()
   const jobId=randomUUID()
   const poisonedTarget=join(outsideDir,'poison.txt')
   let releaseSubmit!:()=>void
   let markStarted!:()=>void
   const submitStarted=new Promise<void>(res=>{markStarted=res})

   const studio=createEngineStudio({
    registryPath,
    planDir,
    cliPath:join(dir,'fake.mjs'),
    env,
    execSubmit:async()=>{
     const jobDir=join(jobsRoot,jobId)
     await mkdir(jobDir,{recursive:true})
     await new Promise<void>(res=>{releaseSubmit=res;markStarted()})
     return {stdout:JSON.stringify({jobId}),stderr:''}
    },
   })
   await studio.load()

   const submitPromise=studio.submit(run,wsDir)
   await submitStarted
   assert.equal(await studio.cancel(run.id),'pending')
   releaseSubmit()
   assert.equal(await submitPromise,jobId)

   const cancelPath=join(jobsRoot,jobId,'cancel')
   const cancelText=await readFile(cancelPath,'utf8')
   assert.ok(cancelText.trim().length>0)
   assert.equal(await studio.cancel(run.id),'requested')

   // Poisoned path fields in registry and mismatched receipt.jobId are ignored.
   const poisonedRun=makeRun()
   const poisonedJobId=randomUUID()
   const poisonedJobDir=join(jobsRoot,poisonedJobId)
   await mkdir(poisonedJobDir,{recursive:true})
   await writeFile(join(poisonedJobDir,'receipt.json'),JSON.stringify({
    jobId:randomUUID(),
    status:'failed',
    tokens:999,
    retriesUsed:0,
    summary:'WRONG RECEIPT',
    assignments:[],
    started:1,
    ended:2,
   }))
   await writeFile(registryPath,JSON.stringify({
    version:1,
    jobs:[{
     runId:poisonedRun.id,
     jobId:poisonedJobId,
     projectId:poisonedRun.project,
     submittedAt:poisonedRun.start,
     completed:false,
     jobDir:outsideDir,
     cancelPath:poisonedTarget,
    }],
   }))
   const studio2=createEngineStudio({registryPath,planDir,cliPath:join(dir,'fake.mjs'),env})
   await studio2.load()
   await studio2.pollActive([poisonedRun])
   assert.equal(poisonedRun.status,'running')
   assert.equal(await studio2.cancel(poisonedRun.id),'requested')
   await assert.rejects(()=>readFile(poisonedTarget,'utf8'),/ENOENT/)

   // Symlinked cancel marker and symlinked job dir must be refused.
   const symCancelJobId=randomUUID()
   const symCancelDir=join(jobsRoot,symCancelJobId)
   await mkdir(symCancelDir,{recursive:true})
   let symlinkOk=true
   try{
    await symlink(poisonedTarget,join(symCancelDir,'cancel'))
   }catch{
    symlinkOk=false
   }
   if(symlinkOk){
    await assert.rejects(()=>writeCancelMarker(symCancelJobId,env),/unsafe/i)
    await assert.rejects(()=>readFile(poisonedTarget,'utf8'),/ENOENT/)
    const symJobId=randomUUID()
    await symlink(outsideDir,join(jobsRoot,symJobId))
    await assert.rejects(()=>writeCancelMarker(symJobId,env),/unsafe/i)
   }
  })
 })

 it('rejects malformed submit output and cleans up temp plan file',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const stateDir=join(dir,'state')
   const planDir=join(stateDir,'briefs')
   const wsDir=join(dir,'ws')
   await mkdir(jobsRoot,{recursive:true})
   await mkdir(wsDir,{recursive:true})
   let capturedPlanPath=''
   const studio=createEngineStudio({
    registryPath:join(stateDir,'engine-jobs.json'),
    planDir,
    cliPath:join(dir,'fake.mjs'),
    env:envFor(jobsRoot),
    execSubmit:async(_execPath,args)=>{
     capturedPlanPath=args[2]??''
     return {stdout:JSON.stringify({jobId:'not-a-uuid'}),stderr:''}
    },
   })
   await studio.load()
   await assert.rejects(()=>studio.submit(makeRun(),wsDir),/UUID/)
   assert.ok(capturedPlanPath)
   await assert.rejects(()=>readFile(capturedPlanPath,'utf8'),/ENOENT/)
  })
 })
})

describe('engineStudio external skill job import',()=>{
 it('imports matching read-only external jobs without private fields, avoids duplicates on restart, and respects bounds',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const stateDir=join(dir,'state')
   const wsMatched=join(dir,'proj-alpha')
   const wsOther=join(dir,'proj-beta')
   await mkdir(jobsRoot,{recursive:true})
   await mkdir(wsMatched,{recursive:true})
   await mkdir(wsOther,{recursive:true})

   const projects:EngineProjectRef[]=[{id:randomUUID(),name:'Alpha',path:wsMatched}]
   const studioRunId=randomUUID()
   const extJobId=randomUUID()
   const extProgressId=randomUUID()
   const unmatchedJobId=randomUUID()
   const studioDirJobId=randomUUID()
   const noProgressJobId=randomUUID()

   // 1. Valid independent external job matching Alpha with private fields and secret.
   const extDir=join(jobsRoot,extJobId)
   await mkdir(extDir,{recursive:true})
   await writeFile(join(extDir,'plan.json'),JSON.stringify({
    version:1,
    jobId:extJobId,
    workspaceRoot:wsMatched,
    assignments:[{id:randomUUID(),name:'Audit API',instructions:'TOP SECRET INSTRUCTIONS',mode:'plan',effort:'medium'}],
   }))
   await writeFile(join(extDir,'progress.json'),JSON.stringify({
    id:extProgressId,
    name:'Audit API',
    project:'random',
    model:'opus',
    effort:'high',
    mode:'plan',
    status:'running',
    start:1_700_000_100_000,
    end:null,
    usage:{input:50,output:20,thinking:5,cached:0,total:70},
    events:['read_file done','password=mysecretvalue'],
    report:'Found issue; token=sk-1234567890abcdefghijklmnop ok',
    files:['src/api.ts','../escape.ts','/abs/secret.ts'],
    diff:'+PRIVATE DIFF CONTENT',
    source:'studio',
    brief:'TOP SECRET BRIEF',
    parent:'secret-parent',
    cwd:wsMatched,
    lastActivity:1_700_000_102_000,
   }))

   // 2. Non-matching workspace job -> ignored.
   const otherDir=join(jobsRoot,unmatchedJobId)
   await mkdir(otherDir,{recursive:true})
   await writeFile(join(otherDir,'plan.json'),JSON.stringify({
    version:1,
    jobId:unmatchedJobId,
    workspaceRoot:wsOther,
    assignments:[{id:randomUUID(),name:'Beta task',instructions:'hi',mode:'plan',effort:'medium'}],
   }))
   await writeFile(join(otherDir,'progress.json'),JSON.stringify({
    id:unmatchedJobId,
    name:'Beta task',
    status:'success',
    start:1_700_000_100_000,
    end:1_700_000_101_000,
    usage:{input:1,output:1,thinking:0,cached:0,total:2},
    events:[],
    report:'ok',
    files:[],
    diff:'',
    source:'external',
   }))

   // 3. Job whose plan.jobId matches a Studio run -> ignored.
   const studioLikeDir=join(jobsRoot,studioDirJobId)
   await mkdir(studioLikeDir,{recursive:true})
   await writeFile(join(studioLikeDir,'plan.json'),JSON.stringify({
    version:1,
    jobId:studioRunId,
    workspaceRoot:wsMatched,
    assignments:[{id:studioRunId,name:'Studio job',instructions:'hi',mode:'edit',effort:'high'}],
   }))
   await writeFile(join(studioLikeDir,'progress.json'),JSON.stringify({
    id:randomUUID(),
    name:'Studio job',
    status:'running',
    start:1_700_000_100_000,
    end:null,
    usage:{input:1,output:1,thinking:0,cached:0,total:2},
    events:[],
    report:'',
    files:[],
    diff:'',
    source:'studio',
   }))

   // 4. Job without progress.json -> ignored.
   await mkdir(join(jobsRoot,noProgressJobId),{recursive:true})

   // 5. Non-UUID dir -> ignored.
   const nonUuidDir=join(jobsRoot,'not-a-uuid')
   await mkdir(nonUuidDir,{recursive:true})
   await writeFile(join(nonUuidDir,'progress.json'),'{}')

   const env=envFor(jobsRoot)
   const studio1=createEngineStudio({
    registryPath:join(stateDir,'engine-jobs.json'),
    planDir:join(stateDir,'briefs'),
    cliPath:join(dir,'unused.mjs'),
    env,
   })
   await studio1.load()

   const imported1=await studio1.scanExternal(projects,new Set([studioRunId]))
   assert.equal(imported1.length,1)
   const ext=imported1[0]!
   assert.equal(ext.id,`ext-job-${extJobId}`)
   assert.equal(ext.source,'external')
   assert.equal(ext.project,projects[0]!.id)
   assert.equal(ext.projectLabel,'Alpha')
   assert.equal(ext.model,'helium')
   assert.equal(ext.diff,'')
   assert.equal('brief' in ext,false)
   assert.equal('cwd' in ext,false)
   assert.equal('parent' in ext,false)
   assert.deepEqual(ext.files,['src/api.ts'])
   assert.equal(ext.report.includes('sk-123456'),false)
   assert.equal(ext.events.join('\n').includes('mysecretvalue'),false)
   assert.equal(JSON.stringify(ext).includes('TOP SECRET'),false)
   assert.equal(JSON.stringify(ext).includes('PRIVATE DIFF'),false)

   // Restart yields the exact same deterministic external id (no duplicate).
   const studio2=createEngineStudio({
    registryPath:join(stateDir,'engine-jobs.json'),
    planDir:join(stateDir,'briefs'),
    cliPath:join(dir,'unused.mjs'),
    env,
   })
   await studio2.load()
   const imported2=await studio2.scanExternal(projects,new Set([studioRunId]))
   assert.equal(imported2.length,1)
   assert.equal(imported2[0]?.id,`ext-job-${extJobId}`)

   // Oversized events.ndjson tail-reads and bounds to 60 lines; corrupted registry does not throw.
   const manyEvents=Array.from({length:85},(_,i)=>JSON.stringify({event:'step',label:`Step ${i}`})).join('\n')+'\n'
   await writeFile(join(extDir,'events.ndjson'),manyEvents)
   const future=new Date(Date.now()+2000)
   await utimes(join(extDir,'events.ndjson'),future,future)
   const imported3=await studio2.scanExternal(projects,new Set([studioRunId]))
   assert.equal(imported3[0]?.events.length,60)
   assert.equal(imported3[0]?.events.at(-1),'Step 84')

   // Bound maxExternalJobs.
   const bounded=createEngineStudio({
    registryPath:join(stateDir,'engine-jobs.json'),
    planDir:join(stateDir,'briefs'),
    cliPath:join(dir,'unused.mjs'),
    env,
    maxExternalJobs:0,
   })
   await bounded.load()
   assert.deepEqual(await bounded.scanExternal(projects,new Set()),[])

   // Corrupted registry safely ignored.
   await mkdir(stateDir,{recursive:true})
   await writeFile(join(stateDir,'engine-jobs.json'),'{corrupt-json')
   await chmod(join(stateDir,'engine-jobs.json'),0o600)
   await bounded.load()
   assert.equal(bounded.hasActive(),false)
  })
 })

 it('recovers queued Helium runs with an existing job dir and plan.json after restart',async()=>{
  await withTempDir(async dir=>{
   const jobsRoot=join(dir,'jobs')
   const stateDir=join(dir,'state')
   const queuedWithPlan=makeRun({status:'queued'})
   const queuedWithoutDir=makeRun({status:'queued'})
   const failedWithPlan=makeRun({status:'failed'})

   for(const run of [queuedWithPlan,failedWithPlan]){
    const jobDir=join(jobsRoot,run.id)
    await mkdir(jobDir,{recursive:true})
    await writeFile(join(jobDir,'plan.json'),JSON.stringify({
     version:1,
     jobId:run.id,
     workspaceRoot:join(dir,'ws'),
     assignments:[{id:run.id,name:run.name,instructions:run.brief,mode:'edit',effort:'high'}],
    }))
   }

   const studio=createEngineStudio({
    registryPath:join(stateDir,'engine-jobs.json'),
    planDir:join(stateDir,'briefs'),
    cliPath:join(dir,'unused.mjs'),
    env:envFor(jobsRoot),
   })
   await studio.load()
   assert.equal(await studio.resolveExistingJob(queuedWithPlan),queuedWithPlan.id)
   assert.equal(studio.getTrackedJobId(queuedWithPlan.id),queuedWithPlan.id)
   assert.equal(await studio.resolveExistingJob(queuedWithoutDir),null)
   assert.equal(await studio.resolveExistingJob(failedWithPlan),null)
  })
 })

 it('retries transient rename errors with backoff and cleans up temp files on permanent failure',async()=>{
  const delays:number[]=[]
  const transientCodes=['EBUSY','EPERM','EACCES']
  let call=0
  const result=await retryTransientRename(async()=>{
   const code=transientCodes[call++]
   if(code){
    const err=Object.assign(new Error(`transient ${code}`),{code})
    throw err
   }
   return 'ok'
  },{
   attempts:5,
   baseDelayMs:10,
   delay:async ms=>{delays.push(ms)},
  })
  assert.equal(result,'ok')
  assert.equal(call,4)
  assert.deepEqual(delays,[10,20,30])

  let nonTransientCalls=0
  await assert.rejects(()=>retryTransientRename(async()=>{
   nonTransientCalls++
   throw Object.assign(new Error('missing'),{code:'ENOENT'})
  },{attempts:5,baseDelayMs:10,delay:async()=>{assert.fail('should not sleep on ENOENT')}}),/missing/)
  assert.equal(nonTransientCalls,1)

  await withTempDir(async dir=>{
   const target=join(dir,'engine-jobs.json')
   const renameDelays:number[]=[]
   let renameCalls=0
   await atomicWritePrivateFile(target,'{"version":1,"jobs":[]}',{
    attempts:4,
    baseDelayMs:5,
    delay:async ms=>{renameDelays.push(ms)},
    renameImpl:async(oldPath,newPath)=>{
     renameCalls++
     if(renameCalls<3){
      throw Object.assign(new Error('busy'),{code:'EBUSY'})
     }
     await rename(oldPath,newPath)
    },
   })
   assert.equal(renameCalls,3)
   assert.deepEqual(renameDelays,[5,10])
   assert.equal(await readFile(target,'utf8'),'{"version":1,"jobs":[]}')

   const failTarget=join(dir,'fail.json')
   let failCalls=0
   await assert.rejects(()=>atomicWritePrivateFile(failTarget,'{"version":1,"jobs":[]}',{
    attempts:2,
    baseDelayMs:1,
    delay:async()=>{},
    renameImpl:async()=>{
     failCalls++
     throw Object.assign(new Error('perm'),{code:'EPERM'})
    },
   }),/perm/)
   assert.equal(failCalls,2)
   const remaining=await readdir(dir)
   assert.equal(remaining.some(name=>name.endsWith('.tmp')),false)
  })
 })
})
