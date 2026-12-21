import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {NodeIO,Document} from '@gltf-transform/core'
import sharp from 'sharp'
import {compileScene,assembleGlb} from '../server/film/scene-compile.mjs'
import {digest} from '../server/film/compile.mjs'
import {protectMotion} from '../server/film/scene-director.mjs'
import {performanceClock} from '../server/cine-session.mjs'
import {rigSummary} from '../server/film/performance.mjs'
import {validateStageShotPlan} from '../server/stage-shot.mjs'
import {pinActions} from '../server/film/scene-production.mjs'

const io=new NodeIO()
const native=process.env.BLUEDRAFT_BIN
const signal=new AbortController().signal
const fixture=async()=>{
  const doc=new Document(),scene=doc.createScene('Main'),bin=doc.createBuffer()
  const acc=(type,data)=>doc.createAccessor().setBuffer(bin).setType(type).setArray(
    data instanceof Uint16Array?data:new Float32Array(data))
  const pixel=await sharp({create:{width:8,height:8,channels:3,background:'#0cb28b'}}).png().toBuffer()
  const image=doc.createTexture().setImage(pixel).setMimeType('image/png')
  const mat=doc.createMaterial('Jade').setBaseColorTexture(image).setDoubleSided(true).setMetallicFactor(.22)
  const shape=doc.createPrimitive().setMaterial(mat)
    .setIndices(acc('SCALAR',new Uint16Array([0,1,2,0,2,3])))
    .setAttribute('POSITION',acc('VEC3',[-.5,0,0,.5,0,0,.5,1,0,-.5,1,0]))
    .setAttribute('NORMAL',acc('VEC3',Array(4).fill([0,0,1]).flat()))
    .setAttribute('TEXCOORD_0',acc('VEC2',[0,0,1,0,1,1,0,1]))
    .setAttribute('JOINTS_0',acc('VEC4',new Uint16Array([0,0,0,0,0,0,0,0,1,0,0,0,1,0,0,0])))
    .setAttribute('WEIGHTS_0',acc('VEC4',Array(4).fill([1,0,0,0]).flat()))
  shape.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION',acc('VEC3',[0,0,0,0,0,0,.2,0,0,-.2,0,0])))
  const mesh=doc.createMesh('Panel').addPrimitive(shape).setWeights([0])
  const parent=doc.createNode('Support'),tip=doc.createNode('Sleeve').setExtras({socketId:'hook',prompt:'private'})
  parent.addChild(tip)
  const skin=doc.createSkin().addJoint(parent).addJoint(tip).setSkeleton(parent)
    .setInverseBindMatrices(acc('MAT4',Array(2).fill([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]).flat()))
  const panel=doc.createNode('Flag').setMesh(mesh).setSkin(skin)
  scene.addChild(panel).addChild(parent)
  for(const [name,k] of [['Fold',1],['Unfold',-1]]){
    const action=doc.createAnimation(name),times=acc('SCALAR',[0,1,2])
    function move(node,path,type,values){
      const sampler=doc.createAnimationSampler().setInput(times).setOutput(acc(type,values))
      action.addSampler(sampler).addChannel(doc.createAnimationChannel().setSampler(sampler).setTargetNode(node).setTargetPath(path))
    }
    move(tip,'translation','VEC3',[0,0,0,0,0,k*.35,0,0,0])
    move(parent,'translation','VEC3',[0,0,0,.1,0,0,0,0,0])
    move(panel,'weights','SCALAR',[0,1,0])
  }
  return Buffer.from(await io.writeBinary(doc))
}
const scene=p=>({title:'Wind study',intention:'Maintain motion across a cut',materials:{paper:['ffeedd',.3]},
  actors:[{id:'display',use:'pin1',performance:p}],
  shots:[{subject:'display',eye:[0,-3000,500],target:[0,0,500],until:1.1},
    {subject:'display',eye:[1600,-2500,900],target:[0,0,500]}]})
function sample(file,clip,t,out) {
  execFileSync(native,['sample',file,'--clip',clip,'--time',String(t),'--out',out])
}
const inDir=async fn=>{
  const dir=process.env.BD_PERFORMANCE_DIR||await mkdtemp(join(tmpdir(),'performance-'))
  try{return await fn(dir)}finally{if(!process.env.BD_PERFORMANCE_DIR)await rm(dir,{recursive:true,force:true})}
}
test('performance locks include ancestors and do not block camera changes',()=>{
  const a=scene({clip:'Fold',locked:true})
  a.actors[0].parent='mast';a.actors.push({id:'mast',pos:[0,0,0]})
  const b=structuredClone(a);b.shots[0].fov=32
  assert.doesNotThrow(()=>protectMotion(a,b))
  b.actors[1].pos[1]=300
  assert.throws(()=>protectMotion(a,b),/Locked/)
})
test('clip choices validate the actual selected revision and do not expose extras',()=>inDir(async dir=>{
  const bytes=await fixture(),file=join(dir,'source.glb')
  await writeFile(file,bytes)
  const {mtimeMs}=await import('node:fs/promises').then(m=>m.stat(file))
  const mtime=Math.round(mtimeMs)
  const host={projects:()=>[{id:'object',dir,primaryGlbUrl:'x',glbs:[{name:'source.glb',url:'x',mtimeMs:mtime}]}]}
  assert.deepEqual(await pinActions(host,{id:'object',mtime}),{digest:digest(bytes),clips:['Fold','Unfold']})
  await assert.rejects(pinActions(host,{id:'object',mtime:mtime+1}))
  assert.ok(!JSON.stringify(rigSummary(bytes)).includes('private'))
}))
test('painted skin and morph survive a shot cut with original clips intact',{skip:!native},()=>inDir(async dir=>{
  const source=await fixture(),file=join(dir,'input.glb')
  await writeFile(file,source)
  const ctx={signal,seconds:3,revision:1,assets:new Map([['pin1',{file,sha:digest(source)}]])}
  const raw=scene({clip:'Unfold',speed:.8,start_s:.2})
  const result=await compileScene(dir,raw,ctx)
  const merged=await assembleGlb(dir,result,signal)
  assert.ok(merged.animated)
  const model=join(dir,'scene.glb'),bytes=await readFile(model)
  const real=(await io.readBinary(bytes)).getRoot()
  assert.equal(real.listSkins().length,1)
  const sceneRoots=real.getDefaultScene().listChildren()
  assert.ok(sceneRoots.some(n=>n.getSkin()===real.listSkins()[0]))
  assert.ok(!sceneRoots.includes(real.listSkins()[0].getSkeleton()))
  assert.equal(real.listAnimations().length,1)
  assert.equal(real.listAnimations()[0].listChannels().length,4)
  assert.ok(!bytes.includes('private'))
  assert.ok(bytes.includes('hook'))
  const tex=r=>r.listMaterials()[0].getBaseColorTexture().getImage()
  assert.deepEqual(tex(real),tex((await io.readBinary(source)).getRoot()))
  assert.deepEqual(source,await readFile(join(dir,'source_display.glb')))
  const edited=await readFile(join(dir,'actor_display.glb'))
  const bin=b=>b.subarray(28+b.readUInt32LE(12))
  assert.deepEqual(bin(edited).subarray(0,bin(source).length),bin(source))
  assert.deepEqual(rigSummary(edited).clips,['Fold','Unfold','Timed_display'])
  const cut=JSON.parse(await readFile(join(dir,'shot2.json')))
  const a=validateStageShotPlan(cut).actors[0]
  assert.equal(performanceClock({...a,clipDurationS:2.7},0),26/24)
  for(const t of [0,.2,.7,25/24,26/24,1.10,27/24,1.45,2.03,2.8]){
    const out=join(dir,'pose-'+t+'.glb')
    sample(model,'Performance',t,out)
    const pose=await io.read(out)
    const p=pose.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION').getElement(2,[])
    const u=Math.max(0,1-Math.abs((t-.2)*.8-1))
    assert.ok(Math.hypot(p[0]-(.5+.3*u),p[1]-1,p[2]+.35*u)<1e-5,JSON.stringify({p,t,u}))
  }
  const rebuilt=join(dir,'reopened')
  await mkdir(rebuilt)
  const again=await compileScene(rebuilt,JSON.parse(await readFile(join(dir,'design.json'))),ctx)
  assert.equal(again.assembly.sourceDigest,result.assembly.sourceDigest)
  await assert.rejects(compileScene(rebuilt,scene({clip:'unknown'}),ctx),/Unknown/)
  assert.throws(()=>execFileSync(native,['motion','--model',file,'--out',file],{
    input:JSON.stringify({op:'retime',clip:'Fold',id:'One'}),stdio:'pipe'}))
  assert.deepEqual(await readFile(file),source)
}))
