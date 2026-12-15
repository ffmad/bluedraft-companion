import { Box3, Euler, Vector3 } from "three";

/** Screen-space study of the solver's part envelopes. All coordinates in mm.
 * A group of screws can have one envelope; these are not the final mesh outlines. */
export function draftingModel(rows: number[][]) {
  const box = new Box3();
  const parts = rows
    .filter((p) => p.length >= 8 && p.every(Number.isFinite) && p[3] > 0 && p[5] > 0 && p[4] >= 0)
    .map((row) => {
      const [x, y, z, w, h, d, cylinder, r, ax = 0, ay = 0, az = 0, color = 0x17253a] = row;
      const rot = new Euler((ax * Math.PI) / 180, (ay * Math.PI) / 180, (az * Math.PI) / 180);
      const contours: Vector3[][] = [[], []];
      const circle = cylinder && Math.abs(w / d - 1) < 0.04;
      const radius = circle ? Math.min(w, d) * 0.5 : Math.max(0, Math.min(r, w / 2, d / 2));
      const steps = circle ? 16 : radius > 0 ? 5 : 0;
      for (let n = 0; n < 2; n++) {
        const py = (n - 0.5) * h;
        for (let c = 0; c < 4; c++) {
          const cx = (c === 0 || c === 3 ? 1 : -1) * (w * 0.5 - radius);
          const cz = (c < 2 ? 1 : -1) * (d * 0.5 - radius);
          for (let k = 0; k <= steps; k++) {
            const theta = Math.PI * 0.5 * (c + k / (steps || 1));
            const point = new Vector3(cx + radius * Math.cos(theta), py, cz + radius * Math.sin(theta))
              .applyEuler(rot)
              .add(new Vector3(x, y, z));
            contours[n].push(point);
            box.expandByPoint(point);
          }
        }
      }
      return { y: y + h / 2, contours, color, area: w * d };
    })
    .sort((a, b) => a.y - b.y || b.area - a.area);
  if (!parts.length) return;
  const center = box.getCenter(new Vector3()),
    size = box.getSize(new Vector3());
  const span = Math.max(size.x, size.y, size.z);
  return { box, center, size, span, parts };
}

const smooth = (x: number) => {
  const f = Math.max(0, Math.min(1, x));
  return f * f * (3 - 2 * f);
};
const cyan = "#95ecff";
const paper = "#dffaff";
const amber = "#ffc273";
type Point = [number, number];

export type DrawingView = NonNullable<ReturnType<typeof drawStudy>>;

export function drawStudy(
  c: CanvasRenderingContext2D,
  model: ReturnType<typeof draftingModel>,
  width: number,
  height: number,
  clock: number,
  resolved: number,
  baked: number,
  ready: number,
  meshAge = -1,
) {
  const px = Math.min(width, height);
  const mx = width / 2;
  const my = height * (width < height * 0.84 ? 0.431 : 0.414);
  const base = Math.min(width * 0.72, height * 0.73);
  c.clearRect(0, 0, width, height);
  c.save();
  c.translate(mx, my);
  c.lineCap = "round";
  const line = (a: Point, b: Point, color = cyan, weight = 1) => {
    c.beginPath();
    c.strokeStyle = color;
    c.lineWidth = weight;
    c.moveTo(...a);
    c.lineTo(...b);
    c.stroke();
  };
  const cross = (x: number, y: number, r: number, color: string) => {
    line([x - r, y], [x + r, y], color);
    line([x, y - r], [x, y + r], color);
  };
  // Datum while extraction and preflight are in progress.
  if (!model || resolved <= 0) {
    const w = base * (0.05 + 0.5 * smooth(clock / 0.5)),
      h = w * 0.59;
    c.globalAlpha = 0.65;
    line([-mx, 0], [mx, 0], cyan + "5f");
    line([0, -my], [0, my], cyan + "5f");
    for (const sign of [-1, 1]) {
      cross(sign * w, h, 6, cyan);
      cross(sign * w, -h, 6, cyan);
    }
    c.strokeStyle = cyan;
    c.setLineDash([2, 7]);
    c.strokeRect(-w, -h, 2 * w, 2 * h);
    c.restore();
    return;
  }
  const { span, center, size, parts } = model;
  const tilt = smooth((resolved - 0.48) / 1.48);
  const burst = smooth((resolved - 0.72) / 0.88) * (1 - smooth(baked / 0.31));
  const lock = smooth(ready / 0.62);
  const yaw = tilt * (-0.32 + 0.14 * Math.sin(0.97 * resolved - 1.8));
  const angle = tilt * (0.81 + 0.08 * Math.sin(0.76 * resolved)) - 0.27 * lock;
  const cy = Math.cos(yaw),
    sy = Math.sin(yaw),
    ct = Math.cos(angle),
    st = Math.sin(angle);
  const stack = 1 + burst * Math.min(1.85, (span * 0.21) / Math.max(size.y, 0.1));
  const vw = cy * size.x + Math.abs(sy) * size.z;
  const vh = ct * (cy * size.z + Math.abs(sy) * size.x) + st * stack * size.y;
  const unit = Math.min(
    (width * (width <= height ? 0.814 : 0.68)) / vw,
    (height * 0.48) / Math.max(vh, 0.001),
    (base * 1.4) / span,
  );
  const proj = (x: number, y: number, z: number): Point => {
    x -= center.x;
    y -= center.y;
    z -= center.z;
    return [(x * cy - z * sy) * unit, ((z * cy + x * sy) * ct - y * st * stack) * unit];
  };
  const drawEdge = (p: Vector3) => proj(p.x, p.y, p.z);
  const { min, max } = model.box;
  const dim = 1 - smooth((resolved - 1.22) / 0.65);
  if (dim > 0.01) {
    c.globalAlpha = dim * smooth(resolved / 0.33);
    for (const x of [min.x, max.x]) {
      const [a, b] = proj(x, center.y, center.z);
      line([a, -my], [a, my], cyan + "36");
      cross(a, b, 4, paper);
    }
    for (const z of [min.z, max.z]) {
      const [, b] = proj(center.x, center.y, z);
      line([-mx, b], [mx, b], cyan + "36");
      cross(0, b, 4, paper);
    }
  }
  const wipe = (smooth(Math.min(meshAge, baked - 0.18) / 0.75) - 0.5) * vw * unit * 1.16 + mx;
  c.save();
  if (meshAge >= 0) {
    c.beginPath();
    c.rect(wipe - mx, -my, width, height);
    c.clip();
  }
  for (const [i, { contours, color, area }] of parts.entries()) {
    const rank = i / parts.length;
    const start = smooth((resolved - rank * 0.42) / 0.25);
    if (start <= 0) continue;
    const coat = meshAge >= 0 ? 0 : smooth((baked - 0.09 - rank * 0.28) / 0.46);
    const light = ((color >> 16) + ((color >> 8) & 255) + (color & 255)) / 3;
    const material = "#" + color.toString(16).padStart(6, "0");
    const upper = contours[1].map(drawEdge),
      lower = contours[0].map(drawEdge);
    const main = area > span ** 2 * 0.3 || light > 165;
    const accent = coat > 0.02 && (Math.max(color >> 16, (color >> 8) & 255, color & 255) > 165 || light > 100);
    const ink = accent ? (light > 165 ? paper : material) : main ? cyan : "#7bd6fd";
    function outline(points: Point[], bottom: boolean) {
      c.beginPath();
      c.moveTo(...points[0]);
      for (let j = 1; j < points.length; j++) c.lineTo(...points[j]);
      c.closePath();
      c.globalAlpha = start * (bottom ? 0.08 : 0.2 + 0.46 * tilt) * (coat > 0.2 ? 0.51 : 1);
      c.fillStyle = coat > 0.2 ? material : bottom ? "#002040" : main ? "#07324b" : "#0c4664";
      c.fill();
      c.globalAlpha = start * (bottom ? 0.41 * tilt : main ? 0.93 : 0.68);
      c.strokeStyle = ink;
      c.lineWidth = (bottom ? 0.95 : main ? 1.65 : 1.2) * Math.min(1.52, Math.max(1, px / 740));
      c.stroke();
    }
    if (tilt > 0.01) {
      outline(lower, true);
      const step = lower.length / 4;
      c.globalAlpha = start * tilt * 0.37;
      for (let j = 0; j < lower.length; j += step) line(lower[j], upper[j], ink, 0.9);
    }
    outline(upper, false);
    if (start < 1) {
      const head = upper[Math.round((upper.length - 1) * start)];
      c.globalAlpha = 1 - start;
      cross(head[0], head[1], 5, paper);
    }
  }
  c.restore();
  const wake = 1 - smooth((resolved - 0.23) / 0.73);
  if (wake > 0) {
    const a = (smooth(resolved / 0.88) - 0.5) * vw * unit * 1.2;
    const b = vh * unit * 0.58;
    const glow = c.createLinearGradient(a - base * 0.11, 0, a, 0);
    glow.addColorStop(0, cyan + "00");
    glow.addColorStop(1, cyan + "40");
    c.globalAlpha = wake;
    c.fillStyle = glow;
    c.fillRect(a - base * 0.11, -b, base * 0.11, 2 * b);
    line([a, -b], [a, b], paper);
  }
  const fontsize = Math.round(Math.max(10, Math.min(22, px * (width <= height ? 0.021 : 0.017))));
  const gap = width <= height ? fontsize * 1.84 : fontsize * 2;
  const dimension = (a: Point, b: Point, length: number, offset: number) => {
    if (length < 0.01) return;
    const span = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const label = Number(length.toFixed(2)) + " mm";
    c.font = "500 " + fontsize + "px ui-monospace, monospace";
    const w = c.measureText(label).width * 0.5 + 8;
    if (span < 2 * w + 12) return;
    c.save();
    c.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
    c.translate(0, offset);
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = paper;
    c.fillText(label, 0, 0);
    for (const sign of [-1, 1]) {
      const end = span * sign * 0.5;
      line([sign * w, 0], [end, 0], cyan + "aa", 0.9);
      line([end, -offset * 0.73], [end, Math.sign(offset) * 6], cyan + "aa", 0.9);
      line([end - 3, 3], [end + 3, -3], paper, 1.3);
    }
    c.restore();
  };
  c.globalAlpha = smooth((resolved - 0.14) / 0.29) * (1 - lock);
  dimension(proj(min.x, max.y, min.z), proj(max.x, max.y, min.z), size.x, -gap);
  c.globalAlpha *= 1 - tilt;
  dimension(proj(min.x, max.y, min.z), proj(min.x, max.y, max.z), size.z, gap);
  if (meshAge < 0 && baked > 0 && baked < 0.66) {
    c.globalAlpha = Math.sin((baked / 0.66) * Math.PI) * 0.88;
    const y = vh * unit * (baked / 0.66 - 0.5);
    const w = (vw * unit) / 2 + 10;
    for (const sign of [-1, 1]) cross(sign * w, y, 5, amber);
  }
  const reveal = Math.min(meshAge, baked - 0.18);
  if (reveal >= 0 && reveal < 0.75) {
    const x = wipe - mx;
    const y = vh * unit * 0.54;
    c.globalAlpha = Math.sin((reveal / 0.75) * Math.PI);
    line([x, -y], [x, y], cyan + "70");
    for (const sign of [-1, 1]) cross(x, y * sign, 4, paper);
  }
  c.restore();
  return { unit, span, wipe, age: meshAge, my, cy, sy, ct, st };
}
