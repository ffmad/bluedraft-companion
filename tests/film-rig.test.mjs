import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {Document,NodeIO} from '@gltf-transform/core'
import {CylinderGeometry,BoxGeometry,Color} from 'three'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import {compileScene,assembleGlb} from '../server/film/scene-compile.mjs'
import {playbackTake} from '../packages/viewer/takeFile.ts'
import {digest} from '../server/film/compile.mjs'

const native=process.env.BLUEDRAFT_BIN
const io=new NodeIO()
const build=async()=>{
  const doc=new Document(),buffer=doc.createBuffer(),scene=doc.createScene()
  const acc=(type,a)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(a)
  function node(name,p,parent,items=[]){
    const n=doc.createNode(name).setTranslation(p)
    if(items.length){
      const mesh=doc.createMesh()
      for(const [geometry,color,metal=0] of items){
        const g=geometry.index?geometry.toNonIndexed():geometry
        const mat=doc.createMaterial().setBaseColorFactor([...new Color(color).toArray(),1]).setMetallicFactor(metal).setRoughnessFactor(.38)
        mesh.addPrimitive(doc.createPrimitive().setMaterial(mat).setAttribute('POSITION',acc('VEC3',g.attributes.position.array))
          .setAttribute('NORMAL',acc('VEC3',g.attributes.normal.array)))
      }
      n.setMesh(mesh)
    }
    parent.addChild(n)
    return n
  }
  const rim=(r,w)=>new CylinderGeometry(r,r,w,32).rotateZ(Math.PI/2)
  const round=(x,y,z,r)=>new RoundedBoxGeometry(x,y,z,2,r)
  const root=node('carrier',[0,.25,0],scene)
  const body=node('shell',[0,.05,0],root,[
    [round(.47,.215,.67,.054),'#e87833'],[round(.48,.072,.68,.025).translate(0,-.07,0),'#143244'],
    [round(.23,.13,.22,.035).translate(0,.147,-.065),'#204459',.32],
    [round(.25,.038,.019,.009).translate(0,.03,.333),'#a4ffdb']])
  const wheels=[],bindings={}
  for(const s of [-1,1])for(const d of [1,-1]){
    const id='n'+(2+wheels.length)
    node(id,[s*.28,-.15,d*.22],body,[
      [rim(.15,.088),'#182331'],[rim(.106,.092),'#4c6b71',.52],[rim(.068,.097),'#ffdbc3',.22],
      [new BoxGeometry(.1,.025,.046).translate(0,.035,0),'#143244']])
    wheels.push({node:id,axis:[1,0,0],radius_m:.15})
    bindings[id]={joint:{kind:'spin',axis:[1,0,0],radius_m:.15}}
  }
  node('lens',[0,.27,-.058],body,[[round(.28,.16,.16,.054),'#fff0d5'],
    [round(.23,.11,.04,.02).translate(0,0,.074),'#102435'],
    ...[-1,1].map(s=>[round(.035,.058,.011,.005).translate(s*.056,0,.095),'#7bfadd'])])
  const score={bindings,capabilities:{wheels,gaze_chains:[{id:'sensor',nodes:['n6'],forward_local:[0,0,1]}]},
    beats:[{id:'in',kind:'approach',start_s:0,end_s:1.1,distance_m:.92,target:[0,.52,.92]},
      {id:'look',kind:'pause_notice',start_s:1.1,end_s:1.7,target:[.52,.65,1.8]},
      {id:'back',kind:'hesitate_recoil',start_s:1.7,end_s:2.1,target:[.52,.65,1.8]},
      {id:'out',kind:'retreat',start_s:2.1,end_s:3,distance_m:.45}]}
  return {score,src:Buffer.from(await io.writeBinary(doc))}
}
test('authored vehicle gets two reproducible takes, exports and respects world lock',{skip:!native},async t=>{
  const dir=process.env.BD_RIG_DIR||await mkdtemp(join(tmpdir(),'film-rig-'))
  if(!process.env.BD_RIG_DIR)t.after(()=>rm(dir,{recursive:true,force:true}))
  const {src,score}=await build()
  const file=join(dir,'source.glb')
  await writeFile(file,src)
  const signal=new AbortController().signal
  const ctx={seconds:3,signal,revision:1,assets:new Map([['pin1',{file,sha:digest(src)}]])}
  const scene={title:'Signal',intention:'Approach, notice, then retreat',materials:{paper:['fffffe',.34]},
    actors:[{id:'drifter',use:'pin1',performance:{score,take:'take_measured'}}],
    shots:[{subject:'drifter',eye:[1250,-2050,800],target:[0,-500,320],until:1.1},
      {subject:'drifter',eye:[-1120,-2450,630],target:[0,-670,290]}]}
  const go=async folder=>{
    const out=join(dir,folder);await mkdir(out)
    const result=await compileScene(out,scene,ctx)
    await assembleGlb(out,result,signal)
    const p=result.assembly.geometry.drifter.performance
    assert.equal(p.choices.length,2)
    assert.notEqual(p.choices[0].digest,p.choices[1].digest)
    const doc=await io.read(join(out,'scene.glb'))
    const clips=doc.getRoot().listAnimations()
    assert.equal(clips.length,2)
    assert.equal(clips[0].getName(),'Performance')
    assert.equal(clips[1].getName(),'drifter / '+(p.clip==='take_measured'?'take_alert':'take_measured'))
    assert.equal(clips[1].listChannels().length,clips[0].listChannels().length)
    const bytes=Uint8Array.from(await readFile(join(out,'scene.glb'))).buffer
    const original=digest(Buffer.from(bytes))
    for(const [i,animation] of clips.entries()){
      const saved=playbackTake(bytes,i,animation.getName())
      const single=(await io.readBinary(new Uint8Array(saved))).getRoot().listAnimations()
      assert.equal(single.length,1)
      assert.equal(single[0].getName(),animation.getName())
      const poses=clip=>clip.listChannels().map(c=>[c.getTargetNode().getName(),c.getTargetPath(),c.getSampler().getOutput().getArray()])
      assert.deepEqual(poses(single[0]),poses(animation))
      assert.throws(()=>playbackTake(bytes,i,clips[1-i].getName()))
      assert.throws(()=>playbackTake(bytes.slice(0,-4),i,animation.getName()))
    }
    assert.equal(digest(Buffer.from(bytes)),original)
    const channels=clips[0].listChannels()
    const track=(suffix,path)=>channels.find(c=>c.getTargetNode().getName().endsWith('__'+suffix)&&c.getTargetPath()===path).getSampler()
    const travel=track('carrier','translation').getOutput().getArray()
    assert.ok(Math.abs(Math.max(...travel)-.92)<1e-4)
    assert.ok(Math.abs(travel.at(-1)-.47)<.3)
    const q=track('n2','rotation').getOutput().getArray()
    assert.ok(q.some((x,i)=>i%4===0&&Math.abs(x)>.95))
    return {travel,q,clip:p.clip}
  }
  const a=await go('a')
  scene.actors[0].performance.take='take_alert'
  const b=await go('b')
  assert.notDeepEqual(a.travel,b.travel)
  scene.actors[0].performance.take='take_measured'
  assert.deepEqual(a,await go('restored'))
  score.locks=[{kind:'world_contact',node:'n0',start_s:0,end_s:1,tolerance_m:.0001}]
  await assert.rejects(go('blocked'),/lock|unresolved|performance/i)
  assert.deepEqual(await readFile(file),src)
  assert.throws(()=>execFileSync(native,['motion','--model',file],{input:JSON.stringify({op:'perform',
    authority:{source_digest:'a'.repeat(64)}}),stdio:'pipe'}))
})

test('two independent pivots share an added carrier, their mesh leaves stay rigid',{skip:!native},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'film-pivots-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const doc=new Document(),buffer=doc.createBuffer(),scene=doc.createScene()
  const g=new BoxGeometry(.2,.12,.04).toNonIndexed()
  const positions=doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(g.attributes.position.array)
  const mesh=doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION',positions))
  for(const sign of [-1,1]){
    const payload=doc.createNode().setMesh(mesh).setTranslation([.12*sign,0,0])
    scene.addChild(doc.createNode('axis'+sign).setTranslation([.17*sign,.3,0]).addChild(payload))
  }
  const bytes=Buffer.from(await io.writeBinary(doc))
  const file=join(dir,'source.glb'),out=join(dir,'new.glb')
  await writeFile(file,bytes)
  const inv=JSON.parse(execFileSync(native,['motion','--model',file],{input:'{"op":"inventory"}',encoding:'utf8'}))
  const [left,right]=['axis-1','axis1'].map(name=>inv.nodes.find(n=>n.name===name).id)
  const pivot={joint:{kind:'hinge',axis:[0,0,1],range_deg:[-35,35]}}
  const score={op:'perform',duration_s:3,fps:48,bindings:{[left]:pivot,[right]:pivot},
    beats:[{id:'lift',kind:'actuate',start_s:0,end_s:2,joint_targets:{[left]:-24,[right]:14}},
           {id:'hold',kind:'settle',start_s:2,end_s:3,joint_targets:{[left]:-24,[right]:14}}]}
  const report=JSON.parse(execFileSync(native,['motion','--model',file,'--out',out],
    {input:JSON.stringify(score),encoding:'utf8'}))
  assert.equal(report.status,'ok',JSON.stringify(report).slice(0,300))
  const root=(await io.read(out)).getRoot()
  const roots=root.listScenes()[0].listChildren()
  assert.equal(roots.length,1)
  assert.equal(roots[0].listChildren().length,2)
  for(const anim of root.listAnimations()){
    const channels=anim.listChannels().filter(c=>c.getTargetPath()==='rotation')
    for(const [name,angle] of [['axis-1',-24],['axis1',14]]){
      const samples=channels.find(c=>c.getTargetNode().getName()===name).getSampler().getOutput().getArray()
      assert.ok(Math.abs(samples.at(-2)-Math.sin(angle*Math.PI/360))<1e-4)
    }
  }
  assert.equal(root.listAnimations().length,2)
  const bin=b=>b.subarray(b.readUInt32LE(12)+28)
  assert.ok(bin(await readFile(out)).subarray(0,bin(bytes).length).equals(bin(bytes)))
  assert.deepEqual(await readFile(file),bytes)
})
