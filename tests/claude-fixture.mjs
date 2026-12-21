import fs from "node:fs";
import path from "node:path";

// Exercise the executable boundary. No network, real account, or build tools.
export function claudeFixture(dir,{signedIn=true,models,delay=90}={}){
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"claude"),status=path.join(dir,"signed-in");
  const configure=(models,scenario="ok")=>fs.writeFileSync(path.join(dir,"reply.json"),JSON.stringify({models,scenario,delay}));
  configure(models??[
    {value:"default",resolvedModel:"claude-sonnet-5-5",displayName:"Default"},
    {value:"sonnet",resolvedModel:"claude-sonnet-5-5",displayName:"Sonnet",supportsEffort:true,supportedEffortLevels:["high","max"]},
    {value:"fixed",resolvedModel:"claude-fixed",displayName:"Fixed",supportsEffort:false,supportedEffortLevels:["high"]}
  ]);
  if(signedIn)fs.writeFileSync(status,"yes");
  const logFile=path.join(dir,"calls.jsonl");
  fs.writeFileSync(file,"#!"+process.execPath+"\n"+String.raw`
const fs=require("node:fs"),p=require("node:path");
const f=name=>p.join(__dirname,name);
const {models,scenario,delay}=JSON.parse(fs.readFileSync(f("reply.json"),"utf8"));
const args=process.argv.slice(2);
const log=data=>fs.appendFileSync(f("calls.jsonl"),JSON.stringify({args,...data})+"\n");
const send=m=>console.log(JSON.stringify(m));
if(args[0]==="auth"){
  log({});
  if(args[1]==="login")setTimeout(()=>fs.writeFileSync(f("signed-in"),"yes"),delay);
  else{
    const loggedIn=fs.existsSync(f("signed-in"));
    send({loggedIn,email:"should-stay-private@example.invalid"});
    if(!loggedIn)process.exitCode=1;
  }
}else{
  const input=JSON.parse(fs.readFileSync(0,"utf8"));
  log({input});
  if(input.type==="control_request"){
    send({type:"system",subtype:"ui_invalidate"});
    send({type:"control_response",response:{request_id:scenario==="mismatch"?"wrong":input.request_id,
      subtype:"success",response:{models,account:{email:"should-stay-private@example.invalid"}}}});
  }else if(scenario==="wait")setInterval(()=>{},1000);
  else{
    send({type:"system",session_id:"private-id"});
    if(scenario==="tool")send({type:"assistant",message:{content:[{type:"tool_use"}]}});
    if(scenario!=="partial")send({type:"result",subtype:"success",is_error:scenario==="error",permission_denials:[],stop_reason:scenario==="limit"?"max_tokens":"end_turn",
      result:JSON.stringify({files:[{path:"root.bp.toml",text:"test = true"}]})});
  }
}
`,{mode:0o700});
  const log=()=>fs.existsSync(logFile)?fs.readFileSync(logFile,"utf8").trim().split("\n").map(line=>JSON.parse(line)):[];
  return {file,log,configure};
}
