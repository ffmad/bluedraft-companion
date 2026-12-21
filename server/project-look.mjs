// Presentation is a small data file, never executable shader source. Source
// libraries and archived iterations stay immutable. Their local overlays
// travel in the next archive, not in the original workspace or history.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { lookFile, projectLook, surfaceHint } from "@bluedraft/brain/shaders.mjs";

const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function location(project,store) {
  const file = path.join(project.dir,lookFile);
  if (project.canDelete && !project.historyRoot) return {file, target:file};
  const target = path.join(store,"looks",digest(JSON.stringify([project.id,project.dir]))+".json");
  return {file:fs.lstatSync(target,{throwIfNoEntry:false}) ? target : file, target};
}
export function readLook(project,store) {
  try {
    const {file} = location(project,store);
    const stat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat) return {lookRevision:"new"};
    if (!stat.isFile() || stat.size>16384) throw Error();
    const data = fs.readFileSync(file);
    const look = projectLook(JSON.parse(data));
    if (!look) throw Error();
    return {look,lookRevision:digest(data)};
  } catch {
    return {lookError:"The project look is invalid or unsupported. The file was left unchanged."};
  }
}
const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
export function saveLook(project,store,body) {
  if (project.archived) fail(403,"Archived projects are read-only.");
  const look = projectLook(body?.look);
  if (!look) fail(400,"Invalid project look.");
  const {target} = location(project,store);
  const parent=path.dirname(target);
  if (parent !== project.dir) fs.mkdirSync(parent,{recursive:true,mode:0o700});
  if (!fs.lstatSync(parent).isDirectory()) fail(409,"The project location changed.");
  const current=readLook(project,store);
  if (current.lookError || current.lookRevision !== body.revision)
    fail(409,current.lookError || "The project look changed. Reload to see the latest settings.");
  const data=JSON.stringify(look,null,2)+"\n";
  const lookRevision=digest(data);
  if (current.lookRevision !== lookRevision) {
    const temp = path.join(parent,".look-"+crypto.randomUUID()+".tmp");
    fs.writeFileSync(temp,data,{flag:"wx",mode:0o600});
    try { fs.renameSync(temp,target); }
    catch (error) { fs.unlinkSync(temp); throw error; }
  }
  return {look,lookRevision};
}

const execute=promisify(execFile);
export async function renderLookModel(project,body,cli) {
  const look=projectLook(body?.look);
  const asset = project.glbs.find(g=>g.name===body?.asset);
  if (!look || !asset || !/^[^/\\]+\.glb$/i.test(asset.name)) fail(400,"Choose a project model and a valid look.");
  const model = path.join(project.dir,asset.name);
  if (!fs.lstatSync(model).isFile()) fail(400,"Expected a local model.");
  const folder=await fs.promises.mkdtemp(path.join(os.tmpdir(),"bd-look-"));
  try {
    const src=path.join(folder,lookFile), dst=path.join(folder,"preview.glb");
    await fs.promises.writeFile(src,JSON.stringify(look));
    const {stdout}=await execute(cli,["apply-look",model,"--look",src,"--out",dst,"--json"],
      {timeout:30000,maxBuffer:4*1024*1024});
    const {applied, unsupported}=JSON.parse(stdout);
    return {bytes:await fs.promises.readFile(dst), count:applied.length, unsupported};
  } finally { await fs.promises.rm(folder,{recursive:true,force:true}); }
}

// A baked atlas may have one material name for dozens of different finishes.
// Route only exact part IDs. Do not expose the recipe, asset paths or images.
const presetEffects=new Map([
  ["breccia","stone"],["breccia-cut","stone"],["weathered-flagstone","stone"],
  ["ash-glaze","glaze"],["ink-velvet","nap"],["old-brass","metal"],["honey-oak","timber"]
]);
// Internal only. Never let an HTTP progress payload choose a folder to read.
// Snapshots are small and bind styling to one immutable, verified GLB.
export const recordedFinish=Symbol("companion.finish");
export function snapshotFinish(dir) {
  const project={dir,canDelete:true};
  const {look,lookError}=readLook(project);
  if(lookError)return;
  const hints=surfaceHints(project)??{};
  if(!look&&!Object.keys(hints).length||Object.keys(hints).length>512)return;
  return {look,hints};
}
export function surfaceHints(project,archive){
  const read=name=>{
    if(archive){
      const entry=archive.files.find(f=>f.path===name);
      if(!entry || entry.data.length>426668)return {};
      return JSON.parse(Buffer.from(entry.data,"base64"));
    }
    const file=path.join(project.dir,name);
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat?.isFile()||stat.size>320000||stat.nlink!==1)return {};
    return JSON.parse(fs.readFileSync(file,"utf8"));
  };
  // Natural, disabled and unsaved looks still need every available control.
  // The bake determines which surfaces exist. The look only changes their gains.
  try{
    if(!archive && project.iteration?.embeddedFinish && project.iteration.layoutOnly)
      return read(".preview-hints.json");
    const {part_styles,styles}=read("bake_config.json");
    if(!part_styles||!styles)return;
    const recipes=read("studio.surfaces.json");
    const pairs=[];
    for(const [part,id] of Object.entries(part_styles)){
      if(!/^[A-Za-z]\w{0,90}$/.test(part)||typeof id!=="string"||!Object.hasOwn(styles,id))continue;
      const style=styles[id];
      if(!style||style.transmission||style.alpha_mode&&style.alpha_mode!=="OPAQUE")continue;
      // Light-emitting parts keep their authored response, even if their
      // names or metallic base also suggest a surface preset.
      const emission=style.emissive;
      if(style.emissive_strength>0 ||
        (Array.isArray(emission) && emission.some(channel=>channel>0)) ||
        (typeof emission==="string" && !/^#?0{6}$/.test(emission)))continue;
      const dir=style.plate?.dir;
      const preset=typeof dir==="string"&&Object.hasOwn(recipes,dir)?recipes[dir]?.preset:null;
      const effect=presetEffects.get(preset)??surfaceHint({material:id,part,metalness:style.metallic});
      if(effect)pairs.push([part,effect]);
    }
    if(pairs.length)return Object.fromEntries(pairs);
  }catch{ /* An incomplete or unfamiliar recipe provides no hints. */ }
}
