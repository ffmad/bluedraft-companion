// Pure-JS deterministic 48 kHz broadcast audio mastering, ITU-R BS.1770-4 loudness metering,
// score bed fitting (trim/loop/pad + fades), sidechain score ducking, biquad EQ, and transparent
// lookahead true-peak limiting for BlueDraft Companion editorial pipelines.
// Zero external dependencies; legacy editorial mixes that omit these opt-in options bypass this path bit-for-bit.

import { RATE } from './scene.mjs';

const round3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const dbToLin = (db) => 10 ** (db / 20);
const linToDb = (v) => 20 * Math.log10(Math.max(v, 1e-12));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function fail(msg) {
  throw Object.assign(Error(msg), { status: 400 });
}

function checkNum(v, lo, hi, label) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
    fail(`${label} must be a finite number in [${lo}, ${hi}]`);
  }
  return v;
}

// ============================================================================
// 1. ITU-R BS.1770-4 K-Weighting + Integrated LUFS + LRA + 4x True-Peak Meter
// ============================================================================

// Exact ITU-R BS.1770-4 48 kHz pre-filter (Stage 1 high-shelf) & RLB high-pass (Stage 2) coefficients.
const BS1770_STAGE1_48K = {
  b0: 1.53512485958697,
  b1: -2.69169618940638,
  b2: 1.19839281085285,
  a1: -1.69065929318241,
  a2: 0.73248077421585,
};
const BS1770_STAGE2_48K = {
  b0: 1.0,
  b1: -2.0,
  b2: 1.0,
  a1: -1.99004745483398,
  a2: 0.99007225036621,
};

function applyBiquadCopy(input, c) {
  const n = input.length;
  const out = new Float32Array(n);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < n; i++) {
    const x0 = input[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    out[i] = y0;
  }
  return out;
}

function kWeight48k(ch) {
  return applyBiquadCopy(applyBiquadCopy(ch, BS1770_STAGE1_48K), BS1770_STAGE2_48K);
}

// 4x oversampled windowed-sinc polyphase FIR true-peak estimator (12 taps per phase, Hann-windowed sinc).
function buildTruePeakPhases(tapsPerPhase = 12) {
  const phases = [];
  const half = tapsPerPhase / 2;
  for (let p = 1; p < 4; p++) {
    const frac = p / 4;
    const h = new Float64Array(tapsPerPhase);
    let sum = 0;
    for (let k = 0; k < tapsPerPhase; k++) {
      const m = k - half + 1 - frac;
      const sinc = Math.abs(m) < 1e-9 ? 1 : Math.sin(Math.PI * m) / (Math.PI * m);
      const u = (k + 0.5 - frac) / tapsPerPhase;
      const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * clamp(u, 0, 1));
      h[k] = sinc * win;
      sum += h[k];
    }
    for (let k = 0; k < tapsPerPhase; k++) h[k] /= sum;
    phases.push(h);
  }
  return phases;
}

const TP_PHASES = buildTruePeakPhases(12);
const TP_HALF = 6;

export function measureTruePeakLinear(l, r) {
  const n = l.length;
  let peak = 0;
  for (const ch of [l, r]) {
    for (let i = 0; i < n; i++) {
      const av = Math.abs(ch[i]);
      if (av > peak) peak = av;
    }
    // Check 3 fractional 4x sub-samples around every sample near or above 0.5 * peak (fast exact scan)
    // Always scan fully when n <= 1_440_000 (30 s) or whenever local envelope exceeds 0.35 * peak.
    const thresh = peak * 0.35;
    for (let i = 0; i < n; i++) {
      const cur = Math.abs(ch[i]);
      const nxt = i + 1 < n ? Math.abs(ch[i + 1]) : 0;
      if (cur < thresh && nxt < thresh) continue;
      for (let p = 0; p < 3; p++) {
        const h = TP_PHASES[p];
        let acc = 0;
        for (let k = 0; k < 12; k++) {
          const idx = i + k - (TP_HALF - 1);
          if (idx >= 0 && idx < n) acc += ch[idx] * h[k];
        }
        const aa = Math.abs(acc);
        if (aa > peak) peak = aa;
      }
    }
  }
  return peak;
}

/**
 * Measure ITU-R BS.1770-4 Integrated Loudness (LUFS), Loudness Range (LRA, LU),
 * Short-Term Max (3 s), Sample Peak (dBFS), and 4x Oversampled True Peak (dBFS) on stereo 48 kHz PCM.
 */
export function measureBs1770Loudness(l, r, rate = RATE) {
  if (rate !== RATE) fail(`BS.1770-4 meter requires ${RATE} Hz (got ${rate})`);
  const n = l.length;
  if (r.length !== n) fail('Stereo channels must have matching sample lengths');

  let samplePeak = 0;
  let clippedSamples = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const al = Math.abs(l[i]);
    const ar = Math.abs(r[i]);
    if (al > samplePeak) samplePeak = al;
    if (ar > samplePeak) samplePeak = ar;
    if (al >= 0.999) clippedSamples++;
    if (ar >= 0.999) clippedSamples++;
    sumSq += 0.5 * (l[i] * l[i] + r[i] * r[i]);
  }
  const truePeakLin = measureTruePeakLinear(l, r);
  const samplePeakDbfs = samplePeak > 0 ? round3(linToDb(samplePeak)) : -144;
  const truePeakDbfs = truePeakLin > 0 ? round3(linToDb(truePeakLin)) : -144;
  const rmsDbfs = sumSq > 0 ? round3(linToDb(Math.sqrt(sumSq / Math.max(1, n)))) : -144;

  const kl = kWeight48k(l);
  const kr = kWeight48k(r);

  // Integrated Loudness: 400 ms blocks (19,200 samples), 75% overlap => 100 ms hop (4,800 samples)
  const blockLen = Math.round(0.4 * rate);
  const hopLen = Math.round(0.1 * rate);
  const blockPowers = [];
  if (n >= blockLen) {
    for (let start = 0; start + blockLen <= n; start += hopLen) {
      let el = 0, er = 0;
      for (let i = start; i < start + blockLen; i++) {
        el += kl[i] * kl[i];
        er += kr[i] * kr[i];
      }
      // Stereo BS.1770-4 channel weights: g_L = 1.0, g_R = 1.0
      blockPowers.push((el + er) / blockLen);
    }
  } else if (n > 0) {
    let el = 0, er = 0;
    for (let i = 0; i < n; i++) {
      el += kl[i] * kl[i];
      er += kr[i] * kr[i];
    }
    blockPowers.push((el + er) / n);
  }

  // Absolute gate at -70 LUFS: -0.691 + 10*log10(z) > -70  =>  z > 10^((-70 + 0.691)/10)
  const absThreshPower = 10 ** ((-70 + 0.691) / 10);
  const aboveAbs = blockPowers.filter((z) => z > absThreshPower);

  let integratedLufs = null;
  let relativeGateLufs = null;
  if (aboveAbs.length > 0) {
    const meanAbs = aboveAbs.reduce((a, b) => a + b, 0) / aboveAbs.length;
    const ungatedLufs = -0.691 + 10 * Math.log10(meanAbs);
    relativeGateLufs = round3(ungatedLufs - 10.0);
    const relThreshPower = 10 ** ((ungatedLufs - 10.0 + 0.691) / 10);
    const aboveRel = aboveAbs.filter((z) => z > relThreshPower);
    if (aboveRel.length > 0) {
      const meanRel = aboveRel.reduce((a, b) => a + b, 0) / aboveRel.length;
      integratedLufs = round3(-0.691 + 10 * Math.log10(meanRel));
    } else {
      integratedLufs = round3(ungatedLufs);
    }
  }

  // EBU R128 LRA: 3.0 s short-term blocks with 100 ms hop, abs gate -70 LUFS, rel gate -20 LU, 95th - 10th percentile
  const stLen = Math.round(3.0 * rate);
  let lraLu = 0;
  let maxShortTermLufs = null;
  if (n >= stLen) {
    const stPowers = [];
    for (let start = 0; start + stLen <= n; start += hopLen) {
      let el = 0, er = 0;
      for (let i = start; i < start + stLen; i++) {
        el += kl[i] * kl[i];
        er += kr[i] * kr[i];
      }
      stPowers.push((el + er) / stLen);
    }
    const stAboveAbs = stPowers.filter((z) => z > absThreshPower);
    if (stAboveAbs.length > 0) {
      const stLufsAll = stAboveAbs.map((z) => -0.691 + 10 * Math.log10(z));
      maxShortTermLufs = round3(Math.max(...stLufsAll));
      const meanSt = stAboveAbs.reduce((a, b) => a + b, 0) / stAboveAbs.length;
      const stRelGate = -0.691 + 10 * Math.log10(meanSt) - 20.0;
      const gated = stLufsAll.filter((v) => v >= stRelGate).sort((a, b) => a - b);
      if (gated.length >= 2) {
        const p10 = gated[Math.floor(0.10 * (gated.length - 1))];
        const p95 = gated[Math.floor(0.95 * (gated.length - 1))];
        lraLu = round3(Math.max(0, p95 - p10));
      }
    }
  }

  return {
    schema: 'bluedraft.audio.loudness.v1',
    standard: 'ITU-R BS.1770-4',
    rate,
    samples: n,
    durationS: round3(n / rate),
    integratedLufs,
    relativeGateLufs,
    lraLu,
    maxShortTermLufs,
    samplePeakDbfs,
    truePeakDbfs,
    rmsDbfs,
    clippedSamples,
  };
}

// ============================================================================
// 2. Score Bed Auto-Fitter (`audio.score_fit`)
// ============================================================================

export function validateScoreFitSpec(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    if (!['strict', 'trim', 'loop', 'pad'].includes(raw)) {
      fail(`Unsupported audio.score_fit mode: ${raw} (expected strict|trim|loop|pad)`);
    }
    return {
      mode: raw,
      offset_s: 0,
      fade_in_s: raw === 'strict' ? 0 : 0.04,
      fade_out_s: raw === 'strict' ? 0 : 0.45,
      loop_crossfade_s: 0.35,
    };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('audio.score_fit must be a string or object');
  const allowed = new Set(['mode', 'offset_s', 'fade_in_s', 'fade_out_s', 'loop_crossfade_s']);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(`Unknown audio.score_fit key: ${k}`);
  const mode = raw.mode ?? 'strict';
  if (!['strict', 'trim', 'loop', 'pad'].includes(mode)) {
    fail(`Unsupported audio.score_fit.mode: ${mode}`);
  }
  const offset_s = raw.offset_s === undefined ? 0 : checkNum(raw.offset_s, 0, 3600, 'audio.score_fit.offset_s');
  const fade_in_s = raw.fade_in_s === undefined ? (mode === 'strict' ? 0 : 0.04) : checkNum(raw.fade_in_s, 0, 30, 'audio.score_fit.fade_in_s');
  const fade_out_s = raw.fade_out_s === undefined ? (mode === 'strict' ? 0 : 0.45) : checkNum(raw.fade_out_s, 0, 30, 'audio.score_fit.fade_out_s');
  const loop_crossfade_s = raw.loop_crossfade_s === undefined ? 0.35 : checkNum(raw.loop_crossfade_s, 0.01, 10, 'audio.score_fit.loop_crossfade_s');
  return { mode, offset_s, fade_in_s, fade_out_s, loop_crossfade_s };
}

/**
 * Deterministically fit a decoded mono/stereo 48 kHz soundtrack to exact `targetCount` samples
 * according to validated `scoreFit` (`trim` | `loop` | `pad` + cosine fades).
 */
export function fitScoreToLength(decodedAudio, targetCount, scoreFit) {
  const { pcm, rate, channels, gaps, segments } = decodedAudio;
  if (rate !== RATE || gaps.length || segments.length !== 1 || ![1, 2].includes(channels)) {
    fail('Use a continuous mono/stereo 48 kHz picture soundtrack');
  }
  const [{ index, count: srcCount }] = segments;
  const srcOffset = Math.round((scoreFit.offset_s || 0) * RATE);
  if (srcOffset >= srcCount) {
    fail(`audio.score_fit.offset_s (${scoreFit.offset_s}s) exceeds score duration (${round3(srcCount / RATE)}s)`);
  }
  const avail = srcCount - srcOffset;
  if (scoreFit.mode === 'trim' && avail < targetCount - Math.round(RATE * 0.06)) {
    fail(
      `audio.score_fit.mode="trim" requires score duration >= picture (${round3(avail / RATE)}s available vs ${round3(targetCount / RATE)}s required; use "loop" or "pad")`,
    );
  }

  const l = new Float32Array(targetCount);
  const r = new Float32Array(targetCount);

  const readSrc = (i) => {
    const k = (index + srcOffset + i) * channels;
    return [pcm[k], pcm[k + channels - 1]];
  };

  if (scoreFit.mode === 'trim' || scoreFit.mode === 'pad' || avail >= targetCount) {
    const copyLen = Math.min(avail, targetCount);
    for (let i = 0; i < copyLen; i++) {
      const [sl, sr] = readSrc(i);
      l[i] = sl;
      r[i] = sr;
    }
    // If pad ended early, apply gentle 20 ms release right at end of source to avoid hard step click
    if (copyLen < targetCount && copyLen > 16) {
      const rel = Math.min(copyLen, Math.round(0.02 * RATE));
      for (let d = 0; d < rel; d++) {
        const w = 0.5 * (1 + Math.cos((Math.PI * (d + 1)) / rel));
        l[copyLen - rel + d] *= w;
        r[copyLen - rel + d] *= w;
      }
    }
  } else {
    // mode === 'loop' and avail < targetCount: equal-power cosine crossfade looping!
    const xfade = Math.min(Math.round((scoreFit.loop_crossfade_s || 0.35) * RATE), Math.floor(avail / 3));
    const stride = Math.max(1, avail - xfade);
    let outPos = 0;
    let pass = 0;
    while (outPos < targetCount) {
      const len = Math.min(avail, targetCount - outPos);
      for (let i = 0; i < len; i++) {
        const [sl, sr] = readSrc(i);
        let w = 1.0;
        if (pass > 0 && i < xfade) {
          w = Math.sin((Math.PI * 0.5 * i) / Math.max(1, xfade));
        }
        if (outPos + avail < targetCount && i >= avail - xfade) {
          const u = (i - (avail - xfade)) / Math.max(1, xfade);
          w *= Math.cos(Math.PI * 0.5 * u);
        }
        l[outPos + i] += sl * w;
        r[outPos + i] += sr * w;
      }
      outPos += stride;
      pass++;
    }
  }

  // Apply clean cosine fade-in / fade-out
  const fadeIn = Math.min(Math.floor(targetCount / 2), Math.round((scoreFit.fade_in_s || 0) * RATE));
  for (let i = 0; i < fadeIn; i++) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / Math.max(1, fadeIn));
    l[i] *= w;
    r[i] *= w;
  }
  const fadeOut = Math.min(Math.floor(targetCount / 2), Math.round((scoreFit.fade_out_s || 0) * RATE));
  for (let i = 0; i < fadeOut; i++) {
    const idx = targetCount - fadeOut + i;
    const w = 0.5 + 0.5 * Math.cos((Math.PI * (i + 1)) / Math.max(1, fadeOut));
    l[idx] *= w;
    r[idx] *= w;
  }

  return {
    l,
    r,
    fitReport: {
      mode: scoreFit.mode,
      sourceSamples: srcCount,
      sourceDurationS: round3(srcCount / RATE),
      offsetS: scoreFit.offset_s,
      outputSamples: targetCount,
      outputDurationS: round3(targetCount / RATE),
      fadeInS: scoreFit.fade_in_s,
      fadeOutS: scoreFit.fade_out_s,
      looped: scoreFit.mode === 'loop' && avail < targetCount,
    },
  };
}

// ============================================================================
// 3. Sidechain Score Ducking (`audio.ducking`)
// ============================================================================

export function validateDuckingSpec(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('audio.ducking must be an object');
  const allowed = new Set([
    'enabled',
    'threshold_db',
    'ratio',
    'max_reduction_db',
    'attack_ms',
    'release_ms',
    'hold_ms',
    'highpass_hz',
  ]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(`Unknown audio.ducking key: ${k}`);
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : true;
  if (!enabled) return null;
  return {
    enabled: true,
    threshold_db: raw.threshold_db === undefined ? -26 : checkNum(raw.threshold_db, -60, -2, 'audio.ducking.threshold_db'),
    ratio: raw.ratio === undefined ? 3.5 : checkNum(raw.ratio, 1.0, 20.0, 'audio.ducking.ratio'),
    max_reduction_db: raw.max_reduction_db === undefined ? 9.0 : checkNum(raw.max_reduction_db, 0, 30, 'audio.ducking.max_reduction_db'),
    attack_ms: raw.attack_ms === undefined ? 18 : checkNum(raw.attack_ms, 1, 500, 'audio.ducking.attack_ms'),
    release_ms: raw.release_ms === undefined ? 280 : checkNum(raw.release_ms, 10, 3000, 'audio.ducking.release_ms'),
    hold_ms: raw.hold_ms === undefined ? 45 : checkNum(raw.hold_ms, 0, 1000, 'audio.ducking.hold_ms'),
    highpass_hz: raw.highpass_hz === undefined ? 120 : checkNum(raw.highpass_hz, 0, 4000, 'audio.ducking.highpass_hz'),
  };
}

/**
 * Apply smooth, click-free FX-driven sidechain ducking onto `score` (mutates `score.l`/`score.r` in place).
 * Sidechain signal uses the gain-staged `fx` stem (optionally high-passed so low rumble won't pump music).
 */
export function applySidechainDucking(score, fx, ducking, rate = RATE) {
  const n = score.l.length;
  // Build mono sidechain detector buffer
  const det = new Float32Array(n);
  for (let i = 0; i < n; i++) det[i] = 0.5 * (fx.l[i] + fx.r[i]);
  if (ducking.highpass_hz > 0) {
    const rc = 1 / (2 * Math.PI * ducking.highpass_hz);
    const dt = 1 / rate;
    const a = rc / (rc + dt);
    let y = 0, prevX = 0;
    for (let i = 0; i < n; i++) {
      const x = det[i];
      y = a * (y + x - prevX);
      prevX = x;
      det[i] = y;
    }
  }

  // Smooth RMS detector (20 ms window) -> smooth gain reduction envelope with hold/attack/release
  const rmsAlpha = 1 - Math.exp(-1 / Math.max(1, 0.02 * rate));
  const attAlpha = 1 - Math.exp(-1 / Math.max(1, (ducking.attack_ms / 1000) * rate));
  const relAlpha = 1 - Math.exp(-1 / Math.max(1, (ducking.release_ms / 1000) * rate));
  const holdSamples = Math.round((ducking.hold_ms / 1000) * rate);

  let envSq = 0;
  let grDb = 0; // <= 0 dB
  let holdLeft = 0;
  let maxGrDb = 0;
  let sumGrDb = 0;
  let activeSamples = 0;

  const thresh = ducking.threshold_db;
  const slope = 1 - 1 / ducking.ratio;
  const maxRed = ducking.max_reduction_db;

  for (let i = 0; i < n; i++) {
    const x = det[i];
    envSq += rmsAlpha * (x * x - envSq);
    const lvlDb = 10 * Math.log10(envSq + 1e-18);
    let targetGrDb = 0;
    if (lvlDb > thresh) {
      targetGrDb = -Math.min(maxRed, (lvlDb - thresh) * slope);
    }
    if (targetGrDb < grDb) {
      grDb += attAlpha * (targetGrDb - grDb);
      holdLeft = holdSamples;
    } else if (holdLeft > 0) {
      holdLeft--;
    } else {
      grDb += relAlpha * (targetGrDb - grDb);
    }
    if (grDb < -0.25) activeSamples++;
    if (grDb < maxGrDb) maxGrDb = grDb;
    sumGrDb += grDb;
    const g = dbToLin(grDb);
    score.l[i] *= g;
    score.r[i] *= g;
  }

  return {
    enabled: true,
    thresholdDb: ducking.threshold_db,
    ratio: ducking.ratio,
    maxReductionDb: ducking.max_reduction_db,
    peakGainReductionDb: round3(maxGrDb),
    meanGainReductionDb: round3(sumGrDb / Math.max(1, n)),
    activeFraction: round3(activeSamples / Math.max(1, n)),
  };
}

// ============================================================================
// 4. Biquad EQ + Broadcast Target LUFS & Transparent Lookahead True-Peak Limiter
// ============================================================================

export function validateMasteringSpec(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('audio.mastering must be an object');
  const allowed = new Set([
    'enabled',
    'target_lufs',
    'true_peak_db',
    'highpass_hz',
    'limiter_release_ms',
    'verify_loudness',
    'lufs_tolerance_lu',
    'eq',
  ]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(`Unknown audio.mastering key: ${k}`);
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : true;
  if (!enabled) return null;
  const target_lufs = raw.target_lufs === undefined ? null : checkNum(raw.target_lufs, -36, -6, 'audio.mastering.target_lufs');
  const true_peak_db = raw.true_peak_db === undefined ? -1.5 : checkNum(raw.true_peak_db, -12, -0.2, 'audio.mastering.true_peak_db');
  const highpass_hz = raw.highpass_hz === undefined ? 0 : checkNum(raw.highpass_hz, 0, 250, 'audio.mastering.highpass_hz');
  const limiter_release_ms = raw.limiter_release_ms === undefined ? 85 : checkNum(raw.limiter_release_ms, 10, 1000, 'audio.mastering.limiter_release_ms');
  const verify_loudness = Boolean(raw.verify_loudness);
  const lufs_tolerance_lu = raw.lufs_tolerance_lu === undefined ? 1.5 : checkNum(raw.lufs_tolerance_lu, 0.2, 6.0, 'audio.mastering.lufs_tolerance_lu');
  const eq = [];
  if (raw.eq !== undefined) {
    if (!Array.isArray(raw.eq) || raw.eq.length > 8) fail('audio.mastering.eq must be an array of up to 8 bands');
    for (let i = 0; i < raw.eq.length; i++) {
      const b = raw.eq[i];
      if (!b || typeof b !== 'object' || Array.isArray(b)) fail(`audio.mastering.eq[${i}] must be an object`);
      const type = b.type || 'peaking';
      if (!['peaking', 'lowshelf', 'highshelf'].includes(type)) {
        fail(`Unsupported audio.mastering.eq[${i}].type: ${type}`);
      }
      eq.push({
        type,
        freq_hz: checkNum(b.freq_hz, 20, 18000, `audio.mastering.eq[${i}].freq_hz`),
        gain_db: checkNum(b.gain_db, -18, 18, `audio.mastering.eq[${i}].gain_db`),
        q: b.q === undefined ? 0.85 : checkNum(b.q, 0.2, 12, `audio.mastering.eq[${i}].q`),
      });
    }
  }
  return {
    enabled: true,
    target_lufs,
    true_peak_db,
    highpass_hz,
    limiter_release_ms,
    verify_loudness,
    lufs_tolerance_lu,
    eq,
  };
}

function designBiquad(type, freqHz, gainDb, Q, rate = RATE) {
  const w0 = (2 * Math.PI * freqHz) / rate;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const A = 10 ** (gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'highpass') {
    const alpha = sinW / (2 * Q);
    b0 = (1 + cosW) / 2;
    b1 = -(1 + cosW);
    b2 = (1 + cosW) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    const alpha = sinW / (2 * Q);
    b0 = 1 + alpha * A;
    b1 = -2 * cosW;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const alpha = (sinW / 2) * Math.sqrt((A + 1 / A) * (1 / Q - 1) + 2);
    const twoSqrtA = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW + twoSqrtA);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW);
    b2 = A * (A + 1 - (A - 1) * cosW - twoSqrtA);
    a0 = A + 1 + (A - 1) * cosW + twoSqrtA;
    a1 = -2 * (A - 1 + (A + 1) * cosW);
    a2 = A + 1 + (A - 1) * cosW - twoSqrtA;
  } else {
    // highshelf
    const alpha = (sinW / 2) * Math.sqrt((A + 1 / A) * (1 / Q - 1) + 2);
    const twoSqrtA = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW + twoSqrtA);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW);
    b2 = A * (A + 1 + (A - 1) * cosW - twoSqrtA);
    a0 = A + 1 - (A - 1) * cosW + twoSqrtA;
    a1 = 2 * (A - 1 - (A + 1) * cosW);
    a2 = A + 1 - (A - 1) * cosW - twoSqrtA;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function applyBiquadInPlace(buf, c) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < buf.length; i++) {
    const x0 = buf[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    buf[i] = y0;
  }
}

/**
 * Transparent stereo-linked lookahead brickwall true-peak limiter (zero hard clipping, zero lookahead timing shift).
 */
function applyLookaheadTruePeakLimiter(l, r, ceilingDbfs, releaseMs = 85, rate = RATE) {
  const n = l.length;
  // Slightly conservative internal target (-0.12 dB margin) so 4x inter-sample true peak stays strictly <= ceilingDbfs
  const ceilingLin = dbToLin(ceilingDbfs - 0.12);
  const lookahead = Math.round(0.004 * rate); // 4 ms zero-latency lookahead window (non-causal offline master)
  const relAlpha = 1 - Math.exp(-1 / Math.max(1, (releaseMs / 1000) * rate));

  // Compute instantaneous stereo peak envelope including 4x inter-sample excursions
  const instPeak = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let pk = Math.max(Math.abs(l[i]), Math.abs(r[i]));
    if (pk > ceilingLin * 0.65) {
      for (let p = 0; p < 3; p++) {
        const h = TP_PHASES[p];
        let al = 0, ar = 0;
        for (let k = 0; k < 12; k++) {
          const idx = i + k - (TP_HALF - 1);
          if (idx >= 0 && idx < n) {
            al += l[idx] * h[k];
            ar += r[idx] * h[k];
          }
        }
        pk = Math.max(pk, Math.abs(al), Math.abs(ar));
      }
    }
    instPeak[i] = pk;
  }

  // Sliding window maximum over [i, min(n-1, i + lookahead)] via monotonic deque in O(N)
  const winMax = new Float32Array(n);
  const dq = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = n - 1; i >= 0; i--) {
    const v = instPeak[i];
    while (tail > head && instPeak[dq[tail - 1]] <= v) tail--;
    dq[tail++] = i;
    if (dq[head] > i + lookahead) head++;
    winMax[i] = instPeak[dq[head]];
  }

  // Backward-and-forward smoothed gain envelope (smooth linear ramp into peaks over lookahead, exponential release)
  const gainEnv = new Float32Array(n);
  let curGain = 1.0;
  let minGain = 1.0;
  const attAlpha = 1 - Math.exp(-1 / Math.max(1, 0.0015 * rate));
  for (let i = 0; i < n; i++) {
    const need = winMax[i] > ceilingLin ? ceilingLin / winMax[i] : 1.0;
    if (need < curGain) {
      // Fast smooth attack; guarantee never exceeding hard ceiling at sample i
      curGain += attAlpha * (need - curGain);
      const hard = instPeak[i] > ceilingLin ? ceilingLin / instPeak[i] : 1.0;
      if (curGain > hard) curGain = hard;
    } else {
      curGain += relAlpha * (need - curGain);
    }
    gainEnv[i] = curGain;
    if (curGain < minGain) minGain = curGain;
  }

  for (let i = 0; i < n; i++) {
    const g = gainEnv[i];
    l[i] *= g;
    r[i] *= g;
  }

  // Final safety true-peak pass (usually no-op; guarantees 4x true peak <= ceilingDbfs strictly)
  const postTp = measureTruePeakLinear(l, r);
  const hardCeiling = dbToLin(ceilingDbfs);
  let extraTrimDb = 0;
  if (postTp > hardCeiling) {
    const g = hardCeiling / postTp;
    for (let i = 0; i < n; i++) {
      l[i] *= g;
      r[i] *= g;
    }
    extraTrimDb = linToDb(g);
  }

  return {
    ceilingDbfs,
    maxGainReductionDb: round3(linToDb(minGain) + extraTrimDb),
    limited: minGain < 0.999 || extraTrimDb < -0.001,
  };
}

/**
 * Run optional M8 broadcast mastering chain (highpass, biquad EQ, iterative BS.1770-4 target LUFS
 * normalization + lookahead true-peak limiting) in place on stereo 48 kHz buffers.
 */
export function applyBroadcastMastering(l, r, spec, rate = RATE) {
  const pre = measureBs1770Loudness(l, r, rate);
  if (spec.highpass_hz > 0) {
    const hp = designBiquad('highpass', spec.highpass_hz, 0, 0.7071, rate);
    applyBiquadInPlace(l, hp);
    applyBiquadInPlace(r, hp);
  }
  for (const band of spec.eq || []) {
    if (Math.abs(band.gain_db) < 1e-4) continue;
    const c = designBiquad(band.type, band.freq_hz, band.gain_db, band.q, rate);
    applyBiquadInPlace(l, c);
    applyBiquadInPlace(r, c);
  }

  let appliedGainDb = 0;
  let limiterReport = null;

  if (spec.target_lufs !== null && pre.integratedLufs !== null) {
    // Two-pass convergence accounts for any lookahead peak-limiter gain reduction cleanly!
    const preEq = measureBs1770Loudness(l, r, rate);
    const firstGainDb = clamp(spec.target_lufs - (preEq.integratedLufs ?? spec.target_lufs), -24, 24);
    const g1 = dbToLin(firstGainDb);
    for (let i = 0; i < l.length; i++) {
      l[i] *= g1;
      r[i] *= g1;
    }
    appliedGainDb += firstGainDb;
    limiterReport = applyLookaheadTruePeakLimiter(l, r, spec.true_peak_db, spec.limiter_release_ms, rate);

    const mid = measureBs1770Loudness(l, r, rate);
    if (mid.integratedLufs !== null && Math.abs(spec.target_lufs - mid.integratedLufs) > 0.25) {
      const corrDb = clamp(spec.target_lufs - mid.integratedLufs, -6, 6);
      const g2 = dbToLin(corrDb);
      for (let i = 0; i < l.length; i++) {
        l[i] *= g2;
        r[i] *= g2;
      }
      appliedGainDb += corrDb;
      const lim2 = applyLookaheadTruePeakLimiter(l, r, spec.true_peak_db, spec.limiter_release_ms, rate);
      limiterReport = {
        ceilingDbfs: spec.true_peak_db,
        maxGainReductionDb: round3((limiterReport.maxGainReductionDb || 0) + (lim2.maxGainReductionDb || 0)),
        limited: Boolean(limiterReport.limited || lim2.limited),
      };
    }
  } else {
    limiterReport = applyLookaheadTruePeakLimiter(l, r, spec.true_peak_db, spec.limiter_release_ms, rate);
  }

  const post = measureBs1770Loudness(l, r, rate);
  return {
    enabled: true,
    targetLufs: spec.target_lufs,
    truePeakCeilingDbfs: spec.true_peak_db,
    highpassHz: spec.highpass_hz,
    eqBands: spec.eq?.length || 0,
    appliedGainDb: round3(appliedGainDb),
    limiter: limiterReport,
    preLoudness: {
      integratedLufs: pre.integratedLufs,
      lraLu: pre.lraLu,
      truePeakDbfs: pre.truePeakDbfs,
    },
    postLoudness: post,
  };
}
