<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { ProjectManifest } from "../types";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import PhotoDesk from "./PhotoDesk.vue";
import { api, failure, type StudyScope } from "./photos";

const props = defineProps<{ project: ProjectManifest }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
const study = ref<StudyScope>();
const busy = ref(false),
  dirty = ref(false),
  discard = ref(false),
  allowed = ref(false);
const workspaceWide = ref(false),
  error = ref("");
const abort = new AbortController();

async function prepare() {
  error.value = "";
  try {
    const r = await api<StudyScope>(
      "photo-context",
      {
        assetId: props.project.id,
        scope: props.project.workspace,
      },
      abort.signal,
    );
    study.value = r;
    allowed.value = r.discover;
    workspaceWide.value = !r.project;
  } catch (e) {
    if (!abort.signal.aborted) error.value = failure(e);
  }
}
function close() {
  if (busy.value) return;
  if (dirty.value && !discard.value) {
    discard.value = true;
    return;
  }
  dialog.value?.close();
  emit("close");
}
onMounted(() => {
  dialog.value?.showModal();
  prepare();
});
onBeforeUnmount(() => {
  abort.abort();
  dialog.value?.close();
});
</script>

<template>
  <Teleport to="body">
    <dialog
      class="pd-study"
      ref="dialog"
      aria-labelledby="study-title"
      @keydown.stop
      @cancel.prevent="discard ? (discard = false) : close()"
    >
      <header>
        <div class="pd-header-row">
          <Icon name="image" :size="20" />
          <strong id="study-title">{{ project.displayName || project.name }}</strong>
        </div>
        <label v-if="study && allowed" class="pd-header-row">
          <small>{{ tr("Compare in") }}</small>
          <select
            class="text-input"
            v-model="workspaceWide"
            :disabled="!study.project || study.locked || dirty || busy"
          >
            <option :value="false" v-if="study.project">
              {{ tr("Project and pins") }} · {{ study.available }}
            </option>
            <option :value="true" v-if="!study.locked">
              {{ tr("Workspace") }} · {{ project.workspace }} · {{ study.workspaceAvailable }}
            </option>
          </select>
        </label>
        <button
          class="icon-action"
          type="button"
          :aria-label="tr('Close')"
          @click="discard ? (discard = false) : close()"
          :disabled="busy"
        >
          <Icon name="x" />
        </button>
      </header>
      <div class="pd-confirm" v-if="discard" role="alert">
        <span>{{ tr("Discard the edits in this study?") }}</span>
        <button class="btn" @click="discard = false">{{ tr("Keep editing") }}</button>
        <button class="btn" @click="close">{{ tr("Discard changes") }}</button>
      </div>
      <div class="pd-welcome" v-if="error" role="alert">
        <p>{{ error }}</p>
        <button class="btn" @click="prepare">{{ tr("Retry") }}</button>
      </div>
      <div class="pd-welcome" role="status" v-else-if="!study">{{ tr("Checking project access…") }}</div>
      <div class="pd-welcome" v-else-if="!allowed">
        <Icon name="lock" :size="32" />
        <h2>{{ tr("Discovery is off for this asset") }}</h2>
        <p>
          {{
            tr(
              "Compare selected photos with local references and patterns for this session. Your saved brief will stay unchanged.",
            )
          }}
        </p>
        <button class="btn primary" @click="allowed = true">{{ tr("Enable for this study") }}</button>
      </div>
      <PhotoDesk
        v-else
        :asset="project"
        :study="study"
        :scopes="[project.workspace]"
        :space-project="workspaceWide ? undefined : study.project"
        @busy="busy = $event"
        @changed="
          dirty = $event;
          discard = false;
        "
      />
    </dialog>
  </Teleport>
</template>
