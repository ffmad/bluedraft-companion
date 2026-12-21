import { readRefImage } from "./agent-inputs.mjs";
import { localFile } from "./agent-source.mjs";
import fs from "node:fs";
import {createHash} from "node:crypto";

const sha = data=>createHash("sha256").update(data).digest("hex");

// Pixels are drawn exclusively from the reviewed, normalized provider inputs.
// This extra view is temporary. It is never a new observation, a project asset
// or an independent vote for a material, a measurement or a hidden surface.
export async function inspectPhoto(job,{photo,crop},signal) {
  if(!job.model?.images)throw Error("This model cannot inspect photos.");
  if(!Number.isInteger(photo)||photo<1||photo>job.request.photos.length||
    !Array.isArray(crop)||crop.length!==4||crop.some(v=>!Number.isFinite(v)||v<0||v>1))
    throw Error("Choose a supplied photo number and a normalized [left, top, right, bottom] region.");
  const source=job.request.photos[photo-1];
  const {data}=readRefImage(job.work,source);
  signal.throwIfAborted();
  const {default:sharp}=await import("sharp");
  const image=sharp(data,{limitInputPixels:24000000}).rotate();
  const m=await image.metadata();
  const rotated=[5,6,7,8].includes(m.orientation);
  const [w,h]=rotated?[m.height,m.width]:[m.width,m.height];
  const [left,top,right,bottom]=crop.map((v,i)=>Math.round(v*(i%2?h:w)));
  const width=right-left,height=bottom-top;
  if(width<16||height<16)throw Error("Select at least 16 pixels in both directions.");
  const {data:bytes,info}=await image.extract({left,top,width,height})
    .resize(960,960,{fit:"inside",withoutEnlargement:true}).toColourspace("srgb").png().toBuffer({resolveWithObject:true});
  signal.throwIfAborted();
  const id=sha(bytes), rel="refs/agent-crop-"+id.slice(0,24)+".png";
  const target=localFile(job.work,rel);
  if(job.request.photos.includes(rel)||job.assets?.has(rel))throw Error("Cannot replace an original reference.");
  if(!fs.existsSync(target))fs.writeFileSync(target,bytes,{flag:"wx",mode:0o600});
  else if(sha(fs.readFileSync(target))!==id)throw Error("This temporary crop changed.");
  return {rel,photo,crop,sourceHash:sha(data),image:id,width:info.width,height:info.height};
}
