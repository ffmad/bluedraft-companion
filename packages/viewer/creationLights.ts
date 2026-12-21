// Direction in world coordinates. A point on the plan is camera-relative,
// so a light stays put if the viewer orbits after setting it.
export interface LightAngles { az:number; elevation:number }
export const degrees=180/Math.PI;
export function worldLight({az,elevation}:LightAngles){
  const r=Math.cos(elevation/degrees);
  return [r*Math.sin(az/degrees), Math.sin(elevation/degrees), r*Math.cos(az/degrees)] as const;
}
export function screenLight(x:number,y:number,z:number,yaw:number){
  const angle=Math.atan2(x,z)-yaw;
  return {az:Math.round(Math.atan2(Math.sin(angle),Math.cos(angle))*degrees),
    elevation:Math.round(Math.atan2(y,Math.hypot(x,z))*degrees)};
}
export function keyPosition({az,elevation}:LightAngles){
  const dist=Math.max(0,Math.min(1,1-elevation/90));
  return {x:dist*Math.sin(az/degrees),y:dist*Math.cos(az/degrees)};
}
export function dialLight(x:number,y:number,previous:number):LightAngles{
  const r=Math.hypot(x,y);
  return {az:r<.01?previous:Math.round(degrees*Math.atan2(x,y)),
    elevation:Math.max(4,Math.round(90*(1-Math.min(r,1))))};
}

