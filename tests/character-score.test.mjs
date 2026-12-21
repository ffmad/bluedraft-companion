import test from 'node:test'
import assert from 'node:assert/strict'
import {cues,scoreCharacter,videoFrames} from '../server/film/character-score.mjs'
test('words select ordered actions with an exact frame budget',async()=>{
 const prompt='Peek, crouch, leap, then settle.'
 assert.deepEqual(cues(prompt),['look','crouch','jump','settle'])
 const score=await scoreCharacter({body:{seconds:3,prompt},parent:{frames:[29,32]},keep:1})
 assert.equal(score.reduce((n,s)=>n+s.frames,0),115)
 await assert.rejects(scoreCharacter({body:{seconds:3,prompt:'invent something'},keep:0}))
})
test('unrecognized media refused before decode',async()=>{
 await assert.rejects(videoFrames('ZmFrZQ==',3))
})

import {characterOrigin} from '../server/film/organic-motion.mjs'
test('identical GLBs from a private pin, another edition and an upload have separate role memory',()=>{
 const a={id:'h',edition:'original',workspace:'ws',branch:'a/b'}
 const subject='3'.repeat(64),origin=p=>characterOrigin(p,subject)
 const keys=[a,{...a,edition:'remake'},{...a,workspace:'b'},{...a,id:'other'},{...a,branch:'a-b'},null].map(p=>origin(p).projectId)
 assert.equal(new Set(keys).size,keys.length)
 assert.equal(origin({...a,workspace:'global'}),null)
})
