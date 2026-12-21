import test from "node:test";
import assert from "node:assert/strict";
import {publicStudioProgress} from "../server/studio-progress.mjs";
import {requestDesign} from "../server/acp-client.mjs";
import {streamSession} from "../server/studio-session.mjs";

test("Public activity distinguishes requests from finished renders and withholds source, prompts and provider data",()=>{
  const job={workflow:"studio",state:"running",audit:[
    {tool:"skill.selection",studies:[{id:"private"}]},
    {tool:"sample_photo",photo:2},{tool:"sample_photo",photo:2},
    {tool:"provider",input:"private",status:"received",elapsedMs:3121,phase:"clay"},
    {tool:"correction",problem:"private"},
    {tool:"provider",response:"private",status:"received",elapsedMs:3510,phase:"clay"},
    {tool:"jolteon.clay",image:"private"},{tool:"intent",text:"private"},
    {tool:"provider",phase:"finish",render:"private",vision:true,textChars:134,startedMs:1010}
  ]};
  const activity=publicStudioProgress(job);
  assert.ok(!JSON.stringify(activity).includes("private"));
  assert.deepEqual(activity.phases,{clay:2,finish:1});
  assert.equal(activity.current.characters,134);
  assert.equal(activity.counts.photos,1);
  assert.equal(activity.counts.clay,1);
  assert.deepEqual(activity.actions.map(x=>x.result),["correction","clay","waiting"]);
  job.state="interrupted";
  assert.equal(publicStudioProgress(job).current.active,undefined);
});
test("ACP counts only returned text and never streams hidden thought content into activity",async()=>{
  const seen=[];
  const progress=()=>{};
  progress.output=n=>seen.push(n);
  let update;
  const session={listen(f){update=f},async prompt(){
    update({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"private"}});
    for(const text of ["{","}"])update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});
    return {stopReason:"end_turn"};
  }};
  const answer=await requestDesign(session,"hello",[],".",progress,"fixture",()=>Error("invalid"));
  assert.deepEqual(seen,[1,2]);assert.equal(answer,"{}");
});
test("Claude partial text counts reset per turn, hidden blocks excluded, final result authoritative",async()=>{
  const code=`
    const line=require("node:readline").createInterface({input:process.stdin});
    line.on("line",()=>{
      for(const type of ["thinking_delta","text_delta"]){
        console.log(JSON.stringify({type:"stream_event",event:{type:"content_block_delta",delta:{type,text:type==="text_delta"?"123":"secret"}}}));
      }
      console.log(JSON.stringify({type:"result",result:"ok"}));
    });
  `;
  const counts=[];
  await streamSession(process.execPath,["-e",code],{},new AbortController().signal,async send=>{
    for(let i=0;i<2;i++){
      const reply=await send({type:"user"},n=>counts.push(n));
      assert.deepEqual(reply,[{type:"result",result:"ok"}]);
    }
  });
  assert.deepEqual(counts,[3,3]);
});

test("The initial photo grid is bound to exactly the sampled bytes with no file paths or prompt hashes", async()=>{
  const {mkdtempSync,mkdirSync,readFileSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {createHash}=await import("node:crypto");
  const {samplePhoto}=await import("../server/agent-survey.mjs");
  const {default:sharp}=await import("sharp");
  const work=mkdtempSync(join(tmpdir(),"study-test-"));
  try{
    mkdirSync(join(work,"refs"));
    const photo="refs/private-reference.png";
    await sharp({create:{width:18,height:18,channels:3,background:"#6633aa"}}).png().toFile(join(work,photo));
    const hash=createHash("sha256").update(readFileSync(join(work,photo))).digest("hex");
    const job={work,workflow:"studio",audit:[],request:{photos:[photo]}};
    const evidence=await samplePhoto(job,{photo:1,grid:3},study=>job.audit.push({tool:"sample_photo",photo:1,study}));
    assert.ok(!JSON.stringify(evidence).includes(hash));
    assert.deepEqual(publicStudioProgress(job).samples,[{hash,median:Array(9).fill([102,51,170])}]);
    job.audit[0].study.median[0]=["private",2,3];
    assert.equal(publicStudioProgress(job).samples,undefined);
    await samplePhoto(job,{photo:1,grid:3,crop:[0,0,.9,1]},()=>assert.fail("crop is not a full-image study"));
  }finally{rmSync(work,{recursive:true,force:true})}
});

test("Only bounded categories from a correction can reach the call list",async()=>{
  const {correctionLabel}=await import("../src/utils/correctionLabel.ts");
  const run={workflow:"studio",state:"running",audit:[
    {tool:"provider",status:"received",phase:"clay"},
    {tool:"correction",problem:"floating_parts: /private/unknown-secret + 2 detached components"},
    {tool:"provider",status:"received",phase:"clay"},
    {tool:"correction",problem:"private-token"},
    {tool:"provider",phase:"clay"}]};
  const activity=publicStudioProgress(run);
  assert.equal(activity.actions[0].topic,"connections");
  assert.equal(activity.actions[1].topic,undefined);
  assert.equal(activity.actions[2].result,"waiting");
  assert.doesNotMatch(JSON.stringify(activity),/unknown-secret|private|token|floating_parts/);
  assert.match(correctionLabel("connections"),/connect/);
  assert.match(correctionLabel("constructor"),/checks/);
});
