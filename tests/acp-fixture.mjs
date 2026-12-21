// Local subprocess stand-in. No account, model request or network access.
import fs from "node:fs";
import path from "node:path";

export function fixture(root,scenario="ok"){
  const file=path.join(root,"agy"),receipt=file+".jsonl";
  fs.writeFileSync(file,"#!"+process.execPath+"\n("+mock.toString()+")("+JSON.stringify(scenario)+");",{mode:0o700});
  return {file,log:()=>fs.existsSync(receipt)?fs.readFileSync(receipt,"utf8").trim().split("\n").map(s=>JSON.parse(s)):[]};
}
function mock(scenario){
  const fs=require("node:fs"), readline=require("node:readline");
  const write=msg=>process.stdout.write(JSON.stringify({jsonrpc:"2.0",...msg})+"\n");
  const log=msg=>fs.appendFileSync(__filename+".jsonl",JSON.stringify(msg)+"\n");
  const sessionId="tmp";
  let model="new-model",effort="high",mode="auto";
  const field=(id,currentValue,values)=>({id,type:"select",currentValue,options:values.map(value=>({value,name:value}))});
  function config(){
    const options=[field("mode",mode,["default","auto"]),field("model",model,["new-model","fixed"])];
    if(model!=="fixed")options.push(field("thought_level",effort,["medium","high"]));
    else if(scenario==="capitalized")options.push(field("thought_level","None",["None"]));
    return {configOptions:options};
  }
  const update=(kind,text,session=sessionId)=>write({method:"session/update",params:{sessionId:session,
    update:{sessionUpdate:kind,content:{type:"text",text}}}});
  const stream=readline.createInterface({input:process.stdin});
  stream.on("line",line=>{
    const {method,id,params,result}=JSON.parse(line);
    const reply=data=>write({id,result:data});
    if(!method){log({denied:result?.outcome?.outcome});return}
    if(method==="initialize"){
      log({method,flags:process.argv.slice(2,6),hasKey:!!process.env.GEMINI_API_KEY});
      reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:scenario!=="text"},
        sessionCapabilities:{close:{}}}});
    }
    if(method==="session/new"){
      if(scenario==="auth")return write({id,error:{code:-32000,message:"do not leak"}});
      log({method,empty:fs.readdirSync(params.cwd).length===0&&params.mcpServers.length===0});
      reply({sessionId,...config()});
    }
    if(method==="session/set_config_option"){
      if(params.configId==="model")model=params.value;
      if(params.configId==="mode")mode=params.value;
      if(params.configId==="thought_level"&&scenario!=="stale")effort=params.value;
      reply(config());
    }
    if(method==="session/prompt"){
      log({method,model,mode,effort,blocks:params.prompt.map(b=>b.type),media:params.prompt.filter(b=>b.type==="image").map(b=>[b.mimeType,b.data.length]),brief:params.prompt[0].text});
      if(scenario==="permission")return write({id:81,method:"session/request_permission",params:{sessionId}});
      if(scenario==="wait")return;
      update("agent_thought_chunk","private");
      update("agent_message_chunk","other","not-this-run");
      update("agent_message_chunk",'{"files":[');
      update("agent_message_chunk",'{"path":"root.sculta","text":"unit test"}]}');
      reply({stopReason:scenario==="partial"?"max_tokens":"end_turn"});
    }
    if(method==="session/cancel"||method==="session/close")log({method});
    if(method==="session/close")reply({});
  });
}
