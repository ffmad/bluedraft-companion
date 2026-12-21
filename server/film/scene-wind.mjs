import {witnessed} from '../diagnosis.mjs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {Document,NodeIO} from '@gltf-transform/core'
import {Color,CylinderGeometry,Matrix4,Quaternion,Vector3} from 'three'
import {buildComponentRelationshipPlan,verifyComponentPlanBinding} from '@bluedraft/brain/component-plan.mjs'
import {solveWind} from '../../src/mechanics/kernel.ts'
import {worldPrimitives,surfaceDistance,sha256} from '../physics-geometry.mjs'
import {validateWindTrack,windIncenterFaces,windPivotCount,windPivots} from '../wind-track.mjs'
import {auditWindEnergy} from './wind-energy.mjs'
import {word,only,list,ok,bounded,vector,paletteFor} from './scene-shapes.mjs'

const yUp=([x,y,z])=>[x*.001,z*.001,-y*.001]
const hash=v=>sha256(JSON.stringify(v))
const windFields='mean_mps seed gusts_enabled gust_amplitude_mps gust_freq_hz spatial_scale_m turbulence_intensity aero_feedback_enabled forcing_stop_s air_density_kg_m3'
const shared='id kind material support exposure damping_ratio drag_coeff skin_drag_coeff lift_coeff'
const stemFields='root_pos axis_dir across_dir length_m segments radius_base_m radius_tip_m mass_kg bending_stiffness_nm2'
const clothFields='origin u_dir v_dir width_m height_m cols rows areal_density_kg_m2 stretch_compliance shear_compliance bend_compliance normal_viscous_speed_mps pin_mode pinned_indices winding'
const G=[0,0,-9.80665]
const isStem=s=>s.kind==='anchored_stem'
const anchor=s=>isStem(s)?s.root_pos:s.origin

// Establish IDs, fixed supports, exposure and intended construction before
// sampling or emitting any meshes. The native solver receives no model code.
export function windPlan(scene,seconds){
  if(!scene.wind)return null
  only(scene.wind,windFields+' subjects','wind')
  const {subjects,...raw}=scene.wind
  list(subjects,1,32,'wind subjects')
  const field={air_density_kg_m3:1.225,gusts_enabled:false,gust_amplitude_mps:0,gust_freq_hz:.65,
    spatial_scale_m:2.5,turbulence_intensity:0,aero_feedback_enabled:true,forcing_stop_s:null,...raw}
  vector(field.mean_mps,3,-100,100)
  ok(Number.isSafeInteger(field.seed)&&field.seed>=0&&field.seed<=4294967295,'Set a 32-bit wind seed')
  ok(typeof field.gusts_enabled==='boolean'&&typeof field.aero_feedback_enabled==='boolean','Use boolean wind flags')
  for(const k of ['gust_amplitude_mps','gust_freq_hz','turbulence_intensity','air_density_kg_m3','spatial_scale_m'])bounded(field[k],0,1000,k)
  if(field.forcing_stop_s!==null)bounded(field.forcing_stop_s,0,seconds)
  const ids=new Set(scene.actors.map(a=>a.id.toLowerCase()))
  ok(subjects.length+scene.actors.length<=128,'Too many actors including wind subjects')
  const palette=paletteFor(scene.materials)
  let points=0,facets=0
  const items=subjects.map(s=>{
    const stem=isStem(s)
    ok(stem||s.kind==='anchored_banner','Use anchored_stem or anchored_banner')
    only(s,shared+' '+(stem?stemFields:clothFields),'wind subject')
    const {material,exposure,support,...body}=s
    ok(!ids.has(word(s.id).toLowerCase()),'Duplicate wind actor '+s.id)
    ids.add(s.id.toLowerCase())
    ok(palette[word(material)]&&!scene.materials[material][3]&&!scene.materials[material][4],'Use an opaque wind material')
    const mount=scene.actors.find(a=>a.id===word(support))
    ok(mount&&!mount.parent&&!mount.motion?.length&&!Array.isArray(mount.pos?.[0])&&!Array.isArray(mount.rot?.[0]),'Declare a fixed wind support for '+s.id)
    bounded(exposure,0,1,'exposure');vector(anchor(s))
    const subject={damping_ratio:.08,drag_coeff:1.15,skin_drag_coeff:.04,lift_coeff:.15,
      ...stem?{segments:10,preload_mode:'natural_rest',observed_pose_ref:null,boundary_doc:null}:
        {cols:6,rows:4,stretch_compliance:1e-6,shear_compliance:1e-4,bend_compliance:2e-3,pin_mode:'hoist_edge',pinned_indices:null,winding:'ccw'},
      ...body}
    if(stem){
      vector(s.axis_dir);vector(s.across_dir)
      for(const k of ['radius_base_m','radius_tip_m','length_m','mass_kg','bending_stiffness_nm2'])bounded(s[k],1e-7,1e6,k)
      ok(Number.isInteger(subject.segments)&&subject.segments>=4&&subject.segments<=64,'Use 4 to 64 stem segments')
      points+=subject.segments+1;facets+=subject.segments
    }else{
      subject.normal_viscous_speed_mps=bounded(s.normal_viscous_speed_mps??0,0,5,'normal_viscous_speed_mps')
      vector(s.u_dir);vector(s.v_dir)
      for(const k of ['width_m','height_m','areal_density_kg_m2'])bounded(s[k],1e-6,1e4,k)
      for(const k of ['cols','rows'])ok(Number.isInteger(subject[k])&&subject[k]>=2&&subject[k]<=32,'Use a 2 to 32 cell grid')
      points+=(subject.cols+1)*(subject.rows+1);facets+=4*subject.cols*subject.rows
    }
    return {subject,material,exposure,support}
  })
  ok(points<=4096&&points*(1+48*seconds)<=100000&&facets*(1+48*seconds)<=150000,'Reduce wind grid, duration or subject count for mounted playback')
  const interactions=items.map(({subject,exposure,support})=>({kind:'wind_anchor',actor_id:subject.id,target_id:support,
    epistemic_class:'hard_rule',details:{exposure,pins:subject.pin_mode??'clamped_root',wind:field.mean_mps}}))
  const sourceDigest=hash({actors:scene.actors,items,field,seconds})
  const plan=buildComponentRelationshipPlan({sourceDigest,sourceHashKind:'sha256',modality:'design',producer:'studio_wind',
    emitEligible:false,purpose:scene.intention,interactions,
    coreParts:[...scene.actors.map(a=>({id:a.id,part_id:a.id})),...items.map(({subject,support})=>({
      id:subject.id,part_id:subject.id,construction:{method:subject.kind},physics:{rigid:false,support_surface_id:support},on:support}))]})
  ok(verifyComponentPlanBinding(plan,{expectedSourceDigest:sourceDigest}).valid&&
    [...ids].every(id=>plan.entities.some(e=>e.part_id.toLowerCase()===id)),'Unbound wind components')
  return {items,field,seconds,plan,interactions}
}

// Retain the initial triangulation at every sample, including the edge
// choice. Changing the edge per pose would flip a pivot on a random seek.
function toTrack(subject,result,seconds){
  const stem=isStem(subject),offset=new Vector3(...yUp(anchor(subject)))
  const frames=stem?result.band_frames:result.vertex_frames
  const n=stem?subject.segments+1:(subject.cols+1)*(subject.rows+1)
  ok(frames.length===seconds*48+1&&result.id===subject.id&&result.kind===subject.kind,'Wind clock or actor mismatch')
  const rows=frames.map((f,i)=>{
    const coords=stem?f.spine:f.positions
    ok(Math.abs(f.t_s-i/48)<1e-8&&coords.length===n,'Incomplete wind sample')
    return coords.map(p=>new Vector3(...yUp(p)).sub(offset).toArray())
  })
  const first=rows[0].map(v=>new Vector3(...v))
  const faces=stem?null:result.topology.triangles.map(face=>{
    let best=0
    const length=k=>first[face[k]].distanceToSquared(first[face[(k+1)%3]])
    for(let i=1;i<=2;i++)if(length(i)>length(best))best=i
    return [face[best],face[(best+1)%3],face[(best+2)%3]]
  })
  ok(stem||faces.length===subject.cols*subject.rows*2,'Incomplete wind mesh')
  const pins=stem?[0]:subject.pin_mode==='hoist_edge'?Array.from({length:subject.rows+1},(_,i)=>i*(subject.cols+1)):
    subject.pin_mode==='top_edge'?Array.from({length:subject.cols+1},(_,i)=>i):
    subject.pin_mode==='hoist_corners'?[0,subject.rows*(subject.cols+1)]:subject.pinned_indices
  ok(pins?.length&&pins.every(i=>result.pinned_indices.includes(i)&&rows.every(row=>
    new Vector3(...row[i]).distanceTo(new Vector3(...rows[0][i]))<1e-9)),'Unpinned wind support')
  const fans=faces&&windIncenterFaces(rows,faces)
  const track=validateWindTrack({schema:'bluedraft.wind-track.v1',kind:subject.kind,rate:48,faces,rows,
    ...(fans?.length?{incenterFaces:fans}:{})},seconds*24,24)
  return {track,pins}
}

// A stable actor transform is no evidence that an unpinned tip is stable.
// Compare each free corner against its own rest pose. Averaging the fly
// edge can hide a phase error on one corner. Custom pins may hold all four
// corners, so include the point furthest from their support as well.
export function windStepAudit(subject,base,fine){
  const stem=isStem(subject)
  const pins=new Set(stem?[0]:base.pinned_indices)
  const frames=s=>(stem?s.band_frames:s.vertex_frames).map(f=>stem?f.spine:f.positions)
  const a=frames(base),b=frames(fine)
  ok(base.id===fine.id&&base.kind===fine.kind&&a.length===b.length&&
    a.length>1&&a.every((row,j)=>row.length===b[j].length),'Half-step wind response mismatch')
  const n=a[0].length
  const points=new Set(stem?[n-1]:[0,subject.cols,n-1-subject.cols,n-1])
  for(const i of pins)points.delete(i)
  if((!stem&&subject.pin_mode==='custom')||!points.size){
    let best=-1,max=-1
    for(let i=0;i<n;i++){
      if(pins.has(i))continue
      let nearest=Infinity
      for(const p of pins)nearest=Math.min(nearest,new Vector3(...a[0][i]).distanceToSquared(new Vector3(...a[0][p])))
      if(nearest>max){max=nearest;best=i}
    }
    if(best!==-1)points.add(best)
  }
  ok(points.size>0,'Wind actor must have a free tip')
  const tips=[...points].map(index=>{
    let diff=0,signal=0
    for(let j=0;j<a.length;j++)for(let k=0;k<3;k++){
      diff+=(a[j][index][k]-b[j][index][k])**2
      signal+=(a[j][index][k]-a[0][index][k])**2
    }
    ok(Number.isFinite(diff)&&Number.isFinite(signal),'Invalid wind trajectory')
    // A zero trajectory has no relative norm. It passes only on exact agreement.
    return {index,rmsErrorMm:Math.sqrt(diff/a.length),relativeL2:signal?Math.sqrt(diff/signal):diff?null:0}
  })
  const d=[base.diagnostics,fine.diagnostics]
  const within=tips.every(t=>t.relativeL2!==null&&t.relativeL2<=.05)
  const warnings=[]
  if(!within)warnings.push('tip_step_difference')
  if(d.some(x=>!(x.root_max_drift_m>=0&&x.root_max_drift_m<=1e-12)))warnings.push('anchor_drift')
  if(d.some(x=>!(x.max_strain>=0&&x.max_strain<=.02)))warnings.push('stretch')
  if(d.some(x=>!(x.max_accel_g>=0&&x.max_accel_g<=25)))warnings.push('acceleration')
  return {status:warnings.length?'review':'within_limits',warnings,dt:1/240,halfDt:1/480,tips}
}

// Flipping an axis in WASM produces -0 even for an exactly zero impulse.
// JSON persists it as +0. Normalize just signed zeros at the boundary so
// strict saved-take checks still compare every other number and field.
function normalizeSignedZeros(record){
  for(const key of Object.keys(record)){
    const value=record[key]
    if(Object.is(value,-0))record[key]=0
    else if(value && typeof value==='object')normalizeSignedZeros(value)
  }
}

function simulate(wasm,request){
  const start=performance.now()
  const result=solveWind(wasm,request)
  const solveAndTransferMs=performance.now()-start
  return {result,run:{request:hash(request),response:hash(result),solveAndTransferMs,
    requestBytes:Buffer.byteLength(JSON.stringify(request)),responseBytes:Buffer.byteLength(JSON.stringify(result))}}
}

// Replay a sampled shutoff or the first six seconds of a twelve-second gust
// check at the same integration rate. Never round an off-clock request.
function solveRate(wasm,request,signal){
  signal.throwIfAborted()
  const {result,run}=simulate(wasm,request)
  const {wind,duration_s:end,sample_hz:hz,subjects}=request
  const matches=(r,seconds)=>r.frame_count===seconds*hz+1&&r.sample_hz===hz&&
    r.up_axis===request.up_axis&&r.units===request.units&&r.subjects.length===subjects.length
  ok(matches(result,end),'Wind response mismatch')
  const stop=wind.forcing_stop_s
  const shutoff=stop>0&&stop<end&&Number.isInteger(stop*hz)
  const seconds=shutoff?stop:stop===null&&wind.gusts_enabled&&end===12?6:null
  signal.throwIfAborted()
  const prefix=seconds===null?null:simulate(wasm,{...request,duration_s:seconds})
  if(prefix)ok(matches(prefix.result,seconds),'Wind prefix clock mismatch')
  const byId=new Map()
  for(const subject of subjects){
    const actor=result.subjects.find(r=>r.id===subject.id)
    ok(actor?.kind===subject.kind,'Missing wind result')
    const d=actor.diagnostics
    normalizeSignedZeros(d)
    const baseline=prefix?.result.subjects.find(r=>r.id===subject.id)
    if(prefix){
      const key=isStem(actor)?'band_frames':'vertex_frames',n=prefix.result.frame_count
      ok(baseline?.kind===actor.kind&&baseline[key].length===n&&
        hash(baseline[key])===hash(actor[key].slice(0,n))&&
        hash(baseline.diagnostics.sampled_kinetic_energy_j)===hash(d.sampled_kinetic_energy_j.slice(0,n))&&
        baseline.diagnostics.final_kinetic_energy_j===d.sampled_kinetic_energy_j[n-1],
        'Wind prefix diverged')
    }
    const energy=auditWindEnergy(subject,d,request,shutoff?null:baseline?.diagnostics)
    if(stop!==null){
      d.kernel_decay_ratio=d.decay_ratio_after_stop
      d.decay_ratio_after_stop=null
      if(shutoff){
        d.energy_at_stop_j=baseline.diagnostics.final_kinetic_energy_j
        if(d.energy_at_stop_j>1e-12)d.decay_ratio_after_stop=d.final_kinetic_energy_j/d.energy_at_stop_j
      }
    }
    byId.set(subject.id,{actor,energy})
  }
  return {run,byId,shutoff:shutoff?prefix.run:null,sixSecond:shutoff?null:prefix?.run??null}
}

export async function solveSceneWind(intent,signal){
  const start=performance.now()
  const bytes=await readFile(new URL('../../src/mechanics/kernel.wasm',import.meta.url))
  const wasm=(await WebAssembly.instantiate(bytes)).instance.exports
  const {items,field,seconds}=intent
  const tracks=new Map(),runs=[]
  let pivotSamples=0
  for(const exposure of new Set(items.map(i=>i.exposure))){
    signal.throwIfAborted()
    const group=items.filter(i=>i.exposure===exposure)
    const request={schema:'bluedraft.wind-request.v1',units:'mm',up_axis:'+Z',duration_s:seconds,dt_s:1/240,
      sample_hz:48,gravity_mps2:G,wind:{...field,mean_mps:field.mean_mps.map(v=>v*exposure),
        gust_amplitude_mps:field.gust_amplitude_mps*exposure},subjects:group.map(i=>i.subject)}
    const base=solveRate(wasm,request,signal)
    const fine=solveRate(wasm,{...request,dt_s:request.dt_s/2},signal)
    signal.throwIfAborted()
    runs.push({...base.run,exposure,halfStep:fine.run,shutoff:base.shutoff,halfShutoff:fine.shutoff,
      sixSecond:base.sixSecond,halfSixSecond:fine.sixSecond})
    for(const item of group){
      const {actor:result,energy}=base.byId.get(item.subject.id)
      const {actor:refined,energy:halfStep}=fine.byId.get(item.subject.id)
      const convergence=windStepAudit(item.subject,result,refined)
      convergence.energy={base:energy,halfStep}
      convergence.warnings=[...new Set([...convergence.warnings,...energy.warnings,...halfStep.warnings])]
      if(convergence.warnings.length)convergence.status='review'
      const {track,pins}=toTrack(item.subject,result,seconds)
      pivotSamples+=windPivotCount(track)*track.rows.length
      ok(pivotSamples<=150000,'Reduce wind grid or duration for mounted playback after fabric subdivision')
      tracks.set(item.subject.id,{...item,track,pins,convergence,diagnostics:result.diagnostics})
    }
  }
  const actors=items.map(({subject})=>({id:subject.id,pos:anchor(subject),purpose:subject.kind}))
  const evidence={plan:intent.plan,kernel:sha256(bytes),runs,elapsedMs:performance.now()-start,
    subjects:[...tracks.values()].map(({subject,support,exposure,pins,diagnostics,convergence,track})=>({
      id:subject.id,support,exposure,pins,diagnostics,convergence,track:hash(track)}))}
  return {actors,tracks,evidence,interactions:intent.interactions}
}

export async function checkWindSupports(wind,dir,geometry,sample){
  const surfaces=new Map()
  for(const item of wind.tracks.values()){
    const {subject,support,track,pins}=item
    if(!surfaces.has(support)){
      const {p,q,scale}=sample.get(support)
      const rotation=new Quaternion(q.x,q.z,-q.y,q.w)
      const matrix=new Matrix4().compose(new Vector3(...yUp(p.toArray())),rotation,new Vector3(scale,scale,scale))
      const bytes=await readFile(join(dir,geometry[support].file))
      ok(sha256(bytes)===geometry[support].model,'Wind support changed')
      const surfacesHere=await worldPrimitives(bytes,matrix)
      surfaces.set(support,surfacesHere.flatMap(p=>p.triangles))
    }
    const origin=new Vector3(...yUp(anchor(subject)))
    const errors=pins.map(i=>surfaceDistance(new Vector3(...track.rows[0][i]).add(origin),surfaces.get(support)))
    const row=wind.evidence.subjects.find(s=>s.id===subject.id)
    const gap=row.maxPinGapM=Math.max(...errors)
    const anchored=pins.length>0&&Number.isFinite(gap)&&gap<=.002
    const {diagnostics:d,convergence:c}=item
    const source=hash([row.track,geometry[support].model,subject,pins,errors,d,c.status,c.warnings])
    row.diagnosis=witnessed(source,wind.evidence.plan.plan_digest,subject.id,[
      [0,'surface_distance',anchored?'pass':'fail',undefined,[subject.id,support]],
      [0,'fixed_roots',d.root_max_drift_m<=1e-12?'pass':'fail'],
      [1,'registered_pins',new Set(pins).size===pins.length&&pins.every(i=>track.rows[0][i])?'pass':'fail'],
      [2,'step_refinement',c.status==='within_limits'?'pass':'unknown'],
      [3,'strain_limit',d.max_strain<=.02?'pass':'fail']
    ]).summary
    if(!anchored)throw Object.assign(Error('Wind pin detached from '+support+' for '+subject.id+' (2 mm max)'),{diagnosis:row.diagnosis})
  }
}

export async function windGeometry(item,materials,target,budget){
  const {track,subject}=item
  const doc=new Document(),scene=doc.createScene(subject.id),buffer=doc.createBuffer()
  doc.getRoot().setDefaultScene(scene)
  const [hex,r,m]=paletteFor(materials)[item.material]
  const mat=doc.createMaterial(item.material).setBaseColorFactor([...new Color('#'+hex).toArray(),1])
    .setMetallicFactor(m).setRoughnessFactor(r).setDoubleSided(true)
  const acc=(type,a)=>doc.createAccessor().setType(type).setArray(a).setBuffer(buffer)
  const mesh=(positions,normals,indices)=>doc.createMesh().addPrimitive(doc.createPrimitive().setMaterial(mat)
    .setAttribute('POSITION',acc('VEC3',positions)).setAttribute('NORMAL',acc('VEC3',normals)).setIndices(acc('SCALAR',indices)))
  const halves=[]
  if(track.faces)for(const sign of [-1,1])halves.push(mesh(new Float32Array([0,0,0,sign,0,0,0,1,0]),
    new Float32Array([0,0,1,0,0,1,0,0,1]),new Uint16Array(sign<0?[0,2,1]:[0,1,2])))
  const radius=i=>subject.radius_base_m+(subject.radius_tip_m-subject.radius_base_m)*i/subject.segments
  for(const [i,[name,p]] of Object.entries(windPivots(track,0)).entries()){
    let shape=halves[i%2]
    if(!shape){
      const g=new CylinderGeometry(radius(i+1),radius(i),1,12).translate(0,.5,0)
      shape=mesh(g.attributes.position.array,g.attributes.normal.array,g.index.array)
      budget.triangles+=g.index.count/3
      g.dispose()
    }else budget.triangles++
    scene.addChild(doc.createNode(name).setMesh(shape).setTranslation(p.translation).setRotation(p.rotation).setScale(p.scale))
    budget.parts++
  }
  await new NodeIO().write(target,doc)
}
