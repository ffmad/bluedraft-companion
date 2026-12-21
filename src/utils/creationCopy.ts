import type {PipelineEvent} from "../types";

// Keep diagnostics accessible on demand, off the main stage. Show only
// basenames even when inspecting a build that came from another computer.
export function diagnostics(raw?:string|null){
  return (raw||"").slice(0,4096)
    .replace(/(?:file:\/\/)?(?:[A-Z]:[\\/]|\/(?:Users|home|private|Volumes|tmp|var|opt|Applications|mnt|root|srv|etc|usr)\/|~\/)(?:[^<>"'\n\r,;|]*[\\/])?/gi,"…/")
    .replace(/(?:[^\s:@/]+:[^\s@/]+@)|(?:bearer\s+[a-z0-9._~-]+)/gi,"…")
    .replace(/\b(?:access_token|api[_-]?key|secret|password|token)\s*[=:]\s*\S+/gi,"[redacted]")
    .trim().slice(0,1600);
}

export function eventDescription(e:PipelineEvent){
  const note=e.errorDetail?.message||e.message||e.task||"";
  if(e.status==="error"){
    if(/TOML parse|parsing blueprint|invalid blueprint/i.test(note))return "Couldn’t read the blueprint";
    if(/collision|intersect|overlap/i.test(note))return "Parts overlap. Check their fit.";
    if(/cancel|interrupted/i.test(note))return "Build stopped";
    return "This step needs attention. See History for details.";
  }
  if(/technicalPassed["']?\s*[:=]\s*false/i.test(note))return "The technical checks need attention";
  if(/visualState\s*[:=]\s*(fail|reject|blocked)/i.test(note))return "The visual review found issues";
  if(/visualState\s*[:=]\s*escalate|visual review pending|awaiting user visual review/i.test(note))
    return /\btechnicalPassed\s*=\s*true/i.test(note)?"Technical checks passed · visual review pending":"Visual review pending";
  if(e.status==="paused")return e.stage===3?"Waiting for your shape review":"Waiting for review";
  if(e.phase==="drawing")return "Tracing the measured contours";
  if(e.stage===5&&e.status==="preview")return "Saved model · checks not recorded";
  if(e.stage===5&&e.status==="done"){
    if(e.producer==="companion-build")return "Ready for your visual review";
    if(/(?:Full check|bluedraft build) PASS/i.test(note))return "Build checks passed · inspect the result";
    return "Model available · open Review for checks";
  }
  if(note.length<=112&&!/[{}\\/=]|[_$]|\.glb|\.sculta|\.toml|\.json\b|bluedraft build|verify-|\bERR\b/i.test(note))
    if(note.trim())return note;
  const completed=e.status==="done";
  return [
    "Preparing the project",
    completed?"Reference ready":"Studying the brief",
    completed?"Dimensions solved":"Checking dimensions",
    completed?"Shape built":"Checking the shape and fit",
    completed?"Surfaces ready":"Checking materials and movement",
    "Checking the finished model"
  ][e.stage]||"Updating the model";
}
