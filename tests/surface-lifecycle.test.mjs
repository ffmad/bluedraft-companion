import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three/webgpu";
import { ref } from "vue";
import { useProjectLook } from "../src/shaders/projectLook.ts";
import { StageFinishes } from "../packages/viewer/stageFinishes.ts";
import { surfaceResolver } from "../packages/viewer/finish.ts";

test("surfaceResolver routes BakedPBR atlas parts and strictly avoids unnamed, raw/clay, optical, fur, capture, and authored extras", () => {
  const hints = {
    chair_seat: "nap",
    chair_backrest: "nap",
    table_top: "stone",
    chair_leg_fr: "metal",
    ceramic_cup: "glaze",
    matcha_foam: "foam",
    bad_domain: "vapor",
    proto_test: "toString",
  };
  const resolve = surfaceResolver(hints);
  const geo = new THREE.BoxGeometry();
  const map = new THREE.Texture();
  const orm = new THREE.Texture();

  // Valid textured BakedPBR atlas -> matches exact mesh name
  const bakedAtlas = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm, metalnessMap: orm });
  const seat = new THREE.Mesh(geo, bakedAtlas);
  seat.name = "chair_seat";
  assert.deepEqual(resolve(seat, bakedAtlas), { effect: "nap" });

  // Non-surface domain / invalid value -> rejected
  const badDomain = new THREE.Mesh(geo, bakedAtlas);
  badDomain.name = "bad_domain";
  assert.equal(resolve(badDomain, bakedAtlas), undefined);

  // Unnamed raw material ("") -> MUST NOT receive baked atlas hints
  const unnamedRaw = new THREE.MeshStandardMaterial({ name: "", map, roughnessMap: orm });
  assert.equal(resolve(seat, unnamedRaw), undefined);

  // Untextured clay/neutral material -> MUST NOT receive baked atlas hints
  const untexturedBaked = new THREE.MeshStandardMaterial({ name: "BakedPBR" });
  assert.equal(resolve(seat, untexturedBaked), undefined);
  const neutralClay = new THREE.MeshStandardMaterial({ name: "neutral" });
  assert.equal(resolve(seat, neutralClay), undefined);

  // Authored material name -> MUST NOT be overridden
  const authored = new THREE.MeshStandardMaterial({ name: "WalnutWood", map, roughnessMap: orm });
  assert.equal(resolve(seat, authored), undefined);

  // Optical transparent / emissive / cutout material -> MUST NOT receive hints
  const glass = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm, transparent: true, opacity: 0.5 });
  assert.equal(resolve(seat, glass), undefined);
  const cutout = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm, alphaTest: 0.5 });
  assert.equal(resolve(seat, cutout), undefined);
  const emissive = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm, emissive: 0x00ff00, emissiveIntensity: 1 });
  assert.equal(resolve(seat, emissive), undefined);

  // Fur / fur-card / capture inferred roughness / authored bluedraftShader extras -> MUST NOT receive hints
  const fur = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm });
  fur.userData.bdFur = { version: 1 };
  assert.equal(resolve(seat, fur), undefined);

  const inferred = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm });
  inferred.userData.roughness = "inferred";
  assert.equal(resolve(seat, inferred), undefined);

  const authoredExtra = new THREE.MeshStandardMaterial({ name: "BakedPBR", map, roughnessMap: orm });
  authoredExtra.userData.bluedraftShader = "off";
  assert.equal(resolve(seat, authoredExtra), undefined);

  const meshExtra = new THREE.Mesh(geo, bakedAtlas);
  meshExtra.name = "chair_seat";
  meshExtra.userData.bluedraftShader = "timber";
  assert.equal(resolve(meshExtra, bakedAtlas), undefined);

  // Simulate unrelated parts sharing one baked PBR material.
  const gltf = { meshes: [...Object.keys(hints).slice(0,6),"table_base","chair_glide_fr"].map(name=>({name})) };
  const root = new THREE.Group();
  const byName = new Map();
  for (const m of gltf.meshes) {
    const mesh = new THREE.Mesh(geo, bakedAtlas);
    mesh.name = m.name;
    root.add(mesh);
    byName.set(m.name, mesh);
  }
  const finishes = new StageFinishes();
  finishes.mount(root, resolve);
  assert.deepEqual(finishes.plan.map((p) => p.id), ["glaze", "foam", "nap", "metal", "stone"]);
  assert.equal(byName.get("table_base").material, bakedAtlas);
  assert.equal(byName.get("chair_glide_fr").material, bakedAtlas);
  finishes.dispose();
  for (const m of byName.values()) assert.equal(m.material, bakedAtlas);

  map.dispose(); orm.dispose(); geo.dispose();
  for (const m of [bakedAtlas, unnamedRaw, untexturedBaked, neutralClay, authored, glass, cutout, emissive, fur, inferred, authoredExtra]) m.dispose();
});

test("useProjectLook recovers from same-revision 409 corruption AND Home->reopen with open ref", async () => {
  const origFetch = globalThis.fetch;
  const cache = new Map();
  const m1 = { id: "matcha-atelier", look: { version: 1, enabled: true, gains: { glaze: 0.9 } }, lookRevision: "rev-A" };
  cache.set("matcha-atelier", m1);
  const active = ref(m1);
  const isOpen = ref(true);
  const { settings, status, canSave, preview, commit } = useProjectLook(active, cache, isOpen);

  try {
    // 1. Corrupt file on disk -> 409 while client still holds rev-A
    globalThis.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: "The project look is invalid or unsupported. The file was left unchanged." }),
    });
    preview({ enabled: false, gains: { glaze: 0.9 } });
    await commit();
    assert.match(status.value, /invalid or unsupported/);

    // 2. Disk recovers back to the EXACT SAME revision rev-A!
    const mRecoveredSameRev = { id: "matcha-atelier", look: { version: 1, enabled: true, gains: { glaze: 0.9 } }, lookRevision: "rev-A" };
    cache.set("matcha-atelier", mRecoveredSameRev);
    active.value = mRecoveredSameRev;
    assert.equal(status.value, "Updated on disk · Save look to apply");
    assert.equal(canSave.value, true);

    // 3. Save succeeds with 200 OK
    globalThis.fetch = async (_u, init) => ({
      ok: true,
      status: 200,
      json: async () => ({ look: JSON.parse(init.body).look, lookRevision: "rev-B" }),
    });
    await commit();
    assert.equal(status.value, "Saved in project");
    assert.equal(canSave.value, false);

    // 4. Trigger 409, navigate Home (isOpen = false while active.value stays matcha-atelier!), then re-open
    globalThis.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: "The project look changed." }),
    });
    preview({ enabled: true, gains: { glaze: 0.2 } });
    await commit();
    assert.match(status.value, /changed/);

    isOpen.value = false; // User navigates to Home
    const mDisk = { id: "matcha-atelier", look: { version: 1, enabled: true, gains: { glaze: 0.85 } }, lookRevision: "rev-C" };
    cache.set("matcha-atelier", mDisk);
    active.value = mDisk;
    isOpen.value = true; // User re-opens Matcha Atelier!
    assert.equal(status.value, "Saved in project");
    assert.equal(canSave.value, false);
    assert.equal(settings.value.gains.glaze, 0.85);
  } finally {
    globalThis.fetch = origFetch;
  }
});
