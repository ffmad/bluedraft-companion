// Pinned prebuilt runtimes, fetched by the packager only. No postinstall scripts.
import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
const dependencies=[
  ["codex","@openai/codex/-/codex-0.178.0-darwin-arm64.tgz","q28a5045JXJ76XC+YkT/YdBg3Ua9VkycXxhK2YEO41FeTWoFA/Vypsd2xpfp6//+k8oQp9c+Enhkb0IesB0yQg=="],
  ["gltf-validator","gltf-validator/-/gltf-validator-2.0.0-dev.3.10.tgz","odJ4k0tRkGXiDGn78yDBg+fBbAIvBnXxh3RwAta0emSxGtyagFE8B4xELB1oYe3S5RD8Ci3uZAsZaascH2LAEQ=="]
];
export async function vendor(cache){
  fs.mkdirSync(cache,{recursive:true});
  for(const [name,resource,digest] of dependencies){
    const archive=path.join(cache,path.basename(resource));
    if(!fs.existsSync(archive)){
      const response=await fetch("https://registry.npmjs.org/"+resource,{redirect:"error",signal:AbortSignal.timeout(180000)});
      if(!response.ok)throw Error("Could not download "+name+" ("+response.status+")");
      const bytes=Buffer.from(await response.arrayBuffer());
      if(createHash("sha512").update(bytes).digest("base64")!==digest)throw Error("Unexpected download for "+name);
      fs.writeFileSync(archive,bytes,{flag:"wx"});
    }
    if(createHash("sha512").update(fs.readFileSync(archive)).digest("base64")!==digest)throw Error("Invalid archive "+archive);
    const dir=path.join(cache,name+"-"+randomUUID());
    fs.mkdirSync(dir);
    execFileSync("/usr/bin/tar",["-xf",archive,"-C",dir,"--strip-components=1"]);
    if(fs.existsSync(path.join(cache,name)))fs.rmSync(path.join(cache,name),{recursive:true});
    fs.renameSync(dir,path.join(cache,name));
  }
}
