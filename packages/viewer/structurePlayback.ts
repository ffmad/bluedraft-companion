import {
  BufferGeometry, DataTexture, Float32BufferAttribute, Material, Matrix4, Mesh,
  MeshDepthMaterial, MeshDistanceMaterial, MeshStandardMaterial, Object3D,
  RGBADepthPacking, Vector3,
} from 'three'
import {deinterleaveGeometry,mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const shader=`
uniform highp sampler2D bdPoses;
uniform vec3 bdRows;
attribute float bdColumn;
vec3 bdTurn(vec4 q,vec3 v){return v+2.0*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
vec4 bdSpin(vec4 a,vec4 b,float t){
  float d=dot(a,b);
  if(d<0.){b=-b;d=-d;}
  if(d>.9995)return normalize(mix(a,b,t));
  float angle=acos(clamp(d,0.,1.));
  return normalize(sin((1.-t)*angle)*a+sin(t*angle)*b);
}
`
const pose=`
ivec2 bdA=ivec2(int(bdColumn),int(bdRows.x)),bdB=ivec2(int(bdColumn),int(bdRows.y));
vec4 bdQ=bdSpin(texelFetch(bdPoses,bdA+ivec2(1,0),0),texelFetch(bdPoses,bdB+ivec2(1,0),0),bdRows.z);
vec3 bdT=mix(texelFetch(bdPoses,bdA,0).xyz,texelFetch(bdPoses,bdB,0).xyz,bdRows.z);
`
function patch(mat:Material,texture:DataTexture,rows:Vector3){
  mat.customProgramCacheKey=()=> 'bluedraft-absolute-v2'
  mat.onBeforeCompile=s=>{
    s.uniforms.bdPoses={value:texture}
    s.uniforms.bdRows={value:rows}
    // The depth shader does not require normals. Fetch before both code paths.
    s.vertexShader=shader+s.vertexShader.replace(/void\s+main\s*\(\s*\)\s*\{/,m=>m+pose)
      .replace('#include <beginnormal_vertex>',`
#include <beginnormal_vertex>
objectNormal=bdTurn(bdQ,objectNormal);
#ifdef USE_TANGENT
  objectTangent=bdTurn(bdQ,objectTangent);
#endif
`).replace('#include <begin_vertex>','#include <begin_vertex>\ntransformed=bdTurn(bdQ,transformed)+bdT;')
  }
}

// Bind only the exported v2 assembly. Coalesce by material and vertex layout,
// preserving UV seams, vertex colour, normals and handedness. No pose baked
// into vertices. Shadow passes use exactly the same sampler as the beauty pass.
export function batchStructure(root:Object3D,targets:Map<Object3D,number>,texture:DataTexture,rows:Vector3){
  const groups=new Map<string,{material:MeshStandardMaterial;parts:BufferGeometry[]}>()
  const original=new Map<Mesh,boolean>()
  const batches:Mesh[]=[]
  const disposable:Material[]=[]
  const dispose=()=>{
    for(const [o,v] of original)o.visible=v
    for(const mesh of batches){mesh.removeFromParent();mesh.geometry.dispose()}
    for(const m of disposable)m.dispose()
    for(const {parts} of groups.values())for(const p of parts)p.dispose()
    texture.dispose()
  }
  try{
    const columns=new Set<number>()
    root.updateMatrixWorld(true)
    root.traverse(o=>{
      if(!(o instanceof Mesh))return
      const anchor=o.parent
      if(!anchor||!targets.has(anchor)||anchor.parent!==root||o.morphTargetInfluences||
        !(o.material instanceof MeshStandardMaterial)||o.material.transparent||o.material.alphaTest>0||
        o.material.displacementMap||('transmission' in o.material&&Number(o.material.transmission)>0))
        throw Error('This material or hierarchy needs the animated GLB player.')
      const column=targets.get(anchor)!
      const geometry:BufferGeometry=o.geometry.clone()
      // GLB accessors can mix packed and strided channels on different pieces.
      deinterleaveGeometry(geometry)
      const local=new Matrix4().copy(o.matrix)
      geometry.applyMatrix4(local)
      const count=geometry.getAttribute('position').count
      geometry.setAttribute('bdColumn',new Float32BufferAttribute(new Float32Array(count).fill(column),1))
      const signature=[o.material.uuid,!!geometry.index,...Object.entries(geometry.attributes).sort().map(([k,a])=>
        [k,a.itemSize,a.normalized,a.array.constructor.name].join('/'))].join(':')
      if(!groups.has(signature))groups.set(signature,{material:o.material,parts:[]})
      groups.get(signature)!.parts.push(geometry)
      original.set(o,o.visible);columns.add(column)
    })
    if(columns.size!==targets.size)throw Error('Incomplete body mapping')
    for(const {material,parts} of groups.values()){
      const merged=mergeGeometries(parts,false)
      if(!merged)throw Error('Cannot preserve the source attributes in this batch.')
      const mat=material.clone()
      const batch=new Mesh(merged,mat)
      batch.name='Rigid assembly'
      batch.userData.structureBatch=true
      batch.customDepthMaterial=new MeshDepthMaterial({depthPacking:RGBADepthPacking})
      batch.customDistanceMaterial=new MeshDistanceMaterial()
      for(const m of [mat,batch.customDepthMaterial,batch.customDistanceMaterial]){
        disposable.push(m);patch(m,texture,rows)
      }
      batch.castShadow=batch.receiveShadow=true
      batch.frustumCulled=false
      root.add(batch);batches.push(batch)
    }
    for(const mesh of original.keys())mesh.visible=false
    return dispose
  }catch(e){dispose();throw e}
}
