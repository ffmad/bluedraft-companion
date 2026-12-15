import type { Material } from "three";

// r187 serializes userData during clone(). Our fur and leaf shaders store live
// uniforms there and point back to their owning material. Copy the PBR state
// with Three, then rebind the runtime state without mutating the source.
export function cloneStageMaterial(source: Material): Material {
  const owner = ["__bdFurPatchedMat", "__bdFurCardPatchedMat", "__bdFoliagePatchedMat"]
    .find((key) => source.userData[key] === source);
  if (!owner) return source.clone();

  const view: Material = Object.create(source, { userData: { value: {} } });
  const copy = view.clone();
  copy.userData = { ...source.userData, [owner]: copy };
  const lighting = Object.getOwnPropertyDescriptor(source, "setupLightingModel");
  if (lighting) Object.defineProperty(copy, "setupLightingModel", lighting);
  return copy;
}
