#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseIteration } from "../src/utils/iterations.ts";
import { bake } from "../server/baker.mjs";
import { runDoctor } from "../server/doctor.mjs";
import { checkForUpdates } from "../server/updates.mjs";
import { createCatalogProvider, createStudioServer, discoverProjects, writeLiveStageFile } from "../server/studio-server.mjs";
import { DesignBrain, DEFAULT_BRAIN_DIR } from "../server/brain.mjs";
import { renderProjectScreens } from "../server/render-screens.mjs";
import { runStudioVerify } from "../server/verify-studio.mjs";
import { runVerifyAndCapture } from "../server/verify-and-capture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function printHelp() {
  console.log(`bluedraft-companion — Live 3D/2D Engineering Workbench, Design Brain & Ecosystem CLI

USAGE:
  bluedraft-companion serve [dir...] [--port 4177] [--host 127.0.0.1] [--editorial-dir <dir>]
      Start live hot-reload 3D/2D studio server (defaults to bundled samples/ + registered workspaces).
  bluedraft-companion project <pack|inspect|unpack|edit|preview> ...
      Forward portable project commands to the Rust engine.
  bluedraft-companion registry mcp
      Search Studio Explore and assemble portable scenes through six stdio MCP tools.
  bluedraft-companion rehearse-structure <model.glb> <recipe.json> <new-directory>
  bluedraft-companion release-test <model.glb> <load.json> <new-directory>
  bluedraft-companion verify-phys <model.glb> <case.json>
      Run headless gravity and optional rail controls. Prints a physics receipt. Exit 6 for unverified results.
  bluedraft-companion doctor [--json]
      Audit bluedraft + sculta + jolteon + caulker + hullyeah + bonedry + gltf_validator + BlueDraft Baker (Rust).
  bluedraft-companion check-updates [--refresh] [--json]
      Check GitHub for newer releases or commits on BlueDraft Core, Bluedraft, and Baker.
  bluedraft-companion bake --in <raw.glb> --config <bake.json> --out <out.glb> [--res 2048] [--no-webp]
      Run BlueDraft Baker with these options.
  bluedraft-companion setup-depth [--parts]
      Add --parts for a separate worker reserved for local part studies.
      Build and check the local Metal depth helper on Apple silicon using cached weights.
  bluedraft-companion brain parts <lab|annotate|correct|teach|build|review|prepare|status|history|pair|forget> --scope <workspace> --project <project>
      Local owner only. Lab starts a temporary private browser session with --out <new-dir>.
      Build --isolate compares a single-photo outline without teaching marks or using project history.
      Use --front <photo> --out <new-dir> to annotate or build.
      Add --inspect for an offline mesh review, and optionally --point x,y in original pixels to focus a mixed collection.
      Use correct --front <photo> --labels <file.bdparts> [--source <stable-id>] with your saved marks.
      pair --front <photo> --side <right-angle-photo> --source <stable-id> teaches optional profiles. Build with --profiles.
      The default encoder requires setup-depth --parts or a current depth worker. Use --encoder cpu for a separate experimental collection.
      Teach or review with --front <photo> --source <id> and --labels <file.bdparts> or --mask <gray.png> --roles <roles.json>.
      Review checks the prior revision. Forget needs --source <id> or --all. Add --include-structure for joint withdrawal of linked inputs.
  bluedraft-companion brain structure <learn|build|review|status|forget> --scope <workspace> --project <project>
      Private photo examples. Use --front <photo> --out <new-directory>. Learn/review also require --side <matched orthogonal photo>.
  bluedraft-companion brain <subcommand>
      setup <dir> [--workspace <slug>] [--name <title>] [--taxonomy "a/b,c/d"]
      search "<query>" [--scope <ws>]
      install-model [--from <verified-directory>]
      setup-vision     (build the local macOS photo helper)
      recognize --photo <file> [--shape outline|opening] [--shape-view <1..4>] [--suggest-outline] [--compare-subjects|--reduce-background] [--angle side] [--photo <view>] [--scope <ws>] [--space <project>] [--asset <id> --ref <image>] [--require <terms>]
      status | history <id> | import-page <id> | export-page <id>
      brief [--photo <file> | --ref <name> | --asset <id> --check-photos] [--angle <view>] [--require "literal terms"] [--scope <ws>] [--query "..."] [--plan <plan_missing.json>] [--asset <id> --part <id>] [--objective family_relative|original_design|exact_replica] [--space <id>] [--no-discover]
      ingest <project-dir> [--scope <ws>]
      dream [--scope all]
      seed-mechanics [--force]   (seed verified mechanical/horological engineering reference pack)
      library search|blueprint|verify|export  (offline knowledge release)
      project bind|show  (owner-selected local sources)
      draft --file <layout.json> (bounded first placement)
      mcp    (start stdio JSON-RPC 2.0 MCP server for AI agents)
  bluedraft-companion iterate <project-id> [--label <change>] [--clean] [--port 4177]
      Start the next working iteration from the latest build. Use the returned directory.
  bluedraft-companion stage <project-dir> --stage <1..5> --phase <concept|blueprint|geometry|look_motion|verify> --status <running|done|error> --message "<text>" [--name <title>] [--port 4177]
      [--run <run-id>] [--task <substep>] [--part <path>] [--parts <id1,id2>] [--progress <done/total> [--unit <label>]] [--producer <tool>] [--attempt <n>] [--checkpoint <file> [--role <role>]] [--error-part <id>] [--suggestion <text>]
      [--project-id <slug> --iteration <number> [--project-title <title>] [--label <change>]]
      Emit a live milestone heartbeat into <project-dir>/live_stage.json (emit "running" before authoring work begins). Legacy 1..7 stage/phase names are normalized automatically.
  bluedraft-companion environment shot <set-folder> --plan <json> --out <new-folder> [--render] [--video] [--frames 0,12,24] [--reuse <shot-folder>] [--cache LOCAL-FOLDER] [--cache-mb N] [--scout 0,12,24] [--no-geometry-reuse]
  bluedraft-companion environment export <project-id> --out <new-folder> [--camera NAME] [--look NAME] [--seat chase|cab|side --at METRES] [--split] [--require-clear] [--cache LOCAL-FOLDER] [--cache-mb N]
      Capture a local 1080p still, portable GLB set, Jolteon scripts, recipe and placement report.
  bluedraft-companion render-screens <project-dir> [--out-dir <dir>] [--port 4177]
      Export pixel-exact live [sim.displays] emissive PNGs + manifest for Metal 3 PT256 parity.
  bluedraft-companion film prepare <project-id> <trusted-source.bdproject> [--replace] [--preview] [--variant NAME --swatch '#RRGGBB']
      Pin a tested local-only source for Rebuild & play. Preview allows nonblocking advisories.
  bluedraft-companion film export <project-id> --out <new-folder> [--variant NAME] [--ratio 4:5|16:9|9:16] [--highlights] [--replay] [--model] [--silent] [--graphics story|logo|clean] [--port 4177] [--limit seconds]
      Rebuild a prepared source and download a local movie, cover and verification reports in Chrome.
  bluedraft-companion film player <delivery-folder> --out <new-file.html>
      Create a local interactive player that embeds the complete, extractable GLB from --model.
  bluedraft-companion film verify <project-id> [--variant NAME] [--ratio 4:5|16:9|9:16] [--port 4177] [--limit seconds]
      Measure Rebuild & play through the last frame in Chrome.
  bluedraft-companion editorial build <timeline.json> --workspace <dir> [--cache <dir>] [--label <name>] [--dry-run] [--json]
      Build a unified multi-shot editorial timeline with incremental caching, 48 kHz audio mix, A/V sync QA, and atomic revision staging.
  bluedraft-companion editorial status <workspace> [--json]
      Show accepted revision, verification integrity, revision history, and any isolated failed staging entries.
  bluedraft-companion editorial rollback <workspace> --revision <rev-id> [--json]
      Atomically roll back accepted.json and current to a previously committed verified revision.
  bluedraft-companion editorial mcp [--root <dir>]
      Start stdio JSON-RPC 2.0 MCP server exposing editorial workspace, 0-retrace audio mix, build, and rollback tools.
  bluedraft-companion produce <spec.bp.toml> [--clay --plan review.json | --plan production.json] [--prefer speed|quality] [--dry-run] [--reel] [--frame-cache DIR] [--skip-dfm] [--incremental | --reuse-renders] [--web] [--force] [--require-release] [--json]
      Native strict build, validation, packaged sources, Metal four-view, optional Metal 3 sequence reel, and live WebGPU checks (separate technical/visual/release verdicts).
  bluedraft-companion reel <project-dir> [--mode auto|turntable|rig|reel] [--prefer speed|quality] [--denoise atrous|oidn|off] [--guide] [--res WxH] [--spp N] [--frames N] [--fps N] [--clip NAME] [--frame-cache DIR] [--out FILE.mp4] [--dry-run] [--json]
      Render a photoreal Metal 3 turntable or articulated rig hero MP4 in 2-5s via resident jolteon sequence with framing & grounding QA.
  bluedraft-companion decide <stage1|stage3|stage5|spatial|router> <project-dir> [--option-set <json>] [--media <path>] [--allow-capture-upload] [--log <file>] [--json]
      Run an opt-in Gemini Decision 2 calibrated gate (~150ms, 0 output tokens; offline-first no-op without GEMINI_API_KEY).
  bluedraft-companion verify [--source <project-dir> | --all] [--project <id>] [--port 4177] [--screenshots <dir>] [--json] [--strict]
      Run automated headless Chrome WebGPU regression QA across hosted studio models (0 console/HTTP errors, tabs, explode, live [sim]).
  bluedraft-companion verify-and-capture <project-id-or-dir> [--skip-build] [--skip-chrome] [--skip-jolteon] [--skip-diff] [--port 4177] [--out-sheet <png>] [--out-report <json>] [--strict] [--json]
      One-shot composite QA gate: [optional solve->sculta->bake] + verify-geo + dfm + verify-tex + diff + gltf_validator + jolteon + single WebGPU CDP capture (Assembled/Exploded/longtasks) + >=640px/tile proof sheet.
  bluedraft-companion install-plugin [--target ~/.gemini/config/plugins/bluedraft-companion]
      Symlink the bundled Antigravity plugin (BlueDraft MCP + Design Brain MCP + skill + rules).
`);
}

function flagValue(list, flag) {
  const idx = list.indexOf(flag);
  return idx >= 0 && list[idx + 1] ? list[idx + 1] : null;
}

const args = process.argv.slice(2);
const cmd = args[0] || "help";

if (cmd === "help" || cmd === "--help" || cmd === "-h") {
  printHelp();
  process.exit(0);
}

if (cmd === "rehearse-structure") {
  try {
    if (args.length !== 4) throw Error("Usage: bluedraft-companion rehearse-structure <model.glb> <recipe.json> <new-directory>");
    const { runStructure }=await import("../server/structure/native.mjs");
    const { hashJSON }=await import("../server/structure/assembly.mjs");
    const { sha256 }=await import("../server/physics-geometry.mjs");
    const source=fs.readFileSync(args[1]),recipe=JSON.parse(fs.readFileSync(args[2],"utf8"));
    const dir=path.resolve(args[3]);
    fs.mkdirSync(dir,{mode:0o700});
    const result=await runStructure({source,recipe,dir,instance:"local",revision:hashJSON([sha256(source),recipe])});
    console.log(JSON.stringify(result));
    if(result.status!=="verified")process.exitCode=1;
  } catch(error) {
    console.error(error.message);
    process.exitCode=2;
  }
  process.exit(process.exitCode);
}

if (cmd === "release-test") {
  try {
    if (args.length !== 4) throw Error("Usage: bluedraft-companion release-test <model.glb> <load.json> <new-directory>");
    const { exportRelease } = await import("../server/axial-release.mjs");
    console.log(JSON.stringify(await exportRelease(...args.slice(1).map(p=>path.resolve(p)))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
  process.exit(process.exitCode);
}

if (cmd === "verify-phys") {
  try {
    if (args.length !== 3) throw Error("Usage: bluedraft-companion verify-phys <model.glb> <case.json>");
    const { verifyPhysics } = await import("../server/gravity-verify.mjs");
    const { receipt, validation } = await verifyPhysics({
      glb: fs.readFileSync(args[1]), scenario: JSON.parse(fs.readFileSync(args[2], "utf8")),
    });
    fs.writeFileSync(1, JSON.stringify(receipt, null, 2) + "\n");
    process.exitCode = validation.certified ? 0 : 6;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
  process.exit(process.exitCode);
}

if (cmd === "setup-depth") {
  try {
    const parts = args.length === 2 && args[1] === "--parts";
    if (args.length !== 1 && !parts) throw Error("Usage: bluedraft-companion setup-depth [--parts]");
    const { setupDepth } = await import("./setup-depth.mjs");
    const dest = parts ? (await import("../server/component-depth.mjs")).partsHelper() : undefined;
    console.log(JSON.stringify(await setupDepth(dest), null, 2));
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

if (cmd === "environment") {
  try {
    if (args[1] === "shot") {
      const { runShot } = await import("../server/environment-shot.mjs");
      await runShot(args.slice(2));
    } else {
      const { runEnvironmentExport } = await import("../server/environment-delivery.mjs");
      await runEnvironmentExport(args.slice(1));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}

if (cmd === "registry" && args[1] === "mcp") {
  const { serve } = await import("../server/registry/mcp.mjs");
  await serve();
  process.exit(0);
}

if (cmd === "decide") {
  try {
    const sub = args[1] || "";
    const targetDir = path.resolve(args[2] || ".");
    const {
      runStage1SheetGate,
      runStage3ClayGate,
      runStage5VisualQaGate,
      runSpatialTriageGate,
      runRepairRouterGate,
    } = await import("../server/decision-gates.mjs");
    let result;
    if (sub === "stage1") {
      result = await runStage1SheetGate(targetDir);
    } else if (sub === "stage3") {
      const reviewPath = path.join(targetDir, "checks", "clay-review.json");
      const review = JSON.parse(fs.readFileSync(reviewPath, "utf8"));
      result = await runStage3ClayGate(targetDir, review.clay, {
        referencePath: path.join(targetDir, review.clay.reference),
        sheetPath: path.join(targetDir, review.sheet),
        comparisonPath: path.join(targetDir, review.comparison),
      });
    } else if (sub === "stage5") {
      const bp = fs.existsSync(path.join(targetDir, "blueprint.json"))
        ? JSON.parse(fs.readFileSync(path.join(targetDir, "blueprint.json"), "utf8"))
        : null;
      const rendersDir = path.join(targetDir, "renders");
      const captures = fs.existsSync(rendersDir)
        ? fs.readdirSync(rendersDir).filter(f => /\.(png|jpe?g|webp)$/i.test(f)).sort().map(f => path.join("renders", f))
        : [];
      const checksDir = path.join(targetDir, "checks");
      const browserScreenshots = fs.existsSync(checksDir)
        ? fs.readdirSync(checksDir).filter(f => /\.(png|jpe?g|webp)$/i.test(f)).sort().map(f => path.join(checksDir, f))
        : [];
      const heroRef = ["refs/hero.jpg", "refs/concept_hero.jpg", "refs/front.jpg"]
        .map(rel => path.join(targetDir, rel))
        .find(p => fs.existsSync(p)) || null;
      result = await runStage5VisualQaGate(targetDir, { blueprint: bp, captures, browserScreenshots, referencePath: heroRef });
    } else if (sub === "spatial") {
      const optFile = flagValue(args, "--option-set");
      if (!optFile) throw Error("decide spatial requires --option-set <option_set.json>");
      const optionSet = JSON.parse(fs.readFileSync(path.resolve(optFile), "utf8"));
      const mediaPaths = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--media" && args[i + 1]) mediaPaths.push(path.resolve(args[i + 1]));
      }
      result = await runSpatialTriageGate(targetDir, {
        optionSet,
        mediaPaths,
        allowCaptureUpload: args.includes("--allow-capture-upload"),
      });
    } else if (sub === "router") {
      const logFile = flagValue(args, "--log");
      const diag = logFile ? fs.readFileSync(path.resolve(logFile), "utf8") : (flagValue(args, "--text") || "");
      result = await runRepairRouterGate(targetDir, diag);
    } else {
      throw Error("Usage: bluedraft-companion decide <stage1|stage3|stage5|spatial|router> <project-dir> [options]");
    }
    console.log(JSON.stringify(result, null, 2));
    process.exit(result?.status === "failed" ? 3 : 0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

if (cmd === "project") {
  const { default: runner } = await import("../server/project-runner.cjs");
  try { runner.cliVersion(); } catch (error) { console.error(error.message); process.exit(1); }
  const result=spawnSync(process.env.BLUEDRAFT_BIN||"bluedraft",args,{stdio:"inherit"});
  if(result.error) console.error(result.error.message);
  process.exit(result.status??1);
}

if (cmd === "doctor") {
  const rep = runDoctor();
  if (args.includes("--json")) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(`BlueDraft Ecosystem Doctor (${rep.platform}, Node ${rep.nodeVersion})`);
    console.log(
      `Status: ${rep.ready ? "READY" : "CORE TOOLS UNAVAILABLE"} (${rep.installedCount}/${rep.totalCount} installed)\n`
    );
    for (const t of rep.tools) {
      const icon = t.installed && t.compatible !== false ? "✓" : t.tier === "core" ? "✗" : "○";
      const ver = t.installed ? t.version : `MISSING — ${t.installHint}`;
      console.log(`  ${icon} [${t.tier.padEnd(11)}] ${t.name.padEnd(32)} ${ver}`);
    }
  }
  process.exit(rep.ready ? 0 : 1);
}

if (cmd === "check-updates") {
  const rep = await checkForUpdates({ force: args.includes("--refresh") });
  if (args.includes("--json")) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(`BlueDraft Update Check (${rep.checkedAt}${rep.cached ? ", cached" : ""})`);
    console.log(
      rep.offline
        ? "Status: OFFLINE (could not reach GitHub)\n"
        : rep.hasUpdate
          ? `Status: ${rep.updateCount} UPDATE(S) AVAILABLE\n`
          : "Status: ALL UP TO DATE\n"
    );
    for (const c of rep.components) {
      const icon = c.status === "up-to-date" ? "✓" : c.status === "offline" ? "○" : "↑";
      const cur = c.installedVersion ? `v${c.installedVersion}${c.installedShortSha ? " @" + c.installedShortSha : ""}` : "not installed";
      const lat = c.latestVersion ? `v${c.latestVersion}${c.latestShortSha ? " @" + c.latestShortSha : ""}` : c.latestShortSha ? "@" + c.latestShortSha : "unknown";
      console.log(`  ${icon} ${c.name.padEnd(22)} ${cur.padEnd(20)} → ${lat.padEnd(20)} [${c.status}]`);
      if (c.reason && c.status !== "up-to-date") console.log(`      ${c.reason}`);
    }
    if (rep.hasUpdate) {
      console.log("\nPrompt for your AI agent:\n" + rep.aiPrompt);
    }
  }
  process.exit(0);
}

if (cmd === "bake") {
  process.exit(bake(args.slice(1)));
}

if (cmd === "brain") {
  const sub = args[1] || "help";
  const subArgs = args.slice(2);

  if (sub === "library") {
    const {libraryCommand}=await import("@bluedraft/brain/bin/knowledge.mjs");
    console.log(JSON.stringify(libraryCommand(subArgs,flagValue),null,2));
    process.exit(0);
  }
  if (sub === "mcp") {
    const mcpJs = path.join(REPO_ROOT, "server", "brain-mcp.mjs");
    const res = spawnSync(process.execPath, [mcpJs], { stdio: "inherit" });
    process.exit(res.status ?? 0);
  }

  if (sub === "setup-vision") {
    const { setupVision } = await import("@bluedraft/brain/bin/brain-vision.mjs");
    console.log(JSON.stringify(await setupVision(), null, 2));
    process.exit(0);
  }
  if (sub === "install-model") {
    const { installBrainModel } = await import("@bluedraft/brain/bin/brain-model.mjs");
    const source = flagValue(subArgs, "--from");
    if (subArgs.includes("--from") && !source) throw Error("A local model directory is required");
    console.log(JSON.stringify(await installBrainModel(source), null, 2));
    process.exit(0);
  }
  const brainDir = flagValue(subArgs, "--brain") || DEFAULT_BRAIN_DIR;
  const brain = new DesignBrain(brainDir);

  try {
    if (sub === "parts") {
      const { componentCommand } = await import("../server/component-command.mjs");
      console.log(JSON.stringify(await componentCommand(brain, subArgs), null, 2));
    } else if (sub === "structure") {
      const { structureCommand } = await import("../server/structure.mjs");
      console.log(JSON.stringify(await structureCommand(brain, subArgs, flagValue), null, 2));
    } else if (sub === "draft" || sub === "project") {
      const {privateCommand}=await import("@bluedraft/brain/bin/knowledge.mjs");
      console.log(JSON.stringify(privateCommand(brain,sub,subArgs,flagValue),null,2));
    } else if (sub === "setup") {
      const dir = subArgs.find((a) => !a.startsWith("-"));
      if (!dir) {
        console.error("Usage: bluedraft-companion brain setup <dir> [--workspace <slug>] [--taxonomy \"a/b,c/d\"]");
        process.exit(2);
      }
      const taxRaw = flagValue(subArgs, "--taxonomy");
      const out = brain.setupProjectWorkspace({
        rootDir: dir,
        workspace: flagValue(subArgs, "--workspace") || undefined,
        name: flagValue(subArgs, "--name") || undefined,
        description: flagValue(subArgs, "--description") || "",
        taxonomyHints: taxRaw ? taxRaw.split(",").map((s) => s.trim()).filter(Boolean) : [],
      });
      console.log(JSON.stringify(out, null, 2));
    } else if (sub === "search") {
      const valued = new Set(["--scope","--space","--branch","--edition","--exclude-page"]);
      const q = subArgs.find((a,i) => !a.startsWith("-")&&!valued.has(subArgs[i-1])) || "";
      const {resolveBrainCapability,filterBrainSearchResults} = await import("@bluedraft/brain/access-policy.mjs");
      const provider = createCatalogProvider(brain);
      try {
        const selection={edition:flagValue(subArgs,"--edition"),branch:flagValue(subArgs,"--branch")};
        const cap = resolveBrainCapability({...selection,scope:flagValue(subArgs,"--scope"),spaceProject:flagValue(subArgs,"--space"),
          excludePage:flagValue(subArgs,"--exclude-page"),
          discover:subArgs.includes("--no-discover") ? false : undefined},
          {purpose:"search",projectBrief:provider.projectBrief,catalogProjects:provider.getProjects()});
        const {searchOptions}=await import("../server/brain-retrieval.mjs");
        const hits = brain.search({query:q,...searchOptions(cap,selection)});
        console.log(JSON.stringify(filterBrainSearchResults(hits,cap), null, 2));
      } finally { provider.photos.close(); }
    } else if (sub === "recognize") {
      const { recognizeFlags } = await import("@bluedraft/brain/bin/brain-vision.mjs");
      const provider=createCatalogProvider(brain);
      try {
        const result = await recognizeFlags(provider, subArgs, flagValue);
        for(const p of result.patterns) delete p.examples;
        console.log(JSON.stringify(result,null,2));
      } finally { provider.photos.close(); }
    } else if (sub === "brief") {
      const scope = flagValue(subArgs, "--scope");
      const query = flagValue(subArgs, "--query") || "";
      const planFile = flagValue(subArgs, "--plan");
      const planMissing = planFile ? JSON.parse(fs.readFileSync(planFile, "utf8")) : null;
      const provider=createCatalogProvider(brain);
      try {
        const images=subArgs.some(a=>["--photo","--ref","--angle"].includes(a))
          ? await (await import("@bluedraft/brain/bin/brain-vision.mjs")).photoArguments(subArgs) : undefined;
        const result=await provider.referenceBrief({
        includePhotoCheck: subArgs.includes("--check-photos"),
        scope:scope || (images && !subArgs.includes("--asset") ? "live" : undefined),images,query,planMissing,requiredTerms:(await import("@bluedraft/brain/bin/brain-vision.mjs")).requiredFlags(subArgs),assetId:flagValue(subArgs,"--asset"),partId:flagValue(subArgs,"--part"),
        edition:flagValue(subArgs,"--edition")||undefined,branch:flagValue(subArgs,"--branch")||undefined,
        objective:flagValue(subArgs,"--objective")||undefined,spaceProject:flagValue(subArgs,"--space"),
        discover:subArgs.includes("--no-discover")?false:subArgs.includes("--discover")?true:undefined
      });
      console.log(JSON.stringify(result,null,2));
      } finally { provider.photos.close(); }
    } else if(sub==="status") {
      console.log(JSON.stringify({database:brain.dbPath,model:brain.vectors.id,warning:brain.vectors.warning,
        pages:brain.db.prepare("SELECT count(*) as n FROM pages").get().n,
        vectors:brain.db.prepare("SELECT count(*) as n FROM signatures").get().n,
        mirrorConflicts:brain.mirrorConflicts},null,2));
    } else if(sub==="export-page") {
      process.stdout.write(brain.mirrorText(subArgs[0] || ""));
    } else if(sub==="history" || sub==="import-page") {
      const id=subArgs[0];
      if(!id || id.startsWith("-"))throw Error("A page ID is required");
      console.log(JSON.stringify(sub==="history"?brain.history(id):brain.reindexFromDisk(id),null,2));
    } else if (sub === "ingest") {
      const dir = subArgs.find((a) => !a.startsWith("-"));
      if (!dir) {
        console.error("Usage: bluedraft-companion brain ingest <project-dir> [--scope <ws>]");
        process.exit(2);
      }
      const abs = path.resolve(dir);
      const found = discoverProjects([abs], brain);
      const manifest = found.find((p) => path.resolve(p.dir) === abs) || found[0];
      if (!manifest) {
        console.error(`No BlueDraft project found in ${abs}`);
        process.exit(1);
      }
      const out = brain.ingestProject(manifest, { scope: flagValue(subArgs, "--scope") || manifest.workspace });
      console.log(JSON.stringify(out, null, 2));
    } else if (sub === "dream") {
      const scope = flagValue(subArgs, "--scope") || "all";
      console.log(JSON.stringify(brain.dream({ scope }), null, 2));
    } else if (sub === "seed-mechanics") {
      const force = subArgs.includes("--force");
      console.log(JSON.stringify(brain.seedMechanicalKnowledgePack({ force }), null, 2));
    } else {
      printHelp();
    }
  } finally {
    brain.close();
  }
  process.exit(0);
}

if (cmd === "iterate") {
  const key = args[1];
  const port = Number(flagValue(args, "--port") || 4177);
  if (!key || key.startsWith("-") || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("Usage: bluedraft-companion iterate <project-id> [--label <change>] [--clean] [--port 4177]");
    process.exit(2);
  }
  const url = "http://127.0.0.1:" + port;
  try {
    const catalog = await (await fetch(url + "/api/catalog?refresh=1")).json();
    if (!catalog.canIterate) throw Error("Restart Bluedraft with iteration support.");
    const group = catalog.series.find(s => !s.archived && s.projectId === key);
    const id = group?.iterations[0].id ??
      [...catalog.projects, ...catalog.iterations].find(p => !p.archived && p.id === key)?.id;
    if (!id) throw Error("Unknown or archived project: " + key);
    const response = await fetch(url + "/api/projects/" + encodeURIComponent(id) + "/iterations", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: flagValue(args, "--label"), clean:args.includes("--clean") }),
    });
    const saved = await response.json();
    if (!response.ok) throw Error(saved.error);
    console.log(JSON.stringify(saved, null, 2));
  } catch (error) {
    console.error("Could not start an iteration on " + url + ". " + error.message);
    process.exit(1);
  }
  process.exit(0);
}

if (cmd === "stage-stream") {
  const {recordBuildStream} = await import("../server/creation-evidence.mjs");
  await recordBuildStream(args[1], args[2], args[3], process.stdin, writeLiveStageFile);
  process.exit(0);
}

if (cmd === "stage") {
  const dir = args.slice(1).find((a) => !a.startsWith("-"));
  if (!dir) {
    console.error("Usage: bluedraft-companion stage <dir> --stage <1..7> --phase <key> --status running|done --message \"...\"");
    process.exit(2);
  }
  const subArgs = args.slice(1);
  const projectId = flagValue(subArgs, "--project-id");
  const number = flagValue(subArgs, "--iteration");
  const iteration = parseIteration({
    projectId, number: Number(number),
    title: flagValue(subArgs, "--project-title"), label: flagValue(subArgs, "--label"),
  });
  const flags = ["--project-id", "--iteration", "--project-title", "--label"];
  const hasIteration = flags.some(flag => subArgs.includes(flag));
  if (hasIteration && !iteration) {
    console.error("Supply a lowercase --project-id slug and a positive integer --iteration together.");
    process.exit(2);
  }
  const state = writeLiveStageFile(dir, {
    iteration: hasIteration ? iteration : undefined,
    name: flagValue(subArgs, "--name") || undefined,
    category: flagValue(subArgs, "--category") || undefined,
    description: flagValue(subArgs, "--description") || undefined,
    stage: Number(flagValue(subArgs, "--stage") || 1),
    phase: flagValue(subArgs, "--phase") || "concept",
    status: flagValue(subArgs, "--status") || "running",
    message: flagValue(subArgs, "--message") || "",
    runId: flagValue(subArgs, "--run") || undefined,
    requireRun:subArgs.includes("--if-current"),
    task: flagValue(subArgs, "--task") || undefined,
    partPath: flagValue(subArgs, "--part") || undefined,
    parts: flagValue(subArgs, "--parts") || undefined,
    progress: flagValue(subArgs, "--progress") || undefined,
    unit: flagValue(subArgs, "--unit") || undefined,
    producer: flagValue(subArgs, "--producer") || undefined,
    attempt: flagValue(subArgs, "--attempt") ? Number(flagValue(subArgs, "--attempt")) : undefined,
    checkpointFile: flagValue(subArgs, "--checkpoint") || undefined,
    checkpointRole: flagValue(subArgs, "--role") || undefined,
    errorPart: flagValue(subArgs, "--error-part") || undefined,
    suggestion: flagValue(subArgs, "--suggestion") || undefined,
  });
  const port = Number(flagValue(subArgs, "--port") || 4177);
  try {
    await fetch(`http://127.0.0.1:${port}/api/live/ping`, { method: "POST" });
  } catch {
    // non-fatal if studio server isn't running on default port
  }
  console.log(JSON.stringify(state, null, 2));
  process.exit(0);
}

if (cmd === "render-screens") {
  const dir = args.slice(1).find((a) => !a.startsWith("-"));
  if (!dir) {
    console.error("Usage: bluedraft-companion render-screens <project-dir> [--out-dir <dir>] [--port 4177]");
    process.exit(2);
  }
  const subArgs = args.slice(1);
  const out = await renderProjectScreens({
    projectDir: dir,
    outDir: flagValue(subArgs, "--out-dir"),
    port: Number(flagValue(subArgs, "--port") || 4177),
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

if (cmd === "film") {
  const { parseArgs } = await import("node:util");
  if (args[1] === "player") {
    try {
      process.env.NODE_ENV = "production";
      const { writePlayer } = await import("../server/film-player.mjs");
      const { values, positionals } = parseArgs({
        args: args.slice(2), allowPositionals: true, options: { out: { type: "string" } },
      });
      if (positionals.length !== 1) throw Error("Expected a delivery folder from film export --model.");
      const result = await writePlayer(positionals[0], values.out);
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  }
  if (args[1] === "export" || args[1] === "verify") {
    try {
      const { optionsForFilm, deliverFilm } = await import("../server/film-delivery.mjs");
      const { values, positionals } = parseArgs({ args: args.slice(2), allowPositionals: true, options: {
        variant: { type: "string" }, ratio: { type: "string" }, port: { type: "string" },
        limit: { type: "string" }, out: { type: "string" }, graphics: { type: "string" },
        silent: { type: "boolean" }, highlights: { type: "boolean" }, replay: { type: "boolean" },
        model: { type: "boolean" }
      } });
      if (positionals.length !== 1) throw Error("Expected a prepared project ID.");
      const result = await deliverFilm(optionsForFilm(args[1], positionals[0], values));
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.within_limit === false ? 1 : 0);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  }
  const { prepareFilm } = await import("../server/creation-film.mjs");
  const { values, positionals } = parseArgs({ args: args.slice(1), allowPositionals: true, options: {
    replace: { type: "boolean" }, preview: { type: "boolean" }, variant: {type:"string"}, swatch: {type:"string"}
  } });
  if (positionals.length !== 3 || positionals[0] !== "prepare") {
    console.error("Usage: bluedraft-companion film prepare <project-id> <trusted-source.bdproject> [--replace] [--preview] [--variant NAME --swatch '#RRGGBB']");
    process.exit(2);
  }
  try {
    const receipt = await prepareFilm(positionals[1], positionals[2], values);
    fs.writeFileSync(1, JSON.stringify(receipt, null, 2) + "\n");
  } catch (error) {
    console.error(error.detail || error.message);
    process.exit(1);
  }
  process.exit(0);
}

if (cmd === "reel") {
  const { parseArgs } = await import("node:util");
  const { renderSequenceReel } = await import("../server/sequence-reel.mjs");
  const { values, positionals } = parseArgs({
    args: args.slice(1),
    allowPositionals: true,
    options: {
      model: { type: "string" },
      mode: { type: "string" },
      prefer: { type: "string" },
      denoise: { type: "string" },
      guide: { type: "boolean" },
      env: { type: "string" },
      res: { type: "string" },
      spp: { type: "string" },
      fps: { type: "string" },
      frames: { type: "string" },
      clip: { type: "string" },
      "frame-cache": { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  if (positionals.length !== 1) {
    console.error("Usage: bluedraft-companion reel <project-dir> [--mode auto|turntable|rig|reel] [--prefer speed|quality] [--dry-run] [--json]");
    process.exit(2);
  }
  const result = await renderSequenceReel(positionals[0], {
    model: values.model || null,
    mode: values.mode || "auto",
    prefer: values.prefer || null,
    denoise: values.denoise || null,
    guide: Boolean(values.guide),
    env: values.env || "auto",
    res: values.res || "960x540",
    spp: values.spp != null ? Number(values.spp) : null,
    fps: values.fps != null ? Number(values.fps) : 24,
    frames: values.frames != null ? Number(values.frames) : null,
    clip: values.clip || null,
    frameCache: values["frame-cache"] || null,
    outVideo: values.out || null,
    dryRun: Boolean(values["dry-run"]),
  });
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.dryRun) {
    console.log(`REEL DRY-RUN (${result.mode}, clip=${result.clip || "none"}): ${result.plan.frames}f, est_traces=${result.plan.estimated_traces}, cached=${result.plan.cached_hits}`);
    for (const r of result.plan.recommendations || []) console.log("  - " + r);
  } else {
    const t = result.timelog;
    console.log(`REEL ${result.video} (${t.width}x${t.height} spp=${t.spp} denoise=${t.denoise} ${t.frames}f in ${t.total_s.toFixed(2)}s, ${t.ms_per_frame.toFixed(1)} ms/f, clipped=${t.qa?.clipped_count ?? 0}, drift=${t.qa?.ground_drift_m ?? 0}m)`);
    for (const w of result.qaWarnings || []) console.log("  WARN: " + w);
  }
  process.exit(0);
}

if (cmd === "editorial") {
  const { parseArgs } = await import("node:util");
  const { buildEditorial, clearOrphanedLock, editorialStatus, recoverWorkspace, rollbackEditorialWorkspace } = await import(
    "../server/editorial.mjs"
  );
  const sub = args[1];
  const wantJson = args.includes("--json");
  try {
    if (sub === "build") {
      const { values, positionals } = parseArgs({
        args: args.slice(2),
        allowPositionals: true,
        options: {
          workspace: { type: "string" },
          cache: { type: "string" },
          label: { type: "string" },
          "dry-run": { type: "boolean" },
          json: { type: "boolean" },
        },
      });
      if (positionals.length !== 1 || !values.workspace) {
        console.error("Usage: bluedraft-companion editorial build <timeline.json> --workspace <dir> [--cache <dir>] [--label <name>] [--dry-run] [--json]");
        process.exit(2);
      }
      const result = await buildEditorial(positionals[0], {
        workspace: values.workspace,
        cacheDir: values.cache || null,
        label: values.label || null,
        dryRun: Boolean(values["dry-run"]),
      });
      if (values.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.dryRun) {
        console.log(`EDITORIAL DRY-RUN (${result.title}): ${result.shots.length} shots`);
        for (const s of result.shots) {
          console.log(`  - ${s.id} (${s.kind}): ${s.cacheHit ? "CACHE HIT" : "MISS"} frames=${s.framesTotal ?? "?"}`);
        }
      } else {
        const s = result.summary;
        console.log(
          `EDITORIAL ACCEPTED ${result.revisionId} (${s.framesTotal}f, traced=${s.framesTraced}, cached=${s.framesCached}, picCacheHit=${s.timelinePictureCacheHit}, audioCacheHit=${s.audioCacheHit}, total=${result.timingsMs.total}ms)`,
        );
        console.log(`  film: ${result.filmPath}`);
      }
      process.exit(0);
    }
    if (sub === "status") {
      const { values, positionals } = parseArgs({
        args: args.slice(2),
        allowPositionals: true,
        options: { json: { type: "boolean" } },
      });
      if (positionals.length !== 1) {
        console.error("Usage: bluedraft-companion editorial status <workspace> [--json]");
        process.exit(2);
      }
      const st = await editorialStatus(positionals[0]);
      if (values.json) console.log(JSON.stringify(st, null, 2));
      else {
        console.log(
          `EDITORIAL WORKSPACE ${st.workspace}: accepted=${st.acceptedRevisionId || "none"} verified=${st.acceptedVerified} revisions=${st.revisions.length} staging=${st.stagingEntries.length}`,
        );
        for (const b of st.acceptedBlockers || []) console.log(`  BLOCKER: ${b}`);
      }
      process.exit(st.acceptedVerified === false ? 1 : 0);
    }
    if (sub === "rollback") {
      const { values, positionals } = parseArgs({
        args: args.slice(2),
        allowPositionals: true,
        options: { revision: { type: "string" }, json: { type: "boolean" } },
      });
      if (positionals.length !== 1 || !values.revision) {
        console.error("Usage: bluedraft-companion editorial rollback <workspace> --revision <rev-id> [--json]");
        process.exit(2);
      }
      const res = await rollbackEditorialWorkspace(positionals[0], values.revision);
      if (values.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`EDITORIAL ROLLED BACK -> ${res.revisionId} (${res.revisionDir})`);
      process.exit(0);
    }
    if (sub === "recover") {
      const { values, positionals } = parseArgs({
        args: args.slice(2),
        allowPositionals: true,
        options: {
          "sync-timeline": { type: "boolean" },
          "clear-orphaned-lock": { type: "boolean" },
          json: { type: "boolean" },
        },
      });
      if (positionals.length !== 1) {
        console.error(
          "Usage: bluedraft-companion editorial recover <workspace> [--clear-orphaned-lock] [--sync-timeline] [--json]",
        );
        process.exit(2);
      }
      let lockCleared = null;
      if (values["clear-orphaned-lock"]) {
        lockCleared = await clearOrphanedLock(positionals[0]);
      }
      const res = await recoverWorkspace(positionals[0], {
        syncTimeline: Boolean(values["sync-timeline"]),
        requiredArtifacts: ["film.mp4"],
      });
      const out = lockCleared ? { ...res, lockCleared } : res;
      if (values.json) console.log(JSON.stringify(out, null, 2));
      else console.log(`EDITORIAL RECOVERED -> ${res.revisionId || "none"} (current=${res.repairedCurrent}, timeline=${res.syncedTimeline})`);
      process.exit(0);
    }
    if (sub === "export") {
      const { exportEditorialDelivery } = await import("../server/editorial-notes.mjs");
      const { values, positionals } = parseArgs({
        args: args.slice(2),
        allowPositionals: true,
        options: {
          "cover-frame": { type: "string" },
          "allow-unready": { type: "boolean" },
          "expected-revision": { type: "string" },
          json: { type: "boolean" },
        },
      });
      if (positionals.length !== 1) {
        console.error(
          "Usage: bluedraft-companion editorial export <workspace> [--cover-frame <n>] [--expected-revision <rev>] [--allow-unready] [--json]",
        );
        process.exit(2);
      }
      const wsDir = path.resolve(positionals[0]);
      const coverFrame =
        values["cover-frame"] !== undefined
          ? /^\d+$/.test(values["cover-frame"])
            ? Number(values["cover-frame"])
            : Number.NaN
          : null;
      const res = await exportEditorialDelivery(wsDir, path.basename(wsDir), {
        expectedRevisionId: values["expected-revision"] || null,
        coverFrame,
        allowUnready: Boolean(values["allow-unready"]),
      });
      if (values.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(
          `EDITORIAL EXPORTED ${res.revisionId} (releaseReady=${res.delivery.releaseReady}) -> ${res.exportDir}`,
        );
      }
      process.exit(0);
    }
    if (sub === "mcp") {
      const { parseArgs } = await import("node:util");
      const { serve } = await import("../server/editorial-mcp.mjs");
      const { values } = parseArgs({
        args: args.slice(2),
        allowPositionals: false,
        options: { root: { type: "string" } },
      });
      await serve({ editorialRoot: values.root || null });
      process.exit(0);
    }
    console.error("Usage: bluedraft-companion editorial <build|status|rollback|recover|export|mcp> ...");
    process.exit(2);
  } catch (err) {
    if (wantJson) console.log(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
    else console.error(err?.message || String(err));
    process.exit(1);
  }
}

if (cmd === "produce") {
  const { parseArgs } = await import("node:util");
  const { produce, computeProduceExitCode, formatProduceSummary } = await import("../server/produce.mjs");
  const wantJson = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({ args: args.slice(1), allowPositionals: true, options: {
      clay: { type: "boolean" }, incremental: { type: "boolean" }, "reuse-renders": { type: "boolean" }, web: { type: "boolean" },
      plan: { type: "string" }, "skip-dfm": { type: "boolean" }, force: { type: "boolean" }, json: { type: "boolean" },
      prefer: { type: "string" }, "dry-run": { type: "boolean" }, reel: { type: "boolean" }, "frame-cache": { type: "string" },
      "require-release": { type: "boolean" },
    } });
    if (positionals.length !== 1) throw Object.assign(Error("Expected one .bp.toml file"), { exitCode: 2 });
    if (values["require-release"] && (values.clay || values["dry-run"])) {
      throw Object.assign(Error("--require-release cannot be combined with --clay or --dry-run"), { exitCode: 2 });
    }
    const report = await produce(positionals[0], {
      clay: values.clay, incremental: values.incremental, reuseRenders: values["reuse-renders"], web: values.web,
      planFile: values.plan, skipDfm: values["skip-dfm"], force: values.force,
      prefer: values.prefer || null, dryRun: Boolean(values["dry-run"]), reel: Boolean(values.reel),
      frameCache: values["frame-cache"] || null,
    });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else if (values["dry-run"]) console.log(`Dry-run (${report.prefer}): preflight=${report.preflight.ok ? "ok" : "error"}`);
    else if (values.clay) console.log("Clay comparison ready. Review " + report.sheet + " and " + report.comparison);
    else console.log(formatProduceSummary(report));
    process.exit(computeProduceExitCode(report, {
      clay: Boolean(values.clay),
      dryRun: Boolean(values["dry-run"]),
      requireRelease: Boolean(values["require-release"]),
    }));
  } catch (err) {
    if (wantJson) console.log(JSON.stringify({ passed: false, error: err?.message || String(err) }, null, 2));
    else console.error(err?.message || String(err));
    process.exit(Number.isInteger(err?.exitCode) ? err.exitCode : 1);
  }
}

if (cmd === "verify") {
  const subArgs = args.slice(1);
  const source = flagValue(subArgs, "--source");
  if (subArgs.includes("--source") && (!source || source.startsWith("-") || subArgs.includes("--all") || subArgs.includes("--project"))) {
    throw Error("Use --source <project-dir> alone to select an exact local project");
  }
  const report = await runStudioVerify({
    ...(source ? { sourceModels: true, roots: [path.resolve(source)], projectDir: path.resolve(source) } : {}),
    projectFilter: flagValue(subArgs, "--project"),
    port: Number(flagValue(subArgs, "--port") || 4177),
    screenshotsDir: flagValue(subArgs, "--screenshots"),
    strict: subArgs.includes("--strict"),
  });
  if (subArgs.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Bluedraft Verify — ${report.passed ? "PASS" : "FAIL"} (${report.passedProjects}/${report.totalProjects} passed in ${report.durationSec}s)\n`
    );
    for (const r of report.results) {
      const icon = r.passed ? "✓" : "✗";
      const simTag = r.sim
        ? `sim(${r.sim.varsCount}v/${r.sim.displaysMounted}d/${r.sim.indicatorsCount}i)`
        : "static";
      console.log(
        `  ${icon} ${r.id.padEnd(24)} errs=${r.consoleErrors} http=${r.httpErrors} tabs=${r.tabsChecked}/6 ${simTag}`
      );
      for (const b of r.blockers) console.log(`      BLOCKER: ${b}`);
      for (const w of r.warnings) console.log(`      WARN:    ${w}`);
    }
    if (report.screenshotsDir) {
      console.log(`\nScreenshots written to: ${report.screenshotsDir}`);
    }
  }
  process.exit(report.passed ? 0 : 1);
}

if (cmd === "verify-and-capture") {
  const subArgs = args.slice(1);
  const target = subArgs.find((a, idx) => {
    if (a.startsWith("-")) return false;
    const prev = idx > 0 ? subArgs[idx - 1] : null;
    return !["--port", "--out-sheet", "--out-report", "--jolteon-glb"].includes(prev);
  });
  if (!target) {
    console.error(
      "Usage: bluedraft-companion verify-and-capture <project-id-or-dir> [--skip-build] [--skip-chrome] [--skip-jolteon] [--skip-diff] [--port 4177] [--out-sheet <png>] [--out-report <json>] [--strict] [--json]"
    );
    process.exit(2);
  }
  const report = await runVerifyAndCapture({
    target,
    skipBuild: subArgs.includes("--skip-build"),
    skipChrome: subArgs.includes("--skip-chrome"),
    skipJolteon: subArgs.includes("--skip-jolteon"),
    skipDiff: subArgs.includes("--skip-diff"),
    port: Number(flagValue(subArgs, "--port") || 4177),
    outSheet: flagValue(subArgs, "--out-sheet"),
    outReport: flagValue(subArgs, "--out-report"),
    jolteonGlb: flagValue(subArgs, "--jolteon-glb"),
    strict: subArgs.includes("--strict"),
  });
  if (subArgs.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `VERDICT: ${report.verdict}${report.blockers.length ? ` (${report.blockers.length} blocker${report.blockers.length === 1 ? "" : "s"})` : ""} — ${report.project.id} (${report.durationSec}s)`
    );
    for (const b of report.blockers) console.log(`  BLOCKER: ${b}`);
    for (const w of report.warnings) console.log(`  WARN:    ${w}`);
    const m = report.metrics || {};
    console.log(
      `  Metrics: tris=${m.triangles ?? "n/a"} draws=${m.drawCalls ?? "n/a"} size=${m.fileSizeBytes != null ? (m.fileSizeBytes / 1024).toFixed(1) + "KB" : "n/a"}`
    );
    if (report.gates?.verifyGeo) {
      console.log(`  verify-geo: ${report.gates.verifyGeo.passed ? "PASS" : "FAIL"} (P0=${report.gates.verifyGeo.p0}, P1=${report.gates.verifyGeo.p1})`);
    }
    if (report.gates?.verifyTex) {
      console.log(`  verify-tex: ${report.gates.verifyTex.passed ? "PASS" : "FAIL"} (P0=${report.gates.verifyTex.p0}, P1=${report.gates.verifyTex.p1})`);
    }
    if (report.gates?.gltfValidator) {
      console.log(`  gltf_validator: ${report.gates.gltfValidator.passed ? "PASS" : "FAIL"} (errors=${report.gates.gltfValidator.numErrors}, warnings=${report.gates.gltfValidator.numWarnings})`);
    }
    if (report.chrome) {
      console.log(
        `  Chrome WebGPU: ${report.chrome.passed ? "PASS" : "FAIL"} (load=${report.chrome.loadMs}ms, errs=${report.chrome.consoleErrors.length}, http=${report.chrome.httpErrors.length}, longtask_max=${report.chrome.longTasks.maxMs}ms)`
      );
    }
    if (report.proofSheet) {
      console.log(`  Proof sheet: ${report.proofSheet.path} (${report.proofSheet.dimensions}, ${report.proofSheet.tiles} tiles)`);
    }
    console.log(`  Report JSON: ${report.reportPath}`);
  }
  process.exit(report.passed ? 0 : 1);
}

if (cmd === "install-plugin") {
  const targetDir =
    flagValue(args, "--target")
      ? path.resolve(flagValue(args, "--target"))
      : path.join(process.env.HOME || "", ".gemini", "config", "plugins", "bluedraft-companion");
  const srcPlugin = path.join(REPO_ROOT, "plugin");
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  if (fs.existsSync(targetDir)) {
    console.log(`Plugin path already exists: ${targetDir}`);
  } else {
    fs.symlinkSync(srcPlugin, targetDir);
    console.log(`Linked Bluedraft plugin: ${targetDir} -> ${srcPlugin}`);
  }
  process.exit(0);
}

if (cmd === "serve") {
  let port = 4177;
  let host = "127.0.0.1";
  let editorialDir = null;
  const roots = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--port" && args[i + 1]) {
      port = Number(args[++i]) || 4177;
    } else if (args[i] === "--host" && args[i + 1]) {
      host = args[++i];
    } else if (args[i] === "--editorial-dir") {
      const next = args[i + 1];
      if (!next || next.startsWith("-")) {
        console.error("--editorial-dir requires a local directory path");
        process.exit(2);
      }
      editorialDir = path.resolve(args[++i]);
    } else if (!args[i].startsWith("-")) {
      roots.push(path.resolve(args[i]));
    }
  }
  const { server, getLibrary } = createStudioServer({ roots, host, editorialDir });
  server.listen(port, host, () => {
    const projs = getLibrary().filter(p => !p.archived);
    console.log(`Bluedraft listening on http://${host}:${port}`);
    console.log(
      `Discovered ${projs.length} project(s): ${projs.map((p) => `${p.workspace}/${p.taxonomy.join("/")}/${p.projectId}`).join(", ") || "(none)"}`
    );
  });
} else {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}
