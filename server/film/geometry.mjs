// World coordinates in millimetres, Z up. Staged assets are embedded Y-up metre GLBs.
import * as T from 'three'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import {Document,NodeIO} from '@gltf-transform/core'
import {KHRMaterialsDiffuseTransmission,KHRMaterialsEmissiveStrength} from '@gltf-transform/extensions'
import {join} from 'node:path'
export const V=(...p)=>new T.Vector3(...p),X=V(1,0,0),Y=V(0,1,0),Z=V(0,0,1)
export const d=Math.PI/180,PI=Math.PI,tau=PI*2
export const vec=o=>Array.isArray(o)?V(...o):o.clone(), unit=a=>V(Math.cos(a),Math.sin(a),0)
export const Q=(x=0,y=0,z=0)=>new T.Quaternion().setFromEuler(new T.Euler(x*d,y*d,z*d,'ZYX'))
export const Euler=q=>new T.Euler().setFromQuaternion(q,'ZYX').toArray().slice(0,3).map(x=>x/d)
export const aim=(a,b,axis=Z)=>new T.Quaternion().setFromUnitVectors(axis,vec(b).sub(vec(a)).normalize())
export const world=(p,q,off)=>vec(off).applyQuaternion(q).add(vec(p))
export const clip=n=>Math.min(1,Math.max(0,n))
export const seed=s=> (a=0,b=1)=>a+(b-a)*((s=(Math.imul(s,1664525)+1013904223)>>>0)/4294967296)
export const palette={
 ivory:['f4f1eb',.275,.105], frost:['fffdf9',.20,.04],milk:['e1e0dd',.38,.08,.11],shell:['fffbf4',.29,.04,.19],
 linen:['dad5cc',.38,.18], black:['22242a',.34,.24],onix:['0b1021',.13,.32],coal:['15171d',.48,.12],
 glass:['060f1d',.105,.52], edge:['495160',.21,.84],dark:['32343a',.22,.64],
 nickel:['9d9c97',.26,.89],copper:['e49643',.31,.73],cinder:['c94824',.26,.28],rubber:['252129',.75,.01],
 pixel:['69e5ff',.17,.25,0,[.092,.43,.71]], lamp:['ffb33d',.2,.12,0,[1.6,.44,.084]],
 grain:['fae8bc',.68,0,.6,[.25,.16,.065]]
}
const io=new NodeIO().registerExtensions([KHRMaterialsDiffuseTransmission,KHRMaterialsEmissiveStrength])
export class Kit{
 constructor(materials=palette){this.materials=materials;this.bins=new Map();this.tris=0}
 mesh(name,g,p=[0,0,0],q=Q()){
  if(!g.attributes.normal)g.computeVertexNormals()
  g.applyQuaternion(q).translate(...vec(p).toArray())
  let bin=this.bins.get(name)
  if(!bin){bin={v:[],n:[],i:[]};this.bins.set(name,bin)}
  const {v,n,i}=bin,o=v.length/3,P=g.attributes.position.array,N=g.attributes.normal.array
  for(let j=0;j<P.length;j+=3){v.push(P[j]/1e3,P[j+2]/1e3,-P[j+1]/1e3)
   const m=Math.hypot(N[j],N[j+1],N[j+2]);if(m>1e-7)n.push(N[j]/m,N[j+2]/m,-N[j+1]/m);else n.push(0,1,0)}
  if(g.index)for(const idx of g.index.array)i.push(o+idx);else for(let j=o;j<v.length/3;j++)i.push(j)
  g.dispose();return this
 }
 ell(m,p,r,q=Q(),s=32){return this.mesh(m,new T.SphereGeometry(1,s,Math.max(5,Math.round(s*.65))).scale(...(Array.isArray(r)?r:[r,r,r])),p,q)}
 box(m,p,r,b=.5,q=Q()){return this.mesh(m,new RoundedBoxGeometry(...r,2,b),p,q)}
 tube(m,a,b,r,r2=r,s=24){let p=vec(a),e=vec(b);return this.mesh(m,new T.CylinderGeometry(r2,r,p.distanceTo(e),s).rotateX(PI/2),p.clone().lerp(e,.5),aim(a,b))}
 hoop(m,c,n,r,w,s=48){return this.mesh(m,new T.TorusGeometry(r,w,10,s),c,new T.Quaternion().setFromUnitVectors(Z,vec(n).normalize()))}
 cable(m,p,r,steps=15){return this.mesh(m,new T.TubeGeometry(new T.CatmullRomCurve3(p.map(vec)),steps,r,8))}
 surface(m,h,w,at,p=V(),q=Q(),flip=false){
  const pts=[],idx=[]
  for(let y=0;y<=h;y++)for(let x=0;x<=w;x++){
   const j=pts.length;pts.push(vec(at(y/h,x/w,y,x)))
   if(x&&y){const a=j-w-2,b=a+1,c=j,e=j-1;idx.push(...(flip?[a,c,b,a,e,c]:[a,b,c,a,c,e]))}
  }
  return this.mesh(m,new T.BufferGeometry().setFromPoints(pts).setIndex(idx),p,q)
 }
 // Revolve [height, radius] profile. For local X linkages use a curved sweep.
 lathe(m,p,shape,q=Q(),s=64){
  const g=new T.LatheGeometry(shape.map(([z,r])=>new T.Vector2(r,z)),s).rotateX(PI/2)
  return this.mesh(m,g,p,q)
 }
 sweep(m,length,shape,arch=0,aspect=1){
  const g=new T.LatheGeometry(shape.map(([x,r])=>new T.Vector2(r,x*length)),32).rotateZ(-PI/2)
  let a=g.attributes.position
  for(let i=0;i<a.count;i++){const t=a.getX(i)/length;a.setY(i,a.getY(i)*aspect);a.setZ(i,a.getZ(i)+arch*4*t*(1-t))}
  g.computeVertexNormals();return this.mesh(m,g)
 }
 async save(dir,id){
  const doc=new Document(),mesh=doc.createMesh(id),buf=doc.createBuffer()
  doc.createScene(id).addChild(doc.createNode(id).setMesh(mesh))
  let trans
  const A=(type,data)=>doc.createAccessor().setType(type).setArray(data).setBuffer(buf)
  for(const [key,{v,n,i}] of this.bins){
   const [hex,r,metal=0,t=0,em]=this.materials[key],m=doc.createMaterial(key).setBaseColorFactor([...new T.Color('#'+hex).toArray(),1]).setRoughnessFactor(r).setMetallicFactor(metal)
   if(t){trans??=doc.createExtension(KHRMaterialsDiffuseTransmission);m.setDoubleSided(true).setExtension('KHR_materials_diffuse_transmission',trans.createDiffuseTransmission().setDiffuseTransmissionFactor(t))}
   if(em){const strength=Math.max(1,...em);m.setEmissiveFactor(em.map(a=>a/strength));if(strength>1)m.setExtension("KHR_materials_emissive_strength",doc.createExtension(KHRMaterialsEmissiveStrength).createEmissiveStrength().setEmissiveStrength(strength))}
   const ind=v.length/3<65535?new Uint16Array(i):new Uint32Array(i)
   mesh.addPrimitive(doc.createPrimitive().setIndices(A('SCALAR',ind)).setAttribute('POSITION',A('VEC3',new Float32Array(v))).setAttribute('NORMAL',A('VEC3',new Float32Array(n))).setMaterial(m))
   this.tris+=i.length/3
  }
  await io.write(join(dir,id+'.glb'),doc)
  return this.tris
 }
}
