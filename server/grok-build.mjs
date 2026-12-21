import {spawn} from "node:child_process";
import os from "node:os";
import {withAcpSession,requestDesign} from "./acp-client.mjs";

export const grokBuild="Grok Build";
const invalid=()=>Error("Grok Build could not complete this request.");
export function grokEnv(){
  // Use the CLI's own login. Never inherit a shell API key, custom API endpoint,
  // other agent's session, or the project as a working directory.
  return {HOME:os.homedir(),PATH:"/usr/bin:/bin:/usr/sbin:/sbin",TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",NO_COLOR:"1"};
}
function withSession(file,signal,fn){
  return withAcpSession(signal,invalid,cwd=>spawn(file,[
    "--tools","","--permission-mode","dontAsk","--no-subagents","--disable-web-search",
    "--no-memory","--sandbox","enabled","agent","--no-leader","stdio"
  ],{cwd,env:grokEnv(),detached:process.platform!=="win32",stdio:"pipe"}),fn);
}
function levels(options){
  const results=new Map();
  for(const item of options||[]){
    const id=item.value??item.id;
    if(typeof id==="string"&&/^[a-z][a-z0-9_-]{0,23}$/.test(id))
      results.set(id,{id,description:String(item.description||"").slice(0,180)});
  }
  return [...results.values()];
}
export async function grokBuildCatalog(file){
  return withSession(file,AbortSignal.timeout(22000),async session=>{
    const selected=session.current("model");
    const meta=new Map((session.models?.availableModels||[]).map(m=>[m.modelId,m._meta]));
    const rows=session.values("model"),entries=[];
    // The unified client can list hundreds of models. Prefer per-model metadata
    // over switching the session once for every model in the account.
    if(!rows.length||rows.length>1024)throw invalid();
    for(const {value:id,name} of rows){
      const m=meta.get(id);
      let efforts=[],level;
      if(m?.supportsReasoningEffort!==false){
        if(Array.isArray(m?.reasoningEfforts)&&m.reasoningEfforts.length){
          efforts=levels(m.reasoningEfforts);
          level=m.reasoningEffort??m.reasoningEfforts.find(o=>o.default)?.value;
        }else{
          await session.set("model",id);
          efforts=levels(session.values("reasoning_effort"));
          level=session.current("reasoning_effort");
        }
      }
      const defaultEffort=efforts.some(e=>e.id===level)?level:undefined;
      entries.push({id,name,images:session.images&&m?.supportsImages!==false,default:selected===id,efforts,defaultEffort});
    }
    return entries;
  });
}

export function grokBuildSession(file,id,effort,signal,use){
  const controller=new AbortController();
  return withSession(file,AbortSignal.any([signal,controller.signal]),session=>{
    const send=grokBuildSender(file,id,effort,session);
    return use(async(...args)=>{
      const timer=setTimeout(()=>controller.abort(),600000);
      try{return await send(...args)}finally{clearTimeout(timer)}
    });
  });
}
export function grokBuildSender(file,id,effort,pinned){
  return async(instructions,photos,dir,signal,progress)=>{
    const prompt=async session=>{
      await session.set("model",id);
      if(effort!==undefined)await session.set("reasoning_effort",effort);
      const model=session.models?.availableModels?.find(m=>m.modelId===id);
      if(session.current("model")!==id||(effort!==undefined&&session.current("reasoning_effort")!==effort)||
         (photos.length&&model?._meta?.supportsImages===false))throw invalid();
      return requestDesign(session,instructions,photos,dir,progress,grokBuild,invalid);
    };
    return pinned?prompt(pinned):withSession(file,AbortSignal.any([signal,AbortSignal.timeout(600000)]),prompt);
  };
}
