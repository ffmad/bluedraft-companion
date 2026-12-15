import * as THREE from "three";

/**
 * Dispose all geometries & materials inside a gizmo group.
 */
export function clearGizmoGroup(group: THREE.Group) {
  while (group.children.length > 0) {
    const child = group.children[0];
    child.traverse((obj) => {
      const m = obj as THREE.Mesh | THREE.Line;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) mat.dispose();
    });
    group.remove(child);
  }
}

export interface JointGizmoOptions {
  kind: string;
  worldCenter: THREE.Vector3;
  worldPivot: THREE.Vector3;
  worldAxis: THREE.Vector3;
  /** Center of the whole product assembly so the gizmo floats cleanly outside the housing surface */
  modelCenter?: THREE.Vector3;
  /** Approximate half-extents of the joint part in world space for crisp surface clearance */
  partHalfSize?: THREE.Vector3;
  scale: number;
  isDragging: boolean;
  hasStackedSpin?: boolean;
  /** True for push-buttons / spring triggers (renders clean tactile press halo instead of giant slide arrow) */
  isMomentary?: boolean;
  /** True for bipolar rockers (e.g. D-pad / volume rocker) */
  isBipolar?: boolean;
  /** Optional second orthogonal world axis for 2-axis fulcrum controls (e.g. 4-way D-pad / thumbstick) */
  secondaryAxis?: THREE.Vector3;
  /** Signed normalized deflection [-1..1] along primary and secondary fulcrum axes */
  fulcrumState?: [number, number];
  /** Normalized joint travel 0..1 to emphasize available movement direction */
  progress?: number;
}

/**
 * Build a precision industrial-design 3D interaction cue (inspired by Shapr3D / Fusion / VisionOS):
 * - Volumetric anti-aliased TubeGeometry / CylinderGeometry rails (independent of hardware line width)
 * - Slender machined arrow tips + luminous center grab bead (zero bulky low-poly cones!)
 * - Floats cleanly off the product surface along the outward normal (never stabs through solid casings!)
 * - Distinct visual language per interaction:
 *   - Momentary press button: crisp concentric tactile halo + subtle inward press chevron
 *   - Linear slide: sleek twin-rail track with end-stop ticks, center bead, and directional availability dimming
 *   - Hinge / pivot: clean curved TubeGeometry sweep arc + subtle pivot axis pin
 *   - Spin / screw / oscillate: precision circular TubeGeometry dial arc + tangent arrowheads
 */
export function populateJointGizmo(group: THREE.Group, opts: JointGizmoOptions) {
  clearGizmoGroup(group);

  const primaryHex = opts.isDragging ? 0xf59e0b : 0x0ea5e9;
  const accentHex = opts.isDragging ? 0xfef3c7 : 0x7dd3fc;
  const mutedHex = opts.isDragging ? 0xb45309 : 0x0284c7;
  const contrastRimHex = 0x082f49;

  const makeMat = (hex: number, opacity: number, depthTest = true) =>
    new THREE.MeshBasicMaterial({
      color: hex,
      transparent: true,
      opacity,
      depthTest,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

  // Dual-pass subtle rendering: crisp main body + faint see-through ghost if partially behind bevel
  const addStylizedMesh = (
    geo: THREE.BufferGeometry,
    hex: number,
    opacity: number,
    pos?: THREE.Vector3,
    quat?: THREE.Quaternion
  ) => {
    const front = new THREE.Mesh(geo, makeMat(hex, opacity, true));
    if (pos) front.position.copy(pos);
    if (quat) front.quaternion.copy(quat);
    front.renderOrder = 102;
    group.add(front);

    const ghost = new THREE.Mesh(geo.clone(), makeMat(hex, opacity * 0.24, false));
    if (pos) ghost.position.copy(pos);
    if (quat) ghost.quaternion.copy(quat);
    ghost.renderOrder = 100;
    group.add(ghost);
  };

  const axis = opts.worldAxis.clone().normalize();
  if (axis.lengthSq() < 1e-6) axis.set(0, 1, 0);

  // Keep gizmo proportions compact & refined (never oversized relative to the product)
  const s = Math.max(opts.scale, 0.004);
  const tubeR = s * 0.015;
  const tipR = s * 0.042;
  const tipH = s * 0.115;
  const kind = (opts.kind || "hinge").toLowerCase();
  const uProg = opts.progress ?? 0.5;

  // Compute outward normal from assembly center so gizmo floats neatly ABOVE the housing surface
  const outward = new THREE.Vector3(0, 0, 1);
  if (opts.modelCenter) {
    const delta = opts.worldCenter.clone().sub(opts.modelCenter);
    // Project out the component parallel to movement axis for slide/hinge so lift stays perpendicular to travel
    const perp = delta.clone().addScaledVector(axis, -delta.dot(axis));
    if (perp.lengthSq() > 1e-8) {
      outward.copy(perp).normalize();
    } else if (delta.lengthSq() > 1e-8) {
      outward.copy(delta).normalize();
    }
  }

  // Clearance distance beyond the part's surface along outward normal
  let surfaceLift = s * 0.16;
  if (opts.partHalfSize) {
    const projectedHalf =
      Math.abs(outward.x) * opts.partHalfSize.x +
      Math.abs(outward.y) * opts.partHalfSize.y +
      Math.abs(outward.z) * opts.partHalfSize.z;
    surfaceLift = projectedHalf + s * 0.12;
  }
  const floatCenter = opts.worldCenter.clone().addScaledVector(outward, surfaceLift);

  // Orthonormal basis (u, v) perpendicular to axis
  const upRef = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, upRef).normalize();
  const v = new THREE.Vector3().crossVectors(axis, u).normalize();

  const quatFromUp = (dir: THREE.Vector3) =>
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());

  const addSleekTip = (pos: THREE.Vector3, dir: THREE.Vector3, opacity = 0.94, scaleMul = 1.0) => {
    const r = tipR * scaleMul;
    const h = tipH * scaleMul;
    // Slender beveled cone with smooth 24 radial segments
    const tipGeo = new THREE.ConeGeometry(r, h, 24);
    const nDir = dir.clone().normalize();
    // Shift so base sits at pos and tip extends forward cleanly
    const centerPos = pos.clone().addScaledVector(nDir, h * 0.35);
    addStylizedMesh(tipGeo, accentHex, opacity, centerPos, quatFromUp(nDir));

    // Tiny collar ring behind arrow base for machined CAD detail
    const collarGeo = new THREE.TorusGeometry(r * 0.56, tubeR * 0.65, 10, 24);
    const collarQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nDir);
    addStylizedMesh(collarGeo, primaryHex, opacity * 0.85, pos.clone().addScaledVector(nDir, -h * 0.12), collarQ);
  };

  const addTubeSegment = (p0: THREE.Vector3, p1: THREE.Vector3, r = tubeR, hex = primaryHex, opacity = 0.88) => {
    const delta = p1.clone().sub(p0);
    const len = delta.length();
    if (len < 1e-6) return;
    const cylGeo = new THREE.CylinderGeometry(r, r, len, 14, 1);
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    addStylizedMesh(cylGeo, hex, opacity, mid, quatFromUp(delta));
  };

  const addGrabBead = (pos: THREE.Vector3, r = tubeR * 2.15) => {
    const beadGeo = new THREE.SphereGeometry(r, 16, 14);
    addStylizedMesh(beadGeo, accentHex, 0.96, pos);
    const haloGeo = new THREE.TorusGeometry(r * 1.65, tubeR * 0.52, 10, 28);
    const haloQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), outward);
    addStylizedMesh(haloGeo, primaryHex, 0.58, pos, haloQ);
  };

  const addSlideRail = (center: THREE.Vector3, len: number) => {
    const half = len * 0.5;
    const pNeg = center.clone().addScaledVector(axis, -half);
    const pPos = center.clone().addScaledVector(axis, half);

    // Sleek central tubular rail (split cleanly around the grab bead)
    const gap = tubeR * 3.4;
    if (half > gap * 1.4) {
      addTubeSegment(center.clone().addScaledVector(axis, gap), pPos, tubeR, primaryHex, 0.85);
      addTubeSegment(center.clone().addScaledVector(axis, -gap), pNeg, tubeR, primaryHex, 0.85);
    } else {
      addTubeSegment(pNeg, pPos, tubeR, primaryHex, 0.85);
    }

    // Center tactile grab bead + subtle halo ring
    addGrabBead(center);

    // Subtle directional availability emphasis (bright in open direction, softer at limit)
    const posOpacity = uProg >= 0.96 ? 0.36 : 0.95;
    const negOpacity = uProg <= 0.04 ? 0.36 : 0.95;
    addSleekTip(pPos, axis, posOpacity, uProg >= 0.96 ? 0.82 : 1.0);
    addSleekTip(pNeg, axis.clone().negate(), negOpacity, uProg <= 0.04 ? 0.82 : 1.0);
  };

  const addCurvedArc = (
    center: THREE.Vector3,
    rad: number,
    startRad: number,
    endRad: number,
    segs = 36,
    dualHeads = true
  ) => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = startRad + ((endRad - startRad) * i) / segs;
      pts.push(
        center
          .clone()
          .addScaledVector(u, Math.cos(a) * rad)
          .addScaledVector(v, Math.sin(a) * rad)
      );
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeo = new THREE.TubeGeometry(curve, segs, tubeR * 0.95, 12, false);
    addStylizedMesh(tubeGeo, primaryHex, 0.86);

    // Subtle precision degree tick marks at midpoint
    const midPt = pts[Math.floor(pts.length / 2)];
    const midRadial = midPt.clone().sub(center).normalize();
    addTubeSegment(
      midPt.clone().addScaledVector(midRadial, -tubeR * 2.2),
      midPt.clone().addScaledVector(midRadial, tubeR * 2.2),
      tubeR * 0.6,
      mutedHex,
      0.7
    );

    const endTang = u
      .clone()
      .multiplyScalar(-Math.sin(endRad))
      .addScaledVector(v, Math.cos(endRad));
    addSleekTip(pts[pts.length - 1], endTang, uProg >= 0.96 ? 0.4 : 0.94, 0.92);

    if (dualHeads) {
      const startTang = u
        .clone()
        .multiplyScalar(Math.sin(startRad))
        .addScaledVector(v, -Math.cos(startRad));
      addSleekTip(pts[0], startTang, uProg <= 0.04 ? 0.4 : 0.94, 0.92);
    }
  };

  // CASE 1: Momentary push-button (high-contrast tactile ring + subtle dark rim + press chevron)
  if (opts.isMomentary && !opts.isBipolar && kind === "slide") {
    const pressNormal = axis.clone();
    if (opts.modelCenter) {
      const outFromModel = opts.worldCenter.clone().sub(opts.modelCenter);
      if (pressNormal.dot(outFromModel) < 0) pressNormal.negate();
    }
    const btnSurfaceOffset = opts.partHalfSize
      ? Math.abs(pressNormal.x) * opts.partHalfSize.x +
        Math.abs(pressNormal.y) * opts.partHalfSize.y +
        Math.abs(pressNormal.z) * opts.partHalfSize.z +
        s * 0.04
      : s * 0.14;
    const capPos = opts.worldCenter.clone().addScaledVector(pressNormal, btnSurfaceOffset);
    const ringQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), pressNormal);

    // Match the actual button cap radius so the halo frames the button cleanly (even on pure white caps!)
    const perpHalf = opts.partHalfSize
      ? opts.partHalfSize.clone().addScaledVector(pressNormal, -opts.partHalfSize.dot(pressNormal))
      : new THREE.Vector3(s * 0.25, s * 0.25, 0);
    const ringR = Math.max(perpHalf.length() * 0.85, s * 0.30);

    // Dark contrast back-halo so cyan ring pops clearly against white/silver buttons
    const backHalo = new THREE.TorusGeometry(ringR, tubeR * 1.65, 12, 36);
    addStylizedMesh(backHalo, contrastRimHex, 0.52, capPos.clone().addScaledVector(pressNormal, -tubeR * 0.4), ringQ);

    // Crisp luminous cyan/amber main ring
    const outerRing = new THREE.TorusGeometry(ringR, tubeR * 1.05, 12, 36);
    addStylizedMesh(outerRing, primaryHex, 0.96, capPos, ringQ);

    // Sleek inward tap chevron hovering cleanly above the cap center
    const tipPos = capPos.clone().addScaledVector(pressNormal, s * 0.20);
    addTubeSegment(tipPos.clone().addScaledVector(pressNormal, s * 0.14), tipPos, tubeR * 0.95, accentHex, 0.92);
    addSleekTip(tipPos, pressNormal.clone().negate(), 0.96, 0.88);
    group.visible = true;
    return;
  }

  // CASE 1b: 2-Axis Bipolar Fulcrum (4-way D-pad / thumbstick — crisp 4-way cross directional reticle!)
  if (opts.isBipolar && opts.secondaryAxis && kind === "hinge") {
    const axis2 = opts.secondaryAxis.clone().normalize();
    const pressNormal = new THREE.Vector3().crossVectors(axis, axis2);
    if (pressNormal.lengthSq() < 1e-6) pressNormal.set(0, 0, 1);
    else pressNormal.normalize();
    if (opts.modelCenter) {
      const outFromModel = opts.worldCenter.clone().sub(opts.modelCenter);
      if (pressNormal.dot(outFromModel) < 0) pressNormal.negate();
    }
    const inward = pressNormal.clone().negate();
    const dir1 = new THREE.Vector3().crossVectors(inward, axis).normalize();
    const dir2 = new THREE.Vector3().crossVectors(inward, axis2).normalize();

    const surfaceLift4 = opts.partHalfSize
      ? Math.abs(pressNormal.x) * opts.partHalfSize.x +
        Math.abs(pressNormal.y) * opts.partHalfSize.y +
        Math.abs(pressNormal.z) * opts.partHalfSize.z +
        s * 0.06
      : s * 0.16;
    const facePos = opts.worldCenter.clone().addScaledVector(pressNormal, surfaceLift4);

    const armSpan1 = opts.partHalfSize
      ? Math.abs(dir1.x) * opts.partHalfSize.x + Math.abs(dir1.y) * opts.partHalfSize.y + Math.abs(dir1.z) * opts.partHalfSize.z
      : s * 0.45;
    const armSpan2 = opts.partHalfSize
      ? Math.abs(dir2.x) * opts.partHalfSize.x + Math.abs(dir2.y) * opts.partHalfSize.y + Math.abs(dir2.z) * opts.partHalfSize.z
      : s * 0.45;
    const reach = Math.max(Math.min(armSpan1, armSpan2), s * 0.38);

    // Crisp minimalist outer-tip directional chevrons (leaves the physical 3D D-pad cross 100% unobstructed!)
    const [f1, f2] = opts.fulcrumState || [0, 0];
    const arms: Array<{ dir: THREE.Vector3; active: boolean }> = [
      { dir: dir1, active: f1 > 0.25 },
      { dir: dir1.clone().negate(), active: f1 < -0.25 },
      { dir: dir2, active: f2 > 0.25 },
      { dir: dir2.clone().negate(), active: f2 < -0.25 },
    ];
    for (const arm of arms) {
      const start = facePos.clone().addScaledVector(arm.dir, reach * 0.92);
      const end = facePos.clone().addScaledVector(arm.dir, reach * 1.26);
      const col = arm.active ? 0xf59e0b : primaryHex;
      const op = arm.active ? 0.98 : 0.72;
      addTubeSegment(start, end, tubeR * (arm.active ? 0.9 : 0.65), col, op);
      addSleekTip(end, arm.dir, op, arm.active ? 0.78 : 0.56);
    }

    group.visible = true;
    return;
  }

  // CASE 2: Linear slide (detect pull-out plate/door vs lateral surface switch!)
  if (kind === "slide") {
    // Check if the part is a thin face/cover pulling straight OUT along its own thickness normal (e.g., battery door)
    let isPullOutNormal = false;
    const pullDir = axis.clone();
    if (opts.modelCenter) {
      const fromCenter = opts.worldCenter.clone().sub(opts.modelCenter);
      if (fromCenter.dot(pullDir) < 0) pullDir.negate();
      if (opts.partHalfSize) {
        const halfAlongAxis =
          Math.abs(axis.x) * opts.partHalfSize.x +
          Math.abs(axis.y) * opts.partHalfSize.y +
          Math.abs(axis.z) * opts.partHalfSize.z;
        const maxHalf = Math.max(opts.partHalfSize.x, opts.partHalfSize.y, opts.partHalfSize.z, 1e-5);
        // Thin plate (halfAlongAxis < 0.38 * maxHalf) OR moving straight radially outward from center
        if (halfAlongAxis < maxHalf * 0.38 || Math.abs(fromCenter.clone().normalize().dot(axis)) > 0.65) {
          isPullOutNormal = true;
        }
      }
    }

    if (isPullOutNormal) {
      // Center a sleek circular pull-ring flush on the outer face + crisp pull-out vector arrow straight along pullDir!
      const halfAlongAxis = opts.partHalfSize
        ? Math.abs(pullDir.x) * opts.partHalfSize.x +
          Math.abs(pullDir.y) * opts.partHalfSize.y +
          Math.abs(pullDir.z) * opts.partHalfSize.z
        : s * 0.08;
      const faceCenter = opts.worldCenter.clone().addScaledVector(pullDir, halfAlongAxis + s * 0.04);
      const faceRingQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), pullDir);

      // Subtle contrast backing + machined ring centered right on the door/cover
      const backRing = new THREE.TorusGeometry(s * 0.24, tubeR * 1.5, 12, 36);
      addStylizedMesh(backRing, contrastRimHex, 0.45, faceCenter, faceRingQ);
      const faceRing = new THREE.TorusGeometry(s * 0.24, tubeR * 0.95, 12, 36);
      addStylizedMesh(faceRing, primaryHex, 0.92, faceCenter, faceRingQ);

      // Sleek tubular stem projecting cleanly outward from face center + machined chevron
      const stemLen = s * 0.46;
      const stemEnd = faceCenter.clone().addScaledVector(pullDir, stemLen);
      addTubeSegment(faceCenter, stemEnd, tubeR * 1.05, accentHex, 0.94);
      addGrabBead(faceCenter, tubeR * 1.7);
      addSleekTip(stemEnd, pullDir, uProg >= 0.96 ? 0.42 : 0.96, 1.0);
    } else {
      // Tangential lateral slider (power switch, cartridge slide): float cleanly outside the surface
      addSlideRail(floatCenter, s * 0.78);
    }
    if (opts.hasStackedSpin) {
      addCurvedArc(floatCenter, s * 0.36, -Math.PI * 0.55, Math.PI * 0.55, 28, true);
    }
  } else if (kind === "hinge" || kind === "pop_pivot" || kind === "bayonet") {
    const radial = opts.worldCenter.clone().sub(opts.worldPivot);
    radial.addScaledVector(axis, -radial.dot(axis));
    const rLen = Math.max(radial.length() * 0.88, s * 0.45);
    if (radial.lengthSq() > 1e-8) {
      u.copy(radial).normalize();
      v.crossVectors(axis, u).normalize();
    }
    // Pivot axis indicator pin (subtle)
    const pinHalf = s * 0.14;
    addTubeSegment(
      opts.worldPivot.clone().addScaledVector(axis, -pinHalf),
      opts.worldPivot.clone().addScaledVector(axis, pinHalf),
      tubeR * 0.72,
      mutedHex,
      0.55
    );
    // Clean sweep arc offset along the outward edge
    addCurvedArc(opts.worldPivot, rLen, -0.45, 0.65, 30, true);
    if (kind === "pop_pivot" || kind === "bayonet") {
      addSlideRail(floatCenter, s * 0.52);
    }
  } else {
    // CASE 3: Spin / screw / oscillate (dials, volume wheel, focus ring, aperture ring, watch hands)
    const radial = opts.worldCenter.clone().sub(opts.worldPivot);
    radial.addScaledVector(axis, -radial.dot(axis));
    const partRad = opts.partHalfSize
      ? Math.max(
          opts.partHalfSize.clone().addScaledVector(axis, -opts.partHalfSize.dot(axis)).length() * 0.78,
          s * 0.42
        )
      : s * 0.48;
    const rad = Math.max(radial.length() * 0.85, partRad) + s * 0.06;
    const arcCenter = opts.worldPivot.clone().addScaledVector(
      axis,
      opts.worldCenter.clone().sub(opts.worldPivot).dot(axis)
    );
    addCurvedArc(arcCenter, rad, 0.35, Math.PI * 1.65, 42, true);
    if (kind === "screw") {
      // Subtle twin axial helix pitch chevrons mounted symmetrically ON the ring (zero floating stick!)
      const pTop = arcCenter.clone().addScaledVector(v, rad);
      addSleekTip(pTop.clone().addScaledVector(axis, s * 0.04), axis, 0.78, 0.68);
    }
  }

  group.visible = true;
}
