// Narrow opt-in cache for local studio scenes. An unknown dependency forces a render.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const digest = data => createHash("sha256").update(data).digest("hex");
const fileHash = async file => digest(await fs.readFile(file));
const presets = new Set(["studio_soft", "studio_3point", "product_dark_rim", "arch_overcast",
  "clear_day_sky", "golden_hour_sky", "sky"]);

export function dependencies(source) {
  const imports = [];
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const input = line.match(/^\w+\s*=\s*import\(\s*"([^"]+\.glb)"(?:\s*,\s*as\s*=\s*"\w+")?\s*\)(?:\s*\|\s*(?:move|scale|rot)\([-+0-9., ]+\))*$/);
    if (input) {
      imports.push(input[1]);
      continue;
    }
    // Only known self-contained commands. External maps and custom environments are uncached.
    if (!/^(?:\w+\s*=\s*studio_cyclorama|camera|render|env|area_light)\(/.test(line)) return null;
    if (/[;/'\\]/.test(line) || /\b(?:import|load|map|texture|include|image|hdri)\b/.test(line)) return null;
    if (line.startsWith("env(") && !presets.has(line.match(/^env\("([^"]+)"/)?.[1])) return null;
    for (const [,token] of line.matchAll(/"([^"]*)"/g)) if (!/^\w+$/.test(token)) return null;
  }
  return imports.length ? imports : null;
}

async function rendererId(bin) {
  const dirs = bin.includes(path.sep) ? [""] : (process.env.PATH || "").split(path.delimiter);
  for (const dir of dirs) {
    const file = path.resolve(dir, bin);
    try {
      await fs.access(file, fs.constants.X_OK);
      return [await fileHash(file), process.platform, process.arch, os.release(), os.cpus()[0]?.model];
    } catch { /* continue PATH search */ }
  }
  return null;
}

export async function renderKey(dir, args, renderer) {
  if (!renderer) return null;
  const hashes = [];
  let inputs;
  if (args[0] === "render") inputs = [args[1]];
  else {
    const text = await fs.readFile(path.resolve(dir, args[1]), "utf8");
    hashes.push(digest(text));
    inputs = dependencies(text);
    if (!inputs) return null;
  }
  for (const filename of inputs) {
    // Only cache standalone GLBs. An external image or buffer can change independently.
    const buf = await fs.readFile(path.resolve(dir, filename));
    if (buf.toString("ascii", 0, 4) !== "glTF") return null;
    const model = JSON.parse(buf.toString("utf8", 20, 20 + buf.readUInt32LE(12)));
    if ([...model.images || [], ...model.buffers || []].some(x => x.uri)) return null;
    hashes.push(digest(buf));
  }
  return digest(JSON.stringify(["jolteon-gpu-v1",renderer,args,hashes]));
}

export async function renderCache(dir, bin, reuse) {
  const render = await rendererId(bin);
  const previous = reuse ? await fs.readFile(path.join(dir,"checks","produce.json"),"utf8")
    .then(JSON.parse).catch(() => null) : null;
  const entries = Object.create(null);
  return {
    entries,
    async check(name, args, png, log, draw) {
      const key = await renderKey(dir, args, render).catch(() => null);
      const hit = previous?.renderProof?.[name];
      if (key && hit?.key === key && hit.png === await fileHash(png).catch(() => null) &&
          hit.log === await fileHash(log).catch(() => null)) {
        entries[name] = hit;
        return true;
      }
      await draw();
      if (key) {
        if (key !== await renderKey(dir,args,render)) throw Error("Scene changed during render: " + name);
        entries[name] = {key, png:await fileHash(png), log:await fileHash(log)};
      }
      return false;
    }
  };
}
