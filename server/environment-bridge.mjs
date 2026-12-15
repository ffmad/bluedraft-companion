// Private bounded frame mailbox for the offline WebGPU pass. CDP carries
// commands only. The ephemeral server never resolves URLs to filesystem paths.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const header = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
function isImage(buf, w, h) {
  return (
    buf.length >= 45 &&
    buf.subarray(0, 16).equals(header) &&
    buf.readUInt32BE(16) === w &&
    buf.readUInt32BE(20) === h &&
    buf.toString("ascii", buf.length - 8, buf.length - 4) === "IEND"
  );
}

export async function openBridge(w, h, limit = 1) {
  const prefix = "/" + randomBytes(24).toString("hex") + "/";
  const active = new Map();
  let origin,
    sequence = 0;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const fail = (status) => res.writeHead(status, { Connection: "close" }).end();
    const { url, headers, method } = req;
    if (
      !origin ||
      "http://" + headers.host !== origin ||
      !url.startsWith(prefix) ||
      (headers.origin && headers.origin !== origin) ||
      ![undefined, "none", "same-origin"].includes(headers["sec-fetch-site"])
    )
      return fail(404);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (method === "GET" && url === prefix) {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; connect-src 'self'; img-src 'self' blob: data:; script-src 'wasm-unsafe-eval'; frame-ancestors 'none'",
      );
      res.setHeader("Content-Type", "text/html");
      return res.end("<!doctype html><title>Local environment</title><link rel=icon href=data:,>");
    }
    const slot = active.get(url.slice(prefix.length).split("/", 1)[0] + "/");
    if (!slot || !url.startsWith(prefix + slot.path)) return fail(404);
    const part = url.slice(prefix.length + slot.path.length);
    if (method === "GET" && (part === "rgb" || part === "z")) {
      const buf = slot[part];
      res.setHeader("Content-Type", part === "rgb" ? "image/png" : "application/octet-stream");
      res.setHeader("Content-Length", buf.length);
      return res.end(buf);
    }
    if (
      method !== "POST" ||
      part !== "out" ||
      headers.origin !== origin ||
      headers["content-type"] !== "image/png" ||
      slot.posting
    )
      return fail(403);
    const length = Number(headers["content-length"]);
    if (!Number.isSafeInteger(length) || length < 45 || length > w * h * 5 + 65536) return fail(413);
    slot.posting = true;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const png = Buffer.concat(chunks);
      if (slot !== active.get(slot.path) || png.length !== length || !isImage(png, w, h)) return fail(400);
      slot.out = png;
      res.writeHead(204).end();
    } catch {
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  const url = origin + prefix;
  return {
    url,
    async navigate(tab) {
      await tab.send("Page.enable");
      const result = await tab.send("Page.navigate", { url });
      if (result?.errorText) throw Error(result.errorText);
      for (let i = 0; i < 150; i++) {
        const href = await tab.evalJs("document.readyState !== 'loading' && location.href").catch(() => null);
        if (href === url) return;
        await delay(30);
      }
      throw Error("Local weather page unavailable");
    },
    async exchange(rgb, z, invoke) {
      if (active.size >= limit) throw Error("Weather frame already pending");
      if (!isImage(rgb, w, h) || z.length !== 2 * w * h) throw Error("Mismatched weather inputs");
      const slot = { path: ++sequence + "/", rgb, z };
      active.set(slot.path, slot);
      try {
        await invoke(slot.path);
        if (!slot.out) throw Error("Missing weather frame");
        return slot.out;
      } finally {
        active.delete(slot.path);
      }
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

// Serialized as a function, without capturing node-side dependencies.
export async function finishInBrowser(path, frame) {
  const read = async (name) => {
    const res = await fetch(path + name);
    if (!res.ok) throw Error("Missing " + name + " plate");
    return name === "rgb" ? res.blob() : res.arrayBuffer();
  };
  const [photo, depth] = await Promise.all([read("rgb"), read("z")]);
  const body = await window.airFilm.draw(frame, photo, depth);
  const result = await fetch(path + "out", { method: "POST", body });
  if (!result.ok) throw Error("Weather frame rejected " + result.status);
  return true;
}

// Mount the renderer while the local compositor initializes. Pending
// entries contain only frame requests and checksums, never pixel buffers.
// The real stage still applies backpressure once it has opened.
export function connectFinisher(opening, limit = 32) {
  let stage, failure;
  const ready = Promise.resolve(opening).then(
    (value) => {
      stage = value;
    },
    (err) => {
      failure = err;
    },
  );
  const waiting = [];
  async function flush() {
    await ready;
    if (failure) throw failure;
    // There is a single submitter. Never retry an entry after a failed send.
    try {
      while (waiting.length) await stage.submit(...waiting.shift());
    } catch (error) {
      waiting.length = 0;
      failure = error;
      throw error;
    }
  }
  return {
    async submit(frame, response) {
      if (failure) throw failure;
      waiting.push([frame, response]);
      if (stage || waiting.length >= limit) await flush();
    },
    async close() {
      // A renderer can fail even before the first image. In that case we
      // still own the browser, including a launch that has not yet resolved.
      let result;
      try {
        await flush();
      } finally {
        if (stage) result = await stage.close();
      }
      return result;
    },
  };
}
