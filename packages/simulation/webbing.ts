import {
  Box3,
  Sphere,
  BufferAttribute,
  DynamicDrawUsage,
  Matrix4,
  Mesh,
  SkinnedMesh,
  Object3D,
  Quaternion,
  Vector3 as V,
  Triangle,
} from "three";
import { Ribbon, sectionCurve } from "./ribbon.ts";

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const webMaterial = (m: Mesh) =>
  [m.material].flat().some((t) => /(?:^|[_ -])(?:webbing|(?:textile|patent|foil)_web|woven_strap)$/i.test(t.name));
export function isWeb(mesh: Mesh) {
  return mesh.userData.flexible === "strap" || mesh.parent?.userData.flexible === "strap" || webMaterial(mesh);
}
function vertices(mesh: Mesh) {
  const m = mesh.matrixWorld,
    p = mesh.geometry.getAttribute("position");
  return Array.from({ length: p.count }, (_, i) => mesh.getVertexPosition(i, new V()).applyMatrix4(m));
}
export type FacePoint = { triangle: number; weights: [number, number, number] };
function readFace(mesh: Mesh, i: number, tri: Triangle) {
  const g = mesh.geometry;
  if (!Number.isInteger(i) || i < 0 || 3 * i + 2 >= (g.index?.count ?? g.attributes.position.count)) return false;
  const v = (k: number, p: V) => mesh.getVertexPosition(g.index?.getX(k) ?? k, p).applyMatrix4(mesh.matrixWorld);
  v(3 * i, tri.a);
  v(3 * i + 1, tri.b);
  v(3 * i + 2, tri.c);
  return true;
}
// The three deforming vertices define the mount. The saved tangent fixes
// roll, including through a vertical normal, without a world-up singularity.
export function surfaceFrame(mesh: Mesh, f: FacePoint, target = new Matrix4()) {
  const tri = new Triangle();
  mesh.updateWorldMatrix(true, false);
  if (
    !readFace(mesh, f.triangle, tri) ||
    !Array.isArray(f.weights) ||
    f.weights.length !== 3 ||
    !f.weights.every((n) => Number.isFinite(n) && n >= -1e-5 && n <= 1.00001) ||
    Math.abs(f.weights[0] + f.weights[1] + f.weights[2] - 1) > 1e-5
  )
    return;
  const normal = tri.getNormal(new V()),
    tangent = tri.b.clone().sub(tri.a).normalize();
  if (normal.lengthSq() < 0.5 || tangent.lengthSq() < 0.5) return;
  const p = tri.a
    .clone()
    .multiplyScalar(f.weights[0])
    .addScaledVector(tri.b, f.weights[1])
    .addScaledVector(tri.c, f.weights[2]);
  return target.makeBasis(tangent, new V().crossVectors(normal, tangent), normal).setPosition(p);
}
export function nearestFace(mesh: Mesh, p: V) {
  const g = mesh.geometry,
    tri = new Triangle(),
    q = new V();
  let distance = Infinity,
    found: FacePoint | undefined;
  for (let i = 0; i < Math.floor((g.index?.count ?? g.attributes.position.count) / 3); i++) {
    if (!readFace(mesh, i, tri)) continue;
    tri.closestPointToPoint(p, q);
    const d = q.distanceToSquared(p);
    if (d >= distance) continue;
    const w = tri.getBarycoord(q, new V());
    if (w) {
      distance = d;
      found = { triangle: i, weights: w.toArray() };
    }
  }
  return found ? { point: found, distance: Math.sqrt(distance) } : undefined;
}
export function applyWorld(node: Object3D, matrix: Matrix4) {
  const p = node.parent;
  if (p) {
    p.updateWorldMatrix(true, false);
    matrix = p.matrixWorld.clone().invert().multiply(matrix);
  }
  matrix.decompose(node.position, node.quaternion, node.scale);
  node.updateMatrixWorld(true);
}
export function bindPin(mesh: Mesh, feature: FacePoint, node: Object3D, relative?: Matrix4) {
  const frame = surfaceFrame(mesh, feature);
  if (!frame) return;
  node.updateWorldMatrix(true, false);
  const from = relative ?? frame.clone().invert().multiply(node.matrixWorld);
  return {
    from,
    update() {
      if (surfaceFrame(mesh, feature, frame)) applyWorld(node, frame.multiply(from));
    },
  };
}
// Fraction of the upper panel's shear mode at a world point. Stitched tabs
// and the port share that panel. The base of the bag stays planted.
function panel(y: number, bottom: number, top: number) {
  const t = clamp((y - bottom) / Math.max(0.001, top - bottom));
  return t * t * (3 - 2 * t);
}
function bindCloth(mesh: Mesh, world: V[], strip: Ribbon, bottom: number, onStrap: boolean) {
  const original = mesh.geometry,
    g = original.clone(),
    n = world.length;
  const turn = mesh.getWorldQuaternion(new Quaternion()),
    invTurn = turn.clone().invert();
  const inverse = mesh.matrixWorld.clone().invert();
  const position = new BufferAttribute(new Float32Array(n * 3), 3).setUsage(DynamicDrawUsage);
  const normal = new BufferAttribute(new Float32Array(n * 3), 3).setUsage(DynamicDrawUsage);
  const origN = original.getAttribute("normal");
  const normals = world.map((_, i) =>
    origN ? new V().fromBufferAttribute(origN, i).applyQuaternion(turn) : new V(0, 0, 1),
  );
  g.setAttribute("position", position);
  g.setAttribute("normal", normal);
  // Bake the active baseline once in this private preview copy. Never
  // accumulate displacements or evaluate the original morph a second time.
  g.morphAttributes = {};
  const influences = mesh.morphTargetInfluences,
    dictionary = mesh.morphTargetDictionary;
  mesh.morphTargetInfluences = undefined;
  mesh.morphTargetDictionary = undefined;
  mesh.geometry = g;
  const ab = new V(),
    q = new V();
  const weights = world.map((p) => {
    const base = panel(p.y, bottom, strip.floor);
    // Webbing stitches below the seam are part of the static tab.
    if (!onStrap || p.y < strip.floor - 0.002) return { base };
    let best = Infinity,
      k = 0,
      t = 0;
    for (let i = 0; i < strip.rows - 1; i++) {
      const a = strip.rest[3 * i + 1],
        b = strip.rest[3 * i + 4];
      ab.subVectors(b, a);
      const u = clamp(q.subVectors(p, a).dot(ab) / ab.lengthSq());
      const d = q.copy(a).addScaledVector(ab, u).distanceToSquared(p);
      if (d < best) {
        best = d;
        k = i;
        t = u;
      }
    }
    const offset = p.clone().sub(q.copy(strip.rest[3 * k + 1]).lerp(strip.rest[3 * k + 4], t));
    const blend = clamp((p.y - strip.floor - 0.003) / (0.1 * strip.span));
    if (offset.length() > strip.halfWidth * 2.1 || blend === 0) return { base };
    return { base, k, t, offset, blend: blend * blend * (3 - 2 * blend) };
  });
  const r = new Quaternion(),
    out = new V(),
    dir = new V(),
    center = new V(),
    identity = new Quaternion();
  return {
    mesh,
    update() {
      for (let i = 0; i < n; i++) {
        const w = weights[i],
          p = world[i];
        dir.copy(normals[i]);
        if (w.k !== undefined) {
          const { k, t, offset, blend } = w;
          r.copy(strip.turns[k]).slerp(strip.turns[k + 1], t!);
          center.copy(strip.centers[k]).lerp(strip.centers[k + 1], t!);
          out
            .copy(offset!)
            .applyQuaternion(r)
            .add(center)
            .lerp(p, 1 - blend!);
          dir.applyQuaternion(r.slerp(identity, 1 - blend!));
        } else {
          out.copy(p);
          const d = strip.floor - bottom,
            u = clamp((p.y - bottom) / d);
          // Inverse transpose of the rank-one vertical shear on the panel.
          const slope = (6 * u * (1 - u)) / d;
          dir.y -= (slope * dir.dot(strip.reaction)) / (1 + slope * strip.reaction.y);
          dir.normalize();
        }
        out.addScaledVector(strip.reaction, w.base).applyMatrix4(inverse);
        dir.applyQuaternion(invTurn);
        position.setXYZ(i, out.x, out.y, out.z);
        normal.setXYZ(i, dir.x, dir.y, dir.z);
      }
      position.needsUpdate = true;
      normal.needsUpdate = true;
      g.computeBoundingBox();
      g.computeBoundingSphere();
    },
    dispose() {
      mesh.geometry = original;
      mesh.morphTargetDictionary = dictionary;
      mesh.morphTargetInfluences = influences;
      g.dispose();
    },
  };
}
export function bindWebbing(root: Object3D, handleOnly = false) {
  root.updateWorldMatrix(true, true);
  const candidates: Mesh[] = [];
  root.traverse((n) => {
    if ((n as Mesh).isMesh) candidates.push(n as Mesh);
  });
  const choices = candidates.filter(isWeb);
  // Explicit group metadata also covers the piping and stitching of a
  // multi-material primitive. Prefer its uniquely identified web surface.
  const labelled = choices.filter(webMaterial);
  const choice = labelled.length ? labelled : choices;
  if (choice.length !== 1 || choice[0].geometry.attributes.position.count > 80000) return;
  const main = choice[0],
    web = vertices(main);
  const skinned = main as SkinnedMesh;
  const tape = main.userData.tape ?? main.parent?.userData.tape;
  const sections: { center: number[] }[] = tape?.sections;
  const skeletal = skinned.isSkinnedMesh;
  if (
    skeletal &&
    (!Array.isArray(sections) ||
      sections.length < 7 ||
      sections.length > 97 ||
      sections.length !== skinned.skeleton.bones.length ||
      sections.some((s) => !Array.isArray(s?.center) || s.center.length !== 3 || !s.center.every(Number.isFinite)) ||
      !skinned.skeleton.bones.every((b) => b.parent === skinned.skeleton.bones[0].parent))
  )
    return;
  const curve = skeletal
    ? sections.map((s) => new V().fromArray(s.center).multiplyScalar(0.001).applyMatrix4(root.matrixWorld))
    : sectionCurve(web);
  if (
    !curve ||
    curve.some((p, i) => i > 0 && p.distanceTo(curve[i - 1]) < 0.00001) ||
    curve[Math.floor(curve.length / 2)].y < Math.max(curve[0].y, curve.at(-1)!.y) + 0.01
  )
    return;
  const strip = new Ribbon(curve, web);
  // Only include sibling details on the handle. A loader may have put the
  // entire model (including the shell and hardware) under a single group.
  const isHandle = (m: Object3D) =>
    m === main ||
    (!!main.parent &&
      m.parent === main.parent &&
      m.parent !== root &&
      m instanceof Mesh &&
      ((skeletal && m instanceof SkinnedMesh && m.skeleton.bones[0] === skinned.skeleton.bones[0]) ||
        (!skeletal && [m.material].flat().some((t) => /^textile_(thread|trim|seam)$/i.test(t.name)))));
  const body = candidates.filter(
    (m) =>
      ![m, m.parent].some((o) => o?.userData.pivot_mm || o?.userData.port) &&
      ([m.material].flat().some((t) => /^textile_(print|cloth|inner|seam|thread|trim|web|piping)$/i.test(t.name)) ||
        isHandle(m) ||
        m.userData.flexible === "panel"),
  );
  const box = new Box3();
  for (const m of body) box.expandByObject(m, true);
  const bottom = Math.min(strip.floor - strip.span * 0.4, box.min.y);

  const bones = skeletal ? skinned.skeleton.bones.map((bone) => ({ bone, rest: bone.matrixWorld.clone() })) : [];
  const skins = body.filter((m) => (m as SkinnedMesh).isSkinnedMesh) as SkinnedMesh[];
  // Raycasts must continue to hit the handle after it moves beyond the bind box.
  if (!body.includes(main) || skins.some((m) => !skeletal || m.skeleton.bones[0] !== skinned.skeleton.bones[0])) return;
  const boxes = skins.map((m) => ({ m, sphere: m.boundingSphere, box: m.boundingBox }));
  for (const { m } of boxes) {
    m.boundingBox = new Box3();
    m.boundingSphere = m.boundingBox.getBoundingSphere(new Sphere());
  }
  const streams = body
    .filter((m) => (!handleOnly || isHandle(m)) && !(m as SkinnedMesh).isSkinnedMesh)
    .map((mesh) => bindCloth(mesh, mesh === main ? web : vertices(mesh), strip, bottom, isHandle(mesh)));
  const initial = strip.centers.map((v) => v.clone());
  const portOffset = (p: V) => strip.reaction.clone().multiplyScalar(panel(p.y, bottom, strip.floor));
  return {
    main,
    body,
    strip,
    initial,
    bottom,
    portOffset,
    isHandle,
    update() {
      strip.frames();
      for (const s of streams) s.update();
      bones.forEach(({ bone, rest }, i) => {
        const turn = strip.turns[i];
        const t = strip.centers[i].clone().add(strip.reaction).sub(initial[i].clone().applyQuaternion(turn));
        applyWorld(bone, new Matrix4().makeRotationFromQuaternion(turn).setPosition(t).multiply(rest));
      });
      for (const m of skins) {
        const inv = m.matrixWorld.clone().invert();
        m.boundingBox.makeEmpty();
        for (const p of strip.centers) m.boundingBox.expandByPoint(p.clone().add(strip.reaction).applyMatrix4(inv));
        if (m.geometry.boundingBox) m.boundingBox.union(m.geometry.boundingBox);
        m.boundingBox.expandByScalar(strip.halfWidth / Math.max(0.0001, m.getWorldScale(new V()).x));
        m.boundingBox.getBoundingSphere(m.boundingSphere);
      }
    },
    dispose() {
      for (const { bone, rest } of bones) applyWorld(bone, rest.clone());
      for (const { m, sphere, box } of boxes) {
        m.boundingSphere = sphere;
        m.boundingBox = box;
      }
      for (const s of streams) s.dispose();
    },
  };
}
export type BoundWebbing = NonNullable<ReturnType<typeof bindWebbing>>;
