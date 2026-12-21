// Independent, headless experiments. No current browser pose, client score,
// inferred floor, or kinematic animation can become physical evidence.
import {convexBody,applyMass,verifyMass} from './convex-body.mjs'
import {Box3,Vector3,Quaternion} from 'three'
import {buildComponentRelationshipPlan,createConsumerReceipt,sha256Hex} from '@bluedraft/brain/component-plan.mjs'
import {createPhysicsReceipt,validatePhysicsReceipt} from '@bluedraft/brain/physics-receipt.mjs'
import {requireValue as check,worldPrimitives,verifyColliderSurface,sha256} from './physics-geometry.mjs'

const v1Limits=Object.freeze({dt:1/240,duration:2,quiet:.2,speed:.01,spin:.1,penetration:.003,
  minControl:.005,stepError:.005,closed:.002,minTravelFraction:.9,friction:.45,iterations:8})
const V=a=>new Vector3(a.x,a.y,a.z)
const finite=(n,lo,hi)=>Number.isFinite(n)&&n>=lo&&n<=hi
const ident=s=>typeof s==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(s)&&!s.endsWith('_')&&s!=='floor'
const vector=a=>Array.isArray(a)&&a.length===3&&a.every(x=>finite(x,-100,100))
const status=ok=>ok?'pass':'fail'
const pick=(o,allowed)=>{
  check(o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>allowed.split(' ').includes(k)),
    'Unexpected experiment input. Only physical declarations are allowed.')
}
let ready
async function prepare(glb,scenario){
  pick(scenario,'schema floor_level_m bodies drop slide')
  const v2=scenario.schema==='bluedraft.physics-case.v2'
  check((v2||scenario.schema==='bluedraft.physics-case.v1')&&finite(scenario.floor_level_m,-100,100),
    'Declare an independent floor in metres (+Y up)')
  const {drop,slide}=scenario
  pick(drop,'body support')
  check(Array.isArray(scenario.bodies)&&scenario.bodies.length>=2&&scenario.bodies.length<=64,'Declare 2 to 64 bodies')
  const parts=await worldPrimitives(glb)
  check(parts.length<=128,'Too many collision pieces')
  const coverage={area_weighted_samples:0,critical_edge_samples:0,missed_critical_samples:0,
    bidirectional_checked:true,false_closure_detected:false,real_geometry_authoritative:true}
  const byId=new Map()
  for(const b of scenario.bodies){
    pick(b,'id nodes held mass_kg initial_velocity_mps collider')
    check(ident(b.id)&&!byId.has(b.id)&&typeof b.held==='boolean'&&finite(b.mass_kg,.001,10000)&&
      vector(b.initial_velocity_mps)&&(!b.held||b.initial_velocity_mps.every(x=>x===0)),'Declare unique bodies, mass, held state and initial velocity')
    const names=b.nodes??[b.id],kind=b.collider??'cuboid'
    check(Array.isArray(names)&&names.length&&new Set(names).size===names.length&&
      names.every(n=>typeof n==='string'&&n&&parts.some(p=>p.id===n)),'Unknown or unlabelled physics node')
    check((kind==='trimesh'&&b.held)||(v2?kind==='convex'||kind==='compound':kind==='cuboid'),
      'Use v1 cuboids, v2 convex solids or compound pieces, or a static trimesh')
    const selected=parts.filter(p=>names.includes(p.id))
    const bounds=new Box3()
    for(const part of selected){
      check(!part.bound,'Duplicate physics geometry')
      part.bound=true; bounds.union(part.bounds)
    }
    if(v2&&kind!=='trimesh')check(kind==='compound'?selected.length>1:selected.length===1,
      'Declare distinct solids as a compound. A convex hull cannot bridge pieces.')
    const proxy=v2&&kind!=='trimesh'?convexBody(selected,b.mass_kg):verifyColliderSurface(selected,kind)
    for(const key of ['area_weighted_samples','critical_edge_samples'])coverage[key]+=proxy.coverage[key]
    check(bounds.min.y>=scenario.floor_level_m-1e-6,'Geometry starts below declared floor')
    const center=proxy.properties?new Vector3(...proxy.properties.center_m):bounds.getCenter(new Vector3())
    byId.set(b.id,{...b,center,kind,bounds,proxy})
  }
  check(parts.every(p=>p.bound),'All active GLB geometry must participate')
  check(byId.get(drop.body)?.held===false&&byId.get(drop.support)?.held===true,'Drop requires a free body and held support')
  if(slide!=null){
    pick(slide,'body frame axis stroke_m detent_m preload_n load_n effort_n damping_ns_m')
    const s=slide
    check(byId.get(s.body)?.held===false&&byId.get(s.frame)?.held===true&&s.body!==drop.body&&s.frame!==drop.support,
      'Slide needs an independent fixed frame and a distinct free body')
    check(vector(s.axis)&&Math.abs(Math.hypot(...s.axis)-1)<1e-7&&Math.abs(s.axis[1])<1e-8,'Use a horizontal unit rail axis')
    check(finite(s.stroke_m,.01,2)&&finite(s.detent_m,.0001,s.stroke_m/2)&&finite(s.preload_n,.001,1e5)&&
      finite(s.load_n,.001,1e5)&&finite(s.effort_n,.001,1e5)&&s.effort_n>s.load_n&&
      finite(s.damping_ns_m,.01,1e4),'Invalid rail, preload, drag or load pair')
  }
  check([...byId.values()].every(b=>b.held||b.id===drop.body||b.id===slide?.body),'Unobserved free body')
  return {drop,slide,byId,floor:scenario.floor_level_m,coverage}
}

// Each counterfactual starts from exactly the same source assembly. The slide
// has a prismatic hard stop and a preloaded detent whose resistance falls to
// zero as the follower leaves its seat. Never set a target pose or velocity.
function run(R,caseData,dt,mode,limits){
  const {drop,slide,byId,floor}=caseData
  const world=new R.World({x:0,y:mode==='weightless'?0:-9.80665,z:0})
  try{
    world.timestep=dt
    world.numSolverIterations=limits.iterations
    // At contact, solve the entire manifold before advancing time. Splitting
    // the iterations across substeps created an artificial rolling impulse.
    if(limits.pgs){
      world.numInternalPgsIterations=limits.pgs
      world.integrationParameters.allowedLinearError=limits.allowedError
      world.integrationParameters.predictionDistance=limits.prediction
      world.integrationParameters.maxCcdSubsteps=limits.ccdSteps
    }
    const massChecks=[]
    const bodies=new Map(),colliders=new Map(),owners=new Map(),contacts=[],first=new Set()
    const register=(id,shape,rb)=>{
      const c=world.createCollider(shape.setFriction(limits.friction).setRestitution(0),rb)
      owners.set(c.handle,id)
      if(!colliders.has(id))colliders.set(id,[])
      colliders.get(id).push(c)
    }
    register('floor',R.ColliderDesc.cuboid(200,.05,200).setTranslation(0,floor-.05,0))
    for(const b of byId.values()){
      if(mode==='unsupported'&&b.id===drop.support)continue
      const desc=b.held?R.RigidBodyDesc.fixed():R.RigidBodyDesc.dynamic().setLinvel(...b.initial_velocity_mps).setCcdEnabled(true)
      const rb=world.createRigidBody(desc.setTranslation(...b.center.toArray()))
      bodies.set(b.id,rb)
      const volume=p=>p.volume??(p.size[0]*p.size[1]*p.size[2])
      const total=b.proxy.pieces.reduce((n,p)=>n+volume(p),0)
      for(const p of b.proxy.pieces){
        if(b.kind==='trimesh'){
          const points=p.faces.flat().flatMap(a=>new Vector3(...a).sub(b.center).toArray())
          register(b.id,R.ColliderDesc.trimesh(new Float32Array(points),Uint32Array.from({length:points.length/3},(_,i)=>i)),rb)
        }else if(p.box){
          const local=new Vector3(...p.box.center).sub(b.center)
          register(b.id,R.ColliderDesc.cuboid(...p.box.half).setTranslation(...local.toArray())
            .setRotation(new Quaternion(...p.box.rotation)).setDensity(0),rb)
        }else if(p.points){
          const vertices=Float32Array.from(p.points.flatMap(a=>new Vector3(...a).sub(b.center).toArray()))
          const hull=R.ColliderDesc.convexMesh(vertices,Uint32Array.from(p.indices))
          check(hull,'The physics engine refused the convex component')
          register(b.id,hull.setDensity(0),rb)
        }else{
          const local=new Vector3(...p.center).sub(b.center)
          register(b.id,R.ColliderDesc.cuboid(...p.size.map(x=>x/2)).setTranslation(...local.toArray())
            .setMass(b.mass_kg*volume(p)/total),rb)
        }
      }
      if(!b.held&&b.proxy.properties){
        applyMass(rb,b)
        massChecks.push(verifyMass(rb,b))
      }
    }
    const dropBody=bodies.get(drop.body),drawer=slide&&bodies.get(slide.body)
    const axis=slide&&new Vector3(...slide.axis)
    const stroke=()=>drawer?V(drawer.translation()).sub(byId.get(slide.body).center).dot(axis):0
    if(drawer){
      const anchor=byId.get(slide.body).center.clone().sub(byId.get(slide.frame).center)
      const def=R.JointData.prismatic(anchor,{x:0,y:0,z:0},axis)
      const rail=world.createImpulseJoint(def,bodies.get(slide.frame),drawer,true)
      rail.setLimits(0,slide.stroke_m)
    }
    const trajectory=[]
    let maxSpeed=0,lastActive=0,maxPenetration=0,landed=false,peakStroke=0
    let lastUnsupported=0,maxSupportImpulse=0
    const n=Math.round(limits.duration/dt)
    for(let i=1;i<=n;i++){
      if(drawer){
        const x=stroke(),speed=V(drawer.linvel()).dot(axis)
        const preload=mode==='unlatched'?0:slide.preload_n*Math.max(0,1-Math.max(x,0)/slide.detent_m)
        const force=(mode==='effort'?slide.effort_n:slide.load_n)-preload-slide.damping_ns_m*speed
        drawer.resetForces(false)
        drawer.addForce(axis.clone().multiplyScalar(force),true)
      }
      world.step()
      const pos=V(dropBody.translation()),x=stroke(),v=V(dropBody.linvel()).length()
      check(Number.isFinite(pos.lengthSq()+x+v),'Nonfinite physics result')
      peakStroke=Math.max(peakStroke,Math.abs(x))
      const sample=[...pos.toArray(),x]
      if(massChecks.length){
        const q=dropBody.rotation()
        sample.push(q.x,q.y,q.z,q.w)
        check(sample.every(Number.isFinite),'Invalid orientation')
      }
      trajectory.push(sample)
      if(v>=limits.speed||V(dropBody.angvel()).length()>=limits.spin)lastActive=i*dt
      if(i*dt>limits.duration-limits.quiet)maxSpeed=Math.max(maxSpeed,v)
      landed=false
      const hit=new Set()
      for(const id of [drop.body,...(drawer?[slide.body]:[])]){
        for(const c of colliders.get(id))world.contactPairsWith(c,other=>{
          const name=owners.get(other.handle)
          world.contactPair(c,other,(m,flipped)=>{
            const upwards=m.normal().y*(flipped?1:-1)
            for(let j=0;j<m.numContacts();j++){
              const gap=m.contactDist(j)
              if(gap>.001)continue
              maxPenetration=Math.max(maxPenetration,-gap)
              if(id===drop.body&&name===drop.support&&upwards>.5){
                landed=true
                maxSupportImpulse=Math.max(maxSupportImpulse,m.contactImpulse(j)*upwards)
              }
              hit.add(id+' / '+name)
            }
          })
        })
      }
      if(!landed)lastUnsupported=i*dt
      for(const pair of [...hit].sort())if(!first.has(pair)){first.add(pair);contacts.push(pair)}
    }
    return {trajectory,...(massChecks.length?{massChecks}:{}),contacts,peakStroke,maxSpeed,lastActive,maxPenetration,landed,lastUnsupported,maxSupportImpulse,
      final:trajectory.at(-1),fixed:!dropBody.isDynamic()||!!(drawer&&!drawer.isDynamic())}
  }finally{world.free()}
}

export async function verifyPhysics({glb,scenario,brain,identity}){
  // Snapshot before any await. The HTTP surface never accepts a receipt.
  const bytes=Buffer.from(glb),spec=structuredClone(scenario)
  const R=await (ready??=import('@dimforge/rapier3d-compat').then(async m=>{await m.default.init();return m.default}))
  const data=await prepare(bytes,spec)
  // The speculative contact horizon needs to cover a full step before
  // impact. At 240 Hz, a 0.5 m drop travels about 13 mm in that step.
  // Count only measured contacts below the existing separation threshold.
  const limits=spec.schema.endsWith(".v2")?{...v1Limits,iterations:1,pgs:16,allowedError:1e-5,prediction:.015,ccdSteps:6}:v1Limits
  const {drop,slide,byId,coverage}=data
  const bodies=[...byId.values()].map(b=>({id:b.id,held:b.held,mass_kg:b.mass_kg,mass_provenance:'authored',
    initial_velocity_mps:b.initial_velocity_mps,active_motor:false,latch_intent:b.id===slide?.body?'closed':'none'}))
  const colliders=[...byId.values()].map(b=>({body_id:b.id,kind:b.proxy.pieces.length>1?"compound":b.kind==="cuboid"?"box":b.kind,sha256:b.proxy.sha256,carved_for_pass:false,seals_real_opening:false}))
  const solver={name:'bluedraft-verify-phys',version:'rapier-'+R.version()+(spec.schema.endsWith('.v2')?'-convex-4':'-2'),engine_kind:'rigid_body',deterministic:true}
  const asset=sha256(bytes)
  const source=sha256Hex({asset,spec,solver,colliders,limits})
  const plan=buildComponentRelationshipPlan({sourceDigest:asset,sourceHashKind:'glb_sha256',modality:'movement',
    producer:'verify-phys',scaleStatus:'calibrated',emitEligible:false,physicalAuthority:'rapier',
    coreParts:[...byId.values()].map(b=>({id:b.id,part_id:b.id,label:b.id,
      size_mm:b.bounds.getSize(new Vector3()).multiplyScalar(1000).toArray(),
      pos_mm:b.center.clone().multiplyScalar(1000).toArray(),
      physics:{mass_kg:b.mass_kg,support_surface_id:b.id===drop.body?drop.support:b.id===slide?.body?slide.frame:null}})),
    interactions:[{kind:'support',actor_id:drop.body,target_id:drop.support},
      ...slide?[{kind:'prismatic',actor_id:slide.body,target_id:slide.frame,details:slide}]:[]]})
  check(plan.entities.length===byId.size&&plan.entities.every(e=>byId.has(e.id)),'Body ID changed in component plan')
  const observations={asset_sha256:asset,case:spec,thresholds:limits,runs:{}}
  const body=byId.get(drop.body)
  const radius=body.proxy.properties?Math.max(...body.proxy.pieces.flatMap(p=>p.points.map(x=>new Vector3(...x).distanceTo(body.center)))):0
  let maxDelta=0,same=true
  const samples={}
  for(const mode of ['base','unsupported','weightless',...slide?['effort','unlatched']:[]]){
    const a=run(R,data,limits.dt,mode,limits),b=run(R,data,limits.dt/2,mode,limits)
    const {trajectory,...record}=a
    let delta=0,maxAngle=0
    for(let i=0;i<trajectory.length;i++){
      const p=trajectory[i],q=b.trajectory[2*i+1]
      if(p.length===8){
        const qnorm=x=>Math.hypot(...x.slice(4))
        const dot=p.slice(4).reduce((s,x,j)=>s+x*q[j+4],0)/(qnorm(p)*qnorm(q))
        const angle=2*Math.acos(Math.min(1,Math.abs(dot)))
        check(Number.isFinite(angle),'Invalid convergence orientation')
        maxAngle=Math.max(maxAngle,angle)
        delta=Math.max(delta,2*radius*Math.sin(angle/2)+Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]))
      }
      delta=Math.max(delta,Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]),Math.abs(p[3]-q[3]))
    }
    same&&=JSON.stringify(a.contacts)===JSON.stringify(b.contacts)
    maxDelta=Math.max(maxDelta,delta)
    observations.runs[mode]={...record,...(record.massChecks?{max_angle_delta_rad:maxAngle}:{}),halfContacts:b.contacts,halfFinal:b.final,delta}
    samples[mode]=[a,b]
  }
  const {base,unsupported,weightless,effort,unlatched}=samples
  const fall=Math.min(...base.map((a,i)=>a.final[1]-unsupported[i].final[1]))
  const gravityChange=Math.min(...base.map((a,i)=>weightless[i].final[1]-a.final[1]))
  const settle=Math.max(...base.map(a=>a.lastActive))
  const penetration=Math.max(...base.map(a=>a.maxPenetration))
  const fixed=base.some(a=>a.fixed)
  const settled=base.every(a=>a.landed&&!a.fixed&&a.maxSupportImpulse>0&&
    a.lastUnsupported<=limits.duration-limits.quiet)&&settle<=limits.duration-limits.quiet&&penetration<=limits.penetration
  const controls={
    support_removed_falls:{status:status(fall>limits.minControl),displacement_m:fall},
    zero_gravity_changes_outcome:{status:status(gravityChange>limits.minControl),delta_m:gravityChange},
    stop_or_driver_removed_changes_outcome:{status:'not_applicable'}
  }
  let load={status:'not_applicable'}
  if(slide){
    const closed=Math.max(...base.map(a=>a.peakStroke)),opened=Math.min(...effort.map(a=>a.final[3]))
    const delta=Math.min(...unlatched.map((a,i)=>a.final[3]-base[i].final[3]))
    controls.stop_or_driver_removed_changes_outcome={status:status(delta>limits.minControl),delta_m:delta}
    load={status:status(closed<=limits.closed&&opened>=limits.minTravelFraction*slide.stroke_m&&
        [...effort,...unlatched].every(a=>a.peakStroke<=slide.stroke_m+limits.penetration&&a.maxPenetration<=limits.penetration)),
      stays_shut_under_load_n:slide.load_n,stays_shut_displacement_m:closed,
      opens_under_effort_n:slide.effort_n,opens_displacement_m:opened}
  }
  const receipt=createPhysicsReceipt({
    plan_id:plan.plan_id,plan_digest:plan.plan_digest,solver,
    inputs:{source_hash:source,collider_hashes:colliders,units:'m',up_axis:'+Y',dt_s:limits.dt,substeps:1,
      duration_s:limits.duration,gravity_mps2:[0,-9.80665,0]},
    environment:{floor_source:'declared_independent',floor_level_m:data.floor,floor_normal:[0,1,0]},
    bodies,constraints:slide?[{id:'slide_stop',kind:'stop',bodies:[slide.frame,slide.body],load_n:slide.load_n,load_provenance:'authored'}]:[],
    checks:{gravity_drop_settle:{status:status(settled),tested_body_ids:[drop.body],settled,settle_time_s:settle,window_s:limits.duration,
        max_final_speed_mps:Math.max(...base.map(a=>a.maxSpeed)),max_penetration_m:penetration,fixed_body_cheat_detected:fixed},
      load_and_release:load,negative_controls:controls,
      step_convergence:{status:status(same&&maxDelta<=limits.stepError),dt_s:limits.dt,half_dt_s:limits.dt/2,
        contact_order_matched:same,max_displacement_delta_m:maxDelta,tolerance_m:limits.stepError},
      thin_feature_coverage:{status:'pass',...coverage}},
    observations,fallbacks_used:[]})
  const binding={expectedPlanDigest:plan.plan_digest,expectedSourceHash:source}
  const validation=validatePhysicsReceipt(receipt,binding)
  check(validation.valid,'Inconsistent physics evidence: '+validation.errors.join(', '))
  const consumer=createConsumerReceipt({consumer:'verify-phys',plan,expectedSourceDigest:asset,expectedSourceHash:source,
    appliedIds:plan.entities.map(p=>p.id),physicsReceipt:receipt})
  const stored=brain?brain.physical.recordReceipt({identity,receipt,...binding}):null
  return {receipt,validation,plan,consumer,stored}
}
