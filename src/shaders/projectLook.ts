import { computed, shallowReactive, watch, type Ref } from "vue";
import { normalizeShaders, type Settings, type ProjectLook } from "../../packages/design-brain/shaders.mjs";
import type { ProjectManifest } from "../types";
import { readSettings } from "./recipes.ts";

type State = {
  id:string; revision:string; value:Settings; status:string; dirty:boolean;
  pending?:ProjectLook; saving:boolean; error?:string;
};

// Load local preferences only for pre-v1 projects. Opening a project never
// writes it. The first committed edit migrates the old settings.
function initial(p: ProjectManifest): State {
  const value = p.look ? normalizeShaders(p.look) : readSettings(p.id);
  const local = !p.look && (!value.enabled || !!Object.keys(value.gains).length);
  return shallowReactive({
    id:p.id, revision:p.lookRevision || "new", value,
    status:p.lookError || (p.look ? "Saved in project" : local ? "Browser preset" : "Automatic · changes save to project"),
    dirty:local, saving:false, error:p.lookError,
  });
}

export function useProjectLook(project:Ref<ProjectManifest|null>, cache: Map<string,ProjectManifest>) {
  const states = new Map<string,State>();
  const state = computed(() => {
    const p=project.value;
    if (!p) return;
    let s=states.get(p.id);
    if (!s) states.set(p.id,s=initial(p));
    return s;
  });
  watch(()=>project.value, p=>{
    const s=state.value;
    if (s && p && !s.saving && !s.dirty) Object.assign(s, initial(p));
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
        if (!response.ok || !result.lookRevision) throw Error(result.error || "Look could not be saved.");
        s.revision=result.lookRevision;
        for (const p of [cache.get(s.id),project.value]) if (p?.id===s.id) Object.assign(p,result);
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
