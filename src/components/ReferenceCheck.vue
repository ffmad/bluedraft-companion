<template>
  <section class="reference-check">
    <header>
      <strong>{{ tr("Reference check") }}</strong>
      <button type="button" :disabled="loading" @click="load">{{ tr(loading ? "Checking…" : "Recheck") }}</button>
    </header>
    <p v-if="error || brief?.evidenceError" class="warning">{{ error || brief?.evidenceError }}</p>
    <template v-if="brief">
      <div class="assignment" v-for="ref in brief.references" :key="ref.file">
        <code>{{ ref.file }}</code><span>{{ ref.subject }} · {{ ref.view }}</span>
      </div>
      <p v-if="!project.tomlFile">{{ tr("Waiting for a blueprint") }}</p>
      <template v-else-if="brief.evidence">
        <p v-if="brief.evidence.blocking.length" class="warning">
          {{ tr("Resolve these source conflicts before building.") }}
        </p>
        <div v-for="issue in issues" :key="issue.key" class="issue">
          <strong>{{ issue.target }} · {{ issue.property }}</strong>
          <div v-for="(claim,i) in issue.claims" :key="i" class="assignment">
            <code>{{ claim.value }}</code><small>{{ claim.sources.join(", ") }}</small>
          </div>
          <p>{{ advice(issue.code) }}</p>
          <details><summary>{{ tr("Why this needs review") }}</summary>
            <div v-for="message in issue.messages" :key="message">{{ message }}</div>
          </details>
        </div>
        <p>{{ brief.evidence.counts.certified }} {{ tr("supported claims") }} ·
          {{ brief.evidence.counts.inferred }} {{ tr("inferred") }} ·
          {{ brief.evidence.counts.rejected }} {{ tr("retired") }}</p>
      </template>
      <p v-else-if="!brief.evidenceError">{{ tr("References guide the design. No measurements are certified here.") }}</p>
    </template>
  </section>
</template>
<script setup lang="ts">
import {computed, ref, watch} from "vue";
import type {BrainBrief, ProjectManifest} from "../types";
import {tr} from "../i18n";
const props = defineProps<{project:ProjectManifest}>();
const brief = ref<BrainBrief>();
const error = ref("");
const loading = ref(false);
const issues = computed(() => {
  const result = new Map<string,{key:string; target:string; property:string; code:string; messages:string[];
    claims:Array<{value:string; sources:string[]}>}>();
  const evidence = brief.value?.evidence;
  for (const b of evidence?.blocking || []) {
    const key = JSON.stringify([b.target,b.property]);
    const group = result.get(key) || {key,...b,messages:[] as string[],claims:(evidence?.comparisons || [])
      .filter(c=>c.target===b.target && c.property===b.property)};
    if (b.code === "evidence_disputed") group.code = b.code;
    group.messages.push(b.message);
    result.set(key,group);
  }
  return [...result.values()];
});
function advice(code:string) {
  if (code === "evidence_stale") return tr("Check the new source revision before updating this citation.");
  if (code === "evidence_disputed") return tr("Compare the exact model and revision. Retire the contradicted claim or leave the feature unverified.");
  return tr("Link a source for this property or mark the detail as inferred in the blueprint.");
}
let request = 0;
async function load() {
  const ticket = ++request;
  loading.value = true;
  brief.value = undefined;
  error.value = "";
  try {
    const res = await fetch("/api/brain/brief", { method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({assetId:props.project.id, discover:false}) });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || tr("Reference check unavailable"));
    if (ticket === request) brief.value = data;
  } catch (e) { if (ticket === request) error.value = String(e); }
  finally { if (ticket === request) loading.value = false; }
}
watch(() => [props.project.id, props.project.updatedAtMs], load, {immediate:true});
</script>
<style scoped>
.reference-check{border:1px solid var(--border-subtle);padding:12px;border-radius:12px;font-size:12px;line-height:1.48;overflow-wrap:anywhere;margin-bottom:10px}
header,.assignment{display:flex;align-items:center;justify-content:space-between;gap:10px}
header{margin-bottom:8px}
button{background:transparent;color:var(--cyan);cursor:pointer;font-size:12px}
p{margin:7px 0 0}
code,small{color:var(--text-muted)}
.warning,.issue strong{color:var(--text-main)}
.issue summary{cursor:pointer;color:var(--cyan);margin-top:5px}
.issue code{color:var(--text-main);font-weight:600}
.issue .assignment{padding-top:4px}
.issue{border-left:2px solid #ce8038;margin:10px 0;padding:1px 10px}
</style>
