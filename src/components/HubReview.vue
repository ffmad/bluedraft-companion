<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import {humanizeLabel} from "../utils/format";
import Icon from "./StudioIcon.vue";
import type { ProjectSummary, IterationDiff } from "../types";
import type { Angle } from "../utils/buildPreview";
import { tr } from "../i18n";
import { title, version, reviewFor, rev, problems, failed, type Asset } from "../utils/projectSpace";
import Badge from "./VisibilityBadge.vue";
import type { Access } from "../utils/visibility";
const PhysicalLearning=defineAsyncComponent(()=>import("../brain/PhysicalLearning.vue"));
const SurfaceLearning = defineAsyncComponent(() => import("../brain/SurfaceLearning.vue"));
const isLearningHost = typeof location !== "undefined" && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
const props = defineProps<{ asset: Asset; toolbar?:boolean; currentId?:string; baselineId?:string; busy: boolean; access: Access }>();
const emit = defineEmits<{ inspect: [id: string]; review: [data: Record<string, unknown>] }>();
// Selection stays bound to the displayed revision during a live rebuild.
const startIndex=Math.max(0,props.asset.versions.findIndex(p=>p.id===props.currentId));
const selected = ref(rev(props.asset.versions[startIndex]));
const prior = ref(rev(props.asset.versions.find(p=>p.id===props.baselineId) || props.asset.versions[startIndex+1] || props.asset.versions[0]));
const candidate = computed(() => props.asset.versions.find((p) => rev(p) === selected.value));
const baseline = computed(() => props.asset.versions.find((p) => rev(p) === prior.value));
const pair = computed(() => !!candidate.value && !!baseline.value && prior.value !== selected.value);
const overlay = ref(true),
  split = ref(50),
  note = ref("");
const person = ref(localStorage.getItem("bd_reviewer") || "Local reviewer");
const angle = ref<Angle>("Studio");
const canApprove=computed(()=>{
  const p=candidate.value;
  return !!p && !p.pipeline?.active && !p.openPins && !failed(p) && !!p.primaryGlbUrl &&
    reviewFor(props.asset,p)?.verdict!=="approved" && !problems(p).length;
});
const decisionHeading = ref<HTMLElement>();
function showDecision() {
  decisionHeading.value?.focus({preventScroll:true});
  decisionHeading.value?.scrollIntoView({block:"center"});
}
const previews = ref<Record<string, string>>({});
const loading = ref(false);
const diff=ref<IterationDiff>();
const savedAngles=ref<Array<{label:string;urls:Record<string,string>}>>([]);
const detail=ref("");
const focusPart=ref(""),focusError=ref("");
watch([prior,selected,detail],()=>{focusPart.value="";focusError.value=""});
function caption(p:ProjectSummary){
  const name=(title(p).split(" · ").slice(1).join(" · ") || title(p)).replace(/^Part to edit: [^\s]+\s*/,"");
  return [version(p),name].filter(Boolean).join(" · ");
}
watch([candidate,baseline],async ([to,from],_,cleanup)=>{
  const ctrl=new AbortController();
  cleanup(()=>ctrl.abort());
  diff.value=undefined;
  detail.value="";
  savedAngles.value=[];
  if(!to || !from || from.id===to.id)return;
  const request=async (id:string,path="")=>{
    const res=await fetch("/api/project/"+encodeURIComponent(id)+path,{signal:ctrl.signal});
    return res.ok ? await res.json() : null;
  };
  try {
    const [change,latest,earlier]=await Promise.all([request(to.id,"/diff"),request(to.id),request(from.id)]);
    if(ctrl.signal.aborted)return;
    if(change?.diff?.fromId===from.id && change.diff.toId===to.id) diff.value=change.diff;
    for(const render of latest?.renders || []){
      const match=earlier?.renders?.find((r:{name:string})=>r.name===render.name);
      if(!match || !render.url || !match.url)continue;
      savedAngles.value.push({label:render.name,urls:{[rev(to)]:render.url,[rev(from)]:match.url}});
    }
  } catch { /* The build summaries and shared-camera previews are independent evidence. */ }
},{immediate:true});
const changes=computed(()=>{
  const d=diff.value,a=baseline.value,b=candidate.value;
  if(!a||!b||!pair.value)return [];
  const list:string[]=[];
  if(d){
    for (const [key,rows] of [[tr("Added"),d.partsAdded],[tr("Removed"),d.partsRemoved],[tr("Changed parts"),d.partsChanged],
      [tr("Changed motion"),[...d.jointsAdded,...d.jointsRemoved,...d.jointsChanged]]] as const) {
      if(rows.length) list.push(key+" · "+rows.map(row=>row.label || row.id).join(", "));
    }
    for (const v of d.varsChanged) list.push(v.key+" · "+(v.from??"—")+" → "+(v.to??"—"));
    for (const change of d.scopeDeltas) list.push(change.label+" · "+change.fromHeadline+" → "+change.toHeadline);
  }
  if(a.summary.parts!==b.summary.parts) list.push(tr("Blueprint entries")+" · "+a.summary.parts+" → "+b.summary.parts);
  if(a.summary.tris!==b.summary.tris && a.summary.tris!=null && b.summary.tris!=null)list.push(tr("Triangles")+" · "+a.summary.tris.toLocaleString()+" → "+b.summary.tris.toLocaleString());
  return list;
});
const imageOf = (p: ProjectSummary) => detail.value ? savedAngles.value.find(item=>item.label===detail.value)?.urls[rev(p)] || "" : previews.value[rev(p)] || "";
watch(
  () => [selected.value, prior.value, angle.value, rev(props.asset.build),focusPart.value],
  async (_, __, cleanup) => {
    const ctrl = new AbortController();
    cleanup(() => ctrl.abort());
    previews.value = {};
    if (!candidate.value) return;
    const models = pair.value && baseline.value ? [baseline.value, candidate.value] : [candidate.value];
    loading.value = true;
    if(focusPart.value)focusError.value="";
    try {
      const { renderBuilds } = await import("../utils/buildPreview");
      const pictures = await renderBuilds(models, angle.value, ctrl.signal,focusPart.value);
      if (!ctrl.signal.aborted) previews.value = Object.fromEntries(models.map((p, i) => [rev(p), pictures[i]]));
    } catch {
      if(!ctrl.signal.aborted && focusPart.value){
        focusPart.value="";
        focusError.value=tr("A matching close-up is unavailable. Showing both models in full.");
      }
    } finally {
      if (!ctrl.signal.aborted) loading.value = false;
    }
  },
  { immediate: true },
);
function decide(verdict: string) {
  localStorage.setItem("bd_reviewer", person.value);
  emit("review", {
    action: "review",
    asset: props.asset.key,
    revisionId: selected.value,
    verdict,
    note: note.value,
    actor: person.value,
  });
}
</script>
<template>
  <div class="sHead">
    <div class="grow">
      <p class="small">{{ tr("Review") }} · {{ asset.category }}</p>
      <h2 id="hubDialogTitle">{{ title(asset.build) }}</h2>
    </div>
  </div>
  <template v-if="candidate">
    <div v-if="asset.versions.length > 1" class="pair">
      <label
        >{{ tr("Compare with")
        }}<select v-model="prior">
          <option v-for="p in asset.versions" :key="p.id" :value="rev(p)">{{ caption(p) }}</option>
        </select></label
      >
      <label
        >{{ tr("Candidate")
        }}<select v-model="selected" @change="note = ''">
          <option v-for="p in asset.versions" :key="p.id" :value="rev(p)">{{ caption(p) }}</option>
        </select></label
      >
    </div>
    <div class="change-block" v-if="pair && baseline">
      <strong>{{tr("What changed?")}} · {{version(baseline)}} → {{version(candidate)}}</strong>
      <ul v-if="changes.length"><li v-for="(change,i) in changes.slice(0,3)" :key="i">{{change}}</li></ul>
      <p v-else>{{tr("No recorded differences for this pair. Check the two views below.")}}</p>
      <details v-if="changes.length>3"><summary>{{tr("More")}} · {{changes.length-3}}</summary>
        <p v-for="(change,i) in changes.slice(3)" :key="i">{{change}}</p>
      </details>
    </div>
    <!-- The toolbar opens the decision step. Saving remains explicit, after
         the reviewer sees the version, notes and any sharing consequences. -->
    <Teleport v-if="toolbar" to="#review-actions">
      <button type="button" class="btn decision-shortcut" :class="{primary:canApprove}"
        :disabled="busy" @click="showDecision" :title="tr('Visual approval')+' · '+version(candidate)">
        {{tr(canApprove ? "Approve…" : reviewFor(asset,candidate)?.verdict==="approved" ? "Approved" : "Decision")}}
      </button>
    </Teleport>
    <div class="chips sub comparison-options">
      <button v-if="!toolbar" type="button" class="chip decision-shortcut" @click="showDecision">{{tr("Review decision")}} ↓</button>
      <select v-if="pair && savedAngles.length" v-model="detail" :aria-label="tr('Comparison source')">
        <option value="">{{tr("Shared camera")}}</option>
        <option v-for="entry in savedAngles" :key="entry.label" :value="entry.label">{{entry.label}}</option>
      </select>
      <select v-if="!detail" v-model="angle" :aria-label="tr('Camera angle')">
        <option v-for="v in ['Studio', 'Front', 'Side', 'Top']" :key="v" :value="v">{{ tr(v) }}</option>
      </select>
      <select v-if="!detail && pair && diff?.partsChanged.length" v-model="focusPart" class="focus-part" :aria-label="tr('Compare a changed part')">
        <option value="">{{ tr("Whole model") }}</option>
        <option v-for="p in diff.partsChanged" :key="p.id" :value="p.id">{{tr("Close-up")}} · {{humanizeLabel(p.label||p.id)}}</option>
      </select>
      <span v-if="loading && !detail" class="tiny">{{ tr("Rendering model previews…") }}</span>
      <template v-else-if="pair && baseline && imageOf(baseline) && imageOf(candidate)">
        <button class="chip" :aria-pressed="!overlay" :class="{ on: !overlay }" @click="overlay = false">{{ tr("Side by side") }}</button>
        <button class="chip" :aria-pressed="overlay" :class="{ on: overlay }" @click="overlay = true">{{ tr("Wipe") }}</button></template
      >
    </div>
    <p role="status" v-if="focusError&&!detail" class="tiny">{{focusError}}</p>
    <template v-if="overlay && pair && baseline && imageOf(baseline) && imageOf(candidate)">
      <div class="wipe-view">
        <div class="compare" :style="{ '--x': split + '%' }">
          <img :src="imageOf(candidate)" :alt="title(candidate)" />
          <img class="original" :src="imageOf(baseline)" :alt="title(baseline)" /><i />
          <input v-model.number="split" type="range" min="0" max="100" tabindex="-1" aria-hidden="true" class="drag-wipe" /> <b>{{ version(baseline) }}</b
          ><b>{{ version(candidate) }}</b>
        </div>
        <input
          v-model.number="split"
          class="comparison"
          type="range"
          min="0"
          max="100"
          :aria-label="tr('Comparison split')"
        />
      </div>
    </template>
    <div :class="{ pair }">
      <div v-for="p in pair && baseline ? [baseline, candidate] : [candidate]" :key="p.id" class="evidence box">
        <button
          v-if="!overlay || !pair || !imageOf(candidate) || !baseline || !imageOf(baseline)"
          class="wide"
          @click="$emit('inspect', p.id)"
        >
          <template v-if="!overlay || !pair || !imageOf(candidate) || !baseline || !imageOf(baseline)">
            <img v-if="imageOf(p)" class="zoom" :src="imageOf(p)" :alt="title(p)" />
            <div v-else class="empty wide">
              <Icon name="cube" />{{ tr(loading ? "Rendering…" : "Preview unavailable · Inspect model") }}
            </div>
          </template>
        </button>
        <div class="details">
          <div class="between">
            <strong>{{ version(p) }} · {{ tr(reviewFor(asset, p)?.verdict || "Unreviewed") }}</strong>
            <button class="link" @click="$emit('inspect', p.id)">
              {{ tr("Inspect") }}<Icon name="external-link" />
            </button>
          </div>
          <p class="small">
            {{ p.summary.tris?.toLocaleString() ?? "—" }} {{ tr("triangles") }} · {{ p.summary.parts }}
            {{ tr("blueprint entries") }} · {{ p.summary.joints }} {{ tr("joints") }}
          </p>
          <div class="row sub">
            <span
              v-for="[label, result] of [
                ['Geometry', p.summary.geoPassed],
                ['Textures', p.summary.texPassed],
                ['Constraints', p.summary.constraintsPassed],
              ]"
              :key="String(label)"
              class="tiny"
              :class="result == null ? '' : result ? 'mint' : 'orange'"
              >{{ tr(String(label)) }} {{ result == null ? "—" : result ? "✓" : "×" }}</span
            >
          </div>
          <p v-if="p.openPins" class="orange small">{{ p.openPins }} {{ tr("unresolved pins") }}</p>
          <p v-if="p.summary.dfmAdvisories" class="orange small">{{tr("Manufacturing advisory")}} · {{p.summary.dfmAdvisories}}</p>
          <p v-if="problems(p).length" class="orange small">
            {{ tr("Failed checks") }} · {{ problems(p).join(", ") }}
          </p>
          <p v-if="failed(p)" class="orange small">{{ p.pipeline?.message || tr("Build failed") }}</p>
        </div>
      </div>
    </div>
    <p v-if="pair && baseline && baseline.summary.tris && candidate.summary.tris" class="note">
      {{ tr("Triangle change") }} · {{ ((candidate.summary.tris / baseline.summary.tris - 1) * 100).toFixed(1) }}%
    </p>
    <p v-if="detail" class="tiny sub">{{tr("Saved renders with the same filename. Framing may differ.")}}</p>
    <p v-else-if="pair && imageOf(candidate)" class="tiny sub">
      {{ tr("Same scale, angle and lighting. Models are centered independently.") }}
    </p>
    <PhysicalLearning v-if="candidate?.id && isLearningHost" :key="candidate.id" :project-id="candidate.id" />
    <SurfaceLearning v-if="candidate?.id && isLearningHost" :project-id="candidate.id" />
    <h3 ref="decisionHeading" tabindex="-1" class="review-decision">{{tr("Visual approval")}} · {{tr(reviewFor(asset, candidate)?.verdict || "Unreviewed")}}</h3>
    <p class="small">{{tr("Your decision is separate from the technical checks above.")}}</p>
    <label class="lab">{{ tr("Reviewer") }}<input v-model="person" maxlength="80" /></label>
    <label class="lab"
      >{{ tr("Decision note") }} · {{ version(candidate)
      }}<textarea v-model="note" rows="2" maxlength="2000" :placeholder="tr('Describe what to keep or change')" />
    </label>
    <p v-if="access.mode === 'approved'" class="sub small">
      <Badge :access="access" label />
      {{ tr(access.paused ? "Automatic publishing paused" : "Approval uploads this model to Studio.") }}
    </p>
    <div class="action">
      <button
        class="hub-btn"
        :disabled="busy || !person.trim() || !!candidate.pipeline?.active"
        @click="decide('pending')"
      >
        {{ tr("Queue review") }}
      </button>
      <button
        class="hub-btn"
        :disabled="busy || !person.trim() || !note.trim() || !!candidate.pipeline?.active"
        @click="decide('changes')"
      >
        {{ tr("Mark as needing changes") }}
      </button>
      <button
        class="hub-btn primary"
        :disabled="
          busy ||
          !person.trim() ||
          !!candidate.pipeline?.active ||
          !!candidate.openPins ||
          failed(candidate) ||
          !candidate.primaryGlbUrl
        "
        @click="decide('approved')"
      >
        {{ tr("Approve") }} {{ version(candidate) }}
      </button>
    </div>
    <p
      v-if="candidate.openPins || failed(candidate) || !candidate.primaryGlbUrl || candidate.pipeline?.active"
      class="note"
    >
      {{ tr("Approval requires an inactive build with a model, no build failure and no open pins.") }}
    </p>
    <p v-if="problems(candidate).length" class="note">
      {{ tr("A visual approval leaves all failed check results intact.") }}
    </p>
    <div v-if="asset.decisions.length" class="sub">
      <h3>{{ tr("Decision history") }}</h3>
      <div v-for="d in asset.decisions" :key="d.at" class="sub">
        <strong
          >{{
            asset.versions.find((p) => rev(p) === d.revision)
              ? version(asset.versions.find((p) => rev(p) === d.revision)!)
              : tr("Earlier build")
          }}
          · {{ tr(d.verdict) }}</strong
        >
        <span class="tiny"> · {{ d.actor }} · {{ new Date(d.at).toLocaleString() }}</span>
        <p>{{ d.note }}</p>
      </div>
    </div>
  </template>
  <p v-else class="orange">{{ tr("The build changed. Close this review and reopen the current version.") }}</p>
</template>
