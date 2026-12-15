<script setup lang="ts">
import { computed, onMounted, ref, nextTick } from "vue";
import { tr } from "../i18n";
import ReferencePicker from "./ReferencePicker.vue";
import PatternCheck from "./PatternCheck.vue";
import ReviewSet from "./ReviewSet.vue";
import Icon from "../components/StudioIcon.vue";
import {
  angles,
  comparisonModes,
  api,
  loadPhoto,
  failure,
  photoTypes,
  type Draft,
  type Role,
  type Photo,
  type Scope,
  type Pattern,
} from "./photos";
const props = defineProps<{
  context: Scope;
  comparisonHost?: HTMLElement;
  pattern?: Pattern;
  photo?: Photo;
  role?: Role;
}>();
const emit = defineEmits<{ saved: [string]; close: []; working: [boolean] }>();
const draft = ref<Draft>({
  title: "",
  advice: "",
  check: "",
  checkView: "unknown",
  examples: [],
  mode: "appearance",
});
const confirm = ref(false);
const showGroups = ref(false);
const busy = ref(false);
const loading = ref(false);
const error = ref("");
const name = ref<HTMLInputElement>();
const sides = ["for", "against"] as const;
const hasExample = computed(() => draft.value.examples.some((e) => e.role === "for"));
const hasCounter = computed(() => draft.value.examples.some((e) => e.role === "against"));
const isValid = computed(
  () => hasExample.value && draft.value.title.trim() && draft.value.advice.trim() && draft.value.check.trim(),
);
const methods = {
  appearance: "Compare the whole image, including texture and context.",
  outline: "Compare proportions between upright views of the whole object.",
  span: "Compare open space between supports in upright views. Keep the entire base visible.",
  opening: "Compare the size, count and position of gaps. Check shadows and printed marks.",
  cutout:
    "Compare only whether a clear enclosed gap appears in this view, regardless of size. All examples on one side must show it and all on the other side must lack it.",
};
function mark(role: Role, photo = props.photo) {
  if (!photo || busy.value || draft.value.examples.length >= 16) return;
  const existing = draft.value.examples.find((e) => e.dataUrl === photo.dataUrl);
  if (existing) {
    existing.role = role;
    return;
  }
  draft.value.examples.push({
    dataUrl: photo.dataUrl,
    libraryOrigin: photo.libraryOrigin,
    parent: photo.parent,
    selection: photo.selection,
    view: photo.view,
    role,
  });
}
async function load() {
  error.value = "";
  loading.value = true;
  try {
    if (props.pattern) {
      draft.value = await api<Draft>("patterns", { ...props.context, action: "read", id: props.pattern.id });
      showGroups.value = draft.value.examples.some((e) => !!e.group);
      if (props.role && draft.value.revision === props.pattern.revision) mark(props.role);
      else if (draft.value.revision !== props.pattern.revision)
        error.value = tr("This pattern has changed since the comparison. Check the new examples.");
    } else if (props.role) mark(props.role);
    loading.value = false;
    await nextTick();
    name.value?.focus({ preventScroll: true });
    name.value?.closest(".pd-inspection")?.scrollIntoView({ block: "start" });
  } catch (e) {
    error.value = failure(e);
  }
}
async function add(event: Event, role: Role) {
  const target = event.target as HTMLInputElement;
  if (!target.files?.length || busy.value) return;
  error.value = "";
  busy.value = true;
  const photos = Array.from(target.files);
  try {
    if (photos.length + draft.value.examples.length > 16)
      throw Error("Choose up to 16 examples per pattern.");
    for (const f of photos) {
      const item = await loadPhoto(f);
      draft.value.examples.push({ role, dataUrl: item.dataUrl, view: item.view });
    }
  } catch (e) {
    error.value = failure(e);
  } finally {
    target.value = "";
    busy.value = false;
  }
}
async function commit(action: "save" | "forget") {
  if (busy.value || loading.value || (action === "save" ? !isValid.value : !confirm.value)) return;
  error.value = "";
  emit("working", true);
  busy.value = true;
  const d = draft.value;
  const opts = { ...props.context, action, id: d.id, revision: d.revision };
  try {
    await api(
      "patterns",
      action === "forget"
        ? opts
        : {
            ...opts,
            title: d.title,
            advice: d.advice,
            check: d.check,
            checkView: d.checkView,
            mode: d.mode,
            examples: d.examples.map(
              ({ id, dataUrl, view, role, selection, parent, group, libraryOrigin }) => ({
                group,
                libraryOrigin,
                id,
                dataUrl,
                view,
                role,
                selection,
                parent,
              }),
            ),
          },
    );
    emit(
      "saved",
      action === "forget"
        ? "Pattern forgotten."
        : hasCounter.value
          ? "Pattern saved."
          : "Draft saved. Add a counterexample to use it.",
    );
  } catch (e) {
    error.value = failure(e);
  } finally {
    busy.value = false;
    emit("working", false);
  }
}
onMounted(load);
</script>
<template>
  <section class="pd-editor" aria-label="Pattern editor">
    <div class="pd-header-row">
      <div class="pd-kicker">
        <Icon name="layers" />{{ tr(pattern ? "Edit pattern" : "Teach a pattern") }}
      </div>
      <button
        type="button"
        class="icon-action"
        @click="emit('close')"
        :disabled="busy"
        :title="tr('Cancel')"
        :aria-label="tr('Cancel')"
      >
        <Icon name="x" />
      </button>
    </div>
    <template v-if="loading">
      <p v-if="error" role="alert" class="pd-error">
        {{ error }} <button type="button" class="btn" @click="load">{{ tr("Retry") }}</button>
      </p>
      <p v-else>{{ tr("Reading examples…") }}</p>
    </template>
    <form v-else @submit.prevent="commit('save')">
      <fieldset :disabled="busy">
        <label
          >{{ tr("Pattern name") }}
          <input
            ref="name"
            class="text-input"
            v-model="draft.title"
            required
            maxlength="100"
            :placeholder="tr('A visible construction feature')"
          />
        </label>
        <div class="pd-modes" role="group" :aria-label="tr('Comparison method')">
          <button
            type="button"
            v-for="(label, key) in comparisonModes"
            :key="key"
            :aria-pressed="draft.mode === key"
            @click="draft.mode = key"
          >
            {{ tr(label) }}
          </button>
        </div>
        <small>{{ tr(methods[draft.mode]) }}</small>
        <label
          >{{ tr("What might explain it?") }}
          <textarea
            class="prompt-box"
            v-model="draft.advice"
            required
            :placeholder="tr('Describe a construction to investigate.')"
            rows="2"
            maxlength="480"
          />
        </label>
        <label
          >{{ tr("How could we tell?") }}
          <input
            class="text-input"
            v-model="draft.check"
            required
            maxlength="320"
            :placeholder="tr('Ask for a view or a physical check.')"
          />
        </label>
        <p class="pd-hint" v-if="draft.incomplete">
          {{ tr("Some examples are unreadable. Replace missing examples before saving.") }}
        </p>
        <label
          >{{ tr("View needed before suggesting this pattern") }}
          <select class="text-input" v-model="draft.checkView" aria-label="Required view">
            <option
              v-for="(label, key) in angles"
              :key="key"
              :value="key"
              :disabled="draft.mode === 'span' && ['context', 'top', 'bottom', 'detail'].includes(key)"
            >
              {{ tr(key === "unknown" ? "Any comparable view" : label) }}
            </option>
          </select>
        </label>
        <small v-if="draft.checkView !== 'unknown'">{{
          tr("Label at least one example on each side with this angle.")
        }}</small>
        <ReviewSet
          :photos="draft.examples"
          :mode="draft.mode"
          :context="context"
          :disabled="busy"
          @apply="
            (n, selection) => {
              draft.examples[n].selection = selection;
              error = '';
            }
          "
        />
        <div class="pd-header-row" v-if="draft.examples.length > 1">
          <button class="pd-link" type="button" @click="showGroups = !showGroups" :aria-expanded="showGroups">
            <Icon name="layers" :size="16" />{{
              tr(showGroups ? "Hide object labels" : "Group views of one object")
            }}
          </button>
        </div>
        <small v-if="showGroups">{{
          tr(
            "Give each view of one object the same label. They will be checked together. Photos from one library project already stay together.",
          )
        }}</small>
        <div class="pd-editor-sides">
          <div v-for="side in sides" :key="side">
            <b>{{ tr(side === "for" ? "For" : "Against") }}</b>
            <small>{{ tr(side === "for" ? "Shows this feature" : "Looks similar without it") }}</small>
            <template v-for="(item, n) in draft.examples" :key="item.id || n">
              <div v-if="item.role === side" class="pd-example">
                <img :src="item.preview || item.dataUrl" :alt="tr('Example') + ' ' + (n + 1)" />
                <small v-if="(item.selected || item.selection) && draft.mode !== 'appearance'">{{
                  tr("Reviewed outline")
                }}</small>
                <select
                  class="text-input"
                  :aria-label="tr('Angle for example') + ' ' + (n + 1)"
                  v-model="item.view"
                >
                  <option v-for="(label, angle) in angles" :key="angle" :value="angle">
                    {{ tr(label) }}
                  </option>
                </select>
                <button
                  type="button"
                  class="icon-action"
                  :title="tr('Switch side')"
                  :aria-label="tr('Switch side')"
                  @click="item.role = side === 'for' ? 'against' : 'for'"
                >
                  <Icon name="compare" :size="15" />
                </button>
                <button
                  type="button"
                  class="icon-action"
                  :title="tr('Remove example')"
                  :aria-label="tr('Remove example')"
                  @click="draft.examples.splice(n, 1)"
                >
                  <Icon name="x" :size="15" />
                </button>
                <input
                  v-if="showGroups"
                  :aria-label="tr('Object label') + ' ' + (n + 1)"
                  type="text"
                  class="text-input pd-object-label"
                  maxlength="48"
                  :placeholder="
                    tr(
                      item.library || item.libraryOrigin
                        ? 'Library group · optional label'
                        : 'Same object label',
                    )
                  "
                  v-model="item.group"
                />
              </div>
            </template>
            <div class="pd-actions" v-if="draft.examples.length < 16">
              <label class="pd-pick btn"
                ><Icon name="image" :size="16" />{{ tr("Add photos") }}
                <input
                  type="file"
                  :accept="photoTypes"
                  multiple
                  :aria-label="tr(side === 'for' ? 'Supporting photos' : 'Counterexamples')"
                  @change="add($event, side)"
                />
              </label>
              <ReferencePicker
                :context="context"
                :disabled="busy"
                for-teaching
                :label="tr(side === 'for' ? 'Supporting library photo' : 'Counterexample from library')"
                @pick="mark(side, $event)"
              />
              <button v-if="photo" class="btn" type="button" @click="mark(side)">{{ tr("Use view") }}</button>
            </div>
          </div>
        </div>
        <PatternCheck
          v-if="hasExample && hasCounter"
          :comparisonHost="comparisonHost"
          :draft="draft"
          :context="context"
          @working="
            (v) => {
              busy = v;
              emit('working', v);
            }
          "
          @choose="(m) => (draft.mode = m)"
        />
        <p v-if="!hasCounter" class="pd-hint">
          {{ tr("Without a counterexample, the pattern stays a draft.") }}
        </p>
        <p class="pd-hint">
          <Icon name="lock" :size="14" />
          {{ tr("Saving keeps small previews and visual features on this Companion host.") }}
        </p>
        <p role="alert" v-if="error" class="pd-error">{{ error }}</p>
        <div v-if="confirm">
          <p>{{ tr("Forget this pattern and all its examples?") }}</p>
          <div class="pd-tools">
            <button type="button" class="btn" @click="confirm = false">{{ tr("Keep") }}</button>
            <button type="button" class="btn pd-danger" @click="commit('forget')">
              {{ tr("Forget permanently") }}
            </button>
          </div>
        </div>
        <div v-else class="pd-tools">
          <button v-if="pattern" class="btn pd-danger" type="button" @click="confirm = true">
            {{ tr("Forget") }}
          </button>
          <button type="button" class="btn" @click="emit('close')">{{ tr("Cancel") }}</button>
          <button type="submit" class="btn primary" :disabled="!isValid || busy">
            {{ tr(busy ? "Working…" : hasCounter ? "Save pattern" : "Save draft") }}
          </button>
        </div>
      </fieldset>
    </form>
  </section>
</template>
