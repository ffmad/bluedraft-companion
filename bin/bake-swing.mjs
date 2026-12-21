#!/usr/bin/env node
// Bake standard glTF channels directly into a copy of a self-contained assembly.
// The loader for the physics pass never fetches images or external resources.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Texture } from "three";
import R from "@dimforge/rapier3d-compat";
import { appendSwing } from "../packages/simulation/swingClip.ts";
import { fittedMounts, simulateSwing } from "../packages/simulation/hanging.ts";
export async function bakeSwing(bytes, target, attach = false) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(bytes);
  const loader = new GLTFLoader();
  loader.register((parser) => ({ name: "local-physics", loadTexture: () => Promise.resolve(new Texture()) }));
  const { scene, parser } = await loader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    "",
  );
  const mounts = fittedMounts(scene);
  if (!mounts.length) throw Error("No fitted hanging nodes. Supply attachment and pivot_mm metadata.");
  if (target && !mounts.some((m) => m.id === target))
    throw Error("Unknown mount. Choose " + mounts.map((m) => m.id).join(", "));
  if (attach && !target) throw Error("Choose the mount to attach.");
  await R.init();
  const motion = simulateSwing(R, scene, mounts, { target, attach: attach ? target : undefined });
  const clip = appendSwing(doc, motion, (n) => parser.associations.get(n)?.nodes, attach);
  const binary = await io.writeBinary(doc);
  return {
    binary,
    summary: {
      clip: clip.getName(),
      seconds: motion.duration,
      fps: motion.fps,
      moving: mounts.map((m) => m.id),
      contacts: motion.contacts,
      impacts: motion.impacts,
      maxJointErrorMm: motion.maxJointErrorMm,
    },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [src, dest, target, action] = process.argv.slice(2);
  if (!src || !dest || !dest.endsWith(".glb") || (action && action !== "attach"))
    throw Error("Usage: node bin/bake-swing.mjs fitted.glb new.glb [node-name [attach]]");
  const { binary, summary } = await bakeSwing(await readFile(src), target, action === "attach");
  await writeFile(dest, binary, { flag: "wx" });
  console.log(JSON.stringify(summary));
}
