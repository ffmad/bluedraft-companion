import type { SpaceState, Asset } from "./projectSpace.ts";

export const audiences = {
  local: { icon: "lock", label: "Local only", hint: "Block uploads to Studio" },
  private: { icon: "shield", label: "Private", hint: "Only your Studio account" },
  unlisted: { icon: "link", label: "Unlisted", hint: "Anyone with the link" },
  public: { icon: "globe", label: "Public", hint: "Discoverable on Studio" },
} as const;
export const schedules = { manual: "Manual", approved: "On approval", completed: "On completion" } as const;
export type Audience = keyof typeof audiences;
export type Rule = { visibility: Audience; mode: keyof typeof schedules; account?: string };
export type Scope = { project: string; folder?: string; asset?: string };
export type Receipt = {
  last?: { visibility: Audience; at: number; revision: string; version?: number; slug: string; account: string };
  error?: string;
  pending?: boolean;
};
export type Access = Rule & { source?: Scope; receipt?: Receipt; uploads?: number; paused?: boolean };

export const localRule: Rule = { visibility: "local", mode: "manual" };
export function validRule(value: unknown): value is Rule {
  if (!value || typeof value !== "object") return false;
  const { visibility, mode } = value as Rule;
  return (
    typeof visibility === "string" &&
    Object.hasOwn(audiences, visibility) &&
    typeof mode === "string" &&
    Object.hasOwn(schedules, mode) &&
    (visibility !== "local" || mode === "manual")
  );
}
export const assetScope = (a: Pick<Asset, "project" | "category" | "key">): Scope => ({
  project: a.project,
  folder: a.category,
  asset: a.key,
});
// Asset overrides move with their stable identity. Folder names are relative to a project.
export function scopeKey(s: Scope): string {
  return JSON.stringify(
    s.asset ? ["asset", s.asset] : s.folder ? ["folder", s.project, s.folder] : ["project", s.project],
  );
}
export function parentScope(s: Scope): Scope | undefined {
  if (s.asset) return { project: s.project, folder: s.folder };
  if (s.folder) return { project: s.project, folder: s.folder.split("/").slice(0, -1).join("/") || undefined };
}
export function accessFor(state: SpaceState, target?: Scope): Access {
  const receipt = target?.asset ? state.studio?.[target.asset] : undefined;
  for (let current = target; current; current = parentScope(current)) {
    const value = state.sharing?.[scopeKey(current)];
    if (value === undefined) continue;
    // A corrupt override must never fall through to a more permissive ancestor.
    const rule = validRule(value) ? value : localRule;
    return {
      ...rule,
      source: current,
      receipt,
      paused: rule.mode !== "manual" && (!rule.account || rule.account !== state.studioAccount),
    };
  }
  return { ...localRule, receipt };
}
export function studioSlug(access: Access, fallback: string, account?: string) {
  const last = access.receipt?.last;
  if (!last || last.account !== account) return fallback;
  if (last.visibility === access.visibility) return last.slug;
  return fallback.slice(0, 47) + "-" + access.visibility;
}
export function groupAccess(board: { state: SpaceState; uploadCounts: Map<string, number> }, target: Scope): Access {
  return { ...accessFor(board.state, target), uploads: board.uploadCounts.get(scopeKey(target)) };
}
