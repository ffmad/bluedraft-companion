import {test} from "node:test";
import assert from "node:assert/strict";
import {Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3} from "three";
import {fabricPattern, fabricPose, openFabric, printArea} from "../packages/viewer/creationTextile.ts";

function part(group,finish){
  const mesh=new Mesh(new BoxGeometry(1,1,.1),new MeshStandardMaterial());
  const assembly=new Group();
  assembly.name=group;
  assembly.add(mesh);
  mesh.material.name=finish;
  return {mesh,original:mesh.material,bounds:new Box3().setFromObject(mesh)};
}

test("fabric replay uses the saved components, including multi-primitive straps and zipper teeth",()=>{
  const parts=[part("Body","nylon_cloth"),part("carry","nylon_web"),part("Trim","alloy_teeth"),
    part("trim","rubber_zip"),part("carry","alloy_metal"),part("Trim","textile_piping"),
    part("trim","textile_net"),part("ring","alloy_metal")];
  const plan=fabricPattern(parts);
  assert.deepEqual(plan.pieces.map(p=>p.role),["panel","strap","zip","zip","strap","seam","trim","hardware"]);
  const labels=new Set();
  for(let i=0;i<=100;i++)labels.add(fabricPose(plan,i/100).label);
  assert.deepEqual([...labels],["Cutting the fabric panels","Fitting the trim","Drawing the seams","Attaching the straps",
    "Setting the zipper","Fitting the hardware","Shaping the bag"]);
  const seek=t=>plan.pieces.map(p=>plan.amount(p.role,fabricPose(plan,t).ink));
  const partial=seek(.43);
  assert.ok(partial[1]>0&&partial[1]<1);
  assert.equal(partial[0],1);
  assert.equal(partial[2],0);
  assert.ok(seek(1).every(v=>v===1));
  assert.ok(seek(0).every(v=>v===0));
  assert.deepEqual(seek(.43),partial);
});

test("no zipper or print beat is invented for an unprinted fabric slot, and unrelated subjects stay on their own replay",()=>{
  const panel=part("body","textile_print"),handle=part("carry","textile_web");
  const plan=fabricPattern([panel,handle]);
  assert.equal(plan.amount("print",1),0);
  assert.equal(plan.amount("zip",1),0);
  assert.equal(plan.clayEnd,1);
  assert.equal(fabricPattern([panel]),undefined);
  assert.equal(fabricPattern([part("key","alloy_metal"),part("carry","rubber")]),undefined);
});

test("texture contrast resolves the actual print bounds and ignores low-contrast fabric grain",()=>{
  const n=32,pixels=new Uint8ClampedArray(4*n*n).fill(255);
  for(let i=0;i<n*n;i++)pixels[4*i]-=i%24;
  assert.equal(printArea(pixels,n),undefined);
  for(let y=10;y<22;y++)for(let x=13;x<19;x++)pixels[4*(y*n+x)+1]=10;
  const art=printArea(pixels,n);
  assert.deepEqual([art.left,art.top,art.right,art.bottom],[13/n,10/n,19/n,22/n]);
});

test("opening the pattern preserves the centre and restores geometry even when interrupted",()=>{
  const group=new Group();
  group.position.z=3;group.scale.z=2;
  const center=new Vector3(0,0,5);
  group.updateMatrixWorld(true);
  const initial=group.matrixWorld.clone();
  assert.throws(()=>openFabric(group,center,.15,()=>{
    assert.ok(group.scale.z<.4);
    assert.equal(new Vector3(0,0,1).applyMatrix4(group.matrixWorld).z,5);
    throw new Error("lost frame");
  }),/lost frame/);
  assert.deepEqual(group.matrixWorld,initial);
  openFabric(group,center,1,()=>assert.deepEqual(group.matrixWorld,initial));
});
