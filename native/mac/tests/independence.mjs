import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync, spawn, spawnSync } from "node:child_process";

const APP = path.resolve(process.env.BD_MAC_APP || "release/mac/Bluedraft.app");
const CONTENTS = path.join(APP, "Contents");
const HELPERS = path.join(CONTENTS, "Helpers");
const RUNTIME = path.join(CONTENTS, "Resources", "runtime");
const TOOLS = path.join(RUNTIME, "tools");
const LICENSES = path.join(CONTENTS, "Resources", "Licenses");
const SAMPLE_PROJECT = process.env.BD_MAC_SAMPLE_PROJECT;

function mkTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pidAlive(pid) {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function finderEnv(home, tmpdir, extra = {}) {
  return {
    PATH: `${HELPERS}:${TOOLS}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    TMPDIR: tmpdir,
    LANG: "en_US.UTF-8",
    BLUEDRAFT_BIN: path.join(HELPERS, "bluedraft"),
    BLUEDRAFT_BAKER: path.join(HELPERS, "bluedraft-baker"),
    BLUEDRAFT_VISION_HELPER: path.join(HELPERS, "bd-vision-encode"),
    BLUEDRAFT_BUILD_AGENT: path.join(HELPERS, "codex"),
    GLTF_VALIDATOR_BIN: path.join(TOOLS, "gltf_validator"),
    ...extra,
  };
}

async function startDesktop(env, runtime = RUNTIME) {
  const proc = spawn(path.join(HELPERS, "node"), ["server/desktop.mjs"], {
    cwd: runtime,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
  const handshake = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("desktop.mjs timeout; stderr=" + stderr)), 15000);
    proc.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      for (const line of buf.split("\n")) {
        try {
          const obj = JSON.parse(line);
          if (obj.port && obj.session) {
            clearTimeout(timer);
            resolve(obj);
            return;
          }
        } catch {}
      }
    });
    proc.once("exit", (code, sig) => {
      clearTimeout(timer);
      reject(new Error(`desktop.mjs exited ${code}/${sig}; stderr=${stderr}`));
    });
  });
  const host = `http://127.0.0.1:${handshake.port}`;
  const headers = {
    "Content-Type": "application/json",
    Origin: host,
    Cookie: `bd_mac=${handshake.session}`,
    "X-BlueDraft-Build": "1",
  };
  const stop = async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise((resolve) => {
      proc.once("exit", resolve);
      proc.stdin.end();
      setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      }, 4000).unref();
    });
  };
  return { proc, handshake, host, headers, stop, getStderr: () => stderr };
}

// Create an isolated copy of the .app with a smoke-test CFBundleIdentifier so running the real
// compiled Bluedraft Swift binary never touches the host user's real UserDefaults or Keychain.
function makeIsolatedAppCopy(t, label, mutator) {
  const dir = mkTempDir(t, `bd-mac-app-${label}-`);
  const copyApp = path.join(dir, "Bluedraft.app");
  execFileSync("/usr/bin/ditto", [APP, copyApp]);
  const infoPath = path.join(copyApp, "Contents", "Info.plist");
  execFileSync("/usr/bin/plutil", [
    "-replace",
    "CFBundleIdentifier",
    "-string",
    `studio.bluedraft.companion.mac.smoketest.${label}`,
    infoPath,
  ]);
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", copyApp], { stdio: "ignore" });
  if (mutator) mutator(copyApp);
  return copyApp;
}

async function waitFor(fn, timeoutMs = 15000, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return last;
}

test("1. App bundle signature, Mach-O dynamic library independence, and license inventory", () => {
  assert.ok(fs.existsSync(APP), `App bundle missing at ${APP}`);
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", APP], { stdio: "pipe" });

  const allNames = new Set(fs.readdirSync(CONTENTS, { recursive: true }).map((r) => path.basename(String(r))));
  const machOFiles = [];
  for (const relRaw of fs.readdirSync(CONTENTS, { recursive: true })) {
    const rel = String(relRaw);
    const full = path.join(CONTENTS, rel);
    if (!fs.lstatSync(full).isFile()) continue;
    if (!(rel.startsWith("Helpers/") || rel.startsWith("MacOS/") || /\.(node|dylib)$/.test(rel) || rel.endsWith("/esbuild"))) continue;
    const desc = execFileSync("/usr/bin/file", ["-b", full], { encoding: "utf8" });
    if (!desc.includes("Mach-O")) continue;
    machOFiles.push(rel);
    const allowRpath = /\.(node|dylib)$/.test(rel);
    const otool = execFileSync("/usr/bin/otool", ["-L", full], { encoding: "utf8" });
    for (const line of otool.split("\n").slice(1)) {
      const m = /^\s+(\S+)\s+\(compatibility/.exec(line);
      if (!m) continue;
      const dep = m[1];
      if (dep.startsWith("/usr/lib/") || dep.startsWith("/System/Library/")) continue;
      if (allowRpath && (dep.startsWith("@rpath/") || dep.startsWith("@loader_path/"))) {
        if (dep.startsWith("@rpath/")) {
          assert.ok(allNames.has(path.basename(dep)), `Missing @rpath dependency ${dep} for ${rel}`);
        }
        continue;
      }
      assert.fail(`Non-system dependency ${dep} leaked into ${rel}`);
    }
  }
  assert.ok(machOFiles.includes("MacOS/Bluedraft"), "Expected MacOS/Bluedraft binary");
  assert.ok(machOFiles.includes("Helpers/node"), "Expected Helpers/node binary");
  assert.ok(machOFiles.includes("Helpers/bluedraft-material"), "Expected Helpers/bluedraft-material binary");

  for (const lic of ["Companion", "Node", "bluedraft", "bluedraft-baker", "bluedraft-material", "sculta", "jolteon", "bonedry", "caulker-3d", "hullyeah-3d", "Apache-2.0"]) {
    assert.ok(fs.existsSync(path.join(LICENSES, lic)), `Missing license file ${lic}`);
  }
});

test("Studio can search the pinned Brain and open its reader without a checkout", (t) => {
  const home = mkTempDir(t, "bd-mac-brain-");
  execFileSync(path.join(HELPERS, "node"), [
    "--permission", "--allow-fs-read=" + RUNTIME, "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { starterLibrary, libraryPage } from "@bluedraft/brain/library.mjs";
      import { library } from "./server/agent-tools.mjs";
      const { snapshot } = starterLibrary();
      assert.ok(snapshot.entries.length && Object.keys(snapshot.fixtures).length);
      assert.ok(libraryPage().includes(snapshot.title));
      for (const query of ["hinge", "material", "peg socket", "seat face"]) {
        assert.ok(library(query).length, "No packaged Studio suggestions for " + query);
      }
    `
  ], { cwd: RUNTIME, env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin" }, timeout: 30000 });
});

test("Missing pinned Brain data returns 503 without taking the desktop server down", async (t) => {
  const home = mkTempDir(t, "bd-missing-lib-");
  const runtime = path.join(home, "runtime");
  const snapshot = path.join(RUNTIME, "node_modules", "@bluedraft", "brain", "library");
  fs.cpSync(RUNTIME, runtime, {recursive: true, filter: (src) => src !== snapshot});
  const srv = await startDesktop(finderEnv(home, home), runtime);
  try {
    for (const route of ["/api/brain/library?q=hinge", "/library.html", "/api/brain/library"]) {
      const res = await fetch(srv.host + route, {headers: srv.headers});
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error, "Knowledge library unavailable");
    }
    const index = await fetch(srv.host + "/", {headers: srv.headers});
    assert.equal(index.status, 200);
    assert.match(await index.text(), /<html/i);
  } finally {
    await srv.stop();
  }
});

test("2. Bundled JS tool wrappers work under stripped env -i PATH=/usr/bin:/bin (no host node required)", () => {
  const bareEnv = { PATH: "/usr/bin:/bin", HOME: os.tmpdir(), TMPDIR: os.tmpdir(), LANG: "en_US.UTF-8" };
  const checks = [
    ["gltf_validator", ["--version"], /gltf_validator/],
    ["caulker", ["--help"], /caulker/i],
    ["hullyeah", ["--help"], /hullyeah/i],
    ["bluedraft-ecad", ["--help"], /bluedraft-ecad/i],
  ];
  for (const [tool, args, pattern] of checks) {
    const res = spawnSync(path.join(TOOLS, tool), args, { env: bareEnv, encoding: "utf8", timeout: 15000 });
    assert.equal(res.status, 0, `${tool} failed under bare PATH: ${res.stderr}`);
    assert.match(res.stdout + res.stderr, pattern, `${tool} unexpected output`);
  }
});

test("3. Finder-like env -i: /api/doctor separates optional ECAD tools from core blockers & security gates hold", async (t) => {
  const home = mkTempDir(t, "bd-mac-home-doctor-");
  const tmpdir = mkTempDir(t, "bd-mac-tmp-doctor-");
  const srv = await startDesktop(finderEnv(home, tmpdir));
  t.after(() => srv.stop());

  // Security gates: missing cookie, bad Origin, X-Forwarded-For, missing X-BlueDraft-Build
  assert.equal((await fetch(srv.host + "/api/desktop/apps", { headers: { Origin: srv.host, "X-BlueDraft-Build": "1" } })).status, 403);
  assert.equal((await fetch(srv.host + "/api/desktop/apps", { headers: { ...srv.headers, Origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(srv.host + "/api/desktop/apps", { headers: { ...srv.headers, "X-Forwarded-For": "10.0.0.1" } })).status, 403);
  assert.equal(
    (await fetch(srv.host + "/api/desktop/models?provider=Codex&select=test", {
      method: "POST",
      headers: { Cookie: srv.headers.Cookie, Origin: srv.host, "Content-Type": "application/json" },
      body: "{}",
    })).status,
    403
  );

  // Doctor: all core tools bundled and ready; optional tools cleanly separated
  const doctor = await (await fetch(srv.host + "/api/doctor", { headers: srv.headers })).json();
  assert.equal(doctor.ready, true, `Doctor not ready: ${JSON.stringify(doctor.coreMissing)}`);
  assert.deepEqual(doctor.coreMissing, []);
  for (const opt of doctor.recommendedMissing || []) {
    assert.ok(["tsci", "bun"].includes(opt), `Unexpected recommendedMissing tool: ${opt}`);
  }
  const kicad = (doctor.tools || []).find((x) => x.id === "kicad-cli");
  assert.equal(kicad?.tier, "optional");

  // Clean HOME provider states & clean Gemini sign-out via stdin
  const apps = await (await fetch(srv.host + "/api/desktop/apps", { headers: srv.headers })).json();
  assert.ok(apps.providers.includes("Codex") && apps.providers.includes("Gemini"));
  const codex = await (await fetch(srv.host + "/api/desktop/models?provider=Codex", { headers: srv.headers })).json();
  assert.equal(codex.state, "signedOut");
  const gemini0 = await (await fetch(srv.host + "/api/desktop/models?provider=Gemini", { headers: srv.headers })).json();
  assert.equal(gemini0.state, "signedOut");
  srv.proc.stdin.write(JSON.stringify({ geminiKey: "" }) + "\n");
  const gemini1 = await (await fetch(srv.host + "/api/desktop/models?provider=Gemini", { headers: srv.headers })).json();
  assert.equal(gemini1.state, "signedOut");
  assert.ok(!JSON.stringify(gemini1).includes("AIza"));
});

test("4. Compiled Bluedraft binary: Finder-like cold launch, log capture, single-instance lock, clean SIGTERM teardown & stale-lock relaunch", async (t) => {
  const appCopy = makeIsolatedAppCopy(t, "lifecycle");
  const binPath = path.join(appCopy, "Contents", "MacOS", "Bluedraft");
  const home = mkTempDir(t, "bd-mac-home-life-");
  const tmpdir = mkTempDir(t, "bd-mac-tmp-life-");
  const logFile = path.join(home, "Library", "Logs", "BlueDraft Companion", "companion.log");
  const lockFile = path.join(home, ".bluedraft", "companion-mac.lock");
  const cleanFinderEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: tmpdir, LANG: "en_US.UTF-8" };

  // Cold launch #1
  const app1 = spawn(binPath, [], { env: cleanFinderEnv, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (pidAlive(app1.pid)) try { app1.kill("SIGKILL"); } catch {} });

  const readyLog = await waitFor(() => {
    if (!fs.existsSync(logFile)) return null;
    const text = fs.readFileSync(logFile, "utf8");
    const pidMatch = /Started desktop server \(pid=(\d+)\)/.exec(text);
    const portMatch = /Local builder ready on 127\.0\.0\.1:(\d+)/.exec(text);
    return pidMatch && portMatch ? { nodePid: Number(pidMatch[1]), port: Number(portMatch[1]), text } : null;
  }, 15000);
  assert.ok(readyLog, `Bluedraft did not reach ready state. Log: ${fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "<missing>"}`);
  assert.ok(pidAlive(readyLog.nodePid), "Bundled node server should be running");
  assert.ok(fs.existsSync(lockFile), "Single-instance lock file should exist");
  assert.equal(Number(fs.readFileSync(lockFile, "utf8").trim()), app1.pid);

  // Confirm loopback server enforces bd_mac cookie (403 without cookie)
  const unauth = await fetch(`http://127.0.0.1:${readyLog.port}/api/desktop/apps`, {
    headers: { Origin: `http://127.0.0.1:${readyLog.port}`, "X-BlueDraft-Build": "1" },
  });
  assert.equal(unauth.status, 403);

  // Duplicate launch against SAME HOME must not start a second server and must exit cleanly!
  const app2 = spawn(binPath, [], { env: cleanFinderEnv, stdio: ["ignore", "pipe", "pipe"] });
  const app2Exit = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { app2.kill("SIGKILL"); } catch {} resolve({ timeout: true }); }, 6000);
    app2.once("exit", (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
  });
  assert.equal(app2Exit.code, 0, `Second instance should exit 0 cleanly: ${JSON.stringify(app2Exit)}`);
  assert.match(fs.readFileSync(logFile, "utf8"), /Another Bluedraft instance is active/);
  assert.equal(Number(fs.readFileSync(lockFile, "utf8").trim()), app1.pid, "Original instance must keep lock ownership");

  // Clean SIGTERM teardown of app1 must cleanly terminate node & close port
  const app1Exit = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { app1.kill("SIGKILL"); } catch {} resolve({ timeout: true }); }, 6000);
    app1.once("exit", (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    app1.kill("SIGTERM");
  });
  assert.equal(app1Exit.code, 0, `Bluedraft should exit 0 on SIGTERM: ${JSON.stringify(app1Exit)}`);
  const nodeDead = await waitFor(() => !pidAlive(readyLog.nodePid), 3000, 50);
  assert.equal(nodeDead, true, "desktop.mjs node server survived Bluedraft SIGTERM!");
  let portOpen = false;
  try { await fetch(`http://127.0.0.1:${readyLog.port}/api/health`); portOpen = true; } catch {}
  assert.equal(portOpen, false, "Loopback port remained bound after Bluedraft quit");

  // Stale-lock recovery + Relaunch: overwrite lock with dead PID 999999 and relaunch cleanly!
  fs.writeFileSync(lockFile, "999999\n");
  const app3 = spawn(binPath, [], { env: cleanFinderEnv, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (pidAlive(app3.pid)) try { app3.kill("SIGKILL"); } catch {} });
  const relaunchLog = await waitFor(() => {
    const text = fs.readFileSync(logFile, "utf8");
    const matches = [...text.matchAll(/Started desktop server \(pid=(\d+)\)/g)];
    if (matches.length < 2) return null;
    const ports = [...text.matchAll(/Local builder ready on 127\.0\.0\.1:(\d+)/g)];
    if (ports.length < 2) return null;
    return { nodePid: Number(matches.at(-1)[1]), port: Number(ports.at(-1)[1]) };
  }, 15000);
  assert.ok(relaunchLog, "Bluedraft failed to recover stale lock on relaunch");
  assert.equal(relaunchLog.port, readyLog.port, "Mac scene takes must retain the same WebKit origin");
  assert.equal(Number(fs.readFileSync(lockFile, "utf8").trim()), app3.pid);

  await new Promise((resolve) => {
    app3.once("exit", resolve);
    app3.kill("SIGTERM");
  });
  assert.equal(await waitFor(() => !pidAlive(relaunchLog.nodePid), 3000, 50), true);
});

test("5. Compiled Bluedraft binary: hung SIGTERM-ignoring helper process group is escalated & killed on quit (0 orphans)", async (t) => {
  const pidReport = path.join(mkTempDir(t, "bd-mac-hung-pids-"), "pids.json");
  const appCopy = makeIsolatedAppCopy(t, "hungpg", (copyApp) => {
    const nodeStub = path.join(copyApp, "Contents", "Helpers", "node");
    const realNode = path.join(HELPERS, "node");
    // Wrapper script simulating a hung server + child tool in the same process group that ignores stdin EOF and SIGTERM
    fs.writeFileSync(
      nodeStub,
      `#!/bin/sh\nexec "${realNode}" -e '
const fs = require("node:fs");
const { spawn } = require("node:child_process");
process.on("SIGTERM", () => {});
process.stdin.resume();
const child = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(pidReport)}, JSON.stringify({ helperPid: process.pid, childPid: child.pid }));
process.stdout.write(JSON.stringify({ port: 59991, session: "hungtest" }) + "\\n");
setInterval(() => {}, 10000);
'\n`,
      { mode: 0o755 }
    );
  });
  const home = mkTempDir(t, "bd-mac-home-hung-");
  const tmpdir = mkTempDir(t, "bd-mac-tmp-hung-");
  const logFile = path.join(home, "Library", "Logs", "BlueDraft Companion", "companion.log");
  const cleanFinderEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: tmpdir, LANG: "en_US.UTF-8" };

  const proc = spawn(path.join(appCopy, "Contents", "MacOS", "Bluedraft"), [], { env: cleanFinderEnv, stdio: "ignore" });
  t.after(() => { if (pidAlive(proc.pid)) try { proc.kill("SIGKILL"); } catch {} });

  const pids = await waitFor(() => (fs.existsSync(pidReport) ? JSON.parse(fs.readFileSync(pidReport, "utf8")) : null), 10000);
  assert.ok(pids, "Hung helper did not start");
  await waitFor(() => fs.existsSync(logFile) && fs.readFileSync(logFile, "utf8").includes("Local builder ready"), 5000);
  t.after(() => {
    if (pidAlive(pids.helperPid)) try { process.kill(-pids.helperPid, "SIGKILL"); } catch {}
    if (pidAlive(pids.childPid)) try { process.kill(pids.childPid, "SIGKILL"); } catch {}
  });

  // Send SIGTERM to Bluedraft -> stopGracefully() must escalate closeControl -> SIGTERM -> SIGKILL on -pgid!
  const exitInfo = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} resolve({ timeout: true }); }, 8000);
    proc.once("exit", (code, sig) => { clearTimeout(timer); resolve({ code, sig }); });
    proc.kill("SIGTERM");
  });
  assert.equal(exitInfo.code, 0, `Bluedraft failed to exit cleanly during hung helper teardown: ${JSON.stringify(exitInfo)}`);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(pidAlive(pids.helperPid), false, "Hung helper process survived Bluedraft quit!");
  assert.equal(pidAlive(pids.childPid), false, "Hung helper child process in process group survived Bluedraft quit!");
});

test("6. Compiled Bluedraft binary: startup crash captures stderr into companion.log (not lost to /dev/null)", async (t) => {
  const appCopy = makeIsolatedAppCopy(t, "crashstderr", (copyApp) => {
    const nodeStub = path.join(copyApp, "Contents", "Helpers", "node");
    fs.writeFileSync(nodeStub, "#!/bin/sh\necho 'EACCES: simulated startup diagnostic failure' >&2\nexit 42\n", { mode: 0o755 });
  });
  const home = mkTempDir(t, "bd-mac-home-crash-");
  const tmpdir = mkTempDir(t, "bd-mac-tmp-crash-");
  const logFile = path.join(home, "Library", "Logs", "BlueDraft Companion", "companion.log");
  const cleanFinderEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: tmpdir, LANG: "en_US.UTF-8" };

  const proc = spawn(path.join(appCopy, "Contents", "MacOS", "Bluedraft"), [], { env: cleanFinderEnv, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (pidAlive(proc.pid)) try { proc.kill("SIGKILL"); } catch {} });

  const captured = await waitFor(() => {
    if (!fs.existsSync(logFile)) return null;
    const text = fs.readFileSync(logFile, "utf8");
    return text.includes("EACCES: simulated startup diagnostic failure") && text.includes("Failure dialog:") ? text : null;
  }, 10000);
  proc.kill("SIGTERM");
  await new Promise((r) => proc.once("exit", r));
  assert.ok(captured, `Expected stderr diagnostic in companion.log; got: ${fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "<missing>"}`);
  assert.match(captured, /exit code 42|stopped before finishing startup/);
});

test("7. Project export (.bdproject source + finish=1 embedded GLB + look.glb), clean-HOME import, save & relaunch reopen", {skip:!SAMPLE_PROJECT&&"Set BD_MAC_SAMPLE_PROJECT to a local native project with root.bp.toml"}, async (t) => {
  assert.ok(fs.existsSync(SAMPLE_PROJECT), `Sample built project missing at ${SAMPLE_PROJECT}`);
  const homeExport = mkTempDir(t, "bd-mac-home-exp-");
  const homeImport = mkTempDir(t, "bd-mac-home-imp-");
  const tmpdir = mkTempDir(t, "bd-mac-tmp-port-");

  const projDir = path.join(homeExport, ".bluedraft", "live", "matcha-atelier");
  fs.mkdirSync(path.dirname(projDir), { recursive: true, mode: 0o700 });
  fs.cpSync(SAMPLE_PROJECT, projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, "bluedraft.meta.json"),
    JSON.stringify({ displayName: "Matcha Atelier", workspace: "live", taxonomy: ["products"] }, null, 2)
  );
  // This reproduces a fresh build by the bundled CLI, which predates Bluedraft's
  // hash receipts. A directory copy changes dates in arbitrary directory order.
  // Force the compiler to replace inherited outputs instead of trusting those dates.
  const buildRun = spawnSync(
    path.join(HELPERS, "bluedraft"),
    ["build", "root.bp.toml", "--native-only", "--strict", "--force", "--json"],
    { cwd: projDir, env: finderEnv(homeExport, tmpdir), encoding: "utf8", timeout: 120000 }
  );
  assert.equal(buildRun.status, 0, `Strict native build failed under env -i: ${buildRun.stderr}`);
  const reportJson = JSON.parse(buildRun.stdout);
  assert.equal(reportJson.passed, true);
  fs.writeFileSync(path.join(projDir, "build-report.json"), JSON.stringify(reportJson, null, 2));

  // Export from homeExport
  const sExp = await startDesktop(finderEnv(homeExport, tmpdir));
  t.after(() => sExp.stop());
  const cat1 = await (await fetch(sExp.host + "/api/catalog", { headers: sExp.headers })).json();
  const matcha = cat1.projects.find((p) => p.id.includes("matcha"));
  assert.ok(matcha, "Matcha project missing from catalog");

  const srcResp = await fetch(sExp.host + `/api/portable/${encodeURIComponent(matcha.id)}`, { headers: sExp.headers });
  assert.equal(srcResp.status, 200);
  const srcPkg = await srcResp.json();

  const finResp = await fetch(sExp.host + `/api/portable/${encodeURIComponent(matcha.id)}?finish=1`, { headers: sExp.headers });
  if(!finResp.ok)t.diagnostic("Portable export: "+(await finResp.text()).slice(0,300));
  assert.equal(finResp.status, 200, "Expected ?finish=1 portable export with embedded GLB");
  const finPkg = await finResp.json();
  assert.ok(finPkg.files.some((f) => f.path.startsWith("presentation/finish-") && f.path.endsWith(".glb")), "Missing embedded finish GLB");

  const lookJson = JSON.parse(fs.readFileSync(path.join(projDir, "look.bdlook.json"), "utf8"));
  const lookResp = await fetch(sExp.host + `/api/project/${encodeURIComponent(matcha.id)}/look.glb`, {
    method: "POST",
    headers: sExp.headers,
    body: JSON.stringify({ asset: "root_animated.glb", look: lookJson }),
  });
  assert.equal(lookResp.status, 200, `look.glb export failed (${lookResp.status})`);
  assert.ok((await lookResp.arrayBuffer()).byteLength > 100000, "look.glb response too small");
  // A later source edit must not silently travel with this older CLI finish.
  const toml=path.join(projDir,"root.bp.toml");
  fs.appendFileSync(toml,"\n# newer than model\n");
  const future=new Date(Date.now()+5000);
  fs.utimesSync(toml,future,future);
  const stale=await fetch(sExp.host+"/api/portable/"+encodeURIComponent(matcha.id)+"?finish=1",{headers:sExp.headers});
  assert.equal(stale.status,400);
  assert.match((await stale.json()).error,/rebuild/i);
  await sExp.stop();

  // Import into brand-new clean homeImport (both newProject with embedded finish + saved history)
  const sImp1 = await startDesktop(finderEnv(homeImport, tmpdir));
  t.after(() => sImp1.stop());
  const impRes = await fetch(sImp1.host + "/api/portable", {
    method: "POST",
    headers: sImp1.headers,
    body: JSON.stringify({ package: finPkg, save: true, newProject: true, name: "Matcha Imported" }),
  });
  assert.equal(impRes.status, 201);
  const impBody = await impRes.json();
  assert.ok(impBody.saved?.id, "Saved imported project ID missing");

  const histRes = await fetch(sImp1.host + "/api/portable", {
    method: "POST",
    headers: sImp1.headers,
    body: JSON.stringify({ package: srcPkg, save: true, name: "Matcha History" }),
  });
  assert.equal(histRes.status, 200);
  const histBody = await histRes.json();
  await sImp1.stop();

  // Relaunch on homeImport and verify project, embedded GLB, and history reopen!
  const sImp2 = await startDesktop(finderEnv(homeImport, tmpdir));
  t.after(() => sImp2.stop());
  const cat2 = await (await fetch(sImp2.host + "/api/catalog", { headers: sImp2.headers })).json();
  const reopened = (cat2.projects || []).find((p) => p.id === impBody.saved.id);
  assert.ok(reopened, "Imported project missing after relaunch");
  assert.ok(reopened.primaryGlbUrl, `Imported project primaryGlbUrl missing after relaunch: ${JSON.stringify(reopened)}`);
  const glbCheck = await fetch(sImp2.host + reopened.primaryGlbUrl, { headers: sImp2.headers });
  assert.equal(glbCheck.status, 200);
  assert.ok((await glbCheck.arrayBuffer()).byteLength > 100000);

  const histCheck = await fetch(sImp2.host + `/api/portable/saved-${histBody.package.revision}`, { headers: sImp2.headers });
  assert.equal(histCheck.status, 200);
  await sImp2.stop();
});
