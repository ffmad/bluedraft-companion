import test from "node:test";
import assert from "node:assert/strict";
import { starter, weatherOnly } from "../src/environment/document.ts";
import { localAddress, readLandmark, matchesLook, takeName } from "../src/environment/landmarks.ts";
test("different lighting and route takes keep distinct file names at one camera", () => {
  const blue = takeName("High country", "Road", "Blue hour");
  assert.equal(blue, "high-country-road-blue-hour");
  assert.notEqual(blue, takeName("High country", "Road", "Cold rain"));
  assert.equal(takeName("High country", "Road", undefined), "high-country-road");
  const cab = { seat: "cab", at: 140.05 };
  const sample = (r) => takeName("Site".repeat(100), "A / B", "../Moon", r);
  assert.match(sample(cab), /^[a-z0-9-]+-cab-140p05m$/);
  assert.notEqual(sample(cab), sample({ ...cab, at: 140 }));
  assert.notEqual(sample(cab), sample({ ...cab, seat: "side" }));
});

test("local links use explicit named presets, never arbitrary geometry or request parameters", () => {
  const stage = starter("range").stage;
  stage.views[0].label = "Gate + & # / δ";
  stage.looks = [{ label: "A & B", climate: weatherOnly(stage.climate) }];
  const target = {
    camera: stage.views[0].label,
    look: matchesLook(stage),
    ride: { seat: "cab", at: 13.783, speed: 16, sync: true },
  };
  assert.equal(target.look, "A & B");
  const url = new URL(
    localAddress("http://localhost:4321/sub/?token=private&view=film#ignored", "local-example", "space-x", target),
  );
  assert.equal(url.search, "?space=space-x&tab=environments&world=local-example");
  assert.equal(url.pathname, "/sub/");
  assert.equal(url.href.includes("private"), false);
  assert.deepEqual(readLandmark(stage, url.hash), target);
  stage.climate.hour = stage.climate.hour === 17 ? 18 : 17;
  assert.equal(matchesLook(stage), undefined);
  assert.deepEqual(readLandmark(stage, "#camera=fake&look=fake&asset=file:///fake&seat=cab&at=-1"), {});
  assert.deepEqual(readLandmark(stage, "#seat=other&at=5"), {});
  assert.deepEqual(readLandmark(stage, "#seat=cab&at=Infinity"), {});
  assert.equal(readLandmark(stage, "#seat=side&at=30&speed=88").ride.speed, 8);
  assert.equal(readLandmark(stage, "#seat=side&at=30&speed=88").ride.sync, false);
  assert.equal(
    readLandmark(stage, "#camera=" + encodeURIComponent(stage.views[0].label)).camera,
    stage.views[0].label,
  );
});
