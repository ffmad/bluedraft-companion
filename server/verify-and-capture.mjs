/**
 * One-shot composite Build + Quantitative Gate + Metal WebGPU Capture CLI
 * (`bluedraft-companion verify-and-capture <project-id-or-dir>`).
 *
 * Collapses the entire post-CAD verification & visual proof loop into a single command:
 *   [optional] solve -> sculta/assemble -> bluedraft-baker
 *   + bluedraft verify-geo + dfm + verify-tex + diff + gltf_validator + jolteon
 *   + single headless Chrome Metal WebGPU CDP session (Assembled + Exploded + longtask/console audit)
 *   + >=640px/tile labeled proof contact sheet (`renders/qa_proof_sheet.png`)
 *   + consolidated JSON report (`verify_and_capture_report.json`)
 */
import { nativeOutput, waitForStudioModel } from "./verified-model.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bake as runBaker } from "./baker.mjs";
import { createStudioServer, discoverProjects, LIVE_DIR } from "./studio-server.mjs";
import { launchChromeCdp, probeServer } from "./verify-studio.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const SAMPLES_DIR = path.join(REPO_ROOT, "samples");
const BLUEDRAFT_BIN = process.env.BLUEDRAFT_BIN || "bluedraft";
const SCULTA_BIN = process.env.SCULTA_BIN || "sculta";
const JOLTEON_BIN = process.env.JOLTEON_BIN || "jolteon";
const GLTF_VALIDATOR_BIN = process.env.GLTF_VALIDATOR_BIN || "gltf_validator";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ORTHO_VIEWS = ["front", "back", "left", "right", "top", "bottom"];

function runExec(cmd, args, opts = {}) {
  const t0 = Date.now();
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...opts,
  });
  return {
    status: res.status ?? (res.error ? 1 : 0),
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : null,
    durationMs: Date.now() - t0,
  };
}

function parseJsonFromMixedOutput(text) {
  if (!text) return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function glbUsesWebp(glbPath) {
  try {
    const fd = fs.openSync(glbPath, "r");
    const hdr = Buffer.alloc(20);
    fs.readSync(fd, hdr, 0, 20, 0);
    if (hdr.readUInt32LE(0) !== 0x46546c67) {
      fs.closeSync(fd);
      return false;
    }
    const jsonLen = hdr.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 20);
    fs.closeSync(fd);
    const doc = JSON.parse(jsonBuf.toString("utf8"));
    if (Array.isArray(doc.extensionsUsed) && doc.extensionsUsed.includes("EXT_texture_webp")) {
      return true;
    }
    if (Array.isArray(doc.images) && doc.images.some((i) => i?.mimeType === "image/webp")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function glbTierRank(filename) {
  const f = filename.toLowerCase();
  if (f === "baked.glb" || (f.includes("baked") && !f.endsWith("_png.glb") && !f.includes("jolteon"))) return 0;
  if (f === "model.glb" || f === "assembled.glb") return 1;
  if (!f.endsWith("_raw.glb") && !f.endsWith("_png.glb") && !f.includes("jolteon") && !f.includes("proxy")) return 2;
  if (f.endsWith("_png.glb") || f.includes("jolteon")) return 3;
  return 4;
}

function scanProjectFiles(projectDir, explicitJolteonGlb = null) {
  const entries = fs.readdirSync(projectDir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  const dirs = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));

  const bpCandidates = files
    .filter((f) => f.endsWith(".bp.toml"))
    .sort((a, b) => (/^starter_/i.test(a) ? 2 : 0) - (/^starter_/i.test(b) ? 2 : 0) || a.length - b.length || a.localeCompare(b));
  const report = parseJsonFromMixedOutput(
    files.includes("build-report.json") ? fs.readFileSync(path.join(projectDir, "build-report.json"), "utf8") : ""
  );
  const native = nativeOutput(report, files);
  const preferred = typeof report?.spec_path === "string" ? path.basename(report.spec_path) : null;
  const chosen = native && bpCandidates.includes(preferred) ? preferred : bpCandidates[0];
  const bpFile = chosen ? path.join(projectDir,chosen) : null;

  const scultaCandidates = files.filter((f) => f.endsWith(".sculta")).sort((a, b) => a.length - b.length || a.localeCompare(b));
  const scultaFile = scultaCandidates[0] ? path.join(projectDir, scultaCandidates[0]) : null;

  const bakeCandidates = ["bake_config.json", "bake_config.toml", "materials.json", "recipe.json"];
  const bakeConfig = bakeCandidates.map((f) => path.join(projectDir, f)).find((p) => fs.existsSync(p)) || null;

  const rank = name => name === native ? -1 : glbTierRank(name);
  const glbs = files
    .filter((f) => f.toLowerCase().endsWith(".glb"))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  const primaryGlb = glbs[0] ? path.join(projectDir, glbs[0]) : null;
  const rawName = native?.replace(/_animated\.glb$/, "_raw.glb");
  const rawFile = rawName && files.includes(rawName) ? rawName : files.find(f => f.endsWith("_raw.glb"));
  const rawGlb = rawFile
    ? path.join(projectDir,rawFile)
    : scultaFile
      ? path.join(projectDir, `${path.basename(scultaFile, ".sculta")}_raw.glb`)
      : null;

  let pngGlb = explicitJolteonGlb ? path.resolve(explicitJolteonGlb) : null;
  if (!pngGlb) {
    const pngNamed = files.find((f) => /(_png|jolteon)\.glb$/i.test(f));
    if (native && !glbUsesWebp(primaryGlb)) {
      pngGlb = primaryGlb;
    } else if (pngNamed) {
      pngGlb = path.join(projectDir, pngNamed);
    } else if (primaryGlb && !glbUsesWebp(primaryGlb)) {
      pngGlb = primaryGlb;
    }
  }

  const refViews = [];
  const refsDir = path.join(projectDir, "refs");
  if (fs.existsSync(refsDir)) {
    const refFiles = fs.readdirSync(refsDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
    for (const view of ORTHO_VIEWS) {
      const exact =
        refFiles.find((f) => new RegExp(`^ref_${view}(_ortho)?\\.(png|jpe?g|webp)$`, "i").test(f)) ||
        refFiles.find((f) => new RegExp(`_${view}\\.(png|jpe?g|webp)$`, "i").test(f));
      if (exact) {
        refViews.push({ view, file: path.join(refsDir, exact) });
      }
    }
  }

  let isRecursive = false;
  let usesRecipe = false;
  if (bpFile) {
    try {
      const txt = fs.readFileSync(bpFile, "utf8");
      isRecursive = /^\s*\[children\./m.test(txt);
      usesRecipe = /^\s*(geometry_libraries|root_sculta)\s*=/m.test(txt) ||
        (scultaFile && /# @bluedraft\s/.test(fs.readFileSync(scultaFile,"utf8")));
    } catch {
      isRecursive = false;
    }
  }

  return {
    native,
    usesRecipe,
    bpFile,
    scultaFile,
    bakeConfig,
    primaryGlb,
    rawGlb,
    pngGlb,
    hasSubDir: dirs.has("sub"),
    isRecursive,
    refViews,
  };
}

async function resolveProject(target, port) {
  const absCandidate = path.resolve(target);
  if (fs.existsSync(absCandidate) && fs.statSync(absCandidate).isDirectory()) {
    const found = discoverProjects([absCandidate]);
    const exact = found.find((p) => path.resolve(p.dir) === absCandidate) || found[0];
    return {
      dir: absCandidate,
      id: exact?.id || path.basename(absCandidate),
      name: exact?.name || path.basename(absCandidate),
      category: exact?.category || "general",
    };
  }

  const key = target.toLowerCase();
  const baseUrl = `http://127.0.0.1:${port}`;
  const liveCatalog = await probeServer(baseUrl);
  const catalogList = [...(liveCatalog?.projects || []), ...(liveCatalog?.iterations || [])];
  const fromServer =
    catalogList.find((p) => !p.archived && p.series?.projectId?.toLowerCase() === key) ||
    catalogList.find((p) => p.id?.toLowerCase() === key) ||
    catalogList.find((p) => p.name?.toLowerCase() === key);
  if (fromServer?.dir && fs.existsSync(fromServer.dir)) {
    return {
      dir: path.resolve(fromServer.dir),
      id: fromServer.id,
      name: fromServer.name || fromServer.id,
      category: fromServer.category || "general",
    };
  }

  const localProjects = discoverProjects([LIVE_DIR, SAMPLES_DIR]);
  const localMatch =
    localProjects.find((p) => p.id.toLowerCase() === key) ||
    localProjects.find((p) => path.basename(p.dir).toLowerCase() === key) ||
    localProjects.find((p) => (p.name || "").toLowerCase() === key);
  if (localMatch) {
    return {
      dir: path.resolve(localMatch.dir),
      id: localMatch.id,
      name: localMatch.name || localMatch.id,
      category: localMatch.category || "general",
    };
  }

  throw new Error(
    `Project "${target}" not found as a directory or in Companion catalog (checked live/, samples/, and port ${port}).`
  );
}

function stitchProofSheet({ outPath, tiles, title, verdict, summaryLine }) {
  const py = `
import json, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

cfg = json.loads(sys.argv[1])
tiles = [t for t in cfg["tiles"] if Path(t["path"]).exists()]
if not tiles:
    sys.exit(0)

TILE_W = 720
TILE_H = 450
PAD = 18
LABEL_H = 34
HDR_H = 74
COLS = 2 if len(tiles) >= 2 else 1
ROWS = (len(tiles) + COLS - 1) // COLS

W = PAD + COLS * (TILE_W + PAD)
H = HDR_H + PAD + ROWS * (TILE_H + LABEL_H + PAD)

canvas = Image.new("RGB", (W, H), (14, 17, 23))
draw = ImageDraw.Draw(canvas)

def load_font(size):
    for p in [
        "/System/Library/Fonts/SFNSMono.ttf",
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/Helvetica.ttc",
    ]:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()

f_title = load_font(22)
f_sub = load_font(14)
f_lbl = load_font(15)

badge_col = (34, 197, 94) if cfg["verdict"] == "PASS" else (239, 68, 68)
draw.rectangle([0, 0, W, HDR_H], fill=(20, 25, 35))
draw.rectangle([PAD, 16, PAD + 108, 52], fill=badge_col)
draw.text((PAD + 18, 22), cfg["verdict"], fill=(10, 12, 16), font=f_title)
draw.text((PAD + 124, 14), cfg["title"], fill=(241, 245, 249), font=f_title)
draw.text((PAD + 124, 44), cfg["summaryLine"], fill=(148, 163, 184), font=f_sub)

for idx, t in enumerate(tiles):
    r, c = divmod(idx, COLS)
    x0 = PAD + c * (TILE_W + PAD)
    y0 = HDR_H + PAD + r * (TILE_H + LABEL_H + PAD)
    draw.rectangle([x0 - 1, y0 - 1, x0 + TILE_W + 1, y0 + TILE_H + LABEL_H + 1], outline=(48, 58, 76), width=1)
    draw.rectangle([x0, y0, x0 + TILE_W, y0 + LABEL_H], fill=(24, 30, 42))
    draw.text((x0 + 12, y0 + 8), t["label"], fill=(226, 232, 240), font=f_lbl)
    im = Image.open(t["path"]).convert("RGB")
    scale = min(TILE_W / im.width, TILE_H / im.height)
    nw, nh = max(1, int(round(im.width * scale))), max(1, int(round(im.height * scale)))
    im_r = im.resize((nw, nh), Image.Resampling.LANCZOS)
    bg = Image.new("RGB", (TILE_W, TILE_H), (11, 14, 19))
    bg.paste(im_r, ((TILE_W - nw) // 2, (TILE_H - nh) // 2))
    canvas.paste(bg, (x0, y0 + LABEL_H))

Path(cfg["outPath"]).parent.mkdir(parents=True, exist_ok=True)
canvas.save(cfg["outPath"], "PNG", optimize=True)
print(f"{W}x{H}")
`;
  const res = runExec("python3", ["-c", py, JSON.stringify({ outPath, tiles, title, verdict, summaryLine })]);
  return {
    ok: res.status === 0 && fs.existsSync(outPath),
    dimensions: res.stdout.trim() || null,
    error: res.status !== 0 ? (res.stderr || res.error || "PIL stitch failed").trim() : null,
  };
}

export async function runVerifyAndCapture({
  target,
  skipBuild = false,
  skipChrome = false,
  skipJolteon = false,
  skipDiff = false,
  port = 4177,
  outSheet = null,
  outReport = null,
  jolteonGlb = null,
  strict = false,
} = {}) {
  const startedAt = Date.now();
  const proj = await resolveProject(target, port);
  const projectDir = proj.dir;
  const rendersDir = path.join(projectDir, "renders");
  fs.mkdirSync(rendersDir, { recursive: true });

  let files = scanProjectFiles(projectDir, jolteonGlb);
  const blockers = [];
  const warnings = [];
  const timingsMs = {};
  const buildSteps = {};

  // ---------------------------------------------------------------------------
  // Phase 1: Optional Build (solve -> sculta/assemble -> bluedraft-baker)
  // ---------------------------------------------------------------------------
  if (!skipBuild && (files.native || files.usesRecipe) && files.bpFile) {
    // Legacy reconstruction may select a library as the root or erase the final clips.
    const args = ["build", files.bpFile, "--native-only", "--json"];
    if (strict) args.push("--strict");
    const result = runExec(BLUEDRAFT_BIN, args, { cwd: projectDir });
    const build = parseJsonFromMixedOutput(result.stdout);
    if (result.status !== 0 || !nativeOutput(build, fs.readdirSync(projectDir))) {
      throw Error("Native build failed: " + (result.stderr || result.stdout).trim().slice(-800));
    }
    fs.writeFileSync(path.join(projectDir, "build-report.json"), JSON.stringify(build, null, 2));
    buildSteps.native = build.stages;
    timingsMs.native = result.durationMs;
    files = scanProjectFiles(projectDir, jolteonGlb);
  } else if (!skipBuild) {
    if (files.bpFile) {
      const solveArgs = ["solve"];
      if (files.isRecursive) solveArgs.push("--recursive");
      solveArgs.push(
        "--strict",
        "--out-json",
        path.join(projectDir, "blueprint.json"),
        "--out-svg",
        path.join(projectDir, "blueprint_2d.svg")
      );
      if (files.isRecursive) {
        solveArgs.push("--out-report", path.join(projectDir, "recursive_solve_report.json"));
      }
      solveArgs.push(files.bpFile);
      const r = runExec(BLUEDRAFT_BIN, solveArgs, { cwd: projectDir });
      timingsMs.solve = r.durationMs;
      buildSteps.solve = { ok: r.status === 0, durationMs: r.durationMs };
      if (r.status !== 0) {
        blockers.push(`bluedraft solve failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
      }
    }

    if (!files.hasSubDir && files.scultaFile) {
      const rawOut = files.rawGlb || path.join(projectDir, `${path.basename(files.scultaFile, ".sculta")}_raw.glb`);
      const r = runExec(SCULTA_BIN, ["eval", "--strict", "--scene", "--out", rawOut, files.scultaFile], {
        cwd: projectDir,
      });
      timingsMs.sculta = r.durationMs;
      buildSteps.sculta = { ok: r.status === 0, out: rawOut, durationMs: r.durationMs };
      if (r.status !== 0) {
        blockers.push(`sculta eval failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
      }
    } else if (files.hasSubDir && files.bpFile && (!files.rawGlb || !fs.existsSync(files.rawGlb))) {
      const rawOut = files.rawGlb || path.join(projectDir, `${path.basename(files.bpFile, ".bp.toml")}_raw.glb`);
      const r = runExec(BLUEDRAFT_BIN, ["assemble", files.bpFile, "--out", rawOut], { cwd: projectDir });
      timingsMs.assemble = r.durationMs;
      buildSteps.assemble = { ok: r.status === 0, out: rawOut, durationMs: r.durationMs };
      if (r.status !== 0) {
        blockers.push(`bluedraft assemble failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
      }
    }

    files = scanProjectFiles(projectDir, jolteonGlb);
    if (files.bakeConfig && files.rawGlb && fs.existsSync(files.rawGlb)) {
      const stem = path.basename(files.rawGlb).replace(/_raw\.glb$/i, "");
      const outGlb = files.primaryGlb && !files.primaryGlb.endsWith("_raw.glb")
        ? files.primaryGlb
        : path.join(projectDir, `${stem}_baked.glb`);
      const outPng = outGlb.replace(/\.glb$/i, "_png.glb");
      const t0 = Date.now();
      const status = runBaker(["--in", files.rawGlb, "--config", files.bakeConfig, "--out", outGlb, "--out-png", outPng]);
      const dur = Date.now() - t0;
      timingsMs.bake = dur;
      buildSteps.bake = { ok: status === 0, out: outGlb, outPng, durationMs: dur };
      if (status !== 0) {
        blockers.push(`bluedraft-companion bake exited with status ${status}`);
      }
      files = scanProjectFiles(projectDir, jolteonGlb || outPng);
    }
  }

  if (!files.primaryGlb || !fs.existsSync(files.primaryGlb)) {
    blockers.push("No primary .glb found in project directory");
  }

  // Determine blueprint metadata (category, part count, sim)
  let blueprint = null;
  const bpJsonPath = path.join(projectDir, "blueprint.json");
  if (fs.existsSync(bpJsonPath)) {
    try {
      blueprint = JSON.parse(fs.readFileSync(bpJsonPath, "utf8"));
    } catch {
      blueprint = null;
    }
  }
  const category = (blueprint?.category || proj.category || "general").toLowerCase();
  const isBotanical = /flora|botan|plant|tree/.test(category);
  const partsCount = Array.isArray(blueprint?.parts) ? blueprint.parts.length : 0;

  // ---------------------------------------------------------------------------
  // Phase 2: Quantitative Gates (verify-geo, dfm, verify-tex, gltf_validator, diff)
  // ---------------------------------------------------------------------------
  const gates = {};

  if (files.bpFile && files.primaryGlb) {
    // verify-geo
    const geoRes = runExec(BLUEDRAFT_BIN, ["verify-geo", files.bpFile, files.native && files.rawGlb ? files.rawGlb : files.primaryGlb, "--strict"], {
      cwd: projectDir,
    });
    timingsMs.verifyGeo = geoRes.durationMs;
    const geoJson = parseJsonFromMixedOutput(geoRes.stdout);
    if (geoJson) {
      fs.writeFileSync(path.join(projectDir, "verify_geo.json"), JSON.stringify(geoJson, null, 2));
      const p0 = geoJson.p0_count ?? 0;
      const p1 = geoJson.p1_count ?? 0;
      const passed = geoJson.passed !== false && p0 === 0;
      gates.verifyGeo = {
        passed,
        p0,
        p1,
        durationMs: geoRes.durationMs,
        topFindings: (geoJson.defects || geoJson.findings || [])
          .filter((f) => f.severity === "P0" || f.severity === "p0")
          .slice(0, 5)
          .map((f) => `${f.part ? `[${f.part}] ` : ""}${f.message || f.code || JSON.stringify(f)}`),
      };
      if (!passed) {
        blockers.push(`verify-geo failed (${p0} P0): ${gates.verifyGeo.topFindings[0] || "see verify_geo.json"}`);
      } else if (p1 > 0) {
        warnings.push(`verify-geo reported ${p1} P1 advisory finding(s)`);
      }
    } else if (geoRes.status !== 0) {
      gates.verifyGeo = { passed: false, error: (geoRes.stderr || geoRes.stdout).trim().slice(0, 260) };
      blockers.push(`verify-geo errored: ${gates.verifyGeo.error}`);
    }

    // dfm
    const dfmOut = path.join(projectDir, "dfm_report.json");
    const dfmRes = runExec(BLUEDRAFT_BIN, ["dfm", files.bpFile, files.primaryGlb, "--out", dfmOut], {
      cwd: projectDir,
    });
    timingsMs.dfm = dfmRes.durationMs;
    const dfmJson = parseJsonFromMixedOutput(dfmRes.stdout) || (fs.existsSync(dfmOut) ? JSON.parse(fs.readFileSync(dfmOut, "utf8")) : null);
    if (dfmJson) {
      const p0 = dfmJson.p0_count ?? 0;
      const p1 = dfmJson.p1_count ?? 0;
      gates.dfm = { passed: p0 === 0, p0, p1, durationMs: dfmRes.durationMs };
      if (p0 > 0 && !isBotanical) {
        if (strict) blockers.push(`dfm failed (${p0} P0)`);
        else warnings.push(`dfm reported ${p0} P0 / ${p1} P1`);
      }
    }

    // verify-tex
    const texRes = runExec(BLUEDRAFT_BIN, ["verify-tex", files.bpFile, files.primaryGlb, "--strict"], {
      cwd: projectDir,
    });
    timingsMs.verifyTex = texRes.durationMs;
    const texJson = parseJsonFromMixedOutput(texRes.stdout);
    if (texJson) {
      fs.writeFileSync(path.join(projectDir, "verify_tex.json"), JSON.stringify(texJson, null, 2));
      const p0 = texJson.p0_count ?? 0;
      const p1 = texJson.p1_count ?? 0;
      const passed = texJson.passed !== false && p0 === 0;
      gates.verifyTex = {
        passed,
        p0,
        p1,
        durationMs: texRes.durationMs,
        topFindings: (texJson.defects || texJson.findings || [])
          .filter((f) => f.severity === "P0" || f.severity === "p0")
          .slice(0, 5)
          .map((f) => `${f.part ? `[${f.part}] ` : ""}${f.message || f.code || JSON.stringify(f)}`),
      };
      if (!passed) {
        blockers.push(`verify-tex failed (${p0} P0): ${gates.verifyTex.topFindings[0] || "see verify_tex.json"}`);
      } else if (p1 > 0) {
        warnings.push(`verify-tex reported ${p1} P1 advisory finding(s)`);
      }
    } else if (texRes.status !== 0) {
      gates.verifyTex = { passed: false, error: (texRes.stderr || texRes.stdout).trim().slice(0, 260) };
      blockers.push(`verify-tex errored: ${gates.verifyTex.error}`);
    }
  }

  // gltf_validator
  const metrics = {};
  if (files.primaryGlb && fs.existsSync(files.primaryGlb)) {
    metrics.fileSizeBytes = fs.statSync(files.primaryGlb).size;
    metrics.primaryGlb = path.relative(projectDir, files.primaryGlb);
    const valRes = runExec(GLTF_VALIDATOR_BIN, ["-o", "-m", files.primaryGlb], { cwd: projectDir });
    timingsMs.gltfValidator = valRes.durationMs;
    const valJson = parseJsonFromMixedOutput(valRes.stdout);
    if (valJson?.issues) {
      const numErrors = valJson.issues.numErrors ?? 0;
      const numWarnings = valJson.issues.numWarnings ?? 0;
      gates.gltfValidator = {
        passed: numErrors === 0,
        numErrors,
        numWarnings,
        durationMs: valRes.durationMs,
      };
      metrics.triangles = valJson.info?.totalTriangleCount ?? null;
      metrics.drawCalls = valJson.info?.drawCallCount ?? null;
      metrics.materials = valJson.info?.materialCount ?? null;
      metrics.extensionsUsed = valJson.info?.extensionsUsed || [];
      if (numErrors > 0) {
        const firstErr = (valJson.issues.messages || []).find((m) => m.severity === 0);
        blockers.push(`gltf_validator failed (${numErrors} errors): ${firstErr?.message || "invalid glTF"}`);
      } else if (numWarnings > 0) {
        warnings.push(`gltf_validator reported ${numWarnings} warning(s)`);
      }
    } else {
      warnings.push(`gltf_validator unavailable or returned unparseable output (${valRes.error || valRes.status})`);
    }
  }

  // Edge diffs against refs/ref_<view>.*
  const diffResults = [];
  if (!skipDiff && files.primaryGlb && files.refViews.length > 0) {
    for (const rv of files.refViews) {
      const outPng = path.join(projectDir, `diff_${rv.view}.png`);
      const outJson = path.join(projectDir, `diff_${rv.view}.json`);
      const r = runExec(
        BLUEDRAFT_BIN,
        ["diff", rv.file, files.primaryGlb, "--view", rv.view, "--out", outPng, "--out-json", outJson],
        { cwd: projectDir }
      );
      const dj = parseJsonFromMixedOutput(r.stdout) || (fs.existsSync(outJson) ? JSON.parse(fs.readFileSync(outJson, "utf8")) : null);
      if (dj) {
        const iou = dj.silhouette_iou ?? dj.iou ?? null;
        const chamfer = dj.chamfer_units ?? null;
        const passed = dj.passed !== false && (iou == null || iou >= 0.85);
        diffResults.push({ view: rv.view, iou, chamfer, passed, image: outPng, durationMs: r.durationMs });
        if (!passed) {
          (strict ? blockers : warnings).push(
            `diff_${rv.view} below target (IoU=${iou?.toFixed?.(3) ?? "n/a"}, chamfer=${chamfer ?? "n/a"})`
          );
        }
      }
    }
    gates.diffs = diffResults;
  }

  // ---------------------------------------------------------------------------
  // Phase 3: Jolteon Metal 3 PT Hero Shot (only on non-WebP / PNG GLB)
  // ---------------------------------------------------------------------------
  const captures = {};
  if (!skipJolteon && files.pngGlb && fs.existsSync(files.pngGlb) && !glbUsesWebp(files.pngGlb)) {
    const joltOut = path.join(rendersDir, "qa_jolteon_hero.png");
    const r = runExec(
      JOLTEON_BIN,
      [
        "render",
        files.pngGlb,
        "--backend",
        "gpu",
        "--mode",
        "pt",
        "--spp",
        "64",
        "--res",
        "960x600",
        "--env",
        "studio_3point",
        "--no-strict",
        "--out",
        joltOut,
      ],
      { cwd: projectDir }
    );
    timingsMs.jolteon = r.durationMs;
    if (r.status === 0 && fs.existsSync(joltOut)) {
      captures.jolteonHero = joltOut;
    } else {
      warnings.push(`jolteon Metal 3 PT skipped/failed: ${(r.stderr || r.stdout || r.error || "").trim().slice(0, 180)}`);
    }
  } else if (!skipJolteon && files.primaryGlb && glbUsesWebp(files.primaryGlb)) {
    warnings.push("Jolteon skipped (no non-WebP *_png.glb twin found; pass --out-png during bake for Metal 3 PT)");
  }

  // ---------------------------------------------------------------------------
  // Phase 4: Single Headless Chrome Metal WebGPU CDP Session
  // ---------------------------------------------------------------------------
  let chromeReport = null;
  if (!skipChrome) {
    let baseUrl = `http://127.0.0.1:${port}`;
    let ownedServer = null;
    let studioProjectId = proj.id;

    const existing = await probeServer(baseUrl);
    const allLive = [...(existing?.projects || []), ...(existing?.iterations || [])];
    const matchedLive = allLive.find((p) => p.dir && path.resolve(p.dir) === projectDir);
    if (matchedLive) {
      studioProjectId = matchedLive.id;
    } else {
      const created = createStudioServer({ roots: [path.dirname(projectDir)] });
      ownedServer = created.server;
      await new Promise((resolve) => ownedServer.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${ownedServer.address().port}`;
      const epCatalog = await probeServer(baseUrl);
      const epAll = [...(epCatalog?.projects || []), ...(epCatalog?.iterations || [])];
      const epMatch = epAll.find((p) => p.dir && path.resolve(p.dir) === projectDir) || epAll[0];
      if (epMatch) studioProjectId = epMatch.id;
    }

    const cdp = await launchChromeCdp();
    const tChrome = Date.now();
    const consoleErrors = [];
    const httpErrors = [];

    try {
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      await cdp.send("Log.enable");
      await cdp.send("Network.enable");

      // Instrument main-thread longtasks BEFORE document scripts run
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `
          window.__BD_LONGTASKS__ = [];
          try {
            new PerformanceObserver((list) => {
              for (const e of list.getEntries()) {
                window.__BD_LONGTASKS__.push({ duration: Math.round(e.duration), startTime: Math.round(e.startTime) });
              }
            }).observe({ type: "longtask", buffered: true });
          } catch {}
        `,
      });

      cdp.onEvent((msg) => {
        if (msg.method === "Runtime.exceptionThrown") {
          const d = msg.params?.exceptionDetails;
          consoleErrors.push(d?.exception?.description || d?.text || "Runtime exception");
        } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
          consoleErrors.push(msg.params.entry.text || "Console error");
        } else if (msg.method === "Network.responseReceived") {
          const res = msg.params?.response;
          if (res && res.status >= 400 && !String(res.url).includes("favicon")) {
            httpErrors.push(`${res.status} ${res.url}`);
          }
        } else if (msg.method === "Network.loadingFailed" && !msg.params?.canceled) {
          const errText = msg.params?.errorText || "load failed";
          if (!/ERR_ABORTED/i.test(errText)) httpErrors.push(errText);
        }
      });

      const navStart = Date.now();
      await cdp.send("Page.navigate", { url: `${baseUrl}/?project=${encodeURIComponent(studioProjectId)}` });

      const expected = files.primaryGlb ?
        "/api/file/" + encodeURIComponent(studioProjectId) + "/" + encodeURIComponent(path.basename(files.primaryGlb)) : null;
      await waitForStudioModel(cdp, studioProjectId, expected);
      if (!await cdp.evalJs(`!!document.querySelector('.stage-workspace canvas[data-backend="WebGPU"]')`)) throw new Error("Stage WebGPU device unavailable");
      const loadMs = Date.now() - navStart;

      // Close side panes for clean full-frame captures
      await cdp.evalJs(`(() => {
        window.__BLUEDRAFT_STUDIO__?.toggleInspector?.(false);
        window.__BLUEDRAFT_STUDIO__?.toggleDrawer?.(false);
        window.__BLUEDRAFT_STUDIO__?.openSheet?.(null);
      })()`);
      await sleep(320);

      // 1. Assembled Hero
      const assembledPath = path.join(rendersDir, "qa_webgpu_assembled.png");
      const shot1 = await cdp.send("Page.captureScreenshot", { format: "png" });
      const buf1 = Buffer.from(shot1.result?.data || shot1.data, "base64");
      fs.writeFileSync(assembledPath, buf1);
      captures.webgpuAssembled = assembledPath;
      if (buf1.length < 6000) blockers.push(`WebGPU assembled screenshot suspiciously small (${buf1.length} bytes)`);

      // 2. Exploded 100% (when multi-part)
      if (partsCount > 1) {
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__?.setExplode?.(1.0);`);
        await sleep(500);
        const explodedPath = path.join(rendersDir, "qa_webgpu_exploded.png");
        const shot2 = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(explodedPath, Buffer.from(shot2.result?.data || shot2.data, "base64"));
        captures.webgpuExploded = explodedPath;
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__?.setExplode?.(0.0);`);
        await sleep(180);
      }

      // 3. Live [sim.displays] focus shot if present
      const displaySnaps = await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__?.exportDisplaySnapshots?.() || []`);
      if (Array.isArray(displaySnaps) && displaySnaps.length > 0 && displaySnaps[0]?.id) {
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__?.focusDisplay?.(${JSON.stringify(displaySnaps[0].id)});`);
        await sleep(500);
        const screenPath = path.join(rendersDir, "qa_webgpu_screen.png");
        const shot3 = await cdp.send("Page.captureScreenshot", { format: "png" });
        fs.writeFileSync(screenPath, Buffer.from(shot3.result?.data || shot3.data, "base64"));
        captures.webgpuScreen = screenPath;
        await cdp.evalJs(`window.__BLUEDRAFT_STUDIO__?.exitScreenFocus?.();`);
      }

      const rawTasks = (await cdp.evalJs(`window.__BD_LONGTASKS__ || []`)) || [];
      const maxLongTaskMs = rawTasks.reduce((m, t) => Math.max(m, t.duration || 0), 0);
      const totalLongTaskMs = rawTasks.reduce((s, t) => s + (t.duration || 0), 0);

      if (consoleErrors.length > 0) {
        blockers.push(...consoleErrors.map((e) => `WebGPU Console: ${e}`));
      }
      if (httpErrors.length > 0) {
        blockers.push(...httpErrors.map((e) => `WebGPU HTTP: ${e}`));
      }
      if (maxLongTaskMs > 400) {
        (strict ? blockers : warnings).push(`Main-thread longtask spike: max=${maxLongTaskMs}ms (${rawTasks.length} tasks)`);
      }

      timingsMs.chrome = Date.now() - tChrome;
      chromeReport = {
        passed: consoleErrors.length === 0 && httpErrors.length === 0,
        projectId: studioProjectId,
        loadMs,
        consoleErrors,
        httpErrors,
        longTasks: { count: rawTasks.length, maxMs: maxLongTaskMs, totalMs: totalLongTaskMs },
        durationMs: timingsMs.chrome,
      };
    } finally {
      cdp.cleanup();
      if (ownedServer) ownedServer.close();
    }
  }

  // ---------------------------------------------------------------------------
  // Phase 5: Stitch >=640px/tile Proof Contact Sheet + Write Consolidated Report
  // ---------------------------------------------------------------------------
  const verdict = blockers.length === 0 ? "PASS" : "FAIL";
  const proofSheetPath = outSheet ? path.resolve(outSheet) : path.join(rendersDir, "qa_proof_sheet.png");

  const sheetTiles = [];
  if (captures.webgpuAssembled) sheetTiles.push({ label: "WebGPU Companion — Assembled", path: captures.webgpuAssembled });
  if (captures.webgpuExploded) sheetTiles.push({ label: "WebGPU Companion — Exploded 100%", path: captures.webgpuExploded });
  if (captures.jolteonHero) sheetTiles.push({ label: "Jolteon Metal 3 PT (64 spp)", path: captures.jolteonHero });
  if (captures.webgpuScreen) sheetTiles.push({ label: "Live [sim.displays] Focus", path: captures.webgpuScreen });
  for (const d of diffResults.slice(0, 2)) {
    if (d.image && fs.existsSync(d.image)) {
      const iouStr = d.iou != null ? `IoU ${d.iou.toFixed(3)}` : "diff";
      sheetTiles.push({ label: `Edge Diff (${d.view}) — ${iouStr}`, path: d.image });
    }
  }

  const summaryBits = [
    metrics.triangles != null ? `${metrics.triangles.toLocaleString()} tris` : null,
    metrics.drawCalls != null ? `${metrics.drawCalls} draws` : null,
    metrics.fileSizeBytes != null ? `${(metrics.fileSizeBytes / 1024).toFixed(0)} KB` : null,
    gates.gltfValidator ? `gltf:${gates.gltfValidator.numErrors}err` : null,
    gates.verifyGeo ? `geo:${gates.verifyGeo.p0}P0` : null,
    gates.verifyTex ? `tex:${gates.verifyTex.p0}P0` : null,
    chromeReport ? `chrome:${chromeReport.consoleErrors.length}err maxLT=${chromeReport.longTasks.maxMs}ms` : null,
  ].filter(Boolean);

  let proofSheet = null;
  if (sheetTiles.length > 0) {
    const stitch = stitchProofSheet({
      outPath: proofSheetPath,
      tiles: sheetTiles,
      title: `${proj.name} (${proj.id})`,
      verdict,
      summaryLine: summaryBits.join("  |  "),
    });
    if (stitch.ok) {
      proofSheet = { path: proofSheetPath, dimensions: stitch.dimensions, tiles: sheetTiles.length };
    } else if (stitch.error) {
      warnings.push(`Proof contact sheet stitch failed: ${stitch.error}`);
    }
  }

  const report = {
    verdict,
    passed: verdict === "PASS",
    project: { id: proj.id, name: proj.name, dir: projectDir, category, partsCount },
    durationSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    blockers,
    warnings,
    metrics,
    build: buildSteps,
    gates,
    chrome: chromeReport,
    captures,
    proofSheet,
    timingsMs,
  };

  const reportPath = outReport ? path.resolve(outReport) : path.join(projectDir, "verify_and_capture_report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  report.reportPath = reportPath;
  return report;
}
