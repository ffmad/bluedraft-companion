import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {parseDesign} from '../server/film/design.mjs'
import {planAssembly,consumedPlan} from '../server/film/memory.mjs'
import {createPromptFilm,validateRequest} from '../server/film/producer.mjs'
import {evaluate} from '../server/film/direct.mjs'
import {ground,soilMesh} from '../server/film/terrain.mjs'
import {Kit} from '../server/film/geometry.mjs'
import {setSeed} from '../server/film/compile.mjs'
import {mechanism} from '../server/film/motion.mjs'
import {normalizeCinema} from '../server/cine-plan.mjs'
import {inspectGlbMetadata} from '../server/sequence-reel.mjs'
import {Document,NodeIO} from '@gltf-transform/core'

const recipe={title:'Test object',motion:'walk',count:6,eyes:3,aerials:1,body:'alloy',terrain:'tundra',time:'sunrise',optics:'bars',
  shoulders:'vents',foot:'boot',speed:96,cycles:1.55,lift:12,span:120,arc:10,shellWidth:100,shellHeight:60,lensRadius:13,
  separation:30,yaw:-48,pitch:4,roll:1,fov:19,aperture:5,sunAngle:182,density:.75,wind:.28,pollen:.2,orbit:7,
  paint:'abb123',trim:'f2f1fe',joints:'456abc',led:'001abd',earth:'b61090',foliage:'efefef',petal:'969860',accent:'8834ee',
  horizon:'aa2890',profile:[[0,0],[.1,.9],[.3,1],[.7,.8],[.9,.52],[1,0]],panels:[[-60,.5,12,7,'paint']]}
const request={action:'start',prompt:'hello',model:'one',provider:'host',notes:[],consent:true,seconds:3}
const design=changes=>parseDesign(JSON.stringify({...recipe,...changes}))
test('model replies are closed data, no model-defined locations, unbounded counts or silent substitute',()=>{
  assert.equal(design({path:'/tmp/injected',camera:{source:'x'}}).path,undefined)
  for(const bad of [{motion:'hover'}, {eyes:0}, {density:10}, {count:103}, {profile:[[0,1]]},{panels:[['../bad']]},
    {trim:'not a color'}, {unsupported:true}])assert.throws(()=>design(bad))
  for(const bad of [{seconds:9999},{consent:false},{notes:[42]},{prompt:' '}])assert.throws(()=>validateRequest({...request,...bad}))
})
test('physical memory cannot override the shell by default or leak private sources, and receipts bind to one design',()=>{
  const source='2'.repeat(64)
  let calls=0
  const brain={physical:{recall:({features})=>{
    calls++;assert.equal(features.material,'metal')
    return {matched:[{scope:'personal',status:'active',confidence:.89,params:{roughness:.526},id:'private'}]}
  }}}
  const a=planAssembly(brain,'film-test',design({}),source,false)
  assert.equal(calls,0)
  assert.equal(a.design.roughness,.29)
  const b=planAssembly(brain,'film-test',design({}),source,true)
  assert.equal(calls,1);assert.equal(b.design.roughness,.526)
  assert.equal(setSeed(a.design),setSeed(b.design))
  assert.notEqual(setSeed(a.design),setSeed({...a.design,terrain:'scree'}))
  assert.equal(JSON.stringify(b).includes('private'),false)
  assert.equal(consumedPlan(b.component,source,{}).binding_valid,true)
  assert.throws(()=>consumedPlan(b.component,'4'.repeat(64),{}))
})
test('real-time settings bounded, optional and unrelated to lens timing',()=>{
  const ids=new Set(['A'])
  assert.equal(normalizeCinema({},ids).viewport,undefined)
  assert.equal(normalizeCinema({viewport:{fill:.55}},ids).viewport.taa,4)
  for(const viewport of [{taa:200},{ev:2},{fill:-800},{exec:'bad'}])assert.throws(()=>normalizeCinema({viewport},ids))
})
test('feet lock during support, keep both linkage lengths and clear different ground in flight',()=>{
  const b=design({}),g=ground(89123,b.terrain),rig=mechanism({...b,roughness:.3},3,g)
  let planted=0,swings=0
  for(let i=0;i<b.count;i++)for(let n=1;n<144;n++){
    const a=rig.leg((n-1)/48,i),l=rig.leg(n/48,i)
    assert.ok(Math.abs(l.knee.distanceTo(l.hip)-rig.upper)<1e-6)
    assert.ok(Math.abs(l.knee.distanceTo(l.toe)-rig.lower)<1e-6)
    if(l.planted&&a.planted){planted++;assert.ok(l.toe.distanceTo(a.toe)<1e-7)}
    if(!l.planted){swings++;assert.ok(l.toe.z>=g(l.toe.x,l.toe.y)+rig.sole)}
  }
  assert.ok(planted>120&&swings>120)
})
test('sparse images do not stand in for adjacent camera poses',()=>{
  const poses=Array.from({length:72},(_,i)=>({frame:i,t:i/24,eye:[i/720,0,1],target:[i/720+.04*Math.cos(i*Math.PI/36),0,0],fov:19}))
  const observed=[0,36,71].map(i=>({...poses[i],subject:{x:.5,y:.45,visibleFraction:1},light:{subjectLuma:.5,backgroundLuma:.2,clippedFraction:0}}))
  const d=evaluate({cinema:{intent:{framing:[.5,.45],style:'follow'}}},observed,poses)
  assert.equal(d.advice.evidence.frameCount,72)
  assert.equal(d.advice.findings.some(f=>f.code==='CAMERA_JITTER'),false)
})
test('the GLB preflight rejects invalid emissive factors before any renderer starts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'film-test-'))
  t.after(()=>rm(dir,{force:true,recursive:true}))
  const doc=new Document()
  doc.createMaterial('bad').setEmissiveFactor([1.8,.2,.5])
  const file=join(dir,'bad.glb')
  await new NodeIO().write(file,doc)
  await assert.rejects(inspectGlbMetadata(file),/material outside/)
})
test('loopback, header and consent gate precede provider access',async()=>{
  let calls=0
  const host=createPromptFilm({models:{prepare:async()=>{calls++}}})
  for(const [onHost,marked,consent] of [[false,true,true],[true,false,true],[true,true,false]]){
    const result=await host.handle({onHost,req:{method:'POST',headers:{'x-bluedraft-build':marked?'1':undefined}},
      res:{setHeader(){}},readBody:()=>JSON.stringify({...request,consent}),url:new URL('http://localhost/api/prompt-film'),
      sendJson:(_,r,status)=>status})
    assert.equal(result,consent?403:400)
  }
  assert.equal(calls,0)
  await host.close()
})
test('contact samples lie on the exported soil faces, including both halves of tilted cells',()=>{
  const g=ground(983,'scree'),kit=new Kit()
  soilMesh(kit,g)
  const {v,i}=kit.bins.get('soil3')
  let displaced=0
  for(let t=0;t<i.length;t+=3*137){
    let x=0,y=0,z=0
    for(const [k,weight] of [0.19,0.38,0.43].entries()){
      const n=i[t+k]*3
      x+=Math.fround(v[n])*weight*1000
      y-=Math.fround(v[n+2])*weight*1000
      z+=Math.fround(v[n+1])*weight*1000
    }
    if(Math.abs(z-g.guide(x,y))>.1)displaced++
    assert.ok(Math.abs(z-g(x,y))<.0001)
  }
  assert.ok(displaced>100)
})
test('a shell preference leaves the moving supports unmodified',async()=>{
  const b=design({motion:'walk',count:4})
  const collect=async roughness=>{
    const objects={}
    await mechanism({...b,roughness},3,ground(483,b.terrain)).emit(async(id,k)=>{
      if(k.bins.has('paint'))objects[id]=k.materials.paint[1]
    })
    return objects
  }
  const a=await collect(.18),b2=await collect(.68)
  assert.equal(a.Canopy,.18)
  assert.equal(b2.Canopy,.68)
  assert.equal(a.Toe0,.29)
  assert.deepEqual({...a,Canopy:.68},b2)
})
test('four open ducts have independent rotors following the housing. Sand relief differs from scree.',async()=>{
  const b=design({motion:'hover',count:0,terrain:'dunes'})
  const g=ground(419,'dunes'),s=ground(419,'scree')
  assert.ok(g(10,492)>s(10,492)+13)
  const poses=new Map()
  await mechanism(b,3,g).emit(async(id,k,pose)=>poses.set(id,{k,pose}))
  const spin=[]
  for(let j=0;j<4;++j){
    const fan=poses.get('Rotor'+j),duct=poses.get('Pod'+j)
    assert.ok(fan&&duct)
    assert.equal(duct.k.bins.has('rubber'),false)
    assert.ok(fan.k.bins.get('dark').i.length)
    for(const t of [0,.45,1.3,2.7]){
      assert.ok(fan.pose(t)[0].distanceTo(duct.pose(t)[0])<1e-6)
    }
    spin.push(Math.sign(fan.pose(.01)[1][2]-fan.pose(0)[1][2]))
  }
  assert.deepEqual(spin,[1,-1,-1,1])
})
