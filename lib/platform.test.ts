import test from 'node:test'
import assert from 'node:assert/strict'
import {dirname,join,resolve} from 'node:path'
import {allowed,canBrowsePath,isAbsoluteLocalPath,isUncPath,overlaps,windows} from './platform'

test('Native project paths and private directories',()=>{
 const home=windows?'C:\\Users\\User Name':process.platform==='darwin'?'/Users/User Name':'/home/User Name',direct=join(home,'My Project'),project=join(home,'My Documents','My Project')
 assert.ok(allowed(home,direct))
 assert.ok(allowed(home,join(home,'my.project')))
 assert.ok(allowed(home,project))
 assert.equal(allowed(home,home),false)
 assert.equal(allowed(home,dirname(home)),false)
 assert.equal(allowed(home,resolve('/')),false)
 for(const p of ['.config','.ssh','Library','APPDATA','Application Data','Local Settings','ProgramData','Program Files','Program Files (x86)','Windows','System32','System','Applications','..']){
  assert.equal(allowed(home,join(home,p)),false)
  if(p==='.config'||p==='Library'||p==='APPDATA'||p==='..')assert.equal(allowed(home,join(home,p,'stuff')),false)
 }
 assert.equal(allowed(home,join(home,'Projects','.hidden','app')),false)
 assert.equal(allowed(home+'2',project),false)
 assert.equal(overlaps(project,project+'2'),false)
 assert.ok(overlaps(project,project))
 assert.ok(overlaps(project,join(project,'src')))
 assert.equal(overlaps(join(project,'src'),project),false)
 assert.ok(overlaps(project,join(project,'src'))||overlaps(join(project,'src'),project))
 assert.ok(overlaps(home,direct))
 if(windows)assert.ok(overlaps(project.toUpperCase(),project))
})

test('Safe external folders outside home are allowed while roots and system paths stay blocked',()=>{
 // POSIX / macOS
 const macHome='/Users/alice'
 assert.ok(allowed(macHome,'/Volumes/WorkSSD/my-app','darwin'))
 assert.ok(allowed(macHome,'/Volumes/WorkSSD/code/my-app','darwin'))
 assert.ok(allowed(macHome,'/tmp/my-app','darwin'))
 assert.ok(allowed(macHome,'/private/tmp/my-app','darwin'))
 assert.ok(allowed(macHome,'/var/folders/ab/cdefgh/T/orkestra-ext-1','darwin'))
 assert.ok(allowed(macHome,'/private/var/folders/ab/cdefgh/T/orkestra-ext-1','darwin'))
 assert.ok(allowed(macHome,'/opt/projects/demo','darwin'))
 assert.ok(allowed('/home/alice','/mnt/data/repo','linux'))
 assert.ok(allowed('/home/alice','/media/usb/repo','linux'))

 for(const blocked of [
  '/',
  '/Users',
  '/Users/alice',
  '/Users/bob/project',
  '/Volumes',
  '/Volumes/WorkSSD',
  '/Volumes/WorkSSD/Library/data',
  '/Volumes/WorkSSD/System/core',
  '/Volumes/WorkSSD/Users/bob/app',
  '/Volumes/WorkSSD/.Trashes/item',
  '/mnt',
  '/mnt/data',
  '/media',
  '/media/usb',
  '/tmp',
  '/private',
  '/private/tmp',
  '/private/var',
  '/private/var/db/secret',
  '/private/var/folders/ab/cdefgh/T',
  '/var',
  '/var/folders/ab/cdefgh/T',
  '/etc',
  '/etc/ssh',
  '/usr/local/bin',
  '/System/Library/CoreServices',
  '/Library/Application Support',
  '/Applications/Xcode.app',
  '/opt',
  '/opt/homebrew/Cellar',
  '\\\\server\\share\\proj',
  '//server/share/proj',
 ]){
  assert.equal(allowed(macHome,blocked,'darwin'),false,`Expected blocked: ${blocked}`)
 }
 assert.equal(allowed('/home/alice','/home/bob/project','linux'),false)
 assert.equal(allowed('/Users/alice2','/Users/alice/My Project','darwin'),false)

 // Windows
 const winHome='C:\\Users\\Alice'
 assert.ok(allowed(winHome,'D:\\Projects\\my-app','win32'))
 assert.ok(allowed(winHome,'C:\\Projects\\my-app','win32'))
 assert.ok(allowed(winHome,'D:\\my-app','win32'))
 assert.ok(allowed(winHome,'C:\\Users\\Alice\\Projects\\App','win32'))
 assert.ok(overlaps('C:\\Projects\\App','c:\\projects\\app\\sub','win32'))
 assert.equal(overlaps('C:\\Projects\\App','C:\\Projects\\App2','win32'),false)

 for(const blocked of [
  'C:\\',
  'D:\\',
  'C:\\Users',
  'C:\\Users\\Alice',
  'C:\\Users\\Bob\\proj',
  'C:\\Users\\Alice\\AppData\\Local\\Temp\\x',
  'C:\\Windows',
  'C:\\Windows\\System32',
  'C:\\Program Files\\App',
  'C:\\Program Files (x86)\\App',
  'C:\\ProgramData\\App',
  'D:\\System Volume Information\\x',
  'D:\\$Recycle.Bin\\x',
  '\\\\server\\share\\proj',
  '//server/share/proj',
  '\\\\?\\C:\\Projects\\App',
 ]){
  assert.equal(allowed(winHome,blocked,'win32'),false,`Expected win32 blocked: ${blocked}`)
 }
})

test('UNC rejection, local absolute check, and browse rules',()=>{
 assert.equal(isUncPath('\\\\server\\share'),true)
 assert.equal(isUncPath('//server/share'),true)
 assert.equal(isUncPath('\\\\?\\C:\\foo'),true)
 assert.equal(isUncPath('/Volumes/SSD/app'),false)
 assert.equal(isUncPath('D:\\Projects\\app'),false)

 assert.equal(isAbsoluteLocalPath('/Volumes/SSD/app','darwin'),true)
 assert.equal(isAbsoluteLocalPath('//server/share','darwin'),false)
 assert.equal(isAbsoluteLocalPath('relative/dir','darwin'),false)
 assert.equal(isAbsoluteLocalPath('/bad\0path','darwin'),false)
 assert.equal(isAbsoluteLocalPath('D:\\Projects\\app','win32'),true)
 assert.equal(isAbsoluteLocalPath('\\\\server\\share\\app','win32'),false)
 assert.equal(isAbsoluteLocalPath('/posix/path','win32'),false)

 // Browsing allows roots/home/mounts while keeping system and settings dirs blocked
 assert.equal(canBrowsePath('/Users/alice','/Users/alice','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/Users','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/Volumes','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/Volumes/WorkSSD','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/private','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/private/var','darwin'),true)
 assert.equal(canBrowsePath('/Users/alice','/private/var/db','darwin'),false)
 assert.equal(canBrowsePath('/Users/alice','/etc','darwin'),false)
 assert.equal(canBrowsePath('/Users/alice','/System','darwin'),false)
 assert.equal(canBrowsePath('/Users/alice','/Users/alice/Library','darwin'),false)
 assert.equal(canBrowsePath('/Users/alice','/Users/alice/.ssh','darwin'),false)
 assert.equal(canBrowsePath('C:\\Users\\Alice','D:\\','win32'),true)
 assert.equal(canBrowsePath('C:\\Users\\Alice','C:\\Windows','win32'),false)
 assert.equal(canBrowsePath('C:\\Users\\Alice','C:\\Users\\Alice\\AppData','win32'),false)
 assert.equal(canBrowsePath('C:\\Users\\Alice','\\\\server\\share','win32'),false)
})