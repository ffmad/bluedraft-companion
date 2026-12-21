import {acpTokens} from "./token-usage.mjs";
import {readRefImage} from "./agent-inputs.mjs";
// Private to Companion. The host never grants filesystem, terminal or tool requests.
// Each provider supplies its own sandboxed launch and validates its config before prompting.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {once} from "node:events";

const maxText=4_000_000;
function transport(child,signal,invalid){
  let next=0,pending,sessionId,buffer="",failure,update;
  function write(message){
    if(!child.stdin.destroyed)child.stdin.write(JSON.stringify({jsonrpc:"2.0",...message})+"\n");
  }
  function fail(e=invalid()){
    failure??=e;
    pending?.reject(failure);
    pending=undefined;
  }
  const cancel=()=>{
    if(sessionId)write({method:"session/cancel",params:{sessionId}});
    fail(signal.reason);
  };
  function receive(message){
    const {jsonrpc,method,id,params,result,error}=message;
    if(jsonrpc!=="2.0")return fail();
    if(method){
      if(id!=null){
        // Never allow a host read, edit, terminal or tool request.
        if(method==="session/request_permission")write({id,result:{outcome:{outcome:"cancelled"}}});
        else write({id,error:{code:-32601,message:"Unsupported client method"}});
        return fail();
      }
      if(method==="session/update" && sessionId && params?.sessionId===sessionId)update?.(params.update);
      return;
    }
    if(!pending || id!==pending.id)return;
    if(error||!result)return fail(Object.assign(invalid(),{signedOut:error?.code===-32000}));
    const p=pending;
    pending=undefined;
    p.resolve(result);
  }
  child.stdout.setEncoding("utf8").on("data",s=>{
    if(failure)return;
    buffer+=s;
    if(buffer.length>maxText)return fail();
    try{
      let end;
      while(!failure&&(end=buffer.indexOf("\n"))>=0){
        const line=buffer.slice(0,end).trim();
        buffer=buffer.slice(end+1);
        if(line)receive(JSON.parse(line));
      }
    }catch{fail()}
  });
  child.stderr.resume();
  for(const stream of [child,child.stdin,child.stdout,child.stderr])stream.on("error",()=>fail());
  child.once("close",()=>fail());
  signal.addEventListener("abort",cancel,{once:true});
  return {
    bind(id){sessionId=id},
    listen(fn){update=fn},
    call(method,params){
      signal.throwIfAborted();
      if(failure||pending)throw failure||invalid();
      const id=++next;
      return new Promise((resolve,reject)=>{
        pending={id,resolve,reject};
        write({id,method,params});
      });
    },
    async close(canClose){
      signal.removeEventListener("abort",cancel);
      if(!failure&&sessionId&&canClose)write({id:++next,method:"session/close",params:{sessionId}});
      if(child.exitCode!=null||child.signalCode!=null||!child.pid)return;
      const done=once(child,"close").catch(()=>{});
      child.stdin.end();
      // An unresponsive CLI must not leave its per-session worker behind.
      const kill=setTimeout(()=>{
        try{if(process.platform==="win32")child.kill();else process.kill(-child.pid,"SIGKILL")}catch{}
      },1400);
      await done;
      clearTimeout(kill);
    }
  };
}
function config(options,id){
  return options?.find(c=>c.id===id&&c.type==="select");
}
function choices(option){
  return (option?.options||[]).flatMap(o=>o.options||[o]);
}
export async function withAcpSession(signal,invalid,launch,fn){
  signal.throwIfAborted();
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"bd-acp-"));
  const cwd=path.join(temp,"empty"),profile=path.join(temp,"profile");
  let peer,canClose;
  try{
    fs.mkdirSync(cwd);
    const child=launch(cwd,profile);
    peer=transport(child,signal,invalid);
    const init=await peer.call("initialize",{protocolVersion:1,clientInfo:{name:"bluedraft-companion",version:"1"},clientCapabilities:{}});
    if(init.protocolVersion!==1)throw invalid();
    canClose=!!init.agentCapabilities?.sessionCapabilities?.close;
    const images=init.agentCapabilities?.promptCapabilities?.image===true;
    const {sessionId,configOptions,models}=await peer.call("session/new",{cwd,mcpServers:[]});
    if(typeof sessionId!=="string"||!sessionId||!Array.isArray(configOptions))throw invalid();
    peer.bind(sessionId);
    let options=configOptions;
    const current=id=>config(options,id)?.currentValue;
    const values=id=>choices(config(options,id));
    async function set(configId,value){
      if(!values(configId).some(o=>o.value===value))throw invalid();
      if(current(configId)!==value){
        const changed=await peer.call("session/set_config_option",{sessionId,configId,value});
        options=changed.configOptions;
        if(current(configId)!==value)throw invalid();
      }
    }
    return await fn({images,models,current,values,set,listen:peer.listen,
      prompt:prompt=>peer.call("session/prompt",{sessionId,prompt})});
  }finally{
    await peer?.close(canClose);
    fs.rmSync(temp,{recursive:true,force:true});
  }
}

function attachment(dir,rel,invalid){
  try {
    const {mimeType,data}=readRefImage(dir,rel);
    return {type:"image",mimeType,data:data.toString("base64")};
  }catch{throw invalid()}
}

export async function requestDesign(session,instructions,photos,dir,progress,provider,invalid){
  if(photos.length&&!session.images)throw invalid();
  let output="",started=false;
  session.listen(update=>{
    if(update?.sessionUpdate==="tool_call" || update?.sessionUpdate==="tool_call_update")throw invalid();
    if(update?.sessionUpdate!=="agent_message_chunk"||update.content?.type!=="text")return;
    if(typeof update.content.text!=="string"||output.length+update.content.text.length>maxText)throw invalid();
    if(!started){started=true;progress?.("Receiving the editable design from "+provider)}
    output+=update.content.text;
    progress?.output?.(output.length);
  });
  const parts=[{type:"text",text:instructions}];
  for(const photo of photos)parts.push({type:"text",text:photo},attachment(dir,photo,invalid));
  progress?.("Waiting for "+provider);
  const result=await session.prompt(parts);
  progress?.usage?.(acpTokens(result?.usage));
  if(result.stopReason!=="end_turn"||!output.trim())throw invalid();
  return output.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1");
}
