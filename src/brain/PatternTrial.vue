<script setup lang="ts">
import { ref, computed, onBeforeUnmount, onMounted } from "vue";
import ReferencePicker from "./ReferencePicker.vue";
import ReviewSet from "./ReviewSet.vue";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import {
  angles,
  comparisonModes,
  metric,
  photoTypes,
  api,
  loadPhoto,
  failure,
  reasonText,
  outlineHint,
  type OutlineHint,
  type Pattern,
  type Role,
  type Scope,
  type Photo,
} from "./photos";
const props = defineProps<{ pattern: Pattern; context: Scope; photo?: Photo }>();
const emit = defineEmits<{ close: []; teach: [photo: Photo, role: Role] }>();
const titles = {
  consistent: "Agrees with you",
  contradiction: "Disagrees with you",
  repeat: "Already seen",
  unresolved: "Undecided",
};
type Verdict = {
  trace?: OutlineHint;
  outcome: keyof typeof titles;
  reason: string;
  predicted: Role | null;
  positive: number | null;
  opponent: number | null;
};
const title = ref<HTMLElement>();
const items = ref<{ photo: Photo; expected: Role | null }[]>([]);
const result = ref<Verdict[]>([]);
const busy = ref(false),
  error = ref(""),
  hover = ref(false);
const controller = new AbortController();
const ready = computed(() => items.value.length > 0 && items.value.every((i) => i.expected) && !busy.value);
const roles: Role[] = ["for", "against"];
const label = (role: Role) => tr(role === "for" ? "Present" : "Absent");
const available = computed(
  () => props.photo && !items.value.some((i) => i.photo.dataUrl === props.photo?.dataUrl),
);
onMounted(() => title.value?.focus());
onBeforeUnmount(() => controller.abort());
function reset() {
  result.value = [];
  error.value = "";
}
function append(photo: Photo) {
  reset();
  items.value.push({ photo: { ...photo }, expected: null });
}
async function add(files: FileList | null) {
  hover.value = false;
  if (!files?.length || busy.value) return;
  if (files.length + items.value.length > 4) {
    error.value = tr("Test up to four photos at once.");
    return;
  }
  busy.value = true;
  try {
    const next = [];
    for (const f of Array.from(files)) next.push(await loadPhoto(f));
    next.forEach(append);
  } catch (e) {
    error.value = failure(e);
  } finally {
    busy.value = false;
  }
}
function upload(event: Event) {
  const node = event.target as HTMLInputElement;
  void add(node.files);
  node.value = "";
}
async function compare() {
  if (!ready.value) return;
  reset();
  busy.value = true;
  const { id, revision } = props.pattern;
  try {
    const r = await api<{ id: string; revision: number; results: Verdict[] }>(
      "patterns",
      {
        ...props.context,
        id,
        revision,
        action: "test",
        suggestOutline: true,
        trials: items.value.map(
          ({ photo: { view, dataUrl, selection, parent, libraryOrigin }, expected }) => ({
            view,
            dataUrl,
            selection,
            parent,
            libraryOrigin,
            expected,
          }),
        ),
      },
      controller.signal,
    );
    if (r.id === id && r.revision === revision) result.value = r.results;
  } catch (e) {
    error.value = failure(e);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section
    class="pd-trial"
    :class="{ hover }"
    aria-labelledby="pd-trial-name"
    @dragover.prevent="hover = true"
    @dragleave.self="hover = false"
    @drop.prevent="add($event.dataTransfer?.files || null)"
  >
    <div class="pd-header-row">
      <span class="pd-kicker"
        >{{ tr("Test a pattern") }} · {{ tr(comparisonModes[pattern.mode]) }} · v{{ pattern.revision }}</span
      >
      <button type="button" class="btn" @click="emit('close')">{{ tr("Back to photos") }}</button>
    </div>
    <h2 id="pd-trial-name" ref="title" tabindex="-1">{{ pattern.title }}</h2>
    <p>{{ pattern.check }}</p>
    <p class="pd-hint">
      {{
        tr(
          "Choose one photo per object. Mark whether the feature is visible before comparing. Tests don’t change the pattern.",
        )
      }}
    </p>
    <p v-if="pattern.checkView !== 'unknown'" class="pd-info">
      {{ tr("Use this angle") }} · {{ tr(angles[pattern.checkView]) }}
    </p>
    <ReviewSet
      :photos="items.map((i) => i.photo)"
      :mode="pattern.mode"
      :context="context"
      :disabled="busy"
      @apply="
        (n, selection) => {
          items[n].photo.selection = selection;
          reset();
        }
      "
    />
    <div class="pd-trial-row">
      <article v-for="(item, i) in items" :key="i">
        <div class="pd-test-frame">
          <img :src="item.photo.dataUrl" :alt="item.photo.name" />
          <button
            type="button"
            class="icon-action"
            :aria-label="tr('Remove photo') + ' ' + (i + 1)"
            :disabled="busy"
            @click="
              items.splice(i, 1);
              reset();
            "
          >
            <Icon name="x" :size="16" />
          </button>
        </div>
        <select
          v-model="item.photo.view"
          :aria-label="tr('View') + ' ' + (i + 1)"
          :disabled="busy"
          class="text-input"
          @change="reset"
        >
          <option v-for="(name, value) in angles" :key="value" :value="value">{{ tr(name) }}</option>
        </select>
        <div class="pd-modes" role="group" :aria-label="tr('Expected feature') + ' ' + (i + 1)">
          <button
            type="button"
            v-for="role in roles"
            :key="role"
            :disabled="busy"
            :aria-pressed="item.expected === role"
            @click="
              if (item.expected !== role) {
                reset();
                item.expected = role;
              }
            "
          >
            {{ label(role) }}
          </button>
        </div>
        <div v-if="result[i]" class="pd-verdict" :data-outcome="result[i].outcome">
          <strong>{{ tr(titles[result[i].outcome]) }}</strong>
          <span v-if="result[i].predicted">{{ tr("Prediction") }} · {{ label(result[i].predicted!) }}</span>
          <small v-if="result[i].positive != null"
            >{{ tr("Similarity") }} · {{ tr("for") }} {{ metric(result[i].positive) }} / {{ tr("against") }}
            {{ metric(result[i].opponent) }}</small
          >
          <div v-if="result[i].trace" class="pd-guess" :data-lean="result[i].trace!.leans">
            <b v-if="result[i].trace!.leans">{{ tr("Preview") }} · {{ label(result[i].trace!.leans!) }}</b>
            <span>{{ outlineHint(result[i].trace!) }}</span>
            <span v-if="result[i].trace!.state === 'proposed'">{{ tr("Review before using.") }}</span>
          </div>
          <small v-else>{{ reasonText(result[i].reason) }}</small>
          <button
            type="button"
            v-if="result[i].outcome !== 'repeat' && result[i].outcome !== 'consistent' && item.expected"
            class="pd-link"
            @click="emit('teach', item.photo, item.expected!)"
          >
            {{ tr("Review for teaching") }} <Icon name="arrow-right" :size="15" />
          </button>
        </div>
      </article>
      <div class="pd-test-add" v-if="items.length < 4">
        <Icon name="compare" :size="30" />
        <label class="pd-pick btn">
          {{ tr("Add test photos") }}
          <input
            type="file"
            :accept="photoTypes"
            multiple
            :disabled="busy"
            @change="upload"
            :aria-label="tr('Add test photos')"
          />
        </label>
        <ReferencePicker
          :context="context"
          :disabled="busy"
          :label="tr('Test with library photo')"
          @pick="append"
        />
        <button
          v-if="available && photo"
          type="button"
          class="pd-link"
          :disabled="busy"
          @click="append(photo)"
        >
          {{ tr("Use current photo") }}
        </button>
      </div>
    </div>
    <p class="pd-error" role="alert" v-if="error">{{ error }}</p>
    <div class="pd-tools">
      <button v-if="!result.length" type="button" class="btn primary" :disabled="!ready" @click="compare">
        {{ busy ? tr("Checking…") : tr("Test without saving") }}
      </button>
      <button
        v-else
        type="button"
        class="btn"
        @click="
          items = [];
          reset();
        "
      >
        {{ tr("Test new objects") }}
      </button>
      <small role="status" v-if="result.length">{{
        tr("Only these photos were tested. Nothing was saved.")
      }}</small>
    </div>
  </section>
</template>
<style scoped>
.pd-trial {
  display: grid;
  gap: 10px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  padding: 0 0 24px;
}
.pd-trial h2 {
  outline: 0;
  overflow-wrap: anywhere;
}
.pd-trial-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 14px;
  margin: 10px 0;
}
.pd-trial-row article,
.pd-test-add {
  display: grid;
  align-content: start;
  gap: 11px;
  min-width: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-card);
  padding: 14px;
  background: var(--bg-elev);
  grid-template-columns: minmax(0, 1fr);
}
.pd-test-frame {
  position: relative;
  background: #080e16;
  border-radius: 10px;
  overflow: hidden;
}
.pd-test-frame img {
  display: block;
  width: 100%;
  height: clamp(148px, min(25cqw, 24vh), 246px);
  object-fit: contain;
}
.pd-trial-row .pd-modes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.pd-trial-row .pd-modes button {
  min-height: 38px;
  padding: 4px;
  font-size: 13px;
  text-align: center;
  justify-content: center;
}
@media (pointer: coarse) {
  .pd-trial-row .pd-modes button,
  .pd-trial-row select {
    min-height: 44px;
  }
}
.pd-test-frame .icon-action {
  position: absolute;
  right: 5px;
  top: 5px;
  background: var(--bg-elev);
}
.pd-test-add {
  align-content: center;
  justify-items: center;
  min-height: 180px;
  border-style: dashed;
  color: var(--cyan);
  background: radial-gradient(circle, var(--border-subtle) 1px, transparent 1px) 0 0 / 18px 18px;
}
.hover .pd-test-add {
  border-color: var(--cyan);
}
.pd-verdict {
  display: grid;
  gap: 6px;
  justify-items: start;
  font-size: 14px;
  padding-top: 8px;
}
.pd-verdict[data-outcome="consistent"] strong {
  color: var(--cyan);
}
.pd-verdict[data-outcome="contradiction"] strong {
  color: var(--warning, #dc9952);
}
.pd-verdict button {
  margin-top: 4px;
  display: flex;
  gap: 6px;
  align-items: center;
}
</style>
