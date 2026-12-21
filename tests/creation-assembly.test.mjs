import test from "node:test";
import assert from "node:assert/strict";
import { Box3, BoxGeometry, Group, Mesh, Vector3, LineSegments } from "three";
import { assemblyLayers } from "../packages/viewer/creationAssembly.ts";
import { contours } from "../packages/viewer/creationContours.ts";
import { projectStudy } from "../packages/viewer/creationStudy.ts";

function example(){
  const root=new Group(),carrier=new Group();
  root.add(carrier);
  root.scale.setScalar(.35);
  carrier.scale.set(.8,1.5,2);
  carrier.rotation.set(.55,0,.18);
  carrier.position.set(0,1,0);
  function part(node,name,height){
    const mesh=new Mesh(new BoxGeometry(1,.1,.6));
    node.add(mesh);mesh.name=name;mesh.position.y=height;
    root.updateMatrixWorld(true);
    const bounds=new Box3().setFromObject(mesh,true);
    const lines=new LineSegments();
    root.add(lines);
    lines.matrixAutoUpdate=false;
    return {mesh,bounds,lines,outline:contours(mesh.geometry)};
  }
  const parts=[part(root,"foot",0),part(carrier,"slide",.6),part(carrier,"catch",.83)];
  const box=new Box3();
  for(const p of parts)box.union(p.bounds);
  const bp={parts:parts.map(p=>({id:p.mesh.name})),joints:[
    {id:"trigger",part_ids:["catch"],parent_joint:"drawer"},
    {id:"drawer",part_ids:["slide"]}
  ]};
  return {box,bp,parts,root};
}
test("assembly lift preserves articulated children, rest transforms and working outlines after seeking",()=>{
  const {parts,box,bp,root}=example();
  const pos=()=>parts.map(p=>p.mesh.getWorldPosition(new Vector3()));
  const before=pos(), initial=parts.map(p=>p.mesh.position.clone());
  const layers=assemblyLayers(parts,box,bp);
  assert.ok(layers);
  layers.layout(.29);
  const after=pos();
  assert.ok(after[1].y>before[1].y);
  assert.deepEqual(before[0],after[0]);
  assert.ok(Math.abs(after[1].y-before[1].y-after[2].y+before[2].y)<1e-10);
  assert.ok(Math.abs(after[1].z-before[1].z)<1e-10);
  root.updateMatrixWorld(true);
  assert.ok(parts[1].lines.getWorldPosition(new Vector3()).distanceTo(after[1])<1e-10);
  layers.layout(.75);layers.layout(.29);assert.deepEqual(pos(),after);
  layers.layout(1);assert.deepEqual(pos(),before);
  layers.layout(.22);layers.layout(0);assert.deepEqual(parts.map(p=>p.mesh.position),initial);
  bp.joints[1].parent_joint="trigger";
  assert.equal(assemblyLayers(parts,box,bp),undefined);
});
test("plan and front use different measured projections; no phantom solids from opacity cards",()=>{
  const {parts,box,bp}=example();
  const study=projectStudy(parts,box);
  assert.ok(study.plan.length && study.front.length);
  assert.notDeepEqual(study.plan,study.front);
  assert.ok([...study.front,...study.plan].every(n=>Number.isFinite(n)&&Math.abs(n)<=.50001));
  parts[0].mask={};
  assert.equal(projectStudy(parts,box),undefined);
  assert.equal(assemblyLayers(parts,box,bp),undefined);
});
