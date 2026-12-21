// v2 takes a collection of actual convex closed solids. No automatic hulls
// spanning concavities. A shared boundary is permitted, shared volume isn't.
import {Matrix4,Quaternion,Vector3} from 'three'
import {requireValue as check,sha256} from './physics-geometry.mjs'
const v=(...a)=>new Vector3(...a)
const sum=xs=>xs.reduce((s,x)=>s+x,0)
function pieceOf({triangles,bounds}){
  check(triangles.length>=4&&triangles.length<=2048,'Unsupported convex piece size')
  const points=[],indices=[],edges=new Map(),lookup=new Map(),planes=[],tetra=[]
  const dim=bounds.getSize(v()),ref=bounds.getCenter(v())
  const idx=p=>{
    const key=p.toArray().join()
    if(!lookup.has(key))lookup.set(key,points.push(p)-1)
    return lookup.get(key)
  }
  for(const {a,b,c} of triangles){
    const ids=[idx(a),idx(b),idx(c)]
    indices.push(...ids)
    for(let i=0;i<3;i++){
      const u=ids[i],w=ids[(i+1)%3],key=u+':'+w
      check(!edges.has(key)&&u!==w,'Duplicate or degenerate edge')
      edges.set(key,w+':'+u)
    }
  }
  check([...edges].every(([,opposite])=>edges.has(opposite))&&
    points.length-edges.size/2+triangles.length===2,'Provide one closed, consistently wound solid per convex piece')
  const interior=points.reduce((s,p)=>s.add(p),v()).divideScalar(points.length)
  const epsilon=Math.min(1e-6,dim.length()*1e-7)
  let sense=0
  for(const {a,b,c} of triangles){
    const cross=v().subVectors(b,a).cross(v().subVectors(c,a))
    const vol=cross.dot(v().subVectors(a,interior))/6
    sense||=Math.sign(vol)
    check(sense*vol>0,'Nonconvex or inverted faces')
    const normal=cross.normalize().multiplyScalar(sense)
    check(points.every(p=>normal.dot(v().subVectors(p,a))<=epsilon),'A hull would seal a real opening. Separate the convex pieces.')
    planes.push({normal,a})
    tetra.push({volume:Math.abs(vol),corners:[interior,a,b,c]})
  }
  check(Math.min(...dim.toArray())>=.0002,'Sub-resolution convex solid')
  if(sense<0)for(let i=0;i<indices.length;i+=3)[indices[i+1],indices[i+2]]=[indices[i+2],indices[i+1]]
  return {points,indices,planes,tetra,volume:sum(tetra.map(t=>t.volume)),center:ref.toArray(),size:dim.toArray()}
}
// Prefer an analytic box manifold only when every corner and the volume
// are certified against the source. AABB fitting can fill a rotated gap.
function asBox(piece){
  if(piece.points.length!==8)return null
  const center=piece.points.reduce((a,p)=>a.add(p),v()).multiplyScalar(.125)
  const x=piece.planes[0].normal
  const y=piece.planes.find(p=>Math.abs(p.normal.dot(x))<1e-8)?.normal
  if(!y)return null
  const z=v().crossVectors(x,y).normalize()
  const r=new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,v().crossVectors(z,x),z)).normalize()
  const inv=r.clone().invert()
  const local=piece.points.map(p=>p.clone().sub(center).applyQuaternion(inv).toArray())
  const half=local[0].map(Math.abs)
  if(new Set(local.map(p=>p.map(Math.sign).join())).size!==8||
    local.some(p=>p.some((a,i)=>Math.abs(Math.abs(a)-half[i])>1e-9))||
    Math.abs(8*half[0]*half[1]*half[2]-piece.volume)>1e-8*piece.volume)return null
  return {half,center:center.toArray(),rotation:r.toArray()}
}
export function convexBody(parts,mass) {
  check(parts.length<=32&&sum(parts.map(p=>p.triangles.length))<=8192,'Compound budget exceeded')
  const pieces=parts.map(pieceOf)
  const disjoint=(a,b)=>a.planes.some(({normal,a:p})=>b.points.every(q=>normal.dot(v().subVectors(q,p))>=-1e-9))
  for(const [i,a] of pieces.entries())for(const b of pieces.slice(0,i))
    check(disjoint(a,b)||disjoint(b,a),'Overlapping solids or no certified separation. Mass would be ambiguous.')
  const volume=sum(pieces.map(p=>p.volume))
  check(volume>1e-12,'Invalid volume')
  const ts=pieces.flatMap(p=>p.tetra)
  const center=v()
  for(const t of ts)for(const p of t.corners)center.addScaledVector(p,t.volume/(4*volume))
  // Integrate the centred second moment over each simplex, including the
  // parallel-axis contribution. Uniform density over the union is explicit.
  const cov=Array(9).fill(0)
  for(const t of ts){
    const rel=t.corners.map(p=>v().subVectors(p,center))
    for(const p of [...rel,rel.reduce((s,x)=>s.add(x),v())]){
      const a=p.toArray()
      for(let i=0;i<9;i++)cov[i]+=a[i%3]*a[Math.floor(i/3)]*mass*t.volume/(20*volume)
    }
  }
  const trace=cov[0]+cov[4]+cov[8],inertia=cov.map((x,i)=>(i%4===0?trace:0)-x)
  const shapes=pieces.map(p=>({volume:p.volume,box:asBox(p),points:p.points.map(x=>x.toArray()),indices:p.indices}))
  const coverage={area_weighted_samples:ts.length,critical_edge_samples:ts.length*3/2}
  return {pieces:shapes,coverage,sha256:sha256(JSON.stringify(shapes)),properties:{
    density:'uniform',volume_m3:volume,center_m:center.toArray(),inertia_kg_m2:inertia}}
}

// Use the integrated inertia, not a collider library's per-hull approximation.
// Accumulate proper Jacobi rotations and validate the solver's reconstructed
// tensor against the original, including non-axis-aligned bodies.
export function applyMass(rb,b){
  const a=[...b.proxy.properties.inertia_kg_m2],r=[1,0,0,0,1,0,0,0,1]
  const rotate=(v,i,j,c,s)=>{const x=v[i],y=v[j]; v[i]=c*x-s*y; v[j]=s*x+c*y}
  for(let pass=0;pass<12;pass++)for(const [i,j] of [[0,1],[0,2],[1,2]]){
    const off=a[i*3+j]
    if(Math.abs(off)<=1e-14*Math.max(Math.abs(a[4*i]),Math.abs(a[4*j])))continue
    const t=Math.atan2(2*off,a[4*j]-a[4*i])/2,c=Math.cos(t),s=Math.sin(t)
    for(let k=0;k<3;k++){
      rotate(a,3*k+i,3*k+j,c,s)
      rotate(r,3*k+i,3*k+j,c,s)
    }
    for(let k=0;k<3;k++)rotate(a,3*i+k,3*j+k,c,s)
  }
  const frame=new Quaternion().setFromRotationMatrix(new Matrix4().set(
    ...r.slice(0,3),0,...r.slice(3,6),0,...r.slice(6),0,0,0,0,1)).normalize()
  check([a[0],a[4],a[8]].every(x=>Number.isFinite(x)&&x>0),'Invalid principal inertia')
  rb.setAdditionalMassProperties(b.mass_kg,v(),v(a[0],a[4],a[8]),frame,true)
  rb.recomputeMassPropertiesFromColliders()
}

export function verifyMass(rb,b){
  const props=b.proxy.properties
  const com=rb.worldCom(),q=rb.principalInertiaLocalFrame(),rot=new Quaternion(q.x,q.y,q.z,q.w)
  const axes=[v(1,0,0),v(0,1,0),v(0,0,1)].map(p=>p.applyQuaternion(rot).toArray())
  const d=rb.principalInertia(),eigen=[d.x,d.y,d.z]
  const measured=props.inertia_kg_m2.map((_,i)=>sum(eigen.map((x,k)=>x*axes[k][i%3]*axes[k][Math.floor(i/3)])))
  const error=Math.hypot(...measured.map((x,i)=>x-props.inertia_kg_m2[i]))/Math.hypot(...props.inertia_kg_m2)
  const drift=v(com.x,com.y,com.z).distanceTo(v(...props.center_m))
  check(drift<=.00005&&Math.abs(rb.mass()-b.mass_kg)<=1e-4*b.mass_kg&&
    eigen.every(x=>x>0)&&error<=.01,'Solver mass, centre or inertia does not match integrated solid')
  return {id:b.id,...props,center_error_m:drift,relative_inertia_error:error,solver_mass_kg:rb.mass()}
}
