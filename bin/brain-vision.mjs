import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { hash } from "../packages/design-brain/embedding.mjs";
import { rememberSetup } from "../server/vision-route.mjs";
import { createPhotoEncoder, dimension, featureSpace } from "../server/visual-encoder.mjs";

const run = promisify(execFile);

// Explicit one-time local setup. An incoming photo request cannot invoke a
// compiler or select an executable. The service just reads its configured path.
export async function setupVision(root = path.join(os.homedir(), ".bluedraft", "models", "vision")) {
  if (process.platform !== "darwin")
    throw Error("This encoder needs a macOS host with Apple Vision and Swift.");
  const src = fileURLToPath(new URL("../native/bd-vision-encode.swift", import.meta.url));
  const dest = path.join(root, "bd-vision-encode");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(root)).isDirectory()) throw Error("Expected a real helper directory.");
  const tmp = dest + "." + randomUUID();
  try {
    await run("/usr/bin/xcrun", ["swiftc", "-O", src, "-o", tmp], { timeout: 180000 });
    const { stdout } = await run(tmp, ["--info"], { timeout: 10000 });
    const info = JSON.parse(stdout);
    if (
      !info.ok ||
      info.space !== featureSpace ||
      info.dimensions !== dimension ||
      info.dtype !== "float32le"
    ) {
      throw Error("Unexpected photo encoder version.");
    }
    await fs.chmod(tmp, 0o700);
    // Exercise both Vision requests on a 128px grey calibration target before
    // replacing an existing encoder. Never probe a user's own photo at setup.
    const encoder = createPhotoEncoder({ binary: tmp, timeoutMs: 30_000 });
    try {
      await encoder.encode(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAAAAADmVT4XAAAAbElEQVR42u3WMREAIAwEwdjAvzGkIIIwAbJXf7HlxywuAAAAAAAAAK4HjM0AAAAAAAAAAAAA/gNk7wEAAAAAAAAA3gP4hAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/QCnAwAAAAAAACgHLJB8GgoFZc8JAAAAAElFTkSuQmCC", "base64"), {
        foreground: true, raster: false,
      });
    } finally {
      encoder.close();
    }
    await fs.rename(tmp, dest);
    const calibrated = rememberSetup(dest);
    return { installed: dest, calibrated, model: info.model, space: info.space, sha256: hash(await fs.readFile(dest)) };
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function photoArguments(args) {
  const { readPhoto } = await import("../server/visual-encoder.mjs");
  const photos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--photo") {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw Error("Missing --photo path");
      photos.push({ file: args[++i] });
    } else if (args[i] === "--ref") {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw Error("Missing --ref name");
      photos.push({ reference: args[++i] });
    } else if (args[i] === "--angle") {
      if (!photos.length || photos.at(-1).view || !args[i + 1] || args[i + 1].startsWith("--"))
        throw Error("Put --angle <view> after its --photo or --ref.");
      photos.at(-1).view = args[++i];
    }
  }
  if (!photos.length || photos.length > 4)
    throw Error("Use one to four --photo <file> or --asset <id> --ref <name> arguments.");
  const images = [];
  for (const p of photos) {
    if (p.file) {
      const bytes = await readPhoto(path.resolve(p.file));
      const mime = bytes[0] === 137 ? "png" : bytes[0] === 255 ? "jpeg" : bytes[0] === 82 ? "webp" : "heic";
      images.push({ view: p.view, dataUrl: "data:image/" + mime + ";base64," + bytes.toString("base64") });
    } else images.push(p);
  }
  return images;
}

export function requiredFlags(args) {
  const terms = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--require") continue;
    const value = args[++i];
    const parts = value
      ?.split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (!parts?.length || value.startsWith("--")) throw Error("Expected terms after --require");
    terms.push(...parts);
  }
  return terms.length ? terms : undefined;
}

export async function recognizeFlags(provider, args, flag) {
  const images = await photoArguments(args);
  const shapeCue = flag(args, "--shape");
  const index = flag(args, "--shape-view");
  if (
    (args.includes("--shape") && !["outline", "opening"].includes(shapeCue)) ||
    (args.includes("--shape-view") &&
      (!shapeCue || !index || !/^[1-4]$/.test(index) || +index > images.length))
  )
    throw Error("Use --shape outline or --shape opening and an optional --shape-view starting at 1.");
  return provider.photos.recognize({
    ...(shapeCue ? { shapeCue, shapeInput: index ? Number(index) - 1 : 0 } : {}),
    scope: flag(args, "--scope") || "live",
    images,
    ...(args.includes("--suggest-outline") ? { suggestOutline: true } : {}),
    ...(args.includes("--compare-subjects") ? { compareSubjects: true } : {}),
    ...(args.includes("--reduce-background") ? { reduceBackground: true } : {}),
    spaceProject: flag(args, "--space"),
    assetId: flag(args, "--asset"),
    objective: flag(args, "--objective") || undefined,
    query: flag(args, "--query"),
    requiredTerms: requiredFlags(args),
    discover: args.includes("--no-discover") ? false : args.includes("--discover") ? true : undefined,
  });
}
