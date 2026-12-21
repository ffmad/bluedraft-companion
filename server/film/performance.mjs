// The Film model may suggest joint roles and beats. Bindings, source hashes,
// scene-space parents and the playback clock come from the host.
import {rehearse} from './rehearsal.mjs'
import {join} from 'node:path'
import {readFile,copyFile,rename} from 'node:fs/promises'
import {runTool} from '../build-input.mjs'
import {inspectGlbMetadata} from '../sequence-reel.mjs'
import {bounded,object,list,ok,only} from './scene-shapes.mjs'
import {digest} from './compile.mjs'

export function rigSummary(bytes) {
  const g=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)))
  const parents=new Map()
  g.nodes.forEach((n,i)=>n.children?.forEach(j=>parents.set(j,'n'+i)))
  const names=(g.animations||[]).map(a=>a.name)
  const clips=names.filter((n,i)=>typeof n==='string'&&n.trim()&&n.trim()===n&&
    n.length<=160&&names.indexOf(n)===i&&names.lastIndexOf(n)===i)
  // Never forward extras, image bytes or filesystem paths.
  return {clips:clips.slice(0,48),...(g.nodes.length<=128&&!g.nodes.some(n=>n.matrix)?{
    nodes:g.nodes.map((n,i)=>({id:'n'+i,name:String(n.name||'').slice(0,80),
      parent:parents.get(i)??null,translation:n.translation??[0,0,0],rotation:n.rotation??[0,0,0,1]}))
  }:{})}
}

const parentFrames=(id,samples)=>samples.map((row,i)=>{
  const {p,q,scale}=row.get(id)
  return {time_s:i/48,translation:[p.x/1000,p.z/1000,-p.y/1000],rotation:[q.x,q.z,-q.y,q.w],scale:[scale,scale,scale]}
})

export async function preparePerformance(dir,actor,source,samples,seconds,signal,clock,fitSupport=false) {
  const p=actor.performance
  if(p==null)return null
  ok(actor.use,'Select a pinned model before assigning a performance')
  only(p,'clip speed start_s score take locked','performance')
  ok((p.clip!=null)!==(p.score!=null),'Select either an authored clip or a performance score')
  ok(p.locked===undefined||typeof p.locked==='boolean','Expected a performance lock')
  const summary=rigSummary(source)
  const sourceHash=digest(source)
  let clip=p.clip,req
  if(p.score!=null){
    ok(p.speed==null&&p.start_s==null,'Use beat times to direct a new performance')
    const s=p.score
    only(s,'bindings capabilities facing ground_y constraints beats locks clearance_pairs','score')
    ok(summary.nodes,'Use a TRS rig of at most 128 nodes')
    list(s.beats,1,64,'beats')
    if(s.bindings) object(s.bindings)
    if(s.locks)for(const l of list(s.locks,0,64,'locks'))
      ok(['world_contact','local_pose'].includes(l.kind),'Interval locks require a previously recorded take')
    const travel=s.beats.some(b=>['approach','retreat'].includes(b.kind))
    ok(!travel||(!actor.motion?.length&&!Array.isArray(actor.pos?.[0])),
      'Give root travel to either the performance or the scene')
    req={op:'perform',...(fitSupport?{fit_support:true}:{}),duration_s:seconds,fps:48,root_motion_mode:'clip',
      authority:{source_digest:sourceHash,seed:42},rig:{id:actor.id,facing:s.facing??[0,0,1],
        ground_y:s.ground_y??0,constraints:s.constraints??[]},bindings:s.bindings??{},
      capabilities:s.capabilities??{},beats:s.beats,locks:s.locks??[],clearance_pairs:s.clearance_pairs??[],
      parent_motion:parentFrames(actor.id,samples),...(clock?{timing_anchors:clock}:{}),
      sample_times:[...new Set(s.beats.flatMap(b=>[b.start_s,b.end_s]))]}
  }else{
    ok(!Object.hasOwn(p,'take')&&summary.clips.includes(clip),'Unknown or ambiguous clip for '+actor.id)
    const speed=bounded(p.speed??1,.01,100,'speed')
    const start=bounded(p.start_s??0,0,seconds-1/48,'start_s')
    if(speed!==1||start!==0){
      clip='Timed_'+actor.id
      req={op:'retime',clip:p.clip,id:clip,speed,start_s:start,authority:{source_digest:sourceHash}}
    }
  }
  const model='actor_'+actor.id+'.glb'
  let choices,rehearsal
  if(req){
    const original='source_'+actor.id+'.glb'
    await copyFile(join(dir,model),join(dir,original))
    const output='directed_'+actor.id+'.glb'
    const report=JSON.parse(await runTool(process.env.BLUEDRAFT_BIN||'bluedraft',
      ['motion','--model',original,'--out',output],dir,signal,JSON.stringify(req)))
    ok(report.model_digest===digest(await readFile(join(dir,output))),'Performance output changed')
    if(req.op==='perform'){
      if(clock)ok(report.check_scope==='before_retiming'&&report.playback_clock?.length===clock.length&&clock.every((p,i)=>p.every((v,j)=>Math.abs(report.playback_clock[i]?.[j]-v)<1e-10)),'This Bluedraft version cannot revise beat timing')
      const take=report.takes?.find(t=>t.id===(p.take??report.takes[0].id))
      ok(take&&take.checks?.passed===true&&take.lock_report?.passed===true,
        'Unknown take or failed physical or lock checks on '+actor.id)
      if(clock){
        // A faster segment increases an existing foot-slip velocity.
        // Bound the new worst case, including non-primary exported takes.
        const gain=Math.max(...clock.slice(1).map(([a,b],i)=>(a-clock[i][0])/(b-clock[i][1])))
        for(const t of report.takes)if(!p.locked||t===take){
          ok((t.checks.max_stance_slip_mps+.000005)*gain<=.015,'The revised pace would slide a planted foot. Try a smaller change.')
        }
      }
      clip=take.id
      rehearsal=await rehearse(await readFile(join(dir,output)),req,clip)
      choices=[]
      for(const t of report.takes){
        if(t.id!==clip&&p.locked)continue
        const verified=t.id===clip?rehearsal:await rehearse(await readFile(join(dir,output)),req,t.id)
        choices.push({id:t.id,label:t.label,digest:t.take_digest,checks:t.checks,locks:t.lock_report,rehearsal:verified})
      }
    }
    await rename(join(dir,output),join(dir,model))
  }
  const meta=await inspectGlbMetadata(join(dir,model))
  const matches=meta.clips.filter(c=>c.name===clip)
  ok(matches.length===1,'The selected motion is missing or ambiguous')
  return {clip,duration:matches[0].duration_s,sourceHash,derived:!!req,...(choices?{choices,rehearsal}:{})}
}

// Keep the selected channel samplers intact, including cubic tangents, STEP,
// sparse key times, and multi-target weight stride. No mesh round trip here.
export function mergeAction(actor,mapping,clip,selected,id,choices,alternates){
  const actions=actor.getRoot().listAnimations()
  const chosen=actions.filter(a=>a.getName()===selected)
  ok(chosen.length===1,'Unresolved action on '+id)
  const copy=mapping.get(chosen[0])
  const targets=new Set(),original=new Set(copy.listChannels())
  for(const ch of copy.listChannels()){
    const target=ch.getTargetNode()
    ok(target&&ch.getSampler(),'Missing action binding')
    if(!targets.has(target)){
      targets.add(target)
      target.setName(id+'__'+targets.size+'__'+target.getName())
    }
    clip.addSampler(ch.getSampler()).addChannel(ch)
  }
  ok(targets.size,'Empty action')
  for(const action of actions){
    const mapped=mapping.get(action)
    if(action.getName()!==selected&&choices?.some(c=>c.id===action.getName())){
      const channels=mapped.listChannels().slice()
      for(const ch of channels){
        const target=ch.getTargetNode()
        if(!targets.has(target)){
          targets.add(target)
          target.setName(id+'__'+targets.size+'__'+target.getName())
        }
      }
      alternates.push({original,channels,name:id+' / '+action.getName()})
    }
    mapped.dispose()
  }
}

export function publishableModel(model){
  // The editable private source stays on disk. Strip private extras from
  // the public playback copy, including mesh primitives and texture extras.
  const walk=x=>{
    if(!x||typeof x!=='object')return
    if(Object.hasOwn(x,'extras')){
      const raw=x.extras,clean={}
      for(const k of ['partId','bluedraftPartId','socketId','rigNodeId']){
        if(typeof raw?.[k]==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(raw[k]))clean[k]=raw[k]
      }
      if(Array.isArray(raw?.targetNames)&&raw.targetNames.every(n=>typeof n==='string'&&/^[\w .-]{1,96}$/.test(n)))
        clean.targetNames=raw.targetNames
      if(Object.keys(clean).length)x.extras=clean
      else delete x.extras
    }
    for(const [k,v] of Object.entries(x))if(k!=='extras')walk(v)
  }
  walk(model)
  return model
}
