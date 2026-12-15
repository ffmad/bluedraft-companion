import { related } from "./visual.mjs";

// Image-space similarities only. These do not vote in pattern recognition,
// alter the appearance shortlist or certify a physical cutout.
const clamp = (x) => Math.min(1, Math.max(0, x));
const small = (x) => Number(x.toFixed(4));

export function obstacle(g, cue) {
  if (!g?.usable || g.version !== 1) return "unclear";
  if (cue === "opening") {
    const o = g.openings;
    if (!o) return "unstable";
    if (!Number.isSafeInteger(o.count) || o.count < 1) return "no_gap";
    if (!(o.area >= 0.008)) return "too_small";
    if (!(g.source === "reviewed" && o.confirmed) && !(o.backdropFraction >= 0.5)) return "unverified";
    return null;
  }
  if (
    cue !== "outline" ||
    !Number.isFinite(g.aspect) ||
    !(g.aspect > 0) ||
    g.rows?.length !== 10 ||
    g.columns?.length !== 10
  )
    return "unclear";
  return null;
}

function score(a, b, cue) {
  if (cue === "opening") {
    const p = a.openings,
      q = b.openings;
    const area = Math.exp(-Math.abs(Math.log2((p.area + 0.01) / (q.area + 0.01))) / 1.2);
    const position = clamp(
      1 - 0.5 * (Math.abs(p.fromTop - q.fromTop) + Math.abs(p.fromCenter - q.fromCenter)),
    );
    return small(0.45 * area + 0.35 * position + 0.2 * (p.count === q.count ? 1 : 0.7));
  }
  // Mirror-symmetric column profile, compare height bands at equal scale.
  let rows = 0,
    columns = 0;
  for (let i = 0; i < 10; i++) {
    rows += Math.abs(a.rows[i] - b.rows[i]);
    if (i < 5) columns += Math.abs(a.columns[i] + a.columns[9 - i] - b.columns[i] - b.columns[9 - i]);
  }
  return small(
    0.4 * Math.exp(-Math.abs(Math.log2(a.aspect / b.aspect)) / 0.45) +
      0.2 * Math.exp(-Math.abs(a.fill - b.fill) / 0.2) +
      0.4 * Math.exp(-(0.65 * rows + 0.35 * columns) / 2.2),
  );
}

function summary(g, cue) {
  const base = { box: g.box, reviewed: g.source === "reviewed", touchesEdge: !!g.touchesEdge };
  if (cue === "opening") {
    const { box, count, area, fromTop, fromCenter } = g.openings;
    return { ...base, gap: { box, count, area, fromTop, fromCenter } };
  }
  return { ...base, aspect: g.aspect, fill: g.fill, rows: g.rows };
}

export function rankShapes(queries, catalog, { input, cue, excluded }) {
  const query = queries[input],
    target = query.geometry;
  const mismatch =
    query.view === "detail" || (query.parent && !query.fullReference) ? "detail" : obstacle(target, cue);
  if (mismatch) return { input, cue, reason: mismatch, matches: [], usable: 0, seen: 0 };
  // Block the entire lineage if any supplied image occurs in it, including
  // a different angle or an input not used for this particular score.
  const blocked = new Set(excluded);
  for (const row of catalog)
    if (!blocked.has(row.origin) && queries.some((q) => related(q, row))) blocked.add(row.origin);
  const distinct = new Set(),
    usable = new Set(),
    ranked = [];
  for (const r of catalog) {
    if (blocked.has(r.origin) || r.space !== query.space) continue;
    distinct.add(r.origin);
    if (obstacle(r.shape, cue)) continue;
    const s = score(target, r.shape, cue);
    if (!Number.isFinite(s)) continue;
    usable.add(r.origin);
    if (s >= (cue === "opening" ? 0.45 : 0.68)) ranked.push({ s, r });
  }
  ranked.sort(
    (a, b) =>
      b.s - a.s || a.r.origin.localeCompare(b.r.origin) || a.r.source.url.localeCompare(b.r.source.url),
  );
  const shown = [],
    matches = [];
  for (const { s, r } of ranked) {
    if (shown.some((q) => q.origin === r.origin || related(q, r))) continue;
    shown.push(r);
    matches.push({ ...r.source, score: s, observation: summary(r.shape, cue) });
    if (matches.length === 4) break;
  }
  return { input, cue, observation: summary(target, cue), matches, seen: distinct.size, usable: usable.size };
}
