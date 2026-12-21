import test from 'node:test'
import assert from 'node:assert/strict'
import {NodeIO,Document} from '@gltf-transform/core'
import {BoxGeometry} from 'three'
import sharp from 'sharp'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {rigidTable} from '../packages/viewer/rigidPlayback.ts'
const native=process.env.BLUEDRAFT_BIN
const io=new NodeIO()
test('actual CLI issues matched release and rigid texture with protected hardware',{skip:!native},async t=>{
  const dir=process.env.BD_BREAK_DIR||await mkdtemp(join(tmpdir(),'release-'))
  if(!process.env.BD_BREAK_DIR)t.after(()=>rm(dir,{recursive:true,force:true}))
  const doc=new Document(),scene=doc.createScene(),buffer=doc.createBuffer()
  const acc=(type,a)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(a)
  const image=await sharp({create:{width:2,height:2,channels:3,background:'#528ba1'}}).png().toBuffer()
  const tex=doc.createTexture().setImage(image).setMimeType('image/png')
  function box(name,x,y,z,h,textured){
    const g=new BoxGeometry(x,y,z)
    const prim=doc.createPrimitive().setIndices(acc('SCALAR',g.index.array))
    const mat=doc.createMaterial().setMetallicFactor(textured?0:.7)
    if(textured)mat.setBaseColorTexture(tex)
    for(const [kind,f] of [['POSITION','position'],['NORMAL','normal'],['TEXCOORD_0','uv']])
      prim.setAttribute(kind,acc(kind==='TEXCOORD_0'?'VEC2':'VEC3',g.attributes[f].array))
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh().addPrimitive(prim.setMaterial(mat))).setTranslation([0,h,0]))
  }
  box('link',.1,.5,.1,.75,true)
  box('hardware',.3,.15,.3,1.075,false)
  const input=join(dir,'before.glb'),spec=join(dir,'test.json'),out=join(dir,'export')
  const bytes=await io.writeBinary(doc)
  await writeFile(input,bytes)
  const experiment={plane_y_m:.75,density_kg_m3:400,tensile_strength_pa:4000,rated_force_n:20,overload_n:45,load_start_s:.6,duration_s:2}
  const cmd=()=>execFileSync(process.execPath,[resolve('bin/bluedraft-companion.mjs'),'release-test',input,spec,out],{stdio:'pipe'})
  await writeFile(spec,JSON.stringify({node:'link',experiment}))
  cmd()
  assert.throws(cmd,/EEXIST/)
  const report=JSON.parse(await readFile(join(out,'experiment.json')))
  assert.equal(report.rated.overall_state,'intact_held')
  assert.equal(report.overload.overall_state,'overload_failed')
  assert.ok(Math.abs(report.capacity_n-40)<1e-4)
  assert.equal(report.release_time_s,.6)
  assert.ok(report.shape.volume_error<1e-8)
  const data=await readFile(join(out,'poses.rgba32f'))
  const after=(await io.read(join(out,'release.glb'))).getRoot()
  assert.ok(image.equals(after.listTextures()[0].getImage()))
  assert.deepEqual(after.listNodes().find(n=>n.getName()==='hardware').getTranslation(),[0,1.075,0])
  const sampler=after.listAnimations()[0].listSamplers()[0]
  const times=sampler.getInput().getArray(),translations=sampler.getOutput().getArray()
  const asBuf=b=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)
  const poses=rigidTable(report.layout,asBuf(data))
  assert.throws(()=>rigidTable({...report.layout,width:8},asBuf(data)))
  const damaged=Buffer.from(data);damaged.writeFloatLE(.5,64+12)
  assert.throws(()=>rigidTable(report.layout,asBuf(damaged)))
  for(let i=1;i<times.length;i++){
    const {x:a,y:b,z:u}=poses.sample(.5*(times[i]+times[i-1]))
    assert.equal(a,i-1);assert.equal(b,i)
    const y=poses.data[a*16+9]*(1-u)+poses.data[b*16+9]*u
    assert.ok(Math.abs(y-(translations[a*3+1]+translations[b*3+1])*.5)<1e-7)
  }
  assert.ok(times.length>480&&data.length===64*times.length)
  for(let i=0;i<times.length;i++){
    assert.equal(data.readFloatLE(i*64+44),times[i])
    for(let j=0;j<3;j++)assert.equal(data.readFloatLE(i*64+32+j*4),translations[i*3+j])
    const expected=-Math.min(.5,.5*(9.81+45)*Math.max(0,times[i]-.6)**2)
    assert.ok(Math.abs(translations[i*3+1]-expected)<1e-6)
  }
  for(const n of after.listNodes().filter(n=>n.getName().startsWith('link'))){
    const [surf,cap]=n.getMesh().listPrimitives()
    assert.ok(surf.getMaterial().getBaseColorTexture())
    assert.ok(surf.getAttribute('TEXCOORD_0').getCount()===surf.getAttribute('POSITION').getCount())
    assert.equal(cap.getAttribute('NORMAL').getElement(0,[])[1],n.getName()==='link'?-1:1)
  }
  await writeFile(spec,JSON.stringify({node:'link',experiment:{...experiment,overload_n:25}}))
  assert.throws(cmd,/bracket/)
  assert.ok((await readFile(input)).equals(bytes))
})
