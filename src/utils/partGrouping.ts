import type { BlueprintPart } from "../types";
import { humanizeLabel } from "./format";

export interface PartModuleGroup {
  id: string;
  label: string;
  layer: string;
  memberIds: string[];
}

export function globPartMatch(pattern: string, text: string): boolean {
  const escaped = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(text.toLowerCase());
}

function partMatchesContainer(container: BlueprintPart, leaf: BlueprintPart): boolean {
  if (leaf.id === container.id) return false;
  if (leaf.detail_level === "expanded") return false;
  if (leaf.parent && leaf.parent.toLowerCase() === container.id.toLowerCase()) return true;

  const patterns = container.mesh_patterns || [];
  const leafTokens = [
    leaf.id.toLowerCase(),
    ...(leaf.mesh_patterns || []).map((p) => p.replace(/\*/g, "").toLowerCase()).filter(Boolean),
  ];

  for (const pat of patterns) {
    for (const tok of leafTokens) {
      if (globPartMatch(pat, tok)) return true;
    }
  }

  // Fallback for dedicated non-chassis layer match (e.g. layer: "cartridge" or "lens")
  const cLayer = (container.layer || "").toLowerCase();
  const lLayer = (leaf.layer || "").toLowerCase();
  if (cLayer && cLayer !== "chassis" && cLayer !== "root" && cLayer !== "default" && cLayer === lLayer) {
    return true;
  }

  return false;
}

/**
 * Resolve all multi-part Russian-Doll sub-assemblies / module containers from solved blueprint parts.
 * Works generically across v0.8+ (`detail_level === "expanded"`) and legacy blueprints.
 */
export function getPartModuleGroups(parts: BlueprintPart[]): PartModuleGroup[] {
  if (!parts || parts.length === 0) return [];
  const leafParts = parts.filter((p) => p.detail_level !== "expanded");
  const containers = parts.filter((p) => p.detail_level === "expanded" || Boolean(p.child_blueprint));
  const groups: PartModuleGroup[] = [];

  for (const c of containers) {
    const members = leafParts.filter((leaf) => partMatchesContainer(c, leaf)).map((leaf) => leaf.id);
    if (members.length > 0) {
      groups.push({
        id: c.id,
        label: humanizeLabel(c.id),
        layer: c.layer || "assembly",
        memberIds: members,
      });
    }
  }
  return groups;
}

/**
 * Given a clicked leaf part ID (e.g. "cart_shell" or "gowin_fpga"), find its parent Russian-Doll
 * sub-assembly module (e.g. "Cartridge Module" with 6 parts, or "Mainboard Pcb" with 12 parts).
 * Falls back to a cohesive non-chassis multi-part layer when no expanded container is declared.
 */
export function findParentModuleForPart(parts: BlueprintPart[], partId: string): PartModuleGroup | null {
  if (!parts || !partId) return null;
  const lower = partId.toLowerCase();
  const groups = getPartModuleGroups(parts);
  const exactContainer = groups.find((g) => g.id.toLowerCase() === lower);
  if (exactContainer && exactContainer.memberIds.length >= 2) return exactContainer;

  const owner = groups.find((g) => g.memberIds.some((id) => id.toLowerCase() === lower));
  if (owner && owner.memberIds.length >= 2) return owner;

  // Fallback: non-chassis cohesive layer with 2+ parts (and strictly smaller than whole model)
  const leafParts = parts.filter((p) => p.detail_level !== "expanded");
  const self = leafParts.find((p) => p.id.toLowerCase() === lower);
  if (self) {
    const layer = (self.layer || "").toLowerCase();
    if (layer && layer !== "chassis" && layer !== "root" && layer !== "default") {
      const siblings = leafParts.filter((p) => (p.layer || "").toLowerCase() === layer).map((p) => p.id);
      if (siblings.length >= 2 && siblings.length < leafParts.length) {
        return {
          id: `layer:${layer}`,
          label: humanizeLabel(layer),
          layer,
          memberIds: siblings,
        };
      }
    }
  }
  return null;
}

/**
 * Resolve any part ID, container ID, or sub-assembly slug (e.g. "cartridge_module", "cart_shell",
 * "mainboard_pcb", "battery_bay") into the exact set of blueprint part IDs to keep visible when soloed.
 * Never produces an empty visible set when matching an expanded Russian-Doll container!
 */
export function resolveSoloKeepIds(
  parts: BlueprintPart[],
  targetId: string
): { label: string; keepIds: Set<string>; primarySelectId: string; memberCount: number } {
  const lower = targetId.toLowerCase().replace(/^layer:/, "");
  const groups = getPartModuleGroups(parts);

  // 1. Exact or slug match on a Russian-Doll sub-assembly container (e.g. cartridge_module / cartridge)
  const mod =
    groups.find((g) => g.id.toLowerCase() === lower) ||
    groups.find((g) => g.id.toLowerCase().replace(/_module$/, "") === lower.replace(/_module$/, ""));
  if (mod) {
    const keepIds = new Set<string>([mod.id, ...mod.memberIds]);
    return {
      label: mod.label,
      keepIds,
      primarySelectId: mod.memberIds[0] || mod.id,
      memberCount: mod.memberIds.length,
    };
  }

  // 2. Layer isolation (`layer:<name>`)
  if (targetId.startsWith("layer:")) {
    const layerMembers = parts
      .filter((p) => p.detail_level !== "expanded" && (p.layer || "").toLowerCase() === lower)
      .map((p) => p.id);
    if (layerMembers.length > 0) {
      return {
        label: humanizeLabel(lower),
        keepIds: new Set(layerMembers),
        primarySelectId: layerMembers[0],
        memberCount: layerMembers.length,
      };
    }
  }

  // 3. Single concrete leaf part (or prefix fallback for sub-part slug like "sub/cartridge_module")
  const exactPart = parts.find((p) => p.id.toLowerCase() === lower);
  if (exactPart) {
    return {
      label: humanizeLabel(exactPart.id),
      keepIds: new Set([exactPart.id]),
      primarySelectId: exactPart.id,
      memberCount: 1,
    };
  }

  // 4. Prefix / substring fallback for sub-part IDs
  const stem = lower.replace(/_module$/, "");
  const matchingLeaves = parts
    .filter((p) => p.detail_level !== "expanded" && (p.id.toLowerCase().includes(stem) || (p.layer || "").toLowerCase().includes(stem)))
    .map((p) => p.id);
  if (matchingLeaves.length > 0) {
    return {
      label: humanizeLabel(targetId),
      keepIds: new Set(matchingLeaves),
      primarySelectId: matchingLeaves[0],
      memberCount: matchingLeaves.length,
    };
  }

  return {
    label: humanizeLabel(targetId),
    keepIds: new Set([targetId]),
    primarySelectId: targetId,
    memberCount: 1,
  };
}
