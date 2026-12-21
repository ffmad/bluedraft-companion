import {createOrganicMotionReceipt} from '@bluedraft/brain/motion-rig-memory.mjs'
import {resolvePartMemoryScope} from '../brain-studio-plan.mjs'
import {ok} from './scene-shapes.mjs'

export function assessReadings({result,organic,subject,verification,hash,checks,score}){
  return checks.map(c=>{
    const g=c.ground_fit,d=c.diagnostics,contact=!!g||d.capabilities?.support_chain_count>0||d.contact_window_count>0||['legged','hybrid_legged_winged'].includes(d.capabilities?.locomotion_mode)
    const metrics={max_stance_slip_mps:d.max_stance_slip_mps,max_stance_drift_m:d.max_stance_drift_m,
      max_support_height_err_m:d.max_support_height_err_m,max_gaze_error_deg:Math.max(d.max_gaze_error_deg??0,d.max_displayed_gaze_error_deg??0),unreachable_beat_count:d.unreachable_beat_count,
      ...(verification?.protectedKeys?{prefix_max_drift_m:0}:{})}
    const receipt=createOrganicMotionReceipt({sourceDigest:subject,rigDigest:organic.rig,authoredPivots:organic.authored,requireContactEvidence:contact,
      rigOutput:{schema:result.schema,status:result.status,authored_pivots:organic.authored,diagnostics:{...result.diagnostics,
        skin_stretch:{stretched_area_fraction:c.worst_stretched_area}}},
      performOutput:{schema:'bluedraft.organic-perform.v1',status:'ok',diagnostics:d},roleOverrides:organic.roles,
      captureMetrics:Object.fromEntries(Object.entries(metrics).filter(([,v])=>Number.isFinite(v))),hostMeta:{host:'bluedraft-film',version:'2'}})
    const reasons=[...(receipt.reasons??[])]
    if(organic.uncertain.length)reasons.push('confirm_roles')
    if(!(c.worst_stretched_area<=.005))reasons.push('skin_stretch')
    if(contact&&!g?.passed)reasons.push('contact_unverified')
    if(d.unreachable_beats?.length||metrics.max_gaze_error_deg>12)reasons.push('missed_target')
    // A rigid painted face must travel with the skull throughout the take.
    // Separate facial controls intentionally deform and have their own audit.
    if(result.diagnostics?.head_face?.has_eye_pair && !organic.face?.controls?.length){
      const p=d.painted_face
      if(!p?.has_eye_pair||!(p.witnesses>=3&&p.frames>=2&&p.height_m>0&&Number.isFinite(p.max_rigid_error_m)&&p.max_rigid_error_m>=0&&p.max_rigid_error_m<=.001*p.height_m))
        reasons.push('painted_face_unverified')
    }
    if(d.quat_flips)reasons.push('rotation_discontinuity')
    if(score?.some((b,i)=>(b.gaze_world||b.kind==='look'&&b.target_world)&&(!Number.isFinite(c.events?.[i]?.gaze_error_deg)||!Number.isFinite(d.max_displayed_gaze_error_deg))))reasons.push('gaze_unverified')
    if(c.events?.some(e=>['tap','reach'].includes(e.kind)&&(!e.point||!Number.isFinite(e.error_m)||e.error_m>.012)))reasons.push('reach_unverified')
    return {hash,variant:c.variant,receipt,reasons,verified:!reasons.length&&receipt.certified}
  })
}
export function rememberPacing(host,saved,body){
  const {workspace,edition,branch}=saved.origin
  const identity={...saved.origin,assetId:saved.source}
  const brain=host.brain,api=brain?.motionRig
  ok(api?.savePacingPreference,'Local motion memory is unavailable.')
  if(body.action==='forgetPacing'){
    api.forgetPacingPreferences({identity,scope:'workspace'})
    return {saved:false}
  }
  ok(brain.partMemory?.isEnabled(resolvePartMemoryScope({scope:workspace,edition,branch})),'Enable local memory first.')
  const v=body.take.slice(5)
  const review=saved.evidence?.find(e=>e.variant===v)
  ok(review?.verified&&review.hash===saved.hash&&review.receipt?.certified,'Rehearse and verify this take before saving its pacing.')
  const chosen=saved.score
  const avg=(key,base)=>chosen.reduce((s,b)=>s+(b[key]??base)/base,0)/chosen.length
  const [anticipation,recovery,spring,bounce]=({alert:[.76,.86,1.21,.92],measured:[1.22,1.14,.83,.78],playful:[.92,1.2,1.15,1.28]})[v]
  api.savePacingPreference({identity,preferredVariant:v,consent:{granted:true,scope:'workspace'},receipt:review.receipt,
    pacingStyle:{anticipation_scale:Math.max(.65,Math.min(1.45,anticipation*avg('anticipation',.23))),recovery_scale:Math.max(.65,Math.min(1.45,recovery*avg('recovery',.25))),
      tempo_scale:1/anticipation,spring_scale:spring,bounce_scale:bounce}})
  return {saved:true}
}
