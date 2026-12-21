import { accessFor, assetScope, scopeKey, parentScope, groupAccess, type Rule, type Receipt } from "./visibility.ts";
import type { CatalogTreeNode, ProjectSummary as Build, WorkspaceEntry } from "../types.ts";
import { humanizeLabel } from "./labels.ts";

// The catalog owns files, iterations, pins and archives. This layer only groups
// them. Keys survive collision-driven changes to public slugs ("checks-2").
export type Assignment = { project: string; task: string; owner: string; done: boolean };
export type ProjectInfo = {
  name: string;
  coverKey?: string;
  pinned?: boolean;
  instructions?: string;
  budget?: string;
  owner?: string;
};
export type Review = {
  revision: string;
  verdict: "approved" | "changes" | "pending";
  note: string;
  at: number;
  actor: string;
};
export type Dependency = { project: string; source: string; revision: string; title: string; version: string };
export type SpaceState = {
  sharing?: Record<string, Rule>;
  // Read-only Studio status projected onto API responses, separate from user settings.
  studio?: Record<string, Receipt>;
  studioAccount?: string;
  revision: number;
  projects: Record<string, ProjectInfo>;
  filing: Record<string, { project?: string; category?: string; experiment?: boolean }>;
  assignments: Record<string, Assignment>;
  links: Dependency[];
  decisions: Record<string, Review[]>;
};
export function emptySpace(): SpaceState {
  return { revision: 0, projects: {}, filing: {}, links: [], decisions: {}, assignments: {} };
}

export const title = (p: Build) => p.displayName || humanizeLabel(p.name) || p.id;
export const cover = (p: Build) => p.heroCardUrl || p.thumbnailUrl || "";
export const version = (p: Build) =>
  p.iteration ? "V" + p.iteration.number : p.series ? "V" + p.series.iterations[0].number : "Original";
export const rev = (p: Build) => p.buildRevision || p.id;
export const keyOf = (p: Build) => p.assetKey || p.historyRoot || p.dir;
export const timeOf = (p: Build) =>
  Date.parse(p.pipeline?.completedAt || p.pipeline?.updatedAt || "") || p.updatedAtMs || 0;
export const failed = (p: Build) =>
  Boolean(p.pipeline?.errorDetail || /^(error|failed|blocked)$/i.test(p.pipeline?.status || ""));
export const finished = (p: Build) =>
  !p.pipeline?.active && !failed(p) && /^(done|complete|completed|success)$/i.test(p.pipeline?.status || "");
export const recorded = (p: Build) =>
  !!(
    p.pipeline?.hasRecordedHistory ||
    p.pipeline?.runId ||
    (p.pipeline?.schemaVersion?.startsWith("bluedraft.creation.v") && p.pipeline.updatedAt)
  );
export function problems(p: Build) {
  const s = p.summary;
  return [
    [s.geoPassed, "Geometry"],
    [s.texPassed, "Textures"],
    [s.constraintsPassed, "Constraints"],
    [s.dfmPassed, "Manufacturing"],
    [s.ecadPassed, "Electronics"],
  ]
    .filter(([v]) => v === false)
    .map(([, label]) => String(label));
}
// A queued idea and a paused native preview need different next actions.
// A paused external process isn't necessarily waiting for clay approval.
export function nextBuildStep(p: Pick<Build,"pipeline">) {
  const q=p.pipeline;
  if(q?.active) return "Watch build";
  if(q?.status==="paused" && q.currentStage===3 && q.producer==="companion-build")return "Review clay";
  if(q?.status==="queued" && q.currentStage===1)return "Review & build";
  return "";
}
export function status(p: Build, now: number) {
  const q = p.pipeline;
  if (q?.active) {
    const stale = q.staleHeartbeat || (q.updatedAt && now - Date.parse(q.updatedAt) > 180000);
    return stale ? "No heartbeat" : "Running";
  }
  if (failed(p)) return "Failed";
  if (nextBuildStep(p)==="Review clay") return "Review clay";
  if (q?.status === "queued") return q.currentStage===1?"Brief saved":"Queued";
  if (q?.status === "cancelled") return "Stopped";
  if (finished(p)) return recorded(p) ? "Completed" : "Available";
  return "Draft";
}
export function progress(p: Build) {
  const q = p.pipeline;
  const step = q?.stages?.find((s) => s.id === q.currentStage);
  const x = q?.progress || step?.progress;
  const stages = q?.stages || [];
  const stage = q?.task || step?.label || humanizeLabel(q?.phase || "In progress");
  if (x && x.total > 0 && x.done >= 0) {
    return {
      stage,
      label: [x.done, "/", x.total, x.unit].filter((x) => x !== undefined).join(" "),
      fraction: Math.min(1, x.done / x.total),
    };
  }
  const done = stages.filter((s) => s.state === "done").length;
  const curStage = q?.active
    ? Math.max(1, Math.min(stages.length || 5, q.currentStage || done + 1))
    : done;
  return {
    stage,
    label: stages.length
      ? q?.active
        ? `Stage ${curStage} / ${stages.length}`
        : `${done} / ${stages.length} stages`
      : "",
    fraction: stages.length ? done / stages.length : null,
    explicitProgress: false,
  };
}
export function elapsed(p: Build, now: number) {
  const q = p.pipeline;
  if (!q) return "";
  const start = Date.parse(q.currentStageStartedAt || q.startedAt || "");
  const end = status(p, now) === "No heartbeat" ? Date.parse(q.updatedAt || "") : now;
  const secs =
    q.active && Number.isFinite(start) && Number.isFinite(end)
      ? (q.activeBaseSec || 0) + Math.floor(Math.max(0, end - start) / 1000)
      : q.totalDurationSec;
  if (secs == null || !Number.isFinite(secs)) return "";
  return (
    (secs >= 3600 ? Math.floor(secs / 3600) + ":" : "") +
    [Math.floor(secs / 60) % 60, Math.floor(secs % 60)].map((i) => String(i).padStart(2, "0")).join(":")
  );
}

/** Human-readable duration (`9m 15s`, `6s`, `1h 05m`) so completed history rows never look like a wall-clock time next to `09:05 AM`. */
export function elapsedHuman(p: Build, now: number) {
  const q = p.pipeline;
  if (!q) return "";
  const start = Date.parse(q.currentStageStartedAt || q.startedAt || "");
  const end = status(p, now) === "No heartbeat" ? Date.parse(q.updatedAt || "") : now;
  const raw =
    q.active && Number.isFinite(start) && Number.isFinite(end)
      ? (q.activeBaseSec || 0) + Math.floor(Math.max(0, end - start) / 1000)
      : q.totalDurationSec;
  if (raw == null || !Number.isFinite(raw)) return "";
  const secs = Math.max(0, Math.floor(raw));
  if (secs < 60) return `${secs}s`;
  const hrs = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const rem = secs % 60;
  if (hrs > 0) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  return rem > 0 ? `${mins}m ${String(rem).padStart(2, "0")}s` : `${mins}m`;
}

export interface Asset {
  key: string;
  project: string;
  assignment?: Assignment;
  category: string;
  experiment: boolean;
  reason: string;
  build: Build;
  versions: Build[];
  decisions: Review[];
  review?: Review;
  issue: string;
}
export interface SpaceProject extends ProjectInfo {
  id: string;
  assets: Asset[];
  experiments: Asset[];
  links: Dependency[];
  running: number;
}
// Resume an exact iteration without merging separate workspaces by title.
export function recentModels(models: Asset[], history: unknown): Asset[] {
  const ids = Array.isArray(history) ? history.filter((key): key is string => typeof key === "string") : [];
  const byId = new Map(models.flatMap(a => a.versions.map(p => [p.id, { asset:a, build:p }] as const)));
  const seen = new Set<Asset>();
  const ordered: Asset[] = [];
  for (const id of ids) {
    const found = byId.get(id);
    if (!found || found.build.archived || seen.has(found.asset)) continue;
    const { asset, build } = found;
    seen.add(asset);
    ordered.push(build.id === asset.build.id ? asset : { ...asset, build, review:reviewFor(asset,build) });
  }
  return ordered.concat(models.filter(a => !seen.has(a)).sort((a,b) => timeOf(b.build)-timeOf(a.build)));
}

export function reviewFor(a: Asset, p: Build) {
  return a.decisions.find((d) => d.revision === rev(p));
}
export function reviewReason(p: Build, review?: Review) {
  if (p.archived || p.pipeline?.active) return "";
  if (review?.verdict === "changes") return "Changes requested";
  if (review?.verdict === "pending") return "Review requested";
  if (failed(p)) return "Build failed";
  if (p.openPins) return p.openPins + " unresolved " + (p.openPins === 1 ? "pin" : "pins");
  if (review?.verdict === "approved") return "";
  if (problems(p).length) return problems(p).join(", ") + " check failed";
  if (p.summary.dfmAdvisories) return "Manufacturing advisory";
  if (p.series) return "Compare versions";
  return finished(p) && recorded(p) && !p.published ? "Ready for review" : "";
}
export function folders(assets: Asset[]) {
  const paths = new Map<string, number>();
  for (const { category } of assets) {
    const parts = category.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const key = parts.slice(0, i).join("/");
      paths.set(key, 1 + (paths.get(key) || 0));
    }
  }
  return Array.from(paths, ([key, count]) => ({ key, count })).sort((a, b) => a.key.localeCompare(b.key));
}
export function buildSpace(library: Build[], builds: Build[], workspaces: WorkspaceEntry[], state: SpaceState) {
  const byId = new Map(builds.map((p) => [p.id, p]));
  const projects = new Map<string, SpaceProject>();
  function project(id: string, name: string) {
    if (!projects.has(id))
      projects.set(id, {
        ...state.projects[id],
        name: state.projects[id]?.name || name,
        id,
        assets: [],
        experiments: [],
        running: 0,
        links: state.links.filter((l) => l.project === id),
      });
    return projects.get(id)!;
  }
  for (const [id, info] of Object.entries(state.projects)) project(id, info.name);
  for (const ws of workspaces) project("ws-" + ws.slug, ws.name || humanizeLabel(ws.slug));
  const assets: Asset[] = [];
  for (const build of library) {
    const key = keyOf(build);
    const file = state.filing[key] || {};
    const versions = build.series?.iterations.flatMap((it) => byId.get(it.id) || []) || [build];
    // For a local library, the first taxonomy label is a natural project.
    // Repositories retain their workspace identity regardless of taxonomy.
    const path = (build.taxonomy || []).filter((x) => x && x !== "live");
    const ws = build.workspace || "local";
    const isLocal = ["local", "live"].includes(ws);
    const root = isLocal ? path.shift() || "unsorted" : ws;
    const id = file.project || (isLocal ? "local-" + encodeURIComponent(root.toLowerCase()) : "ws-" + ws);
    const name = workspaces.find((w) => w.slug === ws)?.name || humanizeLabel(root);
    const category = file.category || path.map((x) => humanizeLabel(x)).join("/") || "General";
    const decisions = state.decisions[key] || [];
    const review = decisions.find((d) => d.revision === rev(build));
    const running = versions.filter((p) => p.pipeline?.active).length;
    const auto =
      build.outputReason &&
      !build.study &&
      !build.pinned &&
      !build.published &&
      !build.notes &&
      !build.series &&
      !build.iteration &&
      !build.openPins &&
      !decisions.length &&
      !file.project;
    const experiment =
      !build.archived &&
      !running &&
      !build.pinned &&
      !build.published &&
      !build.openPins &&
      !state.links.some((l) => l.source === key) &&
      (file.experiment ?? Boolean(auto));
    const assignee = state.assignments?.[key];
    const asset: Asset = {
      key,
      assignment: assignee?.project === id ? assignee : undefined,
      project: id,
      category,
      build,
      versions,
      review,
      decisions,
      experiment,
      reason: build.outputReason || "Manually filed",
      issue: reviewReason(build, review),
    };
    assets.push(asset);
    if (!build.archived) {
      const group = project(id, name);
      group.running += running;
      (experiment ? group.experiments : group.assets).push(asset);
    }
  }
  const sort = (a: Asset, b: Asset) =>
    Number(!!b.build.pinned) - Number(!!a.build.pinned) ||
    Number(!!b.build.pipeline?.active) - Number(!!a.build.pipeline?.active) ||
    Number(!!cover(b.build)) - Number(!!cover(a.build)) ||
    (b.build.updatedAtMs || 0) - (a.build.updatedAtMs || 0) ||
    a.key.localeCompare(b.key);
  for (const group of projects.values()) {
    group.assets.sort(sort);
    group.experiments.sort(sort);
  }
  const recent = (p: SpaceProject) => p.assets.reduce((t, a) => Math.max(t, a.build.updatedAtMs || 0), 0);
  const groups = [...projects.values()].sort(
    (a, b) =>
      Number(!!b.pinned) - Number(!!a.pinned) ||
      Number(!!b.running) - Number(!!a.running) ||
      Number(!!b.assets.length) - Number(!!a.assets.length) ||
      recent(b) - recent(a) ||
      a.name.localeCompare(b.name),
  );
  const main = assets.filter((a) => !a.experiment && !a.build.archived).sort(sort);
  const runs = main
    .flatMap((a) => a.versions.map((build) => ({ a, build })))
    .filter((r) => r.build.pipeline?.active || recorded(r.build) || failed(r.build))
    .sort(
      (a, b) =>
        Number(!!b.build.pipeline?.active) - Number(!!a.build.pipeline?.active) || timeOf(b.build) - timeOf(a.build),
    );
  const urgency = (a: Asset) =>
    failed(a.build) ? 0 : a.build.openPins ? 1 : a.review ? 2 : a.build.series ? 3 : problems(a.build).length ? 4 : 5;
  // Aggregate actual Studio acknowledgements separately from intended audiences.
  const uploadCounts = new Map<string, number>();
  for (const a of main) {
    if (!state.studio?.[a.key]?.last) continue;
    for (let scope = parentScope(assetScope(a)); scope; scope = parentScope(scope)) {
      const key = scopeKey(scope);
      uploadCounts.set(key, (uploadCounts.get(key) || 0) + 1);
    }
  }
  return {
    state,
    uploadCounts,
    groups,
    projects,
    assets,
    main,
    runs,
    archive: assets.filter((a) => a.build.archived),
    experiments: assets.filter((a) => a.experiment),
    inbox: main.filter((a) => a.issue).sort((a, b) => urgency(a) - urgency(b) || timeOf(b.build) - timeOf(a.build)),
  };
}

export type Board = ReturnType<typeof buildSpace>;
export function resolveLink(board: Board, link: Dependency) {
  const source = board.assets.find((a) => a.key === link.source && !a.build.archived);
  const pinned = source?.versions.find((v) => rev(v) === link.revision);
  return {
    source,
    pinned,
    status: !source
      ? "Source unavailable"
      : !pinned
        ? "Version unavailable"
        : rev(source.build) !== link.revision
          ? "Update available"
          : "Up to date",
  };
}

// The switcher uses the same grouping as Home. Leaf metadata still points
// at the source workspace so editing a blueprint cannot reclassify its repo.
export function projectTree(board: Board): CatalogTreeNode[] {
  return board.groups
    .filter((g) => g.assets.length)
    .map((g) => {
      const root: CatalogTreeNode = {
        access: groupAccess(board, { project: g.id }),
        kind: "workspace",
        name: g.name,
        key: g.id,
        slug: g.id,
        path: [],
        totalCount: 0,
        projects: [],
        folders: [],
      };
      for (const a of g.assets) {
        const p = a.build;
        let current = root;
        current.totalCount++;
        for (const label of a.category.split("/")) {
          const key = current.key + "/" + label;
          let next: CatalogTreeNode | undefined = current.folders.find((f) => f.key === key);
          if (!next) {
            next = {
              access: groupAccess(board, { project: g.id, folder: [...current.path, label].join("/") }),
              kind: "folder",
              key,
              name: label,
              path: [...current.path, label],
              totalCount: 0,
              projects: [],
              folders: [],
            };
            current.folders.push(next);
          }
          next.totalCount++;
          current = next;
        }
        current.projects.push({
          access: accessFor(board.state, assetScope(a)),
          id: p.id,
          name: title(p),
          iterationIds: p.series?.iterations.map((it) => it.id),
          dir: p.dir,
          workspace: p.workspace,
          taxonomy: p.taxonomy,
          order: p.order,
          tags: p.tags,
          category: p.category,
          thumbnailUrl: p.thumbnailUrl,
          liveActive: a.versions.some((v) => v.pipeline?.active),
          currentStage: p.pipeline?.currentStage,
          summary: p.summary,
        });
      }
      return root;
    });
}
