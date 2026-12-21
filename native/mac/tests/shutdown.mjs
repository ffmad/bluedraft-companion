import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
const WORK = fs.mkdtempSync(path.join(os.tmpdir(),"bd-quit-check-"));
const APP = process.env.BD_MAC_APP;
if (!APP) throw Error("Set BD_MAC_APP to a built Bluedraft application.");
const HELPERS = path.join(APP, "Contents", "Helpers");
const RUNTIME = process.env.BD_TEST_RUNTIME || path.join(APP, "Contents", "Resources", "runtime");
const TOOLS = path.join(RUNTIME, "tools");
const TMP_DIR = path.join(WORK, "tmp");
fs.mkdirSync(TMP_DIR, { recursive: true, mode: 0o700 });

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function makeEnv(home, extra = {}) {
  return {
    PATH: `${HELPERS}:${TOOLS}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    TMPDIR: TMP_DIR,
    LANG: "en_US.UTF-8",
    BLUEDRAFT_BIN: path.join(HELPERS, "bluedraft"),
    BLUEDRAFT_BAKER: path.join(HELPERS, "bluedraft-baker"),
    BLUEDRAFT_VISION_HELPER: path.join(HELPERS, "bd-vision-encode"),
    BLUEDRAFT_BUILD_AGENT: path.join(HELPERS, "codex"),
    ...extra,
  };
}

async function startDesktop(env) {
  const proc = spawn(path.join(HELPERS, "node"), ["server/desktop.mjs"], {
    cwd: RUNTIME,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
  const handshake = await new Promise((resolve, reject) => {
    let buf = "";
    const t = setTimeout(() => reject(new Error("desktop timeout; stderr=" + stderr)), 15000);
    proc.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      for (const line of buf.split("\n")) {
        try {
          const j = JSON.parse(line);
          if (j.port && j.session) { clearTimeout(t); resolve(j); return; }
        } catch {}
      }
    });
    proc.once("exit", (c, s) => { clearTimeout(t); reject(new Error(`desktop exit ${c}/${s}; stderr=${stderr}`)); });
  });
  const host = `http://127.0.0.1:${handshake.port}`;
  const headers = {
    "Content-Type": "application/json",
    Origin: host,
    Cookie: `bd_mac=${handshake.session}`,
    "X-BlueDraft-Build": "1",
  };
  return { proc, handshake, host, headers, getStderr: () => stderr };
}



async function runQuitProbe(label, { ignoreSigterm = false, studio = false }) {
  const home = path.join(WORK, `home-${label}`);

  fs.mkdirSync(home, { recursive: true, mode: 0o700 });

  // Name the mock binary EXACTLY "codex" so isCodex() matches!
  const mockDir = path.join(WORK, `mock-bin-${label}`);

  fs.mkdirSync(mockDir, { recursive: true });
  const mockAgent = path.join(mockDir, "codex");
  const pidFile = path.join(WORK, `pid-${label}.json`);

  fs.writeFileSync(
    mockAgent,
    `#!/usr/bin/env node
import fs from "node:fs";
import { spawn } from "node:child_process";
const arg = process.argv[2];
if (arg === "debug") {
  console.log(JSON.stringify({ models: [{ slug: "gpt-6.2-astra", supported_reasoning_levels: [{ effort: "high" }], default_reasoning_level: "high", input_modalities: ["text", "image"], visibility: "list" }] }));
  process.exit(0);
}
// Model discovery also probes account usage. Only a generation worker
// may publish the PID used to decide when to quit mid-build.
if (arg === "login" || arg === "app-server") process.exit(0);
${ignoreSigterm ? 'process.on("SIGTERM", () => { /* simulate slow/stuck tool ignoring SIGTERM */ });' : ""}
const sub = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, subPid: sub.pid }));
process.stdin.resume();
setTimeout(() => process.exit(0), 60000);
`,
    { mode: 0o755 }
  );

  const env = makeEnv(home, { BLUEDRAFT_BUILD_AGENT: mockAgent });
  const s1 = await startDesktop(env);

  const createResp = await fetch(s1.host + "/api/projects/create", {
    method: "POST",
    headers: s1.headers,
    body: JSON.stringify({
      name: "Quit Test Lamp",
      description: "Simple matte desk lamp with cylindrical base and angled shade.",
      workspace: "live",
      objective: "family_relative",
      discover: false,
      refs: [],
    }),
  });
  const createBody = await createResp.json();
  const projId = createBody.project?.id;

  const modelsResp = await (await fetch(s1.host + "/api/desktop/models?provider=Codex", { headers: s1.headers })).json();
  const runBefore = await (await fetch(s1.host + `/api/projects/${projId}/run`, { headers: s1.headers })).json();

  const startResp = await fetch(s1.host + `/api/projects/${projId}/run`, {
    method: "POST",
    headers: s1.headers,
    body: JSON.stringify({
      action: "start",
      mode: "agent",
      ...(studio ? {workflow:"studio"} : {}),
      revision: runBefore.revision,
      token: runBefore.token,
      agent: "Codex",
      model: "gpt-6.2-astra",
      effort: "high",
      consent: true,
      share: true,
    }),
  });
  const startBody = await startResp.json().catch(() => null);

  for (let i = 0; i < 80 && !fs.existsSync(pidFile); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const pids = fs.existsSync(pidFile) ? JSON.parse(fs.readFileSync(pidFile, "utf8")) : null;




  const t0 = Date.now();
  const exitInfo = await new Promise((resolve) => {
    s1.proc.once("exit", (code, sig) => resolve({ code, sig, ms: Date.now() - t0 }));
    s1.proc.stdin.end();
  });

  // Wait 600ms to observe real orphan survival!
  await new Promise((r) => setTimeout(r, 600));
  const agentAlive = pids ? pidAlive(pids.pid) : null;
  const subAlive = pids ? pidAlive(pids.subPid) : null;
  const tmpAfter = fs.readdirSync(TMP_DIR).filter((n) => n.startsWith("bd-"));

  let portStillListening = false;
  try { await fetch(s1.host + "/api/health"); portStillListening = true; } catch {}

  // Clean up any orphans we caught!
  if (pids?.pid && pidAlive(pids.pid)) try { process.kill(-pids.pid, "SIGKILL"); } catch { try { process.kill(pids.pid, "SIGKILL"); } catch {} }
  if (pids?.subPid && pidAlive(pids.subPid)) try { process.kill(pids.subPid, "SIGKILL"); } catch {}

  const liveStagePath = path.join(home, ".bluedraft", "live", "quit-test-lamp", "live_stage.json");
  const liveStageAfterQuit = fs.existsSync(liveStagePath) ? JSON.parse(fs.readFileSync(liveStagePath, "utf8")) : null;

  const s2 = await startDesktop(env);
  const runAfterRelaunch = await (await fetch(s2.host + `/api/projects/${projId}/run`, { headers: s2.headers })).json();
  s2.proc.stdin.end();
  await new Promise((r) => s2.proc.once("exit", r));

  return {
    projId,
    modelsState: modelsResp.state,
    startStatus: startResp.status,
    startState: startBody?.run?.state ?? startBody?.error,
    pids,
    exitInfo,
    agentOrphaned: agentAlive,
    grandchildOrphaned: subAlive,
    leakedTempDirs: tmpAfter,
    portStillListening,
    liveStageStatusAfterQuit: liveStageAfterQuit?.status ?? null,
    relaunchRunState: runAfterRelaunch?.run?.state ?? null,
    relaunchRunMessage: runAfterRelaunch?.run?.message ?? null,
    relaunchAvailableToRestart: runAfterRelaunch?.available ?? null,
  };
}


test("Quitting the desktop app stops detached agent trees and reopens the interrupted draft",async t=>{
  t.after(()=>fs.rmSync(WORK,{recursive:true,force:true}));
  for(const [label,options] of [
    ["clean",{}],["stubborn",{ignoreSigterm:true}],["studio",{studio:true,ignoreSigterm:true}]
  ]){
    const result=await runQuitProbe(label,options);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.startStatus,202);
    assert.ok(result.pids);
    assert.equal(result.exitInfo.code,0);
    assert.equal(result.agentOrphaned,false);
    assert.equal(result.grandchildOrphaned,false);
    assert.deepEqual(result.leakedTempDirs,[]);
    assert.equal(result.portStillListening,false);
    assert.equal(result.relaunchRunState,"cancelled");
    assert.equal(result.relaunchAvailableToRestart,true);
  }
});
