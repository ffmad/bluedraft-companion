import { ref, shallowRef, computed, onMounted, onBeforeUnmount, nextTick, watch, type Ref } from "vue";
import { Box3, Vector3 } from "three";
import { makeField, largeEnough, type Field } from "../../packages/viewer/walk";
import type { ViewTake } from "../../packages/viewer/performance";
import { allowed, type SurfaceField, type Landing } from "./surface";
import { translateTrack } from "./timeline";
import type { Tap } from "./detail";
import type { ProjectSummary } from "../types";
import {
  type CameraPose,
  type ViewFace,
  type Point,
  panZoom,
  preferStill,
  blendCamera,
} from "../../packages/viewer/cameraPath.ts";
import { LocalLibrary, type Source } from "./library";
import { type Actor, defaults, dimensions, getMotion } from "./actors";
import { SceneStage, type Tool } from "./stage";
import { emptyHistory, savePrevious, stepHistory } from "./history";
import { directed, replaceCue, type Cue } from "./actions";
import { composeMotion } from "./composeMotion";
import { recipe, fromView, type Recipe, availableRecipes } from "./recipes";
import { useTakes } from "./takes";
import { changedFormat } from "./framing";
import {
  type Reel,
  type Aspect,
  focusAt,
  focusAtShot,
  focusRelative,
  lightAtShot,
  lightingAt,
  lightKeys,
  type ClipSetting,
  type StagePose,
  type ObjectPose,
  type Style,
  type SourceRef,
  type Shot,
  FPS,
  MAX_FRAMES,
  aspects,
  limits,
  bracket,
  lengthInFrames,
  frameRange,
  trimRange,
  exportLength,
  screenRatio,
  putShot,
  sample,
  patchObject,
  shotAt,
  removeShot,
  moveShot,
  editShot,
  changeArrival,
  addShot,
  retime,
  addSource,
  removeSource,
  uid,
} from "./timeline";

type State = { doc: Reel; frame: number };
type RenderMode = "mp4" | "image" | "glb";
export function useScene(
  canvas: Ref<HTMLCanvasElement | null>,
  source: Source,
  projects: ProjectSummary[],
  requested?: string,
) {
  const stage = shallowRef<SceneStage>();
  const picked = shallowRef<Tap>();
  const reel = shallowRef<Reel>();
  const playhead = ref(0);
  const actors = shallowRef<Actor[]>([]),
    selected = ref("");
  const selection = computed(() => actors.value.find((a) => a.id === selected.value));
  const playing = ref(false),
    preview = ref(false),
    repeat = ref(false),
    busy = ref("Loading model"),
    issue = ref(""),
    fatal = ref(false);
  const tool = ref<Tool>("orbit"),
    all = ref(false),
    showGuide = ref(false);
  const status = ref("");
  const thumbs = shallowRef<Record<string, string>>({});
  const duration = computed(() => (reel.value ? lengthInFrames(reel.value) : 0));
  const range = computed(() => (reel.value ? frameRange(reel.value) : ([0, 1] as [number, number])));
  const renderedLength = computed(() => (reel.value ? exportLength(reel.value) : 0));
  function trim(a: number, b: number, preview?: number) {
    if (!reel.value || busy.value) return;
    const next = trimRange(reel.value, a, b);
    if (transaction) refreshDocument(next, preview ?? playhead.value);
    else change(next, preview ?? playhead.value);
  }
  const stripChoice = ref<boolean>();
  const stripMode = computed(
    () => stripChoice.value ?? ((reel.value?.shots.length || 0) >= 10 || !!reel.value?.trim),
  );
  function toggleStrip() {
    stripChoice.value = !stripMode.value;
    prints();
  }
  const filmFrames = computed<Shot[]>(() => {
    const d = reel.value;
    if (!d || !stripMode.value) return [];
    const n = Math.min(duration.value + 1, 12);
    return Array.from({ length: n }, (_, i) => {
      const frame = Math.round((duration.value * i) / (n - 1));
      return shotAt(d, frame) ?? { id: "@" + i, caption: "", frame, ease: "linear", turns: 0, ...sample(d, frame) };
    });
  });
  const key = computed(() => (reel.value ? shotAt(reel.value, playhead.value) : null));
  const segment = computed(() => (reel.value ? bracket(reel.value.shots, playhead.value) : null));
  const shotIndex = computed(() => segment.value?.index ?? 0);
  const pose = computed(() => (reel.value ? sample(reel.value, playhead.value) : null));
  const activeCue = ref("");
  const currentObjects = computed(() =>
    reel.value && pose.value ? directed(reel.value, playhead.value, pose.value.objects) : {},
  );
  const object = computed(() => pose.value?.objects[selected.value]);
  const motion = computed(() =>
    selection.value ? getMotion(selection.value, reel.value?.clips[selected.value]) : undefined,
  );
  const values = computed(() =>
    selection.value && object.value
      ? selection.value.values(
          currentObjects.value[selected.value] ?? object.value,
          reel.value?.clips[selected.value],
          playhead.value,
        )
      : {},
  );
  const templates = computed(() => (actors.value.length && stage.value ? availableRecipes(stage.value) : []));
  const ratio = computed(() => (reel.value ? screenRatio(reel.value.aspect) : 16 / 9));
  const history = shallowRef(emptyHistory<State>());
  const undoable = computed(() => history.value.past.length > 0),
    redoable = computed(() => history.value.future.length > 0);
  const lifetime = new AbortController();
  const library = new LocalLibrary(source, projects, lifetime.signal);
  let resized: ResizeObserver | undefined;
  let ticker = 0,
    draw = 0,
    flight = 0,
    refresh = 0,
    notification = 0,
    thumbing = 0;
  let transaction: State | undefined;
  let exporting = false,
    disposed = false,
    dirty = false;
  function say(s: string) {
    status.value = s;
    window.clearTimeout(notification);
    notification = window.setTimeout(() => {
      status.value = "";
    }, 2650);
  }
  function report(e: unknown) {
    if (disposed) return;
    issue.value = e instanceof Error ? e.message : String(e);
  }
  function stopFlight() {
    cancelAnimationFrame(flight);
    flight = 0;
  }
  function fitWindow() {
    if (exporting || disposed || !stage.value || !canvas.value) return;
    const b = canvas.value.getBoundingClientRect();
    if (!b.width || !b.height) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2, 2020 / Math.max(b.width, b.height));
    stage.value.setSize(Math.round(b.width * scale), Math.round(b.height * scale));
    if (comparing.value && !stage.value.interacting) compareAngle(comparing.value);
    else paint();
  }
  const placing = shallowRef<SurfaceField>();
  const landing = shallowRef<Landing | null>(null);
  const lastAim = ref<[number, number]>();
  function beginPlacement() {
    const s = stage.value,
      a = selection.value;
    if (!s || !a || !object.value || !pose.value || !reel.value || busy.value) return;
    pause();
    stopFlight();
    finish();
    s.enable(false);
    s.pose(currentObjects.value, reel.value.clips, playhead.value);
    const bounds = new Box3().setFromObject(a.node, true);
    if (bounds.isEmpty()) {
      s.enable(true);
      return;
    }
    placing.value = s.field(bounds, object.value.at, a.id);
    lastAim.value = undefined;
    landing.value = null;
    nextTick(fitWindow);
  }
  function aim(x: number, y: number) {
    if (!stage.value || !placing.value) return;
    const ray = stage.value.aim(x, y);
    lastAim.value = [x, y];
    landing.value = ray ? placing.value.along(ray) : null;
    requestDraw();
  }
  function endPlacement() {
    placing.value = undefined;
    landing.value = null;
    lastAim.value = undefined;
    stage.value?.enable(true);
    nextTick(fitWindow);
    prints();
  }
  function land() {
    const hit = landing.value;
    if (!hit || !allowed(hit) || !object.value || !reel.value) return;
    const id = selected.value;
    const offset = hit.at.map((v, i) => v - object.value!.at[i]) as Point;
    endPlacement();
    edit(() =>
      all.value
        ? translateTrack(reel.value!, id, offset)
        : patchObject(reel.value!, playhead.value, id, { at: hit.at }),
    );
    tool.value = "orbit";
    say(all.value ? "Placed across all shots." : "Placed at the playhead.");
  }
  function floorSelected() {
    const a = selection.value,
      o = object.value;
    if (!a || !o || !stage.value || !pose.value || !reel.value) return;
    stage.value.pose(currentObjects.value, reel.value.clips, playhead.value);
    const b = new Box3().setFromObject(a.node, true);
    if (!b.isEmpty()) patch({ at: [o.at[0], o.at[1] - b.min.y, o.at[2]] });
  }
  const trackTarget = shallowRef<Point>();
  const aiming = ref(false);
  const focusPick = ref(false);
  function aimMode(on: boolean, focusOnly = false) {
    focusPick.value = on && focusOnly;
    if (!stage.value) return;
    pause();
    stopFlight();
    finish();
    aiming.value = on;
    stage.value.enable(!on);
    requestDraw();
  }
  function stopTracking() {
    if (!reel.value?.track) return;
    const { track, ...next } = reel.value;
    change(next);
  }
  function aimFeature(x: number, y: number, throughout: boolean) {
    if (!stage.value || !pose.value || !reel.value) return false;
    const hit = stage.value.pickSubject(x, y);
    if (!hit) return false;
    if (focusPick.value) {
      const camera = stage.value.resolveCamera(pose.value.camera, reel.value.track);
      const depth = focusRelative(camera.eye, camera.target, hit.point);
      aimMode(false);
      edit(() => focusAtShot(reel.value!, playhead.value, depth));
      return true;
    }
    if (throughout && !hit.feature) return false;
    aimMode(false);
    tool.value = "orbit";
    if (throughout) {
      change({ ...reel.value, track: hit.feature });
      say("Tracking this surface through the take.");
    } else {
      const { track, ...d } = reel.value;
      const p = pose.value;
      edit(() => putShot(d, playhead.value, { ...p, camera: { ...p.camera, target: hit.point } }));
      say("Aim set for this shot.");
    }
    return true;
  }
  const walking = shallowRef<Field>();
  const canWalk = computed(() => !!actors.value.length && !!stage.value && largeEnough(stage.value.bounds));
  let walkCamera: CameraPose | undefined;
  function startWalk() {
    const s = stage.value;
    if (!s || !reel.value || !pose.value || busy.value) return;
    pause();
    stopFlight();
    s.pose(currentObjects.value, reel.value.clips, playhead.value);
    const field = makeField(s.objects);
    if (!field) {
      say("No open, level floor found at this scale.");
      return;
    }
    walkCamera = pose.value.camera;
    s.enable(false);
    preview.value = true;
    walking.value = field;
    nextTick(fitWindow);
  }
  function walkView(p: CameraPose) {
    walkCamera = p;
    requestDraw();
  }
  function finishWalk(p?: CameraPose, walk?: ViewTake) {
    const d = reel.value,
      base = pose.value;
    if (!d || !base) return;
    walking.value = undefined;
    walkCamera = undefined;
    preview.value = false;
    stage.value?.enable(true);
    nextTick(fitWindow);
    if (walk && walk.samples.length > 1) {
      const shots = walk.samples.map(
        ({ frame, camera }): Shot => ({
          frame,
          camera,
          caption: "",
          ease: "linear",
          turns: 0,
          id: uid(),
          objects: base.objects,
        }),
      );
      const style = lightingAt(d, playhead.value);
      change({ ...d, style, shots, eyeLevel: true, glide: false, trim: undefined, track: undefined }, 0);
      say("Walk applied. Undo to restore the previous camera path.");
      if (!preferStill()) play();
    } else if (p) {
      edit(() => putShot({ ...d, track: undefined }, playhead.value, { ...base, camera: p }));
    } else requestDraw();
  }
  // A scratch camera never enters the document or the autosave observer.
  // The take and its playhead are frozen until the angle is accepted.
  const freeCamera = shallowRef<CameraPose>();
  const exploring = computed(() => !!freeCamera.value);
  const exploringPan = ref(false);
  const comparing = shallowRef<HTMLCanvasElement>();
  function beginExplore() {
    const s = stage.value,
      d = reel.value,
      base = pose.value;
    if (!s || !d || !base || busy.value || preview.value || aiming.value || placing.value || route.value) return;
    pause();
    stopFlight();
    finish();
    s.pose(currentObjects.value, d.clips, playhead.value);
    freeCamera.value = s.resolveCamera(base.camera, d.track);
    exploringPan.value = false;
    preview.value = true;
    s.mode("orbit");
    s.enable(true);
    nextTick(fitWindow);
  }
  function exploreAction(what: "fit" | "pan" | "reset") {
    const s = stage.value,
      c = freeCamera.value,
      d = reel.value,
      base = pose.value;
    if (!s || !c || !d || !base) return;
    if (what === "pan") {
      if (d.track) return;
      exploringPan.value = !exploringPan.value;
      s.mode(exploringPan.value ? "pan" : "orbit");
    } else {
      freeCamera.value = what === "reset" ? s.resolveCamera(base.camera, d.track) : s.fit(ratio.value, c);
      requestDraw();
    }
  }
  function compareAngle(dst?: HTMLCanvasElement) {
    comparing.value = dst;
    const s = stage.value,
      d = reel.value;
    if (!s || !d || !freeCamera.value || !dst || s.interacting || disposed || exporting) return;
    const ctx = dst.getContext("2d");
    if (!ctx) return;
    try {
      dst.width = s.canvas.width;
      dst.height = s.canvas.height;
      s.draw(d, playhead.value, true);
      ctx.drawImage(s.canvas, 0, 0);
    } finally {
      paint();
    }
  }
  function endExplore(use = false) {
    const s = stage.value,
      d = reel.value,
      base = pose.value,
      camera = freeCamera.value;
    if (!s || !d || !base || !camera) return;
    if (use) {
      try {
        const next = putShot(d, playhead.value, { ...base, camera });
        change(next);
      } catch (e) {
        report(e);
        return;
      }
    }
    comparing.value = undefined;
    freeCamera.value = undefined;
    preview.value = false;
    s.mode(tool.value);
    s.enable(true);
    nextTick(fitWindow);
    if (dirty) prints();
  }
  function paint() {
    if (disposed || !stage.value || !reel.value || exporting || fatal.value) return;
    if (freeCamera.value && pose.value) {
      stage.value.draw(reel.value, playhead.value, true, { ...pose.value, camera: freeCamera.value });
      return;
    }
    if (walking.value && walkCamera && pose.value) {
      stage.value.draw(
        { ...reel.value, track: undefined },
        playhead.value,
        true,
        {
          ...pose.value,
          camera: walkCamera,
        },
        canvas.value?.clientHeight ? canvas.value.clientWidth / canvas.value.clientHeight : undefined,
      );
      return;
    }
    if (placing.value && pose.value) {
      const id = selected.value,
        hit = landing.value,
        base = pose.value;
      const next =
        hit && allowed(hit)
          ? { ...base, objects: { ...base.objects, [id]: { ...base.objects[id], at: hit.at } } }
          : base;
      stage.value.select(id, hit ? (allowed(hit) ? 0x5bf7b3 : 0xff955c) : 0x4f9bff);
      stage.value.draw(reel.value, playhead.value, false, next);
      return;
    }
    stage.value.select(showGuide.value ? selected.value : "");
    const camera = stage.value.draw(reel.value, playhead.value, preview.value || playing.value);
    trackTarget.value = reel.value.track ? camera.target : undefined;
  }
  function requestDraw() {
    if (exporting || draw || disposed) return;
    draw = requestAnimationFrame(() => {
      draw = 0;
      paint();
    });
  }
  const lastPrints = new Map<string, string>();
  function visualID(d: Reel, k: Shot) {
    return JSON.stringify([
      d.aspect,
      d.style,
      k.light,
      d.blur,
      d.blur ? focusAt(d, k.frame) : null,
      d.shots.some((k) => k.light) ? lightingAt(d, k.frame) : null,
      d.sources,
      d.clips,
      d.cues?.length ? [d.cues, lengthInFrames(d), k.frame] : null,
      d.track,
      k.camera,
      k.objects,
      Object.keys(d.clips).length || actors.value.some((a) => a.screens) ? k.frame : 0,
    ]);
  }
  function poster(d: Reel, k = d.shots[0], deferPaint = false) {
    const before = thumbs.value[k.id];
    const stamp = visualID(d, k);
    if (before && lastPrints.get(k.id) === stamp) return before;
    const s = stage.value;
    if (
      disposed ||
      !s ||
      exploring.value ||
      exporting ||
      placing.value ||
      s.interacting ||
      fatal.value ||
      d !== reel.value
    )
      return before;
    const sheet = document.createElement("canvas");
    sheet.width = Math.round(576 * Math.min(1, screenRatio(d.aspect)));
    sheet.height = Math.round(sheet.width / screenRatio(d.aspect));
    try {
      s.draw(d, k.frame, true);
      const ctx = sheet.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(s.canvas, 0, 0, sheet.width, sheet.height);
      const image = sheet.toDataURL("image/webp", 0.86);
      lastPrints.set(k.id, stamp);
      thumbs.value = { ...thumbs.value, [k.id]: image };
      return image;
    } catch (e) {
      report(e);
      return before;
    } finally {
      if (!deferPaint && !flight) paint();
    }
  }
  function prints() {
    window.clearTimeout(refresh);
    cancelAnimationFrame(thumbing);
    thumbing = 0;
    if (disposed || !reel.value) return;
    const step = () => {
      thumbing = 0;
      const d = reel.value,
        s = stage.value;
      if (disposed || !d || !s || fatal.value) return;
      if (placing.value || s.interacting || flight || busy.value || exporting || preview.value || transaction) {
        dirty = true;
        return;
      }
      dirty = false;
      const plan = stripMode.value ? filmFrames.value : d.shots;
      const order = stripMode.value
        ? [0, 11, 5, 2, 8, 4, 9, 1, 6, 3, 10, 7].flatMap((i) => (plan[i] ? [plan[i]] : []))
        : plan;
      for (const id of Object.keys(thumbs.value)) {
        if (!d.shots.some((k) => k.id === id) && !plan.some((k) => k.id === id)) {
          const next = { ...thumbs.value };
          delete next[id];
          thumbs.value = next;
          lastPrints.delete(id);
        }
      }
      const pending = order.filter((k) => lastPrints.get(k.id) !== visualID(d, k));
      if (!pending.length) return;
      const next = pending[0];
      const more = pending.length > 1;
      const captured = poster(d, next, more);
      if (captured && lastPrints.get(next.id) === visualID(d, next) && more) {
        if (playing.value) {
          if (!flight) paint();
          refresh = window.setTimeout(() => {
            thumbing = requestAnimationFrame(step);
          }, 120);
        } else {
          thumbing = requestAnimationFrame(step);
        }
      } else if (!flight) {
        paint();
      }
    };
    refresh = window.setTimeout(() => {
      thumbing = requestAnimationFrame(step);
    }, 45);
  }
  function pause() {
    cancelAnimationFrame(ticker);
    ticker = 0;
    playing.value = false;
    stage.value?.enable(!preview.value && !exporting && !busy.value);
    requestDraw();
    if (dirty) prints();
  }
  function seek(frame: number) {
    if (exporting || !Number.isFinite(frame)) return;
    stopFlight();
    pause();
    playhead.value = preview.value
      ? limits(Math.round(frame), ...range.value)
      : limits(Math.round(frame), 0, duration.value);
    requestDraw();
  }
  function play() {
    if (!reel.value || busy.value || !stage.value) return;
    if (playing.value) {
      pause();
      return;
    }
    stopFlight();
    const [first, last] = range.value;
    if (playhead.value < first || playhead.value >= last) playhead.value = first;
    const offset = playhead.value,
      start = performance.now();
    let old = -1;
    stage.value.enable(false);
    playing.value = true;
    function step(t: number) {
      const f = offset + Math.floor((Math.max(0, t - start) * FPS) / 1000);
      if (!repeat.value && f >= last) {
        playhead.value = last;
        pause();
        paint();
        return;
      }
      const current = first + ((f - first) % (last - first));
      if (current !== old) {
        old = current;
        playhead.value = current;
        paint();
      }
      ticker = requestAnimationFrame(step);
    }
    ticker = requestAnimationFrame(step);
  }
  function present() {
    if (busy.value) return;
    pause();
    preview.value = !preview.value;
    stage.value?.enable(!preview.value);
    if (preview.value) play();
    else if (dirty) prints();
    nextTick(fitWindow);
  }
  function goShot(i: number) {
    const s = reel.value?.shots[i];
    if (s) seek(s.frame);
  }
  function relativeShot(sign: number) {
    if (!segment.value) return;
    goShot(shotIndex.value + (sign < 0 && !key.value ? 0 : sign));
  }
  function select(id: string) {
    if (id !== selected.value) all.value = false;
    selected.value = id;
    if (!id && tool.value !== "pan") tool.value = "orbit";
    requestDraw();
  }
  watch(tool, (v) => stage.value?.mode(v));
  watch(showGuide, requestDraw);
  function state(): State {
    return { doc: reel.value!, frame: playhead.value };
  }
  function remember(prev: State, merge = "") {
    history.value = savePrevious(history.value, prev, merge, performance.now());
  }
  function refreshDocument(d: Reel, frame: number) {
    reel.value = d.trim ? trimRange(d, ...d.trim) : d;
    playhead.value = limits(frame, 0, lengthInFrames(d));
    requestDraw();
  }
  function begin() {
    if (freeCamera.value) return;
    if (!reel.value || busy.value) return;
    if (playing.value) pause();
    stopFlight();
    transaction ??= state();
  }
  function finish() {
    if (!transaction) return;
    const prev = transaction;
    transaction = undefined;
    if (prev.doc !== reel.value) {
      remember(prev);
      prints();
    } else if (dirty) prints();
  }
  function change(d: Reel, frame = playhead.value, merge = "") {
    if (!reel.value || exporting || reel.value === d) return;
    pause();
    stopFlight();
    remember(state(), merge);
    refreshDocument(d, frame);
    prints();
  }
  function edit(fn: () => Reel, merge = "") {
    if (!reel.value || exporting || busy.value) return;
    try {
      change(fn(), playhead.value, merge);
    } catch (e) {
      report(e);
    }
  }
  function live(fn: () => Reel) {
    if (!transaction || !reel.value) return;
    try {
      refreshDocument(fn(), playhead.value);
    } catch (e) {
      report(e);
      requestDraw();
    }
  }
  function setCamera(camera: CameraPose) {
    if (freeCamera.value) {
      freeCamera.value = camera;
      requestDraw();
      return;
    }
    live(() => putShot(reel.value!, playhead.value, { ...pose.value!, camera }));
  }
  function setObject(id: string, patch: Partial<ObjectPose>) {
    live(() => patchObject(reel.value!, playhead.value, id, patch, all.value));
  }
  function cameraTo(camera: CameraPose, merge = "") {
    if (freeCamera.value) {
      freeCamera.value = camera;
      requestDraw();
      return;
    }
    const d = reel.value,
      s = stage.value,
      prev = pose.value;
    if (!d || !s || !prev || busy.value) return;
    try {
      const after = putShot(d, playhead.value, { ...prev, camera });
      change(after, playhead.value, merge);
      if (preferStill() || merge) return;
      cancelAnimationFrame(draw);
      draw = 0;
      const start = performance.now();
      function step(t: number) {
        const v = limits((t - start) / 360, 0, 1);
        if (v >= 1) {
          flight = 0;
          paint();
          if (dirty) prints();
          return;
        }
        s!.draw(after, playhead.value, false, {
          ...prev!,
          camera: blendCamera(prev!.camera, camera, v * v * (3 - 2 * v)),
        });
        flight = requestAnimationFrame(step);
      }
      flight = requestAnimationFrame(step);
    } catch (e) {
      report(e);
    }
  }
  function frameObject(id?: string, face?: ViewFace) {
    if (!stage.value || !reel.value || !pose.value) return;
    stage.value.pose(currentObjects.value, reel.value.clips, playhead.value);
    cameraTo(stage.value.fit(ratio.value, freeCamera.value ?? pose.value.camera, id, face));
  }
  function cameraAction(action: string) {
    if (action === "fit") frameObject();
    if (action === "reset") frameObject(undefined, "hero");
    if (action === "pan" && reel.value?.track) {
      say("Release tracking to pan freely.");
      return;
    }
    if (action === "pan") tool.value = tool.value === "pan" ? "orbit" : "pan";
    if (action === "expand") present();
    if ((action === "in" || action === "out") && pose.value && stage.value) {
      const span = dimensions(stage.value.bounds);
      cameraTo(panZoom(pose.value.camera, action === "in" ? 0.83 : 1 / 0.83, span * 0.004, span * 18), "zoom");
    }
  }

  function previewRecipe(style: Recipe, dst: HTMLCanvasElement, t: number, cached?: Reel) {
    const s = stage.value,
      d = reel.value;
    if (
      !s ||
      !d ||
      !pose.value ||
      s.interacting ||
      disposed ||
      busy.value ||
      playing.value ||
      flight ||
      transaction ||
      route.value ||
      exporting ||
      placing.value ||
      aiming.value ||
      walking.value ||
      preview.value
    )
      return;
    try {
      const doc = cached ?? recipe(s, style, d, pose.value);
      const frame = Math.round(lengthInFrames(doc) * limits(t, 0, 1));
      s.draw(doc, frame, true);
      const ratio = screenRatio(doc.aspect);
      dst.width = Math.round(460 * Math.min(1, ratio));
      dst.height = Math.round(dst.width / ratio);
      const ctx = dst.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(s.canvas, 0, 0, dst.width, dst.height);
      }
      return doc;
    } finally {
      paint();
    }
  }
  function useTemplate(style: Recipe) {
    if (!stage.value || !pose.value || busy.value) return;
    try {
      const doc = recipe(stage.value, style, reel.value, pose.value);
      change(doc, 0);
      if (!preferStill()) play();
    } catch (e) {
      report(e);
    }
  }
  function insert() {
    if (!reel.value || busy.value) return;
    try {
      const next = addShot(reel.value, playhead.value);
      change(next.reel, next.frame);
      say("Shot added. Move the camera or pose an object.");
    } catch (e) {
      report(e);
    }
  }
  function remove() {
    if (!reel.value || !key.value || busy.value) return;
    const doc = removeShot(reel.value, key.value.id);
    if (doc !== reel.value) change(doc, doc.shots[Math.min(shotIndex.value, doc.shots.length - 1)].frame);
  }
  function reorder(id: string, index: number) {
    if (!reel.value || busy.value) return;
    const doc = moveShot(reel.value, id, index);
    if (doc !== reel.value) change(doc, doc.shots[index].frame);
  }
  function arrival(frame: number, ripple = false) {
    if (!reel.value || !key.value || busy.value) return;
    const doc = changeArrival(reel.value, key.value.id, frame, ripple);
    change(doc, doc.shots[shotIndex.value].frame, "retime-" + key.value.id);
  }
  function length(seconds: number) {
    if (!reel.value || busy.value) return;
    const f = seconds * FPS;
    const doc = retime(reel.value, f);
    const now = key.value
      ? doc.shots[shotIndex.value].frame
      : Math.round((playhead.value * lengthInFrames(doc)) / duration.value);
    change(doc, now, "length");
  }
  function cue(item: Cue, remove = false, merge = "") {
    const fn = () => replaceCue(reel.value!, item, remove);
    if (transaction) live(fn);
    else edit(fn, merge);
  }
  // Sketching is deliberately outside the persisted document. Preview
  // cancels cleanly and an optional camera fit shares one undo with the path.
  const route = shallowRef<Cue>();
  function startRoute(item?: Cue) {
    if (!reel.value || !selection.value || !stage.value || busy.value || route.value) return;
    pause();
    stopFlight();
    const [a, b] = range.value;
    const target = item ?? {
      id: uid(),
      actor: selection.value.id,
      kind: "route" as const,
      amount: 0,
      start: a / duration.value,
      end: b / duration.value,
    };
    route.value = target;
  }
  function finishRoute(item?: Cue, fit = false) {
    route.value = undefined;
    const s = stage.value;
    if (!item || !reel.value || !s || busy.value) {
      requestDraw();
      return;
    }
    try {
      const d = replaceCue(reel.value, item);
      const next = fit
        ? composeMotion(d, (objects, f) => {
            s.pose(objects, d.clips, f);
            return s.points();
          })
        : d;
      change(next, Math.round(item.start * duration.value));
      activeCue.value = item.id;
      if (!preferStill()) play();
    } catch (e) {
      report(e);
    } finally {
      requestDraw();
    }
  }
  function fitMotion() {
    if (!stage.value || !reel.value || reel.value.track || reel.value.eyeLevel) return;
    const s = stage.value,
      d = reel.value;
    pause();
    try {
      const doc = composeMotion(d, (objects, f) => {
        s.pose(objects, d.clips, f);
        return s.points();
      });
      if (doc === d) say("Everything is already in frame.");
      else change(doc);
    } finally {
      requestDraw();
    }
  }
  function setClip(option: string | Partial<ClipSetting>, id = selected.value) {
    edit(
      () => {
        const d = reel.value!,
          clips = { ...d.clips };
        if (typeof option === "string") {
          if (!option) delete clips[id];
          else clips[id] = { name: option, start: 0, loop: true, speed: 1 };
        } else clips[id] = { ...clips[id], ...option };
        return { ...d, clips };
      },
      typeof option === "string" ? "" : "clip-" + id,
    );
  }
  const lamp = computed(() => (reel.value ? lightingAt(reel.value, playhead.value) : undefined));
  const keyedLights = computed(() => !!reel.value?.shots.some((k) => k.light));
  function keyLights(mode: "on" | "off" | "sweep") {
    if (!reel.value || busy.value) return;
    change(lightKeys(reel.value, playhead.value, mode === "on" ? "shot" : mode));
    if (mode === "sweep" && !preferStill()) {
      seek(range.value[0]);
      play();
    }
  }
  function adjustLight(patch: Partial<import("../../packages/viewer/relight.ts").Lamp>) {
    const d = reel.value;
    if (!d || busy.value) return;
    const apply = () =>
      keyedLights.value ? lightAtShot(d, playhead.value, patch) : { ...d, style: { ...d.style, ...patch } };
    if (transaction) live(apply);
    else edit(apply, "lamp-" + playhead.value);
  }
  function setStyle(patch: Partial<Style>, merge = "") {
    edit(() => ({ ...reel.value!, style: { ...reel.value!.style, ...patch } }), merge);
  }
  function format(aspect: Aspect) {
    edit(() => changedFormat(reel.value!, aspect));
    nextTick(fitWindow);
  }
  function shot(patch: Partial<Pick<Shot, "ease" | "turns" | "caption">>) {
    edit(
      () => editShot(reel.value!, playhead.value, patch),
      patch.caption == null ? "" : "caption-" + playhead.value,
    );
  }
  function patch(v: Partial<ObjectPose>, token = "") {
    if (!selection.value) return;
    edit(
      () => patchObject(reel.value!, playhead.value, selected.value, v, all.value),
      token ? selected.value + "-" + playhead.value + "-" + token : "",
    );
  }
  function part(id: string, value: number) {
    if (!Number.isFinite(value)) return;
    patch({ joints: { [id]: value } }, id);
  }
  async function task(label: string, fn: () => Promise<void>) {
    if (busy.value || disposed) return false;
    issue.value = "";
    pause();
    finish();
    stopFlight();
    busy.value = label;
    stage.value?.enable(false);
    try {
      await fn();
      return true;
    } catch (e) {
      report(e);
      return false;
    } finally {
      busy.value = "";
      stage.value?.enable(!preview.value);
      nextTick(fitWindow);
      prints();
    }
  }
  const activationEpoch = ref(0);
  const needsScreen = computed(() => {
    void activationEpoch.value;
    return !!selection.value?.screens?.needsActivation;
  });
  async function enableScreen() {
    const a = selection.value;
    if (!a?.screens?.needsActivation) return;
    await task("Starting display", async () => {
      await a.screens!.activate();
      activationEpoch.value++;
      lastPrints.clear();
      requestDraw();
    });
  }
  async function restore(next: State, validate?: (items: Actor[]) => void) {
    if (!stage.value) return;
    await stage.value.sync(next.doc.sources, [], validate);
    actors.value = stage.value.items;
    if (!selection.value) select(actors.value[0].id);
    refreshDocument(next.doc, next.frame);
  }
  async function undo(redo = false) {
    if (busy.value || !reel.value || disposed) return;
    finish();
    const step = stepHistory(history.value, state(), redo);
    if (!step) return;
    const { next } = step;
    await task(redo ? "Redo" : "Undo", async () => {
      if (JSON.stringify(reel.value!.sources) !== JSON.stringify(next.doc.sources)) await restore(next);
      else refreshDocument(next.doc, next.frame);
      history.value = step.history;
    });
  }
  async function add(project: string, copy = "") {
    let id = "",
      onSet = false;
    await task("Adding model", async () => {
      const s = stage.value!,
        doc = reel.value!;
      if (doc.sources.length >= 16) throw Error("Remove an object before adding another.");
      s.draw(doc, playhead.value);
      const r = copy ? s.find(copy)?.source : undefined;
      const src = r ? { ...r, ref: { ...r.ref, id: uid() } } : await library.lookup(project);
      const items = await s.load(src);
      const box = s.bounds;
      const place = box.getCenter(new Vector3());
      place.y = 0;
      place.x = box.max.x + items[0].size.x * 0.53 + dimensions(box) * 0.055;
      let poses = defaults(items, place);
      if (copy && object.value && items.length === 1) {
        const current = object.value;
        poses[src.ref.id] = { ...current, at: [place.x, current.at[1], current.at[2]] };
      }
      // Only attempt a top-surface placement for an object that fits inside
      // the set. Never shrink an imported asset just to make this succeed.
      const a = items[0];
      if (items.length === 1 && dimensions(a.bounds()) < dimensions(box) * 0.6) {
        const field = s.field(a.bounds(), a.rest.at);
        const support = field.suggest(s.camera);
        if (support) {
          onSet = true;
          poses = defaults(items, new Vector3(...support.at).sub(new Vector3(...a.rest.at)));
        }
      }
      const next = addSource(doc, src.ref, poses);
      id = src.ref.id;
      await s.sync(next.sources, items);
      actors.value = s.items;
      const pos = playhead.value;
      if (!onSet) {
        // A deliberate close-up stays intact when the layout grows. Widen
        // only the active view to reveal an object added next to the set.
        const pose = sample(next, pos);
        s.pose(directed(next, pos, pose.objects), next.clips, pos);
        if (shotAt(next, pos) || next.shots.length < 60) {
          const cam = s.fit(ratio.value, pose.camera);
          change(putShot(next, pos, { ...pose, camera: cam }));
        } else change(next);
      } else change(next);
      select(id);
    });
    if (id && selection.value?.id === id) {
      tool.value = "move";
      all.value = true;
      say(onSet ? "Placed on a surface. Drag to adjust." : "Object added. Choose a surface or drag to adjust.");
    }
    return id;
  }
  async function removeModel(id: string) {
    await task("Removing model", async () => {
      const d = removeSource(reel.value!, id);
      if (d === reel.value) return;
      await stage.value!.sync(d.sources);
      actors.value = stage.value!.items;
      change(d);
      select(actors.value[0].id);
    });
  }
  const takes = useTakes({
    reel,
    source: source.ref,
    playhead,
    poster,
    restore,
    task,
    report,
    notify: say,
    clear() {
      history.value = emptyHistory<State>();
      transaction = undefined;
      toggleHome();
    },
  });
  function toggleHome() {
    tool.value = "orbit";
    all.value = false;
    select(actors.value[0]?.id ?? "");
  }
  function newTake() {
    if (!reel.value || !stage.value) return;
    return takes.duplicate(() => ({
      ...recipe(stage.value!, "still", reel.value),
      title: source.name.slice(0, 114) + " · " + (takes.rows.value.length + 1),
    }));
  }
  const progress = ref<number>();
  let captureJob: AbortController | undefined;
  function cancel() {
    captureJob?.abort();
  }
  async function save(mode: RenderMode, full = true) {
    if (!stage.value || !reel.value || busy.value) return;
    const item = reel.value,
      s = stage.value;
    await task(
      mode === "image" ? "Saving frame" : mode === "glb" ? "Baking 3D motion" : "Rendering movie",
      async () => {
        const job = (captureJob = new AbortController());
        const prevWidth = s.canvas.width,
          prevHeight = s.canvas.height;
        exporting = true;
        progress.value = 0;
        try {
          if (mode === "glb") {
            const { exportScene } = await import("./exportScene");
            await exportScene(s, item, job.signal, (v) => (progress.value = v));
          } else {
            const { capture } = await import("./output");
            job.signal.throwIfAborted();
            await capture(s, item, playhead.value, mode === "mp4", full, job.signal, (v) => {
              progress.value = v;
            });
          }
          say("Download started");
        } catch (error) {
          if (!job.signal.aborted) throw error;
          if (!disposed) say("Export cancelled");
        } finally {
          captureJob = undefined;
          progress.value = undefined;
          exporting = false;
          if (!disposed) {
            s.setSize(prevWidth, prevHeight);
            paint();
          }
        }
      },
    );
  }
  function contextLost() {
    cancel();
    fatal.value = true;
    pause();
    issue.value = "The graphics device stopped. Reopen this scene to recover.";
  }
  onMounted(async () => {
    try {
      if (!canvas.value) throw Error("A canvas is required.");
      const s = await SceneStage.create(canvas.value, library, {
        start: begin,
        camera: setCamera,
        drag: setObject,
        finish,
        select: (id, tap) => {
          if (!freeCamera.value) {
            select(id);
            picked.value = tap;
          }
        },
        focus: (id) => frameObject(id),
        lost: contextLost,
      });
      if (disposed) return s.dispose();
      stage.value = s;
      await s.sync([source.ref]);
      if (disposed) return;
      actors.value = s.items;
      select(actors.value[0].id);
      let launched = !!source.fromView;
      try {
        reel.value = source.fromView ? fromView(s, source.fromView) : recipe(s, "showcase");
      } catch (error) {
        // A room can have enough floor to stand on and no clear camera path.
        if (source.fromView?.film !== "interior") throw error;
        launched = false;
        reel.value = recipe(s, "showcase");
        report(error);
      }
      await takes.initialise(requested, launched);
      if (disposed) return;
      resized = new ResizeObserver(fitWindow);
      resized.observe(canvas.value);
      await nextTick();
      fitWindow();
      s.enable(true);
      prints();
      if (launched) {
        say("New take from your 3D view.");
        if (!preferStill())
          nextTick(() => {
            if (!disposed) play();
          });
      }
    } catch (e) {
      report(e);
      fatal.value = true;
    } finally {
      busy.value = "";
    }
  });
  onBeforeUnmount(() => {
    disposed = true;
    cancel();
    stopFlight();
    cancelAnimationFrame(ticker);
    cancelAnimationFrame(draw);
    cancelAnimationFrame(thumbing);
    clearTimeout(notification);
    clearTimeout(refresh);
    resized?.disconnect();
    lifetime.abort();
    stage.value?.dispose();
  });
  return {
    picked,
    stage,
    reel,
    playhead,
    actors,
    selected,
    selection,
    needsScreen,
    enableScreen,
    playing,
    preview,
    repeat,
    busy,
    issue,
    fatal,
    tool,
    all,
    showGuide,
    placing,
    beginPlacement,
    exploring,
    exploringPan,
    beginExplore,
    compareAngle,
    exploreAction,
    endExplore,
    canWalk,
    walking,
    startWalk,
    walkView,
    finishWalk,
    trackTarget,
    aiming,
    aimMode,
    focusPick,
    aimFeature,
    stopTracking,
    endPlacement,
    aim,
    lastAim,
    landing,
    land,
    floorSelected,
    status,
    thumbs,
    range,
    trim,
    renderedLength,
    beginTrim: begin,
    endTrim: finish,
    stripMode,
    filmFrames,
    toggleStrip,
    duration,
    key,
    segment,
    shotIndex,
    pose,
    object,
    motion,
    values,
    templates,
    ratio,
    undoable,
    redoable,
    play,
    present,
    pause,
    seek,
    goShot,
    relativeShot,
    select,
    frameObject,
    cameraAction,
    cameraTo,
    setCamera,
    beginCamera: begin,
    endCamera: finish,
    previewRecipe,
    useTemplate,
    insert,
    remove,
    reorder,
    arrival,
    length,
    activeCue,
    route,
    startRoute,
    finishRoute,
    cue,
    fitMotion,
    setClip,
    setStyle,
    lamp,
    keyedLights,
    keyLights,
    adjustLight,
    format,
    shot,
    patch,
    part,
    undo,
    add,
    removeModel,
    takes,
    newTake,
    save,
    cancel,
    progress,
    edit,
    say,
  };
}
