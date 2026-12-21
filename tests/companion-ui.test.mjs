import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ref } from "vue";
import { workbenchNavigation } from "../src/utils/workbench.ts";
import { dropdownPlacement, matchingOptions, prefixIndex } from "../src/utils/dropdown.ts";
import { languageNames, preferredLanguage } from "../src/i18n/languages.ts";
import { recentModels } from "../src/utils/projectSpace.ts";
import { contextualNotes, noteModel, checkStatus, reviewCount, belowTarget, excerpt, relevantNotes } from "../src/utils/review.ts";
import { createStudioServer } from "../server/studio-server.mjs";
import runner from "../server/project-runner.cjs";

test("workbench navigation keeps the current inspector and its visibility independent of the page", () => {
  const { mode, activeTab, inspectorTab, inspectorOpen, openPanel, showPage } = workbenchNavigation(ref(false));
  openPanel("brain");
  for (const expanded of [true, false]) {
    inspectorOpen.value = expanded;
    for (const page of ["blueprint", "ecad", "verify", "reviews", "diffs"]) {
      showPage(page);
      assert.equal(mode.value, ["blueprint", "ecad"].includes(page) ? "blueprint" : "review");
      assert.equal(activeTab.value, page);
      assert.equal(inspectorOpen.value, expanded);
      assert.equal(inspectorTab.value, "brain");
    }
    for (const view of ["creation", "model"]) {
      mode.value = view;
      assert.equal(inspectorOpen.value, expanded);
      assert.equal(inspectorTab.value, "brain");
    }
  }
  showPage("diffs");
  for (const section of ["doctor", "details", "brain", "files"]) {
    openPanel(section);
    assert.equal(inspectorOpen.value, true);
    assert.equal(inspectorTab.value, section);
    assert.equal(mode.value, "review");
    assert.equal(activeTab.value, "diffs");
  }
});

test("temporary mobile inspector visibility leaves the desktop preference intact", () => {
  const compact = ref(false);
  const { inspectorOpen, openPanel } = workbenchNavigation(compact);
  assert.equal(inspectorOpen.value, true);
  inspectorOpen.value = false;
  compact.value = true;
  assert.equal(inspectorOpen.value, false);
  openPanel("doctor");
  assert.equal(inspectorOpen.value, true);
  compact.value = false;
  assert.equal(inspectorOpen.value, false);
});

test("language preference survives browser changes and respects Chinese script", () => {
  assert.equal(preferredLanguage("fr", ["ja-JP"]), "fr");
  for (const [lang, expected] of Object.entries({
    "zh-TW": "zh-Hant",
    "zh-Hans-HK": "zh-Hans",
    "zh-MO": "zh-Hant",
    "zh-HK": "zh-Hant",
    "zh-Hant": "zh-Hant",
    "zh-CN": "zh-Hans",
    "fr-CA": "fr",
    de: "de",
    "it-IT": "it",
    "ko-KR": "ko",
    "pt-PT": "pt-BR",
    "es-MX": "es",
    "ja-JP": "ja",
  })) {
    assert.equal(preferredLanguage("missing", ["zz", lang]), expected);
  }
  assert.equal(preferredLanguage("toString", []), "en");
});
test("translations preserve substitution slots and cover every locale", async () => {
  const messages = JSON.parse(await readFile(new URL("../src/i18n/messages.json", import.meta.url), "utf8"));
  const expected = Object.keys(languageNames)
    .filter((k) => k !== "en")
    .sort();
  const placeholders = (text) => (text.match(/\{\w+\}/g) || []).sort();
  for (const key of [
    "Projects",
    "Severity",
    "No matches",
    "Model",
    "Blueprint",
    "Review",
    "Design Brain",
    "Measure",
    "Linked scene",
    "Dark theme",
    "Light theme",
    "Add to brief",
    "Fit to view",
  ])
    assert.ok(messages[key], key);
  for (const [source, translations] of Object.entries(messages)) {
    assert.deepEqual(Object.keys(translations).sort(), expected, source);
    for (const phrase of Object.values(translations)) {
      assert.ok(phrase.trim(), source);
      assert.deepEqual(placeholders(phrase), placeholders(source), source);
    }
  }
});
test("project status and filter respect engineering failures and visual review", () => {
  const good = { geoPassed: true, texPassed: true };
  assert.equal(checkStatus(good), "passed");
  for (const key of ["constraintsPassed", "texPassed", "geoPassed", "ecadPassed"])
    assert.equal(checkStatus({ ...good, [key]: false, belowTarget: 1 }), "failed");
  assert.equal(checkStatus({ ...good, ecadDrcErrors: 2 }), "failed");
  assert.equal(checkStatus({ ...good, belowTarget: 1 }), "review");
  assert.equal(checkStatus({ texPassed: null }), "unknown");
});
test("review counts include only below-target comparisons and unresolved pins", () => {
  const p = {
    diffs: [{}, 0.8, 0.85, 0, 1].map((v) => (typeof v === "number" ? { report: { silhouette_iou: v } } : v)),
    reviews: [{ resolved: true }, { resolved: false }],
  };
  assert.equal(belowTarget(p).length, 2);
  assert.equal(reviewCount(p), 3);
  assert.equal(reviewCount(null), 0);
});
test("note previews retain meaningful text and part suggestions respect workspace", () => {
  assert.equal(excerpt("Inspect **uv_weight_boost** and _aperture_."), "Inspect uv_weight_boost and aperture.");
  assert.match(
    excerpt("1. **Mirror the short edge of the housing.**\n2. Inspect contact points.", 42),
    /^Mirror the short edge of the housing\.$/,
  );
  assert.equal(excerpt("**試験結果。** これは次の項目です。", 7), "試験結果。");
  const p = { name: "Camera", workspace: "optics", category: "photos", tags: [], taxonomy: [] };
  const items = ["Camera", "Aperture", "Aperture iris"].map((title, n) => ({
    title,
    scope: ["global", "optics", "other"][n],
    tags: [],
    taxonomy: [],
    compiledTruth: "",
  }));
  assert.deepEqual(
    relevantNotes(items, p, "aperture iris").map((x) => x.title),
    ["Aperture", "Camera"],
  );
});

test("scene library lists local scenes and serves only matching embedded previews", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bd-library-"));
  const scenesDir = path.join(tmp, "scenes");
  await mkdir(scenesDir);
  const root = "scene.bp.toml";
  const piece = (path, body) => ({ path, sha256: runner.hash(body), data: Buffer.from(body).toString("base64") });
  const model = piece(root, '[meta]\nname="Kitchen"\n');
  const glb = piece("registry/preview-" + model.sha256 + ".glb", "test scene bytes");
  const lock = piece("registry/scene.lock.json", "{}");
  function archive(files) {
    const revision = runner.hash(
      "bluedraft.project/1\n" + root + "\n" + files.map((f) => f.path + "\t" + f.sha256 + "\n").join(""),
    );
    return JSON.stringify(
      runner.validate({ format: "bluedraft.project", version: 1, engine: "0.10.0", files, root, revision }),
    );
  }
  const file = path.join(scenesDir, "loft.bdproject");
  await writeFile(file, archive([glb, lock, model]));
  await symlink(file, path.join(scenesDir, "link.bdproject"));
  const { server } = createStudioServer({
    scenesDir,
    projectsDir: path.join(tmp, "saved"),
    roots: [tmp],
    liveDir: path.join(tmp, "live"),
    brainDir: path.join(tmp, "brain"),
    watch: false,
    seedBrain: false,
    includeRegisteredWorkspaces: false,
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/api/portable";
  const get = async (suffix) => (await fetch(url + suffix)).json();
  assert.deepEqual(
    (await get("")).scenes.map((s) => s.id),
    ["loft"],
  );
  assert.equal((await get("/scene%3Aloft")).root, root);
  assert.deepEqual(await get("/scene%3Aloft/preview"), { model: glb.data });
  assert.equal((await fetch(url + "/scene%3Alink")).ok, false);
  assert.equal((await fetch(url + "/scene%3Aloft", { headers: { Origin: "https://wrong.invalid" } })).status, 403);
  await writeFile(file, archive([glb, lock, piece(root, '[meta]\nname="Other"\n')]));
  assert.deepEqual(await get("/scene%3Aloft/preview"), { model: null });
  await writeFile(file, archive([model]));
  assert.equal((await fetch(url + "/scene%3Aloft")).ok, false);
});

test("dropdowns fit a scrolled mobile viewport and flip above a low trigger", () => {
  const screen = { width: 390, height: 360, offsetTop: 20, offsetLeft: 5 };
  const anchor = { left: 340, right: 384, width: 44, top: 308, bottom: 352 };
  const popup = dropdownPlacement(anchor, { width: 264, height: 460 }, screen, true);
  assert.deepEqual(popup, { left: 120, top: 28, width: 264, height: 274 });
  const large = dropdownPlacement({ ...anchor, top: 38, bottom: 82 }, { width: 520, height: 488 }, screen, false);
  assert.deepEqual(large, { left: 13, top: 88, width: 374, height: 284 });
  const short = dropdownPlacement(
    { ...anchor, top: 85, bottom: 129, width: 220, left: 164 },
    { width: 202, height: 90 },
    screen,
    false,
  );
  assert.deepEqual(short, { left: 164, top: 135, width: 220, height: 90 });
});
test("dropdown typeahead wraps and matches accents, CJK and partial names", () => {
  const names = ["Deutsch", "Español", "English", "Français", "日本語"];
  assert.equal(prefixIndex(names, "e", 2), 2);
  assert.equal(prefixIndex(names, "e", 3), 1);
  assert.equal(prefixIndex(names, "franc", 0), 3);
  assert.equal(prefixIndex(names, "日本", 2), 4);
  assert.equal(prefixIndex(names, "none", 0), -1);
});

test("long menus filter nested paths by multiple words without changing their order", () => {
  const choices = [
    { label: "Kitchen / Café / Vessel1_0_lid" },
    { label: "wall" },
    { label: "Kitchen / Café / Vessel0_lid" },
  ];
  assert.deepEqual(matchingOptions(choices, "lid cafe"), [choices[0], choices[2]]);
  assert.equal(matchingOptions(choices, "   "), choices);
  assert.deepEqual(matchingOptions(choices, "cafe wall"), []);
});

test("resume keeps the selected revision and independent workspaces with matching titles", () => {
  const old = {id:"desk",displayName:"Desk",workspace:"w1"};
  const current = {...old,id:"desk~v2",updatedAtMs:20};
  const other = {...old,id:"different",workspace:"w2",updatedAtMs:30};
  const a = {build:current,versions:[current,old],decisions:[]};
  const b = {build:other,versions:[other],decisions:[]};
  assert.deepEqual(recentModels([a,b],["deleted","desk","desk~v2"]).map(a=>a.build.id),["desk","different"]);
  assert.equal(a.build.id,current.id);
  assert.deepEqual(recentModels([a,b],null),[b,a]);
});

test("contextual memory prioritizes this model and only links unambiguous IDs", () => {
  const project={id:"desk~v2",projectId:"desk",workspace:"local",name:"Desk",brainPageId:"local/projects/desk",taxonomy:[],tags:[]};
  const note={id:project.brainPageId,type:"project",title:"Desk",scope:"local",tags:[],taxonomy:[],compiledTruth:""};
  const neighbor={...note,id:"local/projects/desk-lamp",title:"Desk lamp"};
  const rule={...note,id:"local/preferences/oak",type:"preference",title:"Oak"};
  const outside={...note,id:"work/projects/desk",scope:"work"};
  const grip={...note,id:"global/materials/handle",type:"lesson",title:"Brass handle",scope:"global"};
  assert.deepEqual(contextualNotes([neighbor,rule,outside,grip,note],project,"brass_handle"),[note,grip,rule]);
  assert.equal(noteModel(note,null,[project]),project);
  assert.equal(noteModel(outside,null,[project]),undefined);
  assert.equal(noteModel(note,null,[project,{...project,id:"desk2"}]),undefined);
});

import {initialScope, validScope, designRequirements} from "../src/utils/designScope.ts";

test("intake retains design requirements without turning hidden answers into evidence", () => {
  const scope = initialScope();
  assert.match(designRequirements("Cup",scope,false),/Scale unknown/);
  Object.assign(scope,{detail:"hero",purpose:"fabrication",motion:"movable",movingParts:"Pull chair",
    cutaway:true,scale:"measured",keep:"ceramic",ignore:"background"});
  for(const length of ["",0,-10,Infinity]) {
    scope.length=length;
    assert.equal(validScope(scope),false);
  }
  scope.length=80;
  assert.equal(validScope(scope),false);
  scope.measurement="rim width";
  const brief=designRequirements("Cup",scope,true);
  for(const field of ["Cup","Hero","mechanical","Pull chair","cutaway","rim width = 80 mm","ceramic","background"])
    assert.ok(brief.includes(field));
  scope.scale="relative";
  scope.motion="fixed";
  assert.doesNotMatch(designRequirements("Cup",scope,false),/Pull chair|rim width|80 mm|ceramic|background/);
});
