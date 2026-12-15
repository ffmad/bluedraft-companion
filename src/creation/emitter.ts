import {
  Box3,
  Matrix3,
  type Mesh,
  type InstancedMesh,
  type SkinnedMesh,
  Raycaster,
  Vector3,
} from "three/webgpu";

// A tag can nominate a surface. A downward ray still has to see it, rather
// than a lid, the vessel's rim or an unrelated part elsewhere in the model.
const liquid = /\b(rosetta|foam|microfoam|froth|crema|infusion|liquid|latte art)\b/;
const brewed = /^(?:steamed |hot |green |black )?(?:tea|espresso|coffee|matcha|latte)(?: surface)?$/;
const words = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
function candidate(s: string) {
  const label = words(s);
  return liquid.test(label) || brewed.test(label);
}

export function findEmitter(meshes: Mesh[], drink: Mesh[], hint?: string | false) {
  if (hint === false) return;
  const candidates = hint
    ? meshes.filter((m) => m.name === hint)
    : drink.filter((m) => {
        // Do not classify every "coffee__..." sibling from its assembly prefix.
        const part = m.name.split("__").at(-1)!;
        const coats = Array.isArray(m.material) ? m.material : [m.material];
        if (m.userData.bluedraftShader === "foam") return true;
        return (
          candidate(part) ||
          coats.some((coat) => coat.userData.bluedraftShader === "foam" || candidate(coat.name))
        );
      });
  if (!candidates.length) return;
  const ray = new Raycaster();
  ray.ray.direction.set(0, -1, 0);
  const box = new Box3(),
    center = new Vector3(),
    size = new Vector3();
  for (const mesh of candidates) {
    // The stored surface coordinates follow rigid parent chains. An instance
    // or deforming surface would require a different kind of attachment.
    if (
      (mesh as InstancedMesh).isInstancedMesh ||
      (mesh as SkinnedMesh).isSkinnedMesh ||
      mesh.morphTargetInfluences?.length
    )
      continue;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
    box.getCenter(center);
    box.getSize(size);
    const span = Math.min(size.x, size.z);
    if (!(span > 0) || !Number.isFinite(span)) continue;
    const normal = new Matrix3().getNormalMatrix(mesh.matrixWorld);
    function hit(x: number, z: number) {
      ray.ray.origin.set(center.x + span * x, box.max.y + span, center.z + span * z);
      const first = ray.intersectObjects(meshes, false)[0];
      if (first?.object !== mesh || !first.face || first.face.normal.clone().applyNormalMatrix(normal).y < 0.8)
        return;
      return first.point;
    }
    const point = hit(0, 0);
    if (!point) continue;
    // Verify a patch of actual liquid under the roots of the plume. A
    // bounding box alone cannot distinguish a solid disk from a thin ring.
    const open = [
      [0.29, 0],
      [-0.29, 0],
      [0, 0.29],
      [0, -0.29],
    ].every(([x, z]) => {
      const p = hit(x, z);
      return p && Math.abs(p.y - point.y) < span * 0.06;
    });
    if (!open) continue;
    const local = mesh.worldToLocal(point.clone());
    const x = mesh.worldToLocal(point.clone().add(new Vector3(span, 0, 0)));
    const z = mesh.worldToLocal(point.clone().add(new Vector3(0, 0, span)));
    const dx = new Vector3(),
      dz = new Vector3(),
      up = new Vector3();
    return {
      mesh,
      // The plume moves with the receiver, but rises against world gravity.
      // Re-evaluate after the mixer even on a seek to an earlier frame.
      sample(origin: Vector3) {
        mesh.updateWorldMatrix(true, false);
        origin.copy(local).applyMatrix4(mesh.matrixWorld);
        dx.copy(x).applyMatrix4(mesh.matrixWorld).sub(origin);
        dz.copy(z).applyMatrix4(mesh.matrixWorld).sub(origin);
        up.crossVectors(dz, dx).normalize();
        const visible = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).some((m) => m.visible);
        for (let o: Mesh["parent"] = mesh; o; o = o.parent) if (!o.visible) return 0;
        return visible && up.y > 0.8 ? Math.min(dx.length(), dz.length()) : 0;
      },
    };
  }
}
export type Emitter = NonNullable<ReturnType<typeof findEmitter>>;
