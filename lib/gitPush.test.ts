import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {
 buildGitEnv,
 buildHardenedGitArgs,
 buildPushArgs,
 canonicalPathsEqual,
 defaultGitRunner,
 executeGitCommit,
 executeGitPush,
 isSensitivePath,
 parseGitHubRemoteUrl,
 parsePushPorcelain,
 parseStatusPorcelainZ,
 previewGitPush,
 sanitizeGitError,
 validateBranchName,
 validateSha,
 type GitCommitRequest,
 type GitPushDeps,
 type GitRunResult,
 type GitRunner,
} from './gitPush'

const SHA_A='a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'
const SHA_B='f0e1d2c3b4a5968778695a4b3c2d1e0f1a2b3c4d'
const HARDENED_PREFIX=['-c','core.fsmonitor=false','-c','core.pager=cat','-c','diff.external=']
const HARDENED_KEY=HARDENED_PREFIX.join(' ')
const HOOKS_POSIX=`${HARDENED_KEY} -c core.hooksPath=/dev/null`
const HOOKS_WIN32=`${HARDENED_KEY} -c core.hooksPath=NUL`
const STATUS_KEY=`${HARDENED_KEY} status --porcelain=v1 -z --untracked-files=all`
const LOG_KEY=`${HARDENED_KEY} log -n 10`

function runRealGit(cwd:string,args:string[]):Promise<string>{
 return new Promise((resolve,reject)=>{
  execFile(
   'git',
   args,
   {cwd,encoding:'utf8',shell:false,timeout:10_000,env:{...process.env,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0'}},
   (err,stdout,stderr)=>{
    if(err)reject(new Error(`git ${args.join(' ')} failed: ${stderr||err.message}`))
    else resolve(stdout)
   },
  )
 })
}

function makeMockGit(handlers:Record<string,GitRunResult|((args:string[])=>GitRunResult)>):{
 runner:GitRunner
 calls:string[][]
}{
 const calls:string[][]=[]
 const runner:GitRunner=async args=>{
  calls.push([...args])
  const key=args.join(' ')
  for(const [pattern,value] of Object.entries(handlers)){
   if(key===pattern||key.startsWith(pattern)){
    return typeof value==='function'?value(args):value
   }
  }
  return {stdout:'',stderr:'',code:1}
 }
 return {runner,calls}
}

function baseHandlers(overrides:Record<string,GitRunResult|((args:string[])=>GitRunResult)>={}){
 return {
  'rev-parse --is-inside-work-tree':{stdout:'true\n',stderr:'',code:0},
  'rev-parse --show-toplevel':{stdout:'/repo\n',stderr:'',code:0},
  'config --bool --get remote.origin.mirror':{stdout:'',stderr:'',code:1},
  'remote get-url --push --all origin':{stdout:'https://github.com/octocat/hello-world.git\n',stderr:'',code:0},
  'config --get-all remote.origin.pushurl':{stdout:'',stderr:'',code:1},
  'config --get-all remote.origin.url':{stdout:'https://github.com/octocat/hello-world.git\n',stderr:'',code:0},
  'symbolic-ref --quiet --short HEAD':{stdout:'main\n',stderr:'',code:0},
  'rev-parse --verify --quiet HEAD^{commit}':{stdout:`${SHA_A}\n`,stderr:'',code:0},
  [STATUS_KEY]:{stdout:'',stderr:'',code:0},
  'rev-parse --verify --quiet refs/remotes/origin/main^{commit}':{stdout:'',stderr:'',code:1},
  'rev-list --count':{stdout:'1\n',stderr:'',code:0},
  [LOG_KEY]:{stdout:`${SHA_A}\x00a1b2c3d\x00Initial commit\x002026-12-19T10:00:00Z\x1e`,stderr:'',code:0},
  'config --get core.sshCommand':{stdout:'',stderr:'',code:1},
  ...overrides,
 }
}

const mockFs={
 realpathFn:async(p:string)=>p,
 statFn:async()=>({isDirectory:()=>true}),
 platform:'darwin' as NodeJS.Platform,
}

test('parseGitHubRemoteUrl accepts valid GitHub HTTPS and SSH remotes',()=>{
 const accepted:[string,'https'|'ssh',string][]=[
  ['https://github.com/octocat/hello-world.git','https','octocat/hello-world'],
  ['https://github.com/octocat/hello-world','https','octocat/hello-world'],
  ['git@github.com:octocat/hello-world.git','ssh','octocat/hello-world'],
  ['git@github.com:octocat/my.repo','ssh','octocat/my.repo'],
  ['ssh://git@github.com/octocat/hello-world.git','ssh','octocat/hello-world'],
  ['ssh://git@github.com:22/octocat/hello-world.git','ssh','octocat/hello-world'],
  ['https://github.com/a/b','https','a/b'],
 ]
 for(const [raw,transport,slug] of accepted){
  const parsed=parseGitHubRemoteUrl(raw)
  assert.equal(parsed.transport,transport,raw)
  assert.equal(parsed.slug,slug,raw)
  assert.equal(parsed.webUrl,`https://github.com/${slug}`,raw)
 }
})

test('parseGitHubRemoteUrl rejects non-GitHub, credential-embedded, and unsafe URLs',()=>{
 const rejected=[
  '',
  ' ',
  'https://gitlab.com/octocat/hello-world.git',
  'https://github.com.evil.com/octocat/hello-world.git',
  'https://api.github.com/octocat/hello-world.git',
  'git@bitbucket.org:octocat/hello-world.git',
  'https://token@github.com/octocat/hello-world.git',
  'https://user:pass@github.com/octocat/hello-world.git',
  'https://@github.com/octocat/hello-world.git',
  'ssh://git:secret@github.com/octocat/hello-world.git',
  'ssh://other@github.com/octocat/hello-world.git',
  'other@github.com:octocat/hello-world.git',
  'git:pass@github.com:octocat/hello-world.git',
  'http://github.com/octocat/hello-world.git',
  'git://github.com/octocat/hello-world.git',
  'file:///tmp/repo.git',
  '/tmp/repo.git',
  'https://github.com:443/octocat/hello-world.git',
  'ssh://git@github.com:2222/octocat/hello-world.git',
  'https://github.com/octocat/hello-world.git?foo=bar',
  'https://github.com/octocat/hello-world.git#frag',
  'https://github.com/octocat/hello-world/extra.git',
  'https://github.com/octocat/repo.git.git',
  'https://github.com/octocat/..git',
  'https://github.com/-bad/repo.git',
  'https://github.com/octocat/%2e%2e.git',
  '-oProxyCommand=evil',
  'https://github.com/octocat/hello-world.git\n',
 ]
 for(const raw of rejected){
  assert.throws(()=>parseGitHubRemoteUrl(raw),`expected reject for ${JSON.stringify(raw)}`)
 }
})

test('validateBranchName, validateSha, canonicalPathsEqual, and buildPushArgs enforce safety',()=>{
 assert.equal(validateBranchName('main'),'main')
 assert.equal(validateBranchName('feat/github-push'),'feat/github-push')
 assert.throws(()=>validateBranchName('HEAD'))
 assert.throws(()=>validateBranchName('-bad'))
 assert.throws(()=>validateBranchName('a..b'))
 assert.throws(()=>validateBranchName('bad branch'))
 assert.equal(validateSha(SHA_A.toUpperCase()),SHA_A)
 assert.throws(()=>validateSha('not-a-sha'))
 assert.equal(canonicalPathsEqual('/repo/','/repo','darwin'),true)
 assert.equal(canonicalPathsEqual('/repo/sub','/repo','darwin'),false)
 assert.equal(canonicalPathsEqual('C:\\Repo\\','c:\\repo','win32'),true)

 assert.deepEqual(buildHardenedGitArgs(['status']),[
  ...HARDENED_PREFIX,
  'status',
 ])
 assert.deepEqual(buildHardenedGitArgs(['push'],{disableHooks:true,platform:'win32'}),[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=NUL',
  'push',
 ])

 const args=buildPushArgs('feat/test',SHA_A,'darwin')
 assert.deepEqual(args,[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  'push',
  '--no-verify',
  '--no-follow-tags',
  '--porcelain',
  '--',
  'origin',
  `${SHA_A}:refs/heads/feat/test`,
 ])
 assert.deepEqual(buildPushArgs('feat/test',SHA_A,'win32'),[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=NUL',
  'push',
  '--no-verify',
  '--no-follow-tags',
  '--porcelain',
  '--',
  'origin',
  `${SHA_A}:refs/heads/feat/test`,
 ])
 assert.equal(args.some(a=>/^(-f|--force|--force-with-lease|--mirror|--all|--tags)$/.test(a)),false)

 const envDefault=buildGitEnv(false,{NODE_ENV:'test',PATH:'/usr/bin'})
 assert.equal(envDefault.GIT_TERMINAL_PROMPT,'0')
 assert.equal(envDefault.GCM_INTERACTIVE,'never')
 assert.equal(envDefault.SSH_ASKPASS_REQUIRE,'never')
 assert.equal(envDefault.GIT_SSH_COMMAND,'ssh -o BatchMode=yes')
 const envCustom=buildGitEnv(true,{NODE_ENV:'test',PATH:'/usr/bin'})
 assert.equal(envCustom.GIT_SSH_COMMAND,undefined)
})

test('parseStatusPorcelainZ, parsePushPorcelain, and sanitizeGitError handle edge cases',()=>{
 const counts=parseStatusPorcelainZ('M  a.ts\0 M b.ts\0MM c.ts\0R  new.ts\0old.ts\0?? untracked.txt\0UU conflict.ts\0')
 assert.deepEqual(counts,{total:6,staged:4,unstaged:3,untracked:1,conflicted:1})

 assert.equal(parsePushPorcelain(`*\t${SHA_A}:refs/heads/main\t[new branch]\n`,'main').status,'created')
 assert.equal(parsePushPorcelain(` \t${SHA_A}:refs/heads/main\taaa..bbb\n`,'main').status,'pushed')
 assert.equal(parsePushPorcelain(`=\t${SHA_A}:refs/heads/main\t[up to date]\n`,'main').status,'up-to-date')
 assert.throws(()=>parsePushPorcelain(`!\t${SHA_A}:refs/heads/main\t[rejected] (non-fast-forward)\n`,'main'),/force push is disabled/i)

 const redacted=sanitizeGitError('fatal: unable to access https://ghp_secretToken123456@github.com/o/r.git/ Authorization: Bearer abcdef')
 assert.equal(redacted.includes('ghp_secretToken123456'),false)
 assert.equal(redacted.includes('abcdef'),false)
 assert.match(sanitizeGitError('Authentication failed for https://github.com/o/r.git'),/non-interactive/i)
 assert.match(sanitizeGitError('Permission denied (publickey)'),/SSH authentication/i)
 assert.match(sanitizeGitError('',true),/timed out/i)

 // Fallback errors must never leak raw URLs or file paths
 const failedRefs=sanitizeGitError("error: failed to push some refs to 'file:///var/folders/ab/cdef/origin.git'")
 assert.equal(failedRefs.includes('file://'),false)
 assert.equal(failedRefs.includes('/var/folders'),false)
 const fallbackUrl=sanitizeGitError("unexpected error accessing https://github.com/octocat/secret.git at /Users/dev/repo")
 assert.equal(fallbackUrl.includes('https://'),false)
 assert.equal(fallbackUrl.includes('/Users/dev'),false)
})

test('executeGitPush classifies errors split across stderr and stdout without leaking URLs or paths',async()=>{
 const cases:[string,string,RegExp][]=[
  [
   "error: failed to push some refs to 'file:///var/folders/ab/origin.git'\n",
   `To file:///var/folders/ab/origin.git\n!\t${SHA_A}:refs/heads/main\t[rejected] (non-fast-forward)\nDone\n`,
   /force push is disabled/i,
  ],
  [
   "error: failed to push some refs to 'file:///var/folders/ab/origin.git'\n",
   `To file:///var/folders/ab/origin.git\n!\t${SHA_A}:refs/heads/main\t[rejected] (fetch first)\nDone\n`,
   /force push is disabled/i,
  ],
  [
   "error: failed to push some refs to 'file:///var/folders/ab/origin.git'\n",
   `To file:///var/folders/ab/origin.git\n!\t${SHA_A}:refs/heads/main\t[remote rejected] (protected branch hook declined)\nDone\n`,
   /branch protection/i,
  ],
  [
   "error: failed to push some refs to 'file:///var/folders/ab/origin.git'\n",
   '',
   /rejected one or more refs/i,
  ],
 ]
 for(const [stderr,stdout,expected] of cases){
  const mock=makeMockGit(baseHandlers({
   [`${HOOKS_POSIX} push`]:{stdout,stderr,code:1},
  }))
  await assert.rejects(
   ()=>executeGitPush(
    {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_A,confirmed:true},
    '/repo',
    {...mockFs,execGit:mock.runner,locks:new Set()},
   ),
   err=>{
    assert.ok(err instanceof Error)
    assert.match(err.message,expected)
    assert.equal(err.message.includes('file://'),false)
    assert.equal(err.message.includes('/var/folders'),false)
    return true
   },
  )
 }
})

test('preview and push guards reject non-root, multiple push URLs, mirror, detached HEAD, active work, and stale state',async()=>{
 // Subdirectory (not exact repo root)
 await assert.rejects(
  ()=>previewGitPush('p1','/repo/sub',{...mockFs,execGit:makeMockGit(baseHandlers()).runner}),
  /exact root/i,
 )

 // Multiple push URLs
 await assert.rejects(
  ()=>previewGitPush('p1','/repo',{
   ...mockFs,
   execGit:makeMockGit(baseHandlers({
    'remote get-url --push --all origin':{stdout:'https://github.com/a/b.git\nhttps://github.com/a/c.git\n',stderr:'',code:0},
   })).runner,
  }),
  /Multiple push URLs/i,
 )

 // Mirror remote
 await assert.rejects(
  ()=>previewGitPush('p1','/repo',{
   ...mockFs,
   execGit:makeMockGit(baseHandlers({
    'config --bool --get remote.origin.mirror':{stdout:'true\n',stderr:'',code:0},
   })).runner,
  }),
  /Mirror remotes/i,
 )

 // Detached HEAD
 await assert.rejects(
  ()=>previewGitPush('p1','/repo',{
   ...mockFs,
   execGit:makeMockGit(baseHandlers({
    'symbolic-ref --quiet --short HEAD':{stdout:'',stderr:'',code:1},
   })).runner,
  }),
  /Detached HEAD/i,
 )

 // Active managed work blocks preview canPush and rejects executeGitPush
 const previewBusy=await previewGitPush('p1','/repo',{
  ...mockFs,
  isManagedWorkActive:()=>true,
  execGit:makeMockGit(baseHandlers()).runner,
 })
 assert.equal(previewBusy.canPush,false)
 assert.equal(previewBusy.activeWork,true)
 assert.match(previewBusy.blockedReason||'',/active runs/i)

 await assert.rejects(
  ()=>executeGitPush(
   {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_A,confirmed:true},
   '/repo',
   {...mockFs,isManagedWorkActive:()=>true,execGit:makeMockGit(baseHandlers()).runner,locks:new Set()},
  ),
  /active runs/i,
 )

 // Unconfirmed push rejected
 await assert.rejects(
  ()=>executeGitPush(
   {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_A,confirmed:false},
   '/repo',
   {...mockFs,execGit:makeMockGit(baseHandlers()).runner,locks:new Set()},
  ),
  /confirmation/i,
 )

 // Changed preview rejected
 await assert.rejects(
  ()=>executeGitPush(
   {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_B,confirmed:true},
   '/repo',
   {...mockFs,execGit:makeMockGit(baseHandlers()).runner,locks:new Set()},
  ),
  /changed since preview/i,
 )

 // Duplicate push prevented
 const locks=new Set<string>(['project:p1'])
 await assert.rejects(
  ()=>executeGitPush(
   {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_A,confirmed:true},
   '/repo',
   {...mockFs,execGit:makeMockGit(baseHandlers()).runner,locks},
  ),
  /already in progress/i,
 )

 // Mock push succeeds with pinned refspec and sanitized commit URL
 const mock=makeMockGit(baseHandlers({
  [`${HOOKS_POSIX} push`]:{stdout:`*\t${SHA_A}:refs/heads/main\t[new branch]\n`,stderr:'',code:0},
 }))
 const res=await executeGitPush(
  {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,execGit:mock.runner,locks:new Set()},
 )
 assert.equal(res.status,'created')
 assert.equal(res.commitUrl,`https://github.com/octocat/hello-world/commit/${SHA_A}`)
 const pushCall=mock.calls.find(c=>c.includes('push'))
 assert.deepEqual(pushCall,buildPushArgs('main',SHA_A,'darwin'))
 const statusCall=mock.calls.find(c=>c.includes('status'))
 assert.deepEqual(statusCall?.slice(0,HARDENED_PREFIX.length),HARDENED_PREFIX)
 const logCall=mock.calls.find(c=>c.includes('log'))
 assert.deepEqual(logCall?.slice(0,HARDENED_PREFIX.length),HARDENED_PREFIX)

 const winPushMock=makeMockGit(baseHandlers({
  [`${HOOKS_WIN32} push`]:{stdout:`*\t${SHA_A}:refs/heads/main\t[new branch]\n`,stderr:'',code:0},
 }))
 await executeGitPush(
  {project:'p1',expectedRepo:'octocat/hello-world',expectedBranch:'main',expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,platform:'win32',execGit:winPushMock.runner,locks:new Set()},
 )
 assert.deepEqual(winPushMock.calls.find(c=>c.includes('push')),buildPushArgs('main',SHA_A,'win32'))
})

test('preview lists changes, flags sensitive paths, truncates at 300, and updates blockedReason',async()=>{
 const sensitive=[
  '.env','sub/.env.local','.env.production','.env/foo.txt','sub/.ENV.LOCAL/bar','sub/.ENV.PRODUCTION',
  '.envrc','sub/.ENVRC','.git-credentials','home/.GIT-CREDENTIALS',
  '.ssh/config','home/.SSH/authorized_keys','.ssh/.env.example',
  '.aws/credentials','users/me/.AWS/config','a\\b\\.aws\\credentials',
  '.gnupg/pubring.kbx','dir/.GNUPG/trustdb.gpg',
  '.docker/config.json','home/dev/.DOCKER/Config.JSON','./.docker/./config.json',
  '.kube/config','home/dev/.KUBE/Config',
  'secrets/prod.json','app/SECRETS/db.yml','secrets/',
  'cert.pem','certs/server.PEM','private.key','certs/app.KEY','store.p12','certs/store.P12','cert.pfx','certs/cert.PFX',
  'id_rsa','keys/ID_RSA.PUB','id_ed25519','id_ed25519.pub','keys/ID_ED25519_work',
  'app.keystore','credentials.json','credentials-prod.json','secrets.yaml',
  '.npmrc','sub/.NPMRC','.netrc','sub/.NETRC','.pypirc','sub/.PYPIRC','a\\b\\.env',
 ]
 for(const p of sensitive)assert.equal(isSensitivePath(p),true,p)
 const safe=[
  '.env.example','sub/.ENV.EXAMPLE','.env.sample','sub/.env.sample','.env.template',
  'keyboard.ts','src/components/keyboard.ts',
  'docker/config.json','kube/config','.docker/Dockerfile','.kube/cache/item',
  'my-secrets/notes.md','src/index.ts','README.md','credentials.ts','mysecrets.json','key.txt',
 ]
 for(const p of safe)assert.equal(isSensitivePath(p),false,p)

 const preview=await previewGitPush('p1','/repo',{
  ...mockFs,
  execGit:makeMockGit(baseHandlers({
   [STATUS_KEY]:{
    stdout:'M  src/app.ts\0?? .env\0?? .env.example\0R  safe.txt\0.env.prod\0',
    stderr:'',
    code:0,
   },
   'rev-parse --verify --quiet refs/remotes/origin/main^{commit}':{stdout:`${SHA_A}\n`,stderr:'',code:0},
   'rev-list --count':{stdout:'0\n',stderr:'',code:0},
  })).runner,
 })
 assert.deepEqual(preview.changes,[
  {path:'src/app.ts',status:'M',sensitive:false},
  {path:'.env',status:'??',sensitive:true},
  {path:'.env.example',status:'??',sensitive:false},
  {path:'safe.txt',origPath:'.env.prod',status:'R',sensitive:true},
 ])
 assert.equal(preview.changesTruncated,false)
 assert.equal(preview.canPush,false)
 assert.equal(preview.blockedReason,'Commit your changes below, then push.')

 const cleanPreview=await previewGitPush('p1','/repo',{
  ...mockFs,
  execGit:makeMockGit(baseHandlers({
   'rev-parse --verify --quiet refs/remotes/origin/main^{commit}':{stdout:`${SHA_A}\n`,stderr:'',code:0},
   'rev-list --count':{stdout:'0\n',stderr:'',code:0},
  })).runner,
 })
 assert.deepEqual(cleanPreview.changes,[])
 assert.equal(cleanPreview.changesTruncated,false)
 assert.equal(cleanPreview.blockedReason,'Already up to date with origin/main. Commit changes locally before pushing.')

 const many=Array.from({length:305},(_,i)=>`?? f${i}.txt`).join('\0')+'\0'
 const truncated=await previewGitPush('p1','/repo',{
  ...mockFs,
  execGit:makeMockGit(baseHandlers({
   [STATUS_KEY]:{stdout:many,stderr:'',code:0},
  })).runner,
 })
 assert.equal(truncated.uncommitted.total,305)
 assert.equal(truncated.changes.length,300)
 assert.equal(truncated.changesTruncated,true)
})

test('executeGitCommit validates inputs, guards, and commits only selected files without hooks',async()=>{
 const status='M  src/a.ts\0?? src/b.ts\0?? .env\0UU conflict.ts\0'
 const rejectCases:[GitCommitRequest,RegExp,Partial<GitPushDeps>?][]=[
  [{project:'p1',message:'msg',files:['src/a.ts'],expectedSha:SHA_A,confirmed:false},/confirmation/i],
  [{project:'p1',message:'   \r\n  ',files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},/1 and 500/i],
  [{project:'p1',message:'x'.repeat(501),files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},/1 and 500/i],
  [{project:'p1',message:'bad\0msg',files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},/invalid/i],
  [{project:'p1',message:'msg',files:[],expectedSha:SHA_A,confirmed:true},/at least one file/i],
  [{project:'p1',message:'msg',files:['unknown.ts'],expectedSha:SHA_A,confirmed:true},/not in the current list/i],
  [{project:'p1',message:'msg',files:['.env'],expectedSha:SHA_A,confirmed:true},/Secret-like/i],
  [{project:'p1',message:'msg',files:['conflict.ts'],expectedSha:SHA_A,confirmed:true},/conflicts/i],
  [{project:'p1',message:'msg',files:['src/a.ts'],expectedSha:SHA_B,confirmed:true},/changed since preview/i],
  [{project:'p1',message:'msg',files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},/active runs/i,{isManagedWorkActive:()=>true}],
  [{project:'p1',message:'msg',files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},/already in progress/i,{locks:new Set(['project:p1'])}],
 ]
 for(const [req,pattern,extra] of rejectCases){
  const mock=makeMockGit(baseHandlers({
   [STATUS_KEY]:{stdout:status,stderr:'',code:0},
  }))
  await assert.rejects(
   ()=>executeGitCommit(req,'/repo',{...mockFs,execGit:mock.runner,locks:new Set<string>(),...extra}),
   pattern,
  )
  assert.equal(mock.calls.some(c=>c.includes('add')||c.includes('commit')||c.includes('push')),false)
 }

 const mock=makeMockGit(baseHandlers({
  [STATUS_KEY]:{stdout:'M  src/a.ts\0?? src/b.ts\0?? .env\0',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs add`]:{stdout:'',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs commit`]:{stdout:'',stderr:'',code:0},
  'rev-parse HEAD':{stdout:`${SHA_B}\n`,stderr:'',code:0},
 }))
 const res=await executeGitCommit(
  {project:'p1',message:'  feat: add\r\nthings  ',files:['src/a.ts','src/b.ts'],expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,execGit:mock.runner,locks:new Set()},
 )
 assert.deepEqual(res,{
  ok:true,
  sha:SHA_B,
  shortSha:SHA_B.slice(0,7),
  summary:`Committed 2 files as ${SHA_B.slice(0,7)}.`,
 })
 const addIdx=mock.calls.findIndex(c=>c.includes('add'))
 const commitIdx=mock.calls.findIndex(c=>c.includes('commit'))
 const revIdx=mock.calls.findIndex(c=>c.join(' ')==='rev-parse HEAD')
 assert.ok(addIdx>=0&&commitIdx>addIdx&&revIdx>commitIdx)
 assert.deepEqual(mock.calls[addIdx],[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  '--literal-pathspecs',
  'add','-A','--',
  'src/a.ts','src/b.ts',
 ])
 assert.deepEqual(mock.calls[commitIdx],[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  '--literal-pathspecs',
  'commit','--no-verify','--only','-m','feat: add\nthings','--',
  'src/a.ts','src/b.ts',
 ])
 assert.equal(mock.calls.some(c=>c.includes('push')),false)

 const winMock=makeMockGit(baseHandlers({
  [STATUS_KEY]:{stdout:'M  src/a.ts\0',stderr:'',code:0},
  [`${HOOKS_WIN32} --literal-pathspecs add`]:{stdout:'',stderr:'',code:0},
  [`${HOOKS_WIN32} --literal-pathspecs commit`]:{stdout:'',stderr:'',code:0},
  'rev-parse HEAD':{stdout:`${SHA_B}\n`,stderr:'',code:0},
 }))
 await executeGitCommit(
  {project:'p1',message:'win commit',files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,platform:'win32',execGit:winMock.runner,locks:new Set()},
 )
 assert.ok(winMock.calls.some(c=>c.slice(0,8).join(' ')===HOOKS_WIN32&&c.includes('add')))
 assert.ok(winMock.calls.some(c=>c.slice(0,8).join(' ')===HOOKS_WIN32&&c.includes('commit')))

 const failMock=makeMockGit(baseHandlers({
  [STATUS_KEY]:{stdout:'M  src/a.ts\0',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs add`]:{stdout:'',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs commit`]:{
   stdout:'',
   stderr:'fatal: could not commit /Users/dev/secret/repo with ghp_secretToken123456',
   code:1,
  },
 }))
 await assert.rejects(
  ()=>executeGitCommit(
   {project:'p1',message:'fail',files:['src/a.ts'],expectedSha:SHA_A,confirmed:true},
   '/repo',
   {...mockFs,execGit:failMock.runner,locks:new Set()},
  ),
  err=>{
   assert.ok(err instanceof Error)
   assert.equal(err.message.includes('ghp_secretToken123456'),false)
   assert.equal(err.message.includes('/Users/dev'),false)
   return true
  },
 )
})

test('executeGitCommit stages both rename paths and enforces sensitive check on origPath',async()=>{
 const status=[
  'R  src/new.ts\0src/old.ts\0',
  'R  src/safe.txt\0.ssh/config\0',
  'R  secrets/out.txt\0src/in.txt\0',
  'C  src/copy.ts\0src/orig.ts\0',
  'C  src/copy-safe.ts\0.env\0',
 ].join('')

 const mock=makeMockGit(baseHandlers({
  [STATUS_KEY]:{stdout:status,stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs add`]:{stdout:'',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs commit`]:{stdout:'',stderr:'',code:0},
  'rev-parse HEAD':{stdout:`${SHA_B}\n`,stderr:'',code:0},
 }))
 const res=await executeGitCommit(
  {project:'p1',message:'rename file',files:['src/new.ts'],expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,execGit:mock.runner,locks:new Set()},
 )
 assert.equal(res.summary,`Committed 1 file as ${SHA_B.slice(0,7)}.`)
 assert.deepEqual(mock.calls.find(c=>c.includes('add')),[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  '--literal-pathspecs',
  'add','-A','--',
  'src/old.ts','src/new.ts',
 ])
 assert.deepEqual(mock.calls.find(c=>c.includes('commit')),[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  '--literal-pathspecs',
  'commit','--no-verify','--only','-m','rename file','--',
  'src/old.ts','src/new.ts',
 ])

 const copyMock=makeMockGit(baseHandlers({
  [STATUS_KEY]:{stdout:status,stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs add`]:{stdout:'',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs commit`]:{stdout:'',stderr:'',code:0},
  'rev-parse HEAD':{stdout:`${SHA_B}\n`,stderr:'',code:0},
 }))
 await executeGitCommit(
  {project:'p1',message:'copy file',files:['src/copy.ts'],expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,execGit:copyMock.runner,locks:new Set()},
 )
 assert.deepEqual(copyMock.calls.find(c=>c.includes('add')),[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  '--literal-pathspecs',
  'add','-A','--',
  'src/copy.ts',
 ])

 const dupMock=makeMockGit(baseHandlers({
  [STATUS_KEY]:{stdout:'R  src/new.ts\0src/old.ts\0?? src/old.ts\0',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs add`]:{stdout:'',stderr:'',code:0},
  [`${HOOKS_POSIX} --literal-pathspecs commit`]:{stdout:'',stderr:'',code:0},
  'rev-parse HEAD':{stdout:`${SHA_B}\n`,stderr:'',code:0},
 }))
 await executeGitCommit(
  {project:'p1',message:'rename with recreated old',files:['src/new.ts','src/old.ts'],expectedSha:SHA_A,confirmed:true},
  '/repo',
  {...mockFs,execGit:dupMock.runner,locks:new Set()},
 )
 assert.deepEqual(dupMock.calls.find(c=>c.includes('add')),[
  ...HARDENED_PREFIX,
  '-c','core.hooksPath=/dev/null',
  '--literal-pathspecs',
  'add','-A','--',
  'src/old.ts','src/new.ts',
 ])

 for(const blocked of ['src/safe.txt','secrets/out.txt','src/copy-safe.ts']){
  const blockedMock=makeMockGit(baseHandlers({
   [STATUS_KEY]:{stdout:status,stderr:'',code:0},
  }))
  await assert.rejects(
   ()=>executeGitCommit(
    {project:'p1',message:'blocked',files:[blocked],expectedSha:SHA_A,confirmed:true},
    '/repo',
    {...mockFs,execGit:blockedMock.runner,locks:new Set()},
   ),
   /Secret-like/i,
  )
  assert.equal(blockedMock.calls.some(c=>c.includes('add')||c.includes('commit')),false)
 }
})

test('end-to-end local git fake transport pushes only committed HEAD and rejects non-fast-forward',async()=>{
 const root=await mkdtemp(join(tmpdir(),'orkestra-gitpush-'))
 const bareDir=join(root,'origin.git')
 const workDir=join(root,'work')
 const otherDir=join(root,'other')
 const fakeRemoteUrl='https://github.com/octocat/fake-repo.git'
 const bareUrl=pathToFileURL(bareDir).href

 try{
  await runRealGit(root,['-c','init.defaultBranch=main','init','--bare',bareDir])
  await runRealGit(bareDir,['symbolic-ref','HEAD','refs/heads/main'])
  await runRealGit(root,['-c','init.defaultBranch=main','init',workDir])
  await runRealGit(workDir,['symbolic-ref','HEAD','refs/heads/main'])
  await runRealGit(workDir,['config','user.name','Test User'])
  await runRealGit(workDir,['config','user.email','test@example.com'])
  await runRealGit(workDir,['remote','add','origin',fakeRemoteUrl])

  await writeFile(join(workDir,'committed.txt'),'hello v1\n','utf8')
  await runRealGit(workDir,['add','committed.txt'])
  await runRealGit(workDir,['commit','-m','Initial committed change'])
  const headSha=(await runRealGit(workDir,['rev-parse','HEAD'])).trim()

  // Local unstaged edit + untracked file must be reported in preview and excluded from push.
  await writeFile(join(workDir,'committed.txt'),'hello v2 unstaged\n','utf8')
  await writeFile(join(workDir,'untracked.txt'),'stay local\n','utf8')

  // Redirect ONLY the push call to the local bare repo (zero network access).
  const fakeTransportRunner:GitRunner=(args,opts)=>{
   const nextArgs=args.includes('push')
    ?['-c',`url.${bareUrl}.insteadOf=${fakeRemoteUrl}`,...args]
    :args
   return defaultGitRunner(nextArgs,opts)
  }

  const preview=await previewGitPush('proj-local',workDir,{
   execGit:fakeTransportRunner,
   isManagedWorkActive:()=>false,
  })
  assert.equal(preview.repo,'octocat/fake-repo')
  assert.equal(preview.branch,'main')
  assert.equal(preview.headSha,headSha)
  assert.equal(preview.isFirstPush,true)
  assert.equal(preview.commitsToPush,1)
  assert.equal(preview.uncommitted.total,2)
  assert.equal(preview.uncommitted.unstaged,1)
  assert.equal(preview.uncommitted.untracked,1)
  assert.equal(preview.canPush,true)

  const pushed=await executeGitPush(
   {
    project:'proj-local',
    expectedRepo:preview.repo,
    expectedBranch:preview.branch,
    expectedSha:preview.headSha,
    confirmed:true,
   },
   workDir,
   {execGit:fakeTransportRunner,isManagedWorkActive:()=>false,locks:new Set()},
  )
  assert.equal(pushed.status,'created')
  assert.equal(pushed.commitUrl,`https://github.com/octocat/fake-repo/commit/${headSha}`)

  const remoteSha=(await runRealGit(bareDir,['rev-parse','refs/heads/main'])).trim()
  assert.equal(remoteSha,headSha)
  const tree=(await runRealGit(bareDir,['ls-tree','--name-only','refs/heads/main'])).trim().split('\n')
  assert.deepEqual(tree,['committed.txt'])
  const tags=(await runRealGit(bareDir,['tag','-l'])).trim()
  assert.equal(tags,'')

  // Advance bare remote independently, then confirm non-force push rejects safely.
  await runRealGit(root,['clone',bareDir,otherDir])
  await runRealGit(otherDir,['config','user.name','Other User'])
  await runRealGit(otherDir,['config','user.email','other@example.com'])
  await writeFile(join(otherDir,'remote.txt'),'from remote\n','utf8')
  await runRealGit(otherDir,['add','remote.txt'])
  await runRealGit(otherDir,['commit','-m','Remote commit'])
  await runRealGit(otherDir,['push','origin','main'])

  await assert.rejects(
   ()=>executeGitPush(
    {
     project:'proj-local',
     expectedRepo:preview.repo,
     expectedBranch:preview.branch,
     expectedSha:headSha,
     confirmed:true,
    },
    workDir,
    {execGit:fakeTransportRunner,isManagedWorkActive:()=>false,locks:new Set()},
   ),
   /force push is disabled/i,
  )
 }finally{
  await rm(root,{recursive:true,force:true})
 }
})
