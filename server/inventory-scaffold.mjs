// Generalist starter scaffold generator: turns a versioned photo_inventory.json into
// valid starter [[parts]] and bake_config.json skeletons with exact matching binding IDs.

/**
 * Generate starter blueprint part stubs and bake_config part_styles/decals from photo_inventory.json
 * so authored specs start aligned with inventory bindings on turn 1 (zero typo drift).
 */
export function scaffoldFromPhotoInventory(photoInventory) {
  if (!photoInventory || !Array.isArray(photoInventory.items)) {
    throw Error("Expected photo_inventory.json with an items array");
  }
  const partStyles = {};
  const decals = [];
  const parts = [];
  const seenParts = new Set();
  const seenDecals = new Set();

  for (const item of photoInventory.items) {
    const st = String(item?.status || "bound").toLowerCase();
    if (st === "inferred_proxy" || st === "accepted_exception") continue;
    const bindings = typeof item?.binding === "string"
      ? [item.binding.trim()]
      : Array.isArray(item?.binding)
        ? item.binding.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim())
        : [];
    const rep = String(item?.representation || "geometry").toLowerCase();
    const isDecalItem = rep.includes("decal");
    const isGlass = rep.includes("transmissive") || rep.includes("glass");
    const hasPlate = rep.includes("plate");

    for (let idx = 0; idx < bindings.length; idx++) {
      const b = bindings[idx];
      const looksLikeDecal = isDecalItem && (bindings.length === 1 || idx === bindings.length - 1 || /print|decal|mural|logo|label|strip|stars|postcard/i.test(b));
      if (looksLikeDecal) {
        if (!seenDecals.has(b)) {
          seenDecals.add(b);
          decals.push({
            name: b,
            map: `decals/${b}.png`,
            preset: "silkscreen",
            scuff: 0.0,
            min_ndot: 0.40,
            roughness: 0.78,
            metallic: 0.02,
          });
        }
        continue;
      }
      if (!seenParts.has(b)) {
        seenParts.add(b);
        parts.push({
          id: b.includes("__") ? b.split("__").pop() : b,
          binding: b,
          label: item.label || b,
          material_class: isGlass ? "glass_optic" : "matte_polymer",
          owner: item.owner || "root",
        });
      }
      if (isGlass) {
        partStyles[b] = { direct_material: true, alpha_mode: "BLEND", alpha: 0.14, transmission: 1.0, ior: 1.50 };
      } else if (hasPlate) {
        partStyles[b] = {
          texel_weight: 2.5,
          plate: {
            dir: `plates/${b}`,
            tile_m: 0.50,
            albedo_mode: "replace",
            albedo_blend: 0.92,
            normal_scale: 0.50,
            rough_blend: 0.65,
          },
        };
      }
    }
  }

  return {
    parts,
    bakeConfigStub: {
      preset: "industrial_clean",
      exclude_from_atlas: parts.filter((p) => p.material_class === "glass_optic").map((p) => p.binding),
      part_styles: partStyles,
      decals,
    },
  };
}
