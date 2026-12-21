import { humanizeLabel } from "../utils/format";
import { LoadingManager, type Object3D } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { decode } from "@bluedraft/project-runtime/blueprint.ts";
import type { ProjectManifest, ProjectSummary, SolvedBlueprint, GlbEntry } from "../types";
import { primaryBuildAsset } from "../utils/creation";
import { type SourceRef, uid } from "./timeline";
export interface Source {
  surfaceHints?: Record<string,string>;
  look?: import("@bluedraft/brain/shaders.mjs").Settings;
  ref: SourceRef;
  name: string;
  blueprint?: SolvedBlueprint | null;
  url?: string;
  model?: string;
  linked?: boolean;
  fromView?: import("../../packages/viewer/performance.ts").ViewTake;
}
export function projectSource(p: ProjectManifest, asset?: GlbEntry, id = "root"): Source {
  const g = asset ?? primaryBuildAsset(p);
  if (!g) throw Error("This project has no finished model yet.");
  return {
    ref: {
      id,
      project: p.id,
      asset: g.name,
      revision: [g.mtimeMs || 0, g.sizeKb, p.blueprint?.spec_hash ?? ""].join(":"),
    },
    name: p.displayName || humanizeLabel(p.name),
    blueprint: p.blueprint,
    look:p.look,
    surfaceHints:p.surfaceHints,
    url: g.url,
  };
}
// A portable workspace can be showing an unsaved solve. Use the exact bytes
// currently on stage, not a second fetch of the last registry preview.
export function linkedSource(id: string, name: string, model: string, bp?: SolvedBlueprint | null): Source {
  let tag = 2166136261;
  for (let i = 0; i < model.length; i++) tag = Math.imul(tag ^ model.charCodeAt(i), 16777619);
  return {
    ref: { id: "root", project: id, asset: "@workspace", revision: model.length + "-" + (tag >>> 0).toString(36) },
    name,
    blueprint: bp,
    linked: true,
    model,
  };
}
export function sameAsset(a: SourceRef, b: SourceRef) {
  return a.project === b.project && a.asset === b.asset && a.revision === b.revision;
}
export function assertSameSource(a: SourceRef, b: SourceRef) {
  if (!sameAsset(a, b))
    throw Error("The source revision has changed. Reopen the same model or start a fresh take.");
}
// Retain the exact bytes only for assemblies with fitted pivots. The weak
// reference expires with the stage actor, including after a version switch.
export const fittedSource=new WeakMap<Object3D,{bytes:ArrayBuffer;indices:WeakMap<Object3D,number>}>();
export class LocalLibrary {
  cache = new Map<string, Source>();
  constructor(
    public base: Source,
    public projects: ProjectSummary[],
    public signal: AbortSignal,
  ) {
    this.remember(base);
  }
  key(s: SourceRef) {
    return JSON.stringify([s.project, s.asset, s.revision]);
  }
  remember(s: Source) {
    this.cache.set(this.key(s.ref), s);
    return s;
  }
  async lookup(project: string, requested?: SourceRef) {
    if (requested) {
      const item = this.cache.get(this.key(requested));
      if (item) return { ...item, ref: requested };
    }
    // Never use a URL supplied by a take. Resolve only current local catalog ids.
    const entry = this.projects.find((p) => p.id === project && p.primaryGlbUrl);
    if (!entry) throw Error("A model used by this take is missing from the local library.");
    const res = await fetch("/api/project/" + encodeURIComponent(entry.id), {
      signal: this.signal,
      redirect: "error",
    });
    if (!res.ok) throw Error("This model is unavailable. Check the local project.");
    const p: ProjectManifest = await res.json();
    if (p.id !== project) throw Error("Project mismatch.");
    const asset = requested ? p.glbs.find((g) => g.name === requested.asset) : undefined;
    const item = projectSource(p, asset, requested?.id ?? uid());
    if (requested) assertSameSource(requested, item.ref);
    return this.remember(item);
  }
  async gltf(source: Source) {
    const signal = this.signal;
    let bytes: ArrayBuffer;
    if (source.model) bytes = decode(source.model).buffer as ArrayBuffer;
    else {
      const url = new URL(source.url!, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith("/api/file/"))
        throw Error("This model is outside the local library.");
      url.searchParams.set("v", source.ref.revision);
      const response = await fetch(url, { signal, redirect: "error" });
      if (!response.ok) throw Error("Could not load the local 3D file.");
      bytes = await response.arrayBuffer();
    }
    signal.throwIfAborted();
    const manager = new LoadingManager();
    manager.setURLModifier((url) => {
      if (url.startsWith("blob:") || url.startsWith("data:")) return url;
      throw Error("Only self-contained models can be used in a scene.");
    });
    const loader = new GLTFLoader(manager);
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf=await loader.parseAsync(bytes, "");
    const indices=new WeakMap<Object3D,number>();
    let fitted=false;
    gltf.scene.traverse(n=>{
      if(!Array.isArray(n.userData.pivot_mm))return;
      const index=gltf.parser.associations.get(n)?.nodes;
      if(index!=null){indices.set(n,index);fitted=true}
    });
    if(fitted)fittedSource.set(gltf.scene,{bytes,indices});
    return gltf;
  }
}
