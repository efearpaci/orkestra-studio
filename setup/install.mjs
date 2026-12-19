import { constants, copyFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
const home = homedir()
for (const file of [...(process.platform==='win32'?['helium.mjs']:['helium']),'orkestra/learn.py','orkestra/opus-worker','orkestra/astra-review','orkestra/agents/openai.yaml','orkestra/SKILL.md']) {
  const dst = join(home, file.startsWith('helium')?'.local/bin':'.agents/skills', file)
  mkdirSync(dirname(dst), {recursive:true, mode:0o700})
  try {
    copyFileSync(new URL(file,import.meta.url), dst, constants.COPYFILE_EXCL)
    chmodSync(dst, /md$|yaml$/.test(file)?0o600:0o700)
    console.log('Installed', dst)
  } catch (e) {
    if(e.code!=='EEXIST') throw e
    console.log('Kept existing',dst)
  }
}
for(const path of ['.gemini/bin/agy','.local/bin/claude']) if(!existsSync(join(home,path+(process.platform==='win32'?'.exe':''))))console.log('Optional provider CLI missing:',path)
