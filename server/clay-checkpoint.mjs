// Private restart checkpoints. A project, exported archive or HTTP client can
// never supply the snapshot, its path, a command, or a provider credential.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {isAuthorFile,isArtFile,localFile} from "./agent-source.mjs";
import {studioAllowance} from "../packages/project-runtime/studio-budget.mjs";

const sha=data=>createHash("sha256").update(data).digest("hex");
const check=ok=>{
  if(!ok)throw Object.assign(Error("This clay checkpoint changed. Your project is safe. Start a new build to continue."),{status:409});
};
const schema="bluedraft.local-clay.v1";
const savedFields=[
  // The original scope and reconciled rules are part of the clay proof.
  // Never store provider sessions, raw segmentation arrays or embeddings here.
  "referenceScopeHash","brainPlan","brainPlanOrigin","brainPlanSummary","brainReceipt",
  "referenceEvidence","referenceLine","acceptedFit","id","parent","mode","root","workflow","callLimit","turn","audit","priorUsage","selectedMemory",
  "modelId","modelName","effort","provider","newIteration","source","exact","startedAt",
  "runId","brief","request","inputs","preview","reviewHash","templateHash","generatedArt",
  "atLimit","finishPaused","focus","revisionFacts","finishLock","originalFinish","guidanceKey","undoKeys","sourceHistory","protectionOptions","clayEvidence","finishEvidence","pendingOutcomes","parentEvidence","parentFinish"
];

export function clayCheckpoints(folder) {
  const slot=(id,key)=>{
    check(typeof key==="string" && /^[a-f0-9]{64}$/.test(key));
    return path.join(folder,sha(id)+"-"+key+".clay");
  };
  function remove(id,key){
    if(key)fs.rmSync(slot(id,key),{force:true,recursive:true});
  }
  function save(job) {
    // Recompile from the same editable sources. No provider process, private
    // key, environment, third-party adapter or transient model reply is saved.
    const dir=fs.mkdtempSync(path.join(folder,"draft-"));
    try {
      const state=Object.fromEntries(savedFields.map(k=>[k,job[k]]));
      if(job.brainPlanOrigin!=="reference-manifest"){
        delete state.brainPlan;delete state.brainPlanOrigin;delete state.brainPlanSummary;delete state.brainReceipt;
      }
      const files=[];
      for(const rel of fs.readdirSync(job.work,{recursive:true}).sort()){
        if(rel.startsWith(".")||rel.endsWith("solved_params.sculta"))continue;
        if(!job.assets.has(rel)&&rel!==job.preview&&rel!=="blueprint.json"&&rel!=="look.bdlook.json"
          &&!job.generatedArt?.includes(rel)&&!isAuthorFile(rel)&&!isArtFile(rel))continue;
        const data=fs.readFileSync(localFile(job.work,rel));
        fs.writeFileSync(path.join(dir,String(files.length)),data,{flag:"wx",mode:0o600});
        files.push([rel,sha(data)]);
      }
      check(files.some(([rel,sum])=>rel===job.preview&&sum===job.reviewHash));
      check(files.some(([rel])=>rel===job.root));
      const payload=JSON.stringify({schema,state,assets:[...job.assets],existing:[...job.existing],files});
      fs.writeFileSync(path.join(dir,"checkpoint.json"),payload,{flag:"wx",mode:0o600});
      const key=sha(payload);
      if(!fs.existsSync(slot(job.id,key)))fs.renameSync(dir,slot(job.id,key));
      return key;
    }finally{fs.rmSync(dir,{force:true,recursive:true})}
  }
  function load(receipt,project,current=receipt){
    const dir=slot(project.id,receipt.checkpoint);
    check(fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory());
    const payload=fs.readFileSync(localFile(dir,"checkpoint.json"));
    check(sha(payload)===receipt.checkpoint);
    const {schema:version,state,assets,existing,files}=JSON.parse(payload);
    check(version===schema&&state.id===project.id&&state.runId===receipt.runId);
    if(state.workflow==="studio")studioAllowance(state.callLimit);
    const work=fs.mkdtempSync(path.join(os.tmpdir(),"bd-session-"));
    try{
      files.forEach(([rel,sum],i)=>{
        const data=fs.readFileSync(localFile(dir,String(i)));
        check(sha(data)===sum);
        const dest=localFile(work,rel);
        fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
        fs.writeFileSync(dest,data,{flag:"wx",mode:0o600});
      });
      // Validate the visible revision, then require the exact parent link.
      let visible=state,expected=files.find(([name])=>name==="blueprint.json")?.[1];
      if(current.checkpoint!==receipt.checkpoint){
        const bytes=fs.readFileSync(localFile(slot(project.id,current.checkpoint),"checkpoint.json"));
        check(sha(bytes)===current.checkpoint);
        const manifest=JSON.parse(bytes);
        visible=manifest.state;
        check(visible.runId===state.runId&&visible.id===state.id&&visible.inputs===state.inputs&&
          visible.undoKeys?.at(-1)===receipt.checkpoint);
        expected=manifest.files.find(([name])=>name==="blueprint.json")?.[1];
      }
      check(sha(fs.readFileSync(localFile(project.dir,visible.preview)))===visible.reviewHash);
      check(sha(fs.readFileSync(localFile(work,state.preview)))===state.reviewHash);
      check(sha(fs.readFileSync(localFile(project.dir,"blueprint.json")))===
        expected);
      return {...state,work,assets:new Set(assets),existing:new Set(existing),
        dir:project.dir,checkpoint:receipt.checkpoint,controller:new AbortController(),
        state:"clay",stage:3,restored:true};
    }catch(e){
      fs.rmSync(work,{force:true,recursive:true});
      throw e;
    }
  }
  return {save,load,remove};
}
