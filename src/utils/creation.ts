import type { PipelineStageItem, PipelineStatus, GlbEntry } from "../types";
export const stageIcons: Record<string, string> = {
  concept: "image",
  blueprint: "blueprint",
  sculpt: "cube",
  diff_geo: "compare",
  bake: "palette",
  animate: "play",
  verify: "shield",
};
export function elapsed(p: PipelineStatus, now: number) {
  const start = Date.parse(p.startedAt || "");
  if (p.active && Number.isFinite(start)) return Math.max(0, Math.floor((now - start) / 1000));
  return p.totalDurationSec ?? null;
}
export function duration(s: PipelineStageItem, now: number) {
  const start = Date.parse(s.startedAt || "");
  if (s.state === "running" && Number.isFinite(start))
    return (s.previousSec || 0) + Math.max(0, Math.floor((now - start) / 1000));
  return s.durationSec ?? null;
}
export function clock(seconds: number | null | undefined, estimated = false): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0 || (seconds === 0 && estimated)) return "—";
  const n = Math.floor(seconds),
    pad = (n: number) => String(n).padStart(2, "0");
  return (
    (estimated ? "≈ " : "") +
    (n >= 3600 ? Math.floor(n / 3600) + ":" : "") +
    pad(Math.floor(n / 60) % 60) +
    ":" +
    pad(n % 60)
  );
}
export function versions(models: GlbEntry[]) {
  return models
    .filter((g) => !g.name.startsWith("sub/"))
    .sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0) || a.name.localeCompare(b.name));
}
// Show only a real saved build for this step. A missing intermediate is not a snapshot.
export function stageAsset(id: number, models: GlbEntry[]): GlbEntry | undefined {
  const available = versions(models);
  if (id === 0) return models.find((g) => !g.name.startsWith("sub/")) || models[0];
  const find = (re: RegExp) => available.find((g) => re.test(g.name));
  switch (id) {
    case 3:
    case 4:
      return find(/(?:^|[._-])(?:raw|assembled)(?=[._-])/i) || find(/(?:^|[._-])root(?=[._-])/i);
    case 5:
      return find(/(?:^|[._-])baked?(?=[._-])/i);
    case 6:
    case 7:
      return find(/(?:^|[._-])animated?(?=[._-])/i) ||
        (id === 7 ? models.find((g) => !g.name.startsWith("sub/")) : undefined);
    default:
      return undefined;
  }
}
export function usableStage(stage: PipelineStageItem) {
  return stage.state !== "pending" || !!stage.startedAt;
}
