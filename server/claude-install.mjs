import fs from "node:fs/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {claudeEnv} from "./claude-code.mjs";
import path from "node:path";
import os from "node:os";
import {downloadRelease,checkDigest,checkMacSignature} from "./mac-download.mjs";

// Pins from https://downloads.claude.ai/claude-code-releases/2.1.348/manifest.json
const version="2.1.348";
const release={
  arm64:{size:327151168,sha256:"a95db1e78c6bc8c8554f5b88f3db8876b0990f60947bfc394bfd6aab237dedfc"},
  x64:{size:306952032,sha256:"45ed6967930db0554af970dd7685b489b8e3462bc819a1191a60efa050c495d9"}
}[process.arch];
export const claudeInstallVersion=process.platform==="darwin"&&release?version:null;

const signature='identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = Q6L2SF6YDW';
async function verify(file){
  await checkDigest(file,"sha256",release.sha256);
  await checkMacSignature(file,signature);
}

// Keep the native install layout for Claude Code's own updater. Both links are
// exclusive, even if the CLI was installed concurrently or a symlink is dangling.
export async function installClaude(home=os.homedir(),download=downloadRelease){
  if(!claudeInstallVersion)throw Error("One-click installation requires a Mac.");
  const base=path.join(home,".local"),bin=path.join(base,"bin");
  const versions=path.join(base,"share","claude","versions"),target=path.join(versions,version);
  const launcher=path.join(bin,"claude");
  await fs.mkdir(bin,{recursive:true,mode:0o755});
  if(await fs.lstat(launcher).catch(e=>{if(e.code!=="ENOENT")throw e}))
    throw Object.assign(Error("Existing Claude Code launcher"),{code:"EEXIST"});
  await fs.mkdir(versions,{recursive:true,mode:0o755});
  const dir=await fs.mkdtemp(path.join(versions,".bd-install-"));
  try{
    const file=path.join(dir,"claude");
    await download(file,"https://downloads.claude.ai/claude-code-releases/"+version+"/darwin-"+process.arch+"/claude",release.size);
    await verify(file);
    await fs.chmod(file,0o755);
    try{await fs.link(file,target)}
    catch(error){
      if(error.code!=="EEXIST")throw error;
      await verify(target);
      await fs.access(target,fs.constants.X_OK);
    }
    await fs.symlink(target,launcher);
  }finally{
    await fs.rm(dir,{recursive:true,force:true});
  }
}

// Only the official versioned native launcher is eligible. Homebrew, npm,
// wrappers, newer clients and arbitrary symlink destinations stay untouched.
export async function nativeUpgrade(file,home=os.homedir()){
  if(!claudeInstallVersion||file!==path.join(home,".local/bin/claude"))return;
  try{
    const dir=path.join(home,".local/share/claude/versions");
    const target=path.resolve(path.dirname(file),await fs.readlink(file));
    const from=path.basename(target);
    if(path.dirname(target)!==dir||!/^\d+\.\d+\.\d+$/.test(from)||
      from.localeCompare(version,"en",{numeric:true})>=0||!(await fs.lstat(target)).isFile())return;
    return {from,to:version};
  }catch{return}
}

export async function upgradeClaude(file,home=os.homedir()){
  const info=await nativeUpgrade(file,home);
  if(!info)throw Error("Unsupported installation");
  const versions=path.join(home,".local/share/claude/versions");
  const current=path.join(versions,info.from);
  await checkMacSignature(current,signature);
  // Let the native installer manage the launcher and its own locking.
  const installer=spawn(current,["install",version],{cwd:versions,env:{...claudeEnv(),HOME:home},timeout:240000,stdio:"ignore"});
  const [code]=await once(installer,"close");
  if(code!==0)throw Error("Update failed");
  const target=path.join(versions,version);
  if(await fs.realpath(file)!==await fs.realpath(target))throw Error("Update incomplete");
  await verify(target);
}
