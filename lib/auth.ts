import {randomBytes,timingSafeEqual} from 'node:crypto'

export const AUTH_COOKIE='orkestra_auth'
export const AUTH_MESSAGE='Studio needs to be opened from the launcher. If Studio was restarted, open it again with Start Studio, or use the Studio URL printed in its terminal.'

const TOKEN_RE=/^[A-Za-z0-9_-]{32,}$/
const COOKIE_TOKEN_RE=/^[A-Za-z0-9_-]+$/
const BLOCKED_KEYS=new Set(['__proto__','constructor','prototype'])

export type AuthDecision='ok'|'exchange'|'unauthorized'
export type AuthRequest={
 method?:string
 url?:string
 headers:Record<string,string|string[]|undefined>
}

export function generateToken():string{
 return randomBytes(32).toString('base64url')
}

export function isValidToken(value:unknown):value is string{
 return typeof value==='string'&&TOKEN_RE.test(value)
}

export function resolveBootToken(envValue:unknown):string{
 return isValidToken(envValue)?envValue:generateToken()
}

export function compareTokens(a:unknown,b:unknown):boolean{
 if(typeof a!=='string'||typeof b!=='string'||!a||!b)return false
 const ab=Buffer.from(a,'utf8'),bb=Buffer.from(b,'utf8')
 if(ab.length!==bb.length)return false
 return timingSafeEqual(ab,bb)
}

export function parseCookies(header:string|string[]|undefined):Record<string,string>{
 const out:Record<string,string>={}
 if(!header)return out
 const raw=Array.isArray(header)?header.join('; '):header
 for(const part of raw.split(';')){
  const eq=part.indexOf('=')
  if(eq<0)continue
  const key=part.slice(0,eq).trim()
  if(!key||BLOCKED_KEYS.has(key)||Object.prototype.hasOwnProperty.call(out,key))continue
  out[key]=part.slice(eq+1).trim()
 }
 return out
}

export function serializeAuthCookie(token:string):string{
 if(typeof token!=='string'||!COOKIE_TOKEN_RE.test(token))throw new Error('Invalid auth token.')
 return `${AUTH_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`
}

export function isApiPath(pathname:string):boolean{
 const p=pathname.toLowerCase()
 return p==='/api'||p.startsWith('/api/')
}

export function isPublicAsset(pathname:string):boolean{
 return pathname.startsWith('/_next/static/')||pathname==='/icon.svg'||pathname==='/favicon.ico'
}

export function parseLocalUrl(rawUrl:string|undefined):URL|null{
 const raw=rawUrl||'/'
 if(!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\'))return null
 try{
  const u=new URL(raw,'http://127.0.0.1')
  return u.origin==='http://127.0.0.1'?u:null
 }catch{
  return null
 }
}

export function stripTokenParam(rawUrl:string|undefined):string{
 const u=parseLocalUrl(rawUrl)
 if(!u)return '/'
 u.searchParams.delete('token')
 const q=u.searchParams.toString()
 return u.pathname+(q?'?'+q:'')
}

export function authorize(req:AuthRequest,token:string):AuthDecision{
 if(typeof token!=='string'||!token)return 'unauthorized'
 const u=parseLocalUrl(req.url)
 if(!u)return 'unauthorized'
 const method=(req.method||'GET').toUpperCase()
 const p=u.pathname.toLowerCase()
 const noExchange=isApiPath(p)||p==='/live'||isPublicAsset(u.pathname)
 if(method==='GET'&&!noExchange&&u.searchParams.has('token')){
  const values=u.searchParams.getAll('token')
  return values.length===1&&compareTokens(values[0],token)?'exchange':'unauthorized'
 }
 const cookies=parseCookies(req.headers.cookie)
 return compareTokens(cookies[AUTH_COOKIE],token)?'ok':'unauthorized'
}

export function authRequiredHtml(invalidToken=false):string{
 const heading=invalidToken?'Invalid Studio access token':'Open Studio from the launcher'
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orkestra Studio</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0c1a;color:#f2effa;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;padding:24px;box-sizing:border-box}main{max-width:440px;padding:24px 28px;border:1px solid #28233f;border-radius:14px;background:#131222}h1{margin:0 0 10px;font-size:18px;font-weight:700}p{margin:0;color:#b7b0cd}</style></head><body><main><h1>${heading}</h1><p>${AUTH_MESSAGE}</p></main></body></html>`
}
