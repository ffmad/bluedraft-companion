import { BufferGeometry, BufferAttribute, Vector3 } from "three";

// Edge creases alone miss turned surfaces. Weld UV seams geometrically,
// then select front/back transitions from the actual eye in object space.
export function contours(g:BufferGeometry){
  const pos=g.getAttribute("position"),index=g.index;
  const ids=new Map<string,number>(),canonical=new Uint32Array(pos.count);
  const pt=new Vector3();
  for(let i=0;i<pos.count;i++){
    pt.fromBufferAttribute(pos,i);
    const key=pt.x+","+pt.y+","+pt.z;
    if(!ids.has(key)) ids.set(key,i);
    canonical[i]=ids.get(key)!;
  }
  const n=pos.count, count=Math.floor((index?.count??n)/3);
  const edges=new Map<number,number>();
  const normals=new Float32Array(count*4);
  const a=new Vector3(),b=new Vector3(),c=new Vector3();
  const shared:number[]=[],fixed:number[]=[];
  function edge(x:number,y:number,f:number){
    if(x===y)return;
    const key=Math.min(x,y)*n+Math.max(x,y);
    const neighbor=edges.get(key);
    if(neighbor==null){edges.set(key,f);return}
    edges.delete(key);
    const j=neighbor*4,i=f*4;
    if(normals[i]*normals[j]+normals[i+1]*normals[j+1]+normals[i+2]*normals[j+2]<.87)fixed.push(x,y);
    else shared.push(x,y,neighbor,f);
  }
  const vertex=(i:number)=>canonical[index?index.getX(i):i];
  for(let f=0;f<count;f++){
    const x=vertex(f*3),y=vertex(f*3+1),z=vertex(f*3+2);
    a.fromBufferAttribute(pos,x);b.fromBufferAttribute(pos,y).sub(a);c.fromBufferAttribute(pos,z).sub(a);
    b.cross(c).normalize();
    normals.set([b.x,b.y,b.z,b.dot(a)],f*4);
    edge(x,y,f);edge(y,z,f);edge(z,x,f);
  }
  for(const key of edges.keys())fixed.push(Math.floor(key/n),key%n);
  const indices=new Uint32Array(fixed.length+shared.length/2);
  indices.set(fixed);
  const faces=new Uint8Array(count);
  const geometry=new BufferGeometry();
  geometry.setAttribute("position",pos);
  const arr=new BufferAttribute(indices,1);
  geometry.setIndex(arr);
  const prev=new Vector3(Infinity,Infinity,Infinity);
  return {geometry,update(eye:Vector3){
    if(eye.equals(prev))return;
    prev.copy(eye);
    for(let f=0;f<count;f++){
      const i=f*4;
      faces[f]=+(normals[i]*eye.x+normals[i+1]*eye.y+normals[i+2]*eye.z>normals[i+3]);
    }
    let used=fixed.length;
    for(let i=0;i<shared.length;i+=4)if(faces[shared[i+2]]!==faces[shared[i+3]]){
      indices[used++]=shared[i];indices[used++]=shared[i+1];
    }
    arr.needsUpdate=true;
    geometry.setDrawRange(0,used);
  }};
}
