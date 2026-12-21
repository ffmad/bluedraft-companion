import { computed, shallowReactive, watch, type Ref } from "vue";
import { normalizeShaders, type Settings, type ProjectLook } from "@bluedraft/brain/shaders.mjs";
import type { ProjectManifest } from "../types";
import { readSettings } from "./recipes.ts";

type State = {
  id:string; revision:string; value:Settings; status:string; dirty:boolean;
  pending?:ProjectLook; saving:boolean; error?:string; conflict?:boolean;
  hadManifestError?:boolean;
};

// Load local preferences only for pre-v1 projects. Opening a project never
// writes it. The first committed edit migrates the old settings.
function initial(p: ProjectManifest): State {
  const value = p.look ? normalizeShaders(p.look) : readSettings(p.id);
  const local = !p.look && (!value.enabled || !!Object.keys(value.gains).length);
  return shallowReactive({
    id:p.id, revision:p.lookRevision || "new", value,
    status:p.lookError || (p.look ? "Saved in project" : local ? "Browser preset" : "Automatic · changes save to project"),
    dirty:local, saving:false, error:p.lookError, conflict:false,
    hadManifestError:Boolean(p.lookError),
  });
}

export function useProjectLook(
  project:Ref<ProjectManifest|null>,
  cache: Map<string,ProjectManifest>,
  open?: Ref<boolean>,
) {
  const states = new Map<string,State>();
  let activeId = open && !open.value ? undefined : project.value?.id;
  let lastManifest: ProjectManifest | null = project.value;
  const state = computed(() => {
    const p=project.value;
    if (!p) return;
    let s=states.get(p.id);
    if (!s) states.set(p.id,s=initial(p));
    return s;
  });
  watch(() => [project.value, open ? open.value : true] as const, ([p, isOpen]) => {
    const prevId = activeId;
    const prevManifest = lastManifest;
    lastManifest = p;
    activeId = isOpen ? p?.id : undefined;
    const s=state.value;
    if (!s || !p || !isOpen || s.saving) return;
    if (!s.dirty) {
      Object.assign(s, initial(p));
      return;
    }
    // Re-opening a project after a failed save restores the authoritative project look.
    if (prevId !== p.id && (s.error || s.conflict)) {
      Object.assign(s, initial(p));
      return;
    }
    if (p.lookError) {
      s.hadManifestError = true;
      return;
    }
    // If the file on disk recovered (even back to the same content hash) or updated after a
    // save conflict/error, clear the stale error and refresh the revision so Save look succeeds.
    const nextRev = p.lookRevision || "new";
    const recoveredSameRev = Boolean(s.hadManifestError) || p !== prevManifest;
    if ((s.error || s.conflict) && (nextRev !== s.revision || recoveredSameRev)) {
      const incoming = initial(p);
      if (JSON.stringify(normalizeShaders(s.value)) === JSON.stringify(incoming.value)) {
        Object.assign(s, incoming);
      } else {
        s.revision = nextRev;
        s.error = undefined;
        s.conflict = false;
        s.hadManifestError = false;
        s.status = "Updated on disk · Save look to apply";
      }
    }
  }, {flush:"sync"});
  function preview(value:Settings) {
    const s=state.value;
    if(!s) return;
    s.value=normalizeShaders(value);
    s.dirty=true;
    s.status="Preview";
  }
  async function commit() {
    const s=state.value;
    if (!s) return;
    s.pending={version:1,...normalizeShaders(s.value)};
    if(s.saving) return;
    s.saving=true;
    try {
      while(s.pending) {
        const look=s.pending;
        s.pending=undefined;
        s.status="Saving…";
        s.error=undefined;
        const response=await fetch("/api/project/"+encodeURIComponent(s.id)+"/look",{
          method:"PUT",redirect:"error", headers:{"Content-Type":"application/json"},
          body: JSON.stringify({look,revision:s.revision}),keepalive:true,
        });
        const result=await response.json();
        if (!response.ok || !result.lookRevision) {
          if (response.status === 409) s.conflict = true;
          throw Error(result.error || "Look could not be saved.");
        }
        s.revision=result.lookRevision;
        s.conflict=false;
        for (const p of [cache.get(s.id),project.value]) if (p?.id===s.id) {
          delete p.lookError;
          Object.assign(p,result);
        }
        s.dirty=JSON.stringify(look)!==JSON.stringify({version:1,...s.value});
        s.status=s.dirty ? "Preview" : "Saved in project";
      }
    } catch(error) {
      s.pending=undefined;
      s.dirty=true;
      s.error=error instanceof Error ? error.message : "Save failed";
    } finally { s.saving=false; }
  }
  const settings=computed(()=>state.value?.value);
  const status=computed(()=>state.value?.error || state.value?.status);
  const canSave=computed(()=>!!state.value?.dirty && !state.value.saving);
  return {settings, status, canSave, preview, commit};
}
