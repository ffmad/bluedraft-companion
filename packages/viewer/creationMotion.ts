// Presentation only. Every pose is a pure function of a recorded chapter and fraction.
// No timers, project writes, geometry transforms or edits to GLTF materials.
import * as T from "three";
import { MeshBasicNodeMaterial, LineBasicNodeMaterial, MeshStandardNodeMaterial } from "three/webgpu";
import {
  abs, color, dot, fract, screenCoordinate, materialAO, materialColor, materialEmissive, materialMetalness,
  materialNormal, materialRoughness, mix, normalView, normalize, output,
  positionWorld, smoothstep, texture, uniform, vec3, vec4,
} from "three/tsl";
import { upgradeStandardToNodeMaterial } from "./stageFur.ts";

export const sat=(x:number)=>Math.min(1,Math.max(0,x));
export function ramp(a:number,b:number,t:number){
  const f=sat((t-a)/(b-a));
  return f*f*(3-2*f);
}
const point = new T.Vector3(), other = new T.Vector3();
const UP = new T.Vector3(.074,1,.045).normalize();
const ACROSS = new T.Vector3(1,-.19,.29).normalize();

// Each part occupies an interval of the same travelling section. Expand shallow
// intervals, so a flat tabletop or thin film has time to register on screen.
export function sweep(bounds:T.Box3, world:T.Box3, finish:boolean){
  const direction=finish?ACROSS:UP;
  const axes=direction.clone().set(Math.abs(direction.x),Math.abs(direction.y),Math.abs(direction.z));
  const scale=Math.max(1e-8,world.getSize(point).dot(axes));
  const relative=bounds.getCenter(point).sub(world.getCenter(other)).dot(direction)/scale+.5;
  const extent=Math.max(.000001,bounds.getSize(other).dot(axes)/scale);
  const width=Math.min(1,Math.max(finish?.28:.20,extent));
  const start=Math.max(0,Math.min(1-width,relative-width/2));

  const vector=direction.clone().divideScalar(scale);
  const d=bounds.getCenter(other).dot(direction)/scale;
  // Positive on the exposed side. Aligned, world-space bands stay attached
  // through orbit, perspective changes and a direct jump to a recorded beat.
  const plane=new T.Vector4();
  const end=Math.min(1,start+width);
  return {start,end,plane,move(t:number) {
    // Completed pieces switch back to their real material. Subtracting
    // first can turn an exact endpoint into 0.9999999999999998.
    const p=t>=end?1:t<=start?0:(t-start)/width;
    const k=1/Math.max(.025,extent);
    const v=p*(finish?1.32:1.12)-.06;
    plane.set(-vector.x*k,-vector.y*k,-vector.z*k,
      (d+(v-.5)*Math.max(extent,.025))*k);
    return p;
  }};
}
export type Section = ReturnType<typeof sweep>;

export function creationBrush(){
  // Reuse shader graphs per source material. Only the uniform changes per draw.
  const planes=new WeakMap<T.Object3D,T.Vector4>();
  const always=new T.Vector4(0,0,0,1);
  const control=uniform(new T.Vector4()).onObjectUpdate(({object})=>
    (object&&planes.get(object))||always);
  const d=dot(positionWorld,control.xyz).add(control.w);
  const f=smoothstep(-.008,.008,d);
  const core=smoothstep(.0004,.006,abs(d)).oneMinus();
  const feather=smoothstep(.001,.034,abs(d)).oneMinus().pow(2);
  // Project the nib hatching in paper space. Aligned across seams, its
  // weight follows the true surface normal even on smooth turned forms.
  const weight=dot(normalView,vec3(-.51,.81,.27)).mul(.5).add(.5).clamp(0,1);
  const silhouette=abs(normalView.z).oneMinus().clamp(0,1).pow(3);
  const hatchPhase=screenCoordinate.x.add(screenCoordinate.y.mul(.65)).mul(.127);
  const mark=abs(fract(hatchPhase).sub(.5));
  const ruled=smoothstep(.008,.105,mark).oneMinus().mul(weight.oneMinus());
  const tint=mix(color(0x08214c),color(0x195287),weight);
  const navy=tint.add(vec3(.009,.053,.098).mul(ruled)).add(vec3(.022,.13,.20).mul(silhouette));
  const drafting=new MeshBasicNodeMaterial({side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:2});
  drafting.outputNode=vec4(navy,1);
  const plaster=color(0xeeeae3);
  const lead=vec3(.35,1.36,2.25).mul(core).add(vec3(.04,.38,.65).mul(feather));
  const cloth=new MeshBasicNodeMaterial({side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:2});
  cloth.maskNode=d.greaterThanEqual(0);
  cloth.outputNode=vec4(navy.add(lead),1);
  const stitch=new LineBasicNodeMaterial({color:0xe3f7ff,transparent:true,depthWrite:false});
  stitch.opacityNode=smoothstep(-.016,.016,d).mul(.97);
  // Use a second sweep for the printed face. Keep its exact UV registration
  // and re-use one set of nodes across replay, reverse seeks and pauses.
  const prints=new WeakMap<T.MeshStandardMaterial,ReturnType<typeof printBrush>>();
  function printBrush(src:T.MeshStandardMaterial,base:T.Color){
    const ink=new MeshBasicNodeMaterial({side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:2});
    const sample=texture(src.map!).rgb;
    const diff=sample.sub(vec3(base.r,base.g,base.b));
    const signal=dot(diff,diff).sqrt();
    const coverage=smoothstep(.043,.16,signal).mul(signal.mul(1.5).clamp(.11,1));
    const drawn=mix(navy,vec3(.75,.96,1),coverage);
    ink.outputNode=vec4(mix(navy,drawn,f).add(lead),1);
    const clay=new MeshStandardNodeMaterial({color:0xeeeae3,roughness:.78,side:T.DoubleSide});
    clay.outputNode=vec4(mix(drawn,output.rgb,f).add(lead),output.a);
    const material=upgradeStandardToNodeMaterial(src);
    const apply=uniform(0);
    const stock=color(base.clone().multiply(src.color));
    const back=mix(plaster,stock,apply);
    const front=mix(stock,materialColor.rgb,apply);
    material.colorNode=vec4(mix(back,front,f),1);
    material.roughnessNode=mix(.85,materialRoughness,mix(f,1,apply));
    material.emissiveNode=materialEmissive.add(lead.mul(.45));
    return {ink,clay,material,apply};
  }
  function print(src:T.MeshStandardMaterial,base:T.Color,stamping:boolean){
    let nodes=prints.get(src);
    if(!nodes){nodes=printBrush(src,base);prints.set(src,nodes)}
    nodes.apply.value=stamping?1:0;
    return nodes;
  }
  // The texture's own luminance drives the edge, so it follows grain and
  // printing. It cannot change the appearance of a completed surface.
  const tone=dot(materialColor.rgb,vec3(.2126,.7152,.0722)).clamp(0,1);
  const edge=d.add(tone.sub(.25).mul(.032));
  const finish=smoothstep(-.007,.009,edge);
  // Colour arrives first, then the normal field, then the specular finish.
  const relief=smoothstep(.050,.095,d);
  const reflect=smoothstep(.118,.198,d);
  const gild=abs(edge);
  const glint=vec3(2.16,.99,.22).mul(smoothstep(.0002,.0036,gild).oneMinus())
    .add(vec3(.48,.18,.02).mul(smoothstep(0,.021,gild).oneMinus().pow(2)));
  const ceramic=new MeshStandardNodeMaterial({color:0xeeeae3,roughness:.78,side:T.DoubleSide});
  ceramic.outputNode=vec4(mix(navy,output.rgb,f).add(lead),output.a);
  const addPart=new MeshStandardNodeMaterial({color:0xeeeae3,roughness:.78,side:T.DoubleSide});
  addPart.maskNode=d.greaterThanEqual(0);
  addPart.outputNode=vec4(output.rgb.add(lead),output.a);
  const hatch=new LineBasicNodeMaterial({color:0x126ca7,transparent:true,depthWrite:false});
  hatch.opacityNode=smoothstep(-.016,.02,d).oneMinus().mul(.92);
  const pencil=new T.LineBasicMaterial({color:0x0e7fc7,transparent:true,opacity:.85,depthWrite:false});
  const contour=new LineBasicNodeMaterial({color:0xe3f7ff,transparent:true,depthWrite:false});
  contour.opacityNode=smoothstep(-.012,.015,d).oneMinus().mul(.93);
  const applied=new WeakMap<T.Material,MeshStandardNodeMaterial>();
  function maskedClay(src:T.MeshStandardMaterial,ink:T.Texture){
    let node=applied.get(src);
    if(node)return node;
    node=upgradeStandardToNodeMaterial(src);
    node.outputNode=vec4(mix(texture(ink).rgb,output.rgb,f).add(lead),output.a);
    applied.set(src,node);
    return node;
  }
  function coat(src:T.Material){
    let node=applied.get(src);
    if(node)return node;
    const original=src as T.MeshStandardMaterial;
    if(!original.isMeshStandardMaterial||original.transparent||
       (original as T.MeshPhysicalMaterial).transmission>0)return;
    node=upgradeStandardToNodeMaterial(src);
    if((node as T.Material)===src)return;
    const coverage=original.alphaTest>0&&original.map?texture(original.map).a:1;
    node.colorNode=vec4(mix(plaster,materialColor.rgb,finish),coverage);
    node.roughnessNode=mix(.85,materialRoughness,reflect);
    node.metalnessNode=materialMetalness.mul(reflect);
    node.normalNode=normalize(mix(normalView,materialNormal,relief));
    node.aoNode=mix(1,materialAO,finish);
    node.emissiveNode=materialEmissive.mul(finish).add(glint);
    applied.set(src,node);
    return node;
  }
  return {drafting,cloth,stitch,print,ceramic,maskedClay,addPart,hatch,pencil,contour,coat,set(object:T.Object3D,section:Section){planes.set(object,section.plane)},
    release(m:T.Material){
      applied.get(m)?.dispose();applied.delete(m);
      const src=m as T.MeshStandardMaterial,nodes=prints.get(src);
      if(nodes){nodes.ink.dispose();nodes.clay.dispose();nodes.material.dispose();prints.delete(src)}
    },
    dispose(){cloth.dispose();stitch.dispose();ceramic.dispose();contour.dispose();pencil.dispose();hatch.dispose();addPart.dispose()}
  };
}

// Start with real creases and eye-dependent silhouettes. Chain adjoining
// endpoints, following the straightest remaining continuation at junctions.
// The time cost is proportional to length, independent of tessellation.
export function penPath(input:T.BufferGeometry){
  const index=input.index!, position=input.getAttribute("position");
  const count=Math.min(index.count,input.drawRange.count);
  const v=new T.Vector3(),u=new T.Vector3(),n=new T.Vector3();
  const lanes=new Map<number,number[]>();
  const link=(k:number,e:number)=>{
    let a=lanes.get(k);
    if(!a){a=[];lanes.set(k,a)}
    a.push(e);
  };
  const pairs=Math.floor(count/2);
  const weights=new Float32Array(pairs);
  const order=[];
  for(let i=0;i<pairs;i++){
    const a=index.getX(2*i),b=index.getX(2*i+1);
    weights[i]=u.fromBufferAttribute(position,a).distanceTo(v.fromBufferAttribute(position,b));
    if(weights[i]<1e-10)continue;
    order.push(i);link(a,i);link(b,i)
  }
  order.sort((a,b)=>weights[b]-weights[a]);
  const used=new Uint8Array(pairs), seq:number[]=[], stops:number[]=[];
  let length=0;
  for(const seed of order) {
    if(used[seed])continue;
    let e=seed,x=index.getX(2*seed);
    while(e>=0){
      used[e]=1;
      const y=index.getX(e*2)===x?index.getX(2*e+1):index.getX(2*e);
      seq.push(x,y);length+=weights[e];stops.push(length);
      v.fromBufferAttribute(position,y);
      u.fromBufferAttribute(position,x).sub(v).normalize();
      let score=2;e=-1;
      for(const next of lanes.get(y)!)if(!used[next]){
        const dest=index.getX(2*next)===y?index.getX(2*next+1):index.getX(2*next);
        const cost=n.fromBufferAttribute(position,dest).sub(v).normalize().dot(u);
        if(cost<score){score=cost;e=next}
      }
      x=y;
    }
  }
  const geometry=new T.BufferGeometry();
  const points=new T.BufferAttribute(new Float32Array(seq.length*3),3).setUsage(T.DynamicDrawUsage);
  geometry.setAttribute("position",points);
  for(let j=0;j<seq.length;j++){u.fromBufferAttribute(position,seq[j]);points.setXYZ(j,u.x,u.y,u.z)}
  geometry.boundingSphere=input.boundingSphere?.clone()||null;
  let last=-1;
  function write(t:number){
    if(last>=0){u.fromBufferAttribute(position,seq[2*last+1]);points.setXYZ(2*last+1,u.x,u.y,u.z)}
    const s=sat(t)*length;
    let a=0,b=stops.length;
    while(a<b){const m=(a+b)>>>1;if(stops[m]<=s)a=m+1;else b=m}
    last=a===stops.length?-1:a;
    if(last>=0){
      const prev=stops[a-1]||0;
      v.fromBufferAttribute(position,seq[2*a]).lerp(u.fromBufferAttribute(position,seq[2*a+1]),(s-prev)/(stops[a]-prev));
      points.setXYZ(2*a+1,v.x,v.y,v.z);
    }
    points.needsUpdate=true;
    geometry.setDrawRange(0,Math.min(seq.length,2*a+2));
    return last>=0?v:undefined;
  }
  return {geometry,write,length}
}
