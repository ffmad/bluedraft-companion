import test from "node:test";
import assert from "node:assert/strict";
import {Box3,BoxGeometry,Mesh,MeshStandardMaterial,Vector3} from "three";
import {shadowPixels} from "../packages/viewer/creationContact.ts";

const bounds=new Box3(new Vector3(-.5,0,-.5),new Vector3(.5,1,.5));
function sample(x,y,z,size=.20){
  const original=new MeshStandardMaterial();
  const mesh=new Mesh(new BoxGeometry(size,.08,size),original);
  mesh.position.set(x,y+.04,z);
  mesh.updateMatrixWorld();
  return {original,mesh,bounds:new Box3().setFromObject(mesh)};
}
const n=256,at=(px,x,y)=>px[(y*n+x)*4+3];
test("studio floor follows the true feet and keeps a smooth falloff around, never under an unrelated object",()=>{
  const offset=1.54/4;
  const block=sample(offset,0,offset);
  const p=shadowPixels([block],bounds,n);
  assert.ok(at(p,192,64)>125);
  assert.equal(at(p,64,192),0);
  assert.equal(at(p,64,64),0);
  assert.equal(at(p,192,192),0);
  // 0.10 m from center corresponds to ~16.6 texels.
  const edge=[16,18,21,24,27].map(i=>at(p,192+i,64));
  assert.ok(edge[0]>edge[1]&&edge[1]>edge[2]&&edge[2]>edge[3]&&edge[4]>0,JSON.stringify(edge));
  assert.ok(Math.abs(at(p,211,64)-at(p,192,83))<=1);
  const upper=shadowPixels([sample(offset,.28,offset)],bounds,n);
  assert.ok(at(upper,192,64)<at(p,192,64)/5);
  block.original.alphaTest=.5;
  assert.equal(shadowPixels([block],bounds,n),undefined);
});
test("an open arch leaves a real gap under the span and is independent of mesh ordering",()=>{
  const left=sample(-.35,0,0), right=sample(.35,0,0), top=sample(0,.5,0,.89);
  const a=shadowPixels([left,right,top],bounds,n);
  const b=shadowPixels([top,right,left],bounds,n);
  assert.deepEqual(a,b);
  assert.ok(at(a,70,128)>150&&at(a,186,128)>150&&at(a,128,128)<35);
});

import {Scene,PlaneGeometry,MeshBasicMaterial,Matrix4} from "three";
import {movingContact,floorExtent} from "../packages/viewer/creationContact.ts";

test("motion leaves fixed feet grounded and carries one contact per rigid body, releasing the layer when lifted",()=>{
  const scene=new Scene();
  const base=new Mesh(new PlaneGeometry(1,1),new MeshBasicMaterial({opacity:.8}));
  base.scale.setScalar(floorExtent);
  const fixed=sample(-.34,0,-.34),left=sample(.25,0,.1),right=sample(.25,0,.3);
  const cast=movingContact(scene,base,[fixed,left,right],bounds,new Map([[left.mesh,left.mesh],[right.mesh,left.mesh]]));
  assert.equal(scene.children.length,2);
  const [still,moving]=scene.children;
  const move=(delta,mix=1)=>{
    base.material.opacity=.8;
    cast.draw(mix,mesh=>{assert.equal(mesh,left.mesh);return delta.clone().invert()});
  };
  move(new Matrix4().makeTranslation(.3,0,-.1));
  assert.equal(still.material.opacity,.8);
  assert.equal(moving.material.opacity,.8);
  assert.equal(moving.position.x,.3);
  assert.equal(moving.position.z,-.1);
  move(new Matrix4().makeRotationY(.7));
  assert.ok(Math.abs(moving.rotation.y-.7)<1e-6);
  move(new Matrix4().makeTranslation(.1,.22,0));
  assert.equal(moving.visible,false);assert.equal(still.visible,true);
  move(new Matrix4(),0);
  assert.equal(still.visible,false);assert.equal(base.material.opacity,.8);
  let freed=0;
  for(const layer of scene.children)layer.material.map.addEventListener("dispose",()=>freed++);
  cast.dispose();
  assert.equal(freed,2);assert.equal(scene.children.length,0);
});

import {lensDistance} from "../packages/viewer/creationFraming.ts";

test("dolly covers each part's transformed corners, without framing a nonexistent foreground roof",()=>{
  const axis=new Vector3(0,.35,1).normalize();
  const right=new Vector3(1,0,0);
  const up=new Vector3().crossVectors(axis,right);
  const safeX=.9,safeY=.83;
  const required=lensDistance(new Vector3(),axis,right,up,.31,1.6,safeX,safeY);
  const arch=new Box3(new Vector3(-.37,-.5,-.5),new Vector3(.37,.5,-.15));
  const pavement=new Box3(new Vector3(-.43,-.42,-.5),new Vector3(.43,-.36,.5));
  const dolly=Math.max(required(arch),required(pavement));
  assert.ok(dolly<required(arch.clone().union(pavement)));
  for(const part of [arch,pavement]){
    for(const x of [part.min.x,part.max.x])for(const y of [part.min.y,part.max.y])for(const z of [part.min.z,part.max.z]){
      const v=new Vector3(x,y,z);
      const h=(dolly-v.dot(axis))*.31;
      assert.ok(Math.abs(v.dot(right))<=h*1.6*safeX+1e-12);
      assert.ok(Math.abs(v.dot(up))<=h*safeY+1e-12);
    }
  }
});
