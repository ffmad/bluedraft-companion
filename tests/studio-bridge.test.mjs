import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { handleStudioBridgeRequest } from "../server/studio-bridge.mjs";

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
