import * as T from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { download } from "./take";
import type { Hands } from "./hands";

// Keep texture and optical inputs. Viewer-only shader nodes are not portable glTF materials.
export function material(m: T.Material | T.Material[]) {
  const mats = [m].flat().map((src) => {
    const base = src as T.MeshPhysicalMaterial;
    const dest = new T.MeshPhysicalMaterial();
    const keys = [
      "color",
      "emissive",
      "emissiveIntensity",
      "metalness",
      "roughness",
      "normalMap",
      "normalScale",
      "map",
      "metalnessMap",
      "roughnessMap",
      "emissiveMap",
      "alphaMap",
      "aoMap",
      "alphaTest",
      "opacity",
      "transparent",
      "side",
      "transmission",
      "transmissionMap",
      "thickness",
      "thicknessMap",
      "ior",
      "clearcoat",
      "clearcoatRoughness",
      "vertexColors",
    ] as const;
    for (const k of keys) {
      let value = base[k];
      if (value == null) continue;
      if (value instanceof T.Texture && value.userData.mimeType === "image/webp") {
        value = value.clone();
        value.userData = { ...value.userData, mimeType: "image/png" };
      }
      Object.assign(dest, { [k]: value });
    }
    dest.name = base.name;
    return dest;
  });
  return Array.isArray(m) ? mats : mats[0];
}
export async function exportTake(h: Hands) {
  const out = new T.Scene(),
    pose = h.pose();
  const tracks: T.KeyframeTrack[] = [],
    times: number[] = [];
  const n = Math.min(Math.ceil(h.duration * 30), 3600);
  const bindings: {
    obj: T.Object3D;
    src: T.Object3D;
    local: boolean;
    pos: number[];
    rot: number[];
    scale: number[];
  }[] = [];
  function add(src: T.Object3D, obj: T.Object3D, local = false) {
    bindings.push({ obj, src, local, pos: [], rot: [], scale: [] });
  }
  if (h.hasRig) {
    const root = clone(h.c.root);
    out.add(root);
    add(h.c.root, root);
    const pairs = (a: T.Object3D, b: T.Object3D) => {
      b.userData = {};
      if ((b as T.Mesh).isMesh) (b as T.Mesh).material = material((a as T.Mesh).material);
      if (a !== h.c.root && (a as T.Bone).isBone) add(a, b, true);
      a.children.forEach((x, i) => pairs(x, b.children[i]));
    };
    pairs(h.c.root, root);
    // glTF applies joint world transforms to a skin. Keep skinned primitives
    // at scene level so the animated root affects the joints exactly once.
    const skins: T.SkinnedMesh[] = [];
    root.traverse((m) => {
      if ((m as T.SkinnedMesh).isSkinnedMesh) skins.push(m as T.SkinnedMesh);
    });
    for (const skin of skins) {
      if (skin.children.length) continue;
      out.add(skin);
      skin.position.set(0, 0, 0);
      skin.quaternion.identity();
      skin.scale.setScalar(1);
      skin.updateMatrix();
    }
  } else {
    for (const b of h.states)
      for (const { mesh, partId } of b.members) {
        const obj = new T.Mesh(mesh.geometry, material(mesh.material));
        obj.name = partId + "_" + bindings.length;
        obj.userData.part = partId;
        obj.userData.body = b.def.id;
        out.add(obj);
        add(mesh, obj);
      }
  }
  if (!bindings.length) throw Error("No objects to export");
  if (n * bindings.length > 350000) throw Error("Shorten the take or use an editable recording");
  const target = h.follow ? h.active : undefined;
  const cam = new T.PerspectiveCamera().copy(h.c.camera);
  const offset = target && cam.position.clone().sub(target.p);
  if (target) {
    cam.name = "Follow " + target.title;
    out.add(cam);
    add(cam, cam);
  }
  const p = new T.Vector3(),
    q = new T.Quaternion(),
    s = new T.Vector3();
  try {
    for (let i = 0; i <= n; i++) {
      const t = n ? (h.duration * i) / n : 0;
      times.push(t);
      if (n) h.set(h.frameAt(t), false, true);
      if (target && offset) {
        cam.position.copy(target.p).add(offset);
        cam.updateMatrixWorld(true);
      }
      for (const item of bindings) {
        const { obj, src } = item;
        src.updateWorldMatrix(true, false);
        (item.local ? src.matrix : src.matrixWorld).decompose(p, q, s);
        if (i === 0) {
          obj.position.copy(p);
          obj.quaternion.copy(q);
          obj.scale.copy(s);
        }
        item.pos.push(...p.toArray());
        item.rot.push(...q.toArray());
        item.scale.push(...s.toArray());
      }
    }
  } finally {
    h.set(pose);
  }
  if (n)
    for (const { obj, pos, rot, scale } of bindings) {
      tracks.push(
        new T.VectorKeyframeTrack(obj.uuid + ".position", times, pos),
        new T.QuaternionKeyframeTrack(obj.uuid + ".quaternion", times, rot),
        new T.VectorKeyframeTrack(obj.uuid + ".scale", times, scale),
      );
    }
  const result = await new GLTFExporter().parseAsync(out, {
    binary: true,
    animations: n ? [new T.AnimationClip("Movement", h.duration, tracks)] : [],
  });
  download("movement.glb", new Blob([result as ArrayBuffer], { type: "model/gltf-binary" }));
}
