// This process belongs to the app window. Only its parent receives the launch cookie.
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import {randomBytes} from "node:crypto";
import {createInterface} from "node:readline";
import {createStudioServer} from "./studio-server.mjs";
process.umask(0o077);
const liveDir=path.join(os.homedir(),".bluedraft","live");
fs.mkdirSync(liveDir,{recursive:true,mode:0o700});
const desktopSession=randomBytes(32).toString("hex");
let apiKey="";
const {server,stopBuilds}=createStudioServer({host:"127.0.0.1",liveDir,roots:[{dir:liveDir,workspace:"live"}],
  allowAutoUpdate:false,seedBrain:false,desktopSession,buildAgent:process.env.BLUEDRAFT_BUILD_AGENT,
  geminiKey:()=>apiKey});
// A different port would silently strand the Mac app's saved scene takes.
const savedPort = Number(process.env.BD_STUDIO_PORT || 0);
function bindFailed(err) {
  if (savedPort && err.code === "EADDRINUSE") process.exit(73);
  throw err;
}
server.once("error",bindFailed);
server.listen(savedPort,"127.0.0.1",()=>{
  server.off("error",bindFailed);
  process.stdout.write(JSON.stringify({port:server.address().port,session:desktopSession})+"\n");
});
const messages=createInterface({input:process.stdin});
messages.on("line",line=>{
  try{
    const data=JSON.parse(line);
    if(typeof data.geminiKey==="string"&&data.geminiKey.length<512)apiKey=data.geminiKey.trim();
  }catch{/* An incomplete parent message cannot change credentials. */}
});
let shuttingDown=false;
async function close(){
  if(shuttingDown)return;
  shuttingDown=true;
  // Detached provider workers need the host alive for cancellation and the
  // 1.5 s escalation. HTTP closing alone doesn't imply those children exited.
  setTimeout(()=>process.exit(1),2450).unref();
  const stopped=new Promise(resolve=>server.close(resolve));
  server.closeAllConnections();
  await Promise.allSettled([stopped,stopBuilds()]);
  process.exit(0);
}
messages.once("close",close);
process.once("SIGTERM",close);
process.once("SIGINT",close);
