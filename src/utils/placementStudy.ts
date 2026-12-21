import {Box3, Matrix3, Plane, Raycaster, Vector2, Vector3, type Mesh, type Object3D, type PerspectiveCamera} from "three";

type Target={mesh:Mesh;partId:string};
type Axis="x"|"y"|"z";
type Point=[number,number,number];
const axes:Axis[]=["x","y","z"];

// A layout trial displaces a rigid body in world space. It never writes to
// the blueprint or redefines the travel of an existing mechanical joint.
export function placementStudy(parts:Target[],selected:string,roots:ReadonlySet<Object3D>,scale:number){
  if(!(Number.isFinite(scale)&&scale>0))return;
  const matches=parts.filter(p=>p.partId===selected);
  if(!matches.length)return;
  function owner(mesh:Mesh){
    let parent=mesh.parent,outer:Object3D|undefined;
    while(parent){
      if(roots.has(parent))outer=parent;
      parent=parent.parent;
    }
    return outer;
  }
  const group=owner(matches[0].mesh);
  if(matches.some(p=>owner(p.mesh)!==group))return;
  const moving=group?parts.filter(p=>owner(p.mesh)===group):matches;
  const ids=new Set(moving.map(m=>m.partId));
  if(!ids.size||ids.has("")||parts.some(p=>ids.has(p.partId)&&!moving.includes(p)))return;
  const bounds=new Box3(),all=new Box3(),anchor=new Box3();
  const matrices:{mesh:Mesh;initial:Vector3;basis:Matrix3}[]=[];
  for(const {mesh,partId} of parts){
    mesh.updateWorldMatrix(true,false);
    const g=mesh.geometry;
    if(!g.boundingBox)g.computeBoundingBox();
    if(!g.boundingBox||g.boundingBox.isEmpty())continue;
    all.union(g.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    if(!ids.has(partId))continue;
    if(!mesh.parent||!mesh.matrixAutoUpdate||!mesh.visible||
      "isSkinnedMesh" in mesh||"isInstancedMesh" in mesh||mesh.morphTargetInfluences?.length)return;
    for(let o:Object3D|null=mesh.parent;o;o=o.parent){
      if(!o.visible||"isMesh" in o)return;
    }
    const basis=new Matrix3().setFromMatrix4(mesh.parent.matrixWorld);
    if(!Number.isFinite(basis.determinant())||Math.abs(basis.determinant())<1e-22)return;
    matrices.push({mesh,initial:mesh.position.clone(),basis:basis.invert()});
    const local=new Box3().setFromObject(mesh,true);
    if(partId===selected)anchor.union(local);
    bounds.union(local);
  }
  if(matrices.length!==moving.length||anchor.isEmpty()||bounds.isEmpty())return;
  const center=bounds.getCenter(new Vector3());
  const point=anchor.getCenter(new Vector3());
  point.y=anchor.max.y;
  const span=all.getSize(new Vector3()).length();
  if(!Number.isFinite(span)||span<=0)return;
  const delta=new Vector3(),local=new Vector3(),axis=new Vector3(0,1,0);
  const max=span/scale;
  const step=10**Math.floor(Math.log10(max/240));
  function move(values:Point){
    if(!values.every(Number.isFinite))return;
    delta.fromArray(values);
    for(const k of axes)delta[k]=Math.max(-max,Math.min(max,Math.round(delta[k]/step)*step));
    // Never lower a placement through the bottom of the initial set.
    delta.y=Math.max(delta.y,(all.min.y-bounds.min.y)/scale);
    for(const {mesh,initial,basis} of matrices){
      mesh.position.copy(initial).add(local.copy(delta).multiplyScalar(scale).applyMatrix3(basis));
      mesh.updateMatrixWorld(true);
    }
  }
  function reset(){
    for(const {mesh,initial} of matrices){mesh.position.copy(initial);mesh.updateMatrixWorld(true)}
    delta.set(0,0,0);
  }
  function drag(camera:PerspectiveCamera,rect:DOMRect,x:number,y:number,vertical:boolean){
    const start=delta.clone(),target=center.clone().addScaledVector(delta,scale);
    const normal=camera.getWorldDirection(new Vector3());
    const plane=new Plane().setFromNormalAndCoplanarPoint(vertical?normal:axis,target);
    const ray=new Raycaster();
    function hit(cx:number,cy:number){
      const xy=new Vector2(2*(cx-rect.left)/rect.width-1,1-2*(cy-rect.top)/rect.height);
      ray.setFromCamera(xy,camera);
      if(Math.abs(ray.ray.direction.dot(plane.normal))<.06)return null;
      return ray.ray.intersectPlane(plane,new Vector3());
    }
    const at=hit(x,y);
    const viewHeight=2*target.distanceTo(camera.position)*Math.tan(camera.getEffectiveFOV()*Math.PI/360);
    const side=new Vector3().setFromMatrixColumn(camera.matrixWorld,0);side.y=0;side.normalize();
    const toward=side.clone().cross(axis);
    return (cx:number,cy:number):Point=>{
      const d=hit(cx,cy),pix=viewHeight/rect.height;
      const v=vertical?new Vector3(0,(y-cy)*pix,0):
        at&&d?d.sub(at):side.clone().multiplyScalar((cx-x)*pix).addScaledVector(toward,(cy-y)*pix);
      if(!vertical)v.y=0;
      return start.clone().addScaledVector(v,1/scale).toArray();
    };
  }
  return {ids:[...ids],center,point:point.divideScalar(scale).toArray(),scale,step,max,delta,move,drag,reset};
}
export type PlacementStudy=NonNullable<ReturnType<typeof placementStudy>>;

export function placementInstruction(study:PlacementStudy,units:string){
  const by=axes.map(k=>k.toUpperCase()+" "+Number(study.delta[k].toPrecision(6))).join(", ");
  const target=study.ids.join(", ");
  return "Move "+target+" together by this offset in blueprint coordinates (Y up, "+units+"): "+by+
    ". Keep the rest in place. Preserve the materials and move the corresponding pivots. Check support, clearances and motion.";
}
