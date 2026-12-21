// One binding and pose evaluator shared by inspection, storyboard playback
// and frame-accurate movie export. No Vue, renderer or animation clock here.
import * as THREE from "three";
import type { BlueprintJoint } from "../simulation/types.ts";
import { defaultJointRestValue } from "./stageJoints.ts";
export interface Bindable {
  mesh: THREE.Mesh;
  partId: string;
  baseLocalPos: THREE.Vector3;
}
type Part = {
  id: string;
  role?: string;
  instance_path?: string;
  mesh_patterns?: string[];
  detail_level?: string;
  explode_vec?: number[];
};
export interface ManagedJoint {
  def: BlueprintJoint;
  pivotGroup: THREE.Object3D;
  basePos: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  axis: THREE.Vector3;
  // A reversible HandsOn constraint. Keep the authored pivot hierarchy for
  // restoration, but never stack a recorded/demo slide over planar placement.
  heldValue?: number;
}

function globMatches(pattern: string, text: string): boolean {
  const escaped = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(text.toLowerCase());
}

export function matchMesh(
  parts: readonly Part[],
  meshName: string,
  obj?: THREE.Object3D,
): { partId: string; role: string; explodeVec: THREE.Vector3 } {
  const lower = meshName.toLowerCase();
  const hasPrefix = lower.includes("__");
  const prefix = hasPrefix ? lower.split("__")[0] : "";
  const leafName = hasPrefix ? lower.split("__").pop() || lower : lower;

  const exactInstance = parts.find((p) => p.instance_path?.split("/").join("__").toLowerCase() === lower);
  const matchesPart = (p: (typeof parts)[number]) =>
    p.id.toLowerCase() === lower ||
    p.id.toLowerCase() === leafName ||
    (p.mesh_patterns || []).some((pat) => globMatches(pat, lower) || globMatches(pat, leafName));

  // 1. Prefer concrete leaf parts over expanded Russian-Doll container proxies
  let matched = exactInstance || parts.find((p) => p.detail_level !== "expanded" && matchesPart(p));

  // 2. Fallback: match Russian-Doll sub-assembly prefix (`mainboard_pcb__U1`, `cartridge_module__...`)
  //    or ancestor node names (`sub_mainboard_pcb`, `mainboard_pcb__ecad_root`) for ECAD / multi-mesh sub-assemblies!
  if (!matched) {
    const ancestorTokens: string[] = [];
    if (prefix) ancestorTokens.push(prefix);
    let cur = obj?.parent || null;
    while (cur) {
      const n = (cur.name || "").toLowerCase();
      if (n) {
        ancestorTokens.push(n);
        if (n.includes("__")) ancestorTokens.push(n.split("__")[0]);
        if (n.startsWith("sub_")) ancestorTokens.push(n.slice(4));
      }
      cur = cur.parent;
    }
    for (const tok of ancestorTokens) {
      matched = parts.find((p) => p.id.toLowerCase() === tok);
      if (matched) break;
    }
  }

  // 3. Last fallback: pattern match including expanded container parts
  if (!matched) {
    matched = parts.find((p) => matchesPart(p));
  }

  if (matched) {
    const ev = matched.explode_vec || [0, 0, 0];
    return {
      partId: matched.id,
      role: matched.role || "interior_component",
      explodeVec: new THREE.Vector3(ev[0], ev[1], ev[2]),
    };
  }
  return { partId: leafName, role: "interior_component", explodeVec: new THREE.Vector3(0, 0, 0) };
}

export function bindJoints(
  root: THREE.Object3D,
  joints: readonly BlueprintJoint[],
  managedMeshes: readonly Bindable[],
  bpToWorld: number,
  jointValues: Record<string, number>,
  parts: readonly { id: string; parent?: string | null }[] = [],
) {
  const parents = new Map(parts.map(p => [p.id, p.parent]));
  const managedJoints: ManagedJoint[] = [];
  const byId = new Map<string, ManagedJoint>();

  // Topological sort so parent_joint pivots exist before child joints attach (multi-DOF support!)
  const ordered: BlueprintJoint[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (j: BlueprintJoint) => {
    if (visited.has(j.id) || visiting.has(j.id)) return;
    visiting.add(j.id);
    if (j.parent_joint) {
      const parentDef = joints.find((x) => x.id === j.parent_joint);
      if (parentDef) visit(parentDef);
    }
    visiting.delete(j.id);
    visited.add(j.id);
    ordered.push(j);
  };
  for (const j of joints) visit(j);

  const isAncestorJoint = (candidateAncestor: string, childId: string): boolean => {
    let cur = joints.find((x) => x.id === childId)?.parent_joint;
    const seen = new Set<string>([childId]);
    while (cur) {
      if (cur === candidateAncestor) return true;
      if (seen.has(cur)) return false;
      seen.add(cur);
      cur = joints.find((x) => x.id === cur)?.parent_joint;
    }
    return false;
  };
  const meshOwnerJoint = new Map<THREE.Object3D, string>();

  for (const j of ordered) {
    if (jointValues[j.id] === undefined) {
      jointValues[j.id] = defaultJointRestValue(j);
    }

    let pivotObj = root.getObjectByName("pivot_" + j.id);

    if (!pivotObj) {
      const grp = new THREE.Group();
      grp.name = `pivot_${j.id}`;
      grp.position.set(j.pivot[0] * bpToWorld, j.pivot[1] * bpToWorld, j.pivot[2] * bpToWorld);
      const parentMj = j.parent_joint ? byId.get(j.parent_joint) : null;
      if (parentMj) {
        // Blueprint pivots are absolute in asset space at rest. Attach via
        // world matrices so a grandchild also subtracts the ancestor offset.
        root.add(grp);
        parentMj.pivotGroup.attach(grp);
      } else {
        root.add(grp);
      }
      root.updateMatrixWorld(true);

      const partIdSet = new Set(j.part_ids.map((s) => s.toLowerCase()));
      // A slide on a top-level subassembly owns its nested leaf meshes too.
      for (const part of parts) {
        let id = part.parent;
        const seen = new Set<string>();
        while (id && !seen.has(id)) {
          if (partIdSet.has(id.toLowerCase())) {
            partIdSet.add(part.id.toLowerCase());
            break;
          }
          seen.add(id);
          id = parents.get(id);
        }
      }
      for (const mm of managedMeshes) {
        const mLower = mm.mesh.name.toLowerCase();
        const mLeaf = mLower.includes("__") ? mLower.split("__").pop() || mLower : mLower;
        if (partIdSet.has(mm.partId.toLowerCase()) || partIdSet.has(mLower) || partIdSet.has(mLeaf)) {
          const prevOwner = meshOwnerJoint.get(mm.mesh);
          // Match BlueDraft core animate.rs ownership: only an ancestor joint may hand off a mesh to its descendant.
          if (prevOwner && !isAncestorJoint(prevOwner, j.id)) continue;
          grp.attach(mm.mesh);
          mm.baseLocalPos.copy(mm.mesh.position);
          meshOwnerJoint.set(mm.mesh, j.id);
        }
      }
      pivotObj = grp;
    } else if (j.parent_joint) {
      const parentMj = byId.get(j.parent_joint);
      if (parentMj && pivotObj.parent !== parentMj.pivotGroup) {
        parentMj.pivotGroup.attach(pivotObj);
      }
    }

    const axisVec = new THREE.Vector3(j.axis[0], j.axis[1], j.axis[2]);
    if (axisVec.lengthSq() < 1e-6) axisVec.set(1, 0, 0);
    axisVec.normalize();

    const mj: ManagedJoint = {
      def: j,
      pivotGroup: pivotObj,
      basePos: pivotObj.position.clone(),
      baseQuat: pivotObj.quaternion.clone(),
      axis: axisVec,
    };
    managedJoints.push(mj);
    byId.set(j.id, mj);
  }
  return managedJoints;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function applyJoints(
  managedJoints: readonly ManagedJoint[],
  jointValues: Record<string, number>,
  bpToWorld: number,
) {
  for (const mj of managedJoints) {
    const d = mj.def;
    const lo = d.range[0] ?? 0;
    const hi = d.range[1] ?? 0;
    const val = mj.heldValue ?? jointValues[d.id] ?? lo;
    if (mj.heldValue !== undefined) jointValues[d.id] = val;
    const span = hi - lo || 1;
    const u = Math.max(0, Math.min(1, (val - lo) / span));
    const kind = (d.kind || "hinge").toLowerCase();

    if (kind === "hinge" || kind === "spin" || kind === "oscillate") {
      const q = new THREE.Quaternion().setFromAxisAngle(mj.axis, THREE.MathUtils.degToRad(val));
      mj.pivotGroup.quaternion.copy(mj.baseQuat).multiply(q);
      mj.pivotGroup.position.copy(mj.basePos);
    } else if (kind === "pop_pivot") {
      const liftAmt = (d.lift ?? 0) * smoothstep(0, 0.25, u) * bpToWorld;
      const rotU = d.lift ? smoothstep(0.2, 1.0, u) : u;
      const deg = lo + (hi - lo) * rotU;
      const q = new THREE.Quaternion().setFromAxisAngle(mj.axis, THREE.MathUtils.degToRad(deg));
      mj.pivotGroup.quaternion.copy(mj.baseQuat).multiply(q);
      mj.pivotGroup.position.copy(mj.basePos);
      mj.pivotGroup.position.y += liftAmt;
    } else if (kind === "screw") {
      // Coupled helical rotation + axial pitch translation
      const q = new THREE.Quaternion().setFromAxisAngle(mj.axis, THREE.MathUtils.degToRad(val));
      const travelBp = d.pitch_per_rev != null ? ((val - lo) / 360) * d.pitch_per_rev : d.lift ? u * d.lift : 0;
      const delta = mj.axis.clone().multiplyScalar(travelBp * bpToWorld);
      mj.pivotGroup.quaternion.copy(mj.baseQuat).multiply(q);
      mj.pivotGroup.position.copy(mj.basePos).add(delta);
    } else if (kind === "bayonet") {
      // Axial insert first (0..30%), then twist-lock (30%..100%)
      const insertAmt = (d.lift ?? 0) * smoothstep(0, 0.3, u) * bpToWorld;
      const twistDeg = lo + (hi - lo) * smoothstep(0.3, 1.0, u);
      const q = new THREE.Quaternion().setFromAxisAngle(mj.axis, THREE.MathUtils.degToRad(twistDeg));
      const delta = mj.axis.clone().multiplyScalar(insertAmt);
      mj.pivotGroup.quaternion.copy(mj.baseQuat).multiply(q);
      mj.pivotGroup.position.copy(mj.basePos).add(delta);
    } else {
      // Pure linear slide
      const delta = mj.axis.clone().multiplyScalar(val * bpToWorld);
      mj.pivotGroup.position.copy(mj.basePos).add(delta);
      mj.pivotGroup.quaternion.copy(mj.baseQuat);
    }
  }
}
type Step = {
  joint: string;
  start_s: number;
  duration_s: number;
  from?: number | null;
  to?: number | null;
  easing?: string;
};
export function applySequence(
  activeSeq: { steps: readonly Step[] },
  t: number,
  joints: readonly BlueprintJoint[],
  jointValues: Record<string, number>,
  propagateDrivenJoints: (id: string) => void = () => {},
) {
  // Match BlueDraft core animate.rs evaluate_sequence_samples():
  // reset each sequenced joint to canonical rest, process steps in chronological
  // start_s order carrying `cur` forward when `from` is omitted, and match exact easings.
  const byJoint = new Map<string, Step[]>();
  for (const st of activeSeq.steps) {
    let list = byJoint.get(st.joint);
    if (!list) {
      list = [];
      byJoint.set(st.joint, list);
    }
    list.push(st);
  }
  for (const [jid, steps] of byJoint) {
    const j = joints.find((x) => x.id === jid);
    if (!j) continue;
    const ordered = [...steps].sort((a, b) => a.start_s - b.start_s);
    const rest = defaultJointRestValue(j);
    let cur = rest;
    for (const st of ordered) {
      if (t < st.start_s) continue;
      const dur = Math.max(0.01, st.duration_s);
      const localU = Math.max(0, Math.min(1, (t - st.start_s) / dur));
      const fromVal = st.from ?? cur;
      const toVal = st.to ?? j.range[1] ?? 0;
      if ((j.kind || "").toLowerCase() === "oscillate") {
        if (t <= st.start_s + dur) {
          const mid = 0.5 * ((j.range[0] ?? 0) + (j.range[1] ?? 0));
          const amp = 0.5 * ((j.range[1] ?? 0) - (j.range[0] ?? 0));
          const freq = j.freq_hz ?? 4.0;
          cur = mid + amp * Math.sin(2 * Math.PI * freq * (t - st.start_s));
        } else {
          cur = rest;
        }
      } else if (st.easing === "pulse") {
        if (t <= st.start_s + dur) {
          const s = localU < 0.5 ? localU * 2 : (localU - 0.5) * 2;
          const eased = s * s * (3 - 2 * s);
          cur = fromVal + (toVal - fromVal) * (localU < 0.5 ? eased : 1 - eased);
        } else {
          cur = fromVal;
        }
      } else if (st.easing === "linear") {
        cur = fromVal + (toVal - fromVal) * localU;
      } else if (st.easing === "snap") {
        const inv = 1 - localU;
        cur = fromVal + (toVal - fromVal) * (1 - inv * inv * inv);
      } else if (st.easing === "spring") {
        const springU = localU >= 1 ? 1 : 1 - Math.exp(-6 * localU) * Math.cos(14 * localU);
        cur = fromVal + (toVal - fromVal) * springU;
      } else {
        const eased = localU * localU * (3 - 2 * localU);
        cur = fromVal + (toVal - fromVal) * eased;
      }
    }
    jointValues[j.id] = cur;
    propagateDrivenJoints(j.id);
  }
}
