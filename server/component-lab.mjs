// Explicit, short-lived owner tool. It never mounts on Studio/Companion,
// accepts filesystem paths from a browser, or serves the study directory.
// The token authorizes exactly one scope and never travels in HTTP URLs.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { sharp } from "./structure.mjs";
import { libraryPage } from "@bluedraft/brain/library.mjs";
const ticket = () => randomBytes(24).toString("hex");
const error = (message) => {
  throw Object.assign(new Error(message), { friendly: true });
};
const maxBytes = 16 * 1024 * 1024;
async function take(req, limit) {
  let len = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((len += chunk.length) > limit) error("The upload exceeds the local limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function object(req) {
  const bytes = await take(req, 65536);
  let data;
  try {
    data = JSON.parse(bytes);
  } catch {}
  if (!data || typeof data !== "object" || Array.isArray(data)) error("Invalid local request.");
  return data;
}

function reportMessage(e) {
  if (e.friendly) return e.message;
  if (/test photo is related/.test(e.message))
    return "This photo already counts or resembles the test. Choose a different photo or release the test.";
  if (/Damaged component/.test(e.message))
    return "Saved lesson failed verification. Restore a backup or withdraw that source.";
  if (e.captureProblem === "subject")
    return "No reliable outline. Try isolating the subject or take another photo.";
  if (e?.code === "ENOSPC") return "Storage is full. Free some space before the next build.";
  if (/stale|outdated|different photo|wrong project|during capture/i.test(e.message))
    return "The lesson or its project changed. Reopen the source photo before teaching it.";
  return "The local step failed. Check the photo, available storage and the configured BlueDraft tools.";
}
export async function openPartLab(session, { dir, project, encoder, timeout = 30 * 60_000 }) {
  const state = () => {
    const s = session.status();
    return {
      project: project.spaceProject,
      scope: project.scope,
      branch: project.branch || "main",
      edition: project.edition || "default",
      encoder,
      examples: s.examples,
      labels: Object.keys(s.roles || {}).length,
      support: s.roles ?? {},
      revision: s.revision,
      feedback: session.feedback(),
      reviews: session.reviews().length,
    };
  };
  if (!session.status().revision)
    throw Error("Run setup-depth --parts with the compatible Metal helper or use --encoder cpu");
  const shell = await fs.readFile(new URL("./component-lab.html", import.meta.url));
  const key = ticket();
  await fs.mkdir(dir, { mode: 0o700 });
  const d = await fs.lstat(dir, { bigint: true });
  async function checkDir() {
    const now = await fs.lstat(dir, { bigint: true });
    if (now.dev !== d.dev || now.ino !== d.ino || !now.isDirectory())
      error("Output folder changed. Reopen the lab.");
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bd-part-lab-"));
  let origin,
    busy = false,
    closed = false,
    alarm;
  // All tabs share this private session's project, but opening a photo in
  // one must not replace another tab's study or pending confirmation.
  const studies = new Map();
  // There is one held photo per private lab, including across reloads.
  // Tickets from an earlier test state cannot be used with a different one.
  let held;
  function setTest(value) {
    for (const study of studies.values()) study.pending.clear();
    held = value;
  }
  let readers = 0,
    cleaning = false;
  let finished;
  const done = new Promise((resolve) => {
    finished = resolve;
  });
  async function finish() {
    if (!closed || busy || readers || cleaning) return;
    cleaning = true;
    held = undefined;
    studies.clear();
    await fs.rm(tmp, { recursive: true, force: true }).finally(finished);
  }
  function close() {
    if (!closed) {
      closed = true;
      clearTimeout(alarm);
      server.close();
      void finish();
    }
    return done;
  }
  const renew = () => {
    clearTimeout(alarm);
    if (!closed && !busy && !readers) alarm = setTimeout(close, timeout);
  };
  const current = (id) => {
    const a = studies.get(id);
    if (!a) error("Study expired. Download your marks and reopen the source photo.");
    studies.delete(id);
    studies.set(id, a);
    return a;
  };
  const frame = async (candidate, station) => {
    if (station === "library") return libraryPage();
    await checkDir();
    const page = station === "mark" ? "mark.html" : "review.html";
    const html = (await fs.readFile(path.join(candidate.output, page), "utf8")).replace(
      "</style>",
      "header{display:none}main{padding-top:15px}.tabbar{margin-bottom:14px}.tabbar h1{font-size:24px}.tabbar nav{display:flex}.tabbar nav a:first-child{display:none}@media(max-width:580px){.tabbar nav{display:none}}#source{cursor:crosshair}@media(max-width:580px){.tabbar h1{display:none}#guidance{font-size:13px;margin:0}}</style>",
    );
    if (station === "mark")
      return html
        .replace("/*__LAB_ORIGIN__*/null", JSON.stringify(origin))
        .replace(">Save labels<", ">Review lesson<")
        .replace(
          "</body>",
          '<script>if(!JSON.parse(document.getElementById("info").textContent).restored)document.getElementById("action").textContent="Review the marked cells before saving. Only your marks count."</script></body>',
        );
    // Adapt links only in this private copy. The saved study remains a
    // standalone offline document with ordinary relative links.
    return html.replace(
      "</html>",
      () => "<script>(" + studyInteractions.toString() + ")(" + JSON.stringify(origin) + ")</script></html>",
    );
  };
  async function build(image, mode, point) {
    await checkDir();
    const id = ticket(),
      name = "study-" + id.slice(0, 12),
      output = path.join(dir, name);
    if (!["isolate", "project", "guarded"].includes(mode)) error("Choose an outline method.");
    if (
      point &&
      (!Array.isArray(point) ||
        point.length !== 2 ||
        point.some((x, i) => !Number.isInteger(x) || x < 0 || x >= image.size[i]))
    )
      error("Choose a point inside the photograph.");
    if (mode !== "project" && encoder !== "metal")
      error("The single-photo comparison needs the local patch encoder.");
    const start = performance.now();
    const result = await session.capture(output, image.file, {
      isolate: mode === "isolate",
      guarded: mode === "guarded",
      inspect: true,
      point,
    });
    const ms = performance.now() - start;
    if (!result.study)
      error("No study was produced. Use an upright, opaque RGB photo and disable external shape helpers.");
    const candidate = { id, output, image, mode, point, pending: new Map() };
    const view = await frame(candidate, "review");
    studies.set(id, candidate);
    if (studies.size > 4) {
      const earlier = [...studies.values()].find((x) => x.id !== held?.display.id);
      studies.delete(earlier.id);
      if (![...studies.values()].some((x) => x.image === earlier.image))
        await fs.unlink(earlier.image.file).catch(() => {});
    }
    const parts = result.components;
    return {
      state: state(),
      frame: view,
      id,
      ms,
      name,
      mode,
      point,
      size: image.size,
      revision: parts.revision,
      outlines: parts.outline,
      reason: parts.reason,
      comparison: parts.comparison,
      backend: result.depthBackend,
      groups: parts.groups.length,
      pointApplied: parts.pointApplied,
    };
  }
  async function act(req) {
    if (req.url === "/photo") {
      const bytes = await take(req, maxBytes);
      const jpeg = bytes[0] === 255 && bytes[1] === 216;
      if (bytes.length < 4 || (!jpeg && bytes.readUInt32BE(0) !== 0x89504e47))
        error("Use a JPEG or an opaque PNG.");
      const meta = await sharp(bytes, { limitInputPixels: 24e6, failOn: "warning" }).metadata();
      if (
        meta.format !== (jpeg ? "jpeg" : "png") ||
        meta.hasAlpha ||
        meta.pages > 1 ||
        meta.orientation > 1 ||
        Math.max(meta.width, meta.height) > 4096 ||
        Math.min(meta.width, meta.height) < 32 ||
        meta.channels !== 3
      )
        error("Use an upright RGB JPEG or PNG, 32 to 4096 pixels per side, with no transparency.");
      const image = {
        file: path.join(tmp, ticket() + (jpeg ? ".jpg" : ".png")),
        size: [meta.width, meta.height],
        digest: createHash("sha256").update(bytes).digest("hex"),
      };
      await fs.writeFile(image.file, bytes, { mode: 0o600, flag: "wx" });
      try {
        return await build(image, req.headers["x-bd-mode"]);
      } catch (e) {
        await fs.unlink(image.file).catch(() => {});
        throw e;
      }
    }
    const o = await object(req);
    if (req.url === "/state") return { state: state() };
    if (req.url === "/close") {
      setImmediate(close);
      return { closed: true };
    }
    if (req.url === "/library")
      return {
        frame: libraryPage().replace(
          "/*__BD_LAB_LABELS__*/null",
          () => 'id=>parent.postMessage({action:"guide",id},' + JSON.stringify(origin) + ")",
        ),
      };
    if (req.url === "/held") return { test: held?.display };
    if (req.url === "/release") {
      if (!held) return { released: true };
      if (held.display.id !== o.id || held.display.key !== o.key)
        error("Another test is active. Reload before releasing it.");
      setTest(undefined);
      return { released: true };
    }
    const a = current(o.id);
    if (req.url === "/build") return build(a.image, o.mode, o.point);
    if (req.url === "/review" || req.url === "/mark") return { frame: await frame(a, req.url.slice(1)) };
    if (req.url === "/preview") {
      const r = o.record;
      if (!r || r.source !== a.image.digest || JSON.stringify(r.point) !== JSON.stringify(a.point))
        error("The labels do not match this photograph.");
      const args = {
        primary: a.image.file,
        lineage: "photo-" + r.source,
        record: r,
        expectedRevision: r.revision,
      };
      const pin = held;
      if (pin ? pin.display.id !== o.test?.id || pin.display.key !== o.test?.key : o.test)
        error("The test changed. Review this lesson again.");
      if (pin?.args.record.source === r.source) error("Release the test before teaching this photo.");
      const check = await session.learn({ ...args, preview: true, test: pin?.args });
      if (pin !== held) error("The test changed. Review this lesson again.");
      if (check.reason === "duplicate_source")
        error("A related photo already counts. Use a different source.");
      if (check.reason === "unchanged") error("The Brain already has these exact marks.");
      if (!check.preview) error("Check the number of background and part marks.");
      const confirm = ticket();
      a.pending.set(confirm, { args, canTest: !pin && !check.revised && !r.point });
      if (a.pending.size > 4) a.pending.delete(a.pending.keys().next().value);
      return { check, confirm };
    }
    if (req.url === "/dismiss") return { cancelled: a.pending.delete(o.confirm) };
    // A test consumes a review ticket instead of saving it. Neither the
    // marks nor their lookup token go into a project or a saved study.
    if (req.url === "/test") {
      const job = a.pending.get(o.confirm);
      if (held || !job?.canTest || job.args.record.book !== state().revision)
        error("Review a different, unassisted photo for this test.");
      const raw = await fs.readFile(a.image.file);
      if (createHash("sha256").update(raw).digest("hex") !== job.args.record.source)
        error("This source changed. Reopen the original photo.");
      const small = await sharp(raw)
        .resize({ width: 520, height: 400, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 90 })
        .toBuffer();
      if (a.pending.get(o.confirm) !== job || job.args.record.book !== state().revision)
        error("Review the test again.");
      const display = {
        id: a.id,
        key: ticket(),
        preview: small.toString("base64"),
        name: path.basename(a.output).slice(-6),
      };
      setTest({ display, args: job.args });
      return display;
    }
    if (req.url === "/save") {
      const order = a.pending.get(o.confirm)?.args;
      if (!order || order.record.source === held?.args.record.source)
        error("Review the lesson again before saving.");
      a.pending.delete(o.confirm);
      const receipt = await session.learn(order);
      if (!receipt.stored) error("The project changed. Review the latest photo first.");
      a.pending.clear();
      return { state: state(), receipt, ...(receipt.customSource ? {} : { source: order.lineage }) };
    }
    error("Unknown action.");
  }
  const server = http.createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const reply = (code, text, type = "application/json; charset=utf-8") => {
      res.writeHead(code, { "Content-Type": type });
      res.end(text);
    };
    if (closed || !origin || "http://" + req.headers.host !== origin) return reply(403, "{}");
    if (req.method === "GET" && req.url === "/") {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; connect-src 'self'; frame-src 'self'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      return reply(200, shell, "text/html; charset=utf-8");
    }
    if (req.method !== "POST" || req.headers.origin !== origin || req.headers["x-bd-session"] !== key)
      return reply(403, "{}");
    // A rebuild never locks out passive reads or an owner's close request.
    // Keep input mutations serialized and bound outstanding frame reads.
    const reading = [
      "/state",
      "/library",
      "/review",
      "/mark",
      "/close",
      "/dismiss",
      "/release",
      "/held",
    ].includes(req.url);
    if (reading && readers >= 4 && req.url !== "/close")
      return reply(429, '{"error":"Finish the open reads first."}');
    if (!reading && busy) return reply(409, '{"error":"A study is already in progress."}');
    if (reading) readers++;
    else busy = true;
    clearTimeout(alarm);
    try {
      reply(200, JSON.stringify(await act(req)));
    } catch (e) {
      reply(400, JSON.stringify({ error: reportMessage(e) }));
    } finally {
      if (reading) readers--;
      else busy = false;
      if (closed) await finish();
      else renew();
    }
  });
  // requestTimeout bounds incoming bytes. Allow a complete uploaded
  // request to wait for BlueDraft's cold engine call (180 seconds).
  server.setTimeout(210_000);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
    renew();
    return { url: origin + "/#" + key, close, done };
  } catch (e) {
    await close();
    throw e;
  }
}
export async function runPartLab(session, config) {
  const lab = await openPartLab(session, config);
  const stop = () => {
    void lab.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    console.error(
      "Open the private, local Parts lab. This link grants access to this project until closed. Keep it private.",
    );
    console.error(lab.url);
    await lab.done;
    return { closed: true, dir: config.dir };
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await lab.close();
  }
}

// Runs inside the sandboxed review. Forward a selected point to the host
// for confirmation. Coordinates always refer to original image pixels.
function studyInteractions(origin) {
  const source = document.getElementById("source");
  source.title = "Select a point to focus a new study";
  source.addEventListener("click", (e) => {
    const r = source.getBoundingClientRect();
    const receipt = JSON.parse(document.getElementById("data").textContent).receipt;
    const w = receipt.width,
      h = receipt.height;
    const scale = Math.min(r.width / w, r.height / h);
    const x = Math.floor((e.clientX - r.left - (r.width - w * scale) / 2) / scale);
    const y = Math.floor((e.clientY - r.top - (r.height - h * scale) / 2) / scale);
    if (x >= 0 && x < w && y >= 0 && y < h) parent.postMessage({ action: "point", point: [x, y] }, origin);
  });
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    e.preventDefault();
    const dest = a.getAttribute("href");
    if (dest === "regions.glb") {
      const link = document.createElement("a");
      link.download = "regions.glb";
      const asset = JSON.parse(document.getElementById("data").textContent).asset;
      const body = Uint8Array.from(atob(asset), (x) => x.charCodeAt(0));
      link.href = URL.createObjectURL(new Blob([body], { type: "model/gltf-binary" }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      return;
    }
    parent.postMessage({ action: "go", dest }, origin);
  });
}
