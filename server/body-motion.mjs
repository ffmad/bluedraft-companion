// Studio, editable-copy import and the native [[mechanics.bodies]] emitter share one contract.
const valid = /^[A-Za-z][A-Za-z0-9_]{0,90}$/;
const modes = new Set(["fixed", "surface", "attached", "contained", "ball", "vehicle"]);
const keys = new Set([
  "id",
  "parts",
  "mode",
  "label",
  "on",
  "mass",
  "friction",
  "elasticity",
  "returns",
  "effect",
]);
const identifier = (x) =>
  typeof x === "string" && valid.test(x) && x !== "constructor" && x !== "prototype";
function requireField(ok, message) {
  if (!ok) throw Error("Motion groups: " + message);
}
export function validateBodies(rows, parts, joints) {
  if (rows === undefined) return;
  requireField(Array.isArray(rows) && rows.length > 0 && rows.length <= 256, "provide 1 to 256 objects");
  const names = new Map(),
    assigned = new Set();
  for (const b of rows) {
    requireField(
      b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).every((k) => keys.has(k)),
      "unknown field",
    );
    requireField(
      identifier(b.id) && !names.has(b.id) && b.id !== "floor",
      "use unique object IDs and reserve floor for the ground",
    );
    names.set(b.id, b);
    requireField(Array.isArray(b.parts) && b.parts.length > 0, "missing parts for " + b.id);
    for (const id of b.parts) {
      requireField(
        identifier(id) && !assigned.has(id) && (!parts || parts.has(id)),
        "unknown or repeated part " + id,
      );
      assigned.add(id);
    }
    requireField(!("mode" in b) || modes.has(b.mode), "invalid motion mode");
    requireField(!("on" in b) || identifier(b.on), "use on with a supporting object ID");
    if (b.mode === "attached" || b.mode === "contained")
      requireField(b.on && b.on !== "floor", "specify the parent of " + b.id);
    if ("label" in b)
      requireField(
        typeof b.label === "string" &&
          b.label.trim() &&
          !/[\x00-\x1f\x7f]/.test(b.label) &&
          Buffer.byteLength(b.label) <= 192,
        "invalid label",
      );
    for (const [key, lo, hi] of [
      ["mass", 0.00001, 1e7],
      ["friction", 0, 3],
      ["elasticity", 0, 1],
    ]) {
      if (key in b)
        requireField(
          Number.isFinite(b[key]) && b[key] >= lo && b[key] <= hi,
          "invalid " + key + " for " + b.id,
        );
    }
    if ("effect" in b)
      requireField(["Cord", "Fabric", "Cushion", "Water"].includes(b.effect), "invalid material study");
    if ("returns" in b)
      requireField(
        Array.isArray(b.returns) &&
          b.returns.every(
            (id) =>
              identifier(id) &&
              (!joints ||
                joints.some(
                  (j) => j.id === id && (j.parts || j.part_ids || []).some((k) => b.parts.includes(k)),
                )),
          ),
        "spring outside its object",
      );
  }
  for (const b of rows) {
    const seen = new Set([b.id]);
    for (let k = b.on; k && k !== "floor"; k = names.get(k).on) {
      requireField(names.has(k) && !seen.has(k), "missing or circular support " + k);
      seen.add(k);
    }
  }
  return rows;
}
export function bodyLines(rows, parts, joints) {
  return (validateBodies(rows, parts, joints) || []).flatMap((b) => [
    "[[mechanics.bodies]]",
    ...Object.entries(b).map(([k, v]) => k + " = " + JSON.stringify(v)),
  ]);
}
export const motionPrompt =
  'For independent objects include model.bodies (or [[mechanics.bodies]] in native files). Example: [{"id":"tray","parts":["plate","handle"],"mode":"surface","on":"floor"},{"id":"glass","parts":["glass_base","rim"],"on":"tray"}]. Use actual part IDs once. Unlisted geometry stays fixed. Keep all links of one mechanism together. Use surface for loose items, fixed for fixtures, attached for detachable parts, contained for contents, ball for pivoting objects, vehicle for rolling chassis. on references a parent body. Optional mass in kg, friction 0..3, elasticity 0..1, returns list of spring joint IDs. Use optional effect Cord, Fabric, Cushion or Water only for applicable material previews. Keep a real rail or hinge as a joint. Do not turn ordinary placement into a one-axis joint or invent movement when fixed is requested.';
