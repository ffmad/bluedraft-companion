import type { CatalogTreeNode, ProjectIteration, ProjectSeries, ProjectSummary } from "../types.ts";

// Shared by Node and the browser. A folder ID always addresses one build,
// even when the human-facing project has a newer iteration.
export function parseIteration(raw: unknown): ProjectIteration | false | undefined {
  if (raw == null) return undefined;
  if (!raw || typeof raw !== "object") return false;
  const { projectId, number, title, label, originalId, originalName, parentId, parentRevision, parentHistory, sourceRevision, layoutOnly } = raw as ProjectIteration;
  if (typeof projectId !== "string" || !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(projectId) ||
      !Number.isSafeInteger(number) || number < 1) return false;
  return {
    projectId, number,
    title: typeof title === "string" ? title.trim() : undefined,
    label: typeof label === "string" ? label.trim() : undefined,
    ...(originalId === projectId && { originalId }),
    ...(originalId === projectId && typeof originalName === "string" && { originalName }),
    ...(typeof parentId === "string" && { parentId }),
    ...(typeof parentRevision === "string" && { parentRevision }),
    ...(typeof parentHistory === "string" && /^[0-9a-f]{64}$/.test(parentHistory) && { parentHistory }),
    ...(typeof sourceRevision === "string" && { sourceRevision }),
    ...(layoutOnly === true && { layoutOnly }),
    ...((raw as ProjectIteration).embeddedFinish === true && {embeddedFinish:true}),
  };
}

// Match the existing live build convention only with two independent signals.
// A model number, duplicate "-2", GLB filename or a versioned sample alone
// must never make two unrelated projects share a card.
export function inferIteration(p: Pick<ProjectSummary, "dir" | "canDelete" | "displayName">): ProjectIteration | undefined {
  if (!p.canDelete) return;
  const folder = p.dir.split(/[/\\]/).pop() || "";
  const match = /^([a-z0-9]+(?:[-_][a-z0-9]+)*)[-_]v([1-9]\d*)$/i.exec(folder);
  const name = /^(.+?)\s+v([1-9]\d*)(?:\s*[·:—–-]\s*(.*))?$/i.exec(p.displayName?.trim() || "");
  if (!match || !name || name[2] !== match[2]) return;
  return parseIteration({
    projectId: match[1].toLowerCase(), number: Number(match[2]), title: name[1], label: name[3],
  }) || undefined;
}

export function projectSeries(projects: ProjectSummary[]): ProjectSeries[] {
  const groups = new Map<string, ProjectSeries>();
  const parents = new Map<string, string>();
  const ambiguous = new Set<string>();
  const originals = new Set<string>();
  for (const p of projects) {
    const meta = parseIteration(p.iteration) ?? inferIteration(p);
    if (!meta) continue;
    const { projectId, number, label } = meta;
    if (meta.originalId) originals.add(projectId);
    const parent = (p.historyRoot || p.dir).replace(/[/\\][^/\\]*$/, "");
    // Refuse ambiguous public links, or two folders claiming the same version.
    if (parents.has(projectId) && parents.get(projectId) !== parent) ambiguous.add(projectId);
    parents.set(projectId, parent);
    const key = projectId + (p.archived ? "/archived" : "/live");
    const title = meta.title || projectId;
    const group = groups.get(key) || { projectId, title, archived: !!p.archived, iterations: [] };
    if (group.iterations.some(i => i.number === number) ||
        (meta.title && group.title !== projectId && group.title !== title)) ambiguous.add(projectId);
    if (meta.title) group.title = title;
    group.iterations.push({ id: p.id, number, label: label || (meta.title ? "" : p.displayName || "") });
    groups.set(key, group);
  }
  const result = [];
  for (const group of groups.values()) {
    // Only a recorded fork can adopt an unnumbered original. Matching by name
    // here would steal unrelated designs and even resurrect archived work.
    if (originals.has(group.projectId)) {
      const base = projects.find(p => p.id === group.projectId && !p.iteration);
      if (base && !!base.archived === group.archived && !group.iterations.some(i => i.id === base.id)) {
        if (group.iterations.some(i => i.number === 1)) continue;
        group.iterations.push({ id: base.id, number: 1, label: "" });
      }
    }
    if (ambiguous.has(group.projectId) || group.iterations.length < 2) continue;
    group.iterations.sort((a, b) => b.number - a.number);
    result.push(group);
  }
  return result;
}

export function libraryProjects(projects: ProjectSummary[], groups: ProjectSeries[]): ProjectSummary[] {
  const byId = new Map(projects.map(p => [p.id, p]));
  const members = new Map(groups.flatMap(g => g.iterations.map(i => [i.id, g] as const)));
  const library: ProjectSummary[] = [];
  for (const p of projects) {
    const series = members.get(p.id);
    if (!series) { library.push(p); continue; }
    if (p.id !== series.iterations[0].id) continue;
    const builds = series.iterations.map(i => byId.get(i.id)!);
    const created = builds.map(b => b.createdAtMs).filter((n): n is number => !!n);
    library.push({
      ...p, series, displayName: series.title, canDelete: false,
      pinned: builds.some(b => b.pinned),
      createdAtMs: created.length ? Math.min(...created) : p.createdAtMs,
      updatedAtMs: Math.max(...builds.map(b => b.updatedAtMs || 0)),
    });
  }
  return library;
}

export function libraryTree(nodes: CatalogTreeNode[], groups: ProjectSeries[]): CatalogTreeNode[] {
  const members = new Map(groups.flatMap(g => g.iterations.map(i => [i.id, g] as const)));
  function visit(node: CatalogTreeNode): CatalogTreeNode {
    const folders = node.folders.map(visit).filter(n => n.totalCount);
    const projects = node.projects.flatMap(p => {
      const group = members.get(p.id);
      if (!group) return [p];
      if (group.iterations[0].id !== p.id) return [];
      return [{ ...p, name: group.title, iterationIds: group.iterations.map(i => i.id) }];
    });
    return { ...node, folders, projects, totalCount: projects.length + folders.reduce((sum, n) => sum + n.totalCount, 0) };
  }
  return groups.length ? nodes.map(visit) : nodes;
}

export function projectLink(p: Pick<ProjectSummary, "id" | "series">): string {
  return p.series && !p.series.archived
    ? `/project/${encodeURIComponent(p.series.projectId)}/latest`
    : `/project/${encodeURIComponent(p.id)}`;
}
