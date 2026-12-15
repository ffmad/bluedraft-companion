import * as T from "three";

// Subtract an intersection of negative half spaces from a rigid export copy.
// Retain the positive fragment of each polygon, then split only what remains.
// The same five planes are used by Three.js local clipping in the live view.
export function outsideVolume(g: T.BufferGeometry, planes: T.Plane[]) {
  if (!planes.length) return g;
  const position = g.getAttribute("position");
  const count = position.count;
  const src = g.index?.array ?? Uint32Array.from({ length: count }, (_, i) => i);
  const distances = planes.map((p) => {
    const d = new Float64Array(count);
    const v = new T.Vector3();
    for (let i = 0; i < count; i++) d[i] = p.distanceToPoint(v.fromBufferAttribute(position, i));
    return d;
  });
  if (distances.some((d) => d.every((v) => v >= 0))) return g;
  if (Object.keys(g.morphAttributes).length) throw Error("Export a rigid model to cut a viewing window.");
  const indices: number[] = [],
    created: { a: number; b: number; t: number }[] = [];
  const groups: { start: number; count: number; materialIndex?: number }[] = [];
  // Added vertices only need to store their signed distances to later planes.
  const extra = planes.map(() => [] as number[]);
  const dist = (j: number, i: number) => (i < count ? distances[j][i] : extra[j][i - count]);
  const edgeCache = planes.map(() => new Map<number, number>());
  const intersection = (j: number, a: number, b: number) => {
    const key = a < b ? a * 0x4000000 + b : b * 0x4000000 + a;
    const old = edgeCache[j].get(key);
    if (old !== undefined) return old;
    const t = dist(j, a) / (dist(j, a) - dist(j, b));
    if (t <= 1e-9) return a;
    if (t >= 1 - 1e-9) return b;
    const i = created.length;
    for (let k = j + 1; k < planes.length; k++) extra[k][i] = (1 - t) * dist(k, a) + t * dist(k, b);
    created.push({ a, b, t });
    edgeCache[j].set(key, count + i);
    return count + i;
  };
  const append = (p: number[]) => {
    for (let k = 2; k < p.length; k++) {
      const a = p[0],
        b = p[k - 1],
        c = p[k];
      if (a !== b && b !== c && a !== c) indices.push(a, b, c);
    }
  };
  const sets = g.groups.length ? g.groups : [{ start: 0, count: src.length, materialIndex: 0 }];
  for (const set of sets) {
    const start = indices.length;
    for (let i = set.start; i < set.start + set.count; i += 3) {
      const a = src[i],
        b = src[i + 1],
        c = src[i + 2];
      if (distances.some((d) => d[a] >= 0 && d[b] >= 0 && d[c] >= 0)) {
        indices.push(a, b, c);
        continue;
      }
      let rest = [a, b, c];
      for (let j = 0; j < planes.length && rest.length > 2; j++) {
        const outside: number[] = [],
          inside: number[] = [];
        for (let k = 0; k < rest.length; k++) {
          const x = rest[k],
            y = rest[(k + 1) % rest.length],
            outer = dist(j, x) >= 0;
          (outer ? outside : inside).push(x);
          if (outer !== dist(j, y) >= 0) {
            const cut = intersection(j, x, y);
            outside.push(cut);
            inside.push(cut);
          }
        }
        append(outside);
        rest = inside;
      }
    }
    if (indices.length > start)
      groups.push({ start, count: indices.length - start, materialIndex: set.materialIndex });
  }
  if (indices.length === 0) return null;
  const next = new T.BufferGeometry();
  const used = Array.from(new Set(indices)),
    order = new Uint32Array(count + created.length);
  used.forEach((id, i) => (order[id] = i));
  next.setIndex(indices.map((id) => order[id]));
  if (g.groups.length) for (const item of groups) next.addGroup(item.start, item.count, item.materialIndex);
  for (const [name, a] of Object.entries(g.attributes)) {
    const size = a.itemSize;
    const buf = new Float32Array(size * (count + created.length));
    for (let i = 0; i < count; i++) for (let k = 0; k < size; k++) buf[size * i + k] = a.getComponent(i, k);
    for (let i = 0; i < created.length; i++) {
      const v = created[i],
        offset = size * (count + i);
      for (let k = 0; k < size; k++) buf[offset + k] = buf[size * v.a + k] * (1 - v.t) + buf[size * v.b + k] * v.t;
      if (name === "normal" || name === "tangent") {
        const length = Math.hypot(buf[offset], buf[offset + 1], buf[offset + 2]);
        if (length > 1e-8) for (let k = 0; k < 3; k++) buf[offset + k] /= length;
        else for (let k = 0; k < 3; k++) buf[offset + k] = buf[v.a * size + k];
        if (size === 4) buf[offset + 3] = buf[offset + 3] < 0 ? -1 : 1;
      }
    }
    const out = new Float32Array(used.length * size);
    used.forEach((id, i) => {
      for (let k = 0; k < size; k++) out[i * size + k] = buf[id * size + k];
    });
    next.setAttribute(name, new T.BufferAttribute(out, size));
  }
  return next;
}

export function cutCopy(actor: T.Object3D, planes: T.Plane[], created: Set<T.BufferGeometry>) {
  actor.updateWorldMatrix(true, true);
  actor.traverse((node) => {
    if (!(node instanceof T.Mesh)) return;
    const toMesh = node.matrixWorld.clone().invert().multiply(actor.matrixWorld);
    const geometry = outsideVolume(
      node.geometry,
      planes.map((p) => p.clone().applyMatrix4(toMesh)),
    );
    if (!geometry) {
      node.visible = false;
      return;
    }
    if (geometry !== node.geometry) {
      node.geometry = geometry;
      created.add(geometry);
    }
  });
}
