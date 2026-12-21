import {DataTexture, FloatType, Mesh, NearestFilter, Object3D, RGBAFormat, Vector3, type Material} from 'three'

import {batchStructure} from './structurePlayback.ts'

export interface RigidLayout {
  schema:string; width:number; height:number; format:string; nodes:string[]
  sampling:string; times:string; space:string; glb_sha256:string; texture_sha256:string
}
type Pair={node:Mesh,old:Material|Material[],copy:Material[],culled:boolean}
function check(ok:unknown):asserts ok{
  if(!ok)throw Error('These poses do not match this rigid model')
}
async function sha(data:ArrayBuffer){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
}

// No assumptions about fps. Impact, latch and release keys can be off-grid.
export function rigidTable(info:RigidLayout,bytes:ArrayBuffer){
  const {height:h,width:w}=info
  check(((info.schema==='bluedraft.rigid-texture.v1'&&info.space==='delta_in_source_local')
    ||(info.schema==='bluedraft.rigid-texture.v2'&&info.space==='absolute_world_y_up_m'))
    &&info.format==='rgba32f-le'
    &&info.sampling==='linear_seconds_clamp'&&info.times==='w_even_texels'
    &&Number.isInteger(h)&&h>=2&&h<=16384&&w===2*info.nodes.length&&w>=2&&w<=4096
    &&new Set(info.nodes).size===info.nodes.length&&bytes.byteLength===w*h*16&&bytes.byteLength<=64*1024*1024)
  const src=new DataView(bytes),data=new Float32Array(bytes.byteLength/4)
  for(let i=0;i<data.length;i++){data[i]=src.getFloat32(i*4,true);check(Number.isFinite(data[i]))}
  const time=(i:number)=>data[i*w*4+3]
  for(let i=0;i<h;i++){
    check(i===0?time(0)===0:time(i)>time(i-1))
    for(let j=i*w*4;j<(i+1)*w*4;j+=8){
      check(data[j+3]===time(i)&&Math.abs(Math.hypot(data[j+4],data[j+5],data[j+6],data[j+7])-1)<1e-4)
    }
  }
  const rows=new Vector3()
  function sample(seconds:number){
    check(Number.isFinite(seconds))
    let a=0,b=h-1
    while(a+1<b){
      const mid=(a+b)>>1
      if(time(mid)<=seconds)a=mid
      else b=mid
    }
    return rows.set(a,b,Math.max(0,Math.min(1,(seconds-time(a))/(time(b)-time(a)))))
  }
  return {rows,data,sample,duration:time(h-1)}
}

// Source-local rigid deltas, after the source has been cut. Hardware uses its
// untouched transform. The shader changes positions, normals and tangents together.
export async function rigidPlayback(root:Object3D,glb:ArrayBuffer,info:RigidLayout,bytes:ArrayBuffer){
  check(await sha(glb)===info.glb_sha256&&await sha(bytes)===info.texture_sha256)
  const table=rigidTable(info,bytes)
  const targets=new Map<Object3D,number>()
  info.nodes.forEach((name,i)=>{
    const found:Object3D[]=[]
    root.traverse(o=>{if((o.userData.name??o.name)===name)found.push(o)})
    check(found.length===1)
    targets.set(found[0],2*i)
  })
  const texture=new DataTexture(table.data,info.width,info.height,RGBAFormat,FloatType)
  texture.magFilter=texture.minFilter=NearestFilter
  texture.generateMipmaps=false;texture.needsUpdate=true
  if(info.schema==='bluedraft.rigid-texture.v2'){
    const dispose=batchStructure(root,targets,texture,table.rows)
    return {duration:table.duration,seek:table.sample,dispose}
  }
  const pairs:Pair[]=[]
  const columns=new Set<number>()
  const dispose=()=>{
    for(const {node,old,copy,culled} of pairs){
      node.material=old;node.frustumCulled=culled
      copy.forEach(m=>m.dispose())
    }
    texture.dispose()
  }
  try{
    root.traverse(o=>{
      if(!(o instanceof Mesh))return
      let p:Object3D|null=o
      while(p&&!targets.has(p))p=p.parent
      if(!p)return
      check(!('isSkinnedMesh' in o)&&!o.morphTargetInfluences)
      const col=targets.get(p)!
      // glTF multi-primitive containers have identity, unscaled children.
      if(o!==p)check(o.parent===p&&o.position.lengthSq()===0&&Math.abs(o.quaternion.w)===1&&o.scale.equals(new Vector3(1,1,1)))
      const old=o.material
      const copy:Material[]=(Array.isArray(old)?old:[old]).map((m:Material)=>{
        check('isMeshStandardMaterial' in m)
        const mat=m.clone()
        mat.customProgramCacheKey=()=> 'bluedraft-rigid-v1-'+col
        mat.onBeforeCompile=s=>{
          s.uniforms.bdPoses={value:texture}
          s.uniforms.bdRows={value:table.rows}
          s.vertexShader=`uniform highp sampler2D bdPoses;
uniform vec3 bdRows;
vec3 bdTurn(vec4 q,vec3 v){return v+2.0*cross(q.xyz,cross(q.xyz,v)+q.w*v);}
`+s.vertexShader.replace('#include <beginnormal_vertex>',`
#include <beginnormal_vertex>
ivec2 bdA=ivec2(${col},int(bdRows.x)), bdB=ivec2(${col},int(bdRows.y));
vec4 bdQa=texelFetch(bdPoses,bdA+ivec2(1,0),0),bdQb=texelFetch(bdPoses,bdB+ivec2(1,0),0);
vec4 bdQ=normalize(mix(bdQa,dot(bdQa,bdQb)<0.0?-bdQb:bdQb,bdRows.z));
vec3 bdT=mix(texelFetch(bdPoses,bdA,0).xyz,texelFetch(bdPoses,bdB,0).xyz,bdRows.z);
objectNormal=bdTurn(bdQ,objectNormal);
#ifdef USE_TANGENT
objectTangent=bdTurn(bdQ,objectTangent);
#endif
`).replace('#include <begin_vertex>','#include <begin_vertex>\ntransformed=bdTurn(bdQ,transformed)+bdT;')
        }
        return mat
      })
      columns.add(col);pairs.push({node:o,old,copy,culled:o.frustumCulled})
      o.material=Array.isArray(old)?copy:copy[0]
      o.frustumCulled=false
    })
    check(columns.size===targets.size)
    return {duration:table.duration,seek:table.sample,dispose}
  }catch(error){dispose();throw error}
}
