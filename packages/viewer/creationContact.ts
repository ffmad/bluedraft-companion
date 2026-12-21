import * as T from "three";

// A studio floor for isolated models. Project the lower envelope of the
// actual triangles, then integrate occlusion over a few increasing radii.
// A protruding handle should not stamp the same hard shadow as a foot.
// No textures, geometry or lighting in the saved asset are modified.
export const floorExtent=1.54;
const background=2;
type Item={mesh:T.Mesh;bounds:T.Box3;original:T.Material|T.Material[]};
const v=new T.Vector3();

function blur(src:Float32Array,tmp:Float32Array,n:number,r:number){
  // Two orthogonal box passes in linear time, clamped to empty margins.
  for(let j=0;j<n;j++){
    const k=j*n;
    let sum=0;
    for(let i=-r;i<n;i++){
      if(i+r<n)sum+=src[k+i+r];
      if(i>r)sum-=src[k+i-r-1];
      if(i>=0)tmp[j+i*n]=sum/(2*r+1);
    }
  }
  for(let j=0;j<n;j++){
    const k=j*n;
    let sum=0;
    for(let i=-r;i<n;i++){
      if(i+r<n)sum+=tmp[k+i+r];
      if(i>r)sum-=tmp[k+i-r-1];
      if(i>=0)src[j+i*n]=sum/(2*r+1);
    }
  }
}

export function shadowPixels(items:Item[],bounds:T.Box3,n=384) {
  const size=bounds.getSize(new T.Vector3());
  const dim=Math.max(size.x,size.y,size.z);
  if(dim<=0||!Number.isFinite(dim))return;
  const center=bounds.getCenter(new T.Vector3());
  const span=dim*floorExtent;
  const px=n/span;
  const depth=new Float32Array(n*n).fill(background);
  let marked=false,remaining=6_000_000,vertices=950_000;
  for(const {mesh,original,bounds:part} of items){
    if(mesh.morphTargetInfluences?.length||(mesh as T.SkinnedMesh).isSkinnedMesh||(mesh as T.InstancedMesh).isInstancedMesh||
       part.min.y>bounds.min.y+dim*.6||[original].flat().some(m=>
         m.transparent||m.alphaTest>0||m.opacity<1||(m as T.MeshPhysicalMaterial).transmission>0))continue;
    const attr=mesh.geometry.getAttribute("position");
    if(!attr)continue;
    // Discard the whole map if the model would exhaust the preview budget.
    if((vertices-=attr.count)<0)return;
    const x=new Float32Array(attr.count),y=new Float32Array(attr.count),h=new Float32Array(attr.count);
    for(let i=0;i<attr.count;i++){
      v.fromBufferAttribute(attr,i).applyMatrix4(mesh.matrixWorld);
      x[i]=(v.x-center.x)*px+n/2-.5;
      y[i]=(center.z-v.z)*px+n/2-.5;
      h[i]=Math.max(0,(v.y-bounds.min.y)/dim);
      // Even sub-pixel feet have a contact point.
      const u=Math.round(x[i]),w=Math.round(y[i]);
      if(h[i]<.01&&u>=0&&u<n&&w>=0&&w<n){
        depth[w*n+u]=Math.min(depth[w*n+u],h[i]);marked=true;
      }
    }
    const indices=mesh.geometry.getIndex();
    const count=indices?.count??attr.count;
    for(let k=0;k+2<count;k+=3){
      const a=indices?indices.getX(k):k,b=indices?indices.getX(k+1):k+1,c=indices?indices.getX(k+2):k+2;
      if(Math.min(h[a],h[b],h[c])>.6)continue;
      const x1=x[b]-x[a],x2=x[c]-x[a],y1=y[b]-y[a],y2=y[c]-y[a];
      const area=x1*y2-x2*y1;
      if(Math.abs(area)<1e-7)continue;
      const left=Math.max(0,Math.ceil(Math.min(x[a],x[b],x[c]))),right=Math.min(n-1,Math.floor(Math.max(x[a],x[b],x[c])));
      const bottom=Math.max(0,Math.ceil(Math.min(y[a],y[b],y[c]))),top=Math.min(n-1,Math.floor(Math.max(y[a],y[b],y[c])));
      if(left>right||bottom>top)continue;
      if((remaining-=(right-left+1)*(top-bottom+1))<0)return;
      for(let j=bottom;j<=top;j++)for(let i=left;i<=right;i++){
        const u=((i-x[a])*y2-(j-y[a])*x2)/area;
        const w=((j-y[a])*x1-(i-x[a])*y1)/area;
        if(u<-.00001||w<-.00001||u+w>1.00001)continue;
        const at=j*n+i;
        depth[at]=Math.min(depth[at],h[a]+u*(h[b]-h[a])+w*(h[c]-h[a]));marked=true;
      }
    }
  }
  if(!marked)return;
  const plane=new Float32Array(n*n),tmp=new Float32Array(n*n),occlusion=new Float32Array(n*n);
  for(const [height,softness,strength] of [[.014,.004,.53],[.07,.018,.27],[.25,.046,.17],[.75,.091,.12]]){
    const r=Math.max(1,Math.round(softness*n/floorExtent));
    for(let i=0;i<plane.length;i++)plane[i]=Math.max(0,1-depth[i]/height);
    blur(plane,tmp,n,r);blur(plane,tmp,n,r);blur(plane,tmp,n,r);
    for(let i=0;i<plane.length;i++)occlusion[i]+=plane[i]*strength;
  }
  const data=new Uint8Array(n*n*4);
  for(let i=0;i<plane.length;i++){
    const x=i%n,y=Math.floor(i/n);
    const fade=Math.min(1,Math.min(x,n-1-x,y,n-1-y)/(n*.05));
    data[i*4]=data[i*4+1]=data[i*4+2]=255;
    data[i*4+3]=Math.round(255*Math.min(.9,occlusion[i])*fade);
  }
  return data;
}

export function contactTexture(items:Item[],bounds:T.Box3,n=384){
  const pixels=shadowPixels(items,bounds,n);
  if(!pixels)return;
  const texture=new T.DataTexture(pixels,n,n,T.RGBAFormat);
  texture.magFilter=T.LinearFilter;
  texture.minFilter=T.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;texture.needsUpdate=true;
  return texture;
}

type GroundPlane=T.Mesh<T.PlaneGeometry,T.MeshBasicMaterial>;

// Project once in the rest pose. Follow horizontal translations and spins
// rigidly on the floor. When lifted, tilted or stretched, defer to the
// directional shadow. Reusing the footprint then would stamp a false pose.
export function movingContact(scene:T.Scene,ground:GroundPlane,items:Item[],bounds:T.Box3,owners:Map<T.Object3D,T.Object3D>){
  const still:Item[]=[],groups=new Map<T.Object3D,Item[]>();
  const dim=ground.scale.x/floorExtent;
  if(!(dim>0))return;
  for(const item of items){
    if(item.bounds.min.y>bounds.min.y+dim*.6)continue;
    const actor=owners.get(item.mesh);
    if(!actor){still.push(item);continue}
    if(!groups.has(actor))groups.set(actor,[]);
    groups.get(actor)!.push(item);
  }
  if(!groups.size)return;
  const layers:{sheet:GroundPlane;mesh?:T.Mesh}[]=[];
  function add(parts:Item[],moving:boolean){
    const map=contactTexture(parts,bounds,moving?256:384);
    if(!map)return;
    const sheet=new T.Mesh(ground.geometry,ground.material.clone());
    sheet.material.map=map;
    sheet.position.copy(ground.position);sheet.scale.copy(ground.scale);
    sheet.rotation.copy(ground.rotation);sheet.renderOrder=ground.renderOrder;
    sheet.visible=false;scene.add(sheet);
    layers.push({sheet,mesh:moving?parts[0].mesh:undefined});
  }
  if(still.length)add(still,false);
  const bottom=(parts:Item[])=>parts.reduce((lo,p)=>Math.min(lo,p.bounds.min.y),Infinity);
  // Bound preparation cost on large articulated models.
  for(const parts of [...groups.values()].sort((a,b)=>bottom(a)-bottom(b)).slice(0,5))add(parts,true);
  const direction=new T.Vector3();
  function draw(mix:number,undo:(item:T.Object3D)=>T.Matrix4|undefined){
    const opacity=ground.material.opacity;
    ground.material.opacity=opacity*(1-mix);
    for(const {sheet,mesh} of layers){
      sheet.visible=ground.visible&&mix>0;
      if(!sheet.visible)continue;
      sheet.material.opacity=opacity*mix;
      if(!mesh)continue;
      const delta=undo(mesh)?.invert();
      if(!delta){sheet.visible=false;continue}
      const e=delta.elements;
      const shift=sheet.position.copy(ground.position).applyMatrix4(delta);
      const lift=Math.abs(shift.y-ground.position.y)/dim;
      shift.y=ground.position.y;
      direction.setFromMatrixColumn(delta,2);
      const tilt=Math.hypot(e[4],e[5]-1,e[6],e[1],e[9]);
      const skew=Math.abs(direction.length()-1)+Math.abs(Math.hypot(e[0],e[2])-1)+Math.abs(e[0]*e[8]+e[2]*e[10]);
      sheet.material.opacity*=Math.exp(-lift*33-tilt*4-skew*9);
      sheet.rotation.set(-Math.PI/2,Math.atan2(direction.x,direction.z),0,"YXZ");
      sheet.visible=sheet.material.opacity>.001&&delta.determinant()>0;
    }
  }
  return {draw,dispose(){
    for(const {sheet} of layers){
      scene.remove(sheet);sheet.material.map?.dispose();sheet.material.dispose();
    }
    layers.length=0;
  }};
}
