import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  clearStudioCredentials,
  handleStudioBridgeRequest,
  readStudioCredentials,
  writeStudioCredentials,
} from "../server/studio-bridge.mjs";

function makeMinimalGlb() {
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: 4 }] }));
  const pad = (4 - (json.length % 4)) % 4;
  const jsonChunk = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const total = 12 + 8 + jsonChunk.length;
  const header = Buffer.alloc(20);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  header.writeUInt32LE(jsonChunk.length, 12);
  header.write("JSON", 16, "ascii");
  return Buffer.concat([header, jsonChunk]);
}

function makeFakeJpeg() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
}

function makeFakePng() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function invokeBridge(opts) {
  return new Promise((resolve, reject) => {
    const req = {
      method: opts.method,
      headers: opts.headers || { host: "127.0.0.1:4177" },
    };
    const headers = {};
    let statusCode = 200;
    const chunks = [];
    const res = {
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      writeHead(code, h = {}) {
        statusCode = code;
        for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
      },
      end(body = "") {
        chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
        resolve({ statusCode, headers, body: Buffer.concat(chunks).toString("utf8") });
      },
    };
    const urlObj = new URL(opts.url, "http://127.0.0.1:4177");
    handleStudioBridgeRequest({
      req,
      res,
      pathname: urlObj.pathname,
      urlObj,
      projects: opts.projects || [],
      liveDir: opts.liveDir,
      scenesDir: opts.scenesDir,
      reloadProjects: opts.reloadProjects,
      readBody: async () => opts.body || "",
      sendJson: (_req, r, code, obj) => {
        r.writeHead(code, { "Content-Type": "application/json" });
        r.end(JSON.stringify(obj));
      },
      broadcast: opts.broadcast || (() => {}),
      getOptimizedFile: async (_mode, p) => p,
    }).then((handled) => {
      if (!handled) resolve({ handled: false });
    }, reject);
  });
}

test("Companion studio-bridge normalizes loopback hosts and completes PKCE connect + bundle publish", async (t) => {
  // Isolate HOME so we never touch the user's real ~/.bluedraft/credentials.json
  const origCredsPath = path.join(os.homedir(), ".bluedraft", "credentials.json");
  const hadOrigCreds = fs.existsSync(origCredsPath);
  const origCredsBackup = hadOrigCreds ? fs.readFileSync(origCredsPath) : null;
  t.after(() => {
    if (hadOrigCreds && origCredsBackup) {
      fs.writeFileSync(origCredsPath, origCredsBackup, { mode: 0o600 });
    } else if (fs.existsSync(origCredsPath)) {
      fs.unlinkSync(origCredsPath);
    }
  });

  // Start mock Studio HTTP server on 127.0.0.1
  let receivedPublishBody = "";
  let receivedPublishContentType = "";
  let expectedChallenge = "";
  let expectedCallback = "";
  const issuedCode = crypto.randomBytes(32).toString("base64url");
  const issuedToken = "bd_tok_" + crypto.randomBytes(24).toString("hex");

  const mockStudio = http.createServer((req, res) => {
    const bufs = [];
    req.on("data", (c) => bufs.push(c));
    req.on("end", () => {
      const body = Buffer.concat(bufs);
      if (req.url === "/api/auth/exchange" && req.method === "POST") {
        const json = JSON.parse(body.toString("utf8"));
        const computedChallenge = crypto.createHash("sha256").update(json.verifier).digest("base64url");
        if (json.code !== issuedCode || computedChallenge !== expectedChallenge || json.callback !== expectedCallback) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Invalid PKCE" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: issuedToken }));
        return;
      }
      if (req.url === "/api/auth/me" && req.method === "GET") {
        if (req.headers.authorization !== `Bearer ${issuedToken}`) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ user: { handle: "ffmad", displayName: "Quentin" } }));
        return;
      }
      if (req.url === "/api/cli/status/test-plant" && req.method === "GET") {
        if (req.headers.authorization !== `Bearer ${issuedToken}`) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            exists: true,
            isOwner: true,
            slug: "test-plant",
            ownerHandle: "ffmad",
            visibility: "private",
            versionNum: 2,
            versionSummary: "Previous sync",
            glbSizeKb: 120,
            updatedAt: "2020-01-01T00:00:00.000Z",
            vanityUrl: "/@ffmad/test-plant",
          }),
        );
        return;
      }
      if (req.url === "/api/cli/publish/bundle" && req.method === "POST") {
        if (req.headers.authorization !== `Bearer ${issuedToken}`) {
          res.writeHead(401).end();
          return;
        }
        receivedPublishContentType = req.headers["content-type"] || "";
        receivedPublishBody = body.toString("latin1");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            project: { slug: "test-plant", handle: "ffmad" },
            shortUrl: "/p/test-plant",
            vanityUrl: "/@ffmad/test-plant",
            embedUrl: "/embed/test-plant",
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
  });

  await new Promise((r) => mockStudio.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => mockStudio.close(r)));
  const studioUrl = `http://127.0.0.1:${mockStudio.address().port}`;

  // 1. connect-start from 0.0.0.0:4177 must normalize callback to 127.0.0.1:4177
  const start = await invokeBridge({
    method: "POST",
    url: "/api/studio/connect-start",
    headers: { host: "0.0.0.0:4177" },
    body: JSON.stringify({ studioUrl }),
  });
  assert.equal(start.statusCode, 200);
  const startJson = JSON.parse(start.body);
  const authUrl = new URL(startJson.authUrl);
  expectedCallback = authUrl.searchParams.get("callback");
  expectedChallenge = authUrl.searchParams.get("challenge");
  assert.equal(expectedCallback, "http://127.0.0.1:4177/api/studio/callback");
  assert.match(expectedChallenge, /^[A-Za-z0-9_-]{43}$/);

  // 2. callback exchanges PKCE code directly and saves credentials
  const events = [];
  const cb = await invokeBridge({
    method: "GET",
    url: `/api/studio/callback?code=${encodeURIComponent(issuedCode)}&state=${encodeURIComponent(startJson.state)}`,
    broadcast: (e) => events.push(e),
  });
  assert.equal(cb.statusCode, 200);
  assert.match(cb.body, /Connected as @ffmad/);
  assert.equal(events[0]?.type, "studio_connected");
  assert.equal(events[0]?.handle, "ffmad");

  // 3. publish attaches nested GLB, magic-byte-normalized cover (.jpg even though file is .png!), concept, nested diff, and private visibility
  const tmpProjDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-bridge-test-"));
  t.after(() => fs.rmSync(tmpProjDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpProjDir, "build"), { recursive: true });
  fs.mkdirSync(path.join(tmpProjDir, "renders"), { recursive: true });
  fs.mkdirSync(path.join(tmpProjDir, "refs"), { recursive: true });
  fs.mkdirSync(path.join(tmpProjDir, "diffs"), { recursive: true });
  fs.writeFileSync(path.join(tmpProjDir, "build", "plant.glb"), makeMinimalGlb());
  // Intentionally save JPEG bytes under a .png filename to test magic-byte extension correction
  fs.writeFileSync(path.join(tmpProjDir, "renders", "hero.png"), makeFakeJpeg());
  fs.writeFileSync(path.join(tmpProjDir, "refs", "concept.jpg"), makeFakeJpeg());
  fs.writeFileSync(path.join(tmpProjDir, "diffs", "front.png"), makeFakePng());
  fs.writeFileSync(path.join(tmpProjDir, "blueprint.json"), JSON.stringify({ parts: [{ id: "pot" }], joints: [] }));

  const proj = {
    id: "test-plant",
    dir: tmpProjDir,
    displayName: "Test Plant",
    glbs: [{ name: "build/plant.glb", url: "/api/file/test-plant/build/plant.glb" }],
    renders: [{ name: "renders/hero.png" }],
    refs: [{ name: "refs/concept.jpg" }],
    diffs: [{ id: "front", label: "Front", overlayUrl: "/api/file/test-plant/diffs/front.png" }],
    blueprint: { parts: [{ id: "pot" }], joints: [] },
  };

  const remoteStatus = await invokeBridge({
    method: "GET",
    url: "/api/studio/remote-status?slug=test-plant&projectId=test-plant",
    projects: [proj],
  });
  assert.equal(remoteStatus.statusCode, 200);
  const rs = JSON.parse(remoteStatus.body);
  assert.equal(rs.connected, true);
  assert.equal(rs.remote.versionNum, 2);
  assert.equal(rs.localAhead, true);
  assert.equal(rs.local.glbFile, "plant.glb");
  assert.equal(rs.local.coverFile, "hero.png");
  assert.equal(rs.local.conceptFile, "concept.jpg");

  const pub = await invokeBridge({
    method: "POST",
    url: "/api/studio/publish/test-plant",
    projects: [proj],
    body: JSON.stringify({
      name: "Test Plant",
      slug: "test-plant",
      domain: "nature",
      category: "Nature",
      visibility: "private",
    }),
  });
  assert.equal(pub.statusCode, 200, pub.body);
  const pubJson = JSON.parse(pub.body);
  assert.equal(pubJson.vanityUrl, `${studioUrl}/@ffmad/test-plant`);
  assert.match(receivedPublishContentType, /^multipart\/form-data/);
  assert.match(receivedPublishBody, /name="visibility"\r\n\r\nprivate/);
  assert.match(receivedPublishBody, /name="model"; filename="test-plant\.glb"/);
  assert.match(receivedPublishBody, /name="cover"; filename="hero\.jpg"/);
  assert.match(receivedPublishBody, /name="concept"; filename="concept\.jpg"/);
  assert.match(receivedPublishBody, /name="diff_front"; filename="front\.png"/);
});

test("Companion studio-bridge inspect and import enforce origin allowlist, permissions, and safe workspace download", async (t) => {
  const glbBytes = makeMinimalGlb();
  const coverBytes = makeFakePng();
  const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-import-live-"));
  const scenesDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-import-scenes-"));

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/api/projects/oak-table") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          slug: "oak-table",
          handle: "ffmad",
          authorName: "Quentin",
          name: "Oak Table",
          tagline: "Solid oak dining table",
          visibility: "public",
          published: true,
          allowDownload: true,
          allowFork: true,
          glbUrl: "/projects/oak-table/model.glb",
          glbSizeKb: 12,
          blueprintUrl: "/projects/oak-table/blueprint.json",
          inlineToml: '[meta]\nname = "oak-table"\n',
          coverUrl: "/projects/oak-table/cover.png",
          stats: { parts: 11, joints: 0, envelopeMm: "1920 × 750 × 900 mm" },
        })
      );
      return;
    }
    if (u.pathname === "/api/projects/view-only-item") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          slug: "view-only-item",
          handle: "ffmad",
          name: "View Only",
          visibility: "public",
          published: true,
          allowDownload: true,
          allowFork: false,
          glbUrl: "/projects/oak-table/model.glb",
          stats: {},
        })
      );
      return;
    }
    if (u.pathname === "/projects/oak-table/model.glb") {
      res.writeHead(200, { "Content-Type": "model/gltf-binary" });
      res.end(glbBytes);
      return;
    }
    if (u.pathname === "/projects/oak-table/blueprint.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "oak-table", parts: [] }));
      return;
    }
    if (u.pathname === "/projects/oak-table/cover.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(coverBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const studioUrl = `http://127.0.0.1:${port}`;
  t.after(() => {
    server.close();
    fs.rmSync(liveDir, { recursive: true, force: true });
    fs.rmSync(scenesDir, { recursive: true, force: true });
  });

  // 1. Reject untrusted third-party origin (SSRF guard)
  const blocked = await invokeBridge({
    method: "GET",
    url: "/api/studio/inspect?slug=oak-table&studio=https://evil.example.com",
    liveDir,
    scenesDir,
  });
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.body, /not allowlisted/i);

  // 2. Inspect valid project on loopback Studio
  const inspected = await invokeBridge({
    method: "GET",
    url: `/api/studio/inspect?slug=oak-table&studio=${encodeURIComponent(studioUrl)}`,
    liveDir,
    scenesDir,
  });
  assert.equal(inspected.statusCode, 200, inspected.body);
  const info = JSON.parse(inspected.body);
  assert.equal(info.reusable, true);
  assert.equal(info.suggestedFolder, "oak-table");
  assert.match(info.aiPrompt, /studio_inspect/);

  // 3. Enforce allowFork permission on POST /api/studio/import
  const forbidden = await invokeBridge({
    method: "POST",
    url: "/api/studio/import",
    liveDir,
    scenesDir,
    body: JSON.stringify({ slug: "view-only-item", studioUrl, mode: "workspace" }),
  });
  assert.equal(forbidden.statusCode, 403);

  // 4. Explicit workspace import writes GLB, blueprint, TOML, cover, and source_origin.json
  const imported = await invokeBridge({
    method: "POST",
    url: "/api/studio/import",
    liveDir,
    scenesDir,
    body: JSON.stringify({ slug: "oak-table", studioUrl, mode: "workspace", folderName: "oak-copy" }),
  });
  assert.equal(imported.statusCode, 200, imported.body);
  const imp = JSON.parse(imported.body);
  assert.equal(imp.folder, "oak-copy");
  assert.equal(fs.existsSync(path.join(liveDir, "oak-copy", "baked.glb")), true);
  assert.equal(fs.existsSync(path.join(liveDir, "oak-copy", "blueprint.json")), true);
  assert.equal(fs.existsSync(path.join(liveDir, "oak-copy", "oak_copy.bp.toml")), true);
  assert.equal(fs.existsSync(path.join(liveDir, "oak-copy", "hero_front.png")), true);
  const origin = JSON.parse(fs.readFileSync(path.join(liveDir, "oak-copy", "source_origin.json"), "utf8"));
  assert.equal(origin.slug, "oak-table");
  assert.equal(origin.handle, "ffmad");
});

test("Companion studio-bridge bundles declared firmware/*.mjs on publish and restores it on workspace import", async (t) => {
  const prevCreds = readStudioCredentials();
  t.after(() => {
    if (prevCreds) writeStudioCredentials(prevCreds);
    else clearStudioCredentials();
  });

  const fwCode = "export function init(){return {};}\nexport function render(){}\n";
  let receivedPublishBody = "";
  const glbBytes = makeMinimalGlb();
  const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-fw-live-"));
  const tmpProjDir = fs.mkdtempSync(path.join(os.tmpdir(), "bd-fw-proj-"));
  t.after(() => {
    fs.rmSync(liveDir, { recursive: true, force: true });
    fs.rmSync(tmpProjDir, { recursive: true, force: true });
  });

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/api/cli/publish/bundle" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        receivedPublishBody = Buffer.concat(chunks).toString("latin1");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            project: { slug: "fold-test", versions: [{ version_num: 1 }] },
            shortUrl: "/p/fold-test",
            vanityUrl: "/@ffmad/fold-test",
            embedUrl: "/embed/fold-test",
          })
        );
      });
      return;
    }
    if (u.pathname === "/api/projects/fold-test") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          slug: "fold-test",
          handle: "ffmad",
          name: "Fold Test",
          visibility: "public",
          published: true,
          allowDownload: true,
          allowFork: true,
          glbUrl: "/api/media/id1/model/v1",
          firmwareFiles: [
            { path: "firmware/fold_sp_os.mjs", url: "/api/media/id1/fw-0/v1" },
            { path: "../escape.mjs", url: "/api/media/id1/fw-1/v1" },
          ],
          stats: { hasFirmware: true },
        })
      );
      return;
    }
    if (u.pathname === "/api/media/id1/model/v1") {
      res.writeHead(200, { "Content-Type": "model/gltf-binary" });
      res.end(glbBytes);
      return;
    }
    if (u.pathname === "/api/media/id1/fw-0/v1") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(fwCode);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const studioUrl = `http://127.0.0.1:${port}`;
  t.after(() => server.close());

  writeStudioCredentials({ studioUrl, token: "bd_tok_fw", handle: "ffmad", displayName: "Quentin" });

  fs.mkdirSync(path.join(tmpProjDir, "firmware"), { recursive: true });
  fs.mkdirSync(path.join(tmpProjDir, "renders"), { recursive: true });
  fs.writeFileSync(path.join(tmpProjDir, "baked.glb"), glbBytes);
  fs.writeFileSync(path.join(tmpProjDir, "renders", "baked_pt_4view.png"), makeFakePng());
  fs.writeFileSync(path.join(tmpProjDir, "renders", "qa_jolteon_hero.png"), makeFakePng());
  fs.writeFileSync(path.join(tmpProjDir, "firmware", "fold_sp_os.mjs"), fwCode);
  const bp = {
    parts: [{ id: "lcd" }],
    joints: [],
    sim: { displays: [{ id: "lcd", firmware: "firmware/fold_sp_os.mjs" }, { id: "bad", firmware: "../outside.mjs" }] },
  };
  fs.writeFileSync(path.join(tmpProjDir, "blueprint.json"), JSON.stringify(bp));

  const proj = {
    id: "fold-test",
    dir: tmpProjDir,
    displayName: "Fold Test",
    glbs: [{ name: "baked.glb", url: "/api/file/fold-test/baked.glb" }],
    renders: [{ name: "baked_pt_4view.png" }, { name: "qa_jolteon_hero.png" }],
    blueprint: bp,
  };

  const pub = await invokeBridge({
    method: "POST",
    url: "/api/studio/publish/fold-test",
    projects: [proj],
    body: JSON.stringify({ name: "Fold Test", slug: "fold-test", visibility: "public" }),
  });
  assert.equal(pub.statusCode, 200, pub.body);
  assert.match(receivedPublishBody, /name="allowFork"\r\n\r\ntrue/);
  assert.match(receivedPublishBody, /name="cover"; filename="qa_jolteon_hero\.png"/);
  assert.match(receivedPublishBody, /name="fw_0"; filename="fold_sp_os\.mjs"/);
  assert.match(receivedPublishBody, /name="firmwareMeta"\r\n\r\n\[\{"field":"fw_0","path":"firmware\/fold_sp_os\.mjs"\}\]/);
  assert.doesNotMatch(receivedPublishBody, /name="fw_1"/);
  assert.doesNotMatch(receivedPublishBody, /filename="outside\.mjs"/);

  const imp = await invokeBridge({
    method: "POST",
    url: "/api/studio/import",
    liveDir,
    body: JSON.stringify({ slug: "fold-test", studioUrl, mode: "workspace", folderName: "fold-imported" }),
  });
  assert.equal(imp.statusCode, 200, imp.body);
  const restoredPath = path.join(liveDir, "fold-imported", "firmware", "fold_sp_os.mjs");
  assert.equal(fs.existsSync(restoredPath), true);
  assert.equal(fs.readFileSync(restoredPath, "utf8"), fwCode);
  assert.equal(fs.existsSync(path.join(liveDir, "escape.mjs")), false);
});
