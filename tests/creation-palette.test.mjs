import test from "node:test";
import assert from "node:assert/strict";
import {
  BufferAttribute,
  Color,
  DataTexture,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
} from "three";
import { studyFinishes, localTime } from "../packages/viewer/creationPalette.ts";

const piece = (name, original, start = 0, size = 1) => {
  const geometry = new PlaneGeometry();
  const attr = geometry.getAttribute("uv");
  for (let i = 0; i < attr.count; i++) attr.setX(i, start + 0.25 * attr.getX(i));
  return { name, size, original, mesh: new Mesh(geometry, original) };
};

const fullQuad = (name, original, { size = 1, uvScale = 1, colors = null, colorItemSize = 4 } = {}) => {
  const geometry = new PlaneGeometry();
  const uv = geometry.getAttribute("uv");
  if (uvScale !== 1) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * uvScale, uv.getY(i) * uvScale);
    }
  }
  if (colors) {
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), colorItemSize));
  }
  return { name, size, original, mesh: new Mesh(geometry, original) };
};

const makeDataTex = (w, h, fillFn, { colorSpace = SRGBColorSpace, flipY = false, wrap = RepeatWrapping } = {}) => {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fillFn(x, y, w, h);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  const tex = new DataTexture(data, w, h);
  tex.colorSpace = colorSpace;
  tex.flipY = flipY;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  return tex;
};

test("Colour study samples each UV island on a shared atlas and leaves source data untouched", () => {
  const map = new Texture();
  map.offset.x = 0.1;
  map.flipY = false;
  const source = map.matrix.clone();
  const mat = new MeshStandardMaterial({ map });
  const parts = [piece("Left", mat), piece("Right", mat, 0.55), piece("Edge", mat, 0.08)];
  let reads = 0;
  const { groups, assignment } = studyFinishes(parts, (t) => {
    assert.equal(t, map);
    reads++;
    return (uv) => new Color(uv.x < 0.5 ? 0x332211 : 0xcceeff);
  });
  assert.deepEqual(
    groups.map((g) => g.hex),
    ["#332211", "#cceeff"]
  );
  assert.deepEqual(assignment, [0, 1, 0]);
  assert.equal(reads, 1);
  assert.ok(groups[0].start < groups[1].start && groups[1].start < groups[0].end);
  for (const g of groups) {
    assert.equal(localTime(g, 0), 0);
    assert.equal(localTime(g, 1), 1);
  }
  assert.deepEqual(map.matrix, source);
  assert.deepEqual(mat.color, new Color(0xffffff));
  map.offset.x = 0.53;
  assert.equal(studyFinishes([parts[0]], () => (uv) => new Color(uv.x < 0.5 ? 0x332211 : 0xcceeff)).groups[0].hex, "#cceeff");
});

test("Unavailable textures and optical materials never masquerade as white paint", () => {
  const lit = new MeshStandardMaterial({ map: new Texture() });
  const { groups, assignment } = studyFinishes(
    [
      piece("unavailable", lit),
      piece("glass", new MeshPhysicalMaterial({ transmission: 0.9 })),
      piece("clear", new MeshStandardMaterial({ transparent: true })),
      piece("water", new MeshPhysicalMaterial({ transparent: true, opacity: 0.2, ior: 1.33, color: 0x99ccff })),
      piece("gold", new MeshStandardMaterial({ color: 0xf4a011 })),
    ],
    () => undefined
  );
  assert.deepEqual(assignment, [-1, -1, -1, -1, 0]);
  assert.equal(groups[0].hex, "#f4a011");
});

test("Alpha-cutout (glTF MASK) excludes discarded pixels below alphaTest and samples opaque leaf interior with vertexColors", () => {
  // Simulate Ficus foliage card: transparent margin (white/black fringe with alpha < 0.45),
  // green leaf interior with alpha = 255, plus subtle linear vertexColors tint [0.85, 0.85, 0.80, 1.0].
  const leafTex = makeDataTex(16, 16, (x, y) => {
    // Only the corner/interior region (x < 6, y < 6) is opaque green; centroid (around 5..10) falls in alpha=0.2 fringe!
    if (x < 6 && y < 6) return [85, 130, 50, 255];
    return [255, 20, 220, 60]; // alpha ~0.235 < alphaTest 0.45 — MUST be discarded!
  });
  const mat = new MeshStandardMaterial({
    map: leafTex,
    alphaTest: 0.45,
    transparent: false,
    vertexColors: true,
  });
  const potMat = new MeshStandardMaterial({ color: 0x222222 });
  const vc = [
    0.85, 0.85, 0.8, 1,
    0.85, 0.85, 0.8, 1,
    0.85, 0.85, 0.8, 1,
    0.85, 0.85, 0.8, 1,
  ];
  const parts = [
    fullQuad("Foliage", mat, { size: 2.0, colors: vc, colorItemSize: 4 }),
    fullQuad("Pot", potMat, { size: 0.6 }),
  ];
  const { groups, assignment } = studyFinishes(parts);
  assert.equal(groups.length, 2, "Both Foliage and Pot must produce swatches");
  assert.equal(assignment[0], 0, "Largest part (Foliage) should be group 0");
  assert.equal(assignment[1], 1, "Pot should be group 1");
  // Expected green hue (G > R and G > B), proving magenta fringe (alpha=60 < 0.45) was excluded!
  const leafColor = new Color(groups[0].hex);
  assert.ok(leafColor.g > leafColor.r && leafColor.g > leafColor.b, `Expected leaf green, got ${groups[0].hex}`);
});

test("Untextured vertexColors meshes (e.g. petioles/soil or Sculta vcolor) sample multiplied linear color accurately", () => {
  const petioleMat = new MeshStandardMaterial({ color: new Color().setRGB(0.2, 0.35, 0.05), vertexColors: true });
  const whiteVc = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  // OPAQUE material with COLOR_0.w = 0 must ignore vertex alpha per glTF 2.0 OPAQUE rules.
  const opaqueZeroW = [1, 0.5, 0.1, 0, 1, 0.5, 0.1, 0, 1, 0.5, 0.1, 0, 1, 0.5, 0.1, 0];
  const terracotta = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  const { groups, assignment } = studyFinishes([
    fullQuad("Petioles", petioleMat, { colors: whiteVc }),
    fullQuad("Clay", terracotta, { colors: opaqueZeroW }),
  ]);
  assert.deepEqual(assignment, [0, 1]);
  assert.equal(groups.length, 2);
  const c0 = new Color(groups[0].hex);
  assert.ok(c0.g > c0.r && c0.g > c0.b);
  const c1 = new Color(groups[1].hex);
  assert.ok(c1.r > c1.g && c1.g > c1.b);
});

test("Independent alphaMap (green channel + separate UV transform) gates both textured and untextured cutouts", () => {
  // Base color is bright red on left half (u < 0.5) and bright blue on right half (u >= 0.5).
  const colorTex = makeDataTex(16, 16, (x, _y, w) => (x < w / 2 ? [220, 40, 40, 255] : [40, 80, 230, 255]));
  // Independent alphaMap hides the left half (G=0) and exposes only the right half (G=255), with R=B=0, A=255.
  const alphaTex = makeDataTex(
    16,
    16,
    (x, _y, w) => (x < w / 2 ? [255, 0, 255, 255] : [0, 255, 0, 255]),
    { colorSpace: NoColorSpace }
  );
  const maskedMat = new MeshStandardMaterial({ map: colorTex, alphaMap: alphaTex, alphaTest: 0.5 });

  // Fully cut-out alphaMap (G=0 everywhere) must produce NO swatch (-1)
  const emptyAlpha = makeDataTex(8, 8, () => [255, 0, 255, 255], { colorSpace: NoColorSpace });
  const invisibleMat = new MeshStandardMaterial({ color: 0xff0000, alphaMap: emptyAlpha, alphaTest: 0.5 });

  // Untextured solid green with valid alphaMap cutout -> MUST produce green swatch
  const solidAlpha = makeDataTex(8, 8, () => [0, 220, 0, 255], { colorSpace: NoColorSpace });
  const cutSolidMat = new MeshStandardMaterial({ color: 0x228833, alphaMap: solidAlpha, alphaTest: 0.5 });

  // Unavailable alphaMap must fail closed (-1), never pretending opaque
  const missingAlphaMat = new MeshStandardMaterial({ color: 0x00ff00, alphaMap: new Texture(), alphaTest: 0.5 });

  const { groups, assignment } = studyFinishes([
    fullQuad("MaskedBlue", maskedMat),
    fullQuad("Invisible", invisibleMat),
    fullQuad("CutGreen", cutSolidMat),
    fullQuad("MissingAlpha", missingAlphaMat),
  ]);
  assert.equal(assignment[1], -1, "Fully cut-out alphaMap must be excluded");
  assert.equal(assignment[3], -1, "Unavailable alphaMap must fail closed");
  assert.equal(groups.length, 2);
  const blueSwatch = new Color(groups[assignment[0]].hex);
  assert.ok(blueSwatch.b > blueSwatch.r, `Expected blue exposed by alphaMap green channel, got ${groups[assignment[0]].hex}`);
  const greenSwatch = new Color(groups[assignment[2]].hex);
  assert.ok(greenSwatch.g > greenSwatch.r && greenSwatch.g > greenSwatch.b);
});

test("Transparent BLEND materials: soft-edge opaque cards sample interior, uniformly translucent tinted glass is excluded", () => {
  // Uniformly translucent tinted glass (alpha = 90/255 = 0.35 everywhere) -> excluded!
  const tintedGlassTex = makeDataTex(8, 8, () => [120, 200, 255, 90]);
  const tintedGlassMat = new MeshStandardMaterial({ map: tintedGlassTex, transparent: true });

  // Soft-edge BLEND decal/leaf card with alpha=0 border and solid alpha=255 interior -> included!
  const softCardTex = makeDataTex(16, 16, (x, y) => (x >= 4 && x < 12 && y >= 4 && y < 12 ? [40, 150, 70, 255] : [255, 0, 0, 0]));
  const softCardMat = new MeshStandardMaterial({ map: softCardTex, transparent: true });

  // Low-opacity material with opaque texture -> excluded!
  const lowOpacityMat = new MeshStandardMaterial({ map: softCardTex, transparent: true, opacity: 0.3 });

  // Transmissive optical glass with opaque texture -> excluded!
  const opticalTexMat = new MeshPhysicalMaterial({ map: softCardTex, transmission: 0.85, roughness: 0.05 });

  const { groups, assignment } = studyFinishes([
    fullQuad("TintedGlass", tintedGlassMat),
    fullQuad("SoftLeafCard", softCardMat),
    fullQuad("LowOpacity", lowOpacityMat),
    fullQuad("OpticalGlass", opticalTexMat),
  ]);
  assert.deepEqual(assignment, [-1, 0, -1, -1]);
  assert.equal(groups.length, 1);
  const c = new Color(groups[0].hex);
  assert.ok(c.g > c.r && c.g > c.b, `Expected green soft card interior, got ${groups[0].hex}`);
});

test("UV RepeatWrapping and multi-material Material[] meshes respect UV transforms and geometry groups", () => {
  // Left half yellow, right half navy; tiled UVs (uvScale=2.5) with offset=0.5 wrap into navy/yellow properly
  const tiledTex = makeDataTex(16, 16, (x, _y, w) => (x < w / 2 ? [230, 190, 40, 255] : [25, 45, 110, 255]), {
    wrap: RepeatWrapping,
  });
  const tiledMat = new MeshStandardMaterial({ map: tiledTex });

  // Multi-material mesh: group 0 is excluded glass (1 tri), group 1 is solid crimson (1 tri)
  const geo = new PlaneGeometry();
  geo.clearGroups();
  geo.addGroup(0, 3, 0);
  geo.addGroup(3, 3, 1);
  const multiMesh = new Mesh(geo, [
    new MeshPhysicalMaterial({ transmission: 0.95 }),
    new MeshStandardMaterial({ color: 0xb82222 }),
  ]);

  const { groups, assignment } = studyFinishes([
    fullQuad("Tiled", tiledMat, { uvScale: 2.5 }),
    { name: "Multi", size: 1, original: multiMesh.material, mesh: multiMesh },
  ]);
  assert.deepEqual(assignment, [0, 1]);
  assert.equal(groups.length, 2);
  assert.equal(groups[1].hex, "#b82222");
});

test("Assignment isolation stays deterministic and bounded across >MAX_PARTS guard", () => {
  const mat = new MeshStandardMaterial({ color: 0x336699 });
  const tooMany = Array.from({ length: 361 }, (_, i) => fullQuad(`P${i}`, mat));
  const res = studyFinishes(tooMany);
  assert.equal(res.groups.length, 0);
  assert.equal(res.assignment.length, 361);
  assert.ok(res.assignment.every((a) => a === -1));
});

test("Perceptual OKLab clustering separates dark chromatic hues from dark neutrals during isolation", () => {
  const leaf = fullQuad("Canopy", new MeshStandardMaterial({ color: 0x33452b }), { size: 2.0 });
  const charcoalPot = fullQuad("CharcoalPot", new MeshStandardMaterial({ color: 0x303332 }), { size: 0.7 });
  const blackPot = fullQuad("BlackPot", new MeshStandardMaterial({ color: 0x17171a }), { size: 0.5 });
  const { groups, assignment } = studyFinishes([leaf, charcoalPot, blackPot]);
  assert.equal(groups.length, 2);
  assert.notEqual(assignment[0], assignment[1], "Dark neutral charcoal pot must NOT merge into dark green foliage");
  assert.equal(assignment[1], assignment[2], "Dark neutral pots should cluster together cleanly");
});
