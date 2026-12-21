import type {DesignScope} from "./designScope";

export interface Exposure { light: number; clipped: number; pattern: number[] }
export function sampleLight(rgba: Uint8ClampedArray): Exposure {
  const pattern:number[]=[];
  let total=0, clipped=0;
  for(let i=0;i<rgba.length;i+=4){
    if(rgba[i+3]<128)continue;
    const y=(54*rgba[i]+183*rgba[i+1]+19*rgba[i+2])/256;
    total+=y;
    if(y<5||y>250)clipped++;
    pattern.push(y);
  }
  const count=Math.max(pattern.length,1);
  return {light:total/count,clipped:clipped/count,pattern};
}

// Only use the tiny previews that the form has already decoded locally.
// Similar brightness patterns are a hint, never proof of a camera pose.
export function exposure(image: HTMLImageElement){
  if(!image.complete||!image.naturalWidth)return;
  try{
    const c=document.createElement("canvas");
    c.width=c.height=16;
    const ctx=c.getContext("2d");
    if(!ctx)return;
    ctx.drawImage(image,0,0,16,16);
    return sampleLight(ctx.getImageData(0,0,16,16).data);
  } catch {return;}
}

export function nextObservation(scope: DesignScope,exact:boolean,count:number,shots:Exposure[]){
  if(!count)return;
  if((exact||scope.purpose==="fabrication")&&scope.scale==="unknown"&&scope.photoTarget!=="style")
    return {id:"measure", text:"Know one real dimension? It sets the scale for everything else."};
  const a=shots[0];
  const alike=a&&a.pattern.length>128&&shots.length===count&&shots.every(b=>
    b.pattern.length===a.pattern.length&&b.pattern.reduce((d,y,i)=>d+Math.abs(y-a.pattern[i]),0)/a.pattern.length<5);
  const one=count===1||alike;
  if(one&&scope.motion==="movable"&&scope.photoTarget!=="style")
    return {id:"motion",text:"Show the moving part in a second position to help locate its pivot or track."};
  if(shots.length===count&&shots.every(s=>s.pattern.length>128&&(s.light<30||s.light>233||s.clipped>.8)))
    return {id:"light",text:"A view in softer, even light can reveal detail lost in shadows or glare."};
  if(one&&scope.photoTarget==="scene")
    return {id:"bridge",text:"Add an overlapping view around a corner to connect the layout."};
  if(one&&scope.photoTarget==="style"&&scope.finish==="observed")
    return {id:"material",text:"A second light angle helps distinguish a reflection from a surface mark."};
  if(one&&(exact||scope.detail==="hero"||scope.photoTarget==="subject")&&scope.photoTarget!=="style")
    return {id:"profile",text:"A side or back view helps resolve depth and hidden parts."};
}
