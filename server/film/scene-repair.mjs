// Only a measured two-actor distance miss can authorize a coupled pose change.
// This lives for one director session. Rejected trials have no published take.
import {randomUUID} from 'node:crypto'
import {checkRepairScope} from '@bluedraft/brain/continuous-correction.mjs'
import {fingerprint as hash,repairWindow,completeScope} from '../repair-scope.mjs'

const requireMatch=(v,message)=>{if(!v)throw Error(message)}
const defect=f=>Math.max(0,(f.check.min??-1e9)-f.low,f.high-(f.check.max??1e9))
const poseOnly=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite)
function measure(raw,result){
  const {motion,geometry,applied,wind}=result.assembly
  const {scene}=result
  const parts=scene.actors.map(a=>{
    const {id,pos=[0,0,0],...protectedFields}=a
    const model=geometry[id]?.model
    return {id,existence:!!model,pose:hash(pos),shape:model?hash([model,protectedFields]):null,
      finish:hash([scene.materials,applied]),mark:hash([model,a.use,a.parts]),
      timing:hash([a.motion,a.rot,poseOnly(pos)?null:pos])}
  })
  return {parts,
    camera_hash:hash([raw.shots,result.shots.map(s=>[s.start,s.plan.camera])]),
    motion_hash:hash([raw.checks,raw.wind,wind?.subjects.map(s=>s.track),scene.actors.map(a=>[a.id,a.parent,a.motion,a.bands])]),
    cue_hash:hash([scene.sounds,result.timeline]),
    measurement_hash:hash([motion.count,motion.sampleHz,motion.findings.map(f=>f.check),raw.environment,raw.memory])}
}
export function motionRepair(raw,result,revision){
  const {motion,sourceDigest}=result.assembly
  if(motion.failed.length!==1||motion.failed[0].check.kind!=='distance')return null
  const finding=motion.failed[0],ids=[finding.check.actor,finding.check.other].sort()
  const eligible=id=>raw.actors.filter(a=>a.id===id&&poseOnly(a.pos??[0,0,0])).length===1
  if(ids[0]===ids[1]||!ids.every(eligible)||defect(finding)<=.001)return null
  const before=measure(raw,result)
  const context={schema:'bluedraft.repair-scope.v1',defect_id:hash(finding.check),baseline_hash:hash(raw),
    revision:String(revision),witness_hash:hash([sourceDigest,motion,before]),dependency_ids:ids,
    permissions:ids.map(id=>({id,keep_pose:false}))}
  if(!completeScope(before,ids))return null
  const baseline=structuredClone(raw)
  const source=()=>structuredClone(baseline)
  // Moving a parent must not move an unlisted descendant, even with identical local keys.
  const parents=new Set(raw.actors.map(a=>a.parent).filter(Boolean))
  const movable=ids.filter(id=>!parents.has(id))
  if(!movable.length)return null
  let handle=randomUUID()
  return {
    source,
    prompt:()=>({repair:handle,check:finding,receivers:movable,
      instruction:'Use revise with this repair token and patch only the constant pos of these actors in mm. Keep tracks, checks, shots, cues and appearance unchanged.'}),
    begin(action,current,deadline){
      requireMatch(action.tool==='revise'&&action.repair===handle&&hash(current)===context.baseline_hash,
        'Use the current measured distance repair token.')
      handle=randomUUID()
      const time=repairWindow(deadline)
      time('prepare')
      const patch=action.patch
      requireMatch(patch&&Object.keys(patch).length===1&&Array.isArray(patch.actors)&&patch.actors.length&&
        new Set(patch.actors.map(a=>a.id)).size===patch.actors.length&&
        patch.actors.every(a=>movable.includes(a.id)&&Object.keys(a).length===2&&poseOnly(a.pos)),
        'Only constant positions of the measured pair may change.')
      let consumed=false
      return {time,verify(next,trial){
        requireMatch(!consumed,'Consumed repair trial')
        consumed=true
        time('verify')
        const after=measure(next,trial)
        requireMatch(completeScope(after,ids),'Missing verification')
        const scope=checkRepairScope(before,after,context)
        requireMatch(scope.accepted,scope.reason)
        const m=trial.assembly.motion
        const matches=m.findings.filter(f=>hash(f.check)===context.defect_id)
        requireMatch(matches.length===1&&matches[0].passed&&!m.failed.length&&defect(finding)-defect(matches[0])>.001,
          'The measured distance must close without another failed check.')
        time('swap')
        return {revision,before:context.witness_hash,after:hash([trial.assembly.sourceDigest,m,after]),
          defect:context.defect_id,receivers:ids,closed:true}
      }}
    }
  }
}
