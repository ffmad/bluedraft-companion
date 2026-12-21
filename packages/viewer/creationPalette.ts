import {
  Color,
  Vector2,
  SRGBColorSpace,
  MeshStandardMaterial,
  Texture,
  type BufferAttribute,
  type InterleavedBufferAttribute,
  type Material,
  type Mesh,
  type MeshPhysicalMaterial,
} from "three";

export interface FinishGroup {
  // These are sampled colour groups, not a count of materials. A single
  // baked atlas often contains every finish in a project.
  hex:string; name:string; count:number; start:number; end:number;
}
export interface TexelSample {
  color:Color;
  alpha?:number;
  green?:number;
}
type Part = {name:string;size:number;mesh:Mesh;original:Material|Material[]};
type ReadResult = Color | TexelSample | undefined;
type Read = (uv:Vector2)=>ReadResult;
type MapReader=(map:Texture)=>Read|undefined;
type Attr = BufferAttribute | InterleavedBufferAttribute;

const MAX_PARTS = 360;
const MAX_TEXTURE_CACHE = 16;
const MAX_READBACK_DIM = 1024;
const MAX_TRIANGLE_SAMPLES = 168;
const BLEND_OPAQUE_ALPHA = 0.85;
const MIN_MATERIAL_OPACITY = 0.5;
const BARYCENTRIC_PROBES:readonly [number,number,number][] = [
  [1/3, 1/3, 1/3],
  [0.7, 0.15, 0.15],
  [0.15, 0.7, 0.15],
  [0.15, 0.15, 0.7],
  [0.45, 0.45, 0.1],
  [0.45, 0.1, 0.45],
  [0.1, 0.45, 0.45],
];

function pixels(map:Texture): Read|undefined{
  if(!map?.isTexture)return;
  const image=map.image as (ImageBitmap & {data?:Uint8Array|Uint8ClampedArray})|undefined;
  if(!image?.width||!image.height)return;
  let w:number,h:number,values:Uint8Array|Uint8ClampedArray;
  if(image.data && (image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray) &&
     image.data.length >= image.width * image.height * 4){
    // Support DataTexture/raw RGBA buffers directly without requiring a 2D canvas.
    w=image.width;h=image.height;values=image.data;
  } else {
    if(typeof document==="undefined")return;
    const size=Math.min(1,MAX_READBACK_DIM/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");
    w=canvas.width=Math.max(1,Math.round(size*image.width));
    h=canvas.height=Math.max(1,Math.round(size*image.height));
    const context=canvas.getContext("2d",{willReadFrequently:true});
    if(!context)return;
    context.drawImage(image,0,0,w,h);
    values=context.getImageData(0,0,w,h).data;
    canvas.width=canvas.height=1;
  }
  const colorSpace=map.colorSpace;
  return uv=>{
    const x=Math.floor(Math.min(w-1,Math.max(0,uv.x*w)));
    const y=Math.floor(Math.min(h-1,Math.max(0,uv.y*h)));
    const i=(y*w+x)*4;
    const alpha=values[i+3]/255;
    const green=values[i+1]/255;
    const color=new Color().setRGB(values[i]/255,green,values[i+2]/255,colorSpace);
    return {color,alpha,green};
  };
}

function makeUvTransform(map:Texture){
  // Work on a private UV transform. Never mutate a source texture to measure it.
  const transform=new Texture();
  transform.wrapS=map.wrapS;
  transform.wrapT=map.wrapT;
  transform.flipY=map.flipY;
  if(map.matrixAutoUpdate){
    transform.matrix.setUvTransform(
      map.offset.x,map.offset.y,map.repeat.x,map.repeat.y,
      map.rotation,map.center.x,map.center.y,
    );
  } else {
    transform.matrix.copy(map.matrix);
  }
  return transform;
}

function normalizeSample(res:ReadResult):{color:Color;alpha?:number;green?:number}|undefined{
  if(!res)return;
  if(res instanceof Color)return {color:res};
  if(res.color instanceof Color)return res;
}

function isEligibleMaterial(mat:Material|undefined): mat is MeshStandardMaterial{
  if(!(mat instanceof MeshStandardMaterial))return false;
  // Exclude optical/transmissive glass and low-opacity translucent shells.
  if("transmission" in mat && (mat as MeshPhysicalMaterial).transmission > 0)return false;
  if((mat.transparent || mat.alphaTest > 0) && (!Number.isFinite(mat.opacity) || mat.opacity < MIN_MATERIAL_OPACITY))return false;
  // An untextured transparent material without alphaTest or alphaMap is clear/translucent.
  if(mat.transparent && mat.alphaTest <= 0 && !mat.map && !mat.alphaMap)return false;
  return true;
}

function selectMaterialSlice(part:Part):{mat:MeshStandardMaterial;triStart:number;triCount:number}|undefined{
  const geo=part.mesh.geometry;
  const index=geo.index;
  const pos=geo.getAttribute("position");
  const totalVerts=index?.count??pos?.count??0;
  const totalTris=Math.floor(totalVerts/3);
  if(!Array.isArray(part.original)){
    return isEligibleMaterial(part.original)?{mat:part.original,triStart:0,triCount:totalTris}:undefined;
  }
  if(!part.original.length)return;
  if(geo.groups?.length){
    let best:{mat:MeshStandardMaterial;triStart:number;triCount:number}|undefined;
    for(const g of geo.groups){
      const m=part.original[g.materialIndex??0];
      if(!isEligibleMaterial(m))continue;
      const startVert=Math.max(0,g.start);
      const endVert=Math.min(totalVerts,g.start+(Number.isFinite(g.count)?g.count:totalVerts));
      const triStart=Math.floor(startVert/3);
      const triCount=Math.floor((endVert-triStart*3)/3);
      if(triCount>0 && (!best || triCount>best.triCount))best={mat:m,triStart,triCount};
    }
    return best;
  }
  const first=part.original.find(isEligibleMaterial);
  return first?{mat:first,triStart:0,triCount:totalTris}:undefined;
}

function uvAttrFor(geo:Mesh["geometry"],tex:Texture):Attr|undefined{
  return geo.getAttribute(tex.channel?"uv"+tex.channel:"uv") as Attr|undefined;
}

function hasNonZeroUvArea(attr:Attr,a:number,b:number,c:number):boolean{
  const ux=attr.getX(a),uy=attr.getY(a);
  const px=attr.getX(b),py=attr.getY(b);
  const qx=attr.getX(c),qy=attr.getY(c);
  return Math.abs((px-ux)*(qy-uy)-(qx-ux)*(py-uy))>=1e-13;
}

function evalUv(attr:Attr,a:number,b:number,c:number,w0:number,w1:number,w2:number,transform:Texture,out:Vector2):boolean{
  out.set(
    attr.getX(a)*w0+attr.getX(b)*w1+attr.getX(c)*w2,
    attr.getY(a)*w0+attr.getY(b)*w1+attr.getY(c)*w2,
  );
  transform.transformUv(out);
  return Number.isFinite(out.x+out.y);
}

function representative(part:Part,reader:MapReader){
  const slice=selectMaterialSlice(part);
  if(!slice)return;
  const {mat,triStart,triCount}=slice;
  const geo=part.mesh.geometry;
  const map=mat.map;
  const alphaMap=mat.alphaMap;
  const colorAttr=mat.vertexColors?(geo.getAttribute("color") as Attr|undefined):undefined;
  const hasVertRgb=!!colorAttr && colorAttr.itemSize>=3;
  const hasVertAlpha=!!colorAttr && colorAttr.itemSize>=4;

  // Constant opaque colour with no maps or vertex colours: O(1) fast path.
  if(!map && !alphaMap && !hasVertRgb && !hasVertAlpha){
    return mat.color.clone();
  }
  if(triCount<=0)return;

  const mapAttr=map?uvAttrFor(geo,map):undefined;
  if(map && !mapAttr)return;
  const alphaAttr=alphaMap?uvAttrFor(geo,alphaMap):undefined;
  if(alphaMap && !alphaAttr)return;

  const mapSample=map?reader(map):undefined;
  if(map && !mapSample)return;
  const alphaSample=alphaMap?reader(alphaMap):undefined;
  if(alphaMap && !alphaSample)return;

  const mapTransform=map?makeUvTransform(map):undefined;
  const alphaTransform=alphaMap?makeUvTransform(alphaMap):undefined;

  const index=geo.index;
  const samples=Math.min(triCount,MAX_TRIANGLE_SAMPLES);
  const useAlphaSemantics=mat.alphaTest>0 || mat.transparent || !!alphaMap;
  const useVertAlpha=hasVertAlpha && useAlphaSemantics;
  const probeCount=useAlphaSemantics?BARYCENTRIC_PROBES.length:1;
  const uv=new Vector2();
  const vA=new Color(),vB=new Color(),vC=new Color(),vCol=new Color();
  const hits:Color[]=[];

  try{
    for(let i=0;i<samples;i++){
      const tri=triStart+Math.floor((i+.5)*triCount/samples);
      const j=tri*3;
      const a=index?index.getX(j):j;
      const b=index?index.getX(j+1):j+1;
      const c=index?index.getX(j+2):j+2;
      if(mapAttr && !hasNonZeroUvArea(mapAttr,a,b,c))continue;
      if(alphaAttr && alphaAttr!==mapAttr && !hasNonZeroUvArea(alphaAttr,a,b,c))continue;

      if(hasVertRgb){
        vA.fromBufferAttribute(colorAttr!,a);
        vB.fromBufferAttribute(colorAttr!,b);
        vC.fromBufferAttribute(colorAttr!,c);
      }

      for(let p=0;p<probeCount;p++){
        const [w0,w1,w2]=BARYCENTRIC_PROBES[p];
        let effAlpha=useAlphaSemantics?mat.opacity:1;
        let sawExplicitAlpha=!!alphaMap || useVertAlpha;

        if(useVertAlpha){
          const va=colorAttr!.getW(a)*w0+colorAttr!.getW(b)*w1+colorAttr!.getW(c)*w2;
          if(!Number.isFinite(va))continue;
          effAlpha*=va;
        }

        let texColor:Color|undefined;
        if(map && mapAttr && mapTransform && mapSample){
          if(!evalUv(mapAttr,a,b,c,w0,w1,w2,mapTransform,uv))continue;
          const sampled=normalizeSample(mapSample(uv));
          if(!sampled)continue;
          texColor=sampled.color;
          if(sampled.alpha!==undefined){
            sawExplicitAlpha=true;
            effAlpha*=sampled.alpha;
          }
        }

        if(alphaMap && alphaAttr && alphaTransform && alphaSample){
          if(!evalUv(alphaAttr,a,b,c,w0,w1,w2,alphaTransform,uv))continue;
          const sampled=normalizeSample(alphaSample(uv));
          if(!sampled)continue;
          const g=sampled.green ?? sampled.color.g;
          if(!Number.isFinite(g))continue;
          effAlpha*=g;
        }

        // Alpha semantics:
        // 1. alphaTest > 0 (glTF MASK or Three.js cutout): honour exact alphaTest cutoff.
        // 2. transparent without alphaTest (glTF BLEND): require proven opaque interior
        //    alpha >= 0.85 so translucent films/glass are excluded while soft-edge leaf
        //    or decal cards sample their solid interior.
        // 3. opaque: skip alpha==0 atlas gutter padding and cut-out alphaMap pixels.
        if(mat.alphaTest>0){
          if(effAlpha<mat.alphaTest)continue;
        } else if(mat.transparent){
          if(!sawExplicitAlpha || effAlpha<BLEND_OPAQUE_ALPHA)continue;
        } else {
          if(effAlpha<=0 || (alphaMap && effAlpha<MIN_MATERIAL_OPACITY))continue;
        }

        const rgb=texColor?texColor.clone().multiply(mat.color):mat.color.clone();
        if(hasVertRgb){
          vCol.setRGB(
            vA.r*w0+vB.r*w1+vC.r*w2,
            vA.g*w0+vB.g*w1+vC.g*w2,
            vA.b*w0+vB.b*w1+vC.b*w2,
          );
          rgb.multiply(vCol);
        }
        hits.push(rgb);
        break;
      }
    }
  } finally {
    mapTransform?.dispose();
    alphaTransform?.dispose();
  }

  if(!hits.length)return;
  // Return an actual sampled colour, not the mean of ink and its substrate.
  const lum=(c:Color)=>c.r*.2126+c.g*.7152+c.b*.0722;
  return hits.sort((a,b)=>lum(a)-lum(b))[Math.floor(hits.length/2)];
}

type Lab = readonly [number,number,number];
const CHROMA_WEIGHT = 2.5;
const SELECT_MIN_DIST = 0.145;
const ASSIGN_MAX_DIST = 0.19;

// Björn Ottosson OKLab directly from Three.js linear-sRGB Color so perceptual
// chroma separates dark hues (e.g. deep botanical green) from dark neutrals.
function linearToOklab(c:Color):Lab{
  const l=Math.cbrt(0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b);
  const m=Math.cbrt(0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b);
  const s=Math.cbrt(0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b);
  return [
    0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
    1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
    0.0259040371*l + 0.7827717662*m - 0.8086757660*s,
  ];
}

function labDistance(a:Lab,b:Lab){
  return Math.hypot(a[0]-b[0], (a[1]-b[1])*CHROMA_WEIGHT, (a[2]-b[2])*CHROMA_WEIGHT);
}

export function studyFinishes(parts:Part[],reader:MapReader=pixels){
  const groups:FinishGroup[]=[],assignment=parts.map(()=>-1);
  if(!parts.length||parts.length>MAX_PARTS)return {groups,assignment};
  const cache=new Map<Texture,Read|undefined>();
  function read(map:Texture){
    if(!cache.has(map)){
      if(cache.size>=MAX_TEXTURE_CACHE)return;
      try{cache.set(map,reader(map))}catch{cache.set(map,undefined)}
    }
    return cache.get(map);
  }
  const linear=parts.map(p=>representative(p,read));
  const labs=linear.map(c=>c?linearToOklab(c):undefined);
  const selected:Lab[]=[];
  const span=Math.max(1e-8,...parts.map(p=>p.size));
  while(groups.length<5){
    let score=-1,index=-1;
    for(let i=0;i<parts.length;i++){
      const lab=labs[i];if(!lab)continue;
      const d=Math.min(2,...selected.map(c=>labDistance(lab,c)));
      if(d<SELECT_MIN_DIST)continue;
      const weight=d*Math.pow(parts[i].size/span,.43);
      if(weight>score){score=weight;index=i}
    }
    if(index<0)break;
    selected.push(labs[index]!);
    groups.push({hex:"#"+linear[index]!.getHexString(SRGBColorSpace),
      name:parts[index].name,count:0,start:0,end:1});
  }
  for(let i=0;i<parts.length;i++){
    const lab=labs[i];if(!lab)continue;
    const d=selected.map(s=>labDistance(lab,s)),gap=Math.min(...d);
    if(gap>ASSIGN_MAX_DIST)continue;
    const id=assignment[i]=d.indexOf(gap);
    groups[id].count++;
  }
  // Give nearby layers overlapping intervals so even a single uniform
  // finish occupies its own pass. Unsampled parts retain the global stroke.
  const spanT=1/(1+.465*Math.max(0,groups.length-1));
  groups.forEach((g,i)=>{g.start=i*.465*spanT;g.end=Math.min(1,g.start+spanT)});
  return {groups,assignment};
}
export const localTime=(group:FinishGroup,t:number)=>t>=group.end?1:t<=group.start?0:(t-group.start)/(group.end-group.start);
