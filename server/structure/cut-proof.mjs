import {Vector3} from 'three'
import {requireValue as check} from '../physics-geometry.mjs'
const V=p=>new Vector3(...p)
const diff=(p,q)=>V(p).sub(V(q))
const cross=([a,b,c])=>diff(b,a).cross(diff(c,a))
const area=t=>cross(t).length()/2
const triple=(a,b,c)=>a.dot(b.clone().cross(c))
const finite=(x,n=3)=>Array.isArray(x)&&x.length===n&&x.every(Number.isFinite)
const eps=1e-8
const near=(a,b)=>Math.abs(a-b)<=eps*Math.max(1e-12,Math.abs(a),Math.abs(b))

function moment(positions,indices,origin){
  const center=new Vector3()
  let volume=0
  for(const tri of indices){
    const [a,b,c]=tri.map(i=>diff(positions[i],origin))
    const v=triple(a,b,c)/6
    volume+=v
    center.addScaledVector(a.add(b).add(c),v*.25)
  }
  return {volume,center:center.divideScalar(volume).add(V(origin))}
}

// Independent of the cutter. Check directed seams, both sides of every cap,
// each original face (not just total area), first moment and source coordinates.
export function verifySplit(input,out){
  const {positions,indices,cuts}=input,origin=positions[0]
  check(out?.schema==='bluedraft.precut-chain.v1'&&/^[a-f0-9]{64}$/.test(out.shape_digest)&&
    out.pieces.length===cuts.length+1&&out.interfaces.length===cuts.length,'Incomplete split report')
  const audit=out.self_crossing_audit
  check(audit?.checked===true&&audit.method==='bounded_bvh_moller_3d'&&
    Number.isSafeInteger(audit.max_candidate_pairs)&&audit.max_candidate_pairs>0&&audit.max_candidate_pairs<=500000&&
    audit.self_crossings_detected===0,'The runtime could not rule out intersecting faces in this cut.')
  const wanted=new Set([input.root]),caps=new Map(),coverage=indices.map(()=>0)
  for(const c of cuts){
    check(wanted.delete(c.part),'Broken split lineage')
    wanted.add(c.negative);wanted.add(c.positive)
    caps.set(c.id,{id:c.id,point:c.point,n:V(c.normal).normalize(),sides:[0,0],parts:new Set(),uv:new Map()})
  }
  const expected=moment(positions,indices,origin)
  const scale=Math.max(...positions.map(p=>diff(p,origin).length()))
  check(expected.volume>0&&near(expected.volume,out.volume_m3)&&out.volume_error>=0&&out.volume_error<=eps,'Invalid source volume')
  let volume=0,triangles=0,maxPointError=0,exterior=0,interior=0
  const sum=new Vector3()
  for(const piece of out.pieces){
    const {id,positions:p,indices:faces,origins}=piece,edges=new Set()
    triangles+=faces.length
    check(wanted.delete(id)&&triangles<=100000&&faces.length===origins.length&&p.every(v=>finite(v)),'Invalid cut component')
    for(const [k,face] of faces.entries()){
      check(finite(face)&&face.every(i=>Number.isInteger(i)&&p[i]),'Missing vertex')
      for(let j=0;j<3;j++){
        const key=face[j]+','+face[(j+1)%3]
        check(!edges.has(key),'Duplicate cut edge');edges.add(key)
      }
      const tri=face.map(i=>p[i]),o=origins[k],vec=cross(tri),size=vec.length()/2
      check(size>0,'Degenerate cut triangle')
      if(Number.isInteger(o.triangle)){
        const src=indices[o.triangle].map(i=>positions[i])
        check(vec.dot(cross(src))>0&&o.barycentric.length===3,'Reversed original face')
        for(const [j,w] of o.barycentric.entries()){
          check(finite(w)&&w.every(x=>x>=-eps&&x<=1+eps)&&Math.abs(w[0]+w[1]+w[2]-1)<eps,'Invalid corner weights')
          const point=src.reduce((s,a,l)=>s.addScaledVector(V(a),w[l]),new Vector3())
          maxPointError=Math.max(maxPointError,point.distanceTo(V(tri[j])))
        }
        coverage[o.triangle]+=size;exterior++
      }else{
        const cap=caps.get(o.cut_surface_id)
        check(cap&&o.uv_m?.length===3&&o.uv_m.every(x=>finite(x,2)),'Unknown interior')
        const sign=vec.normalize().dot(cap.n)
        check(Math.abs(sign)>1-eps,'Off-axis interior face')
        cap.sides[Number(sign<0)]+=size;cap.parts.add(id)
        for(const [j,corner] of tri.entries()){
          check(Math.abs(diff(corner,cap.point).dot(cap.n))<=scale*eps,'Off-plane cap')
          const uv=o.uv_m[j],key=corner.join()
          if(cap.uv.has(key))check(diff([...cap.uv.get(key),0],[...uv,0]).length()<=scale*eps,'Discontinuous cap UV')
          cap.uv.set(key,uv)
          const a=o.uv_m[(j+1)%3]
          check(Math.abs(Math.hypot(uv[0]-a[0],uv[1]-a[1])-diff(corner,tri[(j+1)%3]).length())<=scale*eps,'Stretched cut coordinates')
        }
        interior++
      }
    }
    for(const e of edges)check(edges.has(e.split(',').reverse().join()),'Open cut seam')
    const m=moment(p,faces,origin)
    check(m.volume>0&&near(m.volume,piece.volume_m3)&&m.center.distanceTo(V(piece.center_m))<=scale*eps,'Invalid cut mass or center')
    sum.addScaledVector(m.center,m.volume);volume+=m.volume
  }
  const centerError=sum.divideScalar(volume).distanceTo(expected.center)
  check(!wanted.size&&maxPointError<=scale*eps&&centerError<=scale*eps&&near(expected.volume,volume),'The split changed the solid')
  const links=out.interfaces.map(i=>{
    const cap=caps.get(i.id)
    check(cap&&cap.sides.every(a=>near(a,i.area_m2))&&i.area_m2>0&&
      V(i.normal).normalize().dot(cap.n)>1-eps&&Math.abs(diff(i.anchor_m,cap.point).dot(cap.n))<scale*eps,'Unequal interface sides')
    caps.delete(i.id)
    return {...i,parts:[...cap.parts].sort()}
  })
  check(!caps.size&&coverage.every((x,i)=>near(x,area(indices[i].map(k=>positions[k])))),'Missing exterior area')
  return {links,exterior,interior,volume,centerError,maxPointError,originalFaces:coverage.length,triangles}
}

// Only orthogonal faces in mesh space qualify. Face planes partition space into
// exact cells. No face crosses an open cell, so one interior query suffices.
export function orthogonalCells({positions,indices,volume_m3}){
  const levels=[[],[],[]],scale=Math.max(...[0,1,2].map(k=>positions.reduce(([lo,hi],p)=>[Math.min(lo,p[k]),Math.max(hi,p[k])],[Infinity,-Infinity])).map(([a,b])=>b-a))
  const tol=scale*1e-10
  for(const face of indices){
    const t=face.map(i=>positions[i])
    const k=[0,1,2].find(k=>t.every(p=>Math.abs(p[k]-t[0][k])<=tol))
    if(k==null)return null
    if(!levels[k].some(x=>Math.abs(x-t[0][k])<=tol))levels[k].push(t[0][k])
  }
  const [x,y,z]=levels.map(a=>a.sort((l,r)=>l-r))
  if(x.length*y.length*z.length>1024||indices.length*x.length*y.length*z.length>400000)return null
  const cells=[]
  for(let i=1;i<x.length;i++)for(let j=1;j<y.length;j++)for(let k=1;k<z.length;k++){
    const lo=[x[i-1],y[j-1],z[k-1]],hi=[x[i],y[j],z[k]]
    const c=lo.map((a,l)=>(a+hi[l])/2)
    let omega=0
    for(const f of indices){
      const [a,b,d]=f.map(l=>diff(positions[l],c).normalize())
      omega+=2*Math.atan2(triple(a,b,d),1+a.dot(b)+a.dot(d)+d.dot(b))
    }
    if(Math.abs(omega-4*Math.PI)<1e-6)cells.push({lo,hi})
    else if(Math.abs(omega)>1e-6)return null
  }
  for(let axis=0;axis<3;axis++){
    for(const a of cells){
      if(a.removed)continue
      let next
      while((next=cells.find(b=>b!==a&&!b.removed&&b.lo.every((v,k)=>k===axis?v===a.hi[k]:v===a.lo[k]&&a.hi[k]===b.hi[k])))){
        a.hi[axis]=next.hi[axis];next.removed=true
      }
    }
  }
  const boxes=cells.filter(b=>!b.removed).map(({lo,hi})=>({center:lo.map((a,i)=>(a+hi[i])/2),size:hi.map((a,i)=>a-lo[i])}))
  const volume=boxes.reduce((s,b)=>s+b.size.reduce((a,v)=>a*v,1),0)
  return boxes.length&&boxes.length<=8&&near(volume,volume_m3)?boxes:null
}
