import * as T from "three";

export type Feature={
  name:string;mesh:T.Mesh;center:T.Vector3;size:number;bounds:T.Box3;
  mask?:{covers:(uv?:T.Vector2)=>boolean};
};

// Pick by the actual shape, local detail, visibility and joint ownership.
// Keep it independent of the asset, finish, UI language and mesh file order.
export function detailInterest(part:Feature, bounds:T.Box3, driven:ReadonlySet<string>){
  const span=bounds.getSize(new T.Vector3()).length();
  const size=part.size/span;
  const center=bounds.getCenter(new T.Vector3());
  const distance=part.center.distanceTo(center)/span;
  const dims=part.bounds.getSize(new T.Vector3()).toArray().sort((a,b)=>b-a);
  const thickness=dims[2]/Math.max(1e-8,dims[0]);
  const surface=dims[1]/Math.max(1e-8,dims[0]);
  const detail=Math.min(1,Math.log2(1+(part.mesh.geometry.index?.count??part.mesh.geometry.attributes.position?.count??0)/45)/7);
  let moves=false;
  for(let p:T.Object3D|null=part.mesh;p&&!moves;p=p.parent){
    const id=String(p.userData.name||p.name);
    moves=driven.has(id)||driven.has(id.split("__")[0]);
  }
  return (moves?.86:0)+.50*surface+.35*thickness+.62*detail-
    .39*Math.abs(Math.log(Math.max(.001,size)/.102))-.72*distance;
}

export function selectDetail<F extends Feature>(
  parts:F[],bounds:T.Box3,driven:ReadonlySet<string>=new Set(),candidatesOnly?:ReadonlySet<T.Object3D>
){
  const center=bounds.getCenter(new T.Vector3());
  const span=bounds.getSize(new T.Vector3()).length();
  if(parts.length<(candidatesOnly?1:2)||span<=0||parts.length>480)return;
  const candidates=parts.filter(p=>candidatesOnly?candidatesOnly.has(p.mesh):
    p.size/span>.012&&p.size/span<.34).map(part=>({part,score:detailInterest(part,bounds,driven)}))
    .sort((a,b)=>b.score-a.score||a.part.name.localeCompare(b.part.name));
  if(!candidates.length)return;
  const meshes=parts.map(p=>p.mesh);
  const byObject=new Map<T.Object3D,F>(parts.map(p=>[p.mesh,p]));
  const origin=center.clone().addScaledVector(new T.Vector3(-.42,.65,1),span*2.5);
  const ray=new T.Raycaster();
  const direction=new T.Vector3();
  for(const {part} of candidates.slice(0,10)){
    const pos=part.mesh.geometry.getAttribute("position");
    for(let i=0;i<(pos?.count>2?3:1);i++){
      const point=i?new T.Vector3().fromBufferAttribute(pos,Math.floor(pos.count*(.37*i))).applyMatrix4(part.mesh.matrixWorld):part.center;
      ray.set(origin,direction.subVectors(point,origin).normalize());
      const hit=ray.intersectObjects(meshes,false).find(h=>{
        const mask=byObject.get(h.object)?.mask;
        return !mask||mask.covers(h.uv);
      });
      if(hit?.object===part.mesh)return part;
    }
  }
}
