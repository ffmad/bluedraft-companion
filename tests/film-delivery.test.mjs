import { test } from "node:test";
import assert from "node:assert/strict";
import { optionsForFilm, playbackStats } from "../server/film-delivery.mjs";

test("film delivery uses loopback and distinct playback and export options", () => {
  const forRun = (values) => optionsForFilm("verify", "project_A", values);
  const forExport = (values) => optionsForFilm("export", "project_A", values);
  assert.equal(forRun({ port: "4190" }).origin, "http://127.0.0.1:4190");
  assert.equal(forRun({}).width, 1920);
  assert.equal(forExport({ out: "dir" }).width, 1080);
  assert.equal(forExport({ out: "dir", model: true }).model, true);
  assert.throws(() => forRun({ model: true }));
  assert.equal(forExport({ out: "dir", ratio: "9:16" }).height, 1856);
  assert.throws(() => optionsForFilm("verify", "../../asset", {}));
  assert.throws(() => forExport({}));
  for (const values of [
    { port: "evil.example" },
    { limit: "nan" },
    { port: 65536 },
    { ratio: "1:1" },
    { replay: true },
    { out: "x" },
    { variant: "" },
  ]) {
    assert.throws(() => forRun(values));
  }
});
test("playback measurement includes native preparation and reports visible frame gaps", () => {
  const samples = [
    [0, 4730],
    [0.016, 4746],
    [0.034, 4764],
    [32, 36730],
  ];
  assert.throws(() => playbackStats({ first: 4730, samples }));
  const metrics = playbackStats({ first: 4730, done: 36730, samples });
  assert.equal(metrics.click_to_end_ms, 36730);
  assert.equal(metrics.median_ms, 18);
  assert.equal(metrics.longest_gap_ms, 31966);
  assert.equal(metrics.gaps_over_50_ms, 1);
  assert.equal(metrics.playback_ms, 32000);
  assert.throws(() =>
    playbackStats({
      first: 4730,
      done: 14230,
      samples: [
        [1, 4730],
        [20, 14100],
        [32, 14230],
      ],
    }),
  );
  assert.throws(() =>
    playbackStats({
      first: 1,
      done: 32100,
      samples: [
        [0, 1],
        [12, 12000],
        [0, 12101],
        [32, 32100],
      ],
    }),
  );
});
