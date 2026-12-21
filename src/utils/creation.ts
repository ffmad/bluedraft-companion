import type {
  BlueprintJoint,
  BlueprintPart,
  CreationCheckpoint,
  CreationErrorDetail,
  DfmPartMetric,
  GlbEntry,
  MeshTexMetric,
  PipelineStageItem,
  PipelineStatus,
  ProjectManifest,
  ScopedCheckItem,
  SubPartStatus,
  TraceRegistration,
} from "../types";

import {isAngularJoint} from "../../packages/viewer/stageJoints.ts";

export const stageIcons: Record<string, string> = {
  concept: "image",
  blueprint: "blueprint",
  geometry: "cube",
  look_motion: "palette",
  verify: "shield",
  // Legacy keys kept for backward compatibility
  sculpt: "cube",
  diff_geo: "compare",
  bake: "palette",
  animate: "play",
};

export const STAGE_SHORT_LABELS: Record<number, string> = {
  1: "Concept",
  2: "Blueprint",
  3: "Geometry",
  4: "Look",
  5: "Proof",
};

export function isDebugGlb(name: string): boolean {
  return /(?:^|[._-])(?:png|qa)(?=\.glb$)/i.test(name);
}

export function elapsed(p: PipelineStatus, now: number) {
  if (p.active) {
    const openStart = Date.parse(p.currentStageStartedAt || p.startedAt || "");
    const liveAdd = Number.isFinite(openStart) ? Math.max(0, Math.floor((now - openStart) / 1000)) : 0;
    if (p.activeBaseSec != null) return p.activeBaseSec + liveAdd;
    const start = Date.parse(p.startedAt || "");
    if (Number.isFinite(start)) return Math.max(0, Math.floor((now - start) / 1000));
  }
  return p.totalDurationSec ?? null;
}

export function duration(s: PipelineStageItem, now: number) {
  const start = Date.parse(s.startedAt || "");
  if (s.state === "running" && Number.isFinite(start))
    return (s.previousSec || 0) + Math.max(0, Math.floor((now - start) / 1000));
  return s.durationSec ?? null;
}

export function clock(seconds: number | null | undefined, estimated = false): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0 || (seconds === 0 && estimated)) return "—";
  const n = Math.floor(seconds);
  if (n === 0) return "< 1s";
  const pad = (v: number) => String(v).padStart(2, "0");
  return (
    (estimated ? "≈ " : "") +
    (n >= 3600 ? Math.floor(n / 3600) + ":" : "") +
    pad(Math.floor(n / 60) % 60) +
    ":" +
    pad(n % 60)
  );
}

export function versions(models: GlbEntry[]) {
  return models
    .filter((g) => !g.name.startsWith("sub/"))
    .sort(
      (a, b) =>
        (isDebugGlb(a.name) ? 1 : 0) - (isDebugGlb(b.name) ? 1 : 0) ||
        (b.mtimeMs || 0) - (a.mtimeMs || 0) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * Resolve the distinct saved 3D model snapshot for each canonical 5-milestone step.
 * Excludes debug PNG/QA exports (`*_png.glb`, `*_qa.glb`) whenever real exports exist.
 */
export function stageAsset(id: number, models: GlbEntry[]): GlbEntry | undefined {
  const all = versions(models);
  const clean = all.filter((g) => !isDebugGlb(g.name));
  const pool = clean.length ? clean : all;
  const primary =
    models.find((g) => !g.name.startsWith("sub/") && !isDebugGlb(g.name)) ||
    models.find((g) => !g.name.startsWith("sub/")) ||
    models[0];
  if (id === 0) return primary;
  const find = (re: RegExp) => pool.find((g) => re.test(g.name));
  switch (id) {
    case 3: // Geometry (unbaked clay / raw / assembled / root)
      return find(/(?:^|[._-])(?:raw|assembled)(?=[._-])/i) || find(/(?:^|[._-])root(?=[._-])/i) || primary;
    case 4: // Look & Motion (prefer canonical primary/baked GLB over animated to preserve blueprint joint + display mounts)
      return find(/(?:^|[._-])baked?(?=[._-])/i) || primary || find(/(?:^|[._-])animated?(?=[._-])/i);
    case 5: // Verify & Renders (prefer canonical primary/baked GLB)
      return find(/(?:^|[._-])baked?(?=[._-])/i) || primary || find(/(?:^|[._-])animated?(?=[._-])/i);
    default:
      return undefined;
  }
}

export interface StageAssetResolution {
  url: string | null;
  label: string;
  isDistinctHistorical: boolean;
  source: "checkpoint" | "saved" | "clay_fallback" | "none";
}

/**
 * Honest stage-asset resolution: never pretends the final baked GLB is an archived Stage 3
 * raw sculpt. When an explicit checkpointUrl is passed (e.g., during Recorded Replay of
 * chronological A -> B -> A checkpoints), it always resolves that exact checkpoint URL
 * instead of collapsing back to the latest GLB for the stage.
 */
export function distinctStageAsset(
  stageId: number,
  models: GlbEntry[],
  checkpoints: CreationCheckpoint[] = [],
  explicitCheckpointUrl?: string | null,
): StageAssetResolution {
  if (explicitCheckpointUrl) {
    const cleanUrl = explicitCheckpointUrl.split("?")[0];
    const matched = (checkpoints || []).find((c) => c.url && c.url.split("?")[0] === cleanUrl);
    return {
      url: explicitCheckpointUrl,
      label: matched?.label || matched?.sourceName || `Stage ${stageId} checkpoint`,
      isDistinctHistorical: true,
      source: "checkpoint",
    };
  }
  const cpGlb = [...(checkpoints || [])]
    .reverse()
    .find((c) => c.stage === stageId && c.url && c.relPath.toLowerCase().endsWith(".glb"));
  if (cpGlb?.url) {
    return {
      url: cpGlb.url,
      label: cpGlb.label || cpGlb.sourceName || `Stage ${stageId} checkpoint`,
      isDistinctHistorical: true,
      source: "checkpoint",
    };
  }

  const all = versions(models);
  const clean = all.filter((g) => !isDebugGlb(g.name));
  const pool = clean.length ? clean : all;
  const primary =
    models.find((g) => !g.name.startsWith("sub/") && !isDebugGlb(g.name)) ||
    models.find((g) => !g.name.startsWith("sub/")) ||
    models[0];

  if (stageId === 3) {
    const raw =
      pool.find((g) => /(?:^|[._-])(?:raw|assembled)(?=[._-])/i.test(g.name)) ||
      pool.find((g) => /(?:^|[._-])root(?=[._-])/i.test(g.name));
    if (raw) {
      return { url: raw.url, label: raw.name, isDistinctHistorical: true, source: "saved" };
    }
    if (primary) {
      return {
        url: primary.url,
        label: primary.name,
        isDistinctHistorical: false,
        source: "clay_fallback",
      };
    }
    return { url: null, label: "", isDistinctHistorical: false, source: "none" };
  }

  if (stageId === 4 || stageId === 5 || stageId === 0) {
    // Match server glbTierRank: baked/canonical primary first, animated fallback only when no baked primary exists.
    const fin =
      pool.find((g) => /(?:^|[._-])baked?(?=[._-])/i.test(g.name)) ||
      primary ||
      pool.find((g) => /(?:^|[._-])animated?(?=[._-])/i.test(g.name));
    if (fin) {
      return { url: fin.url, label: fin.name, isDistinctHistorical: true, source: "saved" };
    }
  }
  return { url: null, label: "", isDistinctHistorical: false, source: "none" };
}

export interface RecordedReplayStep {
  stage: number;
  label: string;
  ms: number;
  checkpointUrl?: string | null;
  checkpointId?: string;
  status?: string;
  phase?: string;
}

/**
 * Pure chronological playback step builder for Recorded Replay:
 * - Preserves exact A -> B -> A checkpoint URLs (never collapsing to the last GLB for a stage).
 * - Preserves same-phase retries in event history (only collapses adjacent identical duplicates).
 */
export function buildRecordedReplaySteps(
  pipeline: Pick<PipelineStatus, "checkpoints" | "events" | "stages" | "hasCheckpoints" | "hasRecordedHistory"> | null | undefined,
): RecordedReplayStep[] {
  if (!pipeline) return [];
  const isRecorded = Boolean(pipeline.hasCheckpoints || pipeline.hasRecordedHistory);
  if (!isRecorded) return [];
  const usable = (pipeline.stages || []).filter(usableStage);

  if ((pipeline.checkpoints?.length || 0) > 0) {
    return pipeline.checkpoints!.map((cp) => ({
      stage: cp.stage,
      label: `S${cp.stage} · ${cp.label}`,
      ms: 2200,
      checkpointUrl: cp.url || null,
      checkpointId: cp.id,
    }));
  }

  if ((pipeline.events?.length || 0) > 1) {
    const out: RecordedReplayStep[] = [];
    let prevSig = "";
    for (const ev of pipeline.events!) {
      if (ev.status !== "done" && ev.status !== "error") continue;
      if (usable.length > 0 && !usable.some((s) => s.id === ev.stage)) continue;
      const sig = `${ev.stage}|${ev.phase || ""}|${ev.status}|${ev.task || ""}|${ev.message || ""}`;
      if (sig === prevSig) continue;
      prevSig = sig;
      out.push({
        stage: ev.stage,
        label: ev.task || ev.message || `Stage ${ev.stage}`,
        ms: ev.stage === 4 ? 2600 : 2000,
        checkpointUrl: null,
        status: ev.status,
        phase: ev.phase,
      });
    }
    return out;
  }
  return [];
}

// While a nested scene is being authored, sub/*.glb and the bare root
// sculpt can appear before (or between) complete assemblies. Those files
// remain available in Files. The live stage should keep the whole layout.
export function primaryBuildAsset(p: Pick<ProjectManifest, "blueprint" | "glbs" | "pipeline" | "tomlFile">) {
  const glbs = p.glbs || [];
  const root = glbs.find(g => !g.name.startsWith("sub/"));
  if (!p.blueprint?.parts?.some(part => part.detail_level === "expanded")) return root || glbs[0];
  const stem = p.tomlFile?.replace(/\.bp\.toml$/i, "");
  const assembled = glbs.find(g => !g.name.startsWith("sub/") && !isDebugGlb(g.name) &&
    /(?:^|[._-])(?:baked?|animated|raw|assembled)(?=[._-])/i.test(g.name));
  if (assembled && (!root || root.name === stem + ".glb" || isDebugGlb(root.name))) return assembled;
  if (p.pipeline?.active && (!root || root.name === stem + ".glb")) return undefined;
  return root || glbs[0];
}

export function creationEntry(p: Pick<ProjectManifest, "pipeline" | "glbs"> | null) {
  const pipe = p?.pipeline;
  const latest = pipe?.stages?.filter(usableStage).at(-1)?.id;
  const waitingForFirstBuild = !p?.glbs?.length && !pipe?.events?.length;
  return {
    stage: pipe?.active ? pipe.currentStage || 1 : latest || (p?.glbs?.length ? 5 : 1),
    follow: !!pipe?.active || waitingForFirstBuild,
  };
}

export function usableStage(stage: PipelineStageItem) {
  return stage.state !== "pending" || !!stage.startedAt;
}

/**
 * Exact multi-part ID tokenizer & matcher shared by Part Lineage, Checks Drawer,
 * 3D Check Focus, and Fix Brief generation.
 * Splits pair/list labels like `"btn_a <-> deck_top_plate"` into exact IDs and NEVER
 * uses substring `.includes()` on free text (preventing `"btn_b"` matching `"btn_brightness"`
 * or `"lid"` matching `"Invalid button cutout"`).
 */
export function extractPartIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return String(raw)
    .split(/\s*(?:<->|↔|->|,|;|\+|\|)\s*/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function checkPartIds(chk: Pick<ScopedCheckItem, "partId" | "partIds"> | null | undefined): string[] {
  if (!chk) return [];
  if (Array.isArray(chk.partIds) && chk.partIds.length > 0) {
    return chk.partIds.map((s) => String(s).trim()).filter(Boolean);
  }
  return extractPartIds(chk.partId);
}

export function checkMatchesPart(
  chk: Pick<ScopedCheckItem, "partId" | "partIds"> | null | undefined,
  partId: string | null | undefined,
): boolean {
  if (!chk || !partId) return false;
  const targets = extractPartIds(partId).map((t) => t.toLowerCase());
  if (!targets.length) return false;
  const ids = checkPartIds(chk).map((id) => id.toLowerCase());
  if (!ids.length) return false;
  return ids.some((id) => targets.includes(id));
}

export interface PartLineageDossier {
  partId: string;
  label: string;
  part: BlueprintPart | null;
  joint: (BlueprintJoint & { label?: string }) | null;
  dfm: DfmPartMetric | null;
  dfmMinWallThreshold: number;
  tex: MeshTexMetric | null;
  checks: ScopedCheckItem[];
  subAssembly: SubPartStatus | null;
  trace: TraceRegistration | null;
  units: string;
  stageHeadline: (stageId: number) => string;
  stageMetrics: (stageId: number) => Array<{ label: string; value: string; tone?: "ok" | "warn" | "bad" }>;
}

/**
 * Compute a domain-agnostic 5-stage engineering lineage dossier for any clicked part
 * (e.g., Fold SP `btn_a`, Ficus Audrey `trunk`, Paris Loft `island_counter`).
 */
export function buildPartLineage(project: ProjectManifest | null, partId: string | null): PartLineageDossier | null {
  if (!project || !partId) return null;
  const low = partId.toLowerCase();
  const units = project.units || project.blueprint?.units || "mm";
  const part =
    project.blueprint?.parts?.find((p) => p.id.toLowerCase() === low) ||
    project.blueprint?.parts?.find((p) => p.label.toLowerCase() === low) ||
    null;

  const joint: PartLineageDossier["joint"] =
    project.blueprint?.joints?.find((j) =>
      (j.part_ids || []).some((pid) => pid.toLowerCase() === low),
    ) || null;

  const dfm =
    project.dfmReport?.parts?.find(
      (p) => p.blueprint_part?.toLowerCase() === low || p.mesh_name?.toLowerCase() === low,
    ) || null;
  const dfmMinWallThreshold = Number(project.dfmReport?.thresholds?.min_wall_mm ?? 1.2);
  const dfmProcessLabel = String(project.dfmReport?.process || "DFM").toUpperCase();

  const tex =
    project.texReport?.mesh_metrics?.find(
      (m) => m.blueprint_part?.toLowerCase() === low || m.mesh_name?.toLowerCase() === low,
    ) || null;

  const checks = (project.checks || []).filter((c) => checkMatchesPart(c, part?.id || partId));

  const wallFlag = checks.some(c => c.scope === "dfm" && c.severity !== "pass" &&
    (c.code === "thin_wall" || c.code === "dfm_thin_wall"));
  const subAssembly =
    (project.subParts || []).find(
      (sp) => sp.id.toLowerCase() === low || (sp.partIds || []).some((pid) => pid.toLowerCase() === low),
    ) || null;

  const trace = (project.traceData || []).find((t) => t.registered) || null;
  const label = part?.label || partId.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  const fmtPos = (pt?: [number, number, number]) =>
    pt ? `[${pt.map((n) => Number(n).toFixed(1)).join(", ")}] ${units}` : "—";
  const fmtSize = (sz?: [number, number, number]) =>
    sz ? `${sz.map((n) => Number(n).toFixed(1)).join(" × ")} ${units}` : "—";
  const fmtJointRange = (j: BlueprintJoint) => {
    const lo = j.range?.[0] ?? (j as unknown as { min?: number }).min;
    const hi = j.range?.[1] ?? (j as unknown as { max?: number }).max;
    const u = isAngularJoint(j) ? "°" : ` ${units}`;
    return lo != null && hi != null ? `${lo}..${hi}${u}` : j.kind;
  };
  const shortBtnLabel = (raw: string) => (raw.length > 16 ? raw.slice(0, 15).trimEnd() + "…" : raw);

  return {
    partId: part?.id || partId,
    label,
    part,
    joint,
    dfm,
    dfmMinWallThreshold,
    tex,
    checks,
    subAssembly,
    trace,
    units,
    stageHeadline(stageId: number) {
      switch (stageId) {
        case 1:
          if (trace) {
            return `Anchored to ${trace.view} ortho (${trace.width.toFixed(1)}×${trace.height.toFixed(1)} ${trace.units}) · center ${fmtPos(part?.pos)}.`;
          }
          return part?.provenance
            ? `Provenance: ${part.provenance} · target center ${fmtPos(part?.pos)}.`
            : `Reference placement for ${label} at ${fmtPos(part?.pos)}.`;
        case 2:
          return part
            ? `Solved ${part.shape} envelope ${fmtSize(part.size)} in ${part.layer} (${part.role}${part.mass_g ? `, ${part.mass_g.toFixed(1)} g` : ""}).`
            : `Solved blueprint volume for ${label}.`;
        case 3:
          if (dfm) {
            const thin = wallFlag;
            return thin
              ? `Sculpted ${dfm.tris ?? "—"} tris · min wall ${dfm.min_wall_mm?.toFixed(2)} mm vs ${dfmMinWallThreshold} mm ${dfmProcessLabel} advisory.`
              : `Sculpted ${dfm.tris ?? "—"} tris · min wall ${dfm.min_wall_mm?.toFixed(2) ?? "—"} mm (${dfmProcessLabel}), ${dfm.standing_overhang_pct?.toFixed(0) ?? 0}% overhang.`;
          }
          return `Unpainted sculpted mesh geometry for ${label}.`;
        case 4:
          if (joint) {
            return `Finished ${part?.material_class || "PBR"} · ${joint.kind} joint (${fmtJointRange(joint)}). Sweep Clay ↔ PBR or actuate live.`;
          }
          return tex
            ? `Baked PBR (${tex.texel_density_px_per_unit.toFixed(1)} px/${units}, rough ${tex.mean_roughness.toFixed(2)}, metal ${tex.mean_metallic.toFixed(2)}).`
            : `Finished material pass for ${label}. Sweep Clay ↔ PBR divider in the same pose.`;
        case 5: {
          if (checks.length === 0) return `No checks for this part (${label}).`;
          const fails = checks.filter((c) => c.severity === "fail").length;
          const advisories = checks.filter((c) => c.severity === "advisory").length;
          if (fails > 0) return `${fails} P0 blocker(s) reference ${label} — click a check below to inspect.`;
          if (advisories > 0) return `0 P0 blockers · ${advisories} P1 advisory on ${label}.`;
          return `${checks.length} matched check${checks.length === 1 ? "" : "s"} passed for ${label}.`;
        }
        default:
          return label;
      }
    },
    stageMetrics(stageId: number) {
      const out: Array<{ label: string; value: string; tone?: "ok" | "warn" | "bad" }> = [];
      if (stageId === 1) {
        if (part) out.push({ label: "Center", value: fmtPos(part.pos) });
        if (trace) out.push({ label: "Trace", value: `${trace.view.toUpperCase()} · ${trace.contourPts.length} pts`, tone: "ok" });
        if (part?.provenance) out.push({ label: "Source", value: part.provenance });
      } else if (stageId === 2) {
        if (part) {
          out.push({ label: "Size", value: fmtSize(part.size) });
          out.push({ label: "Layer", value: part.layer });
          if (part.mass_g) out.push({ label: "Mass", value: `${part.mass_g.toFixed(1)} g` });
        }
        if (joint) out.push({ label: "Travel", value: fmtJointRange(joint), tone: "ok" });
      } else if (stageId === 3) {
        if (dfm?.tris != null) out.push({ label: "Tris", value: dfm.tris.toLocaleString() });
        if (dfm?.min_wall_mm != null) {
          const thin = wallFlag;
          out.push({
            label: "Min wall",
            value: `${dfm.min_wall_mm.toFixed(2)} / ${dfmMinWallThreshold} mm`,
            tone: thin ? "warn" : "ok",
          });
        }
        if (dfm?.median_wall_mm != null) out.push({ label: "Median", value: `${dfm.median_wall_mm.toFixed(2)} mm` });
      } else if (stageId === 4) {
        if (tex) {
          out.push({ label: "Density", value: `${tex.texel_density_px_per_unit.toFixed(1)} px/${units}`, tone: "ok" });
          out.push({ label: "Rough / Metal", value: `${tex.mean_roughness.toFixed(2)} / ${tex.mean_metallic.toFixed(2)}` });
        } else if (part?.material_class) {
          out.push({ label: "Material", value: part.material_class });
        }
        if (joint) out.push({ label: "Joint", value: joint.label || joint.id, tone: "ok" });
      } else if (stageId === 5) {
        for (const c of checks.slice(0, 3)) {
          out.push({
            label: c.scope.toUpperCase(),
            value: c.measured ? `${c.measured}${c.threshold ? ` (${c.threshold})` : ""}` : c.title,
            tone: c.severity === "fail" ? "bad" : c.severity === "advisory" ? "warn" : "ok",
          });
        }
        if (!out.length) out.push({ label: "Checks", value: "No checks for part" });
      }
      return out;
    },
  };
}

/** Mask live reports while a recorded asset is visible. Revisited blobs
 * may have different proofs, so a replay beat also supplies its entry ID. */
export function projectAtCheckpoint(project: ProjectManifest, url?: string | null, id?: string | null): ProjectManifest {
  const path = url?.split("?")[0];
  if (!path) return project;
  const entries = project.pipeline?.checkpoints || [];
  const cp = [...entries].reverse().find(c => c.url?.split("?")[0] === path && (!id || id === c.id));
  if (!cp && !path.includes("/.bluedraft-checkpoints/")) return project;
  const proof = cp?.proof && cp.proof.hash === cp.hash ? cp.proof : null;
  return { ...project, viewedCheckpoint: cp, checks: proof?.checks || [], checkScopes: proof?.checkScopes,
    geoReport: null, texReport: null, dfmReport: null, ecad: null, diffs: [] };
}

export interface StageContextAction {
  id: "split_ref" | "unpack_bp" | "compare_diff" | "clay_pbr" | "actuate" | "split_render" | "open_checks";
  label: string;
  icon: string;
}

/**
 * Concise 1-sentence stage narrative + single capability-driven action for the bottom strip.
 */
export function stageSummaryAndAction(
  stageId: number,
  project: ProjectManifest | null,
  focusedLineage: PartLineageDossier | null,
  activeSub: SubPartStatus | null,
): { sentence: string; action: StageContextAction | null } {
  if (!project) return { sentence: "", action: null };

  if (focusedLineage) {
    const sentence = focusedLineage.stageHeadline(stageId);
    if (stageId === 4 && focusedLineage.joint) {
      const shortName = focusedLineage.joint.label || focusedLineage.joint.id;
      const trimmed = shortName.length > 14 ? shortName.slice(0, 13).trimEnd() + "…" : shortName;
      return {
        sentence,
        action: { id: "actuate", label: `Test ${trimmed}`, icon: "play" },
      };
    }
    if (stageId === 4) {
      return { sentence, action: { id: "clay_pbr", label: "Clay ↔ PBR", icon: "compare" } };
    }
    if (stageId === 5 && focusedLineage.checks.length) {
      return { sentence, action: { id: "open_checks", label: `Checks (${focusedLineage.checks.length})`, icon: "shield" } };
    }
    if (stageId === 2) {
      return { sentence, action: { id: "unpack_bp", label: "Unpack", icon: "explode" } };
    }
    if (stageId === 3 && project.diffs?.some((d) => d.overlayUrl)) {
      return { sentence, action: { id: "compare_diff", label: "Edge Diff", icon: "compare" } };
    }
    if (stageId === 1 && (project.refs?.length || project.traceData?.length)) {
      return { sentence, action: { id: "split_ref", label: "Reference", icon: "image" } };
    }
    return { sentence, action: null };
  }

  const subPrefix = activeSub ? `${activeSub.label || activeSub.id}: ` : "";
  const subTotalsPrefix = activeSub ? `${activeSub.label || activeSub.id} · Root totals: ` : "";
  const glbRes = distinctStageAsset(stageId, project.glbs || [], project.pipeline?.checkpoints || []);

  const cp = project.viewedCheckpoint;
  if (cp && stageId >= 3) {
    const scopes = project.checkScopes;
    const results = [scopes?.geo, scopes?.tex, scopes?.dfm]
      .filter(s => s && s.status !== "none").map(s => s!.headline);
    const sentence = [subTotalsPrefix ? subTotalsPrefix.trim() : "", cp.label, results.join(" · ") || "No checks saved"]
      .filter(Boolean).join(" · ");
    return { sentence, action: stageId === 5
      ? project.renders?.length ? { id: "split_render", label: "Split Render", icon: "compare" }
        : { id: "open_checks", label: "All Checks", icon: "shield" }
      : { id: "clay_pbr", label: "Clay ↔ PBR", icon: "compare" } };
  }

  switch (stageId) {
    case 1: {
      const refCount = project.refs?.length || 0;
      const regCount = project.traceData?.length || 0;
      const sentence =
        regCount > 0
          ? `${subPrefix}${refCount} reference view${refCount === 1 ? "" : "s"} with ${regCount} calibrated orthographic trace${regCount === 1 ? "" : "s"}.`
          : refCount > 0
            ? `${subPrefix}${refCount} reference image${refCount === 1 ? "" : "s"} linked to the 3D bounding grid.`
            : `${subPrefix}Concept brief and target proportions initialized.`;
      return {
        sentence,
        action: refCount > 0 ? { id: "split_ref", label: "Split Ref", icon: "image" } : null,
      };
    }
    case 2: {
      const parts = activeSub?.partIds?.length || project.blueprint?.parts?.length || 0;
      const joints = project.blueprint?.joints?.length || 0;
      const cons = project.blueprint?.constraints?.length || 0;
      const passed = project.blueprint?.passed;
      const sentence = `${subPrefix}Solved ${parts} part${parts === 1 ? "" : "s"}${joints ? `, ${joints} joint${joints === 1 ? "" : "s"}` : ""}${cons ? ` · ${passed ? "all" : "some"} ${cons} constraints ${passed ? "pass" : "need attention"}` : ""}.`;
      return {
        sentence,
        action: parts > 1 ? { id: "unpack_bp", label: "Unpack", icon: "explode" } : null,
      };
    }
    case 3: {
      const geoScope = project.checkScopes?.geo;
      const dfmScope = project.checkScopes?.dfm;
      const srcNote =
        glbRes.source === "checkpoint"
          ? "Recorded checkpoint"
          : glbRes.source === "saved"
            ? "Saved raw sculpt"
            : "Clay shader over saved mesh";
      const bits = [srcNote];
      if (geoScope && geoScope.status !== "none") bits.push(`GEO: ${geoScope.headline}`);
      if (dfmScope && dfmScope.status !== "none") bits.push(`DFM: ${dfmScope.headline}`);
      const hasDiff = project.diffs?.some((d) => d.overlayUrl);
      return {
        sentence: `${activeSub ? subTotalsPrefix : ""}${bits.join(" · ")}.`,
        action: hasDiff
          ? { id: "compare_diff", label: "Edge Diff", icon: "compare" }
          : { id: "clay_pbr", label: "Clay ↔ PBR", icon: "compare" },
      };
    }
    case 4: {
      const bits: string[] = [];
      if (project.texReport) bits.push(`${project.texReport.draw_calls} draw calls`);
      if (project.blueprint?.joints?.length) bits.push(`${project.blueprint.joints.length} interactive joints`);
      if (project.displayCount) bits.push(`${project.displayCount} live display${project.displayCount === 1 ? "" : "s"}`);
      const sentence = `${activeSub && bits.length ? subTotalsPrefix : subPrefix}${bits.length ? bits.join(" · ") : "PBR finish and materials"} — drag the divider to sweep Clay ↔ PBR.`;
      return {
        sentence,
        action: { id: "clay_pbr", label: "Clay ↔ PBR", icon: "compare" },
      };
    }
    case 5: {
      const scopes = project.checkScopes;
      const summaryBits: string[] = [];
      if (scopes?.geo && scopes.geo.status !== "none") summaryBits.push(`GEO ${scopes.geo.headline}`);
      if (scopes?.tex && scopes.tex.status !== "none") summaryBits.push(scopes.tex.status === "pass" ? "TEX PASS" : scopes.tex.headline);
      if (scopes?.dfm && scopes.dfm.status !== "none") summaryBits.push(scopes.dfm.status === "pass" ? "DFM PASS" : `DFM ${scopes.dfm.headline}`);
      const heroRender = (project.renders || []).find((r) => r.kind !== "debug");
      return {
        sentence: `${activeSub && summaryBits.length ? subTotalsPrefix : subPrefix}${summaryBits.length ? summaryBits.join(" · ") : "Verification and studio proof renders"}.`,
        action: heroRender
          ? { id: "split_render", label: "Split Render", icon: "compare" }
          : { id: "open_checks", label: "All Checks", icon: "shield" },
      };
    }
    default:
      return { sentence: "", action: null };
  }
}

/**
 * Generate a concrete, actionable fix brief for clipboard copy during Failure Recovery UX.
 * Never pairs a part-specific error with an unrelated failing check from another part.
 */
export function buildFixBrief(
  project: ProjectManifest,
  errorDetail?: CreationErrorDetail | null,
  failingCheck?: ScopedCheckItem | null,
): string {
  const lines = [
    `# Bluedraft Fix Brief — ${project.displayName || project.name}`,
    `- **Project Dir:** \`${project.dir}\``,
    `- **Stage:** ${project.pipeline?.currentStage ?? "?"} (${project.pipeline?.phase || "unknown"})`,
  ];
  const errPart = errorDetail?.part || null;
  // Only attach failingCheck if there is no errorDetail.part, or the check matches that exact part ID!
  const matchedCheck =
    failingCheck && (!errPart || checkMatchesPart(failingCheck, errPart))
      ? failingCheck
      : null;

  const part = errPart || matchedCheck?.partId || project.pipeline?.partPath || null;
  if (part) lines.push(`- **Target Part / Path:** \`${part}\``);
  if (errorDetail) {
    lines.push(`- **Error:** ${errorDetail.message}`);
    if (errorDetail.suggestion) lines.push(`- **Suggested Fix:** ${errorDetail.suggestion}`);
  }
  if (matchedCheck) {
    lines.push(`- **Check Scope:** ${matchedCheck.scope.toUpperCase()} (${matchedCheck.severity})`);
    lines.push(`- **Finding:** ${matchedCheck.title}`);
    if (matchedCheck.measured) {
      lines.push(`- **Measured vs Threshold:** ${matchedCheck.measured}${matchedCheck.threshold ? ` (req: ${matchedCheck.threshold})` : ""}`);
    }
    if (matchedCheck.location) {
      lines.push(`- **3D Location (${project.units}):** [${matchedCheck.location.map((n) => Number(n).toFixed(2)).join(", ")}]`);
    }
    if (matchedCheck.detail) lines.push(`- **Detail:** ${matchedCheck.detail}`);
    if (matchedCheck.suggestion && matchedCheck.suggestion !== errorDetail?.suggestion) {
      lines.push(`- **Check Suggestion:** ${matchedCheck.suggestion}`);
    }
  } else if (!errorDetail && project.pipeline?.message) {
    lines.push(`- **Status Message:** ${project.pipeline.message}`);
  }
  if (project.pipeline?.lastGoodGlbUrl) {
    lines.push(`- **Last Saved Reference Asset:** \`${project.pipeline.lastGoodGlbUrl}\``);
  }
  lines.push(`\nFix the failing feature above, re-run verification, and update \`live_stage.json\` cleanly.`);
  return lines.join("\n");
}
