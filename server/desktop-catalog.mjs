// Mac-only discovery. Never resolve a command from a renderer, project or shell profile.
import fs from "node:fs";
import {codexEnv} from "./agent-inputs.mjs";
import os from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify,stripVTControlCharacters} from "node:util";

import {claudeCode,claudeCatalog,claudeEnv} from "./claude-code.mjs";
import {antigravity,antigravityCatalog} from "./antigravity.mjs";

import {grokBuild,grokBuildCatalog} from "./grok-build.mjs";
import {grokLauncher} from "./grok-install.mjs";

const exec=promisify(execFile);
export function findDesktopTools(home=os.homedir()){
  const found={};
  const roots=[path.join(home,".local/bin"),"/opt/homebrew/bin","/usr/local/bin"];
  const grokRoots=[path.join(home,".grok/bin"),...roots];
  function executable(file){
    try{
      fs.accessSync(file,fs.constants.X_OK);
      if(fs.statSync(file).isFile())return fs.realpathSync(file);
    }catch{/* absent */}
  }
  // The official unified installer can point grok, agent and cursor-agent
  // at the same agent-host. Never show those aliases as separate clients.
  const unified=target=>/^agent-host(?:-\d+\.\d+\.\d+-(?:macos|linux)-[\w-]+)?$/.test(path.basename(target));
  for(const file of grokRoots.flatMap(root=>["grok","agent-host"].map(cmd=>path.join(root,cmd)))){
    const target=executable(file);
    if(!target)continue;
    if(unified(target))found[grokBuild]??=file;
    else if(path.basename(file)==="grok")found.Grok??=file;
  }
  const managed=grokLauncher(home);
  if(!found[grokBuild]&&executable(managed))found[grokBuild]=managed;
  for(const [name,command] of [[antigravity,"agy"],[claudeCode,"claude"],["Cursor Agent","cursor-agent"]]){
    for(const root of roots){
      const file=path.join(root,command),target=executable(file);
      if(!target)continue;
      if(name==="Cursor Agent"&&unified(target)){
        found[grokBuild]??=file;
        continue;
      }
      found[name]=file;
      break;
    }
  }
  return found;
}
export async function probe(file,...args){
  // No stdin and a bounded wait, including for a CLI that needs its account renewed.
  const child=exec(file,args,{cwd:os.homedir(),timeout:8500,killSignal:"SIGKILL",maxBuffer:8*1024*1024,
    env:args[0]==="auth"?claudeEnv():args[0]==="debug"||args[0]==="login"?codexEnv():{...process.env,NO_COLOR:"1"}});
  child.child.stdin.on("error",()=>{});
  child.child.stdin.end();
  try{return stripVTControlCharacters((await child).stdout).trim()}
  catch(e){if(e.code===1 && args[0]==="auth" && e.stdout)return e.stdout;return null}
}
function json(file){
  try{return JSON.parse(fs.readFileSync(file,"utf8"))}catch{return null}
}
// Only expose levels advertised for this model. Provider prose stays out of CLI arguments.
function reasoning(levels,preferred,fallback){
  const options=new Map();
  for(const item of levels||[]){
    const id=item.effort??item.id;
    if(typeof id!=="string"||!/^[a-z][a-z0-9_-]{0,23}$/.test(id))continue;
    const description=String(item.description||item.tooltip?.content||"").slice(0,180);
    options.set(id,{id,description});
  }
  const defaultEffort=[preferred,fallback].find(level=>options.has(level));
  return {efforts:[...options.values()],defaultEffort};
}
export function codexCatalog(raw,home=process.env.CODEX_HOME||path.join(os.homedir(),".codex")){
  const data=raw?JSON.parse(raw):json(path.join(home,"models_cache.json"));
  let preferred,effort;
  try{
    const config=fs.readFileSync(path.join(home,"config.toml"),"utf8").split(/^\s*\[/m)[0];
    preferred=config.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1];
    effort=config.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m)?.[1];
  }catch{}
  return (data?.models||[]).filter(m=>m.visibility==="list").map(m=>({
    id:m.slug,name:(m.display_name||m.slug).replace(/^gpt-(\d+(?:\.\d+)?)-astra$/i,"Astra $1"),
    images:m.input_modalities?.includes("image")===true,default:m.slug===preferred,
    ...reasoning(m.supported_reasoning_levels,effort,m.default_reasoning_level)
  }));
}
export function cursorCatalog(raw){
  return raw.split(/\r?\n/).flatMap(line=>{
    const m=line.trim().match(/^(\S+)\s+-\s+(.+)$/);
    if(!m)return [];
    const variant=m[1].match(/^(.+)-(minimal|low|medium|high|xhigh|max|ultra)(-fast)?$/);
    return [{id:m[1],name:m[2].replace(/\s+\(default\)$/i,""),default:/\(default\)$/i.test(m[2]),images:false,
      ...(variant?{variantGroup:variant[1]+(variant[3]||""),variantEffort:variant[2]}:{})}];
  });
}
export function grokCatalog(raw){
  return raw.split(/\r?\n/).flatMap(line=>{
    const m=line.trim().match(/^([*-])\s+(grok-\S+)(?:\s|$)/);
    return m?[{id:m[2],name:m[2].replace(/^grok-/,"Grok "),default:m[1]==="*",images:false}]:[];
  });
}
// https://ai.google.dev/gemini-api/docs/thinking#thinking-levels
// The account listing gates availability. Only allow documented levels for
// the exact generateContent model. Leave new or budget-only models on Auto.
const geminiLevels=new Map([
  ["gemini-4-neon","high low medium xhigh"],["gemini-4-hydrogen","high low medium xhigh"],
  ["gemini-4-carbon","medium low high"],["gemini-3.8-flash","medium low high"],
  ["gemini-3.6-flash","medium minimal low high"],["gemini-3.5-flash-lite","minimal low medium high"],
  ["gemini-3.1-pro-preview","high low medium"],["gemini-3.1-flash-lite","minimal low medium high"],
  ["gemini-3-flash-preview","high minimal low medium"],["gemini-3-pro-preview","high low"]
]);
async function geminiCatalog(key,request){
  const models=[];
  const signal=AbortSignal.timeout(8000);
  let page="";
  for(let round=0;round<5;round++){
    const u=new URL("https://generativelanguage.googleapis.com/v1beta/models");
    u.searchParams.set("pageSize","100");
    if(page)u.searchParams.set("pageToken",page);
    const response=await request(u,{headers:{"x-goog-api-key":key},signal,redirect:"error"});
    if(!response.ok)throw Error("catalog");
    const data=await response.json();
    for(const m of data.models||[]){
      if(!m.supportedGenerationMethods?.includes("generateContent") || !/^models\/gemini-/i.test(m.name)
        || /(?:audio|tts|image|nano-banana|robotics|computer-use|embedding|live|deep-research)/i.test(m.name))continue;
      const id=m.name.slice(7);
      const levels=geminiLevels.get(id)?.split(" ")??[];
      const efforts=["minimal","low","medium","high","xhigh"].filter(k=>levels.includes(k)).map(id=>({id}));
      models.push({id,name:m.displayName,images:true,efforts,defaultEffort:levels[0]});
    }
    page=data.nextPageToken;
    if(!page)break;
  }
  return models;
}

// Only the returned, reduced entries can reach the picker. Never expose CLI output or account metadata.
export async function readCatalog(provider,{file,key,run=probe,request=fetch,home=os.homedir()}){
  let entries=[],cached=false;
  const signedOut={state:"signedOut",models:[]},unavailable={state:"unavailable",models:[]};
  try{
    switch(provider){
      case grokBuild:
      case antigravity:{
        if(!file)return {state:"missing",models:[]};
        try{entries=await (provider===grokBuild?grokBuildCatalog:antigravityCatalog)(file)}
        catch(e){return e.signedOut?signedOut:unavailable}
        break;
      }
      case "Codex":{
        if(!file)return unavailable;
        if(await run(file,"login","status")===null)return signedOut;
        const raw=await run(file,"debug","models");
        entries=codexCatalog(raw,process.env.CODEX_HOME||path.join(home,".codex"));
        cached=!raw;
        break;
      }
      case claudeCode:{
        if(!file)return {state:"missing",models:[]};
        const status=await run(file,"auth","status","--json");
        if(!status)return unavailable;
        const {loggedIn}=JSON.parse(status);
        if(loggedIn!==true)return loggedIn===false?signedOut:unavailable;
        entries=await claudeCatalog(file);
        break;
      }
      case "Cursor Agent":{
        const status=await run(file,"status");
        if(!status||/not (logged in|authenticated)|logged out/i.test(status)||!/logged in|authenticated/i.test(status))return signedOut;
        entries=cursorCatalog((await run(file,"models"))||"");
        break;
      }
      case "Grok":{
        const raw=await run(file,"models");
        if(!raw)return unavailable;
        if(/not authenticated|not logged in|please log in/i.test(raw))return signedOut;
        entries=grokCatalog(raw);
        break;
      }
      case "Gemini":{
        if(!key)return signedOut;
        entries=await geminiCatalog(key,request);
        break;
      }
      default:return unavailable;
    }
    const unique=new Map();
    for(const entry of entries){
      if(typeof entry.id!=="string"||!(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,115}$/).test(entry.id))continue;
      const name=String(entry.name||entry.id).replace(/[\x00-\x1F\x7F]/g," ").slice(0,96);
      if(!unique.has(entry.id))unique.set(entry.id,{id:entry.id,name,provider,label:provider+" · "+name,
        images:entry.images===true,default:entry.default===true,connected:true,
        efforts:entry.efforts||[],defaultEffort:entry.defaultEffort,
        ...(entry.variantGroup?{variantGroup:entry.variantGroup,variantEffort:entry.variantEffort}:{})});
    }
    const models=[...unique.values()];
    return models.length?{state:"ready",models,cached}:unavailable;
  }catch{return unavailable}
}
