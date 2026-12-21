// Host-only studio preview. A session binds the shot, model paths and editable draft revision.
// The client can animate numeric tracks, never supply arbitrary files or Jolt instructions.
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  defaultEditorialRoot, loadWorkspaceTimeline, resolveAllowedAssetRoots, resolveWorkspaceDir, updateWorkspaceTimeline,
} from "./editorial-api.mjs";
import { resolveConfinedPath, validateTimelinePathsConfined } from "./editorial.mjs";
import { readAccepted } from "./revision-store.mjs";
import { inspectGlbMetadata } from "./sequence-reel.mjs";
import { validateStageShotPlan, evaluateStageShotCinematographyFrames } from "./stage-shot.mjs";

function check(value, message, status = 400) {
  if (!value) throw Object.assign(Error(message), { status });
}
const available = (p) => !p.archived && !p.iteration?.archived &&
  p.glbs?.some(g => /^[^./\\][^/\\]*\.glb$/i.test(g.name) && g.name !== "layout.glb");
const modelName = (p) => p.displayName || p.name || p.id;

// Reject external images/buffers before passing local paths to a native importer.
async function checkGlb(file) {
  check(path.extname(file).toLowerCase() === ".glb", "Use a self-contained GLB.");
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(20);
    await handle.read(header, 0, 20, 0);
    const len = header.readUInt32LE(12);
    check(header.toString("ascii",0,4) === "glTF" && header.readUInt32LE(4) === 2 &&
      header.toString("ascii",16,20) === "JSON" && len > 0 && len < 64 * 1024 * 1024, "Invalid GLB header.");
    const bytes = Buffer.alloc(len);
    const {bytesRead} = await handle.read(bytes, 0, len, 20);
    check(bytesRead === len, "Incomplete GLB.");
    const gltf = JSON.parse(bytes.toString("utf8"));
    for (const entry of [...gltf.buffers ?? [], ...gltf.images ?? []]) {
      check(entry.uri === undefined || /^data:[^,]*;base64,/i.test(entry.uri), "Embed textures and buffers in this model first.");
    }
    return {gltf,binOffset:28+len};
  } finally { await handle.close(); }
}

// Fit active-scene world bounds, including nested GLB nodes. Convert to Stage's Z-up metres.
async function starterPlan(file) {
  const {gltf,binOffset} = await checkGlb(file);
  const { Matrix4, Box3, Vector3, Quaternion } = await import("three");
  const bounds = new Box3(), visited = new Set(), primitives=[];
  function visit(i, parent, depth) {
    const n = gltf.nodes?.[i];
    check(n && !visited.has(i) && depth < 256, "Invalid model hierarchy.");
    visited.add(i);
    const m = new Matrix4();
    if (n.matrix) m.fromArray(n.matrix);
    else m.compose(new Vector3(...(n.translation || [0,0,0])), new Quaternion(...(n.rotation || [0,0,0,1])), new Vector3(...(n.scale || [1,1,1])));
    m.premultiply(parent);
    for (const p of gltf.meshes?.[n.mesh]?.primitives || []) {
      const a = gltf.accessors?.[p.attributes?.POSITION];
      if (a?.min && a?.max) {
        bounds.union(new Box3(new Vector3(...a.min), new Vector3(...a.max)).applyMatrix4(m));
        primitives.push({a,m});
      }
    }
    for (const child of n.children || []) visit(child, m, depth+1);
  }
  for (const i of gltf.scenes?.[gltf.scene ?? 0]?.nodes || []) visit(i, new Matrix4(), 0);
  const {center, radius} = bounds.isEmpty() ? await inspectGlbMetadata(file) :
    {center:bounds.getCenter(new Vector3()).toArray(),radius:bounds.getSize(new Vector3()).length()/2};
  // Frame the complete arc, rather than a sphere around the diagonal of a
  // wide or tall assembly. Allow 10% margin on either side at the closest key.
  const target = [center[0], -center[2], center[1]], centre = new Vector3(...center);
  const vertical = Math.tan(17*Math.PI/180)*.8;
  const elevation=.32;
  const direction = az => new Vector3(Math.sin(az)*Math.cos(elevation),Math.sin(elevation),Math.cos(az)*Math.cos(elevation));
  let distance = bounds.isEmpty() ? Math.max(.08,radius*3.7) : .08;
  for(let i=0;i<=12&&!bounds.isEmpty();i++) {
    const normal=direction(-.34+i*.46/12);
    const right=new Vector3().crossVectors(new Vector3(0,1,0),normal).normalize();
    const up=new Vector3().crossVectors(normal,right);
    for(let j=0;j<8;j++){
      const corner=new Vector3(...["x","y","z"].map((k,d)=>(j&(1<<d) ? bounds.max : bounds.min)[k])).sub(centre);
      const extent=Math.max(Math.abs(corner.dot(up)),Math.abs(corner.dot(right))*9/16);
      distance=Math.max(distance,corner.dot(normal)+extent/vertical);
    }
  }
  // At the origin of a composite object there may be air. Prefer a sampled
  // front-facing POSITION near the image centre for the visibility check.
  let anchor=center, best=Infinity;
  const normal=direction(-.11);
  const stat=await fs.stat(file);
  if(stat.size<=64*1024*1024 && primitives.length){
    const bytes=await fs.readFile(file);
    const binStart=binOffset;
    if(bytes.toString("ascii",binStart-4,binStart)==="BIN\0"){
      for(const {a,m} of primitives){
        const v=gltf.bufferViews?.[a.bufferView];
        if(a.componentType!==5126||a.type!=="VEC3"||!Number.isInteger(a.count)||!v||v.buffer!==0||a.sparse)continue;
        const stride=v.byteStride||12, start=binStart+(v.byteOffset||0)+(a.byteOffset||0);
        if(!Number.isSafeInteger(start)||start<binStart||!Number.isSafeInteger(stride)||stride<12||
          start+(a.count-1)*stride+12>bytes.length)continue;
        const step=Math.max(1,Math.ceil(a.count*Math.min(primitives.length,8192)/8192));
        for(let j=0;j<a.count;j+=step){
          const offset=start+j*stride;
          const p=new Vector3(...[0,4,8].map(k=>bytes.readFloatLE(offset+k))).applyMatrix4(m);
          const rel=p.clone().sub(centre), front=rel.dot(normal);
          const score=rel.addScaledVector(normal,-front).lengthSq()-front*radius*.09;
          if(score<best){anchor=p.toArray();best=score;}
        }
      }
    }
  }
  const eye = (az) => {
    const p=direction(az).multiplyScalar(distance).add(centre);
    return [p.x,-p.z,p.y];
  };
  return {
    size:[1280,720],fps:24,frames:72,engine:"pt",spp:32,denoise:"oidn",tone:"agx",ev:.5,
    camera:{pos:[[0,eye(-.34)],[71/24,eye(.12)]],target,fov:34,fstop:4,focus:distance},
    env:{preset:"studio_soft",ev:1.5,bg_ev:1},sun:{az:35,el:32,power:5,temp:5300,angle:7},
    actors:[{id:"subject",model:"subject.glb"}],
    cinema:{intent:{subjectId:"subject",anchor,framing:[.5,.5],style:"portrait",allowCrossings:false},shutter:180,samples:3},
  };
}

async function createModelFilm(root, project) {
  check(project && available(project), "That model is no longer available.", 404);
  const model = project.glbs.find(g => /^[^./\\][^/\\]*\.glb$/i.test(g.name) && g.name !== "layout.glb");
  const asset = await resolveConfinedPath(project.dir,model.name,[project.dir],"model",{kind:"file"});
  await fs.mkdir(root,{recursive:true});
  check((await fs.lstat(root)).isDirectory(),"Unsafe film library.");
  const real = await fs.realpath(root);
  const workspaceId = "film-" + randomUUID(), dir = path.join(real,workspaceId);
  await fs.mkdir(dir,{mode:0o700});
  try {
    const file = path.join(dir,"subject.glb");
    await fs.copyFile(asset, file, fs.constants.COPYFILE_EXCL);
    const plan = await starterPlan(file);
    await updateWorkspaceTimeline(root,workspaceId,{
      expectedTimelineAbsent:true,
      timeline:{
        schema:"bluedraft.editorial.v1",title:modelName(project)+" · Portrait",size:plan.size,fps:plan.fps,
        shots:[{id:"portrait",kind:"stage_shot",plan}],audio:null,qa:{verify_visual:true,verify_boundaries:true,verify_sync:true,max_lag_ms:8},
      },
    });
    return {workspaceId, shotId:"portrait"};
  } catch (err) {
    // This directory has a unique server-generated id and no prior user contents.
    await fs.rm(dir,{recursive:true,force:true});
    throw err;
  }
}

async function readShot(root, assetRoots, workspaceId, shotId) {
  const dir = await resolveWorkspaceDir(root,workspaceId), allowedRoots=resolveAllowedAssetRoots(dir,assetRoots);
  const draft = await loadWorkspaceTimeline(dir);
  check(draft.timeline, "This film has no draft.",404);
  const timeline = await validateTimelinePathsConfined(draft.timeline,dir,allowedRoots);
  const shot = timeline.shots.find(s=>s.id===shotId && s.kind==="stage_shot");
  check(shot, "Choose a Stage shot in this film.",404);
  const accepted = await readAccepted(dir,{verify:false});
  const planFile = typeof shot.plan==="string" ? await resolveConfinedPath(dir,shot.plan,allowedRoots,"shot plan",{kind:"file"}) : null;
  const planBytes = planFile ? await fs.readFile(planFile,"utf8") : null;
  const plan = planFile ? JSON.parse(planBytes) : structuredClone(shot.plan);
  plan.fps ??= timeline.fps;
  plan.size ??= timeline.size;
  const spec = validateStageShotPlan(plan);
  check(!spec.actors.some(a=>a.clip || a.materials.length || a.visibleWindow) && !spec.lights.length && !spec.backdrop,
    "Use Build for shots with rig clips, material overrides, visibility windows, practical lights or stars.",422);
  // Inline a path plan on save. Keep the original plan file intact, including relative paths in nested folders.
  const base = planFile ? path.dirname(planFile) : dir;
  const assets = new Map();
  const resolveAsset = async (ref,kind) => {
    const file=await resolveConfinedPath(base,ref,allowedRoots,kind,{kind:"file"});
    if (kind==="model") await checkGlb(file);
    else check(/\.(hdr|exr)$/i.test(file),"Choose an HDR or EXR environment.");
    const stat=await fs.stat(file);
    assets.set(file,{mtimeMs:stat.mtimeMs,size:stat.size,ino:stat.ino});
    return planFile ? path.relative(dir,file) : ref;
  };
  for(const actor of plan.actors) actor.model=await resolveAsset(actor.model,"model");
  // Keep renderer and export aligned on the resident path after saving a legacy shot.
  plan.cinema ??= {};
  if(plan.env?.path) plan.env.path=await resolveAsset(plan.env.path,"environment");
  const verifyAssets=async()=>{
    for(const [file,old] of assets){
      const stat=await fs.lstat(file);
      check(stat.isFile() && stat.ino===old.ino && stat.mtimeMs===old.mtimeMs && stat.size===old.size &&
        await fs.realpath(file)===file,"Model changed. Close and reopen this shot.",409);
    }
  };
  const save=async edited=>{
    await verifyAssets();
    if(planFile) check((await fs.readFile(planFile,"utf8"))===planBytes,"Source plan changed. Reopen this shot.",409);
    await updateWorkspaceTimeline(root,workspaceId,{
      timeline:{...timeline,shots:timeline.shots.map(s=>s===shot?{...s,plan:edited}:s)},
      expectedRevisionId:accepted?.accepted?.revisionId,
      ...(draft.timelineSha256 ? {expectedTimelineSha256:draft.timelineSha256} : {expectedTimelineAbsent:true}),
    },{assetRoots});
  };
  return {dir,allowedRoots,save,verifyAssets,plan,external:!!planFile,title:timeline.title};
}

// Only expose normalized tracks. Edits are overlays on the immutable source plan.
function controlsFor(plan) {
  const s=validateStageShotPlan(plan);
  const tracks={ev:s.ev};
  for(const k of ["pos","target","fov","focus","fstop","roll"]) tracks["camera."+k]=s.camera[k];
  tracks["camera.shift"]=s.camera.shift??[{t:0,v:[0,0],ease:"smooth"}];
  for(const k of ["az","el","power","temp"]) tracks["sun."+k]=s.sun?.[k] || [{v:{az:35,el:30,power:0,temp:5000}[k],t:0,ease:"smooth"}];
  s.actors.forEach((a,i)=>{
    for(const k of ["pos","rot","scale"]) tracks["actors."+i+"."+k]=a[k];
  });
  if (s.cinema?.direct) {
    // Preserve the directing rule for subject, lens or lighting edits. Explicit
    // reframing bakes the camera to editable keys at the original frame rate.
    check(s.frames<=4096,"Split long camera tracks into shots of 4096 frames or fewer.");
    const frames=evaluateStageShotCinematographyFrames({spec:s,resolvedActors:s.actors});
    const zup=([x,y,z])=>[x,-z,y];
    tracks["camera.pos"]=frames.map((f,i)=>({t:i/s.fps,v:zup(f.eye),ease:"linear"}));
    tracks["camera.target"]=frames.map((f,i)=>({t:i/s.fps,v:zup(f.target),ease:"linear"}));
    tracks["camera.fov"]=frames.map((f,i)=>({t:i/s.fps,v:f.fov,ease:"linear"}));
  }
  return tracks;
}

function applyChanges(plan,tracks,changes) {
  check(changes && typeof changes==="object" && !Array.isArray(changes),"Provide shot edits.");
  const copy=structuredClone(plan);
  if(copy.cinema?.direct && ["camera.pos","camera.target","camera.fov"].some(k=>Object.hasOwn(changes,k))){
    delete copy.cinema.direct;
    for(const key of ["pos","target","fov"])copy.camera[key]=tracks["camera."+key];
  }
  if(Object.hasOwn(changes,"camera.focus"))copy.cinema.lockFocus=false;
  for(const [key,track] of Object.entries(changes)) {
    check(Object.hasOwn(tracks,key) && Array.isArray(track) && track.length>0,"Unexpected camera or subject setting.");
    const dims=tracks[key][0].v?.length;
    const values=track.map(k=>{
      check(k && typeof k==="object","Provide a keyframe.");
      const valid=dims ? Array.isArray(k.v) && k.v.length===dims && k.v.every(Number.isFinite) : Number.isFinite(k.v);
      check(valid && Number.isFinite(k.t) && typeof k.ease==="string","Use finite keyframes.");
      if(key==="camera.shift")check(k.v.every(v=>Math.abs(v)<=1),"Use a lens shift from −1 to 1.");
      if(key.endsWith(".scale")) check(k.v.every(v=>v>=1e-4 && v<=1e5),"Choose a positive scale.");
      return [k.t,k.v,k.ease];
    });
    const [group,field,axis]=key.split(".");
    if(group==="actors") copy.actors[Number(field)][axis]=values;
    else if(group==="ev") copy.ev=values;
    else {
      if(group==="sun") copy.sun??={az:35,el:30,power:0,temp:5000};
      copy[group][field]=values;
    }
  }
  validateStageShotPlan(copy);
  return copy;
}

const createSession=async(options)=>(await import("./cine-session.mjs")).createCineSession(options);
export function createCinePreviewHost({projects,editorialRoot,assetRoots,create=createSession}) {
  const root=defaultEditorialRoot(editorialRoot);
  const sessions=new Map();
  let opening=0, stopped=false;
  function dispose(s) {
    if(s.done)return s.done;
    sessions.delete(s.token);
    clearTimeout(s.expiry);
    s.abort.abort();
    return s.done=(async()=>{
      try{await s.worker.close();}
      finally{await fs.rm(s.workDir,{recursive:true,force:true});}
    })();
  }
  function refresh(s){
    clearTimeout(s.expiry);
    s.expiry=setTimeout(()=>void dispose(s).catch(()=>{}),15*60_000);
    s.expiry.unref?.();
  }
  async function open({workspaceId,shotId}){
    check(sessions.size+opening<3,"Close another live shot before opening this one.",429);
    opening++;
    let workDir;
    try{
      const shot=await readShot(root,assetRoots,workspaceId,shotId);
      const {plan}=shot, tracks=controlsFor(plan);
      const token=randomUUID(),abort=new AbortController();
      workDir=await fs.mkdtemp(path.join(os.tmpdir(),"bluedraft-shot-"));
      const resolveBound=async(_base,ref,_roots,label)=>{
        const file=await resolveConfinedPath(shot.dir,ref,shot.allowedRoots,label,{kind:"file"});
        check(/\.(glb|hdr|exr)$/i.test(file),"Unsupported preview asset.");
        return file;
      };
      const worker=await create({baseDir:shot.dir,allowedRoots:shot.allowedRoots,resolveConfinedPath:resolveBound,workDir,signal:abort.signal});
      const s={...shot,tracks,worker,token,workDir,abort,seq:0,queue:Promise.resolve()};
      if(stopped){await dispose(s);check(false,"Studio stopped.",503);}
      sessions.set(token,s);
      refresh(s);
      return {token,title:shot.title,tracks,workspaceId,shotId,external:shot.external,
        lockFocus:!!plan.cinema.lockFocus,direct:!!plan.cinema.direct,
        subjectId:plan.cinema.intent?.subjectId||plan.actors[0].id,
        frames:plan.frames,fps:plan.fps,size:plan.size,actors:plan.actors.map(a=>a.id),engine:plan.engine??"pt"};
    }catch(err){if(workDir)await fs.rm(workDir,{recursive:true,force:true});throw err;}
    finally{opening--;}
  }
  async function run(body,cancelled=()=>false){
    check(!stopped,"Studio stopped.",503);
    const {action}=body;
    if(action==="models")return {models:projects().filter(available).map(p=>({
      id:p.id,label:modelName(p),workspace:p.workspace,cover:p.studioCover?.url||p.heroCardUrl||p.thumbnailUrl||null,
    }))};
    if(action==="create")return createModelFilm(root,projects().find(p=>p.id===body.projectId));
    if(action==="open")return open(body);
    const s=sessions.get(body.token);
    check(s,"Live preview expired. Reopen the shot.",410);
    if(action==="close"){await dispose(s); return {closed:true};}
    refresh(s);
    check(action==="frame" || action==="save","Unknown live shot action.");
    const plan=applyChanges(s.plan,s.tracks,body.changes);
    if(action==="save") {
      await s.save(plan);
      await dispose(s).catch(()=>{});
      return {saved:true};
    }
    const {seq,engine,spp,frame}=body;
    check(Number.isSafeInteger(seq) && seq>s.seq,"Superseded frame.",409);
    check(Number.isInteger(frame) && frame>=0 && frame<plan.frames,"Invalid frame.");
    check((engine==="realtime" && spp===1) || (engine==="pt" && [4,24,96].includes(spp)),"Unsupported preview quality.");
    const [w,h]=plan.size;
    const ratio=Math.min(1,(spp===1?560:960)/Math.max(w,h));
    const even=x=>Math.round(x*ratio/2)*2;
    const width=even(w),height=even(h);
    check(Math.min(width,height)>=64,"Choose a less extreme aspect ratio.");
    s.seq=seq;
    // Keep the worker mounted. At most one operation is in flight, and only the newest pending edit is executed.
    const live=()=>check(!cancelled() && !s.done && s.seq===seq,"Superseded frame.",409);
    const task=s.queue.then(async()=>{
      live();
      await s.verifyAssets();
      live();
      const result=await s.worker.preview({plan,frame,spp,engine,width,height});
      live();
      const depth=result.depth instanceof Float32Array && result.depth.length===width*height ? result.depth : null;
      return {seq,frame,width,height,spp,engine,backend:result.backend,advice:result.advice,
        focus:result.evidence?.focus, mounts:result.mounts,
        image:"data:image/png;base64,"+result.image.toString("base64"),
        // Row-major float32 little-endian forward distance. Compression is for transport only.
        depth:depth ? deflateSync(Buffer.from(depth.buffer,depth.byteOffset,depth.byteLength),{level:1}).toString("base64") : null};
    });
    s.queue=task.then(()=>{},()=>{});
    return task;
  }
  async function handle({req,res,onHost,readBody,sendJson}){
    res.setHeader("Cache-Control","private, no-store");
    try{
      check(onHost && req.headers.origin && req.headers["x-bluedraft-build"]==="1","Edit this film on the host computer.",403);
      check(req.method==="POST","POST required.",405);
      check(/^application\/json\b/i.test(req.headers["content-type"]||""),"JSON required.",415);
      const body=JSON.parse(await readBody(req,4*1024*1024));
      check(body && typeof body==="object","Provide a shot request.");
      const data=await run(body,()=>res.destroyed);
      if(res.destroyed && body.action==="open") await dispose(sessions.get(data.token));
      if(!res.destroyed)sendJson(req,res,200,data);
    } catch(err) {
      if(!res.destroyed) sendJson(req,res,err.status|| (err instanceof SyntaxError ? 400 : 500),
        {error:err instanceof SyntaxError ? "Invalid film data." : String(err.message||"Preview failed").slice(0,400)});
    }
  }
  return {handle,run,close(){stopped=true;return Promise.allSettled([...sessions.values()].map(dispose));}};
}
