import { reactive } from "vue";
import {
  type Environment,
  type Op,
  type Path,
  type V2,
  type V3,
  type SiteLine,
  type Stroke,
  type Placed,
  unique,
  copy,
  clamp,
} from "./document.ts";
import { type Edit, type Tool, removePath, smoothGrade } from "./history.ts";
import type { Viewport, RayHit } from "./viewport.ts";
import { floorAt } from "./navigation.ts";
import { sourceFor } from "./objects.ts";

export type Action =
  "" | "drawing" | "move" | "place" | "pad" | "line" | "peak" | "emitter" | "passage" | "anchor";
export type BuildTab = "pad" | "line" | "passage";
export function workshop(
  doc: Environment,
  view: () => Viewport,
  change: (k?: Edit) => void,
  finish: () => void,
  help: (v: string) => void,
  signal: AbortSignal,
) {
  const s = reactive({
    tool: null as Tool | null,
    action: "" as Action,
    op: "raise" as Op,
    radius: Math.round(doc.terrain.span * 0.039 * 10) / 10,
    strength: 1.5,
    paint: 0.89,
    light: 0,
    lightTab: "Sky",
    path: 0,
    knot: 0,
    curve: [] as V3[],
    style: "road" as Path["kind"],
    item: 0,
    pad: 0,
    line: 0,
    passage: 0,
    peak: 0,
    tab: "pad" as BuildTab,
    fit: "rail" as SiteLine["kind"],
    first: null as V3 | null,
    newAsset: undefined as Placed | undefined,
    waiting: false,
    spot: null as V3 | null,
    search: "",
    layer: 0,
    clock: "Clear",
    span: 50,
  });
  let stroke: Stroke | undefined;
  let first: { x: number; y: number } | undefined;
  let lockedLevel: number | undefined;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const snap = (p: V3) => p.map(round) as V3;
  const at = (v: V3): V2 => [v[0], v[2]];
  function guides() {
    const v = view();
    if (!v?.field) return;
    const fixing = s.action === "anchor";
    const points =
      s.action === "drawing"
        ? s.curve
        : s.first
          ? [s.first]
          : s.tool === "Paths"
            ? (doc.paths[s.path]?.points ?? [])
            : s.tool === "Build" && s.tab === "line" && doc.stage.lines?.[s.line]
              ? [doc.stage.lines[s.line].from, doc.stage.lines[s.line].to]
              : [];
    v.setGuides(points, s.action === "drawing" ? points.length - 1 : s.knot);
    v.mode =
      s.tool === "Sculpt"
        ? "sculpt"
        : fixing
          ? "edit"
          : s.action === "drawing" || s.action === "line"
            ? "draw"
            : s.action
              ? "place"
              : "inspect";
    v.terrain.cursor(0, 0, 0);
  }
  function cancel() {
    s.first = null;
    s.action = "";
    s.curve = [];
    s.newAsset = undefined;
    lockedLevel = undefined;
    if (stroke) {
      stroke = undefined;
      finish();
    }
    guides();
  }
  function open(t: Tool | null, force = false) {
    cancel();
    s.tool = s.tool === t && !force ? null : t;
    s.spot = null;
    if (t) view()?.orbit();
    guides();
  }
  function action(kind: Action) {
    const same = kind === s.action;
    cancel();
    if (!same) s.action = kind;
    guides();
  }
  function commit(what: Edit = "terrain") {
    change(what);
    finish();
    guides();
  }
  function sync() {
    s.path = clamp(s.path, 0, Math.max(0, doc.paths.length - 1));
    s.knot = clamp(s.knot, 0, Math.max(0, (doc.paths[s.path]?.points.length ?? 1) - 1));
    s.pad = clamp(s.pad, 0, Math.max(0, doc.pads.length - 1));
    s.line = clamp(s.line, 0, Math.max(0, (doc.stage.lines ?? []).length - 1));
    s.passage = clamp(s.passage, 0, Math.max(0, doc.stage.corridors.length - 1));
    s.peak = clamp(s.peak, 0, Math.max(0, doc.terrain.peaks.length - 1));
    s.light = clamp(s.light, 0, Math.max(0, (doc.stage.lights?.length ?? 1) - 1));
    s.item = clamp(s.item, 0, Math.max(0, doc.stage.objects.length - 1));
    cancel();
  }
  function makePath() {
    if (s.curve.length < 2) return;
    const width = Math.min(doc.terrain.span * 0.14, s.style === "road" ? 7.2 : s.style === "trail" ? 3.4 : 5.2);
    const id = unique(
      s.style === "road" ? "Road" : s.style === "stream" ? "Stream" : "Trail",
      doc.paths.map((p) => p.id),
    );
    doc.paths.push({
      id,
      kind: s.style,
      points: s.curve.map(snap),
      width,
      shoulder: Math.min(doc.terrain.span * 0.14, width * 1.65),
      crown: s.style === "stream" ? 0.18 : 0.04,
    });
    s.path = doc.paths.length - 1;
    s.knot = 0;
    if (s.style === "road") smoothGrade(doc, s.path);
    cancel();
    commit();
  }
  function splitSegment() {
    const path = doc.paths[s.path];
    if (!path || path.points.length >= 96) return;
    const k = Math.min(s.knot, path.points.length - 2),
      a = path.points[k],
      b = path.points[k + 1];
    if (Math.hypot(a[0] - b[0], a[2] - b[2]) < 0.06) return;
    path.points.splice(k + 1, 0, a.map((x, i) => (x + b[i]) * 0.5) as V3);
    s.knot = k + 1;
    commit();
  }
  function removeKnot() {
    const path = doc.paths[s.path];
    if (!path || path.points.length < 3) return;
    path.points.splice(s.knot, 1);
    sync();
    commit();
  }
  function dropPath() {
    removePath(doc, s.path);
    sync();
    commit();
  }
  function dropObject() {
    const [p] = doc.stage.objects.splice(s.item, 1);
    if (!p) return;
    doc.stage.lights = doc.stage.lights?.filter((l) => l.mount !== p.id);
    for (const c of doc.stage.views)
      if (c.blocking) {
        if (c.blocking.travel?.actor === p.id) delete c.blocking.travel;
        c.blocking.clips = c.blocking.clips.filter((l) => l.actor !== p.id);
      }
    sync();
    commit("objects");
  }
  function brush(p: V3, phase: "start" | "drag" | "end") {
    if (phase === "start") {
      if (doc.strokes.length >= 512) {
        help("The brush layer limit is 512. Remove a stroke first.");
        return;
      }
      stroke = {
        op: s.op,
        radius: s.radius,
        strength: s.op === "raise" || s.op === "lower" ? s.strength : s.paint,
        level: lockedLevel ?? p[1],
        points: [],
      };
      doc.strokes.push(stroke);
    }
    if (!stroke) return;
    const last = stroke.points.at(-1);
    if (!last || Math.hypot(p[0] - last[0], p[2] - last[1]) > Math.max(0.05, s.radius * 0.13)) {
      if (stroke.points.length < 1024) {
        stroke.points.push(at(p));
        change("terrain");
      }
    }
    if (phase === "end") {
      stroke = undefined;
      finish();
    }
  }
  async function pickModel(id: string) {
    if (!id || s.waiting) return;
    s.waiting = true;
    cancel();
    try {
      const source = await sourceFor(view().models.projects, id, signal);
      if (signal.aborted || s.tool !== "Models") return;
      const { project, revision, asset } = source.ref;
      s.newAsset = {
        id: crypto.randomUUID(),
        project,
        asset,
        revision,
        label: source.name.slice(0, 100),
        at: [0, 0, 0],
        yaw: 0,
        center: true,
        scale: 1,
      };
      s.action = "place";
      guides();
    } catch (e) {
      if (!signal.aborted) help(e instanceof Error ? e.message : String(e));
    } finally {
      s.waiting = false;
    }
  }
  function duplicate() {
    const p = doc.stage.objects[s.item];
    if (!p) return;
    s.newAsset = { ...copy(p), id: crypto.randomUUID(), label: p.label.slice(0, 90) + " copy", ride: undefined };
    s.action = "place";
    guides();
  }
  function linkRoute(path: string) {
    const item = doc.stage.objects[s.item],
      model = view().models.active.get(item?.id);
    if (!item || !model) return;
    for (const view of doc.stage.views)
      if (view.blocking) {
        if (view.blocking.travel?.actor === item.id) delete view.blocking.travel;
        if (path) view.blocking.clips = view.blocking.clips.filter((c) => c.actor !== item.id);
      }
    if (!path) {
      item.at = model.position;
      item.fixed = true;
      item.yaw = ((model.pose?.yaw ?? 0) * 180) / Math.PI;
      delete item.ride;
    } else {
      const h = model.size.y,
        d = model.size.z;
      const axles: string[] = [];
      model.mesh.traverse((n) => {
        if (n.name && /axle|wheel.?pivot|pivot.?wheel/i.test(n.name)) axles.push(n.name);
      });
      item.ride = {
        path,
        diameter: Math.max(0.08, h * 0.36),
        front: d * 0.31,
        rear: -d * 0.31,
        track: model.size.x * 0.69,
        eye: [0, h * 0.82, d * 0.41],
        axles: axles.slice(0, 32),
        lamps: [],
      };
    }
    commit("objects");
  }
  function addFootprint() {
    const item = doc.stage.objects[s.item],
      m = view().models.active.get(item?.id);
    if (!m || !item || doc.pads.length >= 128) return;
    const box = m.box();
    item.fixed = true;
    item.at = m.position;
    doc.pads.push({
      at: [box.x, box.y, box.z],
      size: [Math.min(box.width + 0.5, doc.terrain.span), Math.min(box.depth + 0.5, doc.terrain.span)],
      yaw: item.yaw,
      feather: Math.min(3, doc.terrain.span),
      hardscape: true,
    });
    s.pad = doc.pads.length - 1;
    commit();
  }
  function place(p: V3) {
    if (s.action === "drawing") {
      if (s.curve.length >= 96) return;
      const last = s.curve.at(-1);
      if (!last || Math.hypot(p[0] - last[0], p[2] - last[2]) > 0.08) s.curve.push(p);
      guides();
      return;
    }
    if (s.action === "line") {
      if (!s.first) {
        s.first = p;
        guides();
        return;
      }
      const isWall = s.fit === "wall";
      const length = Math.hypot(s.first[0] - p[0], s.first[2] - p[2]);
      if ((s.fit === "wall" || s.fit === "rail") && length < 0.16) {
        help("Choose two separate points for the line.");
        return;
      }
      const item: SiteLine = {
        kind: s.fit,
        from: [s.first[0], 0, s.first[2]],
        to: [p[0], 0, p[2]],
        height: isWall ? 1.6 : s.fit === "light" ? 3.7 : 1.05,
        width: isWall ? 0.43 : 0.15,
        interval: Math.max(s.fit === "light" ? 12 : 3.4, length / 200),
      };
      doc.stage.lines ??= [];
      doc.stage.lines.push(item);
      s.line = doc.stage.lines.length - 1;
      cancel();
      commit("site");
      return;
    }
    if (s.action === "emitter") {
      const all = (doc.stage.lights ??= []);
      if (all.length >= 64) return;
      all.push({
        label: unique(
          "Point",
          all.map((l) => l.label),
        ),
        at: [p[0], p[1] + 2.5, p[2]],
        color: "#ffb27b",
        power: 24,
        reach: 10,
        glow: 1.8,
      });
      s.light = all.length - 1;
      cancel();
      commit("objects");
      return;
    }
    if (s.action === "peak") {
      const w = doc.terrain.span * 0.17;
      doc.terrain.peaks.push({ at: at(p), size: [w, w], rise: w * 0.47, yaw: 0 });
      s.peak = doc.terrain.peaks.length - 1;
      cancel();
      commit();
      return;
    }
    if (s.action === "pad") {
      const width = Math.min(doc.terrain.span * 0.21, 12);
      doc.pads.push({ at: p, size: [width, width], feather: width * 0.25, hardscape: true });
      s.pad = doc.pads.length - 1;
      cancel();
      commit();
      return;
    }
    if (s.action === "passage") {
      doc.stage.corridors.push({
        at: p,
        yaw: 0,
        grading: "level",
        width: 7,
        height: 5.6,
        depth: Math.min(24, doc.terrain.span * 0.5),
        spacing: 4.5,
      });
      s.passage = doc.stage.corridors.length - 1;
      cancel();
      commit("site");
      return;
    }
    if (s.action === "anchor" && doc.paths[s.path]) {
      const path = doc.paths[s.path],
        k = s.knot;
      if (path.points.some((q, i) => Math.abs(k - i) === 1 && Math.hypot(p[0] - q[0], p[2] - q[2]) < 0.08)) return;
      path.points[k] = p;
      cancel();
      commit();
      return;
    }
    if (s.action === "place" && s.newAsset) {
      doc.stage.objects.push({ ...s.newAsset, at: [p[0], s.newAsset.fixed ? p[1] : 0, p[2]] });
      s.item = doc.stage.objects.length - 1;
      cancel();
      commit("objects");
      return;
    }
    if (s.action === "move") {
      const item = doc.stage.objects[s.item];
      if (!item) return;
      item.at = [p[0], item.fixed ? p[1] : item.at[1], p[2]];
      cancel();
      commit("objects");
    }
  }
  function input(phase: string, hit: RayHit | null) {
    if (phase === "cancel") {
      cancel();
      return;
    }
    const v = view(),
      field = v.field;
    if (!v || !field) return;
    if (!hit) {
      v.terrain.cursor(0, 0, 0);
      if (phase === "end" && stroke) {
        stroke = undefined;
        finish();
      }
      return;
    }
    const p = snap(hit.pos);
    if (phase === "tap") {
      if (hit.item) {
        const i = doc.stage.objects.findIndex((o) => o.id === hit.item);
        if (i !== -1) {
          s.item = i;
          open("Models", true);
        }
      } else if (hit.evt.detail === 2) v.focus(p[0], p[2]);
      else if (s.tool === "Paths" && doc.paths[s.path]) {
        let best = Infinity;
        doc.paths[s.path].points.forEach((a, i) => {
          const d = Math.hypot(a[0] - p[0], a[2] - p[2]);
          if (d < best) {
            best = d;
            s.knot = i;
          }
        });
        guides();
      }
      return;
    }
    s.spot = p;
    const sculpt = s.tool === "Sculpt";
    v.terrain.cursor(
      p[0],
      p[2],
      sculpt ? s.radius : Math.max(field.pitch, 0.39),
      s.op === "lower" && sculpt ? 0xffaf77 : 0x68f8dd,
    );
    if (sculpt && (phase === "start" || phase === "drag" || phase === "end")) {
      brush(p, phase);
      return;
    }
    if (phase === "start") first = { x: hit.x, y: hit.y };
    if (phase === "end" && first) {
      place(p);
      first = undefined;
    }
  }
  return {
    s,
    open,
    cancel,
    sync,
    action,
    commit,
    guides,
    makePath,
    splitSegment,
    removeKnot,
    dropPath,
    dropObject,
    pickModel,
    duplicate,
    linkRoute,
    addFootprint,
    input,
  };
}
export type Workshop = ReturnType<typeof workshop>;
