import {boundRecipeSource} from "./bound-recipe.mjs";
import fs from "node:fs";
import path from "node:path";
import runner from "./project-runner.cjs";
import {nativeOutput} from "./verified-model.mjs";

const prefix="presentation/finish-";
const limit=32*1024*1024;
function invalid(){ throw Error("Invalid embedded model. Export a self-contained GLB and try again."); }

// Display only. Never instantiate a loader for external buffers, images or codecs
// supplied by the archive. A checksum authenticates no author or engineering result.
export function validateFinish(b) {
  if(b.length<32 || b.length>limit || b.readUInt32LE(0)!==0x46546c67 ||
     b.readUInt32LE(4)!==2 || b.readUInt32LE(8)!==b.length || b.readUInt32LE(16)!==0x4e4f534a) invalid();
  const end=20+b.readUInt32LE(12);
  if(end%4 || end+8>b.length || b.readUInt32LE(end+4)!==0x004e4942 ||
     end+8+b.readUInt32LE(end)!==b.length || b.length%4) invalid();
  let g;
  try { g=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b.subarray(20,end)),
    (key,value)=>{if(key.toLowerCase()==="uri" || key==="__proto__") invalid();return value;}); }
  catch{invalid()}
  const n=g?.buffers?.[0]?.byteLength;
  if(g?.asset?.version!=="2.0" || g.buffers?.length!==1 || !Number.isSafeInteger(n) ||
     n<=0 || n>b.length-end-8 || b.length-end-8-n>3 || !Array.isArray(g.meshes) ||
     !g.meshes.length || !Array.isArray(g.nodes) || !g.nodes.length ||
     !Array.isArray(g.scenes) || !g.scenes.length || !Array.isArray(g.bufferViews)) invalid();
  for(const v of g.bufferViews) {
    const off=v.byteOffset??0;
    if(v.buffer!==0 || !Number.isSafeInteger(off) || off<0 || !Number.isSafeInteger(v.byteLength) ||
       v.byteLength<1 || off+v.byteLength>n) invalid();
  }
  for(const image of g.images??[]) if(!Number.isSafeInteger(image.bufferView) ||
    !g.bufferViews[image.bufferView] || !["image/png","image/jpeg","image/webp","image/ktx2"].includes(image.mimeType)) invalid();
}

export function embeddedFinish(pkg){
  const attached=pkg.files.filter(f=>f.path.startsWith(prefix));
  if(!attached.length)return;
  const src=pkg.files.filter(f=>!f.path.startsWith(prefix));
  if(attached.length!==1 || attached[0].path!==prefix+runner.revision(pkg.root,src)+".glb")
    throw Error("Embedded model belongs to another source revision.");
  validateFinish(Buffer.from(attached[0].data,"base64"));
  return attached[0];
}
export function attachFinish(pkg,b){
  runner.validate(pkg);
  if(embeddedFinish(pkg))return pkg;
  if(pkg.files.length>=512 || pkg.files.reduce((n,f)=>n+Buffer.byteLength(f.data,"base64"),b.length)>limit)
    throw Error("The model and source exceed the project limit. Download source and GLB separately.");
  validateFinish(b);
  const files=[...pkg.files,{path:prefix+pkg.revision+".glb",sha256:runner.hash(b),data:b.toString("base64")}]
    .sort((a,b)=>a.path<b.path?-1:1);
  return runner.validate({...pkg,files,revision:runner.revision(pkg.root,files)});
}

function extend(pr,pkg,names) {
  const entries=new Map(pkg.files.map(f=>[f.path,f]));
  let total=pkg.files.reduce((n,f)=>n+Buffer.byteLength(f.data,"base64"),0);
  for(const name of names) {
    if(entries.has(name))continue;
    if(!/^(?:refs\/[A-Za-z0-9][A-Za-z0-9 ._-]*\.(?:webp|png|jpe?g)|decals\/[\w-]+\.png|materials\/[\w-]+\/(?:albedo|normal|orm)\.png)$/i.test(name))
      throw Error("Unexpected attachment path.");
    const file=path.join(pr.dir,name);
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st)throw Error("Missing attachment: "+name);
    if(!st.isFile() || st.nlink!==1 || fs.realpathSync(file)!==path.join(fs.realpathSync(pr.dir),name))
      throw Error("Only local regular files can be attached.");
    total+=st.size;
    if(total>limit)throw Error("Project too large. Try exporting without reference photos.");
    const bytes=fs.readFileSync(file);
    entries.set(name,{path:name,data:bytes.toString("base64"),sha256:runner.hash(bytes)});
  }
  const files=[...entries.values()].sort((a,b)=>a.path<b.path?-1:1);
  return runner.validate({...pkg,files,revision:runner.revision(pkg.root,files)});
}
export function exportFinish(pr,pkg,expected,includeRefs=false){
  if(expected && expected!==pkg.revision)throw Error("Project changed. Reopen it before exporting.");
  if(embeddedFinish(pkg))return pkg;
  const missing="No current finished model. Download the editable source or rebuild first.";
  if(pr.managed || pr.pipeline?.active)throw Error(missing);
  // Reports can contain machine paths and are deliberately outside the source archive.
  const reportFile=path.join(pr.dir,"build-report.json");
  const st=fs.lstatSync(reportFile,{throwIfNoEntry:false});
  if(!st?.isFile() || st.nlink!==1 || st.size>4*1024*1024)throw Error(missing);
  const report=JSON.parse(fs.readFileSync(reportFile,"utf8"));
  const name=nativeOutput(report,pr.glbs.map(g=>g.name));
  if(!name || /^(layout|finish-preview)\.glb$|_raw\.glb$/i.test(name))throw Error(missing);
  const file=path.join(pr.dir,name);
  const stat=fs.lstatSync(file,{throwIfNoEntry:false,bigint:true});
  if(!stat?.isFile() || stat.size>BigInt(limit) || stat.nlink!==1n)throw Error(missing);
  const b=fs.readFileSync(file);
  const receipt=report.portable;
  const attachments=new Set();
  for(const f of pkg.files) {
    if(!["studio.surfaces.json","studio.art.json"].includes(f.path))continue;
    for(const key of Object.keys(JSON.parse(Buffer.from(f.data,"base64")))){
      if(/^materials\/[\w-]+$/.test(key))
        for(const channel of ["albedo","orm","normal"])attachments.add(key+"/"+channel+".png");
      else attachments.add(key);
    }
  }
  if(includeRefs)for(const ref of pr.refs)attachments.add("refs/"+ref.name);
  pkg=extend(pr,pkg,attachments);
  if(receipt){
    const packaged=new Map(pkg.files.map(f=>[f.path,f.sha256]));
    function changed([file,digest]){
      if(packaged.has(file))return packaged.get(file)!==digest;
      // Older receipts also hashed temporary bound recipes. The archive
      // must still contain the original source at the recorded digest.
      const sibling=boundRecipeSource(file);
      return !sibling || !packaged.has(sibling) || packaged.get(sibling)!==receipt.inputs[sibling];
    }
    if(receipt.model!==runner.hash(b) || !receipt.inputs || !Object.hasOwn(receipt.inputs,pkg.root) ||
       pkg.files.some(f=>(/\.(bp\.toml|sculta)$/.test(f.path) || f.path==="bake_config.json") &&
         !f.path.endsWith("solved_params.sculta") && !Object.hasOwn(receipt.inputs,f.path)) ||
       Object.entries(receipt.inputs).some(changed))
      throw Error("Source or model changed after building. Rebuild before exporting the finish.");
  }else{
    // Legacy native builds have no hash receipt. This catches newer source,
    // not edits with forged or restored timestamps. Keep them preview-only.
    const realDir=fs.realpathSync(pr.dir);
    for(const f of pkg.files){
      if(/^(?:presentation\/finish-|refs\/|knowledge\/)|^look\.bdlook\.json$/.test(f.path))continue;
      const srcFile=path.join(pr.dir,f.path);
      const fst=fs.lstatSync(srcFile,{throwIfNoEntry:false,bigint:true});
      if(!fst?.isFile() || fst.nlink!==1n || fs.realpathSync(srcFile)!==path.join(realDir,f.path) || fst.mtimeNs>stat.mtimeNs)
        throw Error("Source or model changed after building. Rebuild before exporting the finish.");
    }
  }
  return attachFinish(pkg,b);
}
