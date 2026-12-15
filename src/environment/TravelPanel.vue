<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from "vue";
import type { Stats, Viewport } from "./viewport.ts";
import type { Mode, Seat } from "./journey.ts";
import { clamp } from "./document.ts";
import { driveSpeeds as speeds } from "./landmarks.ts";
import Icon from "../components/StudioIcon.vue";
const props = defineProps<{ stats: Stats; view: Viewport }>();
const emit = defineEmits<{ mode: [m: Mode] }>();
const j = props.view.journey;
const clock = ref(props.view.linkWeather);
function linkTime() {
  clock.value = !clock.value;
  props.view.linkWeather = clock.value;
  props.view.invalidate();
}
const seats: { id: Seat; label: string }[] = [
  { id: "chase", label: "Follow" },
  { id: "cab", label: "Onboard" },
  { id: "side", label: "Side" },
];
const stick = ref({ x: 0, y: 0 });
const distance = computed(() => Math.max(1, props.stats.end - props.stats.start));
const button = computed(() =>
  props.stats.playing ? "Pause" : props.stats.at >= props.stats.end - 0.01 ? "Restart" : "Drive",
);
function play() {
  if (j.at >= j.end - 0.01) j.seek(j.start);
  j.playing = !j.playing;
  props.view.invalidate();
}
function seat(k: Seat) {
  j.seat = k;
  j.yaw = 0;
  j.pitch = 0;
  j.follow(1);
  props.view.invalidate();
}
function nudge(e: KeyboardEvent) {
  const sign =
    e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!sign) return;
  e.preventDefault();
  scrub(j.at + sign * (e.shiftKey ? 1 : 0.05));
}
function scrub(v: number) {
  j.playing = false;
  j.seek(v, true);
  j.follow(1);
  props.view.invalidate();
}
function steer(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement;
  if (e.type === "pointerdown") {
    el.setPointerCapture(e.pointerId);
    j.playing = false;
  }
  if (!el.hasPointerCapture(e.pointerId)) return;
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left - r.width * 0.5) / 32,
    y = (e.clientY - r.top - r.height * 0.5) / 32,
    n = Math.max(1, Math.hypot(x, y));
  j.stick = { x: x / n, y: y / n };
  stick.value = j.stick;
}
function up() {
  j.stick = { x: 0, y: 0 };
  stick.value = j.stick;
}
onBeforeUnmount(up);
</script>
<template>
  <div class="journey-overlay">
    <div v-if="stats.mode === 'drive'" class="wheelpad glass">
      <div class="drive-top">
        <div class="drive-id">
          <strong>{{ view.journey.who?.cfg.label }}</strong
          ><span>{{ Math.max(0, stats.at - stats.start).toFixed(0) }} / {{ distance.toFixed(0) }} m</span>
        </div>
        <div class="segments">
          <button
            v-for="a in seats"
            :key="a.id"
            :class="{ lit: a.id === stats.seat }"
            @click="seat(a.id)"
            :data-seat="a.id"
          >
            {{ a.label }}
          </button>
        </div>
        <button
          class="square"
          data-trip-clock
          title="Match weather time to route position"
          aria-label="Sync weather to route position"
          :aria-pressed="clock"
          :class="{ lit: clock }"
          @click="linkTime"
        >
          <Icon name="clock" :size="16" />
        </button>
        <button
          class="square"
          :class="{ lit: stats.headlights }"
          aria-label="Headlights"
          title="Headlights"
          @click="
            view.lamps.enabled = !view.lamps.enabled;
            view.invalidate();
          "
        >
          <Icon name="sun" :size="16" />
        </button>
        <button @click="emit('mode', 'walk')" title="Step out" class="step-out">
          <Icon name="walk" :size="16" /><span>Step out</span>
        </button>
      </div>
      <div class="drive-bottom">
        <button class="primary" data-drive-play @click="play">
          <Icon :name="stats.playing ? 'pause' : 'play'" :size="15" />{{ button }}
        </button>
        <input
          type="range"
          class="trip"
          aria-label="Route position"
          :min="stats.start"
          :max="stats.end"
          :value="stats.at"
          step="any"
          :title="'Route station ' + stats.at.toFixed(2) + ' m · arrows 5 cm · Shift 1 m'"
          :aria-valuetext="(stats.at - stats.start).toFixed(2) + ' m travelled'"
          @keydown="nudge"
          :style="{ '--meter': 100 * clamp((stats.at - stats.start) / distance) + '%' }"
          @input="scrub(($event.target as HTMLInputElement).valueAsNumber)"
        />
        <select
          :value="stats.speed"
          aria-label="Travel speed"
          @change="
            j.speed = Number(($event.target as HTMLSelectElement).value);
            view.invalidate();
          "
        >
          <option v-for="v in speeds" :key="v" :value="v">{{ v }} m/s</option>
        </select>
      </div>
    </div>
    <div v-else class="walkpad glass">
      <Icon name="walk" :size="19" />
      <span class="desk"
        >W A S D to walk<span class="divider"></span> Drag to look<span class="divider"></span>Shift to run</span
      >
      <span class="touch">Move with the pad · Drag to look</span>
      <button v-if="stats.vehicle" @click="emit('mode', 'drive')">Return to vehicle</button>
      <button v-else @click="emit('mode', 'orbit')">Leave walk</button>
    </div>
    <div
      v-if="stats.mode === 'walk'"
      class="thumbstick"
      @pointerdown.prevent="steer"
      @pointermove="steer"
      @pointerup="up"
      @pointercancel="up"
      @lostpointercapture="up"
    >
      <span :style="{ transform: 'translate(' + stick.x * 31 + 'px,' + stick.y * 31 + 'px)' }"></span>
    </div>
  </div>
</template>
