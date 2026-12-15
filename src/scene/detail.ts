import { Vector3, type Object3D } from "three";
import type { CameraPose, Point } from "../../packages/viewer/cameraPath.ts";
import type { Feature } from "./tracking.ts";

export type Tap = { feature?: Feature; part: number; actor: string; point: Point; u: number; v: number };

// Use the nearest actual binding. A part name may match several siblings.
// Follow driven joints to the editable input, never to an arbitrary parent.
type Binding = { pivotGroup: Object3D; def: { id: string; driven_by?: { driver: string } | null } };
export function partDriver(mesh: Object3D, rig: Binding[], blocked: readonly string[] = []) {
  for (let node: Object3D | null = mesh; node; node = node.parent) {
    const bind = rig.find((r) => r.pivotGroup === node);
    if (!bind) continue;
    let joint: Binding | undefined = bind;
    const seen = new Set<string>();
    while (joint?.def.driven_by) {
      const id: string = joint.def.driven_by.driver;
      if (seen.has(id)) return;
      seen.add(id);
      joint = rig.find((r) => r.def.id === id);
    }
    if (joint && !blocked.includes(joint.def.id)) return joint.def.id;
    return;
  }
}
// Move along the eye-to-hit ray, which we know is clear. This also works
// on large meshes where aiming at the bounding centre would lose the tap.
export function closeIn(view: CameraPose, point: Point, diameter: number, aspect: number): CameraPose {
  const target = new Vector3(...point);
  const dir = new Vector3(...view.eye).sub(target);
  const distance = dir.length();
  if (distance < 0.0001 || !Number.isFinite(distance)) return view;
  const span = Math.max(0, diameter) / (2 * Math.tan((view.fov * Math.PI) / 360) * Math.min(aspect, 1));
  const useful = Math.min(
    distance * 0.56,
    Math.max(Math.min(0.006, distance * 0.9), span * 1.08, distance * 0.065),
  );
  return { ...view, eye: target.addScaledVector(dir, useful / distance).toArray(), target: [...point] };
}
