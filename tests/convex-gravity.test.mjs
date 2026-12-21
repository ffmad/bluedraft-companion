import test from 'node:test'
import assert from 'node:assert/strict'
import {Document,NodeIO} from '@gltf-transform/core'
import {BoxGeometry} from 'three'
import {verifyPhysics} from '../server/gravity-verify.mjs'

async function setup({yaw=0, overlap=false,offset=0}={}){
  const doc=new Document(),scene=doc.createScene(),buffer=doc.createBuffer()
  function box(name,size,pos){
    const g=new BoxGeometry(...size)
    const acc=(type,x)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(x)
    const p=doc.createPrimitive().setIndices(acc('SCALAR',g.index.array))
    for(const attr of ['position','normal'])p.setAttribute(attr.toUpperCase(),acc('VEC3',g.attributes[attr].array))
    const [x,y,z]=pos
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh().addPrimitive(p))
      .setTranslation([x*Math.cos(yaw)+z*Math.sin(yaw),y,z*Math.cos(yaw)-x*Math.sin(yaw)])
      .setRotation([0,Math.sin(yaw/2),0,Math.cos(yaw/2)]))
  }
  box('pin',[.15,.4,.25],[0,.2,0])
  box('crossbar',[.375,.0625,.125],[0,.5,0])
  for(const sign of [1,-1])box(sign===1?'right':'left',[.0625,.125,.125],[sign*.15625,.40625+(overlap?.004:0),0])
  if(offset)box('weight',[.0625,.03125,.125],[offset,.546875,0])
  const scenario={schema:'bluedraft.physics-case.v2',floor_level_m:0,drop:{body:'bracket',support:'pin'},
    bodies:[{id:'pin',mass_kg:2,held:true,initial_velocity_mps:[0,0,0],collider:'convex'},
      {id:'bracket',mass_kg:.5,held:false,initial_velocity_mps:[0,0,0],collider:'compound',
       nodes:['crossbar','right','left',...offset?['weight']:[]]}]}
  return {scenario,glb:Buffer.from(await new NodeIO().writeBinary(doc))}
}

for(const opts of [{},{yaw:.58,offset:.125}])test('drop real U over pin and audit mass '+JSON.stringify(opts),async()=>{
  const data=await setup(opts)
  const {receipt:r,validation}=await verifyPhysics(data)
  assert.equal(validation.certified,true,JSON.stringify(r.checks))
  assert.equal(r.checks.step_convergence.dt_s,1/240)
  assert.equal(r.checks.step_convergence.half_dt_s,1/480)
  assert.ok(r.checks.step_convergence.max_displacement_delta_m<=.005)
  const run=r.observations.runs.base
  const [body]=run.massChecks
  assert.ok(body.relative_inertia_error<=.01)
  assert.ok(body.center_error_m<=.00005)
  assert.ok(Math.abs(body.volume_m3-(.375*.0625*.125+2*.0625*.125*.125+(opts.offset?.0625*.03125*.125:0)))<1e-7)
  assert.ok(Math.abs(body.center_m[1]-run.final[1]-.06875)<.003)
  if(opts.offset)assert.ok(body.center_m[0]>.004)
  data.scenario.bodies[1].collider='convex'
  await assert.rejects(verifyPhysics(data),/cannot bridge/)
})
test('double counted mass is refused',async()=>{
  await assert.rejects(verifyPhysics(await setup({overlap:true})),/Overlapping/)
})
