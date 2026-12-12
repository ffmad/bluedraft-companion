import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStudioServer } from "../server/studio-server.mjs";
import runner from "../server/project-runner.cjs";

test("Portable room round trip and live draft on loopback", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bd-local-"));
  const { server } = createStudioServer({
    roots: [tmp],
    brainDir: path.join(tmp, "brain"),
    watch: false,
    includeRegisteredWorkspaces: false,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });
  const url = "http://127.0.0.1:" + server.address().port + "/api/portable";
  const pkg = JSON.parse(await readFile(new URL("../packages/project-ui/loft.bdproject", import.meta.url)));
  const invoke = (body, origin = new URL(url).origin) =>
    fetch(url, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await invoke({ package: pkg }, "https://example.test")).status, 403);
  const initial = await (await invoke({ package: pkg })).json();
  assert.ok(initial.result?.report.constraints, initial.error);
  const withNote = runner.applyChanges(pkg, { "knowledge/note-1.md": "Preserve the desk height." });
  assert.equal(withNote.files.length, pkg.files.length + 1);
  assert.notEqual(withNote.revision, pkg.revision);
  assert.equal((await invoke({ package: withNote })).status, 200);
  assert.throws(() => runner.applyChanges(pkg, { "knowledge/../bad.md": "a" }));
  assert.throws(() => runner.applyChanges(pkg, { "knowledge/big.md": "a".repeat(65537) }));
  assert.throws(() => runner.validate({ ...pkg, hidden: "no extra metadata" }));
  const bolt = Buffer.from(pkg.files.find((f) => f.path === "bolt.bp.toml").data, "base64").toString();
  const edit = await (
    await invoke({ package: pkg, edits: { "bolt.bp.toml": bolt.replace("W=3.0", "W=4.0") } })
  ).json();
  assert.notEqual(initial.result.model, edit.result.model);
  assert.notEqual(initial.package.revision, edit.package.revision);
  const stems = edit.result.blueprint.parts.filter((p) => p.instance_path.endsWith("/stem"));
  assert.equal(stems.length, 4);
  assert.ok(stems.every((p) => p.size[0] === 0.004));
  assert.equal((await invoke({ package: { ...pkg, revision: "0".repeat(64) } })).status, 400);
  assert.throws(() => runner.applyChanges(pkg, { "../evil.bp.toml": bolt }));
  await assert.rejects(runner.render(pkg, { detail: true }), /isolated/);
});

test("Assisted changes only send the selected source and return a numeric proposal", async (t) => {
  const http = await import("node:http");
  const assistant = (await import("../server/project-assist.cjs")).default;
  const old = process.env.BD_ASSIST_URL,
    token = process.env.BD_ASSIST_TOKEN;
  delete process.env.BD_ASSIST_TOKEN;
  delete process.env.BD_ASSIST_URL;
  assert.equal(assistant.provider(), null);
  const received = [];
  let reply = '{"W":1400}';
  const service = http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    received.push(JSON.parse(Buffer.concat(body)));
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  await new Promise((r) => service.listen(0, "127.0.0.1", r));
  t.after(async () => {
    if (old) process.env.BD_ASSIST_URL = old;
    else delete process.env.BD_ASSIST_URL;
    if (token) process.env.BD_ASSIST_TOKEN = token;
    await new Promise((r) => service.close(r));
  });
  process.env.BD_ASSIST_URL = "http://127.0.0.1:" + service.address().port + "/chat";
  const body = {
    intent: "wider",
    source: "[vars]\nW=1000",
    knowledge: ["Keep span under 1500"],
    provider: assistant.provider(),
    privateNote: "exclude",
  };
  await assert.rejects(assistant.propose("test", { ...body, provider: "wrong" }));
  assert.deepEqual((await assistant.propose("test", body)).values, { W: 1400 });
  assert.equal(received.length, 1);
  assert.ok(!JSON.stringify(received[0]).includes("exclude"));
  reply = '{"W":"eval()"}';
  await assert.rejects(assistant.propose("test", body), /numeric/);
});
