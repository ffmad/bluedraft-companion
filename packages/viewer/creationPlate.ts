import {Box3, Matrix3, Vector3, type Mesh, type Camera, type LineSegments} from "three";

type Part={mesh:Mesh; bounds:Box3; mask?:unknown; lines?:LineSegments};
type Ring={points:Vector3[]; length:number; left:number};
type Layer={part:Part; kind:"body"|"edge"|"art"|"fitting"; rings:Ring[];
  axis:Vector3; order:number; rise:number; start:number; end:number; perimeter:number; solid:boolean};

// Find the boundary of each front-facing patch, independent of normals,
// bevels, UV splits and triangulation. Interior edges cancel in pairs.
// Keep the original XYZ positions so the ink travels with the actual face.
function frontLoops({mesh}:Part,span:number){
  const {index,attributes:{position}}=mesh.geometry;
  const verts:Vector3[]=[], ids:number[]=[], weld=new Map<string,number>();
  const q=1e6/span;
  for(let i=0;i<position.count;i++){
    const p=new Vector3().fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
    const key=Math.round(p.x*q)+","+Math.round(p.y*q)+","+Math.round(p.z*q);
    let id=weld.get(key);
    if(id===undefined){id=verts.length;verts.push(p);weld.set(key,id)}
    ids.push(id);
  }
  const n=verts.length,edges=new Set<number>();
  function edge(a:number,b:number){
    if(a!==b&&!edges.delete(b*n+a))edges.add(a*n+b);
  }
  const id=(i:number)=>ids[index?index.getX(i):i];
  const sign=Math.sign(mesh.matrixWorld.determinant());
  for(let i=0;i+2<(index?.count??position.count);i+=3){
    const a=id(i),b=id(i+1),c=id(i+2),p=verts[a],s=verts[b],r=verts[c];
    if(sign*((s.x-p.x)*(r.y-p.y)-(s.y-p.y)*(r.x-p.x))<=span*span*1e-13)continue;
    edge(a,b);edge(b,c);edge(c,a);
  }
  const next=new Map<number,number[]>();
  for(const e of edges){
    const i=Math.floor(e/n);
    if(!next.has(i))next.set(i,[]);
    next.get(i)!.push(e%n);
  }
  const rings:Ring[]=[];
  for(const start of next.keys()){
    while(next.get(start)?.length){
      let i=start,length=0,left=Infinity,area=0;
      const points=[verts[start]];
      do{
        const j=next.get(i)?.pop();
        if(j===undefined)return [];
        const p=verts[i],r=verts[j];
        left=Math.min(left,p.x);
        area+=(p.x-verts[start].x)*(r.y-verts[start].y)-(p.y-verts[start].y)*(r.x-verts[start].x);
        length+=Math.hypot(r.x-p.x,r.y-p.y);
        points.push(r);
        i=j;
      }while(i!==start);
      if(length>span*.006 && Math.abs(area)>span*span*1e-6)rings.push({points,length,left});
    }
  }
  return rings.sort((a,b)=>a.left-b.left);
}

// A relief print is a broad, thin plate with distinct, shallower faces
// on its front. Other objects keep the general assembly drawing.
export function plateDrawing(parts:Part[],box:Box3){
  if(parts.length<3||parts.length>40||box.isEmpty())return;
  const size=box.getSize(new Vector3()),span=Math.max(size.x,size.y);
  if(span<1e-6||size.z>span*.52||Math.min(size.x,size.y)<span*.35)return;
  const area=({bounds:b}:Part)=>(b.max.x-b.min.x)*(b.max.y-b.min.y);
  const body=parts.reduce((a,b)=>area(a)>=area(b)?a:b);
  const depth=({bounds:b}:Part)=>b.max.z-b.min.z;
  if(area(body)<size.x*size.y*.56||depth(body)>span*.23||depth(body)<span*.001)return;
  const front=body.bounds.max.z;
  let budget=180000;
  const layers:Layer[]=[];
  for(const part of parts){
    const {mesh,bounds}=part,geo=mesh.geometry;
    if(part.mask||!mesh.parent||!mesh.matrixAutoUpdate||mesh.children.length||"isSkinnedMesh" in mesh||
      "isInstancedMesh" in mesh||mesh.morphTargetInfluences?.length||!geo.attributes.position||
      Math.abs(mesh.parent.matrixWorld.determinant())<1e-18)return;
    budget-=geo.attributes.position.count+(geo.index?.count??0);
    if(budget<0)return;
    const printed=depth(part)<depth(body)*.35 && bounds.max.z>=front-span*.006 &&
      bounds.min.z<=front+span*.025 && area(part)<=area(body)*.78;
    const kind=part===body?"body":depth(part)>span*.22?"fitting":printed?"art":"edge";
    const axis=new Vector3(0,0,1).applyMatrix3(new Matrix3().setFromMatrix4(mesh.parent.matrixWorld).invert());
    layers.push({part,kind,axis,rings:[],order:0,rise:0,start:0,end:0,perimeter:0,solid:false});
  }
  if(layers.filter(l=>l.kind==="art").length<2)return;
  for(const layer of layers)layer.rings=frontLoops(layer.part,span);
  if(layers.some(l=>!l.rings.length && (l.kind==="body" || l.kind==="art")) ||
      !layers.some(l=>l.kind==="art"&&l.rings.length>=2))return;
  const art=layers.filter(l=>l.kind==="art").sort((a,b)=>
    b.part.bounds.max.y-a.part.bounds.max.y || a.part.bounds.min.x-b.part.bounds.min.x);
  for(const layer of layers){
    layer.perimeter=layer.rings.reduce((sum,path)=>sum+path.length,0);
    switch(layer.kind){
      case "body":layer.end=.185;break;
      case "edge":layer.start=.117;layer.end=.254;break;
      case "fitting":layer.start=.515;layer.end=.62;break;
      case "art":{
        const i=art.indexOf(layer);
        layer.order=(i+1)/art.length;
        layer.start=.199+.36*i/art.length;
        layer.end=layer.start+.36/art.length;
        layer.rise=span*(.045+.115*layer.order);
        layer.solid=layer.rings.length>=3&&layer.part.bounds.getSize(new Vector3()).y<span*.36;
        break;
      }
    }
  }
  // Order the nib by start time and draw the relief above the plate.
  layers.sort((a,b)=>a.start-b.start);
  return {layers};
}

type Plate=NonNullable<ReturnType<typeof plateDrawing>>;
const ease=(a:number,b:number,x:number)=>{
  const f=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return f*f*(3-2*f);
};

// The elevation, camera and pen share the replay clock, including seeks.
// Each lifted print separates by a few millimetres and seats in print order.
export function platePose(t:number){
  const turn=ease(.52,.975,t);
  return {
    turn, tilt:ease(.79,.99,t), exposure:ease(.51,.69,t), ink:1-ease(.74,.975,t),
    close:ease(.08,.34,t)*(1-ease(.48,.81,t)),
    label:t<.2?"Tracing the cut line":t<.56?"Drawing the artwork":t<.78?"Lifting the layers":"Setting the relief"
  };
}

function height(layer:Layer,t:number){
  return layer.rise*ease(.494,.714,t)*(1-ease(.70+layer.order*.095,.876+layer.order*.10,t));
}

// Offset the mesh and its independent edge pass together. Never write the
// offsets into source buffers or leave a displaced object for picking, export,
// another beat or an interrupted render.
export function renderPlate(plate:Plate,t:number,render:()=>void){
  const reset:(()=>void)[]=[];
  try{
    for(const layer of plate.layers){
      const dz=height(layer,t);
      if(!dz)continue;
      const {mesh,lines}=layer.part;
      const pos=mesh.position.clone(),matrix=lines?.matrix.clone();
      reset.push(()=>{
        mesh.position.copy(pos);mesh.updateMatrixWorld(true);
        if(matrix&&lines){lines.matrix.copy(matrix);lines.matrixWorldNeedsUpdate=true}
      });
      mesh.position.addScaledVector(layer.axis,dz);
      mesh.updateMatrixWorld(true);
      if(lines?.parent){
        lines.matrix.copy(lines.parent.matrixWorld).invert().multiply(mesh.matrixWorld);
        lines.matrixWorldNeedsUpdate=true;
      }
    }
    render();
  }finally{for(const undo of reset)undo()}
}

// Trace world-space loops by travelled length. A second, even-odd pass
// washes the closed face, leaving counters and drill holes clear.
export function drawPlate(ctx:CanvasRenderingContext2D,plate:Plate,t:number,
    camera:Camera,w:number,h:number){
  const opacity=platePose(t).ink;
  if(!opacity)return;
  const p=new Vector3();
  const project=(point:Vector3,dz:number)=>{
    p.copy(point);p.z+=dz;p.project(camera);
    return [(1+p.x)*w/2,(1-p.y)*h/2] as const;
  };
  let pen:Vector3|undefined;
  ctx.save();
  ctx.lineJoin="round";ctx.lineCap="round";
  for(const layer of plate.layers){
    const {rings,kind,start,end}=layer;
    const travel=Math.max(0,Math.min(1,(t-start)/(end-start)));
    const dz=height(layer,t);
    const art=kind==="art",body=kind==="body";
    const fade=opacity*(art?1:body?.9:kind==="edge"?.58:.8);
    // Register the cut line from frame zero. Then let the pen overtake
    // the construction line instead of opening on an empty sheet.
    if(body&&travel<1){
      ctx.save();
      ctx.setLineDash([4,4]);ctx.lineWidth=1.2;ctx.strokeStyle="#9ce8ffaa";
      ctx.beginPath();
      for(const {points} of rings){
        ctx.moveTo(...project(points[0],0));
        for(const q of points)ctx.lineTo(...project(q,0));
      }
      ctx.stroke();ctx.restore();
      if(!travel)pen=rings[0].points[0];
    }
    // Short registration lines from the actual relief back to its seat.
    if(art&&dz>0){
      ctx.save();ctx.shadowBlur=0;ctx.lineWidth=.9;ctx.setLineDash([3,3]);
      ctx.globalAlpha=fade*.64;ctx.strokeStyle="#7de6ff";
      ctx.beginPath();
      for(const r of [rings[0],rings[rings.length-1]]){
        const q=r.points[0];
        ctx.moveTo(...project(q,0));ctx.lineTo(...project(q,dz));
      }
      ctx.stroke();ctx.restore();
    }
    const face=new Path2D(),stroke=new Path2D();
    // A counter remains open while the nib moves from a letter's
    // perimeter to its inside edge. Clip to all loops of the print.
    const aperture=art && travel>0 && travel<1 ? new Path2D() : undefined;
    if(aperture)for(const {points} of rings){
      aperture.moveTo(...project(points[0],dz));
      for(const q of points)aperture.lineTo(...project(q,dz));
      aperture.closePath();
    }
    let remaining=travel*layer.perimeter;
    for(const {points,length} of rings){
      const complete=remaining>=length-1e-9;
      const head=points[0];
      const traced=remaining>1e-10;
      const [x,y]=project(head,dz);
      if(traced)stroke.moveTo(x,y);
      if(complete)face.moveTo(x,y);
      if(!traced)break;
      let distance=remaining;
      for(let i=1;i<points.length;i++){
        const q=points[i],prev=points[i-1];
        if(!complete){
          const d=Math.hypot(q.x-prev.x,q.y-prev.y);
          if(distance<d){
            pen=prev.clone().lerp(q,distance/d);pen.z+=dz;
            stroke.lineTo(...project(pen,0));break;
          }
          distance-=d;
        }
        const [u,v]=project(q,dz);
        stroke.lineTo(u,v);
        if(complete)face.lineTo(u,v);
      }
      if(complete)face.closePath();
      remaining-=length;
    }
    ctx.globalAlpha=fade;
    ctx.fillStyle=art?(layer.solid?"#b6f5ffb8":"#5edbff48"):body?"#0e5e9744":"#599fd423";
    if(aperture){ctx.save();ctx.clip(aperture,"evenodd")}
    ctx.fill(face,"evenodd");
    if(aperture)ctx.restore();
    ctx.lineWidth=art?1.35:body?1.8:1;
    ctx.strokeStyle=art||body?"#efffff":"#88dfff";
    ctx.shadowColor=art?"#66e8ff":"#29ccff";
    ctx.shadowBlur=travel<1?7:2;
    ctx.stroke(stroke);
  }
  ctx.restore();
  return pen;
}
