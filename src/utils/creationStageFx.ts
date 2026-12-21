import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { color, float, texture, uv } from "three/tsl";
import type { BlueprintPart, SolvedBlueprint, TraceRegistration } from "../types";

/**
 * Build calibrated 3D orthographic trace contour lines & parting-seam anchors
 * ONLY from registered `trace_*.json` data (never fabricating unregistered overlays).
 * Also renders a crisp cyan 3D crosshair at `focusedPart.pos` during Part-First Reverse Lineage.
 */
export function buildTraceRigGroup(
  traceData: TraceRegistration[],
  modelBox: THREE.Box3,
  bpToWorld: number,
  focusedPart: BlueprintPart | null = null,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "bd_creation_trace_rig";
  const boxCenter = modelBox.isEmpty() ? new THREE.Vector3(0, 0.04, 0) : modelBox.getCenter(new THREE.Vector3());
  const boxSize = modelBox.isEmpty() ? new THREE.Vector3(0.08, 0.08, 0.08) : modelBox.getSize(new THREE.Vector3());
  const minY = modelBox.isEmpty() ? 0 : modelBox.min.y;
  const pad = Math.max(boxSize.length() * 0.06, 0.004);

  const contourMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.88,
    depthTest: true,
  });
  const seamMat = new THREE.LineDashedMaterial({
    color: 0xfbbf24,
    dashSize: Math.max(boxSize.length() * 0.02, 0.002),
    gapSize: Math.max(boxSize.length() * 0.012, 0.0012),
    transparent: true,
    opacity: 0.82,
  });

  for (const tr of traceData) {
    if (!tr.registered || !Array.isArray(tr.contourPts) || tr.contourPts.length < 3) continue;
    const view = tr.view.toLowerCase();
    const pts3: THREE.Vector3[] = [];
    for (const pt of tr.contourPts) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const u = Number(pt[0]) * bpToWorld;
      const v = minY + Number(pt[1]) * bpToWorld;
      if (view === "back") {
        pts3.push(new THREE.Vector3(boxCenter.x + u, v, (modelBox.isEmpty() ? -0.04 : modelBox.min.z) - pad));
      } else if (view === "front") {
        pts3.push(new THREE.Vector3(boxCenter.x + u, v, (modelBox.isEmpty() ? 0.04 : modelBox.max.z) + pad));
      } else if (view === "left") {
        pts3.push(new THREE.Vector3((modelBox.isEmpty() ? -0.04 : modelBox.min.x) - pad, v, boxCenter.z + u));
      } else {
        // side / right
        pts3.push(new THREE.Vector3((modelBox.isEmpty() ? 0.04 : modelBox.max.x) + pad, v, boxCenter.z + u));
      }
    }
    if (pts3.length >= 3) {
      const closed = [...pts3, pts3[0].clone()];
      const geo = new THREE.BufferGeometry().setFromPoints(closed);
      const loop = new THREE.Line(geo, contourMat);
      loop.raycast = () => {};
      group.add(loop);
    }

    if (tr.partingSeamY != null && Number.isFinite(tr.partingSeamY)) {
      const sy = minY + tr.partingSeamY * bpToWorld;
      const halfW = tr.width * 0.52 * bpToWorld;
      let a: THREE.Vector3;
      let b: THREE.Vector3;
      if (view === "back" || view === "front") {
        const z = view === "back" ? (modelBox.isEmpty() ? -0.04 : modelBox.min.z) - pad : (modelBox.isEmpty() ? 0.04 : modelBox.max.z) + pad;
        a = new THREE.Vector3(boxCenter.x - halfW, sy, z);
        b = new THREE.Vector3(boxCenter.x + halfW, sy, z);
      } else {
        const x = view === "left" ? (modelBox.isEmpty() ? -0.04 : modelBox.min.x) - pad : (modelBox.isEmpty() ? 0.04 : modelBox.max.x) + pad;
        a = new THREE.Vector3(x, sy, boxCenter.z - halfW);
        b = new THREE.Vector3(x, sy, boxCenter.z + halfW);
      }
      const sg = new THREE.BufferGeometry().setFromPoints([a, b]);
      const line = new THREE.Line(sg, seamMat);
      line.computeLineDistances();
      line.raycast = () => {};
      group.add(line);
    }
  }

  // Highlight exact measured blueprint coordinate & bounding cage of the focused part!
  if (focusedPart) {
    const p = focusedPart.pos;
    const s = focusedPart.size;
    const cx = p[0] * bpToWorld;
    const cy = p[1] * bpToWorld;
    const cz = p[2] * bpToWorld;
    const arm = Math.max(Math.max(s[0], s[1], s[2]) * bpToWorld * 1.15, boxSize.length() * 0.08, 0.005);
    const crossMat = new THREE.LineBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    const crossPts = [
      new THREE.Vector3(cx - arm, cy, cz),
      new THREE.Vector3(cx + arm, cy, cz),
      new THREE.Vector3(cx, cy - arm, cz),
      new THREE.Vector3(cx, cy + arm, cz),
      new THREE.Vector3(cx, cy, cz - arm),
      new THREE.Vector3(cx, cy, cz + arm),
    ];
    const crossGeo = new THREE.BufferGeometry().setFromPoints(crossPts);
    const cross = new THREE.LineSegments(crossGeo, crossMat);
    cross.renderOrder = 10;
    cross.raycast = () => {};
    group.add(cross);

    const boxGeo = new THREE.BoxGeometry(
      Math.max(s[0] * bpToWorld, 0.001),
      Math.max(s[1] * bpToWorld, 0.001),
      Math.max(s[2] * bpToWorld, 0.001),
    );
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const cage = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9, depthTest: false }),
    );
    cage.position.set(cx, cy, cz);
    cage.renderOrder = 10;
    cage.raycast = () => {};
    group.add(cage);
  }

  return group;
}

export function disposeThreeGroup(group: THREE.Group | null) {
  if (!group) return;
  group.traverse((obj) => {
    const m = obj as THREE.Mesh | THREE.Line;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else if (mat) mat.dispose();
  });
  group.clear();
}

/**
 * Assign deterministic structural build-up ranks (0..1) across any domain:
 * - Mechanical/electronics: frame/PCB/core internals (0.0–0.45) -> shells (0.45–0.78) -> buttons/trim/decals (0.78–1.0)
 * - Botanical: pot/soil (0.0–0.25) -> trunk/stems/branches (0.25–0.65) -> canopy/leaves (0.65–1.0)
 * - Architecture/rooms: floor/walls/structure (0.0–0.45) -> furniture/fixtures (0.45–0.8) -> props/plants (0.8–1.0)
 */
export function computeTopologicalBuildRanks(
  items: Array<{ partId: string; role: string; meshName: string }>,
  blueprint: SolvedBlueprint | null,
): number[] {
  const partMap = new Map((blueprint?.parts || []).map((p) => [p.id.toLowerCase(), p]));
  const rawScores = items.map((it, idx) => {
    const bp = partMap.get(it.partId.toLowerCase());
    const text = `${it.partId} ${it.role} ${bp?.layer || ""} ${it.meshName}`.toLowerCase();
    let tier = 0.55;
    if (/(floor|wall|slab|base|frame|chassis|pcb|board|battery|core|motor|pot|planter|soil|trunk|stem)/.test(text)) {
      tier = 0.15;
    } else if (/(internal|module|bracket|hinge|rib|branch|bough|structural|cabinet|counter|island)/.test(text)) {
      tier = 0.35;
    } else if (/(shell|enclosure|housing|body|lid|cover|door|canopy|crown|window|curtain)/.test(text)) {
      tier = 0.62;
    } else if (/(btn|button|key|dial|knob|screw|fastener|label|sticker|decal|leaf|foliage|led|port|trim|cap|screen|glass)/.test(text)) {
      tier = 0.85;
    }
    const depthBias = bp?.depth ? Math.min(0.12, bp.depth * 0.04) : 0;
    return tier + depthBias + (idx / Math.max(items.length, 1)) * 0.12;
  });

  const order = rawScores
    .map((score, i) => ({ score, i }))
    .sort((a, b) => a.score - b.score);
  const ranks = new Array<number>(items.length).fill(1);
  const denom = Math.max(order.length - 1, 1);
  for (let k = 0; k < order.length; k++) {
    ranks[order[k].i] = k / denom;
  }
  return ranks;
}

export function createClayOverrideMaterial(theme: "dark" | "light"): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: theme === "dark" ? 0xcfd7e4 : 0xdce2eb,
    roughness: 0.78,
    metalness: 0.04,
    side: THREE.FrontSide,
  });
}

/**
 * Create a clay override material that preserves alpha-cutout silhouettes (e.g. botanical leaf cards)
 * by sampling `orig.map` / `orig.alphaMap` solely for opacity/alphaTest while forcing matte clay albedo
 * using TSL `MeshStandardNodeMaterial` (native WebGPU).
 */
export function createAlphaCutoutClayMaterial(
  orig: THREE.MeshStandardMaterial,
  theme: "dark" | "light",
): THREE.MeshStandardMaterial {
  const mat = new MeshStandardNodeMaterial({
    color: 0xffffff,
    alphaTest: orig.alphaTest > 0 ? orig.alphaTest : 0.35,
    transparent: Boolean(orig.transparent && !orig.alphaTest),
    opacity: orig.opacity ?? 1,
    roughness: 0.82,
    metalness: 0.02,
    side: orig.side,
  });
  mat.colorNode = color(theme === "dark" ? 0xc2ccd9 : 0xd6dee8);
  let opNode: any = float(orig.opacity ?? 1);
  if (orig.map) {
    opNode = opNode.mul(texture(orig.map, uv()).a);
  }
  if (orig.alphaMap) {
    opNode = opNode.mul(texture(orig.alphaMap, uv()).g);
  }
  mat.opacityNode = opNode;
  return mat as unknown as THREE.MeshStandardMaterial;
}

export function createNormalOverrideMaterial(): THREE.MeshNormalMaterial {
  return new THREE.MeshNormalMaterial({
    flatShading: false,
  });
}
