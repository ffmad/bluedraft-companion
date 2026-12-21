// Scene authoring uses millimetres and Z up. Kit is the single conversion to glTF.
import * as T from 'three'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import {Kit,Q,vec,V,seed} from './geometry.mjs'
import {NodeIO} from '@gltf-transform/core'
import {KHRMaterialsTransmission,KHRMaterialsIOR,KHRMaterialsEmissiveStrength} from '@gltf-transform/extensions'
import {join} from 'node:path'

export const ok=(v,msg)=>{if(!v)throw Error(msg)}
export const bounded=(v,min,max,key='number')=>{
  ok(Number.isFinite(v)&&v>=min&&v<=max,'Expected '+key+' in ['+min+', '+max+']')
  return v
}
export const word=id=>{
  ok(typeof id==='string'&&/^[A-Za-z][a-zA-Z0-9_]{0,39}$/.test(id)&&!Object.hasOwn(Object.prototype,id),'Invalid ID '+String(id).slice(0,55))
  return id
}
export const vector=(v,n=3,min=-1e6,max=1e6)=>{
  ok(Array.isArray(v)&&v.length===n,'Expected '+n+' coordinates, got '+JSON.stringify(v)?.slice(0,100))
  return v.map(x=>bounded(x,min,max,'component'))
}
export const object=(v,label='object')=>{
  ok(v&&typeof v==='object'&&!Array.isArray(v),'Expected '+label)
  return v
}
export const list=(v,min,max,label='array')=>{
  ok(Array.isArray(v)&&v.length>=min&&v.length<=max,'Expected '+min+' to '+max+' entries in '+label)
  return v
}
export const only=(v,names,label)=>{
  object(v,label)
  const valid=names.split(' ')
  for(const k of Object.keys(v))ok(valid.includes(k),'Unknown '+label+' field '+k)
}
const positive=x=>bounded(x,0.0001,1e6,'length')
export function paletteFor(materials){
  const palette=Object.create(null)
  object(materials,'materials')
  for(const [name,def] of Object.entries(materials)){
    word(name)
    const [hex,r=.5,m=0,glass=0,glow=0]=list(def,1,5,'material '+name)
    ok(typeof hex==='string'&&/^#?[a-fA-F0-9]{6}$/.test(hex),'Use six hex digits for '+name)
    const c=hex.replace('#','')
    palette[name]=[c,bounded(r,.001,1),bounded(m,0,1),0,glow?new T.Color('#'+c).multiplyScalar(bounded(glow,0,50)).toArray():null]
    bounded(glass,0,1)
  }
  return palette
}
function shape(type,args){
  switch(type){
    case 'box':{
      const [x,y,z,b=0]=list(args,3,4,type)
      positive(x);positive(y);positive(z)
      return b?new RoundedBoxGeometry(x,y,z,3,bounded(b,0,Math.min(x,y,z)/2,'bevel')):new T.BoxGeometry(x,y,z)
    }
    case 'ellipsoid':return new T.SphereGeometry(1,32,20).scale(...vector(args,3,.0001))
    case 'cylinder':{
      const [r,h,top=r,n=48]=list(args,2,4,type)
      return new T.CylinderGeometry(bounded(top,0,1e6),positive(r),positive(h),Math.floor(bounded(n,3,512,'cylinder sides'))).rotateX(Math.PI/2)
    }
    case 'torus':{
      const [r,w]=list(args,2,2,type)
      return new T.TorusGeometry(positive(r),positive(w),12,64)
    }
    case 'lathe':{
      const pts=list(args,3,128,type).map(p=>{
        const [z,r]=vector(p,2)
        return new T.Vector2(bounded(r,0,1e6),z)
      })
      return new T.LatheGeometry(pts,64).rotateX(Math.PI/2)
    }
    case 'tube':{
      const [r,points,closed=false]=list(args,2,3,type)
      const pts=list(points,2,96,type).map(p=>V(...vector(p)))
      ok(typeof closed==='boolean'&&pts.slice(1).every((p,i)=>p.distanceTo(pts[i])>.00001),'Invalid tube path')
      const path=new T.CatmullRomCurve3(pts,closed)
      return new T.TubeGeometry(path,Math.min(180,pts.length*8),positive(r),10,closed)
    }
    case 'extrude':{
      const [h,points,b=0]=list(args,2,3,type)
      const outline=new T.Shape(list(points,3,160,type).map(p=>new T.Vector2(...vector(p,2))))
      positive(h);bounded(b,0,h*.49)
      return new T.ExtrudeGeometry(outline,{depth:h-2*b,bevelEnabled:b>0,bevelThickness:b,bevelSize:b,bevelSegments:3}).translate(0,0,b-h/2)
    }
    case 'mesh':{
      const [vertices,triangles]=list(args,2,2,type)
      const pts=list(vertices,3,2048,type).map(p=>V(...vector(p)))
      const idx=list(triangles,1,4096,type).flatMap(t=>vector(t,3,0,pts.length-1))
      ok(idx.every(Number.isInteger),'Invalid triangle indices')
      return new T.BufferGeometry().setFromPoints(pts).setIndex(idx)
    }
    default:throw Error('Unsupported shape '+type)
  }
}
// A translation, radial array or deterministic scatter is a local operation on
// any shape. No user code, external models, file names or shader snippets.
export async function solid(dir,id,parts,materials,budget){
  const kit=new Kit(paletteFor(materials))
  const rng=seed(928417)
  for(const [i,line] of list(parts,1,1024,id+'.parts').entries()){
    try{
      const [type,m,args,xyz=[0,0,0],rot=[0,0,0],repeat={}]=list(line,3,6,'shape')
      ok(Object.hasOwn(kit.materials,word(m)),'Unknown material '+m)
      const p=vec(vector(xyz)),q=Q(...vector(rot))
      only(repeat,'count step turn center jitter spin','repeat')
      const {count=1,step=[0,0,0],turn=0,center=[0,0,0],jitter=[0,0,0],spin=0}=repeat
      ok(Number.isInteger(count)&&count>0&&count<=1000,'Invalid repeat count')
      const axis=vec(vector(center)),stride=vec(vector(step))
      vector(jitter);bounded(turn,-36000,36000);bounded(spin,0,360)
      const g=shape(type,args)
      budget.triangles+=count*(g.index?.count??g.attributes.position.count)/3
      budget.parts+=count
      ok(budget.triangles<=1100000&&budget.parts<=12000,'Scene detail budget exceeded. Reduce tessellation or instance count.')
      for(let j=0;j<count;j++){
        const r=Q(0,0,j*turn)
        const at=p.clone().sub(axis).applyQuaternion(r).add(axis).addScaledVector(stride,j)
        at.add(V(...jitter.map(a=>rng(-a,a))))
        kit.mesh(m,g.clone(),at,r.multiply(q).multiply(Q(0,0,rng(-spin,spin))))
      }
      g.dispose()
    }catch(e){throw Error(id+'.parts['+i+'] '+e.message)}
  }
  const triangles=await kit.save(dir,id)
  const file=join(dir,id+'.glb')
  if([...kit.bins.keys()].some(k=>materials[k][3])){
    const io=new NodeIO().registerExtensions([KHRMaterialsTransmission,KHRMaterialsIOR,KHRMaterialsEmissiveStrength])
    const doc=await io.read(file)
    const transmission=doc.createExtension(KHRMaterialsTransmission),ior=doc.createExtension(KHRMaterialsIOR)
    for(const mat of doc.getRoot().listMaterials()){
      const t=materials[mat.getName()][3]
      if(t)mat.setDoubleSided(true).setExtension('KHR_materials_transmission',transmission.createTransmission().setTransmissionFactor(t))
        .setExtension('KHR_materials_ior',ior.createIOR().setIOR(1.5))
    }
    await io.write(file,doc)
  }
  return triangles
}
