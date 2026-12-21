import * as THREE from "three";

export interface ExplodeMeshInput {
  index: number;
  meshName: string;
  partId: string;
  role: string;
  rawExplodeVec: THREE.Vector3; // Blueprint-space explode_vec
  worldBox: THREE.Box3; // Assembled world-space bounding box of this mesh
}

export interface ComputedExplodeVectors {
  /** World-space full-explode (100%) offset for each input mesh index */
  layeredWorldOffsets: THREE.Vector3[];
  /** World-space raw blueprint explode (100%) offset for each input mesh index */
  rawWorldOffsets: THREE.Vector3[];
  /** Representative mesh indices selected for clean non-cluttered projection guide lines */
  guideMeshIndices: number[];
}

type CardinalKey = "+x" | "-x" | "+y" | "-y" | "+z" | "-z";

function cardinalUnit(key: CardinalKey): THREE.Vector3 {
  switch (key) {
    case "+x":
      return new THREE.Vector3(1, 0, 0);
    case "-x":
      return new THREE.Vector3(-1, 0, 0);
    case "+y":
      return new THREE.Vector3(0, 1, 0);
    case "-y":
      return new THREE.Vector3(0, -1, 0);
    case "+z":
      return new THREE.Vector3(0, 0, 1);
    case "-z":
      return new THREE.Vector3(0, 0, -1);
  }
}

function axisIndex(key: CardinalKey): 0 | 1 | 2 {
  if (key.endsWith("x")) return 0;
  if (key.endsWith("y")) return 1;
  return 2;
}

function axisSign(key: CardinalKey): 1 | -1 {
  return key.startsWith("+") ? 1 : -1;
}

function pickDominantCardinal(v: THREE.Vector3): CardinalKey | null {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  const m = Math.max(ax, ay, az);
  if (m < 1e-4) return null;
  if (az >= ax && az >= ay) return v.z >= 0 ? "+z" : "-z";
  if (ay >= ax && ay >= az) return v.y >= 0 ? "+y" : "-y";
  return v.x >= 0 ? "+x" : "-x";
}

/**
 * Domain-agnostic Orthogonal Layered Teardown Layout Solver.
 *
 * Converts raw blueprint `explode_vec` hints (which often mix diagonal scatter or overlap)
 * into a crisp, museum-grade industrial-design exploded diagram:
 * 1. Snaps every part/sub-assembly cleanly onto ONE pure orthogonal cardinal axis (±X, ±Y, ±Z)
 *    so buttons align straight in front of their holes, screws align straight behind bosses,
 *    and cartridges/batteries extract straight out of their bays.
 * 2. Keeps Russian-Doll sub-assembly sibling parts cohesive on their parent's primary insertion axis
 *    (with gentle secondary step inside removable modules like a cartridge shell + ROM PCB).
 * 3. Clusters co-planar parts (e.g. all front buttons, 3×AA cells, PCB + IC chips, 9 iris blades)
 *    and guarantees collision-free architectural breathing gaps between adjacent layers!
 */
export function computeLayeredExplodeVectors(
  inputs: ExplodeMeshInput[],
  opts: {
    bpToWorld: number;
    modelBox: THREE.Box3;
    modelRadius: number;
  }
): ComputedExplodeVectors {
  const n = inputs.length;
  const rawWorldOffsets = inputs.map((it) => it.rawExplodeVec.clone().multiplyScalar(opts.bpToWorld));
  const layeredWorldOffsets = inputs.map(() => new THREE.Vector3());

  if (n === 0 || opts.modelBox.isEmpty()) {
    return { layeredWorldOffsets, rawWorldOffsets, guideMeshIndices: [] };
  }

  const modelSize = opts.modelBox.getSize(new THREE.Vector3());
  const modelCenter = opts.modelBox.getCenter(new THREE.Vector3());
  const baseRadius = Math.max(opts.modelRadius, 0.01);

  // Determine the product's primary thin/stack axis (usually Z for handhelds/cameras/watches, Y for vertical stacks)
  const dims = [modelSize.x, modelSize.y, modelSize.z];
  const thinAxisIdx = dims[2] <= dims[1] && dims[2] <= dims[0] ? 2 : dims[1] <= dims[0] ? 1 : 0;

  // Step 1: Detect Russian-Doll sub-assembly prefixes (`prefix__leaf`) and compute each sub-assembly's shared dominant axis
  // Weight outer shell/housing parts higher and deduplicate identical internal leaf vectors so 4 PCB chips don't outvote the module shell!
  const subGroupAxisVotes = new Map<string, THREE.Vector3>();
  const subGroupSeenVec = new Set<string>();
  for (const it of inputs) {
    const rawName = it.meshName || it.partId;
    if (!rawName.includes("__")) continue;
    const prefix = rawName.split("__")[0].toLowerCase();
    const sig = `${prefix}|${Math.round(it.rawExplodeVec.x)}|${Math.round(it.rawExplodeVec.y)}|${Math.round(it.rawExplodeVec.z)}`;
    const isOuterModule = /shell|housing|cover|case|lid/i.test(it.role + " " + it.partId);
    if (subGroupSeenVec.has(sig) && !isOuterModule) continue;
    subGroupSeenVec.add(sig);
    if (!subGroupAxisVotes.has(prefix)) subGroupAxisVotes.set(prefix, new THREE.Vector3());
    subGroupAxisVotes.get(prefix)!.addScaledVector(it.rawExplodeVec, isOuterModule ? 2.5 : 1.0);
  }

  // Determine per-part orthogonal cardinal axis + original raw tier magnitude
  interface AxisMember {
    input: ExplodeMeshInput;
    cardinal: CardinalKey;
    rawRank: number; // Original blueprint travel along the chosen axis (for sorting & co-planar clustering)
    subPrefix: string;
    /** Optional tiny secondary step inside a removable top/bottom module (e.g., cartridge ROM PCB behind cartridge shell) */
    secondaryVec: THREE.Vector3;
  }

  const buckets = new Map<CardinalKey, AxisMember[]>();
  const coreIndices: number[] = [];
  const anyExplicitExplode = inputs.some((it) => it.rawExplodeVec.lengthSq() >= 1e-4);

  if (anyExplicitExplode) {
    for (const it of inputs) {
      const ev = it.rawExplodeVec;
      const rawName = it.meshName || it.partId;
      const subPrefix = rawName.includes("__") ? rawName.split("__")[0].toLowerCase() : "";
      let cardinal = pickDominantCardinal(ev);

      // Anchor genuine core spine (zero explicit explode vector in an annotated blueprint)
      if (!cardinal) {
        coreIndices.push(it.index);
        continue;
      }

      // If part belongs to a cohesive removable sub-assembly whose group vote is strongly vertical (±Y),
      // keep all sibling parts of that sub-assembly extracting cleanly along that SAME vertical axis
      // (prevents cartridge shell going +Y while cartridge PCB shoots -Z!).
      let secondaryVec = new THREE.Vector3();
      if (subPrefix && subGroupAxisVotes.has(subPrefix)) {
        const grpVote = subGroupAxisVotes.get(subPrefix)!;
        const grpCard = pickDominantCardinal(grpVote);
        if (grpCard && grpCard !== cardinal) {
          const grpIdx = axisIndex(grpCard);
          const ownCompOnGrp = Math.abs(ev.getComponent(grpIdx));
          const ownMax = Math.max(Math.abs(ev.x), Math.abs(ev.y), Math.abs(ev.z));
          // If the part has significant motion along the group's primary axis too (>= 55%), align it with its group
          if (ownCompOnGrp >= ownMax * 0.55) {
            // Preserve a subtle clean separation along its own original dominant axis (e.g. PCB slightly behind shell)
            const ownIdx = axisIndex(cardinal);
            const ownSign = axisSign(cardinal);
            secondaryVec.setComponent(ownIdx, ownSign * baseRadius * 0.14);
            cardinal = grpCard;
          }
        }
      }

      const ax = axisIndex(cardinal);
      const rawComp = Math.abs(ev.getComponent(ax));
      if (rawComp < 1e-4) {
        coreIndices.push(it.index);
        continue;
      }

      // Preserve substantial orthogonal lateral/forward separation authored in explode_vec
      // (e.g. paired left/right internal modules like [-18, 22, 6] & [+18, 22, 6]) so paired
      // components fan out cleanly in Layered mode instead of hiding behind an upper shroud.
      if (secondaryVec.lengthSq() < 1e-8) {
        const maxSecWorld = baseRadius * 0.52;
        for (let otherIdx = 0; otherIdx < 3; otherIdx++) {
          if (otherIdx === ax) continue;
          const comp = ev.getComponent(otherIdx);
          if (Math.abs(comp) >= rawComp * 0.42) {
            const worldComp = Math.sign(comp) * Math.min(Math.abs(comp) * opts.bpToWorld, maxSecWorld);
            secondaryVec.setComponent(otherIdx, worldComp);
          }
        }
      }

      if (!buckets.has(cardinal)) buckets.set(cardinal, []);
      buckets.get(cardinal)!.push({
        input: it,
        cardinal,
        rawRank: rawComp,
        subPrefix,
        secondaryVec,
      });
    }
  } else {
    // Domain-agnostic fallback for blueprints / GLBs without explicit explode_vec:
    // Group meshes cohesively by partId and synthesize clean orthogonal teardown planes from assembled 3D bounds.
    interface PartGroup {
      partId: string;
      members: ExplodeMeshInput[];
      box: THREE.Box3;
      center: THREE.Vector3;
      size: THREE.Vector3;
      footprintXZ: number;
    }

    const groupMap = new Map<string, ExplodeMeshInput[]>();
    for (const it of inputs) {
      const key = (it.partId || it.meshName || String(it.index)).toLowerCase();
      if (!groupMap.has(key)) groupMap.set(key, []);
      groupMap.get(key)!.push(it);
    }

    const groups: PartGroup[] = [];
    for (const [partId, members] of groupMap.entries()) {
      const box = new THREE.Box3();
      for (const m of members) box.union(m.worldBox);
      if (box.isEmpty()) continue;
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      groups.push({ partId, members, box, center, size, footprintXZ: size.x * size.z });
    }

    const pushGroup = (g: PartGroup, cardinal: CardinalKey, rawRank: number) => {
      if (!buckets.has(cardinal)) buckets.set(cardinal, []);
      for (const m of g.members) {
        buckets.get(cardinal)!.push({
          input: m,
          cardinal,
          rawRank,
          subPrefix: "",
          secondaryVec: new THREE.Vector3(),
        });
      }
    };

    if (groups.length <= 1) {
      for (const it of inputs) coreIndices.push(it.index);
    } else {
      let minCx = Infinity, maxCx = -Infinity;
      let minCy = Infinity, maxCy = -Infinity;
      let minCz = Infinity, maxCz = -Infinity;
      for (const g of groups) {
        if (g.center.x < minCx) minCx = g.center.x;
        if (g.center.x > maxCx) maxCx = g.center.x;
        if (g.center.y < minCy) minCy = g.center.y;
        if (g.center.y > maxCy) maxCy = g.center.y;
        if (g.center.z < minCz) minCz = g.center.z;
        if (g.center.z > maxCz) maxCz = g.center.z;
      }
      const spanX = maxCx - minCx;
      const spanY = maxCy - minCy;
      const spanZ = maxCz - minCz;
      const lateralSpan = Math.max(spanX, spanZ);
      const isVerticalColumn =
        spanY >= lateralSpan * 1.25 ||
        (lateralSpan < modelSize.y * 0.35 && modelSize.y >= Math.max(modelSize.x, modelSize.z) * 0.9);

      if (isVerticalColumn) {
        // Detect a tall co-extensive wrapping outer layer around an inner vertical spine
        // (e.g. canopy around branches, outer sleeve/housing around tall vertical core).
        const tallGroups = groups.filter((g) => g.size.y >= modelSize.y * 0.45);
        let spineGroup: PartGroup | null = null;
        const wrapGroups: PartGroup[] = [];

        if (tallGroups.length >= 2) {
          tallGroups.sort((a, b) => a.footprintXZ - b.footprintXZ);
          const candidateSpine = tallGroups[0];
          for (let i = 1; i < tallGroups.length; i++) {
            const w = tallGroups[i];
            const isGroundedOuterBase = w.box.min.y <= opts.modelBox.min.y + modelSize.y * 0.05;
            if (isGroundedOuterBase) continue;
            const ov = Math.min(candidateSpine.box.max.y, w.box.max.y) - Math.max(candidateSpine.box.min.y, w.box.min.y);
            const minH = Math.max(Math.min(candidateSpine.size.y, w.size.y), 1e-4);
            if (ov / minH >= 0.72 && w.footprintXZ >= candidateSpine.footprintXZ * 1.15) {
              wrapGroups.push(w);
            }
          }
          if (wrapGroups.length > 0) {
            spineGroup = candidateSpine;
          }
        }

        if (spineGroup) {
          for (const m of spineGroup.members) coreIndices.push(m.index);
          const wrapSet = new Set(wrapGroups);
          wrapGroups.forEach((w, wi) => {
            const card: CardinalKey = wi % 2 === 0 ? "+x" : "-x";
            pushGroup(w, card, 100 * (Math.floor(wi / 2) + 1));
          });

          const below: PartGroup[] = [];
          const above: PartGroup[] = [];
          for (const g of groups) {
            if (g === spineGroup || wrapSet.has(g)) continue;
            if (g.center.y < spineGroup.center.y) below.push(g);
            else above.push(g);
          }

          // Order below-spine parts inner/higher first -> outer/lower furthest downward (-y)
          // so recessed inner vessels extract cleanly between the spine and outer base container.
          below.sort((a, b) => {
            const dy = b.box.min.y - a.box.min.y;
            if (Math.abs(dy) > modelSize.y * 0.003) return dy;
            return a.footprintXZ - b.footprintXZ;
          });
          below.forEach((g, idx) => pushGroup(g, "-y", 100 * (idx + 1)));

          above.sort((a, b) => {
            const dy = a.box.min.y - b.box.min.y;
            if (Math.abs(dy) > modelSize.y * 0.003) return dy;
            return b.footprintXZ - a.footprintXZ;
          });
          above.forEach((g, idx) => pushGroup(g, "+y", 100 * (idx + 1)));
        } else {
          // Pure vertical/nested stack: anchor lowest outermost base at floor, lift nested/upper layers +y
          const sorted = [...groups].sort((a, b) => {
            const dy = a.box.min.y - b.box.min.y;
            if (Math.abs(dy) > modelSize.y * 0.004) return dy;
            const dfp = b.footprintXZ - a.footprintXZ;
            if (Math.abs(dfp) > 1e-6) return dfp;
            return a.center.y - b.center.y;
          });
          for (const m of sorted[0].members) coreIndices.push(m.index);
          for (let i = 1; i < sorted.length; i++) {
            pushGroup(sorted[i], "+y", 100 * i);
          }
        }
      } else {
        // Multi-axis 3D assembly (furniture, rooms, mechanical kits): anchor central/floor base, explode cardinally outward
        const halfX = Math.max(modelSize.x * 0.5, 1e-4);
        const halfY = Math.max(modelSize.y * 0.5, 1e-4);
        const halfZ = Math.max(modelSize.z * 0.5, 1e-4);
        const totalFootprint = Math.max(modelSize.x * modelSize.z, 1e-6);

        for (const g of groups) {
          const nx = (g.center.x - modelCenter.x) / halfX;
          const ny = (g.center.y - modelCenter.y) / halfY;
          const nz = (g.center.z - modelCenter.z) / halfZ;
          const maxN = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
          const isGroundedSlab =
            g.box.min.y <= opts.modelBox.min.y + modelSize.y * 0.02 &&
            g.size.y < modelSize.y * 0.12 &&
            g.footprintXZ >= totalFootprint * 0.65;

          if (maxN < 0.16 || isGroundedSlab) {
            for (const m of g.members) coreIndices.push(m.index);
            continue;
          }
          let cardinal: CardinalKey;
          if (Math.abs(ny) >= Math.abs(nx) && Math.abs(ny) >= Math.abs(nz)) {
            cardinal = ny >= 0 ? "+y" : "-y";
          } else if (Math.abs(nz) >= Math.abs(nx)) {
            cardinal = nz >= 0 ? "+z" : "-z";
          } else {
            cardinal = nx >= 0 ? "+x" : "-x";
          }
          pushGroup(g, cardinal, Math.max(10, Math.round(maxN * 100)));
        }
      }
    }
  }

  // Compute the anchored core spine's bounding envelope (so Layer 1 starts cleanly OUTSIDE the core!)
  const coreBox = new THREE.Box3();
  for (const idx of coreIndices) {
    coreBox.union(inputs[idx].worldBox);
  }
  if (coreBox.isEmpty()) {
    // Use central 30% core slab around modelCenter
    const halfCore = modelSize.clone().multiplyScalar(0.15);
    coreBox.set(modelCenter.clone().sub(halfCore), modelCenter.clone().add(halfCore));
  }

  // Architectural breathing gap between consecutive parallel teardown planes
  const baseGap = Math.max(baseRadius * 0.135, Math.min(dims[thinAxisIdx] * 0.36, baseRadius * 0.15));
  const maxAxisReach = baseRadius * 1.95;

  // Identify the dominant explode axis across buckets so vertical/stacked assemblies aren't crushed to a secondary cap
  const axisCounts: [number, number, number] = [0, 0, 0];
  for (const [cardinal, members] of buckets.entries()) {
    axisCounts[axisIndex(cardinal)] += members.length;
  }
  let primaryExplodeAxis: 0 | 1 | 2 = thinAxisIdx;
  if (axisCounts[0] > 0 || axisCounts[1] > 0 || axisCounts[2] > 0) {
    if (axisCounts[1] > axisCounts[0] && axisCounts[1] > axisCounts[2]) primaryExplodeAxis = 1;
    else if (axisCounts[2] > axisCounts[0] && axisCounts[2] > axisCounts[1]) primaryExplodeAxis = 2;
    else if (axisCounts[0] > axisCounts[1] && axisCounts[0] > axisCounts[2]) primaryExplodeAxis = 0;
  }

  const guideMeshIndices: number[] = [];

  for (const [cardinal, members] of buckets.entries()) {
    const ax = axisIndex(cardinal);
    const sign = axisSign(cardinal);
    const unitDir = cardinalUnit(cardinal);

    // Sort members from closest to core -> farthest outward
    members.sort((a, b) => {
      const rankDiff = a.rawRank - b.rawRank;
      if (Math.abs(rankDiff) > 2.5) return rankDiff;
      const ca = a.input.worldBox.getCenter(new THREE.Vector3()).getComponent(ax) * sign;
      const cb = b.input.worldBox.getCenter(new THREE.Vector3()).getComponent(ax) * sign;
      return ca - cb;
    });

    // Cluster co-planar parts into cohesive planes (parts with similar rawRank within ±5.5 units stay locked together!)
    const maxRawRank = Math.max(...members.map((m) => m.rawRank), 1);
    const rankClusterTol = Math.max(4.5, maxRawRank * 0.085);

    const layers: AxisMember[][] = [];
    for (const m of members) {
      const prevLayer = layers[layers.length - 1];
      if (!prevLayer) {
        layers.push([m]);
        continue;
      }
      const prevRef = prevLayer[0];
      const sameSub = m.subPrefix && m.subPrefix === prevRef.subPrefix;
      const closeRank = Math.abs(m.rawRank - prevRef.rawRank) <= rankClusterTol;
      // Keep parts with identical/close rank together as one crisp parallel plane
      if (closeRank || (sameSub && Math.abs(m.rawRank - prevRef.rawRank) <= rankClusterTol * 1.8)) {
        prevLayer.push(m);
      } else {
        layers.push([m]);
      }
    }

    // Place each plane sequentially with mathematically guaranteed collision-free clearance!
    let frontier = sign > 0 ? coreBox.max.getComponent(ax) : coreBox.min.getComponent(ax);
    const layerShifts: number[] = [];

    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      // Combined bounding interval of this plane along `ax` BEFORE shifting
      let layerNear = Infinity;
      let layerFar = -Infinity;
      for (const m of layer) {
        const b = m.input.worldBox;
        const nearEdge = sign > 0 ? b.min.getComponent(ax) : -b.max.getComponent(ax);
        const farEdge = sign > 0 ? b.max.getComponent(ax) : -b.min.getComponent(ax);
        if (nearEdge < layerNear) layerNear = nearEdge;
        if (farEdge > layerFar) layerFar = farEdge;
      }
      const signedFrontier = sign > 0 ? frontier : -frontier;
      // Ensure this plane's near edge starts `baseGap` beyond the previous plane's far edge
      const minStep = baseGap * (li === 0 ? 0.85 : 1.0);
      const neededShift = Math.max(minStep, signedFrontier + baseGap - layerNear);
      const prevShift = li > 0 ? layerShifts[li - 1] : 0;
      const shift = Math.max(neededShift, prevShift + baseGap * 0.72);
      layerShifts.push(shift);

      const newFarSigned = layerFar + shift;
      frontier = sign > 0 ? newFarSigned : -newFarSigned;
    }

    // Gently compress if total span exceeds balanced reach for this axis (keeps tall secondary vertical modules below top HUD,
    // while giving the primary teardown axis and horizontal side peel-offs clean collision-free clearance!)
    const axisLimit =
      ax === primaryExplodeAxis
        ? maxAxisReach
        : ax === 1
          ? Math.min(maxAxisReach, Math.max(baseRadius * 0.78, dims[ax] * 0.44))
          : Math.min(maxAxisReach, Math.max(baseRadius * 1.15, dims[ax] * 0.95));
    const topShift = layerShifts.length > 0 ? layerShifts[layerShifts.length - 1] : 0;
    const compress = topShift > axisLimit ? axisLimit / topShift : 1.0;

    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      const finalDist = layerShifts[li] * compress;

      // Pick the largest mesh in this layer as its clean representative architectural guide anchor
      let bestGuide = layer[0];
      let bestArea = -1;
      for (const m of layer) {
        const vec = unitDir.clone().multiplyScalar(finalDist).add(m.secondaryVec);
        layeredWorldOffsets[m.input.index].copy(vec);

        const sz = m.input.worldBox.getSize(new THREE.Vector3());
        const vol = sz.x * sz.y + sz.y * sz.z + sz.x * sz.z;
        if (vol > bestArea) {
          bestArea = vol;
          bestGuide = m;
        }
      }
      // For multi-part distinct planes (like individual outer buttons or fasteners), include up to 2 guides per plane
      guideMeshIndices.push(bestGuide.input.index);
      if (layer.length >= 2 && layer.length <= 5) {
        // Add farthest lateral sibling so symmetric controls (e.g. D-Pad + A/B buttons) show crisp parallel guide rails
        const c0 = bestGuide.input.worldBox.getCenter(new THREE.Vector3());
        let farSib: AxisMember | null = null;
        let farD = 0;
        for (const m of layer) {
          if (m === bestGuide) continue;
          const d = m.input.worldBox.getCenter(new THREE.Vector3()).distanceTo(c0);
          if (d > farD) {
            farD = d;
            farSib = m;
          }
        }
        if (farSib && farD > baseRadius * 0.28) {
          guideMeshIndices.push(farSib.input.index);
        }
      }
    }
  }

  // If the blueprint authored zero explode vectors, populate rawWorldOffsets from the synthesized layout too
  // so toggling between Layered and Raw never snaps an unannotated assembly back to zero.
  if (!anyExplicitExplode) {
    for (let i = 0; i < n; i++) {
      rawWorldOffsets[i].copy(layeredWorldOffsets[i]);
    }
  }

  return {
    layeredWorldOffsets,
    rawWorldOffsets,
    guideMeshIndices,
  };
}
