<template>
  <div
    v-if="mode"
    class="recorder"
    :class="{ armed: mode === 'ready' }"
    role="group"
    :aria-label="tr('Record a move')"
  >
    <i aria-hidden="true"></i>
    <span v-if="mode === 'ready'">{{ tr("Move to start") }}</span>
    <span v-else class="readout">{{ (frame / 30).toFixed(1) }} / 15s</span>
    <button type="button" v-if="mode === 'recording'" class="keep" @click="done">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <rect x="1" y="1" width="10" height="10" rx="2" fill="currentColor" />
      </svg>
      {{ tr("Edit take") }}
    </button>
    <button
      type="button"
      class="quit"
      :aria-label="tr('Cancel recording')"
      :title="tr('Cancel recording')"
      @click="cancel"
    >
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        stroke="currentColor"
        stroke-width="2"
        fill="none"
        aria-hidden="true"
      >
        <path d="m5 5 14 14m0-14L5 19" />
      </svg>
    </button>
  </div>
</template>
<script setup lang="ts">
import { ref, onBeforeUnmount, watch } from "vue";
import { tr } from "../i18n";
import {
  distanceToGesture,
  keyGestures,
  unwrapSpin,
  type Channels,
  type ViewTake,
  type ViewSample,
} from "@bluedraft/viewer/performance.ts";
const props = defineProps<{
  read: () => ViewTake | undefined;
  turns?: string[];
  spans?: Channels;
  disabled?: boolean;
  revision?: string;
}>();
const emit = defineEmits<{ capture: [take: ViewTake]; active: [value: boolean] }>();
const mode = ref<"ready" | "recording">(),
  frame = ref(0);
let raw: ViewTake | undefined,
  began = 0,
  next = 0;
function cancel() {
  cancelAnimationFrame(next);
  window.removeEventListener("keydown", esc, true);
  document.removeEventListener("visibilitychange", hidden);
  raw = undefined;
  if (mode.value) emit("active", false);
  mode.value = undefined;
  frame.value = 0;
}
function done() {
  if (!raw) return;
  const samples = keyGestures(unwrapSpin(raw.samples, props.turns ?? []), props.spans);
  const take = { ...raw, samples };
  cancel();
  if (samples.length > 1) emit("capture", take);
}
function esc(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopImmediatePropagation();
  cancel();
}
function hidden() {
  if (!document.hidden) return;
  if (mode.value === "recording") done();
  else cancel();
}
function tick(t: number) {
  if (!raw || props.disabled) return cancel();
  const data = props.read();
  if (!data || !data.samples.length) return cancel();
  const now = data.samples[0];
  if (mode.value === "ready") {
    if (distanceToGesture(now, raw.samples[0], undefined, props.spans) > 0.0005) {
      mode.value = "recording";
      began = t - 1000 / 30;
    }
  }
  if (mode.value === "recording") {
    const f = (frame.value = Math.max(1, Math.min(450, Math.round(((t - began) * 30) / 1000))));
    const sample: ViewSample = { ...now, frame: f };
    if (raw.samples.at(-1)?.frame === f) raw.samples[raw.samples.length - 1] = sample;
    else raw.samples.push(sample);
    if (f >= 450) return done();
  }
  next = requestAnimationFrame(tick);
}
function arm() {
  if (props.disabled) return;
  if (mode.value === "recording") return done();
  if (mode.value) return cancel();
  const data = props.read();
  if (!data?.samples.length) return;
  raw = { ...data, joint: undefined, samples: [data.samples[0]] };
  mode.value = "ready";
  emit("active", true);
  window.addEventListener("keydown", esc, true);
  document.addEventListener("visibilitychange", hidden);
  next = requestAnimationFrame(tick);
}
watch(
  () => [props.disabled, props.revision] as const,
  ([off, id], prev) => {
    if (off || id !== prev[1]) cancel();
  },
);
onBeforeUnmount(cancel);
defineExpose({ arm, cancel, done });
</script>
<style scoped>
.recorder {
  position: absolute;
  z-index: 42;
  top: 18px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 11px;
  border: 1px solid #ffffff25;
  border-radius: 16px;
  background: #101520f5;
  color: white;
  backdrop-filter: blur(14px);
  padding: 5px 6px 5px 15px;
  box-shadow: 0 6px 24px #08112226;
  letter-spacing: -0.1px;
  white-space: nowrap;
  font: 560 13px/1.3 var(--font-sans, system-ui);
}
.recorder i {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  border-radius: 50%;
  background: #ff5949;
  box-shadow: 0 0 0 4px #ff554318;
}
.recorder.armed i {
  background: transparent;
  border: 2px solid #ff5949;
}
.recorder .readout {
  font: 620 12px var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
}
.recorder .keep,
.recorder .quit {
  border: 0;
  display: flex;
  gap: 7px;
  align-items: center;
  justify-content: center;
  color: white;
  background: transparent;
  font: inherit;
  min-height: 36px;
  padding: 5px 8px;
  border-radius: 10px;
  cursor: pointer;
}
.recorder .keep {
  background: white;
  color: #182332;
  padding-inline: 12px;
}
.recorder .keep:hover {
  background: #ffdad2;
}
.recorder .quit:hover {
  background: #ffffff21;
}
@container (max-width:780px) {
  .recorder {
    top: 70px;
    gap: 8px;
    padding: 4px 4px 4px 14px;
  }
  .recorder .quit {
    min-width: 36px;
  }
}
@container (max-height:460px) {
  .recorder {
    top: 10px;
    left: 42%;
  }
}
@container (max-height:460px) and (max-width:650px) {
  .recorder {
    top: 63px;
    left: 50%;
  }
}
</style>
