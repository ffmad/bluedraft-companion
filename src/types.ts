import type {MateRecord} from "../packages/project-runtime/typed-mates.mjs";
import type { BlueprintJoint, SimSpec } from "@bluedraft/simulation/types.ts";
import type { LightingSpec } from "@bluedraft/viewer/stageLighting.ts";
export * from "@bluedraft/simulation/types.ts";
export type {
  LightingSpec,
  LightingSunSpec,
  LightingEnvironmentSpec,
  LightingPostSpec,
  LightingPortalSpec,
} from "@bluedraft/viewer/stageLighting.ts";

export interface ProduceVerdicts {
  schema?: string;
  elapsedMs?: number | null;
  stale?: boolean;
  staleReason?: string | null;
  modelSha256?: string | null;
  currentModelSha256?: string | null;
  technical: {
    status: "passed" | "failed";
    passed: boolean;
    blockers: string[];
  };
  visual: {
    status: "passed" | "failed" | "uncertain" | "skipped" | "pending";
    passed: boolean;
    state: string;
    review: string;
    skipReason: string | null;
    blockers: string[];
    uncertain: string[];
  };
  release: {
    status: "ready" | "blocked" | "needs_visual_review";
    ready: boolean;
    reasons: string[];
  };
}

export interface ProjectSummaryInfo {
  parts: number;
  joints: number;
  constraintsPassed: boolean | null;
  geoPassed: boolean | null;
  geoP0: number | null;
  dfmPassed?: boolean | null;
  dfmAdvisories?: number;
  dfmP0?: number | null;
  dfmP1?: number | null;
  texPassed: boolean | null;
  texP0: number | null;
  tris: number | null;
  massG: number | null;
  diffCount: number;
  belowTarget?: number;
  hasEcad?: boolean;
  ecadPassed?: boolean | null;
  ecadDrcErrors?: number | null;
  ecadComponents?: number | null;
  produceVerdicts?: ProduceVerdicts | null;
}

export interface ChildBlueprintRef {
  name: string;
  relPath: string;
}

export interface ProjectSummary {
  projectId?: string;
  brainPageId?: string;
  assetKey?: string;
  buildRevision?: string;
  openPins?: number;
  outputReason?: string;
  study?: boolean;
  benchmark?: { targetPassed: boolean | null; trials: number; triangles: number | null; ms: number | null };
  id: string;
  iteration?: ProjectIteration | false;
  historyRoot?: string;
  series?: ProjectSeries;
  name: string;
  displayName?: string | null;
  pinned?: boolean;
  archived?: boolean;
  notes?: string;
  canDelete?: boolean;
  updatedAtMs?: number;
  createdAtMs?: number;
  category: string;
  units: string;
  description: string;
  dir: string;
  workspace: string;
  taxonomy: string[];
  order: number;
  tags: string[];
  thumbnailUrl?: string | null;
  heroCardUrl?: string | null;
  primaryGlbUrl?: string | null;
  primaryGlbMtimeMs?: number;
  primaryGlbSizeKb?: number;
  hasSim?: boolean;
  displayCount?: number;
  published?: boolean;
  summary: ProjectSummaryInfo;
  children: ChildBlueprintRef[];
  pipeline?: PipelineStatus;
}

export interface WorkspaceEntry {
  slug: string;
  name: string;
  rootDir: string;
  description: string;
  taxonomyHints: string[];
  discoveredDocs?: string[];
  discoveredBlueprints?: string[];
  discoveredGlbDirCount?: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogTreeProject {
  access?:import("./utils/visibility").Access;
  id: string;
  iterationIds?: string[];
  name: string;
  dir: string;
  workspace: string;
  taxonomy: string[];
  order: number;
  tags: string[];
  category: string;
  thumbnailUrl?: string | null;
  liveActive?: boolean;
  currentStage?: number;
  summary: ProjectSummaryInfo;
}

export interface CatalogTreeNode {
  access?:import("./utils/visibility").Access;
  kind: "workspace" | "folder";
  key: string;
  name: string;
  slug?: string;
  rootDir?: string | null;
  status?: string;
  path: string[];
  totalCount: number;
  folders: CatalogTreeNode[];
  projects: CatalogTreeProject[];
}

export type StudioRoute = "home" | "project" | "brain" | "system";

export interface ProjectIteration {
  projectId: string;
  number: number;
  title?: string;
  label?: string;
  originalId?: string;
  originalName?: string;
  parentId?: string;
  parentRevision?: string;
  parentHistory?: string;
  sourceRevision?: string;
  layoutOnly?: boolean;
  embeddedFinish?: boolean;
}

export interface ProjectSeries {
  projectId: string;
  title: string;
  archived: boolean;
  iterations: { id: string; number: number; label: string }[];
}

export interface CatalogResponse {
  workspaces: WorkspaceEntry[];
  canIterate?: boolean;
  iterations?: ProjectSummary[];
  series?: ProjectSeries[];
  liveDir?: string;
  tree: CatalogTreeNode[];
  projects: ProjectSummary[];
}

export interface GlbEntry {
  name: string;
  label: string;
  tier?: number;
  mtimeMs?: number;
  sizeKb: number;
  url: string;
}

export interface RefImageEntry {
  name: string;
  key: string;
  mtimeMs?: number;
  url: string;
  kind?: "hero" | "sheet" | "debug";
  lineageWarning?: string | null;
}

export interface CreationProgress {
  done: number;
  total: number;
  unit?: string;
}

export interface CreationErrorDetail {
  part?: string | null;
  message: string;
  suggestion?: string | null;
}

export interface CreationCheckpoint {
  proof?: { hash: string; checks: ScopedCheckItem[]; checkScopes: CheckScopeMap } | null;
  id: string;
  stage: number;
  role: string;
  relPath: string;
  sourceName?: string;
  hash: string;
  sizeKb: number;
  createdAt: string;
  runId?: string | null;
  seq?: number | null;
  label: string;
  url?: string;
  registration?: Record<string, unknown> | null;
}

export interface PipelineStageItem {
  id: number;
  key: string;
  label: string;
  state: "done" | "running" | "pending" | "error";
  detail: string;
  startedAt?: string | null;
  durationSec?: number | null;
  previousSec?: number;
  estimated?: boolean;
  provenance?: "recorded" | "saved" | "estimated" | "pending";
  hasDistinctGlb?: boolean;
  checkpointCount?: number;
  progress?: CreationProgress | null;
  activePartIds?: string[];
  task?: string | null;
  errorDetail?: CreationErrorDetail | null;
}

export interface PipelineEvent {
  construction?:import("@bluedraft/brain/construction-score.mjs").ConstructionRecord;
  finish?: {model:string;look?:import("@bluedraft/brain/shaders.mjs").ProjectLook;hints:Record<string,string>};
  capturedAt?: string;
  evidence?: import("./utils/creationTrack").Evidence;
  evidenceUnavailable?: boolean;
  time: string;
  seq?: number;
  runId?: string | null;
  stage: number;
  phase: string;
  status: string;
  message: string;
  task?: string | null;
  partPath?: string | null;
  activePartIds?: string[];
  progress?: CreationProgress | null;
  producer?: string | null;
  attempt?: number;
  artifact?: { role: string; hash: string; relPath: string; registration?: Record<string, unknown> | null } | null;
  errorDetail?: CreationErrorDetail | null;
}

export interface PipelineStatus {
  schemaVersion?: string;
  runId?: string | null;
  active: boolean;
  staleHeartbeat?: boolean;
  currentStage: number;
  status: string;
  phase: string;
  task?: string | null;
  partPath?: string | null;
  activePartIds?: string[];
  progress?: CreationProgress | null;
  attempt?: number;
  producer?: string | null;
  message: string;
  errorDetail?: CreationErrorDetail | null;
  lastGoodGlbUrl?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  currentStageStartedAt?: string | null;
  activeBaseSec?: number | null;
  totalDurationSec?: number | null;
  wallDurationSec?: number | null;
  sessions?: number;
  estimated?: boolean;
  hasRecordedHistory?: boolean;
  hasCheckpoints?: boolean;
  checkpoints?: CreationCheckpoint[];
  updatedAt: string | null;
  events: PipelineEvent[];
  stages: PipelineStageItem[];
}

export interface SubPartStatus {
  id: string;
  label?: string;
  hasBlueprint: boolean;
  hasBrief: boolean;
  hasGlb: boolean;
  hasSculta?: boolean;
  glbUrl: string | null;
  svgUrl: string | null;
  partIds?: string[];
  partCount?: number | null;
  sizeKb?: number | null;
  hasAssembledInRoot?: boolean;
  state: "planned" | "briefed" | "sculpted" | "assembled";
}

export interface TraceFeatureItem {
  kind: string;
  label?: string;
  center?: [number, number];
  size?: [number, number];
  confidence?: number;
}

export interface TraceRegistration {
  id: string;
  view: string;
  units: string;
  width: number;
  height: number;
  depth?: number | null;
  aspect: number;
  partingSeamY?: number | null;
  cornerRadius?: number | null;
  features: TraceFeatureItem[];
  contourPts: [number, number][];
  refUrl: string | null;
  overlayUrl: string | null;
  jsonUrl: string;
  registered: boolean;
}

export interface DfmPartMetric {
  mesh_name: string;
  blueprint_part?: string | null;
  role?: string;
  tris?: number;
  volume_cm3?: number;
  surface_area_cm2?: number;
  min_wall_mm?: number;
  p05_wall_mm?: number;
  median_wall_mm?: number;
  thin_wall_area_pct?: number;
  thinnest_point_mm?: [number, number, number] | null;
  standing_overhang_pct?: number;
  best_print_orientation?: string;
  best_overhang_pct?: number;
  best_bed_contact_pct?: number;
}

export interface DfmReport {
  schema_version?: string;
  blueprint_name?: string;
  process?: string;
  thresholds?: {
    min_wall_mm?: number;
    max_overhang_deg?: number;
    min_gap_mm?: number;
    max_bore_gap_mm?: number;
  };
  parts_analyzed?: number;
  parts: DfmPartMetric[];
  p0_count?: number;
  p1_count?: number;
  passed?: boolean;
  defects?: VerifyDefect[];
}

export type CheckScopeKey = "blueprint" | "geo" | "dfm" | "tex" | "ecad";

export interface ScopedCheckItem {
  id: string;
  scope: CheckScopeKey;
  severity: "pass" | "advisory" | "fail";
  code: string;
  title: string;
  partId?: string | null;
  partIds?: string[];
  location?: [number, number, number] | null;
  measured?: string | null;
  threshold?: string | null;
  unit?: string | null;
  detail: string;
  suggestion?: string | null;
}

export interface CheckScopeSummary {
  scope: CheckScopeKey;
  label: string;
  status: "pass" | "advisory" | "fail" | "info" | "none";
  p0: number;
  p1: number;
  total: number;
  unchecked?: number;
  excluded?: number;
  headline: string;
}

export type CheckScopeMap = Record<CheckScopeKey, CheckScopeSummary>;

export interface IterationDiff {
  fromId: string;
  fromNumber: number;
  fromLabel: string;
  fromGlbUrl: string | null;
  toId: string;
  toNumber: number;
  toLabel: string;
  partsAdded: Array<{ id: string; label: string; layer?: string; role?: string; size?: [number, number, number] }>;
  partsRemoved: Array<{ id: string; label: string; layer?: string; role?: string }>;
  partsChanged: Array<{
    id: string;
    label: string;
    sizeDelta: number[];
    posDelta: number[];
    materialChanged: boolean;
    layerChanged: boolean;
    fromSize?: [number, number, number];
    toSize?: [number, number, number];
  }>;
  jointsAdded: Array<{ id: string; label: string; kind?: string }>;
  jointsRemoved: Array<{ id: string; label: string }>;
  jointsChanged: Array<{ id: string; label: string; from: [number, number]; to: [number, number] }>;
  varsChanged: Array<{ key: string; from: number | null; to: number | null }>;
  scopeDeltas: Array<{
    scope: string;
    label: string;
    fromStatus: string;
    toStatus: string;
    fromHeadline: string;
    toHeadline: string;
  }>;
  metrics: {
    partsDelta: number;
    jointsDelta: number;
    trisDelta: number | null;
    massDeltaG: number | null;
    displaysDelta: number;
    rendersDelta: number;
  };
  summaryLines: string[];
}

export interface DriftCluster {
  quadrant: string;
  norm_center: [number, number];
  units_center: [number, number];
  unmatched_ref_edge_px: number;
  unmatched_cand_edge_px: number;
  severity: number;
}

export interface EdgeDiffReport {
  view: string;
  resolution: number;
  silhouette_iou: number;
  edge_f1_2px: number;
  edge_f1_4px: number;
  chamfer_px: number;
  chamfer_units?: number | null;
  ref_edge_pixels: number;
  cand_edge_pixels: number;
  worst_drift_clusters?: DriftCluster[];
  passed: boolean;
}

export interface EdgeDiffEntry {
  id: string;
  label: string;
  report: EdgeDiffReport | null;
  overlayUrl: string | null;
  referenceUrl: string | null;
}

export interface BlueprintAabb {
  min: [number, number, number];
  max: [number, number, number];
}

export interface BlueprintPart {
  instance_path?: string;
  id: string;
  label: string;
  role: string;
  layer: string;
  shape: string;
  pos: [number, number, number];
  size: [number, number, number];
  rot_deg?: [number, number, number];
  material_class: string;
  color?: string;
  mass_g: number;
  aabb: BlueprintAabb;
  explode_vec?: [number, number, number];
  parent?: string | null;
  depth?: number;
  detail_level?: string;
  sub_blueprint?: string | null;
  child_blueprint?: string | null;
  mesh_patterns?: string[];
  provenance?: string;
}

export interface BlueprintSequenceStep {
  joint: string;
  start_s: number;
  duration_s: number;
  from?: number | null;
  to?: number | null;
  easing?: "smooth" | "linear" | "snap" | "spring" | "pulse";
}

export interface BlueprintSequence {
  id: string;
  label: string;
  description?: string;
  camera?: CameraPreset | null;
  duration_s: number;
  loop?: boolean;
  steps: BlueprintSequenceStep[];
}

export interface BlueprintConstraint {
  index: number;
  kind: string;
  summary: string;
  passed: boolean;
  margin: number;
  detail: string;
  suggestion: string | null;
}

export interface MassBalance {
  total_mass_g: number;
  com_closed: [number, number, number];
  support_xz_bounds: [number, number, number, number];
  closed_margin: number;
  worst_joint_state?: string;
  worst_open_com?: [number, number, number];
  worst_open_margin?: number;
  stable: boolean;
}

export interface SolvedBlueprint {
  mates?: MateRecord[];
  spec_hash?: string;
  name: string;
  category: string;
  units: string;
  description?: string;
  vars?: Record<string, number>;
  var_provenance?: Record<string, string>;
  envelope?: {
    shape: string;
    width: number;
    height: number;
    depth: number;
    corner_radius?: number;
    wall_thickness?: number;
    parting_y?: number;
    aabb?: BlueprintAabb;
  };
  parts: BlueprintPart[];
  joints: BlueprintJoint[];
  sequences?: BlueprintSequence[];
  sim?: SimSpec | null;
  lighting?: LightingSpec | null;
  constraints: BlueprintConstraint[];
  mass_balance?: MassBalance;
  passed: boolean;
  fail_count: number;
}

export interface VerifyDefect {
  severity: string;
  category?: string;
  part?: string;
  message: string;
  location?: [number, number, number] | null;
  suggestion?: string | null;
}

export interface GeoVerifyReport {
  spec_hash?: string;
  glb_sha256?: string;
  mate_checks?: MateRecord[];
  blueprint_name: string;
  units: string;
  mesh_count: number;
  total_tris: number;
  watertight_meshes: number;
  non_watertight_meshes: string[];
  layer_connectivity: Array<{
    layer: string;
    mesh_count: number;
    components: number;
    passed: boolean;
    detached_groups: string[][];
  }>;
  zfight_total_area: number;
  sweep_checks: Array<{
    joint_id: string;
    steps: number;
    moving_meshes: number;
    obstacle_meshes: number;
    passed: boolean;
    first_collision_state: number | null;
    first_collision_pair: [string, string] | null;
    first_collision_point: [number, number, number] | null;
  }>;
  parting_gap_measured?: number | null;
  exterior_sharp_edge_ratio?: number | null;
  blueprint_drift_max?: number | null;
  p0_count: number;
  p1_count: number;
  passed: boolean;
  defects: VerifyDefect[];
}

export interface MeshTexMetric {
  mesh_name: string;
  material_name: string;
  blueprint_part?: string | null;
  material_class?: string | null;
  tris: number;
  has_uvs: boolean;
  texel_density_px_per_unit: number;
  uv_stretch_p95: number;
  oob_uv_ratio: number;
  mean_albedo_luma: number;
  mean_roughness: number;
  mean_metallic: number;
  peak_emissive: number;
}

export interface TexVerifyReport {
  blueprint_name: string;
  units: string;
  total_tris: number;
  draw_calls: number;
  material_count: number;
  texture_count: number;
  estimated_vram_mb: number;
  texel_density_min: number;
  texel_density_max: number;
  texel_density_ratio: number;
  normal_map_checks_passed: boolean;
  mesh_metrics: MeshTexMetric[];
  p0_count: number;
  p1_count: number;
  passed: boolean;
  defects: VerifyDefect[];
}

export interface ReviewPin {
  id: string;
  createdAt: string;
  part: string;
  point: [number, number, number];
  normal: [number, number, number];
  units: string;
  note: string;
  severity: "P0" | "P1";
  resolved: boolean;
}

export interface EcadBomItem {
  designator: string;
  comment: string;
  value: string;
  footprint: string;
  jlcpcb_part: string;
  x_mm: number | null;
  y_mm: number | null;
  layer: string;
  rotation_deg: number;
}

export interface EcadViolation {
  source: string;
  severity: "error" | "warning" | string;
  type: string;
  message: string;
}

export interface EcadBoardArtifacts {
  schematic_svg?: string | null;
  pcb_top_svg?: string | null;
  pcb_bottom_svg?: string | null;
  preview_3d_png?: string | null;
  gerbers_zip?: string | null;
  kicad_zip?: string | null;
  bom_csv?: string | null;
  pnp_csv?: string | null;
  routed_board_glb?: string | null;
  board_preview_glb?: string | null;
  circuit_json?: string | null;
}

export interface EcadBoardReport {
  board_id: string;
  label: string;
  source: string;
  oracle: string;
  kicad_version?: string | null;
  passed: boolean;
  dims_mm: { width: number; height: number; thickness: number };
  layers: number;
  component_count: number;
  net_count: number;
  track_count: number;
  via_count: number;
  hole_count: number;
  copper_pour_count: number;
  shorts_count: number;
  erc_errors: number;
  erc_warnings: number;
  drc_errors: number;
  drc_warnings: number;
  kicad_lib_warnings?: number;
  unconnected_items: number;
  nets: string[];
  bom: EcadBomItem[];
  erc_violations: EcadViolation[];
  drc_violations: EcadViolation[];
  artifacts: EcadBoardArtifacts;
  artifactUrls?: Record<string, string | null>;
  duration_ms: number;
  updated_at?: string;
}

export interface EcadReport {
  schema_version: string;
  blueprint_name: string;
  oracle: string;
  passed: boolean;
  boards: EcadBoardReport[];
  updated_at?: string;
}

export interface ProjectEcadInfo {
  constraintsUrl?: string | null;
  constraints?: {
    schema_version?: string;
    boards?: Array<{
      board_id: string;
      label?: string;
      outline?: { width_mm?: number; height_mm?: number; thickness_mm?: number };
      mounting_holes?: Array<Record<string, unknown>>;
      ports?: Array<Record<string, unknown>>;
      actuator_pads?: Array<Record<string, unknown>>;
      actuators?: Array<Record<string, unknown>>;
      keepouts?: Array<Record<string, unknown>>;
    }>;
  } | null;
  report?: EcadReport | null;
}

export interface MechPartMass {
  part_id: string;
  mesh_name: string;
  material_class: string;
  density_g_cm3: number;
  fill_factor: number;
  volume_cm3: number;
  mass_g: number;
  mass_pct: number;
  com_m: [number, number, number];
  articulated: boolean;
}

export interface MechPoseCheck {
  pose_id: string;
  joint_states: Record<string, number>;
  com_m: [number, number, number];
  tip_margin_mm: number;
  stable: boolean;
}

export interface MechVerifyReport {
  glb_path: string;
  blueprint_name: string;
  units: string;
  mesh_count: number;
  total_volume_cm3: number;
  total_mass_g: number;
  rest_com_m: [number, number, number];
  ground_y_m: number;
  support_polygon_xz_m: [number, number][];
  support_area_cm2: number;
  poses: MechPoseCheck[];
  worst_pose: string;
  min_tip_margin_mm: number;
  min_required_margin_mm: number;
  bom: MechPartMass[];
  passed: boolean;
}

export interface ProjectManifest {
  studioCover?:{url:string;sha:string;model:string};
  managed?: boolean;
  hasReferenceBrief?: boolean;
  look?: import("@bluedraft/brain/shaders.mjs").ProjectLook;
  lookRevision?: string;
  surfaceHints?: Record<string,string>;
  lookError?: string;
  spatial?: { available: boolean; sources: string[] };
  viewedCheckpoint?: CreationCheckpoint;
  presentation?: {
    cameraDirection?: [number, number, number];
    openingShot?: { eye: [number,number,number]; target: [number,number,number]; fov: number };
    lighting?: "soft";
    referenceSubjects?: Record<string, string>;
  };
  projectId?: string;
  brainPageId?: string;
  iteration?: ProjectIteration | false;
  id: string;
  dir: string;
  name: string;
  displayName?: string | null;
  pinned?: boolean;
  archived?: boolean;
  notes?: string;
  canDelete?: boolean;
  updatedAtMs?: number;
  createdAtMs?: number;
  category: string;
  units: string;
  description: string;
  workspace: string;
  taxonomy: string[];
  order: number;
  tags: string[];
  thumbnailUrl?: string | null;
  heroCardUrl?: string | null;
  hasSim?: boolean;
  displayCount?: number;
  published?: boolean;
  tomlFile: string | null;
  scultaFile: string | null;
  svgUrl: string | null;
  blueprint: SolvedBlueprint | null;
  glbs: GlbEntry[];
  creationIntake?: import("./utils/creationTrack").Opening;
  refs: RefImageEntry[];
  sheetManifest?: SheetManifest | null;
  decisionGates?: Record<string, DecisionGateReceipt> | null;
  traces?: RefImageEntry[];
  traceData?: TraceRegistration[];
  decals?: RefImageEntry[];
  renders?: RefImageEntry[];
  planReport?: Record<string, unknown> | null;
  recursiveReport?: Record<string, unknown> | null;
  subParts?: SubPartStatus[];
  diffs: EdgeDiffEntry[];
  geoReport: GeoVerifyReport | null;
  characterReport?: Record<string, any> | null;
  dfmReport?: DfmReport | null;
  mechReport?: MechVerifyReport | null;
  texReport: TexVerifyReport | null;
  produceVerdicts?: ProduceVerdicts | null;
  checks?: ScopedCheckItem[];
  checkScopes?: CheckScopeMap;
  ecad?: ProjectEcadInfo | null;
  reviews: ReviewPin[];
  reviewCamera?: { az: number; el: number; fov: number; reference?: string | null } | null;
  productionPoses?: Array<{
    name: string;
    clip?: string | null;
    time?: number | null;
    joints?: Record<string, number> | null;
  }>;
  children: ChildBlueprintRef[];
  pipeline?: PipelineStatus;
  summary: ProjectSummaryInfo;
}

export interface SheetSubElement {
  index: number;
  rel_bbox: [number, number, number, number];
  px_bbox: [number, number, number, number];
  area_share: number;
  rel_to_primary_w?: number;
  rel_to_primary_h?: number;
  est_width?: number | null;
  est_height?: number | null;
  mirror_of?: number | null;
  mirror_axis?: string | null;
  mirror_iou?: number | null;
  extractedUrl?: string | null;
}

export interface SheetPanelEntry {
  name: string;
  file: string;
  url?: string | null;
  row: number;
  col: number;
  cell_norm?: [number, number, number, number];
  fg_bbox: [number, number, number, number];
  out_size: [number, number];
  fg_ratio: number;
  symmetry_x?: number;
  axis_edge_ratio?: number;
  element_count: number;
  elements?: SheetSubElement[];
}

export interface SheetMirrorPair {
  panel: string;
  elem_a: number;
  elem_b: number;
  mirror_axis: string;
  mirror_iou: number;
  est_width?: number | null;
  est_height?: number | null;
}

export interface SheetManifest {
  schema: string;
  sheetFile?: string | null;
  sheetUrl?: string | null;
  sourceSize?: [number, number] | null;
  grid: [number, number];
  splitMode: string;
  autoReordered?: boolean;
  views: SheetPanelEntry[];
  orthoMetrics?: {
    front_w_over_h?: number | null;
    side_d_over_h?: number | null;
    inferred_d_over_w?: number | null;
    front_back_height_drift_pct?: number | null;
    front_side_height_drift_pct?: number | null;
    estimated_dims?: { width: number; height: number; depth: number; units_per_px: number } | null;
  };
  mirrorPairs?: SheetMirrorPair[];
  warnings?: string[];
}

export interface DecisionGateReceipt {
  schema?: string;
  gate?: string;
  model?: string;
  status: "passed" | "failed" | "escalate" | "skipped" | "error";
  passed?: boolean;
  elapsedMs?: number;
  blockers?: string[];
  uncertain?: string[];
  reason?: string;
  answers?: Record<string, unknown>;
}

export interface DoctorTool {
  id: string;
  name: string;
  tier: "core" | "recommended" | "optional";
  role: string;
  installed: boolean;
  compatible?: boolean;
  path: string | null;
  version: string | null;
  installHint: string;
}

export interface DoctorReport {
  timestamp: string;
  repoRoot: string;
  platform: string;
  nodeVersion: string;
  ready: boolean;
  installedCount: number;
  totalCount: number;
  coreMissing: string[];
  recommendedMissing: string[];
  tools: DoctorTool[];
}

export type UpdateComponentStatus =
  | "up-to-date"
  | "update-available"
  | "rebuild-needed"
  | "not-installed"
  | "offline";

export interface UpdateComponentInfo {
  id: string;
  name: string;
  role: string;
  repoUrl: string;
  installed: boolean;
  compatible: boolean;
  compatMessage: string | null;
  installedVersion: string | null;
  installedSha: string | null;
  installedShortSha: string | null;
  branch: string | null;
  dirty?: boolean;
  repoDir: string | null;
  binaryPath: string | null;
  latestVersion: string | null;
  latestSha: string | null;
  latestShortSha: string | null;
  latestCommitTitle: string | null;
  latestCommitDate: string | null;
  compareUrl: string | null;
  localAhead: boolean;
  rebuildNeeded: boolean;
  canAutoUpdate?: boolean;
  status: UpdateComponentStatus;
  reason: string | null;
  error: string | null;
}

export interface UpdateApplyStep {
  id: string;
  name: string;
  action: "update" | "rebuild";
  status: "pending" | "running" | "done" | "skipped" | "error";
  phase: string;
  message: string;
  output?: string;
}

export interface UpdateApplyJob {
  id: string;
  state: "running" | "done" | "error";
  startedAt: string;
  finishedAt: string | null;
  needsRestart: boolean;
  restarting: boolean;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  steps: UpdateApplyStep[];
}

export interface UpdateCheckReport {
  checkedAt: string;
  cached: boolean;
  offline: boolean;
  hasUpdate: boolean;
  updateCount: number;
  canAutoUpdateCount?: number;
  autoUpdate?: boolean;
  applyJob?: UpdateApplyJob | null;
  components: UpdateComponentInfo[];
  aiPrompt: string;
  shellCommands: string;
}

export interface BrainEdge {
  rel: string;
  target: string;
}

export interface BrainPage {
  id: string;
  scope: string;
  type: "preference" | "pattern" | "lesson" | "project" | "question" | "workspace" | string;
  title: string;
  taxonomy: string[];
  tags: string[];
  confidence: string;
  compiledTruth: string;
  timeline: string;
  filePath?: string;
  updatedAt: string;
  revision?: number | string;
  edges: BrainEdge[];
  backlinks?: Array<{ src: string; rel: string }>;
  score?: number;
  matchReasons?: string[];
}

export interface BrainGraph {
  nodes: Array<{
    id: string;
    title: string;
    type: string;
    scope: string;
    confidence: string;
    tags: string[];
    exists: boolean;
  }>;
  edges: Array<{ src: string; rel: string; dst: string }>;
}

export interface BrainBrief {
  objective?: "original_design" | "family_relative" | "exact_replica";
  references?: Array<{file:string; subject:string; view:string}>;
  evidenceError?: string;
  evidence?: {
    passed: boolean;
    counts: {certified: number; inferred: number; rejected: number};
    blocking: Array<{code:string; target:string; property:string; message:string}>;
    reopened_targets: string[];
    comparisons?: Array<{target:string; property:string; value:string; sources:string[]}>;
  } | null;
  scope: string;
  queryTerms: string;
  assumedDefaults: Array<{ id: string; title: string; scope: string; summary: string; confidence: string }>;
  riskAlerts: Array<{ id: string; title: string; scope: string; summary: string }>;
  reusablePatterns: Array<{ id: string; title: string; summary: string }>;
  relatedProjects: Array<{ id: string; title: string; taxonomy: string[]; summary: string }>;
  questionHistory: Array<{ id: string; title: string; summary: string }>;
}

export interface SetupWorkspaceResponse {
  workspace: WorkspaceEntry;
  workspacePage: BrainPage;
  agentPrompt: string;
  catalog: CatalogResponse;
}

export type SectionAxis = "off" | "z" | "x" | "y";
export type SectionScope = "shells" | "all";
export type CameraPreset = "hero" | "front" | "left" | "side" | "back" | "top" | "bottom";
export type InspectorTab = "blueprint" | "ecad" | "diffs" | "verify" | "reviews" | "brain" | "doctor";
