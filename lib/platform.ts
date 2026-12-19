import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,delimiter,isAbsolute,relative,sep} from 'node:path'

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
export function allowed(home:string,path:string){
 const rel=relative(home,path),parts=rel.split(sep)
 return !isAbsolute(rel)&&parts.length>=2&&!parts.some(x=>x.startsWith('.')||/^(library|appdata)$/i.test(x))
}
export function overlaps(a:string,b:string){
 const rel=relative(a,b)
 return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep)
}
