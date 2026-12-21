import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createDecision, evaluateNoulChecklist, toTriState } from "../server/decision-client.mjs";
import {
  runRepairRouterGate,
  runSpatialTriageGate,
  runStage1SheetGate,
  runStage3ClayGate,
  runStage5VisualQaGate,
} from "../server/decision-gates.mjs";

// Minimal valid 1x1 PNG bytes for multimodal payload tests
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
  "base64",
);

async function withMockDecisionServer(handler, fn) {
  const received = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    received.push({ url: req.url, headers: req.headers, body });
    const out = await handler(body, req);
    res.writeHead(out.status || 200, { "content-type": "application/json" });
    res.end(JSON.stringify(out.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn({ baseUrl, received });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("decision client skips cleanly offline with zero network calls when API key is absent", async () => {
  const res = await createDecision({
    apiKey: "",
    input: "hello",
    questions: { ok: { type: "noul", instructions: "ok?" } },
  });
  assert.equal(res.status, "skipped");
  assert.equal(toTriState(0.91), "yes");
  assert.equal(toTriState(0.09), "no");
  assert.equal(toTriState(0.52), "unknown");
});

test("Stage 1, Stage 3, Stage 5, Spatial privacy-lock, and Router gates serialize valid v1beta payloads", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bd-decision-test-"));
  await fs.mkdir(path.join(tmp, "refs"), { recursive: true });
  await fs.mkdir(path.join(tmp, "renders"), { recursive: true });
  await fs.mkdir(path.join(tmp, "checks"), { recursive: true });
  for (const rel of [
    "refs/concept_sheet.png",
    "refs/hero.png",
    "refs/front.png",
    "refs/side.png",
    "refs/back.png",
    "renders/clay-review.png",
    "renders/clay-residuals.png",
    "renders/hero.png",
    "renders/rear.png",
    "checks/shot_01_hero.png",
  ]) {
    await fs.writeFile(path.join(tmp, rel), TINY_PNG);
  }
  await fs.writeFile(
    path.join(tmp, "refs", "sheet_manifest.json"),
    JSON.stringify({
      schema: "bluedraft.sheet_manifest.v1",
      sheet_file: "concept_sheet.png",
      grid: [2, 2],
      views: [
        { name: "hero", file: "hero.png" },
        { name: "front", file: "front.png" },
        { name: "side", file: "side.png" },
        { name: "back", file: "back.png" },
      ],
    }),
  );

  try {
    await withMockDecisionServer(
      async (body) => {
        const answers = {};
        for (const [id, q] of Object.entries(body.questions)) {
          if (q.type === "noul") {
            // Simulate one uncertain question in spatial triage to verify calibrated Unknown preservation
            if (id === "damage") answers[id] = { type: "noul", noul: 0.48 };
            else if (id === "split") answers[id] = { type: "noul", noul: 0.08 };
            else answers[id] = { type: "noul", noul: 0.94 };
          } else if (q.type === "choice") {
            const firstKey = Object.keys(q.criteria)[0];
            if (id === "role_hero") answers[id] = { type: "choice", choice: "hero_3q" };
            else if (id === "role_front") answers[id] = { type: "choice", choice: "front" };
            else if (id === "role_side") answers[id] = { type: "choice", choice: "side" };
            else if (id === "role_back") answers[id] = { type: "choice", choice: "back" };
            else if (id === "repair_route") answers[id] = { type: "choice", choice: "sync_bounds" };
            else answers[id] = { type: "choice", choice: firstKey };
          }
        }
        return { status: 200, body: { model: body.model, answers } };
      },
      async ({ baseUrl, received }) => {
        const opts = { apiKey: "test-key", baseUrl, model: "gemini-decision-2" };

        // 1. Stage 1 Sheet Gate
        const s1 = await runStage1SheetGate(tmp, opts);
        assert.equal(s1.status, "passed");
        assert.equal(s1.roleMismatches.length, 0);
        assert.equal(s1.sideFacing, "facing_left");

        // 2. Stage 3 Clay Gate
        const s3 = await runStage3ClayGate(
          tmp,
          { question: "Does the front recess sit centered?" },
          {
            referencePath: path.join(tmp, "refs/hero.png"),
            sheetPath: path.join(tmp, "renders/clay-review.png"),
            comparisonPath: path.join(tmp, "renders/clay-residuals.png"),
          },
          opts,
        );
        assert.equal(s3.status, "passed");
        assert.equal(s3.passed, true);

        // 3. Stage 5 Multimodal Visual QA Gate (with >12 inventory items + inferred_proxy + paired crops)
        const inv14 = {
          items: [
            ...Array.from({ length: 13 }, (_, idx) => ({
              id: `feat_${idx + 1}`,
              label: `Visible Detail ${idx + 1}`,
              priority: "high",
              status: "bound",
              representation: idx === 12 ? "geometry+decal" : "geometry",
              binding: `part_${idx + 1}`,
            })),
            {
              id: "hidden_rear",
              label: "Unseen Rear Proxy Should Stay Excluded",
              priority: "high",
              status: "inferred_proxy",
              binding: "rear_wall",
            },
          ],
        };
        const s5 = await runStage5VisualQaGate(
          tmp,
          {
            blueprint: {
              name: "Test Meter",
              parts: [{ id: "glass", material_class: "glass_optic" }],
              sim: { displays: [{ id: "oled" }] },
            },
            captures: ["renders/hero.png", "renders/rear.png"],
            browserScreenshots: [path.join(tmp, "checks/shot_01_hero.png")],
            referencePath: path.join(tmp, "refs/hero.png"),
            photoInventory: inv14,
            pairedCropsPath: path.join(tmp, "renders/clay-residuals.png"),
          },
          opts,
        );
        assert.equal(s5.status, "passed");
        assert.ok(s5.probabilities.glass_clear_not_hazy >= 0.85);
        assert.ok(s5.probabilities.live_display_widgets_visible >= 0.85);
        assert.deepEqual(s5.unassessed, []);
        const s5Req = received[received.length - 1].body;
        const { createHash } = await import("node:crypto");
        const refImgPartIdx = s5Req.input.findIndex((p) => p.type === "text" && p.text === "Reference hero image:");
        assert.ok(refImgPartIdx >= 0 && s5Req.input[refImgPartIdx + 1]?.type === "image");
        const attachedBytes = Buffer.from(s5Req.input[refImgPartIdx + 1].data, "base64");
        const attachedSha = createHash("sha256").update(attachedBytes).digest("hex");
        const diskHeroSha = createHash("sha256").update(await fs.readFile(path.join(tmp, "refs/hero.png"))).digest("hex");
        assert.equal(s5.referenceSha256, diskHeroSha, "Stage 5 receipt referenceSha256 must bind to source bytes");
        assert.equal(s5.referencePayloadSha256, attachedSha, "Stage 5 receipt payloadSha256 must match exact attached image bytes");
        assert.equal(s5.referenceResized, false);
        assert.equal(s5.referenceSha256, attachedSha, "Unresized reference receipt digest must equal attached base64 bytes");
        const faithfulPrompt = s5Req.questions.faithful_to_reference.instructions;
        assert.ok(faithfulPrompt.includes("Visible Detail 13"), "item #13 must not be truncated");
        assert.ok(!faithfulPrompt.includes("Unseen Rear Proxy"), "inferred_proxy must be excluded from visible reference QA");
        assert.ok(s5Req.questions.decals_and_graphics_clean.instructions.includes("Visible Detail 13"));
        assert.ok(
          s5Req.input.some((part) => part.type === "text" && /Paired full-resolution Reference/.test(part.text)),
          "paired detail crops sheet must be attached to Stage 5 QA input",
        );

        // 3b. Missing reference keeps faithful_to_reference explicitly unassessed (never generic pass)
        const s5NoRef = await runStage5VisualQaGate(
          tmp,
          {
            blueprint: { name: "NoRef", parts: [] },
            captures: ["renders/hero.png"],
            browserScreenshots: [],
            referencePath: null,
          },
          opts,
        );
        assert.equal(s5NoRef.status, "passed");
        assert.deepEqual(s5NoRef.unassessed, ["faithful_to_reference"]);
        assert.equal(s5NoRef.probabilities.faithful_to_reference, undefined);

        // 4. Spatial Privacy Lock: MUST refuse upload without explicit opt-in
        const blocked = await runSpatialTriageGate(
          tmp,
          {
            optionSet: { questions: { relative: "Keep relative scale?", split: "Split into two?", damage: "Keep damage?" } },
            mediaPaths: [path.join(tmp, "refs/front.png")],
            allowCaptureUpload: false,
          },
          opts,
        );
        assert.equal(blocked.status, "skipped");
        assert.match(blocked.reason, /Privacy lock/i);

        // 5. Spatial Tri-State Triage with explicit consent: >=0.85 -> yes, <=0.15 -> no, 0.48 -> unknown (escalate!)
        const sp = await runSpatialTriageGate(
          tmp,
          {
            optionSet: { questions: { relative: "Keep relative scale?", split: "Split into two?", damage: "Keep damage?" } },
            mediaPaths: [path.join(tmp, "refs/front.png")],
            allowCaptureUpload: true,
          },
          opts,
        );
        assert.equal(sp.status, "escalate");
        assert.equal(sp.resolvedAnswers.relative, "yes");
        assert.equal(sp.resolvedAnswers.split, "no");
        assert.equal(sp.resolvedAnswers.damage, "unknown");
        assert.deepEqual(sp.unresolvedIds, ["damage"]);

        // 6. Repair Router
        const rt = await runRepairRouterGate(tmp, "[P1] blueprint_drift (upper_chassis): size drifts 2.1mm", opts);
        assert.equal(rt.status, "passed");
        assert.equal(rt.route, "sync_bounds");
        assert.equal(rt.deterministic, true);

        // Verify wire contract
        assert.equal(received.length, 6);
        assert.equal(received[0].url, "/v1beta/decisions");
        assert.equal(received[0].headers["x-goog-api-key"], "test-key");
        assert.equal(received[0].body.model, "gemini-decision-2");
        assert.ok(Array.isArray(received[0].body.input));
      },
    );

    // Checklist evaluator tri-state sanity
    const ev = evaluateNoulChecklist(
      { a: { noul: 0.92 }, b: { noul: 0.08 }, c: { noul: 0.50 } },
      { a: { expect: true, summary: "a" }, b: { expect: false, summary: "b" }, c: { expect: true, summary: "c" } },
    );
    assert.equal(ev.status, "escalate");
    assert.equal(ev.blockers.length, 0);
    assert.equal(ev.uncertain.length, 1);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
