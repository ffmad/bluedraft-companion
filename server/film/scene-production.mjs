import {screenFilm} from './screening.mjs'
import {resolveWorkspaceDir} from '../editorial-api.mjs'
import {join,resolve,relative} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {mkdtemp,rm,mkdir,realpath,writeFile,copyFile,lstat,readFile,rename} from 'node:fs/promises'
import sharp from 'sharp'
import {projectScope,sameDomain} from '../project-pins.mjs'
import {placedGlb,renderCineFrames} from '../cine-session.mjs'
import {inspectGlbMetadata} from '../sequence-reel.mjs'
import {buildEditorial} from '../editorial.mjs'
import {resolvePlan} from './direct.mjs'
import {digest,json} from './compile.mjs'
import {reveal} from './cut.mjs'
import {ok,list} from './scene-shapes.mjs'
import {rigSummary} from './performance.mjs'
import {compileScene} from './scene-compile.mjs'
import {directScene} from './scene-director.mjs'

export function inputs(b){
  const refs=list(b.references??[],0,4,'references')
  ok(refs.every(r=>typeof r?.dataUrl==='string'&&r.dataUrl.length<=8500000&&
    /^data:image\/(?:jpeg|png|webp);base64,/.test(r.dataUrl)&&typeof (r.note??'')==='string'&&(r.note??'').length<=500),'Choose up to four local images')
  const pins=list(b.pins??[],0,8,'pins')
  ok(new Set(pins.map(p=>p.id)).size===pins.length&&pins.every(p=>typeof p.id==='string'&&p.id.length<=256&&Number.isSafeInteger(p.mtime)&&p.mtime>0),'Select current project versions')
  const output=b.output??'film'
  ok(['film','scene'].includes(output),'Choose an output')
  return {refs,pins,output}
}

export async function readPin(catalog,pin,prior){
    const project=catalog.find(p=>p.id===pin.id&&!p.archived)
    const glb=project?.glbs?.find(f=>f.url===project.primaryGlbUrl)
    ok(glb?.mtimeMs===pin.mtime,'The selected build changed. Refresh and select it again.')
    const root=await realpath(project.dir),file=resolve(root,glb.name)
    const rel=relative(root,file)
    ok(!rel.startsWith('..')&&await realpath(file)===file,'A selected build is outside its project')
    const stat=await lstat(file)
    const bytes=prior+stat.size
    ok(stat.isFile()&&bytes<120*1024*1024&&Math.round(stat.mtimeMs)===pin.mtime,'Recheck the pinned file and its size')
    const data=await readFile(file),sha=digest(data)
    placedGlb(data,'inspect')
    return {project,data,sha,rig:rigSummary(data)}
}
export async function pinActions(host,pin){
  const {rig,sha}=await readPin(host.projects(),pin,0)
  return {clips:rig.clips,digest:sha}
}

async function collect(dir,request,host,report){
  const assets=new Map(),catalog=request.pins.length?host.projects():[]
  let scope=null,bytes=0
  for(const pin of request.pins){
    const {project,data,sha,rig}=await readPin(catalog,pin,bytes)
    const id='pin'+(assets.size+1)
    const candidate=projectScope(project)
    scope??=candidate
    ok(sameDomain(candidate,scope),'Choose assets from one compatible project and edition')
    bytes+=data.length
    const action=pin.performance
    if(action)ok(pin.digest===sha&&rig.clips.includes(action.clip)&&
      Number.isFinite(action.speed)&&action.speed>=.25&&action.speed<=4&&
      Number.isFinite(action.start_s)&&action.start_s>=0&&action.start_s<request.seconds&&
      typeof action.locked==='boolean','Check the clip selection and timing.')
    const selected=action?{clip:action.clip,start_s:action.start_s,speed:action.speed,locked:action.locked}:undefined
    const dest=join(dir,'pins',id+'.glb')
    await writeFile(dest,data,{flag:'wx'})
    const {center,size}=await inspectGlbMetadata(dest)
    assets.set(id,{file:dest,sha,selected})
    report.pins.push({id,sha,name:project.displayName||project.name,centerYUpM:center,sizeYUpM:size,rig,selected})
  }
  if(request.parent){
    ok(!request.pins.length,'Remove pinned models before revising a previous scene.')
    const previous=await resolveWorkspaceDir(host.root,request.parent)
    const load=async name=>{
      const file=join(previous,name)
      ok(await realpath(file)===file,'The previous version moved')
      return readFile(file)
    }
    const entry=JSON.parse(await load('.prompt-result.json'))
    const design=await load('design.json')
    ok(entry.status==='ready'&&entry.id===request.parent&&entry.sourceHash===digest(design),'This version changed since export.')
    request.initial=JSON.parse(design)
    report.parent={id:entry.id,sha:entry.sourceHash,project:entry.directionProject||entry.id}
    for(const a of request.initial.actors){
      if(!a.use||assets.has(a.use)||request.initial.actors.some(b=>b.id===a.use))continue
      const file='actor_'+a.id+'.glb'
      let data=await load(file)
      ok(entry.dependencies?.[a.id]===digest(data),'A linked version changed.')
      if(entry.performanceSources?.[a.id]){
        data=await load('source_'+a.id+'.glb')
        ok(entry.performanceSources[a.id]===digest(data),'An original performance changed.')
      }
      const sha=digest(data)
      report.pins.push({id:a.use,sha,rig:rigSummary(data)})
      const dest=join(dir,'pins',a.use+'.glb')
      await writeFile(dest,data,{flag:'wx'})
      assets.set(a.use,{file:dest,sha})
    }
    scope=entry.domain||null
  }
  request.photos=[];request.labels=[]
  for(const [i,r] of request.refs.entries()){
    const photo='refs/input'+(i+1)+'.jpg'
    const raw=Buffer.from(r.dataUrl.slice(r.dataUrl.indexOf(',')+1),'base64')
    const bytes=await sharp(raw,{limitInputPixels:24000000}).rotate().resize(1920,1920,{fit:'inside',withoutEnlargement:true}).jpeg({quality:95}).toBuffer()
    await writeFile(join(dir,photo),bytes,{flag:'wx'})
    request.photos.push(photo);request.labels.push(r.note||'')
    report.references.push({file:photo,sha:digest(bytes)})
  }
  return {assets,scope}
}
async function render(dir,result,report,state,phase,signal){
  const {shots,timeline}=result
  const frames=state.frames=shots.reduce((n,s)=>n+s.plan.frames,0)
  phase('Rendering the directed shots and the viewport')
  const abort=new AbortController(),stop=AbortSignal.any([abort.signal,signal])
  async function viewport(){
    const stats=[]
    for(const {plan,id,start} of shots){
      const preflight=await resolvePlan(dir,{...plan,engine:'realtime',spp:1,cinema:{...plan.cinema,shutter:0,samples:1}})
      const run=await renderCineFrames({preflight,workDir:join(dir,'viewport',id),cacheDir:join(dir,'.cache'),signal:stop,
        onFrame:n=>{state.realtime=start+n}})
      ok(!run.strictFailures&&run.framesTotal===plan.frames&&run.engine==='realtime','Incomplete viewport')
      stats.push(run)
    }
    return stats
  }
  const run=async fn=>{try{return await fn()}catch(e){abort.abort(e);throw e}}
  const [rt,final]=await Promise.allSettled([run(viewport),run(()=>buildEditorial(join(dir,'timeline.json'),{
    workspace:dir,allowedRoots:[dir],label:'studio-scene',signal:stop,
    requireStageFrames:true,
    onFrame:(n,_total,id)=>{state.traced=(shots.find(s=>s.id===id)?.start??0)+n},
    beforePromote:()=>stop.throwIfAborted()}))])
  stop.throwIfAborted()
  const film=final.value
  ok(film?.passed&&rt.value,'Editorial checks failed. Open the timeline to inspect.')
  state.revision=report.revision=film.revisionId
  report.film=[];report.viewport=rt.value
  const edits=[]
  for(const {id,start,plan} of shots){
    const pt=join(film.revisionDir,'shots',id,'stage_out')
    const cinema=JSON.parse(await readFile(join(pt,'cinema.json'),'utf8'))
    ok(!cinema.strictFailures&&cinema.framesTotal===plan.frames&&cinema.engine==='pt'&&cinema.spp===plan.spp&&
       cinema.shutterSamples===plan.cinema.samples,'Unexpected final pass on '+id)
    const {backend,engine,framesTotal,spp,shutterSamples,direction,refinedFrames,maxSpp}=cinema
    report.film.push({id,backend,engine,framesTotal,spp,shutterSamples,direction,refinedFrames,maxSpp})
    edits.push({start,pt,rt:join(dir,'viewport',id)})
  }
  state.traced=frames
  phase('Preparing the shot comparison')
  await reveal(null,null,dir,{size:timeline.size,frames,edits,score:'score.wav'},signal)
}

export async function produceScene(host,request,state,signal){
  const {root,brain,models,liveDir,writeStage,refresh,bin='bluedraft'}=host
  const {prompt,provider,seconds}=request,log=[],tokens=[]
  const phase=message=>{signal.throwIfAborted();state.message=message;log.push({message,ms:Date.now()-state.started})}
  phase('Checking the selected model')
  const model=await models.prepare(request.model,provider,request.effort)
  ok(model.images!==false,'Choose a model that can inspect pictures to direct a scene.')
  state.effort=model.effort;state.output=request.output
  signal.throwIfAborted()
  await mkdir(root,{recursive:true})
  const dir=join(await realpath(root),state.id)
  await mkdir(dir,{mode:0o700})
  await mkdir(join(dir,'refs'));await mkdir(join(dir,'pins'))
  const report={schema:'bluedraft.studio-production.v1',provider,model:model.id,effort:model.effort,prompt,seconds,output:state.output,
    started:state.started,notesIncluded:request.notes.length,pins:[],references:[],log,tokens}
  const save=()=>json(dir,'creation',report)
  let project
  const stage=(n,key,message,status='running')=>{
    if(!project||!writeStage)return
    writeStage(project,{name:state.title||'New scene',stage:n,phase:key,message,status,runId:state.id,producer:'companion'})
    refresh?.('live_stage.json')
  }
  try{
    const {assets,scope}=await collect(dir,request,host,report)
    state.domain=report.domain=scope
    state.directionProject=report.parent?.project||state.id
    if(liveDir){
      await mkdir(liveDir,{recursive:true})
      const dst=join(await realpath(liveDir),state.id)
      await mkdir(dst,{mode:0o700})
      project=dst
      await json(project,'bluedraft.meta',{workspace:'live',taxonomy:['scenes'],tags:scope?['edition:'+scope.edition,'branch:'+scope.branch]:[]})
    }
    stage(1,'concept','Planning the scene')
    const identity={workspace:scope?.workspace||'live',projectId:state.id,assetId:state.id,edition:scope?.edition||'default',branch:scope?.branch||'main'}
    const result=await directScene({dir,model,bin,request,state,signal,brain,report,phase,assets,stage,identity})
    signal.throwIfAborted()
    state.sourceHash=digest(await readFile(join(dir,'design.json')))
    state.performanceHash=report.merged?.validation?.model
    state.actions=Object.entries(result.assembly.geometry).flatMap(([actor,g])=>g.performance?
      [{actor,clip:g.performance.clip,options:g.performance.choices?.map(c=>({id:c.id,label:c.label||c.id}))??[],duration:g.performance.duration}]:[])
    state.performanceSources=Object.fromEntries(Object.entries(result.assembly.geometry)
      .filter(([,g])=>g.performance?.derived).map(([id,g])=>[id,g.performance.sourceHash]))
    state.dependencies=Object.fromEntries(Object.entries(result.assembly.geometry).map(([id,g])=>[id,g.model]))
    if(project){
      for(const file of ['design.json','components.json','assembly.json','study.png','scene.glb']){
        await copyFile(join(dir,file),join(project,'.'+file+'.partial'))
        await rename(join(project,'.'+file+'.partial'),join(project,file))
      }
      await json(project,'bluedraft.meta',{workspace:'live',taxonomy:['scenes'],displayName:state.title,
        tags:scope?['edition:'+scope.edition,'branch:'+scope.branch]:[]})
      stage(4,'look_motion','Open the editable 3D scene')
      state.project=host.projects?.().find(p=>p.dir===project)?.id
    }
    await save()
    if(request.output==='film'){
      await render(dir,result,report,state,phase,signal)
      if(request.screen){
        // A rejected creative recommendation never destroys the render.
        try{await screenFilm({dir,state,brain,model,request,report,phase,signal})}
        catch(e){
          signal.throwIfAborted()
          state.screeningError=report.screeningError='Final review incomplete. '+String(e.message).slice(0,180)
        }
      }
    }
    stage(5,'verify','Creation ready','done')
    phase(state.screeningError?'Film ready · screening incomplete':state.screening?.verdict==='revise'?'Film ready · revision recommended':state.director.uncertain?.length?'Draft ready · some checks need your judgement':state.director.missed?.length?'Draft ready for review':request.output==='film'?'Film and 3D scene ready':'3D scene ready')
    state.finished=report.finished=Date.now()
    await save()
    const ready={...state,status:'ready'}
    await json(dir,'.prompt-result',ready)
    state.status='ready'
  }catch(e){
    report.stopped=Date.now();report.cancelled=signal.aborted
    if(request.output==='film'&&report.director&&state.sourceHash&&report.merged){
      state.canFinish=true
      report.interruption=signal.aborted?'Cancelled':String(e.message||'Render interrupted').slice(0,300)
    }
    stage(5,'verify',signal.aborted?'Cancelled':'Creation interrupted','error')
    await save().catch(()=>{})
    throw e
  }
}

// Restore only a reviewed design that made it all the way to a validated
// scene. Retry renders are entirely local. No edits, new prompts or provider.
async function snapshot(dir,name){
  const file=join(dir,name)
  ok(await realpath(file)===file,'Saved source moved')
  const st=await lstat(file)
  ok(st.isFile()&&st.size<=200*1024*1024,'Invalid saved source')
  return readFile(file)
}
export async function interruptedFilm(host,id){
  const dir=await resolveWorkspaceDir(host.root,id)
  const entry=join(dir,'.prompt-result.json')
  ok(!await lstat(entry).catch(e=>{if(e.code!=='ENOENT')throw e}),'Film has already finished')
  const report=JSON.parse(await snapshot(dir,'creation.json'))
  const {schema,output,seconds,provider,model,effort,started,stopped,director,merged,binding,domain}=report
  ok(schema==='bluedraft.studio-production.v1'&&output==='film'&&[3,10].includes(seconds)&&stopped&&
     binding?.binding_valid===true&&merged?.validation?.status==='checked'&&merged.validation.errors===0&&
     [1,2,3].includes(director?.choice)&&director.order?.includes(director.choice),'No reviewed film to resume')
  const source=await snapshot(dir,'design.json'),design=JSON.parse(source)
  const title=design.title,sourceHash=digest(source)
  const data={id,output,seconds,provider,model,effort,started,finished:stopped,domain:domain??null,
    title,sourceHash,director,directionProject:report.parent?.project||id,treatment:report.treatment,preview:'take'+director.choice,changes:report.takes.filter(t=>t.critique).map(t=>({take:t.take,critique:t.critique})),
    redirect:report.redirect,entry:merged.entry,animated:merged.animated,status:report.cancelled?'cancelled':'failed',
    canFinish:true,traced:0,realtime:0,calls:report.calls.length,message:report.interruption||'Rendering stopped after the art direction review.'}
  const project=host.liveDir?join(await realpath(host.liveDir),id):null
  if(project)data.project=host.projects?.().find(p=>p.dir===project)?.id
  return {dir,report,design,data,project}
}
export async function finishSavedFilm(host,saved,state,signal){
  const {dir,report,design,project}=saved
  const phase=message=>{signal.throwIfAborted();state.message=message;report.log.push({message,ms:Date.now()-report.started})}
  const attempt={started:Date.now(),priorStop:report.stopped,originalSource:state.sourceHash}
  const work=await mkdtemp(join(dir,'.check-'))
  let accepted=false
  try{
    phase('Verifying the saved direction')
    const selected=report.takes.find(t=>t.take===state.director.choice)
    ok(selected&&Array.isArray(state.director.order)&&state.director.order.length===2,'Invalid take')
    for(const n of state.director.order){
      ok([1,2,3].includes(n)&&digest(await snapshot(dir,'refs/take'+n+'.png'))===report.takes.find(t=>t.take===n)?.review?.sha,'A reviewed image changed')
    }
    ok(digest(await snapshot(dir,'study.png'))===selected.review.sha,'The selected take changed')
    ok(digest(await snapshot(dir,'scene.glb'))===report.merged.validation.model,'The scene was edited')
    const manifest=JSON.parse(await snapshot(dir,'assembly.json'))
    ok(manifest.sourceDigest===report.binding.source_digest,'The assembly changed')
    const assets=new Map()
    for(const a of design.actors){
      if(!a.use||design.actors.some(b=>b.id===a.use)||assets.has(a.use))continue
      ok(/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(a.id),'Invalid actor name')
      const g=manifest.geometry[a.id]
      const file=(g.performance?.derived?'source_':'actor_')+a.id+'.glb'
      const sha=digest(await snapshot(dir,file))
      ok((g.performance?.derived?g.performance.sourceHash:g.model)===sha,'A model changed')
      assets.set(a.use,{file:join(dir,file),sha})
    }
    // No trust in serialized edit instructions, timelines or paths. Recreate
    // the complete assembly from the bounded declarative design.
    const compiled=await compileScene(work,design,{assets,revision:selected.trial,seconds:state.seconds,signal})
    const assembly=compiled.assembly
    ok(assembly.sourceDigest===report.binding.source_digest&&!assembly.motion.failed.length,'Review a new version after editing the design')
    if(assembly.wind){
      const proof=w=>[w?.kernel,w?.plan?.plan_digest,w?.subjects,
        w?.runs?.map(r=>[r,r.halfStep,r.shutoff,r.halfShutoff,r.sixSecond,r.halfSixSecond]
          .map(run=>[run?.request,run?.response]))]
      ok(isDeepStrictEqual(proof(assembly.wind),proof(manifest.wind))&&
        isDeepStrictEqual(proof(assembly.wind),proof(report.wind)),'Wind solver, support or saved trajectory changed')
    }
    for(const g of Object.values(assembly.geometry)){
      ok(digest(await snapshot(dir,g.file))===g.model,'Changed geometry')
    }
    for(const name of ['timeline.json',...compiled.shots.map(s=>s.file)]){
      ok(isDeepStrictEqual(JSON.parse(await snapshot(dir,name)),JSON.parse(await snapshot(work,name))),'Shot edit detected. Use the editor to build the edited film.')
    }
    ok(digest(await snapshot(dir,'score.wav'))===digest(await snapshot(work,'score.wav')),'Changed score')
    ok(digest(await snapshot(dir,'design.json'))===state.sourceHash,'Source changed')
    state.dependencies=Object.fromEntries(Object.entries(assembly.geometry).map(([id,g])=>[id,g.model]))
    accepted=true
    ;(report.localRetries??=[]).push(attempt)
    await render(dir,compiled,report,state,phase,signal)
    // Local recovery is deliberately model-free. Never reuse a review of stale media.
    if(report.screening?.sha!==digest(await snapshot(dir,'revisions/'+state.revision+'/film.mp4'))){
      delete state.screening;delete report.screening
      state.screeningError='Local recovery skipped the model review. Screen the saved film to review the final mix.'
    }else state.screening=report.screening
    phase(state.screeningError?'Film ready · screening incomplete':state.screening?.verdict==='revise'?'Film ready · revision recommended':state.director.uncertain?.length?'Draft ready · some checks need your judgement':state.director.missed?.length?'Draft ready for review':'Film and 3D scene ready')
    if(project&&state.project){
      host.writeStage?.(project,{name:state.title,stage:5,phase:'verify',message:'Creation ready',status:'done',runId:state.id,producer:'companion'})
      host.refresh?.('live_stage.json')
    }
    state.finished=report.finished=attempt.finished=Date.now()
    delete report.interruption;delete report.stopped;delete report.cancelled
    state.canFinish=false
    await json(dir,'creation',report)
    await json(dir,'.prompt-result',{...state,status:'ready'})
    state.status='ready'
  }catch(e){
    state.canFinish=accepted
    if(accepted){
      report.interruption=signal.aborted?'Cancelled':String(e.message||'Render interrupted').slice(0,300)
      report.stopped=attempt.stopped=Date.now();report.cancelled=signal.aborted
      await json(dir,'creation',report).catch(()=>{})
    }
    throw e
  }finally{await rm(work,{recursive:true,force:true})}
}
