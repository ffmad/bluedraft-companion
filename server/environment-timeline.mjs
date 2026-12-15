import { shaderCatalog } from "../packages/design-brain/shaders.mjs";
import * as T from "three";
import { applyDrive, rideCamera } from "../src/environment/rig.ts";
import { environmentLight } from "../src/environment/handoff.ts";
import { vehiclePose, walls, obstruction, obstacle, rect, extension } from "../src/environment/navigation.ts";
import { crosses } from "../src/environment/flight.ts";

function check(v, msg) {
  if (!v) throw Error(msg);
}
function integer(x, min, max, key) {
  check(Number.isSafeInteger(x) && x >= min && x <= max, "Invalid " + key);
  return x;
}
const vec = (a) => new T.Vector3().fromArray(a);

// Keyframes use absolute seconds. Hold the first and last value outside coverage.
export function channel(keys, width, name, valid = () => true) {
  check(Array.isArray(keys) && keys.length > 0, "Missing keys for " + name);
  let last = -1;
  for (const k of keys) {
    check(
      Array.isArray(k) &&
        k.length === width + 1 &&
        k.every(Number.isFinite) &&
        k[0] >= 0 &&
        k[0] > last &&
        valid(k),
      "Invalid or unordered " + name + " keys",
    );
    last = k[0];
  }
  return (t) => {
    let lo = 0,
      hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid][0] <= t) lo = mid + 1;
      else hi = mid;
    }
    const a = keys[Math.max(0, lo - 1)],
      b = keys[Math.min(keys.length - 1, lo)];
    const f = a === b ? 0 : (t - a[0]) / (b[0] - a[0]);
    return a.slice(1).map((n, j) => n + (b[j + 1] - n) * f);
  };
}
function sampleClip(m) {
  check(
    !m.unsupported && m.clip?.tracks?.length > 0,
    "Animated placement needs rigid position or rotation tracks",
  );
  const tracks = m.clip.tracks.map((k) => {
    const Q = k.property === "quaternion";
    const Type = Q ? T.QuaternionKeyframeTrack : T.VectorKeyframeTrack;
    const track = new Type(k.name, k.times, k.values, k.step ? T.InterpolateDiscrete : T.InterpolateLinear);
    check(track.validate() && track.getValueSize() === (Q ? 4 : 3), "Invalid animation " + k.name);
    return { ...k, prop: Q ? "rotation" : "translation", read: track.createInterpolant() };
  });
  return (progress) => {
    const out = Object.create(null);
    let opening = progress;
    for (const k of tracks) {
      const p = (out[k.name] ??= { translation: k.position, rotation: k.rotation });
      p[k.prop] = Array.from(k.read.evaluate(progress * m.clip.duration));
      // Timing is not displacement. A delayed or eased translating leaf can
      // still be shut at a nonzero clip time. Use the least open leaf.
      if (k.prop === "translation") {
        const start = vec(k.values),
          delta = vec(k.values.slice(-3)).sub(start);
        if (delta.lengthSq() > 1e-10)
          opening = Math.min(
            opening,
            Math.max(0, vec(p.translation).sub(start).dot(delta) / delta.lengthSq()),
          );
      }
    }
    return { pivots: out, opening };
  };
}
export function timeline(doc, field, set, plan) {
  check(
    set.motionVersion === 1 && set.up === "+Y" && set.units === "m",
    "Re-export the set with motion data before planning a shot",
  );
  if (plan.shaders !== undefined) {
    const spec = plan.shaders;
    check(plan.air && spec && typeof spec === "object" && !Array.isArray(spec), "Shader overrides require air and a settings object");
    check(spec.enabled === undefined || typeof spec.enabled === "boolean", "Expected boolean shaders.enabled");
    check(Object.keys(spec).every(k=>k==="enabled"||k==="gains"), "Unknown shader setting");
    if (spec.gains !== undefined) {
      check(spec.gains && typeof spec.gains === "object" && !Array.isArray(spec.gains), "Invalid shader gains");
      for (const [id,gain] of Object.entries(spec.gains)) {
        check(shaderCatalog.some(s => s.domain === "air" && s.id === id) && Number.isFinite(gain) && gain>=0 && gain<=1, "Invalid air shader gain " + id);
      }
    }
  }
  check(plan.version === 1, "Expected shot plan version 1");
  const fps = integer(plan.fps, 1, 120, "fps"),
    count = integer(plan.frames, 1, 20000, "frames");
  const size = plan.size ?? [1280, 720];
  check(
    Array.isArray(size) && size.length === 2 && size.every((n) => integer(n, 32, 8192, "size") % 2 === 0),
    "Expected an even frame size",
  );
  const clock = plan.clock_s ?? set.weatherSeconds ?? 0;
  check(Number.isFinite(clock) && clock >= 0, "Invalid clock");
  const taa = integer(plan.taa ?? 4, 1, 32, "taa"),
    shadow_samples = integer(plan.shadow_samples ?? 8, 1, 16, "shadow_samples");
  check(plan.strict === undefined || typeof plan.strict === "boolean", "Expected boolean strict");
  for (const key of ["low_noise", "all_light_shadows", "paired_shadows", "air"]) {
    check(plan[key] === undefined || typeof plan[key] === "boolean", "Expected boolean " + key);
  }
  if (plan.near_shadow_samples !== undefined) {
    check(plan.paired_shadows, "near_shadow_samples requires paired_shadows");
    integer(plan.near_shadow_samples, 1, 16, "near_shadow_samples");
  }
  if (plan.paired_shadows)
    check(
      plan.low_noise && !plan.all_light_shadows && taa >= 2,
      "paired_shadows requires low_noise, taa >= 2 and no all_light_shadows",
    );
  if (plan.mask_actors !== undefined)
    check(
      Array.isArray(plan.mask_actors) &&
        plan.mask_actors.length > 0 &&
        plan.mask_actors.every((id) => set.poses.some((p) => p.id === id)),
      "Unknown mask actor",
    );
  if (plan.bloom !== undefined)
    check(Number.isFinite(plan.bloom) && plan.bloom >= 0 && plan.bloom <= 1, "Invalid bloom");
  if (plan.surface_detail !== undefined)
    check(
      plan.air &&
        Number.isFinite(plan.surface_detail) &&
        plan.surface_detail >= 0 &&
        plan.surface_detail <= 1,
      "Expected air and surface_detail between zero and one",
    );
  if (plan.weather) {
    check(plan.air && typeof plan.weather === "object", "Weather overrides need an air pass");
    for (const [key, value] of Object.entries(plan.weather)) {
      check(
        ["precipitation", "fog", "mist", "wind"].includes(key) &&
          Number.isFinite(value) &&
          value >= 0 &&
          value <= 1,
        "Invalid atmospheric override " + key,
      );
    }
  }
  if (plan.light_weights !== undefined) {
    const available = new Set([...set.lights.map((l) => l.id), "sky_key"]);
    check(
      plan.light_weights && typeof plan.light_weights === "object" && !Array.isArray(plan.light_weights),
      "Expected a light table",
    );
    for (const [name, v] of Object.entries(plan.light_weights))
      check(available.has(name) && Number.isFinite(v) && v >= 0, "Invalid weight for " + name);
  }
  const { sun, haze, ev, back } = environmentLight(doc, !!set.sky);
  const mount = {
    cmd: "mount",
    up: "+Y",
    layers: set.layers.map((file) => {
      check(["site.glb", "actors.glb"].includes(file), "Unsupported layer");
      return { id: file.slice(0, -4), model: file, static: false };
    }),
    env: { source: set.sky ? "sky.hdr" : "arch_overcast", ev, bg_ev: back },
    keep_imported_lights: true,
    light_mounts: Object.fromEntries(set.lights.filter((l) => l.mount).map((l) => [l.id, l.mount])),
  };
  const cfgs = doc.stage.objects;
  const locate = (id) => {
    const cfg = cfgs.find((x) => x.id === id),
      root = set.poses.find((x) => x.id === id);
    check(cfg && root?.motion, "Missing placement " + id);
    return { cfg, root, m: root.motion };
  };
  const rig = plan.travel && locate(plan.travel.actor);
  let route, station, model;
  if (rig) {
    const { cfg, root, m } = rig;
    const index = doc.paths.findIndex((p) => p.id === cfg.ride?.path);
    route = field.routes[index];
    check(
      route &&
        Number.isFinite(root.station) &&
        cfg.ride.diameter > 0 &&
        cfg.ride.axles.length === m.axles.length,
      "Missing ride, path or axles",
    );
    const start = (m.size[2] * cfg.scale) / 2 + 0.76,
      end = route.length + extension(doc, route) - start;
    station = channel(plan.travel.keys, 1, "travel", (k) => k[1] >= start && k[1] <= end);
    model = {
      cfg,
      group: new T.Group(),
      size: vec(m.size),
      axles: m.axles.map((a) => {
        const pivot = new T.Object3D();
        pivot.name = a.name;
        pivot.position.fromArray(a.position);
        return { pivot, offset: vec(a.position), base: new T.Quaternion().fromArray(a.rotation) };
      }),
    };
    model.group.scale.setScalar(cfg.scale);
  }
  const clips = Object.entries(plan.clips ?? {}).map(([id, keys]) => {
    const c = locate(id);
    check(id !== rig?.cfg.id, "One transform driver per actor");
    return { ...c, read: sampleClip(c.m), value: channel(keys, 1, id, (k) => k[1] >= 0 && k[1] <= 1) };
  });
  const fixed = walls(doc, field);
  for (const p of set.poses) {
    if (p.id === rig?.cfg.id || clips.some((c) => c.cfg.id === p.id)) continue;
    const { cfg, m } = locate(p.id);
    fixed.push(...obstacle(cfg, m.box, p.pose ?? 0));
  }
  const seat = plan.camera?.seat;
  // Add local edits to an unchanged base path. Avoid introducing tiny
  // interpolation differences outside the edited interval.
  const offsets = plan.camera?.offsets !== undefined && channel(plan.camera.offsets, 7, "camera offsets");
  const cam = plan.camera?.keys && channel(plan.camera.keys, 7, "camera", (k) => k[7] > 0 && k[7] < 175);
  check(!plan.camera || Boolean(cam) !== Boolean(seat), "Choose camera keys or a seat");
  if (seat) check(rig && ["cab", "chase", "side"].includes(seat), "Seat requires a ride");
  const look = seat && channel(plan.camera.look ?? [[0, 0, 0]], 2, "yaw/pitch");
  let lastEye,
    checks = 0;
  const frames = [];
  const cutTimes = [
    ...new Set(
      [
        ...(plan.travel?.keys ?? []),
        ...Object.values(plan.clips ?? {}).flat(),
        ...(plan.camera?.keys ?? []),
        ...(plan.camera?.offsets ?? []),
        ...(plan.camera?.look ?? []),
      ].map((k) => k[0]),
    ),
  ].sort((a, b) => a - b);
  let spin = rig?.m.spin || 0,
    prior = rig?.root.station;
  const times = Array.from({ length: count }, (_, i) => i / fps);
  // Include all keys, even between output times. Sweep distance rather than
  // trusting a sparse set of rendered endpoints to catch an obstruction.
  const knots = [...new Set([...times, ...cutTimes.filter((t) => t <= times.at(-1))])].sort((a, b) => a - b);
  const frameAt = new Map(times.map((t, i) => [t, i]));
  let prev = 0;
  for (const knot of knots) {
    const distance = rig ? Math.abs(station(knot)[0] - station(prev)[0]) : 0;
    const steps = Math.max(1, Math.ceil(distance / 0.16), Math.ceil((knot - prev) * 30 - 1e-7));
    check(steps <= 100000, "Travel interval too large");
    for (let j = 1; j <= steps; j++) {
      const t = j === steps ? knot : prev + ((knot - prev) * j) / steps,
        frame = frameAt.get(t);
      const actors = Object.create(null),
        blocks = [...fixed];
      for (const c of clips) {
        const { pivots, opening } = c.read(c.value(t)[0]),
          { translation, rotation, scale } = c.root;
        actors[c.cfg.id] = { translation, rotation, scale, pivots };
        blocks.push(...obstacle(c.cfg, c.m.box, opening));
      }
      let pose, s, subject;
      if (rig) {
        const { cfg, m } = rig;
        s = station(t)[0];
        pose = vehiclePose(doc, field, route, cfg, s);
        const { x, y, z, yaw } = pose,
          k = cfg.scale;
        subject = rect(
          [x, y + (cfg.center ? 0 : m.minY * k), z],
          yaw,
          m.size[0] * k,
          m.size[2] * k,
          m.size[1] * k,
          cfg.label,
          cfg.center ? 0 : m.center[0] * k,
          cfg.center ? 0 : m.center[2] * k,
        );
        const hit = obstruction(doc, field, subject, blocks);
        check(!hit, "Blocked at " + t.toFixed(3) + " s by " + hit);
        spin += ((s - prior) * (checks ? Math.hypot(1, pose.grade) : 1)) / (cfg.ride.diameter * 0.5 * k);
        prior = s;
        applyDrive(model, doc, field, pose, spin);
        const pivots = Object.fromEntries(
          model.axles.map(({ pivot: p }) => [
            p.name,
            { translation: p.position.toArray(), rotation: p.quaternion.toArray() },
          ]),
        );
        actors[cfg.id] = {
          translation: model.group.position.toArray(),
          rotation: model.group.quaternion.toArray(),
          scale: k,
          pivots,
        };
      }
      let { eye, target, fov } = set.camera;
      if (cam) {
        const v = cam(t);
        eye = v.slice(0, 3);
        target = v.slice(3, 6);
        fov = v[6];
      }
      if (seat) {
        const [yaw, pitch] = look(t),
          v = rideCamera(model, pose, seat, yaw, pitch, s, doc, route, field);
        eye = v.pos.toArray();
        target = v.target.toArray();
        fov = seat === "cab" ? 69 : 54;
      }
      if (offsets) {
        const d = offsets(t);
        eye = eye.map((v, i) => v + d[i]);
        target = target.map((v, i) => v + d[i + 3]);
        fov += d[6];
        check(fov > 0 && fov < 175, "Invalid adjusted field of view");
      }
      check(vec(eye).distanceTo(vec(target)) > 0.001, "Coincident camera and target");
      if (subject && seat !== "cab") blocks.push(subject);
      const blocked = blocks.find((b) => crosses(lastEye ?? eye, eye, b, 0.035));
      check(!blocked, "Camera blocked at " + t.toFixed(3) + " s by " + blocked?.label);
      lastEye = eye;
      checks++;
      if (frame === undefined) continue;
      frames.push({
        cmd: "render",
        frame,
        clock_s: clock + t,
        seed: doc.terrain.seed,
        out: "frames/f" + String(frame).padStart(5, "0") + ".png",
        eye,
        target,
        fov,
        size,
        engine: "realtime",
        tone: "agx",
        auto_ev: false,
        ssilvb: true,
        ssr: false,
        bloom: plan.bloom ?? 0.071,
        mask_actors: plan.mask_actors,
        taa,
        shadow_samples,
        actors,
        sun,
        fog: plan.air ? undefined : haze,
        low_noise: plan.low_noise,
        all_light_shadows: plan.all_light_shadows,
        paired_shadows: plan.paired_shadows || undefined,
        near_shadow_samples: plan.near_shadow_samples,
        light_weights: plan.light_weights,
        strict: plan.strict ?? true,
      });
    }
    prev = knot;
  }
  check(frames.length === count, "Frame count mismatch");
  return { mount, frames, checks };
}
