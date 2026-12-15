<script setup lang="ts">
import { computed, onMounted, watch } from "vue";
import { workspace } from "./context";
import { cueKinds, MAX_CUES, label, glyph, colour, timing, withTiming, type CueKind, type Cue } from "./actions";
import { uid, FPS } from "./timeline";
import { readable } from "./actors";
import { preferStill } from "../../packages/viewer/cameraPath";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
const s = workspace();
const { reel, actors, selection, selected, duration, activeCue, panel, object, motion } = s;
const list = computed(() => reel.value?.cues || []);
const current = computed(() => list.value.find((c) => c.id === activeCue.value && c.actor === selected.value));
const drivers = computed(
  () => selection.value?.joints.filter((j) => !j.driven_by && !motion.value?.joints.includes(j.id)) ?? [],
);
const options = computed(() =>
  cueKinds.filter((kind) =>
    kind === "joint"
      ? drivers.value.length > 0
      : kind === "assemble"
        ? selection.value?.canSpread && !motion.value?.track
        : true,
  ),
);
const size = computed(() => Math.max(0.000001, ...selection.value!.size.toArray()) * (object.value?.size ?? 1));
const bounds = computed(() => (current.value ? timing(current.value, duration.value) : [0, duration.value]));
const two = (v: number) => Number(v.toFixed(2));
const joint = computed(() => drivers.value.find((j) => j.id === current.value?.joint));
function visit() {
  if (!selection.value && actors.value.length) s.select(actors.value[0].id);
  if (!current.value) activeCue.value = list.value.find((c) => c.actor === selected.value)?.id || "";
}
onMounted(visit);
watch([selected, () => list.value.length], visit);
function start() {
  const c = current.value;
  if (!c) return [0, 1];
  return timing(c, duration.value);
}
function choose(name: string) {
  const j = drivers.value.find((j) => j.id === name);
  if (!j) return 0;
  const p = object.value?.joints[name] || 0,
    [a, b] = j.range;
  return Math.abs(p - a) > Math.abs(p - b) ? a : b;
}
function selectPart(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  if (current.value) s.cue({ ...current.value, joint: id, amount: choose(id) });
}
function add(kind: CueKind) {
  if (!selection.value || !reel.value || list.value.length >= MAX_CUES) return;
  if (kind === "route") {
    s.startRoute();
    return;
  }
  const [a, b] = s.range.value,
    k = selected.value;
  const c: Cue = {
    kind,
    actor: k,
    id: uid(),
    amount:
      kind === "turn"
        ? 360
        : kind === "assemble"
          ? 0.65
          : kind === "slide"
            ? -0.45 * size.value
            : kind === "land"
              ? 0.5 * size.value
              : 0.2 * size.value,
    start: a / duration.value,
    end: b / duration.value,
  };
  if (kind === "joint") {
    const id = drivers.value[0]?.id;
    if (!id) return;
    c.joint = id;
    c.amount = choose(id);
  }
  s.cue(c);
  activeCue.value = c.id;
  s.seek(a);
  if (!preferStill()) s.play();
}
const domain = computed(() => {
  const c = current.value;
  if (c?.kind === "joint" && joint.value) return [Math.min(...joint.value.range), Math.max(...joint.value.range)];
  if (c?.kind === "assemble") return [0, 1];
  if (c?.kind === "turn") return [-720, 720];
  const limit = Math.max(size.value, Math.abs(c?.amount || 0));
  return [c?.kind === "slide" ? -limit : 0, limit];
});
const value = (e: Event) => (e.target as HTMLInputElement).valueAsNumber;
function modify(e: Event) {
  if (!current.value || !Number.isFinite(value(e))) return;
  const c = current.value;
  s.cue({ ...c, amount: c.kind === "turn" ? Math.round(value(e)) : value(e) }, false, "factor:" + c.id);
  s.seek(Math.round((bounds.value[0] + bounds.value[1]) * 0.5));
}
function changeTime(e: Event, i: number) {
  const c = current.value,
    t = Math.round(value(e) * FPS);
  if (!c || !Number.isFinite(t)) return;
  const [a, b] = start();
  const next = withTiming(c, i === 0 ? Math.min(t, b - 1) : a, i ? t : b, duration.value);
  s.cue(next);
  s.seek(timing(next, duration.value)[i]);
}
function amount(c: Cue) {
  if (c.kind === "joint") return two(c.amount);
  if (c.kind === "turn") return Math.round(c.amount) + "°";
  if (c.kind === "assemble") return Math.round(c.amount * 100) + "%";
  return Math.abs(c.amount) >= 1 ? two(c.amount) + " m" : two(c.amount * 1000) + " mm";
}
</script>
<template>
  <template v-if="reel && selection">
    <label v-if="actors.length > 1"
      >{{ tr("Object")
      }}<select class="cue-actor" :value="selected" @change="s.select(($event.target as HTMLSelectElement).value)">
        <option v-for="a of actors" :value="a.id" :key="a.id">{{ a.label }}</option>
      </select></label
    >
    <h3 v-else>{{ selection.label }}</h3>
    <div class="cue-kinds">
      <button
        type="button"
        v-for="k of options"
        :key="k"
        :data-cue="k"
        @click="add(k)"
        :disabled="list.length >= MAX_CUES"
      >
        <Icon :name="glyph[k]" :size="18" />{{ tr(label[k]) }}<Icon name="plus" :size="13" />
      </button>
    </div>
    <button v-if="list.length && !reel.track && !reel.eyeLevel" class="dir-wide fit-cues" @click="s.fitMotion()">
      <Icon name="focus" :size="16" />{{ tr("Fit full motion") }}
    </button>
    <p v-if="!list.length">
      {{ tr("Add an action without changing the camera. Combine actions and drag their bars to time them.") }}
    </p>
    <template v-if="current">
      <div class="cue-head" :style="{ '--tint': colour[current.kind] }">
        <h3>{{ tr(label[current.kind]) }}</h3>
        <button
          class="mute-cue"
          @click="s.cue({ ...current, muted: !current.muted })"
          :aria-pressed="!!current.muted"
        >
          {{ tr(current.muted ? "Enable" : "Mute") }}
        </button>
        <button
          class="warn remove-cue only-icon"
          :title="tr('Remove action')"
          :aria-label="tr('Remove action')"
          @click="s.cue(current, true)"
        >
          <Icon name="trash" :size="17" />
        </button>
      </div>
      <label v-if="current.kind === 'joint'"
        >{{ tr("Part")
        }}<select class="cue-part" :value="current.joint" @change="selectPart">
          <option v-for="j of drivers" :key="j.id" :value="j.id">{{ readable(j.id) }}</option>
        </select></label
      >
      <p v-if="(current.kind === 'joint' && !joint) || (current.kind === 'assemble' && motion?.track)">
        {{ tr("Choose Manual in Motion to free this control.") }}
      </p>
      <button v-else-if="current.kind === 'route'" class="edit-route" @click="s.startRoute(current)">
        <Icon name="edit" :size="16" />{{ tr("Edit path") }}
      </button>
      <label v-else class="dir-field"
        >{{
          tr(
            current.kind === "turn"
              ? "Angle"
              : current.kind === "joint"
                ? "Target"
                : current.kind === "assemble"
                  ? "Spread"
                  : "Distance",
          )
        }}<output>{{ amount(current) }}</output>
        <input
          class="cue-amount"
          type="range"
          :min="domain[0]"
          :max="domain[1]"
          :step="current.kind === 'turn' ? 5 : 'any'"
          :value="current.amount"
          @input="modify"
        />
      </label>
      <div class="dir-pair">
        <label v-for="(b, i) in bounds" :key="i"
          >{{ tr(i ? "End" : "Start") }} (s)<input
            class="cue-time"
            :value="two(b / FPS)"
            type="number"
            step=".1"
            min="0"
            :max="Math.ceil((duration / FPS) * 100) / 100"
            @change="changeTime($event, Number(i))"
        /></label>
      </div>
      <p>{{ tr("Drag a bar to move the action. Drag either end to change its duration.") }}</p>
    </template>
    <button class="dir-wide" @click="panel = 'motion'">
      <Icon name="arrow-left" :size="15" />{{ tr("Motion") }}
    </button>
  </template>
</template>
<style scoped>
.cue-kinds {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.cue-kinds button {
  padding: 6px 8px;
  gap: 5px;
  min-height: 40px;
  text-align: left;
  justify-content: flex-start;
}
.cue-kinds button :deep(svg:last-child) {
  margin-left: auto;
  color: #a7b9d2;
}
.cue-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding-top: 12px;
  border-top: 1px solid var(--rule);
}
.cue-head h3 {
  margin-right: auto;
  display: flex;
  align-items: center;
  gap: 7px;
}
.cue-head h3::before {
  content: "";
  height: 12px;
  width: 6px;
  background: var(--tint);
  border-radius: 4px;
}
.cue-head .mute-cue {
  padding: 5px 8px;
}
.cue-head button {
  min-height: 32px;
}
@media (max-width: 768px) {
  .cue-kinds {
    grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  }
}
</style>
