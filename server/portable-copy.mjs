// A managed import is always a viewer project. After a separate local
// confirmation, rebuild a *new* model from checked Studio recipes.
import {randomUUID,createHash} from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import {createEditableCopy,inspectEditableCopy} from "./editable-copy.mjs";
import {runTool,nativeBuildTimeoutMs} from "./build-input.mjs";
import {validateFinalModel,finishedInputs} from "./finish-validation.mjs";
import {validateFinish} from "./portable-finish.mjs";
import {nativeOutput} from "./verified-model.mjs";

const digest=b=>createHash("sha256").update(b).digest("hex");
const fail=(status,message)=>{throw Object.assign(Error(message),{status})};
const failure="Bluedraft couldn’t rebuild this copy. The original project is unchanged.";

// The CLI invokes sculta by name. Its source can only have come through
// the restricted parser and host emitter. Also enforce --no-fs in this
// subprocess, including on CLI versions without an option to forward it.
// No imported bytes are interpolated into this fixed launcher.
async function rebuild(bin,dir,tmp,sculta,signal) {
  if(process.platform==="win32")fail(422,"Local copies currently require a Mac or Linux computer.");
  const tools=path.join(tmp,"tools");
  fs.mkdirSync(tools,{mode:0o700});
  fs.writeFileSync(path.join(tools,"sculta"),[
    "#!/bin/sh",
    'case "$1" in',
    '  eval) exec "$BD_SCULTA" "$@" --no-fs ;;',
    '  --version) exec "$BD_SCULTA" --version ;;',
    '  *) exit 2 ;;',
    "esac",""
  ].join("\n"),{mode:0o700,flag:"wx"});
  const env={
    PATH:[tools,...(process.env.PATH||"").split(path.delimiter).filter(p=>path.isAbsolute(p)&&!p.startsWith(dir))].join(path.delimiter),
    BD_SCULTA:sculta,HOME:tmp,TMPDIR:tmp,NO_COLOR:"1",LANG:"en_US.UTF-8",RAYON_NUM_THREADS:"4"
  };
  const report=JSON.parse(await runTool(bin,["build","root.bp.toml","--strict","--native-only","--force","--json"],dir,signal,"",nativeBuildTimeoutMs,env));
  if(!report.final_glb)fail(422,failure);
  report.final_glb=path.relative(dir,path.resolve(dir,report.final_glb));
  const name=nativeOutput(report,fs.readdirSync(dir));
  if(!name || !/^root_(animated|baked)\.glb$/.test(name))fail(422,failure);
  const file=path.join(dir,name);
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.nlink!==1||st.size>48*1024*1024)fail(422,failure);
  const bytes=fs.readFileSync(file);
  validateFinish(bytes);
  const hash=digest(bytes);
  report.gltf=await validateFinalModel(file,signal,hash);
  if(digest(fs.readFileSync(file))!==hash)fail(409,"This build changed. Make a fresh copy.");
  report.portable=finishedInputs(dir,hash);
  fs.writeFileSync(path.join(dir,"build-report.json"),JSON.stringify(report,null,2),{mode:0o600});
  return {model:hash,validation:report.gltf.status};
}

export function portableCopies({find,store,liveDir,bin,refresh}) {
  const token=randomUUID(),jobs=new Map();
  const get=id=>{
    const p=find(id);
    if(!p?.managed||p.archived)fail(409,"Open a saved, imported model first.");
    return p;
  };
  const inspect=id=>{
    const result=inspectEditableCopy(get(id),{store});
    if(!result.eligible)return {eligible:false,code:result.code};
    return {...result,token};
  };
  async function create(id,body,signal) {
    if(!body || body.token!==token || body.consent!==true)fail(403,"Confirm the local copy on this computer.");
    if(!/^[a-f0-9]{64}$/.test(body.revision||"")||typeof body.name!=="string"||!body.name.trim()||body.name.length>86)
      fail(400,"Check the name and reopen the imported project.");
    if(jobs.has(id))fail(409,"This project is already being copied.");
    const project=get(id);
    const controller=new AbortController();
    jobs.set(id,controller);
    try{
      const result=await createEditableCopy({
        project,liveDir,store,consent:true,expectedRevision:body.revision,name:body.name,
        signal:AbortSignal.any([signal,controller.signal]),
        async verifyCopy(...args){
          const verified=await rebuild(bin,...args);
          if(get(id).dir!==project.dir)fail(409,"The project changed. Reopen this import.");
          return verified;
        },
      });
      refresh("bluedraft.meta.json");
      return {id:result.id,displayName:result.displayName,...result.verified};
    }catch(e){
      if(signal.aborted||controller.signal.aborted)fail(409,"Copy cancelled.");
      if(e.code==="revision_mismatch")fail(409,"The project changed. Close and reopen this window.");
      if(e.code==="missing_tool")fail(422,"A required local tool is missing. Open System to check your installation.");
      if(e.code==="ENOSPC")fail(507,"Free some space on this computer, then try again.");
      if(e.status&&e.message===failure)throw e;
      const detail=String(e.message||"").replace(/(?:\/(?:Users|private|var|tmp|Volumes|home)\/[^\s'":,;)]+)/g,"[path]").slice(-340);
      fail(422,failure+(detail?" "+detail:""));
    }finally{jobs.delete(id)}
  }
  return {inspect,create,stop(){for(const controller of jobs.values())controller.abort()}};
}
