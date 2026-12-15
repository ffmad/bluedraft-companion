import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DesignBrain } from "../server/brain.mjs";
import { createReferencePlanner, prepareReferences, referenceInstructions } from "../server/reference-brief.mjs";

function library(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-brief-"));
  const brain = new DesignBrain(root);
  t.after(() => {brain.close();fs.rmSync(root,{recursive:true,force:true});});
  return brain;
}

test("Strong BM25 matches rank first. Foreign hits never fill the limit or seed local backlinks", t => {
  const brain = library(t);
  const page = (id, title, compiledTruth = "", edges = []) => brain.upsertPage({
    id, scope:id.split("/")[0], title, compiledTruth, edges, type:"pattern"
  });
  page("local/patterns/trap", "Distractor");
  for (let i=0;i<42;i++) page("other/patterns/hit"+i, "Heliotrope",
    "Heliotrope ".repeat(4), i ? [] : [{rel:"related",target:"local/patterns/trap"}]);
  page("local/patterns/weak", "Other", "heliotrope " + "filler ".repeat(50));
  page("local/patterns/strong", "Heliotrope", "heliotrope", [{rel:"related",target:"other/patterns/hit0"}]);
  const hits = brain.search({scope:"local",query:"heliotrope"});
  assert.deepEqual(hits.map(h=>h.id),["local/patterns/strong","local/patterns/weak"]);
  assert.ok(hits[0].score > hits[1].score);
  assert.deepEqual(hits[0].edges, []);
  assert.deepEqual(hits[0].matchReasons,["fts5"]);
  page("local/patterns/dwx3591","Reference only");
  page("local/patterns/right","DDJ-WeGO3","DWX3591");
  page("local/patterns/wrong","DDJ-WeGO30","DWX35910");
  assert.deepEqual(brain.search({scope:"local",query:"DWX3591"}).map(h=>h.id),
    ["local/patterns/dwx3591","local/patterns/right"]);
  assert.deepEqual(brain.search({scope:"local",query:"DDJ-WeGO3"}).map(h=>h.id),["local/patterns/right"]);
});

test("Search finds uncatalogued notes via project metadata without ingestion, stays optional and scoped",t=>{
  const brain = library(t);
  const row = id => ({id, workspace:"studio", name:"Model "+id, blueprint:{parts:[{id:"D42", label:"薄板"}]}});
  let projects = [row("a"),{...row("private"),workspace:"elsewhere"},{...row("hidden"),archived:true}];
  let indexes = 0;
  const plan = createReferencePlanner(brain,()=>{indexes++;return projects;},()=>({assets:[{id:"b"}],dependencies:[]}));
  const input = {scope:"studio",objective:"exact_replica",query:"D42"};
  assert.equal(plan({...input,objective:"original_design"}).relatedProjects.length,0);
  assert.equal(plan({...input,query:""}).relatedProjects.length,0);
  assert.equal(indexes,0);
  assert.equal(plan({...input,query:"an unrelated design of a fish"}).relatedProjects.length,0);
  const p = plan(input);
  assert.deepEqual(p.relatedProjects.map(c=>c.build),["a"]);
  assert.equal(brain.getPage(p.relatedProjects[0].id),null);
  assert.match(p.relatedProjects[0].summary,/part.*d42/i);
  projects = [...projects,{id:"distractor",name:"Console",description:"service",workspace:"studio",blueprint:{parts:[{id:"shell"}]}}];
  assert.deepEqual(plan({...input,query:"D42 console service shell"}).relatedProjects.map(c=>c.build),["a"]);
  projects = [...projects, ...["b","c","d","e","f"].map(row)];
  assert.equal(plan({...input,query:"薄板"}).relatedProjects.length,4);
  assert.deepEqual(plan({...input,spaceProject:"example"}).relatedProjects.map(c=>c.build),["b"]);
  assert.equal(plan({...input,discover:false}).relatedProjects.length,0);
});

test("Reference direction is never inferred from filename, numbering or a different subject", () => {
  const dataUrl = "data:image/png;base64,YQ==";
  const refs = prepareReferences([{name:"fake_top.png",dataUrl},{dataUrl,subject:"seat",view:"side"},{dataUrl}]);
  assert.deepEqual(refs.map(r=>[r.file,r.subject,r.view]),[
    ["ref_hero.png","unknown","unknown"],["ref_2.png","seat","side"],["ref_3.png","unknown","unknown"]]);
  assert.throws(()=>prepareReferences([{dataUrl,view:"camera1"}]));
  const text = referenceInstructions({objective:"exact_replica",relatedProjects:[]}, refs);
  assert.match(text, /"subject":"seat","view":"side"/);
  assert.match(text, /evidence\.json/);
  assert.doesNotMatch(text, /fake_top|data:image/);
});

test("Clay review requires a real question and explicit camera. It cannot approve production", async () => {
  const {clayPlan} = await import("../server/clay-review.mjs");
  const clay = {question:"Do the edges meet?",model:"part.glb",reference:"refs/item.jpg",az:42,el:27};
  assert.equal(clayPlan({clay}).fill,0.94);
  assert.throws(()=>clayPlan({clay:{...clay,az:undefined}}));
  assert.throws(()=>clayPlan({clay:{...clay,question:""}}));
  const {validatePlan} = await import("../server/produce.mjs");
  assert.throws(()=>validatePlan({clay}));
});

test("Assigned references never borrow an unrelated angle or another subject's trace", async t => {
  const {buildTraceRegistrations,classifyRenders} = await import("../server/creation-v2.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"bd-roles-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const save = (name,obj) => fs.writeFileSync(path.join(root,name),JSON.stringify(obj));
  const refs = ["ref_hero","ref_2"].map(key=>({key,name:key+".jpg",url:key}));
  const read = () => buildTraceRegistrations(root,fs.readdirSync(root),refs,[],"sample");
  save("reference-intent.json",{schema:"bluedraft.brief.v1",references:refs.map((r,i)=>({
    file:r.name,subject:i?"chair":"cup",view:"front"}))});
  const trace = {width:200,height:90,view:"front"};
  save("trace_front.json",trace);
  assert.equal(read().length,0);
  save("trace_front.json",{...trace,subject:"chair"});
  assert.equal(read()[0].refUrl,"ref_2");
  save("trace_front.json",{width:200,height:90,subject:"chair"});
  assert.equal(read().length,0);
  assert.equal(classifyRenders([{key:"clay-review"}])[0].kind,"debug");
});
