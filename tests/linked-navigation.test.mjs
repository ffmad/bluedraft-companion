import { test } from "node:test";
import assert from "node:assert/strict";
import { branches, filterBranches, nextBranch, under } from "../packages/viewer/assembly.ts";
test("selection in nested assemblies starts with the whole instance and drills down", () => {
  const paths = ["one__lens__face", "one__lens__base", "onetime__lens", "deck_10", "deck_2", "one__grip"];
  const tree = branches(paths);
  assert.equal(nextBranch(paths[0], ""), "one");
  assert.equal(nextBranch(paths[0], "one"), "one__lens");
  assert.equal(nextBranch(paths[0], "one__lens"), paths[0]);
  assert.equal(nextBranch(paths[0], "one__lens__face"), paths[0]);
  assert.equal(nextBranch(paths[2], "one"), "");
  assert.equal(tree.find((p) => p.path === "one").count, 3);
  assert.equal(under("onetime__lens", "one"), false);
  assert.deepEqual(
    filterBranches(tree, "one", "face lens").map((p) => p.path),
    [paths[0]],
  );
  assert.deepEqual(
    filterBranches(tree, "", "").map((p) => p.path),
    ["one", "deck_2", "deck_10", "onetime"],
  );
  assert.deepEqual(
    filterBranches(tree, "one", "").map((p) => p.path),
    ["one__lens", "one__grip"],
  );
});
