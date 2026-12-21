// The editor, offline export and direction measurements consume one evaluated
// shot. Changes to camera, lighting or actor poses never invalidate the mount.
import { spawn, execFile } from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
import { createInterface } from 'node:readline';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, writeFile, rename, rm, mkdtemp } from 'node:fs/promises';
import { once } from 'node:events';
import sharp from 'sharp';
import { Vector3, Quaternion } from 'three';
import { adviseCinematography } from '@bluedraft/brain/cinema-direction.mjs';
import { evaluateStageShotCinematographyFrames, sampleScalarTrack, preflightStageShot } from './stage-shot.mjs';
import { projectWorldPoint, projectSubjectBox } from './cinematography.mjs';
import { shutterOffsets, renderExposure, interpolatePose, normalizeCinema } from './cine-plan.mjs';
import { windPivotCount } from './wind-track.mjs';
import { makeMeadow } from './cine-meadow.mjs';

const digest=x=>createHash('sha256').update(Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex');
const error=msg=>Object.assign(new Error(msg),{status:400});
const PIPELINE='bluedraft.cinema.1';

// Wrap the active scene without rewriting a single mesh or re-encoding a map.
// Never let imported placement IDs or resource URIs escape the local mount.
export function placedGlb(bytes,id) {
  if(bytes.length<20||bytes.toString('ascii',0,4)!=='glTF'||bytes.readUInt32LE(4)!==2||
     bytes.readUInt32LE(8)!==bytes.length||bytes.toString('ascii',16,20)!=='JSON') throw error('Invalid GLB header');
  const end=20+bytes.readUInt32LE(12);
  if(end>bytes.length) throw error('Incomplete GLB');
  const g=JSON.parse(bytes.toString('utf8',20,end));
  if([...(g.buffers??[]),...(g.images??[])].some(r=>r.uri!=null&&!/^data:/i.test(r.uri)))
    throw error('Cinema requires embedded buffers and images');
  for(const node of g.nodes??[]) if(node.extras) delete node.extras.blueDraftPlacementId;
  const scene=g.scenes?.[g.scene??0];
  if(!scene?.nodes?.length) throw error('Missing active scene');
  const root=g.nodes.push({name:id,extras:{blueDraftPlacementId:id},children:scene.nodes})-1;
  scene.nodes=[root];
  const json=Buffer.from(JSON.stringify(g)),length=Math.ceil(json.length/4)*4;
  const head=Buffer.from(bytes.subarray(0,20));
  head.writeUInt32LE(20+length+bytes.length-end,8);head.writeUInt32LE(length,12);
  return Buffer.concat([head,json,Buffer.alloc(length-json.length,32),bytes.subarray(end)]);
}

function gpuWorker(cwd,signal) {
  signal?.throwIfAborted();
  const child=spawn(process.env.JOLTEON_BIN||'jolteon',['batch-worker','--backend','gpu'],
    {cwd,stdio:['pipe','pipe','pipe']});
  const exited=once(child,'exit').catch(()=>null);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let stderr='',failure=null;
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000)});
  child.on('error',err=>{failure=err});
  child.stdin.on('error',err=>{failure=err});
  const stop=()=>{if(child.exitCode===null)child.kill('SIGKILL')};
  signal?.addEventListener('abort',stop,{once:true});
  async function request(command) {
    signal?.throwIfAborted();
    if(failure) throw failure;
    if(command) child.stdin.write(JSON.stringify(command)+'\n');
    const timeout=setTimeout(stop,120000);
    try {
      const line=await lines.next();
      signal?.throwIfAborted();
      if(line.done) throw failure??new Error('Cinematic worker stopped or timed out. '+stderr);
      const response=JSON.parse(line.value);
      if(command?!response.ok:!response.ready)
        throw Error([response.error, response.summary, stderr].filter(Boolean).join(' / ')||'Renderer unavailable');
      return response;
    } finally {clearTimeout(timeout)}
  }
  return {request,async close(){
    signal?.removeEventListener('abort',stop);
    child.stdin.end();
    const timeout=setTimeout(stop,1500);
    try{await exited}finally{clearTimeout(timeout)}
  }};
}
export function performanceClock(actor,time) {
  if (!actor.clip) return null;
  const raw=actor.clip_time ? sampleScalarTrack(actor.clip_time,time)
    : actor.clip_offset_s+(time-actor.clip_start_s)*actor.clip_rate;
  const d=actor.clipDurationS;
  if(!Number.isFinite(raw)||!Number.isFinite(d)||d<=0)throw error('Invalid animation clock');
  return actor.clip_hold==='loop' ? ((raw%d)+d)%d : Math.max(0,Math.min(d,raw));
}
function mountedPlan(pre) {
  const {spec}=pre;
  if(spec.lights.length||spec.backdrop||spec.actors.some(a=>a.materials.length||a.visibleWindow))
    throw error('This shot uses animated visibility, practical lights, a star field or material overrides. Keep it in the Stage renderer.');
  if(spec.actors.some(a=>a.id.startsWith('__field_'))) throw error('Reserved field instance id');
  const cinema=spec.cinema??normalizeCinema({},new Set(spec.actors.map(a=>a.id)));
  if(cinema.shutter && spec.actors.some(a=>a.clip))throw error('Use a closed shutter when sampling deformed clips.');
  return {cinema, mountKey:digest([pre.resolvedActors.map(a=>[a.id,a.modelSha256]),pre.envSha256,cinema.meadow])};
}

function sampleEnvironment(pre,t) {
  const {env}=pre.spec;
  return {source:pre.resolvedEnvPath??env.preset,ev:sampleScalarTrack(env.ev,t),
    bg_ev:sampleScalarTrack(env.bg_ev,t),rot:sampleScalarTrack(env.rot,t),blur:sampleScalarTrack(env.bg_blur,t)};
}

function aim(frame,intent,box,size) {
  const actor=frame.actors[intent.subjectId];
  const local=intent.anchor??box?.center??[0,0,0];
  const point=new Vector3(...local).multiply(new Vector3(...actor.scale))
    .applyQuaternion(new Quaternion(...actor.rotation)).add(new Vector3(...actor.translation)).toArray();
  const args=[frame.eye,frame.target,frame.fov,size[0]/size[1],frame];
  const p=projectWorldPoint(point,...args), bounds=projectSubjectBox(actor,box,...args);
  return {x:p.inFront?(1+p.ndcX)*.5:null,y:p.inFront?(1-p.ndcY)*.5:null,
    depth:p.depth,boxVisibility:bounds.visibleFraction,footprint:bounds.footprintFraction};
}

// Compare neighbouring surfaces along the visible outline. Distant sky
// and deep shade can otherwise cancel each other in a global average.
export function contourContrast(image,ids,width,height) {
  const r=Math.max(1,Math.round(height/144));
  let edges=0,difference=0;
  for(let y=r;y<height-r;y++)for(let x=r;x<width-r;x++){
    const k=y*width+x;
    for(const step of [1,width]){
      const side=ids[k]>127;
      if((ids[k+step]>127)===side)continue;
      const a=k-step*r,b=k+step*r;
      if((ids[a]>127)!==side||(ids[b]>127)===side)continue;
      difference+=Math.abs(image[a]-image[b]);edges++;
    }
  }
  return edges<16?null:difference/(255*edges);
}

// For a moving face, measure the actual actor-id coverage around its eye,
// separately from the projected bounding box. Lighting uses the same image.
async function observe(frame,size,subject,intent,png,mask) {
  const [width,height]=size;
  const [image,ids]=await Promise.all([png,mask].map(bytes=>sharp(bytes).removeAlpha().greyscale().raw().toBuffer()));
  if(image.length!==width*height||ids.length!==image.length) throw Error('Inconsistent image and mask');
  const radius=Math.max(2,height*intent.radius),cx=subject.x*width,cy=subject.y*height;
  let seen=0,total=0,lit=0,area=0,back=0,other=0,clip=0;
  for(let y=0,k=0;y<height;y++)for(let x=0;x<width;x++,k++){
    const fg=ids[k]>127;
    if(fg){area++;lit+=image[k];if(image[k]>=251)clip++}
    else {other++;back+=image[k]}
    if(subject.depth>0&&((x+.5-cx)**2+(y+.5-cy)**2)<=radius**2){total++;if(fg)seen++}
  }
  const {eye,target,fov,focus,fstop,shift,roll,t}=frame;
  return {frame:frame.frame,t,eye,target,fov,focus,fstop,roll,shift,width,height,
    subject:{...subject,visibleFraction:total?seen/total:0,visiblePixels:area},
    light:{contourContrast:contourContrast(image,ids,width,height),subjectLuma:area?lit/(area*255):null,backgroundLuma:other?back/(other*255):null,clippedFraction:area?clip/area:null}};
}

function exposure(pre,frames,cinema,wind,index,engine,spp,size,preview) {
  const {spec}=pre;
  const {intent}=cinema;
  const box=pre.actorBoxes[intent.subjectId];
  const centre=frames[index];
  let observation;
  const poses=(preview?[0]:shutterOffsets(cinema)).map(offset=>{
    const n=Math.max(0,Math.min(spec.frames-1,index+offset));
    // Sample actor curves at exposure time (including authored steps). Only
    // the damped camera needs the surrounding solved path for interpolation.
    const frame=offset===0?{...centre}:evaluateStageShotCinematographyFrames({...pre,spec:{...spec,cinema:null}},[n])[0];
    if(cinema.direct&&offset!==0){
      const {eye,target,fov}=interpolatePose(frames,n);
      Object.assign(frame,{eye,target,fov});
    }
    const {eye,target,fov,actors,roll,shift,t}=frame;
    if(Math.hypot(...eye.map((v,i)=>v-target[i]))<1e-6) throw error('Camera is on its target');
    const tracked=aim(frame,intent,box,size);
    if(cinema.lockFocus) {
      if(!(tracked.depth>=.05))throw error('Focus target is behind the lens or too close');
      frame.focus=tracked.depth;
    }
    if(!offset)observation={frame,tracked};
    const sun=spec.sun, val=k=>sampleScalarTrack(k,t);
    const viewport=engine==='realtime'?cinema.viewport:null
    const env=sampleEnvironment(pre,t)
    if(viewport){env.ev+=viewport.fill;env.bg_ev-=viewport.fill}
    return {cmd:'render',frame:index,size,eye,target,fov,roll,shift,focus:frame.focus,fstop:frame.fstop,
      actors:wind?{...actors,...wind(t)}:actors,env,
      sun:sun?{az:val(sun.az),el:val(sun.el),temp:val(sun.temp),power:val(sun.power),angle:sun.angle}:null,
      engine,spp,seed:spec.seed>>>0,denoise:spec.denoise,tone:spec.tone,cam_ev:val(spec.ev)+(viewport?.ev??0),
      auto_ev:false,bloom:spec.bloom,dark_field:spec.dark_field,mask_actors:intent.maskActors,
      taa:viewport?.taa??1,...(viewport?{sharpen:0,shadow_samples:4}:{}),rt_scale:1,allow_crop:true,strict:Boolean(cinema.viewport)};
  });
  return {poses,observation};
}

// An unconverged Monte Carlo estimate can be improved with more samples.
// Only retry that diagnosis, re-exposing the entire shutter at the same
// frame, lens, pose, timing and seed, under the original strict checks.
export async function convergeExposure(request,poses,outputs,signal) {
  const initial=poses[0].spp
  let used=initial
  for(;;){
    signal?.throwIfAborted()
    try{
      const exposure=used===initial?poses:poses.map(p=>({...p,spp:used}))
      const result=await renderExposure(request,exposure,outputs)
      if(used!==initial&&result.spp!==used)throw Error('Unconfirmed exposure quality')
      return {...result,actualSpp:used}
    }catch(e){
      const report=String(e?.message||'').split('strict_failures:')[1]?.trim()
      if(poses[0].engine!=='pt'||!poses[0].strict||!/^strict shutter sample check failed:/.test(e?.message)||
         !/^- NOISE_OK: unconverged frame [^\n]+$/.test(report)||used>=Math.min(4096,initial*4))throw e
      used=Math.min(4096,used*2)
    }
  }
}

export function createCineSession({baseDir,allowedRoots,resolveConfinedPath,workDir,signal}) {
  let cwd,worker,ready,mountKey,wind,mount,closed=false,tail=Promise.resolve(),mounts=0;
  async function prepare(pre,key,cinema,clock) {
    if(key===mountKey) return;
    mountKey=null;
    if(!worker){
      await mkdir(workDir,{recursive:true});
      cwd=await mkdtemp(join(workDir,'cine-'));
      worker=gpuWorker(cwd,signal);
      ready=await worker.request();
      if(!ready.cinematic_lens_v1||!['gpu','metal','vulkan'].includes(ready.backend))
        throw Error('This version of Jolteon lacks mounted cinema support. Update the GPU renderer.');
    }
    const layers=[];
    for(const a of pre.resolvedActors){
      const path=join(cwd,'asset-'+layers.length+'.glb');
      const bytes=await readFile(a.modelPath);
      if(digest(bytes)!==a.modelSha256) throw error('Actor changed during load');
      // Mount a newly evaluated pose only when clip time changes. Scope input
      // and output to this worker, never sample a mutable project path.
      let posed=bytes;
      if(a.clip){
        placedGlb(bytes,a.id); // enforce self-contained input before native I/O
        const src=join(cwd,'sample-input.glb'),dst=join(cwd,'sample-pose.glb');
        await writeFile(src,bytes);
        await rm(dst,{force:true});
        await exec(process.env.BLUEDRAFT_BIN||'bluedraft',
          ['sample',src,'--clip',a.clip,'--time',clock[layers.length].toFixed(9),'--out',dst],
          {cwd,signal,timeout:30000});
        posed=await readFile(dst);
      }
      await writeFile(path,placedGlb(posed,a.id));
      layers.push({model:path,id:a.id});
    }
    wind=null;
    if(cinema.meadow){
      const file=join(cwd,'meadow.glb');
      wind=await makeMeadow(cinema.meadow,file);
      layers.push({id:'wind-field',model:file});
    }
    mount=await worker.request({cmd:'mount',up:'+Y',layers,keep_imported_lights:true,env:sampleEnvironment(pre,0)});
    mounts++;
    const registered=new Set(mount.actors);
    if(!pre.resolvedActors.every(a=>registered.has(a.id))) throw Error('Incomplete actor registry');
    mountKey=key;
  }
  function verifyPivots(pre){
    for(const {id,windTrack:t} of pre.spec.actors){
      if(!t)continue;
      const count=windPivotCount(t);
      const registered=new Set(mount.pivots?.[id]??[]);
      if(registered.size!==count||Array.from({length:count},(_,i)=>'pivot_w'+i).some(k=>!registered.has(k)))
        throw error('Missing mounted wind geometry for '+id);
    }
  }
  async function render(pre,frames,options) {
    const {frame,engine,spp,width,height,preview}=options;
    if(![width,height].every(n=>Number.isInteger(n)&&n>=32&&n<=4096)||!Number.isInteger(frame)||frame<0||
       frame>=pre.spec.frames||!Number.isInteger(spp)||spp<1||spp>4096||!['realtime','pt','fast'].includes(engine))
      throw error('Invalid cinematic frame, size, engine or samples');
    const {mountKey:key,cinema}=mountedPlan(pre);
    const clock=pre.resolvedActors.map(a=>performanceClock(a,frame/pre.spec.fps));
    const poseKey=clock.some(t=>t!==null)?digest([key,clock,pre.resolvedActors.map(a=>a.clip)]):key;
    await prepare(pre,poseKey,cinema,clock);
    verifyPivots(pre);
    const size=[width,height],{poses,observation}=exposure(pre,frames,cinema,wind,frame,engine,spp,size,preview);
    const out=join(cwd,'preview.png'),mask_out=join(cwd,'subject.png'),depthPath=join(cwd,'depth.bin');
    const response=await convergeExposure(worker.request,poses,{out,mask_out,...(preview?{focus_depth_out:depthPath}:{})},signal);
    if(!response.gpu_resident||response.engine!==engine) throw Error('Requested GPU render did not run');
    const [image,mask,raw]=await Promise.all([readFile(out),readFile(mask_out),preview?readFile(depthPath):null]);
    if(response.png_sha256!==digest(image))throw Error('Invalid cinematic output');
    const evidence=await observe(observation.frame,size,observation.tracked,cinema.intent,image,mask);
    if(raw&&raw.length!==width*height*4)throw Error('Invalid focus buffer');
    const depth=raw?new Float32Array(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength)):null;
    return {image,...(options.returnMask?{mask}:{}),depth,evidence,backend:response.actual_backend,engine,spp,actualSpp:response.actualSpp,frame,width,height,mounts,
      geometryUploads:response.geometryUploads,strictPass:response.strict_pass,summary:response.summary,renderer:mount.renderer_fingerprint,
      samples:poses.length,advice:adviseCinematography({frames:[evidence],intent:{...cinema.intent,sensorHeightMm:36}})};
  }
  function queue(fn) {
    if(closed)return Promise.reject(error('Closed render session'));
    const job=tail.then(fn).catch(async err=>{
      // Never reuse a half-accumulated frame or a broken worker after errors.
      mountKey=null;
      const failed=worker,folder=cwd;
      worker=cwd=null;
      await failed?.close().catch(()=>{});
      if(folder)await rm(folder,{recursive:true,force:true}).catch(()=>{});
      throw err;
    });
    tail=job.catch(()=>{});
    return job;
  }
  return {
    preview:opts=>queue(async()=>{
      const pre=await preflightStageShot(opts.plan,{baseDir,allowedRoots,resolveConfinedPath});
      const frames=pre.spec.cinema?.direct?evaluateStageShotCinematographyFrames(pre):
        {[opts.frame]:evaluateStageShotCinematographyFrames(pre,[opts.frame])[0]};
      return render(pre,frames,{...opts,preview:true});
    }),
    renderFrame:(pre,frames,opts)=>queue(()=>render(pre,frames,{...opts,preview:false})),
    async close(){
      closed=true;await tail;await worker?.close();
      if(cwd)await rm(cwd,{recursive:true,force:true});
    }
  };
}

async function cached(file) {
  try {
    const meta=JSON.parse(await readFile(file+'.json','utf8'));
    const image=await readFile(file);
    if(meta.hash===digest(image)&&meta.evidence)return {...meta,image};
  } catch(e) { if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e; }
}
async function atomic(file,bytes) {
  const temp=file+'.'+randomUUID();
  await writeFile(temp,bytes);
  await rename(temp,file);
}
export async function renderCineFrames({preflight:pre,workDir,cacheDir,signal,onFrame}) {
  const {spec}=pre;
  const frames=evaluateStageShotCinematographyFrames(pre);
  const {intent}=spec.cinema;
  const [width,height]=spec.size;
  const frameDir=join(workDir,'frames'),cache=join(cacheDir,'cinema');
  await Promise.all([frameDir,cache].map(dir=>mkdir(dir,{recursive:true})));
  const session=createCineSession({workDir,signal});
  const records=[];
  let mounts=0, hits=0;
  const {resolveBinaryStamp}=await import('./editorial.mjs');
  const binary=await resolveBinaryStamp(process.env.JOLTEON_BIN||'jolteon');
  try {
    for(let frame=0;frame<spec.frames;frame++){
      signal?.throwIfAborted();
      const key=digest([PIPELINE,pre.fingerprint,binary,frame]);
      const file=join(cache,key+'.png');
      const prior=await cached(file);
      const {image,evidence,strictPass,summary,backend,renderer,samples,actualSpp=spec.spp,geometryUploads,mounts:resident}=prior??
        await session.renderFrame(pre,frames,{frame,width,height,engine:spec.engine,spp:spec.spp});
      const meta={evidence,strictPass,summary,backend,renderer,samples,actualSpp,geometryUploads,hash:digest(image)};
      if(prior)hits++;
      else {
        mounts=resident;
        await atomic(file,image);
        await atomic(file+'.json',JSON.stringify(meta));
      }
      await atomic(join(frameDir,'frame_'+String(frame).padStart(6,'0')+'.png'),image);
      records.push({...meta,cacheHit:Boolean(prior)});
      onFrame?.(frame+1,spec.frames);
    }
  } finally {await session.close()}
  const direction=adviseCinematography({frames:records.map(r=>r.evidence),intent:{...intent,sensorHeightMm:36}});
  const stats={framesTotal:spec.frames,framesTraced:spec.frames-hits,framesCached:hits,posesSampled:0,
    mounts,geometryUploads:records.reduce((n,r)=>n+(r.cacheHit?0:r.geometryUploads),0),backend:records[0].backend,engine:spec.engine,spp:spec.spp,shutterSamples:records[0].samples,
    refinedFrames:records.filter(r=>r.actualSpp>spec.spp).length,maxSpp:Math.max(...records.map(r=>r.actualSpp)),
    strictFailures:records.filter(r=>!r.strictPass).length,direction};
  await atomic(join(workDir,'cinema.json'),JSON.stringify({schema:PIPELINE,...stats,intent,records},null,2));
  return stats;
}
