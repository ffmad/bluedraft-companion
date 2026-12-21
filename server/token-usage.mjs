// Token receipts are local. Keep counters only. No prompts, provider payloads,
// account identifiers, money estimates or guesses from response length.
const count=n=>Number.isSafeInteger(n)&&n>=0;
const optional=n=>n===undefined||count(n);
const total=n=>count(n)&&n>0?n:undefined;

// Both cache hits and reasoning are already included by Codex. Gemini includes
// tools and thoughts in totalTokenCount. ACP usage_update is context occupancy,
// never a spend receipt. Accept only an explicit per-prompt usage total.
export function codexTokens(u){
  if(count(u?.input_tokens)&&count(u.output_tokens))return total(u.input_tokens+u.output_tokens);
}
export function geminiTokens(u){return total(u?.totalTokenCount)}
export function acpTokens(u){return total(u?.totalTokens)}
const fields=["input","cacheRead","cacheCreate","output"];
function sumUsage(u){
  return fields.every(k=>count(u?.[k]))?total(fields.reduce((n,k)=>n+u[k],0)):undefined;
}
export function claudeUsage(events){
  const results=events.filter(e=>e.type==="result");
  if(results.length>1)return;
  // Result.usage covers the current exchange. modelUsage is cumulative.
  // Prefer final output over the placeholder in an assistant content block.
  const steps=new Map(),finalOutput=new Map();
  for(const event of events){
    if(event.type==="assistant"&&event.message?.usage){
      const {id,usage}=event.message;
      if(typeof id!=="string"||!id)return;
      steps.set(id,usage);
    }
    if(event.type==="final_output"&&event.id&&count(event.output))finalOutput.set(event.id,event.output);
  }
  const result=results[0]?.usage;
  if(!steps.size&&result)steps.set("result",result);
  if(!steps.size)return;
  const usage={input:0,cacheRead:0,cacheCreate:0,output:0};
  for(const [id,u] of steps){
    if(!count(u?.input_tokens)||!optional(u.cache_read_input_tokens)||!optional(u.cache_creation_input_tokens))return;
    usage.input+=u.input_tokens;
    usage.cacheCreate+=u.cache_creation_input_tokens??0;
    usage.cacheRead+=u.cache_read_input_tokens??0;
    usage.output+=finalOutput.get(id)??u.output_tokens;
  }
  if(result?.output_tokens!==undefined){
    if(!count(result.output_tokens))return;
    if(![...steps.keys()].every(id=>finalOutput.has(id)))usage.output=Math.max(usage.output,result.output_tokens);
  }
  if(sumUsage(usage))return usage;
}
export function claudeTokens(events){return sumUsage(claudeUsage(events))}
function summary(calls,reported,tokens){
  if(!count(calls)||!count(reported)||reported>calls||!count(tokens)||(!reported!==!tokens))return;
  return {calls,reported,tokens};
}
export function previousUsage(usage){
  const prior=usage?.lineage??usage?.run;
  return prior&&summary(prior.calls,prior.reported,prior.tokens);
}
export function usageReceipt(job){
  if(!Array.isArray(job.audit))return job.usage;
  const attempts=job.audit.filter(r=>r.tool==="provider");
  if(!attempts.length&&!job.priorUsage)return;
  const counts=attempts.filter(r=>total(r.tokens));
  const run=summary(attempts.length,counts.length,counts.reduce((n,a)=>n+a.tokens,0));
  if(!run)return;
  const previous=job.priorUsage;
  const lineage=previous?.calls?summary(run.calls+previous.calls,run.reported+previous.reported,run.tokens+previous.tokens):undefined;
  const shape=counts.filter(a=>a.phase==="clay").reduce((n,a)=>n+a.tokens,0);
  const finish=counts.filter(a=>a.phase==="finish").reduce((n,a)=>n+a.tokens,0);
  const breakdown=counts.length&&counts.every(a=>sumUsage(a.usage)===a.tokens)?
    Object.fromEntries(fields.map(k=>[k,counts.reduce((n,a)=>n+a.usage[k],0)])):null;
  return {run,shape,finish,...(breakdown?{breakdown}:{}),...(lineage?{lineage}:{})};
}
export function captureUsage(attempt){
  // The same response may be reported twice by a streaming adapter.
  return (tokens,usage)=>{
    if(!total(tokens)||attempt.tokens)return;
    attempt.tokens=tokens;
    if(sumUsage(usage)===tokens)attempt.usage=Object.fromEntries(fields.map(k=>[k,usage[k]]));
  };
}
