// Process-local switch. An imported project, a prompt or an HTTP parameter
// cannot opt the host into a different ranking experiment.
export function retrievalPolicy(env=process.env){
  const retrievalMode=env.BLUEDRAFT_RETRIEVAL_MODE??"baseline";
  if(!["baseline","typed_two_hop","authorized_ppr"].includes(retrievalMode))
    throw Error("Unsupported BLUEDRAFT_RETRIEVAL_MODE");
  return Object.freeze({retrievalMode});
}
// Preserve the selection even when iteration normalization omits metadata.
// An asset can narrow a request, never relabel another branch as its own.
export function catalogSelection(tags,...sources){
  const selection={};
  for(const key of ["edition","branch"]){
    const explicit=sources.flatMap(s=>[s?.[key],s?.iteration?.[key]]);
    const values=[...explicit,...(Array.isArray(tags)?tags:[]).filter(t=>typeof t==="string"&&t.toLowerCase().startsWith(key+":")).map(t=>t.slice(key.length+1))]
      .filter(x=>typeof x==="string"&&x.trim()).map(x=>x.trim());
    if(values.length)selection[key]=values[0];
  }
  return selection;
}
export function selectedScope(project,requested={}){
  const scopeField=k=>{
    const value=project?.[k]??project?.iteration?.[k];
    if(requested[k]!=null&&(typeof requested[k]!=="string"||requested[k].length>100||!requested[k].trim()))
      throw Object.assign(Error("Invalid project selection"),{status:400});
    if(value&&requested[k]&&value!==requested[k])throw Object.assign(Error("Outside the selected project"),{status:403});
    return value??requested[k]??undefined;
  };
  return {edition:scopeField("edition"),branch:scopeField("branch")};
}
export function searchOptions(cap,requested={}){
  return {...retrievalPolicy(),scope:cap.scope,projectIds:cap.permittedProjectPages,
    excluded:[...cap.deniedPages],discover:cap.discover,...selectedScope(cap.project,requested)};
}

// Hide other Brain methods from the reference planner. Resolve the mode
// at the trusted call site even when using a planner without mode forwarding.
export function plannerReader(brain){
  return {
    get db(){return brain.db},
    get vectors(){return brain.vectors},
    briefForPlan(input){
      const result=brain.briefForPlan({...input,...retrievalPolicy()});
      // A successful build alone cannot establish the user's taste.
      return {...result,assumedDefaults:(result.assumedDefaults??[]).filter(p=>p.confidence==="confirmed_by_user")};
    }
  };
}
