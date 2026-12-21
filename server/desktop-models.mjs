import {geminiTokens} from "./token-usage.mjs";
import {codexSession} from "./studio-session.mjs";
import {readRefImage} from "./agent-inputs.mjs";
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {runTool} from "./build-input.mjs";
import {grokBuild,grokBuildSession,grokBuildSender,grokEnv} from "./grok-build.mjs";
import {grokInstallVersion,installGrok} from "./grok-install.mjs";
import {readCatalog} from "./desktop-catalog.mjs";
import {antigravity,antigravitySession,antigravitySender,agyEnv} from "./antigravity.mjs";
import {claudeCode,claudeEnv,claudeSession,claudeSender} from "./claude-code.mjs";
import {claudeInstallVersion,installClaude,nativeUpgrade,upgradeClaude} from "./claude-install.mjs";
import {agyInstallVersion,installAgy} from "./antigravity-install.mjs";
import {createModelAvailability} from "./model-availability.mjs";
const fail=(text,status=400)=>{throw Object.assign(Error(text),{status})};

const clients=new Map([["Codex",codexSession],[claudeCode,claudeSession],[antigravity,antigravitySession],[grokBuild,grokBuildSession]]);
async function viaGemini(key,id,prompt,photos,dir,signal,request=fetch,effort,history=[],progress){
  const parts=[{text:prompt}];
  for(const file of photos){
    const {mimeType,data}=readRefImage(dir,file);
    parts.push({inlineData:{mimeType,data:data.toString("base64")}});
  }
  const response=await request("https://generativelanguage.googleapis.com/v1beta/models/"+id+":generateContent",{
    method:"POST",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(240000)]),
    headers:{"content-type":"application/json","x-goog-api-key":key},
    body:JSON.stringify({contents:[...history,{role:"user",parts}],generationConfig:{responseMimeType:"application/json",...(effort?{thinkingConfig:{thinkingLevel:effort.toUpperCase()}}:{})}})
  }).catch(()=>fail("Gemini could not be reached. Check your connection."));
  if(!response.ok) fail("Gemini declined the request ("+response.status+"). Check model access and your API key.");
  const result=await response.json();
  progress?.usage?.(geminiTokens(result.usageMetadata));
  const candidate=result.candidates?.[0];
  const text=candidate?.content?.parts?.filter(p=>!p.thought&&typeof p.text==="string").map(p=>p.text).join("").trim();
  if(result.promptFeedback?.blockReason||!text||candidate.finishReason!=="STOP")
    fail("Gemini did not return a complete response.");
  history.push({role:"user",parts:[{text:prompt}]},{role:"model",parts:candidate.content.parts});
  return text;
}

const logins=new Map([
  ["Codex",["login"]],[antigravity,["login"]],[claudeCode,["auth","login"]],
  [grokBuild,["login","--oauth"]],["Cursor Agent",["login"]],["Grok",["login","--oauth"]]
]);

function clientSender(provider,file,id,effort){
  if(provider===grokBuild)return grokBuildSender(file,id,effort);
  if(provider===antigravity)return antigravitySender(file,id,effort);
  if(provider===claudeCode)return claudeSender(file,id,effort);
  return async(instructions,photos,dir,signal)=>{
    let args;
    if(photos.length){
      fail("Choose a model that accepts photos.");
    }else if(provider==="Cursor Agent"){
      args=["--print","--mode","ask","--sandbox","enabled","--output-format","text","--model",id];
    }else if(provider==="Grok"){
      args=["--prompt-file","/dev/stdin","--model",id,"--tools","","--disable-web-search","--permission-mode","dontAsk","--output-format","plain"];
    }else fail("Unsupported agent.");
    return runTool(file,args,dir,signal,instructions,600000);
  };
}

// Probe only the selected provider. A disconnected CLI should never block the other choices.
export function desktopModels({store,codex,geminiKey=()=>"",findTools=()=>({}),run,request,home,installClient=installAgy,installClaudeCode=installClaude,installGrokBuild=installGrok,availability=createModelAvailability()}){
  const prefs=path.join(store,"generation-model.json");
  let login=null,signingIn="",closed=false;
  const installing=new Map();
  const installers=new Map([
    [antigravity,{version:agyInstallVersion,download:installClient,command:"agy"}],
    [grokBuild,{version:grokInstallVersion,download:installGrokBuild,command:"Grok Build"}],
    [claudeCode,{version:claudeInstallVersion,download:installClaudeCode,command:"claude"}]
  ]);
  const known=new Map();
  function save(provider,model,effort){
    fs.mkdirSync(store,{recursive:true,mode:0o700});
    fs.writeFileSync(prefs,JSON.stringify({provider,model,effort}),{mode:0o600});
  }
  function preference(){
    try{
      const p=JSON.parse(fs.readFileSync(prefs,"utf8"));
      if(typeof p.model==="string"){
        const provider=p.provider||(p.model.startsWith("gemini-")?"Gemini":"Codex");
        if(logins.has(provider)||provider==="Gemini")
          return {provider,id:p.model,...(typeof p.effort==="string"?{effort:p.effort}:{})};
      }
    }catch{}
    return null;
  }
  function installed(){
    const tools=findTools();
    return new Map([...logins.keys()].map(p=>[p,p==="Codex"?codex:tools[p]]).filter(([,file])=>file));
  }
  function providerNames(tools){
    const names=[...logins.keys()].filter(p=>tools.has(p)||installers.get(p)?.version);
    return [...names,"Gemini"];
  }
  function options(names=providerNames(installed())){
    // Preserve existing choices without offering duplicate provider rows.
    const legacy=names.includes(grokBuild)?names.filter(p=>p==="Grok"||p==="Cursor Agent"):[];
    return {providers:names.filter(p=>!legacy.includes(p)),legacy,choice:preference()};
  }
  async function install(provider=antigravity){
    const client=installers.get(provider);
    if(!client?.version)fail("One-click installation requires a supported Mac.",409);
    if(!installed().has(provider)){
      if(!installing.has(provider)){
        const job=client.download(home).finally(()=>installing.delete(provider));
        installing.set(provider,job);
      }
      try{await installing.get(provider)}
      catch(e){
        if(!installed().has(provider)){
          if(e.code==="EEXIST")fail("A file already occupies the "+client.command+" path. Check the existing installation.",409);
          fail("Couldn’t install and verify "+provider+". Check your connection and try again.",502);
        }
      }
    }
    if(!installed().has(provider))fail("Refresh to check the "+provider+" installation.",409);
    return {installed:true};
  }
  async function updateClaude(){
    if(!installing.has(claudeCode)){
      const file=installed().get(claudeCode);
      if(!await nativeUpgrade(file,home))fail("Refresh to check the installed version of Claude Code.",409);
      if(!installing.has(claudeCode)){
        const job=upgradeClaude(file,home).finally(()=>installing.delete(claudeCode));
        installing.set(claudeCode,job);
      }
    }
    try{await installing.get(claudeCode)}
    catch{fail("Claude Code could not verify the update. Refresh or update it in Claude Code.",502)}
    return {installed:true};
  }
  async function accountUsage(provider,force=false){
    const models=known.get(provider);
    if(!provider||!models?.length||closed||!availability)return null;
    return availability.lookup(provider,{file:installed().get(provider),models,force});
  }
  async function info(which,{refreshUsage=false,deferUsage=false}={}){
    const tools=installed(),choice=preference(),providers=providerNames(tools);
    const provider=which||choice?.provider||providers[0];
    if(!providers.includes(provider)&&provider!==choice?.provider)fail("Select an installed provider.");
    const result=signingIn===provider?{state:"signedOut",models:[]}:providers.includes(provider)
      ? await readCatalog(provider,{file:tools.get(provider),key:provider==="Gemini"?geminiKey():"",run,request,home})
      : {state:"missing",models:[]};
    known.set(provider,result.models);
    const preferred=(choice?.provider===provider&&choice.id)||(result.models.find(m=>m.default)||result.models[0])?.id;
    const installVersion=result.state==="missing"?installers.get(provider)?.version:undefined;
    const update=provider===claudeCode?await nativeUpgrade(tools.get(provider),home):undefined;
    const usage=result.state==="ready"&&availability&&(!deferUsage || !availability.supportedProviders?.includes(provider))
      ? await availability.lookup(provider,{file:tools.get(provider),models:result.models,force:refreshUsage})
      : undefined;
    return {...result,...options(providers),preferred,provider,signingIn,update,...(installVersion?{installVersion}:{}),...(usage?{availability:usage}:{})};
  }
  function resolveEffort(model,requested){
    const effort=requested===undefined?model.variantEffort||model.defaultEffort:requested;
    if(effort!==undefined && effort!==model.variantEffort && !model.efforts.some(e=>e.id===effort))
      fail("That effort level isn’t available for this model. Refresh the list and choose again.");
    return effort;
  }
  function choose(provider,id,requested){
    const model=known.get(provider)?.find(m=>m.id===id);
    if(!model)fail("Choose an available model.");
    save(provider,id,resolveEffort(model,requested));
  }
  function signIn(provider="Codex"){
    if(closed)fail("Bluedraft is closing.",503);
    const file=installed().get(provider);
    if(!file||!logins.has(provider))fail("Sign in on the Mac hosting Bluedraft.",403);
    if(login){
      if(signingIn!==provider)fail("Finish signing in to "+signingIn+" first.",409);
      return;
    }
    fs.mkdirSync(store,{recursive:true,mode:0o700});
    availability?.invalidate?.(provider);
    signingIn=provider;
    login=spawn(file,logins.get(provider),{cwd:store,stdio:"ignore",timeout:180000,detached:process.platform!=="win32",
      env:provider===antigravity?agyEnv():provider===claudeCode?claudeEnv():provider===grokBuild?grokEnv():process.env});
    const clear=()=>{login=null;signingIn=""};
    login.once("error",clear);
    login.once("exit",clear);
  }
  async function prepare(id,provider="Codex",requested){
    if(!logins.has(provider)&&provider!=="Gemini")fail("Choose a provider.",403);
    const file=installed().get(provider);
    const key=provider==="Gemini"?geminiKey():null;
    if(provider==="Gemini"?!key:!file)fail("Connect "+provider+" on this Mac first.",403);
    // Recheck the live account before allocating a version. ACP checks the
    // selected model and permission state again on every prompt.
    const result=await readCatalog(provider,{file,key,run,request,home});
    if(result.state!=="ready")fail("Check your connection to "+provider+" and refresh the model list.",409);
    const model=result.models.find(m=>m.id===id);
    if(!model)fail("Choose a model currently offered by "+provider+".");
    const effort=resolveEffort(model,requested);
    return {
      ...model,effort,...(provider==="Codex"?{executable:file}:{}),remember:()=>save(provider,id,effort),
      withSession:provider==="Gemini"?(signal,use)=>{
        const history=[];
        return use((prompt,photos,dir,_signal,progress)=>viaGemini(key,id,prompt,photos,dir,signal,request,effort,history,progress));
      }:clients.has(provider)?(signal,use)=>clients.get(provider)(file,id,effort,signal,use):undefined,
      send:provider==="Gemini"?(instructions,photos,dir,signal,progress)=>viaGemini(key,id,instructions,photos,dir,signal,request,effort,[],progress)
        :provider==="Codex"?undefined:clientSender(provider,file,id,effort)
    };
  }
  async function close(){
    closed=true;
    await availability?.close?.();
    const child=login;
    if(!child?.pid||child.exitCode!==null||child.signalCode!==null)return;
    const kill=sig=>{
      try {
        if(process.platform==="win32")child.kill(sig);
        else process.kill(-child.pid,sig);
      } catch { /* Already stopped */ }
    };
    await new Promise(resolve=>{
      const timer=setTimeout(()=>kill("SIGKILL"),1000);
      child.once("close",()=>{clearTimeout(timer);resolve()});
      kill("SIGTERM");
    });
  }
  return {options,info,accountUsage,choose,signIn,install,updateClaude,prepare,close};
}
