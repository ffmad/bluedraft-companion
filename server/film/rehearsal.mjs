// Independent decode of the *written* glTF. Parent samples come from the
// stage, not from the model's pose report. This is a sampled check only.
import {Matrix4,Vector3,Quaternion} from 'three'
import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {ok} from './scene-shapes.mjs'
const vec=a=>new Vector3(...a), quat=a=>new Quaternion(...a).normalize()
const assemble=({translation,rotation,scale})=>new Matrix4().compose(vec(translation),quat(rotation),vec(scale))
const dist=(a,b)=>vec(a).distanceTo(vec(b))
function evaluate(channel){
  const sampler=channel.getSampler()
  ok(sampler.getInterpolation()==='LINEAR','Unexpected take interpolation')
  const times=sampler.getInput().getArray(),data=sampler.getOutput()
  const q=channel.getTargetPath()==='rotation'
  return t=>{
    let lo=0,hi=times.length-1
    while(lo+1<hi){const m=(lo+hi)>>1;if(times[m]>t)hi=m;else lo=m}
    const a=data.getElement(lo,[]),b=data.getElement(hi,[])
    const u=hi===lo?0:Math.min(1,Math.max(0,(t-times[lo])/(times[hi]-times[lo])))
    return q?quat(a).slerp(quat(b),u).toArray():vec(a).lerp(vec(b),u).toArray()
  }
}

// Replay the *surface* of each rigid support, independent of its inferred
// joint anchor. A rolling tire has no single stationary contact vertex.
// Skins and morphing feet need an evaluated mesh and are never certified here.
function measureFloor(nodes,request,find,sampleCount) {
  if(!request.fit_support)return
  const caps=request.capabilities
  const ids=[...(caps.wheels??[]).map(w=>w.node),...(caps.support_chains??[]).map(c=>c.tip_node)]
  if(!ids.length)return
  let count=0
  const soles=[]
  for(const id of ids){
    const i=find(id),node=nodes[i],mesh=node.getMesh()
    if(node.getSkin()||!mesh)return
    const arrays=[]
    for(const p of mesh.listPrimitives()){
      if(p.listTargets().length)return
      const attr=p.getAttribute('POSITION')
      if(!attr||attr.getType()!=='VEC3'||attr.getNormalized())return
      const data=attr.getArray()
      arrays.push(data)
      count+=data.length/3
    }
    soles.push({i,arrays})
  }
  // Sampling is linear in the size of the support meshes and the clock.
  if(!count||count*sampleCount>120000000)return
  const ground=request.rig.ground_y
  const report={samples:0,supports:soles.length,maxPenetrationM:0,maxGapM:0}
  const sample=mats=>{
    let min=Infinity
    for(const {i,arrays} of soles){
      const e=mats[i].elements
      for(const p of arrays)for(let j=0;j<p.length;j+=3){
        const y=p[j]*e[1]+p[j+1]*e[5]+p[j+2]*e[9]+e[13]
        min=Math.min(min,y)
      }
    }
    ok(Number.isFinite(min),'Invalid support surface')
    report.samples++
    report.maxPenetrationM=Math.max(report.maxPenetrationM,ground-min)
    report.maxGapM=Math.max(report.maxGapM,min-ground)
  }
  return {sample,report}
}

export async function rehearse(bytes,request,name){
  const doc=await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(bytes)
  const nodes=doc.getRoot().listNodes()
  const clips=doc.getRoot().listAnimations().filter(c=>c.getName()===name)
  ok(clips.length===1,'Cannot replay the selected take')
  const channels=clips[0].listChannels().map(c=>({node:nodes.indexOf(c.getTargetNode()),path:c.getTargetPath(),at:evaluate(c)}))
  const defs=nodes.map((n,i)=>({id:'n'+i,parent:nodes.indexOf(n.getParentNode()),translation:n.getTranslation(),
    rotation:n.getRotation(),scale:n.getScale()}))
  const {parent_motion:parents,locks=[],beats,duration_s:seconds}=request
  const find=id=>{const i=defs.findIndex(n=>n.id===id);ok(i>=0,'Unknown lock or wheel');return i}
  const marks=new Set(parents.map(k=>k.time_s))
  for(const ch of clips[0].listChannels())for(const t of ch.getSampler().getInput().getArray())marks.add(t)
  const rootTravel=beats.filter(b=>['approach','retreat'].includes(b.kind))
  for(const lock of locks){
    const start=lock.start_s??0,end=lock.end_s??seconds
    ok(start>=0&&start<=end&&end<=seconds,'Outside lock window')
    marks.add(start);marks.add(end)
    const i=find(lock.node)
    if(defs[i].parent<0&&rootTravel.some(b=>b.start_s<end&&b.end_s>start))
      ok(false,'A root lock conflicts with a travel beat. Move the beat outside the lock.')
  }
  const unique=[...marks].sort((a,b)=>a-b).filter((x,i,a)=>!i||x-a[i-1]>1e-6)
  const timeline=unique.flatMap((x,i)=>i?[(x+unique[i-1])/2,x]:[x])
  ok(timeline.length*nodes.length<=500000,'Performance sample budget exceeded')
  const wheels=(request.capabilities.wheels??[]).map(w=>({i:find(w.node),axis:vec(w.axis).normalize(),r:w.radius_m,arc:0,error:0}))
  const floor=measureFloor(nodes,request,find,timeline.length)
  let previous,origin,worldDrift=0,localDrift=0
  for(const t of timeline){
    const local=defs.map(n=>({...n}))
    for(const c of channels)local[c.node][c.path]=c.at(t)
    const k=Math.min(parents.length-2,Math.floor(t*48))
    const a=parents[k],b=parents[k+1],u=Math.min(1,t*48-k)
    const parent=new Matrix4().compose(vec(a.translation).lerp(vec(b.translation),u),
      quat(a.rotation).slerp(quat(b.rotation),u),vec(a.scale).lerp(vec(b.scale),u))
    const visited=new Set(),mats=[]
    function at(i){
      if(i===-1)return parent
      if(mats[i])return mats[i]
      ok(!visited.has(i),'Rig cycle');visited.add(i)
      return mats[i]=at(local[i].parent).clone().multiply(assemble(local[i]))
    }
    const world=local.map((n,i)=>{
      const p=new Vector3(),q=new Quaternion(),s=new Vector3()
      at(i).decompose(p,q,s)
      if(n.parent>=0&&!['slide','screw','bayonet','pop_pivot','free6dof'].includes(request.bindings?.[n.id]?.joint?.kind))
        ok(dist(n.translation,defs[i].translation)<.00001,'A lock would stretch a rigid link at '+n.id)
      return {p,q,s}
    })
    floor?.sample(mats)
    origin??=world
    for(const lock of locks){
      if(t<(lock.start_s??0)-1e-7||t>(lock.end_s??seconds)+1e-7)continue
      const i=find(lock.node)
      if(lock.kind==='world_contact'){
        const d=world[i].p.distanceTo(lock.target_world?vec(lock.target_world):origin[i].p)
        worldDrift=Math.max(worldDrift,d)
        ok(d<=Math.min(lock.tolerance_m??.0001,.001)+1e-6,'World lock drifts in the exported take')
      }else{
        const d=dist(local[i].translation,defs[i].translation)
        localDrift=Math.max(localDrift,d)
        ok(d<=Math.min(lock.tolerance_m??.0001,.001)+1e-6&&quat(local[i].rotation).angleTo(quat(defs[i].rotation))<=
          Math.min(lock.tolerance_deg??.05,.1)*Math.PI/180+1e-6,'Local lock drift')
      }
    }
    if(previous)for(const w of wheels){
      const cur=world[w.i],prev=previous.world[w.i]
      const axle=w.axis.clone().applyQuaternion(cur.q).add(w.axis.clone().applyQuaternion(prev.q)).normalize()
      const roll=new Vector3().crossVectors(axle,new Vector3(0,1,0))
      ok(roll.length()>.01&&Math.abs(cur.s.x-cur.s.y)+Math.abs(cur.s.y-cur.s.z)<1e-5,'Unsupported axle or wheel scale')
      const travel=cur.p.clone().sub(prev.p).dot(roll.normalize())
      const q=quat(previous.local[w.i].rotation).invert().multiply(quat(local[w.i].rotation))
      const spin=2*Math.atan2((q.x*w.axis.x+q.y*w.axis.y+q.z*w.axis.z)*Math.sign(q.w),Math.abs(q.w))
      w.arc+=Math.abs(travel)
      w.error+=Math.abs(travel-spin*w.r*cur.s.x)
    }
    previous={world,local}
  }
  for(const w of wheels)ok(w.error<=Math.max(.001,w.arc*.02),'Wheel travel and exported rotation disagree')
  return {samples:timeline.length,...(floor?{floor:floor.report}:{}),worldDrift,localDrift,wheels:wheels.map(({i,arc,error})=>({node:'n'+i,arc,error}))}
}
