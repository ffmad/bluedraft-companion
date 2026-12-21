import type { Asset } from "../utils/projectSpace.ts";

export type Base = { id: string; title: string };
export type Snapshot = { n: number; name: string; updated: number; note: string };
export type Scene = Snapshot & {
  id: string;
  locked: boolean;
  pinHash?: string | null;
  base: Base;
  placements: { build: string; count: number }[];
};
export type Usage = { scene: Scene; count: number; counts: Map<string, number> };

// One pass over placements, regardless of library size. A model with multiple
// revisions in a single scene counts once in the scene list.
export function usageIndex(models: Asset[], scenes: Scene[]) {
  const keys = new Map(models.flatMap((a) => a.versions.map((p) => [p.id, a.key] as const)));
  const byModel = new Map<string, Usage[]>();
  for (const scene of scenes) {
    const matches = new Map<string, Usage>();
    for (const { build, count } of scene.placements) {
      const key = keys.get(build);
      if (!key) continue;
      let u = matches.get(key);
      if (!u) {
        u = { scene, count: 0, counts: new Map() };
        matches.set(key, u);
        if (!byModel.has(key)) byModel.set(key, []);
        byModel.get(key)!.push(u);
      }
      u.count += count;
      u.counts.set(build, (u.counts.get(build) || 0) + count);
    }
  }
  return byModel;
}
export function affected(usage: Usage[], target: string) {
  return usage
    .map((u) => ({ ...u, count: u.count - (u.counts.get(target) || 0) }))
    .filter((u) => u.count > 0);
}
export function locations(scenes: Scene[], usage?: Usage[]) {
  const uses = new Map(usage?.map((u) => [u.scene.id, u]));
  const sites = new Map<string, { base: Base; rows: Scene[]; count: number }>();
  for (const scene of scenes) {
    const hit = uses.get(scene.id);
    if (usage && !hit) continue;
    const site = sites.get(scene.base.id) || { base: scene.base, rows: [], count: 0 };
    site.rows.push(scene);
    site.count += hit ? hit.count : scene.placements.reduce((s, p) => s + p.count, 0);
    sites.set(scene.base.id, site);
  }
  return [...sites.values()].sort(
    (a, b) => b.count - a.count || a.base.title.localeCompare(b.base.title, undefined, { numeric: true }),
  );
}
