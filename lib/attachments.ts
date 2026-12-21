// Shared image-attachment validation, sanitisation, path-safety, and prompt helpers.
// Pure TS (no Node-only imports) so both client (Chat.tsx) and server (uploads.ts, manager.ts, server.ts) share it.
import type {ImageExt,ImageMime,Provider} from './types'

export const MAX_IMAGE_MB=20
export const MAX_IMAGE_BYTES=MAX_IMAGE_MB*1024*1024
export const MAX_IMAGE_NAME_LEN=120
export const IMAGE_ACCEPT='image/png,image/jpeg,image/gif,image/webp'

export const MIME_TO_EXT:Record<ImageMime,ImageExt>={
 'image/png':'png',
 'image/jpeg':'jpg',
 'image/gif':'gif',
 'image/webp':'webp',
}

export const EXT_TO_MIME:Record<ImageExt,ImageMime>={
 png:'image/png',
 jpg:'image/jpeg',
 gif:'image/gif',
 webp:'image/webp',
}

const NAME_EXT_TO_MIME:Record<string,ImageMime>={
 png:'image/png',
 jpg:'image/jpeg',
 jpeg:'image/jpeg',
 gif:'image/gif',
 webp:'image/webp',
}

const UUID_RE=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const UPLOAD_FILENAME_RE=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(png|jpg|gif|webp)$/i
const CTRL_RE=/[\x00-\x1f\x7f]/g
const UNSAFE_NAME_RE=/[<>:"/\\|?*`]/g

export type PromptImage={path:string;name:string}

export function isSafeUuid(raw:unknown):raw is string{
 return typeof raw==='string'&&UUID_RE.test(raw)
}

export function isSafeUploadFilename(raw:unknown):raw is string{
 if(typeof raw!=='string')return false
 if(raw.includes('/')||raw.includes('\\')||raw.includes('\0')||raw.includes('..'))return false
 return UPLOAD_FILENAME_RE.test(raw)
}

export function normalizeMime(raw:unknown):string{
 if(typeof raw!=='string')return ''
 const base=raw.split(';')[0]?.trim().toLowerCase()||''
 return base==='image/jpg'?'image/jpeg':base
}

export function isAllowedImageMime(raw:unknown):raw is ImageMime{
 return raw==='image/png'||raw==='image/jpeg'||raw==='image/gif'||raw==='image/webp'
}

export function mimeFromFilename(raw:unknown):ImageMime|null{
 if(typeof raw!=='string')return null
 const trimmed=raw.trim()
 const dot=trimmed.lastIndexOf('.')
 if(dot<0||dot===trimmed.length-1)return null
 return NAME_EXT_TO_MIME[trimmed.slice(dot+1).toLowerCase()]??null
}

export function sanitizeImageName(raw:unknown):string{
 if(typeof raw!=='string')return 'image'
 const parts=raw.replace(/\0/g,'').split(/[/\\]/)
 let base=(parts[parts.length-1]||'')
  .replace(CTRL_RE,' ')
  .replace(UNSAFE_NAME_RE,'_')
  .replace(/\s+/g,' ')
  .trim()
  .replace(/^\.+/,'')
  .trim()
 if(!base||base==='.'||base==='..')return 'image'
 if(base.length<=MAX_IMAGE_NAME_LEN)return base
 const dot=base.lastIndexOf('.')
 if(dot>0&&dot<base.length-1){
  const ext=base.slice(dot)
  if(ext.length<=10){
   const stem=base.slice(0,MAX_IMAGE_NAME_LEN-ext.length).trimEnd()
   return stem?stem+ext:base.slice(0,MAX_IMAGE_NAME_LEN)
  }
 }
 return base.slice(0,MAX_IMAGE_NAME_LEN).trimEnd()||'image'
}

function formatSize(bytes:number):string{
 if(!Number.isFinite(bytes)||bytes<=0)return '0 B'
 if(bytes<1024)return `${Math.round(bytes)} B`
 if(bytes<1024*1024)return `${(bytes/1024).toFixed(bytes<10*1024?1:0)} KB`
 return `${(bytes/(1024*1024)).toFixed(1)} MB`
}

export function validateClientImageFile(file:{
 name?:unknown
 type?:unknown
 size?:unknown
}):{ok:true;name:string;mime:ImageMime;ext:ImageExt;size:number}|{ok:false;error:string}{
 const name=sanitizeImageName(file.name)
 const normalized=normalizeMime(file.type)
 let mime:ImageMime|null=isAllowedImageMime(normalized)?normalized:null
 if(!mime&&(!normalized||normalized==='application/octet-stream')){
  mime=mimeFromFilename(name)
 }
 if(!mime){
  return {ok:false,error:`"${name}" is not a supported image (PNG, JPEG, GIF, WebP).`}
 }
 const size=typeof file.size==='number'&&Number.isFinite(file.size)?file.size:NaN
 if(!Number.isFinite(size)||size<=0){
  return {ok:false,error:`"${name}" is empty or unreadable.`}
 }
 if(size>MAX_IMAGE_BYTES){
  return {ok:false,error:`"${name}" exceeds the ${MAX_IMAGE_MB} MB limit (${formatSize(size)}).`}
 }
 return {ok:true,name,mime,ext:MIME_TO_EXT[mime],size:Math.floor(size)}
}

export function sniffImageMime(bytes:Uint8Array):ImageMime|null{
 if(!bytes||bytes.length<12)return null
 // PNG: 89 50 4E 47 0D 0A 1A 0A
 if(
  bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47
  &&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a
 ){
  return 'image/png'
 }
 // JPEG: FF D8 FF
 if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff){
  return 'image/jpeg'
 }
 // GIF: GIF87a or GIF89a
 if(
  bytes[0]===0x47&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x38
  &&(bytes[4]===0x37||bytes[4]===0x39)&&bytes[5]===0x61
 ){
  return 'image/gif'
 }
 // WebP: RIFF <size> WEBP
 if(
  bytes[0]===0x52&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x46
  &&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50
 ){
  return 'image/webp'
 }
 return null
}

export function validateAttachmentMeta(raw:unknown):{id:string;name:string;mime:ImageMime;ext:ImageExt;size:number}|null{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
 if(Object.getPrototypeOf(raw)!==Object.prototype)return null
 const obj=raw as Record<string,unknown>
 if(!isSafeUuid(obj.id))return null
 const id=obj.id.toLowerCase()
 const mime=normalizeMime(obj.mime)
 if(!isAllowedImageMime(mime))return null
 const expectedExt=MIME_TO_EXT[mime]
 const rawExt=typeof obj.ext==='string'?obj.ext.trim().toLowerCase():''
 if(rawExt!==expectedExt)return null
 const size=obj.size
 if(typeof size!=='number'||!Number.isInteger(size)||size<=0||size>MAX_IMAGE_BYTES)return null
 const name=sanitizeImageName(obj.name)
 return {id,name,mime,ext:expectedExt,size}
}

export function attachmentUrl(sessionId:string,id:string,ext:ImageExt):string{
 return `/api/studio/uploads/${encodeURIComponent(sessionId)}/${encodeURIComponent(`${id}.${ext}`)}`
}

export function formatAttachmentFallbackTitle(count:number,firstName?:string):string{
 if(!Number.isFinite(count)||count<=0)return 'New chat'
 if(count===1){
  const safe=firstName?sanitizeImageName(firstName):''
  if(safe&&safe!=='image'){
   const titled=`Image: ${safe}`
   return titled.length<=60?titled:titled.slice(0,59)+'…'
  }
  return '1 image'
 }
 return `${Math.floor(count)} images`
}

export function formatImagePrompt(
 images:readonly PromptImage[]|undefined,
 provider:Provider,
):string{
 if(!images||images.length===0)return ''
 const instruction=provider==='claude'
  ?'Attached image(s) — view each image with your Read tool before answering:'
  :provider==='agy'
   ?'Attached image(s) — view each image with your read_file tool before answering:'
   :'Attached image(s) — inspect each image file at the absolute path below before answering:'
 const lines=images.map(img=>{
  const safeName=sanitizeImageName(img.name)
  const safePath=String(img.path??'').replace(CTRL_RE,'').trim()
  return `- "${safeName}": ${safePath}`
 })
 return [instruction,...lines].join('\n')
}

export function appendImagePrompt(
 prompt:string,
 images:readonly PromptImage[]|undefined,
 provider:Provider,
):string{
 const block=formatImagePrompt(images,provider)
 if(!block)return prompt
 return prompt?`${prompt}\n\n${block}`:block
}
