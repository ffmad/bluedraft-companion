// Local frame extraction, Metal/CPU patch descriptor adapter, and outline serialization
// for BlueDraft Brain-First capture understanding (offline, zero network calls).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { photoPrint } from "@bluedraft/brain/photo-print.mjs";
import { cropPrint } from "@bluedraft/brain/component-crop.mjs";
import { sharp } from "./structure.mjs";
import { openDescriptorAdapter, digest } from "./component-depth.mjs";
import { cpuFeatures } from "./component-cpu.mjs";

const exec = promisify(execFile);
const MAGIC = "BDVIEW1\n";
const PIPE_LIMIT = 8 * 1024 * 1024;

export async function privateOrbit(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bluedraft-brain-cap-"));
  try {
    return await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

export async function clipDigest(file) {
  const h = createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest("hex");
}

export function subjectPoint(frame, seed) {
  const x = Math.min(frame.width - 1, Math.max(0, Math.round(seed[0] * (frame.width - 1))));
  const y = Math.min(frame.height - 1, Math.max(0, Math.round(seed[1] * (frame.height - 1))));
  return [x, y];
}

export async function readFrame(bytes) {
  const im = sharp(bytes, { failOn: "warning", limitInputPixels: 16_777_216 });
  const { width, height, pages, orientation, hasAlpha } = await im.metadata();
  if (!width || !height || orientation > 1 || pages > 1 || hasAlpha || Math.max(width, height) > 4096) {
    throw Error("Expected one upright opaque image");
  }
  const rgb = await im.clone().toColourspace("srgb").raw().toBuffer();
  return { width, height, bytes, rgb, rgbHash: digest(rgb), source: digest(bytes) };
}

export async function fingerprint(frame) {
  const { rgb, rgbHash, width, height } = frame;
  const small = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .resize(96, 96, { fit: "fill" })
    .raw()
    .toBuffer();
  const print = photoPrint(small, width, height);
  if (!print) throw Error("Too little image structure");
  return { rgb: rgbHash, print, crop: cropPrint(small) };
}

export async function openBrainEncoder(backend = "auto") {
  if (!["auto", "cpu", "metal"].includes(backend)) throw Error("Unknown local encoder");
  const device = backend === "cpu" ? null : await openDescriptorAdapter();
  if (backend === "metal" && !device) throw Error("Metal patch descriptors unavailable");
  return {
    solver: device?.solver ?? digest("opponent-barrier-gradient-1"),
    backend: device ? "metal" : "cpu",
    close: () => device?.close(),
    async describe(frame, depth = true) {
      const { width, height, bytes, rgb, source } = frame;
      if (!device) return cpuFeatures(rgb, width, height);
      return privateOrbit(async (root) => {
        const p = path.join(root, "source.png");
        const z = path.join(root, "depth");
        await fs.writeFile(p, bytes, { flag: "wx", mode: 0o600 });
        const features = await device.infer(p, depth ? z : undefined);
        if (features.digest !== source) throw Error("Descriptor source changed");
        return { ...features, dpt: depth ? await fs.readFile(z) : undefined };
      });
    },
  };
}

// Extract frame 0 (+ optional later checkpoints) via `bluedraft spatial video-first-frame`
// when available, falling back cleanly to `ffmpeg` frame-0 extraction on older CLI binaries.
export async function extractFirstFrame(primary, seed = null, checkpoints = false, { useFfmpegOnly = false } = {}) {
  const bin = process.env.BLUEDRAFT_BIN || "bluedraft";
  return privateOrbit(async (root) => {
    const output = path.join(root, "first.png");
    const file = path.join(root, "standard.png");
    const decodeWithFfmpeg = async () => {
      await exec("ffmpeg", ["-v", "error", "-y", "-i", primary, "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", output], {
        timeout: 30000,
      });
      const bytes = await fs.readFile(output);
      const norm = await sharp(bytes).rotate().removeAlpha().toColourspace("srgb").png({ compressionLevel: 1 }).toBuffer();
      const frame = await readFrame(norm);
      frame.checkpoints = [];
      frame.nativeFirstFrame = false;
      return frame;
    };
    if (useFfmpegOnly) return decodeWithFfmpeg();

    const args = ["spatial", "video-first-frame", primary, "--out", output];
    if (seed) args.push("--object-seed", seed.join(","), "--outline", file);
    if (checkpoints) args.push("--checkpoints");

    let data = null;
    try {
      const { stdout } = await exec(bin, args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
      data = JSON.parse(stdout);
    } catch (err) {
      const unsupported =
        err?.code === "ENOENT" ||
        /unrecognized subcommand|unexpected argument|unknown command/i.test(err?.stderr || err?.message || "");
      if (!unsupported) throw err;
      // Fallback for bluedraft 0.10.2 without `video-first-frame`: decode frame 0 cleanly via ffmpeg
      return decodeWithFfmpeg();
    }

    const frame = await readFrame(await fs.readFile(output));
    if (
      data?.schema !== "bluedraft.video-first-frame.v1" ||
      data.frame !== 0 ||
      data.width !== frame.width ||
      data.height !== frame.height ||
      data.rgb8_sha256 !== frame.rgbHash
    ) {
      throw Error("The decoder changed the input frame");
    }
    frame.nativeFirstFrame = true;
    if (seed) {
      const { data: mask, info } = await sharp(file, { limitInputPixels: 1280 ** 2 })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      if (info.width !== frame.width || info.height !== frame.height || data.outline_sha256 !== digest(mask) || !mask.every((v) => !v || v === 255)) {
        throw Error("Invalid tap outline");
      }
      const [x, y] = subjectPoint(frame, seed);
      if (mask[y * frame.width + x] === 255) frame.standard = mask;
    }
    if (checkpoints) {
      if (!Array.isArray(data.checkpoints) || data.checkpoints.length > 3) {
        throw Error("Current build does not support later views");
      }
      frame.checkpoints = [];
      let last = 0;
      for (const entry of data.checkpoints) {
        const index = entry.frame;
        if (!Number.isSafeInteger(index) || index <= last || index >= 360 || !Number.isSafeInteger(entry.time_ms) || entry.time_ms < 0) {
          throw Error("Invalid checkpoint");
        }
        const view = await readFrame(await fs.readFile(`${output}.${index}.png`));
        if (view.rgbHash !== entry.rgb8_sha256 || view.width !== frame.width || view.height !== frame.height) {
          throw Error("The recording changed between views");
        }
        last = index;
        if (frame.rgbHash !== view.rgbHash && !frame.checkpoints.some((x) => x.rgbHash === view.rgbHash)) {
          frame.checkpoints.push({ ...view, index, ms: entry.time_ms });
        }
      }
    }
    return frame;
  });
}

async function maskBytes(frame, mask) {
  const { width, height } = frame;
  if (mask.length !== width * height || !mask.every((v) => v === 0 || v === 255)) {
    throw Error("Invalid outline");
  }
  return sharp(mask, { raw: { width, height, channels: 1 } }).toColourspace("b-w").png().toBuffer();
}

export async function saveOutline(folder, frame, choice) {
  if (digest(choice.mask) !== choice.hash) throw Error("Outline changed");
  const output = path.join(folder, "mask.png");
  const meta = {
    schema: "bluedraft.object-mask.v1",
    frame: 0,
    width: frame.width,
    height: frame.height,
    rgb8_sha256: frame.rgbHash,
    mask8_sha256: choice.hash,
  };
  const options = { flag: "wx", mode: 0o600 };
  await fs.writeFile(output, await maskBytes(frame, choice.mask), options);
  await fs.writeFile(`${output}.json`, JSON.stringify(meta), options);
  return output;
}

export async function runCheckedOutlines(args, propose) {
  const bad = () => {
    throw Error("Invalid local outline request");
  };
  if (args[0] !== "reconstruct-video" || !args.includes("--object-mask") || typeof propose !== "function") bad();
  const job = spawn(process.env.BLUEDRAFT_BIN || "bluedraft", ["spatial", ...args, "--check-outlines"], {
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 180000,
    killSignal: "SIGKILL",
  });
  let stderr = "";
  job.stderr.on("data", (s) => {
    if (stderr.length < 16384) stderr += s.toString("utf8");
  });
  const exit = once(job, "close").catch(() => [-1]);
  job.stdin.on("error", () => {
    job.kill("SIGKILL");
  });
  const send = (bytes) =>
    new Promise((accept, reject) => {
      job.stdin.write(bytes, (err) => (err ? reject(err) : accept()));
    });
  try {
    await send(Buffer.from(MAGIC));
    let buf = Buffer.alloc(0);
    let final = false;
    let header = null;
    let expected = 0;
    const seen = new Set();
    for await (const chunk of job.stdout) {
      if (buf.length + chunk.length > PIPE_LIMIT) bad();
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (!final && buf.length) {
        if (!header) {
          if (buf[0] === 123) {
            final = true;
            break;
          }
          const end = buf.indexOf(10);
          if (end < 0) {
            if (buf.length > 192) bad();
            break;
          }
          if (end > 192) bad();
          const line = buf.subarray(0, end + 1);
          const values = /^BDVIEW1 ([1-9]\d{0,3}) ([1-9]\d{0,3}) ([1-9]\d{0,3}) ([a-f0-9]{64}) ([a-f0-9]{64})\n$/.exec(
            line.toString("latin1"),
          );
          if (!values) bad();
          const [, idx, w, h, rgbHash, maskHash] = values;
          const index = Number(idx);
          const width = Number(w);
          const height = Number(h);
          if (index >= 360 || width > 1280 || height > 1280 || seen.size >= 16 || seen.has(index)) bad();
          seen.add(index);
          header = { index, width, height, rgbHash, maskHash, token: digest(line) };
          expected = width * height;
          buf = buf.subarray(end + 1);
        }
        if (buf.length < 4 * expected) break;
        const rgb = buf.subarray(0, 3 * expected);
        const mask = buf.subarray(3 * expected, 4 * expected);
        if (digest(rgb) !== header.rgbHash || digest(mask) !== header.maskHash || !mask.every((v) => v === 0 || v === 255)) {
          bad();
        }
        const token = header.token;
        const out = await propose({ ...header, rgb, mask });
        if (out != null && (!(out instanceof Uint8Array) || out.length !== expected || !out.every((v) => v === 0 || v === 255))) {
          bad();
        }
        await send(Buffer.concat([Buffer.from(token), Buffer.of(out ? 1 : 0), out ?? Buffer.alloc(0)]));
        header = null;
        buf = buf.subarray(4 * expected);
      }
    }
    if (header || (buf.length && !final)) bad();
    const result = final ? JSON.parse(buf.toString("utf8")) : null;
    if ((await exit)[0] !== 0 || !result?.status) bad();
  } catch {
    job.kill("SIGKILL");
    await exit;
    throw Object.assign(Error("Outline check failed"), { stderr });
  }
}
