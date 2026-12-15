// A shared predictor for the one resize between a normalized study and a
// capture cutout. Only compression depends on the fit to a particular
// browser's resampler. The original pixels are recovered modulo 256 and
// checked by the caller before creating a file.
export function resizeDelta(rgba, sw, sh, packet, w, h, decode) {
  if (
    ![sw, sh, w, h].every((n) => Number.isInteger(n) && n > 0 && n <= 1600) ||
    rgba.length !== sw * sh * 4 ||
    packet.length !== w * h * 4 ||
    Math.max(w, h) !== 1280 ||
    Math.max(sw, sh) <= 1280
  )
    return false;
  const scale = 1280 / Math.max(sw, sh);
  if (Math.round(sw * scale) !== w || Math.round(sh * scale) !== h) return false;

  // Centre sample a bilinear footprint. Precompute the horizontal axis and
  // keep 8 fixed-point bits per direction for identical browser/Node output.
  function axis(src, dst) {
    const pos = new Int32Array(dst);
    for (let i = 0; i < dst; i++) pos[i] = Math.round((((i + 0.5) * src) / dst - 0.5) * 256);
    return pos;
  }
  const u = axis(sw, w),
    v = axis(sh, h);
  for (let y = 0, i = 0; y < h; ++y) {
    const t = v[y] & 255,
      top = (v[y] >> 8) * sw,
      next = Math.min(top + sw, (sh - 1) * sw);
    for (let x = 0; x < w; ++x, i += 4) {
      // Store partially covered edges verbatim, and never include hidden RGB.
      if (packet[i + 3] !== 255) {
        if (!packet[i + 3] && (packet[i] | packet[i + 1] | packet[i + 2])) return false;
        continue;
      }
      const f = u[x] & 255,
        l = u[x] >> 8,
        r = Math.min(sw - 1, l + 1);
      for (let k = 0; k < 3; ++k) {
        const a = rgba[4 * (top + l) + k] * (256 - f) + rgba[4 * (top + r) + k] * f;
        const b = rgba[4 * (next + l) + k] * (256 - f) + rgba[4 * (next + r) + k] * f;
        const predicted = (a * (256 - t) + b * t + 32768) >> 16;
        packet[i + k] = (packet[i + k] + (decode ? predicted : -predicted)) & 255;
      }
    }
  }
  return true;
}
