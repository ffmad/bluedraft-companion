// Small-sample diagnostics for a lesson. No weights or judgments from this
// comparison are stored. A user can group two views of the same specimen.
// A library lineage is a conservative lower bound on source overlap.
import { related } from "./visual.mjs";
import { contourVector } from "./outline.mjs";

export const lessonModes = ["appearance", "outline", "opening", "cutout", "span"];

export const originKey = (example) => example.geometry?.study?.origin || example.origin;
export const sameOrigin = (a, b) =>
  Boolean(
    (originKey(a) && (originKey(a) === originKey(b) || b.ancestors?.includes(originKey(a)))) ||
      (originKey(b) && a.ancestors?.includes(originKey(b))),
  );
const named = (example) => (example.geometry?.study?.group || "").trim().normalize("NFKC").toLowerCase();

export function sourceGroups(examples) {
  // Connected components. A↔B can be labelled by the author while B↔C
  // is known from the library. C must be left out with A.
  const left = new Set(examples.keys()),
    groups = [];
  while (left.size) {
    const index = left.values().next().value;
    left.delete(index);
    const fold = [index];
    for (const i of fold) {
      const a = examples[i],
        tag = named(a);
      for (const j of left) {
        const b = examples[j];
        if ((tag && tag === named(b)) || sameOrigin(a, b) || related(a, b)) {
          left.delete(j);
          fold.push(j);
        }
      }
    }
    groups.push(fold.sort((a, b) => a - b));
  }
  return groups;
}

function summary(rows) {
  if (rows.some((x) => x.outcome === "contradiction")) return "contradiction";
  return rows.every((x) => x.outcome === "consistent") ? "consistent" : "unresolved";
}
function missing(reason) {
  return { outcome: "unresolved", reason, predicted: null, positive: null, opponent: null };
}

export function auditLesson(row, predict) {
  const { examples, checkView } = row;
  const groups = sourceGroups(examples);
  const any = checkView === "unknown";
  const results = lessonModes.map((mode) => {
    const shape = mode !== "appearance";
    const compatible = (e) => {
      if (!shape) return true;
      if (e.view === "detail" && checkView !== "detail") return false;
      if (mode === "span" && ["top", "bottom", "detail", "context"].includes(e.view)) return false;
      return !!contourVector(e.geometry, mode)?.every(Number.isFinite);
    };
    const views = Array(examples.length);
    for (const fold of groups) {
      const remainder = examples.filter((_, j) => !fold.includes(j));
      // Candidate construction is fitted from scratch using the remaining
      // examples. Never look at the held-out labels to select the metric.
      const paired = ["for", "against"].every((side) =>
        remainder.some((e) => e.role === side && (any || e.view === checkView)),
      );
      const usable = paired && remainder.every(compatible);
      const candidate = { mode, checkView, examples: remainder, incomplete: row.incomplete, id: row.id };
      for (const i of fold) {
        const { role, ...query } = examples[i];
        if (row.incomplete) views[i] = missing("incomplete_examples");
        else if (!paired) views[i] = missing("needs_independent_pair");
        else if (!any && query.view !== checkView) views[i] = missing("need_angle");
        else if (!usable || !compatible(query)) views[i] = missing("unsupported_inputs");
        else {
          const { supportingExample, opposingExample, ...verdict } = predict(candidate, query, true);
          const indexOf = (id, side) => {
            if (!id) return null;
            const index = examples.findIndex((e, j) => !fold.includes(j) && e.id === id && e.role === side);
            return index < 0 ? null : index;
          };
          const predicted = verdict.predicted;
          views[i] = {
            ...verdict,
            forIndex: indexOf(supportingExample, "for"),
            againstIndex: indexOf(opposingExample, "against"),
            outcome: predicted == null ? "unresolved" : predicted === role ? "consistent" : "contradiction",
          };
        }
      }
    }
    const verdicts = groups.map((indices) => summary(indices.map((i) => views[i])));
    const count = (outcome) => verdicts.filter((o) => o === outcome).length;
    return {
      mode,
      consistent: count("consistent"),
      contradictions: count("contradiction"),
      unresolved: count("unresolved"),
      views,
    };
  });
  return {
    revision: row.revision ?? null,
    mode: row.mode,
    groups,
    unassigned: examples.filter((e) => !named(e) && !originKey(e)).length,
    results,
  };
}
