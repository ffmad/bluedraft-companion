import test from "node:test";
import assert from "node:assert/strict";
import {diagnostics,eventDescription} from "../src/utils/creationCopy.ts";

test("Events distinguish technical completion, visual review, failure, preview and missing proof",()=>{
  const describe=(message,status="done",stage=5)=>eventDescription({message,status,stage});
  assert.match(describe("technicalPassed=false; visualState=escalate"),/technical checks need attention/i);
  assert.match(describe("technicalPassed=true; visualState=escalate"),/visual review pending/i);
  assert.match(describe("technicalPassed=true; visualState=fail"),/visual review found issues/i);
  assert.match(describe("raw.glb","preview"),/not recorded/i);
  assert.match(describe("joint collision in /private/path.glb","error",3),/overlap/);
  assert.doesNotMatch(describe("sculta eval --file /Users/me/work/hero.sculta","active",2),/sculta|Users|work/);
  assert.match(describe("Measured the profile","active",2),/Measured the profile/);
});
test("On-demand diagnostics limit raw text and omit local paths and key values",()=>{
  for(const text of [
    "shader: /Users/name/Customer Folder/objects/cup.glb",
    "src C:\\Users\\name\\Pictures\\cup.glb",
    "reading /private/tmp/private-project/cup.glb"
  ]){
    assert.match(diagnostics(text),/cup\.glb/);
    assert.doesNotMatch(diagnostics(text),/name|private|Customer/);
  }
  assert.doesNotMatch(diagnostics("api_key=private bearer anothersecret"),/private|anothersecret/);
  assert.equal(diagnostics("a".repeat(6700)).length,1600);
});
