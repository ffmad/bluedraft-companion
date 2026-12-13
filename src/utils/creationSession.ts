import { reactive } from "vue";
import type { IterationDiff } from "../types";

export type CreationCompareMode = "off" | "clay_pbr" | "edge_diff" | "concept_split" | "render_split";
export type CreationMaterialPass = "final" | "clay" | "wireframe" | "albedo" | "normals" | "roughness";
export type CreationDrawerTab = null | "checks" | "changes" | "subassemblies" | "gallery" | "files" | "events";
export type CreationPlaybackMode = "idle" | "tour" | "replay";

export interface OtherActiveRunNotice {
  projectId: string;
  name: string;
  stage: number;
  message: string;
  runId?: string | null;
}

export interface CreationSessionState {
  /** 1..5 canonical chapter currently inspected inside Creation */
  stage: number;
  /** 0..100 continuous scrub across the 5 chapters (0=stage1, 25=stage2, 50=stage3, 75=stage4, 100=stage5) */
  scrubPct: number;
  /** Live-following mode during an active build */
  followLive: boolean;
  /** Count of live events received while user scrubbed away from the live marker */
  pendingLiveUpdates: number;
  /** Active auto-playback mode: Guided Tour (saved files) vs Recorded Replay (immutable history) */
  playbackMode: CreationPlaybackMode;
  playbackSpeed: 0.5 | 1 | 2;
  /** Active split/compare curtain on the live 3D stage */
  compareMode: CreationCompareMode;
  /** 0..100 vertical curtain divider position */
  splitPos: number;
  /** Instant shader material pass override (zero GLB reload) */
  materialPass: CreationMaterialPass;
  /** Stage 2 Blueprint Unpack factor (0..100) */
  blueprintUnpackPct: number;
  /** Stage 3 Topological Build-Up progress (0..100, 100 = all layers visible) */
  buildUpPct: number;
  /** Stage 1 registered 3D trace overlay toggle */
  showRegisteredTrace: boolean;
  /** Selected Stage 1 reference index */
  activeRefIndex: number;
  /** Selected Stage 3 edge diff index */
  activeDiffIndex: number;
  /** Selected Stage 5 render index */
  activeRenderIndex: number;
  /** Whether to show internal QA debug captures inside Stage 5 / Gallery */
  showDebugCaptures: boolean;
  /** Part-First Reverse Lineage selection (null = whole object) */
  focusedPartId: string | null;
  /** Russian-Doll nested subassembly focus (null = root assembly) */
  activeSubAssemblyId: string | null;
  /** On-demand right slide-over contextual drawer (closed by default) */
  drawerTab: CreationDrawerTab;
  /** Filter inside Checks drawer */
  checkScopeFilter: "all" | "blueprint" | "geo" | "dfm" | "tex" | "ecad";
  /** Same-camera thumbnails captured offscreen for each stage (keyed by `${projectId}:${stage}`) */
  stageThumbs: Record<string, string>;
  /** Cached structured diff against previous iteration ("What changed since V<prev>") */
  iterationDiff: IterationDiff | null;
  iterationDiffForId: string | null;
  /** Non-intrusive concurrent build notice (never hijacks active project) */
  otherActiveRun: OtherActiveRunNotice | null;
  /** Transient clipboard confirmation */
  copiedBriefFlash: boolean;
}

export function stageToScrub(stage: number): number {
  const clamped = Math.max(1, Math.min(5, Math.round(stage || 5)));
  // Canonical deterministic playhead target for each stage tab:
  // - Stage 1 (Concept):   0  (start of Concept)
  // - Stage 2 (Blueprint): 20 (assembled blockout, 0% unpack; scrubbing 20->39 unpacks smoothly)
  // - Stage 3 (Geometry):  59 (completed clay build-up = 100%; scrubbing 59->40 rewinds build-up smoothly)
  // - Stage 4 (Look):      79 (completed PBR pass; scrubbing 79->60 sweeps Clay<->PBR smoothly)
  // - Stage 5 (Proof):    100 (final verified state)
  switch (clamped) {
    case 1:
      return 0;
    case 2:
      return 20;
    case 3:
      return 59;
    case 4:
      return 79;
    default:
      return 100;
  }
}

/**
 * Strictly monotonic chapter & intra-chapter progress mapping across all 101 values (0..100):
 * - Stage 1: [0..19]  -> intra 0.00..1.00
 * - Stage 2: [20..39] -> intra 0.00..1.00
 * - Stage 3: [40..59] -> intra 0.00..1.00
 * - Stage 4: [60..79] -> intra 0.00..1.00
 * - Stage 5: [80..100]-> intra 0.00..1.00
 */
export function scrubToStage(pct: number): { stage: number; intra: number } {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  if (clamped >= 80) {
    return { stage: 5, intra: Math.max(0, Math.min(1, (clamped - 80) / 20)) };
  }
  const idx = Math.floor(clamped / 20); // 0..3
  const stage = idx + 1; // 1..4
  const start = idx * 20;
  const intra = (clamped - start) / 19;
  return { stage, intra: Math.max(0, Math.min(1, intra)) };
}

export interface DeterministicScrubPose {
  stage: number;
  intra: number;
  blueprintUnpackPct: number;
  buildUpPct: number;
  splitPos: number;
}

/**
 * Single deterministic pose function used by BOTH chapter tab clicks and timeline scrubbing,
 * guaranteeing that any scrub value 0..100 maps to the exact same stage choreography regardless
 * of whether the user clicked a chapter tab, pressed ArrowLeft/Right, or dragged the rail.
 */
export function poseForScrub(pct: number): DeterministicScrubPose {
  const { stage, intra } = scrubToStage(pct);
  return {
    stage,
    intra,
    blueprintUnpackPct: stage === 2 ? Math.round(Math.max(0, Math.min(80, intra * 80))) : 0,
    buildUpPct: stage === 3 ? Math.round(Math.max(25, Math.min(100, 25 + intra * 75))) : 100,
    splitPos: stage === 4 ? Math.round(Math.max(8, Math.min(92, 92 - intra * 84))) : 50,
  };
}

export interface GlbMountTracker {
  loading: boolean;
  mountedUrlBase: string | null;
  mountedSeq: number;
  failedUrlBase: string | null;
  failedSeq: number;
  failedReason: string | null;
}

export interface CheckpointWaitVerdict {
  status: "waiting" | "mounted" | "failed";
  reason?: string;
}

/**
 * Pure checkpoint mount verifier used by Stage3D replay & unit tests:
 * Requires an actual successful mount for the requested checkpoint URL and load sequence
 * (including LRU warm-cache hits). Fails immediately on HTTP 404 or GLB parse errors
 * instead of letting a previously mounted model masquerade under the next beat's caption.
 */
export function evaluateCheckpointLoadState(
  tracker: GlbMountTracker,
  expectedUrl: string | null | undefined,
  minSeq = 0,
): CheckpointWaitVerdict {
  const expectedBase = expectedUrl ? expectedUrl.split("?")[0] : null;
  if (!expectedBase) {
    if (tracker.loading) return { status: "waiting" };
    if (tracker.failedUrlBase && tracker.failedSeq > minSeq) {
      return { status: "failed", reason: tracker.failedReason || "Failed to load 3D model" };
    }
    return { status: "mounted" };
  }
  if (tracker.failedUrlBase === expectedBase && tracker.failedSeq >= minSeq) {
    return { status: "failed", reason: tracker.failedReason || `Failed to load ${expectedBase}` };
  }
  if (tracker.loading) return { status: "waiting" };
  if (tracker.mountedUrlBase === expectedBase && tracker.mountedSeq >= minSeq) {
    return { status: "mounted" };
  }
  return { status: "waiting" };
}

export function createCreationSession(): CreationSessionState {
  return reactive<CreationSessionState>({
    stage: 5,
    scrubPct: 100,
    followLive: true,
    pendingLiveUpdates: 0,
    playbackMode: "idle",
    playbackSpeed: 1,
    compareMode: "off",
    splitPos: 50,
    materialPass: "final",
    blueprintUnpackPct: 0,
    buildUpPct: 100,
    showRegisteredTrace: true,
    activeRefIndex: 0,
    activeDiffIndex: 0,
    activeRenderIndex: 0,
    showDebugCaptures: false,
    focusedPartId: null,
    activeSubAssemblyId: null,
    drawerTab: null,
    checkScopeFilter: "all",
    stageThumbs: {},
    iterationDiff: null,
    iterationDiffForId: null,
    otherActiveRun: null,
    copiedBriefFlash: false,
  });
}

export function resetSessionForProject(session: CreationSessionState, defaultStage = 5, isLive = false) {
  session.stage = defaultStage;
  session.scrubPct = stageToScrub(defaultStage);
  session.followLive = isLive;
  session.pendingLiveUpdates = 0;
  session.playbackMode = "idle";
  session.compareMode = "off";
  session.splitPos = 50;
  session.materialPass = defaultStage === 3 ? "clay" : "final";
  session.blueprintUnpackPct = 0;
  session.buildUpPct = 100;
  session.showRegisteredTrace = true;
  session.activeRefIndex = 0;
  session.activeDiffIndex = 0;
  session.activeRenderIndex = 0;
  session.showDebugCaptures = false;
  session.focusedPartId = null;
  session.activeSubAssemblyId = null;
  session.drawerTab = null;
  session.checkScopeFilter = "all";
  session.copiedBriefFlash = false;
}
