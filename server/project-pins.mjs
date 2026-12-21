// The browser's mtime/size revision remains a transport hint. Only this local
// ledger can attest to the actual bytes and the scoped assembly they came from.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { primaryBuildAsset } from "../src/utils/creation.ts";
import { version, rev } from "../src/utils/projectSpace.ts";
import { blueprintFacts } from "@bluedraft/brain/project-intelligence.mjs";

export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const array = value => Array.isArray(value) ? value : [];
const identity = p => [p?.workspace, p?.id, p?.projectId, p?.dir, p?.name, ...array(p?.taxonomy), ...array(p?.tags)].join(" ");
const warzone = p => /(?:^|[^a-z0-9])(?:warzone(?:[ -]?2100)?x?|wz(?:[ -]?2100)?x?)(?:$|[^a-z0-9])/i.test(identity(p));
const editionOf = tag => /^(?:original(?:[ -]?1999)?|1999|classic)$/.test(tag) ? "original" : tag;

// Unknown and contradictory editions in edition-aware projects are isolated.
// Generic projects need no dummy tags. Accept only one canonical value per axis.
export function projectScope(model, group) {
  const axes = ["edition", "branch", "faction", "platform"];
  let invalid = false;
  const tags = array(model?.tags).filter(t => typeof t === "string").map(t => t.trim().toLowerCase());
  const result = { workspace: model?.workspace || "local" };
  const explicit = new Set();
  for (const axis of axes) {
    const words = tags.filter(t => t.startsWith(axis + ":")).map(t => t.slice(axis.length + 1).trim());
    if (typeof model?.[axis] === "string") words.push(model[axis].trim().toLowerCase());
    if (axis === "edition") words.push(...tags.filter(t => ["original","remake","original-1999","original 1999","1999","classic"].includes(t)));
    const options = [...new Set(axis === "edition" ? words.map(editionOf) : words)];
    if (options.length > 1 || options.some(t => !/^[a-z0-9][a-z0-9_.~-]{0,95}$/.test(t) || ["unknown","any","all","mixed","*"].includes(t))) invalid = true;
    if (options.length === 1) explicit.add(axis);
    result[axis] = options[0] || ({edition:"default", branch:"main"})[axis] || "unassigned";
  }
  const guarded = group?.guarded || warzone(model) || warzone(group) || ["original","remake"].includes(result.edition);
  if (guarded && !["original","remake"].includes(result.edition)) invalid = true;
  result.invalid = invalid;
  // A lone edition tag allows local authoring. Sharing conventions requires
  // declared production context for Warzone and other edition-specific work.
  result.complete = !invalid && (!guarded || (explicit.size === 4 && result.faction !== "unassigned" && result.platform !== "unassigned"));
  return result;
}
export const domain = s => JSON.stringify([s.workspace,s.edition,s.branch,s.faction,s.platform]);
export const sameDomain = (a,b) => !!a && !!b && !a.invalid && !b.invalid && domain(a) === domain(b);
export const legacyRevision = (model,file) => [file.mtimeMs||0,file.sizeKb,model.blueprint?.spec_hash??""].join(":");
const unavailable = message => Object.assign(new Error(message), {status:409});
const missing = () => unavailable("A pinned source is unavailable in this project. Check files, archives and running builds.");
const fileKey = st => [st.dev,st.ino,st.size,st.ctimeNs,st.mtimeNs].join("/");

// Only visit the catalog's own filenames. A sub_blueprint value can join
// registered identities, never authorize opening an arbitrary path.
// Read only the bounded GLB JSON chunk. No buffer URLs or local filenames
// from the geometry document are ever opened. Count mesh submissions in
// the default scene rather than unique mesh definitions.
function geometrySummary(fd) {
  try {
    const header=Buffer.alloc(20);
    if(fs.readSync(fd,header,0,20,0)!==20||header.readUInt32LE(0)!==0x46546c67||
       header.readUInt32LE(4)!==2||header.readUInt32LE(16)!==0x4e4f534a)return null;
    const size=header.readUInt32LE(12);
    if(!size||size>8388608)return null;
    const bytes=Buffer.alloc(size);
    if(fs.readSync(fd,bytes,0,size,20)!==size)return null;
    const doc=JSON.parse(bytes.toString("utf8"));
    const queue=[...doc.scenes[doc.scene??0].nodes],seen=new Set();
    let tris=0,draws=0;
    for(let i=0;i<queue.length;i++){
      const index=queue[i];
      if(seen.has(index))return null;
      seen.add(index);
      const node=doc.nodes[index];
      for(const child of node.children||[])queue.push(child);
      if(node.mesh==null)continue;
      const instances=node.extensions?.EXT_mesh_gpu_instancing?.attributes;
      const count=instances?doc.accessors[Object.values(instances)[0]].count:1;
      if(!Number.isSafeInteger(count)||count<1)return null;
      for(const primitive of doc.meshes[node.mesh].primitives){
        const mode=primitive.mode??4;
        const n=doc.accessors[primitive.indices??primitive.attributes.POSITION].count;
        if(!Number.isSafeInteger(n)||n<3||![4,5,6].includes(mode))return null;
        tris+=(mode===4?Math.floor(n/3):n-2)*count;
        draws++;
      }
    }
    const clips=array(doc.animations).map(a=>({name:a.name??null,
      channels:array(a.channels).map(c=>[doc.nodes[c.target.node]?.name,c.target.path])}));
    return {tris,draws,clips};
  }catch{return null}
}
function lodFiles(row){
  const root=row.primary?.name.replace(/\.glb$/i,"");
  if(!root)return [];
  return array(row.p.glbs).flatMap(file=>{
    const match=/^(.*)[._-]lod[_-]?(\d+)\.glb$/i.exec(file.name);
    return match && match[1]===root && Number(match[2])>0?[{name:file.name,level:Number(match[2])}]:[];
  }).sort((a,b)=>a.level-b.level);
}


function contentReader(cache, force) {
  const local = new Map();
  function content(model, name) {
    if (!model?.dir || !name || path.isAbsolute(name) || name.split(/[\\/]/).some(k=>!k||k==="."||k==="..")) throw missing();
    const target = path.resolve(model.dir, name);
    if (local.has(target)) return local.get(target).sha;
    let fd;
    try {
      if (fs.realpathSync(target) !== path.resolve(fs.realpathSync(model.dir),name)) throw missing();
      fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const st = fs.fstatSync(fd,{bigint:true});
      if (!st.isFile()) throw missing();
      const stamp = fileKey(st);
      let result = cache.get(target);
      if (force || !result || result.stamp !== stamp) {
        const hash = createHash("sha256"), buf = Buffer.allocUnsafe(1024*256);
        for (;;) {
          const len = fs.readSync(fd,buf,0,buf.length,null);
          if (!len) break;
          hash.update(buf.subarray(0,len));
        }
        let blueprint;
        if(name==="blueprint.json"){
          if(st.size>33554432n)throw missing();
          const bytes=Buffer.alloc(Number(st.size));
          if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length)throw missing();
          const doc=JSON.parse(bytes.toString("utf8"));
          blueprint=digest(Array.isArray(doc?.parts)?doc:doc?.root??null);
        }
        result = {stamp,sha:hash.digest("hex"),summary:name.endsWith(".glb")?geometrySummary(fd):null,blueprint};
        if (cache.size >= 8192) cache.delete(cache.keys().next().value);
        cache.set(target,result);
      }
      if(name==="blueprint.json" && result.blueprint!==digest(model.blueprint))throw missing();
      if (fileKey(fs.statSync(target,{bigint:true})) !== stamp) throw missing();
      local.set(target,result);
      return result.sha;
    } catch { throw missing(); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  content.summary=(p,name)=>{
    content(p,name);
    return local.get(path.resolve(p.dir,name))?.summary;
  };
  content.reset=()=>local.clear();
  return content;
}

export function catalogFor(group, models, {cache=new Map(), force=false, factsCache=new Map()}={}) {
  const byId = new Map(), rows = new Map(), registered = new Map();
  for (const p of models) byId.set(p.id, byId.has(p.id) ? null : p);
  const guarded = warzone(group) || group.assets.some(a=>a.versions.some(v=>warzone(v) ||
    array(v.tags).some(t=>/^(?:edition:)?(?:original(?:[ -]?1999)?|remake|1999|classic)$/i.test(t))));
  const content = contentReader(cache,force);
  for (const a of group.assets) {
    if (a.build.archived) continue;
    for (const v of a.versions) {
      const p = byId.get(v.id);
      if (!p || v.archived || v.iteration?.archived || p.archived || p.iteration?.archived ||
          (v.workspace||"local") !== (p.workspace||"local")) continue;
      if (rows.has(p.id)) throw unavailable("Ambiguous model identity. Refresh the project.");
      const scope = projectScope(p,{guarded});
      const row = {a,v,p,scope,primary:primaryBuildAsset(p)};
      rows.set(p.id,row);
      if (!p.dir) continue;
      const names = [p.tomlFile, ...array(p.glbs).map(g=>g.name),
        ...array(p.children).map(c=>c?.relPath).filter(name=>name?.endsWith(".bp.toml"))];
      for (const name of new Set(names)) {
        if (typeof name !== "string" || !name || path.isAbsolute(name) || name.split(/[\\/]/).includes("..")) continue;
        const file = path.resolve(p.dir,name);
        registered.set(file,registered.has(file)? null : {row,name});
      }
    }
  }
  function links(row) {
    if (row.links) return row.links;
    const {p} = row, children = [], local = new Set(), localBindings=[], gaps = [];
    const seen = new Set();
    for (const part of array(p.blueprint?.parts)) {
      if (!part) continue;
      const id = part.instance_path || part.id;
      const refs = [...new Set([part.sub_blueprint,part.child_blueprint,part.sub_glb].filter(Boolean))];
      if (!refs.length) continue;
      if (!id || seen.has(id)) gaps.push("Ambiguous assembly part");
      seen.add(id);
      const targets = new Map();
      for (const ref of refs) {
        const hit = p.dir && typeof ref==="string" && registered.get(path.resolve(p.dir,ref));
        if (!hit) { gaps.push("Unresolved assembly source"); continue; }
        if (hit.row===row) {
          if (hit.name===p.tomlFile || hit.name===row.primary?.name) gaps.push("Cyclic assembly source");
          else {
            local.add(hit.name);
            localBindings.push({part:id,asset:hit.name,pos:part.pos??null,size:part.size??null,
              rotation:part.rot_deg??null,units:p.blueprint.units??null,mount:part.mount_port??null});
          }
          continue;
        }
        if (!sameDomain(row.scope,hit.row.scope)) { gaps.push("Assembly scope mismatch"); continue; }
        const target = hit.row.p.id;
        const asset = hit.name.endsWith(".glb") ? hit.name : hit.row.primary?.name;
        const before = targets.get(target);
        if (before && before.asset !== asset && hit.name.endsWith(".glb")) before.asset = asset;
        if (!before) targets.set(target,{id:target,asset,part:id,pos:part.pos??null,rotation:part.rot_deg??null,
          size:part.size??null,units:p.blueprint.units??null,mount:part.mount_port??null});
      }
      if (targets.size>1) gaps.push("Conflicting assembly sources");
      children.push(...targets.values());
    }
    return row.links = {children, localBindings, local:[...local].sort(), gaps};
  }

  const nodes = new Map(), pending = new Set();
  function pin(id, asset, depth=0) {
    const row = rows.get(id);
    const {p,v,a,scope,primary} = row || {};
    const file = asset ? p?.glbs?.find(g=>g.name===asset) : primary;
    if (!file || p.pipeline?.active || v.pipeline?.active) throw missing();
    const key = JSON.stringify([id,file.name]);
    if (nodes.has(key)) return nodes.get(key);
    if (pending.has(key) || depth>96) throw unavailable("Cyclic or excessively deep assembly references.");
    pending.add(key);
    try {
      const {children,local,localBindings,gaps} = links(row);
      const reasons = new Set(gaps);
      if (scope.invalid) reasons.add("Missing or conflicting project scope");
      const edges = [];
      for (const edge of children) {
        try {
          const child = pin(edge.id,edge.asset,depth+1);
          edges.push({...edge,key:child.key,revision:child.revision});
          for (const reason of child.reasons) reasons.add(reason);
        } catch { reasons.add("Unavailable or cyclic assembly dependency"); }
      }
      const glb = content(p,file.name);
      const files = new Set(local);
      if(file.name===primary?.name)for(const lod of lodFiles(row))files.add(lod.name);
      if (p.tomlFile) files.add(p.tomlFile);
      if (p.scultaFile) files.add(p.scultaFile);
      if (fs.existsSync(path.join(p.dir,"blueprint.json"))) files.add("blueprint.json");
      // Source trees internal to a registered build are included even when
      // the solved output flattens them into the parent's instance paths.
      for (const child of array(p.children)) if (child?.relPath?.endsWith(".bp.toml")) files.add(child.relPath);
      const internal = [...files].sort().map(name=>[name,content(p,name)]);
      const source = digest([p.iteration?.sourceRevision,p.blueprint,internal]);
      const revision = digest([group.id,a.key,id,file.name,glb,scope,source,edges]);
      const node = {key,id,family:a.key,version:version(v),asset:file.name,primary:file.name===primary?.name,
        revision,glb,source,internal,localBindings,scope,edges,reasons:[...reasons].sort()};
      nodes.set(key,node);
      return node;
    } finally { pending.delete(key); }
  }
  function source(id,asset) {
    const node = pin(id,asset), {p} = rows.get(id);
    const file = p.glbs.find(g=>g.name===node.asset);
    return {project:id,asset:node.asset,revision:legacyRevision(p,file)};
  }
  const measured=new Map();
  function facts(id) {
    const p = rows.get(id)?.p;
    if (!p) return blueprintFacts();
    if(measured.has(p))return measured.get(p);
    const row=rows.get(id);
    let node;
    try{node=pin(id)}catch{}
    const prior=factsCache.get(p);
    if(!force && prior && prior.revision===node?.revision)return prior.value;
    const value=blueprintFacts(p.blueprint,p.geoReport,p.texReport,p.mechReport);
    if(node){
      const info=content.summary(p,node.asset);
      if(info){
        value.tris=info.tris;
        value.draws=info.draws;
        value.animationBindings=info.clips;
      }
      const levels=lodFiles(row);
      if(levels.length)value.lods=levels.map(l=>({level:l.level,tris:content.summary(p,l.name)?.tris??null}));
      if(value.texture!==node.glb)value.vram=null;
    }
    factsCache.set(p,{value,revision:node?.revision});
    measured.set(p,value);
    return value;
  }
  function proof(id) {
    const {v,p,a} = rows.get(id) || {};
    const node = pin(id);
    if (node.reasons.length) throw unavailable(node.reasons.join(". "));
    return digest([group.id,a.key,a.category,rev(v),node.revision,p.geoReport,p.texReport,p.mechReport]);
  }
  function guidanceTarget(id) {
    const row=rows.get(id);
    if(!row || !row.scope.complete)return null;
    const {p,a,scope}=row;
    // A new Studio brief has no GLB. Bind to its private intake through the
    // first run, when intermediate generated files can appear and disappear.
    if(!row.primary||p.pipeline?.active||row.v.pipeline?.active){
      if(!p.hasReferenceBrief && !p.creationIntake)return null;
      return digest([group.id,a.key,id,scope,content(p,"reference-intent.json")]);
    }
    const node=pin(id);
    return node.reasons.length?null:node.revision;
  }
  function snapshot(doc, base, priorBase) {
    const all = new Map();
    function include(node) {
      if (all.has(node.key)) return;
      all.set(node.key,node);
      for (const edge of node.edges) include(nodes.get(edge.key));
    }
    let scope = priorBase?.scope || null;
    let template = priorBase;
    if (!template && base.id.startsWith("project-")) {
      const id = base.id.slice(8), row = rows.get(id);
      if (!row || !row.p.tags?.includes("environment")) throw missing();
      scope = row.scope;
      if(scope.invalid)throw unavailable("Set the environment edition and production scope.");
      template = {id,scope,sha:content(row.p,"environment.bdenv.json")};
    }
    const instances = doc.stage.objects.map(o=>{
      const node = pin(o.project,o.asset);
      if (node.scope.invalid || (scope && !sameDomain(scope,node.scope)))
        throw unavailable("Use one workspace, edition, branch, faction and platform per scene. Check missing or conflicting tags.");
      if (node.reasons.includes("Assembly scope mismatch")) throw unavailable("Assembly scope mismatch.");
      scope ??= node.scope;
      include(node);
      return {...o,node:node.key,revisionPin:node.revision};
    });
    return {schema:2,scope,template:template||null,document:digest(doc),instances,nodes:[...all.values()]};
  }
  return {rows,links,pin,source,facts,proof,snapshot,guidanceTarget,reset(){nodes.clear();measured.clear();content.reset()}};
}

export function pinStatus(pins, catalog) {
  if (!pins || pins.schema!==2) return {state:"unknown",reasons:["Legacy scene without content pins"],stale:[]};
  const reasons = new Set(), stale = [];
  for (const old of pins.nodes) {
    let now;
    try { now = catalog.pin(old.id,old.asset); } catch {}
    if (!now || now.revision!==old.revision || now.primary!==old.primary) {
      stale.push(old.key);
      reasons.add(now?"Pinned content changed":"Missing, archived or running source");
    }
    for (const reason of [...old.reasons,...(now?.reasons||[])]) reasons.add(reason);
  }
  return {state:stale.length?"stale":reasons.size?"unknown":"current",reasons:[...reasons],stale};
}
