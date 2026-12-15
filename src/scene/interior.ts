import { Box3, Vector3, type Object3D, type Mesh } from "three";
import { makeField, type Field, type Tile, world, distance, visible, indexAt } from "../../packages/viewer/walk.ts";
import { type Point, type CameraPose } from "../../packages/viewer/cameraPath.ts";
import { uid, screenRatio, type Reel, type StagePose, type Shot } from "./timeline.ts";
type Move = { a: Tile; b: Tile; score: number; subject: Point };
const pair = (p: Point): Tile => [p[0], p[2]];
const mix = (a: Tile, b: Tile, t: number): Tile => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
const dir = (a: Tile, b: Tile): Tile => {
  const d = distance(a, b) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
};
const dot = (a: Tile, b: Tile) => a[0] * b[0] + a[1] * b[1];
function study(root: Object3D, f: Field) {
  // Estimate eye-height obstructions separately from knee-high furniture.
  // Dense, compact groups of details suggest a natural destination for
  // a waist-height cutaway. A room with no such group keeps a wider lens.
  const high = new Uint8Array(f.valid.length);
  const cells = new Map<string, { sum: Vector3; n: number }>();
  root.traverseVisible((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh) return;
    const box = new Box3().setFromObject(m);
    if (box.isEmpty()) return;
    const size = box.getSize(new Vector3()),
      where = box.getCenter(new Vector3());
    if (
      box.max.y >= f.floor + 1.4 &&
      box.min.y <= f.floor + 1.24 &&
      (Math.min(size.x, size.z) < 0.62 || size.y > 1.25)
    ) {
      const [x, z] = f.origin;
      const lastX = Math.min(f.w - 1, Math.floor((box.max.x - x) / f.pitch)),
        lastZ = Math.min(f.h - 1, Math.floor((box.max.z - z) / f.pitch));
      for (let j = Math.max(0, Math.floor((box.min.z - z) / f.pitch)); j <= lastZ; j++)
        for (let i = Math.max(0, Math.floor((box.min.x - x) / f.pitch)); i <= lastX; i++)
          if (f.solid[j * f.w + i]) high[j * f.w + i] = 1;
    }
    if (where.y - f.floor < 0.58 || where.y - f.floor > 1.45 || size.length() > 0.77 || size.length() < 0.01)
      return;
    const bucket = [Math.round(where.x * 1.8), Math.round(where.z * 1.8)].join("/");
    const entry = cells.get(bucket) ?? { sum: new Vector3(), n: 0 };
    entry.sum.add(where);
    entry.n++;
    cells.set(bucket, entry);
  });
  const subjects = Array.from(cells.values())
    .sort((a, b) => b.n - a.n)
    .filter((c) => c.n >= 3)
    .slice(0, 6)
    .map((c) => c.sum.multiplyScalar(1 / c.n).toArray() as Point);
  return { high, subjects };
}
function framing(f: Field, high: Uint8Array, eye: Tile, focus: Tile) {
  const [u, v] = dir(eye, focus),
    depth = distance(eye, focus);
  if (depth < 0.35) return -1;
  let score = 0;
  for (const yaw of [-0.85, -0.48, -0.25, 0, 0.25, 0.48, 0.85]) {
    const s = Math.sin(yaw),
      c = Math.cos(yaw),
      dx = c * u - s * v,
      dz = s * u + c * v;
    let open = 0;
    for (let k = 0.11; k <= 12; k += 0.91 * f.pitch) {
      const h = indexAt(f, [eye[0] + dx * k, eye[1] + dz * k]);
      if (h < 0 || (!f.ground[h] && !f.solid[h])) break;
      if (high[h]) {
        if (!yaw && k < depth - 0.24) return -1;
        // The first wide shot wants a visible background. A model can start
        // behind the wall of an open set. Avoid steering straight into
        // the empty side merely because that was the initial orbit angle.
        if (k > 0.8) score += 0.78 + (k >= depth - 0.24 ? Math.max(0, 1 - Math.abs(yaw) * 1.56) : 0);
        break;
      }
      open = k;
    }
    score += Math.min(1, open / Math.max(depth, 1.4));
  }
  return score / 12;
}
function plan(f: Field, root: Object3D, preferred: Tile): Move[] {
  const { high, subjects } = study(root, f);
  const targets: Point[] = [[f.focus[0], f.floor + 1.01, f.focus[1]], ...subjects];
  const starts: Tile[] = [];
  const stride = Math.ceil(Math.max(0.24 / f.pitch, Math.max(f.w, f.h) / 33));
  for (let y = 2; y < f.h; y += stride)
    for (let x = 2; x < f.w; x += stride) {
      const i = y * f.w + x;
      if (f.valid[i]) starts.push(world(f, i));
    }
  // A few extra samples in narrow corridors where a coarse lattice misses
  // the centreline. Never step across a disconnected patch of open floor.
  if (starts.length < 20) for (let i = 0; i < f.valid.length; i += 7) if (f.valid[i]) starts.push(world(f, i));
  const chosen: Move[] = [];
  const favor = dir(f.focus, preferred);
  function pick(detail: boolean, ending: boolean) {
    const previous = chosen[0];
    const ranked = (detail ? targets.slice(1) : targets.slice(0, 1))
      .flatMap((subject, k) => {
        const target = pair(subject);
        return starts.map((p) => {
          const d = distance(p, target),
            c = Math.min(0.63, f.clear[indexAt(f, p)] * f.pitch);
          const bearing = dir(f.focus, p),
            relative = dot(bearing, favor);
          const shift = previous ? dot(dir(f.focus, previous.a), bearing) : 0;
          const priority = detail ? -Math.abs(d - 1.15) - k * 0.24 : Math.min(d, 4.7) * 0.7;
          const grade = framing(f, high, p, target);
          const score =
            grade < 0
              ? -Infinity
              : priority +
                grade * (detail ? 0.85 : 2.3) +
                c * 0.95 +
                (!detail && ending ? 0.63 * (1 - Math.abs(shift)) : (detail ? 0.54 : 0.11) * relative);
          return { subject, p, score, d };
        });
      })
      .sort((a, b) => b.score - a.score);
    let best: Move | undefined;
    for (const s of ranked.slice(0, 40)) {
      if (!Number.isFinite(s.score)) continue;
      const a = s.p,
        sub = pair(s.subject);
      const [u, v] = dir(a, sub),
        ideal = detail ? 0.63 : ending ? 1.28 : 1.66;
      for (const angle of [0, 0.32, -0.32, 0.69, -0.69, 1.13, -1.13, 1.52, -1.52, 1.86, -1.86]) {
        const dx = Math.cos(angle) * u - Math.sin(angle) * v,
          dz = Math.sin(angle) * u + Math.cos(angle) * v;
        for (const amount of [1, 0.78, 0.53, 0.34]) {
          const travel = ideal * amount;
          const b: Tile = [a[0] + dx * travel, a[1] + dz * travel];
          if (!visible(f, a, b) || distance(sub, b) < (detail ? 0.61 : 1)) continue;
          const coverage = framing(f, high, b, sub);
          if (coverage < 0 || framing(f, high, mix(a, b, 0.5), sub) < 0) continue;
          const speed = dot(dir(a, sub), dir(b, sub));
          if (speed < 0.47) continue;
          const score =
            s.score +
            amount * 0.98 +
            coverage * 0.88 -
            Math.abs(Math.abs(angle) - (detail ? 1.38 : ending ? 1.18 : 0.54)) * 0.34;
          if (!best || score > best.score) best = { score, a, b, subject: s.subject };
          break;
        }
      }
    }
    if (best) chosen.push(best);
  }
  pick(false, false);
  if (!chosen.length) return [];
  if (subjects.length) pick(true, false);
  pick(false, true);
  return chosen;
}
function view(at: Tile, y: number, target: Point, fov: number): CameraPose {
  return { eye: [at[0], y, at[1]], target: [...target], fov };
}
/** Build camera moves in a frozen pose. Each shot pair travels over a fully
 * supported straight corridor. Transitions between corridors are cuts. */
export function interior(root: Object3D, seed: Reel, pose: StagePose) {
  const f = makeField(root);
  if (!f) throw Error("No open, level floor found at this scale.");
  const moves = plan(f, root, pair(pose.camera.eye));
  if (!moves.length) throw Error("No clear camera route. Try Walk to choose a path.");
  const aspect = screenRatio(seed.aspect);
  const lens = (n: number) =>
    Math.min(100, (Math.atan(Math.tan((n * Math.PI) / 360) / Math.min(1, aspect)) * 360) / Math.PI);
  const first = moves[0],
    end = moves.at(-1)!;
  const shots: Shot[] = [];
  function key(frame: number, camera: CameraPose, ease: Shot["ease"]) {
    shots.push({ id: uid(), frame, camera, caption: "", ease, turns: 0, objects: pose.objects });
  }
  key(0, view(first.a, f.floor + 1.62, first.subject, lens(61)), "smooth");
  key(122, view(first.b, f.floor + 1.33, first.subject, lens(53)), "ease-out");
  if (moves.length === 3) {
    const m = moves[1],
      y = Math.min(f.floor + 1.65, m.subject[1] + 0.27);
    key(123, view(m.a, y, m.subject, lens(39)), "cut");
    key(218, view(m.b, y + 0.145, m.subject, lens(33)), "linear");
  }
  const n = shots.at(-1)!.frame + 1;
  key(n, view(end.b, f.floor + 1.19, end.subject, lens(52)), "cut");
  key(n + 141, view(end.a, f.floor + 1.67, end.subject, lens(61)), "smooth");
  const { track: _, ...base } = seed;
  return { ...base, clips: {}, eyeLevel: true, shots, style: { ...seed.style, grid: false } };
}
