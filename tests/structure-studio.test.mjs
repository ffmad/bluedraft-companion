import test from 'node:test'
import assert from 'node:assert/strict'
import {buildAssembly,compileAssembly,example} from '../server/structure/assembly.mjs'
import {auditTake,bakeTake,validateReport} from '../server/structure/playback.mjs'
import {capabilities,executable,motion} from '../server/structure/native.mjs'

test('compile from closed solids in a transformed scene, refuse forged results and gaps in ownership',async()=>{
  const {source,recipe}=await example()
  const {request,bindings}=await compileAssembly(source,recipe)
  assert.equal(bindings.length,3)
  assert.ok(Math.abs(request.bodies[1].pos_m[0]-.55)<1e-8)
  for(const edit of [r=>r.checks={},r=>r.bodies[0].nodes.push('rail'),r=>r.bonds[1].a='lamp',
    r=>r.bodies[2].nodes=[],r=>r.load.direction=[0,-9,0],r=>r.load.overload_n=1]){
    const bad=structuredClone(recipe);edit(bad)
    await assert.rejects(compileAssembly(source,bad))
  }
  await assert.rejects(buildAssembly({joints:[],bonds:[]}),/either joints or bonds/)
  const model=await buildAssembly({frame:{translation:[2,0,-1],rotation:[0,Math.SQRT1_2,0,Math.SQRT1_2],scale:[.001,.001,.001]},
    pieces:[{id:'pad',held:true,kg:3,boxes:[['support',[0,50,0],[300,100,300]]]},
      {id:'column',kg:2,boxes:[['twinA',[-50,200,0],[80,200,80]],['twinB',[50,200,0],[80,200,80]]]},
      {id:'cap',kg:1,boxes:[['lid',[0,320,0],[200,40,80]]]}],
    joints:[['joint','pad','column',[50,100,0],50,10],['top','column','cap',[50,300,0],500,100]],
    load:{body:'cap',point:[80,320,0],rated:5,overload:130,start:.4,duration:.1}})
  const {request:compiled}=await compileAssembly(model.source,model.recipe)
  assert.equal(compiled.bodies[1].boxes.length,2)
  assert.ok(Math.abs(compiled.load.at_m[2]+1.08)<1e-7)
})

test('world to local to world including an off-grid rotation, tamper rejection',async()=>{
  const {source,recipe}=await example(),{request}=await compileAssembly(source,recipe)
  const report={schema:'bluedraft.breakable-prop-result.v1',status:'unknown',body_ids:request.bodies.map(b=>b.id),events:[],
    frames:[0,.335,1,2.5].map(time_s=>({time_s,poses:request.bodies.map((b,i)=>({pos_m:b.pos_m,
      quat_xyzw:i?[0,Math.sin(time_s),0,Math.cos(time_s)]:b.quat_xyzw}))}))}
  const take=await bakeTake(source,request,report)
  const result=await auditTake({source,request,report,...take})
  assert.ok(result.max_m<.000001)
  take.texture[60]^=1
  await assert.rejects(auditTake({source,request,report,...take}),/Changed take/)
  report.status='verified'
  assert.throws(()=>validateReport(request,report),/Incomplete structural/)
})

test('staged capabilities and release controls',{skip:!process.env.BD_STRUCTURE_TEST_BIN},async()=>{
  const bin=executable(process.env.BD_STRUCTURE_TEST_BIN)
  await capabilities(bin)
  const {source,recipe}=await example()
  const {request}=await compileAssembly(source,recipe)
  const {report}=await motion(bin,request)
  validateReport(request,report)
  assert.equal(report.status,'verified',JSON.stringify(report.checks))
  assert.ok(report.events.some(e=>e.kind==='release'&&e.bond_id==='socket'))
  const audit=await auditTake({source,request,report,...await bakeTake(source,request,report)})
  assert.ok(audit.max_m<=.001&&audit.max_deg<=.5)
  for(const k of ['rated_hold','support_removed','zero_gravity','velocity_inherited','converged','secondary_contact']){
    const r=structuredClone(report)
    r.checks[k]=false
    assert.throws(()=>validateReport(request,r))
  }
})
