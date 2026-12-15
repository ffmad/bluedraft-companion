import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createStudioServer } from "../server/studio-server.mjs";
import { accessFor, scopeKey } from "../src/utils/visibility.ts";

async function harness(t, studioOptimizeFile) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "companion-sharing-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "workspace"),
    asset = path.join(root, "object");
  fs.mkdirSync(asset, { recursive: true });
  fs.writeFileSync(path.join(asset, "object.glb"), "test model");
  fs.writeFileSync(path.join(asset, "blueprint.json"), '{"notes":"KEEP_PRIVATE"}');
  const stage = (status, runId = "one") =>
    fs.writeFileSync(
      path.join(asset, "live_stage.json"),
      JSON.stringify({ runId, status, currentStage: 5, updatedAt: new Date().toISOString() }),
    );
  stage("done");
  const uploads = [];
  let reject = false;
  const fake = http.createServer(async (req, res) => {
    assert.equal(req.url, "/api/cli/publish/bundle");
    assert.equal(req.headers.authorization, "Bearer fake");
    const form = await new Request("http://localhost", {
      method: "POST",
      body: req,
      headers: req.headers,
      duplex: "half",
    }).formData();
    uploads.push(form);
    const project = {
      visibility: form.get("visibility"),
      slug: form.get("slug"),
      versions: [{ version_num: uploads.length }],
    };
    res
      .writeHead(reject ? 409 : 200, { "Content-Type": "application/json" })
      .end(JSON.stringify(reject ? { message: "Conflict" } : { project, shortUrl: "/p/test" }));
  });
  const listen = (s) => new Promise((done) => s.listen(0, "127.0.0.1", done));
  await listen(fake);
  t.after(() => fake.close());
  let identity = { studioUrl: "http://127.0.0.1:" + fake.address().port, handle: "owner", token: "fake" };
  const service = createStudioServer({
    roots: [{ dir: root, workspace: "test" }],
    brainDir: path.join(tmp, "brain"),
    liveDir: root,
    projectsDir: path.join(tmp, "projects"),
    watch: false,
    seedBrain: false,
    includeRegisteredWorkspaces: false,
    studioOptimizeFile,
    studioCredentials: () => identity,
  });
  await listen(service.server);
  t.after(() => service.server.close());
  const api = async (route = "project-space", body, code = 200) => {
    const r = await fetch(
      "http://127.0.0.1:" + service.server.address().port + "/api/" + route,
      body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    const value = await r.json();
    assert.equal(r.status, code, JSON.stringify(value.error));
    return value;
  };
  const item = async () => (await api("catalog")).projects[0];
  const p = await item(),
    key = p.assetKey;
  const apply = async (cmd, code) => api("project-space", { revision: (await api()).revision, ...cmd }, code);
  const share = async (rule, extra = {}, code = 200) =>
    (await apply({ action: "sharing", project: "ws-test", rule, ...extra }, code)).state;
  const review = async (verdict = "approved") =>
    apply({
      action: "review",
      asset: key,
      verdict,
      revisionId: (await item()).buildRevision,
      note: "",
      actor: "test",
    });
  const wait = async () => {
    for (let i = 0; i < 250; i++) {
      const s = (await api()).studio[key];
      if (!s?.pending) return s;
      await sleep(20);
    }
    assert.fail("Upload timeout");
  };
  const setStage = (status, runId) => {
    stage(status, runId);
    service.refreshProjects("live_stage.json");
  };
  return {
    api,
    share,
    key,
    apply,
    uploads,
    review,
    wait,
    setStage,
    p,
    changeAccount: () => {
      identity = { ...identity, handle: "other" };
    },
    reject: () => {
      reject = true;
    },
  };
}
const local = { visibility: "local", mode: "manual" };
const pub = { visibility: "public", mode: "approved" };

test("Studio audience inherits by complete folder segments and stable asset IDs, with explicit resets", async (t) => {
  const { api, share, key, apply, p, uploads } = await harness(t);
  const project = "ws-test",
    folder = "Tools/A",
    where = { project, folder, asset: key };
  const route = "studio/publish/" + p.id;
  assert.equal(accessFor(await api(), where).visibility, "local");
  await api(route, { visibility: "public" }, 403);
  await api("studio/remote-status?projectId=" + p.id);
  await apply({ action: "file", assets: [key], project, category: folder });
  await share({ visibility: "local", mode: "completed" }, {}, 400);
  await share({ visibility: "invalid", mode: "manual" }, {}, 400);
  await share(pub, { folder: "Tools/Unknown" }, 409);
  assert.equal(accessFor(await share(pub), where).mode, "approved");
  const s = await share({ visibility: "private", mode: "manual" }, { folder: "Tools" });
  assert.equal(accessFor(s, where).visibility, "private");
  assert.equal(accessFor(s, { project, folder: "Toolshed" }).visibility, "public");
  assert.equal(accessFor(s, { project: "ws-other", folder }).visibility, "local");
  await api(route, { visibility: "public" }, 403);
  await api(route, {}, 403);
  assert.equal(accessFor(await share(local, where), where).visibility, "local");
  await api(route, { visibility: "private" }, 403);
  assert.equal(uploads.length, 0);
  assert.equal(accessFor(await share(null, where), where).visibility, "private");
  await api(route, { visibility: "private" });
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].get("visibility"), "private");
  const restored = await share(null, { folder: "Tools" });
  assert.equal(accessFor(restored, where).visibility, "public");
  assert.equal(restored.studio[key].last.visibility, "private");
  assert.equal(
    accessFor({ ...restored, sharing: { ...restored.sharing, [scopeKey(where)]: {} } }, where).visibility,
    "local",
  );
});
test("Approval releases once, strips source & extras, preserves the last success on failure and blocks switched accounts", async (t) => {
  const { share, uploads, review, wait, setStage, changeAccount, reject } = await harness(t);
  await share(pub);
  await review("pending");
  await wait();
  assert.equal(uploads.length, 0);
  await review();
  const status = await wait();
  assert.equal(status.last.visibility, "public", JSON.stringify(status));
  assert.equal(uploads.length, 1);
  const form = uploads[0];
  assert.equal(form.get("allowDownload"), "false");
  assert.equal(form.get("allowFork"), "false");
  assert.deepEqual(
    [...form.values()].filter((x) => typeof x !== "string").map((x) => x.name),
    [form.get("slug") + ".glb"],
  );
  await review();
  await wait();
  assert.equal(uploads.length, 1);
  setStage("running", "two");
  setStage("done", "two");
  await wait();
  assert.equal(uploads.length, 1);
  reject();
  await review();
  const failure = await wait();
  assert.match(failure.error, /Conflict/);
  assert.equal(failure.last.version, 1);
  changeAccount();
  await review();
  assert.match((await wait()).error, /paused/);
  assert.equal(uploads.length, 2);
});
test("Completion requires an observed finish, does not re-upload after edits, rescans, failed runs or Local only", async (t) => {
  const { share, uploads, wait, setStage, review } = await harness(t);
  await share({ visibility: "unlisted", mode: "completed" });
  setStage("done");
  await review();
  await wait();
  assert.equal(uploads.length, 0);
  setStage("running", "two");
  setStage("error", "two");
  await wait();
  assert.equal(uploads.length, 0);
  setStage("running", "three");
  setStage("done", "three");
  const status = await wait();
  assert.equal(status?.last?.visibility, "unlisted", JSON.stringify(status));
  setStage("done", "three");
  await wait();
  assert.equal(uploads.length, 1);
  setStage("running", "four");
  await share(local);
  setStage("done", "four");
  await wait();
  assert.equal(uploads.length, 1);
});

test(
  "A Local only override cancels an in-progress release before Studio receives the model",
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers(),
      resume = Promise.withResolvers();
    const { share, review, wait, uploads } = await harness(t, async (_, file) => {
      started.resolve();
      await resume.promise;
      return file;
    });
    await share(pub);
    await review();
    await started.promise;
    await share(local);
    resume.resolve();
    const state = await wait();
    assert.match(state.error, /audience changed/i);
    assert.equal(state.last, undefined);
    assert.equal(uploads.length, 0);
  },
);

test("Moving a model keeps its local override and never publishes an existing version", async (t) => {
  const { api, p, share, apply, key, uploads } = await harness(t);
  const here = { project: "ws-test", folder: "A", asset: key };
  await apply({ action: "file", project: here.project, category: "A", assets: [key] });
  await share(local, here);
  await share(pub, { folder: "B" }, 409);
  await share(pub);
  await apply({ action: "file", project: here.project, category: "B", assets: [key] });
  const moved = { ...here, folder: "B" };
  assert.equal(accessFor(await api(), moved).visibility, "local");
  await share(pub, here, 409);
  await api("studio/publish/" + p.id, { visibility: "public" }, 403);
  await share(pub, { ...moved, expectedAccount: "stale" }, 409);
  await share(null, moved);
  assert.equal(accessFor(await api(), moved).mode, "approved");
  assert.equal(uploads.length, 0);
});
