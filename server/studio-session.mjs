import {codexTokens} from "./token-usage.mjs";
// A private client session per authoring phase. Never keep a provider alive
// while the person is deciding, and never accept a thread ID from the UI.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {codexEnv,readRefImage} from "./agent-inputs.mjs";
import {runTool} from "./build-input.mjs";

export async function codexSession(file,id,effort,signal,use){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"bd-thread-"));
  let thread;
  try{
    fs.mkdirSync(path.join(cwd,"refs"),{mode:0o700});
    return await use(async(prompt,photos,work,_signal,progress)=>{
      signal.throwIfAborted();
      const images=photos.map((rel,i)=>{
        const {data}=readRefImage(work,rel);
        const name="refs/"+i+path.extname(rel).toLowerCase();
        fs.writeFileSync(path.join(cwd,name),data,{mode:0o600});
        return name;
      });
      progress?.(thread?"Continuing the Codex design":"Starting the Codex design");
      const args=["exec","--ignore-user-config","--skip-git-repo-check","--json","--sandbox","read-only",
        "--disable","shell_tool","--disable","unified_exec","--color","never","--model",id,
        ...(effort?["--config","model_reasoning_effort="+JSON.stringify(effort)]:[]),
        ...(thread?["resume",thread]:[]),...images.flatMap(f=>["--image",f]),"-"];
      const text=await runTool(file,args,cwd,signal,prompt,600000,codexEnv());
      const events=text.trim().split("\n").map(s=>JSON.parse(s));
      const current=events.find(e=>e.type==="thread.started")?.thread_id;
      if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(current)||thread&&thread!==current||
        events.at(-1)?.type!=="turn.completed"||events.some(e=>e.type==="turn.failed"))throw Error("Codex session mismatch.");
      progress?.usage?.(codexTokens(events.at(-1).usage));
      thread=current;
      const reply=events.filter(e=>e.type==="item.completed"&&e.item?.type==="agent_message").at(-1)?.item.text;
      if(!reply?.trim())throw Error("Codex did not return a design.");
      return reply;
    });
  }finally{fs.rmSync(cwd,{recursive:true,force:true})}
}

// Claude's stream-json input can stay open until the host reaches a checkpoint.
export async function streamSession(file,args,env,signal,use){
  signal.throwIfAborted();
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"bd-claude-session-"));
  const child=spawn(file,args,{cwd,env,detached:process.platform!=="win32",stdio:"pipe"});
  let pending,failure,buffer="",session;
  function stop(){
    failure??=Error("Claude Code session stopped.");
    pending?.reject(failure);
    pending=null;
  }
  const closed=once(child,"close").catch(()=>{});
  child.once("error",stop);
  child.once("close",stop);
  child.stdin.on("error",stop);
  child.stderr.resume();
  signal.addEventListener("abort",stop,{once:true});
  child.stdout.setEncoding("utf8").on("data",s=>{
    buffer+=s;
    if(buffer.length>4000000)return stop();
    for(let nl;(nl=buffer.indexOf("\n"))>=0;){
      const row=buffer.slice(0,nl);buffer=buffer.slice(nl+1);
      if(!row.trim())continue;
      try{
        const event=JSON.parse(row);
        if(!pending||event.type==="control_request"||event.type==="control_response"||
          (event.session_id&&session&&event.session_id!==session))return stop();
        session??=event.session_id;
        if(event.type==="stream_event"){
          const delta=event.event?.delta;
          if(event.event?.type==="message_start")pending.id=event.event.message?.id;
          if(event.event?.type==="message_delta"&&pending.id)
            pending.events.push({type:"final_output",id:pending.id,output:event.event.usage?.output_tokens});
          if(event.event?.type==="content_block_delta"&&!pending.first){
            pending.first=true;
            pending.output?.first?.();
          }
          if(event.event?.type==="content_block_delta"&&delta?.type==="text_delta"&&typeof delta.text==="string"){
            pending.characters+=delta.text.length;
            pending.output?.(pending.characters);
          }
          // Partial messages are not a final response. Never accumulate
          // transient or thinking blocks alongside the authoritative result.
          continue;
        }
        pending.bytes+=row.length;
        if(pending.bytes>4000000)return stop();
        pending.events.push(event);
        if(event.type==="result"){
          pending.resolve(pending.events);
          pending=null;
        }
      }catch{return stop()}
    }
  });
  try{
    return await use(async (message,output)=>{
      signal.throwIfAborted();
      if(failure||pending)throw failure||Error("Concurrent Claude prompts.");
      const timeout=setTimeout(stop,args.includes('xhigh')||args.includes('max')?1800000:600000);
      try{
        return await new Promise((resolve,reject)=>{
          pending={resolve,reject,events:[],bytes:0,characters:0,output};
          child.stdin.write(JSON.stringify(message)+"\n");
        });
      }finally{clearTimeout(timeout)}
    });
  }finally{
    signal.removeEventListener("abort",stop);
    child.stdin.end();
    const kill=sig=>{
      if(!child.pid||child.exitCode!==null||child.signalCode!==null)return;
      try{if(process.platform==="win32")child.kill(sig);else process.kill(-child.pid,sig)}catch{}
    };
    if(failure||signal.aborted)kill("SIGTERM");
    const timer=setTimeout(()=>kill("SIGKILL"),1500);
    await closed;
    clearTimeout(timer);
    fs.rmSync(cwd,{recursive:true,force:true});
  }
}
