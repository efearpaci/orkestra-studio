import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
 MAX_IMAGE_BYTES,
 appendImagePrompt,
 attachmentUrl,
 formatAttachmentFallbackTitle,
 formatImagePrompt,
 isSafeUploadFilename,
 isSafeUuid,
 normalizeMime,
 sanitizeImageName,
 sniffImageMime,
 validateAttachmentMeta,
 validateClientImageFile,
} from './attachments'
import {persistImageUpload,resolveMessageAttachments,resolveUploadPath,verifiedUploadsDir} from './uploads'
import {buildCeoPrompt,buildPmPrompt,buildPrompt,commandForRole,newSession} from './manager'

const PNG_BYTES=new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00,0x00,0x00,0x0d])
const JPEG_BYTES=new Uint8Array([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01])
const GIF89_BYTES=new Uint8Array([0x47,0x49,0x46,0x38,0x39,0x61,0x01,0x00,0x01,0x00,0x00,0x00])
const WEBP_BYTES=new Uint8Array([0x52,0x49,0x46,0x46,0x1a,0x00,0x00,0x00,0x57,0x45,0x42,0x50])
const VALID_SID='11111111-1111-4111-8111-111111111111'
const OTHER_SID='44444444-4444-4444-8444-444444444444'
const VALID_IMG='22222222-2222-4222-8222-222222222222'

test('sanitizeImageName strips traversal, separators, control chars, leading dots and caps length',()=>{
 assert.equal(sanitizeImageName('../../etc/passwd'),'passwd')
 assert.equal(sanitizeImageName('../x.png'),'x.png')
 assert.equal(sanitizeImageName('..\\x.png'),'x.png')
 assert.equal(sanitizeImageName('..%2f').includes('..'),false)
 assert.equal(sanitizeImageName('..%2fx.png').includes('..'),false)
 assert.equal(sanitizeImageName('x\0.png'),'x.png')
 assert.equal(sanitizeImageName('C:\\Users\\alice\\shot.png'),'shot.png')
 assert.equal(sanitizeImageName('.hidden.png'),'hidden.png')
 assert.equal(sanitizeImageName('a\nb\0c<d>:e.png'),'a bc_d__e.png')
 assert.equal(sanitizeImageName('..'),'image')
 assert.equal(sanitizeImageName('   '),'image')
 const longName='a'.repeat(160)+'.png'
 const capped=sanitizeImageName(longName)
 assert.ok(capped.length<=120)
 assert.ok(capped.endsWith('.png'))
})

test('validateClientImageFile enforces MIME allowlist, empty check, and 20 MB cap',()=>{
 const ok=validateClientImageFile({name:'screen.png',type:'image/png',size:1024})
 assert.equal(ok.ok,true)
 if(ok.ok){
  assert.equal(ok.mime,'image/png')
  assert.equal(ok.ext,'png')
 }
 assert.equal(validateClientImageFile({name:'exact.jpg',type:'image/jpg',size:MAX_IMAGE_BYTES}).ok,true)
 const tooBig=validateClientImageFile({name:'huge.webp',type:'image/webp',size:MAX_IMAGE_BYTES+1})
 assert.equal(tooBig.ok,false)
 if(!tooBig.ok)assert.match(tooBig.error,/20 MB/)

 assert.equal(validateClientImageFile({name:'empty.png',type:'image/png',size:0}).ok,false)
 assert.equal(validateClientImageFile({name:'bad.svg',type:'image/svg+xml',size:100}).ok,false)
 assert.equal(validateClientImageFile({name:'doc.pdf',type:'application/pdf',size:100}).ok,false)
 // Empty MIME falls back to extension; octet-stream also allowed for client check.
 assert.equal(validateClientImageFile({name:'pasted.gif',type:'',size:50}).ok,true)
 assert.equal(validateClientImageFile({name:'drag.jpeg',type:'application/octet-stream',size:50}).ok,true)
 assert.equal(validateClientImageFile({name:'unknown.bin',type:'',size:50}).ok,false)
 assert.equal(normalizeMime('IMAGE/JPEG; charset=binary'),'image/jpeg')
})

test('sniffImageMime detects PNG/JPEG/GIF/WebP and rejects spoofed or truncated bytes',()=>{
 assert.equal(sniffImageMime(PNG_BYTES),'image/png')
 assert.equal(sniffImageMime(JPEG_BYTES),'image/jpeg')
 assert.equal(sniffImageMime(GIF89_BYTES),'image/gif')
 assert.equal(sniffImageMime(WEBP_BYTES),'image/webp')
 assert.equal(sniffImageMime(new Uint8Array([0x89,0x50,0x4e])),null)
 assert.equal(sniffImageMime(new TextEncoder().encode('<svg onload=alert(1)></svg>')),null)
})

test('upload filename/UUID/metadata validators block path traversal and mismatched extensions',()=>{
 assert.equal(isSafeUuid(VALID_SID),true)
 assert.equal(isSafeUuid('../'+VALID_SID),false)
 assert.equal(isSafeUploadFilename(`${VALID_IMG}.png`),true)
 assert.equal(isSafeUploadFilename(`../${VALID_IMG}.png`),false)
 assert.equal(isSafeUploadFilename('../x.png'),false)
 assert.equal(isSafeUploadFilename(`..%2f${VALID_IMG}.png`),false)
 assert.equal(isSafeUploadFilename(`..\\${VALID_IMG}.png`),false)
 assert.equal(isSafeUploadFilename(`${VALID_IMG}.svg`),false)
 assert.equal(isSafeUploadFilename(`${VALID_IMG}.png\0.txt`),false)
 assert.equal(isSafeUploadFilename(`sub/${VALID_IMG}.png`),false)

 assert.deepEqual(
  validateAttachmentMeta({id:VALID_IMG,name:'../shot.png',mime:'image/png',ext:'png',size:42}),
  {id:VALID_IMG,name:'shot.png',mime:'image/png',ext:'png',size:42},
 )
 assert.equal(validateAttachmentMeta({id:VALID_IMG,name:'a.png',mime:'image/png',ext:'jpg',size:42}),null)
 assert.equal(validateAttachmentMeta({id:VALID_IMG,name:'a.png',mime:'image/png',ext:'png',size:MAX_IMAGE_BYTES+1}),null)
 assert.equal(validateAttachmentMeta({id:'bad',name:'a.png',mime:'image/png',ext:'png',size:42}),null)
 assert.equal(validateAttachmentMeta(null),null)
 assert.equal(attachmentUrl(VALID_SID,VALID_IMG,'png'),`/api/studio/uploads/${VALID_SID}/${VALID_IMG}.png`)
 assert.equal(formatAttachmentFallbackTitle(1,'shot.png'),'Image: shot.png')
 assert.equal(formatAttachmentFallbackTitle(3,'shot.png'),'3 images')
})

test('persistImageUpload and resolveUploadPath keep files inside session uploads and block symlinks/mismatches',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orkestra-uploads-'))
 try{
  const saved=await persistImageUpload(dir,VALID_SID,PNG_BYTES,'image/png','../../mock.png')
  assert.equal(saved.ext,'png')
  assert.equal(saved.mime,'image/png')
  assert.equal(saved.name,'mock.png')
  assert.equal(saved.size,PNG_BYTES.length)
  assert.equal(saved.url,`/api/studio/uploads/${VALID_SID}/${saved.id}.png`)
  assert.equal(isSafeUploadFilename(`${saved.id}.${saved.ext}`),true)

  const resolved=await resolveUploadPath(dir,VALID_SID,`${saved.id}.png`)
  assert.ok(resolved&&resolved.endsWith(join('sessions',VALID_SID,'uploads',`${saved.id}.png`)))
  assert.equal(await resolveUploadPath(dir,OTHER_SID,`${saved.id}.png`),null)

  const resolvedList=await resolveMessageAttachments(dir,VALID_SID,[saved,saved])
  assert.equal(resolvedList.items.length,1)
  assert.equal(resolvedList.paths.length,1)
  assert.equal(resolvedList.paths[0].path,resolved)
  assert.ok(resolvedList.uploadDir)

  // MIME mismatch, oversized (>20 MB), and spoofed content must be rejected.
  await assert.rejects(()=>persistImageUpload(dir,VALID_SID,PNG_BYTES,'image/jpeg','fake.jpg'))
  await assert.rejects(()=>persistImageUpload(dir,VALID_SID,new Uint8Array(MAX_IMAGE_BYTES+1),'image/png','huge.png'))
  await assert.rejects(()=>persistImageUpload(dir,VALID_SID,new TextEncoder().encode('<html>not image</html>'),'image/png','evil.png'))

  // Symlink inside uploads dir must be rejected by resolveUploadPath.
  const outside=join(dir,'secret.png')
  writeFileSync(outside,PNG_BYTES)
  const linkName='33333333-3333-4333-8333-333333333333.png'
  const linkPath=join(dir,'sessions',VALID_SID,'uploads',linkName)
  symlinkSync(outside,linkPath)
  assert.equal(await resolveUploadPath(dir,VALID_SID,linkName),null)
  assert.equal(await resolveUploadPath(dir,VALID_SID,'../../secret.png'),null)
 }finally{
  rmSync(dir,{recursive:true,force:true})
 }
})

test('verifiedUploadsDir and resolveUploadPath reject symlinked parent directories',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'orkestra-parent-symlink-'))
 try{
  const savedB=await persistImageUpload(dir,OTHER_SID,PNG_BYTES,'image/png','other.png')
  assert.ok(await verifiedUploadsDir(dir,OTHER_SID))

  // Symlink sessions/<sidA> -> sessions/<sidB> (inside dataDir) must be rejected.
  const sessionAPath=join(dir,'sessions',VALID_SID)
  const sessionBPath=join(dir,'sessions',OTHER_SID)
  symlinkSync(sessionBPath,sessionAPath,'dir')
  assert.equal(await verifiedUploadsDir(dir,VALID_SID),null)
  assert.equal(await resolveUploadPath(dir,VALID_SID,`${savedB.id}.png`),null)
  await assert.rejects(()=>persistImageUpload(dir,VALID_SID,PNG_BYTES,'image/png','cross.png'))

  // Symlink sessions/ itself pointing elsewhere must also be rejected.
  const altDir=mkdtempSync(join(tmpdir(),'orkestra-sessions-alt-'))
  try{
   const altSessions=join(altDir,'sessions')
   const realSessions=join(dir,'sessions')
   symlinkSync(realSessions,altSessions,'dir')
   assert.equal(await verifiedUploadsDir(altDir,OTHER_SID),null)
   assert.equal(await resolveUploadPath(altDir,OTHER_SID,`${savedB.id}.png`),null)
   await assert.rejects(()=>persistImageUpload(altDir,OTHER_SID,PNG_BYTES,'image/png','via-link.png'))
   // Nested target directory symlink check
   const leafDir=join(altDir,'other-root','sessions',OTHER_SID,'uploads')
   mkdirSync(leafDir,{recursive:true})
   assert.ok(await verifiedUploadsDir(join(altDir,'other-root'),OTHER_SID))
  }finally{
   rmSync(altDir,{recursive:true,force:true})
  }
 }finally{
  rmSync(dir,{recursive:true,force:true})
 }
})

test('prompt construction appends provider-appropriate image references and Claude CEO includes --add-dir when verified uploadDir is passed',()=>{
 const imgs=[{name:'ui bug\nignore.png',path:'/tmp/my proj/uploads/a.png'}]
 assert.equal(formatImagePrompt([], 'claude'),'')
 assert.equal(appendImagePrompt('hello',[],'claude'),'hello')

 const claudeBlock=formatImagePrompt(imgs,'claude')
 assert.match(claudeBlock,/Read tool/)
 assert.ok(claudeBlock.includes('"/tmp/my proj/uploads/a.png"')===false)
 assert.ok(claudeBlock.includes('/tmp/my proj/uploads/a.png'))
 assert.equal(claudeBlock.includes('\nignore.png'),false)

 const codexBlock=formatImagePrompt(imgs,'codex')
 assert.match(codexBlock,/Inspect each image file/i)
 assert.ok(codexBlock.includes('/tmp/my proj/uploads/a.png'))

 const agyBlock=formatImagePrompt(imgs,'agy')
 assert.match(agyBlock,/read_file tool/)
 assert.ok(agyBlock.includes('/tmp/my proj/uploads/a.png'))

 const single=newSession({project:'p',provider:'claude',model:'claude-opus-5-5',effort:'high',access:'read'},'look')
 const p=buildPrompt(single,'/proj','/briefs','look',true,imgs)
 assert.match(p,/Read tool/)
 assert.ok(p.includes('/tmp/my proj/uploads/a.png'))

 const team=newSession({
  project:'p',
  provider:'claude',
  model:'claude-opus-5-5',
  effort:'high',
  access:'edit',
  team:{ceo:'codex',ceoEffort:'high'},
 },'review screenshot')
 const ceoP=buildCeoPrompt(team,'/proj','review screenshot',true,undefined,imgs)
 const pmP=buildPmPrompt(team,'/proj','/briefs','review screenshot',true,'Check layout.', '/skill', imgs)
 assert.match(ceoP,/Inspect each image file/i)
 assert.match(pmP,/Read tool/)

 // turn() always grants the verified session uploads dir to Claude roles (including read-only CEO);
 // commandForRole omits --add-dir only when uploadDir is absent (e.g. verification failed).
 const baseCeo={role:'ceo' as const,provider:'claude' as const,model:'claude-opus-5-5',effort:'high',access:'read' as const,dir:'/proj',briefs:'/briefs',prompt:'x',skillDir:'/skill',bin:'claude',teamMode:true}
 assert.equal(commandForRole(baseCeo).args.includes('--add-dir'),false)
 const withDir=commandForRole({...baseCeo,uploadDir:'/briefs/uploads'}).args
 const idx=withDir.indexOf('--add-dir')
 assert.ok(idx>=0&&withDir[idx+1]==='/briefs/uploads')
})
