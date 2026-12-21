// Server-side persistence and path-safe resolution for per-session uploaded images.
import {randomUUID} from 'node:crypto'
import {lstat,mkdir,realpath,writeFile} from 'node:fs/promises'
import {join,resolve,sep} from 'node:path'
import {
 MAX_IMAGE_BYTES,
 MAX_IMAGE_MB,
 MIME_TO_EXT,
 attachmentUrl,
 isAllowedImageMime,
 isSafeUploadFilename,
 isSafeUuid,
 normalizeMime,
 sanitizeImageName,
 sniffImageMime,
 validateAttachmentMeta,
 type PromptImage,
} from './attachments'
import type {Attachment} from './types'

export function uploadsDirFor(dataDir:string,sessionId:string):string{
 if(!isSafeUuid(sessionId))throw Error('Invalid session ID.')
 return join(resolve(dataDir),'sessions',sessionId.toLowerCase(),'uploads')
}

export async function verifiedUploadsDir(dataDir:string,sessionId:string):Promise<string|null>{
 if(!isSafeUuid(sessionId))return null
 const sid=sessionId.toLowerCase()
 const baseDir=resolve(dataDir)
 const sessionsDir=join(baseDir,'sessions')
 const sessionDir=join(sessionsDir,sid)
 const dir=join(sessionDir,'uploads')
 try{
  const [realDataDir,sessionsSt,sessionSt,dirSt]=await Promise.all([
   realpath(baseDir),
   lstat(sessionsDir),
   lstat(sessionDir),
   lstat(dir),
  ])
  if(!sessionsSt.isDirectory()||sessionsSt.isSymbolicLink())return null
  if(!sessionSt.isDirectory()||sessionSt.isSymbolicLink())return null
  if(!dirSt.isDirectory()||dirSt.isSymbolicLink())return null
  const realDir=await realpath(dir)
  const expected=join(realDataDir,'sessions',sid,'uploads')
  if(realDir!==expected)return null
  return realDir
 }catch{
  return null
 }
}

export async function resolveUploadPath(dataDir:string,sessionId:string,filename:string):Promise<string|null>{
 if(!isSafeUuid(sessionId)||!isSafeUploadFilename(filename))return null
 const realDir=await verifiedUploadsDir(dataDir,sessionId)
 if(!realDir)return null
 const candidate=resolve(realDir,filename.toLowerCase())
 if(!candidate.startsWith(realDir+sep))return null
 try{
  const st=await lstat(candidate)
  if(!st.isFile()||st.isSymbolicLink())return null
  const realFile=await realpath(candidate)
  if(!realFile.startsWith(realDir+sep))return null
  return realFile
 }catch{
  return null
 }
}

export async function persistImageUpload(
 dataDir:string,
 sessionId:string,
 bytes:Uint8Array,
 declaredMime:string,
 rawName:string,
):Promise<Attachment>{
 if(!isSafeUuid(sessionId))throw Error('Invalid session ID.')
 const name=sanitizeImageName(rawName)
 if(!bytes||bytes.length===0)throw Error(`"${name}" is empty.`)
 if(bytes.length>MAX_IMAGE_BYTES)throw Error(`"${name}" exceeds the ${MAX_IMAGE_MB} MB limit.`)

 const normalized=normalizeMime(declaredMime)
 if(normalized&&normalized!=='application/octet-stream'&&!isAllowedImageMime(normalized)){
  throw Error(`"${name}" is not a supported image (PNG, JPEG, GIF, WebP).`)
 }
 const sniffed=sniffImageMime(bytes)
 if(!sniffed){
  throw Error(`"${name}" is not a valid PNG, JPEG, GIF, or WebP image.`)
 }
 if(normalized&&normalized!=='application/octet-stream'&&normalized!==sniffed){
  throw Error(`"${name}" file content does not match its declared type (${normalized}).`)
 }

 const ext=MIME_TO_EXT[sniffed]
 const id=randomUUID()
 const sid=sessionId.toLowerCase()
 const rootDir=resolve(dataDir)
 const sessionsDir=join(rootDir,'sessions')
 const sessionDir=join(sessionsDir,sid)
 const dir=join(sessionDir,'uploads')
 for(const seg of [sessionsDir,sessionDir,dir]){
  const st=await lstat(seg).catch(()=>null)
  if(st&&(!st.isDirectory()||st.isSymbolicLink()))throw Error('Invalid upload destination.')
  if(!st){
   await mkdir(seg,{mode:0o700}).catch(err=>{
    if((err as NodeJS.ErrnoException)?.code!=='EEXIST')throw err
   })
  }
 }
 const realDir=await verifiedUploadsDir(rootDir,sid)
 if(!realDir)throw Error('Invalid upload destination.')
 const target=resolve(realDir,`${id}.${ext}`)
 if(!target.startsWith(realDir+sep))throw Error('Invalid upload destination.')
 await writeFile(target,bytes,{mode:0o600,flag:'wx'})

 return {
  id,
  name,
  mime:sniffed,
  ext,
  size:bytes.length,
  url:attachmentUrl(sessionId.toLowerCase(),id,ext),
 }
}

export async function resolveMessageAttachments(
 dataDir:string,
 sessionId:string,
 rawList:unknown,
):Promise<{items:Attachment[];paths:PromptImage[];uploadDir?:string}>{
 if(rawList===undefined||rawList===null)return {items:[],paths:[]}
 if(!Array.isArray(rawList))throw Error('Invalid attachments list.')
 if(rawList.length===0)return {items:[],paths:[]}
 if(!isSafeUuid(sessionId))throw Error('Invalid session ID.')

 const sid=sessionId.toLowerCase()
 const seen=new Set<string>()
 const items:Attachment[]=[]
 const paths:PromptImage[]=[]
 for(const raw of rawList){
  const meta=validateAttachmentMeta(raw)
  if(!meta)throw Error('Invalid image attachment metadata.')
  if(seen.has(meta.id))continue
  seen.add(meta.id)
  const filename=`${meta.id}.${meta.ext}`
  const realPath=await resolveUploadPath(dataDir,sid,filename)
  if(!realPath)throw Error(`Attached image "${meta.name}" could not be found in this session.`)
  const st=await lstat(realPath).catch(()=>null)
  if(!st||!st.isFile()||st.isSymbolicLink()||st.size<=0||st.size>MAX_IMAGE_BYTES){
   throw Error(`Attached image "${meta.name}" is missing or invalid.`)
  }
  items.push({
   id:meta.id,
   name:meta.name,
   mime:meta.mime,
   ext:meta.ext,
   size:st.size,
   url:attachmentUrl(sid,meta.id,meta.ext),
  })
  paths.push({path:realPath,name:meta.name})
 }
 const uploadDir=items.length>0?(await verifiedUploadsDir(dataDir,sid)??undefined):undefined
 return {items,paths,uploadDir}
}
