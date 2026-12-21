import {test} from 'node:test'
import assert from 'node:assert/strict'
import {produceOrganic,verifySkinContinuity} from '../server/film/organic-motion.mjs'
import {startPerformance} from '../server/film/direct-motion.mjs'

test('character requests reject external poses, bad views and mixed directions before native evaluation',async()=>{
  for(const organic of [null,{source_digest:'x',joints:[]},{side:['x']},{front:new Array(14).fill('x')},{front:Array(13).fill('x'),side:Array(12).fill('x')}])
    await assert.rejects(produceOrganic({body:{seconds:3,organic},state:{}}),/video|frame/i)
  await assert.rejects(produceOrganic({body:{seconds:3,organic:{},model:'x'}}),/separate character/)
  assert.throws(()=>startPerformance({},{organic:{},consent:false,seconds:4}),'Local consent')
  for(const seconds of [0,9,-1,3.002,'1',NaN])
    assert.throws(()=>startPerformance({},{organic:{},consent:true,seconds}),/duration/)
})
test('retiming cannot unlock, extend or replace a recovered performance',async()=>{
  const frames=[36,36,36,36]
  const parent={organic:{views:2},frames}
  for(const next of [[35,37,36,36],[36,0,72,36],[36,40,35,35],[36,36,72],[36,34.5,37.5,36]]){
    await assert.rejects(produceOrganic({body:{seconds:3,frames:next,keepThrough:1},parent}),/protected/)
  }
  await assert.rejects(produceOrganic({body:{seconds:3,frames,keepThrough:1,replace:true},parent}),/separate character/)
  await assert.rejects(produceOrganic({body:{seconds:3,frames:frames,keepThrough:1},parent:{...parent,organic:{views:0}}}),/protected/)
})

test('adding a recording or timing cannot silently change the original skin',()=>{
  function mockGlb(weight,offset,append=false){
    const bin=Buffer.from(append?[weight,0,0,0,1,2,3,4]:[weight,0,0,0])
    const accessors=[{bufferView:0,byteOffset:offset}]
    if(append)accessors.push({bufferView:1})
    const text=Buffer.from(JSON.stringify({buffers:[{byteLength:bin.length}],skins:[{joints:[0,1]}],
      nodes:[{},{}],accessors,bufferViews:accessors.map((_,i)=>({byteOffset:i*4}))}))
    const header=Buffer.alloc(20),chunk=Buffer.alloc(8)
    header.writeUInt32LE(text.length,12)
    chunk.writeUInt32LE(bin.length)
    chunk.write('BIN',4)
    return Buffer.concat([header,text,chunk,bin])
  }
  const bind=mockGlb(127,0)
  verifySkinContinuity(bind,mockGlb(127,0,true))
  assert.throws(()=>verifySkinContinuity(bind,mockGlb(63,0,true)),/skin changed/)
  assert.throws(()=>verifySkinContinuity(bind,mockGlb(127,1,true)),/skin changed/)
})
