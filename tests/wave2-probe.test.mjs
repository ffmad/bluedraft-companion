import test from 'node:test'
import assert from 'node:assert/strict'
import {Document,NodeIO} from '@gltf-transform/core'
import {BoxGeometry} from 'three'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {probeSource,preservesProbe} from '../server/source-probe.mjs'

const sha=b=>createHash('sha256').update(b).digest('hex')
async function block(dx){
  const doc=new Document(),buf=doc.createBuffer(),g=new BoxGeometry(.08,.05,.022)
  const attr=(type,array)=>doc.createAccessor().setType(type).setArray(array).setBuffer(buf)
  const mesh=doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION',attr('VEC3',g.attributes.position.array))
    .setIndices(attr('SCALAR',g.index.array)))
  doc.createScene().addChild(doc.createNode('case').setMesh(mesh).setTranslation([dx,0,0]))
  return new NodeIO().writeBinary(doc)
}

test('registered GLB is bound to measured source and frame, missing tool abstains',async t=>{
  const work=mkdtempSync(join(tmpdir(),'probe-source-'))
  t.after(()=>rmSync(work,{recursive:true,force:true}))
  mkdirSync(join(work,'refs'))
  const b=await block(.003),a=await block(0)
  const args={work,rawPath:'result.glb',rawHash:sha(b),bin:join(work,'no-builder')}
  writeFileSync(join(work,args.rawPath),b)
  writeFileSync(join(work,'refs/source.glb'),a)
  assert.equal(await probeSource(args),null)
  const write=views=>writeFileSync(join(work,'refs/source-probe.json'),JSON.stringify({
    schema:'bluedraft.registered-source.v1',frame:'Y-up',pose:'rest',reference_sha256:sha(a),
    options:{views,resolution:64,scale_mode:'metric',slices:[0,1,2,3,4].map(at=>({axis:'z',at,scan_axis:'x',scan_at:3}))}
  }))
  write(['front'])
  assert.equal((await probeSource(args)).summary.status,'unknown')
  if(!process.env.BD_PROBE_BIN)return
  args.bin=process.env.BD_PROBE_BIN
  const one=await probeSource(args)
  assert.equal(one.summary.status,'partial',JSON.stringify(one.summary))
  assert.equal(one.summary.translation[2],null)
  write(['right','left','front','back','top','bottom'])
  const all=await probeSource(args)
  assert.ok(Number.isFinite(all.summary.translation?.[0]),JSON.stringify(all.summary))
  assert.ok(Math.abs(all.summary.translation[0]-3)<=all.summary.cell)
  assert.equal(all.summary.sections.length,4)
  assert.equal(all.coverage.length,5)
  const lost=structuredClone(all)
  assert.equal(all.coverage[4].status,'measured')
  lost.coverage[4].status='unknown'
  assert.equal(preservesProbe(all,lost),false)
  assert.equal(preservesProbe(all,all),true)
  assert.equal(preservesProbe(all,one),false)
  writeFileSync(join(work,'refs/source.glb'),b)
  assert.equal((await probeSource(args)).summary.status,'unknown')
})
