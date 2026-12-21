import { WebIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { appendSwing } from "../../packages/simulation/swingClip.ts";
import { fittedSource } from "../scene/library";
import {
  AnimationClip,
  Scene,
  type Object3D,
  type Mesh,
  QuaternionKeyframeTrack,
  VectorKeyframeTrack,
  type KeyframeTrack,
} from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { material } from "../mechanics/export";
import { download, basename } from "../scene/output";
import { exportKeys, type Swing } from "../../packages/simulation/hanging.ts";
export async function downloadSwing(
  root: Object3D,
  swing: Swing,
  title: string,
  fitted?: Object3D,
  pins: Object3D[] = [],
) {
  const source = fitted && fittedSource.get(fitted);
  if (source) {
    const io = new WebIO().registerExtensions(ALL_EXTENSIONS);
    const doc = await io.readBinary(new Uint8Array(source.bytes));
    // Put changed poses on this clip only. Leave authored transforms and
    // the other animation channels intact for consumers of the fitted asset.
    const moved = pins.map((node) => ({
      mount: { node, id: node.name, anchor: node.position },
      center: node.position,
      samples: swing.tracks[0].samples.map(() => ({ position: node.position, rotation: node.quaternion })),
    }));
    appendSwing(doc, { ...swing, tracks: [...swing.tracks, ...moved] }, (n) => source.indices.get(n), swing.entry > 0);
    const binary = await io.writeBinary(doc);
    download(new Blob([new Uint8Array(binary)], { type: "model/gltf-binary" }), basename(title) + "-swing.glb");
    return;
  }
  const out = new Scene(),
    model = clone(root);
  out.add(model);
  const tracks: KeyframeTrack[] = [];
  const keys = exportKeys(swing);
  const bindings = new Map(keys.tracks.map((t) => [t.mount.node, t.samples]));
  function prepare(a: Object3D, b: Object3D) {
    const samples = bindings.get(a);
    if (samples) {
      const t = keys.times;
      b.position.copy(samples[0].position);
      b.quaternion.copy(samples[0].rotation);
      tracks.push(
        new VectorKeyframeTrack(
          b.uuid + ".position",
          t,
          samples.flatMap((s) => s.position.toArray()),
        ),
        new QuaternionKeyframeTrack(
          b.uuid + ".quaternion",
          t,
          samples.flatMap((s) => s.rotation.toArray()),
        ),
      );
    }
    if ((b as Mesh).isMesh) (b as Mesh).material = material((a as Mesh).material);
    a.children.forEach((c, i) => prepare(c, b.children[i]));
  }
  prepare(root, model);
  const animation = new AnimationClip(swing.entry > 0 ? "Attach and settle" : "Swing and settle", -1, tracks);
  const file = await new GLTFExporter().parseAsync(out, {
    binary: true,
    animations: [animation],
    trs: true,
    onlyVisible: false,
  });
  if (!(file instanceof ArrayBuffer)) throw Error("GLB export failed.");
  download(new Blob([file], { type: "model/gltf-binary" }), basename(title) + "-swing.glb");
}
