<script setup lang="ts">
import { ref, computed } from "vue";
import type { Edit } from "./history.ts";
import { type Stage, type Look, type Climate, weatherOnly, unique } from "./document.ts";
import Icon from "../components/StudioIcon.vue";

const props = defineProps<{ stage: Stage; notify: (s: string) => void }>();
const emit = defineEmits<{ commit: [key: Edit] }>();
const current = computed(() => JSON.stringify(weatherOnly(props.stage.climate)));
const setups = computed(() => props.stage.looks ?? []);
const selected = ref("");
const item = computed(() => setups.value.find((s) => s.label === selected.value));
const editing = ref("");
function active(l: Look) {
  return current.value === JSON.stringify(weatherOnly(l.climate));
}
function apply(l: Look) {
  selected.value = l.label;
  editing.value = "";
  if (active(l)) return;
  Object.assign(props.stage.climate, weatherOnly(l.climate));
  emit("commit", "sky");
}
function add() {
  if (setups.value.length >= 24) return;
  const label = unique(
    "Look",
    setups.value.map((l) => l.label),
  );
  (props.stage.looks ??= []).push({ label, climate: weatherOnly(props.stage.climate) });
  selected.value = label;
  editing.value = label;
  emit("commit", "views");
}
function rename(e: Event) {
  const el = e.target as HTMLInputElement,
    l = item.value;
  if (!l) return;
  const s = el.value.trim();
  if (!s || setups.value.some((q) => q !== l && q.label === s)) {
    props.notify("Choose a unique name.");
    el.value = l.label;
    return;
  }
  l.label = s;
  selected.value = s;
  editing.value = s;
  emit("commit", "views");
}
function update() {
  if (!item.value) return;
  item.value.climate = weatherOnly(props.stage.climate);
  emit("commit", "views");
}
function remove() {
  if (!item.value) return;
  setups.value.splice(setups.value.indexOf(item.value), 1);
  selected.value = "";
  editing.value = "";
  emit("commit", "views");
}
function title(c: Climate) {
  const n = Math.round(c.hour * 60),
    hour = String(Math.floor(n / 60) % 24).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  const name = c.strike
    ? "Lightning"
    : c.weather === "snow"
      ? "Snow"
      : c.weather === "rain"
        ? "Rain"
        : c.clouds > 0.6
          ? "Overcast"
          : "Fair";
  return hour + " · " + name;
}
function chip(c: Climate) {
  const light = Math.max(0, Math.cos(((c.hour - 12) * Math.PI) / 12));
  const night = light <= 0;
  const hue = c.strike ? "#adf3ff" : night ? "#aecdf4" : light < 0.42 ? "#ffa65b" : "#ffeece";
  const fog = Math.round(21 + light * 42 + c.fog * 11);
  const sun = Math.round(50 + 30 * Math.sin((c.azimuth * Math.PI) / 180));
  const low = Math.round(67 - light * 35);
  return {
    background:
      "radial-gradient(circle at " +
      sun +
      "% " +
      low +
      "%," +
      hue +
      " 0 5%, transparent 7%),linear-gradient(hsl(218 40% " +
      (night ? 13 : 31) +
      "%), hsl(202 28% " +
      fog +
      "%) 55%," +
      hue +
      ")",
  };
}
</script>
<template>
  <section class="lighting-shelf" aria-label="Lighting setups">
    <p class="tip">
      Try different light and weather from the same camera. Land, water level and placed lights stay put.
    </p>
    <article v-for="l in setups" :key="l.label" :class="{ current: active(l) }">
      <button class="pick-look" :data-look="l.label" :aria-pressed="active(l)" @click="apply(l)">
        <i :style="chip(l.climate)"></i>
        <span
          ><strong>{{ l.label }}</strong
          ><small>{{ title(l.climate) }}</small></span
        >
        <Icon v-if="active(l)" name="check" :size="15" />
      </button>
      <button
        class="look-menu"
        :aria-label="'Edit ' + l.label"
        :aria-expanded="editing === l.label"
        @click="
          selected = l.label;
          editing = editing === l.label ? '' : l.label;
        "
      >
        ···
      </button>
      <div v-if="editing === l.label" class="look-details">
        <input type="text" :value="l.label" maxlength="52" aria-label="Look name" @change="rename" />
        <div class="row">
          <button :disabled="active(l)" @click="update">Use current sky</button>
          <button @click="remove">Remove</button>
        </div>
      </div>
    </article>
    <button class="primary save-look" :disabled="setups.length >= 24" @click="add">Save current look</button>
  </section>
</template>
<style scoped>
.lighting-shelf {
  display: grid;
  gap: 9px;
  min-width: 0;
}
.lighting-shelf article {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 36px;
  align-items: center;
  border: 1px solid #daebfc1f;
  border-radius: 13px;
  background: #e8f5ff09;
}
.lighting-shelf .current {
  border-color: #a0ffe697;
  background: #93ffdc17;
}
.lighting-shelf button.pick-look {
  display: flex;
  align-items: center;
  gap: 10px;
  background: none;
  border: 0;
  text-align: left;
  padding: 9px;
  color: inherit;
  min-width: 0;
}
.lighting-shelf button.pick-look:hover {
  background: #b4e3ff13;
}
.pick-look i {
  display: block;
  width: 52px;
  height: 40px;
  position: relative;
  flex-shrink: 0;
  border-radius: 8px;
  overflow: hidden;
}
.pick-look i::before,
.pick-look i::after {
  content: "";
  position: absolute;
  inset: 0;
  background: #254059ba;
  clip-path: polygon(0 75%, 26% 45%, 51% 69%, 74% 51%, 100% 69%, 100% 100%, 0 100%);
}
.pick-look i::after {
  background: #162434;
  clip-path: polygon(0 63%, 39% 84%, 69% 66%, 100% 85%, 100% 100%, 0 100%);
}
.pick-look span {
  display: grid;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.pick-look strong,
.pick-look small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.pick-look small {
  color: #bacdd9;
  font-size: 11px;
}
.lighting-shelf button.look-menu {
  background: transparent;
  border: 0;
  color: inherit;
}
.lighting-shelf .look-details {
  grid-column: span 2;
  padding: 0 10px 10px;
  display: grid;
  gap: 8px;
}
.lighting-shelf .look-details .row {
  display: flex;
  gap: 6px;
}
.lighting-shelf .look-details button {
  padding: 8px;
  font-size: 12px;
  flex: auto;
}
</style>
