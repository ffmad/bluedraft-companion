import {CatmullRomCurve3,Matrix4,Quaternion,Vector3} from 'three'
import {Q,Euler,V} from './geometry.mjs'
import {list,only,word,vector,bounded,ok} from './scene-shapes.mjs'

const zero=[0,0,0]
const lerp=(a,b,x)=>a.map((v,k)=>v+(b[k]-v)*x)
const unit=v=>vector(v,3,-1,1)
function keys(data,duration){
  if(!Array.isArray(data?.[0])){
    const value=vector(data)
    return ()=>value
  }
  let prev=-1
  const frames=list(data,1,512,'track').map(row=>{
    const [t,v,ease='smooth']=list(row,2,3,'key')
    bounded(t,0,duration,'time')
    ok(t>prev&&['linear','smooth','accelerate','decelerate'].includes(ease),'Use increasing times and a supported easing')
    prev=t
    return [t,vector(v),ease]
  })
  return t=>{
    const i=frames.findIndex(([time])=>time>=t)
    if(i<1)return frames[i===0?0:frames.length-1][1]
    const [at,a,e]=frames[i-1],[end,b]=frames[i],s=(t-at)/(end-at)
    const eased=e==='linear'?s:e==='accelerate'?s*s:e==='decelerate'?1-(1-s)**2:s*s*(3-2*s)
    return lerp(a,b,eased)
  }
}
function effect(raw,total){
  only(raw,'kind axis amplitude hz phase decay start length gravity','motion')
  const {kind,axis,amplitude,hz=1,phase=0,decay=0,start=0,length,gravity=9810}=raw
  const dir=V(...unit(axis))
  ok(dir.length()>0&&['rotate','translate','pendulum'].includes(kind),'Invalid movement or axis')
  dir.normalize()
  bounded(amplitude,-1e5,1e5);bounded(hz,0,10);bounded(phase,-3600,3600)
  bounded(decay,0,50);bounded(start,0,total)
  const omega=kind==='pendulum'?Math.sqrt(bounded(gravity,1,1e5)/bounded(length,.1,1e6)):hz*2*Math.PI
  return (t,p,q)=>{
    const x=Math.max(0,t-start)
    const a=amplitude*Math.exp(-decay*x)*Math.sin(omega*x+phase*Math.PI/180)
    if(kind==='translate')p.addScaledVector(dir,a)
    else q.multiply(new Quaternion().setFromAxisAngle(dir,a*Math.PI/180))
  }
}
// Flexible geometry is specified by animated control points in the parent
// frame. Section transforms are evaluated at the same 48 Hz as the rigid
// actors. The frame's normal is derived from the supplied width direction,
// so the path bends in 3D without using an ambiguous world-up roll.
export function expandBands(scene,duration){
  const tracks=[],added=[],attachments=new Map()
  for(const a of scene.actors){
    const bands=list(a.bands??[],0,8,'bands')
    for(const b of bands){
      only(b,'id material width thickness path across sections','flexible band')
      const id=word(b.id),material=word(b.material)
      const width=bounded(b.width,.01,1e5),thickness=bounded(b.thickness,.01,1e5)
      const k=bounded(b.sections??12,2,48,'sections')
      ok(Number.isInteger(k)&&id.length<=35,'Use whole sections and a band id of 35 characters or fewer')
      const across=V(...vector(b.across)).normalize()
      ok(across.length()>0,'Set a band width direction')
      const path=list(b.path,2,32,'band path').map(p=>keys(p,duration))
      const ids=[]
      for(let i=0;i<k;i++){
        const name=id+'_'+i
        ids.push(name)
        // Identical unit spans in local +Z, scaled to the sampled chord.
        added.push({id:name,parent:a.id,...(i?{use:ids[0]}:{parts:[['box',material,[width,thickness,1]]]})})
        ok(added.length+scene.actors.length<=128,'Too many flexible sections and actors. Reduce sections.')
      }
      attachments.set(a.id,[...attachments.get(a.id)??[],...ids])
      tracks.push((t,frame)=>{
        const root=frame.get(a.id)
        const points=path.map(sample=>V(...sample(t)))
        const curve=new CatmullRomCurve3(points)
        let prev=curve.getPoint(0)
        for(let i=0;i<k;i++){
          const curr=curve.getPoint((i+1)/k)
          const axis=curr.clone().sub(prev)
          const length=bounded(axis.length(),.001,1e5,'band span')
          axis.normalize()
          const y=axis.clone().cross(across)
          ok(y.lengthSq()>.0001,'Band width is parallel to the spine. Change across.')
          y.normalize()
          const x=y.clone().cross(axis)
          const q=new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,axis)).premultiply(root.q)
          const p=prev.clone().lerp(curr,.5).multiplyScalar(root.scale).applyQuaternion(root.q).add(root.p)
          const scale=root.scale
          frame.set(ids[i],{q,p,scale,stretch:[scale,scale,scale*length]})
          prev=curr
        }
      })
    }
  }
  const actors=[...scene.actors,...added]
  const base=rig(actors,duration)
  const shots=scene.shots.map(s=>({...s,mask:[...new Set([...(s.mask??[]),...[s.subject,...(s.mask??[])].flatMap(id=>attachments.get(id)??[])])]}))
  return {actors,shots,at:t=>{
    const frame=base(t)
    for(const sample of tracks)sample(t,frame)
    return frame
  }}
}
export function rig(actors,duration){
  const ids=new Map()
  for(const a of list(actors,1,128,'actors')){
    only(a,'id parts use parent pos rot scale motion purpose bands performance surface','actor')
    const id=word(a.id)
    ok(!ids.has(id.toLowerCase()),'Duplicate actor ID '+id)
    ids.set(id.toLowerCase(),a)
  }
  const prepared=new Map(),visiting=new Set()
  function add(a){
    ok(a,'Unknown parent actor')
    if(prepared.has(a.id))return
    ok(!visiting.has(a.id),'Parent cycle at '+a.id)
    visiting.add(a.id)
    if(a.parent){
      const parent=ids.get(word(a.parent).toLowerCase())
      ok(parent&&parent.id===a.parent,'Unknown parent '+a.parent)
      add(parent)
    }
    const f={pos:keys(a.pos??zero,duration),rot:keys(a.rot??zero,duration),
      effects:list(a.motion??[],0,12,'motion').map(v=>effect(v,duration))}
    bounded(a.scale??1,.001,1000,'uniform scale')
    prepared.set(a.id,{a,...f})
    visiting.delete(a.id)
  }
  actors.forEach(add)
  return t=>{
    const out=new Map()
    for(const [id,{a,pos,rot,effects}] of prepared){
      const p=V(...pos(t)),q=Q(...rot(t))
      let scale=a.scale??1
      for(const apply of effects)apply(t,p,q)
      if(a.parent){
        const parent=out.get(a.parent)
        p.multiplyScalar(parent.scale).applyQuaternion(parent.q).add(parent.p)
        q.premultiply(parent.q)
        scale*=parent.scale
      }
      bounded(scale,.0002,1000,'combined scale');vector(p.toArray(),3,-1e7,1e7)
      out.set(id,{p,q,scale})
    }
    return out
  }
}
const round=x=>Number(x.toFixed(8))
const metres=v=>v.map(x=>round(x*.001))
const track=rows=>rows.every(r=>r[1].every((v,i)=>v===rows[0][1][i]))?rows[0][1]:rows
export function stageTrack(id,model,samples){
  let last
  const p=[],r=[],scales=[]
  for(const [i,s] of samples.entries()){
    const {p:point,q}=s.get(id)
    const angles=Euler(q)
    if(last){
      // Euler has two equivalent branches. Keep the nearest representative
      // across both the pitch singularity and the 360 degree boundary.
      const near=b=>b.map((v,k)=>v-360*Math.round((v-last[k])/360))
      const cost=b=>b.reduce((v,n,i)=>v+(n-last[i])**2,0)
      const a=near(angles),b=near([angles[0]+180,180-angles[1],angles[2]+180])
      last=cost(a)<cost(b)?a:b
    }else last=angles
    const t=round(i/48)
    if(s.get(id).stretch)scales.push([t,s.get(id).stretch.map(round),'linear'])
    p.push([t,metres(point.toArray()),'linear'])
    r.push([t,last.map(round),'linear'])
  }
  return {id,model,pos:track(p),rot:track(r),scale:scales.length?track(scales):samples[0].get(id).scale}
}
// Round edit points once. The lens move still uses the local timebase the
// director gave it, even when two rounded edit points shorten the shot.
export function cameraAt(shot,span,authoredSpan=span){
  const local=track=>{
    if(!Array.isArray(track?.[0]))return keys(track,authoredSpan)
    const final=track.at(-1)?.[0]
    const end=Number.isFinite(final)&&Math.abs(final-authoredSpan)<1e-6?final:
      final>authoredSpan&&Math.abs(final-span)<1e-6?span:authoredSpan
    const sample=keys(track,end)
    return t=>sample(t/span*end)
  }
  const pos=local(shot.eye),target=local(shot.target)
  const p=[],a=[]
  for(let i=0;i<=Math.round(span*48);i++){
    const t=i/48,eye=pos(t),to=target(t)
    ok(new Vector3(...eye).distanceTo(V(...to))>1,'Camera overlaps its aim point')
    p.push([round(t),metres(eye),'linear']);a.push([round(t),metres(to),'linear'])
  }
  return {pos:track(p),target:track(a),fov:bounded(shot.fov??42,2,145),
    roll:bounded(shot.roll??0,-360,360),fstop:bounded(shot.fstop??0,0,64),
    focus:bounded(shot.focus??10000,50,1e6)*.001}
}
export function measureMotion(actors,samples,checks,poseAt){
  const findings=[],measurements=[]
  for(const actor of actors){
    const poses=samples.map(row=>row.get(actor.id))
    const travel=Math.max(...poses.map(v=>v.p.distanceTo(poses[0].p)))
    const angle=Math.max(...poses.map(v=>v.q.angleTo(poses[0].q)))*180/Math.PI
    measurements.push({id:actor.id,maxDisplacementMm:round(travel),maxRotationDeg:round(angle)})
  }
  for(const check of list(checks??[],0,128,'checks')){
    only(check,'kind actor point other otherPoint min max from to','check')
    const {kind,actor,point=zero,other,otherPoint=zero,min=-1e9,max=1e9,from=0,to=(samples.length-1)/48}=check
    ok(['distance','height','travel','rotation'].includes(kind),'Unknown constraint '+kind)
    bounded(min,-1e9,1e9);bounded(max,min,1e9);bounded(from,0,to);bounded(to,from,(samples.length-1)/48)
    const get=(row,id,v)=>{
      const pose=row.get(word(id))
      ok(pose,'Unknown actor in check '+id)
      return V(...vector(v)).multiply(pose.stretch?V(...pose.stretch):V(pose.scale,pose.scale,pose.scale)).applyQuaternion(pose.q).add(pose.p)
    }
    const rows=samples.slice(Math.ceil(from*48),Math.floor(to*48)+1)
    // Measure the authored interval itself. Contacts and one-frame accents
    // can lie entirely between two samples on the regular 48 Hz grid.
    if(!Number.isInteger(from*48)||!Number.isInteger(to*48)){
      ok(typeof poseAt==='function','Off-grid motion checks need the evaluated scene')
      if(!Number.isInteger(from*48))rows.unshift(poseAt(from))
      if(from!==to&&!Number.isInteger(to*48))rows.push(poseAt(to))
    }
    ok(rows.length,'No samples in check')
    const ref=get(rows[0],actor,point)
    const values=rows.map(row=>{
      const here=get(row,actor,point)
      if(kind==='distance')return here.distanceTo(get(row,other,otherPoint))
      if(kind==='height')return here.z
      if(kind==='rotation')return row.get(actor).q.angleTo(rows[0].get(actor).q)*180/Math.PI
      return here.distanceTo(ref)
    })
    const high=Math.max(...values),low=kind==='distance'||kind==='height'?Math.min(...values):high
    const passed=high<=max+.00001&&low>=min-.00001
    findings.push({check,low:round(low),high:round(high),passed})
  }
  return {sampleHz:48,count:samples.length,measurements,findings,failed:findings.filter(f=>!f.passed)}
}
