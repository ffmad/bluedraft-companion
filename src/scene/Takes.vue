<script setup lang="ts">
import { ref, onMounted } from "vue";
import { workspace } from "./context";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import { FPS } from "./timeline";
const s = workspace(),
  { reel, takes } = s;
const { entry, saved, rows } = takes;
const confirm = ref("");
const uploader = ref<HTMLInputElement>();
onMounted(() => {
  void takes.refresh();
});
function rename(e: Event) {
  const title = (e.target as HTMLInputElement).value.trim();
  if (!title) {
    (e.target as HTMLInputElement).value = reel.value!.title;
    return;
  }
  if (title !== reel.value!.title) s.edit(() => ({ ...reel.value!, title }));
}
async function loadFile() {
  const file = uploader.value?.files?.[0];
  if (file) {
    uploader.value!.value = "";
    await takes.importTake(file);
  }
}
</script>
<template>
  <template v-if="reel">
    <label
      >{{ tr("Take name")
      }}<input class="dir-title" type="text" maxlength="140" :value="reel.title" @change="rename"
    /></label>
    <p class="dir-saved" role="status">
      <Icon :name="saved === 'error' ? 'alert' : 'lock'" :size="15" />{{
        tr(
          saved === "new"
            ? "Edits save in this browser"
            : saved === "saving"
              ? "Saving…"
              : saved === "saved"
                ? "Saved in this browser"
                : "Local save unavailable",
        )
      }}
    </p>
    <button v-if="saved === 'error'" class="warn" @click="takes.retry">{{ tr("Retry") }}</button>
    <div class="dir-pair">
      <button class="new-take" @click="s.newTake"><Icon name="plus" :size="16" />{{ tr("New take") }}</button>
      <button class="copy-take" @click="takes.duplicate()">
        <Icon name="copy" :size="15" />{{ tr("Duplicate") }}
      </button>
    </div>
    <h3 v-if="rows.length">{{ tr("This model") }}</h3>
    <div v-if="rows.length" class="take-list">
      <div v-for="r of rows" :key="r.id" :class="{ active: r.id === entry?.id }">
        <button
          class="take-row"
          :title="r.title"
          :aria-pressed="r.id === entry?.id"
          @click="r.id !== entry?.id && takes.switchTo(r.id)"
        >
          <img v-if="r.poster" :src="r.poster" alt="" />
          <Icon v-else name="scene" :size="24" />
          <span
            >{{ r.title
            }}<small
              >{{ r.aspect ? r.aspect + " · " : "" }}{{ r.shots }} {{ tr("shots") }} ·
              {{ +(r.frames / FPS).toFixed(1) }} s</small
            ></span
          >
        </button>
        <button
          v-if="r.id !== entry?.id"
          class="only-icon"
          :title="tr('Delete local take')"
          :aria-label="tr('Delete local take')"
          @click="confirm = r.id"
        >
          <Icon name="trash" :size="16" />
        </button>
        <Icon v-else name="check" :size="16" />
        <div v-if="confirm === r.id && r.id !== entry?.id" class="dir-pair">
          <button
            class="warn"
            @click="
              takes.remove(r);
              confirm = '';
            "
          >
            {{ tr("Delete local take") }}
          </button>
          <button @click="confirm = ''">{{ tr("Cancel") }}</button>
        </div>
      </div>
    </div>
    <button class="dir-wide save-take" @click="takes.writeJSON">
      <Icon name="download" :size="16" />{{ tr("Download scene JSON") }}
    </button>
    <input type="file" ref="uploader" accept=".json" style="display: none" @change="loadFile" />
    <button class="dir-wide open-take" @click="uploader?.click()">
      <Icon name="upload" :size="16" />{{ tr("Open scene JSON") }}
    </button>
    <p>{{ tr("Scene JSON stores the shots and poses. It requires the same local models.") }}</p>
  </template>
</template>
