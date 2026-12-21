import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import sharp from 'sharp'
import {NodeIO,Document} from '@gltf-transform/core'
import {BoxGeometry} from 'three'
import {measurePreview,beginVerification,endVerification,isCurrentPreview} from '../server/studio-vision.mjs'
import {takeRepair} from '../server/repair-scope.mjs'

// Real raw geometry, contact rays and comparison cameras. Native-report
// envelopes are isolated fixtures, not a claim of native physical certification.
async function preview(t,growth,prior,extra={}){
  const work=mkdtempSync(join(tmpdir(),'bd-session-'))
  t.after(()=>rmSync(work,{recursive:true,force:true}))
  mkdirSync(join(work,'refs'))
  const before=beginVerification(work)
  const hash=b=>createHash('sha256').update(b).digest('hex')
  const write=(p,b)=>writeFileSync(join(work,p),b)
  const save=(p,b)=>write(p,JSON.stringify(b))
  const parts=[
    {id:'stop',size:[62,20+growth,55],pos:[0,30.6,0]},
    {id:'pad',size:[80,20+growth,64],pos:[0,10,0]},
    {id:'legend',size:[20+Number(extra.shared||0),30,24],pos:[90,15,extra.align?0:87]}]
  const bp={parts,name:'Stops',units:'mm',spec_hash:hash(JSON.stringify(parts)),ports:[],joints:[],
    sequences:extra.sequences||[]}
  const doc=new Document(),scene=doc.createScene(),buffer=doc.createBuffer()
  const acc=(type,data)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(data)
  for(const {id,size,pos} of parts){
    const g=new BoxGeometry(...size.map(x=>x/1000))
    const p=doc.createPrimitive().setAttribute('POSITION',acc('VEC3',g.attributes.position.array))
      .setIndices(acc('SCALAR',g.index.array))
    scene.addChild(doc.createNode(id).setMesh(doc.createMesh(id).addPrimitive(p)).setTranslation(pos.map(x=>x/1000)))
  }
  const glb=await new NodeIO().writeBinary(doc)
  const photo='refs/agent-clay.png',overview=await sharp({create:{width:1024,height:1024,channels:3,background:'#336699'}}).png().toBuffer()
  const report={glb_sha256:hash(glb),spec_hash:bp.spec_hash,units:bp.units,blueprint_name:bp.name,passed:true,p0_count:0,p1_count:0}
  save('blueprint.json',bp)
  save('verify_geo.json',report)
  save('verify_mech.json',{...report,min_tip_margin_mm:15,min_required_margin_mm:2,poses:[{pose_id:'rest',tip_margin_mm:15,joint_states:{}}]})
  save('bake_config.json',extra.recipe||{})
  write('root.sculta','units("mm")\n# '+bp.spec_hash)
  write('fixture.glb',glb);write(photo,overview)
  if(extra.registered){
    write('refs/source.glb',glb)
    save('refs/source-probe.json',{schema:'bluedraft.registered-source.v1',frame:'Y-up',pose:'rest',
      reference_sha256:hash(glb),options:{views:['front','back','right','left','top','bottom'],scale_mode:'metric'}})
  }
  const job={work,probeBin:process.env.BD_PROBE_BIN,brainPlan:{plan_digest:hash('plan'),entities:parts.map(({id})=>({id})),
    relations:[{kind:'rests_on',from:'stop',to:'pad'}]},request:{photos:[]},
    audit:[{tool:'jolteon.clay',model:hash(glb),image:hash(overview)}]}
  const result={hash:hash(glb),photo,rel:'fixture.glb',details:[],verification:endVerification(work,before)}
  result.assessment=await measurePreview(job,'clay',result,prior)
  if(extra.registered)return {job,result}
  return result.assessment
}

test('Studio resolves the measured pair only, closing a gap without moving the third receiver',async t=>{
  const before=await preview(t,0)
  assert.equal(before.review.automatic,true,JSON.stringify(before.review.missing))
  const finding=before.review.findings.find(f=>f.receivers)
  assert.deepEqual(finding?.receivers,['pad','stop'],JSON.stringify(before.review.findings))
  const token={repair:finding.repair}
  assert.throws(()=>takeRepair(before,{},'clay',false))
  assert.throws(()=>takeRepair(before,token,'finish',false))
  assert.throws(()=>takeRepair(structuredClone(before),token,'clay',false))
  const lease=takeRepair(before,token,'clay',false)
  assert.throws(()=>takeRepair(before,token,'clay',false))
  const after=await preview(t,.6,before)
  const verdict=lease.compare(after)
  assert.equal(verdict.accepted,true,verdict.reason)
  assert.equal(verdict.closed,true)
  assert.equal(lease.compare(after).accepted,false)
  assert.deepEqual(verdict.targetIds,['pad','stop'])
  assert.equal(after.review.diagnosis.learning_allowed,true)
})

test('a protected sibling, edited timing, a stale witness or a partial repair cannot be adopted',async t=>{
  for(const [growth,extra] of [[.6,{shared:.2}],[.6,{sequences:[{name:'lift',duration:1}]}],[.15,{}],[.6,{stale:true}]]){
    const before=await preview(t,0)
    const token={repair:before.review.findings.find(f=>f.receivers)?.repair}
    assert.ok(token.repair)
    const after=await preview(t,growth,before,extra)
    const lease=takeRepair(before,token,'clay',false)
    if(extra.stale)before.proof.raw='1'.repeat(64)
    assert.equal(lease.compare(after).accepted,false)
  }
})

test('closing a gap must not hide the only visible strip of an unrelated mark',async t=>{
  const before=await preview(t,0,null,{align:true})
  const after=await preview(t,.6,before,{align:true})
  const token={repair:before.review.findings.find(f=>f.receivers)?.repair}
  const result=takeRepair(before,token,'clay',false).compare(after)
  assert.equal(result.accepted,false)
  assert.match(result.reason,/legend/)
})

test('Studio checks a registered mesh at review and invalidates replaced reference bytes',
  {skip:!process.env.BD_PROBE_BIN},async t=>{
  const {job,result}=await preview(t,0,null,{registered:true})
  const assessment=result.assessment
  assert.equal(assessment.review.sourceProbe.views.length,6)
  assert.ok(assessment.vision.sourceProbe.reportHash)
  assert.ok(assessment.review.sourceProbe.maxLocalResidual<1e-4)
  assert.equal(isCurrentPreview(job,result),true)
  writeFileSync(join(job.work,'refs/source.glb'),'changed')
  assert.equal(isCurrentPreview(job,result),false)
})
