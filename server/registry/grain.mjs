// Deterministic, tileable oak grain for workshop primitives. Monochrome
// sRGB modulation preserves the specified finish color on a shared material.
export function grain(planks) {
  const width = 768,
    height = 384,
    tau = 2 * Math.PI;
  const pixels = new Uint8Array((width * 3 + 1) * height);
  const lines = Array.from({ length: 48 }, (_, i) => Math.sin(i * 45.23));
  let seed = 184;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (x / width) * tau,
        t = (y / height) * tau;
      const h =
        t + 0.038 * Math.sin(s + 3 * t) + 0.011 * Math.sin(s * 3 + 7 * t) + 0.007 * Math.sin(9 * t - 5 * s);
      const a = 18 * h + Math.sin(2 * s + h * 10) + 0.25 * Math.sin(5 * s);
      const rings = 9 * Math.sin(a) + 4 * Math.cos(3 * a) + 3 * Math.cos(6 * a);
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain =
        (seed / 4294967296 - 0.5) * 16 +
        6 * Math.sin(141 * h + Math.cos(5 * s)) +
        5 * Math.sin(89 * h + Math.sin(2 * s));
      let channel = 218 + rings + grain + 3 * Math.cos(4 * s + t) + lines[Math.floor((y * 48) / height)] * 3;
      if (planks) {
        const row = Math.floor((y * 18) / height);
        const joint = (x + row * 173) % 384;
        const edge = Math.min((y * 18) % height, height - ((y * 18) % height)) / 18;
        channel += 12 * Math.sin(row * 9.78 + Math.floor((x + row * 173) / 384) * 4.4);
        if (joint === 0 || edge < 0.5) channel *= 0.73;
      }
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) pixels[offset + c] = Math.min(255, channel - c * (235 - channel) * 0.13);
    }
  }
  return { width, height, pixels };
}
