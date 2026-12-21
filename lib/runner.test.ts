import assert from 'node:assert/strict'
import test from 'node:test'
import {parseOpusUsage} from './runner'

test('parseOpusUsage keeps cache_read out of input/total and includes cache_creation in input',()=>{
 const u=parseOpusUsage({
  input_tokens:10,
  cache_creation_input_tokens:25,
  cache_read_input_tokens:100,
  output_tokens:7,
  output_tokens_details:{thinking_tokens:3},
 })
 assert.equal(u.cached,100)
 assert.equal(u.input,35)
 assert.equal(u.output,7)
 assert.equal(u.thinking,3)
 assert.equal(u.total,42)
 assert.deepEqual(u,{input:35,output:7,thinking:3,cached:100,total:42})

 const readOnly=parseOpusUsage({input_tokens:5,cache_read_input_tokens:40})
 assert.deepEqual(readOnly,{input:5,output:0,thinking:0,cached:40,total:5})

 const creationOnly=parseOpusUsage({cache_creation_input_tokens:15,output_tokens:4})
 assert.deepEqual(creationOnly,{input:15,output:4,thinking:0,cached:0,total:19})
})
