import assert from 'node:assert/strict'
import test from 'node:test'
import {redactSecrets} from './redact'
import {appendMessage,newSession} from './manager'
import {clean,parseOpusUsage} from './runner'
import {redactSecrets as engineRedact} from './engineProcess'
import {redactText as studioRedact} from './engineStudio'
import {redactSecrets as gitRedact} from './gitPush'
import {boundCeoDecision,boundPmAnswer} from './team'
import {parseHelium} from './history'

test('redactSecrets covers all required secret shapes and is idempotent',()=>{
 const cases:[string,string[],string?][]=[
  ['-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQ\n-----END PRIVATE KEY-----',['MIIEvQIBADAN'],'[redacted]'],
  ['-----BEGIN RSA PRIVATE KEY-----\nMIIBxyz123\n-----END RSA PRIVATE KEY-----',['MIIBxyz123'],'[redacted]'],
  ['-----BEGIN EC PRIVATE KEY-----\nMHcCAQEE\n-----END EC PRIVATE KEY-----',['MHcCAQEE'],'[redacted]'],
  ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n-----END OPENSSH PRIVATE KEY-----',['b3BlbnNzaA'],'[redacted]'],
  ['-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF123\n-----END PGP PRIVATE KEY BLOCK-----',['lQOYBF123'],'[redacted]'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345',['eyJhbGci','abcdefghij12345'],'[redacted]'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345==',['eyJhbGci','abcdefghij12345'],'[redacted]'],
  ['Authorization: Bearer my.secret.bearer.token',['my.secret.bearer.token'],'Authorization: Bearer [redacted]'],
  ['Authorization: Basic dXNlcjpwYXNz',['dXNlcjpwYXNz'],'Authorization: Basic [redacted]'],
  ['Bearer abcdefghijklmnop',['abcdefghijklmnop'],'Bearer [redacted]'],
  ['Basic dXNlcjpwYXNz',['dXNlcjpwYXNz'],'Basic [redacted]'],
  ['AKIAIOSFODNN7EXAMPLE',['AKIAIOSFODNN7EXAMPLE'],'[redacted]'],
  ['ASIAIOSFODNN7EXAMPLE',['ASIAIOSFODNN7EXAMPLE'],'[redacted]'],
  ['ghp_1234567890abcdefghijklmnop',['ghp_1234567890'],'[redacted]'],
  ['gho_1234567890abcdef',['gho_1234567890'],'[redacted]'],
  ['ghu_1234567890abcdef',['ghu_1234567890'],'[redacted]'],
  ['ghs_1234567890abcdef',['ghs_1234567890'],'[redacted]'],
  ['ghr_1234567890abcdef',['ghr_1234567890'],'[redacted]'],
  ['github_pat_11ABCDEFG0123456789_abcdef',['github_pat_11ABCDEFG'],'[redacted]'],
  ['glpat-1234567890abcdef',['glpat-1234567890'],'[redacted]'],
  ['xoxa-1234567890',['xoxa-1234567890'],'[redacted]'],
  ['xoxb-1234567890-abcdef',['xoxb-1234567890'],'[redacted]'],
  ['xoxp-1234567890-abcdef',['xoxp-1234567890'],'[redacted]'],
  ['xoxr-1234567890-abcdef',['xoxr-1234567890'],'[redacted]'],
  ['xoxs-1234567890-abcdef',['xoxs-1234567890'],'[redacted]'],
  ['sk-1234567890abcdefghijklmnop',['sk-1234567890'],'[redacted]'],
  ['sk-ant-api03-1234567890',['sk-ant-api03'],'[redacted]'],
  ['AIzaSyDaBcDeFgHiJkLmNoPqRsTuVwXyZ012345',['AIzaSyDaBcDe'],'[redacted]'],
  ['hf_1234567890abcdef',['hf_1234567890'],'[redacted]'],
  ['npm_1234567890abcdef',['npm_1234567890'],'[redacted]'],
  ['https://user:urlpass123@example.com/api',['urlpass123'],'https://user:[redacted]@example.com/api'],
  ['postgres://admin:s3cr3t@db.local:5432/app',['s3cr3t'],'postgres://admin:[redacted]@db.local:5432/app'],
  ['redis://:myredispass@redis.local:6379/0',['myredispass'],'redis://:[redacted]@redis.local:6379/0'],
  ['KEY=mysecretvalue123',['mysecretvalue123'],'KEY=[redacted]'],
  ['SIGNING_KEY=abc123def456',['abc123def456'],'SIGNING_KEY=[redacted]'],
  ['TOKEN=my_token_value',['my_token_value'],'TOKEN=[redacted]'],
  ['SECRET=topsecretvalue',['topsecretvalue'],'SECRET=[redacted]'],
  ['PASSWORD=hunter2pass',['hunter2pass'],'PASSWORD=[redacted]'],
  ['api_key=supersecret1234 finished',['supersecret1234'],'api_key=[redacted] finished'],
  ['const password = "supersecretpw";',['supersecretpw'],'const password = "[redacted]";'],
 ]
 for(const [input,needles,expected] of cases){
  const out=redactSecrets(input)
  for(const needle of needles){
   assert.equal(out.includes(needle),false,`leaked ${needle} in ${out}`)
  }
  if(expected!==undefined)assert.equal(out,expected,input)
  assert.equal(redactSecrets(out),out,`not idempotent for ${input}`)
 }
})

test('redactSecrets avoids false positives on prose, paths, git SHAs, UUIDs, SSH URLs, and env refs',()=>{
 const safe=[
  'Please keep your API key safe and never commit tokens or passwords.',
  'The authorization flow uses short-lived session cookies.',
  'Basic authentication is disabled by default; check basic settings.',
  'File path: /Users/dev/project/src/auth/token.ts and C:\\repo\\lib\\redact.ts',
  'Commit a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0 modified 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'Session f3d99af5-9222-41bb-b868-f893e57823f5 and 550e8400-e29b-41d4-a716-446655440000',
  'Remote ssh://git@github.com/org/repo.git and https://github.com/org/repo/blob/main/package.json',
  'https://example.com:443?email=a@b.com',
  'sort_key=name primary_key=id {"key": "value"} KEY: string',
  'hf_model_config.json npm_package_name',
  'API_KEY=process.env.API_KEY TOKEN=$MY_TOKEN SECRET=import.meta.env.SECRET',
  'Authorization: Bearer [redacted] api_key=[REDACTED] password=false',
 ]
 for(const text of safe){
  assert.equal(redactSecrets(text),text,`unexpected redaction in ${text}`)
 }
})

test('appendMessage re-redacts merged streamed deltas for split secrets',()=>{
 const s=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'low',access:'read'},'hi')
 let streaming=appendMessage(s,'assistant','Here is sk-12345678',undefined,true,false,()=>1)
 streaming=appendMessage(s,'assistant','90abcdefghijklmnop done.',undefined,true,streaming,()=>2)
 assert.equal(streaming,true)
 assert.equal(s.messages.length,1)
 const merged=s.messages[0]!.text
 assert.equal(merged.includes('sk-12345678'),false)
 assert.equal(merged.includes('90abcdefghijklmnop'),false)
 assert.equal(merged,'Here is [redacted] done.')

 // Split secret after a long prefix (> 4096 chars) is still caught in the merged tail.
 const s2=newSession({project:'p',provider:'agy',model:'gemini-helium',effort:'low',access:'read'},'hi')
 const prefix='x'.repeat(5000)+' https://user:my'
 let st2=appendMessage(s2,'assistant',prefix,undefined,true,false,()=>1)
 st2=appendMessage(s2,'assistant','pass123@example.com/a',undefined,true,st2,()=>2)
 assert.equal(st2,true)
 assert.equal(s2.messages[0]!.text.includes('mypass123'),false)
 assert.ok(s2.messages[0]!.text.endsWith('https://user:[redacted]@example.com/a'))
})

test('parseOpusUsage matches manager accounting without double-counting cached tokens',()=>{
 const u=parseOpusUsage({
  input_tokens:4,
  cache_creation_input_tokens:96,
  cache_read_input_tokens:50,
  output_tokens:10,
  output_tokens_details:{thinking_tokens:7},
 })
 assert.deepEqual(u,{input:100,output:10,thinking:7,cached:50,total:110})

 const minimal=parseOpusUsage({input_tokens:12,cache_read_input_tokens:30})
 assert.deepEqual(minimal,{input:12,output:0,thinking:0,cached:30,total:12})
})

test('module helpers delegate to redactSecrets and preserve placeholder conventions',()=>{
 const glpat='glpat-1234567890abcdef'
 const hf='hf_1234567890abcdef'
 const url='https://alice:s3cr3t@example.com/a'
 assert.equal(clean(glpat),'[redacted]')
 assert.equal(studioRedact(`${hf} api_key=supersecret1234 finished`,200),'[redacted] api_key=[redacted] finished')
 assert.equal(engineRedact(glpat),'[REDACTED]')
 assert.equal(gitRedact('KEY=mysecretvalue123'),'KEY=[redacted]')
 assert.equal(boundCeoDecision(url).includes('s3cr3t'),false)
 assert.equal(boundPmAnswer(hf).includes('1234567890abcdef'),false)
 const run=parseHelium(JSON.stringify({event:'result',result:{status:'SUCCESS',response:`${hf} KEY=mysecretvalue123`}}),'20261219-010000-x-1.jsonl',false)
 assert.equal(run.report.includes('1234567890abcdef'),false)
 assert.equal(run.report.includes('mysecretvalue123'),false)
})
