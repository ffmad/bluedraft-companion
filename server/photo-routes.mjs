import { RecognitionError } from "./visual-encoder.mjs";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";

const inflate = promisify(gunzip);
const limit = 32 * 1024 * 1024;

// Keep the request contract identical on a remote link. Bound both the
// incoming stream (including chunked uploads) and decompressed JSON.
export async function readPhotoBody(req, readBody) {
  const encoding = req.headers["content-encoding"]?.trim().toLowerCase();
  if (!encoding || encoding === "identity") return readBody(req, limit);
  if (encoding !== "gzip") throw new RecognitionError("Use JSON or gzip.", 415);
  const check = (n) => {
    if (n > limit) throw new RecognitionError("Choose fewer or smaller photos.", 413);
  };
  check(Number(req.headers["content-length"]));
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    check((size += chunk.length));
    chunks.push(chunk);
  }
  try {
    return (await inflate(Buffer.concat(chunks), { maxOutputLength: limit })).toString("utf8");
  } catch (error) {
    if (error?.code === "ERR_BUFFER_TOO_LARGE")
      throw new RecognitionError("Choose fewer or smaller photos.", 413);
    throw new RecognitionError("Invalid compressed photo request.", 400);
  }
}

// Reuse the workbench host/origin checks. No operation accepts a
// filesystem path. Don't cache responses with private previews.
export function photoRoutes(service, readBody, transfer) {
  let active = 0;
  return async function handle(req, res, pathname) {
    const reply = (code, data) => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.end(JSON.stringify({ status: code, result: data }) + "\n");
        return;
      }
      res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
      });
      res.end(JSON.stringify(data));
    };
    if (req.method !== "POST") return reply(405, { error: "Use POST." });
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || ""))
      return reply(415, { error: "Send a JSON photo request." });
    if (active >= 3) return reply(429, { error: "Please wait for another photo comparison to finish." });
    active++;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once("close", cancel);
    try {
      const body = JSON.parse(await readPhotoBody(req, readBody));
      if (!body || typeof body !== "object" || Array.isArray(body))
        return reply(400, { error: "Invalid photo request." });
      const onSubject =
        req.headers.accept === "application/x-ndjson"
          ? (subject) => {
              if (res.destroyed || res.headersSent) return;
              if (transfer && req.headers["x-study-transfer"] === "cutout-v1") {
                const key = transfer.offer(body);
                if (key) res.setHeader("X-Study-Transfer", key);
              }
              res.writeHead(200, {
                "Content-Type": "application/x-ndjson",
                "Cache-Control": "private, no-store",
                "X-Accel-Buffering": "no",
              });
              res.write(JSON.stringify({ subject }) + "\n");
            }
          : undefined;
      const result =
        pathname === "/api/brain/photo-library"
          ? await service.library(body, { signal: controller.signal })
          : pathname === "/api/brain/photo-context"
            ? service.study(body)
            : pathname === "/api/brain/isolate"
              ? await service.isolate(body)
              : pathname === "/api/brain/recognize"
                ? await service.recognize(body, { signal: controller.signal, desk: true, onSubject })
                : await service.patterns(body);
      reply(200, result);
    } catch (e) {
      if (e instanceof RecognitionError) return reply(e.status, { error: e.message });
      if (e?.code === "PATTERN_CONFLICT") return reply(409, { error: e.message });
      if (e?.status === 413) return reply(413, { error: "Choose fewer or smaller photos." });
      if (e?.code === "ERR_SQLITE_ERROR")
        return reply(503, { error: "The local Brain could not complete this operation." });
      reply(400, { error: "Invalid photo request or inaccessible reference. Check the scope and retry." });
    } finally {
      active--;
      res.removeListener("close", cancel);
    }
  };
}
