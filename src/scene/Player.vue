<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, computed, watch } from "vue";
import { workspace } from "./context";
import { timecode } from "./timeline";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
const s = workspace();
const { playing, playhead, range, repeat } = s;
let fade = 0,
  retry = 0;
const layer = ref<HTMLElement>(),
  controls = ref<HTMLElement>(),
  shown = ref(true),
  full = ref(false);
const visible = computed(() => shown.value || !playing.value);
const supported = !!document.fullscreenEnabled;
const denied = ref(false);
function reveal() {
  shown.value = true;
  clearTimeout(fade);
  if (!playing.value) return;
  fade = window.setTimeout(() => {
    if (!layer.value || !controls.value) return;
    if (controls.value.querySelector(":focus-visible") && document.activeElement?.matches("[type=range]")) return;
    shown.value = false;
  }, 1400);
}
function changed() {
  full.value = document.fullscreenElement === layer.value?.parentElement;
  reveal();
}
async function fullscreen() {
  const el = layer.value?.parentElement;
  if (!supported || !el) return;
  try {
    if (document.fullscreenElement === el) await document.exitFullscreen();
    else if (!document.fullscreenElement) await el.requestFullscreen();
  } catch {
    full.value = false;
    denied.value = true;
    clearTimeout(retry);
    retry = window.setTimeout(() => (denied.value = false), 2400);
    reveal();
  }
}
async function leave() {
  if (full.value) await fullscreen();
  s.present();
}
function stroke(e: KeyboardEvent) {
  reveal();
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  if (e.key.toLowerCase() === "f" && supported) {
    e.preventDefault();
    void fullscreen();
  }
}
function toggle(e: MouseEvent) {
  if ((e.target as Element).closest(".dir-preview-transport")) return;
  if (e.detail < 2) s.play();
}
watch(playing, reveal);
onMounted(() => {
  layer.value?.focus({ preventScroll: true });
  reveal();
  document.addEventListener("fullscreenchange", changed);
  window.addEventListener("keydown", stroke);
});
onBeforeUnmount(() => {
  clearTimeout(retry);
  clearTimeout(fade);
  window.removeEventListener("keydown", stroke);
  document.removeEventListener("fullscreenchange", changed);
  if (full.value && document.fullscreenElement === layer.value?.parentElement)
    void document.exitFullscreen().catch(() => {});
});
</script>
<template>
  <div
    ref="layer"
    tabindex="-1"
    class="cinema-player"
    :class="{ quiet: !visible }"
    @pointermove="reveal"
    @pointerdown="reveal"
    @focusin="reveal"
    @click="toggle"
  >
    <div ref="controls" class="dir-preview-transport" @click.stop>
      <button
        class="only-icon player-go"
        @click="s.play()"
        :title="tr(playing ? 'Pause' : 'Play') + ' (Space)'"
        :aria-label="tr(playing ? 'Pause' : 'Play')"
      >
        <Icon :name="playing ? 'pause' : 'play'" />
      </button>
      <output aria-live="off">{{ timecode(playhead - range[0]) }}</output>
      <input
        type="range"
        :min="range[0]"
        :max="range[1]"
        :value="playhead"
        :aria-label="tr('Time')"
        :aria-valuetext="timecode(playhead - range[0])"
        @input="s.seek(($event.target as HTMLInputElement).valueAsNumber)"
      />
      <span v-if="denied && visible" class="fullscreen-denied" role="status">{{
        tr("Fullscreen unavailable")
      }}</span>
      <span class="of">{{ timecode(range[1] - range[0]) }}</span>
      <button
        class="only-icon"
        :title="tr('Loop') + ' (L)'"
        :aria-label="tr('Loop')"
        @click="repeat = !repeat"
        :aria-pressed="repeat"
      >
        <Icon name="repeat" :size="17" />
      </button>
      <button
        v-if="supported"
        class="only-icon cinema-full"
        @click="fullscreen"
        :aria-label="tr(full ? 'Exit fullscreen' : 'Fullscreen')"
        :title="tr(full ? 'Exit fullscreen' : 'Fullscreen') + ' (F)'"
      >
        <Icon v-if="!full" name="maximize" /><svg
          v-else
          viewBox="0 0 24 24"
          width="18"
          fill="none"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-width="2"
        >
          <path d="M5 10h5V5m9 9h-5v5M10 10 3 3m11 11 7 7" />
        </svg>
      </button>
      <button @click="leave" class="exit-preview" :aria-label="tr('Close')">
        <Icon name="x" /><span>{{ tr("Close") }}</span>
      </button>
    </div>
  </div>
</template>
