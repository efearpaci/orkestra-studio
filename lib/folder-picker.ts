import {execFile} from 'node:child_process'
import {win32} from 'node:path'

export const MAC_SCRIPT='POSIX path of (choose folder with prompt "Choose a project folder")'
export const WIN_SCRIPT="[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Choose a project folder'; $d.ShowNewFolderButton = $true; $f = $null; try { $f = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) } else { exit 2 } } finally { if ($f) { $f.Dispose() }; $d.Dispose() }"
export const DEFAULT_TIMEOUT_MS=120_000

export type PickResult={cancelled:true}|{cancelled:false;path:string}
export type PickerErrorCode='busy'|'disabled'|'unsupported'|'timeout'|'failed'

export class FolderPickerError extends Error{
 code:PickerErrorCode
 constructor(message:string,code:PickerErrorCode){
  super(message)
  this.name='FolderPickerError'
  this.code=code
 }
}

export type CommandSpec={file:string;args:string[]}
export type RunnerResult={stdout:string;stderr:string}
export type Runner=(spec:CommandSpec,timeoutMs:number)=>Promise<RunnerResult>
type RunnerError=Error&{code?:number|string|null;signal?:string|null;killed?:boolean;stdout?:string;stderr?:string}

export function pickerCommand(platform:NodeJS.Platform=process.platform,env:Partial<NodeJS.ProcessEnv>=process.env):CommandSpec|null{
 if(platform==='darwin')return {file:'/usr/bin/osascript',args:['-e',MAC_SCRIPT]}
 if(platform==='win32'){
  const candidate=env.SystemRoot||''
  const systemRoot=/^[a-zA-Z]:[\\/]/.test(candidate)&&!/[\x00-\x1f\x7f]/.test(candidate)?candidate:'C:\\Windows'
  return {
   file:win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
   args:['-NoProfile','-NonInteractive','-Sta','-Command',WIN_SCRIPT]
  }
 }
 return null
}

function normalizePickedPath(raw:string,platform:NodeJS.Platform){
 const stripped=raw.replace(/(?:\r?\n)+$/,'')
 if(!stripped||stripped.includes('\0')||/[\r\n]/.test(stripped))return ''
 if(platform==='win32'){
  if(stripped.length>3&&/[\\/]$/.test(stripped))return stripped.replace(/[\\/]+$/,'')
  return stripped
 }
 if(stripped.length>1&&stripped.endsWith('/'))return stripped.replace(/\/+$/,'')||'/'
 return stripped
}

function isMacCancel(err:RunnerError|undefined){
 const text=String(err?.stderr||'')+' '+String(err?.message||'')
 return /(?:^|\D)-128(?:\D|$)|user canceled|user cancelled/i.test(text)
}

function isWinCancel(err:RunnerError|undefined){
 return err?.code===2||err?.code==='2'
}

function isTimeout(err:RunnerError|undefined){
 return err?.killed===true||err?.code==='ETIMEDOUT'||err?.signal==='SIGTERM'||err?.signal==='SIGKILL'
}

function defaultRunner(spec:CommandSpec,timeoutMs:number):Promise<RunnerResult>{
 return new Promise((resolve,reject)=>{
  execFile(
   spec.file,
   spec.args,
   {timeout:timeoutMs,killSignal:'SIGTERM',maxBuffer:16_384,windowsHide:true,encoding:'utf8'},
   (err,stdout,stderr)=>{
    if(err){
     reject(Object.assign(new Error(err.message),{
      code:err.code,
      signal:err.signal,
      killed:err.killed,
      stdout:String(stdout||''),
      stderr:String(stderr||'')
     }))
     return
    }
    resolve({stdout:String(stdout||''),stderr:String(stderr||'')})
   }
  )
 })
}

export function createFolderPicker(options:{
 platform?:NodeJS.Platform
 env?:Partial<NodeJS.ProcessEnv>
 timeoutMs?:number
 disabled?:boolean
 runner?:Runner
}={}){
 const platform=options.platform??process.platform
 const env=options.env??process.env
 const timeoutMs=options.timeoutMs??DEFAULT_TIMEOUT_MS
 const disabled=options.disabled===true
 const run=options.runner??defaultRunner
 let inFlight=false

 async function pick():Promise<PickResult>{
  if(disabled){
   throw new FolderPickerError('Native folder picker is disabled in test mode. Enter an absolute folder path manually.','disabled')
  }
  const spec=pickerCommand(platform,env)
  if(!spec){
   throw new FolderPickerError('Native folder picker is unavailable on this platform. Enter an absolute folder path manually.','unsupported')
  }
  if(inFlight){
   throw new FolderPickerError('A folder dialog is already open.','busy')
  }
  inFlight=true
  try{
   const {stdout}=await run(spec,timeoutMs)
   const path=normalizePickedPath(stdout,platform)
   if(!path)return {cancelled:true}
   return {cancelled:false,path}
  }catch(err){
   const e=err&&typeof err==='object'?err as RunnerError:undefined
   if(isTimeout(e)){
    throw new FolderPickerError('Folder selection timed out. Enter an absolute folder path manually.','timeout')
   }
   if(platform==='darwin'&&isMacCancel(e))return {cancelled:true}
   if(platform==='win32'&&isWinCancel(e))return {cancelled:true}
   throw new FolderPickerError('Could not open the native folder dialog. Enter an absolute folder path manually.','failed')
  }finally{
   inFlight=false
  }
 }

 return {
  pick,
  isInFlight:()=>inFlight
 }
}
