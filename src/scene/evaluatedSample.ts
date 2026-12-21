/**
 * Shared versioned evaluated scene contract (`bluedraft.scene_sample.v1`).
 *
 * Canonical TypeScript counterpart of `bluedraft-engine/src/scene_sample.rs`:
 * compiles Companion `Reel` timelines, Three.js WebGPU/WebGL scene graphs
 * (rigid, skinned, and morphed via `Mesh.getVertexPosition` / `SkinnedMesh.getVertexPosition`),
 * and `environment-timeline.mjs` shots into one versioned frame-by-frame contract
 * shared across WebGPU preview, Jolteon Metal 3, QA, and export.
 */
import * as T from "three";
import { directed } from "./actions.ts";
import {
  FPS,
  type Reel,
  clipTime,
  frameRange,
  lightingAt,
  sample,
  screenRatio,
} from "./timeline.ts";

export const SCENE_SAMPLE_SCHEMA = "bluedraft.scene_sample.v1" as const;

export type UpAxis = "+Y" | "+Z";
export type Units = "m" | "mm";

export interface RationalTime {
  frame: number;
  fps_num: number;
  fps_den: number;
  seconds: number;
  cut_boundary: boolean;
}

export interface TrsPose {
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
}

export interface CameraSample {
  eye: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov_y_deg: number;
  near: number;
  far: number;
  lens_mm?: number;
  f_stop?: number;
  focus_m?: number;
  aspect?: number;
}

export interface LightSample {
  id: string;
  kind: string;
  color: [number, number, number];
  intensity: number;
  pos?: [number, number, number];
  dir?: [number, number, number];
  inner_cone?: number;
  outer_cone?: number;
  radius?: number;
  size?: [number, number];
  weight?: number;
}

export interface EnvironmentSample {
  spec: string;
  rotation_deg: number;
  exposure_ev: number;
  fog_density: number;
  fog_color: [number, number, number];
  fog_aniso: number;
  fog_height: number;
  fog_base: number;
  fog_dist: number;
}

export interface DeformationSample {
  has_skin: boolean;
  has_morphs: boolean;
  morph_weights: number[];
  joint_count: number;
  vertex_remap_id?: string;
}

export interface WorldAabb {
  min: [number, number, number];
  max: [number, number, number];
}

export interface LandmarkPoint {
  id: string;
  pos: [number, number, number];
}

export interface ClipCursor {
  name: string;
  time_s: number;
}

export interface ActorSample {
  id: string;
  stable_node_id: string;
  parent_id?: string;
  world_trs: TrsPose;
  world_matrix: number[];
  joints: Record<string, number>;
  clip?: ClipCursor;
  deformation: DeformationSample;
  materials: Record<string, unknown>;
  sim_vars: Record<string, number>;
  aabb_world?: WorldAabb;
  landmarks_world: LandmarkPoint[];
}

export interface SimEventSample {
  id: string;
  kind: string;
  target: string;
  value: number;
}

export type ParityMode = "geometry" | "film";

export interface ParityTolerances {
  landmark_mm: number;
  silhouette_iou_min: number;
  depth_rel_max: number;
  require_id_match: boolean;
  parity_mode?: ParityMode;
}

export interface EvaluatedFrame {
  time: RationalTime;
  camera?: CameraSample;
  environment: EnvironmentSample;
  lights: LightSample[];
  actors: ActorSample[];
  sim_events: SimEventSample[];
}

export interface SceneSampleContract {
  schema: typeof SCENE_SAMPLE_SCHEMA;
  revision: string;
  source: string;
  units: Units;
  up_axis: UpAxis;
  tolerances: ParityTolerances;
  frames: EvaluatedFrame[];
}

export interface ParityCheckResult {
  passed: boolean;
  frames_checked: number;
  max_landmark_drift_mm: number;
  missing_ids: string[];
  blockers: string[];
}

export const DEFAULT_TOLERANCES: ParityTolerances = {
  landmark_mm: 0.5,
  silhouette_iou_min: 0.96,
  depth_rel_max: 0.02,
  require_id_match: true,
  parity_mode: "geometry",
};

export const DEFAULT_ENVIRONMENT: EnvironmentSample = {
  spec: "studio_soft",
  rotation_deg: 0,
  exposure_ev: 0,
  fog_density: 0,
  fog_color: [0.85, 0.88, 0.92],
  fog_aniso: 0.65,
  fog_height: 0,
  fog_base: 0,
  fog_dist: 0,
};

/** Canonical glTF node ID matching Rust `bluedraft-engine/src/sample.rs`. */
export function stableNodeId(nodeIndex: number, name?: string): string {
  return `node:${nodeIndex}/${name && name.length > 0 ? name : `node_${nodeIndex}`}`;
}

/** Exact match to Rust `yup_point_to_zup` and Jolteon `Mat4::yup_to_zup()`. */
export function yupPointToZup(p: [number, number, number]): [number, number, number] {
  return [p[0], -p[2], p[1]];
}

/** Exact match to Rust `zup_point_to_yup`. */
export function zupPointToYup(p: [number, number, number]): [number, number, number] {
  return [p[0], p[2], -p[1]];
}

/** Premultiply column-major 4x4 matrix by R_x(+90°) (glTF +Y up -> Jolteon +Z up). */
export function yupMatrixToZup(m: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    const b = col * 4;
    out[b] = m[b];
    out[b + 1] = -m[b + 2];
    out[b + 2] = m[b + 1];
    out[b + 3] = m[b + 3];
  }
  return out;
}

/** Premultiply column-major 4x4 matrix by R_x(-90°) (Jolteon +Z up -> glTF +Y up). */
export function zupMatrixToYup(m: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    const b = col * 4;
    out[b] = m[b];
    out[b + 1] = m[b + 2];
    out[b + 2] = -m[b + 1];
    out[b + 3] = m[b + 3];
  }
  return out;
}

/** Premultiply unit quaternion `[x, y, z, w]` by R_x(+90°). */
export function yupQuatToZup(q: [number, number, number, number]): [number, number, number, number] {
  const s = Math.SQRT1_2;
  const [bx, by, bz, bw] = q;
  return [s * bw + s * bx, s * by - s * bz, s * bz + s * by, s * bw - s * bx];
}

/** Premultiply unit quaternion `[x, y, z, w]` by R_x(-90°). */
export function zupQuatToYup(q: [number, number, number, number]): [number, number, number, number] {
  const s = Math.SQRT1_2;
  const [bx, by, bz, bw] = q;
  return [s * bx - s * bw, s * by + s * bz, s * bz - s * by, s * bw + s * bx];
}

function quatAngleDeg(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const norm = (q: [number, number, number, number]): [number, number, number, number] => {
    const l = Math.hypot(q[0], q[1], q[2], q[3]);
    return l > 1e-12 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
  };
  const qa = norm(a);
  const qb = norm(b);
  const dot = Math.min(1, Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]));
  return (2 * Math.acos(dot) * 180) / Math.PI;
}

export function rationalTime(
  frame: number,
  fps_num = FPS,
  fps_den = 1,
  cut_boundary = false,
): RationalTime {
  if (!Number.isFinite(fps_num) || fps_num <= 0 || !Number.isFinite(fps_den) || fps_den <= 0) {
    throw new Error("fps_num and fps_den must be > 0");
  }
  return {
    frame,
    fps_num,
    fps_den,
    seconds: (frame * fps_den) / fps_num,
    cut_boundary,
  };
}

/**
 * Extract canonical `ActorSample` from an already-posed Three.js `Object3D`
 * (rigid, `Mesh` with morph targets, or `SkinnedMesh` with bone skeleton + morphs).
 *
 * Uses `SkinnedMesh.getVertexPosition` / `Mesh.getVertexPosition`, which evaluate
 * glTF 2.0 morph targets FIRST and linear-blend skinning SECOND, matching both
 * `bluedraft-engine/src/sample.rs` and `jolteon-cpu/src/loaders.rs`.
 */
function extractThreeMaterialSummary(mat: unknown): Record<string, unknown> {
  const m = mat as {
    color?: { r: number; g: number; b: number };
    opacity?: number;
    metalness?: number;
    roughness?: number;
    emissive?: { r: number; g: number; b: number };
    emissiveIntensity?: number;
  } | null;
  const r = typeof m?.color?.r === "number" ? m.color.r : 1.0;
  const g = typeof m?.color?.g === "number" ? m.color.g : 1.0;
  const b = typeof m?.color?.b === "number" ? m.color.b : 1.0;
  const a = typeof m?.opacity === "number" ? m.opacity : 1.0;
  const metallic = typeof m?.metalness === "number" ? m.metalness : 1.0;
  const roughness = typeof m?.roughness === "number" ? m.roughness : 1.0;
  const ei = typeof m?.emissiveIntensity === "number" ? m.emissiveIntensity : 1.0;
  const er = (typeof m?.emissive?.r === "number" ? m.emissive.r : 0.0) * ei;
  const eg = (typeof m?.emissive?.g === "number" ? m.emissive.g : 0.0) * ei;
  const eb = (typeof m?.emissive?.b === "number" ? m.emissive.b : 0.0) * ei;
  return {
    base_color: [r, g, b, a],
    metallic,
    roughness,
    emissive: [er, eg, eb],
  };
}

export function evaluateThreeObjectActor(
  obj: T.Object3D,
  options: {
    stableNodeId: string;
    parentId?: string;
    upAxis?: UpAxis;
    clip?: ClipCursor;
    joints?: Record<string, number>;
    simVars?: Record<string, number>;
    materials?: Record<string, unknown>;
    /** Optional primitive meshes belonging to a multi-primitive glTF node group. */
    primitiveMeshes?: T.Mesh[];
  },
): ActorSample {
  const toZup = options.upAxis === "+Z";
  const convert = (p: [number, number, number]): [number, number, number] =>
    toZup ? yupPointToZup(p) : p;

  obj.updateMatrixWorld(true);
  const pos = new T.Vector3();
  const quat = new T.Quaternion();
  const scl = new T.Vector3();
  obj.matrixWorld.decompose(pos, quat, scl);

  const origin = convert([pos.x, pos.y, pos.z]);
  const landmarks: LandmarkPoint[] = [{ id: "origin", pos: origin }];
  let aabb_world: WorldAabb | undefined;

  let isSkinned = false;
  let morphWeights: number[] = [];
  let jointCount = 0;

  const meshes: T.Mesh[] =
    options.primitiveMeshes && options.primitiveMeshes.length > 0
      ? options.primitiveMeshes
      : (obj as T.Mesh).isMesh === true
        ? [obj as T.Mesh]
        : [];

  if (meshes.length > 0) {
    const v = new T.Vector3();
    const mn: [number, number, number] = [Infinity, Infinity, Infinity];
    const mx: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let cx = 0,
      cy = 0,
      cz = 0;
    const allWorldPts: [number, number, number][] = [];

    for (const mesh of meshes) {
      mesh.updateMatrixWorld(true);
      const skinned = (mesh as T.SkinnedMesh).isSkinnedMesh === true;
      if (skinned) {
        isSkinned = true;
        const jc = (mesh as T.SkinnedMesh).skeleton?.bones.length ?? 0;
        if (jc > jointCount) jointCount = jc;
        (mesh as T.SkinnedMesh).skeleton?.update();
      }
      if (
        morphWeights.length === 0 &&
        Array.isArray(mesh.morphTargetInfluences) &&
        mesh.morphTargetInfluences.length > 0
      ) {
        morphWeights = [...mesh.morphTargetInfluences];
      }
      const geom = mesh.geometry;
      const posAttr = geom?.getAttribute("position");
      if (!posAttr || posAttr.count <= 0) continue;
      for (let i = 0; i < posAttr.count; i++) {
        mesh.getVertexPosition(i, v);
        v.applyMatrix4(mesh.matrixWorld);
        const w: [number, number, number] = [v.x, v.y, v.z];
        cx += w[0];
        cy += w[1];
        cz += w[2];
        if (w[0] < mn[0]) mn[0] = w[0];
        if (w[0] > mx[0]) mx[0] = w[0];
        if (w[1] < mn[1]) mn[1] = w[1];
        if (w[1] > mx[1]) mx[1] = w[1];
        if (w[2] < mn[2]) mn[2] = w[2];
        if (w[2] > mx[2]) mx[2] = w[2];
        allWorldPts.push(w);
      }
    }

    const totalPts = allWorldPts.length;
    if (totalPts > 0) {
      const invN = 1 / totalPts;
      const cYup: [number, number, number] = [cx * invN, cy * invN, cz * invN];
      const pFirst = allWorldPts[0];
      const pMid = allWorldPts[Math.floor(totalPts / 2)];
      const pLast = allWorldPts[totalPts - 1];
      landmarks.push({ id: "centroid", pos: convert(cYup) });
      landmarks.push({ id: "v_first", pos: convert(pFirst) });
      landmarks.push({ id: "v_mid", pos: convert(pMid) });
      landmarks.push({ id: "v_last", pos: convert(pLast) });

      if (toZup) {
        const a = yupPointToZup(mn);
        const b = yupPointToZup(mx);
        aabb_world = {
          min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
          max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
        };
      } else {
        aabb_world = { min: mn, max: mx };
      }
    }
  }

  const extractedMaterials: Record<string, unknown> = {};
  meshes.forEach((mesh, pi) => {
    const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (rawMat) {
      extractedMaterials[`prim:${pi}`] = extractThreeMaterialSummary(rawMat);
    }
  });
  const materials = options.materials ? { ...extractedMaterials, ...options.materials } : extractedMaterials;

  const remapId =
    typeof obj.userData?.bluedraft_vertex_remap_id === "string"
      ? obj.userData.bluedraft_vertex_remap_id
      : undefined;

  const rawQuat: [number, number, number, number] = [quat.x, quat.y, quat.z, quat.w];
  const rawMat = Array.from(obj.matrixWorld.elements);
  return {
    id: obj.name || options.stableNodeId,
    stable_node_id: options.stableNodeId,
    ...(options.parentId ? { parent_id: options.parentId } : {}),
    world_trs: {
      translation: origin,
      rotation: toZup ? yupQuatToZup(rawQuat) : rawQuat,
      scale: [scl.x, scl.y, scl.z],
    },
    world_matrix: toZup ? yupMatrixToZup(rawMat) : rawMat,
    joints: options.joints ?? {},
    ...(options.clip ? { clip: options.clip } : {}),
    deformation: {
      has_skin: isSkinned,
      has_morphs: morphWeights.length > 0,
      morph_weights: morphWeights,
      joint_count: jointCount,
      ...(remapId ? { vertex_remap_id: remapId } : {}),
    },
    materials,
    sim_vars: options.simVars ?? {},
    ...(aabb_world ? { aabb_world } : {}),
    landmarks_world: landmarks,
  };
}

/**
 * Select the canonical parity key frames (`start`, `mid`, every `cut - 1` and `cut`, and `end`)
 * for a Companion `Reel`, deduplicated and sorted ascending.
 */
export function parityFramesForReel(reel: Reel): number[] {
  const [start, end] = frameRange(reel);
  const mid = Math.round((start + end) / 2);
  const set = new Set<number>([start, mid, end]);
  for (const s of reel.shots) {
    if (s.frame > start && s.frame <= end && s.ease === "cut") {
      set.add(Math.max(start, s.frame - 1));
      set.add(s.frame);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Sample an already-mounted Three.js scene graph (including child pivots & posed actors)
 * across rational frames using a caller-supplied pose callback into a `bluedraft.scene_sample.v1` contract.
 */
export function sampleMountedGraphContract(
  root: T.Object3D,
  options: {
    source: string;
    revision: string;
    frames: number[];
    cutFrames?: number[];
    fpsNum?: number;
    fpsDen?: number;
    upAxis?: UpAxis;
    /** Optional Three.js GLTFLoader `parser.associations` map for exact glTF node-index & multi-primitive binding. */
    gltfAssociations?: Map<T.Object3D, { nodes?: number; meshes?: number; primitives?: number }>;
    /** Optional raw glTF JSON (`gltf.parser.json`) so IDs use exact raw node names & extras before Three.js sanitization. */
    gltfJson?: {
      nodes?: Array<{ name?: string; extras?: Record<string, unknown> }>;
      scene?: number;
      scenes?: Array<{ nodes?: number[] }>;
    };
    /** Optional shorthand passing Three.js `gltf.parser` directly (provides both `associations` and `json`). */
    gltfParser?: {
      associations?: Map<T.Object3D, { nodes?: number; meshes?: number; primitives?: number }>;
      json?: {
        nodes?: Array<{ name?: string; extras?: Record<string, unknown> }>;
        scene?: number;
        scenes?: Array<{ nodes?: number[] }>;
      };
    };
    poseFrame: (frame: number, seconds: number) => {
      camera?: CameraSample;
      lights?: LightSample[];
      environment?: EnvironmentSample;
      simEvents?: SimEventSample[];
      clipById?: Record<string, ClipCursor>;
      jointsById?: Record<string, Record<string, number>>;
      simVarsById?: Record<string, Record<string, number>>;
      materialsById?: Record<string, Record<string, unknown>>;
    } | void;
    nodeIdOf?: (obj: T.Object3D, index: number) => string;
    tolerances?: Partial<ParityTolerances>;
  },
): SceneSampleContract {
  const upAxis: UpAxis = options.upAxis ?? "+Y";
  const fpsNum = options.fpsNum ?? FPS;
  const fpsDen = options.fpsDen ?? 1;
  const cuts = new Set(options.cutFrames ?? []);
  const assoc = options.gltfAssociations ?? options.gltfParser?.associations;
  const gltfJson = options.gltfJson ?? options.gltfParser?.json;

  const nodes: T.Object3D[] = [];
  const primMeshesByNode = new Map<T.Object3D, Array<{ mesh: T.Mesh; primIdx: number }>>();
  const idMap = new Map<T.Object3D, string>();
  const seenIds = new Set<string>();

  if (assoc && assoc.size > 0) {
    // Bind strictly by glTF node index + raw glTF JSON metadata so repeated names (`Lamp`/`Lamp_1`),
    // unnamed meshes, and punctuated names (`Left Leg.01`) match Rust `sample.rs` 1:1.
    const nodeEntries: Array<{ obj: T.Object3D; gltfNodeIdx: number }> = [];
    root.traverse((obj) => {
      if (obj === root) return;
      const a = assoc.get(obj);
      if (a && typeof a.nodes === "number") {
        nodeEntries.push({ obj, gltfNodeIdx: a.nodes });
      } else if (a && typeof a.primitives === "number" && (obj as T.Mesh).isMesh && obj.parent) {
        const list = primMeshesByNode.get(obj.parent) ?? [];
        list.push({ mesh: obj as T.Mesh, primIdx: a.primitives });
        primMeshesByNode.set(obj.parent, list);
      }
    });
    for (const list of primMeshesByNode.values()) {
      list.sort((a, b) => a.primIdx - b.primIdx);
    }
    nodeEntries.sort((a, b) => a.gltfNodeIdx - b.gltfNodeIdx);
    for (const entry of nodeEntries) {
      nodes.push(entry.obj);
      const rawNode = gltfJson?.nodes?.[entry.gltfNodeIdx];
      const rawExtras = rawNode?.extras;
      const explicit =
        (typeof rawExtras?.blueDraftPlacementId === "string" && rawExtras.blueDraftPlacementId) ||
        (typeof rawExtras?.bluedraft_node_id === "string" && rawExtras.bluedraft_node_id) ||
        (typeof entry.obj.userData?.blueDraftPlacementId === "string" && entry.obj.userData.blueDraftPlacementId) ||
        (typeof entry.obj.userData?.bluedraft_node_id === "string" && entry.obj.userData.bluedraft_node_id) ||
        null;
      const rawName =
        rawNode !== undefined
          ? (typeof rawNode.name === "string" && rawNode.name.length > 0 ? rawNode.name : `node_${entry.gltfNodeIdx}`)
          : (entry.obj.name || `node_${entry.gltfNodeIdx}`);
      const id = options.nodeIdOf
        ? options.nodeIdOf(entry.obj, entry.gltfNodeIdx)
        : explicit || `node:${entry.gltfNodeIdx}/${rawName}`;
      idMap.set(entry.obj, id);
    }
  } else {
    root.traverse((obj) => {
      if (obj !== root) nodes.push(obj);
    });
    nodes.forEach((obj, idx) => {
      const explicit =
        (typeof obj.userData?.blueDraftPlacementId === "string" && obj.userData.blueDraftPlacementId) ||
        (typeof obj.userData?.bluedraft_node_id === "string" && obj.userData.bluedraft_node_id) ||
        null;
      let id = options.nodeIdOf
        ? options.nodeIdOf(obj, idx)
        : explicit || stableNodeId(idx, obj.name);
      if (seenIds.has(id)) {
        id = `${id}#${idx}`;
      }
      seenIds.add(id);
      idMap.set(obj, id);
    });
  }

  const evaluatedFrames: EvaluatedFrame[] = options.frames.map((f) => {
    const rt = rationalTime(f, fpsNum, fpsDen, cuts.has(f));
    const frameCtx = options.poseFrame(f, rt.seconds) || {};
    root.updateMatrixWorld(true);
    const actors: ActorSample[] = nodes.map((obj) => {
      const sid = idMap.get(obj)!;
      const parentId = obj.parent && idMap.has(obj.parent) ? idMap.get(obj.parent) : undefined;
      return evaluateThreeObjectActor(obj, {
        stableNodeId: sid,
        parentId,
        upAxis,
        primitiveMeshes: primMeshesByNode.get(obj)?.map((e) => e.mesh),
        clip: frameCtx.clipById?.[sid] ?? frameCtx.clipById?.[obj.name],
        joints: frameCtx.jointsById?.[sid] ?? frameCtx.jointsById?.[obj.name],
        simVars: frameCtx.simVarsById?.[sid] ?? frameCtx.simVarsById?.[obj.name],
        materials: frameCtx.materialsById?.[sid] ?? frameCtx.materialsById?.[obj.name],
      });
    });
    return {
      time: rt,
      ...(frameCtx.camera ? { camera: frameCtx.camera } : {}),
      environment: frameCtx.environment ?? DEFAULT_ENVIRONMENT,
      lights: frameCtx.lights ?? [],
      actors,
      sim_events: frameCtx.simEvents ?? [],
    };
  });

  return {
    schema: SCENE_SAMPLE_SCHEMA,
    revision: options.revision,
    source: options.source,
    units: "m",
    up_axis: upAxis,
    tolerances: { ...DEFAULT_TOLERANCES, ...options.tolerances },
    frames: evaluatedFrames,
  };
}

/**
 * Compile a Companion `Reel` into a `bluedraft.scene_sample.v1` contract across
 * specified rational frames (defaulting to `parityFramesForReel(reel)`).
 */
export function compileReelSampleContract(
  reel: Reel,
  options: {
    revision?: string;
    frames?: number[];
    upAxis?: UpAxis;
    clipDurations?: Record<string, number>;
    tolerances?: Partial<ParityTolerances>;
  } = {},
): SceneSampleContract {
  const upAxis: UpAxis = options.upAxis ?? "+Y";
  const toZup = upAxis === "+Z";
  const convert = (p: [number, number, number]): [number, number, number] =>
    toZup ? yupPointToZup(p) : p;
  const frameList = options.frames ?? parityFramesForReel(reel);
  const cuts = new Set(reel.shots.filter((s) => s.frame > 0 && s.ease === "cut").map((s) => s.frame));
  const aspect = screenRatio(reel.aspect);

  const evaluatedFrames: EvaluatedFrame[] = frameList.map((f) => {
    const pose = sample(reel, f);
    const objects = directed(reel, f, pose.objects);
    const light = lightingAt(reel, f);
    const azRad = ((light.angle ?? 35) * Math.PI) / 180;
    const elRad = ((light.elevation ?? 42) * Math.PI) / 180;
    const dirYup: [number, number, number] = [
      -Math.sin(azRad) * Math.cos(elRad),
      -Math.sin(elRad),
      -Math.cos(azRad) * Math.cos(elRad),
    ];

    const actors: ActorSample[] = Object.entries(objects)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, o]) => {
        // Match `src/scene/actors.ts:228`: Reel `ObjectPose.rotation` is stored in DEGREES (YXZ).
        const degToRad = Math.PI / 180;
        const euler = new T.Euler(
          o.rotation[0] * degToRad,
          o.rotation[1] * degToRad,
          o.rotation[2] * degToRad,
          "YXZ",
        );
        const q = new T.Quaternion().setFromEuler(euler);
        const m = new T.Matrix4().compose(
          new T.Vector3(o.at[0], o.at[1], o.at[2]),
          q,
          new T.Vector3(o.size, o.size, o.size),
        );
        const posOut = convert([o.at[0], o.at[1], o.at[2]]);
        const rawQuat: [number, number, number, number] = [q.x, q.y, q.z, q.w];
        const rawMat = Array.from(m.elements);
        const clipCfg = reel.clips?.[id];
        let clip: ClipCursor | undefined;
        if (clipCfg) {
          const knownDur = options.clipDurations?.[id];
          const time_s =
            typeof knownDur === "number" && knownDur > 0
              ? clipTime(clipCfg, knownDur, f)
              : (Math.max(0, f - clipCfg.start) / FPS) * clipCfg.speed;
          clip = { name: clipCfg.name, time_s };
        }
        const sim_vars: Record<string, number> = o.spread ? { spread: o.spread } : {};
        return {
          id,
          stable_node_id: `actor:${id}`,
          world_trs: {
            translation: posOut,
            rotation: toZup ? yupQuatToZup(rawQuat) : rawQuat,
            scale: [o.size, o.size, o.size],
          },
          world_matrix: toZup ? yupMatrixToZup(rawMat) : rawMat,
          joints: { ...o.joints },
          ...(clip ? { clip } : {}),
          deformation: {
            has_skin: false,
            has_morphs: false,
            morph_weights: [],
            joint_count: Object.keys(o.joints).length,
          },
          materials: {},
          sim_vars,
          landmarks_world: [{ id: "origin", pos: posOut }],
        };
      });

    return {
      time: rationalTime(f, FPS, 1, cuts.has(f)),
      camera: {
        eye: convert([...pose.camera.eye]),
        target: convert([...pose.camera.target]),
        up: convert([0, 1, 0]),
        fov_y_deg: pose.camera.fov,
        near: 0.01,
        far: 1000,
        aspect,
      },
      environment: {
        ...DEFAULT_ENVIRONMENT,
        spec: light.look ?? "day",
        rotation_deg: light.angle ?? 0,
      },
      lights: [
        {
          id: "key_lamp",
          kind: "directional",
          color: [1, 1, 1],
          intensity: light.power ?? 1,
          dir: convert(dirYup),
        },
      ],
      actors,
      sim_events: [],
    };
  });

  return {
    schema: SCENE_SAMPLE_SCHEMA,
    revision: options.revision ?? `reel:${reel.title || "untitled"}:${frameList.join(",")}`,
    source: reel.title || "companion-reel",
    units: "m",
    up_axis: upAxis,
    tolerances: { ...DEFAULT_TOLERANCES, ...options.tolerances },
    frames: evaluatedFrames,
  };
}

/**
 * Exact TypeScript counterpart of `bluedraft_engine::scene_sample::compare_scene_samples`.
 * Normalizes units (`m` vs `mm`) and up-axis (`+Y` vs `+Z`) before checking landmark drift & IDs.
 */
function jsonValuesApproxEq(a: unknown, b: unknown, eps = 1e-4): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") {
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonValuesApproxEq(a[i], b[i], eps)) return false;
    }
    return true;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ak = Object.keys(a as Record<string, unknown>);
    const bk = Object.keys(b as Record<string, unknown>);
    if (ak.length !== bk.length) return false;
    for (const k of ak) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!jsonValuesApproxEq((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], eps)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function compareSceneSamples(
  reference: SceneSampleContract,
  candidate: SceneSampleContract,
): ParityCheckResult {
  const blockers: string[] = [];
  const missing_ids: string[] = [];
  let max_landmark_drift_mm = 0;

  if (reference.schema !== SCENE_SAMPLE_SCHEMA) {
    blockers.push(`unsupported reference schema '${reference.schema}'`);
  }
  if (candidate.schema !== SCENE_SAMPLE_SCHEMA) {
    blockers.push(`unsupported candidate schema '${candidate.schema}'`);
  }
  for (const [side, u] of [
    ["reference", reference.units],
    ["candidate", candidate.units],
  ] as const) {
    if (u !== "m" && u !== "mm") {
      blockers.push(`invalid ${side} units '${String(u)}' (expected 'm' or 'mm')`);
    }
  }
  for (const [side, up] of [
    ["reference", reference.up_axis],
    ["candidate", candidate.up_axis],
  ] as const) {
    if (up !== "+Y" && up !== "+Z") {
      blockers.push(`invalid ${side} up_axis '${String(up)}' (expected '+Y' or '+Z')`);
    }
  }
  const mode = reference.tolerances.parity_mode ?? "geometry";
  let filmMode = false;
  if (mode === "film") {
    filmMode = true;
  } else if (mode !== "geometry") {
    blockers.push(`invalid parity_mode '${String(mode)}' (expected 'geometry' or 'film')`);
  }
  if (reference.frames.length === 0 || candidate.frames.length === 0) {
    blockers.push(
      `empty timeline: ref=${reference.frames.length} frame(s), cand=${candidate.frames.length} frame(s) (at least 1 required)`,
    );
  }
  if (reference.frames.length !== candidate.frames.length) {
    blockers.push(
      `frame count mismatch: ref=${reference.frames.length} vs cand=${candidate.frames.length}`,
    );
  }
  const scaleRef = reference.units === "mm" ? 1 : 1000;
  const scaleCand = candidate.units === "mm" ? 1 : 1000;
  const tolMm = reference.tolerances.landmark_mm;
  const toYupPt = (p: [number, number, number], up: UpAxis): [number, number, number] =>
    up === "+Z" ? zupPointToYup(p) : p;
  const ptDistMm = (rpRaw: [number, number, number], cpRaw: [number, number, number]): number => {
    const rp = toYupPt(rpRaw, reference.up_axis);
    const cp = toYupPt(cpRaw, candidate.up_axis);
    return Math.hypot(
      rp[0] * scaleRef - cp[0] * scaleCand,
      rp[1] * scaleRef - cp[1] * scaleCand,
      rp[2] * scaleRef - cp[2] * scaleCand,
    );
  };
  const cmpOptNum = (
    ctx: string,
    name: string,
    rv: number | undefined | null,
    cv: number | undefined | null,
    tol: number,
  ) => {
    const rHas = rv != null;
    const cHas = cv != null;
    if (rHas && cHas) {
      if (Math.abs(rv - cv) > tol) {
        blockers.push(`${ctx} ${name} mismatch: ref=${rv} vs cand=${cv}`);
      }
    } else if (rHas && !cHas) {
      blockers.push(`${ctx} candidate missing ${name}`);
    } else if (!rHas && cHas) {
      blockers.push(`${ctx} candidate has unexpected ${name}`);
    }
  };
  const n = Math.min(reference.frames.length, candidate.frames.length);

  for (let fi = 0; fi < n; fi++) {
    const rf = reference.frames[fi];
    const cf = candidate.frames[fi];
    const fctx = `frame ${rf.time.frame}`;
    if (rf.time.frame !== cf.time.frame) {
      blockers.push(`frame index ${fi} number mismatch: ref=${rf.time.frame} vs cand=${cf.time.frame}`);
    }
    if (rf.time.fps_num !== cf.time.fps_num || rf.time.fps_den !== cf.time.fps_den) {
      blockers.push(
        `${fctx} timebase mismatch: ref=${rf.time.fps_num}/${rf.time.fps_den} vs cand=${cf.time.fps_num}/${cf.time.fps_den}`,
      );
    }
    if (Math.abs(rf.time.seconds - cf.time.seconds) > 1e-5) {
      blockers.push(
        `${fctx} time mismatch: ref=${rf.time.seconds.toFixed(6)}s vs cand=${cf.time.seconds.toFixed(6)}s`,
      );
    }
    if (Boolean(rf.time.cut_boundary) !== Boolean(cf.time.cut_boundary)) {
      blockers.push(
        `${fctx} cut_boundary mismatch: ref=${rf.time.cut_boundary} vs cand=${cf.time.cut_boundary}`,
      );
    }

    // Two-way camera parity (pose, optics, clipping planes, aspect)
    if (rf.camera && cf.camera) {
      for (const [lbl, rp, cp] of [
        ["eye", rf.camera.eye, cf.camera.eye],
        ["target", rf.camera.target, cf.camera.target],
      ] as const) {
        const dMm = ptDistMm(rp, cp);
        if (dMm > max_landmark_drift_mm) max_landmark_drift_mm = dMm;
        if (dMm > tolMm) {
          blockers.push(`${fctx} camera.${lbl} drift ${dMm.toFixed(3)} mm > ${tolMm.toFixed(3)} mm`);
        }
      }
      const ru = toYupPt(rf.camera.up, reference.up_axis);
      const cu = toYupPt(cf.camera.up, candidate.up_axis);
      const upDiff = Math.hypot(ru[0] - cu[0], ru[1] - cu[1], ru[2] - cu[2]);
      if (upDiff > 1e-3) {
        blockers.push(`${fctx} camera.up mismatch (${upDiff.toFixed(4)})`);
      }
      if (Math.abs(rf.camera.fov_y_deg - cf.camera.fov_y_deg) > 0.05) {
        blockers.push(
          `${fctx} camera.fov_y_deg mismatch: ref=${rf.camera.fov_y_deg} vs cand=${cf.camera.fov_y_deg}`,
        );
      }
      cmpOptNum(fctx, "camera.aspect", rf.camera.aspect, cf.camera.aspect, 1e-3);
      cmpOptNum(fctx, "camera.lens_mm", rf.camera.lens_mm, cf.camera.lens_mm, 0.05);
      cmpOptNum(fctx, "camera.f_stop", rf.camera.f_stop, cf.camera.f_stop, 0.05);
      cmpOptNum(fctx, "camera.focus_m", rf.camera.focus_m, cf.camera.focus_m, 1e-3);
      const nearRefMm = rf.camera.near * scaleRef;
      const nearCandMm = cf.camera.near * scaleCand;
      if (Math.abs(nearRefMm - nearCandMm) > Math.max(0.01 * Math.abs(nearRefMm), 0.5)) {
        blockers.push(`${fctx} camera.near mismatch: ref=${nearRefMm.toFixed(3)}mm vs cand=${nearCandMm.toFixed(3)}mm`);
      }
      const farRefMm = rf.camera.far * scaleRef;
      const farCandMm = cf.camera.far * scaleCand;
      if (Math.abs(farRefMm - farCandMm) > Math.max(0.01 * Math.abs(farRefMm), 1.0)) {
        blockers.push(`${fctx} camera.far mismatch: ref=${farRefMm.toFixed(3)}mm vs cand=${farCandMm.toFixed(3)}mm`);
      }
    } else if (rf.camera && !cf.camera) {
      blockers.push(`${fctx} candidate missing camera`);
    } else if (!rf.camera && cf.camera) {
      blockers.push(`${fctx} candidate has unexpected camera`);
    } else if (filmMode) {
      blockers.push(`${fctx} missing required camera in film parity mode`);
    }

    // Environment parity
    const re = rf.environment;
    const ce = cf.environment;
    if (re && ce) {
      if (re.spec !== ce.spec) {
        blockers.push(`${fctx} environment.spec mismatch: ref='${re.spec}' vs cand='${ce.spec}'`);
      }
      if (Math.abs(re.rotation_deg - ce.rotation_deg) > 0.1) {
        blockers.push(`${fctx} environment.rotation_deg mismatch: ref=${re.rotation_deg} vs cand=${ce.rotation_deg}`);
      }
      if (Math.abs(re.exposure_ev - ce.exposure_ev) > 0.02) {
        blockers.push(`${fctx} environment.exposure_ev mismatch: ref=${re.exposure_ev} vs cand=${ce.exposure_ev}`);
      }
      if (
        Math.abs(re.fog_density - ce.fog_density) > 1e-4 ||
        Math.abs(re.fog_aniso - ce.fog_aniso) > 1e-3 ||
        Math.abs(re.fog_height - ce.fog_height) > 1e-4 ||
        Math.abs(re.fog_base - ce.fog_base) > 1e-3 ||
        Math.abs(re.fog_dist - ce.fog_dist) > 1e-2 ||
        [0, 1, 2].some((k) => Math.abs((re.fog_color?.[k] ?? 0) - (ce.fog_color?.[k] ?? 0)) > 1e-2)
      ) {
        blockers.push(`${fctx} environment fog parameters mismatch`);
      }
    } else if (Boolean(re) !== Boolean(ce)) {
      blockers.push(`${fctx} environment presence mismatch`);
    }

    // Two-way lights parity
    const refLights = new Map<string, LightSample>();
    for (const rl of rf.lights ?? []) {
      if (!rl.id) blockers.push(`${fctx} reference light has empty id`);
      else if (refLights.has(rl.id)) blockers.push(`${fctx} duplicate reference light '${rl.id}'`);
      else refLights.set(rl.id, rl);
    }
    const candLights = new Map<string, LightSample>();
    for (const cl of cf.lights ?? []) {
      if (!cl.id) blockers.push(`${fctx} candidate light has empty id`);
      else if (candLights.has(cl.id)) blockers.push(`${fctx} duplicate candidate light '${cl.id}'`);
      else candLights.set(cl.id, cl);
    }
    for (const [lid, rl] of refLights) {
      const cl = candLights.get(lid);
      if (!cl) {
        blockers.push(`${fctx} missing candidate light '${lid}'`);
        continue;
      }
      const lctx = `${fctx} light '${lid}'`;
      if (rl.kind !== cl.kind) blockers.push(`${lctx} kind mismatch: ref='${rl.kind}' vs cand='${cl.kind}'`);
      if ([0, 1, 2].some((k) => Math.abs((rl.color?.[k] ?? 0) - (cl.color?.[k] ?? 0)) > 1e-2)) {
        blockers.push(`${lctx} color mismatch`);
      }
      const intTol = Math.max(Math.abs(rl.intensity) * 0.01, 1e-3);
      if (Math.abs(rl.intensity - cl.intensity) > intTol) {
        blockers.push(`${lctx} intensity mismatch: ref=${rl.intensity} vs cand=${cl.intensity}`);
      }
      if (rl.pos && cl.pos) {
        const dMm = ptDistMm(rl.pos, cl.pos);
        if (dMm > tolMm) blockers.push(`${lctx} pos drift ${dMm.toFixed(3)} mm > ${tolMm.toFixed(3)} mm`);
      } else if (Boolean(rl.pos) !== Boolean(cl.pos)) {
        blockers.push(`${lctx} pos presence mismatch`);
      }
      if (rl.dir && cl.dir) {
        const ru = toYupPt(rl.dir, reference.up_axis);
        const cu = toYupPt(cl.dir, candidate.up_axis);
        const diff = Math.hypot(ru[0] - cu[0], ru[1] - cu[1], ru[2] - cu[2]);
        if (diff > 1e-3) blockers.push(`${lctx} dir mismatch (${diff.toFixed(4)})`);
      } else if (Boolean(rl.dir) !== Boolean(cl.dir)) {
        blockers.push(`${lctx} dir presence mismatch`);
      }
      cmpOptNum(lctx, "inner_cone", rl.inner_cone, cl.inner_cone, 0.1);
      cmpOptNum(lctx, "outer_cone", rl.outer_cone, cl.outer_cone, 0.1);
      cmpOptNum(lctx, "radius", rl.radius, cl.radius, 1e-3);
      cmpOptNum(lctx, "weight", rl.weight, cl.weight, 1e-3);
      if (rl.size && cl.size) {
        if (Math.abs(rl.size[0] - cl.size[0]) > 1e-3 || Math.abs(rl.size[1] - cl.size[1]) > 1e-3) {
          blockers.push(`${lctx} size mismatch`);
        }
      } else if (Boolean(rl.size) !== Boolean(cl.size)) {
        blockers.push(`${lctx} size presence mismatch`);
      }
    }
    for (const lid of candLights.keys()) {
      if (!refLights.has(lid)) blockers.push(`${fctx} unexpected extra candidate light '${lid}'`);
    }

    // Two-way sim_events parity
    const refEvs = rf.sim_events ?? [];
    const candEvs = cf.sim_events ?? [];
    if (refEvs.length !== candEvs.length) {
      blockers.push(`${fctx} sim_events count mismatch: ref=${refEvs.length} vs cand=${candEvs.length}`);
    } else {
      for (let ei = 0; ei < refEvs.length; ei++) {
        const a = refEvs[ei];
        const b = candEvs[ei];
        if (a.id !== b.id || a.kind !== b.kind || a.target !== b.target || Math.abs(a.value - b.value) > 1e-4) {
          blockers.push(`${fctx} sim_event[${ei}] mismatch`);
        }
      }
    }

    if (filmMode && (rf.actors.length === 0 || cf.actors.length === 0)) {
      blockers.push(`${fctx} missing required actors in film parity mode`);
    }

    // Unique non-empty two-way actor IDs
    const refById = new Map<string, ActorSample>();
    for (const ra of rf.actors) {
      if (!ra.stable_node_id) {
        blockers.push(`${fctx} reference actor has empty stable_node_id`);
        continue;
      }
      if (refById.has(ra.stable_node_id)) {
        blockers.push(`${fctx} duplicate reference stable_node_id '${ra.stable_node_id}'`);
      }
      refById.set(ra.stable_node_id, ra);
    }
    const candById = new Map<string, ActorSample>();
    for (const ca of cf.actors) {
      if (!ca.stable_node_id) {
        blockers.push(`${fctx} candidate actor has empty stable_node_id`);
        continue;
      }
      if (candById.has(ca.stable_node_id)) {
        blockers.push(`${fctx} duplicate candidate stable_node_id '${ca.stable_node_id}'`);
      }
      candById.set(ca.stable_node_id, ca);
    }
    if (reference.tolerances.require_id_match) {
      for (const cid of candById.keys()) {
        if (!refById.has(cid)) {
          blockers.push(`${fctx} unexpected extra candidate actor '${cid}'`);
        }
      }
    }

    for (const ra of rf.actors) {
      const ca = candById.get(ra.stable_node_id);
      if (!ca) {
        if (reference.tolerances.require_id_match) {
          missing_ids.push(`f${rf.time.frame}:${ra.stable_node_id}`);
        }
        continue;
      }

      if ((ra.parent_id ?? null) !== (ca.parent_id ?? null)) {
        blockers.push(
          `${fctx} actor '${ra.stable_node_id}' parent_id mismatch: ref=${ra.parent_id ?? "none"} vs cand=${ca.parent_id ?? "none"}`,
        );
      }

      // World TRS & unit-normalized matrix parity
      const trMm = ptDistMm(ra.world_trs.translation, ca.world_trs.translation);
      if (trMm > max_landmark_drift_mm) max_landmark_drift_mm = trMm;
      if (trMm > tolMm) {
        blockers.push(
          `${fctx} actor '${ra.stable_node_id}' translation drift ${trMm.toFixed(3)} mm > ${tolMm.toFixed(3)} mm`,
        );
      }
      const rq =
        reference.up_axis === "+Z" ? zupQuatToYup(ra.world_trs.rotation) : ra.world_trs.rotation;
      const cq =
        candidate.up_axis === "+Z" ? zupQuatToYup(ca.world_trs.rotation) : ca.world_trs.rotation;
      const angDeg = quatAngleDeg(rq, cq);
      if (angDeg > 0.1) {
        blockers.push(
          `${fctx} actor '${ra.stable_node_id}' rotation mismatch ${angDeg.toFixed(3)} deg > 0.100 deg`,
        );
      }
      const maxSDiff = Math.max(
        Math.abs(ra.world_trs.scale[0] - ca.world_trs.scale[0]),
        Math.abs(ra.world_trs.scale[1] - ca.world_trs.scale[1]),
        Math.abs(ra.world_trs.scale[2] - ca.world_trs.scale[2]),
      );
      if (maxSDiff > 1e-3) {
        blockers.push(
          `${fctx} actor '${ra.stable_node_id}' scale mismatch ${maxSDiff.toFixed(4)}`,
        );
      }
      const rm = reference.up_axis === "+Z" ? zupMatrixToYup(ra.world_matrix) : ra.world_matrix;
      const cm = candidate.up_axis === "+Z" ? zupMatrixToYup(ca.world_matrix) : ca.world_matrix;
      let maxLinDiff = 0;
      for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15]) {
        maxLinDiff = Math.max(maxLinDiff, Math.abs((rm[k] ?? 0) - (cm[k] ?? 0)));
      }
      if (maxLinDiff > 2e-3) {
        blockers.push(
          `${fctx} actor '${ra.stable_node_id}' world_matrix linear part mismatch ${maxLinDiff.toFixed(4)}`,
        );
      }
      const mtxTrMm = Math.hypot(
        (rm[12] ?? 0) * scaleRef - (cm[12] ?? 0) * scaleCand,
        (rm[13] ?? 0) * scaleRef - (cm[13] ?? 0) * scaleCand,
        (rm[14] ?? 0) * scaleRef - (cm[14] ?? 0) * scaleCand,
      );
      if (mtxTrMm > max_landmark_drift_mm) max_landmark_drift_mm = mtxTrMm;
      if (mtxTrMm > tolMm) {
        blockers.push(
          `${fctx} actor '${ra.stable_node_id}' world_matrix translation drift ${mtxTrMm.toFixed(3)} mm > ${tolMm.toFixed(3)} mm`,
        );
      }

      // Two-way joints
      for (const [jk, rv] of Object.entries(ra.joints || {})) {
        const cv = ca.joints?.[jk];
        if (cv === undefined) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' missing joint '${jk}'`);
        } else if (Math.abs(rv - cv) > 1e-4) {
          blockers.push(
            `${fctx} actor '${ra.stable_node_id}' joint '${jk}' mismatch: ref=${rv} vs cand=${cv}`,
          );
        }
      }
      for (const jk of Object.keys(ca.joints || {})) {
        if (!(jk in (ra.joints || {}))) {
          blockers.push(
            `${fctx} actor '${ra.stable_node_id}' unexpected extra joint '${jk}'`,
          );
        }
      }

      // Two-way clip cursor
      if (ra.clip && ca.clip) {
        if (ra.clip.name !== ca.clip.name || Math.abs(ra.clip.time_s - ca.clip.time_s) > 1e-4) {
          blockers.push(
            `${fctx} actor '${ra.stable_node_id}' clip mismatch: ref='${ra.clip.name}'@${ra.clip.time_s}s vs cand='${ca.clip.name}'@${ca.clip.time_s}s`,
          );
        }
      } else if (ra.clip && !ca.clip) {
        blockers.push(`${fctx} actor '${ra.stable_node_id}' candidate missing clip cursor`);
      } else if (!ra.clip && ca.clip) {
        blockers.push(`${fctx} actor '${ra.stable_node_id}' candidate has unexpected clip cursor`);
      }

      // Deformation channels & remap ID
      if (
        ra.deformation.has_skin !== ca.deformation.has_skin ||
        ra.deformation.has_morphs !== ca.deformation.has_morphs ||
        ra.deformation.joint_count !== ca.deformation.joint_count ||
        (ra.deformation.vertex_remap_id ?? null) !== (ca.deformation.vertex_remap_id ?? null)
      ) {
        blockers.push(`${fctx} actor '${ra.stable_node_id}' deformation metadata/remap mismatch`);
      }
      if (ra.deformation.morph_weights.length !== ca.deformation.morph_weights.length) {
        blockers.push(`${fctx} actor '${ra.stable_node_id}' morph_weights length mismatch`);
      } else {
        for (let wi = 0; wi < ra.deformation.morph_weights.length; wi++) {
          if (Math.abs(ra.deformation.morph_weights[wi] - ca.deformation.morph_weights[wi]) > 1e-4) {
            blockers.push(
              `${fctx} actor '${ra.stable_node_id}' morph_weight[${wi}] mismatch`,
            );
          }
        }
      }

      // Two-way actor materials (numeric tol 1e-4, exact keys/strings/arrays)
      const rMats = ra.materials || {};
      const cMats = ca.materials || {};
      for (const [mk, rv] of Object.entries(rMats)) {
        if (!Object.prototype.hasOwnProperty.call(cMats, mk)) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' missing material '${mk}'`);
        } else if (!jsonValuesApproxEq(rv, cMats[mk], 1e-4)) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' material '${mk}' mismatch`);
        }
      }
      for (const mk of Object.keys(cMats)) {
        if (!Object.prototype.hasOwnProperty.call(rMats, mk)) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' unexpected extra material '${mk}'`);
        }
      }

      // Two-way actor sim_vars (numeric tol 1e-4)
      const rSim = ra.sim_vars || {};
      const cSim = ca.sim_vars || {};
      for (const [sk, rv] of Object.entries(rSim)) {
        const cv = cSim[sk];
        if (cv === undefined) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' missing sim_var '${sk}'`);
        } else if (Math.abs(rv - cv) > 1e-4) {
          blockers.push(
            `${fctx} actor '${ra.stable_node_id}' sim_var '${sk}' mismatch: ref=${rv} vs cand=${cv}`,
          );
        }
      }
      for (const sk of Object.keys(cSim)) {
        if (!(sk in rSim)) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' unexpected extra sim_var '${sk}'`);
        }
      }

      // Two-way unique non-empty landmarks
      const clm = new Map<string, [number, number, number]>();
      for (const l of ca.landmarks_world) {
        if (!l.id) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' empty candidate landmark id`);
          continue;
        }
        if (clm.has(l.id)) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' duplicate candidate landmark '${l.id}'`);
        }
        clm.set(l.id, l.pos);
      }
      const rlmIds = new Set<string>();
      for (const rl of ra.landmarks_world) {
        if (!rl.id) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' empty reference landmark id`);
          continue;
        }
        if (rlmIds.has(rl.id)) {
          blockers.push(`${fctx} actor '${ra.stable_node_id}' duplicate reference landmark '${rl.id}'`);
        }
        rlmIds.add(rl.id);
        const cpRaw = clm.get(rl.id);
        if (!cpRaw) {
          if (reference.tolerances.require_id_match) {
            missing_ids.push(`f${rf.time.frame}:${ra.stable_node_id}:${rl.id}`);
          }
          continue;
        }
        const dMm = ptDistMm(rl.pos, cpRaw);
        if (dMm > max_landmark_drift_mm) max_landmark_drift_mm = dMm;
        if (dMm > tolMm) {
          blockers.push(
            `${fctx} actor '${ra.stable_node_id}' landmark '${rl.id}' drift ${dMm.toFixed(3)} mm > ${tolMm.toFixed(3)} mm`,
          );
        }
      }
      if (reference.tolerances.require_id_match) {
        for (const clId of clm.keys()) {
          if (!rlmIds.has(clId)) {
            blockers.push(
              `${fctx} actor '${ra.stable_node_id}' unexpected extra candidate landmark '${clId}'`,
            );
          }
        }
      }

      // Two-way world AABB parity
      if (ra.aabb_world && ca.aabb_world) {
        const normAabb = (ab: WorldAabb, up: UpAxis): [[number, number, number], [number, number, number]] => {
          if (up === "+Z") {
            const a = zupPointToYup(ab.min);
            const b = zupPointToYup(ab.max);
            return [
              [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
              [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
            ];
          }
          return [ab.min, ab.max];
        };
        const [rmin, rmax] = normAabb(ra.aabb_world, reference.up_axis);
        const [cmin, cmax] = normAabb(ca.aabb_world, candidate.up_axis);
        for (const [tag, rp, cp] of [
          ["aabb_min", rmin, cmin],
          ["aabb_max", rmax, cmax],
        ] as const) {
          const dMm = Math.hypot(
            rp[0] * scaleRef - cp[0] * scaleCand,
            rp[1] * scaleRef - cp[1] * scaleCand,
            rp[2] * scaleRef - cp[2] * scaleCand,
          );
          if (dMm > max_landmark_drift_mm) max_landmark_drift_mm = dMm;
          if (dMm > tolMm) {
            blockers.push(
              `${fctx} actor '${ra.stable_node_id}' ${tag} drift ${dMm.toFixed(3)} mm > ${tolMm.toFixed(3)} mm`,
            );
          }
        }
      } else if (ra.aabb_world && !ca.aabb_world) {
        blockers.push(`${fctx} actor '${ra.stable_node_id}' candidate missing aabb_world`);
      } else if (!ra.aabb_world && ca.aabb_world) {
        blockers.push(`${fctx} actor '${ra.stable_node_id}' candidate has unexpected aabb_world`);
      }
    }
  }
  if (missing_ids.length > 0) {
    blockers.push(`${missing_ids.length} missing stable actor/landmark ID(s)`);
  }
  return {
    passed: blockers.length === 0,
    frames_checked: n,
    max_landmark_drift_mm,
    missing_ids,
    blockers,
  };
}
