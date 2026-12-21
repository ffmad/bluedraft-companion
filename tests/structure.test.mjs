import test from "node:test";
import assert from "node:assert/strict";
import { proposeGaps } from "../server/structure-gaps.mjs";
function maskIoU(pred, gtMask) {
  let inter = 0;
  let uni = 0;
  for (let i = 0; i < pred.length; i++) {
    const p = pred[i] > 127;
    const g = gtMask[i] > 127;
    if (p && g) inter++;
    if (p || g) uni++;
  }
  return uni > 0 ? inter / uni : 0;
}

function assertValidResultShape(res, w, h) {
  assert.ok(res && typeof res === "object");
  assert.ok(res.mask instanceof Uint8Array);
  assert.equal(res.mask.length, w * h);
  for (let i = 0; i < res.mask.length; i++) {
    assert.ok(res.mask[i] === 0 || res.mask[i] === 255, `Non-binary mask value ${res.mask[i]} at ${i}`);
  }
  assert.equal(typeof res.confidence, "number");
  assert.ok(res.confidence >= 0 && res.confidence <= 1);
  assert.ok(res.evidence && typeof res.evidence === "object");
  for (const [k, v] of Object.entries(res.evidence)) {
    assert.equal(typeof v, "number", `Evidence key ${k} must be plain numeric`);
    assert.ok(Number.isFinite(v), `Evidence key ${k} must be finite`);
  }
}

// Synthetic RGB image builder: bgFn(x,y) -> [r,g,b], fgFn(x,y) -> null | [r,g,b]
function makeSynthetic(w, h, bgFn, fgFn) {
  const rgb = new Uint8Array(w * h * 3);
  const gt = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const fg = fgFn(x, y);
      const col = fg || bgFn(x, y);
      rgb[i * 3] = Math.max(0, Math.min(255, Math.round(col[0])));
      rgb[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(col[1])));
      rgb[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(col[2])));
      if (fg) gt[i] = 255;
    }
  }
  return { rgb, gt };
}

test("1. Input validation, bounds (48..512), determinism, and zero mutation", () => {
  assert.equal(proposeGaps(null, 64, 64), null);
  assert.equal(proposeGaps(new Uint8Array(10), 64, 64), null);
  assert.equal(proposeGaps(new Uint8Array(47 * 47 * 3), 47, 47), null);
  assert.equal(proposeGaps(new Uint8Array(513 * 64 * 3), 513, 64), null);
  assert.equal(proposeGaps(new Uint8Array(64 * 513 * 3), 64, 513), null);
  assert.equal(proposeGaps(new Uint8Array(64 * 64 * 3), 64.5, 64), null);

  // Valid non-square arch at 96x64 + determinism + immutability check
  const { rgb, gt } = makeSynthetic(
    96,
    64,
    (x, y) => {
      // Shaded neutral studio floor with subtle gradient
      const v = 225 - Math.round((y / 64) * 18);
      if (x >= 26 && x <= 70 && y >= 48 && y <= 53) return [v * 0.65, v * 0.65, v * 0.65]; // contact shadow bridge
      return [v, v, v];
    },
    (x, y) => {
      const topBar = x >= 18 && x <= 78 && y >= 12 && y <= 28;
      const leftLeg = x >= 18 && x <= 30 && y >= 28 && y <= 52;
      const rightLeg = x >= 66 && x <= 78 && y >= 28 && y <= 52;
      return topBar || leftLeg || rightLeg ? [175, 72, 48] : null;
    },
  );
  const copy = new Uint8Array(rgb);
  const r1 = proposeGaps(rgb, 96, 64);
  const r2 = proposeGaps(rgb, 96, 64);
  assert.deepEqual(rgb, copy, "proposeGaps must never mutate input rgb");
  assertValidResultShape(r1, 96, 64);
  assert.deepEqual(r1.mask, r2.mask, "must be bit-deterministic");
  assert.deepEqual(r1.evidence, r2.evidence);
  assert.ok(maskIoU(r1.mask, gt) >= 0.94, `Expected high IoU on 96x64 arch, got ${maskIoU(r1.mask, gt)}`);
});

test("2. Non-blue synthetic positives: neutral white arch + shadow bridge, sage green sideways C-bracket, cream mug handle, dark charcoal ring, 3-leg twin bay, 512px", () => {
  // 2A. Terracotta arch on neutral off-white studio backdrop with dark contact shadow sealing mouth
  {
    const { rgb, gt } = makeSynthetic(
      256,
      256,
      (x, y) => {
        const bg = 234 - Math.round((y / 256) * 16);
        // Dark neutral shadow bridge across bottom between legs
        if (x >= 72 && x <= 184 && y >= 198 && y <= 212) return [bg * 0.58, bg * 0.58, bg * 0.58];
        return [bg, bg, bg];
      },
      (x, y) => {
        const top = x >= 44 && x <= 212 && y >= 54 && y <= 110;
        const lLeg = x >= 44 && x <= 76 && y >= 110 && y <= 208;
        const rLeg = x >= 180 && x <= 212 && y >= 110 && y <= 208;
        return top || lLeg || rLeg ? [168, 74, 46] : null;
      },
    );
    const res = proposeGaps(rgb, 256, 256);
    assertValidResultShape(res, 256, 256);
    assert.equal(res.evidence.chromaticBackdrop, 0);
    assert.ok(maskIoU(res.mask, gt) >= 0.97, `Neutral arch IoU=${maskIoU(res.mask, gt)}`);
  }

  // 2B. Sideways U-bracket (vertical top/bottom separated projections) on sage-green gradient backdrop
  {
    const { rgb, gt } = makeSynthetic(
      256,
      256,
      (x, y) => {
        const g = 152 + Math.round((y / 256) * 28);
        const r = 98 + Math.round((x / 256) * 14);
        const b = 104 + Math.round((y / 256) * 12);
        // Shaded vertical mouth bridge on right side
        if (x >= 188 && x <= 202 && y >= 82 && y <= 174) return [r * 0.55, g * 0.55, b * 0.55];
        return [r, g, b];
      },
      (x, y) => {
        const spine = x >= 46 && x <= 96 && y >= 48 && y <= 208;
        const upperArm = x >= 96 && x <= 204 && y >= 48 && y <= 84;
        const lowerArm = x >= 96 && x <= 204 && y >= 172 && y <= 208;
        return spine || upperArm || lowerArm ? [52, 46, 60] : null;
      },
    );
    const res = proposeGaps(rgb, 256, 256);
    assertValidResultShape(res, 256, 256);
    assert.ok(maskIoU(res.mask, gt) >= 0.97, `Green sideways U-bracket IoU=${maskIoU(res.mask, gt)}`);
  }

  // 2C. Ceramic mug with protruding handle loop on warm cream backdrop
  {
    const { rgb, gt } = makeSynthetic(
      256,
      256,
      (_x, y) => [224, 212, 186 - Math.round((y / 256) * 10)],
      (x, y) => {
        const body = x >= 48 && x <= 162 && y >= 58 && y <= 198;
        const dx = x - 162;
        const dy = y - 128;
        const r2 = dx * dx + dy * dy;
        const handle = x >= 162 && r2 <= 44 * 44 && r2 >= 28 * 28;
        return body || handle ? [68, 92, 128] : null;
      },
    );
    const res = proposeGaps(rgb, 256, 256);
    assertValidResultShape(res, 256, 256);
    assert.ok(res.evidence.enclosedOpeningCount >= 1);
    assert.ok(maskIoU(res.mask, gt) >= 0.97, `Cream mug handle IoU=${maskIoU(res.mask, gt)}`);
  }

  // 2D. Bright brass hollow ring on dark charcoal neutral backdrop
  {
    const { rgb, gt } = makeSynthetic(
      256,
      256,
      () => [34, 35, 38],
      (x, y) => {
        const dx = x - 128;
        const dy = y - 128;
        const r2 = dx * dx + dy * dy;
        return r2 <= 74 * 74 && r2 >= 46 * 46 ? [214, 174, 72] : null;
      },
    );
    const res = proposeGaps(rgb, 256, 256);
    assertValidResultShape(res, 256, 256);
    assert.ok(res.evidence.enclosedOpeningCount >= 1);
    assert.ok(maskIoU(res.mask, gt) >= 0.98, `Dark charcoal ring IoU=${maskIoU(res.mask, gt)}`);
  }

  // 2E. Three-leg stand (TWO separate exterior bays) at max long axis 512x320
  {
    const { rgb, gt } = makeSynthetic(
      512,
      320,
      (_x, y) => [175, 130, 92 + Math.round((y / 320) * 16)],
      (x, y) => {
        const deck = x >= 70 && x <= 442 && y >= 56 && y <= 122;
        const l1 = x >= 70 && x <= 116 && y >= 122 && y <= 272;
        const l2 = x >= 232 && x <= 280 && y >= 122 && y <= 272;
        const l3 = x >= 396 && x <= 442 && y >= 122 && y <= 272;
        return deck || l1 || l2 || l3 ? [42, 62, 118] : null;
      },
    );
    const res = proposeGaps(rgb, 512, 320);
    assertValidResultShape(res, 512, 320);
    assert.ok(res.evidence.gapCount >= 2, `Expected >=2 bays on 3-leg stand, got ${res.evidence.gapCount}`);
    assert.ok(maskIoU(res.mask, gt) >= 0.97, `512x320 3-leg stand IoU=${maskIoU(res.mask, gt)}`);
  }
});

test("3. Safety controls: cast shadow under solid, interior artwork/decals, low contrast, border cutoff, cluttered backdrop, multi-object, severance trap", () => {
  // 3A. Solid sphere with dark ground shadow underneath (chromatic AND neutral backdrops)
  for (const bg of [
    [70, 110, 185],
    [225, 225, 225],
  ]) {
    const { rgb } = makeSynthetic(
      256,
      256,
      (x, y) => {
        const sdx = (x - 128) / 72;
        const sdy = (y - 196) / 14;
        if (sdx * sdx + sdy * sdy <= 1) return [bg[0] * 0.45, bg[1] * 0.45, bg[2] * 0.45];
        return bg;
      },
      (x, y) => {
        const dx = x - 128;
        const dy = y - 124;
        return dx * dx + dy * dy <= 70 * 70 ? [196, 86, 54] : null;
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Solid sphere + cast shadow must return null (bg=${bg}), got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }

  // 3B. Artwork inside a solid straight-walled box (dark playing card + background-colored painted circle inside body!)
  {
    const { rgb } = makeSynthetic(
      256,
      256,
      () => [72, 108, 188],
      (x, y) => {
        if (x < 52 || x > 204 || y < 52 || y > 204) return null;
        // High-contrast red/black decal + a background-colored circle painted near the right wall (flat wall, NOT protruding handle!)
        if ((x - 102) ** 2 + (y - 128) ** 2 <= 22 * 22) return [180, 32, 32];
        if ((x - 178) ** 2 + (y - 128) ** 2 <= 18 * 18) return [72, 108, 188]; // painted backdrop-colored dot!
        return [238, 236, 232];
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Background-colored artwork inside a straight-walled solid must return null, got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }

  // 3C. Low-contrast arch (only +12 RGB difference from background)
  {
    const { rgb } = makeSynthetic(
      256,
      256,
      () => [130, 132, 135],
      (x, y) => {
        const top = x >= 44 && x <= 212 && y >= 54 && y <= 110;
        const lLeg = x >= 44 && x <= 76 && y >= 110 && y <= 208;
        const rLeg = x >= 180 && x <= 212 && y >= 110 && y <= 208;
        return top || lLeg || rLeg ? [142, 143, 145] : null;
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Low-contrast subject must return null, got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }

  // 3D. Clipped cutoff arch touching bottom frame border
  {
    const { rgb } = makeSynthetic(
      256,
      256,
      () => [75, 115, 185],
      (x, y) => {
        const top = x >= 44 && x <= 212 && y >= 74 && y <= 130;
        const lLeg = x >= 44 && x <= 78 && y >= 130 && y <= 255;
        const rLeg = x >= 178 && x <= 212 && y >= 130 && y <= 255;
        return top || lLeg || rLeg ? [210, 140, 50] : null;
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Border-clipped subject must return null, got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }

  // 3E. Cluttered high-frequency background behind a clear arch
  {
    const { rgb } = makeSynthetic(
      256,
      256,
      (x, y) => [
        ((x * 37 + y * 17) % 210) + 20,
        ((x * 13 + y * 53) % 210) + 20,
        ((x * 29 + y * 11) % 210) + 20,
      ],
      (x, y) => {
        const top = x >= 44 && x <= 212 && y >= 54 && y <= 110;
        const lLeg = x >= 44 && x <= 76 && y >= 110 && y <= 208;
        const rLeg = x >= 180 && x <= 212 && y >= 110 && y <= 208;
        return top || lLeg || rLeg ? [230, 220, 200] : null;
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Cluttered background must return null, got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }

  // 3F. Two separate large solid blocks (multi-object clutter)
  {
    const { rgb } = makeSynthetic(
      256,
      256,
      () => [225, 225, 225],
      (x, y) => {
        const a = x >= 30 && x <= 110 && y >= 70 && y <= 190;
        const b = x >= 146 && x <= 226 && y >= 70 && y <= 190;
        return a || b ? [70, 55, 45] : null;
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Multi-object scene must return null, got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }

  // 3G. Severance trap: solid box with a vertical stripe of background color cutting completely across
  {
    const { rgb } = makeSynthetic(
      256,
      256,
      () => [82, 120, 190],
      (x, y) => {
        if (x < 52 || x > 204 || y < 60 || y > 196) return null;
        if (x >= 120 && x <= 136) return [82, 120, 190]; // splits box into two halves
        return [215, 165, 65];
      },
    );
    const r = proposeGaps(rgb, 256, 256);
    assert.equal(
      r === null,
      true,
      `Severance stripe must return null, got ${r ? JSON.stringify(r.evidence) : null}`,
    );
  }
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DesignBrain } from "@bluedraft/brain/brain.mjs";
import { structureSession, structureCommand } from "../server/structure.mjs";
import { isolateContrast } from "../server/structure-matte.mjs";
import { estimate } from "../server/structure-field.mjs";
import { createHash } from "node:crypto";
import { lateralOverlap } from "../server/structure-evidence.mjs";
import { runCapture } from "../server/reconstruct.mjs";

test("untrusted photos cannot request a local lookup through options", async () => {
  const source = await fs.readFile(new URL("../server/reconstruct.mjs", import.meta.url), "utf8");
  assert.ok(!/options\.structure\b/.test(source));
  assert.throws(() => lateralOverlap(Buffer.from("not-a-mesh"), {}));
  assert.equal(isolateContrast(new Uint8Array(3 * 80 * 80), 80, 80), undefined);
  const pixels = Buffer.alloc(512 * 512 * 3, 127);
  const field = estimate(pixels, { ratio: 0.3, sections: Array(10).fill(1) });
  assert.equal(field.subarray(0, 4).toString(), "BDV1");
  assert.ok(field.subarray(5, 37).equals(createHash("sha256").update(pixels).digest()));
  assert.throws(() => estimate(pixels, { ratio: NaN, sections: Array(10).fill(1) }));
});
test("owner controls require scope and a fresh output", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-structure-"));
  const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
  t.after(async () => {
    brain.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const flag = (list, key) => (list.includes(key) ? list[list.indexOf(key) + 1] : undefined);
  await assert.rejects(structureCommand(brain, ["learn"], flag), /scope/);
  const args = ["forget", "--scope", "private", "--project", "shop"];
  assert.deepEqual(await structureCommand(brain, args, flag), { removed: 0 });
  await assert.rejects(
    structureCommand(brain, ["forget", "--scope", "global", "--project", "shop"], flag),
    /private scope/,
  );
});
test(
  "real solver honors supplied thickness and refuses reuse of a capture directory",
  { skip: !process.env.BLUEDRAFT_BIN },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bd-structure-"));
    const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
    const state = process.env.BLUEDRAFT_DEPTH;
    process.env.BLUEDRAFT_DEPTH = "off";
    t.after(async () => {
      if (state === undefined) delete process.env.BLUEDRAFT_DEPTH;
      else process.env.BLUEDRAFT_DEPTH = state;
      brain.close();
      await fs.rm(root, { recursive: true, force: true });
    });
    const session = await structureSession(brain, { scope: "private", spaceProject: "study" });
    const dir = path.join(root, "model");
    await fs.mkdir(dir);
    await assert.rejects(session.capture(dir, "unused", {}), { code: "EEXIST" });
    const { createRequire } = await import("node:module");
    const local = createRequire(import.meta.url);
    const sharp = createRequire(
      createRequire(local.resolve("@gltf-transform/functions")).resolve("ndarray-pixels"),
    )("sharp");
    const primary = path.join(root, "sample.png");
    const { rgb } = makeSynthetic(
      96,
      96,
      () => [255, 255, 255],
      (x, y) => (x > 24 && x < 72 && y > 12 && y < 84 ? [80, 35, 65] : null),
    );
    await sharp(rgb, { raw: { width: 96, height: 96, channels: 3 } })
      .png()
      .toFile(primary);
    const result = await runCapture({
      primary,
      dir,
      options: { kind: "object", thickness: 0.8 },
      structure: () => assert.fail("manual override"),
    });
    assert.ok(Math.abs(result.photo.thickness - 0.8) < 1e-5);
    const built = await session.capture(path.join(root, "clean"), primary, {});
    assert.equal(built.structure.applied, false);
    assert.equal(built.structure.cut, false);
    assert.deepEqual(session.status().unavailable, { examples: 0, outcomes: [] });
  },
);

test("contrast rescue abstains on either axis of a pinched link", () => {
  for (const transpose of [true, false]) {
    function sample(neck) {
      const { rgb } = makeSynthetic(
        112,
        112,
        () => [12, 12, 12],
        (x, y) => {
          const [u, v] = transpose ? [y, x] : [x, y];
          const width = v >= 48 && v <= 64 ? neck : 38;
          return v > 10 && v < 102 && Math.abs(u - 56) < width ? [172, 87, 73] : null;
        },
      );
      return isolateContrast(rgb, 112, 112);
    }
    assert.equal(sample(4), undefined);
    assert.ok(sample(36)?.mask);
  }
});
