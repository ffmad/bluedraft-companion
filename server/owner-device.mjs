import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {isIP} from "node:net";

// Host opt-in. Tailscale Serve overwrites identity headers for the authenticated
// user. They are only authoritative on the loopback hop from the local proxy.
// Never use this predicate to install tools, launch an editor or change accounts.
export function ownerDevice(req,store){
  if(!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress))return false;
  const h=req.headers;
  const login=h["tailscale-user-login"];
  if(typeof login!=="string"||!login||login.length>512||login.includes(",")||h.forwarded||h["x-real-ip"])return false;
  if(h["x-forwarded-proto"]!=="https"||!isIP(h["x-forwarded-for"]||""))return false;
  const host=h.host;
  if(!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::\d{1,5})?$/.test(host))return false;
  if(h["x-forwarded-host"]&&h["x-forwarded-host"]!==host)return false;
  if((req.method!=="GET"||h.origin)&&h.origin!=="https://"+host)return false;
  if(h["sec-fetch-site"]!=="same-origin"||h["x-bluedraft-build"]!=="1")return false;
  try{
    const file=path.join(store,"owner-device.json");
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size>1024||stat.mode&0o077||stat.uid!==process.getuid?.())return false;
    const config=JSON.parse(fs.readFileSync(file,"utf8"));
    return config.version===1&&config.host===host&&
      config.owner===createHash("sha256").update(login).digest("hex");
  }catch{return false}
}
export function ownerEndpoint(pathname,method,params){
  if(method==="GET")return pathname==="/api/desktop/apps"||pathname==="/api/desktop/models";
  return method==="POST"&&pathname==="/api/desktop/models"&&!!params.get("select");
}
export function ownerAction(body){
  if(body?.action==="start")return body.mode==="agent"&&body.share===true&&body.consent===true&&
    !!body.model&&!!body.agent&&["studio","blockout"].includes(body.workflow);
  return ["approve","adjust","cancel","recover","retryFinish","undoClay","compareReferences","applyReferenceFit","cancelFit"].includes(body?.action);
}
