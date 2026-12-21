import assert from 'node:assert/strict'
import test from 'node:test'
import {NodeIO} from '@gltf-transform/core'
import {sampleStock,prepareFracture,matchFracture} from '../server/structure/fracture.mjs'
import {compileAssembly} from '../server/structure/assembly.mjs'
import {verifySplit,orthogonalCells} from '../server/structure/cut-proof.mjs'
import {readStock} from '../server/structure/cut-model.mjs'
import {motion} from '../server/structure/native.mjs'
import {auditTake,bakeTake} from '../server/structure/playback.mjs'

const bin=process.env.BD_STRUCTURE_TEST_BIN
const run=async input=>(await motion(bin,input)).report

test('no collider through a re-entrant corner',()=>{
  // Z-extruded L with area 3.
  const a=[[0,0],[2,0],[2,1],[1,1],[1,2],[0,2]]
  const positions=[0,1].flatMap(z=>a.map(p=>[...p,z]))
  const top=[[0,1,3],[3,1,2],[0,3,5],[5,3,4]]
  const indices=[...top.map(t=>[...t].reverse()),...top.map(t=>t.map(i=>i+6)),
    ...a.flatMap((_,i)=>{const j=(i+1)%6;return [[i,j,j+6],[i,j+6,i+6]]})]
  const boxes=orthogonalCells({positions,indices,volume_m3:3})
  assert.equal(boxes.length,2)
  assert.ok(!boxes.some(b=>[1.5,1.5,.5].every((v,k)=>Math.abs(v-b.center[k])<=b.size[k]/2)))
  assert.equal(orthogonalCells({positions,indices,volume_m3:4}),null)
})

test('authored cuts retain pigment, anchors and both cap sides through release', {skip:!bin},async()=>{
  const {source,plan,setup}=await sampleStock()
  const f=await prepareFracture(source,plan,setup,run)
  assert.equal(f.summary.parts,3);assert.equal(f.summary.images,1)
  assert.deepEqual(f.summary.interfaces.map(c=>c.parts.length),[2,2])
  const {request,bindings}=await compileAssembly(f.source,f.recipe)
  matchFracture(f,f.recipe,bindings)
  assert.ok(bindings.every(b=>b.cut_surface_id))
  const changed=structuredClone(f.recipe);changed.bonds[0].at_m[0]+=.01
  assert.throws(()=>matchFracture(f,changed,bindings))
  const report=await run(request)
  assert.equal(report.status,'verified',JSON.stringify(report.checks))
  assert.equal(report.events[0].bond_id,'shoulder')
  const visual=f.names,take=await bakeTake(f.data,request,report,visual)
  await auditTake({source:f.data,request,report,visual,...take})
  const doc=(await new NodeIO().readBinary(take.glb)).getRoot()
  assert.equal(doc.listMaterials().length,2)
  assert.ok(doc.listTextures()[0].getImage().length)
  assert.equal(doc.listAnimations().length,1)
  const {input}=await readStock(source,plan),out=await run(input)
  for(const edit of [
    r=>delete r.self_crossing_audit,
    r=>r.self_crossing_audit.checked=false,
    r=>r.self_crossing_audit.self_crossings_detected=1,
    r=>r.pieces[0].origins.find(o=>o.barycentric).barycentric[0][0]+=.2,
    r=>r.interfaces[0].area_m2*=.98,
    r=>r.pieces[0].origins.find(o=>o.uv_m).uv_m[0][0]+=.12,
    r=>r.pieces[1].indices.pop(),
    r=>r.pieces[1].center_m[1]+=.004]){
    const bad=structuredClone(out);edit(bad);assert.throws(()=>verifySplit(input,bad))
  }
  const diagonal=structuredClone(plan);diagonal.cuts[1].normal=[1,.25,0]
  const abstain=await prepareFracture(source,diagonal,setup,run)
  assert.equal(abstain.staticOnly,true)
  assert.equal(abstain.recipe,undefined)
  const missing=structuredClone(input);missing.indices.pop()
  await assert.rejects(run(missing))
})
