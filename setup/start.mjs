import {spawn,spawnSync} from 'node:child_process'
import {existsSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import {connect} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('../',import.meta.url)))
if(parseInt(process.versions.node)<24)throw Error('Install Node.js 24 LTS from https://nodejs.org/')
process.env.NEXT_TELEMETRY_DISABLED='1'
const win=process.platform==='win32'
const port=Number(process.env.PORT||4317),url='http://127.0.0.1:'+port
const busy=await new Promise(resolve=>{
 const client=connect(port,'127.0.0.1',()=>{client.destroy();resolve(true)})
 client.once('error',()=>resolve(false))
})
if(busy&&!process.argv.includes('--prepare')){console.log('Port already in use. If Studio is running, open '+url);process.exit(1)}
function npm(...args){
 const r=spawnSync('npm',args,{shell:win,stdio:'inherit'})
 if(r.error)throw r.error
 if(r.status!==0)process.exit(r.status||1)
}
const hash=createHash('sha256').update(process.version+process.platform+process.arch).update(readFileSync('package-lock.json'))
const deps=hash.copy().digest('hex')
const matches=(p,v)=>existsSync(p)&&readFileSync(p,'utf8')===v
if(!matches('node_modules/.studio-deps',deps)||!existsSync('node_modules/tsx/package.json')){
 npm('ci','--no-fund','--no-audit')
 writeFileSync('node_modules/.studio-deps',deps)
}
await import('./install.mjs')
for(const dir of ['app','lib'])for(const f of readdirSync(dir).sort())hash.update(f).update(readFileSync(dir+'/'+f))
const build=hash.update(readFileSync('next.config.mjs')).digest('hex')
if(!matches('.next/studio-build',build)||!existsSync('.next/BUILD_ID')){
 npm('run','build')
 writeFileSync('.next/studio-build',build)
}
if(process.argv.includes('--prepare'))process.exit(0)
const token=randomBytes(32).toString('base64url')
const launchUrl=url+'/?token='+token
console.log('Starting Studio at '+url)
const child=spawn(process.execPath,['--import','tsx','server.ts'],{
 stdio:'inherit',
 env:{...process.env,ORKESTRA_STUDIO_TOKEN:token},
})
child.on('exit',code=>process.exit(code??1))
for(let i=0;i<90;i++){
 await delay(500)
 try{
  const res=await fetch(url+'/api/studio',{headers:{'x-orkestra':'1','cookie':'orkestra_auth='+token},signal:AbortSignal.timeout(2000)})
  if(!res.ok)continue
  if(win)spawnSync('rundll32.exe',['url.dll,FileProtocolHandler',launchUrl])
  else spawnSync('open',[launchUrl])
  break
 }catch{}
}
