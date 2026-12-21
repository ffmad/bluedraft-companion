import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {AnimationMixer,LoopOnce,Matrix4,Vector3,Quaternion,PerspectiveCamera} from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {kernelFailure,solveBuffer,solveWind} from '../src/mechanics/kernel.ts'
import {validateWindTrack,windIncenterFaces,windPivotCount,windPivots} from '../server/wind-track.mjs'
import {auditWindEnergy} from '../server/film/wind-energy.mjs'
import {windPlan,windStepAudit,solveSceneWind} from '../server/film/scene-wind.mjs'
import {compileScene,assembleGlb} from '../server/film/scene-compile.mjs'
import {validateStageShotPlan,evaluateStageShotCinematographyFrames as evaluate} from '../server/stage-shot.mjs'
import {shutterOffsets} from '../server/cine-plan.mjs'
import {validateRequest} from '../server/film/producer.mjs'
import {produceScene,interruptedFilm,finishSavedFilm} from '../server/film/scene-production.mjs'

const fileURL=new URL('../src/mechanics/kernel.wasm',import.meta.url)
const wasm=async()=>(await WebAssembly.instantiate(await readFile(fileURL))).instance.exports
const read=async(dir,name)=>JSON.parse(await readFile(join(dir,name),'utf8'))
const context=()=>({seconds:3,revision:1,signal:AbortSignal.timeout(120000),assets:new Map()})
async function temp(t,label){
  const path=await mkdtemp(join(process.env.BD_EVIDENCE||tmpdir(),label))
  if(!process.env.BD_EVIDENCE)t.after(()=>rm(path,{force:true,recursive:true}))
  return path
}
const makeScene=()=>({
  title:'Signal at the waterline',intention:'A warm pennant and a spring reed catch the same change of wind.',
  materials:{linen:['ef5a33',.75],reed:['43867d',.44,.17],brass:['c58b4d',.34,.74],lacquer:['183746',.35,.2],
    slip:['ded6ba',.58],floor:['94acae',.75]},
  actors:[
    {id:'base',parts:[['box','floor',[20000,20000,40],[0,0,-120]],['cylinder','lacquer',[980,80,980,96],[0,0,-60]],
      ['cylinder','brass',[978,8,978,96],[0,0,-18]],['cylinder','slip',[974,14,974,96],[0,0,-7]]]},
    {id:'mast',parts:[['cylinder','brass',[15,1520,15,32],[0,0,760]],['ellipsoid','lacquer',[37,37,37],[0,0,1535]],
      ['cylinder','lacquer',[62,100,44,48],[0,0,50]],['cylinder','brass',[66,10,66,48],[0,0,8]]],pos:[-80,0,0]},
    {id:'holder',parts:[['cylinder','lacquer',[110,90,74,48],[0,0,45]],['cylinder','brass',[77,10,77,48],[0,0,95]]],pos:[-550,-140,0]}
  ],environment:{preset:'studio_soft',background:0,ev:.25,bloom:.01},
  wind:{seed:43,mean_mps:[3.4,2.4,0],gusts_enabled:true,gust_amplitude_mps:1.1,gust_freq_hz:.86,aero_feedback_enabled:true,
    subjects:[{id:'rush',kind:'anchored_stem',support:'holder',material:'reed',exposure:1,
      root_pos:[-550,-140,100],axis_dir:[0,0,1],across_dir:[0,1,0],length_m:1.1,radius_base_m:.025,radius_tip_m:.009,
      mass_kg:.16,bending_stiffness_nm2:1.0,segments:10},
      {id:'silk',kind:'anchored_banner',support:'mast',material:'linen',exposure:1,
        origin:[-65,0,1450],u_dir:[1,0,0],v_dir:[0,0,-1],width_m:.87,height_m:.54,cols:6,rows:4,
        areal_density_kg_m2:.22,pin_mode:'hoist_edge'}]},
  shots:[{subject:'silk',until:1.25,mask:['rush','mast'],eye:[[0,[1350,-2710,1430]],[1.25,[950,-2760,1370]]],
    target:[0,0,820],fov:39},{subject:'silk',mask:['rush'],eye:[-900,-1820,1260],target:[125,0,1115],fov:32}],
  sounds:[[0,2.95,130,95,.028,.26,-.1],[1.23,.7,525,365,.035,.18,.35]]
})

test('a stationary root and a stable mean cannot conceal a drifting fabric corner',()=>{
  const s={kind:'anchored_banner',cols:1,pin_mode:'hoist_edge'}
  const actor=(top,bottom)=>({id:'panel',kind:s.kind,pinned_indices:[0,2],
    vertex_frames:[[0,0],[top,bottom]].map(([a,b])=>({positions:[[0,0,0],[1,0,a],[0,1,0],[1,1,b]]})),
    diagnostics:{root_max_drift_m:0,max_strain:.01,max_accel_g:5}})
  const base=actor(1,1)
  assert.equal(windStepAudit(s,base,actor(1.04,.96)).status,'within_limits')
  assert.deepEqual(windStepAudit(s,base,actor(1.06,.94)).warnings,['tip_step_difference'])
  assert.equal(windStepAudit(s,actor(0,0),actor(0,.1)).status,'review')
})

test('a face can turn obtuse between samples without folding or losing area',()=>{
  // Projection onto AB is inside the edge on both frames, outside at 1/2.
  const row=y=>[[0,0,0],[1,y,0],[-.2,.6*y,1]]
  const rows=[row(-1),row(1),row(-1)],faces=[[0,1,2]]
  const track={schema:'bluedraft.wind-track.v1',rate:48,kind:'anchored_banner',rows,faces}
  assert.throws(()=>windPivots(track,.5/48),/collapsed/)
  track.incenterFaces=windIncenterFaces(rows,faces)
  assert.deepEqual(track.incenterFaces,[0])
  assert.equal(windPivotCount(validateWindTrack(track,1,24)),6)
  for(const invalid of [[0,0],[1],[-1],['0'],null])
    assert.throws(()=>validateWindTrack({...track,incenterFaces:invalid},1,24),/invalid incenter/)
  for(const t of [0,.25,.5,.75,1]){
    const pivots=Object.values(windPivots(track,t/48))
    const [a,b,c]=row(2*t-1).map(p=>new Vector3(...p))
    const areaVector=b.sub(a).cross(c.sub(a))
    const sum=new Vector3()
    for(const {rotation,scale:[w,h]} of pivots){
      assert.ok(w>0 && h>0)
      sum.add(new Vector3(0,0,w*h).applyQuaternion(new Quaternion(...rotation)))
    }
    assert.ok(sum.distanceTo(areaVector)<1e-12)
  }
  // A genuinely collinear surface must still fail closed.
  track.rows[0]=[[0,0,0],[.5,0,0],[1,0,0]]
  assert.throws(()=>windPivots(track,0),/collapsed/)
})

test('film decay uses kinetic energy at shutoff and leaves off-clock evidence unknown',async()=>{
  const scene=makeScene(),s=scene.wind
  s.subjects=[s.subjects[1]]
  s.forcing_stop_s=1.5
  const run=async()=>solveSceneWind(windPlan(scene,4),context().signal)
  const {evidence}=await run()
  const d=evidence.subjects[0].diagnostics
  assert.ok(evidence.runs[0].shutoff.response&&d.energy_at_stop_j>0)
  assert.equal(d.decay_ratio_after_stop,d.final_kinetic_energy_j/d.energy_at_stop_j)
  s.forcing_stop_s=1.501
  const unknown=(await run()).evidence.subjects[0]
  assert.equal(unknown.diagnostics.decay_ratio_after_stop,null)
  assert.ok(unknown.convergence.warnings.includes('decay_unmeasured'))
})

test('a banner may opt in to linear drag, but the normal pressure default stays quadratic',async()=>{
  const scene=makeScene(), [stem,cloth]=scene.wind.subjects
  const plan=()=>windPlan(scene,1)
  const run=async()=> (await solveSceneWind(plan(),context().signal)).evidence.subjects[1].diagnostics
  stem.normal_viscous_speed_mps=0
  assert.throws(plan,/normal_viscous_speed_mps/)
  delete stem.normal_viscous_speed_mps
  for(const v of [-.001,5.0001,'1',true,Infinity]){
    cloth.normal_viscous_speed_mps=v
    assert.throws(plan,/normal_viscous_speed_mps/)
  }
  for(const feedback of [true,false]){
    scene.wind.aero_feedback_enabled=feedback
    delete cloth.normal_viscous_speed_mps
    const baseline=await run()
    assert.deepEqual(baseline.total_viscous_impulse_ns,[0,0,0])
    for(const v of [0,null]){
      cloth.normal_viscous_speed_mps=v
      assert.deepEqual(await run(),baseline)
    }
    cloth.normal_viscous_speed_mps=.35
    const opt=await run()
    assert.ok(Math.hypot(...opt.total_viscous_impulse_ns)>0)
    assert.notDeepEqual(opt.total_aero_impulse_ns,baseline.total_aero_impulse_ns)
  }
})

test('a corner-pinned streamer falling under gravity cannot create energy, with or without air feedback',async()=>{
  const scene=makeScene()
  scene.wind={seed:2026,mean_mps:[0,0,0],gusts_enabled:false,gust_freq_hz:.58,subjects:[{
    ...scene.wind.subjects[1],origin:[500,-300,1800],u_dir:[.6,-.8,0],
    width_m:1.2,height_m:.35,cols:10,rows:3,pin_mode:'hoist_corners',
    areal_density_kg_m2:.16,damping_ratio:.06,drag_coeff:1.25}]}
  for (const feedback of [true,false]){
    scene.wind.aero_feedback_enabled=feedback
    const {evidence}=await solveSceneWind(windPlan(scene,4),context().signal)
    const {convergence,diagnostics:d}=evidence.subjects[0]
    const b=d.energy_budget
    assert.equal(b.work_quadrature,'midpoint_energy_momentum_applied_power')
    assert.ok(b.final_gravity_potential_j<0 && b.total_internal_dissipation_j>0)
    if(!feedback)assert.equal(b.net_aero_body_work_j,0)
    for (const step of [convergence.energy.base,convergence.energy.halfStep]){
      assert.deepEqual(step.warnings,[])
      assert.ok(step.balance.residualJ<=1e-7)
    }
  }
})

test('release at a turnaround is judged by the two post-fade windows at both rates',async()=>{
  const scene=makeScene(),cloth=scene.wind.subjects[1]
  scene.wind={seed:1337,mean_mps:[3.2,2.4,0],gusts_enabled:true,gust_amplitude_mps:1.6,gust_freq_hz:.72,
    turbulence_intensity:.18,aero_feedback_enabled:true,forcing_stop_s:1.5,subjects:[{
      ...cloth,origin:[-450,220,2100],u_dir:[.8,.6,0],width_m:1.35,height_m:.45,cols:9,rows:4,
      pin_mode:'top_edge',areal_density_kg_m2:.18,damping_ratio:.06,drag_coeff:1.25}]}
  const plan=windPlan(scene,4), {evidence}=await solveSceneWind(plan,context().signal)
  const {convergence,diagnostics:d}=evidence.subjects[0]
  assert.ok(evidence.runs[0].halfShutoff.response)
  assert.equal(convergence.status,'within_limits',JSON.stringify(convergence.warnings))
  for(const entry of Object.values(convergence.energy)){
    assert.equal(entry.legacy.instantExceeded,true)
    assert.equal(entry.release.status,'within_limits')
    assert.ok(entry.balance.passive && entry.release.dropJ>0)
    assert.ok(entry.release.ratio>0 && entry.release.ratio<=.15)
  }
  const mean=start=>d.sampled_kinetic_energy_j.slice(start,start+24).reduce((x,y)=>x+y)/24
  assert.equal(convergence.energy.base.release.ratio,mean(169)/mean(75))
  assert.ok(d.decay_ratio_after_stop>.15)
  const check=change=>{
    const copy=structuredClone(d)
    change(copy)
    return auditWindEnergy(cloth,copy,{wind:scene.wind,dt_s:1/240,sample_hz:48,duration_s:4})
  }
  assert.deepEqual(check(v=>v.energy_budget.work_quadrature='trapezoidal_applied_power').warnings,[])
  for(const change of [
    v=>delete v.energy_budget.work_quadrature, v=>v.energy_budget.work_quadrature='unknown',
    v=>v.sampled_kinetic_energy_j.pop(), v=>v.sampled_kinetic_energy_j[85]*=2,
    v=>v.unforced_decay.window_ke_decay_ratio=0, v=>v.unforced_decay.init_window.start_index--,
    v=>v.unforced_decay.mechanical_energy_drop_j+=1, v=>v.unforced_decay.unforced_signed_balance_residual_j+=1,
    v=>delete v.energy_budget.final_gravity_potential_j, v=>v.energy_budget.total_internal_dissipation_j=-1,
    v=>v.energy_budget.relative_air_dissipation_j=null, v=>v.total_viscous_impulse_ns[0]=1,
    v=>v.energy_budget.signed_balance_residual_j=NaN
  ]) assert.ok(check(change).warnings.length,String(change))
  const injected=check(v=>{
    const b=v.energy_budget
    b.final_mechanical_energy_j+=1
    b.final_elastic_potential_j+=1
    b.signed_balance_residual_j+=1
  })
  assert.ok(injected.warnings.includes('energy_gain'))
})

test('incomplete and zero-input release evidence stays unknown',async()=>{
  const scene=makeScene()
  scene.wind.subjects=[scene.wind.subjects[1]]
  scene.wind.forcing_stop_s=1.5
  const {evidence}=await solveSceneWind(windPlan(scene,2),context().signal)
  assert.ok(evidence.subjects[0].convergence.warnings.includes('decay_unmeasured'))
  const {field,items}=windPlan(scene,4)
  const req={schema:'bluedraft.wind-request.v1',units:'mm',up_axis:'+Z',duration_s:4,dt_s:1/240,
    sample_hz:48,gravity_mps2:[0,0,0],wind:{...field,mean_mps:[0,0,0],gusts_enabled:false},subjects:[items[0].subject]}
  const d=solveWind(await wasm(),req).subjects[0].diagnostics
  const check=auditWindEnergy(req.subjects[0],d,req)
  assert.equal(check.release.status,'unknown')
  assert.ok(check.warnings.includes('decay_unmeasured'))
})

test('twelve-second gust audit replays the six-second baseline at both steps',async()=>{
  const scene=makeScene()
  scene.wind.subjects=[scene.wind.subjects[0]]
  const {evidence}=await solveSceneWind(windPlan(scene,12),context().signal)
  const {convergence,diagnostics:d}=evidence.subjects[0]
  assert.ok(evidence.runs[0].sixSecond.response&&evidence.runs[0].halfSixSecond.response)
  for(const entry of Object.values(convergence.energy)){
    assert.ok(Number.isFinite(entry.legacy.sixSecondRatio))
    assert.ok(!entry.warnings.includes('missing_six_second_baseline'))
  }
  const request={wind:scene.wind,dt_s:1/240,sample_hz:48,duration_s:12}
  assert.ok(auditWindEnergy(scene.wind.subjects[0],d,request).warnings.includes('missing_six_second_baseline'))
})

test('WASM reports malformed inputs and recovers on the same instance',async()=>{
  const k=await wasm()
  const p=new Float64Array([1,0,0,.01,.01,0,.1,0,0,0,2,0,0,2,0,1])
  const badIndex=new Float64Array([...p.with(1,1),.5,0,.2])
  for(const pair of [[2,badIndex],[1,new Float64Array(9)],[2,p.slice(1)],[2,p.with(0,1.4)],[2,p.with(3,NaN)],
    [2,new Float64Array([513,0,0,.01,.01,0,.1,1,0,...Array(513*7).fill(0)])]]){
    assert.throws(()=>solveBuffer(k,...pair),/Mechanics step failed: .+/)
    assert.notEqual(kernelFailure(k,'fallback').message,'fallback')
    const valid=p.slice()
    solveBuffer(k,2,valid)
    assert.ok(valid[10]<2)
    assert.equal(k.run(4,0),0)
  }
  const arm=new Float64Array([1,0,0,0,1,0,0,0,0,0,0,1,-.8,.8,0,0])
  solveBuffer(k,1,arm);assert.equal(arm[14],.8)
  const ptr=k.reserve(2)
  new Uint8Array(k.memory.buffer,ptr,1)[0]=255
  assert.equal(k.run(3,1),0)
  assert.ok(k.run(4,0)>0)
  assert.throws(()=>solveWind(k,{schema:'wrong'}))
  assert.ok(k.run(4,0)>0)
})

async function checkLandmarks(dir,shots,log){
  const bytes=await readFile(join(dir,'scene.glb'))
  const gltf=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'')
  const mixer=new AnimationMixer(gltf.scene),action=mixer.clipAction(gltf.animations.find(a=>a.name==='Performance'))
  action.setLoop(LoopOnce,1).play();action.clampWhenFinished=true
  let maxWorld=0,maxPx=0,checked=0
  const v=p=>new Vector3(...p)
  const project=(a,camera)=>a.clone().project(camera).multiply(new Vector3(384,216,0))
  const compare=(a,b,camera)=>{
    const d=a.distanceTo(b)
    maxWorld=Math.max(maxWorld,d)
    maxPx=Math.max(maxPx,project(a,camera).distanceTo(project(b,camera)))
    checked++
  }
  for(const {plan,start} of shots.slice().reverse()){
    const spec=validateStageShotPlan(plan),pre={spec,resolvedActors:spec.actors}
    for(const f of [spec.frames-1,0,Math.floor(spec.frames/2),.5,spec.frames-1,1,...Array.from({length:spec.frames},(_,i)=>i)]){
      for(const offset of shutterOffsets(plan.cinema)){
        const frame=Math.max(0,Math.min(spec.frames-1,f+offset))
        if(!Number.isInteger(f)&&offset)continue
        const pose=evaluate(pre,[frame])[0]
        const camera=new PerspectiveCamera(pose.fov,16/9,.01,500)
        camera.position.copy(v(pose.eye));camera.lookAt(v(pose.target));camera.updateMatrixWorld()
        mixer.setTime((start+frame)/24);gltf.scene.updateMatrixWorld(true)
        for(const actor of spec.actors.filter(a=>a.windTrack)){
          const {rows,faces}=actor.windTrack
          const sample=frame*2,idx=Math.floor(sample)
          const base=pose.actors[actor.id],translation=v(base.translation)
          const at=i=>v(rows[idx][i]).lerp(v(rows[idx+1][i]),sample-idx).add(translation)
          const point=(i,local,want)=>{
            const name='pivot_w'+i,node=gltf.scene.getObjectByName(actor.id+'_'+name)
            const tf=base.pivots[name]
            const mat=new Matrix4().compose(v(tf.translation),new Quaternion(...tf.rotation),v(tf.scale))
            compare(v(local).applyMatrix4(mat).add(translation),want,camera)
            compare(v(local).applyMatrix4(node.matrixWorld),want,camera)
          }
          if(faces){
            let next=0
            const pair=(a,b,c)=>{
              const left=next++,right=next++
              point(left,[-1,0,0],a);point(right,[1,0,0],b)
              point(left,[0,1,0],c);point(right,[0,1,0],c)
              const foot=a.clone().add(c.clone().sub(a).projectOnVector(b.clone().sub(a)))
              point(left,[0,0,0],foot);point(right,[0,0,0],foot)
            }
            for(const [i,face] of faces.entries()){
              const [a,b,c]=face.map(at)
              if(!actor.windTrack.incenterFaces?.includes(i)){pair(a,b,c);continue}
              const ab=a.distanceTo(b),bc=b.distanceTo(c),ca=c.distanceTo(a)
              const center=a.clone().lerp(b,ca/(ca+bc)).lerp(c,ab/(ab+bc+ca))
              pair(a,b,center);pair(b,c,center);pair(c,a,center)
            }
            assert.equal(next,Object.keys(base.pivots).length)
          }
          else for(let i=0;i<rows[0].length-1;i++){
            point(i,[0,0,0],at(i));point(i,[0,1,0],at(i+1))
          }
        }
      }
    }
  }
  const result={checked,maxWorldM:maxWorld,maxPx}
  await writeFile(join(dir,log),JSON.stringify(result))
  assert.ok(checked>1000&&maxWorld<.0001&&maxPx<1,JSON.stringify(result))
  return result
}
test('simulated actors survive cuts, random access, exact shutter offsets and a saved design',async t=>{
  const dir=await temp(t,'wind-'),s=makeScene(),opts=context()
  const result=await compileScene(dir,s,opts)
  const {shots,assembly}=result
  assert.equal(assembly.receipt.physical_verification_status,'unverified')
  assert.equal(assembly.wind.plan.interactions.length,2)
  assert.deepEqual(assembly.wind.subjects,JSON.parse(JSON.stringify(assembly.wind.subjects)))
  assert.ok(assembly.wind.runs.every(r=>r.halfStep.request!==r.request&&r.halfStep.response!==r.response))
  assert.deepEqual(assembly.wind.subjects.map(s=>s.convergence.tips.length),[1,2])
  assert.ok(assembly.wind.subjects.every(s=>s.maxPinGapM<.002))
  assert.ok(assembly.motion.measurements.filter(m=>m.maxVertexTravelMm>.1).length===2)
  for(const id of ['silk','rush']){
    const rows=shots.map(({plan})=>plan.actors.find(a=>a.id===id).windTrack.rows)
    assert.deepEqual(rows[0].at(-1),rows[1][0])
  }
  const file=await assembleGlb(dir,result,opts.signal)
  assert.equal(file.validation.errors,0)
  const saved=await read(dir,'design.json')
  const second=await compileScene(join(dir,'reopen'),saved,opts)
  assert.deepEqual(second.shots,shots)
  assert.equal(second.assembly.sourceDigest,assembly.sourceDigest)
  const proof=await checkLandmarks(dir,second.shots,'landmarks.json')
  t.diagnostic(JSON.stringify(proof))
  const reverse=structuredClone(s)
  reverse.wind.subjects[1].winding='cw'
  const swapped=await compileScene(join(dir,'swapped'),reverse,opts)
  assert.deepEqual(swapped.shots.map(s=>s.plan.actors.at(-1).windTrack.rows),shots.map(s=>s.plan.actors.at(-1).windTrack.rows))
  const detached=structuredClone(s)
  detached.wind.subjects[1].origin[0]+=100
  await assert.rejects(compileScene(join(dir,'loose'),detached,opts),/detached/)
  s.actors[1].motion=[{kind:'rotate',axis:[0,0,1],amplitude:4}]
  await assert.rejects(compileScene(join(dir,'motion'),s,opts),/fixed wind support/)
})

test('a twisting two-corner pennant keeps its split across a cut, shutter samples and GLB reload',async t=>{
  const dir=await temp(t,'pennant-'),opts={...context(),seconds:4}
  const scene={title:'Crosswind',intention:'Two tied corners and a free edge',
    materials:{cloth:['e96045',.65],steel:['203e53',.35,.75]},
    actors:[{id:'pole',parts:[['box','steel',[30,30,2050],[-365,-300,1025]]]}],
    wind:{mean_mps:[3.1,-2.8,-.2],air_density_kg_m3:1.21,seed:4242,gusts_enabled:true,
      gust_amplitude_mps:1.7,gust_freq_hz:.77,spatial_scale_m:2.2,turbulence_intensity:.19,forcing_stop_s:1.5,
      subjects:[{id:'pennant',material:'cloth',exposure:1,support:'pole',kind:'anchored_banner',
        origin:[-350,-300,1950],u_dir:[.8191520443,-.5735764364,0],v_dir:[0,0,-1],width_m:.9,height_m:.55,
        cols:5,rows:5,areal_density_kg_m2:.19,damping_ratio:.06,drag_coeff:1.25,lift_coeff:.22,
        pin_mode:'custom',pinned_indices:[0,30]}]},
    shots:[.25,4].map((until,i)=>({subject:'pennant',until,eye:[1400-i*600,-3400,1720],target:[0,0,1140],fov:40}))}
  const result=await compileScene(dir,scene,opts)
  const tracks=result.shots.map(s=>s.plan.actors.find(a=>a.id==='pennant').windTrack)
  assert.ok(tracks[0].incenterFaces.length>0 && tracks[0].incenterFaces.length<tracks[0].faces.length)
  assert.deepEqual(tracks[0].incenterFaces,tracks[1].incenterFaces)
  assert.deepEqual(windPivots(tracks[0],.25),windPivots(tracks[1],0))
  assert.equal(result.assembly.wind.subjects[0].convergence.status,'within_limits')
  assert.equal((await assembleGlb(dir,result,opts.signal)).validation.errors,0)
  t.diagnostic(JSON.stringify(await checkLandmarks(dir,result.shots,'pennant-landmarks.json')))
})

test('reserved hanging canopy, separate top rail, asymmetric cuts',{skip:process.env.BD_WAVE_HOLDOUT!=='1'},async t=>{
  const dir=await temp(t,'canopy-'),s=makeScene(),opts=context()
  s.actors.push({id:'crossbar',parts:[['box','brass',[1260,36,42],[0,0,0]]],pos:[-80,190,1550]})
  s.wind.subjects=[{id:'awning',material:'reed',kind:'anchored_banner',support:'crossbar',exposure:.7,
    origin:[-680,190,1529],u_dir:[1,0,0],v_dir:[0,0,-1],width_m:1.2,height_m:.42,cols:8,rows:3,
    areal_density_kg_m2:.25,pin_mode:'top_edge'}]
  s.shots=[.625,1.9166666666666667,3].map((until,i)=>({subject:'awning',until,eye:[-640+i*420,-2450,1250],target:[-80,190,1290],fov:33}))
  const r=await compileScene(dir,s,opts)
  assert.equal((await assembleGlb(dir,r,opts.signal)).validation.errors,0)
  const proof=await checkLandmarks(dir,r.shots,'holdout.json')
  assert.equal(r.assembly.wind.subjects[0].pins.length,9)
  t.diagnostic(JSON.stringify(proof))
})

// Runs with a deterministic local provider double. No network, account,
// training, provider spend, or human approval. All transport and render paths
// after model.send are the same ones used by the application's Film action.
test('Film prompt, real studies and rehearsal, interruption, local recovery, Editorial delivery',
  {skip:process.env.BD_WAVE_FILM!=='1',timeout:900000},async t=>{
  const root=await temp(t,'production-'),id='film-'+randomUUID(),dir=join(root,id)
  const started=Date.now(),controller=new AbortController()
  const request=validateRequest({action:'start',consent:true,prompt:'Frame a copper signal mast on a waterside plinth. One gust should bend the green reed and a separate vermilion pennant together. Cut closer as the cloth catches the wind.',
    seconds:3,output:'film',provider:'test',model:'offline',notes:[],screen:true})
  const treatment={practices:['performance','explanation'],intent:'Show two distinct responses to a shared field.',
    techniques:['Staging with two depths'],mustSee:['Reed and flag'],accents:[.75,1.7]}
  let calls=0
  const host={root,models:{prepare:async()=>({id:'offline',images:true,send:async(prompt,photos)=>{
    calls++
    const boards=photos.filter(p=>p.endsWith('.png'))
    if(!boards.length){
      assert.ok(prompt.includes('anchored_banner')&&prompt.includes('anchored_stem')&&prompt.includes(request.prompt))
      if(calls>1)throw Error('Failed initial take: '+prompt.slice(-2100))
      return JSON.stringify({tool:'stage',treatment,scene:makeScene()})
    }
    assert.ok(photos.some(p=>p.endsWith('.jpg')))
    if(boards.length===1){
      const shots=makeScene().shots
      assert.match(prompt,/wind_mask_shrinks/)
      shots[1].eye=[1750,-1660,1370]
      shots[1].target=[110,210,1060]
      return JSON.stringify({tool:'revise',critique:'Shift the second angle for cleaner separation.',patch:{shots}})
    }
    const choice=boards[0].endsWith('take2.png')?'A':'B'
    const row=[1,true,'The anchors share the stage.']
    return JSON.stringify({tool:'choose',choice,a:'Establishing view',b:'Tighter reveal',decision:'Hold on the wind response.',
      limitations:'Deterministic workflow test only',evidence:[{a:row,b:row}]})
  }})}}
  let message
  const state={id,started,seconds:3,get message(){return message},set message(s){
    message=s
    if(s.startsWith('Rendering the directed shots'))controller.abort()
  }}
  await assert.rejects(produceScene(host,request,state,controller.signal),e=>e.name==='AbortError')
  assert.equal(state.canFinish,true)
  assert.equal(calls,3)
  const saved=await interruptedFilm({root},id)
  const originalProof=await readFile(join(dir,'assembly.json'))
  const alteredProof=JSON.parse(originalProof)
  alteredProof.wind.subjects[0].diagnostics.energy_budget.final_mechanical_energy_j+=1
  await writeFile(join(dir,'assembly.json'),JSON.stringify(alteredProof))
  await assert.rejects(finishSavedFilm({root},structuredClone(saved),{...saved.data,status:'running'},AbortSignal.timeout(120000)),/Wind solver, support or saved trajectory changed/)
  await writeFile(join(dir,'assembly.json'),originalProof)
  const originalPlan=await readFile(join(dir,'shot2.json'))
  const altered=JSON.parse(originalPlan)
  delete altered.actors.at(-1).windTrack
  await writeFile(join(dir,'shot2.json'),JSON.stringify(altered))
  await assert.rejects(finishSavedFilm({root},structuredClone(saved),{...saved.data,status:'running'},AbortSignal.timeout(120000)),/Shot edit detected/)
  await writeFile(join(dir,'shot2.json'),originalPlan)
  const before=Date.now()
  const resume={...saved.data,status:'running'}
  await finishSavedFilm({root},saved,resume,AbortSignal.timeout(700000))
  assert.equal(resume.status,'ready')
  const report=await read(dir,'creation.json')
  assert.equal(calls,3)
  assert.equal(report.viewport.reduce((n,s)=>n+s.framesTotal,0),72)
  assert.equal(report.viewport.every(s=>!s.strictFailures),true)
  const shots=[]
  let start=0
  for(const file of ['plan.json','shot2.json']){
    const plan=await read(dir,file)
    shots.push({plan,start});start+=plan.frames
  }
  const cost={dir,requestToReviewMs:before-started,restoreAndDeliverMs:Date.now()-before,fullMs:Date.now()-started,
    viewport:report.viewport.map(({backend,engine,framesTotal,geometryUploads})=>({backend,engine,framesTotal,geometryUploads})),
    transfer:report.wind.runs,revision:resume.revision}
  await writeFile(join(dir,'cost.json'),JSON.stringify(cost,null,2))
  t.diagnostic(JSON.stringify(cost))
  await checkLandmarks(dir,shots,'reopened-landmarks.json')
})

// Native runner reads one JSON request on stdin, writes solve_wind's JSON.
// Derive the expected points from the original +Z positions independently
// so that a conversion error shared by Stage and export cannot pass.
test('raw native and WASM results agree with the mounted trajectories',
  {skip:!process.env.BD_WAVE_NATIVE},async t=>{
    const dir=await temp(t,'raw-'),scene=makeScene()
    const {items,field}=windPlan(scene,3)
    const request={schema:'bluedraft.wind-request.v1',units:'mm',up_axis:'+Z',duration_s:3,dt_s:1/240,sample_hz:48,
      gravity_mps2:[0,0,-9.80665],wind:field,subjects:items.map(i=>i.subject)}
    await writeFile(join(dir,'request.json'),JSON.stringify(request))
    const native=JSON.parse(execFileSync(process.env.BD_WAVE_NATIVE,{input:JSON.stringify(request),maxBuffer:16*1024*1024}))
    const web=solveWind(await wasm(),request)
    const result=await compileScene(dir,scene,context())
    let maxM=0,points=0
    for(const {plan,start} of result.shots){
      const spec=validateStageShotPlan(plan)
      const pre={spec,resolvedActors:spec.actors}
      const samples=Array.from({length:2*plan.frames},(_,i)=>i/2)
      const before=performance.now()
      const frames=evaluate(pre,samples)
      const deformationMs=performance.now()-before
      const packetStart=performance.now()
      const bytes=Buffer.byteLength(JSON.stringify(frames.map(f=>f.actors)))
      t.diagnostic(JSON.stringify({deformationMs,packetEncodeMs:performance.now()-packetStart,bytes,samples:samples.length}))
      for(const [index,s] of native.subjects.entries()){
        const track=spec.actors.find(a=>a.id===s.id).windTrack
        for(const [i,row] of track.rows.entries()){
          const k=i+start*2
          const coords=a=>a.vertex_frames?.[k]?.positions??a.band_frames[k].spine
          const raw=coords(s),other=coords(web.subjects[index])
          const anchor=frames[Math.min(i,frames.length-1)].actors[s.id].translation
          for(const [j,[x,y,z]] of raw.entries()){
            const target=new Vector3(x,z,-y).multiplyScalar(.001)
            const measured=new Vector3(...row[j]).add(new Vector3(...anchor))
            maxM=Math.max(maxM,target.distanceTo(measured),new Vector3(x,y,z).distanceTo(new Vector3(...other[j]))*.001)
            points++
          }
        }
      }
    }
    await writeFile(join(dir,'agreement.json'),JSON.stringify({maxM,points}))
    assert.ok(maxM<1e-6&&points>6000,JSON.stringify({maxM,points}))
    t.diagnostic(JSON.stringify({maxM,points}))
  })

test('inclined fabric resolves pressure normal to the face, friction in plane and lift across the flow',async()=>{
  // In the first integration step, with zero gravity and a smooth wind start,
  // the surface is still planar. 5 m/s along Y has normal and along-edge
  // components of 4 and 3 m/s. Mixing those two directions is detectable.
  const k=await wasm()
  const impulse=(drag_coeff,skin_drag_coeff,lift_coeff)=>{
    const r=solveWind(k,{schema:'bluedraft.wind-request.v1',units:'m',up_axis:'+Z',
      duration_s:1/240,sample_hz:240,dt_s:1/240,gravity_mps2:[0,0,0],
      wind:{mean_mps:[0,5,0],seed:9,gusts_enabled:false,aero_feedback_enabled:false},
      subjects:[{id:'inclined',kind:'anchored_banner',origin:[0,0,2],u_dir:[.8,.6,0],v_dir:[0,0,-1],
        width_m:1,height_m:.5,cols:4,rows:3,pin_mode:'top_edge',areal_density_kg_m2:.4,
        drag_coeff,skin_drag_coeff,lift_coeff}]})
    const p=new Vector3(...r.subjects[0].diagnostics.total_aero_impulse_ns)
    assert.ok(p.length()>1e-12,'Expected a measurable first-step impulse')
    return p.normalize()
  }
  assert.ok(impulse(1,0,0).dot(new Vector3(-.6,.8,0))>1-1e-7,'Pressures must act along the normal')
  assert.ok(impulse(0,1,0).dot(new Vector3(.8,.6,0))>1-1e-7,'Skin drag must lie in the tangent plane')
  assert.ok(Math.abs(impulse(0,0,1).y)<1e-7,'Lift must be perpendicular to the air velocity')
})
