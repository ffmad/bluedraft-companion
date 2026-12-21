<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { tr } from "../i18n";
import Icon from "./StudioIcon.vue";
import Badge from "./VisibilityBadge.vue";
import {
  accessFor,
  assetScope,
  scopeKey,
  parentScope,
  audiences,
  schedules,
  type Audience,
  type Scope,
  type Rule,
} from "../utils/visibility";
import { title, type Board, type SpaceState } from "../utils/projectSpace";
const props = defineProps<{ scope: Scope; board: Board }>();
const emit = defineEmits<{ close: []; saved: [state: SpaceState]; reload: []; connect: [] }>();
const dialog = ref<HTMLDialogElement>(),
  busy = ref(false),
  error = ref("");
const initial = props.board.state,
  scope = props.scope,
  target = scopeKey(scope);
const own = initial.sharing?.[target],
  parent = parentScope(scope);
const inherited = accessFor(initial, parent),
  current = accessFor(initial, scope);
const choice = ref<Audience | "inherit">(!own && parent ? "inherit" : current.visibility);
const mode = ref<Rule["mode"]>(current.mode);
const effective = computed(() =>
  choice.value === "inherit" ? inherited : { visibility: choice.value, mode: mode.value },
);
const group = computed(() => props.board.projects.get(scope.project));
const asset = computed(() => group.value?.assets.find((a) => a.key === scope.asset));
const heading = computed(() =>
  asset.value ? title(asset.value.build) : scope.folder?.split("/").at(-1) || group.value?.name,
);
const location = computed(() => [group.value?.name, ...(parent?.folder?.split("/") || [])].join(" / "));
const conflicts = computed(() => props.board.state.revision !== initial.revision);
const counts = computed(() => {
  const affected =
    group.value?.assets.filter(
      (a) => !scope.folder || a.category === scope.folder || a.category.startsWith(scope.folder + "/"),
    ) || [];
  const simulated = {
    ...initial,
    sharing: { ...initial.sharing, [target]: { visibility: "local", mode: "manual" } as Rule },
  };
  const count = affected.filter((a) => scopeKey(accessFor(simulated, assetScope(a)).source!) === target).length;
  return { count, others: affected.length - count };
});
const receipt = computed(() => (scope.asset ? props.board.state.studio?.[scope.asset] : undefined));
function choose(next: Audience | "inherit") {
  choice.value = next;
  if (next === "inherit") mode.value = inherited.mode;
  else if (own?.visibility === next) mode.value = own.mode;
  else mode.value = next === "public" ? "approved" : "manual";
}
async function save() {
  if (busy.value || conflicts.value) return;
  busy.value = true;
  try {
    const rule = choice.value === "inherit" ? null : { visibility: choice.value, mode: mode.value };
    const r = await fetch("/api/project-space", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "sharing",
        revision: initial.revision,
        ...scope,
        rule,
        expectedAccount: initial.studioAccount || "",
      }),
    });
    const result = await r.json();
    if (!r.ok) {
      if (r.status === 409) emit("reload");
      throw Error(result.error || tr("Unable to save project"));
    }
    emit("saved", result.state);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
onMounted(() => dialog.value?.showModal());
</script>
<template>
  <dialog
    ref="dialog"
    class="sharing-settings"
    aria-labelledby="visibility-heading"
    @cancel.prevent="!busy && emit('close')"
    @click.self="!busy && emit('close')"
  >
    <form @submit.prevent="save">
      <header>
        <span
          >{{ tr("Studio sharing") }} · {{ tr(scope.asset ? "Asset" : scope.folder ? "Folder" : "Project") }}</span
        >
        <button type="button" class="close" :aria-label="tr('Close')" @click="emit('close')">
          <Icon name="x" :size="18" />
        </button>
      </header>
      <h2 id="visibility-heading">{{ heading }}</h2>
      <p v-if="parent">{{ location }}</p>
      <p v-if="!scope.asset">
        {{ counts.count }} {{ tr(counts.count === 1 ? "asset follows this rule" : "assets follow this rule")
        }}<template v-if="counts.others"> · {{ counts.others }} {{ tr("with separate settings") }}</template>
      </p>
      <p v-if="!scope.asset && board.uploadCounts.get(target)">
        {{ tr("Assets uploaded from Bluedraft") }} · {{ board.uploadCounts.get(target) }}
      </p>
      <section>
        <h3>{{ tr("Visibility") }}</h3>
        <button
          v-if="parent"
          type="button"
          class="inherit"
          :aria-pressed="choice === 'inherit'"
          @click="choose('inherit')"
        >
          <Icon :name="audiences[inherited.visibility].icon" :size="17" />
          <span
            ><b>{{ tr(parent.folder ? "Use folder settings" : "Use project settings") }}</b>
            <small>{{ tr(audiences[inherited.visibility].label) }} · {{ tr(schedules[inherited.mode]) }}</small></span
          >
          <Icon v-if="choice === 'inherit'" name="check" :size="16" />
        </button>
        <div class="audiences">
          <button
            v-for="(opt, id) in audiences"
            :key="id"
            type="button"
            :data-option="id"
            :aria-pressed="choice === id"
            @click="choose(id)"
          >
            <Icon :name="opt.icon" :size="17" />
            <span
              ><b>{{ tr(opt.label) }}</b
              ><small>{{ tr(opt.hint) }}</small></span
            >
            <Icon v-if="choice === id" name="check" :size="16" />
          </button>
        </div>
      </section>
      <section v-if="effective.visibility !== 'local'">
        <h3>{{ tr("Publishing") }}</h3>
        <div class="modes" v-if="choice !== 'inherit'">
          <button
            type="button"
            v-for="(label, id) in schedules"
            :key="id"
            :data-mode="id"
            :aria-pressed="mode === id"
            @click="mode = id"
          >
            {{ tr(label) }}
          </button>
        </div>
        <p>
          {{
            tr(
              mode === "manual"
                ? "Use Publish on an asset to choose when it goes to Studio."
                : mode === "approved"
                  ? "Upload the model when a version is approved."
                  : "Upload the model after each successful build, without waiting for approval.",
            )
          }}
        </p>
        <p v-if="mode !== 'manual'">
          {{ tr("Automatic uploads exclude source files and references. Downloads and forks are off.") }}
        </p>
        <p
          v-if="mode !== 'manual' && (!initial.studioAccount || (choice === 'inherit' && inherited.paused))"
          class="warn"
        >
          {{ tr("Automatic publishing paused") }} · {{ tr("Connect Studio and save the rule again.") }}
        </p>
        <p v-else-if="initial.studioAccount">{{ initial.studioAccount }}</p>
        <button type="button" class="connect" v-if="!initial.studioAccount" @click="emit('connect')">
          <Icon name="link" :size="14" />{{ tr("Connect Studio") }}
        </button>
      </section>
      <div v-if="receipt" class="receipt">
        <p v-if="receipt.last">
          {{ tr("Last upload") }} · {{ tr(audiences[receipt.last.visibility].label) }} ·
          {{ new Date(receipt.last.at).toLocaleString() }}
        </p>
        <p v-if="receipt.pending">{{ tr("Publishing…") }}</p>
        <p v-else-if="receipt.error" class="warn">{{ receipt.error }}</p>
      </div>
      <p class="note">
        {{
          tr(
            "Saving affects future uploads only. Existing Studio copies and access to this Bluedraft server stay unchanged.",
          )
        }}
      </p>
      <p v-if="conflicts || error" class="warn" role="alert">
        {{ conflicts ? tr("Settings changed. Reopen this dialog.") : error }}
      </p>
      <footer>
        <Badge :access="effective" label /><span
          ><small v-if="effective.visibility !== 'local'" class="schedule">{{ tr(schedules[mode]) }}</small></span
        ><button type="button" class="cancel" @click="emit('close')">
          {{ tr("Cancel") }}
        </button>
        <button :disabled="busy || conflicts" class="save">{{ tr("Save") }}</button>
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
.sharing-settings {
  --bg: #1a1d21;
  --txt: #f2f3f6;
  --muted: #aab2bf;
  --border: #353a43;
  --accent: #a9baff;
  --amber: #f4c386;
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  width: min(536px, calc(100vw - 24px));
  max-height: calc(100dvh - 28px);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0;
  margin: auto;
  background: var(--bg);
  color: var(--txt);
  border-radius: 16px;
  border: 1px solid var(--border);
  box-shadow: 0 26px 100px #0006;
  text-align: left;
  font:
    14px/1.45 -apple-system,
    BlinkMacSystemFont,
    Inter,
    system-ui,
    sans-serif;
}
:root[data-theme="light"] .sharing-settings {
  --bg: #fff;
  --txt: #192132;
  --muted: #566176;
  --border: #d9dfe8;
  --accent: #364ba9;
  --amber: #964e10;
  --lilac: #4758b3;
  --orange: #995719;
  --mint: #0c805a;
}
dialog::backdrop {
  background: #05070c99;
  backdrop-filter: blur(4px);
}
form {
  padding: 20px 24px 0;
}
header,
footer {
  display: flex;
  align-items: center;
  gap: 9px;
}
header {
  justify-content: space-between;
  color: var(--muted);
  font-size: 13px;
  font-weight: 550;
}
footer {
  position: sticky;
  bottom: 0;
  background: var(--bg);
  padding: 15px 0;
  border-top: 1px solid var(--border);
}
footer > span {
  flex: 1;
}
h2,
h3,
p {
  margin: 0;
  font: inherit;
  overflow-wrap: anywhere;
}
h2 {
  font-size: 21px;
  font-weight: 650;
  line-height: 1.24;
  margin: 2px 0 6px;
}
h3 {
  font-weight: 600;
  margin: 0 0 8px;
}
p,
small {
  color: var(--muted);
  line-height: 1.45;
  font-size: 13px;
}
p + p,
.modes + p {
  margin-top: 6px;
}
section,
.receipt {
  margin-top: 20px;
}
.note {
  margin: 18px 0;
  font-size: 12px;
}
.warn {
  color: var(--amber);
  margin-bottom: 10px;
}
button {
  border: 1px solid var(--border);
  color: inherit;
  cursor: pointer;
  background: none;
  text-align: left;
  border-radius: 9px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  font: inherit;
  justify-content: center;
  min-width: 0;
}
button:hover {
  background: color-mix(in srgb, var(--txt) 5%, transparent);
}
button[aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  color: var(--accent);
}
button span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
button b {
  font-weight: 580;
  display: block;
}
button small {
  display: block;
  margin-top: 1px;
  font-size: 12px;
}
.close,
.cancel {
  border-color: transparent;
}
.close {
  padding: 5px;
}
.cancel,
.save {
  padding: 8px 14px;
  font-weight: 560;
}
.save {
  color: var(--bg);
  background: var(--txt);
}
.save:hover {
  background: var(--accent);
}
.save:disabled {
  opacity: 0.5;
}
@media (max-width: 500px) {
  .schedule {
    display: none;
  }
}
.connect {
  margin-top: 8px;
  padding: 6px 10px;
  color: var(--accent);
  font-size: 13px;
}
.inherit {
  width: 100%;
  margin-bottom: 8px;
}
.audiences,
.modes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.modes {
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.modes button {
  padding: 8px 3px;
  text-align: center;
  font-size: 13px;
}
@media (max-width: 500px) {
  form {
    padding: 13px 14px 0;
  }
  section {
    margin-top: 15px;
  }
  .audiences button {
    gap: 6px;
    padding: 10px 8px;
    font-size: 13px;
    align-items: flex-start;
  }
  .audiences button svg:last-of-type:not(:first-child) {
    display: none !important;
  }
  small {
    font-size: 11px;
  }
  footer {
    gap: 3px;
    padding: 10px 0;
  }
  .cancel,
  .save {
    padding: 8px 10px;
  }
}
</style>
