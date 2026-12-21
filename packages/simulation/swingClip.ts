import type { Document } from "@gltf-transform/core";
import type { Object3D } from "three";
import { exportKeys, type Swing } from "./hanging.ts";

/** Preserve material groups, extras, other clips, and vertex data of a fitted
 * assembly. Never infer bindings by Three's sanitized/duplicate names. */
export function appendSwing(
  doc: Document,
  motion: Swing,
  indexOf: (node: Object3D) => number | undefined,
  attach = false,
) {
  const clip = doc.createAnimation(attach ? "Attach and settle" : "Swing and settle");
  const root = doc.getRoot(),
    buf = root.listBuffers()[0];
  const keys = exportKeys(motion);
  const time = doc.createAccessor().setType("SCALAR").setArray(new Float32Array(keys.times)).setBuffer(buf);
  for (const { mount, samples } of keys.tracks) {
    const id = indexOf(mount.node),
      node = id == null ? undefined : root.listNodes()[id];
    if (!node) throw Error("Missing glTF node binding: " + mount.id);
    for (const path of ["translation", "rotation"] as const) {
      const data = samples.flatMap((s) => (path === "rotation" ? s.rotation : s.position).toArray());
      const values = doc
        .createAccessor()
        .setType(path === "rotation" ? "VEC4" : "VEC3")
        .setArray(new Float32Array(data))
        .setBuffer(buf);
      const sampler = doc.createAnimationSampler().setInput(time).setOutput(values).setInterpolation("LINEAR");
      clip
        .addSampler(sampler)
        .addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
    }
  }
  return clip;
}
