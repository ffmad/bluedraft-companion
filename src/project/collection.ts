import type { Asset, SpaceProject } from "../utils/projectSpace.ts";
import { title } from "../utils/projectSpace.ts";
import type { GlbEntry, ProjectSummary } from "../types.ts";

const sorted = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const stylePattern = /^(\d+)[-_ ]+(.+?)_baked\.glb$/i;
const normalized = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s._-]/g, "");
const pathOf = (a: Asset) => a.category || "Unfiled";
export function prefersCollection(g?: SpaceProject) {
  if (!g?.assets.length) return false;
  const world = g.assets.some(
    (a) =>
      /^(environments?|terrain|maps?|worlds?|games?)(\/|$)/i.test(pathOf(a)) ||
      a.build.tags?.some((t) => /^(game|terrain|environment)$/i.test(t)),
  );
  return (
    !world &&
    g.assets.some(
      (a) =>
        /^products?(\/|$)/i.test(pathOf(a)) ||
        a.build.tags?.includes("product") ||
        stylePattern.test((a.build.primaryGlbUrl || "").split("/").pop()!),
    )
  );
}
// Strip a repeated collection prefix only at a real title boundary.
function splitTitle(p: ProjectSummary, group: string) {
  const label = p.displayName || p.name || title(p);
  const m = label.match(/^(.+?)(?:\s+\d+)?\s+[·|–—:]\s*(.+)$/u);
  return m && normalized(m[1]) === normalized(group) ? [m[1], m[2]] : [group, title(p)];
}
export const itemName = (p: ProjectSummary, group: string) => splitTitle(p, group)[1];
export function projectTitle(g: SpaceProject) {
  if (/[A-Z]/.test(g.name.slice(1))) return g.name;
  return g.assets.map((a) => splitTitle(a.build, g.name)[0]).find((n) => /[A-Z]/.test(n.slice(1))) || g.name;
}
export function sections(g: SpaceProject) {
  const groups = new Map<string, Asset[]>();
  for (const a of g.assets) {
    const path = pathOf(a);
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path)!.push(a);
  }
  const leaves = Array.from(groups.keys(), (k) => k.split("/").at(-1));
  return Array.from(groups, ([path, items]) => {
    const last = path.split("/").at(-1)!;
    const label =
      leaves.indexOf(last) !== leaves.lastIndexOf(last)
        ? path.split("/").slice(-2).join(" / ")
        : /^keychains?$/i.test(last)
          ? "Keyrings"
          : /^pins$/i.test(last)
            ? "3D pins"
            : last;
    return { path, label, items: items.sort((a, b) => sorted.compare(a.build.name, b.build.name)) };
  }).sort((a, b) => b.items.length - a.items.length || sorted.compare(a.path, b.path));
}
export type Choice = { file: GlbEntry; name: string; color?: string; material?: string };
export function styleChoices(files: GlbEntry[], catalog?: unknown): Choice[] {
  const rows = (catalog as { styles?: unknown })?.styles;
  const out: Choice[] = [];
  for (const file of files) {
    const match = stylePattern.exec(file.name);
    if (!match) continue;
    const name = match[2].replace(/[_-]/g, " ");
    const row = Array.isArray(rows)
      ? rows.find((r) => typeof r?.name === "string" && normalized(r.name) === normalized(name))
      : undefined;
    const color =
      typeof row?.body === "string" && /^#?[0-9a-f]{6}$/i.test(row.body)
        ? "#" + row.body.replace("#", "")
        : undefined;
    out.push({
      file,
      name: row?.name || name,
      color,
      material: typeof row?.textile === "string" ? row.textile : undefined,
    });
  }
  return out.sort((a, b) => sorted.compare(a.file.name, b.file.name));
}
export function selectedFile(files: GlbEntry[], query: string) {
  const name = new URLSearchParams(query).get("style");
  return name ? files.find((g) => g.name === name) : undefined;
}
