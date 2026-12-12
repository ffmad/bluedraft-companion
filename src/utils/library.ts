import type { ProjectSummary } from "../types";
export const orders = {
  activity: "Last activity",
  created: "Creation date",
  name: "Name",
  workspace: "Workspace",
  complexity: "Complexity",
  parts: "Most parts",
  pinned: "Pinned first",
} as const;
export type Order = keyof typeof orders;
export interface Entry {
  title: string;
  id: string;
  scene: boolean;
  date: number;
  created?: number;
  p?: ProjectSummary;
}
export function parseOrder(value: string | null): Order {
  return value && Object.hasOwn(orders, value) ? (value as Order) : "activity";
}
export function readOrder(): Order {
  try {
    return parseOrder(localStorage.getItem("bd_projects_order"));
  } catch {
    return "activity";
  }
}
export function rememberOrder(value: Order) {
  try {
    localStorage.setItem("bd_projects_order", value);
  } catch {
    /* Storage is optional in private sessions. */
  }
}
export function projectDates(p: ProjectSummary) {
  const start = Date.parse(p.pipeline?.startedAt || "") || 0;
  const created = p.createdAtMs || start;
  const date = Math.max(
    p.updatedAtMs || 0,
    Date.parse(p.pipeline?.updatedAt || "") || 0,
    Date.parse(p.pipeline?.completedAt || "") || 0,
    created,
  );
  return { created, date };
}
export function sortedEntries(entries: Entry[], order: Order, locale: string) {
  const { compare } = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const byName = (a: Entry, b: Entry) => compare(a.title, b.title) || a.id.localeCompare(b.id);
  const byDate = (a: Entry, b: Entry) => b.date - a.date || byName(a, b);
  return [...entries].sort((a, b) => {
    const sa = a.p?.summary,
      sb = b.p?.summary;
    switch (order) {
      case "name":
        return byName(a, b);
      case "created":
        return (b.created || 0) - (a.created || 0) || byDate(a, b);
      case "pinned":
        return Number(!!b.p?.pinned) - Number(!!a.p?.pinned) || byDate(a, b);
      case "workspace":
        return (
          (a.p && b.p
            ? compare(a.p.workspace, b.p.workspace) ||
              compare(a.p.taxonomy.join("/"), b.p.taxonomy.join("/")) ||
              a.p.order - b.p.order
            : Number(!a.p) - Number(!b.p)) || byName(a, b)
        );
      // Geometry density first, joints and part count break ties. No inferred score.
      case "complexity":
        return (
          (sb?.tris ?? -1) - (sa?.tris ?? -1) ||
          (sb?.joints ?? -1) - (sa?.joints ?? -1) ||
          (sb?.parts ?? -1) - (sa?.parts ?? -1) ||
          byName(a, b)
        );
      case "parts":
        return (sb?.parts ?? -1) - (sa?.parts ?? -1) || byName(a, b);
      default:
        return byDate(a, b);
    }
  });
}
