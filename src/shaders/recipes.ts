import { normalizeShaders, presets, type Settings, type Recommendation } from "../../packages/design-brain/shaders.mjs";
export type Recipe = { name: string; settings: Settings };
const key = "bd.shader.library.v1";

export function preset(plan: Recommendation[], name: string, settings?: Settings): Settings {
  const result = normalizeShaders(settings);
  result.enabled = true;
  const multiplier = Object.hasOwn(presets,name) ? presets[name] : 1;
  for (const {id,strength} of plan) {
    if (multiplier === 1) delete result.gains[id];
    else result.gains[id] = Math.min(1,strength * multiplier);
  }
  return result;
}
export function readSettings(id:string) {
  try { return normalizeShaders(JSON.parse(localStorage.getItem("bd.shader.film.v1."+id) || "null")); }
  catch { return normalizeShaders(); }
}
export function saveSettings(id:string, value:Settings) {
  try { localStorage.setItem("bd.shader.film.v1."+id,JSON.stringify(normalizeShaders(value))); return true; }
  catch { return false; }
}
export function recipes():Recipe[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter(r => typeof r?.name === "string" && r.name.trim() && r.settings)
      .slice(0,32).map(r=>({name:r.name.slice(0,40),settings:normalizeShaders(r.settings)}));
  } catch { return []; }
}
export function remember(name:string, settings:Settings, plan:Recommendation[]) {
  name = name.trim().slice(0,40);
  if (!name) return false;
  const clean = normalizeShaders();
  for (const {id,strength} of plan) clean.gains[id] = settings.gains[id] ?? strength;
  try {
    const prior = recipes().filter(r=>r.name !== name);
    localStorage.setItem(key,JSON.stringify([{name,settings:clean},...prior].slice(0,32)));
    return true;
  } catch { return false; }
}
export function useRecipe(plan: Recommendation[], original:Settings, recipe:Recipe) {
  const next = normalizeShaders(original);
  next.enabled = true;
  const values = normalizeShaders(recipe.settings);
  for(const {id} of plan) if (values.gains[id] != null) next.gains[id] = values.gains[id];
  return next;
}
