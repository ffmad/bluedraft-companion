// The app and the local website discover the same tools on the computer running Companion.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const exec=promisify(execFile);
const apps=[
  ["Codex","ChatGPT","com.openai.codex"],
  ["Antigravity","Antigravity","com.google.antigravity"],
  ["Claude Code","Claude","com.anthropic.claudefordesktop"],
  ["Gemini","Gemini","com.google.GeminiMacOS"],
  ["Grok Build","Grok Build","com.todesktop.230313mzl4w4u92"]
];

// Return icons for model providers only. No IDE discovery or folder launching.
// Read a small PNG already embedded in the installed app's icon. Never return paths, plist
// contents or arbitrary files. Older icon encodings fall back to the app's initial.
export function iconPng(bytes){
  if(bytes.toString("ascii",0,4)!=="icns")return "";
  let png;
  for(let i=8;i+8<=bytes.length;){
    const len=bytes.readUInt32BE(i+4);
    if(len<8||i+len>bytes.length)break;
    if(len>32&&len<=128*1024&&bytes.readUInt32BE(i+8)===0x89504e47){
      const size=bytes.readUInt32BE(i+24);
      if(size>=48&&size<=256&&size===bytes.readUInt32BE(i+28)&&(!png||size<png.readUInt32BE(16)))
        png=bytes.subarray(i+8,i+len);
    }
    i+=len;
  }
  return png?"data:image/png;base64,"+png.toString("base64"):"";
}
async function installed([name,title,identifier]){
  for(const root of ["/Applications",path.join(os.homedir(),"Applications")]){
    const file=path.join(root,title+".app");
    try{
      if(!fs.lstatSync(file).isDirectory())continue;
      const {stdout}=await exec("/usr/bin/plutil",["-convert","json","-o","-",path.join(file,"Contents","Info.plist")],{timeout:2000});
      const plist=JSON.parse(stdout);
      if(plist.CFBundleIdentifier!==identifier)continue;
      let icon="";
      if(typeof plist.CFBundleIconFile==="string"){
        const asset=path.join(file,"Contents","Resources",path.basename(plist.CFBundleIconFile).replace(/\.icns$/i,"")+".icns");
        try{
          const stat=fs.lstatSync(asset);
          if(stat.isFile()&&stat.size<12*1024*1024)icon=iconPng(await fs.promises.readFile(asset));
        }catch{/* The icon is optional. */}
      }
      return {name,icon};
    }catch{/* An unavailable app is not listed. */}
  }
}
export async function listDesktopApps(){
  if(process.platform!=="darwin")return [];
  const installs=await Promise.all(apps.map(installed));
  return installs.filter(Boolean);
}
