import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry,Group,Mesh,Vector3,SkinnedMesh} from 'three';
import {placementStudy,placementInstruction} from '../src/utils/placementStudy.ts';

test("a trial carries the full linked assembly through differently scaled parents and restores it exactly",()=>{
  const root=new Group(),a=new Group(),b=new Group();
  root.rotation.y=.5;
  a.scale.set(.5,1,1.5);
  b.scale.set(-.42,.81,.5);
  b.rotation.z=.31;
  b.position.set(.03,.005,.051);
  root.add(a); a.add(b);
  const parts=[a,b,root].map((parent,i)=>{
    const mesh=new Mesh(new BoxGeometry(.4,.09,.43));mesh.position.set(.02*i,.1,.2);
    parent.add(mesh);return {mesh,partId:"element_"+i};
  });
  root.updateMatrixWorld(true);
  const pos=()=>parts.map(p=>p.mesh.getWorldPosition(new Vector3()));
  const before=pos();
  const body=placementStudy(parts,'element_1',new Set([a,b]),.001);
  assert.deepEqual(body.ids,['element_0','element_1']);
  body.move([50,21,34]);body.move([50,21,34]);
  const after=pos();
  assert.deepEqual(after[2],before[2]);
  for(let i=0;i<2;i++)assert.ok(after[i].sub(before[i]).distanceTo(new Vector3(.05,.021,.034))<1e-9);
  assert.match(placementInstruction(body,'mm'),/element_0, element_1.*X 50, Y 21, Z 34/);
  body.reset();assert.deepEqual(pos(),before);
});

test("skip ambiguous owners and animated meshes, clamp the trial to the scene floor",()=>{
  const root=new Group(),body=new Group();root.add(body);
  const a=new Mesh(new BoxGeometry()),b=new Mesh(new BoxGeometry()),c=new SkinnedMesh(new BoxGeometry());
  root.add(a,c);body.add(b);
  const entries=[a,b,c].map((mesh,i)=>({partId:i===2?'skin':'other',mesh}));
  assert.equal(placementStudy(entries,'skin',new Set(),1),undefined);
  assert.equal(placementStudy(entries,'other',new Set([body]),1),undefined);
  const trial=placementStudy(entries,'other',new Set(),1);
  trial.move([0,-.012,0]);
  assert.equal(trial.delta.y,0);
  trial.move([0,Infinity,3]);
  assert.equal(trial.delta.length(),0);
});
