import * as T from "three";

// Some path tracers import baseColorTexture but ignore COLOR_0. Give every
// prototype a small, shared texture. The live InstancedMesh is never edited.
// Four texels around every edge repeat the nearest point of its triangle.
export function coverAtlas(colors: T.BufferAttribute | T.InterleavedBufferAttribute, name: string) {
  if (!colors.count || colors.count % 3 !== 0) throw Error("Cover needs non-indexed triangles.");
  const tile = 16,
    pad = 4,
    edge = tile - 1 - 2 * pad,
    n = colors.count / 3;
  const columns = T.MathUtils.ceilPowerOfTwo(Math.ceil(Math.sqrt(n)));
  const w = columns * tile,
    h = T.MathUtils.ceilPowerOfTwo(Math.ceil(n / columns)) * tile;
  const bytes = new Uint8Array(w * h * 4),
    st = new Float32Array(colors.count * 2);
  const a = new T.Color(),
    b = new T.Color(),
    c = new T.Color(),
    srgb = new T.Color();
  for (let f = 0; f < n; f++) {
    const x = (f % columns) * tile,
      y = Math.floor(f / columns) * tile;
    const u = x + pad + 0.5,
      v = y + pad + 0.5;
    st.set([u / w, v / h, (u + edge) / w, v / h, u / w, (v + edge) / h], 6 * f);
    a.fromBufferAttribute(colors, 3 * f);
    b.fromBufferAttribute(colors, 3 * f + 1);
    c.fromBufferAttribute(colors, 3 * f + 2);
    for (let j = 0; j < tile; j++)
      for (let i = 0; i < tile; i++) {
        let s = Math.max(0, (i - pad) / edge),
          t = Math.max(0, (j - pad) / edge);
        if (s + t > 1) {
          s = T.MathUtils.clamp((1 + s - t) * 0.5, 0, 1);
          t = 1 - s;
        }
        const r = 1 - s - t,
          k = 4 * ((y + j) * w + x + i);
        srgb
          .setRGB(r * a.r + s * b.r + t * c.r, r * a.g + s * b.g + t * c.g, r * a.b + s * b.b + t * c.b)
          .convertLinearToSRGB();
        bytes[k] = Math.round(255 * T.MathUtils.clamp(srgb.r, 0, 1));
        bytes[k + 1] = Math.round(255 * T.MathUtils.clamp(srgb.g, 0, 1));
        bytes[k + 2] = Math.round(255 * T.MathUtils.clamp(srgb.b, 0, 1));
        bytes[k + 3] = 255;
      }
  }
  const map = new T.DataTexture(bytes, w, h);
  map.name = name + " surface";
  map.colorSpace = T.SRGBColorSpace;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return { map, uv: new T.BufferAttribute(st, 2) };
}
