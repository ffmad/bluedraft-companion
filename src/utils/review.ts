import type { ProjectManifest, BrainPage, ProjectSummaryInfo } from "../types";
export const silhouetteTarget = 0.85;
export function checkStatus(s: ProjectSummaryInfo) {
  if ([s.constraintsPassed, s.geoPassed, s.texPassed, s.ecadPassed].includes(false) || (s.ecadDrcErrors ?? 0) > 0)
    return "failed";
  if (s.belowTarget) return "review";
  return s.geoPassed && s.texPassed ? "passed" : "unknown";
}
export function belowTarget(p: ProjectManifest | null) {
  return (p?.diffs || []).filter(
    (d) => d.report?.silhouette_iou != null && d.report.silhouette_iou < silhouetteTarget,
  );
}
export function reviewCount(p: ProjectManifest | null) {
  return belowTarget(p).length + (p?.reviews?.filter((r) => !r.resolved).length || 0);
}
// Use the author's own words. The full note remains available in the reader.
export function excerpt(text: string, limit = 180) {
  const clean = text
    .replace(/^\s*(?:\d+[.)]|[-*+])\s+/gm, " ")
    .replace(/[#*\x60]|\[\[|\]\]/g, "")
    .replace(/(^|\s)_{1,2}(.+?)_{1,2}(?=\s|[.,!?]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= limit) return clean;
  const first = clean.slice(0, limit).match(/^.+?[。！？]|^.{18,}?[.!?](?=\s)/u);
  return first?.[0] || clean.slice(0, limit).trimEnd() + "…";
}
export function relevantNotes(pages: BrainPage[], project: ProjectManifest | null, part: string | null) {
  if (!project) return [];
  const terms = (source: string) =>
    new Set(
      source
        .toLowerCase()
        .split(/[^\p{L}\d]+/u)
        .filter((x) => x.length >= 3 && !["the", "live", "cam", "model", "bluedraft"].includes(x)),
    );
  const partWords = terms(part || "");
  const general = terms([project.name, project.category, ...project.taxonomy, ...project.tags].join(" "));
  // A project-wide category such as 'product' alone isn't a reason to
  // recommend an unrelated assembly on the model inspector.
  const identity=terms([project.name,project.displayName].join(" "));
  return pages
    .filter((p) => p.scope === "global" || p.scope === project.workspace || p.scope === project.brainPageId?.split("/")[0])
    .map((page) => {
      const words = terms([page.title, ...page.tags, ...page.taxonomy, page.compiledTruth.slice(0, 1200)].join(" "));
      let score = page.id && page.id === project.brainPageId ? 100 : 0;
      for (const key of words) score += partWords.has(key) ? 6 : identity.has(key) ? 3 : general.has(key) ? 1 : 0;
      return { page, score };
    })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.page);
}

// Only direct project identity may navigate. Keywords can suggest related notes,
// but a similarly named model in another workspace is never a backlink.
export function contextualNotes(pages: BrainPage[], project: ProjectManifest, part: string | null, opened?: string | null) {
  const top = relevantNotes(pages, project, part).filter(p => p.type !== "project" || p.id === project.brainPageId);
  const local = pages.filter(p => p.id === project.brainPageId || p.id === opened ||
    (p.type !== "project" && p.scope === project.workspace));
  return Array.from(new Set([...top, ...local]));
}
export function noteModel(note: BrainPage | undefined, project: ProjectManifest | null, library: import("../types").ProjectSummary[]) {
  if (note?.type !== "project") return;
  if (note.id === project?.brainPageId) return project;
  const matches = library.filter(p => note.id === (p.brainPageId || p.workspace+"/projects/"+(p.projectId || p.id)));
  return matches.length === 1 ? matches[0] : undefined;
}
