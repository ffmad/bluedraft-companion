import {claudeTokens,claudeUsage} from "./token-usage.mjs";
import {streamSession} from "./studio-session.mjs";
import {readRefImage} from "./agent-inputs.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {runTool} from "./build-input.mjs";

export const claudeCode="Claude Code";
// Use the client's own account, never a parent shell's API key, IDE token,
// project-specific environment, alternate endpoint or custom executable path.
export function claudeEnv(){
  return {HOME:os.homedir(),TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",NO_COLOR:"1",
    PATH:["/usr/bin","/bin","/usr/sbin","/sbin",path.dirname(process.execPath),"/opt/homebrew/bin","/usr/local/bin"].join(":"),
    DISABLE_AUTOUPDATER:"1",DISABLE_TELEMETRY:"1"};
}
const args=["--print","--verbose","--input-format","stream-json","--output-format","stream-json",
  "--no-session-persistence","--safe-mode","--tools","","--strict-mcp-config","--disable-slash-commands",
  "--settings",'{"disableAllHooks":true}',"--permission-mode","dontAsk"];

async function exchange(file,options,message,signal,timeout){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-claude-"));
  try{
    const text=await runTool(file,[...args,...options],dir,signal,JSON.stringify(message)+"\n",timeout,claudeEnv());
    return text.split("\n").filter(line=>line.trim()).map(line=>JSON.parse(line));
  }catch{
    signal.throwIfAborted();
    throw Error("Claude Code could not complete this request.");
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}

function modelName(m,id){
  const parts=/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if(parts)return parts[1][0].toUpperCase()+parts[1].slice(1)+" "+parts.slice(2).filter(Boolean).join(".");
  return m.displayName||id;
}

// SDK initialization only. Never issue a user turn to enumerate models. Take
// both identity and effort choices from this response, even when an older
// per-account cache or a previous selection disagrees.
export async function claudeCatalog(file){
  const request_id="companion-models";
  const events=await exchange(file,[],{type:"control_request",request_id,request:{subtype:"initialize"}},
    AbortSignal.timeout(18000),15000);
  const replies=events.filter(m=>m.type==="control_response"&&m.response?.request_id===request_id);
  const response=replies[0]?.response;
  if(replies.length!==1||response?.subtype!=="success"||!Array.isArray(response.response?.models))return [];
  const catalog=new Map();
  for(const m of response.response.models){
    const id=m?.resolvedModel||m?.value;
    if(typeof id!=="string"||id==="default")continue;
    const isDefault=m.value==="default"||m.isDefault===true;
    const previous=catalog.get(id);
    if(previous&&m.value==="default"){previous.default=true;continue}
    const levels=m.supportsEffort!==false&&Array.isArray(m.supportedEffortLevels)?m.supportedEffortLevels:[];
    const efforts=[...new Set(levels)].filter(level=>typeof level==="string"&&/^[a-z][a-z0-9_-]{0,23}$/.test(level)).map(id=>({id}));
    const defaultEffort=efforts.find(e=>e.id===m.defaultEffortLevel)?.id;
    catalog.set(id,{id,name:modelName(m,id),default:isDefault||!!previous?.default,efforts,defaultEffort,
      images:m.supportsImages??m.supportsImageInput??id.startsWith("claude-")});
  }
  return [...catalog.values()];
}

export function claudeSession(file,id,effort,signal,use){
  const options=["--model",id,...(effort?["--effort",effort]:[])];
  return streamSession(file,[...args,"--include-partial-messages",...options],claudeEnv(),signal,exchangeMessage=>
    use(claudeSender(file,id,effort,exchangeMessage)));
}
export function claudeSender(file,id,effort,exchangeMessage){
  return async(instructions,photos,dir,signal,progress)=>{
    const options=["--model",id,...(effort?["--effort",effort]:[])];
    const content=[{type:"text",text:instructions}];
    for(const rel of photos){
      const {mimeType,data}=readRefImage(dir,rel);
      content.push({type:"text",text:rel},{type:"image",source:{type:"base64",media_type:mimeType,data:data.toString("base64")}});
    }
    progress?.("Waiting for Claude Code");
    const message={type:"user",message:{role:"user",content}};
    const events=exchangeMessage?await exchangeMessage(message,progress?.output):await exchange(file,options,message,signal,600000);
    const results=events.filter(event=>event.type==="result");
    const result=results[0];
    progress?.usage?.(claudeTokens(events),claudeUsage(events));
    if(results.length!==1||result.subtype!=="success"||result.is_error!==false||
      (result.stop_reason!=null&&result.stop_reason!=="end_turn")||result.permission_denials?.length||
      typeof result.result!=="string"||!result.result.trim()||
      events.some(e=>e.type==="control_request"||e.message?.content?.some?.(block=>block.type==="tool_use")))
      throw Error("Claude Code did not return a complete design.");
    return result.result.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1");
  };
}
