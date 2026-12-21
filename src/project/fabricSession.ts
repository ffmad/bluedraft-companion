import {validResponse,type Response as WebResponse} from "../../packages/simulation/loadStudy.ts";
import { BagMotion } from "../../packages/simulation/tilt.ts";
import { Matrix4, Mesh, Object3D, Quaternion, Vector3 as V, Box3, Raycaster, Plane, Vector2 } from "three";
import type { PerspectiveCamera, Intersection } from "three";
import type { Mount } from "../../packages/simulation/hanging.ts";
import {
  bindPin,
  bindWebbing,
  nearestFace,
  surfaceFrame,
  applyWorld,
  type FacePoint,
} from "../../packages/simulation/webbing.ts";
import { Pocket, interior, type StoredItem } from "../../packages/simulation/contents.ts";
import { garment } from "../../packages/simulation/pattern.ts";
import { bindHarness } from "../../packages/simulation/harness.ts";
import { openPattern } from "../../packages/simulation/closure.ts";
import { commonLoop } from "../../packages/simulation/loop.ts";
import { PanelCloth, panelMeshes } from "../../packages/simulation/panel.ts";
import { AnimationClip, AnimationMixer, LoopOnce } from "three";
import { stepSeconds } from "../../packages/simulation/ribbon.ts";
import type R from "@dimforge/rapier3d-compat";

export type SurfacePlacement = { part: number; feature: FacePoint; offset: number[] };
export type SurfacePlacements = Record<string, SurfacePlacement>;
type Pin = {
  id: string;
  node: Object3D;
  rest: Matrix4;
  local: V;
  radius: number;
  gap: number;
  binding?: ReturnType<typeof bindPin>;
  mesh?: Mesh;
  feature?: FacePoint;
};
type Part = { mesh: Mesh };
type Host = { webResponses?:ReadonlyMap<number,WebResponse>; root: Object3D; parts: Part[]; motions?: { track?: AnimationClip }[] };
type Actor = { id: string; node: Object3D; size: V };
type Held = {
  point: V;
  plane: Plane;
  id: number;
  start: Vector2;
  pendant?: string;
  pin?: Pin;
  panel?: boolean;
  previous?: SurfacePlacement;
  moved?: boolean;
};

function hitFace(hit: Intersection): FacePoint | undefined {
  if (hit.faceIndex == null || !hit.barycoord) return;
  return { triangle: hit.faceIndex, weights: hit.barycoord.toArray() };
}
export function makeFabricSession(
  _rapier: typeof R | undefined,
  host: Host,
  actors: Actor[],
  mounts: Mount[],
  places: SurfacePlacements,
  adapter?: Object3D,
  reduced = false,
) {
  host.root.updateWorldMatrix(true, true);
  const pattern = host.motions?.some((m) => m.track && /^open\b/i.test(m.track.name)) ? undefined : garment(host.root);
  const closure = pattern && openPattern(pattern);
  const sewn = pattern && bindHarness(pattern);
  const web = sewn ?? bindWebbing(host.root, true);
  const strip = web?.strip;
  const isHandle = web?.isHandle ?? (() => false);
  const shell = panelMeshes(host.root, isHandle);
  const straps = sewn?.strips ?? (strip ? [strip] : []);
  // Profiles are host-selected for this construction only. Never load
  // settings from arbitrary model extras, a similar name, or a sibling bag.
  straps.forEach((belt,index)=>{
    const profile=host.webResponses?.get(index);
    if(profile&&validResponse(profile))belt.setResponse(profile);
  });
  const reaction = sewn?.reaction ?? strip?.reaction ?? new V();
  const acceleration = sewn?.acceleration ?? strip?.acceleration ?? new V();
  let grip = strip;
  const gather = closure?.kind === "drawstring" ? closure.seamShift : undefined;
  const feltGravity = new V();
  const stepStraps = () => {
    feltGravity.copy(motion.gravity).sub(motion.acceleration);
    if (gather) sewn?.sew(progress, gather);
    if (sewn) sewn.step(feltGravity);
    else strip?.step(feltGravity);
  };
  const release = () => {
    for (const b of straps) b.release();
  };
  if (
    !pattern &&
    !web &&
    !shell.some(
      (m) => m.userData.flexible === "panel" || [m.material].flat().some((t) => /^textile_(cloth|print)$/.test(t.name)),
    )
  )
    return;
  const panel = shell.length ? new PanelCloth(shell, pattern ? undefined : strip?.floor) : undefined;
  const body = [...shell, ...(web?.body.filter(isHandle) ?? [])].filter(
    (m) => ![m.material].flat().some((t) => /^(?:alloy_|vinyl_|rubber_)/.test(t.name)),
  );
  const rig = {
    strip,
    straps,
    closure,
    main: web?.main,
    body,
    panel,
    isHandle,
    portOffset(p: V) {
      const offset = panel?.offset(p) ?? (web && "portOffset" in web ? web.portOffset(p) : new V());
      return gather ? gather(p, offset, progress) : offset;
    },
    update() {
      web?.update();
      panel?.update();
      closure?.update();
    },
    dispose() {
      web?.dispose();
      panel?.dispose();
      closure?.dispose();
    },
  };
  rig.update();
  // Sample only the authored closure tracks. The same clip may contain
  // baked swings and handle animation which would overwrite live state.
  const clip = host.motions?.map((m) => m.track).find((c) => c && /^open\b/i.test(c.name));
  const tracks = clip?.tracks.filter((t) =>
    /\.morphTargetInfluences$|^(slider|pull)\.(position|quaternion)$/.test(t.name),
  );
  const mixer = tracks?.length ? new AnimationMixer(host.root) : undefined;
  let progress = 0,
    goal = 0,
    end = 0;
  if (mixer && clip && tracks) {
    const track = tracks.find((t) => t.name.endsWith(".morphTargetInfluences"));
    if (track) {
      const n = track.getValueSize();
      let peak = 0;
      for (let i = 0; i < track.times.length; i++) {
        const v = track.values[i * n + n - 1];
        if (v > peak) {
          peak = v;
          end = track.times[i];
        }
      }
    }
    const action = mixer.clipAction(new AnimationClip("Closure", clip.duration, tracks));
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
  }
  const poseClosure = (value: number) => {
    mixer?.setTime(value * end);
    closure?.set(value);
  };
  const chain = commonLoop(host.root, mounts, shell, adapter, panel);
  if (chain && closure && (adapter || mounts.length)) {
    closure.set(1);
    panel?.update();
    chain.captureOpening();
    closure.set(0);
    panel?.update();
  }
  const zero = new V();
  const trunk = shell
    .filter((m) => /^body(?:_|$)/.test(m.name))
    .reduce((box, m) => box.expandByObject(m, true), new Box3());
  const pocket =
    panel && (closure || end > 0)
      ? new Pocket(interior(closure || trunk.isEmpty() ? panel.bounds : trunk, closure?.aperture), reduced)
      : undefined;
  const motion = new BagMotion(panel?.bounds ?? new Box3().setFromObject(host.root), pocket?.space.front);
  const force = new V();
  let cutaway = false;
  // Transform just the held assembly for one draw. Keep scene actors which
  // have fallen (or were never attached) in the room frame.
  function renderHeld<T>(draw: () => T): T {
    if (!motion.angle && !motion.translation.lengthSq()) return draw();
    const saved: { node: Object3D; matrix: Matrix4; auto: boolean }[] = [];
    const onBag = new Set([host.root]);
    for (const b of pocket?.bodies ?? []) onBag.add(b.a.node);
    for (const p of pins) onBag.add(p.node);
    for (const b of chain?.items ?? []) for (const n of b.parts) onBag.add(n);
    try {
      for (const node of onBag) {
        let parent = node.parent;
        while (parent && !onBag.has(parent)) parent = parent.parent;
        if (parent) continue;
        node.updateWorldMatrix(true, false);
        saved.push({ node, matrix: node.matrix.clone(), auto: node.matrixAutoUpdate });
        node.matrixAutoUpdate = false;
        node.matrix.multiplyMatrices(motion.matrix, node.matrixWorld);
        if (node.parent) node.matrix.premultiply(node.parent.matrixWorld.clone().invert());
        node.updateMatrixWorld(true);
      }
      return draw();
    } finally {
      for (const { node, matrix, auto } of saved) {
        node.matrix.copy(matrix);
        node.matrixAutoUpdate = auto;
        node.updateMatrixWorld(true);
      }
    }
  }
  function containedStep(dt: number, push: V) {
    if (!pocket?.bodies.length && !pocket?.free.length) return;
    loadPocket(-1);
    pocket.step(dt, push, progress, motion);
    loadPocket(1);
  }
  // Reduced motion still runs the same physics. Present only the resting pose.
  function settle() {
    const frames = 300 + 64 * (pocket?.bodies.length ?? 0);
    for (let j = 0; j < frames; j++) {
      motion.step(stepSeconds);
      containedStep(stepSeconds, motion.acceleration);
    }
    loadChange();
  }
  const pins: Pin[] = [];
  function bind(pin: Pin, m: Mesh, f: FacePoint, from?: Matrix4) {
    const binding = bindPin(m, f, pin.node, from);
    if (!binding) return false;
    pin.binding = binding;
    pin.mesh = m;
    pin.feature = f;
    binding.update();
    return true;
  }
  // A rigid badge loads several fibres. Its relative mass is an area-based
  // approximation, held constant on its material section until it is re-pinned.
  function loadPocket(sign: number) {
    if (panel && pocket) for (const b of pocket.bodies) if (!b.out && b.time === 0) panel.load(b.p, b.mass * sign);
  }
  function updateLoads() {
    for (const b of straps) b.load.fill(1);
    panel?.loads.fill(0);
    loadPocket(1);
    if (panel && chain) panel.load(chain.anchor, chain.grams);

    for (const pin of pins) {
      if (!pin.mesh) continue;
      if (!strip || !rig.isHandle(pin.mesh)) {
        panel?.load(pin.node.localToWorld(pin.local.clone()), Math.min(18, pin.radius * 500));
        continue;
      }
      const at = pin.node.localToWorld(pin.local.clone()).sub(reaction);
      const belt = sewn?.nearest(at) ?? strip;
      const row = Math.floor(belt.nearest(at) / 3);
      const mass = Math.min(0.8, (pin.radius / Math.max(0.001, belt.halfWidth)) ** 2);
      for (let j = Math.max(1, row - 1); j <= Math.min(belt.rows - 2, row + 1); j++)
        for (let c = 0; c < 3; c++) belt.load[j * 3 + c] += mass * (row === j ? 0.45 : 0.23);
    }
  }
  const current = (pin: Pin) => {
    const { mesh, feature, binding } = pin;
    if (!mesh || !feature || !binding) return;
    const part = host.parts.findIndex((p) => p.mesh === mesh);
    return { part, feature, offset: binding.from.toArray() };
  };
  function restorePin(pin: Pin, state?: SurfacePlacement) {
    if (
      !state ||
      !Array.isArray(state.offset) ||
      state.offset.length !== 16 ||
      !state.offset.every(Number.isFinite) ||
      !state.feature
    )
      return false;
    const mesh = host.parts[state.part]?.mesh;
    if (!mesh || !body.includes(mesh)) return false;
    return bind(pin, mesh, state.feature, new Matrix4().fromArray(state.offset));
  }
  // Find pre-mounted badges on the panel from their actual material point.
  // Keep existing roll and stand-off instead of guessing a new placement.
  let index = 0;
  host.root.traverse((node) => {
    const d = node.userData,
      id = "part:" + index++;
    if (!Array.isArray(d.pivot_mm) || chain?.rest.has(node) || mounts.some((m) => m.node === node)) return;
    if (!d.from_mm && d.attachment !== "fixed") return;
    const tip = new V().fromArray(d.pivot_mm).multiplyScalar(0.001).applyMatrix4(host.root.matrixWorld);
    const box = new Box3().setFromObject(node, true),
      size = box.getSize(new V());
    if (box.isEmpty() || (!d.socket && size.z > Math.max(size.x, size.y) * 0.7)) return;
    const pin: Pin = {
      node,
      id,
      rest: node.matrixWorld.clone(),
      local: node.worldToLocal(tip.clone()),
      radius: Math.max(size.x, size.y) * 0.5,
      gap: 0.0008,
    };
    if (restorePin(pin, places[id])) {
      pins.push(pin);
      return;
    }
    const surfaces =
      strip && tip.y > strip.floor
        ? [web!.main]
        : shell.filter((m) => /print|cloth|panel/i.test([m.material].flat()[0].name));
    let best = 0.012;
    for (const mesh of surfaces.length ? surfaces : shell) {
      const near = nearestFace(mesh, tip);
      if (near && near.distance < best && bind(pin, mesh, near.point)) {
        best = near.distance;
      }
    }
    if (pin.binding) pins.push(pin);
  });
  function savedPin(a: Actor) {
    const pin: Pin = {
      node: a.node,
      id: a.id,
      rest: a.node.matrixWorld.clone(),
      local: new V(0, a.size.y / 2, -a.size.z / 2),
      radius: a.size.x / 2,
      gap: 0.00025,
    };
    return pin;
  }
  for (const a of actors)
    if (places[a.id] && !mounts.some((m) => m.node === a.node)) {
      const pin = savedPin(a);
      if (restorePin(pin, places[a.id])) pins.push(pin);
    }
  updateLoads();
  // Start at gravitational equilibrium, so the first touch does not cause
  // an unrelated shift in the handle or move a badge under the pointer.
  for (let i = 0; strip && i < 150; i++) stepStraps();
  for (let i = 0; i < 48; i++) panel?.step(reaction, zero, motion.gravity);
  // Prepare a resting pose before the first input, including when motion is
  // reduced. A stored scene can replace this pose before the first draw.
  if (chain) {
    const offset = rig.portOffset(chain.anchor);
    for (let i = 0; i < 36; i++) chain.step(zero, offset, motion.gravity);
    chain.update(offset);
  }

  rig.update();
  for (const p of pins) p.binding?.update();
  function place(pin: Pin, m: Mesh, f: FacePoint, view: V) {
    const frame = surfaceFrame(m, f);
    if (!frame) return false;
    const p = new V().setFromMatrixPosition(frame),
      normal = new V().setFromMatrixColumn(frame, 2);
    if (normal.dot(view) < 0) normal.negate();
    // Face the selected side and preserve a readable 'up' even at the crown.
    const right = new V(1, 0, 0).projectOnPlane(normal);
    if (right.lengthSq() < 0.001) right.crossVectors(new V(0, 1, 0), normal);
    if (right.lengthSq() < 0.001) return false;
    right.normalize();
    const up = new V().crossVectors(normal, right);
    if (up.y < 0) {
      right.negate();
      up.negate();
    }
    const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up, normal));
    const size = pin.node.getWorldScale(new V());
    p.addScaledVector(normal, pin.gap).sub(pin.local.clone().multiply(size).applyQuaternion(rotation));
    const wanted = new Matrix4().compose(p, rotation, size);
    if (!bind(pin, m, f, frame.invert().multiply(wanted))) return false;
    return true;
  }
  function addPin(a: Actor, part: number, feature: FacePoint, eye: V) {
    const m = host.parts[part]?.mesh;
    if (!body.includes(m)) return false;
    const pin = pins.find((p) => p.node === a.node) || savedPin(a);
    const frame = surfaceFrame(m, feature);
    if (!frame || !place(pin, m, feature, eye.clone().sub(new V().setFromMatrixPosition(frame)))) return false;
    if (!pins.includes(pin)) pins.push(pin);
    pocket?.forgetLanding(pin.id);
    places[pin.id] = current(pin)!;
    loadChange();
    return true;
  }
  let held: Held | undefined;
  const ray = new Raycaster();
  const pointer = (e: Pick<PointerEvent, "clientX" | "clientY">, rect: DOMRect, cam: PerspectiveCamera) => {
    ray.setFromCamera(
      new Vector2((2 * (e.clientX - rect.left)) / rect.width - 1, 1 - (2 * (e.clientY - rect.top)) / rect.height),
      cam,
    );
  };
  let auto = 0;
  const home = strip?.centers[Math.floor(strip.rows / 2)].clone();
  let remaining = 0,
    accum = 0;
  function wake() {
    remaining = reduced ? 0.48 : 4.25;
  }
  // A narrow strap is edge-on at its crown. Allow near misses only on
  // empty background. A closer visible object always wins over the halo.
  function nearGrip(e: PointerEvent, rect: DOMRect, cam: PerspectiveCamera) {
    if (!strip) return;
    const step = e.pointerType === "touch" ? 6 : 4;
    for (const radius of [step, step * 2])
      for (let j = 0; j < 8; j++) {
        const theta = (j * Math.PI) / 4;
        pointer(
          { clientX: e.clientX + radius * Math.cos(theta), clientY: e.clientY + radius * Math.sin(theta) },
          rect,
          cam,
        );
        const hit = ray.intersectObjects(body, false)[0];
        if (hit && rig.isHandle(hit.object) && hit.point.y >= strip.floor + 0.012) return hit;
      }
  }
  function down(e: PointerEvent, hit: Intersection, cam: PerspectiveCamera) {
    if (held) return false;
    const pin = pins.find((p) => p.node.getObjectById(hit.object.id));
    const pendant = chain?.items.find((b) => b.parts.some((n) => !!n.getObjectById(hit.object.id)))?.m.id;
    const onPanel = !pendant && !pin && !!panel && shell.includes(hit.object as Mesh);
    if (
      !pendant &&
      !pin &&
      !onPanel &&
      (!strip || !rig.isHandle(hit.object) || (!sewn && hit.point.y < strip.floor + 0.012))
    )
      return false;
    if (onPanel && !panel!.hold(hit.point)) return false;
    auto = 0;
    release();
    held = {
      point: hit.point.clone(),
      plane: new Plane().setFromNormalAndCoplanarPoint(cam.getWorldDirection(new V()), hit.point),
      start: new Vector2(e.clientX, e.clientY),
      id: e.pointerId,
      pin,
      pendant,
      panel: onPanel,
      previous: pin && current(pin),
    };
    if (pendant) chain?.hold(pendant);
    else if (!pin && !onPanel && strip) {
      const here = hit.point.clone().sub(reaction);
      grip = sewn?.nearest(here) ?? strip;
      grip.hold(here);
    }
    wake();
    return true;
  }
  function move(e: PointerEvent, rect: DOMRect, cam: PerspectiveCamera) {
    if (!held || held.id !== e.pointerId) return;
    pointer(e, rect, cam);
    if (held.pin) {
      if (held.start.distanceTo(new Vector2(e.clientX, e.clientY)) < 3) return;
      const hit = ray.intersectObjects(body, false)[0];
      const f = hit && hitFace(hit);
      if (f && place(held.pin, hit.object as Mesh, f, cam.position.clone().sub(hit.point))) held.moved = true;
    } else {
      const q = ray.ray.intersectPlane(held.plane, new V());
      if (!q) return;
      // A downward pull on an arch must buckle in depth, not crush its fibres.
      const delta = q.sub(held.point);
      if (held.pendant) {
        if (held.start.distanceTo(new Vector2(e.clientX, e.clientY)) > 4) held.moved = true;
        delta.addScaledVector(ray.ray.direction, -Math.min(0.035, delta.length() * 0.32));
        chain?.move(delta);
        wake();
        return;
      }
      if (held.panel) {
        const depth = Math.min(0.045, delta.length() * 0.72);
        panel?.move(q.multiplyScalar(0.74).add(held.point).addScaledVector(ray.ray.direction, -depth));
        wake();
        return;
      }
      if (!grip) return;
      const out = Math.min(grip.span * 0.32, Math.max(0, -delta.y) * 0.54 + Math.abs(delta.x) * 0.19);
      q.add(held.point).addScaledVector(ray.ray.direction, -out).sub(reaction);
      grip.move(q);
    }
    wake();
  }
  function up(cancel = false) {
    const g = held;
    held = undefined;
    panel?.release();
    release();
    wake();
    if (g?.pendant) {
      chain?.release();
      if (!cancel && !g.moved) chain?.flick(g.pendant, reduced ? 0.35 : 1);
      return false;
    }
    if (!g?.pin || !g.moved) return false;
    if (cancel) {
      restorePin(g.pin, g.previous);
      return false;
    }
    places[g.pin.id] = current(g.pin)!;
    updateLoads();
    return true;
  }
  function tug() {
    if (held || !strip) return;
    auto = 1;
    strip.hold(strip.centers[Math.floor(strip.rows / 2)]);
    wake();
  }
  const prevOffset = chain ? rig.portOffset(chain.anchor) : new V(),
    prevSpeed = new V();
  function paint() {
    poseClosure(progress);
    pocket?.paint(progress, cutaway);
    rig.update();
    if (chain) chain.update(rig.portOffset(chain.anchor));
    for (const p of pins) p.binding?.update();
  }
  function loadChange() {
    updateLoads();
    if (reduced) {
      for (let i = 0; i < 54; i++) {
        panel?.step(reaction, zero, motion.gravity);
        if (chain) chain.step(zero, rig.portOffset(chain.anchor), motion.gravity);
      }
      if (chain) prevOffset.copy(rig.portOffset(chain.anchor));
      prevSpeed.set(0, 0, 0);
    } else wake();
    paint();
  }
  function step(dt: number) {
    accum += Math.min(0.05, Math.max(dt, 0));
    while (accum + 1e-10 >= stepSeconds) {
      if (auto && strip && home) {
        const t = (auto - 1) * stepSeconds;
        strip.move(
          home
            .clone()
            .addScaledVector(
              (strip.outerSide ? new V(strip.outerSide * 0.18, 0.12, 0.21) : new V(-0.27, -0.26, 0.29)).multiplyScalar(
                reduced ? 0.35 : 1,
              ),
              (strip.span * (1 - Math.cos(Math.PI * Math.min(1, t / (reduced ? 0.12 : 0.32))))) / 2,
            ),
        );
        if (t >= (reduced ? 0.15 : 0.4)) {
          release();
          auto = 0;
        } else auto++;
      }
      if (goal !== progress) {
        progress += Math.sign(goal - progress) * Math.min(Math.abs(goal - progress), stepSeconds * 1.45);
        chain?.opening(progress);
      }
      motion.step(stepSeconds);
      stepStraps();
      force.copy(acceleration).add(motion.acceleration);
      containedStep(stepSeconds, force);
      panel?.step(reaction, force, motion.gravity);
      if (chain) {
        const offset = rig.portOffset(chain.anchor);
        const speed = offset
          .clone()
          .sub(prevOffset)
          .multiplyScalar(1 / stepSeconds);
        const accel = speed
          .clone()
          .sub(prevSpeed)
          .multiplyScalar(1 / stepSeconds);
        prevSpeed.copy(speed);
        prevOffset.copy(offset);
        chain.step(accel.add(motion.acceleration), offset, motion.gravity);
      }
      remaining -= stepSeconds;
      accum -= stepSeconds;
    }
    paint();
    return remaining > 0 || !!held || motion.moving || !!pocket?.busy;
  }
  // Clip mode uses the original, undeformed handle. Re-evaluate user
  // placements once on that surface before playing a rigid accessory clip.
  function dispose(projectPlacements = false) {
    release();
    for (const p of pins) applyWorld(p.node, p.rest.clone());
    pocket?.dispose();
    mixer?.stopAllAction();
    mixer?.uncacheRoot(host.root);
    chain?.dispose();
    rig.dispose();
    if (!projectPlacements) return;
    const moved = pins.filter((p) => places[p.id]);
    for (const p of moved) p.binding?.update();
    return {
      moved,
      restore() {
        for (const p of moved) applyWorld(p.node, p.rest.clone());
      },
    };
  }
  return {
    rig,
    chain,
    pins,
    pocket,
    motion,
    renderHeld,
    tip(angle: number) {
      if (!Number.isFinite(angle) || held || pocket?.busy) return false;
      motion.tip(angle, reduced);
      if (reduced) settle();
      else wake();
      return true;
    },
    handAcceleration(sample: V) {
      if (reduced || held || !Number.isFinite(sample.lengthSq())) return;
      motion.measure(sample);
      wake();
    },
    get translation() {
      return reduced ? zero : motion.translation;
    },
    get busy() {
      return !!pocket?.busy;
    },
    inspectInside(on: boolean) {
      cutaway = on;
      paint();
    },
    shake() {
      if (pocket?.busy || !motion.shake()) return false;
      if (reduced) settle();
      else wake();
      return true;
    },
    reloadContents(records: StoredItem[]) {
      pocket?.restore(
        actors.filter((a) => !pins.some((p) => p.id === a.id) && !mounts.some((m) => m.node === a.node)),
        records,
      );
      if (pocket?.bodies.length) loadChange();
    },
    putInside(a: Actor, from?: Matrix4) {
      if (
        !pocket ||
        motion.angle !== 0 ||
        motion.turning ||
        !goal ||
        pocket.busy ||
        pins.some((p) => p.id === a.id) ||
        chain?.items.some((m) => m.m.id === a.id) ||
        !pocket.put(a, from)
      )
        return false;
      if (reduced) for (let i = 0; i < 90; i++) pocket.step(stepSeconds, zero, progress, motion);
      loadChange();
      return true;
    },
    takeOut(id: string, exit: Matrix4) {
      if (!pocket || motion.angle !== 0 || motion.turning || !goal || progress < 0.95 || !pocket.take(id, exit))
        return false;
      loadChange();
      return true;
    },
    canOpen: end > 0 || !!closure,
    open(value: boolean, instant = reduced) {
      if (pocket?.busy) return;
      goal = +value;
      if (instant) {
        progress = goal;
        chain?.opening(progress);
        if (gather) for (let i = 0; i < 64; i++) stepStraps();
        if (chain) {
          prevOffset.copy(rig.portOffset(chain.anchor));
          prevSpeed.setScalar(0);
        }
        if (chain?.items.length) {
          const offset = rig.portOffset(chain.anchor);
          for (let j = 0; j < 36; j++) chain.step(zero, offset, motion.gravity);
        }
        if (reduced && motion.angle !== 0) settle();
        else {
          paint();
          if (motion.angle !== 0) wake();
        }
      } else wake();
    },
    attach(m: Mount) {
      if (!chain) return false;
      chain.attach(m);
      pocket?.forgetLanding(m.id);
      loadChange();
      return true;
    },
    detach(id: string) {
      chain?.detach(id);
      loadChange();
    },
    paint,
    nearGrip,
    down,
    move,
    up,
    tug,
    addPin,
    step,
    dispose,

    flick(id: string) {
      chain?.flick(id, reduced ? 0.35 : 1);
      wake();
    },
    get pointer() {
      return held?.id;
    },
    get draggingCharm() {
      return held?.pendant;
    },
    get draggingPin() {
      return held?.pin?.id;
    },
  };
}
export type FabricSession = NonNullable<ReturnType<typeof makeFabricSession>>;
