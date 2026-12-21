import test from 'node:test'
import assert from 'node:assert/strict'
import {scoreCharacter,cues} from '../server/film/character-score.mjs'
import {mixCharacter} from '../server/film/character-sound.mjs'
import {assessReadings} from '../server/film/character-pacing.mjs'
import {planMarks} from '../server/film/marks.mjs'

import {addressLens} from '../server/film/character-stage.mjs'
test('a near closing address widens along the actual eye ray, preserving the gaze target',()=>{
  const head=[-.2,.68,1.4],lens=[-.5,.78,2.1]
  const eye=addressLens(head,lens,1,1),scale=1.62/Math.hypot(.3,.1,.7)
  for(let i=0;i<3;i++)assert.ok(Math.abs((eye[i]-head[i])/(lens[i]-head[i])-scale)<1e-9)
  assert.deepEqual(addressLens(head,lens,1,0),lens)
  assert.deepEqual(addressLens(head,eye,.8,1),eye)
  assert.deepEqual(addressLens(head,head,1,1),head)
})

const score=prompt=>scoreCharacter({body:{seconds:6,prompt}})
test('negative instructions stay negative and rhythm words carry weight',async()=>{
  assert.deepEqual(cues("Don’t jump. Watch, pause and touch."),['look','hesitate','tap'])
  assert.deepEqual(cues('Keep the tap. Land shyly.'),['settle'])
  await assert.rejects(score("Don't jump."))
  const a=await score('Look slowly, jump quickly and settle nervously.')
  const b=await score('Look quickly, jump slowly and settle proudly.')
  assert.equal(a[2].attitude,'cautious')
  assert.equal(b[2].attitude,'overconfident')
  assert.ok(a[0].frames>b[0].frames&&a[1].frames<b[1].frames)
  assert.equal(a.reduce((s,x)=>s+x.frames,0),288)
})
test('explicit time, bounded suffix and deck height',async()=>{
  const s=await score('Look for 1.4 seconds, hesitate, tap it gently, crouch and jump onto the platform. Settle, then glance at us.')
  assert.equal(s[0].frames,67)
  assert.equal(s[2].intensity,.65)
  assert.equal(s.at(-1).focus,'camera')
  await assert.rejects(score('Wait ten seconds, then jump'))
  const staged=planMarks({rig:{bounds:[[-1,0,-1],[1,2,1]],joints:[{role:'root',position:[0,1,0]}]},body:{stage:{enabled:true,deck:true,height:.25},seconds:6},beats:s})
  assert.equal(staged.inputs.at(-1).support_height_m,.25)
  const revised=await scoreCharacter({parent:{score:s,frames:s.map(b=>b.frames)},keep:3,body:{seconds:6,prompt:'Keep the tap. Make only the landing embarrassed.'}})
  assert.equal(revised.find(b=>b.kind==='jump').attitude,'embarrassed')
  assert.deepEqual(revised.map(b=>b.frames),s.slice(3).map(b=>b.frames))
})
test('foley binds to the touch frame, never the midpoint',()=>{
  const a=mixCharacter(2,[{kind:'tap',start:0,end:48,frame:34}],false,.3)
  assert.equal(a.spec.events[0].at,34/48)
  assert.ok(a.audio.startsWith('data:audio/wav;base64,UklGR'))
})

test('accurate gaze cannot certify a painted face sliding on the skull',()=>{
  const d={max_gaze_error_deg:0,max_displayed_gaze_error_deg:0}
  const check=painted_face=>assessReadings({
    result:{schema:'bluedraft.organic-rig.v1',status:'ok',diagnostics:{head_face:{has_eye_pair:true}}},
    organic:{rig:'a'.repeat(64),uncertain:[],face:{controls:[]}},subject:'b'.repeat(64),
    checks:[{variant:'alert',diagnostics:{...d,painted_face},worst_stretched_area:0}]
  })[0].reasons.includes('painted_face_unverified')
  const good={frames:481,witnesses:20,has_eye_pair:true,max_rigid_error_m:.00008,height_m:1}
  assert.equal(check(good),false)
  for(const invalid of [null,{...good,frames:1},{...good,witnesses:0},{...good,max_rigid_error_m:.003},{...good,max_rigid_error_m:NaN}]){
    assert.equal(check(invalid),true)
  }
})
