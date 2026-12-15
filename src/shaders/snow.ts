import { wgslFn } from "three/tsl";

// Depth-aware world-space falling and windblown snow for BlueDraft WebGPU.
// Evaluates three comoving 3D DDA flake layers plus a depth-stratified 3D
// windblown spindrift veil so snow stays anchored in world space across moving
// cameras with zero screen sliding, zero horizon pinch, and soft depth cuts.
// Returns vec2f(additiveLightCoverage, airyDriftingFineSnow) in [0, 1].
export const snow = wgslFn(/* wgsl */ `
fn bdSnow(
  origin: vec3f,
  dir: vec3f,
  distance: f32,
  time: f32,
  wind: vec2f,
  amount: f32,
  scale: f32
) -> vec2f {
  let amt = saturate(amount);
  if (amt <= 0.0005 || distance <= 0.02) {
    return vec2f(0.0);
  }

  let ray = normalize(dir);
  let sc = clamp(select(scale, 1.0, scale <= 0.0), 0.25, 4.0);
  let cellScale = pow(sc, 0.58);

  // Soft depth cut feathers flakes cleanly down to exact 0 at the surface.
  let depthSoft = clamp(0.075 * distance, 0.16, 1.6);

  // Three overlapping world-space comoving DDA layers:
  // 0: near hero flakes (soft lens bokeh, organic crystal cores, slow float)
  // 1: mid-field primary snowfall (rich depth parallax, subtle wind-tilted streak)
  // 2: distant fine windblown flakes (stronger wind drift, feeds fine snow + sparkle)
  let l0 = bdSnowLayer(
    origin, ray, distance, depthSoft, time,
    vec3f(wind.x * 0.76, -0.96, wind.y * 0.76),
    amt, sc, 0.62 * cellScale, 0.0068 * sc,
    0.0, 1.35, 2.80, 3.0, 4.3, 13, 11u
  );
  let l1 = bdSnowLayer(
    origin, ray, distance, depthSoft, time,
    vec3f(wind.x * 0.96, -1.34, wind.y * 0.96),
    amt, sc, 1.24 * cellScale, 0.0115 * sc,
    2.0, 2.2, 4.3, 8.2, 11.8, 15, 37u
  );
  let l2 = bdSnowLayer(
    origin, ray, distance, depthSoft, time,
    vec3f(wind.x * 1.18, -1.72, wind.y * 1.18),
    amt, sc, 2.50 * cellScale, 0.019 * sc,
    6.2, 6.6, 10.6, 17.5, 23.8, 13, 73u
  );

  // Continuous 3D world-space airy drifting fine-snow / gust spindrift veil.
  let veil = bdSnowVeil(origin, ray, distance, depthSoft, time, wind, amt, sc);

  let flakeSum = l0.x * 1.0 + l1.x * 0.92 + l2.x * 0.62;
  let fineSum = l1.y * 0.16 + l2.y * 0.48 + veil;

  let coverage = 1.0 - exp(-flakeSum);
  let airy = 1.0 - exp(-fineSum);
  return vec2f(saturate(coverage), saturate(airy));
}

fn bdSnowHash4(cell: vec3i, seed: u32) -> vec4f {
  var v = bitcast<vec3u>(cell) * vec3u(1664525u, 1013904223u, 2246822519u) + vec3u(seed, seed * 3u + 17u, seed * 7u + 31u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v = v ^ (v >> vec3u(16u));
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  let w = (v.x ^ v.y ^ v.z) * 2654435761u;
  return vec4f(
    f32(v.x >> 8u),
    f32(v.y >> 8u),
    f32(v.z >> 8u),
    f32(w >> 8u)
  ) * (1.0 / 16777216.0);
}

fn bdSnowHash1(cell: vec3i) -> f32 {
  var v = bitcast<vec3u>(cell) * vec3u(1664525u, 1013904223u, 2246822519u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  let h = (v.x ^ v.y ^ v.z) >> 8u;
  return f32(h) * (1.0 / 16777216.0);
}

fn bdSnowNoise3(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * (vec3f(3.0) - 2.0 * f);
  let n000 = bdSnowHash1(i);
  let n100 = bdSnowHash1(i + vec3i(1, 0, 0));
  let n010 = bdSnowHash1(i + vec3i(0, 1, 0));
  let n110 = bdSnowHash1(i + vec3i(1, 1, 0));
  let n001 = bdSnowHash1(i + vec3i(0, 0, 1));
  let n101 = bdSnowHash1(i + vec3i(1, 0, 1));
  let n011 = bdSnowHash1(i + vec3i(0, 1, 1));
  let n111 = bdSnowHash1(i + vec3i(1, 1, 1));
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

fn bdSnowLayer(
  origin: vec3f,
  dir: vec3f,
  distance: f32,
  depthSoft: f32,
  time: f32,
  vel: vec3f,
  amount: f32,
  sc: f32,
  cellSize: f32,
  baseRadius: f32,
  tStart: f32,
  fadeIn0: f32,
  fadeIn1: f32,
  fadeOut0: f32,
  fadeOut1: f32,
  maxSteps: i32,
  seed: u32
) -> vec2f {
  // Guarantee every ray direction (even cube diagonal) completes fade-out before maxSteps.
  let maxCellReach = 0.55 * f32(maxSteps) * cellSize;
  let effFadeOut1 = min(fadeOut1, tStart + maxCellReach);
  let effFadeOut0 = min(fadeOut0, tStart + maxCellReach * 0.68);
  let maxReach = min(distance, effFadeOut1);
  if (maxReach <= tStart) {
    return vec2f(0.0);
  }

  // Transform ray start into comoving lattice coordinates with origin-shifted
  // fractional coords so float32 stays razor-sharp at large world coords or uptime.
  let invCell = 1.0 / cellSize;
  let drift = vel * time;
  let startWorld = origin + dir * tStart;
  let startScaled = (startWorld - drift) * invCell;
  let baseCellF = floor(startScaled);
  let baseCell = vec3i(baseCellF);
  let localStart = startScaled - baseCellF;

  let stepI = vec3i(select(vec3f(-1.0), vec3f(1.0), dir >= vec3f(0.0)));
  let absDir = max(abs(dir), vec3f(1e-5));
  let tDelta = vec3f(cellSize) / absDir;
  let nextBound = select(localStart, vec3f(1.0) - localStart, dir >= vec3f(0.0));
  var tMax = nextBound * tDelta;
  var cell = vec3i(0);
  var tEntry = tStart;

  // Snow density, subtle flake streak (kept snow-like, never rain needles), and cell margins.
  let densityThresh = 0.10 + 0.85 * pow(amount, 0.78);
  let windSpeed = length(vel.xz);
  let windNorm = saturate(windSpeed * 0.12);
  let shutter = mix(0.0052, 0.0085, windNorm);
  let maxAspect = mix(0.65, 2.35, windNorm);
  let maxStreakCell = 0.095 * cellSize;
  let maxRadCell = 0.072 * cellSize;
  let flutterAmp = cellSize * mix(0.072, 0.048, windNorm);
  let flutterFreq = 0.17 + 0.020 * min(windSpeed, 14.0);
  let angularFloor = 0.00145 * clamp(0.70 + 0.30 * sc, 0.55, 1.85);
  let twoPi = 6.2831853;

  // Conservative rough rejection bound (flutter + halo + streak) skips ~88% of cells before trig.
  let roughBound = flutterAmp * 1.25 + min(baseRadius * 1.55 + 0.014 * sc, maxRadCell) * 1.65 + maxStreakCell;
  let roughBound2 = roughBound * roughBound;
  let startOffset = dir * tStart;

  // Precompute bulk view-plane projection once per layer.
  let bulkPerp = vel - dir * dot(vel, dir);
  let bulkPerpLen = length(bulkPerp);

  var flakeAcc = 0.0;
  var fineAcc = 0.0;

  for (var i = 0; i < 16; i++) {
    if (i >= maxSteps || tEntry >= maxReach) {
      break;
    }

    let worldCell = baseCell + cell;
    let h = bdSnowHash4(worldCell, seed);

    if (h.w < densityThresh) {
      let jitter = (h.xyz - vec3f(0.5)) * (0.40 * cellSize);
      let cellCenterRel = (vec3f(cell) + vec3f(0.5) - localStart) * cellSize;
      let roughRel = startOffset + cellCenterRel + jitter;
      let tRough = dot(roughRel, dir);
      let roughDelta = roughRel - dir * tRough;

      // Fast sphere cull before any sin/cos or streak shading.
      if (tRough > fadeIn0 - roughBound && tRough < maxReach + roughBound && dot(roughDelta, roughDelta) < roughBound2) {
        let ph0 = fract(time * (flutterFreq * (0.72 + 0.56 * h.x)) + h.y) * twoPi;
        let s0 = sin(ph0);
        let c0 = cos(ph0);
        let s2 = s0 * c0;

        let flutter = vec3f(
          c0 * flutterAmp,
          s2 * (0.55 * flutterAmp),
          s0 * flutterAmp
        );

        let flakeRel = roughRel + flutter;
        let tHit = dot(flakeRel, dir);

        if (tHit > fadeIn0 && tHit < maxReach) {
          let delta = flakeRel - dir * tHit;

          // Physical size + soft near-lens bokeh + anti-aliased angular floor at distance.
          let sizeVar = 0.58 + 0.84 * h.z;
          let physR = min(baseRadius * sizeVar, maxRadCell * 0.92);
          let nearBokeh = (1.0 - smoothstep(1.35, 3.4, tHit)) * (0.0035 * sc);
          let effR = min(max(physR + nearBokeh, tHit * angularFloor), min(maxRadCell, tHit * 0.0052));
          let energy = clamp((physR * physR) / max(effR * effR, 1e-7), 0.16, 1.0);

          // Subtle directional streak proportional to both projected velocity and flake size.
          let w0 = flutterFreq * (0.72 + 0.56 * h.x) * twoPi;
          let vFlut = vec3f(-s0 * w0 * flutterAmp, 0.0, c0 * w0 * flutterAmp);
          let vPerp = bulkPerp + (vFlut - dir * dot(vFlut, dir));
          let vPerpLen = length(vPerp);
          let streakDir = vPerp / max(vPerpLen, 1e-4);
          let rawStreak = vPerpLen * shutter * (0.75 + 0.5 * h.y);
          let halfLen = min(min(rawStreak, effR * maxAspect), maxStreakCell);

          // Smooth anisotropic ellipse aligned to view-plane motion (zero cap pinch).
          let along = dot(delta, streakDir);
          let perp2 = max(0.0, dot(delta, delta) - along * along);
          let majorR = max(effR + halfLen, 1e-4);
          let minorR = max(effR, 1e-4);
          let q2 = (along * along) / (majorR * majorR) + perp2 / (minorR * minorR);

          if (q2 < 2.5) {
            // Dual-lobe snowflake profile: luminous ice core + feathery outer aura.
            let rNorm = sqrt(q2);
            let core = exp(-q2 * 3.6);
            let halo = 1.0 - smoothstep(0.06, 1.32, rNorm);
            let profile = core * 0.54 + halo * halo * 0.46;

            // Subtle crystalline tumble sheen (smooth, non-flickering).
            let sheen = 0.80 + 0.22 * (0.5 + 0.5 * sin(ph0 * 1.25 + h.w * twoPi));
            let amtGain = 1.0 - smoothstep(max(0.0, densityThresh - 0.16), densityThresh, h.w);

            // Smooth near, far, and soft depth-cut envelopes (exact 0 at distance).
            let nearEnv = smoothstep(fadeIn0, fadeIn1, tHit);
            let farEnv = 1.0 - smoothstep(effFadeOut0, effFadeOut1, tHit);
            let depthEnv = 1.0 - smoothstep(distance - depthSoft, distance, tHit);
            let distAtten = 1.0 / (1.0 + 0.015 * tHit * tHit);
            let bokehSoft = mix(0.60, 1.0, smoothstep(0.5, 2.0, tHit));
            let streakDilute = 1.0 / (1.0 + 0.24 * (halfLen / max(effR, 1e-4)));

            let wFlake = profile * sheen * amtGain * nearEnv * farEnv * depthEnv * energy * bokehSoft * streakDilute;
            flakeAcc += wFlake * (0.70 + 0.30 * distAtten);
            fineAcc += (halo * halo) * amtGain * nearEnv * farEnv * depthEnv * (0.18 + 0.82 * (1.0 - distAtten)) * (0.55 + 0.45 * saturate(bulkPerpLen * 0.14));
          }
        }
      }
    }

    // 3D DDA step to the next world voxel along the ray.
    if (tMax.x < tMax.y) {
      if (tMax.x < tMax.z) {
        tEntry = tStart + tMax.x;
        tMax.x += tDelta.x;
        cell.x += stepI.x;
      } else {
        tEntry = tStart + tMax.z;
        tMax.z += tDelta.z;
        cell.z += stepI.z;
      }
    } else {
      if (tMax.y < tMax.z) {
        tEntry = tStart + tMax.y;
        tMax.y += tDelta.y;
        cell.y += stepI.y;
      } else {
        tEntry = tStart + tMax.z;
        tMax.z += tDelta.z;
        cell.z += stepI.z;
      }
    }
  }

  return vec2f(flakeAcc, fineAcc);
}

fn bdSnowVeil(
  origin: vec3f,
  dir: vec3f,
  distance: f32,
  depthSoft: f32,
  time: f32,
  wind: vec2f,
  amount: f32,
  sc: f32
) -> f32 {
  let maxD = min(distance, 30.0);
  if (maxD <= 0.4) {
    return 0.0;
  }

  // Wind-aligned 3D basis elongates fine drifting snow curtains along the fall+wind path.
  let vel = vec3f(wind.x * 1.15, -1.45, wind.y * 1.15);
  let flowAxis = vel / max(length(vel), 1e-3);
  let refUp = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(flowAxis.y) > 0.92);
  let sideA = normalize(cross(flowAxis, refUp));
  let sideB = cross(flowAxis, sideA);

  let windMag = length(wind);
  let streakStretch = mix(0.72, 0.30, saturate(windMag * 0.12));
  let freqScale = 1.0 / clamp(pow(sc, 0.32), 0.72, 1.55);
  let drift = vel * time;
  let windBoost = 0.62 + 0.78 * saturate(windMag * 0.15);
  let amtPow = pow(amount, 1.25);

  var acc = 0.0;
  // Fixed depth strata clipped to distance so adjacent silhouette pixels share
  // identical foreground quadrature with zero depth-edge shimmer.
  var tLo = 0.4;
  var span = 1.85;
  for (var k = 0; k < 5; k++) {
    if (tLo >= maxD) {
      break;
    }
    let tHi = min(tLo + span, maxD);
    let dt = tHi - tLo;
    let t = 0.5 * (tLo + tHi);

    let p = origin + dir * t - drift;
    let q = vec3f(
      dot(p, flowAxis) * streakStretch,
      dot(p, sideA),
      dot(p, sideB)
    ) * (0.32 * freqScale);

    // Sculptural airy gust wisps (low flat-fog floor so snow reads airy, never milky).
    let n0 = bdSnowNoise3(q);
    var n = n0;
    if (k < 4) {
      let n1 = bdSnowNoise3(q * 2.25 + vec3f(11.3, -4.7, 7.1));
      n = n0 * 0.62 + n1 * 0.38;
    }
    let wisp = smoothstep(0.38, 0.86, n);

    let nearFade = smoothstep(0.4, 2.8, t);
    let depthFade = 1.0 - smoothstep(distance - max(depthSoft, 0.45), distance, t);
    let rangeFade = 1.0 - smoothstep(20.0, 30.0, t);

    acc += (0.04 + 0.96 * wisp) * nearFade * depthFade * rangeFade * dt;
    tLo += span;
    span *= 1.62;
  }

  return acc * 0.0155 * amtPow * windBoost;
}
`);
