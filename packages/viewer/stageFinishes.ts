import { blueprintInk } from "./blueprintInk.ts";
import type { Node, Material, Mesh, MeshStandardMaterial, MeshStandardNodeMaterial, Object3D } from "three/webgpu";
import { float, materialColor, materialRoughness, vec4 } from "three/tsl";
import { normalizeShaders, surfaceHint, type Settings } from "@bluedraft/brain/shaders.mjs";
import { FinishLibrary, materialHint, type SurfaceMetadata } from "./finish.ts";
import { upgradeStandardToNodeMaterial } from "./stageFur.ts";

type Binding = { mesh: Mesh; source: Mesh["material"]; applied: Mesh["material"] };

// One independent set of uniforms per loaded model. Leave the source GLB,
// author nodes, fur, displays, alpha and textures under their host's ownership.
export class StageFinishes {
  private library = new FinishLibrary();
  private readonly bindings: Binding[] = [];
  private readonly materials = new Set<MeshStandardNodeMaterial>();
  private settings = normalizeShaders();
  get plan() { return this.library.plan; }
  apply(value?: Settings) {
    this.settings = normalizeShaders(value);
    this.library.apply(this.settings);
  }

  mount(root: Object3D, resolveHint?: (mesh: Mesh, src: Material) => SurfaceMetadata | undefined) {
    this.dispose();
    const variants = new Map<Material,Map<string,MeshStandardNodeMaterial>>();
    const shade = (mesh:Mesh, src:Material) => {
      if (!(src as MeshStandardMaterial).isMeshStandardMaterial || "isNodeMaterial" in src ||
          src.userData.bdFur || src.userData.bdFurCard) return src;
      const ink = blueprintInk(root,mesh,src as MeshStandardMaterial);
      if (ink) { this.materials.add(ink); return ink; }
      const meta = resolveHint?.(mesh, src);
      const hint = materialHint(mesh, src, meta);
      const id = surfaceHint(hint);
      if (!id || (id === "response" && !hint.projected)) return src;
      const choices = variants.get(src) ?? new Map<string,MeshStandardNodeMaterial>();
      const existing = choices.get(id);
      if (existing) {
        this.library.record(hint);
        return existing;
      }
      const mat = upgradeStandardToNodeMaterial(src);
      mat.colorNode = materialColor.rgb;
      mat.roughnessNode = materialRoughness;
      this.library.attach(mesh, src, mat, float(1), meta);
      // Base texture alpha is distinct from material opacity and alphaMap.
      // Three r187 types declare materialColor as vec3 even when a texture
      // supplies a fourth component. Only read it when that map exists.
      if (mat.map) mat.colorNode = vec4(mat.colorNode,(materialColor as unknown as Node<"vec4">).a);
      this.materials.add(mat);
      choices.set(id,mat);
      variants.set(src,choices);
      return mat;
    };
    root.traverse(obj => {
      const mesh = obj as Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const source = mesh.material;
      const applied = Array.isArray(source) ? source.map(m=>shade(mesh,m)) : shade(mesh,source);
      if (source === applied || (Array.isArray(source) && Array.isArray(applied) &&
          applied.every((m,i)=>m===source[i]))) return;
      this.bindings.push({mesh,source,applied});
      mesh.material = applied;
    });
    this.library.apply(this.settings);
  }

  dispose() {
    for (const {mesh,source,applied} of this.bindings) if (mesh.material === applied) mesh.material = source;
    for (const material of this.materials) material.dispose();
    this.bindings.length = 0;
    this.materials.clear();
    this.library = new FinishLibrary();
  }
}
