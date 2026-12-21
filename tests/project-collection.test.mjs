import test from "node:test";
import assert from "node:assert/strict";
import {
  sections,
  itemName,
  projectTitle,
  prefersCollection,
  styleChoices,
  selectedFile,
} from "../src/project/collection.ts";
const asset = (name, category, id = name) => ({
  key: id,
  category,
  build: { name, id, tags: [] },
  versions: [{ id }],
});
test("collections follow project contents, never a workspace slug", () => {
  const g = {
    name: "Indigoworks",
    assets: [asset("IndigoWorks 10 · Speaker", "Products/Audio"), asset("IndigoWorks 2 · Headset", "Products/Audio")],
  };
  assert.equal(prefersCollection(g), true);
  assert.equal(projectTitle(g), "IndigoWorks");
  assert.deepEqual(
    sections(g)[0].items.map((a) => itemName(a.build, g.name)),
    ["Headset", "Speaker"],
  );
  g.assets.push(asset("Delta", "Maps/Alpine"));
  assert.equal(prefersCollection(g), false);
  assert.equal(prefersCollection({ assets: [] }), false);
  assert.equal(itemName({ name: "Art 05 · Book", displayName: "Custom · One" }, "Art"), "Custom · One");
});
test("same leaf names remain distinct, no duplicate revision cards", () => {
  const a = asset("x", "Interiors/Fabric");
  a.versions.push({ id: "x-2" });
  const g = { assets: [a, asset("y", "Exterior/Fabric")] };
  const result = sections(g);
  assert.equal(result.length, 2);
  assert.notEqual(result[0].label, result[1].label);
  assert.equal(result.flatMap((s) => s.items).length, 2);
});
test("style metadata follows filenames, never array order or a supplied path", () => {
  const files = [
    "10-Off_white_baked.glb",
    "02-Kelp_baked.glb",
    "raw.glb",
    "sub/1-Bogus_baked.glb",
    "blueprint.svg",
    "02-Kelp_raw.glb",
  ].map((name) => ({ name }));
  const rows = styleChoices(files, {
    styles: [
      { name: "Off white", body: "ab0123", url: "/other" },
      { name: "Ghost", body: "#111" },
      { name: "Kelp", body: "url(example)" },
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, "Kelp");
  assert.equal(rows[0].color, undefined);
  assert.equal(rows[1].color, "#ab0123");
  assert.equal(rows[1].file, files[0]);
  assert.equal(selectedFile(files, "?style=02-Kelp_baked.glb"), files[1]);
  assert.equal(selectedFile(files, "?style=../other.glb"), undefined);
  assert.deepEqual(styleChoices([{ name: "root_baked.glb" }, { name: "root_animated.glb" }]), []);
});
