import {join} from 'node:path'
import {mkdir,writeFile,readFile,copyFile} from 'node:fs/promises'
import {Document,NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {mergeDocuments,unpartition} from '@gltf-transform/functions'
import {buildComponentRelationshipPlan,verifyComponentPlanBinding,createConsumerReceipt} from '@bluedraft/brain/component-plan.mjs'
import {inspectGlbMetadata} from '../sequence-reel.mjs'
import {validateFinalModel} from '../finish-validation.mjs'
import {validateStageShotPlan,evaluateStageShotCinematographyFrames} from '../stage-shot.mjs'
import {digest,json} from './compile.mjs'
import {seed} from './geometry.mjs'
import {windPlan,solveSceneWind,windGeometry,checkWindSupports} from './scene-wind.mjs'
import {windPivots} from '../wind-track.mjs'
import {shutterOffsets} from '../cine-plan.mjs'
import {object,word,vector,ok,only,list,bounded,solid,paletteFor} from './scene-shapes.mjs'
import {surfaceTracks} from './surface-track.mjs'
import {preparePerformance,mergeAction,publishableModel} from './performance.mjs'
import {stageTrack,measureMotion,cameraAt,expandBands} from './scene-motion.mjs'

const io=()=>new NodeIO().registerExtensions(ALL_EXTENSIONS)
const hash=a=>digest(JSON.stringify(a))
export const text=(v,max=900)=>{ok(typeof v==='string'&&v.trim()&&v.length<=max,'Missing or oversized text');return v.trim()}
export function readScene(input){
  only(input,'title intention materials actors shots environment sounds checks memory wind','scene')
  const scene=structuredClone(input)
  text(scene.title,100);text(scene.intention,1200)
  paletteFor(scene.materials)
  list(scene.actors,1,128,'actors')
  list(scene.shots,1,8,'shots')
  for(const a of scene.actors){
    word(a.id)
    ok(!!a.parts!==!!a.use,'Supply parts OR use on '+a.id)
    if(a.use)word(a.use)
    if(a.purpose)text(a.purpose,250)
  }
  return scene
}
function recall(s,{brain,identity,allowRecall}){
  const applied=[]
  const prior=(domain,features)=>{
    if(!allowRecall||!brain?.physical)return null
    const matches=brain.physical.recall({identity,domain,features,requireDiagnosis:true}).matched
    return matches.find(m=>m.scope==='personal'&&m.status==='active'&&m.confidence>=.65)
  }
  for(const [id,material] of Object.entries(object(s.memory??{}))){
    const m=s.materials[word(id)]
    ok(m&&['ceramic','polymer','metal','fabric'].includes(material),'Invalid memory class for '+id)
    const learned=prior('surface',{material})
    if(learned&&Number.isFinite(learned.params?.roughness)){
      m[1]=bounded(learned.params.roughness,.001,1)
      applied.push({id,lesson:digest(learned.id),domain:'surface',roughness:m[1]})
    }
  }
  for(const a of s.actors)for(const fx of list(a.motion??[],0,12,'motion')){
    if(fx.kind!=='pendulum'||fx.decay!=null||!(fx.length>=50&&fx.length<=2000))continue
    const learned=prior('swing',{mount:'pivot',lengthMm:fx.length})
    if(learned&&Number.isFinite(learned.params?.damping)){
      fx.decay=bounded(learned.params.damping,0,30)
      applied.push({id:a.id,lesson:digest(learned.id),domain:'swing',damping:fx.decay})
    }
  }
  return applied
}
function bindScene(scene,samples,geometry,revision,wind){
  const sourceDigest=hash({scene,geometry,...(wind?{windPlan:wind.evidence.plan.plan_digest,
    tracks:wind.evidence.subjects.map(s=>s.track),kernel:wind.evidence.kernel}:{})})
  const coreParts=scene.actors.map((a,i)=>{
    const {p,scale,stretch}=samples[0].get(a.id)
    const asset=geometry[a.id]
    const item=wind?.tracks.get(a.id)
    const support=item?'entity_'+scene.actors.findIndex(x=>x.id===item.support):null
    return {id:a.id,part_id:'entity_'+i,label:a.id,role:'structure',inferred:true,
      pos_mm:[p.x,p.z,-p.y],size_mm:asset.size.map((v,i)=>v*1000*(stretch?.[[0,2,1][i]]??scale)),
      construction:{method:item?.subject.kind??(a.use?'instance':'procedural')},on:support??a.parent,
      ...(item?{physics:{rigid:false,support_surface_id:support,collision_policy:'unverified'}}:{}),
      purpose:a.purpose||a.id}
  })
  const plan=buildComponentRelationshipPlan({modality:'design',producer:'studio_scene',revision,sourceDigest,sourceHashKind:'sha256',
    ...(wind?{interactions:wind.interactions.map(e=>({...e,
      actor_id:coreParts.find(p=>p.id===e.actor_id).part_id,target_id:coreParts.find(p=>p.id===e.target_id).part_id}))}:{}),
    coreParts,spanMm:Math.max(...coreParts.flatMap(c=>c.size_mm)),sceneInstances:scene.actors.map(a=>({id:a.id,asset_id:geometry[a.id].model}))})
  ok(verifyComponentPlanBinding(plan,{expectedSourceDigest:sourceDigest}).valid,'Stale component plan')
  const bindings=coreParts.map(p=>{
    const entity=plan.entities.find(x=>x.id===p.part_id)
    ok(entity,'Missing component '+p.id)
    const {file,performance}=geometry[p.id]
    return {entity:entity.id,id:p.id,model:file,...(performance?{clip:performance.clip}:{})}
  })
  return {plan,bindings,sourceDigest}
}
function lighting(base,override){
  const settings={preset:'studio_soft',ev:0,background:0,rotation:0,blur:.25,exposure:0,bloom:.045,...base,...override}
  only(settings,'preset ev background rotation blur exposure bloom sun darkField','environment')
  const {preset,ev,background,rotation,blur,exposure,bloom,sun}=settings
  ok(settings.darkField===undefined||typeof settings.darkField==='boolean','Use a boolean for darkField')
  ok(typeof preset==='string','Use a lighting preset')
  if(sun!=null){
    only(sun,'az el power temp angle','sun')
    for(const v of Object.values(sun))bounded(v,-3600,25000)
  }
  return {dark_field:settings.darkField??false,env:{preset,ev:bounded(ev,-12,12),bg_ev:bounded(background,-36,12),rot:bounded(rotation,-3600,3600),bg_blur:bounded(blur,0,1)},
    ev:bounded(exposure,-10,10),bloom:bounded(bloom,0,1),...(sun?{sun}:{})}
}
export function compileShots(scene,bindings,samples,seconds,wind){
  const total=seconds*24
  let start=0,authoredStart=0
  const shots=scene.shots.map((s,i)=>{
    only(s,'until subject mask anchor framing style eye target fov roll fstop focus environment','shot')
    const last=i===scene.shots.length-1
    const authoredEnd=bounded(s.until??(last?seconds:NaN),0,seconds,'shot end')
    const end=Math.round(authoredEnd*24)
    ok(end-start>=6&&(!last||end===total),'Shot lengths must be at least .25s and cover the duration')
    const rows=samples.slice(start*2,end*2+1)
    const actors=bindings.map(b=>{
      const actor=stageTrack(b.id,b.model,rows)
      if(b.clip)Object.assign(actor,{clip:b.clip,clip_offset_s:start/24,clip_hold:'clamp'})
      const track=wind?.tracks.get(b.id)?.track
      if(track)actor.windTrack={...track,rows:track.rows.slice(start*2,end*2+1)}
      return actor
    })
    const subjectId=word(s.subject)
    const maskActors=Array.from(new Set([subjectId,...list(s.mask??[],0,128,'mask').map(word)]))
    const intent={subjectId,maskActors,style:s.style??'wide',allowCrossings:true,framing:vector(s.framing??[.5,.5],2,0,1)}
    if(s.anchor){
      const [x,y,z]=vector(s.anchor)
      intent.anchor=[x*.001,z*.001,-y*.001]
    }
    const frames=end-start
    const plan={frames,fps:24,size:seconds<=3?[768,432]:[1280,720],seed:42,engine:'pt',spp:seconds<=3?8:32,
      denoise:'oidn',tone:'agx_punchy',...lighting(scene.environment,s.environment),
      cinema:{intent,...(actors.some(a=>a.clip)?{shutter:0,samples:1}:{shutter:150,samples:3}),lockFocus:false,viewport:{taa:4,fill:0,ev:0}},
      camera:cameraAt(s,frames/24,authoredEnd-authoredStart),actors}
    validateStageShotPlan(plan)
    const entry={id:'shot'+(i+1),file:i?'shot'+(i+1)+'.json':'plan.json',start,plan}
    start=end;authoredStart=authoredEnd
    return entry
  })
  return shots
}
export async function compileScene(dir,raw,ctx){
  const {assets,signal,seconds,revision}=ctx
  const scene=readScene(raw)
  // Never let a material or damping suggestion hide a pre-existing failed
  // relationship. Re-evaluate all authored checks after any allowed recall.
  let canRecall=ctx.allowRecall
  if(canRecall&&scene.checks?.length){
    if(scene.wind)canRecall=false
    else{
      const original=expandBands(scene,seconds)
      const rows=Array.from({length:seconds*48+1},(_,i)=>original.at(i/48))
      canRecall=measureMotion(original.actors,rows,scene.checks,original.at).failed.length===0
    }
  }
  const applied=recall(scene,{...ctx,allowRecall:canRecall})
  const intended=windPlan(scene,seconds)
  const wind=intended?await solveSceneWind(intended,signal):null
  const prepared=wind?{...scene,actors:[...scene.actors,...wind.actors]}:scene
  const {actors,shots:expandedShots,at:pose}=expandBands(prepared,seconds)
  const expanded={...scene,actors,shots:expandedShots}
  const samples=Array.from({length:seconds*48+1},(_,i)=>pose(i/48))
  const geometry=Object.create(null),budget={parts:0,triangles:0}
  await mkdir(dir,{recursive:true})
  let bytes=0
  for(const a of actors){
    signal.throwIfAborted()
    const file='actor_'+a.id+'.glb'
    const target=join(dir,file)
    const item=wind?.tracks.get(a.id)
    if(item)await windGeometry(item,scene.materials,target,budget)
    else if(a.use){
      const ref=assets.get(a.use)
      if(ref)await copyFile(ref.file,target)
      else if(geometry[a.use])await copyFile(join(dir,geometry[a.use].file),target)
      else throw Error('Unknown source '+a.use+'. Use an existing native asset, pin or earlier actor.')
    }else await solid(dir,'actor_'+a.id,a.parts,scene.materials,budget)
    let buf=await readFile(target)
    if(a.use&&assets.has(a.use))ok(assets.get(a.use).sha===digest(buf),'Pinned asset changed')
    const performance=await preparePerformance(dir,a,buf,samples,seconds,signal,ctx.playbackClocks?.get(a.id),ctx.fitSupport)
    if(performance?.derived)buf=await readFile(target)
    bytes+=buf.length
    ok(bytes<180*1024*1024,'Scene exceeds the geometry memory budget')
    const model=digest(buf)
    const meta=await inspectGlbMetadata(target)
    ok(meta.size.every(Number.isFinite)&&meta.size.some(x=>x>0),'Empty '+a.id)
    geometry[a.id]={file,model,size:meta.size,center:meta.center,...(performance?{performance}:{})}
  }
  const evaluated=await surfaceTracks(dir,actors,geometry,samples,pose,seconds,signal)
  const motion=measureMotion(actors,samples,scene.checks,evaluated)
  if(wind)for(const row of motion.measurements){
    const item=wind.tracks.get(row.id)
    if(!item)continue
    const {rows}=item.track
    row.maxVertexTravelMm=1000*Math.max(...rows.map(f=>Math.max(...f.map((p,i)=>
      Math.hypot(...p.map((v,k)=>v-rows[0][i][k]))))))
    row.maxStrain=item.diagnostics.max_strain
    row.windStep={status:item.convergence.status,warnings:item.convergence.warnings,
      tips:item.convergence.tips.map(t=>[t.index,t.relativeL2])}
  }
  ok(budget.triangles<=1100000&&budget.parts<=12000,'Scene detail budget exceeded')
  if(wind)await checkWindSupports(wind,dir,geometry,samples[0])
  const {plan,bindings,sourceDigest}=bindScene(expanded,samples,geometry,revision,wind)
  const receipt=createConsumerReceipt({consumer:'studio_scene',plan,expectedSourceDigest:sourceDigest,
    expectedRevision:plan.revision,appliedIds:bindings.map(b=>b.entity),actualChecks:motion.findings})
  ok(receipt.binding_valid&&!receipt.unmatched_ids.length,'Unbound components')
  const shots=compileShots(expanded,bindings,samples,seconds,wind)
  const timeline={schema:'bluedraft.editorial.v1',title:scene.title,fps:24,size:shots[0].plan.size,
    shots:shots.map(({id,file})=>({id,kind:'stage_shot',plan:file})),
    audio:{score:'score.wav',score_db:0,master_gain_db:0},qa:{verify_visual:true,verify_boundaries:true,verify_sync:true,max_lag_ms:8}}
  const assembly={sourceDigest,geometry,budget,applied,receipt,bindings,motion,...(wind?{wind:wind.evidence}:{})}
  await writeFile(join(dir,'score.wav'),soundtrack(seconds,scene.sounds??[]))
  await json(dir,'design',scene);await json(dir,'components',plan);await json(dir,'assembly',assembly)
  for(const s of shots)await writeFile(join(dir,s.file),JSON.stringify(s.plan))
  await json(dir,'timeline',timeline)
  return {scene,assembly,shots,timeline}
}

// Export the same evaluated transforms as Editorial, including nested pivots.
export async function assembleGlb(dir,result,signal){
  const {scene,assembly,shots}=result
  const reader=io(),doc=new Document(),root=doc.createScene(scene.title)
  doc.getRoot().setDefaultScene(root)
  const buffer=doc.createBuffer()
  const clockHz=assembly.bindings.some(b=>b.clip)?48:24
  const alternates=[]
  const frames=shots.flatMap(({plan})=>{
    const spec=validateStageShotPlan(plan)
    return evaluateStageShotCinematographyFrames({spec,resolvedActors:spec.actors},Array.from({length:spec.frames*clockHz/24},(_,i)=>i*24/clockHz))
  })
  const last=shots.at(-1).plan,spec=validateStageShotPlan(last)
  frames.push(...evaluateStageShotCinematographyFrames({spec,resolvedActors:spec.actors},[spec.frames]))
  let clip,input
  const acc=(type,v)=>doc.createAccessor().setType(type).setArray(new Float32Array(v)).setBuffer(buffer)
  const checked=new Map()
  // Preserve exact 48 Hz nodes AND the shutter samples actually exposed.
  // Accessors are shared across all pivots. Timelines start in global time.
  let pivotInput
  function animateWind(id,actor,mapping){
    const times=[],keys=new Map()
    let elapsed=0
    for(const {plan} of shots){
      const track=plan.actors.find(a=>a.id===id).windTrack
      const ticks=new Set(Array.from({length:2*plan.frames},(_,i)=>i/2))
      for(let i=0;i<plan.frames;i++)for(const d of shutterOffsets(plan.cinema))
        ticks.add(Math.max(0,Math.min(plan.frames-1,i+d)))
      if(plan===shots.at(-1).plan)ticks.add(plan.frames)
      for(const frame of [...ticks].sort((a,b)=>a-b)){
        const poses=windPivots(track,frame/24)
        times.push((elapsed+frame)/24)
        for(const [name,pose] of Object.entries(poses)){
          const row=keys.get(name)??{translation:[],rotation:[],scale:[]}
          const n=row.rotation.length
          if(n&&pose.rotation.reduce((s,v,k)=>s+v*row.rotation[n-4+k],0)<0)pose.rotation=pose.rotation.map(v=>-v)
          for(const k of ['translation','rotation','scale'])row[k].push(...pose[k])
          keys.set(name,row)
        }
      }
      elapsed+=plan.frames
    }
    clip??=doc.createAnimation('Performance')
    pivotInput??=acc('SCALAR',times)
    for(const node of actor.getRoot().listNodes()){
      const name=node.getName(),row=keys.get(name)
      ok(row,'Missing animated pivot '+name)
      const target=mapping.get(node).setName(id+'_'+name)
      for(const [path,values] of Object.entries(row)){
        const sampler=doc.createAnimationSampler().setInput(pivotInput)
          .setOutput(acc(path==='rotation'?'VEC4':'VEC3',values))
        clip.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(target).setTargetPath(path).setSampler(sampler))
      }
      keys.delete(name)
    }
    ok(!keys.size,'Missing wind mesh during export')
  }
  for(const {id,model} of assembly.bindings){
    signal.throwIfAborted()
    const path=join(dir,model),bytes=await readFile(path),sha=digest(bytes)
    ok(sha===assembly.geometry[id].model,'Geometry changed during production')
    if(!checked.has(sha)){
      const validation=await validateFinalModel(path,signal,sha)
      ok(validation.status==='checked','Install gltf_validator to verify this export')
      checked.set(sha,validation)
    }
    const actor=await reader.readBinary(bytes)
    const src=actor.getRoot().getDefaultScene()??actor.getRoot().listScenes()[0]
    ok(src,'Missing actor scene')
    const selected=assembly.geometry[id].performance?.clip
    if(!selected)for(const anim of actor.getRoot().listAnimations())anim.dispose()
    const mapping=mergeDocuments(doc,actor),group=doc.createNode(id)
    // A skinned mesh receives the actor transform via its joint hierarchy.
    // Preserve source root skin leaves as roots. Parenting them to the moving
    // group can apply that transform twice in some readers. Keep skeletons
    // and any nodes that also drive another transform in their original tree.
    const drivers=new Set(actor.getRoot().listSkins()
      .flatMap(s=>[s.getSkeleton(),...s.listJoints()]).filter(Boolean).map(n=>mapping.get(n)))
    for(const s of actor.getRoot().listScenes()){
      const copy=mapping.get(s)
      if(s===src)for(const child of copy.listChildren()){
        if(child.getSkin()&&!child.listChildren().length&&!drivers.has(child))root.addChild(child)
        else group.addChild(child)
      }
      copy.dispose()
    }
    root.addChild(group)
    if(selected){
      clip??=doc.createAnimation('Performance')
      mergeAction(actor,mapping,clip,selected,id,assembly.geometry[id].performance.choices,alternates)
    }
    if(shots[0].plan.actors.find(a=>a.id===id).windTrack)animateWind(id,actor,mapping)
    const poses=frames.map(f=>f.actors[id])
    group.setTranslation(poses[0].translation).setRotation(poses[0].rotation).setScale(poses[0].scale)
    for(const path of ['translation','rotation','scale']){
      const vs=poses.map(p=>p[path].slice())
      if(path==='rotation')for(let j=1;j<vs.length;j++){
        if(vs[j].reduce((s,v,k)=>s+v*vs[j-1][k],0)<0)vs[j]=vs[j].map(v=>-v)
      }
      if(!vs.some(v=>v.some((x,k)=>Math.abs(x-vs[0][k])>1e-8)))continue
      clip??=doc.createAnimation('Performance')
      input??=acc('SCALAR',vs.map((_,i)=>i/clockHz))
      const sampler=doc.createAnimationSampler().setInput(input).setOutput(acc(path==='rotation'?'VEC4':'VEC3',vs.flat()))
      clip.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(group).setTargetPath(path).setSampler(sampler))
    }
  }
  // Every alternate is a complete, independently playable scene. No
  // combinatorial permutations and no edits to the original project.
  if(clip){
    const duration=(frames.length-1)/clockHz
    const end=Math.max(...clip.listSamplers().map(s=>s.getInput().getScalar(s.getInput().getCount()-1)))
    if(end<duration-1e-6){
      const time=doc.createNode('Performance end')
      root.addChild(time)
      const hold=doc.createAnimationSampler().setInput(acc('SCALAR',[0,duration])).setOutput(acc('VEC3',[0,0,0,0,0,0]))
      clip.addSampler(hold).addChannel(doc.createAnimationChannel().setTargetNode(time).setTargetPath('translation').setSampler(hold))
    }
    ok(alternates.length<=12,'Choose up to twelve actors for alternate performances')
    for(const {original,channels,name} of alternates){
      const other=doc.createAnimation(name)
      for(const ch of [...clip.listChannels().filter(c=>!original.has(c)),...channels]){
        const s=ch.getSampler()
        const sampler=doc.createAnimationSampler().setInterpolation(s.getInterpolation()).setInput(s.getInput()).setOutput(s.getOutput())
        other.addSampler(sampler).addChannel(doc.createAnimationChannel().setSampler(sampler).setTargetNode(ch.getTargetNode()).setTargetPath(ch.getTargetPath()))
      }
    }
  }
  await doc.transform(unpartition())
  const file=join(dir,'scene.glb')
  const binary=await reader.writeBinary(doc)
  const head=Buffer.from(binary.subarray(0,20))
  const end=20+head.readUInt32LE(12)
  const content=publishableModel(JSON.parse(Buffer.from(binary.subarray(20,end)).toString()))
  const meta=Buffer.from(JSON.stringify(content))
  const pad=Buffer.alloc((4-meta.length%4)%4,32)
  head.writeUInt32LE(20+meta.length+pad.length+binary.length-end,8)
  head.writeUInt32LE(meta.length+pad.length,12)
  await writeFile(file,Buffer.concat([head,meta,pad,binary.subarray(end)]))
  const validation=await validateFinalModel(file,signal,digest(await readFile(file)))
  ok(validation.status==='checked','Scene validation unavailable')
  return {validation,animated:!!clip,assets:[...checked.values()],entry:{eye:frames[0].eye,target:frames[0].target,fov:frames[0].fov}}
}
function soundtrack(seconds,sounds){
  const hz=48000,n=seconds*hz,bytes=Buffer.alloc(44+n*4),rng=seed(7)
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8)
  for(const [i,v] of [[16,16],[24,hz],[28,hz*4],[40,n*4]])bytes.writeUInt32LE(v,i)
  for(const [i,v] of [[20,1],[22,2],[32,4],[34,16]])bytes.writeUInt16LE(v,i)
  bytes.write('data',36)
  const data=new Float32Array(n*2)
  for(const event of list(sounds,0,96,'sounds')){
    const [time,duration,hz0,hz1,volume,noise=0,pan=0]=list(event,5,7,'cue')
    bounded(time,0,seconds);bounded(duration,.01,seconds);bounded(hz0,10,16000);bounded(hz1,10,16000)
    bounded(noise,0,1);bounded(volume,0,.35);bounded(pan,-1,1)
    const start=Math.round(time*hz),len=Math.min(n-start,Math.round(duration*hz))
    let phase=0,filtered=0
    for(let i=0;i<len;i++){
      const t=i/len
      phase+=Math.PI*2*(hz0+t*(hz1-hz0))/hz
      filtered=.92*filtered+.08*rng(-1,1)
      const v=volume*Math.min(1,i/480,(len-i)/1200)*Math.exp(-2.5*t)*((1-noise)*Math.sin(phase)+noise*filtered*4)
      data[(start+i)*2]+=v*(1-pan);data[(start+i)*2+1]+=v*(1+pan)
    }
  }
  for(let i=0;i<data.length;i++)bytes.writeInt16LE(Math.round(31000*Math.tanh(data[i])),44+i*2)
  return bytes
}
