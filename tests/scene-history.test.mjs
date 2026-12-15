import { test } from "node:test";
import assert from "node:assert/strict";
import { stepHistory, savePrevious, emptyHistory } from "../src/scene/history.ts";
test("undo and redo restore each document and frame in order and do not consume failed loads", () => {
  let h = emptyHistory();
  const seq = [0, 2, 9, 20].map((frame, i) => ({ frame, doc: { sources: i === 2 ? ["a", "b"] : ["a"] } }));
  for (let i = 0; i < 3; i++) h = savePrevious(h, seq[i], "", i);
  assert.equal(stepHistory(h, seq[3], true), undefined);
  for (let i = 3; i > 0; i--) {
    const first = stepHistory(h, seq[i], false);
    const second = stepHistory(h, seq[i], false);
    assert.deepEqual(first, second);
    assert.equal(second.next, seq[i - 1]);
    h = second.history;
  }
  assert.equal(stepHistory(h, seq[0], false), undefined);
  for (let i = 0; i < 3; i++) {
    const redo = stepHistory(h, seq[i], true);
    assert.equal(redo.next, seq[i + 1]);
    h = redo.history;
  }
  assert.equal(h.future.length, 0);
  assert.equal(h.past.length, 3);
});
test("one slider drag coalesces; a new branch drops redo and bounds memory", () => {
  let h = savePrevious(emptyHistory(), 0, "aim", 200);
  h = savePrevious(h, 1, "aim", 690);
  h = savePrevious(h, 2, "aim", 1800);
  assert.deepEqual(h.past, [0, 2]);
  h = stepHistory(h, 3, false).history;
  assert.deepEqual(h.future, [3]);
  h = savePrevious(h, 2, "aim", 1850);
  assert.deepEqual(h.future, []);
  assert.deepEqual(h.past, [0, 2]);
  for (let i = 0; i < 500; i++) h = savePrevious(h, i, "", i * 100);
  assert.equal(h.past.length, 64);
  assert.equal(h.past[0], 436);
});
