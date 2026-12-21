import {createHash} from "node:crypto";
import {Worker,workerData,parentPort,isMainThread} from "node:worker_threads";
import {predict,rms,standards,swingTrace,signedTrial,swingSeries} from "../packages/simulation/response.ts";

const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const inside=(x,a,b)=>Number.isFinite(x)&&x>=a&&x<=b;
function requireValue(ok,msg){if(!ok)throw Error(msg)}
const floor={swing:.08,slide:.05,strap:.05,surface:.005};
const quantities={swing:"°",slide:"mm",strap:"mm",surface:"normalized intensity"};
const next={
  swing:"Record more free swings from a smaller angle. Keep the pivot and air resistance the same.",
  slide:"Use a faster launch and record the early movement as well as the stop to distinguish drag from friction.",
  strap:"Use a different known mass. Record the centre point immediately after release.",
  surface:"Measure halfway down the highlight under the same light, away from print and wear.",
};
export function trace(domain,features,raw){
  const {input,x,y}=raw;
  requireValue(Array.isArray(x)&&Array.isArray(y)&&x.length===y.length&&x.length>=4&&x.length<=4000&&
    x.every((t,i)=>inside(t,0,120)&&(!i||t>x[i-1]))&&y.every(v=>inside(v,-20000,20000)),"Use increasing coordinates and finite measurements.");
  if(domain==="swing"&&raw.unit==="rad"){
    const {input,x:times,y:amps}=swingTrace(x,y,features.lengthMm);
    return trace(domain,features,{input,x:times,y:amps});
  }
  if(domain==="surface"){
    requireValue(x.at(-1)<=90&&y.every(v=>inside(v,0,1))&&Math.max(...y)-Math.min(...y)>.08,"Measure the normalized highlight at several half-angles.");
    return {input:1,x,y};
  }
  if(domain==="strap"){
    requireValue(inside(input,0,1000)&&x.length===12&&x.every((t,i)=>Math.abs(t-(5*i+1)/120)<.0001)&&y.every(v=>Math.abs(v)<2000),"Supply twelve post-release samples at steps 1, 6, …, 56 of 120 Hz.");
  }else if(domain==="slide"){
    requireValue(inside(input,1,10000)&&x[0]===0&&Math.abs(y[0])<=.5&&y.every(v=>inside(v,-.5,features.travelMm+.5))&&Math.max(...y)>1,
      "Use displacement in mm from zero within the available travel.");
  }else{
    requireValue(inside(input,1,60)&&x[0]===0&&Math.abs(y[0]-input)<.01&&y.every(v=>inside(v,0,61))&&x.at(-1)>=.5,
      "Start with the first amplitude in degrees, below 60°, and measure at least four peaks.");
  }
  return {input,x,y};
}
export async function webbing(features,inspect){
  const [{Ribbon},{Vector3}]=await Promise.all([import("../packages/simulation/ribbon.ts"),import("three")]);
  const h=features.spanMm/1000;
  requireValue(h>=.05&&h<=2&&features.widthMm>=2&&features.widthMm<features.spanMm/2,"Check the webbing dimensions.");
  const path=Array.from({length:13},(_,i)=>new Vector3(-h*15/22*Math.cos(i*Math.PI/12),h*Math.sin(i*Math.PI/12),0));
  const cache=new Map();
  return (p,g)=>{
    const key=JSON.stringify([p.returnRate,p.retention,g]);
    if(cache.has(key))return cache.get(key);
    const r=new Ribbon(path,[],{span:h,width:features.widthMm/1000});
    r.setResponse(p);
    for(let i=15;i<24;i++)r.load[i]+=g/30;
    const hand=r.points[19].clone();
    r.hold(hand);
    r.move(hand.add(new Vector3(0,-h*65/220,h*36/220)));
    const step=()=>{
      r.step();
      // Audit the actual projected rig, including all six sewn nodes.
      if(inspect)inspect(r);
    };
    for(let i=0;i<30;i++)step();
    r.release();
    const out=[];
    for(let i=0;i<60;i++){
      step();
      if(i%5===0)out.push(1000*(r.rest[19].y-r.points[19].y));
    }
    cache.set(key,out);
    return out;
  };
}

// Model selection never sees the check recording. A flat loss landscape is
// a request for a better experiment, not permission to choose an arbitrary value.
function fit(domain,training,noise,replay){
  const error=p=>Math.max(...training.map(t=>rms(predict(domain,p,t.input,t.x,replay),t.y)));
  const ranges={swing:[["damping",0,30]],surface:[["roughness",.02,1]],slide:[["friction",0,2],["damping",0,30]]};
  let grid=[];
  const tryParams=p=>grid.push({p,e:error(p)});
  if(domain==="strap"){
    for(const returnRate of [80,120,178,235,310,330])for(const retention of [.9,.91,.94,.958,.975,.982])tryParams({returnRate,retention});
  }else{
    const spec=ranges[domain];
    let bounds=spec.map(([,a,b])=>[a,b]);
    for(let step=0;step<7;step++){
      const count=step?8:24;
      const dx=bounds.map(([a,b])=>(b-a)/count);
      for(let i=0;i<=count;i++)for(let j=0;j<=(spec.length===2?count:0);j++){
        tryParams(Object.fromEntries(spec.map(([k,a,b],d)=>[k,Math.min(b,Math.max(a,bounds[d][0]+(d?j:i)*dx[d]))])));
      }
      grid.sort((a,b)=>a.e-b.e);
      bounds=spec.map(([k,a,b],d)=>[Math.max(a,grid[0].p[k]-dx[d]*1.5),Math.min(b,grid[0].p[k]+dx[d]*1.5)]);
    }
  }
  grid=grid.filter(a=>Number.isFinite(a.e)).sort((a,b)=>a.e-b.e);
  requireValue(grid.length,next[domain]);
  const best=grid[0], keys=Object.keys(best.p);
  const acceptable=grid.filter(v=>v.e<=best.e+noise);
  const range=Object.fromEntries(keys.map(k=>[k,[Math.min(...acceptable.map(v=>v.p[k])),Math.max(...acceptable.map(v=>v.p[k]))]]));
  const uncertain=keys.some(k=>range[k][1]-range[k][0]>({friction:.1,damping:domain==="swing"?.12:4,roughness:.16,retention:.018,returnRate:80})[k]);
  return {params:best.p,trainingError:best.e,range,uncertain};
}

// Fit only on the first two raw recordings. Do not infer phase from a list
// of unsigned maxima. A third record can veto, never select, an offset.
function measureTiming(features,raw,trainingOnly,selected,noise){
  const length=features.lengthMm;
  const trials=raw.map(r=>signedTrial(r.x,r.y,length));
  const loss=(row,p)=>rms(row.y,swingSeries(row.initial,row.x,p,length));
  const initial={damping:selected.params.damping};
  if(trainingOnly){
    const grid=[];
    for(let mm=-15;mm<=15;mm+=.25){
      const p={...initial,pivotOffsetMm:mm};
      grid.push({mm,loss:Math.max(loss(trials[0],p),loss(trials[1],p))});
    }
    grid.sort((a,b)=>a.loss-b.loss);
    const band=grid.filter(g=>g.loss<=grid[0].loss+noise).map(g=>g.mm);
    const min=Math.min(...band),max=Math.max(...band);
    if(max-min<=4&&min>-15&&max<15&&
      grid[0].loss+noise<Math.max(loss(trials[0],initial),loss(trials[1],initial))){
      selected.params.pivotOffsetMm=grid[0].mm;
      selected.range.pivotOffsetMm=[min,max];
    }
  }
  const measured=trials.map(row=>({baseline:loss(row,standards.swing),candidate:loss(row,selected.params),dampingOnly:loss(row,initial)}));
  return {errors:measured,ok:measured.every(m=>m.candidate+noise<m.baseline)&&
    (selected.params.pivotOffsetMm===undefined||measured[2].candidate+noise<measured[2].dampingOnly)};
}

export async function evaluate({domain,features,training,holdout,noise,params}){
  requireValue(Object.hasOwn(floor,domain)&&inside(noise,floor[domain],100),"Check the measurement resolution.");
  requireValue(Array.isArray(training)&&training.length===2,"Use two calibration recordings and one independent check.");
  const train=training.map(r=>trace(domain,features,r)),check=trace(domain,features,holdout);
  const all=[...train,check];
  const fingerprints=all.map(t=>hash(t));
  requireValue(new Set(fingerprints).size===3,"A recording cannot check itself.");
  if(["slide","strap"].includes(domain))requireValue(new Set(all.map(t=>t.input)).size===3,next[domain]);
  const replay=domain==="strap"?await webbing(features):undefined;
  const selected=params?{params,uncertain:false}:fit(domain,train,noise,replay);
  const signed=domain==="swing" && features.mount==="pivot" &&
    features.lengthMm>=50 && [...training,holdout].every(r=>r.unit==="rad");
  const timing=signed?measureTiming(features,[...training,holdout],!params,selected,noise):null;
  const std=standards[domain];
  const compare=t=>{
    const a=predict(domain,std,t.input,t.x,replay),b=predict(domain,selected.params,t.input,t.x,replay);
    return {baseline:rms(a,t.y),candidate:rms(b,t.y),a,b};
  };
  const {baseline,candidate,a,b}=compare(check);
  const trials=train.map(t=>{const {baseline,candidate}=compare(t);return {baseline,candidate}});
  requireValue([baseline,candidate,...trials.flatMap(t=>[t.baseline,t.candidate])].every(Number.isFinite),"Simulation outside its supported range.");
  const ok=(!timing||timing.ok)&&!selected.uncertain&&candidate+noise<baseline&&trials.every(t=>t.candidate<=t.baseline+noise);
  let rig;
  if(domain==="strap"){
    rig={steps:0,maxPinDriftM:0,maxFibreStrain:0,validRest:true};
    const measured=await webbing(features,({points,rest})=>{
      rig.steps++;
      const n=points.length;
      for(let i=0;i<n;i++){
        if(i<3||i>=n-3)rig.maxPinDriftM=Math.max(rig.maxPinDriftM,points[i].distanceTo(rest[i]));
        if(i<3)continue;
        const len=rest[i].distanceTo(rest[i-3]);
        if(!(len>1e-8))rig.validRest=false;
        rig.maxFibreStrain=Math.max(rig.maxFibreStrain,Math.abs(points[i].distanceTo(points[i-3])/len-1));
      }
    });
    for(const row of all)measured(selected.params,row.input);
  }
  return {...selected,ok,timing,rig,noise,baseline,candidate,trials,unit:quantities[domain],suggestion:next[domain],
    chart:{x:check.x,observed:check.y,standard:a,predicted:b},
    sourceHash:hash(fingerprints.slice(0,2).sort()),holdoutHash:fingerprints[2],fingerprints};
}
if(!isMainThread&&workerData?.physicalFit){
  evaluate(workerData.physicalFit).then(value=>parentPort.postMessage({value}),e=>parentPort.postMessage({error:e.message}));
}
export function runFit(physicalFit){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{physicalFit},execArgv:[]});
    const timeout=setTimeout(()=>{worker.terminate();reject(Error("Measurement took too long. Shorten the recordings."))},25000);
    worker.once("message",m=>m.error?reject(Error(m.error)):resolve(m.value));
    worker.once("error",reject);
    worker.once("exit",()=>clearTimeout(timeout));
  });
}
