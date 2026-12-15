<template>
  <button type="button" class="sub-pill" @click="open">
    <StudioIcon name="focus" :size="13" /> {{ tr("Spatial review") }}
  </button>
  <Teleport to="body">
    <dialog ref="panel" class="spatial" aria-labelledby="spatial-title" @keydown.stop @cancel.prevent="close">
      <header>
        <div>
          <small>{{ tr("Local analysis") }}</small>
          <h2 id="spatial-title">{{ tr("Spatial review") }}</h2>
        </div>
        <button type="button" :aria-label="tr('Close')" @click="close"><StudioIcon name="x" :size="16" /></button>
      </header>
      <p v-if="error || discard" role="alert">
        {{ error || tr("Unsaved marks") }}
        <button v-if="discard" type="button" @click="dismiss">{{ tr("Discard changes") }}</button>
        <button v-else type="button" :disabled="busy" @click="request()">{{ tr(dirty ? "Discard and reload" : "Reload") }}</button>
      </p>
      <div v-if="report">
        <div class="summary">
          <strong :class="{ complete: report.ready }">{{ report.ready ? tr("Ready for a draft") : tr("Review needed") }}</strong>
          <span>{{ report.width_mm != null ? report.width_mm + " mm" : report.scale.replaceAll("_", " ") }}</span>
        </div>
        <p v-if="report.frames > 1">
          {{ report.frames }} {{ tr("samples") }} · {{ report.keyframes.length }} {{ tr(report.keyframes.length === 1 ? "keyframe" : "keyframes") }}
          · {{ report.low_detail }} {{ tr("low detail") }} · {{ report.duplicates }} {{ tr("duplicates") }}
        </p>
        <p v-else>{{ tr(report.low_detail ? "The sample has little usable detail." : selectedSide ? (selectedTop ? "Front + side + top · motion unverified" : "Front + side · motion unverified") : "Single reference · motion unverified") }}</p>
        <p v-if="report.keyframe_ms.length" class="times">{{ tr("Selected views") }} · {{ report.keyframe_ms.map(seconds).join(" · ") }}</p>
        <div v-if="report.survey" class="survey">
          <div v-for="(count, kind) of report.survey" :key="kind"><strong>{{ count }}</strong> {{ tr((count === 1 ? singleLabels[kind] : surveyLabels[kind]) || String(kind)) }}</div>
        </div>
        <SpatialSurvey v-if="report.surfaces?.length" :patches="report.surfaces" :objects="report.objects" />
        <template v-if="report.image_size">
          <label v-if="images.length>1" class="reference">{{ tr("Reference") }}
            <select :value="selectedImage" :disabled="busy || dirty || !!proposal" @change="verify(($event.target as HTMLSelectElement).value)">
              <option disabled value="">{{ tr("Select the original image") }}</option>
              <option v-for="image in images" :key="image.name" :value="image.name">{{ image.name }}</option>
            </select>
          </label>
          <div v-if="report.automatic" class="auto-record">
            <strong>{{tr("Automatic fit")}}</strong>
            <span v-for="(value,id) of report.automatic.answers" :key="id">{{tr(id)}} · {{tr(value)}}</span>
          </div>
          <label v-if="images.length>1 && !proposal && verifiedUrl && !report.marks?.length" class="reference">{{ tr("Side view (optional)") }}
            <select v-model="selectedSide" :disabled="busy || dirty">
              <option value="">{{ tr("None (single view)") }}</option>
              <option v-for="image in sideCandidates" :key="image.name" :value="image.name">{{ image.name }}</option>
            </select>
          </label>
          <div v-if="selectedSide && !proposal && verifiedUrl && !report.marks?.length" class="facing-row">
            <span>{{ tr("Subject faces in side view") }}</span>
            <div class="actions">
              <button type="button" :aria-pressed="sideFacing === 'left'" :disabled="busy || dirty" @click="sideFacing = 'left'">{{ tr("Front left") }}</button>
              <button type="button" :aria-pressed="sideFacing === 'right'" :disabled="busy || dirty" @click="sideFacing = 'right'">{{ tr("Front right") }}</button>
            </div>
          </div>
          <label v-if="images.length>1 && !proposal && verifiedUrl && !report.marks?.length" class="reference">{{ tr("Top view (optional)") }}
            <select v-model="selectedTop" :disabled="busy || dirty">
              <option value="">{{ tr("None") }}</option>
              <option v-for="image in topCandidates" :key="image.name" :value="image.name">{{ image.name }}</option>
            </select>
          </label>
          <button class="primary propose" type="button" v-if="!proposal && verifiedUrl && !report.marks?.length"
            :disabled="busy || dirty" @click="propose()">{{tr("Detect structure")}}</button>
          <div v-if="report.ready && !proposal && verifiedUrl" class="twin-box">
            <label class="twin-toggle">
              <input type="checkbox" v-model="projectPhotos" :disabled="busy" />
              <span>{{ tr("Project reference photos onto 3D surface") }}</span>
            </label>
            <button class="primary twin-btn" type="button" :disabled="busy || dirty" @click="buildInstantTwin()">
              {{ tr("Build instant 3D twin") }}
            </button>
            <p v-if="twinResult" class="twin-status">
              <strong>{{ twinResult.glb }}</strong> · {{ (twinResult.elapsed_ms / 1000).toFixed(1) }} s
              <template v-if="twinResult.projected"> · {{ tr("Photo-textured") }}</template>
              <template v-if="twinResult.mech"> · {{ twinResult.mech.total_mass_g >= 1000 ? `${(twinResult.mech.total_mass_g / 1000).toFixed(1)} kg` : `${twinResult.mech.total_mass_g.toFixed(0)} g` }} · {{ tr("Tip margin") }} {{ twinResult.mech.min_tip_margin_mm >= 0 ? "+" : "" }}{{ twinResult.mech.min_tip_margin_mm.toFixed(1) }} mm</template>
            </p>
          </div>
          <SpatialProposal v-if="verifiedUrl && proposal" :proposal="proposal" :size="report.image_size" :url="verifiedUrl"
            :busy="busy" @cancel="proposal=null" @apply="choose" />
          <SpatialMarks v-else-if="verifiedUrl" :key="epoch" :url="verifiedUrl" :size="report.image_size"
            :marks="report.marks || []" :suggestions="report.suggestions || []" :busy="busy" @dirty="changed" @save="save" />
          <p v-else-if="!images.length">{{ tr("Add the original image to refs/ to edit marks.") }}</p>
        </template>
        <div v-if="report.ready && !proposal && report.survey && !report.image_size" class="twin-box">
          <label v-if="(report.survey?.openings ?? 0) > 0" class="twin-toggle">
            <input type="checkbox" v-model="openableDoors" :disabled="busy" />
            <span>{{ tr("Add hinged doors on verified openings") }}</span>
          </label>
          <div class="twin-actions">
            <button class="primary twin-btn" type="button" :disabled="busy || dirty" @click="buildInstantTwin()">
              {{ tr("Build instant 3D twin") }}
            </button>
            <button v-if="(report.survey?.objects ?? 0) > 0" type="button" class="match-btn" :disabled="busy || dirty" @click="matchProxies()">
              {{ tr("Match room objects to catalog") }}
            </button>
          </div>
          <p v-if="twinResult" class="twin-status">
            <strong>{{ twinResult.glb }}</strong> · {{ (twinResult.elapsed_ms / 1000).toFixed(1) }} s
            <template v-if="twinResult.mech"> · {{ twinResult.mech.total_mass_g >= 1000 ? `${(twinResult.mech.total_mass_g / 1000).toFixed(1)} kg` : `${twinResult.mech.total_mass_g.toFixed(0)} g` }} · {{ tr("Tip margin") }} {{ twinResult.mech.min_tip_margin_mm >= 0 ? "+" : "" }}{{ twinResult.mech.min_tip_margin_mm.toFixed(1) }} mm</template>
          </p>
          <div v-if="proxyMatches" class="proxy-matches">
            <div class="proxy-meta">{{ proxyMatches.proxies_evaluated }} {{ tr("objects") }} · {{ proxyMatches.catalog_blueprints_indexed }} {{ tr("catalog blueprints") }}</div>
            <div v-for="row in proxyMatches.results" :key="row.proxy_id" class="proxy-row">
              <strong>{{ row.proxy_id }}</strong>
              <span v-if="row.matches.length">{{ row.matches[0].name }} · {{ Math.round(row.matches[0].score * 100) }}% · {{ row.matches[0].yaw_deg }}°</span>
              <span v-else>{{ tr("No close match") }}</span>
            </div>
          </div>
        </div>
        <details v-if="report.review_ranges?.length" open>
          <summary>{{ tr("Check these intervals") }}</summary>
          <p v-for="span in report.review_ranges" :key="span.first">
            <b v-if="span.start_ms != null && span.end_ms != null">{{ seconds(span.start_ms) }} – {{ seconds(span.end_ms) }}</b>
            <b v-else>{{ tr("Samples") }} {{ span.first + 1 }} – {{ span.last + 1 }}</b>
            {{ tr(span.reason === "low_detail" ? "Little detail. If this view matters, move more slowly or hold the camera still." :
              "Similar views. Move sideways while keeping a common edge in view.") }}
          </p>
        </details>
        <section v-for="claim of proposal ? [] : report.claims" :key="claim.id">
          <div class="summary">
            <h3>{{ tr(claim.id.split(".")[0].replaceAll("_", " ")) }} · {{ claim.target }}</h3>
            <small v-if="claim.decision">{{ label(claim.decision.choice) }}</small>
          </div>
          <p>{{ tr(claim.decision ? explanations[claim.decision.choice] || claim.message : claim.message) }}</p>
          <label v-if="claim.id === 'scale'" class="width">
            {{ tr("Subject width (mm)") }}
            <input type="number" v-model.number="width" min="0" step="any" :disabled="busy" />
          </label>
          <div class="actions" v-if="claim.choices.length">
            <button v-for="option in claim.choices" :key="option" type="button"
              :aria-pressed="claim.decision?.choice === option"
              :disabled="busy || dirty || (option === 'set_width' && !(Number(width) > 0))"
              @click="decide(claim.id, option)">{{ label(option) }}</button>
          </div>
        </section>
        <footer>{{ tr("Choices are saved locally with this capture.") }}</footer>
      </div>
      <form v-else-if="!busy && !error && project.spatial?.sources.length" @submit.prevent="request({ action:'analyze', source })">
        <p>{{ tr("Analyze a reference on this computer. The review stays linked to that capture.") }}</p>
        <label>{{ tr("Reference") }}
          <select v-model="source">
            <option v-for="name in project.spatial.sources" :key="name">{{ name }}</option>
          </select>
        </label>
        <button class="primary" type="submit" :disabled="!source">{{ tr("Analyze locally") }}</button>
      </form>
      <p v-if="busy" role="status">{{ tr("Working…") }}</p>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import SpatialSurvey, {type Patch, type ObjectProxy} from "./SpatialSurvey.vue";
import SpatialProposal, { type Offer } from "./SpatialProposal.vue";
import SpatialMarks from "./SpatialMarks.vue";
import type { Mark, Point } from "../utils/spatialMarks";
import type { ProjectManifest } from "../types";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";

const singleLabels: Record<string,string> = { patches:"Surface", openings:"Opening", unknown:"Unknown", viewpoints:"Viewpoint", objects:"Object proxy" };
const surveyLabels: Record<string,string> = { patches:"Surfaces", openings:"Openings", unknown:"Unknown", viewpoints:"Viewpoints", objects:"Object proxies" };
type TwinResult = {
  blueprint: string;
  glb: string;
  projected: boolean;
  build_ms: number;
  project_ms: number;
  elapsed_ms: number;
  mech?: { total_mass_g: number; min_tip_margin_mm: number; worst_pose: string; passed: boolean } | null;
};
type ProxyMatchCandidate = {
  name: string;
  score: number;
  uniform_scale: number;
  yaw_deg: number;
  catalog_size_m: [number, number, number];
};
type ProxyMatches = {
  catalog_blueprints_indexed: number;
  proxies_evaluated: number;
  results: Array<{
    proxy_id: string;
    proxy_size_m: [number, number, number];
    cylindrical_score: number;
    matches: ProxyMatchCandidate[];
  }>;
};
type Report = {
  automatic?: { answers: Record<string,string> };
  twin?: TwinResult;
  proxy_matches?: ProxyMatches;
  surfaces?:Patch[]; objects?:ObjectProxy[]; suggestions?:Point[][]; image_size?: Point; marks?: Mark[]; survey?: Record<string,number>;
  revision: string; ready: boolean; frames: number; scale: string; width_mm: number | null;
  keyframes: number[]; keyframe_ms: number[]; duplicates: number; low_detail: number;
  review_ranges?: Array<{ first: number; last: number; start_ms: number | null; end_ms: number | null; reason: string }>;
  claims: Array<{ id: string; target: string; message: string; choices: string[]; decision: { choice: string } | null }>;
};
const props = defineProps<{ project: ProjectManifest }>();
const panel = ref<HTMLDialogElement>();
const source = ref(props.project.spatial?.sources[0] || "");
const width = ref<number | string>("");
const busy = ref(false);
const report = ref<Report | null>(null);
const proposal=ref<Offer|null>(null);
const twinResult = ref<TwinResult | null>(null);
const proxyMatches = ref<ProxyMatches | null>(null);
const sideFacing = ref<"left" | "right">("left");
const selectedTop = ref("");
const projectPhotos = ref(true);
const openableDoors = ref(false);
function propose() {
  const payload: Record<string, unknown> = { action: "propose", source: selectedImage.value };
  if (selectedSide.value) {
    payload.side = selectedSide.value;
    payload.side_facing = sideFacing.value;
  }
  if (selectedTop.value) payload.top = selectedTop.value;
  return request(payload);
}
function choose(answers:Record<string,string>) {
  if (!proposal.value) return;
  const payload: Record<string, unknown> = {
    action: "choose",
    proposal: proposal.value.proposal_id,
    answers,
    source: selectedImage.value,
  };
  if (selectedSide.value) {
    payload.side = selectedSide.value;
    payload.side_facing = sideFacing.value;
  }
  if (selectedTop.value) payload.top = selectedTop.value;
  return request(payload);
}
function buildInstantTwin() {
  const payload: Record<string, unknown> = {
    action: "instant_twin",
    project_photos: projectPhotos.value,
    openable_doors: openableDoors.value,
  };
  if (selectedImage.value) payload.source = selectedImage.value;
  if (selectedSide.value) {
    payload.side = selectedSide.value;
    payload.side_facing = sideFacing.value;
  }
  if (selectedTop.value) payload.top = selectedTop.value;
  return request(payload);
}
function matchProxies() {
  return request({ action: "match_proxies", top: 3 });
}
const error = ref("");
const dirty = ref(false), discard = ref(false), epoch = ref(0);
const images = computed(() => (props.project.refs || []).filter(image => props.project.spatial?.sources.includes(image.name)));
const selectedImage = ref(""), selectedSide = ref(""), verifiedUrl = ref("");
const sideCandidates = computed(() => images.value.filter(img => img.name !== selectedImage.value));
const topCandidates = computed(() => images.value.filter(img => img.name !== selectedImage.value && img.name !== selectedSide.value));
const endpoint = computed(() => "/api/spatial/" + encodeURIComponent(props.project.id));
const labels: Record<string, string> = {
  set_width: "Save width", relative_only: "Keep relative", preserve_damage: "Preserve damage",
  intentional: "Intentional shape", as_seen: "As shown", proxy: "Keep as proxy",
};
const explanations: Record<string, string> = {
  set_width: "Only this width is anchored. Other dimensions still need evidence.",
  relative_only: "Use proportions only. Physical dimensions remain unknown.",
  preserve_damage: "Keep the visible damage. Check the damaged outline against the reference before accepting the model.",
  intentional: "Keep the asymmetric outline as designed.",
  as_seen: "Preserve what is visible. Leave hidden details unresolved.",
  proxy: "Only a placeholder is supported here.",
};
const seconds = (ms: number) => (ms / 1000).toFixed(1) + " s";
const label = (key: string) => tr(labels[key] || key);

function changed(value:boolean) {
  dirty.value = value;
  discard.value = false;
}
function dismiss() {
  changed(false);
  verifiedUrl.value = "";
  proposal.value=null;
  panel.value?.close();
}
function close() {
  if (busy.value) return;
  if (!dirty.value) return dismiss();
  discard.value = true;
  panel.value?.scrollTo({top:0});
}
function save(marks: Mark[]) {
  return request({ action:"mark", source:selectedImage.value, revision:report.value?.revision, marks });
}
// Do not show one capture's marks on another reference, even if dimensions agree.
async function verify(name:string) {
  const image = images.value.find(r => r.name===name);
  if (!image || !report.value) return;
  busy.value = true;
  selectedImage.value = name;
  if (selectedSide.value === name) selectedSide.value = "";
  verifiedUrl.value = "";
  error.value = "";
  try {
    const res = await fetch(endpoint.value + "?source=" + encodeURIComponent(name), {cache:"no-store"});
    const data = await res.json();
    if (!res.ok || !data.report) throw Error(data.error || tr("This reference is unavailable."));
    if (data.report.revision !== report.value.revision) throw Error(tr("Review changed. Reload before editing."));
    verifiedUrl.value = image.url + "?t=" + (image.mtimeMs || Date.now());
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
function open() {
  panel.value?.showModal();
  if (!busy.value) void request();
}
function decide(claim: string, choice: string) {
  return request({ action:"decide", revision:report.value?.revision, claim, choice,
    width_mm: choice==="set_width" ? Number(width.value) : undefined });
}
async function request(body?: object) {
  busy.value = true;
  error.value = "";
  try {
    const res = await fetch(endpoint.value, {
      method:body ? "POST" : "GET", cache:"no-store",
      headers:body ? { "Content-Type":"application/json" } : {},
      body:body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw Error(json.error || res.statusText);
    if (body && "action" in body && body.action==="propose"){
      if(!json.report || json.report.revision!==report.value?.revision) throw Error(tr("Review changed. Reload before editing."));
      proposal.value=json.report;
      return;
    }
    proposal.value=null;
    if (json.report?.twin) twinResult.value = json.report.twin;
    if (json.report?.proxy_matches) {
      proxyMatches.value = json.report.proxy_matches;
      requestAnimationFrame(() => panel.value?.querySelector(".proxy-matches")?.scrollIntoView({ block: "nearest" }));
    }
    report.value = json.report;
    width.value = report.value?.width_mm ?? "";
    epoch.value++;
    changed(false);
    if (!body) verifiedUrl.value = "";
    if (report.value?.image_size && !verifiedUrl.value) {
      if (body && "source" in body && typeof body.source==="string") selectedImage.value=body.source;
      const candidate = images.value.length === 1 ? images.value[0].name : selectedImage.value;
      if (candidate) await verify(candidate);
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    panel.value?.scrollTo({top:0});
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.spatial { margin:auto; width:min(490px,94vw); max-height:88dvh; overflow:auto; padding:20px;
  background:var(--bg-panel); color:var(--text-main); border:1px solid var(--border-strong);
  box-shadow:var(--shadow-soft); border-radius:16px; font:14px/1.5 var(--font-sans); }
.auto-record {display:flex;gap:12px;align-items:center;flex-wrap:wrap;color:var(--text-muted);font-size:13px}
.auto-record strong{color:var(--cyan)}
.spatial:has(.marks,.option-view) { width:min(755px,94vw); }
.reference { display:block; font-size:13px; }
.reference select { max-width:100%; }
.facing-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin:4px 0 8px; font-size:13px; color:var(--text-muted); }
.facing-row .actions { margin-top:0; }
.twin-box { border-top:1px solid var(--border-subtle); margin-top:10px; padding-top:10px; }
.twin-toggle { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--text-muted); cursor:pointer; }
.twin-toggle input { width:auto; min-height:auto; margin:0; }
.twin-actions { display:flex; gap:8px; flex-wrap:wrap; margin:4px 0 6px; }
.twin-actions > button { flex:1 1 180px; width:auto; margin:0; }
.twin-status { font-size:12px; color:var(--cyan); margin:4px 0 0; }
.match-btn { width:100%; margin:2px 0 6px; }
.proxy-matches { margin-top:8px; display:flex; flex-direction:column; gap:5px; }
.proxy-meta { font-size:12px; color:var(--text-muted); }
.proxy-row { display:flex; justify-content:space-between; gap:8px; font-size:12.5px; padding:5px 8px;
  border-radius:7px; background:var(--bg-elev); border:1px solid var(--border-subtle); }
.survey { display:flex; flex-wrap:wrap; gap:12px; color:var(--text-muted); }
.survey strong { color:var(--cyan); }
.spatial::backdrop { background:#070b12ab; }
header,.summary,.width,.actions { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
header { margin-bottom:16px; }
h2,h3,p { margin:0; }
h2 { font-size:20px; }
h3 { text-transform:capitalize; font-size:14px; overflow-wrap:anywhere; }
small,.times,.complete { color:var(--cyan); }
strong { color:var(--amber); }
p,footer { color:var(--text-muted); margin-block:8px 12px; }
section,footer { border-top:1px solid var(--border-subtle); padding-top:14px; margin-top:16px; }
footer,.times { font-size:12px; }
.actions { justify-content:flex-start; margin-top:10px; }
summary { cursor:pointer; color:var(--amber); }
details { max-height:150px; overflow:auto; }
details b { color:var(--text-main); display:block; }
.spatial button,select,input { background:var(--bg-elev); border:1px solid var(--border-strong);
  border-radius:8px; color:var(--text-main); min-height:36px; padding:6px 11px; font:inherit; }
select,.primary { width:100%; margin:8px 0; }
input { width:145px; }
.spatial button { cursor:pointer; }
button.primary { background:var(--primary-bg); color:white; }
button:disabled { opacity:.48; cursor:default; }
.spatial button:enabled:hover,button[aria-pressed=true] { color:var(--cyan); border-color:var(--cyan); background:var(--cyan-soft); }
[role=alert] { color:var(--amber); overflow-wrap:anywhere; }
</style>
