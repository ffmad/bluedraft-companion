import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Document,NodeIO} from '@gltf-transform/core'
import {lockedPrefix,restorePrefix} from '../server/film/character-score.mjs'
import {verifyEdit} from '../server/film/direct-motion.mjs'

// Two weights per key. Comparing only one scalar per time sample would
// miss changes in the last two protected weights.
async function clip(second,third,width=2){
  const d=new Document(),b=d.createBuffer()
  const a=(type,values)=>d.createAccessor().setBuffer(b).setType(type).setArray(new Float32Array(values))
  const prim=d.createPrimitive().setAttribute('POSITION',a('VEC3',[0,0,0,1,0,0,0,1,0]))
  for(let i=0;i<width;i++){
    prim.addTarget(d.createPrimitiveTarget().setAttribute('POSITION',a('VEC3',[0,0,0,0,0,0,.1*i,0,0])))
  }
  const node=d.createNode().setMesh(d.createMesh().addPrimitive(prim).setWeights(Array(width).fill(0)))
  const bone=d.createNode()
  d.createScene().addChild(node).addChild(bone)
  const anim=d.createAnimation('Performance').setExtras({bluedraft:{source:'organic'}})
  const time=a('SCALAR',[0,1,2])
  function add(n,path,out){
    const sampler=d.createAnimationSampler().setInput(time).setOutput(out)
    anim.addSampler(sampler).addChannel(d.createAnimationChannel().setTargetNode(n).setTargetPath(path).setSampler(sampler))
  }
  add(bone,'translation',a('VEC3',[0,0,0,0,0,0,0,0,0]))
  add(bone,'rotation',a('VEC4',[0,0,0,1,0,0,0,1,0,0,0,1]))
  add(node,'weights',a('SCALAR',[0,second,third].flatMap(v=>[...Array(width-1).fill(0),v])))
  // Mirror the native writer's one tightly packed bufferView per channel.
  const raw=Buffer.from(await new NodeIO().writeBinary(d)),end=20+raw.readUInt32LE(12)
  const doc=JSON.parse(raw.subarray(20,end))
  for(const s of doc.animations[0].samplers){
    s.interpolation='LINEAR'
    for(const index of [s.input,s.output]){
      const k=doc.accessors[index],view=doc.bufferViews[k.bufferView]
      const byteLength=k.count*4*({SCALAR:1,VEC3:3,VEC4:4}[k.type])
      k.bufferView=doc.bufferViews.push({buffer:0,byteOffset:(view.byteOffset??0)+(k.byteOffset??0),byteLength})-1
      k.byteOffset=0
    }
  }
  const body=Buffer.from(JSON.stringify(doc)),json=Buffer.alloc(Math.ceil(body.length/4)*4,32)
  body.copy(json)
  const out=Buffer.concat([raw.subarray(0,20),json,raw.subarray(end)])
  out.writeUInt32LE(out.length,8)
  out.writeUInt32LE(json.length,12)
  return out
}

test('a protected turn preserves all weights, rejects a new shape count and allows a different ending',async()=>{
  const first=await clip(.25,.25),changed=await clip(.75,.5)
  const lock=lockedPrefix(first,'Performance',1)
  assert.deepEqual(lock.shapes[0].keys,[0,0,0,.25])
  await assert.rejects(verifyEdit(first,'Performance',changed,1,true),/protected pose/)
  await assert.rejects(verifyEdit(first,'Performance',await clip(.25,.5,3),1,true),/width/)
  const after=restorePrefix(changed,lock)
  assert.deepEqual(lockedPrefix(after,'Performance',2).shapes[0].keys,[0,0,0,.25,0,.5])
  assert.equal((await verifyEdit(first,'Performance',after,1,true)).protectedKeys,6)
})
