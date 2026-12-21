// Only counts and bounded tone samples derived from local tool receipts are public. Do not expose
// prompt text, chain of thought, partial JSON, private notes or file paths.
// Classify locally. Only these fixed topics can appear in the UI. Do not
// surface compiler messages, part identifiers or untrusted project strings.
function correctionTopic(problem){
  if(typeof problem!=="string")return;
  const message=problem.slice(0,260);
  for(const [code,pattern] of [
    ["connections",/floating_parts|detached component|disconnected component|unsupported part/i],
    ["movement",/sweep|joint_collision|sequence_collision|kinematic|collid|interpenetrat/i],
    ["surface",/opaque_glass|metallic|roughness|reflectance|material class|calibrat/i],
    ["complexity",/draw.calls|budget.tris|budget.materials|budget_vram/i],
    ["texture",/texture|texel|atlas|UV[ _-]/i],
    ["geometry",/watertight|non.manifold|self.intersect|bevel|zero.area|degenerate|z_fight|dfm_thin_wall/i],
    ["dimensions",/blueprint_drift|sync \[\[parts|constraint|out.of.bounds|dimension|envelope/i],
    ["source",/named solid|static Sculta|invalid_blueprint|native_only|parse error|undefined variable|expected token|macro expansion|syntax error|unknown function|invalid expression/i],
    ["preview",/jolteon|occluded|render failed|render timed out|rendering the preview/i]
  ])if(pattern.test(message))return code;
}
export function publicStudioProgress(job){
  if(job.workflow!=="studio")return;
  if(!Array.isArray(job.audit))return job.activity;
  const phases={clay:0,finish:0};
  const counts={photos:0,details:0,corrections:0,clay:0,finish:0,measured:0,studies:0};
  let current,last;
  const actions=[];
  const seen=new Set();
  const samples=[];
  for(const entry of job.audit){
    switch(entry.tool){
      case "provider":{
        const phase=entry.phase==="finish"?"finish":"clay";
        phases[phase]++;
        current={phase,review:!!entry.render,vision:!!entry.vision};
        if(entry.status===undefined&&job.state==="running"){
          current.active=true;
          if(Number.isFinite(entry.startedMs))current.since=entry.startedMs;
          if(Number.isSafeInteger(entry.textChars)&&entry.textChars>0)current.characters=entry.textChars;
        }
        last={call:phases[phase],phase,result:current.active?"waiting":entry.status==="received"?"received":"interrupted"};
        if(Number.isSafeInteger(entry.elapsedMs))last.elapsedMs=entry.elapsedMs;
        actions.push(last);
        break;
      }
      case "sample_photo":{
        if(!Number.isInteger(entry.photo))break;
        seen.add(entry.photo);
        const grid=entry.study;
        if(samples.length<4&&typeof grid?.hash==="string"&&/^[a-f0-9]{64}$/.test(grid.hash)&&
           Array.isArray(grid.median)&&grid.median.length===9&&
           grid.median.every(row=>row===null||Array.isArray(row)&&row.length===3&&
             row.every(n=>Number.isInteger(n)&&n>=0&&n<=255))){
          samples.push({hash:grid.hash,median:grid.median});
        }
        break;
      }
      case "photo_crop":counts.details++;break;
      case "sculta.measure":counts.measured=Math.max(0,Number(entry.count)||0);break;
      case "skill.selection":counts.studies=entry.studies?.length||0;break;
      case "jolteon.clay":counts.clay++;if(last)last.result="clay";break;
      case "jolteon.finish":counts.finish++;if(last)last.result="finish";break;
      case "correction":{
        counts.corrections++;
        if(last){
          last.result="correction";
          const topic=correctionTopic(entry.problem);
          if(topic)last.topic=topic;
        }
        break;
      }
      case "review":if(last)last.result="review";break;
      case "pause":case "continue":case "resume":last=undefined;current=undefined;break;
    }
  }
  counts.photos=seen.size;
  return {phases,counts,current,...(samples.length?{samples}:{}),actions:actions.slice(-32)};
}
