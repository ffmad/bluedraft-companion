import { Vector3 as V } from "three";
// Orthographic z buffer from rendered triangles on both sides of the contact.
// Mesh hull depths reported by the solver are not used.

export function coverage(live) {
  const origin = live.chain.anchor,
    N = 480,
    px = 1800;
  const grid = new Float32Array(N * N).fill(-Infinity);
  const low = new Float32Array(N * N);
  const a = new V(),
    b = new V(),
    c = new V();
  function map(m, depth, sign) {
    if (!m.isMesh) return;
    const g = m.geometry;
    const v = (i, p) => {
      m.getVertexPosition(g.index?.getX(i) ?? i, p)
        .applyMatrix4(m.matrixWorld)
        .sub(origin);
      p.x = p.x * px + N * 0.5;
      p.y = p.y * px + N * 0.74;
      p.z *= sign * 1000;
    };
    for (let i = 0; i < (g.index?.count ?? g.attributes.position.count); i += 3) {
      v(i, a);
      v(i + 1, b);
      v(i + 2, c);
      const l = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x))),
        r = Math.min(N - 1, Math.max(a.x, b.x, c.x));
      const y0 = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y))),
        y1 = Math.min(N - 1, Math.max(a.y, b.y, c.y));
      if (l > r || y0 > y1) continue;
      const dx = b.x - a.x,
        dy = b.y - a.y,
        ex = c.x - a.x,
        ey = c.y - a.y,
        den = dx * ey - ex * dy;
      for (let y = y0; y <= y1; y++)
        for (let x = l; x <= r; x++) {
          const u = ((x - a.x) * ey - ex * (y - a.y)) / den,
            v = ((y - a.y) * dx - dy * (x - a.x)) / den;
          if (u >= 0 && v >= 0 && u + v <= 1) {
            const k = y * N + x;
            depth[k] = Math.max(depth[k], a.z + (b.z - a.z) * u + (c.z - a.z) * v);
          }
        }
    }
  }
  for (const m of live.rig.panel.meshes) map(m, grid, 1);
  const scores = {};
  for (const b of live.chain.items) {
    low.fill(-Infinity);
    for (const p of b.parts) p.traverse((m) => map(m, low, -1));
    if (b.cable) map(b.cable, low, -1);
    let d = -Infinity,
      n = 0;
    for (let k = 0; k < low.length; k++) {
      const dz = grid[k] + low[k];
      if (dz > 0) n++;
      d = Math.max(d, dz);
    }
    if (n) scores[b.m.id] = [+d.toFixed(3), n];
  }
  return scores;
}
