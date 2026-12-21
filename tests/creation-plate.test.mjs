import {test} from "node:test";
import assert from "node:assert/strict";
import {Box3, BoxGeometry, ExtrudeGeometry, Group, LineSegments, Mesh, Path, Shape, Vector3} from "three";
import {plateDrawing, platePose, renderPlate} from "../packages/viewer/creationPlate.ts";

function badge(){
  const root=new Group(),carrier=new Group();
  carrier.position.set(1,4,2);
  carrier.scale.set(1.2,.92,1.5);
  root.add(carrier);
  const parts=[];
  const add=(geo,y,z)=>{
    const mesh=new Mesh(geo);
    mesh.position.set(0,y,z);
    carrier.add(mesh);
    root.updateMatrixWorld(true);
    const bounds=new Box3().setFromObject(mesh,true);
    const lines=new LineSegments();
    lines.matrixAutoUpdate=false;
    lines.matrix.copy(mesh.matrixWorld);
    root.add(lines);
    parts.push({mesh,bounds,lines});
  };
  add(new BoxGeometry(4,5,.4),0,0);
  // A stroke with a counter, and a separate stroke. Neither uses a font
  // or a material name. Non-indexed triangles duplicate their vertices.
  const outer=new Shape().moveTo(-1,0).lineTo(-1,1).lineTo(0,1).lineTo(0,0).closePath();
  outer.holes.push(new Path().moveTo(-.8,.2).lineTo(-.2,.2).lineTo(-.2,.8).lineTo(-.8,.8).closePath());
  const stem=new Shape().moveTo(.4,0).lineTo(.4,1).lineTo(.7,1).lineTo(.7,0).closePath();
  add(new ExtrudeGeometry([stem,outer],{depth:.02,bevelEnabled:false}),.3,.2);
  add(new BoxGeometry(2,.1,.02),-.9,.21);
  return {parts,box:new Box3().setFromObject(root,true)};
}

test("a relief uses the actual cut and artwork outlines, including a counter and a disconnected stroke",()=>{
  const {parts,box}=badge(),plate=plateDrawing(parts,box);
  const [body,print,stripe]=plate.layers;
  assert.equal(body.rings.length,1);
  assert.equal(body.rings[0].points.length,5);
  assert.equal(print.rings.length,3);
  assert.deepEqual(print.rings.map(r=>Math.round(r.left*100)),[-20,4,148]);
  for(const {points} of print.rings)assert.ok(points[0].equals(points.at(-1)));
  assert.ok(print.end<=stripe.start);
  assert.ok(stripe.end<1);
  assert.equal(platePose(0).ink,1);
  assert.equal(platePose(1).ink,0);
  assert.equal(platePose(1).turn,1);
  assert.equal(platePose(1).tilt,1);
});

test("a reversible layer lift keeps ink and mesh coincident and restores both even if rendering fails",()=>{
  const {parts,box}=badge(),plate=plateDrawing(parts,box);
  const coords=()=>parts.map(({mesh,lines})=>[...mesh.position.toArray(),...mesh.matrixWorld.elements,...lines.matrix.elements]);
  const rest=coords(),points=[];
  for(const t of [0,.71,.92,1,.71]){
    renderPlate(plate,t,()=>{
      for(const {mesh,lines} of parts)assert.ok(lines.matrix.equals(mesh.matrixWorld));
      const dz=parts[1].mesh.matrixWorld.elements[14]-rest[1][17];
      if(t===0||t===1)assert.equal(dz,0);
      if(t===.71){assert.ok(dz>0);points.push(dz)}
    });
    assert.deepEqual(coords(),rest);
  }
  assert.equal(points[0],points[1]);
  assert.throws(()=>renderPlate(plate,.7,()=>{throw Error("interrupted")}),/interrupted/);
  assert.deepEqual(coords(),rest);
});

test("flat panels alone, deep assemblies, cutout cards and deforming meshes use the normal drawing",()=>{
  const {parts,box}=badge();
  assert.equal(plateDrawing(parts.slice(0,2),box),undefined);
  assert.equal(plateDrawing(parts,box.clone().expandByVector(new Vector3(0,0,3))),undefined);
  parts[1].mask={};
  assert.equal(plateDrawing(parts,box),undefined);
  delete parts[1].mask;
  parts[1].mesh.morphTargetInfluences=[.3];
  assert.equal(plateDrawing(parts,box),undefined);
});
