// Partial seam separation for regular sewn panels, in the viewer instance only.
// Keep original triangle IDs for saved barycentric pins and remove the added
// geometry on exit. Authored opening clips take precedence over this solver.
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshStandardMaterial,
  Vector3 as V,
  Box3,
  Color,
} from "three";
import { type Pattern, finish, part, patches, spine, position } from "./pattern.ts";
const limit = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (v: number) => {
  const t = limit(v);
  return t * t * (3 - 2 * t);
};
const X = new V(1, 0, 0),
  towardBack = new V(0, 0, -1);

export function openPattern({ pieces, body: shell, top, front, back }: Pattern) {
  const box = new Box3().setFromObject(shell, true),
    size = box.getSize(new V()),
    mid = box.getCenter(new V());
  const width = size.x,
    height = size.y,
    depth = size.z;
  const zip = pieces.find((m) => finish(m) === "zip");
  const zipper = zip && patches(zip).filter((p) => p.rows > 24);
  const track = zip && zipper?.length ? spine(zip, zipper[0]) : undefined;
  const flap = pieces.find(
    (m) =>
      part(m) === "trim" &&
      finish(m) === "cloth" &&
      !zip &&
      new Box3().setFromObject(m, true).getSize(new V()).x > width * 0.74,
  );
  const span = position(shell, top.start).distanceTo(position(shell, top.start + top.cols - 1));
  const gathered = !flap && !zip && span < width * 0.78;
  const centerLip = position(shell, top.start + (top.cols >> 1));
  // A print atlas may split the front face into a separate primitive.
  // Only accept a single matching sewn grid physically in front of the lip.
  const separate = !front && track && zipper?.length === 1
    ? pieces.flatMap(mesh => {
        if (mesh === shell || part(mesh) !== "body" || finish(mesh) !== "print") return [];
        const panels = patches(mesh);
        const grid = panels[0];
        if (panels.length !== 1 || grid.rows !== back.rows || grid.cols !== back.cols) return [];
        const center = position(mesh, grid.start + (grid.rows >> 1) * grid.cols + (grid.cols >> 1));
        return center.z > centerLip.z + 0.002 ? [{mesh, grid}] : [];
      }) : [];
  const print = separate.length === 1 ? separate[0] : undefined;
  const faceZip = !!(track && (front || print) && zipper?.length === 1 && track[track.length >> 1].z > centerLip.z + 0.002);
  const kind = flap ? "flap" : gathered ? "drawstring" : faceZip ? "front zip" : track ? "top zip" : "tote";
  const body = faceZip && print ? print.mesh : shell;
  const original = body.geometry;
  const patch = faceZip ? (front ?? print!.grid) : top,
    cols = patch.cols;
  let row = patch.rows >> 1;
  if (faceZip) {
    let best = Infinity;
    for (let j = 2; j < patch.rows - 1; j++) {
      const p = position(body, patch.start + j * cols + (cols >> 1));
      const dist = Math.abs(p.y - track![track!.length >> 1].y);
      if (dist < best) {
        best = dist;
        row = j;
      }
    }
  }
  const start = patch.start + row * cols,
    duplicate = original.attributes.position.count;
  const a = original.clone();
  for (const [name, attr] of Object.entries(a.attributes)) {
    const arr = new Float32Array((duplicate + cols) * attr.itemSize);
    for (let i = 0; i < duplicate + cols; i++)
      for (let j = 0; j < attr.itemSize; j++)
        arr[i * attr.itemSize + j] = attr.getComponent(i < duplicate ? i : start + i - duplicate, j);
    a.setAttribute(name, new BufferAttribute(arr, attr.itemSize));
  }
  const idx = Array.from(original.index!.array);
  for (let j = patch.offset + row * (cols - 1) * 6; j < patch.offset + (patch.rows - 1) * (cols - 1) * 6; j++) {
    if (idx[j] >= start && idx[j] < start + cols) idx[j] = duplicate + idx[j] - start;
  }
  a.setIndex(idx);
  body.geometry = a;
  const spanX = Array.from({ length: cols }, (_, i) => position(body, start + i));
  const half = Math.abs(spanX[0].x - spanX.at(-1)!.x) / 2;
  const gap = faceZip ? Math.min(height * 0.135, width * 0.085) : Math.min(height * 0.25, half * 0.58, depth * 0.57);
  const split = track ? 0.88 : 0.97;
  const lip = (x: number) => Math.pow(Math.max(0, 1 - ((x - mid.x) / (half * split)) ** 2), 1.12);
  const hinge = centerLip.clone().setZ(mid.z);

  const socket = pieces.find((m) => part(m) === "trim" && finish(m) === "metal" && faceZip);
  const slider = socket ? new Box3().setFromObject(socket, true).getCenter(new V()) : null;
  const driver =
    track && slider
      ? track.reduce((k, p, i) => (Math.abs(p.x - slider.x) < Math.abs(track[k].x - slider.x) ? i : k), 0)
      : 0;
  const streams = pieces
    .filter((m) => part(m) !== "carry")
    .map((m) => {
      const src = m === body ? original : m.geometry,
        g = m === body ? a : src.clone(),
        slot = finish(m),
        role = part(m);
      const patchesThread = slot === "thread" ? (patches(m)[1]?.start ?? Infinity) : 0,
        gunEnd = slot === "gun" ? (patches(m)[1]?.start ?? Infinity) : 0;
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      m.geometry = g;
      const pos = g.attributes.position,
        inv = m.matrixWorld.clone().invert();
      const isShell = role === "body";
      const buckle = role === "trim" && ["metal", "rubber", "gun"].includes(slot);
      const pull = faceZip && buckle && slider;
      const flapPiece = flap && role === "trim" && (m === flap || slot === "accent" || slot === "thread");
      const samples = Array.from({ length: pos.count }, (_, i) => {
        const p = position(m, i);
        const q = { p, i, slider: false, roll: 0, dx: 0, dy: 0, dz: 0, zip: 0 };
        if (flapPiece && (m === flap || slot === "accent" || i >= patchesThread)) {
          q.roll = 1;
          return q;
        }
        if (pull && (slot !== "gun" || i >= gunEnd)) {
          q.slider = true;
          return q;
        }
        if (!isShell && zipper && zipper.length > 1 && slot === "zip" && i >= zipper[1].start) return q;
        const tx = (p.x - mid.x) / half;
        const sin = lip(p.x);
        const t = (p.y - box.min.y) / height;
        if (faceZip) {
          if (!isShell && !["zip", "teeth", "gun"].includes(slot)) return q;
          const ix = Math.max(0, Math.min(cols - 1, Math.round(limit((tx + 1) * 0.5) * (cols - 1))));
          const line = spanX[ix];
          const dist = p.y - line.y;
          if (p.z < mid.z || Math.abs(dist) > height * 0.36) return q;
          const lower = !isShell || (m === body ? i < start + cols : dist < 0);
          const w = sin * smooth(1 - Math.abs(dist) / (height * (lower ? 0.34 : 0.1)));
          q.dy = gap * w * (lower ? -1 : 0.16);
          q.dz = gap * w * (lower ? 0.68 : -0.18);
          q.zip = tx;
        } else {
          const neck = smooth((t - (gathered ? 0.54 : 0.69)) / (gathered ? 0.39 : 0.3));
          const sep = m === body && i >= patch.start && i < patch.start + patch.rows * cols;
          let side = sep ? (i < start + cols ? 1 : -1) : p.z >= mid.z ? 1 : -1;
          if (m === body && i >= duplicate) side = -1;
          if (slot === "lining") side = -1;
          if (slot === "piping" && p.z < mid.z) side = -1;
          if (gathered) {
            q.dx = (p.x - mid.x) * neck * 0.41;
          }
          const crest = isShell && (sep || i >= duplicate);
          const fraction = i >= duplicate ? 0 : Math.abs(Math.floor((i - patch.start) / cols) - row) / row;
          const root = crest ? 1 - smooth(fraction) : 0;
          // Keep the outer lip at least as wide as the split seam. In
          // very thin bags an inward fold here would invert the gusset.
          const faceWidth = Math.max(0.22, 1 - (Math.abs(centerLip.z - mid.z) * 0.72) / gap);
          let amount = (faceWidth + (1 - faceWidth) * root) * neck;
          if (!isShell && Math.abs(p.z - mid.z) < 0.008 && t > 0.88) amount = neck;
          if (zipper && zipper.length > 1 && buckle && t < 0.77) amount = 0;
          q.dz = side * gap * sin * amount;
          q.dy = -(gathered ? 0.089 : 0.038) * height * neck * sin;
          if (track) q.zip = tx;
        }
        return q;
      }).filter((q) => q.roll || q.slider || q.dx || q.dy || q.dz);
      if (flapPiece || isShell) {
        const back = mat.clone();
        back.side = DoubleSide;
        m.material = back;
      }
      const p = new V(),
        shift = new V();
      return {
        write(progress: number) {
          const e = smooth(progress);
          const lift = flap ? smooth((progress - 0.24) / 0.76) : e;
          if (slider && track) {
            const k = driver + (track.length - 1 - driver * 2) * progress,
              j = Math.floor(k);
            shift
              .copy(track[j])
              .lerp(track[Math.min(track.length - 1, j + 1)], k - j)
              .sub(track[driver]);
          }
          for (const q of samples) {
            if (q.roll)
              p.copy(q.p)
                .sub(hinge)
                .applyAxisAngle(X, -3.26 * smooth(progress / 0.93))
                .add(hinge)
                .addScaledVector(towardBack, gap * lift);
            else if (q.slider) p.copy(q.p).add(shift);
            else {
              const w = track ? lift * smooth((progress * 2 - 1 - q.zip + 0.42) / 0.48) : lift;
              p.copy(q.p);
              p.x += w * q.dx;
              p.y += w * q.dy;
              p.z += w * q.dz;
            }
            p.applyMatrix4(inv);
            pos.setXYZ(q.i, p.x, p.y, p.z);
          }
          pos.needsUpdate = true;
          if (samples.length) g.computeVertexNormals();
          g.computeBoundingBox();
          g.computeBoundingSphere();
        },
        dispose() {
          if (m.material !== mat) {
            (m.material as MeshStandardMaterial).dispose();
            m.material = mat;
          }
          m.geometry = src;
          g.dispose();
        },
      };
    });
  // Join the actual deformed lip vertices into a deep, double-sided lining.
  // The inside is a separate piece. There is no cap spanning the opening.
  const lining = new BufferGeometry(),
    bands = 10;
  const rgb = [],
    tri = [];
  const attr = new BufferAttribute(new Float32Array((bands + 1) * cols * 3), 3);
  for (let j = 0; j <= bands; j++)
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      const c = new Color(0x131521).lerp(new Color(0x656479), Math.abs((2 * j) / bands - 1) ** 3);
      rgb.push(...c.toArray());
      if (j && i) tri.push(k - cols - 1, k - 1, k, k - cols - 1, k, k - cols);
    }
  lining.setIndex(tri);
  lining.setAttribute("position", attr);
  lining.setAttribute("color", new BufferAttribute(new Float32Array(rgb), 3));
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: DoubleSide });
  const well = new Mesh(lining, material);
  well.name = "Inner lining";
  well.userData.rigid = true;
  well.visible = false;
  well.frustumCulled = false;
  well.raycast = () => {};
  body.add(well);
  const low = new V(),
    high = new V(),
    p = new V();
  let value = 0;
  return {
    kind,
    aperture: {
      lip: new V(
        mid.x,
        centerLip.y - height * (faceZip ? 0.057 : gathered ? 0.105 : 0.041),
        faceZip ? centerLip.z + 0.25 * gap : mid.z,
      ),
      front: faceZip,
      half,
      gap,
    },
    // Expand the stitched cord ends and the carrier with the gathered lip.
    seamShift(p: V, out: V, t: number) {
      if (!gathered) return out;
      const neck = smooth(((p.y - box.min.y) / height - 0.54) / 0.39) * smooth(t);
      const w = neck * lip(p.x);
      out.x += (p.x - mid.x) * neck * 0.41;
      out.y -= 0.089 * height * w;
      out.z += (p.z < mid.z ? -1 : 1) * gap * w * Math.max(0.22, 1 - (Math.abs(centerLip.z - mid.z) * 0.72) / gap);
      return out;
    },
    body,
    start,
    duplicate,
    cols,
    well,
    set(t: number) {
      if (t === value) return;
      value = t;
      for (const s of streams) s.write(t);
      well.visible = t > 0;
    },
    update() {
      if (!well.visible) return;
      const a = body.geometry.attributes.position;
      for (let i = 0; i < cols; i++) {
        low.fromBufferAttribute(a, start + i);
        high.fromBufferAttribute(a, duplicate + i);
        const sink = faceZip ? depth * 0.62 : height * 0.49;
        for (let j = 0; j <= bands; j++) {
          const u = j / bands,
            k = 4 * u * (1 - u) * lip(spanX[i].x);
          p.copy(low).lerp(high, u);
          if (faceZip) {
            p.z -= sink * k;
            p.y -= k * height * 0.055;
          } else p.y -= sink * k;
          attr.setXYZ(j * cols + i, p.x, p.y, p.z);
        }
      }
      attr.needsUpdate = true;
      lining.computeVertexNormals();
    },
    dispose() {
      well.removeFromParent();
      lining.dispose();
      material.dispose();
      streams.forEach((s) => s.dispose());
    },
  };
}
