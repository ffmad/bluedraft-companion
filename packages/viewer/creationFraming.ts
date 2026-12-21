import * as T from "three";

// Least dolly distance along a fixed optical axis satisfying the four side
// planes of the camera frustum. Project individual parts so empty corners
// of a scene's combined bounding box don't push the subject away.
export function lensDistance(target:T.Vector3,axis:T.Vector3,right:T.Vector3,up:T.Vector3,
  aperture:number,aspect:number,safeX:number,safeY:number){
  const lateral=1/(aperture*aspect*safeX);
  const vertical=1/(aperture*safeY);
  const normals=[axis.clone().addScaledVector(right,lateral),axis.clone().addScaledVector(right,-lateral),
    axis.clone().addScaledVector(up,vertical),axis.clone().addScaledVector(up,-vertical)];
  return (box:T.Box3)=>{
    let distance=0;
    for(const n of normals){
      const x=n.x>0?box.max.x:box.min.x;
      const y=n.y>0?box.max.y:box.min.y;
      const z=n.z>0?box.max.z:box.min.z;
      distance=Math.max(distance,(x-target.x)*n.x+(y-target.y)*n.y+(z-target.z)*n.z);
    }
    return distance;
  };
}

// Film the available geometry on a single reversible clock. The two inserts
// pass through a fully framed view at both ends. Scrubbing, pausing and
// playing the same checkpoint therefore put the camera at the same point.
export function creationMove(ch:number,time:number,partial=false){
  const t=T.MathUtils.clamp(time,0,1);
  const ease=(a:number,b:number)=>T.MathUtils.smootherstep(t,a,b);
  const arc=(start:number,arrive:number,leave:number,end:number)=>ease(start,arrive)*(1-ease(leave,end));
  const detail=ch===4?arc(.20,.56,.66,.986):0;
  const motion=ch===6?arc(.055,.37,.60,.956):0;
  const draft=ch===2?1-ease(.05,1):0;
  const shape=ch===3&&!partial?arc(.025,.48,.49,1):0;
  const finish=ch===5?arc(0,.49,.51,1):0;
  return {
    detail,motion,draft,
    // A high plan descends to a low three-quarter view as the solids
    // settle. Move across the facing edge when the key changes direction.
    yaw:-.22*draft-.30*shape+.31*finish+.46*motion,
    elevation:.21*draft-.13*shape+.16*finish-.118*motion,
    detailAngle:ease(.26,.94)
  };
}

// Solve the insert separately and blend *distance* logarithmically. We
// never interpolate matrices, cross the subject, warp a still, or move the
// model. Both orientation and pan are functions of the same lens trajectory.
export function insertFrame(axis:T.Vector3,target:T.Vector3,distance:number,area:T.Box3,
    aperture:number,aspect:number,weight:number,action:boolean){
  if(weight<=0||area.isEmpty())return distance;
  const right=new T.Vector3().crossVectors(new T.Vector3(0,1,0),axis).normalize();
  const up=new T.Vector3().crossVectors(axis,right);
  const point=area.getCenter(new T.Vector3());
  const required=lensDistance(point,axis,right,up,aperture,aspect,
    action?.84:.68,action?.80:.67)(area);
  // A thin detail still needs its surrounding surface in frame.
  const near=Math.min(distance,Math.max(distance*(action?.52:.13),required));
  if(near>=distance)return distance;
  const dist=distance*Math.pow(near/distance,weight);
  const slide=(distance-dist)/(distance-near);
  target.lerp(point,slide);
  return dist;
}

// A single survey of a completed checkpoint during a long live render.
// The user can pause or orbit. Never advance the build clock or move parts.
export function surveyArc(seconds:number){
  if(!Number.isFinite(seconds)||seconds<=0||seconds>=24)return {yaw:0,rise:0};
  const ease=(a:number,b:number)=>T.MathUtils.smootherstep(seconds,a,b);
  return {
    yaw:.67*ease(0,8)-1.12*ease(8,18)+.45*ease(18,24),
    rise:.28*ease(0,11)-.35*ease(11,19)+.07*ease(19,24)
  };
}
