import test from "node:test";
import assert from "node:assert/strict";
import { BoxGeometry, Group, Mesh, PerspectiveCamera } from "three";
import { wantsPartLabels, edgeScale, labelHeight, labelWidth, partCatalog, placeLabels, projectParts } from "../src/utils/partLabels.ts";
test("labels require exactly one explicit opt-in", () => {
  for (const s of ["", "?labels=0","?labels=1&labels=2","?labels=true"]) assert.ok(!wantsPartLabels(s));
  assert.ok(wantsPartLabels("?view=model&labels=1"));
});

test("only linked meshes with real blueprint dimensions get label entries", () => {
  const parts = [
    { id: "test_lower", size: [7, 2, 0.45] }, { id: "test_upper", size: [1, 1, 1] },
    { id: "unlinked", size: [1, 2, 3] }, { id: "invalid", size: [NaN, 2, 3] },
  ];
  const catalog = partCatalog(parts, ["test_lower","test_lower","test_upper","invalid"].map(partId => ({ partId })), "cm");
  assert.deepEqual(catalog.map(p => p.id), ["test_lower", "test_upper"]);
  assert.equal(catalog[0].size, "7 × 2 × 0.45 cm");
  assert.deepEqual(catalog.map(p => p.index), [0, 1]);
});

test("a hidden interior part cannot be labelled through a case, even when selected", () => {
  const camera = new PerspectiveCamera(40, 2, 0.1, 100);
  camera.position.z = 6;
  camera.updateMatrixWorld();
  const root = new Group();
  const outer = new Mesh(new BoxGeometry(2, 2, 0.1));
  outer.position.z = 1;
  const inner = new Mesh(new BoxGeometry(0.8, 0.8, 0.1));
  root.add(outer, inner);
  root.updateMatrixWorld();
  const targets = [{partId: "case", mesh: outer}, {partId: "board", mesh: inner}];
  const catalog = partCatalog(targets.map(t => ({ id:t.partId, size:[2,2,0.1] })), targets, "m");
  const projection = projectParts(catalog, targets, camera, () => {});
  try {
    assert.deepEqual(projection.project(1100,550,"board").map(p=>p.id), ["case"]);
    outer.visible = false;
    assert.deepEqual(projection.project(1100,550,null).map(p=>p.id), ["board"]);
    root.visible = false;
    assert.deepEqual(projection.project(1100,550,null), []);
  } finally {
    projection.dispose();
  }
});

test("bounded rails keep the selected part, including on a phone", () => {
  const points = Array.from({length:7}, (_, i) => ({id: String(i), ax: 30 + 42*i, ay: 145 + 11*i, radius: 8-i, depth: 0.3 }));
  for (const [w,h,n] of [[1200,580,4],[350,430,2],[300,260,1],[160,110,0]]) {
    const labels = placeLabels([...points],w,h,"6");
    assert.equal(labels.length,n);
    if(n) assert.ok(labels.some(p=>p.id==="6"));
    for (const p of labels) {
      assert.ok(p.x >= labelWidth/2 && p.x <= w-labelWidth/2);
      assert.ok(p.y >= labelHeight/2 && p.y <= h-labelHeight/2-70);
      assert.ok(Number.isFinite(edgeScale(p)));
    }
  }
});

