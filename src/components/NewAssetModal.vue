<template>
  <div v-if="open" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card" style="max-width: 580px;">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 14.5px; color: var(--text-main);">
            {{ tr('Start with an idea') }}
          </div>
          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
            {{ tr('Hand these instructions to your AI agent.') }}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="modal-body">
        <template v-if="!createdResult">
          <p v-if="destination">{{tr("Project")}} · {{destination.name}}</p>
          <div class="form-grid">
            <label class="form-field">
              <span class="stat-label">{{ tr('Project name') }}</span>
              <input
                v-model="name"
                class="text-input"
                :placeholder="tr('Project name')"
              />
            </label>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
              <label class="form-field">
                <span class="stat-label">{{ tr('Workspace') }}</span>
                <input v-model="workspace" :readonly="!!photoBrief?.spaceProject" class="text-input" placeholder="live" />
              </label>
              <label class="form-field">
                <span class="stat-label">{{ tr('Folder') }}</span>
                <input v-model="taxonomy" class="text-input" placeholder="products/audio" />
              </label>
            </div>

            <div class="chip-picker-row">
              <button
                v-for="preset in categoryPresets"
                :key="preset"
                type="button"
                class="cat-chip"
                :class="{ active: taxonomy === preset }"
                @click="taxonomy = preset"
              >
                {{ preset.split("/").map(humanizeLabel).join(" / ") }}
              </button>
            </div>

            <label class="form-field">
              <span class="stat-label">{{ tr('Describe your idea') }}</span>
              <textarea
                v-model="description"
                class="text-input"
                rows="3"
                style="resize: vertical; font-family: inherit;"
                :placeholder="tr('Describe the scale, materials and moving parts.')"
              />
            </label>

            <fieldset class="objective-picker">
              <legend class="stat-label">{{ tr("Design goal") }}</legend>
              <div>
                <button v-for="(label, key) in goals" :key="key" type="button"
                  :aria-pressed="objective === key" @click="chooseGoal(key)">{{ tr(label) }}</button>
              </div>
              <p v-if="objective === 'exact_replica'">{{ tr("Cite the source for each measurement. Flag unknown details before building.") }}</p>
              <label><input type="checkbox" v-model="discover" />{{ tr("Suggest related designs from this library") }}</label>
              <label v-if="discover" class="asset-require">
                <span>{{ tr("Required terms") }}</span>
                <input type="text" class="text-input" v-model="requireText" maxlength="360" :placeholder="tr('Model or part IDs, comma separated')" />
              </label>
              <label v-if="discover && uploadedRefs.length">
                <input type="checkbox" v-model="photoCheck" />{{tr("Compare photos and include construction checks in the agent brief")}}
              </label>
              <p v-if="discover && photoCheck && uploadedRefs.some(p=>p.selection||p.libraryOrigin||p.parent)">
                {{tr("Your reviewed outlines and source fingerprints stay with this brief. Results are checked again on request.")}}
              </p>
              <template v-if="discover && photoCheck && uploadedRefs.length>1">
                <p>{{tr("Give different angles the same subject name. Unnamed photos are checked separately.")}}</p>
                <button type="button" class="btn" v-if="canGroup" @click="groupSubject">{{tr("Group as angles of one subject")}}</button>
              </template>
            </fieldset>
            <!-- Reference Image Upload Zone -->
            <div class="form-field">
              <span class="stat-label">{{ tr('Reference images') }}</span>
              <label v-if="uploadedRefs.length < 4" class="upload-dropzone">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  style="display: none;"
                  @change="onPickFiles"
                />
                <StudioIcon name="upload" :size="16" style="color: var(--cyan);" />
                <span>{{ tr('Add up to four images') }}</span>
              </label>
              <p v-if="uploadedRefs.length" class="role-note">{{ tr("Label what each photo shows. Leave the angle unknown if unsure.") }}</p>
              <div v-for="(img, idx) in uploadedRefs" :key="idx" class="ref-role">
                <img :src="img.dataUrl" :alt="img.name" />
                <input class="text-input" :aria-label="tr('Subject') + ' ' + (idx+1)" maxlength="96"
                  v-model="img.subject" :placeholder="tr('Subject or part')" />
                <select class="text-input" :aria-label="tr('View') + ' ' + (idx+1)" v-model="img.view">
                  <option v-for="(label, key) in views" :key="key" :value="key">{{ tr(label) }}</option>
                </select>
                <button type="button" class="btn icon-only" :aria-label="tr('Remove') + ' ' + img.name"
                  @click="uploadedRefs.splice(idx, 1)"><StudioIcon name="x" :size="12" /></button>
              </div>
            </div>
          </div>

          <div v-if="errorMsg" class="list-card fail" style="margin-top: 10px;">
            <div class="list-card-detail" style="color: var(--red);">{{ errorMsg }}</div>
          </div>

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px;">
            <button class="btn" @click="$emit('close')">{{ tr('Cancel') }}</button>
            <button
              class="btn primary"
              :disabled="submitting || reading || !name.trim()"
              @click="createAsset"
            >
              <StudioIcon name="plus" :size="13" />
              {{ tr(submitting ? "Creating…" : "Create brief") }}
            </button>
          </div>
        </template>

        <!-- Created Success State with 1-Click Copy Agent Prompt + Watch Live -->
        <template v-else>
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px;">
            <span class="pill pass">{{ tr('Brief ready') }}</span>
            <button class="btn primary" @click="copyPrompt">
              <StudioIcon name="copy" :size="13" />
              {{ tr(copied ? "Copied" : "Copy instructions") }}
            </button>
          </div>

          <div class="brief-review">
            <strong>{{ tr(goals[objective]) }}</strong>
            <div v-for="(r, idx) in createdResult.references" :key="r.file" class="ref-summary">
              <img :src="uploadedRefs[idx]?.dataUrl" alt="" />
              <span>{{ r.subject === 'unknown' ? tr('Unknown subject') : r.subject }}</span>
              <small>{{ tr(views[r.view]) }}</small>
            </div>
            <p v-if="createdResult.references.some(r => r.view === 'unknown' || r.subject === 'unknown')">
              {{ tr("Unassigned references stay unverified. Upload order never determines the camera.") }}
            </p>
            <details v-for="group in createdResult.photoReviews" :key="group.indices[0]" open>
              <summary>{{tr("Photo comparison")}} · {{group.indices.map(i=>i+1).join(" + ")}}</summary>
              <PhotoResults :result="group.result" readonly compact />
            </details>
            <template v-if="discover && (createdResult.suggestions.length || !createdResult.photoReviews?.length)">
              <strong>{{ tr('Optional comparisons') }}</strong>
              <p v-if="!createdResult.suggestions.length">{{ tr('No relevant local projects found. Continue with your own references.') }}</p>
              <details v-for="s in createdResult.suggestions" :key="s.id">
                <summary>{{ s.title }}</summary><p>{{ s.summary }}</p>
              </details>
            </template>
          </div>
          <div class="stat-label" style="margin-bottom: 5px;">
            {{ tr('Hand these instructions to your AI agent.') }}
          </div>
          <textarea readonly class="prompt-box" :value="createdResult.agentPrompt" />

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px;">
            <button class="btn" @click="resetAndClose">{{ tr('Done') }}</button>
            <button
              v-if="createdResult.project?.id"
              class="btn primary"
              @click="openCreated"
            >
              <span>{{ tr('Watch Live 3D') }}</span>
              <StudioIcon name="arrow-right" :size="13" />
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import type { Results } from "../brain/photos";
const PhotoResults=defineAsyncComponent(()=>import("../brain/PhotoResults.vue"));
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import type { PhotoBrief } from "../brain/photos";
import type { CatalogResponse, ProjectSummary } from "../types";

const props = defineProps<{
  open: boolean;
  photoBrief?: PhotoBrief;
  destination?: {id:string;name:string;category:string};
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "created", payload: { catalog: CatalogResponse; project: ProjectSummary | null }): void;
  (e: "open-project", id: string): void;
}>();

const categoryPresets = [
  "products/audio",
  "products/cameras",
  "products/watches",
  "products/appliances",
  "vehicles/chassis",
  "props/mechanical",
];

const name = ref("");
const workspace = ref("live");
const taxonomy = ref("products");
const description = ref("");
const goals = {original_design: "Original design", family_relative: "Related design", exact_replica: "Exact replica"};
const views = {unknown: "Unknown view", oblique: "Three-quarter", front: "Front", side: "Side", back: "Back",
  top: "Top", bottom: "Bottom", detail: "Detail", context: "Context"};
const objective = ref<keyof typeof goals>("original_design");
const discover = ref(false);
const photoCheck = ref(!!props.photoBrief);
const requireText = ref("");
function chooseGoal(key: keyof typeof goals) {
  objective.value = key;
  discover.value = key !== "original_design";
}
type Reference = {subject: string; view: keyof typeof views};
const uploadedRefs = ref<Array<Reference & { name: string; dataUrl: string; libraryOrigin?:string; selection?:unknown; parent?:unknown }>>([]);
const canGroup = computed(() =>
  uploadedRefs.value.some(r => !r.subject.trim()) &&
  !uploadedRefs.value.some(r => r.subject.trim().toLowerCase() === "unknown") &&
  new Set(uploadedRefs.value.map(r => r.subject.trim().toLowerCase()).filter(Boolean)).size <= 1
);
function groupSubject() {
  const name = uploadedRefs.value.find(r => r.subject.trim())?.subject.trim() || tr("Subject") + " 1";
  for (const r of uploadedRefs.value) if (!r.subject.trim()) r.subject = name;
}
const reading = ref(false);
const submitting = ref(false);
const errorMsg = ref("");
const copied = ref(false);
const createdResult = ref<{
  project: ProjectSummary | null;
  dir: string;
  agentPrompt: string;
  photoReviews?: {indices:number[];result:Results}[];
  references: Array<Reference & {file:string}>;
  suggestions: Array<{id:string; title:string; summary:string}>;
  catalog: CatalogResponse;
} | null>(null);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      if(props.destination?.id.startsWith("ws-")) workspace.value=props.destination.id.slice(3);
      if(props.photoBrief){
        workspace.value=props.photoBrief.scope;
        // The desk compares one subject from several angles. Keep its
        // evidence together unless the author deliberately splits it.
        const images = props.photoBrief.images;
        const subject = images.length>1 ? tr("Subject")+" 1" : "";
        uploadedRefs.value=images.map(item=>({...item,subject}));
      }
      if (props.destination) taxonomy.value=props.destination.category;
      errorMsg.value = "";
      copied.value = false;
    }
  },
  { immediate: true }
);

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Read failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(String(reader.result || ""));
      img.onload = () => {
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.88));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

async function onPickFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  if (reading.value) return;
  reading.value = true;
  const files = Array.from(input.files || []).slice(0, 4 - uploadedRefs.value.length);
  for (const f of files) {
    try {
      const dataUrl = await compressImageToDataUrl(f);
      uploadedRefs.value.push({ name: f.name, dataUrl, subject: "", view: "unknown" });
    } catch {
      // skip invalid file
    }
  }
  reading.value = false;
  input.value = "";
}

async function createAsset() {
  submitting.value = true;
  errorMsg.value = "";
  try {
    const res = await fetch("/api/projects/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.value.trim(),
        spaceProject: props.photoBrief?.spaceProject ?? props.destination?.id,
        workspace: workspace.value.trim() || "live",
        taxonomy: taxonomy.value
          .split("/")
          .map((s) => s.trim())
          .filter(Boolean),
        description: description.value.trim(),
        objective: objective.value, discover: discover.value,
        requiredTerms:discover.value?requireText.value.split(",").map(s=>s.trim()).filter(Boolean):undefined,
        refs: uploadedRefs.value,
        photoCheck: discover.value && photoCheck.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      errorMsg.value = data.error || "Failed to create live brief";
      return;
    }
    createdResult.value = data;
    emit("created", { catalog: data.catalog, project: data.project });
  } catch (err) {
    errorMsg.value = String(err);
  } finally {
    submitting.value = false;
  }
}

async function copyPrompt() {
  if (!createdResult.value) return;
  try {
    await navigator.clipboard.writeText(createdResult.value.agentPrompt);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch {
    // ignore
  }
}

function resetAndClose() {
  chooseGoal("original_design");
  name.value = "";
  description.value = "";
  uploadedRefs.value = [];
  createdResult.value = null;
  emit("close");
}

function openCreated() {
  const pid = createdResult.value?.project?.id;
  resetAndClose();
  if (pid) emit("open-project", pid);
}
</script>

<style scoped>
.objective-picker{margin:0;padding:0;min-width:0;border:0}
.objective-picker div{display:flex;gap:3px;background:var(--bg-root);padding:3px;border-radius:9px}
.objective-picker button{flex:1;min-height:36px;padding:5px;font-size:12px;color:var(--text-main);border-radius:7px;background:none;border:0;cursor:pointer}
.objective-picker button[aria-pressed=true]{color:var(--bg-root);background:var(--cyan);font-weight:650}
.objective-picker label{display:flex;gap:7px;align-items:center;font-size:12px;margin-top:7px;cursor:pointer}
.objective-picker input{accent-color:var(--cyan)}
.asset-require .text-input{flex:1;min-width:0;width:4em;font-size:12px;padding:7px 9px}
.ref-role,.ref-summary{display:grid;grid-template-columns:48px minmax(0,1fr) minmax(120px,30%) 36px;gap:8px;align-items:center}
.ref-role img,.ref-summary img{background:var(--bg-root);width:48px;height:48px;object-fit:contain;border-radius:6px}
.ref-role .text-input{min-width:0;width:100%;font-size:12px}
.ref-summary{grid-template-columns:48px 1fr auto;margin:8px 0}
.brief-review{font-size:13px;margin:12px 0;overflow-wrap:anywhere}
.brief-review details{padding:6px 0;border-bottom:1px solid var(--border-subtle)}
.brief-review summary{color:var(--cyan);cursor:pointer}
.brief-review p,.role-note,.objective-picker p{font-size:12px;line-height:1.45;margin:5px 0;opacity:.82}
@media(max-width:480px){.ref-role{grid-template-columns:48px minmax(0,1fr) 38px}.ref-role img,.ref-role button{grid-row:1/3}.ref-role button{grid-column:3}.ref-role .text-input{grid-column:2}}
</style>
