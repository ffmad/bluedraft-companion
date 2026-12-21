// One optical contract for both mounted outdoor and editable Stage frames.
// Positions and focus are in metres. Worker coordinates are glTF (+Y).
import { Quaternion } from 'three';
import { validateCameraDirectSpec, solveDirectedCamera } from './cinematography.mjs';

function requireField(ok, key) {
  if (!ok) throw Object.assign(new Error('Invalid cinema setting: ' + key), {status:400});
}
function fields(obj, keys) {
  requireField(obj && typeof obj==='object' && !Array.isArray(obj), 'expected object');
  for(const k of Object.keys(obj)) requireField(keys.includes(k), k);
}
function range(n, lo, hi, key) {
  requireField(Number.isFinite(n) && n>=lo && n<=hi, key);
  return n;
}
function vector(v,n,lo,hi,key) {
  requireField(Array.isArray(v) && v.length===n,key);
  return v.map(x=>range(x,lo,hi,key));
}
export function normalizeCinema(raw, ids) {
  if(raw==null) return null;
  fields(raw,['intent','shutter','samples','meadow','lockFocus','direct','viewport']);
  const shutter=range(raw.shutter??0,0,360,'shutter');
  const samples=raw.samples??(shutter?3:1);
  requireField([1,3,5,7].includes(samples) && (shutter>0)===(samples>1), 'use 3, 5 or 7 samples with an open shutter and 1 otherwise');
  const i=raw.intent??{};
  fields(i,['subjectId','anchor','framing','allowCrossings','style','radius','maskActors']);
  const subjectId=i.subjectId??raw.direct?.subject??ids.values().next().value;
  requireField(ids.has(subjectId),'intent.subjectId');
  const maskActors=i.maskActors??[subjectId];  requireField(Array.isArray(maskActors)&&maskActors.includes(subjectId)&&maskActors.every(id=>ids.has(id)), 'maskActors');  const intent={subjectId,maskActors, anchor:i.anchor==null?null:vector(i.anchor,3,-1e6,1e6,'anchor'),
    framing:vector(i.framing??[.5,.45],2,0,1,'framing'),
    allowCrossings:i.allowCrossings??false,style:i.style??'follow',
    radius:range(i.radius??.012,.002,.15,'radius')};
  requireField(['portrait','wide','follow'].includes(intent.style) && typeof intent.allowCrossings==='boolean','intent');
  if(raw.direct) validateCameraDirectSpec(raw.direct,ids);
  requireField(typeof (raw.lockFocus??false)==='boolean','lockFocus');
  let meadow=null;
  if(raw.meadow){
    const m=raw.meadow;
    fields(m,['seed','wind','density','center','length','depth','pathWidth','scale','motes','direction','nearHeight','accents']);
    const accents=m.accents??[];
    requireField(Array.isArray(accents)&&accents.length<=64,'meadow.accents');
    for(const accent of accents){
      fields(accent,['at','height','variant']);
      vector(accent.at,3,-1e5,1e5,'accent.at');
      range(accent.height,.001,10,'accent.height');
      requireField(Number.isInteger(accent.variant)&&accent.variant>=0&&accent.variant<=8,'accent.variant');
    }
    meadow={accents,seed:range(m.seed??17,0,4294967295,'seed'),wind:range(m.wind??.52,0,2,'wind'),
      density:range(m.density??1,.025,3,'density'),center:vector(m.center??[0,0,0],3,-1e5,1e5,'center'),
      length:range(m.length??2.6,.1,200,'length'),depth:range(m.depth??2.1,.1,200,'depth'),
      pathWidth:range(m.pathWidth??.245,0,200,'pathWidth'),scale:range(m.scale??1,.01,100,'scale'),
      nearHeight:range(m.nearHeight??1,.1,2,'nearHeight'),motes:range(m.motes??56,0,300,'motes'),direction:range(m.direction??0,-360,360,'direction')};
  }
  let viewport
  if(raw.viewport!=null){
    fields(raw.viewport,['taa','ev','fill'])
    const {taa=4,ev=0,fill=0}=raw.viewport
    requireField([1,2,3,4].includes(taa),'viewport.taa')
    viewport={taa,ev:range(ev,-1,1,'viewport.ev'),fill:range(fill,-1,1,'viewport.fill')}
  }
  return {intent,shutter,samples,meadow,...(viewport?{viewport}:{}),lockFocus:raw.lockFocus??false,direct:raw.direct??null};
}

// Symmetric midpoint quadrature. Submit the centre last to keep depth, id and
// visibility on the exact playhead. Leave endpoints clamped, never wrap cuts.
export function shutterOffsets(cinema) {
  if(!cinema?.shutter) return [0];
  const n=cinema.samples, offsets=[];
  for(let j=1;j<=Math.floor(n/2);j++){
    const x=j*cinema.shutter/(360*n);
    offsets.push(-x,x);
  }
  return [...offsets,0];
}
function blend(a,b,t,key='') {
  if(a==null||b==null) return t>.5?b:a;
  if(typeof a==='number') return a+(b-a)*t;
  if(Array.isArray(a)){
    if(key==='rotation'&&a.length===4) return new Quaternion(...a).slerp(new Quaternion(...b),t).toArray();
    return a.map((v,j)=>blend(v,b[j],t));
  }
  if(typeof a==='object') return Object.fromEntries(Object.keys(a).map(k=>[k,blend(a[k],b[k],t,k)]));
  return a;
}

export function interpolatePose(frames,f) {
  const u=Math.max(0,Math.min(frames.length-1,f)), a=Math.floor(u);
  if(Number.isInteger(u)) return frames[a];
  return blend(frames[a],frames[a+1],u-a);
}
export function directStage(frames,direct) {
  if(!direct) return frames;
  const cameras=solveDirectedCamera(direct,frames.map(f=>f.t),frames.map(f=>f.actors[direct.subject]));
  for(let i=0;i<frames.length;i++) Object.assign(frames[i],cameras[i]);
  return frames;
}

export function environmentalOptics(plan,frames,channel) {
  if(!plan.cinema) return;
  const options=plan.cinema;
  fields(options,['focus','fstop','roll','shift','engine','denoise','spp','shutter','samples','lockFocus']);
  const {engine='pt',spp=24,denoise='oidn',lockFocus=false}=options;
  requireField(['pt','realtime','fast'].includes(engine)&&['atrous','off','oidn','fast'].includes(denoise),'engine/denoise');
  requireField(Number.isInteger(spp)&&spp>=1&&spp<=4096&&typeof lockFocus==='boolean','samples/lockFocus');
  requireField(!(plan.paired_shadows&&engine!=='realtime'),'paired shadows are realtime only');
  const cinema=normalizeCinema({shutter:options.shutter,samples:options.samples},new Set(['scene']));
  const offsets=shutterOffsets(cinema);
  const track=(k,d,v,a,b)=>{
    const value=options[k]??v;
    const keys=Array.isArray(value)&&Array.isArray(value[0])?value:[[0,...(Array.isArray(value)?value:[value])]];
    return channel(keys,d,'cinema.'+k,row=>row.slice(1).every(n=>n>=a&&n<=b));
  };
  const aperture=track('fstop',1,0,0,64),focus=track('focus',1,1,.05,1e5);
  const roll=track('roll',1,0,-720,720),shift=track('shift',2,[0,0],-1,1);
  for(const f of frames) {
    const t=f.frame/plan.fps;
    Object.assign(f,{engine,spp,denoise,focus:lockFocus?Math.max(.05,Math.hypot(...f.eye.map((n,j)=>n-f.target[j]))):focus(t)[0],
      fstop:aperture(t)[0],roll:roll(t)[0],shift:shift(t),cinematic_lens_v1:true});
  }
  if(offsets.length>1) {
    // Include the sampled neighbours in each cache key. Only interpolate
    // continuous fields, never file names, sample counts or frame indices.
    const keys=['eye','target','fov','actors','focus','roll','shift','fstop','light_weights','clock_s'];
    const poses=frames.map(f=>Object.fromEntries(keys.filter(k=>f[k]!=null).map(k=>[k,f[k]])));
    for(const f of frames) f.shutterPoses=offsets.map(d=>interpolatePose(poses,f.frame+d));
  }
}

export async function renderExposure(request, poses, outputs) {
  let response,geometryUploads=0;
  for(let i=0;i<poses.length;i++) {
    const step=poses[i];
    response=await request({...step,...outputs,...(poses.length===1?{}:
      {shutter_samples:poses.length,shutter_index:i,seed:(step.seed+Math.imul(2654435761,i))>>>0})});
    if(response?.geometry_uploaded===true)geometryUploads++;
    if(!response?.ok||response.frame!==step.frame||Boolean(response.accumulating)!==(i<poses.length-1)
        ||(step.strict&&response.strict_pass!==true))
      throw Error('Invalid or rejected cinematic exposure at frame '+step.frame+' sample '+i);
  }
  return {...response,geometryUploads};
}
