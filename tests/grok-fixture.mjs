// A local ACP peer with the unified CLI's per-model metadata and config IDs.
import fs from "node:fs";
import path from "node:path";

export function grokFixture(root,scenario="ok"){
  const file=path.join(root,"grok"),receipt=file+".jsonl";
  fs.mkdirSync(root,{recursive:true});
  fs.writeFileSync(file,"#!"+process.execPath+"\n("+worker.toString()+")("+JSON.stringify(scenario)+");",{mode:0o700});
  return {file,log:()=>fs.existsSync(receipt)?fs.readFileSync(receipt,"utf8").trim().split("\n").map(JSON.parse):[]};
}

function worker(scenario){
  const fs=require("node:fs"),readline=require("node:readline");
  const sessionId="test",args=process.argv.slice(2);
  const log=msg=>fs.appendFileSync(__filename+".jsonl",JSON.stringify(msg)+"\n");
  const send=msg=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...msg})+"\n");
  if(args[0]==="login"){
    log({args});
    if(args[1]==="--oauth")setTimeout(()=>fs.writeFileSync(__filename+".signed","yes"),250);
    return;
  }
  let model="grok-4.6",effort="high";
  const choices={"grok-4.6":["low","high","xhigh"],"grok-4.5":["medium","high"],"fixed":[]};
  const field=(id,currentValue,values)=>({type:"select",id,currentValue,options:values.map(value=>({value,name:value}))});
  function config(){
    const configOptions=[field("model",model,Object.keys(choices))];
    if(choices[model].length)configOptions.push(field("reasoning_effort",effort,choices[model]));
    return {configOptions};
  }
  const stream=readline.createInterface({input:process.stdin});
  stream.on("line",line=>{
    const {method,id,params,result}=JSON.parse(line),reply=result=>send({id,result});
    if(!method){log({denied:result?.outcome?.outcome});return}
    if(method==="initialize"){
      log({method,args,hasKey:!!process.env.XAI_API_KEY});
      reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true},sessionCapabilities:{close:{}}}});
    }else if(method==="session/new"){
      if((scenario==="login"||scenario==="wait")&&!fs.existsSync(__filename+".signed"))
        return send({id,error:{code:-32000,message:"secret sign-in details"}});
      log({method,empty:fs.readdirSync(params.cwd).length===0&&params.mcpServers.length===0});
      const availableModels=Object.entries(choices).map(([modelId,ids])=>({modelId,_meta:{
        supportsImages:modelId!=="fixed",supportsReasoningEffort:!!ids.length,
        reasoningEffort:"high",reasoningEfforts:ids.map(id=>({value:id}))}}));
      reply({sessionId,models:{availableModels},...config()});
    }else if(method==="session/set_config_option"){
      if(params.configId==="model"&&choices[params.value])model=params.value;
      if(params.configId==="reasoning_effort"&&scenario!=="stale"&&choices[model].includes(params.value))effort=params.value;
      reply(config());
    }else if(method==="session/prompt"){
      log({method,model,effort,brief:params.prompt[0].text,blocks:params.prompt.map(b=>b.type)});
      if(scenario==="wait")return;
      if(scenario==="permission")return send({id:81,method:"session/request_permission",params:{sessionId}});
      send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",
        content:{type:"text",text:'{"files":[{"path":"root.sculta","text":"test"}]}'}}}});
      reply({stopReason:"end_turn"});
    }else if(method==="session/close"||method==="session/cancel"){
      log({method});
      if(method==="session/close")reply({});
    }
  });
}
