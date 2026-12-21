// Apple silicon, macOS 26+. Build with the Companion workspace installed and the
// native release tools on PATH. No source checkouts are used by the installed app.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {macIcons} from "../../tools/brand/icons.mjs";
import {vendor} from "./vendor.mjs";

if(process.platform!=="darwin"||process.arch!=="arm64"||Number(process.versions.node.split(".")[0])<24)
  throw Error("Build on Apple silicon using Node 24 or newer.");
const distribute=process.argv.includes("--distribution");
const identity=process.env.BD_MAC_IDENTITY;
const profile=process.env.BD_MAC_NOTARY_PROFILE;
if(distribute && (!identity?.startsWith("Developer ID Application: ") || !profile || process.argv.includes("--app-only")))
  throw Error("Distribution requires BD_MAC_IDENTITY and BD_MAC_NOTARY_PROFILE and a full DMG build.");
const root=fileURLToPath(new URL("../../",import.meta.url));
process.chdir(root);
const {join,dirname,resolve}=path;
const mkdir=dir=>fs.mkdirSync(dir,{recursive:true});
const run=(name,...args)=>execFileSync(name,args,{stdio:"inherit"});
const out=resolve(process.env.BD_MAC_OUT||"release/mac");
const cache=resolve(process.env.BD_MAC_CACHE||".cache/mac");
mkdir(out);
const tmp=fs.mkdtempSync(join(out,"stage-"));
const name="Bluedraft";
const volume=join(tmp,"volume"), app=join(volume,name+".app"), contents=join(app,"Contents");
const res=join(contents,"Resources"),tools=join(contents,"Helpers"),runtime=join(res,"runtime");
const licenses=join(res,"Licenses"),mac=join(contents,"MacOS");
const release=JSON.parse(fs.readFileSync("package.json","utf8")).version;
const copy=(src,dest)=>{mkdir(dirname(dest));fs.cpSync(src,dest,{recursive:true,dereference:true,
  filter:s=>![".DS_Store","__pycache__","node_modules",".git","web-optimizer.py"].includes(path.basename(s))&&
    !/^(?:\.env|\.npmrc)|\.(?:orig|rej|bak|pem|p12|key)$/.test(path.basename(s))})};
function binary(src,dest){copy(fs.realpathSync(src),dest);fs.chmodSync(dest,0o755)}
function which(id){
  const src=process.env["BD_MAC_"+id.toUpperCase().replaceAll("-","_")]||
    execFileSync("/usr/bin/which",[id],{encoding:"utf8"}).trim();
  return fs.realpathSync(src);
}
function checkDependencies(file,label,{allowRpath=false,bundleFiles=null}={}){
  const linked=execFileSync("/usr/bin/otool",["-L",file],{encoding:"utf8"});
  const lines=linked.split("\n").slice(1);
  for(const line of lines){
    const m=/^\s+(\S+)\s+\(compatibility/.exec(line);
    if(!m)continue;
    const dep=m[1];
    if(dep.startsWith("/usr/lib/")||dep.startsWith("/System/Library/"))continue;
    if(allowRpath&&(dep.startsWith("@rpath/")||dep.startsWith("@loader_path/"))){
      if(dep.startsWith("@rpath/")&&bundleFiles){
        const base=path.basename(dep);
        if(!bundleFiles.has(base))throw Error("Missing @rpath dependency "+dep+" in "+label);
      }
      continue;
    }
    throw Error("Non-system dependency "+dep+" in "+label);
  }
}
function writeNodeTool(dest,relativeScript){
  fs.writeFileSync(dest,"#!/bin/sh\n"+
    'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\n'+
    'exec "$DIR/../../../Helpers/node" "$DIR/'+relativeScript+'" "$@"\n',{mode:0o755});
}
const deps=new Map();
function install(name,parent=root){
  if(name.startsWith("@types/"))return;
  const options=[join(parent,"node_modules",name),join(dirname(parent),"..",name),join(dirname(parent),name),join(root,"node_modules",name)];
  const folder=options.find(x=>fs.existsSync(join(x,"package.json")));
  if(!folder)throw Error("Missing dependency "+name+" for "+parent);
  const src=fs.realpathSync(folder), meta=JSON.parse(fs.readFileSync(join(src,"package.json")));
  if(meta.name!==name)throw Error("Unexpected module "+meta.name);
  if(deps.has(name)){
    if(deps.get(name)!==meta.version)throw Error("Conflicting runtime versions of "+name);
    return;
  }
  deps.set(name,meta.version);
  const dst=join(runtime,"node_modules",name);
  if(name==="@bluedraft/brain"){
    for(const dir of ["src","bin","package.json","LICENSE","library","library.sha256","reader.html"])copy(join(src,dir),join(dst,dir));
  }else copy(src,dst);
  for(const dep of Object.keys(meta.dependencies||{}))install(dep,src);
  for(const dep of Object.keys(meta.optionalDependencies||{}))if(dep.endsWith("darwin-arm64"))install(dep,src);
}
const Swift=(src,dest,...flags)=>run("swiftc","-O","-swift-version","5","-target","arm64-apple-macosx26.0",
  "-module-cache-path",join(cache,"swift-modules"),...flags,src,"-o",dest);
try{
  await vendor(cache);
  for(const dir of [mac,tools,runtime,licenses])mkdir(dir);
  run(process.execPath,"node_modules/vite/bin/vite.js","build","--outDir",join(runtime,"dist"));
  for(const dir of ["server","src","packages","package.json","plugin","bin"])copy(dir,join(runtime,dir));
  for(const dep of ["@bluedraft/brain","three","@dimforge/rapier3d-compat","@gltf-transform/core","@gltf-transform/extensions",
    "@gltf-transform/functions","esbuild","mediabunny","sharp"])install(dep);
  copy(join(cache,"gltf-validator"),join(runtime,"node_modules/gltf-validator"));
  mkdir(join(runtime,"tools"));
  // Editorial endpoints import these modules when the server starts.
  copy("tools/film-qa/src",join(runtime,"tools/film-qa/src"));
  copy("native/mac/gltf_validator",join(runtime,"tools/gltf_validator.mjs"));
  writeNodeTool(join(runtime,"tools/gltf_validator"),"gltf_validator.mjs");
  for(const id of ["caulker","hullyeah"]){
    const dir=dirname(dirname(which(id)));
    const meta=JSON.parse(fs.readFileSync(join(dir,"package.json"),"utf8"));
    if(meta.name!==id+"-3d" || Object.keys(meta.dependencies||{}).length)throw Error("Expected standalone WASM package for "+id);
    for(const file of ["bin","lib","wasm","grammar","package.json","LICENSE"])
      copy(join(dir,file),join(runtime,"node_modules",meta.name,file));
    deps.set(meta.name,meta.version);
    copy(join(dir,"LICENSE"),join(licenses,meta.name));
    writeNodeTool(join(runtime,"tools",id),"../node_modules/"+meta.name+"/bin/"+id+".mjs");
  }
  writeNodeTool(join(runtime,"tools","bluedraft-ecad"),"../server/ecad-runner.mjs");
  binary(process.execPath,join(tools,"node"));
  checkDependencies(join(tools,"node"),"node");
  binary(join(cache,"codex/vendor/aarch64-apple-darwin/bin/codex"),join(tools,"codex"));
  checkDependencies(join(tools,"codex"),"codex");
  copy(join(cache,"codex/package.json"),join(licenses,"Codex-package.json"));
  copy(join(cache,"gltf-validator/LICENSE"),join(licenses,"Apache-2.0"));
  copy("LICENSE",join(licenses,"Companion"));
  copy("node_modules/@dimforge/rapier3d-compat/LICENSE",join(licenses,"Rapier"));
  copy(join(dirname(fs.realpathSync(process.execPath)),"../LICENSE"),join(licenses,"Node"));
  for(const tool of ["bluedraft","bluedraft-mcp","bluedraft-baker","sculta","jolteon","bonedry"]){
    const source=which(tool);
    checkDependencies(source,tool);
    binary(source,join(tools,tool));
    const license=tool==="bonedry"?"LICENSE-MIT":"LICENSE";
    const crate=tool==="bluedraft"||tool==="bluedraft-mcp";
    copy(crate&&process.env.BD_MAC_CORE_LICENSE?process.env.BD_MAC_CORE_LICENSE:join(dirname(source),"../..",license),join(licenses,tool));
  }
  // Studio tolerates an unavailable library by returning no suggestions. Verify
  // the staged data, its reader and the CLI that actually runs the fit examples.
  const pin=fs.readFileSync("node_modules/@bluedraft/brain/library.sha256","utf8").trim();
  execFileSync(join(tools,"node"),["--input-type=module","-e",`
    import assert from "node:assert/strict";
    await import("./server/studio-server.mjs");
    const {execFileSync}=await import("node:child_process");
    const {planReferenceSet,assessReferenceFit}=await import("@bluedraft/brain/reference-manifest.mjs");
    assert.equal(typeof planReferenceSet,"function");
    assert.equal(typeof assessReferenceFit,"function");
    // An older CLI still understands the library examples but cannot run
    // local comparisons. Reject that combination at package time.
    for(const command of ["reference-controls","reference-links","sketch","import-fbx"]){
      execFileSync(process.argv[2],[command,"--help"],{timeout:5000});
    }
    const {capabilities,motion}=await import("./server/structure/native.mjs");
    const {example,compileAssembly}=await import("./server/structure/assembly.mjs");
    await capabilities(process.argv[2]);
    const {sampleStock,prepareFracture}=await import("./server/structure/fracture.mjs");
    const railDemo=await sampleStock();
    const split=await prepareFracture(railDemo.source,railDemo.plan,railDemo.setup,async input=>(await motion(process.argv[2],input)).report);
    assert.ok(!split.staticOnly&&split.summary.parts===3&&split.summary.images===1,"Bundled stock cut failed");
    const {source,recipe}=await example();
    const test=await motion(process.argv[2],(await compileAssembly(source,recipe)).request);
    assert.equal(test.report.schema,"bluedraft.breakable-prop-result.v1");
    assert.equal(test.report.status,"verified","Bundled release test failed. Inspect solver controls.");
    const {createMotionRigMemory}=await import("@bluedraft/brain/motion-rig-memory.mjs");
    assert.equal(typeof createMotionRigMemory,"function");
    const {scoreCharacter}=await import("./server/film/character-score.mjs");
    const beats=await scoreCharacter({body:{seconds:3,prompt:"Watch for one second, hesitate, then settle."}});
    assert.equal(beats[0].frames,48);
    const sample=JSON.parse(execFileSync(process.argv[2],["motion"],{input:JSON.stringify({
      op:"organic_perform",fps:48,variant:"measured",bounds:[[-.15,0,-.25],[.15,.7,.25]],beats,
      joints:[{id:"base",parent:null,position:[0,.25,0],role:"root"},{id:"tip",parent:"base",position:[0,.55,.1],role:"head"}]})}));
    assert.equal(sample.status,"ok",JSON.stringify(sample.diagnostics));
    assert.ok(sample.contacts&&sample.poses.length===145,"Rebuild the motion solver for this version of Film.");
    const spec="@bluedraft/brain/library.mjs";
    assert.equal(import.meta.resolve(spec),new URL("./node_modules/@bluedraft/brain/src/library.mjs",import.meta.url).href,
      "The Brain must resolve inside the staged app");
    const {starterLibrary,libraryPage}=await import(spec);
    assert.equal(starterLibrary().digest,process.argv[1],"Packaged Brain differs from the build input");
    libraryPage();
    const {library}=await import("./server/agent-tools.mjs");
    const {runFitTechnique}=await import("./server/typed-mates.mjs");
    for(const kind of ["peg_socket","seat_face"]){
      const example=await runFitTechnique(kind,process.argv[2]).catch(cause=>{
        throw new Error("Cannot run "+kind+" from the packaged Brain. Check BD_MAC_BLUEDRAFT and rebuild the matching CLI.",{cause});
      });
      assert.ok(library(kind.replace("_"," ")).some(e=>e.id===example.id),"Studio cannot find "+example.id);
    }
  `,pin,join(tools,"bluedraft")],{cwd:runtime,stdio:"inherit",timeout:60000,
    env:{HOME:tmp,TMPDIR:tmp,PATH:"/usr/bin:/bin"}});
  fs.writeFileSync(join(licenses,"Runtime.json"),JSON.stringify(Object.fromEntries(deps),null,2));
  const materialSource=which("bluedraft-material");
  checkDependencies(materialSource,"bluedraft-material");
  binary(materialSource,join(tools,"bluedraft-material"));
  const materialLicense=join(dirname(materialSource),"../..","LICENSE");
  copy(fs.existsSync(materialLicense)?materialLicense:join(licenses,"bluedraft-baker"),join(licenses,"bluedraft-material"));
  Swift("node_modules/@bluedraft/brain/native/bd-vision-encode.swift",join(tools,"bd-vision-encode"));
  checkDependencies(join(tools,"bd-vision-encode"),"bd-vision-encode");
  Swift("native/mac/DirectorSound.swift",join(tools,"bd-director-sound"));
  checkDependencies(join(tools,"bd-director-sound"),"bd-director-sound");
  Swift("native/mac/Companion.swift",join(mac,name),"-parse-as-library","native/mac/ExportFile.swift");
  checkDependencies(join(mac,name),name);
  const allBundleNames=new Set(fs.readdirSync(contents,{recursive:true}).map(rel=>path.basename(String(rel))));
  for(const rel of fs.readdirSync(contents,{recursive:true})){
    const file=join(contents,String(rel));
    if(!fs.lstatSync(file).isFile()||!(/\.(node|dylib)$/.test(file)||String(rel).endsWith("/esbuild")))continue;
    if(execFileSync("/usr/bin/file",["-b",file],{encoding:"utf8"}).includes("Mach-O"))
      checkDependencies(file,String(rel),{allowRpath:true,bundleFiles:allBundleNames});
  }
  const icons=join(tmp,"AppIcon.iconset");
  await macIcons(icons);
  run("/usr/bin/iconutil","-c","icns",icons,"-o",join(res,"AppIcon.icns"));
  const info=join(contents,"Info.plist");
  fs.writeFileSync(info,JSON.stringify({CFBundleIdentifier:"studio.bluedraft.companion.mac",CFBundleName:name,
    CFBundleDisplayName:name,CFBundleExecutable:name,CFBundleIconFile:"AppIcon",
    CFBundlePackageType:"APPL",CFBundleShortVersionString:release,CFBundleVersion:"51",
    LSMinimumSystemVersion:"26.0",NSHighResolutionCapable:true,NSAppTransportSecurity:{NSAllowsLocalNetworking:true},
    LSApplicationCategoryType:"public.app-category.graphics-design"}));
  run("/usr/bin/plutil","-convert","xml1",info);
  if(distribute){
    const sign=(file,...extra)=>run("/usr/bin/codesign","--force","--timestamp","--options","runtime","--sign",identity,...extra,file);
    const entitlements=join(tmp,"node.plist");
    fs.writeFileSync(entitlements,'<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>');
    for(const rel of fs.readdirSync(contents,{recursive:true})){
      const file=join(contents,rel);
      if(!fs.lstatSync(file).isFile() || !(/\.(node|dylib)$/.test(file)||rel.startsWith("Helpers/")||rel.startsWith("MacOS/")||rel.endsWith("/esbuild")))continue;
      if(execFileSync("/usr/bin/file",["-b",file],{encoding:"utf8"}).includes("Mach-O"))
        sign(file,...(file===join(tools,"node")?["--entitlements",entitlements]:[]));
    }
    sign(app);
  }else{
    console.warn("Local test build only. No Developer ID or notarization.");
    run("/usr/bin/codesign","--force","--sign","-",app);
  }
  run("/usr/bin/codesign","--verify","--deep","--strict",app);
  const file=name+"-"+release+"-arm64";
  if(!process.argv.includes("--app-only")){
    fs.symlinkSync("/Applications",join(volume,"Applications"));
    fs.writeFileSync(join(volume,"Start here.html"),fs.readFileSync("native/mac/Start.html","utf8").replace("../../public/icons/icon-192.png","data:image/png;base64,"+fs.readFileSync("public/icons/icon-192.png","base64")));
    run("/usr/bin/hdiutil","create","-fs","APFS","-volname",name,"-format","UDZO","-srcfolder",volume,join(tmp,file+".dmg"));
    const dmg=join(tmp,file+".dmg");
    if(distribute){
      run("/usr/bin/codesign","--force","--timestamp","--sign",identity,dmg);
      run("/usr/bin/xcrun","notarytool","submit",dmg,"--keychain-profile",profile,"--wait");
      run("/usr/bin/xcrun","stapler","staple",dmg);
      run("/usr/bin/xcrun","stapler","validate",dmg);
      run("/usr/sbin/spctl","--assess","--type","open","--context","context:primary-signature",dmg);
    }
    fs.renameSync(dmg,join(out,file+".dmg"));
  }
  const target=join(out,name+".app");
  if(fs.existsSync(target))fs.renameSync(target,join(tmp,"previous.app"));
  fs.renameSync(app,target);
  console.log("Built "+target);
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
