import {test} from "node:test";
import assert from "node:assert/strict";
import {AnimationClip, Group, Mesh, VectorKeyframeTrack, Vector3, SkinnedMesh, QuaternionKeyframeTrack} from "three";
import {takePlayer,takeFrame,takeLength,namedTakes} from "../packages/viewer/creationTake.ts";

test("The reveal only advertises tracks bound to this model and restores exact nested positions after scrubbing",()=>{
  const root=new Group(),slider=new Mesh(),rod=new Group();
  root.add(rod);rod.add(slider);rod.name="rod";slider.name="slider";
  root.position.set(10,20,30);root.scale.set(.001,.001,.001);
  rod.position.set(3,4,5);slider.position.set(0,8,0);
  root.updateMatrixWorld(true);
  const sample=new Vector3(1,2,3);
  const initial=sample.clone().applyMatrix4(slider.matrixWorld);
  const ascend=new VectorKeyframeTrack("slider.position",[0,2],[0,8,0,0,12,0]);
  const spin=new QuaternionKeyframeTrack("rod.quaternion",[0,2],[0,0,0,1,0,0,1,0]);
  const takes=[new AnimationClip("joint_slide",2,[ascend]),
    new AnimationClip("seq_slide_and_turn",2,[spin,ascend]),
    new AnimationClip("missing",2,[new VectorKeyframeTrack("elsewhere.position",[0,2],[0,0,0,1,1,1])])];
  const player=takePlayer(root,takes);
  assert.deepEqual(player.takes.map(a=>a.label),["Slide and turn","Slide"]);
  assert.deepEqual([...player.movers(0)],[slider]);
  assert.deepEqual([...player.movers(1)],[slider]);
  assert.deepEqual([...player.movers(2)],[]);
  assert.equal(takeLength(player.takes[0]),3800);
  assert.equal(takeLength(player.takes[1]),0);
  assert.equal(takeFrame(player.takes[0],1),undefined);
  assert.equal(takeFrame(player.takes[0],0),undefined);
  player.seek(takeFrame(player.takes[0],1.84/3.8));
  assert.equal(slider.position.y,10);
  const mid=sample.clone().applyMatrix4(slider.matrixWorld);
  assert.ok(mid.distanceTo(initial)>.002);
  assert.ok(mid.applyMatrix4(player.undo(slider)).distanceTo(initial)<1e-10);
  for(const s of [0,1,2,0,2,.5]){
    player.seek({index:0,seconds:s,mix:1});
    assert.ok(Math.abs(slider.position.y-8-2*s)<1e-5);
  }
  player.seek({index:1,seconds:2,mix:1});
  assert.equal(rod.quaternion.z,0);
  assert.equal(slider.position.y,12);
  player.clear();
  assert.deepEqual(sample.clone().applyMatrix4(slider.matrixWorld),initial);
  assert.equal(player.active,false);
  player.dispose();
});

test("A moving parent carries rigid parts but never anchors a lens to skin, morphs or stationary keys",()=>{
  const root=new Group(),housing=new Group(),key=new Mesh(),spring=new SkinnedMesh(),dial=new Mesh(),skin=new Mesh();
  housing.name="housing";dial.name="dial";skin.morphTargetInfluences=[0];
  root.add(housing,dial);housing.add(key,spring,skin);
  const clip=new AnimationClip("joint_tip",1,[
    new VectorKeyframeTrack("housing.position",[0,1],[0,0,0,1,0,0]),
    new VectorKeyframeTrack("dial.position",[0,1],[2,0,0,2,0,0])
  ]);
  const player=takePlayer(root,[clip]);
  assert.deepEqual([...player.movers(0)],[key]);
  player.dispose();
});

test("Legacy open_sequence plays on Reveal, after authored sequences and before opt-in joint clips",()=>{
  const root=new Group(),a=new Mesh(),b=new Mesh();a.name="lid";b.name="drawer";root.add(a,b);
  const lift=new VectorKeyframeTrack("lid.position",[0,1],[0,0,0,0,1,0]);
  const slide=new VectorKeyframeTrack("drawer.position",[0,1,2],[0,0,0,0,0,0,2,0,0]);
  const combined=new AnimationClip("open_sequence",2,[lift,slide]);
  const player=takePlayer(root,[new AnimationClip("joint_slide",2,[slide]),combined]);
  assert.equal(takeLength(player.takes[0]),3800);
  assert.equal(takeLength(player.takes[1]),0);
  player.seek(takeFrame(player.takes[0],2.34/3.8));
  assert.equal(a.position.y,1);assert.equal(b.position.x,1);
  player.clear();assert.equal(a.position.y,0);assert.equal(b.position.x,0);
  player.dispose();
  const other=takePlayer(root,[combined,new AnimationClip("seq_demo",1,[lift])]);
  assert.equal(other.takes[0].label,"Demo");other.dispose();
});

test("nested animation binds each footprint to the nearest moving hinge, even with reversed track order",()=>{
  const root=new Group(),fold=new Group(),swing=new Group(),arm=new Mesh(),frame=new Mesh();
  fold.name="fold";swing.name="swing";
  root.add(swing);swing.add(fold,arm);fold.add(frame);
  const tracks=[fold,swing].map(node=>new VectorKeyframeTrack(node.name+".position",[0,1],[0,0,0,1,0,0]));
  for(const order of [tracks,tracks.slice().reverse()]){
    const player=takePlayer(root,[new AnimationClip("seq_fold",1,order)]);
    assert.equal(player.bodies(0).get(frame),fold);
    assert.equal(player.bodies(0).get(arm),swing);
    player.dispose();
  }
});

test("Timing captions only describe an unambiguous, duration-matched recorded sequence",()=>{
  const clip={clip:"seq_a",label:"A",seconds:2,sequence:true};
  const plan={id:"a",label:"Open the screen",duration_s:2,steps:[{joint:"top_leaf",start_s:.4,duration_s:.8}]};
  const result=namedTakes([clip],[plan]);
  assert.equal(result[0].label,"Open the screen");
  assert.equal(result[0].cues[0].title,"Top leaf");
  assert.equal(clip.label,"A");
  for(const alt of [undefined,[plan,plan],[{...plan,duration_s:2.1}],[{...plan,id:"b"}],[{...plan,steps:[null]}]]){
    assert.deepEqual(namedTakes([clip],alt),[clip]);
  }
  assert.deepEqual(namedTakes([],[plan]),[]);
});
