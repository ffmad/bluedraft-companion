import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {Box3,Matrix4,Vector3,Quaternion} from 'three'
import {requireValue as check,sha256} from '../physics-geometry.mjs'

const io=()=>new NodeIO().registerExtensions(ALL_EXTENSIONS)
const V=p=>new Vector3().fromArray(p)
const Q=q=>new Quaternion().fromArray(q).normalize()
const valid=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite)
const targetName=id=>'BD_part_'+id
const EPS=1e-6
export function validateReport(request,report){
  const {frames,events,checks,status,body_ids}=report
  check(report.schema==='bluedraft.breakable-prop-result.v1'&&['failed','unknown','verified'].includes(status)&&
    JSON.stringify(body_ids)===JSON.stringify(request.bodies.map(b=>b.id)),'Unexpected solver or part order')
  const poses=frames?.length
  check(poses>1&&poses<=4096&&events?.length<=4096,'No bounded playback was returned')
  const keys=new Set()
  for(const [i,f] of frames.entries()){
    const t=Math.fround(f.time_s)
    check(Number.isFinite(f.time_s)&&(i?t>Math.fround(frames[i-1].time_s):t===0)&&f.poses?.length===body_ids.length,'Invalid key time or body count')
    keys.add(t)
    for(const [j,p] of f.poses.entries()){
      check(valid(p.pos_m,3)&&valid(p.quat_xyzw,4)&&Math.abs(Math.hypot(...p.quat_xyzw)-1)<EPS,'Invalid pose')
      const b=request.bodies[j]
      if(!i||b.held)check(V(p.pos_m).distanceTo(V(b.pos_m))<=EPS&&Q(p.quat_xyzw).angleTo(Q(b.quat_xyzw))<=EPS,'Initial or held pose changed')
    }
  }
  check(Math.abs(frames.at(-1).time_s-request.duration_s)<=EPS,'Truncated playback')
  for(const [i,e] of events.entries()){
    check(keys.has(Math.fround(e.time_s))&&(!i||e.time_s>=events[i-1].time_s)&&body_ids.includes(e.body_id),'Missing or unordered event key')
    check(e.kind==='release'?request.bonds.some(b=>b.id===e.bond_id&&b.b===e.body_id):
      e.kind==='impact'&&(e.other_id==='floor'||body_ids.includes(e.other_id)),'Unknown structural event')
  }
  if(status==='verified'){
    const first=events.find(e=>e.kind==='release')
    check(first&&events.some(e=>e.kind==='impact'&&e.time_s>first.time_s)&&
      ['rated_hold','support_removed','zero_gravity','converged','velocity_inherited','secondary_contact'].every(k=>checks?.[k]===true)&&
      Number.isFinite(checks.max_prebreak_drift_m)&&Math.abs(checks.max_prebreak_drift_m)<=1e-7&&
      Number.isFinite(checks.release_delta_s)&&Math.abs(checks.release_delta_s)<=1/240,'Incomplete structural controls')
    for(const f of frames)if(f.time_s<first.time_s)f.poses.forEach((p,i)=>{
      check(V(p.pos_m).distanceTo(V(request.bodies[i].pos_m))<=1e-7&&Q(p.quat_xyzw).angleTo(Q(request.bodies[i].quat_xyzw))<=EPS,'Pre-release drift')
    })
  }
}

export async function bakeTake(source,request,report,visual){
  validateReport(request,report)
  const reader=io(),raw=await reader.binaryToJSON(source)
  const supported=new Set(ALL_EXTENSIONS.map(e=>e.EXTENSION_NAME))
  check((raw.json.extensionsUsed??[]).every(s=>supported.has(s)&&s.startsWith('KHR_materials_')),'Unpreservable source extension')
  const doc=await reader.readJSON(raw),root=doc.getRoot()
  check(root.listScenes().length===1&&!root.listCameras().length&&!root.listSkins().length,'Use one unrigged scene without cameras.')
  const scene=root.listScenes()[0],buffer=root.listBuffers()[0]
  const groups=[],nodes=[],meshNodes=new Map(),old=[]
  scene.traverse(n=>{
    if(n.getMesh()){
      const id=n.getName()||n.getMesh().getName()
      meshNodes.set(id,{node:n,matrix:new Matrix4().fromArray(n.getWorldMatrix())})
    }else old.push(n)
  })
  const {frames}=report,width=request.bodies.length*2,height=frames.length
  const data=Buffer.alloc(height*width*16)
  const acc=(type,a)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(a))
  const input=acc('SCALAR',frames.map(f=>f.time_s))
  const clip=doc.createAnimation('Structural release').setExtras({events:report.events})
  for(const [i,b] of request.bodies.entries()){
    const name=targetName(b.id)
    check(!meshNodes.has(name),'Rename the collider using a reserved part name')
    const anchor=doc.createNode(name).setTranslation(b.pos_m).setExtras({part_id:b.id})
    scene.addChild(anchor);nodes.push(name)
    for(const id of visual?.get(b.id)??b.boxes.map(c=>c.id)){
      const {node,matrix}=meshNodes.get(id)
      const m=new Matrix4().makeTranslation(...b.pos_m.map(x=>-x)).multiply(matrix)
      check(m.determinant()>0,'Mirrored or singular part transform')
      node.setMatrix(m.toArray())
      check(node.getMatrix().every((x,j)=>Math.abs(x-m.elements[j])<1e-8),'Part transform contains shear')
      node.setName(id);anchor.addChild(node)
      groups.push(visual?{part_id:b.id,surface_id:id}:{part_id:b.id,collider_id:id})
    }
    const translations=[],rotations=[]
    let last
    for(const [j,f] of frames.entries()){
      const {pos_m:p,quat_xyzw:q}=f.poses[i]
      const r=last&&Q(last).dot(Q(q))<0?q.map(x=>-x):q
      translations.push(...p);rotations.push(...r);last=r
      ;[...p,f.time_s,...r].forEach((v,k)=>data.writeFloatLE(v,((j*width+i*2)*4+k)*4))
    }
    for(const [path,out] of [['translation',acc('VEC3',translations)],['rotation',acc('VEC4',rotations)]]){
      const sampler=doc.createAnimationSampler().setInput(input).setOutput(out).setInterpolation('LINEAR')
      clip.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(anchor).setTargetPath(path).setSampler(sampler))
    }
  }
  for(const n of old)n.dispose()
  const glb=Buffer.from(await reader.writeBinary(doc))
  const layout={schema:'bluedraft.rigid-texture.v2',width,height,nodes,groups,format:'rgba32f-le',space:'absolute_world_y_up_m',
    sampling:'linear_seconds_clamp',times:'w_even_texels',glb_sha256:sha256(glb),texture_sha256:sha256(data)}
  return {glb,texture:data,layout}
}

// Decode both serializations from scratch and compare every transformed corner to
// the original source, including shortest-arc interpolation at off-key times.
export async function auditTake({source,request,report,glb,texture,layout,visual}){
  check(sha256(glb)===layout.glb_sha256&&sha256(texture)===layout.texture_sha256,'Changed take bytes')
  const {frames}=report,h=frames.length,n=request.bodies.length
  check(layout.width===2*n&&layout.height===h&&texture.length===n*h*32,'Changed table dimensions')
  const src=(await io().readBinary(source)).getRoot(),root=(await io().readBinary(glb)).getRoot()
  check(src.listTextures().length===root.listTextures().length&&src.listTextures().every((t,i)=>
    sha256(t.getImage())===sha256(root.listTextures()[i].getImage())),'Texture image changed during animation')
  const original=new Map()
  src.listScenes()[0].traverse(node=>{
    if(node.getMesh())original.set(node.getName()||node.getMesh().getName(),node)
  })
  const clip=root.listAnimations()[0],bounds=new Box3()
  check(clip?.listChannels().length===n*2&&root.listAnimations().length===1,'Missing animation channels')
  let max_m=0,max_rad=0,samples=0
  for(const [i,b] of request.bodies.entries()){
    check(layout.nodes[i]===targetName(b.id),'Changed column mapping')
    const node=root.listScenes()[0].listChildren().find(o=>o.getName()===targetName(b.id))
    const owned=new Set(visual?.get(b.id)??b.boxes.map(box=>box.id))
    check(node&&node.listChildren().length===owned.size,'Incorrect assembly hierarchy')
    const channels=clip.listChannels().filter(c=>c.getTargetNode()===node)
    const [t,r]=['translation','rotation'].map(k=>channels.find(c=>c.getTargetPath()===k)?.getSampler())
    check([t,r].every(s=>s?.getOutput().getCount()===h&&s.getInterpolation()==='LINEAR'),'Invalid animation sampler')
    const locals=[]
    for(const child of node.listChildren()){
      const id=child.getName(),initial=original.get(id)
      check(initial&&owned.delete(id),'Wrong collider parent')
      const input=initial.getMesh().listPrimitives()[0],output=child.getMesh().listPrimitives()[0]
      check(input.listSemantics().length===output.listSemantics().length&&
        src.listMaterials().indexOf(input.getMaterial())===root.listMaterials().indexOf(output.getMaterial()),'Surface material changed')
      if(input.getIndices()||output.getIndices()){
        check(input.getIndices()&&output.getIndices()&&Buffer.from(input.getIndices().getArray().buffer,input.getIndices().getArray().byteOffset,input.getIndices().getArray().byteLength)
          .equals(Buffer.from(output.getIndices().getArray().buffer,output.getIndices().getArray().byteOffset,output.getIndices().getArray().byteLength)),'Surface indices changed')
      }
      for(const attr of input.listSemantics()){
        const bytes=accessor=>Buffer.from(accessor.getArray().buffer,accessor.getArray().byteOffset,accessor.getArray().byteLength)
        check(bytes(input.getAttribute(attr)).equals(bytes(output.getAttribute(attr))),'Changed surface attribute '+attr)
      }
      const a=new Matrix4().fromArray(initial.getWorldMatrix()),z=new Matrix4().fromArray(child.getMatrix())
      const p=input.getAttribute('POSITION'),seen=new Set()
      for(let k=0;k<p.getCount();k++){
        const xyz=p.getElement(k,[])
        if(seen.has(xyz.join()))continue
        seen.add(xyz.join())
        locals.push([V(xyz).applyMatrix4(a).sub(V(b.pos_m)),V(xyz).applyMatrix4(z)])
      }
    }
    let prev
    for(let j=0;j<h;j++){
      const a=Array.from({length:8},(_,k)=>texture.readFloatLE((j*n+i)*32+k*4))
      check(a[3]===Math.fround(frames[j].time_s)&&a[3]===t.getInput().getScalar(j)&&a[3]===r.getInput().getScalar(j),'Changed pose time')
      const p=frames[j].poses[i]
      const curr=[[V(p.pos_m),Q(p.quat_xyzw)],[V(t.getOutput().getElement(j,[])),Q(r.getOutput().getElement(j,[]))],[V(a),Q(a.slice(4))]]
      for(const u of j?[.5,1]:[1]){
        const [[base,rot],...decoded]=curr.map(([x,q],k)=>u===1?[x,q]:[x.clone().lerp(prev[k][0],.5),q.clone().slerp(prev[k][1],.5)])
        for(const [x,q] of decoded){
          max_rad=Math.max(max_rad,rot.angleTo(q))
          for(const [start,local] of locals){
            const world=local.clone().applyQuaternion(q).add(x)
            bounds.expandByPoint(world)
            max_m=Math.max(max_m,start.clone().applyQuaternion(rot).add(base).distanceTo(world))
          }
          samples++
        }
      }
      prev=curr
    }
  }
  check(max_m<=.001&&max_rad<=Math.PI/360,'World playback disagrees with the solver')
  const span=Math.max(.1,bounds.getSize(new Vector3()).length()),target=bounds.getCenter(new Vector3())
  return {samples,max_m,max_deg:max_rad*180/Math.PI,entry:{eye:target.clone().addScaledVector(new Vector3(.37,.31,1.93),span).toArray(),target:target.toArray(),fov:36}}
}
