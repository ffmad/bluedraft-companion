import { Box3, Vector3, type Mesh, type Object3D, type PerspectiveCamera } from "three/webgpu";
import { readCamera, smooth, type Cue, type Score, type Shot } from "./score.ts";
import { findEmitter } from "./emitter.ts";
import { fitBox } from "./framing.ts";

export type Presentation = "technical" | "paper";
export type DirectionHints = {
  focus?: string;
  /** Exact exposed liquid mesh, or false to suppress vapour. */
  emitter?: string | false;
  support?: string;
  seat?: string;
  surround?: "studio" | "cafe";
  room?: "storefront" | "reading-room";
  presentation?: Presentation;
  /** Optional explicit child order. Names identify authored nodes, never generated geometry. */
  order?: string[];
};
type Leaf = { mesh: Mesh; pos: Vector3 };
type Branch = { obj: Object3D; box: Box3; leaves: Leaf[]; children: Branch[] };
const center = (box: Box3) => box.getCenter(new Vector3());
const size = (box: Box3) => box.getSize(new Vector3());
const radius = (box: Box3) => size(box).length();
const rule = (text: string, re: RegExp) => re.test(text.toLowerCase().replace(/[^a-z0-9]+/g, " "));
const isSeat = /\b(chair|seat|stool|banquette)\b/;
const isCup = /\b(matcha|coffee|tea|cup|latte|mug|cappuccino)\b/;
const isTable = /\b(tabletop|table|pedestal|countertop)\b/;
const functional = /\b(switch|dial|button|display|screen|trigger|keypad|knob|lid|pivot|lens|spindle)\b/;

/** Plan around real GLB groups, including nested pivots and child placement.
 * Bounds belong to the normalized presentation space. Nothing is reparented.
 * Siblings of comparable importance arrive together, whole subtrees stay contiguous. */
export function directAssembly(root: Object3D, nodes: Leaf[], hints: DirectionHints = {}) {
  const order = Array.isArray(hints.order) ? hints.order : [];
  const lookup = new Map(nodes.map((n) => [n.mesh as Object3D, n]));
  const ordered: Branch[] = [];
  function collect(obj: Object3D): Branch | undefined {
    if (!obj.visible) return;
    const own = lookup.get(obj);
    const box = new Box3();
    if (own) {
      const m = own.mesh;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      if (m.geometry.boundingBox) box.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);
      if ((m as Mesh & { isInstancedMesh?: boolean }).isInstancedMesh) box.setFromObject(m);
    }
    const children = obj.children.map(collect).filter((b): b is Branch => !!b);
    for (const c of children) box.union(c.box);
    if (!own && !children.length) return;
    const rank = (b: Branch) => {
      const n = order.indexOf(b.obj.name);
      if (n >= 0) return n - 10000;
      // Register the largest supporting component before its attachments.
      return b.box.min.y - radius(b.box) * 0.48;
    };
    children.sort((a, b) => rank(a) - rank(b));
    const branch = { obj, box, children, leaves: [...(own ? [own] : []), ...children.flatMap((c) => c.leaves)] };
    ordered.push(branch);
    return branch;
  }
  const whole = collect(root)!;
  const find = (key: string | undefined, pattern: RegExp) =>
    (key && ordered.find((b) => b.obj.name === key)) ||
    ordered
      .filter((b) => b !== whole && rule(b.obj.name, pattern))
      .sort((a, b) => b.leaves.length - a.leaves.length)[0];
  const cup = find(hints.focus, isCup),
    table = find(hints.support, isTable),
    seat = find(hints.seat, isSeat);
  const cafe =
    hints.surround !== "studio" &&
    !!(
      cup &&
      table &&
      seat &&
      cup !== seat &&
      cup !== table &&
      cup.box.min.y >= table.box.max.y - radius(whole.box) * 0.04 &&
      radius(cup.box) < radius(table.box) * 0.7
    );
  // Direct a narrow counter-service space from the material combination.
  // An authored room cue always wins. No project or asset names are used.
  const fabrics = (branch?: Branch) =>
    branch?.leaves.flatMap(({ mesh }) => [mesh.material].flat().map((m) => m?.name || "")).join(" ") || "";
  const storefront =
    cafe &&
    (hints.room === "storefront" ||
      (hints.room !== "reading-room" &&
        /marble|breccia|stone|granite/i.test(fabrics(table)) &&
        /velvet|velour|upholster/i.test(fabrics(seat))));
  const hero = cafe ? cup : undefined;
  const emitter = findEmitter(
    nodes.map((n) => n.mesh),
    cup?.leaves.map((n) => n.mesh) ?? [],
    hints.emitter,
  );
  const disk = find(undefined, /\b(saucer|coaster)\b/);
  const art = find(undefined, /\b(rosetta|foam|crema|latte art)\b/);
  const detail =
    hero ||
    (hints.focus ? find(hints.focus, /^$/) : undefined) ||
    ordered
      .filter(
        (b) => b !== whole && radius(b.box) > radius(whole.box) * 0.06 && radius(b.box) < radius(whole.box) * 0.76,
      )
      .sort((a, b) => {
        const weight = (x: Branch) =>
          (rule(x.obj.name, functional) ? 3 : 0) +
          Math.min(x.leaves.length, 10) * 0.04 +
          radius(x.box) / radius(whole.box);
        return weight(b) - weight(a);
      })[0];
  const subject = (hero?.box || whole.box).clone();
  if (hero && disk) subject.union(disk.box);
  const feature = new Set([...(hero?.leaves || []), ...(hero ? disk?.leaves || [] : [])].map((n) => n.mesh));
  const cues = new Map<Mesh, Cue>();
  function sequence(branch: Branch, start: number, end: number) {
    const leaf = lookup.get(branch.obj);
    if (leaf) cues.set(leaf.mesh, { start, land: start + 0.47, lift: 0, order: start / 16 });
    const total = branch.children.reduce((sum, c) => sum + Math.sqrt(c.leaves.length), 0);
    let cursor = start + (leaf ? 0.15 : 0);
    for (const c of branch.children) {
      const span = ((end - start) * Math.sqrt(c.leaves.length)) / total;
      sequence(c, cursor, cursor + span);
      cursor += span;
    }
  }
  sequence(whole, 2.84, 14.5);
  if (hero && table && seat) {
    sequence(hero, 2.55, 5.8);
    if (disk) sequence(disk, 4.1, 4.65);
    sequence(table, 10, 13.2);
    sequence(seat, 14.35, 17.9);
    for (const n of hero.leaves) {
      const name = n.mesh.name;
      const start = rule(name, /\b(bowl|cup|body)\b/)
        ? 2.6
        : rule(name, /\b(strap|handle)\b/)
          ? 3.5
          : rule(name, /\b(rosetta|foam|crema)\b/)
            ? 5.55
            : rule(name, /\b(tea|infusion|liquid)\b/)
              ? 4.92
              : cues.get(n.mesh)!.start;
      cues.set(n.mesh, { start, land: start + 0.47, lift: 0, order: start / 6 });
    }
    for (const n of table.leaves) {
      // Unfold the tabletop from the existing place setting, then grow its support downward.
      const start = 9.75 + ((table.box.max.y - n.pos.y) / Math.max(0.01, size(table.box).y)) * 3.4;
      cues.set(n.mesh, { start, land: start + 0.47, lift: 0, order: start / 16 });
    }
  }
  const chapters: Shot[] = [];
  if (hero) {
    const key = (
      time: number,
      pan: number,
      elev: number,
      b: Box3,
      span: number,
      fov: number,
      vertical = 0,
      lean = 0,
    ) => {
      const c = center(b);
      chapters.push([time, pan, elev, lean, span * 1.04, span, c.x, c.y + vertical, c.z, fov, 0.82]);
    };
    const small = Math.max(size(subject).x, size(subject).z);
    const rim = art?.box || hero.box;
    const full = radius(whole.box);
    const all = whole.box;
    key(0, -13, 67, subject, small * 1.28, 29);
    key(2.75, 5, 47, subject, small * 1.2, 30);
    key(4.75, 12, 26, subject, small * 1.06, 29, small * 0.035);
    key(6.12, 18, 45, subject, small * 1.04, 27);
    key(8.25, 2, 82, rim, small * 0.91, 26);
    key(9.56, -4, 76, rim, small * 0.96, 27);
    key(12.2, -18, 49, subject, full * 0.48, 31, -full * 0.062);
    key(15.6, -24, 26, all, full * 0.82, 34);
    key(18.7, -12, 19, all, full * 0.79, 35);
    if (storefront) {
      // Looking down the aisle, then across the counter and back to the
      // service. Maintain a clear path between near and distant tables.
      key(21.4, 2, 11, all, full * 1.02, 41, full * 0.1);
      key(23.5, -6, 1.8, all, full * 1.5, 54, full * 0.4);
      key(25.5, -33, 2, all, full * 1.34, 55, full * 0.37);
      key(26.65, -32, 6, all, full * 0.97, 50, full * 0.28);
      key(28.15, -16, 14, subject, full * 0.39, 41, full * 0.015);
      key(30, -3, 28, subject, small * 2.08, 35, small * 0.15);
      key(32, 14, 46, subject, small * 1.45, 33, small * 0.055);
    } else {
      key(21.4, 1, 14, all, full * 0.91, 39, full * 0.041);
      key(24, 12, 6, all, full * 1.2, 48, full * 0.207);
      key(25.6, 17, 7, all, full * 1.03, 46, full * 0.19);
      key(27.9, 22, 11, subject, full * 0.4, 40, full * 0.023);
      key(30, 8, 22, subject, small * 2.02, 34, small * 0.19);
      key(32, 2, 30, subject, small * 1.74, 33, small * 0.11);
    }
  }
  function place(camera: PerspectiveCamera, t: number) {
    const shot = readCamera(chapters, t);
    const target = new Vector3(shot.x, shot.y, shot.z);
    const frame = Math.max(shot.width / camera.aspect, shot.height);
    const dist = frame / (2 * Math.tan((shot.fov * Math.PI) / 360));
    camera.fov = shot.fov;
    camera.position
      .setFromSphericalCoords(dist, ((90 - shot.elevation) * Math.PI) / 180, (shot.pan * Math.PI) / 180)
      .add(target);
    camera.lookAt(target);
    return dist;
  }
  function insert(camera: PerspectiveCamera, time: number, fitted: number) {
    if (!detail || !Number.isFinite(radius(detail.box)) || radius(detail.box) < 0.001) return fitted;
    const k = smooth(6.52, 9.8, time) * smooth(14.24, 11.4, time);
    if (k <= 0) return fitted;
    const box = detail.box.clone().expandByScalar(radius(whole.box) * 0.062);
    const fit = fitBox(camera, box, camera.aspect, 0.75, 0.65);
    const distance = Math.max(fitted * 0.28, fit.distance);
    const position = new Vector3(0, 0, distance).applyQuaternion(camera.quaternion).add(fit.center);
    camera.position.lerp(position, k);
    return fitted + (distance - fitted) * k;
  }
  return {
    cafe,
    storefront,
    emitter,
    hero,
    table,
    seat,
    subject,
    art,
    detail,
    cues,
    feature,
    whole,
    place,
    insert,
    chapters,
    presentation: (hints.presentation === "paper" || hints.presentation === "technical"
      ? hints.presentation
      : cafe
        ? "paper"
        : "technical") as Presentation,
  };
}
// Use the active parts and their rest envelope so moving an assembly
// keeps both the lifted component and its support surface in frame.
export function fitDetail(camera: PerspectiveCamera, rest: Box3, parts: Iterable<Mesh>, usable: number) {
  const bounds = rest.clone();
  const part = new Box3();
  for (const mesh of parts) {
    mesh.updateWorldMatrix(true, false);
    if ("isInstancedMesh" in mesh || "isSkinnedMesh" in mesh) bounds.union(part.setFromObject(mesh));
    else {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox)
        bounds.union(part.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld));
    }
  }
  return fitBox(camera, bounds, camera.aspect, 0.88, 0.94 * usable);
}

export function applyDirection(plan: ReturnType<typeof directAssembly>, score: Score): Score {
  if (!plan.cafe) return score;
  // Only the chair moves in this presentation. The place setting stays in contact.
  return {
    ...score,
    shots: plan.chapters,
    phase: (name, t) => (rule(name, /\b(chair|seat|stool)\b/) ? smooth(22, 25.3, t) * 0.42 : 0),
  };
}
