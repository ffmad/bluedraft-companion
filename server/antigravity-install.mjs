// The browser never supplies a URL, command, digest or destination. Refresh both
// pins together from Google's antigravity-cli-auto-updater darwin manifests.
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import {macCommand,downloadRelease,checkDigest,checkMacSignature} from "./mac-download.mjs";

const version="1.5.32";
const base="https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/";
const releases={
  arm64:{url:base+"darwin-arm/cli_mac_arm64.tar.gz",
    sha512:"deb377d78df310c2a03dfa93092bc56f20db4152a14d9eda9f81615334a2808f3869e27b4ddc63985dcabc23e88169f5b4a73db9aa26f9b93a3a3069dca09ec6"},
  x64:{url:base+"darwin-x64/cli_mac_x64.tar.gz",
    sha512:"22b36c35b05a53ff6c1f5e3b9d078c9d8b868aba2d35130416baed8c66ec8d1105958cc2215453290f642bb080287da4a4858ba5ddcb94c114347c76b9212aa7"}
};
export const agyInstallVersion=process.platform==="darwin" && releases[process.arch]?version:null;

async function fetchBinary(file){
  const release=releases[process.arch];
  const dir=path.dirname(file),archive=path.join(dir,"release.tar.gz");
  await downloadRelease(archive,release.url,190000000);
  await checkDigest(archive,"sha512",release.sha512);
  await macCommand("/usr/bin/tar",["-xzf",archive,"antigravity"],dir);
  await checkMacSignature(file,"certificate leaf[subject.OU] = EQHXZ8M8AV");
  await fs.chmod(file,0o755);
}

// Publish a complete file atomically. A concurrent app, Homebrew installation,
// existing symlink or a non-executable file must never be overwritten.
export async function installAgy(home=os.homedir(),download=fetchBinary){
  if(!agyInstallVersion)throw Error("One-click installation requires a Mac.");
  const bin=path.join(home,".local","bin"),dest=path.join(bin,"agy");
  await fs.mkdir(bin,{recursive:true,mode:0o755});
  const dir=await fs.mkdtemp(path.join(bin,".bd-agy-"));
  try{
    const file=path.join(dir,"antigravity");
    await download(file);
    await fs.link(file,dest);
  }finally{
    await fs.rm(dir,{recursive:true,force:true});
  }
}
