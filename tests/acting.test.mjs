import {test} from 'node:test'
import assert from 'node:assert/strict'
import {scoreCharacter} from '../server/film/character-score.mjs'
import {planMarks} from '../server/film/marks.mjs'

const score=prompt=>scoreCharacter({body:{seconds:6,prompt}})
test('face cues stay on their action, respecting timing and negative direction',async()=>{
  const a=await score('Look at us with a wink and a smile, crouch, jump then land without blinking.')
  assert.deepEqual(a.map(b=>b.kind),['look','crouch','jump','settle'])
  assert.deepEqual(a[0].expression,['wink','smile'])
  assert.equal(a[0].focus,'camera')
  assert.equal(a[3].still_eyes,true)
  assert.equal(a[3].expression,undefined)
  assert.equal(a.reduce((s,b)=>s+b.frames,0),288)
  const b=await score('Blink, then wink with the right eye, then smile.')
  assert.deepEqual(b.map(b=>b.expression),[['blink'],['wink'],['smile']])
  assert.equal(b[1].wink_side,1)
  assert.deepEqual((await score('Look at us without a wink.'))[0].still_eyes,true)
})
test('a final expression revision keeps the rest of the score',async()=>{
  const original=await score('Look at the dot, tap it, jump, land, glance at us.')
  const parent={frames:original.map(b=>b.frames),score:original}
  const edit=await scoreCharacter({body:{seconds:6,prompt:'Just add a wink to the final glance.'},parent,keep:2})
  assert.deepEqual(edit.map(b=>b.frames),parent.frames.slice(2))
  assert.deepEqual(edit.at(-1).expression,['wink'])
  assert.deepEqual(edit.slice(0,-1),original.slice(2,-1))
})
test('replacing an eye cue preserves the mouth and keeps it on the last glance',async()=>{
  const score0=await score('Look, then lean and glance at us with a blink and a smile')
  const parent={score:score0,frames:score0.map(b=>b.frames)}
  const update=await scoreCharacter({body:{seconds:6,prompt:'Just add a wink on the last glance'},parent,keep:1})
  assert.deepEqual(update.at(-1).expression,['wink','smile'])
  await assert.rejects(scoreCharacter({body:{seconds:6,prompt:'Just add a wink on the tap'},parent,keep:1}))
  assert.deepEqual(score0.at(-1).expression,['blink','smile'])
})
test('a closing title is optional and bound to a protected stage',()=>{
  const base={rig:{bounds:[[-1,0,-1],[1,2,1]],joints:[{id:'r',role:'root',position:[0,1,0]}]},beats:[{kind:'look',frames:60}]}
  const body={seconds:6,stage:{enabled:true,signature:'Marigold'}}
  const original=planMarks({...base,body})
  assert.equal(original.stage.settings.signature,'Marigold')
  assert.throws(()=>planMarks({...base,body:{...body,stage:{enabled:true}},parent:original,keep:1}))
  assert.throws(()=>planMarks({...base,body:{...body,stage:{enabled:true,signature:'x'.repeat(33)}}}))
})

test('tall crests cannot move a reach marker from an elevated wrist to a foot',()=>{
  const base={body:{seconds:4,prompt:'tap'},beats:[{kind:'tap',frames:192}]}
  const limb=(role,x,h)=>['upper','lower','tip'].map((s,i)=>({
    id:role+i,parent:i===0?'root':role+(i-1),role:role+'_'+s,position:[x,.7+i*(h-.7)/2,0]
  }))
  const at=h=>planMarks({...base,rig:{bounds:[[-.4,0,-.3],[.4,h,.3]],joints:[
    {id:'root',role:'root',position:[0,.6,0]},...limb('forelimb',.2,.40),...limb('hindlimb',-.2,.02)
  ]}})
  assert.equal(at(2.2).stage.paw,false)
  assert.deepEqual(at(2.2).stage.marker,at(1.45).stage.marker)
})
