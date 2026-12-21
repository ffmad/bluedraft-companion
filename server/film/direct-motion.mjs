// An immutable workspace per direction. Revisions re-evaluate the original,
// never a GLB that has already been retimed. No pose data from the provider.
import {join} from 'node:path'
import {mkdir,readFile,realpath,writeFile,rm} from 'node:fs/promises'
import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {runTool} from '../build-input.mjs'
import {placedGlb} from '../cine-session.mjs'
import {inspectGlbMetadata} from '../sequence-reel.mjs'
import {resolveWorkspaceDir} from '../editorial-api.mjs'
import {readPin} from './scene-production.mjs'
import {compileScene,assembleGlb} from './scene-compile.mjs'
import {digest,json} from './compile.mjs'
import {ok} from './scene-shapes.mjs'
import {rememberPacing} from './character-pacing.mjs'
import {produceOrganic} from './organic-motion.mjs'
import {directScore,clockFor} from './direction-score.mjs'

const maxBytes=20*1024*1024
const titleFor=b=>String(b||'Performance').split(/[\\/]/).at(-1).replace(/\.glb$/i,'').trim().slice(0,70)||'Performance'
async function savedFile(dir,name){
  const path=join(dir,name)
  ok(await realpath(path)===path,'Check the saved performance folder.')
  return readFile(path)
}
async function source(host,body){
  if(body.parent){
    ok(!body.pin&&!body.data&&!body.reference,'Choose a new model separately.')
    const dir=await resolveWorkspaceDir(host.root,body.parent)
    const state=JSON.parse(await savedFile(dir,'.prompt-result.json'))
    const bytes=await savedFile(dir,'input.glb'),previous=await savedFile(dir,'scene.glb')
    const meta=await savedFile(dir,'direction.json')
    ok(state.id===body.parent&&state.status==='ready'&&state.direction&&
      state.performanceHash===body.hash&&digest(previous)===body.hash&&
      digest(meta)===state.directionHash&&digest(bytes)===state.inputHash,
      'The original take or source changed. Reopen it before revising.')
    const parent=JSON.parse(meta)
    ok(parent.source===state.inputHash&&parent.hash===body.hash&&
      (parent.seconds===body.seconds||parent.organic&&!parent.frames.length&&!!body.organic)&&parent.choices.includes(body.take),'Select a take from this version.')
    if(parent.actorHash){
      const actor=await savedFile(dir,'actor.glb')
      ok(digest(actor)===parent.actorHash,'The character changed since the stage was saved.')
      const propData=parent.propHash?await savedFile(dir,'prop.glb'):null
      ok(!propData||digest(propData)===parent.propHash,'The prop changed since rehearsal.')
      return {bytes,previous:actor,previousScene:previous,parent,title:state.title,priorProp:propData?.toString('base64')}
    }
    return {bytes,previous,parent,title:state.title}
  }
  if(body.pin){
    ok(!body.data&&Number.isSafeInteger(body.pin.mtime),'Select one current asset.')
    const {data,project}=await readPin(host.projects(),body.pin,0)
    return {bytes:data,title:titleFor(project.displayName||project.id),project}
  }
  ok(typeof body.data==='string'&&body.data.length<Math.ceil(maxBytes/3)*4+1,'Choose a GLB up to 20 MB.')
  const bytes=Buffer.from(body.data,'base64')
  ok(bytes.toString('base64')===body.data,'Invalid model encoding.')
  return {bytes,title:titleFor(body.title)}
}

// Exact protected playback, including the key at the boundary. Equal LINEAR
// endpoints and times imply identical interpolation between them.
async function channelTable(bytes,name){
  const doc=await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(bytes)
  const nodes=doc.getRoot().listNodes()
  const clip=doc.getRoot().listAnimations().find(a=>a.getName()===name)
  ok(clip,'The approved take is missing.')
  const channels=new Map()
  for(const ch of clip.listChannels()){
    const sampler=ch.getSampler()
    const id=nodes.indexOf(ch.getTargetNode())+'/'+ch.getTargetPath()
    ok(!channels.has(id)&&sampler.getInterpolation()==='LINEAR','Cannot protect an ambiguous animation.')
    channels.set(id,{times:sampler.getInput().getArray(),values:sampler.getOutput()})
  }
  return channels
}
export async function verifyEdit(previous,name,updated,until,replace=false){
  const before=await channelTable(previous,name),after=await channelTable(updated,'Performance')
  if(replace&&!until){
    const identical=before.size===after.size&&[...before].every(([id,a])=>{
      const b=after.get(id)
      if(!b||a.times.length!==b.times.length||a.values.getType()!==b.values.getType())return false
      return a.times.every((v,i)=>v===b.times[i])&&a.values.getArray().every((v,i)=>v===b.values.getArray()[i])
    })
    ok(before.size&&after.size&&!identical,'The performance is unchanged.')
    return {until,channels:before.size,protectedKeys:0,replaced:true}
  }
  ok(before.size>0&&(replace||before.size===after.size),'The actor bindings changed.')
  let protectedKeys=0,changed=0
  for(const [id,track] of before){
    const next=after.get(id)
    if(replace){
      ok(next&&next.values.getType()===track.values.getType(),'The new ending removed a protected channel.')
      const n=track.times.findIndex(t=>t===Math.fround(until))+1
      ok(n>0&&next.times[n-1]===track.times[n-1],'Missing hold boundary.')
      const a=track.values.getArray(),b=next.values.getArray()
      const stride=a.length/track.times.length
      ok(Number.isInteger(stride)&&stride>0&&b.length===next.times.length*stride,'The new ending changed a protected channel width.')
      const count=n*stride
      ok(track.times.slice(0,n).every((t,i)=>t===next.times[i])&&a.slice(0,count).every((v,i)=>v===b[i]),
        'The new ending would change a protected pose. Try an earlier cut.')
      protectedKeys+=n
      if(track.times.length!==next.times.length||track.times.some((v,i)=>v!==next.times[i])||a.some((v,i)=>v!==b[i]))changed++
      continue
    }
    ok(next&&next.times.length===track.times.length&&
      next.values.getType()===track.values.getType()&&next.values.getCount()===track.values.getCount(),
      'Revision changed a binding or pose count.')
    const a=track.values.getArray(),b=next.values.getArray()
    ok(a.length===b.length&&a.every((x,i)=>x===b[i]),'Revision changed the original poses.')
    let boundary=false
    for(const [i,t] of track.times.entries()){
      if(t===Math.fround(until))boundary=true
      if(t<=Math.fround(until)){
        ok(t===next.times[i],'The protected motion changed. The previous version is safe.')
        protectedKeys++
      }else if(t!==next.times[i])changed++
    }
    ok(boundary,'A channel lacks the protected boundary.')
  }
  if(replace)ok(after.size===before.size,'New tracks cannot be proven constant during the protected section.')
  ok(changed>0,'The revision made no change to playback.')
  return {until,channels:before.size,protectedKeys,changed}
}

const native=async(dir,req,signal,file)=>JSON.parse(await runTool(process.env.BLUEDRAFT_BIN||'bluedraft',
  ['motion',...(file?['--model',file]:[])],dir,signal,JSON.stringify(req)))
export async function readRhythm(dir,ref,signal){
  if(ref.op==='observe_frames'){
    ok(ref.calibration?.kind==='rhythm'&&JSON.stringify(ref).length<15000000,'Choose a short, steady clip.')
    const tracked=await native(dir,ref,signal)
    ok(tracked.status==='tracked','Lost the motion or background. Choose sharper, more widely separated marks.')
    const [width,height]=tracked.dimensions
    // A user-designated periodic marker in the image plane. The virtual axis
    // is a dimensionless measuring instrument. Only its period is consumed.
    ref={op:'observe_video_motion',intrinsics:{width,height,fov_deg:58},
      rig:{nodes:[{id:'frame',translation:[0,0,0]},{id:'mark',parent:'frame',translation:[0,-1,0],
        joint:{kind:'hinge',axis:[0,0,1],range_deg:[-90,90]}}]},
      subject_tracks:[{part_id:'mark',joint_id:'mark',obs:tracked.observations}]}
  }
  ok(ref.op==='observe_video_motion'&&JSON.stringify(ref).length<1500000,'Use a small motion observation JSON.')
  const result=await native(dir,{...ref,op:'observe_video_motion',heldout_frac:.33},signal)
  const fit=result.fitted_axes?.filter(a=>Number.isFinite(a.period_s)&&a.period_s>=.17&&a.heldout_err_px<a.heldout_baseline_err_px)
  ok(result.heldout_evaluation?.passed===true&&fit?.length===1,'Use one clearly moving, repeating track with a predictable ending.')
  const a=fit[0]
  return {period:a.period_s,heldoutErrorPx:a.heldout_err_px,baselinePx:a.heldout_baseline_err_px}
}
// Frame the full translation in the film camera, including the far ends
// of the approach and recoil. Use separate horizontal and vertical bounds
// so a long run does not force the actor into a small corner of the shot.
function framing(meta,beats){
  let start=0,lo=0,hi=0
  for(const b of beats){
    start+=(b.distance_m||0)*(b.kind==='approach'?1:-1)
    lo=Math.min(start-(b.kind==='hesitate_recoil'?.55*b.distance_m:0),lo)
    hi=Math.max(start,hi)
  }
  const [x,y,z]=meta.center
  const [width,height,depth]=meta.size
  const center=z+(lo+hi)*.5,level=y-height*.045
  const fov=36,tx=Math.sin(.92),tz=Math.cos(.92),ty=Math.sin(.21),flat=Math.cos(.21)
  const tan=Math.tan(fov*Math.PI/360)
  let d=.01
  for(const i of [-1,1])for(const j of [-1,1])for(const k of [-1,1]){
    const dx=i*width/2,dy=j*height/2+y-level,dz=k*(depth+hi-lo)/2
    const forward=tx*dx+tz*dz,horizontal=tz*dx-tx*dz
    const vertical=dy*flat-forward*ty,near=forward*flat+dy*ty
    d=Math.max(d,near+Math.max(Math.abs(horizontal)*9/16,Math.abs(vertical))/(tan*.925))
  }
  const mm=(x,y,z)=>[x*1000,-z*1000,y*1000]
  return {subject:'actor',target:mm(x,level,center),eye:mm(x+d*tx*flat,level+d*ty,center+d*tz*flat),fov}
}
// The recommended stride is a geometric estimate. Simulate the full
// combination of beats, including reversals. A missed foot plant (sometimes
// accompanied by a jump) may trigger a fresh, shorter rehearsal. Every
// candidate must still pass every check. Timing edits keep approved poses.
async function chooseStride(dir,rig,signature,ground,seconds,bindings,plan,signal){
  if(rig.locomotion!=='legs'||!plan.beats.some(b=>b.distance_m))return 1
  const original=plan.beats
  for(const scale of [1,.8,.62,.48,.36,.27,.2]){
    const beats=original.map((b,i)=>i>=plan.keep&&b.distance_m?{...b,distance_m:b.distance_m*scale}:b)
    const attempt=await native(dir,{op:'perform',fit_support:true,summary_only:true,duration_s:seconds,fps:48,root_motion_mode:'clip',
      authority:{source_digest:signature,seed:42},rig:{id:'actor',facing:[0,0,1],ground_y:ground,constraints:[]},
      bindings,capabilities:rig.capabilities,beats,locks:[],clearance_pairs:[],
      parent_motion:Array.from({length:seconds*48+1},(_,i)=>({time_s:i/48,translation:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1]})),
      sample_times:[...new Set(beats.flatMap(b=>[b.start_s,b.end_s]))]},signal,'input.glb')
    ok(attempt.status==='ok'&&attempt.takes?.length,'No reachable motion found for this rig.')
    if(attempt.takes.every(t=>t.checks?.passed&&t.lock_report?.passed)){
      plan.beats=beats
      return scale
    }
    const findings=attempt.takes.flatMap(t=>t.checks?.findings??[])
    if(!attempt.takes.every(t=>t.lock_report?.passed)||!findings.some(f=>f.code==='excessive_stance_slip')||
       !findings.every(f=>['excessive_stance_slip','discontinuous_teleport'].includes(f.code)))break
  }
  throw Error('Unable to keep the feet planted. Try more time or a simpler action.')
}
async function produce(host,body,state,dir,signal){
  const report=s=>{state.message=String(s).slice(0,160)}
  const {bytes,title,previous,parent,project,previousScene,priorProp}=await source(host,body)
  ok(bytes.length<=maxBytes,'Choose a GLB no larger than 20 MB.')
  placedGlb(bytes,'inspect')
  const seconds=body.seconds
  const file=join(dir,'input.glb')
  state.inputHash=digest(bytes)
  state.title=title
  await writeFile(file,bytes,{flag:'wx',mode:0o600})
  if(body.organic!==undefined||parent?.organic)return produceOrganic({host,body,state,dir,parent,previous,previousScene,priorProp,signal,report,verifyEdit,project})
  ok([3,4,6,8].includes(seconds),'Choose a duration.')
  const meta=await inspectGlbMetadata(file)
  report('Finding pivots and ground contacts')
  const rig=await native(dir,{op:'auto_rig',authority:{source_digest:state.inputHash},rig:{ground_y:meta.lo[1]}},signal,'input.glb')
  ok(rig.source_digest===state.inputHash&&rig.status==='ok'&&['legs','wheels'].includes(rig.locomotion),
    'Could not verify independent wheels or articulated legs. Use separate moving parts, with Y up and the front facing +Z.')
  const cap=rig.capabilities
  if(rig.locomotion==='wheels')ok(cap.wheels.length>=2&&cap.wheels.every(w=>w.circle_verified===true),'Could not verify wheel geometry.')
  const bindings=Object.fromEntries(Object.entries(rig.bindings).map(([id,b])=>[id,Object.fromEntries(
    Object.entries(b).filter(([key])=>['role','joint','collider','mass_kg','tail_local'].includes(key)))]))
  const signature=digest(JSON.stringify([bindings,cap,meta.lo[1]]))
  if(parent)ok(signature===parent.signature,'The rig changed. Start a new performance.')
  const rhythm=body.reference?await readRhythm(dir,body.reference,signal):parent?.rhythm
  report(parent?'Revising the rhythm':'Breaking the direction into beats')
  const plan=await directScore({body,parent,rig,seconds,signal,dir,host,report,height:meta.size[1],period:rhythm?.period})
  signal.throwIfAborted()
  ok(!plan.intent.some(b=>b.action==='look'&&['up','down'].includes(b.gaze))||cap.gaze_chains?.length,
    'The model has no independent part that can turn to look. Try a pause instead.')
  if(rig.locomotion==='legs')report('Checking the stride and planted feet')
  const stride=parent&&!body.replace?parent.stride:await chooseStride(dir,rig,state.inputHash,meta.lo[1],seconds,bindings,plan,signal)
  const {beats,frames,intent,keep}=plan
  const take=body.take??'take_measured'
  const score={bindings,capabilities:cap,ground_y:meta.lo[1],beats}
  const scene={title,intention:body.prompt||'Adjust beat timing',materials:{studio:['faf9f4',.43]},
    actors:[{id:'actor',use:'pin1',performance:{score,take,locked:keep>0}}],
    shots:[framing(meta,beats)]}
  report('Rehearsing on the original model')
  const clock=clockFor(beats,frames)
  const result=await compileScene(dir,scene,{seconds,signal,revision:1,assets:new Map([['pin1',{file,sha:state.inputHash}]]),
    fitSupport:true,playbackClocks:parent?new Map([['actor',clock]]):undefined})
  report('Checking the exported motion')
  const merged=await assembleGlb(dir,result,signal)
  const p=result.assembly.geometry.actor.performance
  const verification=parent?await verifyEdit(previous,take===parent.take?'Performance':'actor / '+take,
    await readFile(join(dir,'scene.glb')),clock[keep][1],body.replace):undefined
  const choices=[take,...p.choices.map(c=>c.id).filter(id=>id!==take)]
  const hash=merged.validation.model
  const saved={...plan,signature,stride,take,choices,source:state.inputHash,hash,seconds,rhythm}
  await json(dir,'direction',saved)
  await json(dir,'binding',rig)
  signal.throwIfAborted()
  const direction={stride,floors:choices.map(id=>p.choices.find(c=>c.id===id)?.rehearsal?.floor??null),kind:rig.locomotion,count:rig.locomotion==='wheels'?cap.wheels.length:cap.support_chains.length,
    gaze:!!cap.gaze_chains?.length,frames,actions:intent.map(b=>b.action),take,choices,keep,verification,
    prompt:body.prompt||'Manual timing',parent:body.parent,rhythm}
  Object.assign(state,{entry:merged.entry,direction,directionHash:digest(JSON.stringify(saved)),performanceHash:hash,
    finished:Date.now(),validation:merged.validation})
  await json(dir,'.prompt-result',{...state,status:'ready',message:'Ready'})
  state.status='ready'
  state.message='Ready'
}
export async function pacingAction(host,body){
  ok(body.consent===true&&body.parent&&typeof body.hash==='string','Select a verified performance.')
  const {parent}=await source(host,body)
  ok(parent.organic&&parent.origin,'Open the original character.')
  return rememberPacing(host,parent,body)
}
export function startPerformance(host,body,id){
  ok(body.consent===true,'Confirm this direction on the host.')
  ok(body.model==null||typeof body.model==='string'&&body.model.length<160,'Invalid model selection.')
  ok(body.effort==null||typeof body.effort==='string'&&body.effort.length<40,'Invalid effort.')
  ok(body.organic!==undefined||body.parent&&body.frames?Number.isInteger(body.seconds*12)&&typeof body.seconds==='number'&&body.seconds>=.5&&(body.seconds<=8||body.seconds===10&&!!(body.prompt||body.frames)):[3,4,6,8,10].includes(body.seconds),'Choose a duration.')
  ok(body.organic!==undefined||(body.parent&&body.frames!=null)||(typeof body.prompt==='string'&&body.prompt.trim()&&body.prompt.length<=700),'Describe the performance.')
  ok(!body.frames||(!body.prompt&&body.parent),'Choose timing or a note for each revision.')
  ok(body.replace==null||typeof body.replace==='boolean'&&(!body.replace||body.parent&&!body.frames),'Choose how to revise.')
  ok(!body.take||['take_measured','take_alert','take_playful'].includes(body.take),'Choose a valid take.')
  const state={id,seconds:body.seconds,started:Date.now(),status:'running',output:'scene',message:'Opening the model',
    provider:body.frames?'manual':body.provider,model:body.frames?undefined:body.model,effort:body.frames?undefined:body.effort}
  const abort=new AbortController()
  const finished=(async()=>{
    await mkdir(host.root,{recursive:true})
    const dir=join(await realpath(host.root),id)
    await mkdir(dir,{mode:0o700})
    try{await produce(host,body,state,dir,abort.signal)}
    catch(e){await rm(dir,{recursive:true,force:true}).catch(()=>{});throw e}
  })().catch(e=>{
    state.status=abort.signal.aborted?'cancelled':'failed'
    state.message=abort.signal.aborted?'Direction cancelled':String(e.message??e).slice(0,320)
    state.finished=Date.now()
  })
  return {state,finished,abort}
}
