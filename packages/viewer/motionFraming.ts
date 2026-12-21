import {Matrix4,Vector3,type Mesh,type SkinnedMesh,type PerspectiveCamera} from "three";
import {applyJoints,applySequence,type ManagedJoint} from "./kinematics.ts";
import {driveJoints} from "./stageJoints.ts";

type Sequence = Parameters<typeof applySequence>[0] & {duration_s:number};
type Hud = {safeH:number;safeV:number;ndcCenterShiftUp:number};

// Measure motion before playback, once, and leave the user's composition
// alone if it already fits. Use the actual curved outlines on small models.
export function motionFraming(camera:PerspectiveCamera,hud:Hud,sequence:Sequence,
  meshes:readonly {mesh:Mesh}[],bindings:readonly ManagedJoint[],
  joints:Parameters<typeof applySequence>[2],values:Record<string,number>,scale:number) {
  if(!bindings.length||!sequence.steps.length||sequence.steps.length>160||meshes.length>450)return;
  const f=Math.tan(camera.fov*Math.PI/360)/camera.zoom;
  const w=f*camera.aspect*hud.safeH;
  const hi=f*(hud.ndcCenterShiftUp+hud.safeV),lo=f*(hud.ndcCenterShiftUp-hud.safeV);
  if(w<=0||hi<=lo)return;
  const parts=meshes.map(({mesh})=>mesh).filter(m=>m.visible);
  if(parts.some(m=>"isInstancedMesh" in m))return;
  const exact=parts.reduce((n,m)=>n+(m.geometry.attributes.position?.count||0),0)<=48000;
  const samples=new Set(Array.from({length:17},(_,i)=>i*sequence.duration_s/16));
  for(const step of sequence.steps.slice(0,16)){
    samples.add(step.start_s);samples.add(step.start_s+step.duration_s*.5);
    samples.add(step.start_s+step.duration_s);
  }
  let left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity;
  const v=new Vector3(),mv=new Matrix4();
  const include=()=>{
    const {x,y,z}=v.applyMatrix4(mv);
    left=Math.min(left,x-w*z);right=Math.max(right,x+w*z);
    bottom=Math.min(bottom,y+lo*z);top=Math.max(top,y+hi*z);
  };
  camera.updateMatrixWorld();
  const previous=bindings.map(j=>[j.pivotGroup.position.clone(),j.pivotGroup.quaternion.clone()] as const);
  try{
    for(const t of samples){
      const pose={...values},pressed=new Map<string,boolean>(),triggers=new Set<string>();
      applySequence(sequence,t,joints,pose,id=>driveJoints(id,joints,pose,pressed,triggers,()=>{}));
      applyJoints(bindings,pose,scale);
      for(const mesh of parts){
        mesh.updateWorldMatrix(true,false);
        mv.multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld);
        const g=mesh.geometry;
        const skin=mesh as SkinnedMesh;
        if(skin.isSkinnedMesh)for(const bone of skin.skeleton.bones)bone.updateWorldMatrix(true,false);
        if((exact||skin.isSkinnedMesh||mesh.morphTargetInfluences?.length) && g.attributes.position){
          const points=g.attributes.position;
          for(let i=0;i<points.count;i++){mesh.getVertexPosition(i,v);include()}
        }else{
          if(!g.boundingBox)g.computeBoundingBox();
          const b=g.boundingBox;
          if(!b||b.isEmpty())continue;
          for(let i=0;i<8;i++){
            v.set(i&1?b.max.x:b.min.x,i&2?b.max.y:b.min.y,i&4?b.max.z:b.min.z);
            include();
          }
        }
      }
    }
  }finally{
    bindings.forEach(({pivotGroup:g},i)=>{
      g.position.copy(previous[i][0]);g.quaternion.copy(previous[i][1]);
    });
    for(const mesh of parts){
      mesh.updateWorldMatrix(true,false);
      const skin=mesh as SkinnedMesh;
      if(skin.isSkinnedMesh)for(const bone of skin.skeleton.bones)bone.updateWorldMatrix(true,false);
    }
  }
  // Minimum retreat and lateral adjustment satisfying all four frustum planes.
  const dolly=Math.max(0,(right-left)/(2*w),(top-bottom)/(hi-lo));
  const x=Math.min(left+w*dolly,Math.max(0,right-w*dolly));
  const y=Math.min(bottom-lo*dolly,Math.max(0,top-hi*dolly));
  if(!Number.isFinite(x+y+dolly)||Math.abs(x)+Math.abs(y)+dolly<1e-6)return;
  return {x,y,dolly};
}
