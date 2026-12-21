import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {Document,NodeIO} from '@gltf-transform/core'
import {BoxGeometry} from 'three'
import {DesignBrain} from '@bluedraft/brain'
import {createPhysicsReceipt,validatePhysicsReceipt} from '@bluedraft/brain/physics-receipt.mjs'
import {verifyPhysics} from '../server/gravity-verify.mjs'

const caseOf=(rail=true)=>({
  schema:'bluedraft.physics-case.v1',floor_level_m:0,drop:{body:'article',support:'shelf'},
  bodies:['shelf','article',...rail?['frame','tray']:[]].map((id,i)=>({id,held:i%2===0,mass_kg:[8,.25,15,1.45][i],initial_velocity_mps:[0,0,0]})),
  ...rail?{slide:{body:'tray',frame:'frame',axis:[1,0,0],stroke_m:.14,detent_m:.004,preload_n:14,load_n:10,effort_n:25,damping_ns_m:32}}:{}
})
async function solidCase(spec,bracket=false,sealed=false){
  const doc=new Document(),scene=doc.createScene('Rig'),buffer=doc.createBuffer()
  const acc=(type,a)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(a)
  function add(name,box,center){
    const shape=new BoxGeometry(...box)
    const prim=doc.createPrimitive().setIndices(acc('SCALAR',shape.index.array))
    for(const field of ['position','normal'])prim.setAttribute(field.toUpperCase(),acc('VEC3',shape.attributes[field].array))
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh().addPrimitive(prim)).setTranslation(center))
  }
  if(bracket){
    spec.bodies[0].nodes=['left','sill','right']
    add('left',[.04,.42,.16],[-.2,.21,0]);add('right',[.04,.42,.16],[.2,.21,0])
    add('sill',[.44,.02,.16],[0,.43,0])
    add('article',[.08,.05,.04],[.087,.493,.012])
    spec.slide.axis=[0,0,1]
  }else {
    add('shelf',[.6,.05,.4],[0,.425,0])
    add('article',[.09,.08,.09],[0,.53,0])
  }
  if(spec.slide){
    add('frame',[.2,.06,.3],[.75,.03,0])
    add('tray',[.18,.06,.2],[.75,.11,0])
  }
  if(sealed){
    // One primitive with a thin real hole. A wrapping cuboid would erase it.
    const p=doc.getRoot().listMeshes()[0].listPrimitives()[0]
    // Four rails in a single mesh with an 8 x 12 mm through-hole.
    const points=[],normals=[],indices=[]
    for(const [w,d,x,z] of [[.296,.4,.152,0],[.296,.4,-.152,0],[.008,.194,0,.103],[.008,.194,0,-.103]]){
      const g=new BoxGeometry(w,.05,d).translate(x,0,z)
      indices.push(...g.index.array.map(i=>i+points.length/3))
      points.push(...g.attributes.position.array);normals.push(...g.attributes.normal.array)
    }
    p.getIndices().setArray(new Uint16Array(indices))
    p.getAttribute('POSITION').setArray(new Float32Array(points))
    p.getAttribute('NORMAL').setArray(new Float32Array(normals))
  }
  return Buffer.from(await new NodeIO().writeBinary(doc))
}
async function work(t,name){
  const path=await mkdtemp(join(process.env.BD_EVIDENCE||tmpdir(),name))
  if(!process.env.BD_EVIDENCE)t.after(()=>rm(path,{force:true,recursive:true}))
  return path
}

test('host verifies both primary claims, reopens scoped evidence and invalidates changed forces',async t=>{
  const scenario=caseOf(),glb=await solidCase(scenario),dir=await work(t,'gravity-')
  const identity={workspace:'tests',projectId:'shelf',assetId:'article',edition:'remake',branch:'main'}
  const brain=new DesignBrain(join(dir,'brain'),{modelDir:'off'})
  const result=await verifyPhysics({glb,scenario,brain,identity}).finally(()=>brain.close())
  const {receipt,validation,consumer}=result
  await writeFile(join(dir,'rig.glb'),glb)
  await writeFile(join(dir,'case.json'),JSON.stringify(scenario))
  await writeFile(join(dir,'proof.json'),JSON.stringify(result,null,2))
  assert.equal(validation.certified,true,JSON.stringify(receipt.checks))
  assert.equal(consumer.physical_verification_status,'verified')
  for(const c of Object.values(receipt.checks.negative_controls))assert.equal(c.status,'pass')
  assert.ok(receipt.checks.load_and_release.opens_displacement_m>.12)
  assert.ok(receipt.checks.gravity_drop_settle.max_final_speed_mps<.01)
  assert.deepEqual(receipt.checks.gravity_drop_settle.tested_body_ids,[scenario.drop.body])
  // Re-issue the receipt so digest mismatch cannot explain rejection. A
  // free slider is unrelated to the body whose fall the host observed.
  const suspect=structuredClone(receipt)
  suspect.bodies.find(b=>b.id===scenario.drop.body).held=true
  assert.equal(suspect.bodies.find(b=>b.id===scenario.slide.body).held,false)
  assert.throws(()=>createPhysicsReceipt(suspect),/tested_gravity_bodies_all_held_cheat/)
  suspect.checks.gravity_drop_settle.tested_body_ids=['missing']
  assert.throws(()=>createPhysicsReceipt(suspect),/unknown_gravity_tested_body_id/)
  assert.ok(receipt.observations.runs.base.maxSupportImpulse>0)
  const again=new DesignBrain(join(dir,'brain'),{modelDir:'off'})
  try{
    const lookup=identity=>again.physical.getReceipt({identity,receiptDigest:receipt.receipt_digest})
    assert.equal(lookup(identity).certified,true)
    assert.deepEqual(lookup(identity).receipt.checks.gravity_drop_settle.tested_body_ids,[scenario.drop.body])
    for(const patch of [{edition:'original'},{branch:'branch2'},{projectId:'other'}])assert.equal(lookup({...identity,...patch}),null)
    assert.equal(again.db.prepare('PRAGMA user_version').get().user_version,1)
  }finally{again.close()}
  const command=JSON.parse(execFileSync(process.execPath,['bin/bluedraft-companion.mjs','verify-phys',join(dir,'rig.glb'),join(dir,'case.json')],{encoding:'utf8'}))
  assert.equal(command.inputs.source_hash,receipt.inputs.source_hash)
  assert.deepEqual(command.checks,receipt.checks)
  scenario.slide.load_n=19
  const changed=await verifyPhysics({glb,scenario})
  assert.equal(changed.validation.certified,false)
  assert.equal(changed.receipt.checks.load_and_release.status,'fail')
  assert.ok(validatePhysicsReceipt(receipt,{expectedSourceHash:changed.receipt.inputs.source_hash}).stale)
})

test('fixed target, tampered control, false closure and missing floor cannot be certified',async()=>{
  const scenario=caseOf(false),glb=await solidCase(scenario)
  const verify=s=>verifyPhysics({glb,scenario:s})
  assert.equal((await verify(scenario)).validation.certified,true)
  await assert.rejects(verify({...scenario,checks:{gravity_drop_settle:{status:'pass'}}}),/declarations/)
  await assert.rejects(verify({...scenario,floor_level_m:undefined}),/floor/)
  await assert.rejects(verifyPhysics({glb:await solidCase(scenario,false,true),scenario}),/opening/)
  scenario.bodies[1].held=true
  await assert.rejects(verify(scenario),/free body/)
})
test('reserved bracket and transverse slide',{skip:process.env.BD_WAVE_HOLDOUT!=='1'},async t=>{
  const scenario=caseOf(),glb=await solidCase(scenario,true),dir=await work(t,'bracket-')
  const result=await verifyPhysics({glb,scenario})
  await writeFile(join(dir,'proof.json'),JSON.stringify(result,null,2))
  await writeFile(join(dir,'bracket.glb'),glb)
  await writeFile(join(dir,'case.json'),JSON.stringify(scenario))
  assert.equal(result.validation.certified,true,JSON.stringify(result.receipt.checks))
})
