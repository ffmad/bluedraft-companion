import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { createPhotoEncoder, dimension, featureSpace } from "../server/visual-encoder.mjs";

test("photo helper only remembers a verified fallback across idle shutdowns", {
  skip: process.platform === "win32" || process.execPath.includes(" "),
}, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bd-device-test-"));
  const binary = path.join(dir, "fake.mjs");
  const log = path.join(dir, "starts");
  const encoder = createPhotoEncoder({ binary, idleMs: 5 });
  t.after(async () => {
    encoder.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const unit = Buffer.alloc(dimension * 4);
  unit.writeFloatLE(1);
  await fs.writeFile(binary, [
    "#!" + process.execPath,
    'import fs from "node:fs";',
    'import readline from "node:readline";',
    'const log = ' + JSON.stringify(log) + ';',
    'fs.appendFileSync(log, (process.env.BD_FEATURE_BACKEND || "default") + "\\n");',
    'for await (const line of readline.createInterface({input:process.stdin})) {',
    '  const {id,path} = JSON.parse(line);',
    '  const i = fs.readFileSync(path)[11];',
    '  const featureBackend = ["cpu_fallback","metal_fallback","system","invalid"][i];',
    '  const vector = i === 0 ? "broken" : ' + JSON.stringify(unit.toString("base64")) + ';',
    '  console.log(JSON.stringify({id,featureBackend,ok:true,space:' + JSON.stringify(featureSpace) + ',',
    '    dimensions:' + dimension + ',width:1,height:1,features:[{kind:"whole",box:[0,0,1,1],vector}]}));',
    '}',
  ].join("\n"), { mode: 0o700 });
  function encode(i) {
    const photo = Buffer.alloc(12);
    photo.write("\xff\xd8\xff", "latin1");
    photo[11] = i;
    return encoder.encode(photo, { raster: false });
  }
  await assert.rejects(encode(0), /incompatible features/);
  for (const i of [1, 2, 3, 2]) {
    await sleep(20);
    await encode(i);
  }
  assert.deepEqual((await fs.readFile(log, "utf8")).trim().split("\n"),
    ["default", "default", "metal_fallback", "default", "default"]);
});
