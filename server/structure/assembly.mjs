// SI after the source transform. A node may belong to exactly one body.
// Actual closed solids supply the mass moments, never user-reported bounds.
import {Document,NodeIO} from '@gltf-transform/core'
import {BoxGeometry,Matrix4,Vector3,Quaternion} from 'three'
import {worldPrimitives,requireValue as check,sha256} from '../physics-geometry.mjs'
import {convexBody} from '../convex-body.mjs'

export const hashJSON=value=>sha256(JSON.stringify(value,(_k,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v))
export const validId=s=>typeof s==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(s)
const vec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)
const V=a=>new Vector3(...a)
export function fields(value,keys){
  check(value&&!Array.isArray(value)&&typeof value==='object'&&Object.keys(value).every(k=>keys.split(' ').includes(k)),
    'Unexpected fields. Supply an assembly and authored ratings only.')
}

// Compact source format for blockouts. Uses the same GLB intake as imported geometry.
export async function buildAssembly(spec){
  const {pieces,load,frame={}}=spec
  check(!(spec.joints&&spec.bonds),'Provide either joints or bonds, never both.')
  const bonds=spec.bonds??spec.joints
  check(Array.isArray(pieces)&&pieces.length>=3&&pieces.length<=8&&Array.isArray(bonds)&&bonds.length===pieces.length-1,'Expected 3–8 parts and a tree of connections.')
  const {translation=[0,0,0],rotation=[0,0,0,1],scale=[1,1,1]}=frame
  check(vec(translation)&&vec(scale)&&scale.every(n=>n>0)&&Array.isArray(rotation)&&rotation.length===4&&Math.abs(Math.hypot(...rotation)-1)<1e-6,'Invalid parent transform')
  const matrix=new Matrix4().compose(V(translation),new Quaternion(...rotation).normalize(),V(scale))
  const world=p=>{check(vec(p),'Expected 3 coordinates');return V(p).applyMatrix4(matrix).toArray()}
  const d=new Document(),buffer=d.createBuffer(),scene=d.createScene()
  d.getRoot().setDefaultScene(scene)
  const parent=d.createNode('Assembly').setMatrix(matrix.toArray())
  scene.addChild(parent)
  const material=d.createMaterial('Satin').setRoughnessFactor(.42).setMetallicFactor(.28)
  const acc=(type,x)=>d.createAccessor().setType(type).setArray(x).setBuffer(buffer)
  const g=new BoxGeometry(1,1,1)
  const pos=acc('VEC3',g.attributes.position.array),index=acc('SCALAR',g.index.array)
  const normal=acc('VEC3',g.attributes.normal.array),uv=acc('VEC2',g.attributes.uv.array)
  const bodies=pieces.map(({id,kg,held=false,boxes,color},i)=>{
    check(Array.isArray(boxes)&&boxes.length>=1&&boxes.length<=8,'Expected 1–8 boxes per part')
    const rgb=color??[[.058,.084,.134],[.075,.218,.87],[.98,.31,.072],[.12,.67,.51]][i%4]
    check(vec(rgb)&&rgb.every(c=>c>=0&&c<=1),'Expected linear RGB')
    const colors=acc('VEC3',new Float32Array(Array.from({length:pos.getCount()},()=>rgb).flat()))
    const nodes=boxes.map(([name,center,size])=>{
      check(validId(name)&&vec(center)&&vec(size)&&size.every(x=>x>0),'Expected named box, center, full dimensions')
      const primitive=d.createPrimitive().setMaterial(material).setIndices(index).setAttribute('POSITION',pos)
        .setAttribute('NORMAL',normal).setAttribute('TEXCOORD_0',uv).setAttribute('COLOR_0',colors)
      parent.addChild(d.createNode(name).setTranslation(center).setScale(size).setMesh(d.createMesh(name).addPrimitive(primitive)))
      return name
    })
    return {id,mass_kg:kg,held,nodes}
  })
  const recipe={bodies,bonds:bonds.map(([id,a,b,p,f,t])=>({id,a,b,at_m:world(p),max_force_n:f,max_torque_nm:t})),
    load:{body:load.body,at_m:world(load.point),direction:load.direction??[0,-1,0],start_s:load.start,duration_s:load.duration,
      rated_n:load.rated,overload_n:load.overload},duration_s:spec.duration_s??2.5,floor_y_m:spec.floor_y_m??0}
  return {source:Buffer.from(await new NodeIO().writeBinary(d)),recipe}
}

export const example=()=>buildAssembly({
  pieces:[{id:'mast',held:true,kg:12,boxes:[['post',[0,1,0],[.2,2,.2]]]},
    {id:'arm',kg:2,boxes:[['rail',[.55,1.8,0],[.9,.14,.16]]]},
    {id:'lamp',kg:1,boxes:[['housing',[.86,1.63,0],[.24,.2,.16]]]}],
  bonds:[['socket','mast','arm',[.1,1.8,0],150,70],['clip','arm','lamp',[.86,1.73,0],2000,500]],
  load:{body:'lamp',point:[.93,1.63,0],rated:10,overload:200,start:.35,duration:.05}
})

export async function compileAssembly(source,recipe){
  fields(recipe,'bodies bonds load duration_s floor_y_m')
  const {bodies,bonds,load,duration_s=2.5,floor_y_m=0}=recipe
  check(Array.isArray(bodies)&&bodies.length>=3&&bodies.length<=8&&bodies.filter(b=>b.held).length===1&&
    Array.isArray(bonds)&&bonds.length===bodies.length-1,'Connect 3–8 parts to one fixed support')
  check(Number.isFinite(floor_y_m)&&Number.isFinite(duration_s)&&duration_s>=.5&&duration_s<=6,'Choose 0.5–6 seconds')
  const parts=await worldPrimitives(source)
  const byName=new Map(parts.map(p=>[p.id,p]))
  check(byName.size===parts.length&&parts.length<=64,'Use unique node names with a single primitive each.')
  const ids=new Set(),bindings=[],moments=[]
  const assembled=bodies.map(body=>{
    fields(body,'id nodes held mass_kg')
    const {id,nodes,held,mass_kg}=body
    check(validId(id)&&!ids.has(id)&&Number.isFinite(mass_kg)&&mass_kg>0&&typeof held==='boolean'&&
      Array.isArray(nodes)&&nodes.length>=1&&nodes.length<=8,'Invalid part name, mass or collider count')
    ids.add(id)
    const solids=nodes.map(name=>{
      const part=byName.get(name)
      check(part&&validId(name),'Missing, repeated or unnamed collider')
      byName.delete(name)
      bindings.push({part_id:id,collider_id:name,cut_surface_id:null})
      return part
    })
    const {pieces,properties}=convexBody(solids,mass_kg)
    const pos_m=properties.center_m
    moments.push({id,...properties})
    const boxes=pieces.map(({box},i)=>{
      check(box,'This solver requires closed rectangular solids. Split the part into boxes without filling its gaps.')
      return {id:nodes[i],center_m:V(box.center).sub(V(pos_m)).toArray(),half_m:box.half,quat_xyzw:box.rotation}
    })
    return {id,held,mass_kg,pos_m,quat_xyzw:[0,0,0,1],boxes}
  })
  check(!byName.size,'Every source node needs an owner')
  const parents=new Map(),edges=new Set()
  for(const bond of bonds){
    fields(bond,'id a b at_m max_force_n max_torque_nm')
    const {id,a,b,at_m,max_force_n,max_torque_nm}=bond
    check(validId(id)&&!edges.has(id)&&ids.has(a)&&ids.has(b)&&a!==b&&!parents.has(b)&&vec(at_m)&&
      [max_force_n,max_torque_nm].every(x=>Number.isFinite(x)&&x>0),'Check bond IDs, positions and ratings')
    parents.set(b,a);edges.add(id)
  }
  const root=bodies.find(b=>b.held).id
  for(let {id} of bodies){
    for(let j=0;j<bodies.length&&parents.has(id);j++)id=parents.get(id)
    check(id===root&&!parents.has(root),'A bond must connect each free part to the fixed support without a loop.')
  }
  fields(load,'body at_m direction rated_n overload_n start_s duration_s')
  check(ids.has(load.body)&&vec(load.at_m)&&vec(load.direction)&&Math.abs(V(load.direction).length()-1)<1e-6&&
    [load.start_s,load.duration_s,load.rated_n,load.overload_n].every(Number.isFinite)&&load.start_s>=0&&load.duration_s>0&&
    load.start_s+load.duration_s<=duration_s&&load.overload_n>load.rated_n&&load.rated_n>=0,'Check force direction, timing and ratings.')
  const request={schema:'bluedraft.breakable-prop.v1',op:'breakable_prop',duration_s,fps:48,floor_y_m,gravity_mps2:[0,-9.81,0],bodies:assembled,bonds,load}
  bindings.sort((a,b)=>a.part_id<b.part_id?-1:a.part_id>b.part_id?1:a.collider_id<b.collider_id?-1:1)
  return {request,bindings,moments}
}
