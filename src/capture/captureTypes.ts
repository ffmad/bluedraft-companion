import type { CaptureKind, CapturePayload } from "./captureQuality";
export interface Photo {
  scale: string;
  width_mm: number | null;
  thickness: number;
  notes: string[];
  alignment?: { support: number; median_relative_error: number };
  object?: {
    width: number;
    triangles: number;
    depth: string;
    side_profile: boolean;
    fit?: {
      profile: "inferred" | "registered" | "rejected" | "unusable";
      segmentation: "alpha" | "contrast";
      family: string;
      depth_width_ratio: number;
      openings?: { count: number; provenance: "inferred" };
      shape_field?: { status: "applied" | "abstained"; provenance: "inferred"; front_iou?: number };
      structural_prior?: {
        kind: "axial" | "single_plane_polygon" | "piecewise_planar_polyhedron";
        provenance: "inferred";
      };
      appearance?: { roughness: "inferred"; corrected_chart: "front" };
      depth_support?: "profile" | "flat_outline" | "conflicting_estimates" | "hidden_back";
      prior_support: number;
      profile_support?: number;
    };
  };
  room?: {
    aspect: number;
    vfov: number;
    type: string;
    center_depth: number;
    triangles: number;
    relative_scale: number;
  };
  match?: { accepted: boolean; automatic: boolean; score: number | null; rect: number[] | null };
  placed_width?: number;
}
/** Only describe the delivered mesh. A study preview can use a different solver. */
export function inferredShape(object?: Photo["object"]): string | undefined {
  if (!object || object.side_profile) return;
  if (object.fit?.shape_field?.status === "applied") return "Model-assisted estimate";
  if (object.fit?.structural_prior?.provenance !== "inferred") return;
  switch (object.fit.structural_prior.kind) {
    case "axial":
      return "Round body inferred";
    case "single_plane_polygon":
      return "Flat face inferred";
    case "piecewise_planar_polyhedron":
      return "Flat panels inferred";
  }
}
export interface Capture {
  id: string;
  kind: CaptureKind;
  created: number;
  elapsedMs: number;
  photo?: Photo;
  depth?: "local" | "unavailable" | "failed";
  options: Omit<CapturePayload, "primary" | "detail" | "side"> & { thickness?: number };
  objectVideo?: {
    status: "ok";
    mode: "orbit" | "turntable" | "uncertain";
    frames: number[];
    frames_decoded?: number;
    solved_frames?: number;
    alignment_warning?: boolean;
    preview_direction?: [number, number, number];
    suggested_direction?: [number, number, number];
    radial_exterior?: boolean;
    inferred_recess?: boolean;
    focal_refined?: boolean;
    triangles: number;
    vertices: number;
    coverage: number;
    depth_coverage?: number;
    span_deg?: number;
    check_iou?: number;
    next_view?: "higher_angle" | "opposite_side" | "underside";
    scale: "relative";
    recovered_frames: number;
    elapsed_ms: number;
  };
  video?: {
    blueprint: boolean;
    primaryFrame: number;
    referenceMs?: number;
    combined?: boolean;
    track?: boolean;
    mesh?: {
      triangles: number;
      keyframes: number[];
      scale: "relative";
      layers: {
        provenance: "triangulated_video" | "inferred_multiview_depth";
        triangles: number;
        vertices: number;
        frames: number[];
      }[];
    };
    meshRefusal?: string;
    fallbackCount?: number;
    estimatedPoints?: number;
    agreeingFrames?: number[];
    metrics: {
      frames_decoded: number;
      frames_interpolated: number;
      total_points: number;
      surfaces_count: number;
      median_reproj_err_px: number;
    };
  };
}
export const validId = (id: string) => /^[0-9a-f]{32}$/.test(id);
export function submitCapture(payload: CapturePayload) {
  const { primary, detail, side, ...options } = payload;
  const body = new FormData();
  body.set("primary", primary);
  if (detail) body.set("detail", detail);
  if (side) body.set("side", side);
  body.set("options", JSON.stringify(options));
  return body;
}
export class StudyExpired extends Error {}
export async function requestCapture(suffix: string, init: RequestInit = {}): Promise<Capture> {
  const response = await fetch("/api/capture" + suffix, { cache: "no-store", redirect: "error", ...init });
  if (response.status === 410 && init.body instanceof FormData && init.body.has("study")) {
    await response.body?.cancel();
    throw new StudyExpired();
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || typeof result.id !== "string" || !validId(result.id)) {
    throw new Error(result?.error || "Capture is unavailable. Check the local Companion server.");
  }
  return result;
}

export interface RecentCapture {
  id: string; kind: CaptureKind; created: number; reference: boolean;
}
const recentKey = "bluedraft:capture-history:1";
export function recentCaptures(): RecentCapture[] {
  try {
    const rows=JSON.parse(localStorage.getItem(recentKey)||"[]");
    if(Array.isArray(rows))return rows.filter(c=>c && typeof c.id==="string" && validId(c.id)
      && ["object","video","room","object-video"].includes(c.kind) && Number.isFinite(c.created)).slice(0,24);
  } catch {}
  return [];
}
export function rememberCapture(model: Capture, previous: RecentCapture[]=[]) {
  const item:RecentCapture={id:model.id,kind:model.kind,created:model.created,reference:!!model.photo?.room};
  const list=[...new Map([item,...recentCaptures(),...previous].map(c=>[c.id,c])).values()].slice(0,24);
  try { localStorage.setItem(recentKey, JSON.stringify(list)); } catch {}
  return list;
}
