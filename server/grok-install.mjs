import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {downloadRelease,checkDigest,checkMacSignature} from "./mac-download.mjs";

// The unified feed publishes agent-host-<version>-<platform> and a .sha256 sidecar.
const version="2.0.21";
const release={
  arm64:{arch:"aarch64",size:319811680,sha256:"c4f9068969649f2b16253efd237348d93f34dd06d4f423422e756f149a8662e9"},
  x64:{arch:"x86_64",size:333699632,sha256:"e56c3b7a2b51d8fcbf85800d5a5d96d255718ff2eeabcbb58b482e643f62200a"}
}[process.arch];
export const grokInstallVersion=process.platform==="darwin"&&release?version:null;
export const grokLauncher=(home=os.homedir())=>path.join(home,".local/share/bluedraft-companion/bin/grok");

// The upstream shell installer also replaces agent, grok and gork aliases
// and edits the selected channel. Keep this copy private to Companion.
export async function installGrok(home=os.homedir(),download=downloadRelease){
  if(!grokInstallVersion)throw Error("One-click installation requires a Mac.");
  const target=grokLauncher(home),bin=path.dirname(target);
  await fs.mkdir(bin,{recursive:true,mode:0o700});
  if(await fs.lstat(target).catch(e=>{if(e.code!=="ENOENT")throw e}))
    throw Object.assign(Error("Existing Grok Build launcher"),{code:"EEXIST"});
  const dir=await fs.mkdtemp(path.join(bin,".bd-install-"));
  try{
    const file=path.join(dir,"grok"),id="agent-host-"+version+"-macos-"+release.arch;
    await download(file,"https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/"+id,release.size);
    await checkDigest(file,"sha256",release.sha256);
    await checkMacSignature(file,'identifier "'+id+'" and certificate leaf[subject.OU] = "5Y6N3AJ54S"');
    await fs.chmod(file,0o755);
    await fs.link(file,target);
  }finally{
    await fs.rm(dir,{recursive:true,force:true});
  }
}
