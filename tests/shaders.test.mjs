import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import * as THREE from "three/webgpu";
import { float, vec3 } from "three/tsl";
import { DesignBrain } from "../packages/design-brain/brain.mjs";
import { shaderCatalog, shaderGain, shaderPlan, normalizeShaders, surfaceHint } from "../packages/design-brain/shaders.mjs";
import { preset, readSettings, recipes, remember, saveSettings, useRecipe } from "../src/shaders/recipes.ts";
import { FinishLibrary } from "../src/shaders/finish.ts";
import { starter, encodeDocument, parseDocument } from "../src/environment/document.ts";
import { Air } from "../src/environment/air.ts";
import { timeline } from "../server/environment-timeline.mjs";

const ids = items => items.map(s => s.id);
const fresh = dir => mkdtempSync(join(tmpdir(),dir));
test("a material can opt in, stay silent on ambiguity or explicitly opt out", () => {
  assert.equal(new Set(ids(shaderCatalog)).size,shaderCatalog.length);
  assert.equal(surfaceHint({material:"WhitePorcelain",part:"brass stand"}),"glaze");
  assert.equal(surfaceHint({material:"walnut_trim"}),"timber");
  assert.equal(surfaceHint({material:"steel_01",effect:"nap"}),"nap");
  assert.equal(surfaceHint({material:"steel_01",effect:"off"}),undefined);
  assert.equal(surfaceHint({material:"granite / oak"}),undefined);
  assert.equal(surfaceHint({material:"understatement"}),undefined);
  assert.equal(surfaceHint({metalness:.92}),"metal");
  assert.equal(surfaceHint({metalness:.07}),undefined);
  assert.equal(surfaceHint({projected:true}),"response");
  assert.deepEqual(shaderPlan({materials:["unknown"]}),[]);
  const out = shaderPlan({materials:["Oak", "oak", "ceramic"],emitter:true,aperture:true});
  assert.deepEqual(ids(out),["daylight","glaze","timber","vapor"]);
  assert.ok(out.every(row=>row.evidence.length>0));
});

test("observed weather takes priority over descriptive terms, and air gains round-trip",()=>{
  const doc = starter("blank"), climate=doc.stage.climate;
  Object.assign(climate,{weather:"dry",precipitation:0,mist:0});
  assert.deepEqual(shaderPlan({query:"snow mist",climate}),[]);
  Object.assign(climate,{weather:"snow",precipitation:.6,mist:.41});
  assert.deepEqual(ids(shaderPlan({climate,lights:true})),["mist","flakes","scatter"]);
  climate.shaders=normalizeShaders({gains:{mist:-1,scatter:1.6,flakes:.4,undeclared:true,glaze:NaN}});
  const saved=parseDocument(encodeDocument(doc)).stage.climate.shaders;
  assert.deepEqual(saved,{enabled:true,gains:{mist:0,flakes:.4,scatter:1}});
  assert.equal(shaderGain({...saved,enabled:false},"flakes"),0);
  assert.equal(shaderGain(undefined,"bad"),0);
  const set = {motionVersion:1,up:"+Y",units:"m"};
  for(const gain of [{flakes:1.1},{mist:-1},{glaze:.2},{flakes:"0.7"},{typo:.4}]) {
    assert.throws(()=>timeline(doc,null,set,{air:true,shaders:{gains:gain}}),/Invalid air shader gain/);
  }
  assert.throws(()=>timeline(doc,null,set,{air:false,shaders:saved}),/require air/);
});

test("a clear sky can carry snow with no fog, never double-render or lose rain",()=>{
  const doc=starter("blank"), air=new Air(), c=doc.stage.climate;
  const sky = {weather:{},windTexture:{},uniforms:{sunColor:{value:new THREE.Color()}},
    state:{density:0,horizon:new THREE.Color(),direction:new THREE.Vector3(0,1,0),day:1}};
  const lights={moving:[new THREE.SpotLight(),new THREE.SpotLight()]};
  const sample=(enabled=true,time=2)=>{air.sync(doc,sky,lights,time,enabled);return [air.active,sky.weather.visible];};
  Object.assign(c,{weather:"snow",precipitation:.65,mist:0,wind:.3});
  assert.deepEqual(sample(),[true,false]);
  const initial=air.medium.flurry.value.toArray();
  assert.deepEqual(sample(false),[false,true]);
  assert.deepEqual(sample(true,6),[true,false]);
  sample();
  assert.deepEqual(air.medium.flurry.value.toArray(),initial);
  assert.equal(air.medium.snowTime.value,2);
  c.shaders=normalizeShaders({gains:{flakes:0}});
  assert.deepEqual(sample(),[false,true]);
  c.weather="rain"; delete c.shaders;
  assert.deepEqual(sample(),[false,true]);
  c.weather="dry";
  assert.deepEqual(sample(),[false,false]);
});

test("film uniforms are independent, reversible and leave authored maps in place",()=>{
  const a=new FinishLibrary(),b=new FinishLibrary();
  const src=new THREE.MeshStandardMaterial({name:"Fired Ceramic",map:new THREE.Texture()});
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(),src), m=new THREE.MeshStandardNodeMaterial();
  m.colorNode=vec3(1);m.roughnessNode=float(.22);
  const base=src.map;
  a.attach(mesh,src,m,float(1));
  assert.deepEqual(ids(a.plan),["glaze"]);
  assert.equal(src.map,base);
  const u=a.level("glaze");
  a.apply({enabled:false});
  assert.equal(u.value,0); assert.ok(b.level("glaze").value>0);
  a.apply({enabled:true,gains:{glaze:.39}});
  assert.equal(u.value,.39);
  a.apply({enabled:true});
  assert.equal(u.value,b.level("glaze").value);
  assert.equal(mesh.material,src);
  assert.equal(b.plan.length,0);
});

test("named presets transfer only matching channels and tolerate unavailable browser storage",()=>{
  const orig=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  try {
    const map=new Map();
    Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)}});
    const plan=shaderPlan({materials:["wool","marble"]});
    const rich=preset(plan,"rich");
    assert.ok(remember("Test",rich,plan));
    assert.ok(remember("Test",rich,plan));
    assert.equal(recipes().length,1);
    const applied=useRecipe(shaderPlan({materials:["wool","steel"]}),normalizeShaders({gains:{metal:.2}}),recipes()[0]);
    assert.deepEqual(applied.gains,{nap:1,metal:.2});
    assert.equal(saveSettings("one",applied),true);
    assert.deepEqual(readSettings("one"),applied);
    assert.deepEqual(readSettings("two"),normalizeShaders());
    assert.deepEqual(preset(plan,"natural",rich).gains,{});
    Object.defineProperty(globalThis,"localStorage",{configurable:true,get(){throw Error("Unavailable")}});
    assert.equal(saveSettings("one",applied),false);
    assert.deepEqual(recipes(),[]);
    assert.deepEqual(readSettings("one"),normalizeShaders());
  } finally {
    if(orig) Object.defineProperty(globalThis,"localStorage",orig);
    else delete globalThis.localStorage;
  }
});

test("Design Brain briefing and MCP give the same recommendations without a project",()=>{
  const dir=fresh("bd-shader-brain-");
  try {
    const query="warm oak and velvet with copper";
    const brain=new DesignBrain(dir);
    const expected=shaderPlan({query});
    assert.deepEqual(brain.briefForPlan({query}).shaderSuggestions,expected);
    const request=args=>JSON.stringify({id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"brain_shaders",arguments:args}});
    const run=spawnSync(process.execPath,["server/brain-mcp.mjs"],{encoding:"utf8",
      timeout:12000,env:{...process.env,BLUEDRAFT_BRAIN_DIR:dir},input:request({})+"\n"+request({query})+"\n"});
    assert.equal(run.status,0,run.stderr);
    const out=run.stdout.trim().split("\n").map(line=>JSON.parse(JSON.parse(line).result.content[0].text));
    assert.deepEqual(out,[shaderCatalog,expected]);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
