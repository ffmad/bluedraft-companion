// Only called with release pins compiled into the local server. Never execute a
// downloaded installer script or use a URL, executable path or hash from the UI.
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const exec=promisify(execFile);
export function macCommand(tool,args,dir,timeout=120000){
  return exec(tool,args,{cwd:dir,timeout,env:{PATH:"/usr/bin:/bin",LANG:"C"}});
}
export async function downloadRelease(file,url,maxBytes){
  await macCommand("/usr/bin/curl",["-q","--fail","--silent","--proto","=https","--connect-timeout","15",
    "--max-filesize",String(maxBytes),"--output",file,url],path.dirname(file),240000);
}
export async function checkDigest(file,algorithm,expected){
  if(!(await fs.lstat(file)).isFile())throw Error("Invalid release file");
  const hash=createHash(algorithm);
  for await(const chunk of createReadStream(file))hash.update(chunk);
  if(hash.digest("hex")!==expected)throw Error("Checksum mismatch");
}
export async function checkMacSignature(file,requirement){
  if(!(await fs.lstat(file)).isFile())throw Error("Invalid executable");
  await macCommand("/usr/bin/codesign",["--verify","--strict","-R=anchor apple generic and "+requirement,file],path.dirname(file));
}
