<template>
  <dialog ref="dialog" :aria-label="tr(createdResult ? 'Review & build' : scoping ? 'What should we build?' : 'Start with an idea')" @cancel.prevent="$emit('close')" v-if="open" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card" style="max-width: 580px;">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 14.5px; color: var(--text-main);">
            {{ tr(createdResult ? 'Review & build' : scoping ? 'What should we build?' : 'Start with an idea') }}
          </div>
          <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">
            {{ tr(createdResult ? '3 of 3 · Brief saved on this computer' : scoping ? '2 of 3 · Design choices' : '1 of 3 · Idea and references') }}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="step-indicator" aria-hidden="true"><i class="passed"/><i :class="{passed:scoping}"/><i :class="{passed:!!createdResult}"/></div>
      <div class="modal-body">
        <template v-if="!createdResult">
          <p v-if="destination && !scoping">{{tr("Workspace")}} · {{destination.name}}</p>
          <div v-show="!scoping" class="form-grid">
            <label class="form-field">
              <span class="stat-label">{{ tr('Model name') }}</span>
              <input
                v-model="name" maxlength="55"
                class="text-input"
                :placeholder="tr('Model name')"
              />
            </label>

            <label class="form-field">
              <span class="stat-label">{{ tr('Describe your idea') }}</span>
              <textarea
                v-model="description" autofocus
                class="text-input"
                rows="3" maxlength="2400"
                style="resize: vertical; font-family: inherit;"
                :placeholder="tr('What are you imagining?')"
              />
            </label>

            <!-- Reference Image Upload Zone -->
            <div class="form-field">
              <span class="stat-label">{{ tr('Reference images') }}</span>
              <label v-if="uploadedRefs.length < 4" class="upload-dropzone" :class="{dragging}" @dragover.prevent="dragging=true" @dragleave="dragging=false" @drop.prevent="dropFiles">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  class="upload-input" :aria-label="tr('Reference images')"
                  @change="onPickFiles"
                />
                <StudioIcon name="upload" :size="16" style="color: var(--cyan);" />
                <span>{{ tr('Choose or drop up to four images') }}</span>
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
            <details class="destination">
              <summary>{{tr("Save to")}} · {{workspace || 'live'}} / {{taxonomy || tr('Folder')}}</summary>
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

            </details>
          </div>

          <div v-if="scoping" class="form-grid choices-page">
            <div class="scope-context">
              <strong>{{ name }}</strong>
              <p v-if="defaultsLoaded">{{tr("Using your last detail, use and finish for this workspace.")}} <button class="btn" @click="resetDefaults">{{tr("Reset")}}</button></p>
              <template v-if="preferences.length">
                <p>{{tr("From workspace memory · include in this brief?")}}</p>
                <label class="scope-check" v-for="pref in preferences" :key="pref.id">
                  <input type="checkbox" v-model="accepted" :value="pref.summary"/> {{pref.summary}}
                </label>
              </template>
            </div>
            <DesignQuestions @references="switchStep(false)" v-model="scope" :exact="objective==='exact_replica'"
              :photos="uploadedRefs.map(img=>({url:img.dataUrl,label:img.subject || img.name}))"/>
            <label class="scope-check"><input type="checkbox" v-model="remember"/>{{tr("Remember detail, use and finish for this workspace on this browser")}}</label>
            <p class="role-note">{{tr("Review saves the brief locally. You choose when to start building.")}}</p>
          </div>
          <div v-if="errorMsg" class="list-card fail" role="alert" style="margin-top: 10px;">
            <div class="list-card-detail" style="color: var(--red);">{{ errorMsg }}</div>
          </div>

        </template>

        <template v-else>
          <BuildOptions v-if="createdResult.project" :id="createdResult.project.id" @watch="followBuild" @revised="onRevised"/>
          <div class="brief-review">
            <details v-if="createdResult.references.length">
              <summary>{{tr("References")}} · {{createdResult.references.length}}</summary>
              <div v-for="(r, idx) in createdResult.references" :key="r.file" class="ref-summary">
                <img :src="uploadedRefs[idx]?.dataUrl" alt="" />
                <span>{{ r.subject === 'unknown' ? tr('Unknown subject') : r.subject }}</span>
                <small>{{ tr(views[r.view]) }}</small>
              </div>
              <p>{{ tr("Unassigned references stay unverified. Upload order never determines the camera.") }}</p>
            </details>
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
          <details class="brief-copy">
            <summary>{{tr("Use another agent")}}</summary>
            <textarea readonly class="prompt-box" :value="createdResult.agentPrompt" :aria-label="tr('Instructions')"/>
            <button class="btn" @click="copyPrompt"><StudioIcon name="copy" :size="13"/>{{ tr(copied ? "Copied" : "Copy instructions") }}</button>
          </details>
          <div class="brief-links">
            <button class="btn" @click="resetAndClose">{{ tr('Close') }}</button>
            <button v-if="createdResult.project?.id" class="btn" @click="openCreated">{{ tr('Open brief') }}<StudioIcon name="arrow-right" :size="13"/></button>
          </div>
        </template>
      </div>
      <div v-if="!createdResult" class="brief-actions">
        <button class="btn" :disabled="submitting" @click="scoping ? switchStep(false) : $emit('close')">{{tr(scoping?"Back":"Cancel")}}</button>
        <button v-if="!scoping" class="btn primary" :disabled="reading || !name.trim()" @click="switchStep(true)">
          {{tr("Review scope")}} <StudioIcon name="arrow-right" :size="15"/>
        </button>
        <button v-else class="btn primary" :disabled="submitting || reading || !name.trim() || !validScope(scope)" @click="createAsset">
          {{tr(submitting?"Saving…":"Review & build")}}
        </button>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount as beforeDialogClose, onMounted as onDialogOpen, useTemplateRef } from "vue";
const dialogRef=useTemplateRef<HTMLDialogElement>("dialog");
onDialogOpen(()=>dialogRef.value?.showModal());
beforeDialogClose(()=>dialogRef.value?.close());
import { tr } from "../i18n";
import { computed, defineAsyncComponent, nextTick, ref, watch } from "vue";
import BuildOptions from "./BuildOptions.vue";
import DesignQuestions from "./DesignQuestions.vue";
import { designTitle, initialScope, normalizedScope, validScope, prepareIntake } from "../utils/designScope";
const scope = ref(initialScope());
const scoping = ref(false);
const preferences = ref<{id:string;summary:string}[]>([]);
const accepted=ref<string[]>([]);
const defaultsLoaded=ref(false),remember=ref(false);
let lastWorkspace="", revision=0;
function preferenceKey(){
  return "bd:scope:v1:"+JSON.stringify([props.destination?.id||props.photoBrief?.spaceProject||"",workspace.value.trim()||"live"]);
}
function resetDefaults(){
  const {detail,purpose,finish}=initialScope();
  Object.assign(scope.value,{detail,purpose,finish});
  defaultsLoaded.value=false;remember.value=false;
}
async function loadDefaults(){
  const current=++revision, key=preferenceKey();
  preferences.value=[];
  if(lastWorkspace!==key){
    lastWorkspace=key; accepted.value=[];
    resetDefaults();
    try{
      const item=JSON.parse(localStorage.getItem(key)||"null");
      if(item){
        const {detail,purpose,finish}=normalizedScope({...initialScope(),detail:item.detail,purpose:item.purpose,finish:item.finish},false);
        Object.assign(scope.value,{detail,purpose,finish});
        defaultsLoaded.value=remember.value=true;
      }
    }catch{ /* Browser storage is optional. */ }
  }
  try{
    const r=await fetch("/api/brain/brief",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({query:name.value+" "+description.value,scope:workspace.value.trim()||"live",spaceProject:props.destination?.id||props.photoBrief?.spaceProject,
        objective:objective.value,discover:false,taxonomy:taxonomy.value.split("/").filter(Boolean)})});
    if(!r.ok)return;
    const data=await r.json();
    if(current===revision && scoping.value && !submitting.value){
      preferences.value=(data.assumedDefaults||[]).filter((p:{confidence:string;summary:string})=>
        ["confirmed_by_user","verified"].includes(p.confidence) && p.summary?.length<=700).slice(0,3);
      accepted.value=accepted.value.filter(item=>preferences.value.some(p=>p.summary===item));
    }
  }catch{ /* The brief is usable with no Design Brain. */ }
}
function followBuild(id:string,run:string) {
  emit("close");
  emit("watch",id,run);
}
async function switchStep(next: boolean) {
  scoping.value = next;
  if(next)void loadDefaults();
  errorMsg.value = "";
  await nextTick();
  dialogRef.value?.querySelector<HTMLElement>(next ? ".scope-questions button[aria-pressed=true]" : "[autofocus]")?.focus();
  dialogRef.value?.querySelector(".modal-body")?.scrollTo(0, 0);
}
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
  (e: "watch", id:string,run:string):void;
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
  if(key==="exact_replica"&&scope.value.photoTarget==="style")scope.value.photoTarget="unknown";
  discover.value = key !== "original_design";
}
type Reference = {subject: string; view: keyof typeof views};
const uploadedRefs = ref<Array<Reference & { name: string; dataUrl: string; libraryOrigin?:string; selection?:unknown; parent?:unknown }>>([]);
const generatedName=computed(()=>designTitle(description.value)||(uploadedRefs.value.length?tr("Photo study"):""));
watch(generatedName,(suggestion,previous)=>{
  if(!name.value.trim()||name.value===previous)name.value=suggestion;
});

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

function onRevised(line:string) {
  // Keep the optional copyable instructions in sync with the saved answers.
  if(createdResult.value)createdResult.value.agentPrompt=createdResult.value.agentPrompt.replace(/^Design requirements .*$/m,()=>line);
}
function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Read failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(Error("Invalid image"));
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

const dragging=ref(false);
async function onPickFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  await addImages(Array.from(input.files||[]));
  input.value="";
}
function dropFiles(ev: DragEvent){
  dragging.value=false;
  void addImages(Array.from(ev.dataTransfer?.files||[]));
}
async function addImages(files: File[]){
  if (reading.value || submitting.value) return;
  reading.value = true;
  errorMsg.value="";
  try{
    for(const f of files){
      if(uploadedRefs.value.length>=4){
        errorMsg.value=tr("Only the first four images were added.");
        break;
      }
      try{
        if(!["image/jpeg","image/png","image/webp"].includes(f.type))throw Error();
        const dataUrl = await compressImageToDataUrl(f);
        uploadedRefs.value.push({name:f.name,dataUrl,subject:"",view:"unknown"});
      } catch {
        errorMsg.value=tr("Couldn’t read an image. Use a JPG, PNG or WebP file.");
      }
    }
  } finally {
    reading.value = false;
  }
}

async function createAsset() {
  submitting.value = true;
  errorMsg.value = "";
  try {
    const answers=prepareIntake({idea:description.value,memory:accepted.value.filter(text=>preferences.value.some(p=>p.summary===text))},
      scope.value,uploadedRefs.value.length>0);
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
        description: answers.brief, intake:answers.intake, designScope:answers.designScope,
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
    try{
      const {detail,purpose,finish}=scope.value;
      if(remember.value)localStorage.setItem(preferenceKey(),JSON.stringify({detail,purpose,finish}));
      else localStorage.removeItem(preferenceKey());
    }catch{ /* Preferences are optional. */ }
    createdResult.value = data;
    await nextTick();
    dialogRef.value?.querySelector<HTMLElement>(".modal-head button")?.focus();
    dialogRef.value?.querySelector(".modal-body")?.scrollTo(0, 0);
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
.scope-context{font-size:13px;overflow-wrap:anywhere}
.scope-context p{margin:4px 0;color:var(--text-muted)}
.brief-links{margin-top:18px;display:flex;gap:8px;justify-content:end}
.brief-copy{font-size:13px}.brief-copy summary{cursor:pointer;color:var(--cyan)}
.brief-copy textarea{width:100%;box-sizing:border-box;margin:8px 0}

.step-indicator{display:flex;flex:none;gap:3px}
.step-indicator i{flex:1;height:3px;background:var(--border-subtle)}
.step-indicator .passed{background:var(--cyan)}
.upload-dropzone.dragging{border-color:var(--cyan);background:color-mix(in srgb,var(--cyan) 9%,transparent)}
.scope-check,.brief-actions {display:flex;align-items:center;gap:8px;font-size:13px}
.scope-check{min-height:42px;cursor:pointer}
.scope-check input{accent-color:var(--cyan);margin:0;width:17px;height:17px;flex:none}
.choices-page{gap:7px}
.choices-page>.scope-check{border-top:1px solid var(--border-subtle);color:var(--text-muted);padding-top:6px}
.brief-actions {justify-content:flex-end;flex:none;border-top:1px solid var(--border-subtle);padding:10px 16px}
.brief-actions button {min-height:44px}

.objective-picker{margin:0;padding:0;min-width:0;border:0}
.objective-picker div{display:flex;gap:3px;background:var(--bg-root);padding:3px;border-radius:9px}
.objective-picker button{flex:1;min-height:44px;padding:5px;font-size:12px;color:var(--text-main);border-radius:7px;background:none;border:0;cursor:pointer}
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
