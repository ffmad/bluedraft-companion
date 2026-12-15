import * as T from "three";
import { rad, type Ride } from "./document.ts";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Kit } from "./kit.ts";
import type { Materials } from "./surface.ts";

// A recessed reveal belongs to a mounted viewer, and is scaled along
// eye rays to sit inside the original shell rather than above the paint.
export function lining(ride: Ride, m: Materials) {
  const a = ride.aperture!;
  const kit = new Kit(m);
  const s = Math.min(0.62, 0.14 / a.depth);
  const w = a.width * s,
    h = a.height * s,
    e = Math.min(w, h, 0.55);
  const liner = new T.MeshStandardMaterial({
    name: "Inner lip",
    roughness: 0.71,
    metalness: 0.23,
    color: 0x3a4445,
  });
  const casing = new T.MeshStandardMaterial({
    name: "Window edging",
    roughness: 0.46,
    metalness: 0.26,
    color: a.color ?? "#667062",
    normalMap: m.get("worn_gray_asphalt", "normal"),
    normalScale: new T.Vector2(0.19, 0.19),
  });
  const rubber = new T.MeshStandardMaterial({
    name: "Window seal",
    roughness: 0.65,
    metalness: 0,
    color: 0x121618,
  });
  // Successive radii on the inner bevel, then a flat return.
  const rounded = (p: T.Path, x: number, y: number, r: number) => {
    p.moveTo(-x + r, -y);
    p.lineTo(x - r, -y);
    p.quadraticCurveTo(x, -y, x, -y + r);
    p.lineTo(x, y - r);
    p.quadraticCurveTo(x, y, x - r, y);
    p.lineTo(-x + r, y);
    p.quadraticCurveTo(-x, y, -x, y - r);
    p.lineTo(-x, -y + r);
    p.quadraticCurveTo(-x, -y, -x + r, -y);
    p.closePath();
  };
  function rim(material: T.Material, start: number, width: number, depth: number, z: number, b: number) {
    const shape = new T.Shape();
    const hole = new T.Path();
    const x = w * 0.5 + e * start,
      y = h * 0.5 + e * start,
      r = e * (0.036 + start);
    rounded(shape, x + width * e, y + width * e, Math.min(r + width * e, e * 0.17));
    rounded(hole, x, y, r);
    shape.holes.push(hole);
    const g = new T.ExtrudeGeometry(shape, {
      depth: depth * e,
      bevelEnabled: true,
      bevelSegments: 3,
      bevelSize: b * e,
      bevelThickness: b * e,
      curveSegments: 6,
    });
    // A closed reveal has face islands. Retain their normals.
    const uv = g.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * 0.77) / e, (uv.getY(i) * 0.77) / e);
    const solid = mergeVertices(g, 1e-6);
    g.dispose();
    if (material === casing) solid.computeTangents();
    kit.add(solid, material, 0, 0, z * e);
  }
  rim(liner, 0.031, 1.5, 0.018, -0.017, 0.006);
  rim(casing, 0.005, 0.087, 0.033, -0.027, 0.006);
  rim(rubber, -0.018, 0.029, 0.043, -0.018, 0.006);
  rim(kit.frame, -0.015, 0.007, 0.013, -0.024, 0.002);
  rim(kit.shadow, 0.066, 0.004, 0.003, -0.033, 0.0015);
  for (const sign of [-1, 1]) {
    for (const long of [true, false]) {
      const length = (long ? w : h) - 0.084 * e;
      const steps = Math.min(32, Math.max(2, Math.round(length / (0.265 * e))));
      for (let i = 0; i <= steps; i++) {
        const value = length * (i / steps - 0.5);
        const x = long ? value : sign * (w * 0.5 + 0.036 * e),
          y = long ? sign * (h * 0.5 + 0.036 * e) : value;
        kit.pipe(kit.shadow, 0.0103 * e, [x, y, -0.036 * e], [x, y, -0.033 * e], 16);
        kit.pipe(kit.silver, 0.0077 * e, [x, y, -0.04 * e], [x, y, -0.035 * e], 8);
        kit.pipe(kit.frame, 0.0037 * e, [x, y, -0.0404 * e], [x, y, -0.039 * e], 6);
      }
    }
  }
  // Finish the interior of the cut with a five-sided return. The eye
  // sits in empty space behind the lip, even in an otherwise solid model.
  const yaw = a.tilt * rad;
  const eyeY = (a.depth * Math.sin(yaw) - (a.offset ?? 0) * Math.cos(yaw)) * s;
  const eyeZ = (a.depth * Math.cos(yaw) + (a.offset ?? 0) * Math.sin(yaw)) * s;
  const rear = eyeZ + Math.max(e, 0.08),
    halfHeight = Math.max(0.78 * h, Math.abs(eyeY) + h * 0.28);
  const shell = new T.BoxGeometry(w * 1.45, 2 * halfHeight, rear);
  const index = shell.getIndex()!.array;
  const faces: number[] = [];
  for (let i = 0; i < index.length; i += 3) {
    if (i >= 24 && i < 30) continue;
    faces.push(index[i], index[i + 2], index[i + 1]);
  }
  shell.clearGroups();
  shell.setIndex(faces);
  const n = shell.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  kit.add(shell, liner, 0, 0, -rear * 0.5);
  const group = kit.build("Viewing aperture");
  group.position.set(...ride.eye).add(new T.Vector3(0, (a.offset ?? 0) * s, a.depth * s));
  group.rotation.x = -a.tilt * rad;
  for (const part of group.children) {
    part.castShadow = false;
    part.receiveShadow = true;
  }
  return group;
}
