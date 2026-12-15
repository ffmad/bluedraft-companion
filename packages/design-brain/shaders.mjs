// The agent and the viewer use the same vocabulary. No renderer or project
// imports here. A recommendation is a presentation hint, never a measurement.
export const shaderCatalog = [
  ["response", "Surface response", "surface", "", .54, "Adjust inferred gloss on observed texture charts"],
  ["daylight", "Room light", "light", "daylight skylight sunlight window", .69, "Window shadows, practical lights and grounded contacts"],
  ["glaze", "Fired glaze", "surface", "ceramic porcelain stoneware glaze glazed enamel pottery", 0.76, "Object-space pores and glaze sheen"],
  ["foam", "Microfoam", "surface", "microfoam froth crema latte cappuccino matcha", 0.65, "Soft bubbles over the original artwork"],
  ["nap", "Fibre sheen", "surface", "velvet velour suede fabric plush fleece upholstery wool fur", 0.8, "Directional pile and edge sheen"],
  ["metal", "Metal grain", "surface", "brass bronze aluminium aluminum copper steel titanium brushed", 0.48, "Brushed variation on reflective alloys"],
  ["timber", "Wood grain", "surface", "wood timber oak walnut maple teak birch mahogany", .67, "Growth rings, pores and polish along the grain"],
  ["stone", "Mineral grain", "surface", "marble breccia granite travertine terrazzo limestone", 0.55, "Fine polish variation over existing veins"],
  ["vapor", "Warm vapour", "motion", "steaming steamed vapor vapour coffee espresso hot", 0.8, "Rising filaments at a supported emitter"],
  ["mist", "Mist relief", "air", "fog foggy haze mist misty inversion", 0.62, "Wind-driven density and self-shading"],
  ["flakes", "Snowfall", "air", "snow snowfall snowy blizzard flurries", 0.78, "Drifting crystals clipped at first contact"],
  ["scatter", "Light scatter", "air", "headlights shafts headlight beams", 0.62, "Directional light scattered in moving fog"],
].map(([id, title, domain, words, strength, description]) => ({
  id, title, domain, tags: words.split(" ").filter(Boolean), strength, description,
}));
export const presets = { subtle: 0.53, natural: 1, rich: 1.38 };

export function normalizeShaders(input) {
  const gains = {};
  for (const { id } of shaderCatalog) {
    const value = input?.gains?.[id];
    if (Number.isFinite(value)) gains[id] = Math.min(1, Math.max(0, value));
  }
  return { enabled: input?.enabled !== false, gains };
}
export function shaderGain(settings, id) {
  if (settings?.enabled === false) return 0;
  const gain = settings?.gains?.[id];
  return Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) :
    shaderCatalog.find((s) => s.id === id)?.strength ?? 0;
}

function tokens(text) {
  return String(text ?? "").replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase().split(/[^a-z]+/);
}
export function surfaceHint({ material, part, effect, metalness, projected } = {}) {
  const surfaces = shaderCatalog.filter((s) => s.domain === "surface");
  if (effect != null) return surfaces.find((s) => s.id === effect)?.id;
  // A named finish outranks a group name. Conflicting tags are left alone.
  for (const text of [material, part]) {
    const words = tokens(text);
    const hits = surfaces.filter(({tags}) => tags.some((t) => words.includes(t)));
    if (hits.length > 1) return;
    if (hits.length) return hits[0].id;
  }
  if (projected === true) return "response";
  if (Number.isFinite(metalness) && metalness >= 0.85 && metalness <= 1) return "metal";
}

export function shaderPlan({ query = "", materials = [], climate, emitter = false, lights = false, aperture = false } = {}) {
  const signals = new Map();
  function suggest(id, why) {
    if (!id) return;
    if (!signals.has(id)) signals.set(id, new Set());
    signals.get(id).add(why);
  }
  const words = tokens(query);
  for (const s of shaderCatalog) {
    const tag = s.tags.find(t => words.includes(t));
    if (tag && !(s.domain === "air" && climate)) suggest(s.id, "brief / " + tag);
  }
  for (const value of materials) {
    const hint = typeof value === "string" ? { material: value } : value;
    if (!hint || typeof hint !== "object") continue;
    const id = surfaceHint(hint);
    suggest(id, id === "response" ? "inferred roughness · visible charts" : String(hint.material || hint.part || hint.effect || "PBR metalness"));
  }
  if (aperture) suggest("daylight", "window and shadow casters");
  if (emitter) suggest("vapor", "active emitter");
  if (climate?.weather === "snow" && climate.precipitation > 0) suggest("flakes", "falling snow");
  if (climate?.mist > 0) {
    suggest("mist", "height fog");
    if (lights) suggest("scatter", "mist with lighting");
  }
  return shaderCatalog.filter(s => signals.has(s.id)).map(({ id, title, domain, strength, description }) =>
    ({ id, title, domain, strength, description, evidence: [...signals.get(id)].slice(0,6) }));
}

// Only data crosses the project boundary. Do not coerce bad overrides to a
// default or rewrite newer documents through an older editor.
export const lookFile = "look.bdlook.json";
export function projectLook(input) {
  if (!input || input.version !== 1 || typeof input.enabled !== "boolean" ||
      Object.keys(input).some(key => !["version", "enabled", "gains"].includes(key)) ||
      !input.gains || typeof input.gains !== "object" || Array.isArray(input.gains)) return;
  for (const [key, value] of Object.entries(input.gains)) {
    if (!shaderCatalog.some(s => s.id === key) || !Number.isFinite(value) || value < 0 || value > 1) return;
  }
  return { version: 1, ...normalizeShaders(input) };
}
