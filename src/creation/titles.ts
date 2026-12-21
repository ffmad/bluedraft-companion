import { Box3, Vector3 } from "three";
import { deckControls, type Contact } from "./control";
import { faderTrail, scratchTrail, sliders, startAt, length as setLength } from "./take";
import { chapterName, beat, chapters, chapterAt, clamp, DURATION, lerp, pulse, smooth } from "./score";
import type { CreationScene } from "./scene";
import { phaseAt, statusLabels, type Journal } from "./journal";

type Point = [number, number];
export type Captions = "story" | "minimal" | "clean";
const ice = "#ecfbff",
  cyan = "#7cf8ff",
  apricot = "#ffac65";
const sans = '"Helvetica Neue",Helvetica,Arial,sans-serif';
const mono = 'ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace';
const point = new Vector3(),
  box = new Box3();

/** Render vector lettering at delivery resolution. Film frames are independent
 * of DOM controls, hover states, current zoom and wall-clock time. */
export function titleFrame(
  canvas: HTMLCanvasElement,
  scene: CreationScene,
  seconds: number,
  style: Captions,
  coverTitle?: string,
  duration = DURATION,
  replay?: Journal,
  directed = false,
) {
  const c = canvas.getContext("2d")!;
  const w = canvas.width,
    h = canvas.height,
    portrait = h > w,
    u = Math.min(w / 1040, h / 765);
  const t = seconds,
    info = scene.info,
    deck = !!info.title,
    x = w * 0.046,
    y = portrait ? h * 0.057 : h * 0.075;
  c.clearRect(0, 0, w, h);
  if (style === "clean") return;
  c.save();
  const project = (v: Vector3): Point => {
    v.project(scene.camera);
    return [(1 + v.x) * w * 0.5, (1 - v.y) * h * 0.5];
  };
  const anchor = (name: string, tx = 0.5, ty = 0.5, tz = 0.5): Point => {
    const mesh = scene.parts.find((p) => p.mesh.name === name)!.mesh;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box.copy(mesh.geometry.boundingBox!);
    const p = point.set(tx, ty, tz).multiply(box.getSize(new Vector3())).add(box.min).applyMatrix4(mesh.matrixWorld);
    return project(p);
  };
  function text(
    str: string,
    a: number,
    b: number,
    size: number,
    align: CanvasTextAlign = "left",
    color = ice,
    type = false,
    weight = 600,
  ) {
    const px = size * u;
    c.fillStyle = color;
    c.font = weight + " " + px + "px " + (type ? mono : sans);
    c.letterSpacing = (type ? 0.025 : -0.036) * px + "px";
    c.textAlign = align;
    c.textBaseline = "middle";
    c.fillText(str, a, b);
    return c.measureText(str).width;
  }
  function line(ps: Point[], color = ice, thickness = 1.5) {
    c.beginPath();
    ps.forEach(([a, b], i) => (i ? c.lineTo(a, b) : c.moveTo(a, b)));
    c.strokeStyle = color;
    c.lineWidth = Math.max(0.65, thickness * u);
    c.stroke();
  }
  function dot([a, b]: Point, r: number, color = ice) {
    c.fillStyle = color;
    c.beginPath();
    c.arc(a, b, r * u, 0, Math.PI * 2);
    c.fill();
  }
  function fade(opacity: number, draw: () => void) {
    if (opacity <= 0) return;
    c.save();
    c.globalAlpha *= clamp(opacity);
    draw();
    c.restore();
  }
  function mark(a: number, b: number, r: number, opacity: number) {
    fade(opacity, () => {
      c.translate(a, b);
      const s = r * u;
      c.lineJoin = "round";
      const p = (i: number): Point => [s * Math.sin((i * Math.PI) / 3), -s * Math.cos((i * Math.PI) / 3)];
      line([p(0), p(1), p(2), p(3), p(4), p(5), p(0)], ice, r * 0.134);
      line([p(5), [0, 0], p(1)], ice, r * 0.134);
      line([[0, 0], p(3)], ice, r * 0.134);
      dot(p(0), r * 0.27, "#041120");
      dot(p(0), r * 0.183, cyan);
      text("Bluedraft", s * 1.42, 0.04 * s, r * 1.65, "left", ice, false, 650);
    });
  }
  function measure(a: Point, b: Point, label: string, amount: number, normal: number = 1) {
    c.save();
    c.translate(...a);
    c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
    const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const radius = length * 0.5 * amount;
    const m = length * 0.5;
    c.translate(0, normal * 35 * u);
    const gap = label.length * 10 * u;
    for (const side of [-1, 1]) {
      const start = m + radius * side;
      line(
        [
          [start, 0],
          [m + side * Math.min(gap, radius), 0],
        ],
        cyan,
        1.35,
      );
      if (radius > gap + 12 * u)
        line(
          [
            [start - side * 10 * u, -3.5 * u],
            [start, 0],
            [start - side * 10 * u, 3.5 * u],
          ],
          ice,
          1.75,
        );
      line(
        [
          [start, 7 * u],
          [start, -7 * u],
        ],
        ice,
        1.75,
      );
    }
    fade(smooth(0.38, 0.88, amount), () => text(label, m, 0, portrait ? 30 : 26, "center", ice, true));
    c.restore();
  }
  function leader(name: string, from: Point, to: Point, side: number, amount: number) {
    fade(amount, () => {
      const [a, b] = from,
        [tx, ty] = to;
      const elbow: Point = [tx - side * 34 * u, ty];
      const end = Math.min(1, amount * 1.44);
      line([from, [lerp(a, elbow[0], end), lerp(b, ty, end)]], cyan, 1.4);
      line([elbow, to], ice, 1.5);
      dot(from, 6.7, "#032b3b");
      dot(from, 4.2, cyan);
      text(name, tx + side * 11 * u, ty, portrait ? 29 : 24, side === 1 ? "left" : "right");
    });
  }
  const story = style === "story";
  if (scene.context === "cafe" && !replay && coverTitle === undefined && !directed) {
    // Presentation only. Build times and provenance have their own receipt overlay.
    const ink = scene.presentation === "paper" && t < 18;
    c.textBaseline = "middle";
    c.fillStyle = ink ? "#442f1d" : "#fff6db";
    c.shadowColor = "rgba(25,13,3,.55)";
    c.shadowBlur = ink ? 0 : 8 * u;
    const markSize = (portrait ? 35 : 24) * u;
    c.font = "600 " + markSize + "px " + sans;
    c.fillText("Bluedraft", x, y);
    if (story) {
      const beats: [number, number, string][] = [
        [0.75, 3.1, "Draw"],
        [3.3, 6, "Shape"],
        [6.2, 9.4, "Glaze"],
        [10.1, 17.4, "Assemble"],
        [17.6, 21.2, "Finish"],
        [21.5, 25.75, "In context"],
      ];
      for (const [a, b, name] of beats)
        fade(pulse(t, a, b, 0.38), () => {
          c.textAlign = "right";
          c.fillText(name, w - x, y);
        });
      fade(smooth(28.5, 29.7, t), () => {
        const wash = c.createLinearGradient(0, h * 0.72, 0, h);
        wash.addColorStop(0, "rgba(34,15,4,0)");
        wash.addColorStop(1, "rgba(30,14,3,.8)");
        c.fillStyle = wash;
        c.fillRect(0, h * 0.72, w, h * 0.28);
        c.fillStyle = "#fff6df";
        c.textAlign = "left";
        c.font = "500 " + (portrait ? 50 : 40) * u + "px " + sans;
        c.fillText("Design anything. At any scale.", x, h - y, w - x * 2);
      });
    }
    c.restore();
    return;
  }
  const end = pulse(t, 27.98, 31.07, 0.48);
  const index = chapterAt(t);

  const small = portrait ? 27 : 23;
  // Reserve contrast even when a light card sweeps across a corner.
  const topShade = c.createLinearGradient(0, 0, 0, Math.min(207 * u, h * 0.225));
  topShade.addColorStop(0, "rgba(0,5,14,.5)");
  topShade.addColorStop(1, "rgba(0,5,14,0)");
  c.fillStyle = topShade;
  c.fillRect(0, 0, w, h * 0.24);
  if (story && t > 8) {
    const height = Math.min(h * 0.21, 196 * u);
    const wash = c.createLinearGradient(0, h - height, 0, h);
    wash.addColorStop(0, "rgba(0,6,16,0)");
    wash.addColorStop(1, "rgba(0,6,16,.62)");
    c.fillStyle = wash;
    c.fillRect(0, h - height, w, height);
  }
  c.shadowBlur = 6 * u;
  c.shadowColor = "rgba(1,7,14,.58)";
  if (replay) {
    const elapsed = Math.min(t, replay.elapsed);
    mark(x + 16 * u, y, portrait ? 21 : 17, 1);
    if (story) {
      text("Build replay", w - x, y, portrait ? 35 : 29, "right");
      const base = h - y;
      const phase = phaseAt(replay, elapsed);
      const label =
        phase === "complete" ? (info.receipt?.preview ? "Preview ready" : "Model verified") : statusLabels[phase];
      const size = portrait ? 54 : 46;
      const ticker = text(
        elapsed.toFixed(2) + " s",
        w - x,
        base - 72 * u,
        portrait ? 36 : 30,
        "right",
        cyan,
        true,
        530,
      );
      const available = w - 2 * x - ticker - 44 * u;
      c.font = "600 " + size * u + "px " + sans;
      const fit = Math.min(1, available / c.measureText(label).width);
      text(label, x, base - 72 * u, size * fit);
      const comment =
        phase === "complete" && info.receipt
          ? "Built in " + (info.receipt.elapsed / 1000).toFixed(2) + " s"
          : info.receipt?.preview
            ? "Preview from a saved blueprint"
            : "From a saved blueprint";
      text(comment, x, base - 128 * u, portrait ? 30 : 24, "left", ice, false, 460);
      const bar = (sec: number) => x + (w - 2 * x) * clamp(sec / Math.max(0.001, replay.elapsed));
      for (const [i, mark] of replay.events.entries()) {
        const b = bar(replay.events[i + 1]?.at ?? replay.elapsed);
        const a = bar(mark.at);
        const l = b - a - Math.min(5 * u, (b - a) * 0.18);
        c.fillStyle = "#a1cfff40";
        c.fillRect(a, base - 6 * u, l, 6 * u);
        const played = clamp(bar(elapsed) - a, l);
        if (played > 0) {
          c.fillStyle = cyan;
          c.fillRect(a, base - 6 * u, played, 6 * u);
        }
      }
    }
    c.restore();
    return;
  }
  if (coverTitle !== undefined) {
    const edge = portrait ? w * 0.068 : w * 0.057;
    const top = portrait ? Math.min(w * 0.092, h * 0.075) : h * 0.1;
    mark(edge + u * (portrait ? 32 : 22), top, portrait ? 32 : 22, 1);
    if (story) {
      const specs =
        info.parts +
        (info.parts === 1 ? " part" : " parts") +
        (info.joints ? "   /   " + info.joints + (info.joints === 1 ? " joint" : " joints") : "");
      const width = text("00:" + duration, w - edge, top, portrait ? 34 : 24, "right", ice, true, 530);
      const start = w - edge - width - 46 * u;
      c.fillStyle = cyan;
      c.beginPath();
      c.moveTo(start, top - u * 11);
      c.lineTo(start + 18 * u, top);
      c.lineTo(start, top + u * 11);
      c.fill();
      const maxWidth = portrait ? w - 2 * edge : w * 0.345;
      const size = portrait ? 153 : 92;
      c.font = "650 " + size * u + "px " + sans;
      c.letterSpacing = -0.057 * size * u + "px";
      const title = coverTitle.replace(/\s+/g, " ").trim();
      const font = Math.min(size, (maxWidth * size) / Math.max(1, c.measureText(title).width));
      const ty = portrait ? h * (h / w > 1.5 ? 0.211 : 0.204) : h * 0.47;
      c.font = "650 " + font * u + "px " + sans;
      c.letterSpacing = -0.057 * font * u + "px";
      c.textAlign = "left";
      c.textBaseline = "middle";
      c.fillStyle = ice;
      c.fillText(title, edge - u * font * 0.055, ty, maxWidth);
      const base = portrait ? h - top : ty + font * 0.92 * u + 6 * u;
      text(specs, edge, base, portrait ? 31 : 22, "left", cyan, true, 530);
      if (deck) {
        const tx = portrait ? w - edge - 10 * u : edge + 120 * u;
        const b = portrait ? base : h - top;
        for (let i = 0; i < 23; i++) {
          const x = tx - i * 5 * u;
          const z = (4 + Math.abs(Math.sin(i * 0.62) * Math.cos(i * 0.27)) * 13) * u;
          line(
            [
              [x, b - z],
              [x, b + z],
            ],
            i < 6 ? apricot : cyan,
            2.7,
          );
        }
      }
    }
    c.restore();
    return;
  }
  mark(x + (16 + 11 * end) * u, y + 19 * u * end, lerp(portrait ? 21 : 17, portrait ? 38 : 27, end), 1);
  if (story) {
    const act = chapters[index],
      start = index === 0 ? 1 : smooth(act.at, act.at + 0.3, t),
      next = index === 4 ? 28 : chapters[index + 1].at;
    const f = start * smooth(next, next - 0.18, t) + smooth(31.33, 32, t);
    fade(f, () => {
      const tx = w - x,
        ty = y;
      const label = chapterName(t > 31 ? 0 : index, info);
      const width = text(label, tx, ty, portrait ? 39 : 33, "right");
      text("0" + (t > 31 ? 1 : index + 1), tx - width - 15 * u, ty + 1 * u, small, "right", cyan, true, 500);
    });
    if (deck) {
      if (!directed)
        fade(pulse(t, 0.79, 1.78, 0.25), () => {
          const [a, b] = anchor("jog_platter_left", 0.5, 1);
          const v = smooth(0.79, 1.02, t);
          const r = 98 * u;
          c.fillStyle = "rgba(3,29,47,.91)";
          c.fillRect(a - r, b - 27 * u, 2 * r, 54 * u);
          line(
            [
              [a - r * v, b - 27 * u],
              [a + r * v, b - 27 * u],
            ],
            cyan,
            1.3,
          );
          line(
            [
              [a - r * v, b + 27 * u],
              [a + r * v, b + 27 * u],
            ],
            cyan,
            1.3,
          );
          const diameter = scene.parts.find((p) => p.mesh.name === "jog_platter_left")!.mesh;
          text(
            "Ø " + Math.round(diameter.geometry.boundingBox!.getSize(point).x * 1000) + " mm",
            a,
            b,
            33,
            "center",
            ice,
            true,
          );
        });
      const dimension = pulse(t, 1.86, 3.52, 0.43);
      if (!directed)
        fade(dimension, () => {
          const a = anchor("top_aluminum_plate", 0, 1, 0),
            b = anchor("top_aluminum_plate", 1, 1, 0);
          const d = anchor("top_aluminum_plate", 0, 1, 1);
          measure(d, anchor("top_aluminum_plate", 1, 1, 1), Math.round(info.width) + " mm", dimension);
          measure(a, d, Math.round(info.depth) + " mm", dimension);
        });
      if (!directed && t >= 8 && t < 10.65) {
        if (portrait) {
          leader(
            "Platters",
            anchor("jog_platter_right", 0.43, 0.6, 0.75),
            [w * 0.55, h * 0.2],
            1,
            pulse(t, 8.56, 10.32, 0.21),
          );
          leader(
            "Mainboard",
            anchor("mainboard_pcb__main_pcb", 0.33, 0.9, 0.8),
            [w * 0.5, h * 0.83],
            -1,
            pulse(t, 8.08, 10.64, 0.24),
          );
        } else {
          leader(
            "Platters",
            anchor("jog_platter_right", 0.56, 0.65, 0.8),
            [w * 0.828, h * 0.23],
            1,
            pulse(t, 8.56, 10.32, 0.21),
          );
          leader(
            "Faceplate",
            anchor("top_aluminum_plate", 0.055, 0.8, 0.87),
            [w * 0.156, h * 0.406],
            -1,
            pulse(t, 8.28, 10.4, 0.2),
          );
          leader(
            "Mainboard",
            anchor("mainboard_pcb__main_pcb", 0.22, 0.95, 0.86),
            [w * 0.169, h * 0.76],
            -1,
            pulse(t, 8.08, 10.42, 0.24),
          );
        }
      }
      const stamp = pulse(t, 10.72, 15.97, 0.28);
      fade(stamp, () => {
        const count = scene.parts.filter((p) => t >= p.cue.land).length;
        text(count + " / " + info.parts, x, h - y, portrait ? 35 : 29, "left", ice, true);
      });
      fade(pulse(t, 15.96, 17.99, 0.3), () => text("Brushed aluminum", x, h - y, portrait ? 38 : 31));
      fade(pulse(t, 18.02, 19.94, 0.3), () => text("Screen print", x, h - y, portrait ? 38 : 30));
      const take = scene.take;
      if (take && t >= startAt && t < startAt + setLength) {
        // Show exactly where the performer grabbed the record or slider.
        // Reproject after the camera move for each aspect and shutter.
        const controls = deckControls(scene, canvas, true);
        const drawContact = (contact: Contact, travel: number, alpha: number, color: string) => {
          const stroke = controls.track(contact, travel);
          if (!stroke) return;
          c.save();
          c.strokeStyle = color;
          c.fillStyle = color;
          c.lineCap = "round";
          c.globalAlpha *= alpha;
          const a = c.globalAlpha;
          const path = (d: string, size: number, opacity: number) => {
            c.lineWidth = size * u;
            c.globalAlpha = a * opacity;
            c.stroke(new Path2D(d));
          };
          path(stroke.base, 2, 0.62);
          if (stroke.follow) {
            path(stroke.follow, 15, 0.23);
            path(stroke.follow, 5, 1);
          }
          c.beginPath();
          c.arc(stroke.x, stroke.y, 17 * u, 0, Math.PI * 2);
          c.globalAlpha = a * 0.24;
          c.fill();
          c.beginPath();
          c.arc(stroke.x, stroke.y, 8 * u, 0, Math.PI * 2);
          c.globalAlpha = a;
          c.fillStyle = "#072032";
          c.fill();
          c.lineWidth = 2.6 * u;
          c.stroke();
          c.restore();
        };
        for (const side of [0, 1]) {
          const trace = scratchTrail(take, t, side);
          if (trace)
            drawContact(
              { type: "spin", deck: side, angle: trace.angle },
              trace.travel,
              trace.fade,
              side ? apricot : cyan,
            );
        }
        for (const slider of scene.sliders) {
          const channel = sliders.indexOf(slider.clip);
          const trace = channel >= 0 ? faderTrail(take, t, channel) : undefined;
          if (trace)
            drawContact(
              { type: "slide", slider, value: trace.value },
              trace.value,
              trace.fade,
              !channel ? ice : channel % 2 ? cyan : apricot,
            );
        }
      }
      fade(pulse(t, 21.98, 27.99, 0.26), () => {
        const a = w - x,
          b = h - y;
        const dw = text(info.custom ? "CUSTOM MIX" : "120 BPM", a, b, small, "right", ice, true);
        for (let i = 0; i < 7; i++) {
          const px = a - dw - u * (20 + 6 * i);
          const len = u * (3 + beat(t) * 7 + (5 + Math.sin(i * 0.52 + t * 20) * 4) * Math.sin(i * 0.4));
          line(
            [
              [px, b - len],
              [px, b + len],
            ],
            i < 2 ? apricot : cyan,
            3.1,
          );
        }
      });
    }
  }
  if (story)
    fade(end, () => {
      const run = info.receipt;
      if (run) {
        const px = portrait ? 29 : 23;
        const label = run.preview ? "Preview from blueprint" : "Rebuilt from blueprint";
        text(
          label + " in " + (run.elapsed / 1000).toFixed(2) + " s",
          x,
          y + (portrait ? 95 : 76) * u,
          px,
          "left",
          ice,
          false,
          500,
        );
      }
      if (info.title) text(info.title, x, h - y, portrait ? 40 : 32);
      const count = info.joints
        ? info.parts + " parts  /  " + info.joints + (info.joints === 1 ? " joint" : " joints")
        : info.parts + (info.parts === 1 ? " part" : " parts");
      text(count, w - x, h - y, small, "right", cyan, true, 500);
    });
  c.restore();
}
