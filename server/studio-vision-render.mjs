// Orthographic inspection of the compiler's actual triangles in Y-up metres.
// A raw depth pass gives part identity even if Baker merges a whole atlas
// into one mesh. Colour and PBR are read only at matching final GLB hits.
import {probeSource} from "./source-probe.mjs";
import {createHash} from "node:crypto";
import {NodeIO} from "@gltf-transform/core";
import {ALL_EXTENSIONS} from "@gltf-transform/extensions";
import {regionProfile} from "./agent-survey.mjs";

export const N=144;
const pixels=N*N;
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const finite=Number.isFinite;
const vector=a=>Array.isArray(a)&&a.length===3&&a.every(finite);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>{const len=Math.hypot(...a);return a.map(x=>x/len)};
const delta=(a,b)=>a.map((x,i)=>x-b[i]);
const range=(n,min,max)=>Math.max(min,Math.min(n,max));
const q=(a,f)=>a[Math.min(a.length-1,Math.floor(a.length*f))];
const axes=[0,1,2];
const box=()=>({min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]});
function expand(b,v){
  for(let i=0;i<3;i++){
    b.min[i]=Math.min(b.min[i],v[i]);
    b.max[i]=Math.max(b.max[i],v[i]);
  }
}

// Match the native * and ? wildcard rules without compiling untrusted regex.
function match(pattern,name){
  const p=pattern.toLowerCase(),s=name.toLowerCase();
  let i=0,j=0,star=-1,start=0;
  while(j<s.length){
    if(p[i]==="?"||p[i]===s[j]){i++;j++}
    else if(p[i]==="*"){star=i++;start=j}
    else if(star>=0){i=star+1;j=++start}
    else return false;
  }
  while(p[i]==="*")i++;
  return i===p.length;
}

function receiver(node,bp){
  const names=[node.getName(),node.getMesh().getName()].filter(Boolean);
  const parts=bp.parts.filter(p=>(p.mesh_patterns?.length?p.mesh_patterns:[p.id]).some(pat=>names.some(n=>match(pat,n))));
  const leaves=parts.filter(p=>p.detail_level!=="expanded");
  const found=leaves.length?leaves:parts;
  return found.length===1?found[0].id:null;
}
async function decode(bytes,budget){
  const {default:sharp}=await import("sharp");
  const im=sharp(bytes,{limitInputPixels:16777216,failOn:"warning"});
  const {width,height,format}=await im.metadata();
  if(!["png","jpeg","webp"].includes(format)||(budget.texels-=width*height)<0)throw Error("Unsupported inspection image");
  return {width,height,data:await im.toColourspace("srgb").ensureAlpha().raw().toBuffer()};
}
function sample(img,u,v,repeatU=false,repeatV=false){
  if(!img)return null;
  const {data,width,height}=img;
  const coord=(x,n,repeat)=>range(Math.floor(n*(repeat?x-Math.floor(x):x)),0,n-1);
  const k=4*(coord(v,height,repeatV)*width+coord(u,width,repeatU));
  return [data[k],data[k+1],data[k+2],data[k+3]];
}

export async function referenceMeshes(bytes,bp){
  const missing=[];
  const model=await scene(bytes,bp,{triangles:240000},missing);
  if(missing.length)throw Error("The mesh does not identify its parts uniquely.");
  return model;
}
async function scene(bytes,bp,budget,missing,offset=0){
  const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const root=(await io.readBinary(bytes)).getRoot();
  if(root.listScenes().length!==1)throw Error("Ambiguous scene");
  const parts=new Map(),meshes=[],images=new Map(),textures=new Map();
  const extras=root.getAsset().extras||{};
  if(!bp){
    for(const mat of root.listMaterials()){
      const channels={};
      for(const type of ["BaseColor","MetallicRoughness","Normal","Emissive"]){
        const texture=mat["get"+type+"Texture"]();
        if(!texture)continue;
        const info=mat["get"+type+"TextureInfo"]();
        if(info.getTexCoord()!==0||info.getExtension("KHR_texture_transform")||[info.getWrapS(),info.getWrapT()].includes(33648))
          throw Error("Unsupported texture coordinates");
        if(!images.has(texture))images.set(texture,await decode(texture.getImage(),budget));
        const image=images.get(texture);
        channels[type]=(u,v)=>sample(image,u,v,info.getWrapS()===10497,info.getWrapT()===10497);
      }
      // An opaque geometric sample cannot establish visual transmittance.
      if(mat.getAlphaMode()!=="OPAQUE"||mat.getExtension("KHR_materials_transmission"))
        missing.push("transparency and layer visibility");
      textures.set(mat,channels);
    }
  }
  let minY=Infinity;
  root.listScenes()[0].traverse(node=>{
    const mesh=node.getMesh();
    if(!mesh)return;
    const mat=node.getWorldMatrix(),id=bp?receiver(node,bp):null;
    if(bp&&!id)missing.push("unique mesh receiver · "+(node.getName()||mesh.getName()));
    if(node.getSkin()||node.getExtension("EXT_mesh_gpu_instancing"))throw Error("Deformed inspection mesh");
    for(const prim of mesh.listPrimitives()){
      if(prim.getMode()!==4||prim.listTargets().length)throw Error("Unsupported inspection primitive");
      const p=prim.getAttribute("POSITION"),idx=prim.getIndices()?.getArray();
      const count=idx?.length??p.getCount();
      if((budget.triangles-=count/3)<0||count%3||p.getCount()>1800000)throw Error("Inspection triangle budget");
      const uv=prim.getAttribute("TEXCOORD_0"),material=prim.getMaterial();
      if(!bp&&prim.getAttribute("COLOR_0"))missing.push("vertex colour response");
      const bounds=box(),xyz=new Float32Array(p.getCount()*3),tri=idx||Uint32Array.from({length:p.getCount()},(_,i)=>i);
      const v=[],pt=[0,0,0];
      for(let i=0;i<p.getCount();i++){
        p.getElement(i,v);
        for(let a=0;a<3;a++)xyz[3*i+a]=pt[a]=mat[a]*v[0]+mat[4+a]*v[1]+mat[8+a]*v[2]+mat[12+a]+(a===1?offset:0);
        if(!pt.every(finite))throw Error("Invalid position");
        expand(bounds,pt);
      }
      minY=Math.min(minY,bounds.min[1]);
      meshes.push({id,xyz,tri,bounds,uv,material,twoSided:!!bp||material?.getDoubleSided(),tex:textures.get(material)||{}});
      if(id){
        const group=parts.get(id)||{bounds:box(),hashes:[],tris:0};
        expand(group.bounds,bounds.min);expand(group.bounds,bounds.max);
        group.tris+=count/3;
        group.hashes.push(hash(Buffer.from(xyz.buffer))+hash(Buffer.from(tri.buffer,tri.byteOffset,tri.byteLength)));
        parts.set(id,group);
      }
    }
  });
  if(!meshes.length||!finite(minY))throw Error("Empty scene");
  return {meshes,parts,extras,minY};
}

const planes=[[0,1,2,1],[0,1,2,-1],[2,1,0,1],[2,1,0,-1],[0,2,1,1],[0,2,1,-1]];
function frame(bounds,[a,b,z,sign]){
  const span=Math.max(...axes.map(i=>bounds.max[i]-bounds.min[i]));
  return {a,b,z,sign,c:axes.map(i=>(bounds.min[i]+bounds.max[i])/2),span:span*1.14};
}
// Signed depth, frontmost triangle index and interpolated barycentric weights.
// Native contact checks use both opposing surfaces, never bounding box overlap.
function depth(scene,camera,budget,only=null){
  const {a,b,z,sign,c,span}=camera,scale=N/span;
  const d=new Float64Array(pixels).fill(-Infinity);
  const face=new Int32Array(pixels).fill(-1),owner=new Int32Array(pixels);
  const s=new Float32Array(pixels),t=new Float32Array(pixels);
  for(let m=0;m<scene.meshes.length;m++){
    const {tri,xyz,bounds,id}=scene.meshes[m];
    if((only&&id!==only)||[a,b].some(i=>bounds.max[i]<c[i]-span/2||bounds.min[i]>c[i]+span/2))continue;
    if((budget.faces-=tri.length/3)<0)throw Error("Inspection face budget");
    const coords=new Float32Array(xyz.length);
    for(let i=0;i<xyz.length;i+=3){
      coords[i]=(xyz[i+a]-c[a])*scale+N/2-.5;
      coords[i+1]=(c[b]-xyz[i+b])*scale+N/2-.5;
      coords[i+2]=sign*xyz[i+z];
    }
    for(let f=0;f<tri.length;f+=3){
      const i=3*tri[f],j=3*tri[f+1],k=3*tri[f+2];
      const x=coords[i],y=coords[i+1],u=coords[j]-x,v=coords[j+1]-y,r=coords[k]-x,h=coords[k+1]-y;
      const det=u*h-r*v;
      if(Math.abs(det)<1e-9)continue;
      // Direction of a front-facing normal in this screen basis. Contact
      // rays explicitly request both skins of the named receiver.
      if(!only&&!scene.meshes[m].twoSided&&sign*(z===2?-det:det)<=0)continue;
      const left=Math.max(0,Math.ceil(x+Math.min(0,u,r))),right=Math.min(N-1,Math.floor(x+Math.max(0,u,r)));
      const top=Math.max(0,Math.ceil(y+Math.min(0,v,h))),bottom=Math.min(N-1,Math.floor(y+Math.max(0,v,h)));
      if(left>right||top>bottom)continue;
      if((budget.fragments-=(bottom-top+1)*(right-left+1))<0)throw Error("Inspection fragment budget");
      for(let py=top;py<=bottom;py++)for(let px=left;px<=right;px++){
        const w=((px-x)*h-(py-y)*r)/det,beta=((py-y)*u-(px-x)*v)/det;
        if(w< -1e-6||beta< -1e-6||w+beta>1.000001)continue;
        const dep=coords[i+2]*(1-w-beta)+coords[j+2]*w+coords[k+2]*beta,index=py*N+px;
        if(dep<=d[index])continue;
        d[index]=dep;face[index]=f;owner[index]=m;s[index]=w;t[index]=beta;
      }
    }
  }
  return {d,face,owner,s,t};
}

// Reuse the actual visibility raster. Remove only image translation and a
// single uniform scale. Independent X/Y fitting would hide wrong proportions.
export function projectReference(model,yaw,pitch,margin){
  const u=yaw*Math.PI/180,v=pitch*Math.PI/180;
  const co=Math.cos(u),si=Math.sin(u),cv=Math.cos(v),sv=Math.sin(v);
  const limits=box();
  const meshes=model.meshes.map(({xyz,tri})=>{
    const out=new Float32Array(xyz.length),bounds=box(),p=[0,0,0];
    for(let i=0;i<xyz.length;i+=3){
      const x=xyz[i],y=xyz[i+1],z=xyz[i+2],depth=x*si+z*co;
      p[0]=out[i]=x*co-z*si;
      p[1]=out[i+1]=y*cv-depth*sv;
      p[2]=out[i+2]=y*sv+depth*cv;
      expand(bounds,p);
    }
    expand(limits,bounds.min);expand(limits,bounds.max);
    return {xyz:out,tri,bounds,twoSided:true};
  });
  const camera=frame(limits,planes[0]);
  camera.span=Math.max(...[0,1].map(i=>limits.max[i]-limits.min[i]))*N/(N-2*margin);
  const {face}=depth({meshes},camera,{fragments:25000000});
  return Uint8Array.from(face,x=>+(x>=0));
}

function surface(glb,raster,i){
  const m=glb.meshes[raster.owner[i]],{tri,uv,material:mat,tex}=m;
  const f=raster.face[i],s=raster.s[i],t=raster.t[i];
  const out={};
  if(uv){
    const a=uv.getElement(tri[f],[]),b=uv.getElement(tri[f+1],[]),c=uv.getElement(tri[f+2],[]);
    out.uv=a.map((val,j)=>val*(1-s-t)+s*b[j]+t*c[j]);
  }else if(Object.keys(tex).length)return null;
  const [u,v]=out.uv||[0,0];
  const orm=tex.MetallicRoughness?.(u,v)||[255,255,255],base=tex.BaseColor?.(u,v)||[255,255,255];
  const factor=mat?.getBaseColorFactor()||[1,1,1,1];
  if(mat?.getAlphaMode()!=="OPAQUE"&&base[3]*factor[3]<240)return null;
  out.rough=orm[1]/255*(mat?.getRoughnessFactor()??1);
  out.metal=orm[2]/255*(mat?.getMetallicFactor()??1);
  const normal=tex.Normal?.(u,v);
  out.normal=normal;
  if(normal)out.relief=range(Math.hypot(normal[0]-127.5,normal[1]-127.5)*mat.getNormalScale(),0,255);
  out.rgb=axes.map(j=>Math.round(base[j]*Math.pow(factor[j],1/2.2)));
  const emission=tex.Emissive?.(u,v)||[255,255,255];
  out.emission=Math.max(...(mat?.getEmissiveFactor()||[0,0,0]).map((v,j)=>v*emission[j]/255));
  out.texture=!!tex.BaseColor;
  return out;
}

function markProjection(p,raw,baked,offset){
  if(p.mode==="direct")return hit=>hit.texture?hit.uv:null;
  const candidates=(baked.extras.baked_decals||[]).filter(m=>m.part===p.part&&m.name===(p.name||""));
  const anchor=(raw.extras.sculta_decals||[]).find(v=>p.name&&v.name===p.name);
  const origin=anchor?.origin||p.at,n=anchor?.normal||p.normal,v=anchor?.up||p.up,size=anchor?.size||p.size;
  if(!vector(origin)||!vector(n)||!vector(v)||!size?.slice(0,2).every(x=>finite(x)&&x>0))return null;
  const matched=candidates.filter(m=>m.written_texels>0&&vector(m.origin)&&m.origin.every((x,i)=>Math.abs(x+(i===1?offset:0)-origin[i])<.00001));
  if(matched.length!==1)return null;
  const normal=unit(n),up=unit(v.map((x,i)=>x-normal[i]*dot(v,normal)));
  const right=anchor?.right||cross(up,normal);
  if(!vector(right)||!vector(up))return null;
  return (hit,world)=>{
    const vec=delta(world,origin);
    if(!hit.texture||Math.abs(dot(vec,normal))>(size[2]??.03)/2)return null;
    return [.5+dot(vec,right)/size[0],.5-dot(vec,up)/size[1]];
  };
}

function inspect(raw,baked,id,camera,prints,budget,fingerprint){
  const colors=fingerprint?Buffer.alloc(pixels*12):null;
  const finishes=fingerprint?Buffer.alloc(pixels*2):null;
  const a=depth(raw,camera,budget),b=baked?depth(baked,camera,budget):null;
  const {span,c,sign,z}=camera;
  const values=new Array(pixels),rough=[],metal=[],relief=[],emission=[];
  const box=[N,N,0,0];
  let visible=0,count=0;
  const candidates=prints.map(p=>({...p,inks:0,delta:0,tiles:new Set()}));
  for(let i=0;i<pixels;i++){
    if(a.face[i]<0||raw.meshes[a.owner[i]].id!==id)continue;
    visible++;
    const x=i%N,y=Math.floor(i/N);
    const dep=a.d[i]*sign;
    if(b){
      if(b.face[i]<0||Math.abs(a.d[i]-b.d[i])>Math.max(.00001,span*.0002))continue;
      const hit=surface(baked,b,i);
      if(!hit)continue;
      if(colors){
        const k=i*12;
        colors[k]=1;
        colors.set(hit.rgb,k+1);
        if(hit.normal)colors.set(hit.normal.slice(0,3),k+4);
        colors[k+7]=Math.round(hit.relief||0);
        colors.writeUInt16LE(Math.round(hit.metal*65535),k+8);
        colors.writeUInt16LE(Math.round(hit.emission*65535),k+10);
        finishes.writeUInt16LE(Math.round(hit.rough*65535),i*2);
      }
      values[i]=[...hit.rgb,hit.relief||0];rough.push(hit.rough);metal.push(hit.metal);emission.push(hit.emission);
      if(finite(hit.relief))relief.push(hit.relief);
      for(const p of candidates){
        const point=[...c];
        point[z]=dep;
        point[camera.a]+=(x+.5-N/2)*span/N;
        point[camera.b]-=(y+.5-N/2)*span/N;
        const uv=p.project?.(hit,point);
        if(!uv||uv.some(v=>!finite(v)||v<0||v>1))continue;
        const rgba=sample(p.image,...uv);
        if(!rgba||rgba[3]<210)continue;
        p.inks++;p.tiles.add(Math.floor(uv[1]*12)*13+Math.floor(uv[0]*12));
        p.delta+=Math.max(...axes.map(j=>Math.abs(rgba[j]-hit.rgb[j])));
      }
    }else{
      const h=range(Math.round(127+sign*(dep-c[z])*220/span),0,255);
      values[i]=[h,h,h,0];
    }
    count++;
    box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);
    box[2]=Math.max(box[2],x+1);box[3]=Math.max(box[3],y+1);
  }
  const crop=rect=>regionProfile(N,N,rect,(x,y)=>values[N*y+x]);
  const map=crop([0,0,N,N]);
  const material={};
  for(const [name,arr] of Object.entries({rough,metal,relief,emission})){
    if(arr.length){
      arr.sort((x,y)=>x-y);
      material[name]=[.1,.5,.9].map(f=>Number(q(arr,f).toFixed(4)));
    }
  }
  return {camera,visible,count,map,box,crop,material,
    ...(colors?{protectedPixels:hash(colors),roughPixels:hash(finishes)}:{}),
    marks:candidates.map(p=>({id:p.id,pixels:p.inks,tiles:p.tiles.size,delta:p.inks?p.delta/p.inks:null}))};
}

// Measure support separation on overlapping vertical rays, not on whole
// AABBs. This is a rest-pose sample, not swept collision certification.
function contactEvidence(raw,links,budget,missing){
  const out=[];
  for(const link of links){
    const {id,support}=link,upper=raw.parts.get(id);
    if(!upper||(support!=="ground"&&!raw.parts.has(support))){
      missing.push("support receiver · "+id+" / "+support);continue;
    }
    const camera=frame(upper.bounds,planes[5]);
    const low=depth(raw,camera,budget,id);
    const high=support==="ground"?null:depth(raw,{...camera,sign:1},budget,support);
    let total=0,overlap=0,touch=0,min=Infinity;
    for(let i=0;i<pixels;i++){
      if(low.face[i]<0)continue;
      total++;
      if(high&&high.face[i]<0)continue;
      overlap++;
      const gap=(-low.d[i]-(high?high.d[i]:0))*1000;
      min=Math.min(min,gap);
      if(Math.abs(gap)<=.25)touch++;
    }
    if(total<32||!overlap){
      missing.push("contact rays · "+id+" / "+support);continue;
    }
    out.push({...link,samples:total,overlap,touch,gap:min});
  }
  return out;
}

// Six directions are measured independently. A fully occluded part has no
// appearance evidence, even though a GLB may still contain its material.
// Keep original world frames and only probe visible paint on those rays.
export async function inspectModel({rawBytes,finalBytes,bp,prints,recipe={},targets,links,photo,prior,signal,registration,fingerprint=false}){
  const budget={triangles:1600000,texels:68000000,faces:25000000,fragments:130000000};
  const missing=[],parts=[],contacts=[];
  try{
    const raw=await scene(rawBytes,bp,budget,missing);
    const offset=!recipe.preserve_layer_transforms&&recipe.ground_y0!==false?raw.minY:0;
    const baked=finalBytes?await scene(finalBytes,null,budget,missing,offset):null;
    const loaded=new Map();
    for(const p of prints){
      if(!baked||!p.bytes)continue;
      if(!loaded.has(p.source))loaded.set(p.source,await decode(p.bytes,budget));
      p.image=loaded.get(p.source);
      p.project=markProjection(p,raw,baked,offset);
    }
    contacts.push(...contactEvidence(raw,links,budget,missing));
    const rank=id=>prints.some(p=>p.part===id)?2:targets.some(e=>e.id===id)?1:0;
    const order=[...raw.parts].sort(([a],[b])=>rank(b)-rank(a));
    const previous=new Map((prior?.vision?.parts||[]).map(p=>[p.id,p]));
    const represented=new Set();
    for(const [id,group] of order){
      signal?.throwIfAborted();
      const planned=targets.find(e=>e.id===id);
      const subject=planned&&photo?.observe(planned.entity);
      const before=previous.get(id);
      const list=prints.filter(p=>p.part===id);
      const views=[];
      const cameras=before?.cameras?.length===6?before.cameras:planes.map(p=>frame(group.bounds,p));
      for(const [side,camera] of cameras.entries()){
        const v=inspect(raw,baked,id,camera,list,budget,fingerprint);
        if(!v.visible)continue;
        if(baked&&v.visible>=128&&v.count<v.visible*.95)missing.push("baked depth registration · "+id);
        if(v.count<192||v.map?.occupied<12)continue;
        const {box,crop,map,marks,count,material}=v;
        const hit={side,map,marks,count,material,...(fingerprint?{protectedPixels:v.protectedPixels,roughPixels:v.roughPixels}:{})};
        // The source decomposition is front-facing and uncalibrated.
        // Keep its silhouette and local pattern as review evidence only.
        if(side===0&&subject?.main){
          hit.comparison={ref:subject.main,observed:crop(box),marks:subject.marks.map(({id,ref,region})=>({
            id,ref,observed:region?crop(region.map((f,i)=>Math.round(box[i%2]+f*(box[i%2+2]-box[i%2])))):null
          }))};
        }
        views.push(hit);
      }
      if(!views.length)missing.push("visible sample · "+id);
      parts.push({id,geometry:hash(group.hashes.sort().join("")),tris:group.tris,cameras,views});
      represented.add(id);
      // Bound CPU bursts in a long-running local Studio session.
      if(parts.length%4===0)await new Promise(resolve=>setImmediate(resolve));
    }
    for(const p of bp.parts)if(!represented.has(p.id)&&p.detail_level!=="expanded")missing.push("mesh coverage · "+p.id);
  }catch{
    signal?.throwIfAborted();
    missing.push("unsupported or incomplete GLB inspection");
  }finally{
    for(const p of prints){delete p.bytes;delete p.image;delete p.project}
  }
  const sourceProbe=registration?await probeSource({...registration,signal}):null;
  return {parts,contacts,missing:[...new Set(missing)],...(sourceProbe?{sourceProbe}:{})};
}

