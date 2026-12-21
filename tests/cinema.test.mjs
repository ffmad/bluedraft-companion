import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { inspectGlbMetadata } from '../server/sequence-reel.mjs';
import { evaluateStageShotCinematographyFrames, validateStageShotPlan } from '../server/stage-shot.mjs';
import { projectWorldPoint, analyzeShotCinematography } from '../server/cinematography.mjs';
import { environmentalOptics,renderExposure } from '../server/cine-plan.mjs';
import { channel } from '../server/environment-timeline.mjs';
import { placedGlb,contourContrast } from '../server/cine-session.mjs';
import { makeMeadow } from '../server/cine-meadow.mjs';

test('framing uses nonuniform scales, lens shift and roll in rendered coordinates',()=>{
  const run=(scale,roll=0,x=0,shift=[0,0])=>{
    const spec=validateStageShotPlan({frames:24,camera:{pos:[0,0,0],target:[0,1,0],fov:60,roll,shift},
      actors:[{id:'hero',model:'hero.glb',pos:[x,4,0],scale}]});
    return analyzeShotCinematography(evaluateStageShotCinematographyFrames({spec,resolvedActors:spec.actors}),
      {subjectId:'hero',subjectBox:{center:[0,0,0],size:[1,1,1]}});
  };
  assert.equal(run(5).avgFootprint,1);
  assert.ok(run([1,1,3]).avgFootprint > run(1).avgFootprint*2.9);
  assert.equal(run(1,0,2.8).minVisibleFraction,1);
  assert.ok(run(1,90,2.8).minVisibleFraction<.16);
  assert.equal(run(1,0,0,[0,.9]).minVisibleFraction,0);
  const p=projectWorldPoint([0,0,-1],[0,0,0],[0,0,-1],60,1,{shift:[.1,.2]});
  assert.deepEqual([p.ndcX,p.ndcY],[-.2,-.4]);
});

test('outdoor direction samples physical lens and rig motion together, centre last',async()=>{
  const frames=[0,1,2].map(frame=>({frame,eye:[frame,0,0],target:[0,0,-2],actors:{a:{rotation:[0,0,0,1],translation:[frame*2,0,0]}}}));
  environmentalOptics({fps:1,cinema:{focus:[[0,1],[2,2]],shutter:180,fstop:2}},frames,channel);
  assert.equal(frames[1].engine,'pt');
  const samples=frames[1].shutterPoses;
  assert.equal(samples.length,3);
  assert.equal(samples[2].focus,1.5);
  assert.ok(samples[0].actors.a.translation[0]<2&&samples[1].actors.a.translation[0]>2);
  assert.equal(samples[1].actors.a.translation[0],samples[1].eye[0]*2);
  await assert.rejects(renderExposure(async()=>({ok:true,frame:0}),samples.map(p=>({...p,frame:0})),{}),/exposure/);
  assert.throws(()=>environmentalOptics({fps:1,cinema:{engine:'bad'}},frames,channel),/cinema/);
});

test('active glTF instances determine framing, placement preserves nested transforms',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bd-bounds-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=new Document(), buf=doc.createBuffer(), mesh=doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION',doc.createAccessor().setBuffer(buf).setType('VEC3').setArray(new Float32Array([0,0,0,1,0,0,0,1,1]))));
  doc.createScene().addChild(doc.createNode().setTranslation([3,0,0]).addChild(doc.createNode().setScale([2,1,1]).setMesh(mesh)));
  doc.createScene().addChild(doc.createNode().setMesh(mesh).setTranslation([0,-90,0]));
  const file=join(dir,'x.glb');
  await new NodeIO().write(file,doc);
  const meta=await inspectGlbMetadata(file);
  assert.deepEqual(meta.center,[4,.5,.5]);
  const wrapper=await new NodeIO().readBinary(placedGlb(await readFile(file),'hero'));
  const root=wrapper.getRoot().listScenes()[0].listChildren()[0];
  assert.equal(root.getExtras().blueDraftPlacementId,'hero');
  assert.deepEqual(root.listChildren()[0].getTranslation(),[3,0,0]);
});

test('subframe wind and pollen have reproducible positions and distinct motion',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bd-field-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cfg={seed:1,scale:1,direction:0,center:[0,0,0],wind:1,density:.05,motes:4,length:2,depth:1,pathWidth:.2};
  const pose=await makeMeadow(cfg,join(dir,'field.glb'));
  assert.deepEqual(pose(1),pose(1));
  assert.notDeepEqual(pose(1),pose(1.01));
  const idle=await makeMeadow({...cfg,wind:0},join(dir,'idle.glb'));
  assert.deepEqual(idle(1),idle(2));
  const planted=await makeMeadow({...cfg,accents:[{at:[.31,-.14,0],height:.068,variant:2}]},join(dir,'accent.glb'));
  const plants=planted(1),extra=Object.keys(plants).at(-1);
  assert.deepEqual(plants[extra].translation,[.31,0,.14]);
  delete plants[extra];
  assert.deepEqual(plants,pose(1));
});

test('a readable outline survives a background with the same mean brightness',()=>{
  const image=Buffer.alloc(64*64), mask=Buffer.alloc(64*64);
  for(let i=0;i<image.length;i++){
    const x=i%64;mask[i]=x>=16&&x<48?255:0;
    image[i]=mask[i]?127:x<16?0:254;
  }
  assert.equal(contourContrast(image,mask,64,64),127/255);
  assert.equal(contourContrast(image.fill(127),mask,64,64),0);
  assert.equal(contourContrast(image,mask.fill(255),64,64),null);
});
