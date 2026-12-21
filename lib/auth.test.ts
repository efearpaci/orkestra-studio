import assert from 'node:assert/strict'
import {describe,it} from 'node:test'
import {
 AUTH_COOKIE,
 AUTH_MESSAGE,
 authRequiredHtml,
 authorize,
 compareTokens,
 generateToken,
 isApiPath,
 isPublicAsset,
 isValidToken,
 parseCookies,
 resolveBootToken,
 serializeAuthCookie,
 stripTokenParam,
} from './auth'

describe('auth',()=>{
 it('generates unique base64url tokens of at least 32 chars',()=>{
  const a=generateToken()
  const b=generateToken()
  assert.notEqual(a,b)
  assert.equal(a.length,43)
  assert.equal(isValidToken(a),true)
  assert.equal(isValidToken(b),true)
 })

 it('validates env boot tokens and falls back to generating one when invalid',()=>{
  const valid='a'.repeat(32)
  const validDash='AbCd0123_-'.repeat(4)
  assert.equal(resolveBootToken(valid),valid)
  assert.equal(resolveBootToken(validDash),validDash)
  for(const bad of [undefined,'','a'.repeat(31),'invalid+chars/='.repeat(4),'has space '.repeat(5),123]){
   const resolved=resolveBootToken(bad)
   assert.equal(isValidToken(resolved),true)
   assert.notEqual(resolved,bad)
  }
 })

 it('compares tokens safely',()=>{
  const token=generateToken()
  assert.equal(compareTokens(token,token),true)
  assert.equal(compareTokens(token,token.slice(0,-1)+'X'),false)
  assert.equal(compareTokens(token,token.slice(0,-1)),false)
  assert.equal(compareTokens(token,''),false)
  assert.equal(compareTokens('', ''),false)
  assert.equal(compareTokens(undefined,token),false)
 })

 it('parses cookies safely and ignores prototype keys and duplicates',()=>{
  assert.deepEqual(parseCookies(undefined),{})
  assert.deepEqual(parseCookies(''),{})
  const parsed=parseCookies('foo=bar; orkestra_auth=abc_123; orkestra_auth=second; __proto__=evil; broken; empty=; bad=%E0%A4%A')
  assert.equal(parsed.foo,'bar')
  assert.equal(parsed[AUTH_COOKIE],'abc_123')
  assert.equal(parsed.empty,'')
  assert.equal(parsed.bad,'%E0%A4%A')
  assert.equal(Object.prototype.hasOwnProperty.call(parsed,'__proto__'),false)
  assert.deepEqual(parseCookies(['a=1','orkestra_auth=xyz']),{a:'1',orkestra_auth:'xyz'})
 })

 it('serializes session cookie with required attributes and no Max-Age',()=>{
  const token=generateToken()
  const header=serializeAuthCookie(token)
  assert.equal(header,`${AUTH_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`)
  assert.equal(/max-age|expires/i.test(header),false)
  assert.throws(()=>serializeAuthCookie('bad;token'))
  assert.throws(()=>serializeAuthCookie(''))
 })

 it('authorizes valid cookies, page token exchange, and rejects missing/invalid auth',()=>{
  const token=generateToken()
  const other=generateToken()
  const cookie=`${AUTH_COOKIE}=${token}`

  assert.equal(authorize({method:'GET',url:'/api/studio',headers:{cookie}},token),'ok')
  assert.equal(authorize({method:'GET',url:'/api/studio',headers:{cookie:`other=1; ${cookie}`}},token),'ok')
  assert.equal(authorize({method:'GET',url:'/api/studio',headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:'/api/studio',headers:{cookie:`${AUTH_COOKIE}=${other}`}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:'/api/studio/uploads/id/file.png',headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:'/live',headers:{cookie}},token),'ok')
  assert.equal(authorize({method:'GET',url:'/live',headers:{}},token),'unauthorized')

  assert.equal(authorize({method:'GET',url:`/?token=${token}`,headers:{}},token),'exchange')
  assert.equal(authorize({method:'GET',url:`/tools?foo=1&token=${token}`,headers:{cookie:`${AUTH_COOKIE}=${other}`}},token),'exchange')
  assert.equal(authorize({method:'GET',url:`/?token=${other}`,headers:{cookie}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:`/?token=${token}&token=${token}`,headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'POST',url:`/?token=${token}`,headers:{}},token),'unauthorized')

  // No token exchange on API, WS, or static asset paths
  assert.equal(authorize({method:'GET',url:`/api/studio?token=${token}`,headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:`/live?token=${token}`,headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:`/_next/static/app.js?token=${token}`,headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:`//evil.example/?token=${token}`,headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:`/\\evil.example/?token=${token}`,headers:{}},token),'unauthorized')
  assert.equal(authorize({method:'GET',url:'/',headers:{}},''),'unauthorized')
 })

 it('strips only token param and blocks protocol-relative URLs',()=>{
  assert.equal(stripTokenParam('/?token=abc'),'/')
  assert.equal(stripTokenParam('/chat?foo=1&token=abc&bar=2'),'/chat?foo=1&bar=2')
  assert.equal(stripTokenParam('//evil.example/?token=abc'),'/')
  assert.equal(stripTokenParam('/\\evil.example/?token=abc'),'/')
 })

 it('classifies API and public asset paths and renders 401 HTML',()=>{
  assert.equal(isApiPath('/api/studio'),true)
  assert.equal(isApiPath('/API/studio/upload'),true)
  assert.equal(isApiPath('/'),false)
  assert.equal(isPublicAsset('/_next/static/chunks/main.js'),true)
  assert.equal(isPublicAsset('/_next/data/x/y.json'),false)
  assert.equal(isPublicAsset('/icon.svg'),true)
  assert.equal(isPublicAsset('/favicon.ico'),true)
  assert.equal(isPublicAsset('/'),false)
  const html=authRequiredHtml(false)
  const invalidHtml=authRequiredHtml(true)
  assert.ok(html.includes(AUTH_MESSAGE))
  assert.ok(invalidHtml.includes(AUTH_MESSAGE))
  assert.ok(invalidHtml.includes('Invalid'))
 })
})
