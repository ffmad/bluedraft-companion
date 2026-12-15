import { Matrix4, Raycaster, Vector2, Vector3, type Mesh, type Camera } from "three";
import type { BlueprintPart } from "../types";
import { humanizeLabel } from "./labels.ts";

export const wantsPartLabels = (query: string) => {
  const values = new URLSearchParams(query).getAll("labels");
  return values.length === 1 && values[0] === "1";
};

export interface PartLabel {
  index: number;
  id: string;
  name: string;
  size: string;
  description: string;
}
export interface PlacedLabel extends PartLabel {
  x: number;
  y: number;
  ax: number;
  ay: number;
}

type Target = { mesh: Mesh; partId: string };
export const labelWidth = 184;
export const labelHeight = 50;

// A stable index is shared by the two glyph rows and the accessible hit target.
// Only annotate meshes with real blueprint dimensions, never inferred GLB bounds.
export function partCatalog(parts: BlueprintPart[], targets: Target[], units: string) {
  const meshes = new Set(targets.map(t => t.partId));
  const available = parts.filter(p => meshes.has(p.id) && p.size?.length === 3 && p.size.every(Number.isFinite));
  const prefix = available[0]?.id.match(/^[^_]+_/)?.[0];
  const trim = prefix && available.length > 1 && available.every(p => p.id.startsWith(prefix)) ? prefix.length : 0;
  return available.map((p, index) => {
    const full = p.label && p.label !== p.id ? p.label : humanizeLabel(p.id);
    const short = full.length <= 18 ? full : humanizeLabel(p.id.slice(trim));
    const name = short.length > 21 ? short.slice(0, 19).trimEnd() + "…" : short;
    const size = p.size.map(n => Number(n.toPrecision(5))).join(" × ") + " " + units;
    return { index, id: p.id, name, size, description: full + " · " + size };
  });
}

type Anchor = PartLabel & { ax: number; ay: number; depth: number; radius: number };

// Keep leaders in reading order within each rail, away from the orbit and transport controls.
export function placeLabels(points: Anchor[], w: number, h: number, selected: string | null): PlacedLabel[] {
  if (w < labelWidth + 24 || h < 228) return [];
  const compact = w < 720 || h < 400;
  const half = labelWidth / 2;
  const cx = w / 2;
  const max = compact ? (h < 312 ? 1 : 2) : 4;
  const rank = (p: Anchor) => p.id === selected ? Infinity : p.radius;
  const chosen: Anchor[] = [];
  for (const p of points.sort((a, b) => rank(b) - rank(a) || a.depth - b.depth)) {
    if (p.ax < 5 || p.ax > w - 5 || p.ay < 5 || p.ay > h - 5) continue;
    if (chosen.some(q => q.id === p.id || Math.hypot(q.ax - p.ax, q.ay - p.ay) < (compact ? 26 : 42))) continue;
    chosen.push(p);
    if (chosen.length === max) break;
  }
  if (compact) {
    return chosen.sort((a, b) => a.ay - b.ay).map((p, i) => ({
      ...p, x: i ? Math.max(half + 10, w - half - 16) : half + 16,
      y: i ? h - 108 : 84,
    }));
  }
  chosen.sort((a, b) => a.ax - b.ax);
  const split = chosen.length === 1 ? Number(chosen[0].ax < cx) : Math.ceil(chosen.length / 2);
  const offset = Math.min(w * 0.28, cx - half - 16, 410);
  return [chosen.slice(0, split), chosen.slice(split)].flatMap((side, i) => {
    const x = Math.round(cx + (i ? offset : -offset));
    const top = i && x + half > w - 128 ? 208 : Math.round(h * 0.28);
    const bottom = h - 108;
    return side.sort((a, b) => a.ay - b.ay).map((p, j) => ({
      ...p, x, y: side.length === 1 ? Math.min(bottom, Math.max(top, p.ay))
        : j ? Math.min(bottom, Math.round(h * 0.69)) : Math.min(top, bottom - 64),
    }));
  });
}

// Choose frontmost surfaces, even if a larger part sits behind them. Keep hits
// in mesh space so a label follows its joint between visibility checks.
export function projectParts(catalog: PartLabel[], targets: Target[], camera: Camera, refresh: () => void) {
  const byId = new Map(catalog.map(p => [p.id, p]));
  const sources = targets.flatMap(({ mesh, partId }) => {
    const label = byId.get(partId);
    if (!label) return [];
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox!;
    if (box.isEmpty()) return [];
    const span = box.getSize(new Vector3());
    const axis = span.x >= span.y && span.x >= span.z ? "x" : span.y > span.z ? "y" : "z";
    const center = box.getCenter(new Vector3());
    const probes = [0, 0.32, -0.32].map(t => {
      const v = center.clone();
      v[axis] += t * span[axis];
      return v;
    });
    return [{ mesh, label, probes, radius: span.length() * mesh.matrixWorld.getMaxScaleOnAxis() }];
  }).sort((a, b) => b.radius - a.radius);
  const caster = new Raycaster();
  const ndc = new Vector2();
  const world = new Vector3();
  const hitMap = new Map(sources.map(s => [s.mesh, s]));
  type Surface = { source: typeof sources[number]; point: Vector3 };
  let surfaces: Surface[] = [];
  const lastView = new Matrix4();
  const lastProjection = new Matrix4();
  let lastSelected: string | null = null;
  const tracked = targets.map(({ mesh }) => ({ mesh, matrix: new Matrix4(), shown: false }));
  let sampledAt = -Infinity;
  let pending: ReturnType<typeof setTimeout> | undefined;

  function visible(mesh: Mesh) {
    if (!mesh.visible) return false;
    let parent = mesh.parent;
    while (parent?.visible) parent = parent.parent;
    return !parent;
  }
  function sample(selected: string | null) {
    const meshes = targets.map(t => t.mesh).filter(visible);
    const candidates = sources.filter(s => visible(s.mesh));
    const active = candidates.find(s => s.label.id === selected);
    if (active) candidates.unshift(...candidates.splice(candidates.indexOf(active), 1));
    const hits: Surface[] = [];
    let budget = 18;
    for (const { mesh, probes } of candidates) {
      for (const v of probes) {
        if (budget <= 0) return hits;
        world.copy(v).applyMatrix4(mesh.matrixWorld).project(camera);
        if (Math.max(Math.abs(world.x), Math.abs(world.y), Math.abs(world.z)) > 1) continue;
        caster.setFromCamera(ndc.set(world.x, world.y), camera);
        budget--;
        const hit = caster.intersectObjects(meshes, false)[0];
        const source = hit && hitMap.get(hit.object as Mesh);
        if (source) hits.push({ source, point: source.mesh.worldToLocal(hit.point) });
      }
    }
    return hits;
  }
  function project(w: number, h: number, selected: string | null) {
    // Avoid raycasting every display tick or frame of an orbit. Check the
    // final pose even when the on-demand render loop has already stopped.
    const moved = !camera.matrixWorld.equals(lastView) || !camera.projectionMatrix.equals(lastProjection) ||
      tracked.some(t => t.shown !== visible(t.mesh) || !t.matrix.equals(t.mesh.matrixWorld));
    if (moved || selected !== lastSelected || sampledAt === -Infinity) {
      const delay = 160 - (performance.now() - sampledAt);
      if (delay <= 0 || selected !== lastSelected) {
        surfaces = sample(selected);
        sampledAt = performance.now();
        lastSelected = selected;
        lastView.copy(camera.matrixWorld);
        lastProjection.copy(camera.projectionMatrix);
        for (const t of tracked) {
          t.matrix.copy(t.mesh.matrixWorld);
          t.shown = visible(t.mesh);
        }
      } else if (!pending) {
        pending = setTimeout(() => { pending = undefined; refresh(); }, Math.ceil(delay));
      }
    }
    const points: Anchor[] = [];
    for (const { source: { mesh, label, radius }, point } of surfaces) {
      if (!visible(mesh)) continue;
      world.copy(point).applyMatrix4(mesh.matrixWorld).project(camera);
      if (!(world.z >= -1 && world.z <= 1)) continue;
      points.push({ ...label, ax: Math.round((world.x + 1) * w / 2), ay: Math.round((1 - world.y) * h / 2),
        depth: world.z, radius });
    }
    return placeLabels(points, w, h, selected);
  }
  return { project, dispose: () => clearTimeout(pending) };
}

// Stop each leader at the card edge on portrait and landscape views.
export function edgeScale(p: PlacedLabel) {
  return Math.max(1, Math.abs(p.ax - p.x) * 2 / labelWidth, Math.abs(p.ay - p.y) * 2 / labelHeight);
}
