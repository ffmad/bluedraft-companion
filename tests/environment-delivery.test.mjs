import { test } from "node:test";
import assert from "node:assert/strict";
import { environmentOptions, exportEnvironment, inspectSet } from "../server/environment-delivery.mjs";
import { zipSync } from "three/examples/jsm/libs/fflate.module.js";
import os from "node:os";

const plan = (...args) => environmentOptions(["export", "example", "--out", os.tmpdir(), ...args]);
test("environment export accepts only loopback projects, known seats, speeds and positive stations", () => {
  const a = plan(
    "--seat",
    "side",
    "--at",
    "2.45",
    "--speed",
    "5",
    "--sync",
    "--camera",
    "Path #2",
    "--look",
    "Sun & cloud",
    "--split",
  );
  assert.equal(
    a.url,
    "http://127.0.0.1:4177/?section=environments&world=example#camera=Path+%232&look=Sun+%26+cloud&seat=side&at=2.45&speed=5&sync=1",
  );
  assert.equal(a.split, true);
  for (const v of [
    ["--seat", "cab"],
    ["--at", "23"],
    ["--seat", "side", "--at", "Infinity"],
    ["--seat", "cab", "--at", "0", "--speed", "2000"],
    ["--port", "-1"],
    ["--port", "80000"],
    ["--look", ""],
    ["--host", "example.com"],
  ])
    assert.throws(() => plan(...v));
  assert.throws(() => environmentOptions(["export", "../demo", "--out", "x"]));
  assert.throws(() => environmentOptions(["export", "example"]));
});
test("existing output is rejected before launching a browser or contacting a server", async () => {
  await assert.rejects(() => exportEnvironment(plan()), /Already exists/);
});
test("an incomplete or unexpected set cannot be extracted to disk", () => {
  assert.throws(() => inspectSet(plan(), zipSync({ "site.glb": new Uint8Array(6) }), null), /Incomplete/);
  assert.throws(() => inspectSet(plan(), zipSync({ "outside.glb": new Uint8Array(6) }), null), /Unexpected/);
});
