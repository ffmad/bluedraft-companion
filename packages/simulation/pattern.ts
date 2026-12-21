import { Mesh, Object3D, Vector3 as V } from "three";

// Recover only verified rectangular sewing patches. Never infer a seam from
// a triangle count or filename. Unknown topology stays in the ordinary viewer.
export function part(m: Mesh) {
  return m.parent?.name.match(/^(carry|trim|body)$/)?.[1] ?? m.name;
}
export function finish(m: Mesh) {
  return ([m.material].flat()[0]?.name || "").replace(/^[^_]+_/, "");
}
export function garment(root: Object3D) {
  const pieces: Mesh[] = [];
  let loop = false;
  root.traverse((o) => {
    if (o.userData.port === "charm") loop = true;
    const m = o as Mesh;
    if (m.isMesh && !("isSkinnedMesh" in m) && !m.morphTargetInfluences?.length && /^(carry|body|trim)$/.test(part(m)))
      pieces.push(m);
  });
  const body = pieces.find((m) => part(m) === "body" && finish(m) === "cloth");
  const web = pieces.find((m) => part(m) === "carry" && finish(m) === "web");
  if (!loop || !body || !web) return;
  const grids = patches(body);
  const top = grids.at(-2),
    back = grids.at(-5);
  if (!top || !back || grids.length < 5 || top.rows < 5 || top.cols < 10 || top.cols !== back.cols || back.rows < 10)
    return;
  return { pieces, body, web, top, back, front: grids.length === 6 ? grids[0] : undefined };
}
export function patches(m: Mesh) {
  const g = m.geometry,
    idx = g.index?.array,
    out: { start: number; cols: number; rows: number; offset: number }[] = [];
  if (!idx) return out;
  for (let k = 0; k + 5 < idx.length; ) {
    const b = idx[k],
      cols = Math.max(idx[k + 1], idx[k + 2]) - b - 1;
    if (cols < 4 || cols > 4096 || idx[k + 3] !== b || Math.min(idx[k + 1], idx[k + 2]) !== b + 1) {
      k += 3;
      continue;
    }
    let j = k;
    for (; j + 5 < idx.length; j += 6) {
      const u = (j - k) / 6,
        a = b + u + Math.floor(u / (cols - 1));
      if (
        idx[j] !== a ||
        idx[j + 3] !== a ||
        idx[j + 1] + idx[j + 2] !== 2 * a + 2 + cols ||
        idx[j + 4] + idx[j + 5] !== 2 * a + 1 + 2 * cols ||
        Math.max(idx[j + 1], idx[j + 2]) !== a + cols + 1
      )
        break;
    }
    if ((j - k) % (6 * (cols - 1)) === 0 && j > k)
      out.push({ start: b, cols, rows: 1 + (j - k) / (6 * (cols - 1)), offset: k });
    k = Math.max(k + 3, j);
  }
  return out;
}
export type Pattern = NonNullable<ReturnType<typeof garment>>;
export type Patch = ReturnType<typeof patches>[number];
export function position(m: Mesh, i: number) {
  return new V().fromBufferAttribute(m.geometry.attributes.position, i).applyMatrix4(m.matrixWorld);
}
export function spine(m: Mesh, g: Patch) {
  return Array.from({ length: g.rows }, (_, j) => {
    const at = g.start + g.cols * j;
    const c = new V();
    for (let i = 0; i < g.cols - 1; i++) c.add(position(m, at + i));
    return c.divideScalar(g.cols - 1);
  });
}
