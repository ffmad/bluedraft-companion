import test from "node:test";
import assert from "node:assert/strict";
import {acpTokens,captureUsage,claudeUsage,claudeTokens,codexTokens,geminiTokens,usageReceipt,previousUsage} from "../server/token-usage.mjs";

test("Counters include caches and reasoning once and never infer spending from context occupancy or credits",()=>{
  assert.equal(codexTokens({input_tokens:35,cached_input_tokens:23,output_tokens:19,reasoning_output_tokens:15}),54);
  assert.equal(geminiTokens({totalTokenCount:200,thoughtsTokenCount:41}),200);
  assert.equal(acpTokens({used:100,size:200,cost:{amount:23}}),undefined);
  assert.equal(acpTokens({totalTokens:34,inputTokens:31,outputTokens:3}),34);
  for(const x of [undefined,NaN,0,2.1,-2,"50",Number.MAX_SAFE_INTEGER+1]){
    assert.equal(acpTokens({totalTokens:x}),undefined);
    assert.equal(codexTokens({input_tokens:x,output_tokens:0}),undefined);
    assert.equal(geminiTokens({totalTokenCount:x}),undefined);
  }
});

test("Claude streaming blocks share one message ID. Count each distinct step and ignore session aggregates",()=>{
  const usage={input_tokens:12,cache_read_input_tokens:35,cache_creation_input_tokens:10,output_tokens:5};
  const step={type:"assistant",message:{id:"one",usage}};
  const result={type:"result",usage:{...usage,output_tokens:3000}};
  assert.equal(claudeTokens([step,step,{type:"assistant",message:{id:"two",usage}},result]),3114);
  const event={type:"final_output",id:"one",output:126};
  const split=claudeUsage([event,step,step]);
  assert.deepEqual(claudeUsage([event,step,{type:"result",usage}]),split);
  assert.equal(claudeTokens([event,step,{type:"assistant",message:{id:"two",usage}},
    {type:"final_output",id:"two",output:30},{type:"result",usage}]),270);
  assert.deepEqual(split,{input:12,cacheRead:35,cacheCreate:10,output:126});
  const attempt={tool:"provider"};
  captureUsage(attempt)(183,{...split,secret:"private"});
  assert.deepEqual(usageReceipt({audit:[attempt]}).breakdown,split);
  assert.equal(claudeTokens([{type:"result",usage}]),62);
  assert.equal(claudeTokens([result,result]),undefined);
  assert.equal(claudeTokens([{type:"result",usage:{...usage,cache_creation_input_tokens:"100"}}]),undefined);
});

test("Approval, retry and continuation do not erase measured tokens or count model output twice",()=>{
  const job={audit:[{tool:"provider",turn:1,phase:"clay",textChars:5000},{tool:"correction"},
     {tool:"provider",turn:2,phase:"clay",tokens:31},{tool:"continue"},{tool:"provider",turn:1,phase:"finish",tokens:24},
     {tool:"provider",turn:2,phase:"finish",status:"cancelled"}]};
  const capture=captureUsage(job.audit[0]);capture(11);capture(12);
  const usage=usageReceipt(job);
  assert.deepEqual(usage,{run:{calls:4,reported:3,tokens:66},shape:42,finish:24});
  assert.deepEqual(usageReceipt(JSON.parse(JSON.stringify({usage}))),usage);
  const next=usageReceipt({priorUsage:previousUsage(usage),audit:[{tool:"provider",phase:"finish",tokens:7}]});
  assert.deepEqual(next.lineage,{calls:5,reported:4,tokens:73});
  assert.equal(next.run.tokens,7);
  assert.deepEqual(previousUsage(JSON.parse(JSON.stringify(next))),next.lineage);
  assert.equal(previousUsage({run:{calls:4,reported:20,tokens:99}}),undefined);
  assert.equal(usageReceipt({audit:[{tool:"provider",textChars:1000}]}).run.reported,0);
  assert.equal(usageReceipt({audit:[]}),undefined);
});
