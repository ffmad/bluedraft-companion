import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseLsRemoteOutput,
  evaluateComponentUpdate,
  buildUpdateGuidance,
  checkForUpdates,
  clearUpdateCache,
  readUpdatePrefs,
  writeUpdatePrefs,
  applyUpdates,
} from "../server/updates.mjs";

const COMP_SPEC = {
  id: "companion",
  name: "BlueDraft Companion",
  role: "Local 3D workbench",
  owner: "ffmad",
  repo: "bluedraft-companion",
  branch: "main",
  repoUrl: "https://github.com/ffmad/bluedraft-companion",
  manifestFile: "package.json",
};

const CORE_SPEC = {
  id: "bluedraft",
  name: "BlueDraft Core",
  role: "Rust CLI & MCP server",
  owner: "ffmad",
  repo: "bluedraft",
  branch: "main",
  repoUrl: "https://github.com/ffmad/bluedraft",
  manifestFile: "Cargo.toml",
};

test("parseLsRemoteOutput extracts main SHA and highest semver v-tag", () => {
  const sample = [
    "d2597ee5df843e50638f57dbef502a78a7d40380\trefs/heads/main",
    "b3d1dbca38176af64bf285ed3d7019d65575beb4\trefs/tags/v0.10.0",
    "d36a731abbddc7f30e9c5c504607da60ae09520a\trefs/tags/v0.10.2",
    "aaaa731abbddc7f30e9c5c504607da60ae09520a\trefs/tags/v0.10.1",
    "bbbb731abbddc7f30e9c5c504607da60ae09520a\trefs/tags/v0.10.2-rc1",
  ].join("\n");
  const parsed = parseLsRemoteOutput(sample, "main");
  assert.equal(parsed.remoteSha, "d2597ee5df843e50638f57dbef502a78a7d40380");
  assert.equal(parsed.latestTag, "0.10.2");
});

test("evaluateComponentUpdate detects behind commits, newer semver tags, rebuild-needed, and local-ahead without false alarms", () => {
  const shaA = "1111111111111111111111111111111111111111";
  const shaB = "2222222222222222222222222222222222222222";

  // 1. Up to date (identical SHA and version)
  const same = evaluateComponentUpdate(
    COMP_SPEC,
    { installed: true, version: "0.2.0", sha: shaA, repoDir: "/tmp/c", rebuildNeeded: false },
    { ok: true, remoteSha: shaA, latestTag: "0.2.0" },
    { isAncestor: () => false }
  );
  assert.equal(same.status, "up-to-date");
  assert.equal(same.localAhead, false);

  // 2. Contributor with unpushed local commit (remote SHA is an ancestor of HEAD) -> up-to-date, NOT update-available!
  const ahead = evaluateComponentUpdate(
    COMP_SPEC,
    { installed: true, version: "0.2.0", sha: shaB, repoDir: "/tmp/c", rebuildNeeded: false },
    { ok: true, remoteSha: shaA, latestTag: "0.2.0" },
    { isAncestor: () => true }
  );
  assert.equal(ahead.status, "up-to-date");
  assert.equal(ahead.localAhead, true);

  // 3. Remote has newer commits on main -> update-available + compare URL
  const behind = evaluateComponentUpdate(
    COMP_SPEC,
    { installed: true, version: "0.2.0", sha: shaA, repoDir: "/tmp/c", rebuildNeeded: false },
    { ok: true, remoteSha: shaB, latestTag: "0.2.0" },
    { isAncestor: () => false }
  );
  assert.equal(behind.status, "update-available");
  assert.equal(behind.compareUrl, "https://github.com/ffmad/bluedraft-companion/compare/1111111...2222222");

  // 4. Standalone binary (no git SHA) with newer remote semver tag -> update-available
  const newerTag = evaluateComponentUpdate(
    CORE_SPEC,
    { installed: true, version: "0.10.1", sha: null, repoDir: null, rebuildNeeded: false },
    { ok: true, remoteSha: shaB, latestTag: "0.10.2" }
  );
  assert.equal(newerTag.status, "update-available");
  assert.match(newerTag.reason, /0\.10\.2/);

  // 5. Git checkout already pulled, binary needs rebuild -> rebuild-needed
  const rebuild = evaluateComponentUpdate(
    CORE_SPEC,
    { installed: true, version: "0.10.1", sha: shaB, repoDir: "/tmp/bd", rebuildNeeded: true },
    { ok: true, remoteSha: shaB, latestTag: "0.10.1" }
  );
  assert.equal(rebuild.status, "rebuild-needed");

  // 6. Offline degrades cleanly without false alarms
  const offline = evaluateComponentUpdate(
    CORE_SPEC,
    { installed: true, version: "0.10.1", sha: shaA, repoDir: "/tmp/bd", rebuildNeeded: false },
    { ok: false, error: "Network unreachable" }
  );
  assert.equal(offline.status, "offline");
});

test("buildUpdateGuidance tailors AI prompt strictly to outdated components", () => {
  const onlyComp = buildUpdateGuidance([
    {
      id: "companion",
      name: "BlueDraft Companion",
      status: "update-available",
      installedVersion: "0.2.0",
      installedShortSha: "1111111",
      latestVersion: "0.2.0",
      latestShortSha: "2222222",
      repoDir: "/work/bluedraft-companion",
      repoUrl: "https://github.com/ffmad/bluedraft-companion",
    },
    {
      id: "bluedraft",
      name: "BlueDraft Core",
      status: "up-to-date",
      installedVersion: "0.10.1",
      installedShortSha: "aaaaaaa",
      latestVersion: "0.10.1",
      latestShortSha: "aaaaaaa",
      repoDir: "/work/bluedraft",
      repoUrl: "https://github.com/ffmad/bluedraft",
    },
  ]);
  assert.match(onlyComp.aiPrompt, /BlueDraft Companion/);
  assert.match(onlyComp.aiPrompt, /\/work\/bluedraft-companion/);
  assert.doesNotMatch(onlyComp.aiPrompt, /BlueDraft Core \(/);
  assert.match(onlyComp.shellCommands, /npm run build/);
});

test("checkForUpdates caches by local fingerprint and auto-invalidates when local SHA changes", async () => {
  clearUpdateCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-update-test-"));
  const cachePath = path.join(tmpDir, "update-check.json");
  let remoteCalls = 0;
  let localCompSha = "1111111111111111111111111111111111111111";
  const remoteCompSha = "2222222222222222222222222222222222222222";
  const coreSha = "3333333333333333333333333333333333333333";

  const detectLocals = () => [
    { id: "companion", installed: true, compatible: true, version: "0.2.0", sha: localCompSha, shortSha: localCompSha.slice(0, 7), repoDir: "/tmp/c", rebuildNeeded: false },
    { id: "bluedraft", installed: true, compatible: true, version: "0.10.1", sha: coreSha, shortSha: coreSha.slice(0, 7), repoDir: "/tmp/bd", rebuildNeeded: false },
  ];
  const probeRemote = async (spec) => {
    remoteCalls++;
    if (spec.id === "companion") return { ok: true, remoteSha: remoteCompSha, latestTag: "0.2.0" };
    return { ok: true, remoteSha: coreSha, latestTag: "0.10.1" };
  };

  try {
    const first = await checkForUpdates({ cachePath, detectLocals, probeRemote, isAncestor: () => false, now: 10_000 });
    assert.equal(first.cached, false);
    assert.equal(first.hasUpdate, true);
    assert.equal(first.updateCount, 1);
    assert.equal(remoteCalls, 2);

    // Second call within TTL hits disk cache with zero remote probes
    const second = await checkForUpdates({ cachePath, detectLocals, probeRemote, isAncestor: () => false, now: 20_000 });
    assert.equal(second.cached, true);
    assert.equal(second.hasUpdate, true);
    assert.equal(remoteCalls, 2);

    // Force refresh bypasses cache
    const forced = await checkForUpdates({ force: true, cachePath, detectLocals, probeRemote, isAncestor: () => false, now: 25_000 });
    assert.equal(forced.cached, false);
    assert.equal(remoteCalls, 4);

    // After user's AI updates Companion to remoteCompSha, fingerprint changes -> auto-invalidates cache -> up to date!
    localCompSha = remoteCompSha;
    const afterUpdate = await checkForUpdates({ cachePath, detectLocals, probeRemote, isAncestor: () => false, now: 30_000 });
    assert.equal(afterUpdate.cached, false);
    assert.equal(afterUpdate.hasUpdate, false);
    assert.equal(afterUpdate.updateCount, 0);
    assert.equal(remoteCalls, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("update preferences persist cleanly and default to autoUpdate=false", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-upd-prefs-"));
  const prefsPath = path.join(tmpDir, "update-prefs.json");
  try {
    assert.deepEqual(readUpdatePrefs(prefsPath), { autoUpdate: false });
    assert.deepEqual(writeUpdatePrefs({ autoUpdate: true }, prefsPath), { autoUpdate: true });
    assert.deepEqual(readUpdatePrefs(prefsPath), { autoUpdate: true });
    assert.deepEqual(writeUpdatePrefs({ autoUpdate: false }, prefsPath), { autoUpdate: false });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("applyUpdates pulls and rebuilds clean main repos, skips dirty or non-main repos, and rebuilds dirty rebuild-needed without git pull", async () => {
  const calls = [];
  const runCommand = async (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts?.cwd });
    return { stdout: "ok", stderr: "" };
  };

  const report = {
    components: [
      {
        id: "companion",
        name: "BlueDraft Companion",
        status: "update-available",
        branch: "main",
        dirty: false,
        repoDir: "/mock/companion",
      },
      {
        id: "bluedraft",
        name: "BlueDraft Core",
        status: "update-available",
        branch: "main",
        dirty: true,
        repoDir: "/mock/core",
      },
      {
        id: "bluedraft-baker",
        name: "BlueDraft Baker",
        status: "rebuild-needed",
        branch: "main",
        dirty: true,
        repoDir: "/mock/baker",
      },
    ],
  };

  const progressSnapshots = [];
  const job = await applyUpdates({
    report,
    runCommand,
    checkDirty: (dir) => dir === "/mock/core" || dir === "/mock/baker",
    detectPkgManager: () => "pnpm",
    onProgress: (snap) => progressSnapshots.push(snap),
  });

  assert.equal(job.state, "done");
  assert.equal(job.updatedCount, 2);
  assert.equal(job.skippedCount, 1);
  assert.equal(job.errorCount, 0);
  assert.equal(job.needsRestart, true);
  assert.equal(job.steps[0].status, "done");
  assert.equal(job.steps[1].status, "skipped");
  assert.match(job.steps[1].message, /uncommitted/i);
  assert.equal(job.steps[2].status, "done");
  assert.ok(progressSnapshots.length >= 4);

  // Verify exact command sequence: companion pulled+installed+built, core untouched, baker only cargo-built (no git pull!)
  assert.deepEqual(
    calls.map((c) => `${c.cmd} ${c.args.join(" ")}`),
    [
      "git -C /mock/companion pull --ff-only origin main",
      "pnpm install --frozen-lockfile",
      "pnpm run build",
      "cargo build --release --locked",
    ],
  );
});
