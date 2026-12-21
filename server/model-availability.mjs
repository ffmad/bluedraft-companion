// Read-only account quota/availability lookup for local Companion providers.
// Uses only bounded official CLI/protocol read-only probes (no prompts, no auth
// file reads, no billing estimates). Never exposes account identifiers, emails,
// credit balances, or raw CLI responses. Restricted to the host and explicitly paired owner.
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {stripVTControlCharacters} from "node:util";

export const AVAILABILITY_SCHEMA="bluedraft.model-availability.v1";

const PROVIDER_ANTIGRAVITY="Antigravity";
const PROVIDER_CODEX="Codex";
const PROVIDER_CLAUDE="Claude Code";
const PROVIDER_GROK="Grok Build";

const DEFAULT_TIMEOUT_MS=8000;
const DEFAULT_TTL_MS=60_000;
const DEFAULT_STALE_MS=15*60_000;
const LOW_THRESHOLD_PCT=15;

// Matches server/antigravity.mjs agyEnv() — isolated minimal env, never forwards API keys.
function agyProbeEnv(){
  return {HOME:os.homedir(),PATH:"/usr/bin:/bin:/usr/sbin:/sbin",TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",NO_COLOR:"1"};
}

// Matches server/agent-inputs.mjs codexEnv() — isolated minimal env, preserves absolute CODEX_HOME only.
function codexProbeEnv(){
  const env={HOME:os.homedir(),TMPDIR:os.tmpdir(),LANG:"en_US.UTF-8",NO_COLOR:"1",
    PATH:["/usr/bin","/bin","/usr/sbin","/sbin",path.dirname(process.execPath),"/opt/homebrew/bin","/usr/local/bin"].join(":")};
  if(process.env.CODEX_HOME&&path.isAbsolute(process.env.CODEX_HOME))env.CODEX_HOME=process.env.CODEX_HOME;
  return env;
}

// Strip control characters and obvious PII/account/secret patterns from any label.
function cleanLabel(raw,fallback="Plan",maxLen=48){
  const s=String(raw??"")
    .replace(/[\x00-\x1f\x7f]/g," ")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,"")
    .replace(/\b(?:acct|org|user|sub|ws)_[A-Za-z0-9_-]{6,}\b/gi,"")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,"")
    .replace(/\b(?:sk|pk|ghp|gho|xox[abps])-[A-Za-z0-9_-]{8,}\b/g,"")
    .replace(/\s+/g," ")
    .trim()
    .slice(0,maxLen);
  return s||fallback;
}

function slug(raw,fallback="pool"){
  const s=String(raw??"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,48);
  return s||fallback;
}

function clampPct(n){
  if(typeof n!=="number"||!Number.isFinite(n))return null;
  return Math.max(0,Math.min(100,Math.round(n)));
}

function normalizeIso(value){
  if(value==null||value==="")return null;
  let ms=NaN;
  if(typeof value==="number"&&Number.isFinite(value)&&value>1_000_000_000){
    ms=value>1e12?value:value*1000;
  }else if(typeof value==="string"){
    const parsed=Date.parse(value.trim());
    if(Number.isFinite(parsed))ms=parsed;
  }
  if(!Number.isFinite(ms)||ms<1_577_836_800_000||ms>4_102_444_800_000)return null;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/,"Z");
}

function normalizeWindowLabel(raw,mins){
  if(typeof raw==="string"&&raw.trim()){
    const low=raw.trim().toLowerCase();
    if(["5h","hourly","daily","weekly","monthly"].includes(low))return low;
    if(/^\d+[mhdw]$/.test(low))return low;
  }
  if(typeof mins==="number"&&Number.isFinite(mins)&&mins>0){
    const m=Math.round(mins);
    if(m===10080)return "weekly";
    if(m===1440)return "daily";
    if(m%1440===0)return `${m/1440}d`;
    if(m%60===0)return `${m/60}h`;
    return `${m}m`;
  }
  return "window";
}

function summarizeWindows(windows,{forceExhausted=false,allowOverflowCredits=false}={}){
  const valid=windows.filter(w=>w&&w.remainingPct!==null);
  if(!valid.length){
    return {
      state:forceExhausted?"exhausted":"unknown",
      exhausted:forceExhausted,
      remainingPct:forceExhausted?0:null,
      usedPct:forceExhausted?100:null,
      limitingWindow:null,
      resetAt:null,
      windows:[],
    };
  }
  // Limiting window is the tightest remaining quota (breaking ties by earliest reset).
  const sorted=[...valid].sort((a,b)=>{
    if(a.remainingPct!==b.remainingPct)return a.remainingPct-b.remainingPct;
    const ta=a.resetAt?Date.parse(a.resetAt):Infinity;
    const tb=b.resetAt?Date.parse(b.resetAt):Infinity;
    return ta-tb;
  });
  const limiting=sorted[0];
  const zeroWindow=limiting.remainingPct===0;
  const exhausted=forceExhausted||(zeroWindow&&!allowOverflowCredits);
  const state=exhausted?"exhausted":limiting.remainingPct<=LOW_THRESHOLD_PCT?"low":"available";
  return {
    state,
    exhausted,
    remainingPct:limiting.remainingPct,
    usedPct:limiting.usedPct,
    limitingWindow:limiting.window,
    resetAt:limiting.resetAt,
    windows:valid,
  };
}

function normToken(s){
  return String(s??"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
}

// Parse official `agy usage --json` output into sanitized pools + model matcher hints.
export function parseAntigravityUsage(raw){
  if(typeof raw!=="string"||!raw.trim())return null;
  let data;
  try{data=JSON.parse(raw)}catch{return null}
  if(data?.status&&data.status!=="SUCCESS"){
    if(/sign(?:ed)?\s*out|unauth|login|not logged/i.test(String(data.error||data.response||"")))
      return {signedOut:true};
    return null;
  }
  const groups=data?.command?.data?.groups;
  if(!Array.isArray(groups))return null;
  const pools=[];
  const matchHints=new Map();
  for(const g of groups){
    const label=cleanLabel(g?.name,"Shared pool");
    const id=slug(label,"pool");
    const buckets=Array.isArray(g?.buckets)?g.buckets:[];
    const windows=[];
    for(const b of buckets){
      const frac=typeof b?.remaining_fraction==="number"?b.remaining_fraction:null;
      const remainingPct=frac!==null&&Number.isFinite(frac)?clampPct(frac*100):null;
      if(remainingPct===null)continue;
      const usedPct=100-remainingPct;
      windows.push({
        window:normalizeWindowLabel(b?.window,null),
        remainingPct,
        usedPct,
        exhausted:remainingPct===0,
        resetAt:normalizeIso(b?.reset_time),
      });
    }
    const summary=summarizeWindows(windows);
    pools.push({id,label,scope:"shared_pool",...summary});
    const desc=String(g?.description||"");
    const fromDesc=desc.includes(":")?desc.split(":").slice(1).join(":").split(",").map(normToken).filter(Boolean):[];
    const fromModels=Array.isArray(g?.models)?g.models.map(m=>normToken(typeof m==="string"?m:m?.name||m?.id)).filter(Boolean):[];
    matchHints.set(id,{label:normToken(label),listed:[...new Set([...fromModels,...fromDesc])]});
  }
  return {pools,matchHints};
}

// Parse official Codex `account/rateLimits/read` JSON-RPC result into sanitized pools.
export function parseCodexRateLimits(result){
  if(!result||typeof result!=="object")return null;
  const ordinaryAllowed=result.ordinaryUsageAllowed;
  const rawMap=result.rateLimitsByLimitId&&typeof result.rateLimitsByLimitId==="object"
    ?Object.values(result.rateLimitsByLimitId)
    :(result.rateLimits?[result.rateLimits]:[]);
  if(!rawMap.length)return null;

  const seen=new Set();
  const pools=[];
  const matchHints=new Map();

  for(const entry of rawMap){
    if(!entry||typeof entry!=="object")continue;
    const rawId=typeof entry.limitId==="string"&&entry.limitId.trim()?entry.limitId.trim():"codex";
    const id=slug(rawId,"codex");
    if(seen.has(id))continue;
    seen.add(id);

    const modelSlug=typeof entry.normalModelSlug==="string"&&entry.normalModelSlug.trim()?entry.normalModelSlug.trim():null;
    const isPlan=id==="codex"&&!modelSlug;
    const scope=modelSlug?"model":isPlan?"plan":"shared_pool";
    const label=isPlan?"Codex plan":cleanLabel(entry.limitName||modelSlug||rawId,"Codex pool");

    const windows=[];
    for(const slot of [entry.primary,entry.secondary]){
      if(!slot||typeof slot!=="object")continue;
      const usedPct=clampPct(slot.usedPercent);
      if(usedPct===null)continue;
      const remainingPct=100-usedPct;
      windows.push({
        window:normalizeWindowLabel(null,slot.windowDurationMins),
        remainingPct,
        usedPct,
        exhausted:remainingPct===0,
        resetAt:normalizeIso(slot.resetsAt),
      });
    }
    const credits=entry.credits;
    const allowOverflowCredits=Boolean(ordinaryAllowed!==false&&(credits?.unlimited===true||credits?.hasCredits===true));
    const forceExhausted=ordinaryAllowed===false||entry.spendControlReached===true||(entry.rateLimitReachedType!=null&&!allowOverflowCredits);
    const summary=summarizeWindows(windows,{forceExhausted,allowOverflowCredits});
    pools.push({id,label,scope,...summary});
    matchHints.set(id,{isPlan,modelSlug:modelSlug?normToken(modelSlug):null,limitId:normToken(rawId)});
  }
  return pools.length?{pools,matchHints}:null;
}

function matchModelToPool(provider,model,pools,matchHints){
  const mId=normToken(model?.id);
  const mName=normToken(model?.name);
  if(provider===PROVIDER_ANTIGRAVITY){
    const matches=[];
    for(const pool of pools){
      const hint=matchHints?.get(pool.id);
      if(!hint)continue;
      const exactList=hint.listed.some(item=>item&&(item===mName||item===mId||(mName.length>=4&&item.length>=4&&(item.includes(mName)||mName.includes(item)))));
      if(exactList){matches.push(pool);continue}
      const famGemini=hint.label.includes("gemini")&&(/\bgemini\b|\borchestrator\b/.test(mName)||/\bgemini\b|\borchestrator\b/.test(mId));
      const famClaudeGpt=(hint.label.includes("claude")||hint.label.includes("gpt"))&&(/\bclaude\b|\bgpt\b|\bopus\b|\bsonnet\b/.test(mName)||/\bclaude\b|\bgpt\b|\bopus\b|\bsonnet\b/.test(mId));
      if(famGemini||famClaudeGpt)matches.push(pool);
    }
    return matches.length===1?matches[0]:null;
  }
  if(provider===PROVIDER_CODEX){
    let planPool=null;
    for(const pool of pools){
      const hint=matchHints?.get(pool.id);
      if(!hint)continue;
      if(hint.modelSlug&&(hint.modelSlug===mId||hint.modelSlug===mName))return pool;
      if(!hint.isPlan&&hint.limitId&&(hint.limitId===mId||mId.startsWith(hint.limitId+" ")))return pool;
      if(hint.isPlan)planPool=pool;
    }
    return planPool;
  }
  return null;
}

function buildByModel(provider,models,pools,matchHints,stale){
  const byModel={};
  for(const m of models||[]){
    if(!m||typeof m.id!=="string")continue;
    const pool=matchModelToPool(provider,m,pools,matchHints);
    if(!pool){
      byModel[m.id]={
        scope:"shared_pool",poolId:null,poolLabel:null,state:"unknown",exhausted:false,
        remainingPct:null,usedPct:null,limitingWindow:null,resetAt:null,stale,windows:[],
      };
      continue;
    }
    byModel[m.id]={
      scope:pool.scope,poolId:pool.id,poolLabel:pool.label,state:pool.state,exhausted:pool.exhausted,
      remainingPct:pool.remainingPct,usedPct:pool.usedPct,limitingWindow:pool.limitingWindow,
      resetAt:pool.resetAt,stale,windows:pool.windows.map(w=>({...w})),
    };
  }
  return byModel;
}

// A quota helper must be fully reaped before finishing the lookup. In particular,
// a CLI can spawn a worker, reply, and then ignore SIGTERM or hold stdio open.
function quotaProbe(file,args,env,{timeoutMs=DEFAULT_TIMEOUT_MS,signal},reader){
  if(signal?.aborted)return Promise.resolve(null);
  return new Promise(resolve=>{
    const grouped=process.platform!=="win32";
    let child;
    try{
      child=spawn(file,args,{cwd:os.tmpdir(),env,detached:grouped,stdio:["pipe","pipe","pipe"]});
    }catch{return resolve(null)}
    let ending=false,answer=null,force;
    const send=sig=>{
      if(!child.pid)return;
      try{
        if(grouped)process.kill(-child.pid,sig);
        else if(child.exitCode===null&&child.signalCode===null)child.kill(sig);
      }catch{/* Already exited. */}
    };
    const stop=()=>finish(null);
    const timer=setTimeout(stop,timeoutMs);
    function finish(value){
      if(ending)return;
      ending=true;answer=value;
      clearTimeout(timer);
      if(child.exitCode!==null || child.signalCode!==null)return;
      child.stdin.end();
      send("SIGTERM");
      force=setTimeout(()=>send("SIGKILL"),300);
    }
    child.stdin.on("error",()=>{});
    child.once("error",stop);
    child.once("exit",()=>{if(grouped)send("SIGKILL")});
    child.once("close",()=>{
      clearTimeout(timer);clearTimeout(force);
      signal?.removeEventListener("abort",stop);
      resolve(answer);
    });
    signal?.addEventListener("abort",stop,{once:true});
    reader(child,finish,()=>ending);
  });
}

export function probeAntigravityUsage(file,options={}){
  return quotaProbe(file,["usage","--json"],agyProbeEnv(),options,(child,finish,ending)=>{
    let out="",err="";
    child.stdout.setEncoding("utf8").on("data",s=>{
      if(ending())return;
      out+=s;
      if(out.length>512*1024)finish(null);
    });
    child.stderr.setEncoding("utf8").on("data",s=>{err=(err+s).slice(-2048)});
    child.stdin.end();
    child.prependOnceListener("close",code=>{
      if(ending())return;
      try{
        if(code===0)return finish(parseAntigravityUsage(stripVTControlCharacters(out).trim()));
        if(/not logged in|signed out|unauthenticated|run.*login/i.test(stripVTControlCharacters(out+"\n"+err)))
          return finish({signedOut:true});
      }catch{/* Malformed response. */}
      finish(null);
    });
  });
}

export function probeCodexUsage(file,options={}){
  return quotaProbe(file,["app-server","--stdio"],codexProbeEnv(),options,(child,finish,ending)=>{
    let buf="";
    child.stderr.resume();
    child.stdout.setEncoding("utf8").on("data",chunk=>{
      if(ending())return;
      buf+=chunk;
      if(buf.length>512*1024)return finish(null);
      for(let nl;(nl=buf.indexOf("\n"))>=0;){
        const line=buf.slice(0,nl);
        buf=buf.slice(nl+1);
        if(!line.trim())continue;
        let msg;
        try{msg=JSON.parse(line)}catch{continue}
        if(msg.id===1){
          if(msg.error)return finish(null);
          try{
            child.stdin.write(
              JSON.stringify({jsonrpc:"2.0",method:"initialized",params:{}})+"\n"+
              JSON.stringify({jsonrpc:"2.0",id:2,method:"account/rateLimits/read",params:{}})+"\n"
            );
          }catch{return finish(null)}
        }else if(msg.id===2){
          if(msg.error){
            const txt=String(msg.error.message||"");
            return finish(/unauth|login|sign/i.test(txt)?{signedOut:true}:null);
          }
          return finish(parseCodexRateLimits(msg.result));
        }
      }
    });
    try{
      child.stdin.write(JSON.stringify({
        jsonrpc:"2.0",id:1,method:"initialize",
        params:{clientInfo:{name:"bluedraft-companion",version:"0.2.0"},capabilities:{}},
      })+"\n");
    }catch{finish(null)}
  });
}

// Official support table. Only providers with verified read-only quota interfaces are enabled.
const SUPPORTED_PROVIDERS=new Set([PROVIDER_ANTIGRAVITY,PROVIDER_CODEX]);

export function createModelAvailability({
  ttlMs=DEFAULT_TTL_MS,
  staleMaxMs=DEFAULT_STALE_MS,
  timeoutMs=DEFAULT_TIMEOUT_MS,
  now=()=>Date.now(),
  probeAntigravity=probeAntigravityUsage,
  probeCodex=probeCodexUsage,
}={}){
  const cache=new Map();
  const inFlight=new Map();
  const shutdown=new AbortController();

  function invalidate(provider){
    if(provider)cache.delete(provider);
    else cache.clear();
  }

  function hasPassedReset(entry,ts){
    return entry.pools.some(p=>p.windows.some(w=>w.resetAt&&Date.parse(w.resetAt)<=ts));
  }

  function formatResponse(provider,entry,models,stale){
    return {
      schema:AVAILABILITY_SCHEMA,
      provider,
      supported:true,
      state:"ready",
      stale,
      checkedAt:new Date(entry.checkedAtMs).toISOString().replace(/\.\d{3}Z$/,"Z"),
      pools:entry.pools.map(p=>({...p,windows:p.windows.map(w=>({...w}))})),
      byModel:buildByModel(provider,models,entry.pools,entry.matchHints,stale),
    };
  }

  function unsupported(provider){
    const reason=provider==="Gemini"?"no_official_quota_api":"no_official_quota_cli";
    return {
      schema:AVAILABILITY_SCHEMA,
      provider,
      supported:false,
      state:"unsupported",
      reason,
      stale:false,
      checkedAt:null,
      pools:[],
      byModel:{},
    };
  }

  async function runProbe(provider,file){
    if(shutdown.signal.aborted)return null;
    if(inFlight.has(provider))return inFlight.get(provider);
    const task=(async()=>{
      try{
        if(provider===PROVIDER_ANTIGRAVITY)return await probeAntigravity(file,{timeoutMs,signal:shutdown.signal});
        if(provider===PROVIDER_CODEX)return await probeCodex(file,{timeoutMs,signal:shutdown.signal});
      }catch{return null}
      return null;
    })().finally(()=>inFlight.delete(provider));
    inFlight.set(provider,task);
    return task;
  }

  async function lookup(provider,{file,models=[],force=false}={}){
    if(!SUPPORTED_PROVIDERS.has(provider))return unsupported(provider);
    if(!file){
      return {schema:AVAILABILITY_SCHEMA,provider,supported:true,state:"unavailable",stale:false,checkedAt:null,pools:[],byModel:{}};
    }
    const ts=now();
    const cached=cache.get(provider);
    if(!force&&cached&&(ts-cached.checkedAtMs)<ttlMs&&!hasPassedReset(cached,ts)){
      return formatResponse(provider,cached,models,false);
    }
    const parsed=await runProbe(provider,file);
    if(parsed?.signedOut){
      cache.delete(provider);
      return {schema:AVAILABILITY_SCHEMA,provider,supported:true,state:"signedOut",stale:false,checkedAt:null,pools:[],byModel:{}};
    }
    if(parsed&&Array.isArray(parsed.pools)){
      const entry={checkedAtMs:now(),pools:parsed.pools,matchHints:parsed.matchHints};
      cache.set(provider,entry);
      return formatResponse(provider,entry,models,false);
    }
    // Probe failed/timed out: fall back to bounded stale cache if still within staleMaxMs.
    if(cached&&(now()-cached.checkedAtMs)<=staleMaxMs){
      return formatResponse(provider,cached,models,true);
    }
    return {schema:AVAILABILITY_SCHEMA,provider,supported:true,state:"unavailable",stale:false,checkedAt:null,pools:[],byModel:{}};
  }

  function close(){
    shutdown.abort();
    return Promise.allSettled(inFlight.values());
  }
  return {lookup,invalidate,close,supportedProviders:[...SUPPORTED_PROVIDERS],unsupportedProviders:[PROVIDER_CLAUDE,PROVIDER_GROK,"Gemini","Grok","Cursor Agent"]};
}
