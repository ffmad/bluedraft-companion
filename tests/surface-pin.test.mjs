import test from 'node:test'
import assert from 'node:assert/strict'
import {Document,NodeIO} from '@gltf-transform/core'
import {Vector3,Quaternion} from 'three'
import {join} from 'node:path'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {digest} from '../server/film/compile.mjs'
const native=process.env.BLUEDRAFT_BIN

test('unskinned folded panel, retimed shape key, mid-frame pin and stale revision',{skip:!native},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'surface-only-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const io=new NodeIO(),doc=new Document(),buf=doc.createBuffer()
  const f=(type,arr)=>doc.createAccessor().setType(type).setArray(new Float32Array(arr)).setBuffer(buf)
  const p=doc.createPrimitive().setAttribute('POSITION',f('VEC3',[0,0,0,.24,0,0,.24,.36,0]))
  p.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION',f('VEC3',[0,0,0,0,0,0,-.01,-.025,.06])))
  const node=doc.createNode('page').setMesh(doc.createMesh().addPrimitive(p).setWeights([0]))
  doc.createScene().addChild(node)
  const key=doc.createAnimationSampler().setInput(f('SCALAR',[0,1,2])).setOutput(f('SCALAR',[0,1,0]))
  doc.createAnimation('Flex').addSampler(key).addChannel(doc.createAnimationChannel()
    .setSampler(key).setTargetNode(node).setTargetPath('weights'))
  const path=join(dir,'source.glb'),file=join(dir,'take.glb')
  await writeFile(path,await io.writeBinary(doc))
  execFileSync(native,['motion','--model',path,'--out',file],{input:JSON.stringify({op:'retime',clip:'Flex',id:'Slow',speed:.75,start_s:.25})})
  const bytes=await import('node:fs/promises').then(m=>m.readFile(file))
  const arg={op:'surface_track',revision:digest(bytes),node:'n0',triangle:0,bary:[.13,.27,.6],duration_s:3,clip:'Slow'}
  const run=req=>JSON.parse(execFileSync(native,['motion','--model',file],{input:JSON.stringify(req),stdio:'pipe'}))
  assert.throws(()=>run({...arg,revision:digest('stale')}),/surface revision changed/)
  const {tracks}=run(arg)
  const points=tracks.find(c=>c.path==='translation').values.map(v=>new Vector3(...v))
  const qs=tracks.find(c=>c.path==='rotation').values.map(v=>new Quaternion(...v).normalize())
  let peak=0,angle=0
  for(let i=0;i<288;i++){
    const t=i/96,u=Math.max(0,1-Math.abs((t-.25)*.75-1))
    const k=Math.floor(i/2),s=i/2-k
    const observed=points[k].clone().lerp(points[k+1],s)
    const expected=new Vector3(.24*.87-.006*u,.216-.015*u,.036*u)
    peak=Math.max(peak,observed.distanceTo(expected)*1000)
    const normal=new Vector3(0,-.06*u,.36-.025*u).normalize()
    const rotated=new Vector3(0,0,1).applyQuaternion(qs[k].clone().slerp(qs[k+1],s))
    angle=Math.max(angle,normal.angleTo(rotated)*180/Math.PI)
  }
  console.log('peak mm and degrees',peak,angle)
  assert.ok(peak<=.5&&angle<=2)
})
