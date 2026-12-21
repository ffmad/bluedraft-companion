import {test} from 'node:test'
import assert from 'node:assert/strict'
import {directScore,timeEdit,localBeats,clockFor} from '../server/film/direction-score.mjs'
import {startPerformance,verifyEdit} from '../server/film/direct-motion.mjs'
import {Document,NodeIO} from '@gltf-transform/core'

const intent={body:{prompt:'Advance slowly, wait, recoil, then reverse',provider:'local'},rig:{motion_hints:{}},height:.8,seconds:4}
test('offline direction compiles from words, composes time against the source, refuses unsupported orders',async()=>{
  const p=await directScore(intent)
  assert.deepEqual(p.intent.map(x=>x.action),['approach','hold','recoil','retreat'])
  assert.equal(p.beats.at(-1).end_s,4)
  assert.throws(()=>localBeats('fly and land'))
  const q=await directScore({...intent,parent:p,body:{provider:'local',prompt:'hold longer, back up faster',keepThrough:1}})
  assert.equal(p.frames[0],q.frames[0])
  assert.ok(q.frames[1]>p.frames[1]&&q.frames[3]<p.frames[3])
  assert.deepEqual(clockFor(p.beats,q.frames).at(-1),[4,4])
  assert.deepEqual(p.beats,q.beats)
  assert.throws(()=>timeEdit([32,32,32],[{beat:1,factor:2}],1))
  await assert.rejects(directScore({...intent,parent:p,body:{keepThrough:1,frames:[10,70,70,42]}}),/protected/)
  await assert.rejects(directScore({...intent,parent:p,body:{frames:p.frames}}),/unchanged/)
})
test('scene bytes, node names and local observations stay out of model requests',async()=>{
  let message
  const host={models:{prepare:async()=>({send:async text=>{message=text;return '{"beats":[{"action":"look","weight":0.8,"gaze":"down"},{"action":"approach","weight":2}]}'}})}}
  const body={prompt:'Look down first, approach',model:'test',provider:'test',data:'sensitive.glb',title:'private'}
  const p=await directScore({...intent,body,host,rig:{bindings:{robot:{id:2}}}})
  assert.ok(!/sensitive|private|robot/.test(message))
  assert.equal(p.beats[0].target[1],0)
  assert.equal(p.beats[0].kind,'pause_notice')
  host.models.prepare=async()=>({send:async()=>JSON.stringify({beats:[{action:'recoil',weight:1,bindings:{}}]})})
  await assert.rejects(directScore({...intent,body,host}),/Unknown beat/)
  assert.throws(()=>startPerformance({},{...body,seconds:4},'invalid'),/Confirm/)
})
test('protect exported key times through a boundary and preserve all poses',async()=>{
  const sample=async(times=[0,1,2,3],last=3)=>{
    const doc=new Document(),buf=doc.createBuffer(),scene=doc.createScene(),node=doc.createNode()
    scene.addChild(node)
    const a=(type,v)=>doc.createAccessor().setType(type).setArray(new Float32Array(v)).setBuffer(buf)
    const s=doc.createAnimationSampler().setInput(a('SCALAR',times)).setOutput(a('VEC3',[0,0,0,0,0,1,0,0,2,0,0,last]))
    doc.createAnimation('Performance').addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath('translation').setSampler(s))
    return new NodeIO().writeBinary(doc)
  }
  const bytes=await sample()
  const verify=async v=>verifyEdit(bytes,'Performance',await v,1)
  assert.deepEqual(await verify(sample([0,1,2.4,3])),{until:1,channels:1,protectedKeys:2,changed:1})
  await assert.rejects(verify(sample([0,1,2.4,3],4)),/poses/)
  await assert.rejects(verify(sample([0,1.1,2,3])),/protected/)
  await assert.rejects(verify(sample()),/no change/)
  await assert.rejects(verifyEdit(bytes,'Performance',await sample(),0,true),/unchanged/)
  await assert.rejects(verifyEdit(bytes,'Performance',await sample([0,1.2,2,3]),1,true),/boundary/)
  assert.ok((await verifyEdit(bytes,'Performance',await sample([0,1,2,3],6),1,true)).protectedKeys>0)
})

test('replace only the unprotected ending and bind camera-independent rhythm to beats',async()=>{
  const p=await directScore(intent)
  const q=await directScore({...intent,parent:p,body:{provider:'local',prompt:'Look up then reverse',replace:true,keepThrough:1}})
  assert.deepEqual(q.beats[0],p.beats[0])
  assert.equal(q.beats[1].start_s,p.beats[0].end_s)
  assert.deepEqual(q.intent.map(b=>b.action),['approach','look','retreat'])
  assert.ok(q.beats[1].target[1]>intent.height)
  const r=await directScore({...intent,period:.75})
  assert.deepEqual(r.frames.slice(1,3),[36,36])
})

test('a tracked landmark transfers only its measured rhythm, rejecting static and broken evidence',
  {skip:!process.env.BLUEDRAFT_BIN},async()=>{
    const {readRhythm}=await import('../server/film/direct-motion.mjs')
    const {default:sharp}=await import('sharp')
    const background_px=[[24,25],[218,24],[24,157],[213,157]], marker_px=[112,91]
    const observed=async mode=>{
      const frames=[]
      for(let i=0;i<96;i++){
        const image=Buffer.alloc(252*186,49)
        const stamp=(x,y,id)=>{
          for(let u=-5;u<=5;u++)for(let v=-5;v<=5;v++)
            image[(y+v)*252+x+u]=((u+8)*(v+12)*151+id*195+(u-4)*41)&255
        }
        const pan=Math.round(5*Math.sin(i*.13))
        background_px.forEach(([x,y],j)=>stamp(x+pan,y,j))
        const motion=mode==='still'?0:Math.round(17*Math.sin(i*Math.PI/12))
        if(mode!=='lost'||i!==73)stamp(112+pan+motion,91,7)
        const bytes=await sharp(image,{raw:{width:252,height:186,channels:1}}).png().toBuffer()
        frames.push({time_s:i/24,png_base64:bytes.toString('base64')})
      }
      return readRhythm(process.cwd(),{op:'observe_frames',calibration:{kind:'rhythm'},joint:'n7',background_px,marker_px,frames},new AbortController().signal)
    }
    const result=await observed('periodic')
    assert.ok(Math.abs(result.period-1)<.05)
    assert.ok(result.heldoutErrorPx<result.baselinePx)
    for(const mode of ['still','lost']) await assert.rejects(observed(mode))
  })
