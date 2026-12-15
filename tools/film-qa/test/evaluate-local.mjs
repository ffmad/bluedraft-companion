// Optional sensitivity experiment for a trusted local film. No media is written.
// Insert one-frame, flat bright or dark squares into an in-memory copy of a
// downsampled middle frame. Baseline and trials use the same neighbours. This
// evaluates the detector, not compression, cut suppression or artistic intent.
import { resolveSource, inspect, pixels } from '../src/media.mjs';
import { localProbe } from '../src/regions.mjs';
if (process.argv.length < 3) throw Error('Provide one or more local movies or delivery directories');
for (const path of process.argv.slice(2)) {
  const media = await inspect(await resolveSource(path), 288),
    { mw: w, mh: h } = media;
  if (Math.min(w, h) < 128) throw Error('Both sampled dimensions must be at least 128 for this study');
  const probe = localProbe(w, h);
  const counts = {},
    flags = [];
  let a,
    b,
    i = 0,
    total = 0,
    located = 0;
  for await (const c of pixels(media)) {
    if (a) {
      const baseline = probe(a, b, c);
      if (baseline.length) flags.push(i - 1);
      if (i % 23 === 3) {
        for (const size of [4, 8, 16]) {
          for (const [area, x, y] of [
            ['margin', 0.07, 0.89],
            ['center', 0.5, 0.5],
            ['left', 0.3, 0.4],
            ['right', 0.73, 0.63],
          ]) {
            const target = Buffer.from(b);
            const l = Math.floor(x * w) - Math.floor(size / 2),
              t = Math.floor(y * h) - Math.floor(size / 2);
            const tone = b[3 * (Math.floor(y * h) * w + Math.floor(x * w)) + 1] < 120 ? 240 : 15;
            for (let row = t; row < t + size; row++)
              target.fill(tone, 3 * (row * w + l), 3 * (row * w + l + size));
            const overlaps = ({ rect: [left, top, width, height] }) =>
              left < l + size && left + width > l && top < t + size && top + height > t;
            const group = (counts[size + '-' + area] ??= { injected: 0, located: 0, uncertainBaseline: 0 });
            if (baseline.some(overlaps)) {
              group.uncertainBaseline++;
              continue;
            }
            const found = probe(a, target, c).some(overlaps);
            total++;
            group.injected++;
            if (found) {
              located++;
              group.located++;
            }
          }
        }
      }
    }
    i++;
    a = b;
    b = c;
  }
  console.log(
    JSON.stringify({
      name: media.info.name,
      sha256: media.info.sha256,
      grid: [w, h],
      baselineCandidates: flags,
      injected: total,
      located,
      counts,
    }),
  );
}
