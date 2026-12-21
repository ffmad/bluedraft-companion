import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {createHash} from 'node:crypto'
import {exchangeFile,fileExchangeHandler} from '../server/studio-exchange.mjs'

import {mountBlueprint} from '../src/structure/mountBlueprint.ts'
import {unpaintedImport} from '../packages/viewer/intakeLight.ts'

test('import lighting only applies when a finish has not been authored',()=>{
  const asset={extras:{bluedraft_intake_source_format:'fbx_binary'}}
  const meshes=[{primitives:[{attributes:{POSITION:0}}]}]
  assert.equal(unpaintedImport({asset,meshes}),true)
  assert.equal(unpaintedImport({meshes}),false)
  assert.equal(unpaintedImport({asset,meshes,extras:{bluedraftFilm:{key:2}}}),false)
  assert.equal(unpaintedImport({asset,meshes:[{primitives:[{material:0,attributes:{POSITION:0}}]}]}),false)
  assert.equal(unpaintedImport({asset,meshes:[{primitives:[{attributes:{POSITION:0,COLOR_0:1}}]}]}),false)
})

const sample='[meta]\nname="Web"\nunits="mm"\n'+
'[envelope]\nshape="box"\nwidth=40\nheight=30\ndepth=3\n'+
'[[parts]]\nid="web"\nrole="frame"\nlabel="web"\nlayer="web"\nshape="box"\npos=[0,0,0]\nsize=[40,30,3]\n'+
'[[sketches]]\nid="web"\nplane="xy"\nprofile=["base","slope","vertical"]\nextrude_depth=3\n'+
'points=[{id="a",x=0,y=0,fixed=true},{id="b",x=41,y=0},{id="c",x=0,y=29},{id="d",x=9,y=8,fixed=true}]\n'+
'lines=[{id="base",a="a",b="b"},{id="slope",a="b",b="c"},{id="vertical",a="c",b="a"}]\n'+
'circles=[{id="bore",center="d",radius=3,role="hole",fixed_radius=true}]\n'+
'constraints=[{kind="horizontal",a="a",b="b"},{kind="vertical",a="a",b="c"},{kind="distance",a="a",b="b",value=40},{kind="distance",a="a",b="c",value=30}]\n'
const hash=b=>createHash('sha256').update(b).digest('hex')
const bin=process.env.BD_STRUCTURE_TEST_BIN
test('file conversion requires a local POST, rejects foreign request before reading data',async()=>{
  const open=fileExchangeHandler('/no/command')
  for(const [onHost,header,method,expected] of [[false,'1','POST',403],[true,'','POST',403],[true,'1','GET',405]]){
    const code=await open({req:{method,headers:{'x-bluedraft-build':header}},res:new EventEmitter(),onHost,
      readBody:()=>assert.fail('premature stream read'),sendJson:(_req,_res,status)=>status})
    assert.equal(code,expected)
  }
  await assert.rejects(exchangeFile('/no/bin',{action:'run'}),/Unknown conversion/)
})
test('invalid source cannot select an output path or cause external loads',async()=>{
  for(const [action,body] of [['intake',{fbx:'!'}],['sketch',{export:true,id:'../project',source:sample}],
      ['intake',{path:'/no/source.fbx'}],['sketch',{source:'x'.repeat(1024*1024+1)}]]){
    await assert.rejects(exchangeFile(process.execPath,{action,...body}),/Invalid binary|named sketch|Choose/)
  }
})
test('guided mount shares the exported bore centerline and depth, including a non-square resized plate',{skip:!bin},async()=>{
  for(const settings of [{w:60,h:40,t:12,bore:16,pin:15.8},{w:32.8,h:70,t:6.5,bore:9.5,pin:9.35}]){
    const {w,h,t,bore,pin}=settings
    const source=mountBlueprint(settings)
    const request={action:'sketch',source,id:'mount',export:true}
    const {report}=await exchangeFile(bin,request)
    const m=report.mates[0].measurements
    const s=report.sketches[0], c=s.circles[0]
    assert.deepEqual(m.insertion_axis,[0,0,1])
    assert.deepEqual(m.datum_origin_mm,[c.cx,c.cy,s.extrude_depth/2])
    assert.deepEqual(m.datum_origin_mm,[w/2,h/2,t/2])
    assert.ok(Math.abs(m.engagement_depth_mm-t)<1e-6)
    assert.ok(m.max_end_offset_mm<1e-6&&m.angle_deg<1e-6)
    assert.ok(Math.abs(m.mmc_diametral_clearance_mm-(bore-pin))<1e-6)
    const wrong=source.replace('rot_deg=[90,0,0]','rot_deg=[0,0,0]')
    const blocked=await exchangeFile(bin,{...request,export:false,source:wrong})
    assert.ok(blocked.report.mates[0].failure_codes.includes('mate_angle_tilt'))
    await assert.rejects(exchangeFile(bin,{...request,source:wrong}))
  }
})
test('full solve, named selection, STEP topology, underconstraint and conflicting constraints',{skip:!bin},async()=>{
  const query=source=>({action:'sketch',source,id:'web',export:true})
  const {report:r}=await exchangeFile(bin,query(sample))
  assert.equal(r.source_sha256,hash(sample))
  assert.equal(r.sketches[0].dof,0)
  assert.equal(r.export.sha256,hash(r.step))
  assert.ok(r.step.includes('CYLINDRICAL_SURFACE')&&r.step.includes('MANIFOLD_SOLID_BREP'))
  assert.equal(r.export.audit.unbalanced_edges,0)
  assert.ok(Math.abs(r.export.audit.computed_volume_mm3-3*(600-9*Math.PI))<1e-5)
  await assert.rejects(exchangeFile(bin,{...query(sample),id:'xxx'}),/unknown sketch/)
  const loose=sample.replace(',{kind="distance",a="a",b="c",value=30}','')
  const {report}=await exchangeFile(bin,{action:'sketch',source:loose})
  assert.equal(report.sketches[0].dof,1)
  await assert.rejects(exchangeFile(bin,query(loose)),/remaining constraints/)
  await assert.rejects(exchangeFile(bin,query(sample.replace('value=30}', 'value=30},{kind="distance",a="a",b="c",value=35}'))),/over_constrained/)
  await assert.rejects(exchangeFile(bin,query(sample.replace('radius=3','radius=16'))),/invalid_geometry/)
  await assert.rejects(exchangeFile(bin,{action:'intake',fbx:Buffer.from('Kaydara FBX Binary  \0\x1a\0').toString('base64')}))
})

