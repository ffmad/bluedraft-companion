// Stage, shutter sampling, and the glTF writer share these exact samples.
// Rows contain actor-local metres (+Y up). No cumulative integration on seek.
import {Matrix4,Quaternion,Vector3} from 'three'

const minSpan=1e-7
const V=p=>new Vector3(...p)
const finitePoint=p=>Array.isArray(p)&&p.length===3&&p.every(x=>Number.isFinite(x)&&Math.abs(x)<=1000)
const requireTrack=(x,msg)=>{if(!x)throw Error('Wind track: '+msg)}
export function validateWindTrack(track,frames,fps){
  requireTrack(track?.schema==='bluedraft.wind-track.v1'&&track.rate===48&&fps===24,'expected 48 Hz samples for 24 fps')
  const {rows,faces,kind}=track,stem=kind==='anchored_stem'
  requireTrack(stem||kind==='anchored_banner','unsupported construction')
  const n=rows?.[0]?.length
  requireTrack(Array.isArray(rows)&&rows.length===2*frames+1&&n>=3&&n<=(stem?65:1089)&&
    rows.length*n<=120000&&rows.every(r=>Array.isArray(r)&&r.length===n&&r.every(finitePoint)),'invalid, incomplete or oversized samples')
  if(!stem)requireTrack(Array.isArray(faces)&&faces.length&&faces.length<=2048&&
    faces.every(f=>Array.isArray(f)&&f.length===3&&new Set(f).size===3&&f.every(i=>Number.isSafeInteger(i)&&i>=0&&i<n)),'invalid faces')
  else requireTrack(faces===null,'unexpected faces')
  const fans=track.incenterFaces
  if(fans!==undefined)requireTrack(!stem && Array.isArray(fans) && fans.length<=faces.length &&
    fans.every((v,i)=>Number.isSafeInteger(v)&&v>=0&&v<faces.length&&(!i||v>fans[i-1])),
    'invalid incenter faces')
  return track
}

export function windPivotCount(track){
  // Each ordinary face is two right triangles. A fan uses three such pairs.
  return track.faces ? track.faces.length*2 + (track.incenterFaces?.length??0)*4 : track.rows[0].length-1
}

// Choose the split once per full take, before slicing into shots. The foot
// of C on AB must stay strictly between A and B even between samples. For
// each end, (B-A)·(C-A) is quadratic over a linear segment. Its three
// Bernstein coefficients bound it even at arbitrary shutter times.
export function windIncenterFaces(rows,faces){
  const fans=[]
  const unsafe=(a,b,c)=>{
    const u=new Vector3(),v=new Vector3(),prevU=new Vector3(),prevV=new Vector3()
    let previous=0
    for(const row of rows){
      const start=V(row[a])
      u.fromArray(row[b]).sub(start)
      v.fromArray(row[c]).sub(start)
      const length=u.length()
      if(u.dot(v)<=minSpan*length) return true
      if(previous && prevU.dot(v)+u.dot(prevV)<=2*minSpan*Math.max(previous,length))return true
      prevU.copy(u);prevV.copy(v);previous=length
    }
    return false
  }
  for(const [index,[a,b,c]] of faces.entries()){
    if(unsafe(a,b,c)||unsafe(b,a,c))fans.push(index)
  }
  return fans
}

export function verticesAt(track,t){
  const rows=track.rows,x=Math.max(0,Math.min(rows.length-1,t*track.rate)),i=Math.floor(x)
  return rows[i].map((p,k)=>x===i?V(p):V(p).lerp(V(rows[i+1][k]),x-i))
}
export function windPivots(track,t){
  const points=verticesAt(track,t),pivots={}
  const add=(i,p,q,scale)=>{
    requireTrack(scale.every(s=>Number.isFinite(s)&&s>minSpan),'collapsed surface')
    pivots['pivot_w'+i]={translation:p.toArray(),rotation:q.toArray(),scale}
  }
  if(track.kind==='anchored_stem'){
    const up=new Vector3(0,1,0)
    for(let i=0;i<points.length-1;i++){
      const axis=points[i+1].clone().sub(points[i]),length=axis.length()
      add(i,points[i],new Quaternion().setFromUnitVectors(up,axis.normalize()),[1,length,1])
    }
  }else{
    let pivot=0,fan=0
    const pair=(a,b,c)=>{
      const x=b.clone().sub(a),span=x.length()
      x.normalize()
      const y=c.clone().sub(a),left=y.dot(x)
      y.addScaledVector(x,-left)
      const h=y.length()
      y.normalize()
      const foot=a.clone().addScaledVector(x,left)
      const q=new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,x.clone().cross(y))).normalize()
      add(pivot++,foot,q,[left,h,1]);add(pivot++,foot,q,[span-left,h,1])
    }
    for(const [i,[ia,ib,ic]] of track.faces.entries()){
      const a=points[ia],b=points[ib],c=points[ic]
      if(track.incenterFaces?.[fan]!==i){
        pair(a,b,c)
        continue
      }
      // The incenter projects inside all three edges even on an obtuse
      // triangle. Derive it from the interpolated vertices so the pieces
      // stay coplanar and share their boundaries at subframe times.
      fan++
      const wa=b.distanceTo(c),wb=c.distanceTo(a),wc=a.distanceTo(b)
      const center=a.clone().multiplyScalar(wa).addScaledVector(b,wb)
        .addScaledVector(c,wc).divideScalar(wa+wb+wc)
      pair(a,b,center);pair(b,c,center);pair(c,a,center)
    }
  }
  return pivots
}
