// Only host-loaded active-scene triangles enter these measurements. All
// coordinates are glTF metres, Y up. No AABB is itself evidence of a fit.
import {NodeIO} from '@gltf-transform/core'
import {Box3,Matrix4,Triangle,Vector3} from 'three'
import {createHash} from 'node:crypto'

export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex')
export function requireValue(value,message){if(!value)throw Error(message)}
const V=(...p)=>new Vector3(...p)
export async function worldPrimitives(bytes,outer=new Matrix4()){
  requireValue(bytes instanceof Uint8Array&&bytes.length>20&&bytes.length<=128*1024*1024,'Expected embedded GLB')
  const io=new NodeIO()
  const raw=await io.binaryToJSON(bytes)
  const g=raw.json
  requireValue(![...g.buffers??[],...g.images??[]].some(v=>v.uri)&&
    !g.extensionsRequired?.some(ext=>!ext.startsWith('KHR_materials_')),'Unsupported or external GLB resources')
  requireValue(!g.animations?.length&&!g.nodes?.some(n=>n.extensions?.EXT_mesh_gpu_instancing),
    'Provide a rigid pose with individual nodes before verification')
  // Avoid texture decoding and material extensions in a geometry-only pass.
  delete g.images;delete g.textures;delete g.materials;delete g.extensionsUsed;delete g.extensionsRequired
  for(const mesh of g.meshes??[])for(const p of mesh.primitives)delete p.material
  const doc=await io.readJSON(raw),root=doc.getRoot(),scene=root.getDefaultScene()??root.listScenes()[0]
  const parts=[]
  let total=0
  scene?.traverse(node=>{
    const mesh=node.getMesh()
    if(!mesh)return
    const transform=outer.clone().multiply(new Matrix4().fromArray(node.getWorldMatrix()))
    requireValue(!node.getSkin()&&Math.abs(transform.determinant())>1e-12,'Rigid nonsingular geometry required')
    for(const prim of mesh.listPrimitives()){
      const pos=prim.getAttribute('POSITION'),index=prim.getIndices()
      requireValue(pos&&prim.getMode()===4&&!prim.listTargets().length,'Only rigid triangles are supported')
      const count=index?.getCount()??pos.getCount()
      requireValue(count>0&&count%3===0&&(total+=count)<=900000,'Empty or oversized geometry')
      const at=i=>{
        const p=V(...pos.getElement(index?index.getScalar(i):i,[])).applyMatrix4(transform)
        requireValue(Number.isFinite(p.lengthSq()),'Invalid vertex')
        return p
      }
      const triangles=[],bounds=new Box3()
      for(let i=0;i<count;i+=3){
        const tri=new Triangle(at(i),at(i+1),at(i+2))
        if(tri.getArea()<=1e-16)continue
        triangles.push(tri)
        bounds.expandByPoint(tri.a).expandByPoint(tri.b).expandByPoint(tri.c)
      }
      requireValue(triangles.length,'Degenerate component')
      parts.push({id:node.getName()||mesh.getName(),triangles,bounds})
    }
  })
  requireValue(parts.length,'Missing active scene geometry')
  return parts
}

export function surfaceDistance(p,triangles){
  let d=Infinity
  const q=V()
  for(const tri of triangles){
    d=Math.min(d,tri.closestPointToPoint(p,q).distanceToSquared(p))
    if(d<1e-20)break
  }
  return Math.sqrt(d)
}
function cubeSurface(box){
  const p=Array.from({length:8},(_,i)=>V(...['x','y','z'].map((k,j)=>box[i&(1<<j)?'max':'min'][k])))
  return [[0,2,3,1],[4,5,7,6],[0,1,5,4],[2,6,7,3],[0,4,6,2],[1,3,7,5]]
    .flatMap(([i,j,k,l])=>[new Triangle(p[i],p[j],p[k]),new Triangle(p[i],p[k],p[l])])
}
const coords=t=>[t.a,t.b,t.c].map(v=>v.toArray())
// Stratified, area-proportional interior samples plus mandatory witnesses
// on EVERY triangle (including slivers), both from and to the collider.
export function verifyColliderSurface(parts,kind){
  const coverage={area_weighted_samples:0,critical_edge_samples:0,missed_critical_samples:0,
    missed_area_samples:0,max_error_m:0,false_closure_detected:false}
  const pieces=[]
  for(const {bounds,triangles} of parts){
    const proxy=kind==='cuboid'?cubeSurface(bounds):triangles
    const size=bounds.getSize(V())
    if(kind==='cuboid')requireValue(Math.min(...size.toArray())>=.0002,'Zero or sub-resolution box thickness')
    const tolerance=Math.min(5e-5,size.length()*1e-5)
    function sample(from,to,reverse){
      const area=from.reduce((s,t)=>s+t.getArea(),0)
      const check=(p,edge)=>{
        const d=surfaceDistance(p,to)
        coverage.max_error_m=Math.max(d,coverage.max_error_m)
        coverage[edge?'critical_edge_samples':'area_weighted_samples']++
        if(d>tolerance){
          coverage[edge?'missed_critical_samples':'missed_area_samples']++
          if(reverse)coverage.false_closure_detected=true
        }
      }
      for(const t of from){
        for(const [a,b] of [[t.a,t.b],[t.b,t.c],[t.c,t.a]]){
          check(a,true);check(a.clone().lerp(b,.5),true)
        }
        check(t.getMidpoint(V()),false)
        const n=Math.ceil(128*t.getArea()/area)
        for(let i=0;i<n;i++){
          const u=Math.sqrt((i+.5)/n),v=(i*.61803398875+.5)%1
          check(t.a.clone().multiplyScalar(1-u).addScaledVector(t.b,u*(1-v)).addScaledVector(t.c,u*v),false)
        }
      }
    }
    requireValue(triangles.length<=(kind==='cuboid'?4096:768),'Collider exceeds narrow verifier budget')
    sample(triangles,proxy,false);sample(proxy,triangles,true)
    if(kind==='cuboid'){
      // Also compare exact area. A central aperture can evade finite samples.
      const real=triangles.reduce((s,t)=>s+t.getArea(),0)
      const expected=2*(size.x*size.y+size.y*size.z+size.x*size.z)
      if(Math.abs(real-expected)>expected*1e-5)coverage.false_closure_detected=true
    }
    pieces.push({center:bounds.getCenter(V()).toArray(),size:size.toArray(),faces:proxy.map(coords)})
  }
  requireValue(pieces.length,'No bound colliders')
  requireValue(!coverage.missed_critical_samples&&!coverage.missed_area_samples&&!coverage.false_closure_detected,
    'Proxy misses real geometry or seals an opening. Use separate solids or a fixed trimesh.')
  return {coverage,pieces,sha256:sha256(JSON.stringify({kind,pieces}))}
}
