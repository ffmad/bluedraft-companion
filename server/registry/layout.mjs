import { check, mm } from "./geometry.mjs";

export const keyPattern = "^[a-z][a-z0-9_-]{0,62}$";
export function id(name) {
  check(
    typeof name === "string" && new RegExp(keyPattern).test(name),
    "Use a lowercase identifier (letters, digits, _ and -)",
  );
  return name;
}
export function fields(obj, names) {
  check(
    obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every((k) => names.includes(k)),
    "Unknown or invalid fields. Expected " + names.join(", "),
  );
}
const number = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const vector = (v, len, min) => Array.isArray(v) && v.length === len && v.every((n) => number(n, min, 1e6));
const axes = (deg) => {
  const y = (deg * Math.PI) / 180;
  return [
    [Math.cos(y), -Math.sin(y)],
    [Math.sin(y), Math.cos(y)],
  ];
};
const dot = ([x, z], [a, b]) => x * a + z * b;
const delta = (a, b) => [a.x - b.x, a.z - b.z];
const extent = (part, axis) =>
  (Math.abs(dot(axis, part.axes[0])) * part.size[0] + Math.abs(dot(axis, part.axes[1])) * part.size[2]) / 2;
const tolerance = 0.01; // mm, accommodates quantized vertex coordinates

export function inspectItem(item) {
  fields(item, [
    "id",
    "asset",
    "sizeMm",
    "shape",
    "finish",
    "color",
    "metal",
    "roughness",
    "support",
    "positionMm",
    "baseMm",
    "rotationDeg",
    "marginMm",
  ]);
  id(item.id);
  check(item.id !== "ground", "ground is reserved");
  check(
    vector(item.positionMm ?? [0, 0], 2, -1e6) &&
      number(item.rotationDeg ?? 0, -360, 360) &&
      number(item.marginMm ?? 0, 0, 1e5),
    "Expected [x,z] millimetres, degrees and a nonnegative edge margin",
  );
  if (item.support !== undefined) id(item.support);
  if (item.asset !== undefined) {
    id(item.asset);
    check(
      ["sizeMm", "baseMm", "shape", "finish", "color", "metal", "roughness"].every((k) => !(k in item)),
      "Use the model's real dimensions and a support. Only structural primitives can specify a base elevation",
    );
  } else {
    check(vector(item.sizeMm, 3, 0.01), "A structural part needs positive sizeMm [width,height,depth]");
    check(item.finish === undefined || ["oak", "parquet"].includes(item.finish), "Unknown finish");
    check(
      ["box", "rounded", "cylinder"].includes(item.shape ?? "box") &&
        (item.shape !== "cylinder" || item.sizeMm[0] === item.sizeMm[2]),
      "Cylinders require equal width and depth",
    );
    check(
      number(item.baseMm ?? 0, 0, 1e6) &&
        (item.baseMm === undefined || !item.support || item.support === "ground"),
      "A fixed structural elevation is measured from ground only",
    );
    check(
      /^#[a-f0-9]{6}$/i.test(item.color ?? "#d0ccc4") &&
        number(item.metal ?? 0, 0, 1) &&
        number(item.roughness ?? 0.65, 0, 1),
      "Expected #RRGGBB and roughness/metal in 0..1",
    );
  }
}

// Y-up, metres in glTF, millimetres at the agent boundary. Project each
// oriented footprint onto both objects' axes (separating axis theorem).
export function layout(items, assets) {
  check(Array.isArray(items) && items.length <= 384, "Scene exceeds 384 instances");
  const transform = (part, [x, y, z], size) => ({
    x: part.x + x * part.axes[0][0] + z * part.axes[1][0],
    z: part.z + x * part.axes[0][1] + z * part.axes[1][1],
    base: part.base + y,
    axes: part.axes,
    size,
  });
  const index = new Map(),
    solved = new Map(),
    visiting = new Set(),
    issues = [];
  for (const item of items) {
    inspectItem(item);
    check(!index.has(item.id), "Duplicate instance " + item.id);
    index.set(item.id, item);
  }
  function place(key) {
    if (solved.has(key)) return solved.get(key);
    check(!visiting.has(key), "Support cycle at " + key);
    visiting.add(key);
    const a = index.get(key);
    check(a, "Unknown support " + key);
    const support = a.support ?? "ground";
    const parent = support === "ground" ? null : place(support);
    check(
      !parent || parent.hasSurface,
      "Name a rectangular support surface. Imported bounds do not guarantee a flat top",
    );
    const size = a.asset ? assets.get(a.asset)?.size : a.sizeMm;
    check(size, "Import asset " + a.asset + " first");
    const plane = parent?.plane;
    const [u, v] = a.positionMm ?? [0, 0],
      frame = parent?.axes ?? axes(0);
    const p = {
      id: key,
      asset: a.asset,
      support,
      size,
      finish: a.finish,
      shape: a.shape ?? "box",
      color: a.color ?? "#d0ccc4",
      metal: a.metal ?? 0,
      roughness: a.roughness ?? 0.65,
      x: (plane?.x ?? 0) + u * frame[0][0] + v * frame[1][0],
      z: (plane?.z ?? 0) + u * frame[0][1] + v * frame[1][1],
      base: parent ? plane.base : (a.baseMm ?? 0),
      yaw: ((parent?.yaw ?? 0) + (a.rotationDeg ?? 0)) % 360,
    };
    const asset = assets.get(a.asset);
    p.axes = axes(p.yaw);
    const section = asset?.plane;
    p.hasSurface = a.asset ? !!section || !!asset.surface : p.shape !== "cylinder";
    if (p.hasSurface)
      p.plane = transform(
        p,
        section?.centerMm ?? [0, size[1], 0],
        section ? [section.sizeMm[0], 0, section.sizeMm[1]] : size,
      );
    if (asset?.solids) p.solids = asset.solids.map((b) => transform(p, b.center, b.size));
    if (parent) {
      p.edgeMm = mm(
        Math.min(
          ...frame.map(
            (axis, k) => plane.size[k * 2] / 2 - Math.abs(dot(delta(p, plane), axis)) - extent(p, axis),
          ),
        ),
      );
      if (p.edgeMm + tolerance < (a.marginMm ?? 0))
        issues.push({ kind: "overhang", id: key, support, edgeMm: p.edgeMm, requiredMm: a.marginMm ?? 0 });
    } else check(!a.marginMm, "Ground has no finite edge margin");
    visiting.delete(key);
    solved.set(key, p);
    return p;
  }
  const placed = items.map((a) => place(a.id));
  function separation(a, b) {
    if (Math.min(a.base + a.size[1], b.base + b.size[1]) - Math.max(a.base, b.base) <= tolerance)
      return Infinity;
    return Math.max(
      ...[...a.axes, ...b.axes].map(
        (axis) => Math.abs(dot(delta(a, b), axis)) - extent(a, axis) - extent(b, axis),
      ),
    );
  }
  const gaps = [];
  for (let i = 0; i < placed.length; i++) {
    const a = placed[i];
    for (const b of placed.slice(i + 1)) {
      let gap = separation(a, b);
      if (!Number.isFinite(gap)) continue;
      if (gap < -tolerance && Boolean(a.solids) !== Boolean(b.solids)) {
        const room = a.solids ? a : b,
          other = a.solids ? b : a;
        gap = Math.min(...room.solids.map((s) => separation(s, other)));
        if (!Number.isFinite(gap)) continue;
      }
      if (gap < -tolerance) issues.push({ kind: "overlap", ids: [a.id, b.id], penetrationMm: mm(-gap) });
      if (a.asset && b.asset && gaps.length < 64) gaps.push({ ids: [a.id, b.id], axisGapMm: mm(gap) });
    }
  }
  const summary = (p) => ({
    id: p.id,
    support: p.support,
    baseCenterMm: [p.x, p.base, p.z].map(mm),
    rotationDeg: p.yaw,
    sizeMm: p.size,
    edgeMm: p.edgeMm,
  });
  return {
    placed,
    report: {
      valid: issues.length === 0 && placed.length > 0,
      count: placed.length,
      issues: issues.slice(0, 40),
      issueCount: issues.length,
      models: placed.filter((p) => p.asset).map(summary),
      gaps,
      surfaces: placed.filter((p) => p.hasSurface).map((p) => p.id),
    },
  };
}

export function blueprint(name, parts) {
  const width = 2 * Math.max(1, ...parts.map((p) => Math.ceil(Math.abs(p.x) + extent(p, [1, 0]))));
  const depth = 2 * Math.max(1, ...parts.map((p) => Math.ceil(Math.abs(p.z) + extent(p, [0, 1]))));
  const height = Math.max(1, ...parts.map((p) => Math.ceil(p.base + p.size[1])));
  const lines = [
    "[meta]",
    "name=" + JSON.stringify(name),
    'units="mm"',
    "[envelope]",
    "width=" + width,
    "height=" + height,
    "depth=" + depth,
  ];
  for (const p of parts) {
    lines.push(
      "",
      "[[parts]]",
      "id=" + JSON.stringify(p.id),
      "size=" + JSON.stringify(p.size),
      "pos=" + JSON.stringify([p.x, p.base + p.size[1] / 2, p.z].map(mm)),
      "rot_deg=" + JSON.stringify([0, p.yaw, 0]),
      'role="structure"',
      'detail_level="shell"',
    );
  }
  return lines.join("\n") + "\n";
}
