import test from "node:test";
import assert from "node:assert/strict";
import { command, findCommands, isFind } from "../packages/viewer/finder.ts";
const opts = [
  command("Cadre supérieur", "cube", () => {}, "panel_TOP"),
  command("Cadre", "cube", () => {}),
  command("訪問", "orbit", () => {}, "日本語"),
  command("Animate · Left platter", "joint", () => {}, "platter_left"),
];
test("Action search ranks labels over metadata, ignores accents and keeps input order on ties", () => {
  assert.deepEqual(findCommands(opts, "cadre"), [opts[1], opts[0]]);
  assert.deepEqual(findCommands(opts, "SUPÉRIEUR cadre"), [opts[0]]);
  assert.deepEqual(findCommands(opts, "top panel"), [opts[0]]);
  assert.deepEqual(findCommands(opts, "日本"), [opts[2]]);
  assert.deepEqual(findCommands(opts, "platter_left ani"), [opts[3]]);
  assert.deepEqual(findCommands(opts, "  "), opts);
  assert.deepEqual(findCommands(opts, "any other"), []);
});
test("Search only claims the modified K shortcut", () => {
  assert.equal(isFind({ key: "K", metaKey: true }), true);
  assert.equal(isFind({ key: "k", ctrlKey: true }), true);
  assert.equal(isFind({ key: "k", metaKey: true, shiftKey: true }), false);
  assert.equal(isFind({ key: "k" }), false);
});
