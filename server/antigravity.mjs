// The ACP transport is private to the host. Every listing and turn has an
// empty workspace and an isolated CLI profile. Only the selected inputs are sent.
import {spawn} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {withAcpSession,requestDesign} from "./acp-client.mjs";

export const antigravity="Antigravity";
export function agyEnv(){
  // Do not accidentally elect API key billing, pass a parent agent's credentials
  // or resolve executables from a project.
  return {HOME:os.homedir(),PATH:"/usr/bin:/bin:/usr/sbin:/sbin",TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",NO_COLOR:"1"};
}
const invalid=()=>Error("Antigravity could not complete this request.");
function withSession(file,signal,fn){
  return withAcpSession(signal,invalid,(cwd,profile)=>{
    const settings=path.join(profile,"antigravity-cli");
    fs.mkdirSync(settings,{recursive:true});
    fs.writeFileSync(path.join(settings,"settings.json"),JSON.stringify({
      toolPermission:"request-review",allowNonWorkspaceAccess:false,
      permissions:{deny:["command(*)","unsandboxed(*)","read_file(*)","write_file(*)","read_url(*)","execute_url(*)","download_url(*)","mcp(*)"]}
    }),{mode:0o600});
    return spawn(file,["acp","--process-per-session","--sandbox","--disable-telemetry",
      "--include-default-customizations=false","--gemini-dir",profile],
      {cwd,detached:process.platform!=="win32",env:agyEnv(),stdio:"pipe"});
  },fn);
}

// Ask the worker for each model's own choices. This also covers providers with
// fixed effort and future model slugs without parsing human-readable CLI output.
function thoughtLevels(values){
  const levels=values("thought_level").filter(o=>typeof o.value==="string"&&/^[a-z][a-z0-9_-]{0,23}$/i.test(o.value));
  if(levels.length===1&&levels[0].value.toLowerCase()==="none")return [];
  return levels;
}
export async function antigravityCatalog(file){
  return withSession(file,AbortSignal.timeout(20000),async ({images,current,values,set})=>{
    const selected=current("model"), entries=[];
    const models=values("model");
    if(!models.length||models.length>128)throw invalid();
    for(const {value:id,name} of models){
      await set("model",id);
      const efforts=thoughtLevels(values).map(o=>({id:o.value.toLowerCase()}));
      const level=current("thought_level")?.toLowerCase();
      if(efforts.length&&!efforts.some(e=>e.id===level))throw invalid();
      entries.push({id,name,images,default:selected===id,efforts,defaultEffort:efforts.length?level:undefined});
    }
    return entries;
  });
}

export function antigravitySession(file,id,effort,signal,use){
  const controller=new AbortController();
  return withSession(file,AbortSignal.any([signal,controller.signal]),session=>{
    const send=antigravitySender(file,id,effort,session);
    return use(async(...args)=>{
      const timer=setTimeout(()=>controller.abort(),600000);
      try{return await send(...args)}finally{clearTimeout(timer)}
    });
  });
}
export function antigravitySender(file,id,effort,pinned){
  return async(instructions,photos,dir,signal,progress)=>{
    const prompt=async session=>{
      if(photos.length&&!session.images)throw invalid();
      await session.set("mode","default");
      await session.set("model",id);
      const options=thoughtLevels(session.values);
      const selected=options.find(o=>o.value.toLowerCase()===effort);
      if(effort!==undefined){
        if(!selected)throw invalid();
        await session.set("thought_level",selected.value);
      }else if(options.length||!["none",""].includes((session.current("thought_level")??"").toLowerCase()))throw invalid();
      if(session.current("mode")!=="default"||session.current("model")!==id||
         (selected&&session.current("thought_level")!==selected.value))throw invalid();
      return requestDesign(session,instructions,photos,dir,progress,antigravity,invalid);
    };
    return pinned?prompt(pinned):withSession(file,AbortSignal.any([signal,AbortSignal.timeout(600000)]),prompt);
  };
}
