import { appearsCopied } from "./photo-print.mjs";

// Advisory comparisons only. Only pass photos and constructions already
// admitted by the requesting workspace and project. No file names or text
// participate in these distances. All encodings carry a feature-space ID.
export function asUnit(bytes, length) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length * 4 || length === 0) return null;
  const v = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  let norm = 0;
  for (const x of v) norm += x * x;
  return Math.abs(norm - 1) < 0.001 ? v : null;
}

export function similarity(a, b) {
  if (!a?.length || a.length !== b?.length) return null;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return Number.isFinite(s) ? Math.min(1, Math.max(-1, s)) : null;
}

const score = (n) => (Number.isFinite(n) ? Number(n.toFixed(4)) : null);
const viewName = (v) => v || "unknown";
const known = (v) => v && v !== "unknown";
const samePhoto = (a, b) => (a.digest && a.digest === b.digest) || (a.pixelKey && a.pixelKey === b.pixelKey);

const inherited = (a, b) =>
  a?.parent &&
  (samePhoto(a.parent, b) ||
    appearsCopied(a.parent.print, b.print) ||
    (b.parent && (samePhoto(a.parent, b.parent) || appearsCopied(a.parent.print, b.parent.print))));
export const related = (a, b) =>
  samePhoto(a, b) || appearsCopied(a.print, b.print) || inherited(a, b) || inherited(b, a);

export function distinctViews(views) {
  return views.filter((v, i) => views.findIndex((o) => o === v || related(o, v)) === i);
}

// A single project can contain different objects. Score each query against
// its best *individual* reference in that lineage. Never count a saved copy
// of the query or a later iteration of it as fresh corroboration.
// One whole-photo vote per origin before any detail analysis. A candidate
// from the query itself (including its parent photo) is never eligible.
export function detailShortlist(query, catalog) {
  const ranked = [];
  const blocked = new Set(catalog.filter((r) => related(query, r)).map((r) => r.origin));
  for (const ref of catalog) {
    if (ref.space !== query.space || blocked.has(ref.origin)) continue;
    const value = similarity(query.vector, ref.vector);
    if (value !== null) ranked.push({ ref, value });
  }
  ranked.sort((a, b) => b.value - a.value || a.ref.origin.localeCompare(b.ref.origin));
  const seen = new Set(),
    primary = [],
    rest = [];
  for (const { ref } of ranked) {
    if (seen.has(ref.origin)) {
      rest.push(ref);
      continue;
    }
    if (primary.length >= 12) continue;
    if (primary.some((r) => related(r, ref))) continue;
    primary.push(ref);
    seen.add(ref.origin);
  }
  // Allow a few alternate views without letting a prolific project fill
  // the second stage. At most sixteen views incur extra encoding work.
  const additional = new Set();
  for (const ref of rest) {
    if (primary.length >= 16) break;
    if (additional.has(ref.origin) || primary.some((r) => related(r, ref))) continue;
    primary.push(ref);
    additional.add(ref.origin);
  }
  return primary;
}

function prominence(value, scores) {
  const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
  const mid = median(scores);
  return (value - mid) / Math.max(0.03, 1.4826 * median(scores.map((x) => Math.abs(x - mid))));
}

export function rankReferences(
  views,
  catalog,
  { minScore = 0.48, limit = 4, details, excluded, leaders, subjects } = {},
) {
  const unique = distinctViews(views);
  const groups = new Map(),
    copies = new Map(),
    near = new Map(),
    identical = new Set();
  const key = (r) => r.pixelKey || r.digest;
  // Collapse displayed copies by image, but exclude every affected lineage.
  // An earlier scan may already have queued a side view from that lineage.
  const blocked = new Set();
  let duplicateCopies = 0;
  for (const ref of catalog) {
    if (unique.some((q) => samePhoto(q, ref))) {
      blocked.add(ref.origin);
      if (identical.has(key(ref))) duplicateCopies++;
      else if (!copies.has(ref.origin)) {
        identical.add(key(ref));
        copies.set(ref.origin, ref.source);
      }
      continue;
    }
    if (unique.some((q) => related(q, ref))) {
      blocked.add(ref.origin);
      if (!near.has(ref.origin)) near.set(ref.origin, ref.source);
      continue;
    }
    if (!groups.has(ref.origin)) groups.set(ref.origin, []);
    groups.get(ref.origin).push(ref);
  }
  for (const origin of blocked) {
    groups.delete(origin);
    excluded?.add(origin);
  }
  const rows = [];
  for (const [origin, refs] of groups) {
    const hits = unique
      .map((q) => {
        let best;
        for (const ref of refs) {
          if (q.space !== ref.space) continue;
          const value = similarity(q.vector, ref.vector);
          if (value === null) continue;
          let local = value,
            box;
          if (details && unique.length === 1)
            for (const area of details.get(ref) || []) {
              const s = similarity(q.vector, area.vector);
              if (s !== null && s > local) {
                local = s;
                box = area.box;
              }
            }
          const lifted = box && local >= value + 0.035;
          // The second pass tries the same foreground policy on each side.
          // Keep the whole-frame score when isolating a subject loses context.
          // There is still just one vote for a given pair of views.
          const target = subjects?.get(ref);
          const foreground =
            subjects && (target?.vector || q.composition?.vector)
              ? similarity(q.composition?.vector ?? q.vector, target?.vector ?? ref.vector)
              : null;
          const stronger = foreground !== null && foreground > value;
          const rank = lifted ? local : stronger ? foreground : value;
          if (best && rank <= best.value) continue;
          best = {
            value: rank,
            ...(leaders ? { ref } : {}),
            ...(foreground !== null
              ? {
                  framing: {
                    whole: score(value),
                    subjects: score(foreground),
                    ...(target?.box ? { box: target.box } : {}),
                  },
                }
              : {}),
            ...(lifted ? { region: { box, whole: score(value) } } : {}),
            source: ref.source,
            input: views.indexOf(q),
            key: key(ref),
            print: ref.print,
          };
        }
        return best;
      })
      .filter(Boolean);
    if (hits.length !== unique.length || !hits.length) continue;
    const mean = hits.reduce((s, hit) => s + hit.value, 0) / hits.length;
    rows.push({ origin, value: mean, hits });
  }
  rows.sort((a, b) => b.value - a.value || a.origin.localeCompare(b.origin));
  // A duplicated source across projects cannot create ambiguity or make
  // a second vote. Preserve the origin with the strongest multi-view fit.
  const seen = new Set(),
    representatives = [];
  const independent = rows.filter((row) => {
    if (
      row.hits.some(
        (h) => (h.key && seen.has(h.key)) || representatives.some((p) => appearsCopied(p, h.print)),
      )
    )
      return false;
    if (representatives.length < limit * unique.length)
      for (const h of row.hits) if (h.print) representatives.push(h.print);
    for (const h of row.hits) if (h.key) seen.add(h.key);
    return true;
  });
  if (leaders) for (const row of independent.slice(0, 8)) for (const h of row.hits) leaders.add(h.ref);
  const differing =
    independent.length > 1 &&
    independent[0].hits.some((h, i) => independent.some((r) => r.hits[i].value > h.value + 0.08));
  const first = independent[0],
    enough = first && first.value >= minScore;
  // Conservative display buckets, not calibrated probabilities or a veto
  // over text-based discovery. Keep close alternatives visible for review.
  const close = independent[1]?.value >= minScore && first.value - independent[1].value < 0.06;
  const status = !enough
    ? "no_match"
    : differing
      ? "views_disagree"
      : close
        ? "close_matches"
        : first.value < 0.82 || first.hits.some((h) => h.value < 0.6)
          ? "weak_match"
          : "similar";
  let detailStatus;
  if (details) {
    // A local maximum is easier to achieve than a whole-photo match. Keep
    // the unchanged whole-photo ordering unless the gain is distinctive.
    const baseline = rankReferences(views, catalog, { minScore, limit });
    const lead = first?.hits[0]?.region;
    if (!enough || !lead) return baseline;
    const background = [],
      local = [];
    for (const refs of groups.values()) {
      let peak = -Infinity;
      for (const ref of refs) {
        const v = similarity(unique[0].vector, ref.vector);
        if (v !== null) peak = Math.max(peak, v);
      }
      if (Number.isFinite(peak)) background.push(peak);
    }
    for (const row of independent)
      if (groups.get(row.origin).some((r) => details.has(r))) local.push(row.value);
    const small = local.length < 5;
    const z = small ? null : Math.min(prominence(first.value, background), prominence(first.value, local));
    if (
      first.value < (small ? 0.72 : 0.62) ||
      (!small && z < 2.2) ||
      (small && first.value - lead.whole < 0.08)
    )
      return baseline;
    detailStatus = close ? "close_details" : "possible_detail";
  }
  const matches = independent
    .filter((r) => r.value >= minScore)
    .slice(0, limit)
    .map((r) => {
      const best = r.hits.reduce((a, b) => (a.value >= b.value ? a : b));
      return {
        ...best.source,
        score: score(r.value),
        ...(best.region ? { region: best.region } : {}),
        views: r.hits.map((h) => ({
          input: h.input,
          score: score(h.value),
          source: h.source,
          ...(h.framing ? { framing: h.framing } : {}),
        })),
      };
    });
  // A low whole-scene score can be driven by the surroundings. Retain
  // it for an explicit inspection, never as a default planning hint.
  const tentative = !!(!detailStatus && matches.length && first.value < 0.7);
  return {
    status: detailStatus || status,
    ...(tentative ? { tentative } : {}),
    matches,
    copies: [...copies.values()].slice(0, limit),
    possibleCopies: [...near]
      .filter(([id]) => !copies.has(id))
      .slice(0, limit)
      .map(([, source]) => source),
    excludedLineages: blocked.size,
    compared: groups.size,
    duplicateMatches: duplicateCopies + rows.length - independent.length,
    distinctViews: unique.length,
    duplicateViews: views.length - unique.length,
  };
}

// Compare all eligible examples of ONE construction for both signs, before
// limiting the number of returned hypotheses. A missing or unreadable
// objection is uncertainty. It is never a zero-distance competitor.
function bestPair(q, examples, compare, role) {
  let hit = null;
  for (const ex of examples) {
    if (ex.role !== role || (known(q.view) && known(ex.view) && q.view !== ex.view)) continue;
    if (related(q, ex)) continue;
    const value = compare(q, ex);
    if (value === null || !Number.isFinite(value)) continue;
    if (!hit || value > hit.value) hit = { value, id: ex.id, view: viewName(ex.view) };
  }
  return hit;
}

const advisory = (q, ex) => (q.space === ex.space ? similarity(q.vector, ex.vector) : null);
export function compareConstruction(
  views,
  pattern,
  {
    minPositive = 0.35,
    minMargin = 0.15,
    compare = advisory,
    unavailable = () => null,
    testing = false,
    describeWeak = false,
  } = {},
) {
  const photos = distinctViews(views);
  // A person's decision takes precedence on a repeat, but the photo cannot
  // serve as independent evidence for either side. One contrary label is
  // enough to block a new recommendation, even in a set of several views.
  const reviewed = photos.flatMap((q) =>
    pattern.examples
      .filter((ex) => samePhoto(q, ex))
      .map((ex) => ({ input: views.indexOf(q), id: ex.id, role: ex.role })),
  );
  const possibleCopy = photos.some((q) => pattern.examples.some((ex) => !samePhoto(q, ex) && related(q, ex)));
  const opposedBefore = reviewed.some((e) => e.role === "against");
  const requested = known(pattern.checkView) ? pattern.checkView : null;
  const keyExamples = requested && pattern.examples.filter((e) => e.view === requested);
  let complete = true;
  const paired = photos.map((q) => {
    const required = requested && q.view === requested;
    // An extra view may show context rather than the feature. Ignore it
    // only when a labelled check exists and neither side can use the view.
    // A one-sided or incomplete comparison must still prevent a suggestion.
    if (requested && !required) {
      const reason =
        unavailable(q) ||
        (known(q.view) && !pattern.examples.some((ex) => !known(ex.view) || ex.view === q.view)
          ? "no_angle_examples"
          : null);
      if (reason) return { input: views.indexOf(q), view: viewName(q.view), ignored: reason };
    }
    // A requested view must be explicitly labelled on both sides. Unknown
    // references may raise an objection but cannot satisfy this condition.
    const examples = required ? keyExamples : pattern.examples;
    const positive = bestPair(q, examples, compare, "for");
    const negative = bestPair(q, pattern.examples, compare, "against");
    if (required && !bestPair(q, examples, compare, "against")) complete = false;
    if (!negative || !positive) complete = false;
    return { input: views.indexOf(q), view: viewName(q.view), positive, negative };
  });
  // Once an explicitly requested view is supplied, compare both sides in
  // that view. A tie elsewhere may be explained by perspective. A genuine
  // conflicting view, a missing objection or a replay still vetoes a match.
  const diagnostic = requested ? paired.filter((p) => p.view === requested) : [];
  const awaiting = !!requested && !diagnostic.length;
  const winner = (key) =>
    (diagnostic.length ? diagnostic : paired).reduce(
      (a, b) => (b[key] && (!a || a[key].value < b[key].value) ? b : a),
      null,
    );
  const pos = winner("positive"),
    neg = winner("negative");
  // A targeted two-sided test can be answered by a strong objection alone
  // if the supporting side was comparable and actually scored. Discovery
  // still needs a plausible positive before surfacing an unrelated lesson.
  const opposed = testing && pos && neg && neg.negative.value >= minPositive;
  const weak = !reviewed.length && !possibleCopy && (!pos || (pos.positive.value < minPositive && !opposed));
  // Comparisons in the pattern editor may illustrate two poor matches.
  // Discovery hides them. Even a large difference cannot validate either.
  if (weak && !(testing && describeWeak && pos && neg)) return null;
  const blocked = pattern.incomplete || possibleCopy || !complete || reviewed.length > 0;
  const margin = !blocked ? pos.positive.value - neg.negative.value : null;
  const disagreement = paired.some(({ positive: p, negative: n }) => n && p && n.value > p.value + minMargin);
  const reason = pattern.incomplete
    ? "incomplete_examples"
    : opposedBefore
      ? "reviewed_against"
      : reviewed.length
        ? "reviewed_for"
        : possibleCopy
          ? "possible_copy"
          : !complete
            ? "missing_pair"
            : disagreement && paired.filter((p) => !p.ignored).length > 1
              ? "views_disagree"
              : awaiting
                ? "need_angle"
                : weak
                  ? "no_signal"
                  : margin <= -minMargin
                    ? "opposed"
                    : margin < minMargin
                      ? "close_examples"
                      : "supported";
  return {
    positive: score(pos?.positive.value),
    ...(requested ? { requestedView: requested, awaitingView: awaiting } : {}),
    ...(reviewed.length ? { reviewed } : {}),
    opponent: blocked ? null : score(neg.negative.value),
    margin: score(margin),
    status: reason === "supported" ? "suggestion" : reason === "opposed" ? "counterexample" : "verify",
    reason,
    supportingExample: pos?.positive.id ?? null,
    supportingView: pos?.input ?? null,
    opposingExample: !blocked ? neg.negative.id : null,
    opposingView: !blocked ? neg.input : null,
    comparisons: paired.map((p) => ({
      input: p.input,
      view: p.view,
      ...(p.ignored ? { ignored: p.ignored } : {}),
      positive: score(p.positive?.value),
      opponent: blocked ? null : score(p.negative?.value),
    })),
  };
}

export function rankConstructions(views, patterns, options = {}) {
  const matches = [];
  for (const pattern of patterns) {
    const result = compareConstruction(views, pattern, options);
    if (result) matches.push({ id: pattern.id, ...result });
  }
  matches.sort((a, b) => b.positive - a.positive || a.id.localeCompare(b.id));
  return matches.slice(0, 4);
}
