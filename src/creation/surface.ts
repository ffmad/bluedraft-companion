import type { FinishLibrary, SurfaceMetadata } from "../../packages/viewer/finish.ts";
import * as THREE from "three/webgpu";
import {
  Fn,
  abs,
  cameraPosition,
  clamp,
  cos,
  cross,
  dFdx,
  dFdy,
  distance,
  dot,
  exp,
  float,
  materialColor,
  materialEmissive,
  materialMetalness,
  materialNormal,
  materialOpacity,
  materialRoughness,
  max,
  min,
  mix,
  normalViewGeometry,
  normalize,
  output,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
} from "three/tsl";
import { beat, liftAt, smooth, type Cue } from "./score";

export function surfaceClock(center?: [number, number, number]) {
  return {
    bdSpan: uniform(new THREE.Vector2(0, 1)),
    bdIris: uniform(new THREE.Vector3(center?.[0] ?? 0, center?.[2] ?? 0, center ? 0 : -1)),
    bdDraw: uniform(0),
    bdTrace: uniform(0),
    bdPower: uniform(0),
    bdBrushed: uniform(0),
    bdInk: uniform(0),
    bdKick: uniform(0),
    bdClock: uniform(0),
    bdPaper: uniform(0),
    bdContext: uniform(0),
  };
}
type Clock = ReturnType<typeof surfaceClock>;

export function setFinish(c: Clock, t: number, universal = false) {
  const forming = !universal;
  c.bdIris.value.z = forming
    ? 5.15 * (smooth(0.83, 0.025, t) + smooth(31.38, 31.99, t))
    : 7.35 * (smooth(1.08, 0.09, t) + smooth(31.22, 31.96, t));
  c.bdDraw.value = 1 - smooth(2.95, forming ? 4.29 : 5.9, t) + smooth(30.6, 31.72, t);
  c.bdTrace.value = -8 + 16 * smooth(2.96, forming ? 4.08 : 5.64, t) * smooth(31.56, 30.85, t);
  c.bdPower.value = smooth(20.48, 21.86, t) * smooth(31.6, 30.64, t);
  c.bdKick.value = beat(t);
  c.bdBrushed.value = -7.45 + 14.9 * smooth(15.22, 18.83, t);
  c.bdInk.value = -7.5 + 15 * smooth(17.55, 20.38, t);
  c.bdClock.value = t;
}

const SKIP_COPY_KEYS = new Set([
  "id",
  "uuid",
  "type",
  "version",
  "isMaterial",
  "isMeshStandardMaterial",
  "isMeshPhysicalMaterial",
  "isMeshBasicMaterial",
  "isNodeMaterial",
  "isMeshStandardNodeMaterial",
  "isMeshPhysicalNodeMaterial",
  "isMeshBasicNodeMaterial",
  "onBeforeCompile",
  "customProgramCacheKey",
  "defines",
]);

function copyMaterialProps<T extends THREE.NodeMaterial>(src: THREE.Material, dst: T): T {
  const s = src as unknown as Record<string, unknown>;
  const d = dst as unknown as Record<string, unknown>;
  for (const key of Object.keys(s)) {
    if (SKIP_COPY_KEYS.has(key)) continue;
    if (key.endsWith("Node") && s[key] == null) continue;
    const val = s[key];
    if (val === undefined) continue;
    if (key === "userData" && val && typeof val === "object") {
      d.userData = { ...(val as Record<string, unknown>) };
      continue;
    }
    if (val instanceof THREE.Color) {
      if (d[key] instanceof THREE.Color) (d[key] as THREE.Color).copy(val);
      else d[key] = val.clone();
      continue;
    }
    if (val instanceof THREE.Vector2 || val instanceof THREE.Vector3) {
      if (d[key] && typeof (d[key] as THREE.Vector2).copy === "function") {
        (d[key] as THREE.Vector2).copy(val as THREE.Vector2);
      } else {
        d[key] = val.clone();
      }
      continue;
    }
    if (Array.isArray(val)) {
      d[key] = val.slice();
      continue;
    }
    try {
      d[key] = val;
    } catch {
      // Ignore read-only getters on NodeMaterial subclasses.
    }
  }
  return dst;
}

function parameters(cue: Cue) {
  return {
    bdContour: uniform(0),
    bdGrowth: uniform(0),
    bdOrder: uniform(cue.order),
    bdCircuit: uniform(cue.circuit ? 1 : 0),
  };
}
type PartParams = ReturnType<typeof parameters>;

function revealSignals(clock: Clock, part: PartParams) {
  const p = positionWorld.sub(vec3(0, clock.bdSpan.x, 0)).mul(clock.bdSpan.y);
  const cut = clock.bdTrace.sub(p.x.add(p.z.mul(0.5)).add(p.y.mul(0.4)));
  const stripe = p.x.add(p.z.mul(0.34)).add(p.y.mul(0.25));
  const growth = min(part.bdGrowth.mul(17.0).sub(stripe.add(7.6)), cut);
  const iris = clock.bdIris.z.sub(distance(clock.bdIris.xy, positionWorld.xz));
  const opening = step(0.001, clock.bdIris.z).mul(smoothstep(-0.04, 0.05, iris));
  const satin = max(opening, max(part.bdCircuit, smoothstep(-0.15, 0.15, clock.bdBrushed.sub(stripe))));
  const ink = max(opening, max(part.bdCircuit, smoothstep(-0.12, 0.12, clock.bdInk.sub(stripe))));
  const unrevealed = growth.lessThan(0.0).or(clock.bdDraw.greaterThan(0.999)).and(opening.lessThan(0.02));
  const keepContour = part.bdContour.greaterThanEqual(0.5).and(clock.bdDraw.greaterThanEqual(0.01));
  return { p, stripe, growth, iris, opening, satin, ink, unrevealed, keepContour };
}

function contourColorNode(p: THREE.Node<"vec3">, stripe: THREE.Node<"float">, clock: Clock) {
  // Dense, instanced or deforming meshes use a scan of the actual
  // deformed surface. No second copy or costly adjacency map required.
  const n = normalize(cross(dFdx(positionWorld), dFdy(positionWorld)));
  const grazing = float(1.0).sub(abs(dot(n, normalize(cameraPosition.sub(positionWorld)))));
  const stripeField = float(0.5).add(float(0.5).mul(cos(p.y.add(p.z.mul(0.22)).mul(90.0))));
  const grid = pow(stripeField, 8.0);
  const arrival = exp(
    abs(stripe.sub(float(-4.0).add(float(11.0).mul(smoothstep(0.0, 2.5, clock.bdClock)))))
      .negate()
      .mul(3.0),
  );
  const density = clock.bdDraw.mul(
    float(0.15).add(pow(grazing, 2.0).mul(1.6)).add(grid.mul(0.13)).add(arrival.mul(0.35)),
  );
  const blueScan = vec3(0.07, 0.58, 0.91).mul(density);
  // On warm ivory paper (bdPaper = 1), draw deep umber contour ink over warm ivory.
  const paperInk = mix(vec3(0.93, 0.89, 0.82), vec3(0.11, 0.072, 0.045), clamp(density.mul(0.85), 0.0, 1.0));
  return mix(blueScan, paperInk, clock.bdPaper);
}

/** Isolated TSL extension. Keep glTF IOR, alpha, clearcoat, tangent frames,
 * normal maps and skinning in the renderer's stock physical node material. */
function coat(
  src: THREE.Material,
  clock: Clock,
  part: PartParams,
  mesh: THREE.Mesh,
  library?: FinishLibrary,
  resolveHint?: (mesh: THREE.Mesh, src: THREE.Material) => SurfaceMetadata | undefined,
): THREE.Material {
  const isPhys = Boolean(
    (src as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial ||
      (src as THREE.MeshPhysicalNodeMaterial).isMeshPhysicalNodeMaterial,
  );
  const isStd = Boolean(
    isPhys ||
      (src as THREE.MeshStandardMaterial).isMeshStandardMaterial ||
      (src as THREE.MeshStandardNodeMaterial).isMeshStandardNodeMaterial,
  );
  const isBasic = Boolean(
    (src as THREE.MeshBasicMaterial).isMeshBasicMaterial ||
      (src as THREE.MeshBasicNodeMaterial).isMeshBasicNodeMaterial,
  );
  if (!isStd && !isBasic) return src.clone();

  if (isStd) {
    const mat = copyMaterialProps(
      src,
      isPhys ? new THREE.MeshPhysicalNodeMaterial() : new THREE.MeshStandardNodeMaterial(),
    );
    if (mat.map) mat.map.anisotropy = 8;

    const { p, stripe, growth, iris, opening, satin, ink, unrevealed, keepContour } = revealSignals(clock, part);

    // Discard unrevealed fragments unless contour-scan fallback is active.
    mat.maskNode = unrevealed.not().or(keepContour);

    const baseColor = materialColor;
    const baseMetal = materialMetalness;
    const baseRough = materialRoughness;
    const baseOpacity = materialOpacity;
    const mapAlpha = mat.map ? texture(mat.map, uv(mat.map.channel)).a : float(1.0);

    // Clay vs matte chalk (bdPaper = 1) until material reveal (satin).
    const clayRgb = vec3(0.415, 0.485, 0.565).mul(mix(0.9, 1.04, part.bdOrder));
    const chalkRgb = vec3(0.84, 0.81, 0.76).mul(mix(0.94, 1.03, part.bdOrder));
    const baseClay = mix(clayRgb, chalkRgb, clock.bdPaper);
    const metal = mix(vec3(0.042, 0.057, 0.082), vec3(0.22, 0.265, 0.36), baseMetal);
    const coatRgb = mix(metal, baseColor.rgb, ink);

    mat.colorNode = mix(baseClay, coatRgb, satin);
    mat.opacityNode = mix(float(1.0), baseOpacity.mul(mapAlpha), ink);
    mat.metalnessNode = mix(mix(float(0.13), float(0.0), clock.bdPaper), baseMetal, satin);
    mat.roughnessNode = mix(mix(float(0.36), float(0.86), clock.bdPaper), max(float(0.115), baseRough), satin);

    library?.attach(mesh, src, mat, satin, resolveHint?.(mesh, src));

    // Blend surface normal map in smoothly as material satin sweeps across.
    if (mat.normalMap) {
      mat.normalNode = normalize(mix(normalViewGeometry, materialNormal, max(float(0.11), satin.mul(0.62))));
    }

    const light = max(opening, clock.bdPower.mul(float(1.0).add(clock.bdKick.mul(0.42))));
    const pulseLine = abs(stripe.sub(clock.bdClock.sub(7.13).mul(5.1)));
    const pcbGlow = part.bdCircuit
      .mul(vec3(0.04, 0.47, 0.35))
      .mul(exp(pulseLine.negate().mul(4.0)))
      .mul(smoothstep(0.21, 0.55, baseColor.g.mul(2.8).add(baseMetal.mul(0.5))));
    const pcbAmbient = part.bdCircuit.mul(vec3(0.003, 0.012, 0.009));

    // Attenuate blueprint cyan edge flashes on warm paper so matte chalk stays calm.
    const edgeEnergy = mix(float(1.0), float(0.16), clock.bdPaper);
    const growthTint = mix(vec3(0.26, 2.1, 2.7), vec3(0.58, 0.44, 0.3), clock.bdPaper);
    const irisTint = mix(vec3(0.24, 1.5, 1.94), vec3(0.52, 0.39, 0.28), clock.bdPaper);
    const growthGlow = exp(abs(growth).negate().mul(16.0)).mul(float(1.0).sub(opening)).mul(growthTint).mul(edgeEnergy);
    const irisGlow = opening
      .mul(exp(abs(iris).negate().mul(21.0)))
      .mul(irisTint)
      .mul(edgeEnergy);
    const sweepGlow = float(1.0)
      .sub(part.bdCircuit)
      .mul(
        exp(abs(clock.bdBrushed.sub(stripe)).negate().mul(6.0))
          .mul(vec3(0.86, 0.45, 0.11))
          .add(exp(abs(clock.bdInk.sub(stripe)).negate().mul(14.0)).mul(vec3(0.15, 0.46, 0.68))),
      )
      .mul(edgeEnergy);
    const clayScan = float(1.0)
      .sub(satin)
      .mul(0.017)
      .mul(vec3(0.5, 0.82, 0.98))
      .mul(pow(float(0.5).add(float(0.5).mul(sin(positionWorld.y.mul(152.0)))), 7.0))
      .mul(float(1.0).sub(clock.bdPaper));

    mat.emissiveNode = materialEmissive
      .mul(light)
      .add(pcbGlow)
      .add(pcbAmbient)
      .add(growthGlow)
      .add(irisGlow)
      .add(sweepGlow)
      .add(clayScan);

    const contour = contourColorNode(p, stripe, clock);
    const blackoutTarget = mix(vec3(0.003, 0.011, 0.025), vec3(0.92, 0.88, 0.81), clock.bdPaper);
    const blackoutMix = smoothstep(30.6, 31.65, clock.bdClock).mul(float(1.0).sub(opening));
    mat.outputNode = Fn(() => {
      const litCol = mix(output.rgb, blackoutTarget, blackoutMix);
      const finalRgb = select(unrevealed, contour, litCol);
      const finalA = select(unrevealed, float(1.0), output.a);
      return vec4(finalRgb, finalA);
    })();

    return mat;
  }

  // Unlit MeshBasicNodeMaterial path.
  const mat = copyMaterialProps(src, new THREE.MeshBasicNodeMaterial());
  if (mat.map) mat.map.anisotropy = 8;
  const { p, stripe, opening, ink, unrevealed, keepContour } = revealSignals(clock, part);
  mat.maskNode = unrevealed.not().or(keepContour);
  const unlitBase = mix(vec3(0.2, 0.255, 0.32), vec3(0.84, 0.81, 0.76), clock.bdPaper);
  const mapAlpha = mat.map ? texture(mat.map, uv(mat.map.channel)).a : float(1.0);
  mat.colorNode = mix(unlitBase, materialColor.rgb, ink);
  mat.opacityNode = mix(float(1.0), materialOpacity.mul(mapAlpha), ink);
  const contour = contourColorNode(p, stripe, clock);
  const blackoutTarget = mix(vec3(0.003, 0.011, 0.025), vec3(0.92, 0.88, 0.81), clock.bdPaper);
  const blackoutMix = smoothstep(30.6, 31.65, clock.bdClock).mul(float(1.0).sub(opening));
  mat.outputNode = Fn(() => {
    const shaded = mix(output.rgb, blackoutTarget, blackoutMix);
    return vec4(select(unrevealed, contour, shaded), select(unrevealed, float(1.0), output.a));
  })();
  return mat;
}

/** Only sharp feature edges from real topology. Skip expensive copies on
 * very dense models and deforming surfaces. */
function draft(mesh: THREE.Mesh, clock: Clock, part: PartParams) {
  const geom = mesh.geometry;
  if (
    (mesh as THREE.SkinnedMesh).isSkinnedMesh ||
    (mesh as THREE.InstancedMesh).isInstancedMesh ||
    mesh.morphTargetInfluences?.length ||
    !geom.attributes.position ||
    (geom.index?.count ?? geom.attributes.position.count) > 310000
  )
    return null;
  const edges = new THREE.EdgesGeometry(geom, 26);
  if (!edges.attributes.position.count) {
    edges.dispose();
    return null;
  }

  // NormalBlending works seamlessly across both dark blueprint (bright HDR cyan)
  // and warm ivory paper (deep umber ink) without runtime pipeline swaps.
  const inkMat = new THREE.LineBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.NormalBlending,
  });

  const s = positionWorld.x
    .add(positionWorld.z.mul(0.5))
    .add(positionWorld.y.sub(clock.bdSpan.x).mul(0.4))
    .mul(clock.bdSpan.y);
  const sweepBase = float(-6.0).add(float(14.0).mul(smoothstep(-0.7, 2.35, clock.bdClock)));
  const sweepReset = float(-6.0).add(float(14.0).mul(smoothstep(-0.7, 2.35, float(0.0))));
  const sweep = mix(sweepBase, sweepReset, smoothstep(31.32, 32.0, clock.bdClock));
  const reveal = smoothstep(-0.55, 0.03, sweep.sub(s));
  const draw = pow(clock.bdDraw.max(0.0), 2.75).mul(reveal);
  const approach = float(1.0).sub(smoothstep(0.45, 1.0, part.bdGrowth));
  const proximity = float(1.0)
    .sub(clock.bdDraw)
    .mul(smoothstep(0.0, 0.25, part.bdGrowth))
    .mul(approach);
  const burn = exp(abs(sweep.sub(s)).negate().mul(5.5)).add(exp(abs(clock.bdTrace.sub(s)).negate().mul(3.0)));

  // Blueprint cyan lines -> deep umber architectural ink when bdPaper = 1.
  const fineBlue = mix(vec3(0.08, 0.43, 0.78), vec3(0.32, 0.85, 1.12), part.bdOrder);
  const lineBlue = mix(fineBlue, vec3(0.5, 1.7, 2.5), burn);
  const fineUmber = mix(vec3(0.11, 0.068, 0.042), vec3(0.2, 0.135, 0.088), part.bdOrder);
  const lineUmber = mix(fineUmber, vec3(0.045, 0.024, 0.014), clamp(burn, 0.0, 1.0));
  const lineColor = mix(lineBlue, lineUmber, clock.bdPaper);

  const outside = smoothstep(-0.08, 0.14, distance(clock.bdIris.xy, positionWorld.xz).sub(clock.bdIris.z));
  const rawAlpha = clamp(draw.mul(0.78).add(proximity.mul(0.58)).add(burn.mul(0.6).mul(clock.bdDraw)), 0.0, 1.0);
  // Crisp higher opacity for dark umber pen strokes on ivory paper.
  const alphaBoost = mix(rawAlpha, clamp(rawAlpha.mul(1.18), 0.0, 0.96), clock.bdPaper);

  inkMat.colorNode = lineColor;
  inkMat.opacityNode = outside.mul(alphaBoost);

  const line = new THREE.LineSegments(edges, inkMat);
  line.renderOrder = 100;
  mesh.add(line);
  return line;
}

export function stagePart(
  mesh: THREE.Mesh,
  clock: Clock,
  cue: Cue,
  scale: number,
  draw = true,
  library?: FinishLibrary,
  resolveHint?: (mesh: THREE.Mesh, src: THREE.Material) => SurfaceMetadata | undefined,
) {
  const part = parameters(cue);
  const src = mesh.material;
  const materials = (Array.isArray(src) ? src : [src]).map((m) => coat(m, clock, part, mesh, library, resolveHint));
  mesh.material = Array.isArray(src) ? materials : materials[0];
  const line = draw ? draft(mesh, clock, part) : null;
  part.bdContour.value = line ? 0 : 1;
  // Lift the root of a nested mesh once. A temporary offset node leaves
  // authored position tracks alone, including direct mesh animations.
  const parent = mesh.parent;
  let nested = false;
  mesh.traverseAncestors((p) => {
    if ((p as THREE.Mesh).isMesh) nested = true;
  });
  const group =
    parent && !nested && cue.lift && !(mesh as THREE.SkinnedMesh).isSkinnedMesh ? new THREE.Group() : undefined;
  const direction = new THREE.Vector3(0, 1, 0).applyMatrix3(
    new THREE.Matrix3()
      .setFromMatrix4(parent?.matrixWorld ?? new THREE.Matrix4().makeScale(scale, scale, scale))
      .invert(),
  );
  if (group) {
    parent!.add(group);
    group.add(mesh);
  }
  const casts = !materials.some((m) => m.transparent && m.opacity < 0.6);
  mesh.receiveShadow = true;
  return {
    mesh,
    cue,
    update(t: number) {
      const growth = smooth(cue.start, cue.start + (cue.lift === 0 ? 0.47 : 0.59), t);
      const showInk = clock.bdDraw.value > 0.001 || (growth < 1 && growth > 0);
      part.bdGrowth.value = growth;
      const solid = (growth > 0 && clock.bdDraw.value < 0.999) || clock.bdIris.value.z > 0.001;
      // Keep descendants independently eligible for earlier reveals.
      mesh.castShadow = solid && casts && growth >= 0.92 && clock.bdDraw.value < 0.65;
      if (line) line.visible = showInk;
      for (const m of materials) m.visible = solid || (!line && showInk);
      const offset = liftAt(t, cue) * smooth(cue.start - 0.6, cue.start, t);
      if (group) group.position.copy(direction).multiplyScalar(offset);
    },
    dispose() {
      for (const m of materials) m.dispose();
      if (line) {
        line.geometry.dispose();
        line.material.dispose();
        line.removeFromParent();
      }
      if (group) {
        parent!.add(mesh);
        group.removeFromParent();
      }
      mesh.material = src;
    },
  };
}
