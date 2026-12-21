// Agent-authored source is data. Only Companion invokes installed binaries.
// Inputs and compiler outputs never share a write capability with the model.
import fs from "node:fs";
import path from "node:path";
import {validateSequenceSpecs,sequenceLines} from "./agent-sequence.mjs";
import {jointLines,validateJointSpecs} from "./agent-motion.mjs";
import {bodyLines} from "./body-motion.mjs";
import {mappedPrints} from "./studio-prints.mjs";
import {measuredDimension} from "../src/utils/designScope.ts";

const name=/^[a-zA-Z][a-zA-Z_0-9]{0,90}$/;
const allowed=/^(?:(?:sub|parts|children|rooms|source)\/){0,8}(?:[\w-]+\.(?:bp\.toml|sculta)|bake_config\.json)$/;
const special=/^(?:studio\.art\.json|studio\.model\.json|studio\.surfaces\.json)$/;
const safeMap=/^(?:decals|materials)\/[\w-]+(?:\/[\w-]+)?\.png$/;
export const isAuthorFile=f=>allowed.test(f)||special.test(f);
export const isArtFile=f=>special.test(f)||safeMap.test(f);
const fail=msg=>{throw Error(msg)};
const json=JSON.stringify;
const decimal=n=>Number(n.toFixed(6));
export function localFile(root,rel){
  if(typeof rel!=="string"||rel.length>210||/^(?:[a-z]:|\/)|\\|\0/i.test(rel)||rel.split("/").some(s=>!s||s.startsWith(".")))
    fail("Use a relative project filename.");
  let dir=root;
  for(const key of rel.split("/")){
    dir=path.join(dir,key);
    const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
    if(stat && (stat.isSymbolicLink()||!stat.isDirectory()&&(!stat.isFile()||stat.nlink!==1)))fail("Only regular project files are supported.");
  }
  return dir;
}
function checkRecipe(v,depth=0){
  if(depth>24)fail("Recipe nesting too deep.");
  if(typeof v==="string"&&/(?:^\s*[~/]|\.\.|\\|[\x00-\x1F]|^\s*(?!builtin:)[\w+-]+:)/i.test(v))fail("Only project-relative materials are allowed.");
  if(v&&typeof v==="object")for(const [k,f] of Object.entries(v)){
    if(["__proto__","constructor","prototype"].includes(k))fail("Invalid recipe key.");
    if(["size","resolution","res"].includes(k)&&typeof f==="number"&&f>4096)fail("Use atlas sizes up to 4096 px.");
    checkRecipe(f,depth+1);
  }
}
export function checkSource(file,text){
  if(!isAuthorFile(file)||file.endsWith("solved_params.sculta")||typeof text!=="string"||!text.trim()||text.length>320000||text.includes("\0"))
    fail("Write only editable project sources, no commands or binary files.");
  if(file.endsWith(".json")){
    const obj=JSON.parse(text);
    if(!obj||Array.isArray(obj)||typeof obj!=="object")fail("Use a JSON object.");
    if(!special.test(file))checkRecipe(obj);
    return;
  }
  if(/\.\.[\/\\]|\\|(?:^|[\s"'=])(?:[~\/]|[a-z]:[\/])(?=[\w.~-])|:\/\//im.test(text.replace(/\s+\/\s+/g,"/")) ||
     /\b(?:load|load_scene|load_solid|import|include|export|write|read|save)\s*\(/i.test(text) ||
     /\b(?:scripts?|hooks?|[a-z_]*_script|[a-z_]*_cmd|executable|agent|emit_ecad\s*=\s*true)\b\s*(?:["']?\s*=|$)/im.test(text))
    fail("External paths, imports and executable build steps are unavailable. Use inline geometry or project geometry_libraries.");
}
export function put(root,file,text){
  checkSource(file,text);
  const dest=localFile(root,file);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,text,{mode:0o600});
}
export function readSources(dir){
  const files={};
  let size=0;
  for(const rel of fs.readdirSync(dir,{recursive:true}).sort()){
    if(!isAuthorFile(rel)||rel.endsWith("solved_params.sculta"))continue;
    const file=localFile(dir,rel);
    if(!fs.statSync(file).isFile())continue;
    size+=fs.statSync(file).size;
    if(size>1000000)fail("Project source exceeds the agent workspace budget.");
    files[rel]=fs.readFileSync(file,"utf8");
  }
  return files;
}
export function applyChanges(dir,action,keepFinish=false) {
  if(keepFinish && (["art","look","surfaces","calibration"].some(key=>action[key]!==undefined) ||
    action.model?.bake!==undefined || [...(Array.isArray(action.files)?action.files:[]),...(Array.isArray(action.edits)?action.edits:[])].some(f=>
      /(?:^|\/)bake_config\.json$|^studio\.(?:art|surfaces)\.json$/.test(f?.path))))
    fail("Finishes are locked. Only edit the shape and motion. Leave material recipes, textures and artwork untouched.");
  const files=new Map();
  if(action.files!=null&&!Array.isArray(action.files))fail("files must be a list of {path,text}.");
  for(const f of action.files||[]){
    if(typeof f?.path!=="string"||files.has(f.path))fail("Use unique project paths.");
    files.set(f.path,typeof f.text==="object"&&f.path.endsWith(".json")?json(f.text,null,2):f.text);
  }
  if(action.edits!=null&&!Array.isArray(action.edits))fail("edits must be a list.");
  const replaced=new Set(files.keys());
  for(const e of action.edits||[]){
    if(replaced.has(e?.path))fail("Choose a complete file or edits, not both for "+e.path);
    if(typeof e?.path!=="string"||!isAuthorFile(e.path)||typeof e.find!=="string"||!e.find||typeof e.replace!=="string")fail("Use {path,find,replace}.");
    const text=files.get(e.path)??fs.readFileSync(localFile(dir,e.path),"utf8");
    const pos=text.indexOf(e.find);
    if(pos<0||pos!==text.lastIndexOf(e.find))fail("Edit must match exactly once in "+e.path+" near "+e.find.slice(0,64));
    files.set(e.path,text.replace(e.find,()=>e.replace));
  }
  // A provider often redraws just one map. Keep the other editable layers
  // as well as their PNGs. A leftover PNG in the temporary workspace can
  // make an incomplete source package look valid during a strict build.
  const vectors="studio.art.json";
  if(action.art!=null||files.has(vectors)){
    const prior=localFile(dir,vectors);
    const previous=fs.existsSync(prior)?JSON.parse(fs.readFileSync(prior,"utf8")):{};
    const patch=files.has(vectors)?JSON.parse(files.get(vectors)):{};
    for(const delta of [patch,action.art??{}]){
      if(!delta||typeof delta!=="object"||Array.isArray(delta))fail("Use a named map of artwork.");
    }
    const layers={...previous,...patch,...action.art};
    for(const shapes of Object.values(layers))if(Array.isArray(shapes)){
      for(const s of shapes)if(Array.isArray(s)&&typeof s[2]==="string"&&/^\d{1,4}(?:\.\d+)?$/.test(s[2]))s[2]=Number(s[2]);
    }
    files.set(vectors,json(layers,null,2));
  }
  if(action.model!=null){
    const {sculta,bake,...meta}=action.model;
    if(sculta!==undefined)files.set("root.sculta",Array.isArray(sculta)?sculta.join("\n"):sculta);
    if(bake!==undefined)files.set("bake_config.json",json(bake,null,2));
    files.set("studio.model.json",json(meta,null,2));
  }
  if(files.has("studio.surfaces.json"))fail("Use the surfaces field to update photo or procedural recipes.");
  if(files.size>96)fail("Split changes over multiple steps.");
  for(const [rel,text] of files){localFile(dir,rel);checkSource(rel,text)}
  for(const [rel,text] of files)put(dir,rel,text);
  return [...files.keys()];
}

// Rasterise only primitive path data. No user SVG, URLs, fonts or XML enter
// the decoder. Keep the vector instructions alongside their baked PNGs.
export async function renderArt(dir){
  const src=path.join(dir,"studio.art.json");
  if(!fs.existsSync(src))return [];
  const maps=Object.entries(JSON.parse(fs.readFileSync(src,"utf8")));
  if(maps.length>16)fail("Use up to 16 artwork maps per build.");
  const {default:sharp}=await import("sharp");
  for(const [rel,shapes] of maps){
    if(!safeMap.test(rel)||!Array.isArray(shapes)||shapes.length>500)fail("Use decals/name.png or materials/name/albedo.png and an array of paths.");
    let svg='<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1000 1000">';
    for(const [colour,d,width] of shapes){
      if(!/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(String(colour))||typeof d!=="string"||d.length>18000||
        !/^[MmLlHhVvQqTtCcSsAaZz0-9\s,.-]+$/.test(d)||width!=null&&(!Number.isFinite(width)||width<0||width>1000))fail("Invalid artwork. Use [#rrggbb, SVG path data, optional positive stroke width].");
      svg+='<path d="'+d+'" '+(width?'fill="none" stroke="'+colour+'" stroke-linecap="round" stroke-linejoin="round" stroke-width="'+width+'"':'fill="'+colour+'"')+'/>';
    }
    const file=localFile(dir,rel);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const png=await sharp(Buffer.from(svg+"</svg>")).png().toBuffer();
    fs.writeFileSync(file,png,{mode:0o600});
  }
  return maps.map(([rel])=>rel);
}

// Optional measured proxies for a free-form Sculta scene. Full, hand-authored
// root/child blueprints are the other path and are never synchronized here.
const endMarker="\n# Companion measured scale\n";
// Sculta can reuse one mesh across many named solids, with a rigid
// transform on each root. Measure transformed vertices, not the rotated
// corners of an accessor box (those can overestimate curved parts).
// This reads the restricted local compiler's output only.
export async function measuredSolids(glb){
  const doc=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
  if(!Array.isArray(doc.nodes)||doc.nodes.some(n=>n.children?.length||n.skin!=null||n.weights?.length||n.matrix))
    fail("Measured mode needs flat static Sculta solids. Use a native blueprint to describe a hierarchy.");
  const nodes=doc.nodes.filter(n=>n.mesh!=null);
  if(!nodes.length||new Set(nodes.map(n=>n.name)).size!==nodes.length)fail("Export distinct named solids.");
  for(const n of nodes)if(typeof n.name!=="string"||!name.test(n.name))
    fail("Give every visible solid an identifier starting with a letter. Use letters, digits and underscores.");
  const bounds=new Map();
  if(nodes.some(n=>n.translation||n.rotation||n.scale)){
    if(doc.buffers?.some(b=>b.uri!=null)||doc.images?.some(i=>i.uri!=null)||doc.extensionsRequired?.length)
      fail("Measure embedded, uncompressed Sculta geometry.");
    const {NodeIO,getBounds}=await import("@gltf-transform/core");
    const parsed=await new NodeIO().readBinary(glb);
    const instances=new Map(parsed.getRoot().listNodes().filter(n=>n.getMesh()).map(n=>[n.getName(),n]));
    for(const n of nodes){
      if(!(n.translation||n.rotation||n.scale))continue;
      const solid=instances.get(n.name);
      if(!solid||solid.getMesh().listPrimitives().some(p=>p.listTargets().length))
        fail("Use static, named solid instances.");
      bounds.set(n.name,getBounds(solid));
    }
  }
  return nodes.map(n=>{
    const primitives=doc.meshes?.[n.mesh]?.primitives;
    if(!primitives?.length)fail("A solid has no mesh primitives.");
    const attrs=primitives.map(p=>doc.accessors?.[p.attributes?.POSITION]);
    if(attrs.some(a=>!a?.min||!a?.max))fail("A solid has no position bounds.");
    const world=bounds.get(n.name);
    const min=[0,1,2].map(i=>(world?world.min[i]:Math.min(...attrs.map(a=>a.min[i])))*1000);
    const max=[0,1,2].map(i=>(world?world.max[i]:Math.max(...attrs.map(a=>a.max[i])))*1000);
    if(min.some((v,i)=>!Number.isFinite(v)||!Number.isFinite(max[i])||max[i]<v))fail("Invalid position bounds.");
    const p=doc.materials?.[primitives[0].material]?.pbrMetallicRoughness;
    const material=(p?.metallicFactor??0)>.45?"anodized_metal":(p?.roughnessFactor??0.5)<.30?"glossy_polymer":"matte_polymer";
    return {id:n.name,min,max,material};
  });
}

export async function measureScene(work,request,tool,onMeasured){
  const def=path.join(work,"studio.model.json");
  if(!fs.existsSync(def))return;
  const root=request.root;
  const meta=JSON.parse(fs.readFileSync(def,"utf8"));
  if(meta.manual===true)return;
  if(root!=="root.bp.toml"||request.objective==="exact_replica")fail("Use native files with the original root and evidence.");
  const raw=fs.readFileSync(localFile(work,"root.sculta"),"utf8").split(endMarker)[0].trim();
  if(!/^units\(\s*["']mm["']\s*\)/.test(raw))fail('Begin root.sculta with units("mm").');
  checkSource("root.sculta",raw);
  const scratch=path.join(work,".studio.sculta");
  fs.rmSync(path.join(work,".studio.glb"),{force:true});
  fs.writeFileSync(scratch,raw,{mode:0o600});
  try{await tool("sculta",["eval","--strict","--scene","--out",".studio.glb",".studio.sculta"])}
  finally{fs.rmSync(scratch,{force:true})}
  const glb=fs.readFileSync(path.join(work,".studio.glb"));
  const list=await measuredSolids(glb);
  return writeMeasuredScene(work,request,meta,raw,list,undefined,onMeasured);
}

// Measured imports enter here only after the restricted reader has checked
// every recipe and independently measured the solids in a private directory.
// The same emitter supplies joints, geometry units and envelopes for both.
export function writeMeasuredScene(work,request,meta,raw,list,preservedScale,onMeasured) {
  const root=request.root;
  const size=[0,1,2].map(i=>decimal(Math.max(...list.map(p=>p.max[i]))-Math.min(...list.map(p=>p.min[i]))));
  const measure=measuredDimension(request.scope);
  const factor=preservedScale??(measure?.dimension?measure.mm/size[["width","height","depth"].indexOf(measure.dimension)]:1);
  if(!Number.isFinite(factor)||factor<=0)fail("Check the provided scale.");
  const val=n=>json(decimal(n)+" * S"),vec=v=>"["+v.map(val).join(",")+"]";
  const budget=request.scope?.purpose==="game"?{}:{max_tris:460000,max_materials:48,max_vram_mb:192,max_draw_calls:Math.max(96,list.length)};
  const recipe=path.join(work,"bake_config.json");
  if(request.scope?.purpose!=="game"&&fs.existsSync(recipe)&&JSON.parse(fs.readFileSync(recipe,"utf8")).decals?.length)
    budget.max_texel_density_ratio=8;
  const bp=["[meta]","name = "+json((request.name||"Design").replace(/[^\p{L}\p{N} ._-]/gu," ").slice(0,100)),'category = "design"','units = "mm"'];
  if(Object.keys(budget).length)bp.push("[meta.budget]",...Object.entries(budget).map(([k,v])=>k+" = "+v));
  bp.push("[envelope]",...["width","height","depth"].map((k,i)=>k+" = "+val(size[i])),
    "[vars]","S = "+Number(factor.toPrecision(10)),"[build]",'root_sculta = "root.sculta"','bake_config = "bake_config.json"');
  const sc=[raw+endMarker.trimEnd(),"_bd_scale = "+Number(factor.toPrecision(10))+" # @bluedraft S"];
  for(const {id,min,max,material} of list){
    const details=Object.hasOwn(meta.parts||{},id)?meta.parts[id]:{};
    const center=min.map((x,i)=>(x+max[i])/2);
    const extent=min.map((x,i)=>max[i]-x);
    bp.push("[[parts]]","id = "+json(id),"label = "+json(details.label||id.replaceAll("_"," ")),"layer = "+json(details.layer||id),
      'role = '+json(details.role||"structure"),'shape = '+json(details.shape||"box"),'material_class = '+json(details.material_class||material),
      "mesh_patterns = ["+json(id)+"]","pos = "+vec(center),"size = "+vec(extent));
    sc.push(id+" = "+id+" | scale(_bd_scale,_bd_scale,_bd_scale)");
  }
  for(const {id,min} of list)if(Math.abs(min[1])<0.001)bp.push("[[constraints]]",'kind = "grounded"',"part = "+json(id));
  let normalized=[];
  const dimension=n=>decimal(n)+" * S";
  if(meta.joints!=null){
    if(meta.joints.length&&request.scope?.motion==="fixed")fail("This design was requested as static.");
    if(meta.joints.length&&/\[\[\s*joints\s*\]\]/.test(meta.extraToml||""))fail("Choose model.joints or native joint tables, not both.");
    normalized=validateJointSpecs(meta.joints,new Set(list.map(p=>p.id)),{
      maxEnvelopeSpan:Math.max(...size),maxJoints:meta.joints.length,
    });
    bp.push(...jointLines(normalized,factor,dimension));
  }
  if(meta.sequences!=null){
    const sequences=validateSequenceSpecs(meta.sequences,normalized,{motion:request.scope?.motion});
    if(sequences.length&&/\[\[\s*sequences(?:\.steps)?\s*\]\]/.test(meta.extraToml||""))fail("Choose model.sequences or native sequence tables, not both.");
    bp.push(...sequenceLines(sequences,normalized,factor,dimension));
  }
  if(request.scope?.motion==="fixed"&&meta.bodies===undefined){
    bp.push(...bodyLines([{id:"assembly",mode:"fixed",parts:list.map(p=>p.id)}],new Set(list.map(p=>p.id)),normalized));
  }
  if(meta.bodies!==undefined){
    if(request.scope?.motion==="fixed"&&(!Array.isArray(meta.bodies)||meta.bodies.some(b=>b?.mode!=="fixed")))fail("Use fixed bodies for a static design.");
    bp.push(...bodyLines(meta.bodies,new Set(list.map(p=>p.id)),normalized));
  }
  if(meta.extraToml!=null)bp.push(String(meta.extraToml));
  put(work,"root.sculta",sc.join("\n")+"\n");
  put(work,root,bp.join("\n")+"\n");
  if(!fs.existsSync(path.join(work,"bake_config.json")))put(work,"bake_config.json",json({preset:"industrial_clean",resolution:2048}));
  onMeasured?.({scale:Number(factor.toPrecision(10))});
  return list.map(x=>x.id);
}

// In measured scenes printed artwork needs a separate texel budget from the
// room-sized surfaces. Keep the normal 2.5x uniformity check for every other
// surface. The engine still checks the macro minimum, whole-scene maximum,
// memory use, UV stretch and material calibration on the actual finished GLB.
export function printTargets(recipe,ids) {
  const mapped=mappedPrints(recipe,ids).map(({part})=>part);
  return new Set([...mapped,...(recipe.decals||[]).map(d=>d?.target_part)]
    .filter(id=>typeof id==="string"&&name.test(id)&&!["constructor","prototype"].includes(id)));
}
export function checkSurfaceDensity(recipe,metrics) {
  const targets=printTargets(recipe,metrics.map(m=>m.blueprint_part||m.mesh_name));
  const byAtlas=new Map();
  for(const m of metrics){
    if(targets.has(m.blueprint_part||m.mesh_name)||!(m.texel_density_px_per_mm>0))continue;
    const key=m.material_name??"shared";
    if(!byAtlas.has(key))byAtlas.set(key,[]);
    byAtlas.get(key).push(m.texel_density_px_per_mm);
  }
  for(const td of byAtlas.values())if(td.length>1&&Math.max(...td)>2.5*Math.min(...td)+0.002)
    fail("Unprinted surfaces in the same atlas exceed the 2.5× texel density ratio. Adjust atlas groups or per-style texel_weight.");
}
export function allocatePrint(dir,defects=[]){
  const file="bake_config.json";
  const recipe=JSON.parse(fs.readFileSync(localFile(dir,file),"utf8"));
  const targets=printTargets(recipe);
  if(!targets.size||!recipe.decals?.length||recipe.atlas_groups?.length)return;
  const before=json(recipe);
  // A single 3072px PBR set fits the 192 MiB measured-scene budget. Use
  // actual projected px/mm to adjust area, independent of the subject.
  if(!defects.length){
    if(recipe.res==null && (recipe.resolution??2048)<=2048)recipe.resolution=3072;
    if(recipe.texel_weight!=null)fail("Use styles.<style>.texel_weight and part_styles. A top-level texel_weight is ignored by Baker.");
  }
  for(const d of defects){
    if(d.category!=="decal_low_texel_density"||!targets.has(d.target)||!(d.measured>0))continue;
    const goal=Number(/([0-9.]+)\s*px\/mm/.exec(d.expected)?.[1]);
    if(!Number.isFinite(goal)||goal<=d.measured)continue;
    recipe.styles??={};
    recipe.part_styles??={};
    const id=d.target,key="print_"+id;
    const old=recipe.part_styles[id];
    if(old!=null&&typeof old!=="string")continue;
    const style=Object.hasOwn(recipe.styles,old)?recipe.styles[old]:{};
    if(!old&&Object.keys(recipe.part_styles).some(k=>/[*?]/.test(k)))continue;
    if(old!==key && Object.hasOwn(recipe.styles,key))continue;
    const weight=style.texel_weight??1;
    if(weight>=20)continue;
    recipe.styles[key]={...style,texel_weight:Math.min(20,Math.ceil(weight*(goal*1.12/d.measured)**2))};
    recipe.part_styles[id]=key;
  }
  if(json(recipe)===before)return;
  put(dir,file,json(recipe,null,2));
  return {resolution:recipe.res??recipe.resolution,targets:[...targets]};
}
