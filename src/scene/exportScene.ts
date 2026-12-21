import { BufferAttribute, Object3D, Mesh, BufferGeometry, Vector3, Scene } from "three";
import { GLTFExporter, type GLTFWriter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { bakeMotion } from "./motionData";
import { frameRange, type Reel } from "./timeline";
import { type SceneStage } from "./stage";
import { download, basename } from "./output";

// GLTFExporter has an afterParse plugin hook but its public TS declarations
// omit these internal writer members. Isolate that dependency here. The tests
// check emitted channels directly, including the camera lens extension.
type AttributeWriter = GLTFWriter & {
  processAccessor: (buffer: BufferAttribute) => number;
  nodeMap: Map<Object3D, number>;
  json: { nodes: { camera?: number }[]; animations?: unknown[]; cameras?: { name?: string }[] };
};
export function motionPlugin(writer: GLTFWriter, baked: Awaited<ReturnType<typeof bakeMotion>>) {
  const data = writer as AttributeWriter;
  const strip = (_: unknown, x: Record<string, unknown>) => {
    const original = x.extras as Record<string, unknown> | undefined;
    delete x.extras;
    if (!original) return;
    const clean: Record<string, unknown> = {};
    for (const key of ["partId", "bluedraftPartId", "socketId", "rigNodeId"]) {
      const id = original[key];
      if (typeof id === "string" && /^[A-Za-z0-9_-]{1,96}$/.test(id)) clean[key] = id;
    }
    if (Array.isArray(original.targetNames) && original.targetNames.every(
        n => typeof n === "string" && /^[\w .-]{1,96}$/.test(n))) clean.targetNames = original.targetNames;
    if (Object.keys(clean).length) x.extras = clean;
  };
  return {
    writeNode: strip,
    writeMesh: strip,
    writeMaterialAsync: async (o: unknown, m: Record<string, unknown>) => strip(o, m),
    afterParse() {
      // A static arrangement is a valid GLB. Don't manufacture dummy tracks.
      if (!baked.tracks.length) return;
      const input = data.processAccessor(new BufferAttribute(baked.times, 1));
      const samplers: { input: number; output: number; interpolation: string }[] = [],
        channels: unknown[] = [];
      for (const track of baked.tracks) {
        const node = data.nodeMap.get(track.node);
        if (node === undefined) throw Error("An animated object could not be exported.");
        const output = data.processAccessor(
          new BufferAttribute(track.values, track.property === "weights" ? 1 : track.size),
        );
        const sampler = samplers.length;
        samplers.push({ input, output, interpolation: "LINEAR" });
        if (track.property === "yfov") {
          const camera = data.json.nodes[node]?.camera;
          if (camera == null) throw Error("The animated camera could not be exported.");
          // Standard optional KHR_animation_pointer. Core-only viewers
          // retain a fully animated camera at its initial field of view.
          data.extensionsUsed.KHR_animation_pointer = true;
          channels.push({
            sampler,
            target: {
              path: "pointer",
              extensions: { KHR_animation_pointer: { pointer: "/cameras/" + camera + "/perspective/yfov" } },
            },
          });
        } else channels.push({ sampler, target: { node, path: track.property } });
      }
      if (data.json.cameras?.length) data.json.cameras.at(-1)!.name = "Scene camera";
      data.json.animations = [{ name: "Storyboard", samplers, channels }];
    },
  };
}
// Camera-ready glTFs sometimes use 8-bit quantized normals. Normalize in
// floating point on an export-only geometry; writing the result back to
// the same 8-bit storage can still leave a vector outside tolerance.
function prepareAttributes(root: Object3D) {
  const saved = new Map<Mesh, BufferGeometry>(),
    revised = new Map<BufferGeometry, BufferGeometry>();
  const v = new Vector3();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry;
    if (!revised.has(g)) {
      const n = g.getAttribute("normal");
      revised.set(g, g);
      if (!n) return;
      for (let i = 0; i < n.count; i++) {
        if (Math.abs(v.fromBufferAttribute(n, i).length() - 1) <= 0.00045) continue;
        const safe = g.clone();
        const vals = new Float32Array(n.count * 3);
        for (let j = 0; j < n.count; j++) {
          v.fromBufferAttribute(n, j);
          if (!v.lengthSq()) v.set(1, 0, 0);
          v.normalize().toArray(vals, j * 3);
        }
        safe.setAttribute("normal", new BufferAttribute(vals, 3));
        revised.set(g, safe);
        break;
      }
    }
    if (revised.get(g) !== g) {
      saved.set(mesh, g);
      mesh.geometry = revised.get(g)!;
    }
  });
  return () => {
    for (const [mesh, g] of saved) mesh.geometry = g;
    for (const [g, safe] of revised) if (g !== safe) safe.dispose();
  };
}
export async function exportScene(
  stage: SceneStage,
  reel: Reel,
  signal: AbortSignal,
  progress: (p: number) => void,
) {
  const baked = await bakeMotion(stage, reel, signal, progress);
  // glTF carries the first visible framebuffer. Motion of the display
  // assembly is animated, framebuffer changes are part of the movie only.
  for (const actor of stage.items) actor.screens?.draw(reel, frameRange(reel)[0]);
  const exporter = new GLTFExporter();
  exporter.register((writer) => motionPlugin(writer, baked));
  signal.throwIfAborted();
  progress(0.79);
  // Use the existing node identities; scene lighting, grid, selection guides
  // and editor UI must never be part of a portable model.
  const scene = new Scene();
  const world = stage.objects;
  const old = world.parent;
  scene.name = "Bluedraft";
  const release = prepareAttributes(world);
  try {
    scene.add(world, baked.lens);
    const bytes = await exporter.parseAsync(scene, {
      binary: true,
      trs: true,
      onlyVisible: false,
      includeCustomExtensions: false,
    });
    signal.throwIfAborted();
    if (!(bytes instanceof ArrayBuffer)) throw Error("The GLB export was incomplete.");
    progress(1);
    download(new Blob([bytes], { type: "model/gltf-binary" }), basename(reel.title) + ".glb");
  } finally {
    release();
    scene.remove(world);
    old?.add(world);
  }
}
