// Pixels and a neutral model are the only observations. The native fitter
// owns all joints, weights and animation. No pose or quality flags from clients.
import {readFile,writeFile,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {runTool} from '../build-input.mjs'
import {validateFinalModel} from '../finish-validation.mjs'
import {digest,json} from './compile.mjs'
import {resolvePartMemoryScope} from '../brain-studio-plan.mjs'
import {assessReadings} from './character-pacing.mjs'
import {planMarks} from './marks.mjs'
import {dressStage} from './character-stage.mjs'
import {videoFrames,lockedPrefix,restorePrefix,retimeCharacter,scoreCharacter} from './character-score.mjs'
import {ok} from './scene-shapes.mjs'

// The native writer appends a clip or clock to the bind buffer. A joint
// name/position hash alone would miss changes to skinning between versions.
export function verifySkinContinuity(previous,current,{initialCorrectives=false}={}){
  function split(bytes){
    const end=20+bytes.readUInt32LE(12)
    const {animations,buffers,accessors,bufferViews,...scene}=JSON.parse(bytes.toString('utf8',20,end))
    const data=bytes.subarray(end+8)
    ok(bytes.toString('ascii',end+4,end+8)==='BIN\0'&&buffers.length===1&&buffers[0].byteLength===data.length&&
      data.length>0&&bytes.readUInt32LE(end)===data.length&&scene.skins?.length===1,'Invalid character data.')
    const channels=animations?.flatMap(a=>a.samplers.flatMap(s=>[s.input,s.output]))||[]
    if(!channels.length)return {scene,data,accessors,bufferViews}
    const count=Math.min(...channels),limit=accessors[count].bufferView
    return {scene,data:data.subarray(0,bufferViews[limit].byteOffset),accessors:accessors.slice(0,count),bufferViews:bufferViews.slice(0,limit)}
  }
  const a=split(previous),b=split(current)
  // A first direction may append zero-at-rest correctives after the neutral
  // bind. Every original accessor, vertex, joint and byte is still compared.
  // Once animated, the targets themselves are part of the protected skin.
  if(initialCorrectives && a.scene.meshes.length===1 && b.scene.meshes.length===1){
    const mesh=b.scene.meshes[0],p=mesh.primitives[0]
    if(!a.scene.meshes[0].weights&&!a.scene.meshes[0].primitives[0].targets &&
      mesh.primitives.length===1 && mesh.weights?.length>0 && mesh.weights.length<=12 &&
      mesh.weights.every(v=>v===0) && p.targets?.length===mesh.weights.length &&
      p.targets.every((t,i)=>Object.keys(t).length===1 && t.POSITION===a.accessors.length+i &&
        b.accessors[t.POSITION]?.type==='VEC3' && b.accessors[t.POSITION].count===b.accessors[p.attributes.POSITION].count)){
      delete p.targets
      delete mesh.weights
    }
  }
  ok(isDeepStrictEqual(a.scene,b.scene)&&b.data.subarray(0,a.data.length).equals(a.data)&&
    isDeepStrictEqual(a.accessors,b.accessors.slice(0,a.accessors.length))&&
    isDeepStrictEqual(a.bufferViews,b.bufferViews.slice(0,a.bufferViews.length)),
    'The skin changed. The original is safe. Build a new rig to use these weights.')
}
function requestFor(body,state){
  const ref=body.organic
  ok(ref&&typeof ref==='object'&&!Array.isArray(ref)&&Object.keys(ref).every(k=>k==='front'||k==='side'),'Choose a front video and optionally a right view.')
  if(!Object.keys(ref).some(k=>ref[k]!=null))return {op:'organic_rig',source_digest:state.inputHash}
  const {front,side}=ref
  ok(Array.isArray(front)&&front.length>=13&&front.length<=145&&(front.length-1)%4===0
    &&(side===undefined||Array.isArray(side)&&side.length===front.length),'Choose synchronized videos.')
  let size=0
  for(const frame of [...front,...(side??[])]){
    ok(typeof frame==='string'&&frame.length>32&&frame.length<=550000,'Invalid video frame.')
    size+=frame.length
  }
  ok(size<15*1024*1024,'Shorten the video or use a simpler background.')
  return {op:'recover_motion',source_digest:state.inputHash,front,side,duration_s:body.seconds}
}
// Pinned assets inherit their actual catalog origin. Uploads form an isolated
// local collection. Never infer an origin from a client-supplied title or prompt.
export function characterOrigin(project,subject){
  if(!project)return {workspace:'live',edition:'default',branch:'main',projectId:'character-'+subject.slice(0,32)}
  const {id,workspace='live',edition='default',branch='main'}=project
  if(!id||![workspace,edition,branch].every(k=>typeof k==='string'&&/^[a-z0-9][a-z0-9_.:/-]{0,127}$/i.test(k)&&!k.includes('..')&&!/^(all|global)$/i.test(k)))return null
  return {workspace,edition,branch,projectId:'pinned-'+digest(JSON.stringify([workspace,id,edition,branch])).slice(0,48)}
}
export async function produceOrganic(params){
  const {host={},body,state={},dir,parent,previous,signal,report,verifyEdit}=params
  const edit=!!body.frames,words=!!body.prompt,seconds=body.seconds,old=parent?.organic
  const active=!!parent?.frames.length,keep=body.keepThrough??0
  ok(!(body.replace&&edit)&&!body.reference&&(!parent||old)&&(!body.model||words)&&Number.isInteger(keep)&&keep>=0&&(!keep||active&&keep<parent.frames.length),'Start a separate character take.')
  const selected=body.take??'take_measured',name=selected===parent?.take?'Performance':'actor / '+selected
  const until=(parent?.frames.slice(0,keep).reduce((a,b)=>a+b,0)??0)/48
  const ref=body.organic===undefined?{}:body.organic
  ok(ref&&typeof ref==="object"&&!Array.isArray(ref),"Choose a video or a neutral rig.")
  ok(!active||edit||words&&body.replace,'Choose an ending or a timing edit.')
  ok(!active||!Object.keys(ref).some(k=>ref[k]!=null),'Make a new rig to change the anatomy.')
  const memory=host.brain?.motionRig,subject=state.inputHash??""
  const origin=parent?parent.origin:characterOrigin(params.project,subject)
  const identity={...origin,assetId:subject}
  const enabled=()=>!!origin&&!!memory?.recallRigOverrides&&host.brain.partMemory?.isEnabled(resolvePartMemoryScope({scope:origin.workspace,edition:origin.edition,branch:origin.branch}))===true
  const memoryAction=body.rigMemory
  if(memoryAction)ok(!active&&parent&&enabled()&&['remember','forget'].includes(memoryAction),'Enable local learning before saving roles.')
  const apply=ref.roles??{}
  ok(apply&&typeof apply==='object'&&!Array.isArray(apply)&&Object.entries(apply).every(([k,v])=>/^[a-z0-9_]{1,96}$/i.test(k)&&typeof v==='string'&&v.length<48),'Invalid joint selection.')
  const movie=!!(ref.front||ref.frontVideo)
  ok(!(words&&movie)&&(!edit||active),'Choose one motion source.')
  const restage=!!(edit&&parent?.stage&&parent?.score)
  const refresh=words||restage
  let score,stage,pacing,stageFilm,actorHash,propHash
  let frames=body.frames,actions=parent?.actions??[],request,result,bytes
  const variant=selected.slice(5)
  const output=()=>join(dir,'scene.glb')
  async function native(req){
    const res=JSON.parse(await runTool(process.env.BLUEDRAFT_BIN||'bluedraft',['motion','--model','input.glb','--out','scene.glb'],dir,signal,JSON.stringify(req),240000))
    ok(res.status==='ok'&&res.model_digest===digest(await readFile(output())),'Could not bind this character.')
    ok(!res.diagnostics?.ignored_role_overrides?.length,'A selected joint no longer exists.')
    return res
  }
  if(edit){
    ok((old.views||parent.actions?.length)&&!body.replace&&Array.isArray(frames)&&frames.length===parent.frames.length&&frames.every(n=>Number.isSafeInteger(n)&&n>=4)&&
      frames.reduce((a,b)=>a+b,0)===seconds*48&&keep<=frames.length-2&&parent.frames.slice(0,keep).every((n,i)=>n===frames[i]),
      'Keep the protected poses and the original duration.')
  }
  if(edit&&!restage){
    report('Replaying the poses on a new clock')
    bytes=retimeCharacter(previous,name,parent.frames,frames)
    await writeFile(output(),bytes,{flag:'wx',mode:0o600})
  }else{
    const {frontVideo,sideVideo,roles,...capture}=ref
    if(frontVideo){
      report('Decoding camera frames at the same sample times')
      capture.front=await videoFrames(frontVideo,seconds,signal)
      if(sideVideo)capture.side=await videoFrames(sideVideo,seconds,signal)
    }
    request=requestFor({...body,organic:capture},state)
    if(old&&!old.face)request.face_controls=false
    if(refresh){
      let beats=restage?parent.score.slice(keep).map((b,i)=>({...b,frames:frames[i+keep]})):await scoreCharacter({...params,keep})
      if(!restage){
        const acting=body.acting??'expressive'
        ok(['still','subtle','expressive'].includes(acting),'Choose a valid expression level.')
        if(acting==='still')ok(!beats.some(b=>b.expression?.length),'Choose an active face to use an expression cue.')
        beats=beats.map(b=>({...b,acting}))
      }
      const partial=parent?.score?.slice(0,keep)||[]
      const replay=!keep||partial.length===keep
      if(body.usePacing){
        ok(enabled()&&memory.transferVerifiedPacing,'Enable local learning before using saved pacing.')
        const pref=memory.transferVerifiedPacing({identity,enabled:true,allowCrossProject:true,recipientCapabilities:{has_uncertain_roles:!!old?.uncertain?.length}})
        if(pref.allowed)pacing={style:pref.pacing_style,from:pref.source_receipt_digest,variant:pref.preferred_variant}
      }else if(restage||keep)pacing=parent.pacing
      const needsSet=body.stage?.enabled??(parent?.stage||beats.some(b=>['tap','reach'].includes(b.kind))||/\b(platform|marker|plinth|step onto)\b/i.test(body.prompt))
      if(needsSet){
        report('Placing the prop and checking reach')
        const rig=await native({...request,role_overrides:{...old?.roles,...apply}})
        await unlink(output())
        const marks=planMarks({body,parent,keep,beats,rig})
        stage=marks.stage
        beats=marks.inputs
        if(keep)ok(replay&&parent?.stage,'Choose a fresh direction before adding a stage.')
      }else ok(!keep||!parent?.stage,'Keep the same stage while protecting a beat.')
      frames=[...(parent?.frames.slice(0,keep)||[]),...beats.map(x=>x.frames)]
      actions=[...actions.slice(0,keep),...beats.map(b=>b.kind[0].toUpperCase()+b.kind.slice(1))]
      score=replay?[...partial,...beats]:undefined
      Object.assign(request,{op:'direct_character',beats:score||beats,variant,pacing_style:pacing?.style,strict_reach:!!stage,
        replay_beats:replay&&!!keep,lock:keep?lockedPrefix(previous,name,until):undefined})
    }else{
      frames=movie?Array(4).fill(seconds*12):[]
      actions=movie?['Start','Early','Late','End']:[]
    }
    if(active && refresh && parent.correctivePoses) request.corrective_poses=parent.correctivePoses
    request.role_overrides=memoryAction==='forget'?{}:{...old?.roles,...apply}
    report(movie?'Fitting bones to your footage':words?'Rehearsing three performances':'Finding the skeleton and blending the skin')
    result=await native(request)
    if(!parent&&enabled()){
      const recalled=memory.recallRigOverrides({identity,rigDigest:rigId(result),sourceDigest:subject})
      if(recalled.matched){
        request.role_overrides={...recalled.role_overrides,...apply}
        await unlink(output())
        result=await native(request)
      }
    }
    bytes=await readFile(output())
    if(request.lock){bytes=restorePrefix(bytes,request.lock);await writeFile(output(),bytes)}
  }
  function rigId(r){return digest(JSON.stringify(r.joints.map(j=>[j.id,j.parent,j.position])))}
  if(stage){
    report('Composing the set, camera and sound')
    actorHash=digest(bytes)
    await writeFile(join(dir,'actor.glb'),bytes,{flag:'wx',mode:0o600})
    const prop=body.prop??params.priorProp
    if(prop){
      ok(typeof prop==='string'&&prop.length<=6*1024*1024,'Choose a smaller static prop.')
      const raw=Buffer.from(prop,'base64')
      propHash=digest(raw)
      await writeFile(join(dir,'prop.glb'),raw,{flag:'wx',mode:0o600})
    }
    ok(!keep||propHash===parent?.propHash,'Keep the same prop through a protected beat.')
    stageFilm=await dressStage({dir,stage,checks:result.direction.checks,bytes,signal,seconds,prop,previousScene:params.previousScene,
      previousIndex:parent?.choices.indexOf(selected),until})
    await writeFile(output(),stageFilm.bytes)
  }
  const hash=digest(stageFilm?.bytes??bytes)
  report('Checking skin, poses and playback')
  const validation=await validateFinalModel(output(),signal,hash)
  ok(validation.status==='checked'&&validation.errors===0,'The character needs the glTF validator on the host.')
  if(active||old&&!Object.keys(apply).length&&!memoryAction)verifySkinContinuity(previous,bytes,{initialCorrectives:!active&&words})
  const verification=active?await verifyEdit(previous,name,bytes,until,refresh):undefined
  if(stageFilm&&keep)await verifyEdit(params.previousScene,name,stageFilm.bytes,until,true)
  const cap=result?.capture,d=result?.direction
  const organic=edit&&!restage?{...old,memory:enabled(),certified:false,readings:undefined,checks:old.checks?.slice().sort((a,b)=>Number(b.variant===variant)-Number(a.variant===variant))}:{
    face:result.face,acting:score?.at(-1)?.acting,authored:result.diagnostics?.binding_method==='authored_pivots',joints:result.joints.length,blended:result.blend_vertices,vertices:result.vertex_count,views:cap?.views??0,
    samples:cap?.samples??0,active:cap?.joints_active,mean:cap?.mean_iou,worst:cap?.worst_iou,
    weakest:cap?.per_frame_iou.findIndex(row=>Math.min(...row)===cap.worst_iou),
    neutral:cap?.rest_iou,translated:cap?.translated_iou,box:cap?.motion_bounds??d?.motion_bounds??result.bounds,
    evidence:request.front?digest(JSON.stringify([request.front,request.side??null])):undefined,
    rig:rigId(result),roles:request.role_overrides,uncertain:result.uncertain_roles??[],checks:d?.checks,depthWarnings:cap?.low_observability?.length,
    branches:result.joints.filter(j=>!/(tip|mid|lower)$/.test(j.role)&&j.parent).map(j=>({id:j.id,role:j.role,at:j.position})),
    memory:enabled(),settings:stage?.settings,usesPacing:!!pacing,rigidity:cap?.model_selection
  }
  if(old)ok(old.rig===organic.rig,'The skeleton changed. Create a new rig.')
  const [lo,hi]=organic.box,target=hi.map((x,i)=>(x+lo[i])/2)
  const distance=Math.max(.02,...hi.map((x,i)=>x-lo[i]))*2.05
  const entry={target,eye:[target[0]+.07*distance,target[1]+.06*distance,target[2]+distance],fov:36}
  const choices=d?d.variants.map(n=>'take_'+n):edit?[selected,...parent.choices.filter(x=>x!==selected)]:['take_measured']
  const take=choices[0]
  let evidence
  if(refresh&&d){
    evidence=assessReadings({result,organic,subject,verification,hash,checks:d.checks,score})
    organic.certified=evidence[0].verified
    organic.readings=evidence.map(e=>({variant:e.variant,verified:e.verified,reasons:e.reasons}))
    await json(dir,'motion-receipt',evidence[0].receipt)
  }
  const saved={origin,source:subject,hash,correctivePoses:d?.corrective_poses??(edit?parent.correctivePoses:undefined),actorHash,propHash,stage,score,evidence,pacing,seconds,organic,frames,actions,choices,take}
  const direction={kind:'organic',organic,count:organic.joints,stride:1,gaze:false,frames,actions,keep,take,choices,parent:body.parent,verification,
    prompt:words?body.prompt:edit?'Revised timing':organic.views===2?'Two synchronized cameras':organic.views?'Front camera · Image plane only':'Neutral pose'}
  await json(dir,'direction',saved)
  await json(dir,'binding',result??{retimedFrom:parent.hash,model_digest:hash})
  signal.throwIfAborted()
  Object.assign(state,{entry:stageFilm?.entry??entry,direction,directionHash:digest(JSON.stringify(saved)),performanceHash:hash,
    provider:edit?'manual':body.provider||'local',finished:Date.now(),validation})
  if(memoryAction==='remember'){
    ok(Object.keys(apply).length&&enabled(),'Confirm the roles to remember first.')
    memory.saveRigOverrides({identity,rigDigest:organic.rig,sourceDigest:subject,roleOverrides:organic.roles,consent:{granted:true,scope:'project'},confirmed:true})
  }
  if(memoryAction==='forget')memory.forgetRigOverrides({identity,rigDigest:organic.rig})
  await json(dir,'.prompt-result',{...state,status:'ready',message:'Ready'})
  state.status='ready';state.message='Ready'
}
