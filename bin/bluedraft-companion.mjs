#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseIteration } from "../src/utils/iterations.ts";
import { bake } from "../server/baker.mjs";
import { runDoctor } from "../server/doctor.mjs";
import { checkForUpdates } from "../server/updates.mjs";
import { createStudioServer, discoverProjects, writeLiveStageFile } from "../server/studio-server.mjs";
import { DesignBrain, DEFAULT_BRAIN_DIR } from "../server/brain.mjs";
import { renderProjectScreens } from "../server/render-screens.mjs";
import { runStudioVerify } from "../server/verify-studio.mjs";
import { runVerifyAndCapture } from "../server/verify-and-capture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function printHelp() {
  console.log(`bluedraft-companion — Live 3D/2D Engineering Workbench, Design Brain & Ecosystem CLI

USAGE:
  bluedraft-companion serve [dir...] [--port 4177] [--host 127.0.0.1]
      Start live hot-reload 3D/2D studio server (defaults to bundled samples/ + registered workspaces).
  bluedraft-companion project <pack|inspect|unpack|edit|preview> ...
      Forward portable project commands to the Rust engine.
  bluedraft-companion registry mcp
      Search Studio Explore and assemble portable scenes through six stdio MCP tools.
  bluedraft-companion doctor [--json]
      Audit bluedraft + sculta + jolteon + caulker + hullyeah + bonedry + gltf_validator + BlueDraft Baker (Rust).
  bluedraft-companion check-updates [--refresh] [--json]
      Check GitHub for newer releases or commits on BlueDraft Core, Companion, and Baker.
  bluedraft-companion bake --in <raw.glb> --config <bake.json> --out <out.glb> [--res 2048] [--no-webp]
      Run BlueDraft Baker with these options.
  bluedraft-companion brain <subcommand>
      setup <dir> [--workspace <slug>] [--name <title>] [--taxonomy "a/b,c/d"]
      search "<query>" [--scope <ws>]
      brief [--scope <ws>] [--query "..."] [--plan <plan_missing.json>]
      ingest <project-dir> [--scope <ws>]
      dream [--scope all]
      seed-mechanics [--force]   (seed verified mechanical/horological engineering reference pack)
      mcp    (start stdio JSON-RPC 2.0 MCP server for AI agents)
  bluedraft-companion iterate <project-id> [--label <change>] [--port 4177]
      Start the next working iteration from the latest build. Use the returned directory.
  bluedraft-companion stage <project-dir> --stage <1..5> --phase <concept|blueprint|geometry|look_motion|verify> --status <running|done|error> --message "<text>" [--name <title>] [--port 4177]
      [--run <run-id>] [--task <substep>] [--part <path>] [--parts <id1,id2>] [--progress <done/total> [--unit <label>]] [--producer <tool>] [--attempt <n>] [--checkpoint <file> [--role <role>]] [--error-part <id>] [--suggestion <text>]
      [--project-id <slug> --iteration <number> [--project-title <title>] [--label <change>]]
      Emit a live milestone heartbeat into <project-dir>/live_stage.json (emit "running" before authoring work begins). Legacy 1..7 stage/phase names are normalized automatically.
  bluedraft-companion render-screens <project-dir> [--out-dir <dir>] [--port 4177]
      Export pixel-exact live [sim.displays] emissive PNGs + manifest for Metal 3 PT256 parity.
  bluedraft-companion verify [--all] [--project <id>] [--port 4177] [--screenshots <dir>] [--json] [--strict]
      Run automated headless Chrome WebGL2 regression QA across hosted studio models (0 console/HTTP errors, tabs, explode, live [sim]).
  bluedraft-companion verify-and-capture <project-id-or-dir> [--skip-build] [--skip-chrome] [--skip-jolteon] [--skip-diff] [--port 4177] [--out-sheet <png>] [--out-report <json>] [--strict] [--json]
      One-shot composite QA gate: [optional solve->sculta->bake] + verify-geo + dfm + verify-tex + diff + gltf_validator + jolteon + single WebGL2 CDP capture (Assembled/Exploded/longtasks) + >=640px/tile proof sheet.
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

if (cmd === "registry" && args[1] === "mcp") {
  const { serve } = await import("../server/registry/mcp.mjs");
  await serve();
  process.exit(0);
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

  if (sub === "mcp") {
    const mcpJs = path.join(REPO_ROOT, "server", "brain-mcp.mjs");
    const res = spawnSync(process.execPath, [mcpJs], { stdio: "inherit" });
    process.exit(res.status ?? 0);
  }

  const brainDir = flagValue(subArgs, "--brain") || DEFAULT_BRAIN_DIR;
  const brain = new DesignBrain(brainDir);

  try {
    if (sub === "setup") {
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
      const q = subArgs.find((a) => !a.startsWith("-")) || "";
      const scope = flagValue(subArgs, "--scope");
      console.log(JSON.stringify(brain.search({ query: q, scope }), null, 2));
    } else if (sub === "brief") {
      const scope = flagValue(subArgs, "--scope") || "global";
      const query = flagValue(subArgs, "--query") || "";
      const planFile = flagValue(subArgs, "--plan");
      const planMissing = planFile ? JSON.parse(fs.readFileSync(planFile, "utf8")) : null;
      console.log(JSON.stringify(brain.briefForPlan({ scope, query, planMissing }), null, 2));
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
    console.error("Usage: bluedraft-companion iterate <project-id> [--label <change>] [--port 4177]");
    process.exit(2);
  }
  const url = "http://127.0.0.1:" + port;
  try {
    const catalog = await (await fetch(url + "/api/catalog?refresh=1")).json();
    if (!catalog.canIterate) throw Error("Restart Companion with iteration support.");
    const group = catalog.series.find(s => !s.archived && s.projectId === key);
    const id = group?.iterations[0].id ??
      [...catalog.projects, ...catalog.iterations].find(p => !p.archived && p.id === key)?.id;
    if (!id) throw Error("Unknown or archived project: " + key);
    const response = await fetch(url + "/api/projects/" + encodeURIComponent(id) + "/iterations", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: flagValue(args, "--label") }),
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

if (cmd === "verify") {
  const subArgs = args.slice(1);
  const report = await runStudioVerify({
    projectFilter: flagValue(subArgs, "--project"),
    port: Number(flagValue(subArgs, "--port") || 4177),
    screenshotsDir: flagValue(subArgs, "--screenshots"),
    strict: subArgs.includes("--strict"),
  });
  if (subArgs.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `BlueDraft Companion Verify — ${report.passed ? "PASS" : "FAIL"} (${report.passedProjects}/${report.totalProjects} passed in ${report.durationSec}s)\n`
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
        `  Chrome WebGL2: ${report.chrome.passed ? "PASS" : "FAIL"} (load=${report.chrome.loadMs}ms, errs=${report.chrome.consoleErrors.length}, http=${report.chrome.httpErrors.length}, longtask_max=${report.chrome.longTasks.maxMs}ms)`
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
    console.log(`Linked BlueDraft Companion plugin: ${targetDir} -> ${srcPlugin}`);
  }
  process.exit(0);
}

if (cmd === "serve") {
  let port = 4177;
  let host = "127.0.0.1";
  const roots = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--port" && args[i + 1]) {
      port = Number(args[++i]) || 4177;
    } else if (args[i] === "--host" && args[i + 1]) {
      host = args[++i];
    } else if (!args[i].startsWith("-")) {
      roots.push(path.resolve(args[i]));
    }
  }
  const { server, getLibrary } = createStudioServer({ roots, host });
  server.listen(port, host, () => {
    const projs = getLibrary().filter(p => !p.archived);
    console.log(`BlueDraft Companion Studio listening on http://${host}:${port}`);
    console.log(
      `Discovered ${projs.length} project(s): ${projs.map((p) => `${p.workspace}/${p.taxonomy.join("/")}/${p.projectId}`).join(", ") || "(none)"}`
    );
  });
} else {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}
