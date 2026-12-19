import {lstat,readdir,realpath,stat} from 'node:fs/promises'
import {posix,win32} from 'node:path'
import {allowed,canBrowsePath,isAbsoluteLocalPath,isUncPath,overlaps} from './platform'
import type {Project} from './types'

export const MAX_FOLDER_ENTRIES=200
export const MAX_SCAN_ENTRIES=1000
export const MAX_VOLUMES=32
const MAX_PATH_CHARS=1500
const CTRL_RE=/[\x00-\x1f\x7f]/

export type FolderRoot={
 label:string
 path:string
 kind:'home'|'volume'|'drive'|'root'
}
export type FolderEntry={
 name:string
 path:string
}
export type ExistingProjectMatch={
 id:string
 name:string
}
export type BrowseFolderResult={
 path:string
 parent:string|null
 roots:FolderRoot[]
 entries:FolderEntry[]
 truncated:boolean
 canSelect:boolean
 blockedReason?:string
 existingProject?:ExistingProjectMatch
 overlapsProject?:ExistingProjectMatch
 suggestedName:string
 nativePickerAvailable:boolean
}
export type ValidatedProjectPath={
 path:string
 name:string
 existingProject?:ExistingProjectMatch
 overlapsProject?:ExistingProjectMatch
}

type ProjectRef=Pick<Project,'id'|'name'|'path'>&{managed?:boolean}

function pathMod(platform:NodeJS.Platform=process.platform){
 return platform==='win32'?win32:posix
}

function normCompare(absPath:string,platform:NodeJS.Platform):string{
 const resolved=pathMod(platform).resolve(absPath)
 return platform==='win32'?resolved.toLowerCase():resolved
}

function suggestName(folderPath:string):string{
 const cleaned=folderPath.trim().replace(/[\\/]+$/,'')
 if(!cleaned)return ''
 const last=cleaned.split(/[\\/]+/).filter(Boolean).at(-1)||''
 if(/^[a-z]:$/i.test(last))return ''
 return last.slice(0,60)
}

function isDarwinOsAlias(resolvedInput:string,realPath:string,platform:NodeJS.Platform):boolean{
 if(platform!=='darwin')return false
 if(realPath==='/private'+resolvedInput){
  return (
   resolvedInput==='/tmp'||resolvedInput.startsWith('/tmp/')||
   resolvedInput==='/var'||resolvedInput==='/var/tmp'||resolvedInput.startsWith('/var/tmp/')||
   resolvedInput==='/var/folders'||resolvedInput.startsWith('/var/folders/')
  )
 }
 return false
}

function isCanonicalMatch(resolvedInput:string,realPath:string,platform:NodeJS.Platform):boolean{
 const a=normCompare(resolvedInput,platform)
 const b=normCompare(realPath,platform)
 if(a===b)return true
 return isDarwinOsAlias(resolvedInput,realPath,platform)
}

function isDarwinOsAliasLeaf(resolvedInput:string,platform:NodeJS.Platform):boolean{
 return platform==='darwin'&&(resolvedInput==='/tmp'||resolvedInput==='/var')
}

function blockedProjectReason(home:string,realPath:string,platform:NodeJS.Platform):string{
 const normHome=normCompare(home,platform)
 const normTarget=normCompare(realPath,platform)
 if(normTarget===normHome)return 'Choose a subfolder inside your home directory, not the home folder itself.'
 if(overlaps(normTarget,normHome,platform))return 'Choose a project subfolder, not a parent of your home directory or a system root.'
 const p=pathMod(platform)
 const resolved=p.resolve(realPath)
 if(platform==='win32'){
  if(resolved.slice(3)==='')return 'Choose a project subfolder inside the drive, not the drive root.'
 }else{
  if(resolved==='/')return 'Choose a project subfolder, not the filesystem root.'
  const parts=resolved.slice(1).split('/').filter(Boolean)
  if((parts[0]==='Volumes'||parts[0]==='mnt'||parts[0]==='media')&&parts.length<3){
   return 'Choose a project subfolder inside this volume, not the volume root.'
  }
  if((parts[0]==='tmp'||parts[0]==='var')&&parts.length<2){
   return 'Choose a project subfolder, not a system directory.'
  }
  if(parts[0]==='private'){
   return 'Choose a project subfolder inside this directory, not a system directory.'
  }
 }
 return 'Choose a safe project folder away from system, drive root, hidden, and settings directories.'
}

function expandInputPath(rawPath:unknown,home:string,platform:NodeJS.Platform):string{
 if(typeof rawPath!=='string')throw Error('Enter a valid folder path.')
 const trimmed=rawPath.trim()
 if(!trimmed||trimmed.length>MAX_PATH_CHARS||CTRL_RE.test(trimmed)){
  throw Error('Enter a valid folder path.')
 }
 if(isUncPath(trimmed)){
  throw Error('Network (UNC) and device paths are not allowed.')
 }
 const expanded=trimmed.replace(/^~(?=[\\/]|$)/,home)
 if(!isAbsoluteLocalPath(expanded,platform)){
  throw Error('Use an absolute local folder path.')
 }
 return pathMod(platform).resolve(expanded)
}

async function resolveSafeDirectory(
 rawPath:unknown,
 home:string,
 platform:NodeJS.Platform,
):Promise<string>{
 const resolvedInput=expandInputPath(rawPath,home,platform)
 const lst=await lstat(resolvedInput).catch(()=>{throw Error('Folder not found.')})
 if(lst.isSymbolicLink()&&!isDarwinOsAliasLeaf(resolvedInput,platform)){
  throw Error('Symbolic links are not allowed. Choose the real folder path.')
 }
 const realPath=await realpath(resolvedInput).catch(()=>{throw Error('Folder not found.')})
 if(!isCanonicalMatch(resolvedInput,realPath,platform)){
  throw Error('Symbolic link traversal is not allowed. Choose the real folder path.')
 }
 const st=await stat(realPath).catch(()=>{throw Error('Folder not found.')})
 if(!st.isDirectory())throw Error('Selected path is not a folder.')
 return realPath
}

function matchProjects(
 realPath:string,
 projects:readonly ProjectRef[],
 platform:NodeJS.Platform,
):{existingProject?:ExistingProjectMatch;overlapsProject?:ExistingProjectMatch}{
 const target=normCompare(realPath,platform)
 let overlapsProject:ExistingProjectMatch|undefined
 for(const p of projects){
  if(!p.path||!isAbsoluteLocalPath(p.path,platform))continue
  const candidate=normCompare(p.path,platform)
  if(candidate===target){
   return {existingProject:{id:p.id,name:p.name}}
  }
  if(!overlapsProject&&(overlaps(candidate,target,platform)||(p.managed!==true&&overlaps(target,candidate,platform)))){
   overlapsProject={id:p.id,name:p.name}
  }
 }
 return overlapsProject?{overlapsProject}:{}
}

function evaluateSelection(
 home:string,
 realPath:string,
 projects:readonly ProjectRef[],
 platform:NodeJS.Platform,
):{canSelect:boolean;blockedReason?:string;existingProject?:ExistingProjectMatch;overlapsProject?:ExistingProjectMatch}{
 const {existingProject,overlapsProject}=matchProjects(realPath,projects,platform)
 if(!allowed(home,realPath,platform)){
  return {canSelect:false,blockedReason:blockedProjectReason(home,realPath,platform)}
 }
 if(existingProject){
  return {canSelect:true,existingProject}
 }
 if(overlapsProject){
  return {canSelect:false,overlapsProject,blockedReason:`This folder overlaps existing project "${overlapsProject.name}".`}
 }
 return {canSelect:true}
}

export async function validateProjectDirectory(
 rawPath:unknown,
 options:{
  home:string
  projects?:readonly ProjectRef[]
  allowExisting?:boolean
  platform?:NodeJS.Platform
 },
):Promise<ValidatedProjectPath>{
 const platform=options.platform??process.platform
 const projects=options.projects??[]
 const realHome=await realpath(options.home).catch(()=>options.home)
 const realPath=await resolveSafeDirectory(rawPath,realHome,platform)
 const evaluation=evaluateSelection(realHome,realPath,projects,platform)
 if(!evaluation.canSelect&&!evaluation.overlapsProject){
  throw Error(evaluation.blockedReason||'Choose a safe project folder.')
 }
 if(evaluation.overlapsProject&&!options.allowExisting){
  throw Error(evaluation.blockedReason||`This folder overlaps existing project "${evaluation.overlapsProject.name}".`)
 }
 return {
  path:realPath,
  name:suggestName(realPath),
  ...(evaluation.existingProject?{existingProject:evaluation.existingProject}:{}),
  ...(evaluation.overlapsProject?{overlapsProject:evaluation.overlapsProject}:{}),
 }
}

async function scanVolumeDir(
 dirPath:string,
 kind:'volume'|'root',
 limit:number,
 platform:NodeJS.Platform,
):Promise<FolderRoot[]>{
 const p=pathMod(platform)
 const out:FolderRoot[]=[]
 const lst=await lstat(dirPath).catch(()=>null)
 if(!lst||lst.isSymbolicLink()||!lst.isDirectory())return out
 const entries=await readdir(dirPath,{withFileTypes:true}).catch(()=>[])
 const names:string[]=[]
 for(const entry of entries){
  if(names.length>=MAX_SCAN_ENTRIES)break
  if(entry.name.startsWith('.'))continue
  if(entry.isSymbolicLink()||!entry.isDirectory())continue
  names.push(entry.name)
 }
 names.sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'}))
 for(const name of names){
  if(out.length>=limit)break
  const candidate=p.join(dirPath,name)
  const st=await lstat(candidate).catch(()=>null)
  if(!st||st.isSymbolicLink()||!st.isDirectory())continue
  const real=await realpath(candidate).catch(()=>null)
  if(!real)continue
  if(!isCanonicalMatch(p.resolve(candidate),real,platform))continue
  out.push({label:name,path:real,kind})
 }
 return out
}

export async function listRoots(options:{
 home:string
 platform?:NodeJS.Platform
 volumesDir?:string
 drives?:readonly string[]
}):Promise<FolderRoot[]>{
 const platform=options.platform??process.platform
 const roots:FolderRoot[]=[]
 const realHome=await realpath(options.home).catch(()=>options.home)
 if(isAbsoluteLocalPath(realHome,platform)){
  const st=await stat(realHome).catch(()=>null)
  if(st?.isDirectory())roots.push({label:'Home',path:realHome,kind:'home'})
 }
 if(platform==='darwin'){
  const volumesDir=options.volumesDir??'/Volumes'
  const vStat=await lstat(volumesDir).catch(()=>null)
  if(vStat&&!vStat.isSymbolicLink()&&vStat.isDirectory()){
   const realVolumes=await realpath(volumesDir).catch(()=>volumesDir)
   roots.push({label:'Volumes',path:realVolumes,kind:'root'})
   const mounted=await scanVolumeDir(realVolumes,'volume',MAX_VOLUMES,platform)
   roots.push(...mounted)
  }
 }else if(platform==='win32'){
  const candidates=options.drives??Array.from({length:24},(_,i)=>`${String.fromCharCode(67+i)}:\\`)
  for(const drive of candidates){
   if(roots.length>=MAX_VOLUMES+1)break
   if(!/^[a-zA-Z]:\\$/.test(drive))continue
   const st=await stat(drive).catch(()=>null)
   if(st?.isDirectory())roots.push({label:drive,path:drive,kind:'drive'})
  }
 }else{
  const mountDirs=options.volumesDir?[options.volumesDir]:['/mnt','/media']
  for(const dir of mountDirs){
   if(roots.length>=MAX_VOLUMES+1)break
   const mounted=await scanVolumeDir(dir,'volume',Math.max(1,MAX_VOLUMES-roots.length+1),platform)
   roots.push(...mounted)
  }
  roots.push({label:'/',path:'/',kind:'root'})
 }
 return roots
}

function shouldShowChild(
 home:string,
 parentReal:string,
 childName:string,
 platform:NodeJS.Platform,
):boolean{
 if(!childName||childName==='.'||childName==='..'||childName.startsWith('.'))return false
 const p=pathMod(platform)
 const childPath=p.join(parentReal,childName)
 const normHome=normCompare(home,platform)
 const normParent=normCompare(parentReal,platform)
 const normHomeParent=normCompare(p.dirname(home),platform)
 // When viewing the direct parent of home (e.g. /Users, /home, C:\Users), expose only the current user's home folder.
 if(normParent===normHomeParent&&normCompare(childPath,platform)!==normHome){
  return false
 }
 // Keep /private and /var narrowly scoped to safe browse directories.
 if(platform!=='win32'){
  const lowerParent=parentReal.toLowerCase()
  const lowerName=childName.toLowerCase()
  if(lowerParent==='/private')return lowerName==='tmp'||lowerName==='var'
  if(lowerParent==='/private/var'||lowerParent==='/var')return lowerName==='tmp'||lowerName==='folders'
 }
 return canBrowsePath(home,childPath,platform)
}

export async function listDeviceFolders(
 rawPath:unknown,
 options:{
  home:string
  projects?:readonly ProjectRef[]
  nativePickerAvailable?:boolean
  platform?:NodeJS.Platform
  volumesDir?:string
  drives?:readonly string[]
  maxEntries?:number
 },
):Promise<BrowseFolderResult>{
 const platform=options.platform??process.platform
 const p=pathMod(platform)
 const projects=options.projects??[]
 const maxEntries=Math.max(1,Math.min(MAX_FOLDER_ENTRIES,Math.trunc(options.maxEntries??MAX_FOLDER_ENTRIES)))
 const realHome=await realpath(options.home).catch(()=>options.home)
 const requested=rawPath===undefined||rawPath===null||(typeof rawPath==='string'&&!rawPath.trim())
  ?realHome
  :rawPath
 const currentPath=await resolveSafeDirectory(requested,realHome,platform)
 if(!canBrowsePath(realHome,currentPath,platform)){
  throw Error('This system or settings folder cannot be browsed.')
 }

 const dirEntries=await readdir(currentPath,{withFileTypes:true}).catch(()=>{
  throw Error('Unable to read this folder. Check permissions and try again.')
 })
 const candidates:string[]=[]
 let sawMore=false
 for(const entry of dirEntries){
  if(entry.isSymbolicLink()||!entry.isDirectory())continue
  if(!shouldShowChild(realHome,currentPath,entry.name,platform))continue
  if(candidates.length>=MAX_SCAN_ENTRIES){
   sawMore=true
   break
  }
  candidates.push(entry.name)
 }
 candidates.sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'}))

 const entries:FolderEntry[]=[]
 let truncated=sawMore
 for(const name of candidates){
  if(entries.length>=maxEntries){
   truncated=true
   break
  }
  const childPath=p.join(currentPath,name)
  const lst=await lstat(childPath).catch(()=>null)
  if(!lst||lst.isSymbolicLink()||!lst.isDirectory())continue
  const realChild=await realpath(childPath).catch(()=>null)
  if(!realChild)continue
  if(!isCanonicalMatch(p.resolve(childPath),realChild,platform))continue
  if(!canBrowsePath(realHome,realChild,platform))continue
  entries.push({name,path:realChild})
 }

 const parentCandidate=p.dirname(currentPath)
 const hasParent=normCompare(parentCandidate,platform)!==normCompare(currentPath,platform)&&canBrowsePath(realHome,parentCandidate,platform)
 const parent=hasParent?parentCandidate:null

 const roots=await listRoots({
  home:realHome,
  platform,
  volumesDir:options.volumesDir,
  drives:options.drives,
 })
 const selection=evaluateSelection(realHome,currentPath,projects,platform)

 return {
  path:currentPath,
  parent,
  roots,
  entries,
  truncated,
  canSelect:selection.canSelect,
  ...(selection.blockedReason?{blockedReason:selection.blockedReason}:{}),
  ...(selection.existingProject?{existingProject:selection.existingProject}:{}),
  ...(selection.overlapsProject?{overlapsProject:selection.overlapsProject}:{}),
  suggestedName:suggestName(currentPath),
  nativePickerAvailable:options.nativePickerAvailable===true,
 }
}