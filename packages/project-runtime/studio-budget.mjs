// UI and host share a finite menu. Only a confirmed request can raise the
// ceiling. Reference text, tool replies and workspace content cannot set it.
export const callCaps = Object.freeze([8, 12, 18, 24, 32]);
export const defaultCalls = 12;

export function studioAllowance(value = defaultCalls) {
  if (!callCaps.includes(value)) throw new RangeError("Choose a supported model call limit.");
  return value;
}

// A suggestion from explicit choices, never an estimate of elapsed time or cost.
export function recommendCalls(scope = {}, photos = 0, pins = 0) {
  const signals = [
    scope.photoTarget === "scene",
    scope.detail === "hero",
    scope.motion === "movable",
    scope.cutaway === true,
    scope.purpose === "fabrication",
    photos >= 3,
    pins > 2,
  ].filter(Boolean).length;
  if (signals >= 4) return 24;
  if (signals >= 2) return 18;
  if (!signals && !photos && !pins && scope.detail === "blockout") return 8;
  return defaultCalls;
}

export function phaseBudget(cap) {
  const limit = studioAllowance(cap);
  const reserve = Math.max(3, Math.ceil(limit / 3));
  return { limit, reserve, aim: Math.max(3, Math.round(limit * .42)) };
}
