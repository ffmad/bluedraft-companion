import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {Vector3,Quaternion} from 'three'
import {NodeIO,getBounds} from '@gltf-transform/core'
import {runTool} from '../build-input.mjs'
import {mixCharacter} from './character-sound.mjs'
import {ok} from './scene-shapes.mjs'
import {digest,json} from './compile.mjs'
const add=(a,b)=>a.map((x,i)=>x+b[i])
const mul=(a,t)=>a.map(x=>x*t)
const mix=(a,b,t)=>add(mul(a,1-t),mul(b,t))
const clamp=t=>Math.min(1,Math.max(0,t))
const smooth=x=>{const u=clamp(x);return u*u*(3-2*u)}
const splat=x=>[x,x,x]
// Both sources are Soundstage's own stereo PCM24. Global gain and
// room tails can change on a new reading. Preserve the approved samples
// verbatim and interpolate only the first 12 ms of the new material.
function lockMix(before,next,until){
  const header='data:audio/wav;base64,'
  const [a,b]=[before,next].map(x=>{
    ok(x?.startsWith(header),'A protected take needs its original mix.')
    return Buffer.from(x.slice(header.length),'base64')
  })
  ok(a.length===b.length&&a.length>=44&&a.subarray(0,44).equals(b.subarray(0,44))&&a.readUInt16LE(32)===6,'Incompatible recording for this edit.')
  const rate=b.readUInt32LE(24),cut=44+6*Math.round(rate*until),n=Math.ceil(rate*.012)
  ok(cut<=b.length,'Recording ends before the edit.')
  a.copy(b,44,44,cut)
  for(let i=0;i<n&&cut+6*i<b.length;i++)for(const offset of [0,3]){
    const p=cut+6*i+offset,f=smooth(i/n)
    b.writeIntLE(Math.round(a.readIntLE(p,3)*(1-f)+b.readIntLE(p,3)*f),p,3)
  }
  return header+b.toString('base64')
}
function unpack(bytes){
  const at=20+bytes.readUInt32LE(12)
  const doc=JSON.parse(bytes.toString('utf8',20,at))
  ok(bytes.readUInt32LE(0)===0x46546c67&&doc.buffers.length===1&&!doc.buffers[0].uri&&
    doc.buffers[0].byteLength<=bytes.length-at-8&&bytes.readUInt32LE(at+4)===0x004e4942,'Embed all the model textures and meshes.')
  return {doc,bin:bytes.subarray(at+8)}
}
// Index translation only. Keep the exact bind buffer, original attributes,
// material images and animation streams in place.
function append(main,chunk,parent){
  const {doc:d}=main,{doc:c}=chunk
  const delta=Object.fromEntries(['nodes','meshes','accessors','bufferViews','materials','images','textures','samplers'].map(k=>[k,d[k]?.length??0]))
  for(const v of c.bufferViews)v.byteOffset=(v.byteOffset||0)+main.bin.length
  for(const a of c.accessors){ok(a.bufferView!=null&&!a.sparse,'Use dense GLB data.');a.bufferView+=delta.bufferViews}
  for(const image of c.images??[]){ok(image.bufferView!=null&&!image.uri,'Embed the prop textures.');image.bufferView+=delta.bufferViews}
  for(const tex of c.textures??[]){if(tex.sampler!=null)tex.sampler+=delta.samplers;tex.source+=delta.images}
  for(const m of c.materials??[])for(const t of [m.pbrMetallicRoughness?.baseColorTexture,m.pbrMetallicRoughness?.metallicRoughnessTexture,m.normalTexture,m.emissiveTexture,m.occlusionTexture])if(t)t.index+=delta.textures
  for(const mesh of c.meshes)for(const p of mesh.primitives){
    ok(!p.targets,'Use a rigid prop.')
    if(p.material!=null)p.material+=delta.materials
    if(p.indices!=null)p.indices+=delta.accessors
    for(const a in p.attributes)p.attributes[a]+=delta.accessors
  }
  for(const n of c.nodes){
    if(n.mesh!=null)n.mesh+=delta.meshes
    if(n.children)n.children=n.children.map(i=>i+delta.nodes)
  }
  const roots=c.scenes[c.scene??0].nodes.map(i=>i+delta.nodes)
  if(parent!=null)(d.nodes[parent].children??=[]).push(...roots)
  else d.scenes[d.scene??0].nodes.push(...roots)
  for(const [k,v] of Object.entries(delta))if(c[k]?.length)d[k]=[...(d[k]??[]),...c[k]]
  main.bin=Buffer.concat([main.bin,chunk.bin])
  return delta.nodes
}
function finish({doc,bin}){
  doc.buffers[0].byteLength=bin.length
  const bytes=Buffer.from(JSON.stringify(doc)),n=(bytes.length+3)&~3
  const header=Buffer.alloc(28+n,32)
  for(const [i,x] of [0x46546c67,2,header.length+bin.length,n,0x4e4f534a].entries())header.writeUInt32LE(x,i*4)
  bytes.copy(header,20);header.writeUInt32LE(bin.length,20+n);header.writeUInt32LE(0x004e4942,24+n)
  return Buffer.concat([header,bin])
}
function vectors({doc,bin},accessor,size){
  const a=doc.accessors[accessor],v=doc.bufferViews[a.bufferView]
  return Array.from({length:a.count},(_,i)=>Array.from({length:size},(_,j)=>bin.readFloatLE((v.byteOffset||0)+(a.byteOffset||0)+(i*size+j)*4)))
}
// Replay the exact exported transforms. In particular the focus of a
// tap is the sphere at impact, which need not be at the planning mark.
export function addressLens(head,focus,span,strength){
  const ray=add(focus,mul(head,-1)),distance=Math.hypot(...ray)
  if(distance<1e-6||distance>=span*1.62)return focus
  return add(focus,mul(ray,(span*1.62/distance-1)*strength))
}
function gazeTransform(main,anim){
  const {doc}=main
  const parents=new Map()
  doc.nodes.forEach((node,i)=>node.children?.forEach(child=>parents.set(child,i)))
  const outputs=new Map(anim.channels.map(c=>[c.target.node+'/'+c.target.path,anim.samplers[c.sampler].output]))
  const read=(i,key,k,n)=>{
    const a=doc.accessors[outputs.get(i+'/'+key)]
    if(!a)return doc.nodes[i][key]
    const at=doc.bufferViews[a.bufferView].byteOffset+(a.byteOffset||0)+4*k*n
    return Array.from({length:n},(_,j)=>main.bin.readFloatLE(at+j*4))
  }
  return (e,k)=>{
    const eye=new Vector3(),forward=new Vector3(...e.front)
    let i=doc.skins[0].joints[e.gaze_joint],depth=0
    while(i!=null){
      ok(++depth<=doc.nodes.length,'Invalid skeleton hierarchy.')
      const q=new Quaternion(...(read(i,'rotation',k,4)??[0,0,0,1])).normalize()
      eye.applyQuaternion(q).add(new Vector3(...(read(i,'translation',k,3)??[0,0,0])))
      forward.applyQuaternion(q)
      i=parents.get(i)
    }
    return {eye,forward}
  }
}
function checkEyeline(transform,events,camera,mark,platform){
  const angles=[]
  for(const e of events){
    if(!Number.isInteger(e.gaze_joint)||!e.front)continue
    const k=e.vertex==null?e.gaze_frame:e.frame
    const point=e.focus==='camera'?camera[k].slice(4):e.focus==='platform'?platform[k]:mark[k]
    if(!point)continue
    const {eye,forward}=transform(e,k)
    const toward=new Vector3(...point).sub(eye)
    angles.push(forward.angleTo(toward)*180/Math.PI)
  }
  return angles.length?Math.max(...angles):undefined
}
function track(main,animation,node,path,points){
  const {doc}=main,input=animation.samplers[0].input
  const bytes=Buffer.from(new Float32Array(points.flat()).buffer)
  const bufferView=doc.bufferViews.push({buffer:0,byteOffset:main.bin.length,byteLength:bytes.length})-1
  main.bin=Buffer.concat([main.bin,bytes])
  const output=doc.accessors.push({bufferView,componentType:5126,count:points.length,type:'VEC3'})-1
  const sampler=animation.samplers.push({input,output,interpolation:'LINEAR'})-1
  animation.channels.push({sampler,target:{node,path}})
}
const ceramic=(name,rgb,roughnessFactor=.3,metallicFactor=.02)=>({name,pbrMetallicRoughness:{baseColorFactor:[...rgb,1],roughnessFactor,metallicFactor}})
const loft=(material,slices,exponent=1)=>({material,axis:'y',segments:64,steps:2,exponent,
  rings:slices.map(([y,w,l=w])=>[0,y,0,w,l])})
const round=(m=0)=>loft(m,Array.from({length:15},(_,i)=>[-Math.cos(i*Math.PI/14),Math.sin(i*Math.PI/14)]))
const disk=(m,w,h,e=.55)=>loft(m,[[-h,.001],[-h,w*.92],[-h*.94,w*.98],[-h*.73,w],[-.27*h,w],[-.05*h,.97*w],[0,.92*w],[0,.001]],e)
function shapes(stage,prop){
  const {settings,span:h,width:w}=stage
  const nodes=[{id:'Mark',...(prop?{}:{mesh:round()})}]
  if(settings.deck){
    const t=Math.min(.065*h,settings.height*.7)
    nodes.push({id:'Support',mesh:disk(1,w,t)},{id:'Underlight',parent:'Support',p:[0,-t*.81,0],mesh:disk(2,w*.925,t*.42)},
      {id:'Inlay',parent:'Support',p:[0,-t*.36,0],mesh:disk(3,w*1.007,.084*t)})
  }
  for(let i=0;i<9;i++)nodes.push({id:'Pigment '+i,...(i===0?{mesh:round(2)}:{instance:'Pigment 0'})})
  return {nodes,materials:[ceramic('Lapis',[.008,.056,.91],.19,.18),ceramic('Indigo enamel',[.022,.048,.26],.26,.08),ceramic('Ultramarine',[.005,.028,.6],.24,.3),ceramic('Sea glass',[.02,.84,.76])]}
}
async function propAsset(data){
  ok(typeof data==='string'&&data.length<=6*1024*1024,'Select an embedded static prop below 4 MB.')
  const bytes=Buffer.from(data,'base64')
  const p=unpack(bytes),d=p.doc
  ok(!d.extensionsUsed?.length&&!d.skins?.length&&!d.cameras?.length&&!d.animations?.length&&d.nodes.length<=400&&
     (d.images??[]).every(i=>i.bufferView!=null&&!i.uri&&['image/png','image/jpeg'].includes(i.mimeType)),
     'Choose a static prop with embedded images and no extensions.')
  const doc=await new NodeIO().readBinary(bytes)
  const {min,max}=getBounds(doc.getRoot().getDefaultScene()??doc.getRoot().listScenes()[0])
  const span=Math.max(...max.map((x,i)=>x-min[i]))
  ok(Number.isFinite(span)&&span>1e-6,'Empty prop.')
  for(const [i,n] of d.nodes.entries()){n.name='Object '+i;delete n.extras}
  return {p,center:mul(add(min,max),-.5),scale:2/span,hash:digest(bytes)}
}
export async function dressStage({dir,stage,checks,bytes,signal,seconds,prop,previousScene,previousIndex,until}){
  const main=unpack(bytes),{doc}=main
  const {span:h,settings,side,root,floor,base,velocity}=stage
  const r=h*.051
  const asset=prop?await propAsset(prop):null
  const props=shapes(stage,asset)
  if(asset)props.nodes.push({id:'Mount',parent:'Mark',p:mul(asset.center,asset.scale),s:splat(asset.scale)})
  const sheet={op:'stage',duration:seconds,fps:48,...props}
  const report=JSON.parse(await runTool(process.env.BLUEDRAFT_BIN||'bluedraft',['motion','--out','set.glb'],dir,signal,JSON.stringify(sheet)))
  const extra=await readFile(join(dir,'set.glb'))
  ok(report.model_digest===digest(extra),'Stage geometry changed during rehearsal.')
  const offset=append(main,unpack(extra))
  const id=name=>offset+props.nodes.findIndex(n=>n.id===name)
  if(asset)append(main,asset.p,id('Mount'))
  const at=t=>add(base,mul(velocity,t))
  const floorAt=[root[0],floor,root[2]]
  const stories={},review=[]
  const title=settings.signature?{text:settings.signature,style:'ink',start:Math.max(0,seconds-Math.min(1.68,seconds*.21)),x:.708,y:.498,size:.086,colour:'#1339ba'}:undefined
  const prior=previousScene&&until?unpack(previousScene):null
  const prevClip=prior?.doc.animations[previousIndex]
  for(const [i,anim] of doc.animations.entries()){
    const check=checks[i],events=check.events
    const clock=vectors(main,anim.samplers[0].input,1).flat()
    const positions=vectors(main,anim.samplers[0].output,3)
    // Do not move the prop to meet a missed reach. Leave the miss
    // visible in rehearsal and keep a tap out of the mix in that case.
    const tap=events.find(e=>e.point&&e.error_m<=.012)
    const t0=(tap?.frame??clock.length*.48)/48
    const mark=tap?add(tap.point,mul(tap.normal,r)):stage.marker
    const land=check.diagnostics.landing_frame/48
    const destination=t=>settings.deck?add(at(t),[stage.width*.65*side,1.01*r,.32*stage.width]):add(floorAt,[-side*h*.54,r,h*.37])
    const entry=add(floorAt,[-side*h*.86,r,.36*h])
    const end=Math.min(t0*.49,seconds*.162,(events.find(e=>e.kind==='look')?.frame??120)/48)
    function position(t){
      if(t<end){
        const q=clamp(t/end)
        const roll=mix(entry,add(floorAt,[-side*h*.13,r,.40*h]),smooth(q*1.5))
        const point=mix(roll,mark,smooth((q-.39)/.61))
        point[1]+=Math.sin(Math.PI*clamp((q-.39)/.61))*.087*h
        return point
      }
      if(!tap)return mark
      if(t<=t0){
        const hover=Math.sin(Math.PI*clamp((t-end)/(t0-end)))
        return add(mark,mul([.047*side,.024,.016],hover*h))
      }
      const u=clamp((t-t0)/Math.min(.83,(seconds-t0)*.55))
      const p=mix(mark,destination(t),smooth(u))
      // Clear the silhouette on the outgoing arc. Keep the ink on
      // the prop side of the frame instead of passing through the head.
      const lift=Math.sin(u*Math.PI)
      p[0]+=lift*.235*side*h
      p[1]+=lift*.26*h
      p[2]+=lift*.12*h
      return p
    }
    const move=(name,path,values)=>{
      if(prevClip){
        const c=prevClip.channels.find(c=>c.target.node===id(name)&&c.target.path===path)
        ok(c,'The protected stage changed.')
        const before=vectors(prior,prevClip.samplers[c.sampler].output,3)
        for(let k=0;k<clock.length&&clock[k]<=Math.fround(until);k++)values[k]=before[k]
      }
      track(main,anim,id(name),path,values)
    }
    const marks=clock.map(position),platform=settings.deck?clock.map(at):[]
    move('Mark','translation',marks)
    move('Mark','scale',clock.map(t=>{
      const q=asset||!tap?0:Math.exp(-(((t-t0-.064)/.023)**2))
      return mul([1+.19*q,1-.28*q,1+.16*q],r)
    }))
    if(settings.deck)move('Support','translation',platform)
    for(let j=0;j<9;j++){
      const delay=.023*(j+1)
      move('Pigment '+j,'translation',clock.map(t=>position(Math.max(0,t-delay))))
      move('Pigment '+j,'scale',clock.map(t=>splat(Math.max(1e-6,r*(.55-j*.05)*clamp(Math.hypot(...add(position(t),mul(position(t-delay),-1)))/r)))))
    }
    // At a closing address, lead with the face. Move the aim point to
    // leave space for the lettering without changing the actor's eye line.
    const lens=events.findLast(e=>e.kind==='look'&&e.focus==='camera'&&e.target)
    const signature=settings.signature
    const signAt=title?.start
    const transform=gazeTransform(main,anim)
    // For a low reach the platform can sit directly between the lens and
    // the mark. Arc to the reaching side and look over its rim. Keep the
    // actor, mark, contact and platform trajectories completely untouched.
    const low=settings.deck&&tap?smooth((base[1]+r-mark[1])/(2*r)):0
    const wide=smooth((stage.width/h-.34)/.35)
    const lean=low*(.56+.44*wide)
    const address=lens&&lean&&lens.front&&Number.isInteger(lens.gaze_joint)
      ?transform(lens,lens.gaze_frame).eye.toArray():null
    const camera=clock.map((t,k)=>{
      const p=positions[k],markAt=position(t)
      const flight=Number.isFinite(land)?smooth((t-land+1.6)/.6)*(1-smooth((t-land-.23)/.74)):0
      const close=tap?smooth((t-t0+1.12)/.85)*(1-smooth((t-t0-.09)/.64)):0
      const look=lens?smooth((t-lens.start/48+.25)/Math.max(.3,(lens.frame-lens.start)/48)):0
      const y=p[1]-root[1]+floor
      const reach=lean*(1-smooth((t-t0-.18)/1.32))
      const center=[p[0],y+(.515+.171*look+.169*close)*h,p[2]]
      const forward=mix(center,markAt,(.14+.2*close)*(1-look)*(1-.5*flight))
      // Stay on the visible hemisphere of the reach. The landing is a
      // pullback, the final glance addresses the lens chosen by the actor.
      const yaw=side*(.235+.16*smooth((t-t0+.40)/2.75)-.48*close+.055*flight+reach*(.34+.79*close))
      const answer=check.expression&&tap?smooth((t-t0+.1)/.17)*(1-smooth((t-t0-.22)/.51)):0
      const range=h*(2.34-.42*close+.23*flight-.13*smooth(t/seconds)-.066*answer
                    +lean*(.35+.24*wide+.25*close))
      const elevation=.063-.16*close+.152*flight+lean*.095+reach*(.21+.07*close)
      const camera=add(forward,mul([Math.sin(yaw),elevation,Math.cos(yaw)],range))
      // Retain the actor's exact eyeline. Pull back on that ray to keep
      // broad faces in frame even when the head is far ahead of the root.
      const eye=lens?mix(camera,address?addressLens(address,lens.target,h,lean):lens.target,look):camera
      if(address&&look){
        const aim=mix(forward,address,look*lean*.85)
        forward.splice(0,3,...aim)
      }
      if(signature){
        const open=smooth((t-signAt+.76)/.82)
        const dx=eye[0]-forward[0],dz=eye[2]-forward[2]
        forward[0]+=.248*open*dz
        forward[2]-=.248*open*dx
        forward[1]+=.025*open*h
      }
      return [t,...forward,...eye]
    })
    const smoothed=camera.map((row,k)=>row.map((x,j)=>{
      if(j===0)return x
      let s=0
      for(let n=-7;n<=7;n++)s+=camera[Math.max(0,Math.min(k+n,camera.length-1))][j]*(8-Math.abs(n))
      return s/64
    }))
    if(prevClip){
      const before=prior.doc.extras.bluedraftFilm.readings[prevClip.name].camera
      for(let k=0;k<before.length&&clock[k]<=Math.fround(until);k++)smoothed[k]=before[k]
    }
    const angle=checkEyeline(transform,events,smoothed,marks,platform)
    if(angle!==undefined)check.diagnostics.max_displayed_gaze_error_deg=angle
    const audible=events.filter(e=>!['tap','reach'].includes(e.kind)||e===tap)
    const mixdown=mixCharacter(seconds,audible,settings.deck,side)
    if(prevClip){
      const prev=prior.doc.extras.bluedraftFilm.readings[prevClip.name]
      mixdown.audio=lockMix(prev.soundtrack,mixdown.audio,until)
      mixdown.cues=[...prev.cues.filter(c=>c.t<=until),...mixdown.cues.filter(c=>c.t>until)]
    }
    stories[anim.name]={camera:smoothed,soundtrack:mixdown.audio,cues:mixdown.cues}
    review.push({take:anim.name,events,contact:check.ground_fit,metrics:check.diagnostics,sound:mixdown.report})
    await json(dir,'score-'+i,mixdown.spec)
  }
  const story=Object.values(stories)[0],first=story.camera[0]
  const entry={eye:first.slice(4),target:first.slice(1,4),fov:36}
  doc.extras??={}
  doc.extras.bluedraftFilm={title,studio:true,cast:Math.max(h*1.9,1),background:'#eef4fc',paper:{scale:h,origin:floorAt},ground:floor,environment:.44,key:1.57,rim:2.5,fill:.77,entry,readings:stories}
  await json(dir,'stage-review',{schema:'bluedraft.stage-review.v1',readings:review,sourceProp:asset?.hash})
  return {bytes:finish(main),entry}
}
