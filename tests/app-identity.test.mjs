import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("Bluedraft has the same name on install, launch and home", () => {
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  assert.equal(manifest.id, "/");
  assert.equal(manifest.name, "Bluedraft");
  assert.equal(manifest.short_name, manifest.name);
  const index = read("index.html");
  assert.ok(index.includes("<title>Bluedraft</title>"));
  for (const key of ["application-name", "apple-mobile-web-app-title"])
    assert.ok(index.includes('name="' + key + '" content="Bluedraft"'));
  assert.match(read("public/sw.js"), /Bluedraft is offline/);
  assert.match(read("src/components/QuickCreate.vue"), /Bluedraft<\/strong>/);
  const mac = read("native/mac/build.mjs");
  assert.ok(mac.includes('const name="Bluedraft"'));
  assert.ok(mac.includes('CFBundleIdentifier:"studio.bluedraft.companion.mac"'));
  assert.ok(mac.includes('CFBundleExecutable:name'));
  assert.ok(read("native/mac/Start.html").includes("Drag Bluedraft to Applications"));
  const native = read("native/mac/Companion.swift");
  assert.ok(native.includes('window.title = "Bluedraft"'));
  assert.ok(native.includes('kSecAttrService as String: "studio.bluedraft.companion.mac"'));
});

