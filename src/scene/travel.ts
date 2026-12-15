import { Spherical } from "three";
import {
  orbitOf,
  fromOrbit,
  angleDifference,
  type CameraPose,
  type Point,
} from "../../packages/viewer/cameraPath.ts";
import type { Reel, Shot } from "./timeline.ts";

const tau = 2 * Math.PI;
// Orbit coordinates keep the lens outside its subject. Work in log-distance
// and log-magnification so a long zoom has a uniform visual rate.
function components(c: CameraPose, eye = false) {
  const o = orbitOf(c);
  return [
    o.theta,
    o.phi,
    Math.log(Math.max(1e-8, o.radius)),
    Math.log(Math.tan((c.fov * Math.PI) / 360)),
    ...(eye ? c.eye : c.target),
  ];
}
function camera(v: number[], eye = false) {
  const result = fromOrbit(
    v.slice(4) as Point,
    new Spherical(Math.exp(v[2]), v[1], v[0]),
    (Math.atan(Math.exp(v[3])) * 360) / Math.PI,
  );
  if (eye)
    return { ...result, eye: result.target, target: result.target.map((v, i) => v + v - result.eye[i]) as Point };
  return result;
}
const angle = (a: number, b: number, turns: number) => angleDifference(a, b) + tau * turns;

// Non-uniform, monotone Hermite interpolation. A local extremum, hold,
// start, end or cut has zero velocity. The weighted harmonic slope at a
// shared key is identical from both sides even after retiming the shots.
function slope(d0: number, d1: number, h0: number, h1: number) {
  if (d0 * d1 <= 0) return 0;
  const a = 2 * h1 + h0,
    b = h1 + 2 * h0;
  return (a + b) / (a / d0 + b / d1);
}
export function glideSegment(shots: Shot[], i: number, eye = false) {
  const a = shots[i],
    b = shots[i + 1],
    pre = a.ease !== "cut" ? shots[i - 1] : undefined,
    post = shots[i + 2]?.ease !== "cut" ? shots[i + 2] : undefined;
  const x = components(a.camera, eye),
    y = components(b.camera, eye),
    l = pre ? components(pre.camera, eye) : x,
    r = post ? components(post.camera, eye) : y;
  if (pre) l[0] = x[0] - angle(l[0], x[0], a.turns);
  const theta = y[0];
  y[0] = x[0] + angle(x[0], theta, b.turns);
  if (post) r[0] = y[0] + angle(theta, r[0], post.turns);
  const h = b.frame - a.frame,
    h0 = pre ? a.frame - pre.frame : 1,
    h1 = post ? post.frame - b.frame : 1;
  const delta = y.map((v, k) => (v - x[k]) / h);
  const left = x.map((v, k) => h * slope((v - l[k]) / h0, delta[k], h0, h));
  const right = y.map((v, k) => h * slope(delta[k], (r[k] - v) / h1, h, h1));
  function channels(t: number) {
    const u = 1 - t;
    return x.map((v, k) => v + (y[k] - v) * t * t * (3 - 2 * t) + t * u * (u * left[k] - t * right[k]));
  }
  return {
    at(t: number) {
      if (t <= 0 || (b.ease === "cut" && t < 1)) return a.camera;
      if (t >= 1) return b.camera;
      return camera(channels(t), eye);
    },
    yaw(t: number) {
      return channels(t)[0] - x[0];
    },
  };
}

/** Symmetric low-pass over time, rather than over irregularly spaced key
 * indices. Uses a symmetric window at endpoints, keeps endpoints and deliberate rests
 * exact, and never smooths across a cut or authored full revolution. */
export function steadyCamera(reel: Reel): Reel {
  const shots = [...reel.shots];
  let start = 0;
  const raw = shots.map((s) => components(s.camera, reel.eyeLevel));
  function steady(first: number, last: number) {
    if (last <= first + 1) return;
    const values = raw.slice(first, last + 1).map((s) => [...s]);
    const times = shots.slice(first, last + 1).map((k) => k.frame);
    for (let i = 1; i < values.length; i++)
      values[i][0] = values[i - 1][0] + angleDifference(values[i - 1][0], values[i][0]);
    function at(t: number) {
      let i = 1;
      while (i < times.length - 1 && t > times[i]) i++;
      const u = (t - times[i - 1]) / (times[i] - times[i - 1]);
      return values[i - 1].map((v, j) => v + u * (values[i][j] - v));
    }
    for (let i = 1; i < values.length - 1; i++) {
      const t = times[i],
        w = Math.min(10, t - times[0], times[times.length - 1] - t);
      if (w <= 0) continue;
      const v = [...values[i]];
      let sum = 1;
      for (let k = 1; k <= w; k++) {
        const weight = Math.exp(-0.5 * (k / 3.2) ** 2);
        const l = at(t - k),
          r = at(t + k);
        for (let j = 0; j < v.length; j++) v[j] += weight * (l[j] + r[j]);
        sum += 2 * weight;
      }
      const out = v.map((x) => x / sum);
      // Do not turn an extreme whip pan into a backwards orbit.
      if (Math.abs(out[0] - values[i][0]) < 0.45)
        shots[i + first] = { ...shots[i + first], camera: camera(out, reel.eyeLevel) };
    }
  }
  for (let i = 1; i < shots.length; i++) {
    if (
      shots[i].ease === "cut" ||
      shots[i].turns ||
      raw[i].every((v, k) => Math.abs(v - raw[i - 1][k]) < 1e-7) ||
      Math.abs(angleDifference(raw[i - 1][0], raw[i][0])) > 2
    ) {
      steady(start, i - 1);
      start = i;
    }
  }
  steady(start, shots.length - 1);
  return { ...reel, shots, glide: true };
}
