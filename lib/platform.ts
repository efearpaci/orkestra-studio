import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,delimiter,isAbsolute,relative,posix,win32} from 'node:path'

export const windows=process.platform==='win32'
function locate(name:string,folder:string){
 const exe=windows?name+'.exe':name
 return [join(homedir(),folder),...(process.env.PATH||'').split(delimiter)]
  .filter(isAbsolute).map(dir=>join(dir,exe)).find(p=>existsSync(p))
}
export const agy=process.env.HELIUM_AGY||locate('agy','.gemini/bin')
export const claude=locate('claude','.local/bin')
export const codex=process.env.ORK_CODEX||['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'].find(p=>!windows&&existsSync(p))||locate('codex','.local/bin')
export const python=locate(windows?'python':'python3','.local/bin')||locate('py','.local/bin')

const CTRL_RE=/[\x00-\x1f\x7f]/
const SETTINGS_ROOTS=/^(library|appdata|application data|local settings|programdata|program files(?: \(x86\))?|windows|system32|syswow64|system|applications)$/i
const BLOCKED_SEG=/^(library|appdata|application data|local settings|\$recycle\.bin|system volume information|msocache|config\.msi)$/i
const POSIX_SYSTEM_ROOTS=/^(system|library|applications|bin|sbin|usr|etc|dev|proc|sys|boot|root|run|lib|lib32|lib64|libx32|snap|cores|network|lost\+found|users|home|windows|programdata|program files(?: \(x86\))?|system32|syswow64)$/i
const WIN_SYSTEM_ROOTS=/^(windows|system32|syswow64|program files(?: \(x86\))?|programdata|system volume information|\$recycle\.bin|\$winreagent|recovery|boot|efi|perflogs|config\.msi|msocache|onedrivetemp|windows\.old|users|documents and settings|application data|local settings|appdata|library|system|applications)$/i
const MOUNT_BLOCKED_ROOTS=/^(system|library|applications|windows|system32|syswow64|programdata|program files(?: \(x86\))?|users|home|etc|usr|bin|sbin|dev|proc|sys|boot|root|run|var|private|tmp|lib|lib64|cores|network|recovery|efi|perflogs|documents and settings|application data|local settings|appdata|\$recycle\.bin|system volume information|msocache|config\.msi)$/i
const OPT_BLOCKED=/^(homebrew|local|x11)$/i

function pathMod(platform:NodeJS.Platform=process.platform){
 return platform==='win32'?win32:posix
}

export function isUncPath(path:string):boolean{
 return /^(?:\\\\|\/\/)/.test(path)
}

export function isAbsoluteLocalPath(path:string,platform:NodeJS.Platform=process.platform):boolean{
 if(!path||CTRL_RE.test(path)||isUncPath(path))return false
 const p=pathMod(platform)
 if(!p.isAbsolute(path))return false
 if(platform==='win32')return /^[a-zA-Z]:[\\/]/.test(path)
 return path.startsWith('/')
}

function normCompare(absPath:string,platform:NodeJS.Platform):string{
 const resolved=pathMod(platform).resolve(absPath)
 return platform==='win32'?resolved.toLowerCase():resolved
}

function splitRootParts(absPath:string,platform:NodeJS.Platform):{root:string;parts:string[]}{
 const p=pathMod(platform)
 const resolved=p.resolve(absPath)
 if(platform==='win32'){
  const root=resolved.slice(0,3)
  const rest=resolved.slice(3)
  return {root,parts:rest?rest.split('\\').filter(Boolean):[]}
 }
 const rest=resolved.slice(1)
 return {root:'/',parts:rest?rest.split('/').filter(Boolean):[]}
}

export function overlaps(a:string,b:string,platform:NodeJS.Platform=process.platform){
 const p=pathMod(platform)
 if(!a||!b)return false
 const rel=p.relative(normCompare(a,platform),normCompare(b,platform))
 return !p.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+p.sep)
}

function hasBadSegment(parts:string[]):boolean{
 return parts.some(x=>!x||x==='.'||x==='..'||x.startsWith('.')||BLOCKED_SEG.test(x))
}

function allowedExternal(parts:string[],platform:NodeJS.Platform,forBrowse:boolean):boolean{
 if(parts.length===0)return forBrowse
 if(hasBadSegment(parts))return false
 const lower=parts.map(x=>x.toLowerCase())
 if(platform==='win32'){
  return !WIN_SYSTEM_ROOTS.test(lower[0])
 }
 if(lower[0]==='private'){
  if(forBrowse){
   if(lower.length===1)return true
   if(lower[1]==='tmp')return true
   if(lower[1]==='var')return lower.length===2||lower[2]==='tmp'||lower[2]==='folders'
   return false
  }
  if(lower.length>=3&&lower[1]==='tmp')return true
  if(lower.length>=4&&lower[1]==='var'&&lower[2]==='tmp')return true
  if(lower.length>=7&&lower[1]==='var'&&lower[2]==='folders')return true
  return false
 }
 if(lower[0]==='var'){
  if(forBrowse)return lower.length===1||lower[1]==='tmp'||lower[1]==='folders'
  if(lower.length>=3&&lower[1]==='tmp')return true
  if(lower.length>=6&&lower[1]==='folders')return true
  return false
 }
 if(lower[0]==='tmp'){
  return forBrowse?true:lower.length>=2
 }
 if(lower[0]==='volumes'||lower[0]==='mnt'||lower[0]==='media'){
  if(lower.length<3)return forBrowse
  return !MOUNT_BLOCKED_ROOTS.test(lower[2])
 }
 if(lower[0]==='opt'){
  if(lower.length<2)return forBrowse
  return !OPT_BLOCKED.test(lower[1])
 }
 return !POSIX_SYSTEM_ROOTS.test(lower[0])
}

export function allowed(home:string,path:string,platform:NodeJS.Platform=process.platform):boolean{
 if(!isAbsoluteLocalPath(home,platform)||!isAbsoluteLocalPath(path,platform))return false
 const p=pathMod(platform)
 const normHome=normCompare(home,platform)
 const normTarget=normCompare(path,platform)
 // Reject home itself and any ancestor of home (including /, /Users, /home, C:\, C:\Users).
 if(overlaps(normTarget,normHome,platform))return false
 if(overlaps(normHome,normTarget,platform)){
  const rel=p.relative(normHome,normTarget)
  if(!rel)return false
  const parts=rel.split(p.sep)
  if(parts.length<1||hasBadSegment(parts))return false
  return !SETTINGS_ROOTS.test(parts[0])
 }
 const {parts}=splitRootParts(p.resolve(path),platform)
 return allowedExternal(parts,platform,false)
}

export function canBrowsePath(home:string,path:string,platform:NodeJS.Platform=process.platform):boolean{
 if(!isAbsoluteLocalPath(home,platform)||!isAbsoluteLocalPath(path,platform))return false
 const p=pathMod(platform)
 const normHome=normCompare(home,platform)
 const normTarget=normCompare(path,platform)
 // Allow browsing home itself and ancestors of home (listing filters sibling user dirs).
 if(overlaps(normTarget,normHome,platform))return true
 if(overlaps(normHome,normTarget,platform)){
  const rel=p.relative(normHome,normTarget)
  if(!rel)return true
  const parts=rel.split(p.sep)
  if(parts.length<1||hasBadSegment(parts))return false
  return !SETTINGS_ROOTS.test(parts[0])
 }
 const {parts}=splitRootParts(p.resolve(path),platform)
 return allowedExternal(parts,platform,true)
}
