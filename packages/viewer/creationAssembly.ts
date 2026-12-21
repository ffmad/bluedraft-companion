import {Box3,Matrix3,Matrix4,Vector3, type Mesh, type LineSegments} from "three";
import {matchMesh} from "./kinematics.ts";
import type {SolvedBlueprint} from "../../src/types.ts";

type Part={
  mesh:Mesh; mask?:unknown; bounds:Box3; lines?:LineSegments; trace?:LineSegments;
};
type Band={box:Box3; rise:number; end:number; start:number; offset:number};

const up=new Vector3(0,1,0);
function ease(start:number,end:number,value:number){
  const f=Math.min(1,Math.max(0,(value-start)/(end-start)));
  return f*f*(3-2*f)
}

// Presentation only. During the clay pass the drawing opens into layers,
// with each layer settling onto its own exact recorded transform. A joint
// chain is one piece. There is no inferred hinge, motion range or timing.
export function assemblyLayers(parts:Part[],bounds:Box3,bp:SolvedBlueprint|null){
  if(parts.length<2||parts.length>200||bounds.isEmpty())return;
  if(parts.some(({mesh,mask})=>mask || mesh.children.length || !mesh.matrixAutoUpdate ||
    !mesh.parent || "isSkinnedMesh" in mesh || "isInstancedMesh" in mesh ||
    mesh.morphTargetInfluences?.length))return;
  const joints=bp?.joints||[];
  const byId=new Map(joints.map(j=>[j.id,j]));
  const owners=new Map<string,string>();
  for(const joint of joints){
    let root=joint;
    const seen=new Set<string>();
    while(root.parent_joint){
      if(seen.has(root.id))return;
      seen.add(root.id);
      const next=byId.get(root.parent_joint);
      if(!next)return;
      root=next;
    }
    for(const id of joint.part_ids||[])owners.set(id,root.id);
  }
  const bands=new Map<string,Band>();
  const size=bounds.getSize(new Vector3()),span=Math.max(size.x,size.y,size.z);
  if(span<1e-6||size.y<span*.04)return;
  const records:{part:Part;band:Band;base:Vector3;localUp:Vector3}[]=[];
  for(const part of parts){
    const {mesh}=part;
    const name=mesh.userData.name||mesh.name||mesh.parent?.name||"";
    const {partId}=matchMesh(bp?.parts||[],name,mesh);
    const owner=owners.get(partId);
    const k=owner?"joint:"+owner:"part:"+(partId||name);
    let band=bands.get(k);
    if(!band){
      band={box:new Box3(),rise:0,end:0,start:0,offset:0};
      bands.set(k,band);
    }
    band.box.union(part.bounds);
    const mat=new Matrix3().setFromMatrix4(mesh.parent!.matrixWorld);
    if(!Number.isFinite(mat.determinant())||Math.abs(mat.determinant())<1e-22)return;
    records.push({part,band,base:mesh.position.clone(),localUp:up.clone().applyMatrix3(mat.invert())});
  }
  if(bands.size<2)return;
  let max=0;
  for(const b of bands.values()){
    const bottom=(b.box.min.y-bounds.min.y)/size.y;
    const height=(b.box.max.y-b.box.min.y)/size.y;
    if(bottom<.012)continue;
    const level=Math.min(1,bottom+height*.22);
    b.rise=Math.min(size.y*.24,span*.158)*Math.pow(level,.89);
    b.end=.50+.436*level;
    b.start=Math.max(.206,b.end-.377);
    max=Math.max(max,b.rise);
  }
  if(max===0)return;
  const inverse=new Matrix4();
  let last=0;
  let programmed:readonly {cue:{end:number}}[]|undefined;
  const settle=new Map<Band,number>();
  function layout(t:number,sequence?:readonly {cue:{end:number}}[]){
    if(sequence!==programmed){
      programmed=sequence;settle.clear();
      if(sequence)records.forEach(({band},i)=>settle.set(band,Math.max(settle.get(band)||0,sequence[i].cue.end)));
      last=-1;
    }
    if(last===t)return;
    last=t;
    const lift=ease(0,.249,t);
    for(const b of bands.values()){
      // Never separate pieces owned by the same joint. Seat the entire
      // rigid assembly on the last cue of its members.
      const at=settle.get(b);
      const end=at===undefined?b.end:.51+.44*at;
      const start=at===undefined?b.start:Math.max(.22,end-.39);
      b.offset=b.rise>0?b.rise*lift*(1-ease(start,end,t)):0;
    }
    for(const {part,band,base,localUp} of records){
      if(!band.rise)continue;
      const mesh=part.mesh;
      mesh.position.copy(base).addScaledVector(localUp,band.offset);
      mesh.updateMatrixWorld(true);
      for(const stroke of [part.lines,part.trace]){
        if(!stroke?.parent)continue;
        inverse.copy(stroke.parent.matrixWorld).invert();
        stroke.matrix.multiplyMatrices(inverse,mesh.matrixWorld);
        stroke.matrixWorldNeedsUpdate=true;
      }
    }
  }
  return {layout,records,max};
}
