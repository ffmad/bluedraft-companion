<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "./StudioIcon.vue";
import type { ProjectSummary } from "../types";
import type { Angle } from "../utils/buildPreview";
import { tr } from "../i18n";
import { title, version, reviewFor, rev, problems, failed, type Asset } from "../utils/projectSpace";
import Badge from "./VisibilityBadge.vue";
import type { Access } from "../utils/visibility";
const props = defineProps<{ asset: Asset; busy: boolean; access: Access }>();
const emit = defineEmits<{ inspect: [id: string]; review: [data: Record<string, unknown>] }>();
// Selection stays bound to the displayed revision during a live rebuild.
const selected = ref(rev(props.asset.versions[0]));
const prior = ref(rev(props.asset.versions[1] || props.asset.versions[0]));
const candidate = computed(() => props.asset.versions.find((p) => rev(p) === selected.value));
const baseline = computed(() => props.asset.versions.find((p) => rev(p) === prior.value));
const pair = computed(() => !!candidate.value && !!baseline.value && prior.value !== selected.value);
const overlay = ref(false),
  split = ref(50),
  note = ref("");
const person = ref(localStorage.getItem("bd_reviewer") || "Local reviewer");
const angle = ref<Angle>("Studio");
const previews = ref<Record<string, string>>({});
const loading = ref(false);
const imageOf = (p: ProjectSummary) => previews.value[rev(p)] || "";
watch(
  () => [selected.value, prior.value, angle.value, rev(props.asset.build)],
  async (_, __, cleanup) => {
    const ctrl = new AbortController();
    cleanup(() => ctrl.abort());
    previews.value = {};
    if (!candidate.value) return;
    const models = pair.value && baseline.value ? [baseline.value, candidate.value] : [candidate.value];
    loading.value = true;
    try {
      const { renderBuilds } = await import("../utils/buildPreview");
      const pictures = await renderBuilds(models, angle.value, ctrl.signal);
      if (!ctrl.signal.aborted) previews.value = Object.fromEntries(models.map((p, i) => [rev(p), pictures[i]]));
    } catch {
      /* Opening the original model stays available on unsupported devices. */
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
          <option v-for="p in asset.versions" :key="p.id" :value="rev(p)">{{ version(p) }} · {{ title(p) }}</option>
        </select></label
      >
      <label
        >{{ tr("Candidate")
        }}<select v-model="selected" @change="note = ''">
          <option v-for="p in asset.versions" :key="p.id" :value="rev(p)">{{ version(p) }} · {{ title(p) }}</option>
        </select></label
      >
    </div>
    <div class="chips sub">
      <select v-model="angle" aria-label="Camera angle">
        <option v-for="v in ['Studio', 'Front', 'Side', 'Top']" :key="v" :value="v">{{ tr(v) }}</option>
      </select>
      <span v-if="loading" class="tiny">{{ tr("Rendering model previews…") }}</span>
      <template v-else-if="pair && baseline && imageOf(baseline) && imageOf(candidate)">
        <button class="chip" :class="{ on: !overlay }" @click="overlay = false">{{ tr("Side by side") }}</button>
        <button class="chip" :class="{ on: overlay }" @click="overlay = true">{{ tr("Wipe") }}</button></template
      >
    </div>
    <template v-if="overlay && pair && baseline && imageOf(baseline) && imageOf(candidate)">
      <div class="compare" :style="{ '--x': split + '%' }">
        <img :src="imageOf(candidate)" :alt="title(candidate)" />
        <img class="original" :src="imageOf(baseline)" :alt="title(baseline)" /><i /> <b>{{ version(baseline) }}</b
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
            {{ tr("parts") }} · {{ p.summary.joints }} {{ tr("joints") }}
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
    <p v-if="pair && imageOf(candidate)" class="tiny sub">
      {{ tr("Same scale, angle and lighting. Models are centered independently.") }}
    </p>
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
        {{ tr("Request changes") }}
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
