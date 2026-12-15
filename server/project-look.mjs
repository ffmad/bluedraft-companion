// Presentation is a small data file, never executable shader source. Source
// libraries and archived iterations stay immutable. Their local overlays
// travel in the next archive, not in the original workspace or history.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { lookFile, projectLook } from "../packages/design-brain/shaders.mjs";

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
