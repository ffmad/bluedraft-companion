// Only call at a measurement boundary. The summary is for display, never authorization.
import {evaluateDiagnosis,DIAGNOSIS_STAGES} from "@bluedraft/brain/diagnosis-order.mjs";

export function witnessed(source_hash,revision,subject_id,observations){
  const checks=observations.map(([index,code,status,reason,part_ids])=>({
    stage:DIAGNOSIS_STAGES[index],code,status:status??"unknown",
    part_ids:part_ids||[subject_id],witness_hash:source_hash,...(reason?{reason}:{})
  }));
  const diagnosis={source_hash,revision,subject_id,checks};
  return {diagnosis,summary:evaluateDiagnosis(diagnosis)};
}

export function diagnosePreview(a){
  const from=(i,key)=>{
    const row=a.controls[key];
    return [i,key,row?.state,row?.reason];
  };
  return witnessed(a.evidence,a.proof.source,"assembly",[
    from(0,"contact"),from(0,"collision_clearance_ok"),from(1,"geometry"),from(1,"mechanics"),
    [1,"verified_source",a.proof.valid&&a.proof.native?"pass":"unknown"],
    // Static native mesh and atlas measurements do not run a deformable solver.
    [2,"static_measurement","not_applicable","Static mesh inspection and native sweep tests only"],
    from(3,"materials"),from(3,"textures")
  ]).summary;
}

// The controlled response rig measures a trace, never the installed object's
// mesh attachment. Its evidence cannot certify an actual assembly.
export function diagnoseFit(domain,stamp,result){
  const {rig,sourceHash,ok}=result;
  const observations=domain==="strap"?[
    [0,"six_sewn_nodes",rig?.steps===270?(rig.maxPinDriftM<=1e-9?"pass":"fail"):"unknown"],
    [1,"longitudinal_rest_lengths",rig?.validRest===true?"pass":"unknown"],
    [2,"projected_fibre_residual",Number.isFinite(rig?.maxFibreStrain)?(rig.maxFibreStrain<=.035?"pass":"fail"):"unknown"]
  ]:[
    [0,"response_mount","not_applicable","Analytic response curve without simulated attachments"],
    [1,"response_topology","not_applicable","No meshed rest state in this observation"],
    [2,"bounded_curve_fit",Number.isFinite(result.candidate)&&!result.uncertain?"pass":"unknown"]
  ];
  observations.push([3,"independent_recording",ok?"pass":"fail"]);
  return witnessed(sourceHash,stamp.revision,stamp.identity.assetId,observations);
}
