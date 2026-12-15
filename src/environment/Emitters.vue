<script setup lang="ts">
import { Vector3 } from "three";
import { computed } from "vue";
import type { Workshop } from "./editing.ts";
import { copy, unique, type Environment, type V3 } from "./document.ts";
import type { Edit } from "./history.ts";
import type { Viewport } from "./viewport.ts";
import Meter from "./Meter.vue";
import XYZ from "./Coordinates.vue";
import Icon from "../components/StudioIcon.vue";

const props = defineProps<{
  doc: Environment;
  shop: Workshop;
  view: Viewport;
  change: (k?: Edit) => void;
  finish: () => void;
}>();
const { doc, shop, change, finish, view } = props,
  s = shop.s;
const lights = computed(() => doc.stage.lights ?? []);
const selected = computed(() => lights.value[s.light]);
const swatches = ["#ff2811", "#ffa337", "#ffdaa1", "#f8faff", "#9fdfff", "#a084fe"];
function commit() {
  shop.commit("objects");
}
function attach(id: string) {
  const l = selected.value;
  const pos = new Vector3(...l.at);
  if (l.mount) view.models.active.get(l.mount)?.group.localToWorld(pos);
  if (id) view.models.active.get(id)?.group.worldToLocal(pos);
  l.at = pos.toArray() as V3;
  l.mount = id || undefined;
  commit();
}
function remove() {
  lights.value.splice(s.light, 1);
  shop.sync();
  commit();
}
function duplicate() {
  const l = copy(selected.value);
  l.label = unique(
    "Light",
    lights.value.map((a) => a.label),
  );
  l.at[0] += 0.5;
  s.light = lights.value.length;
  lights.value.push(l);
  commit();
}
</script>
<template>
  <button class="primary" data-new-light :disabled="lights.length >= 64" @click="shop.action('emitter')">
    <Icon name="plus" :size="15" />{{ s.action === "emitter" ? "Click ground · Cancel" : "Add a light" }}
  </button>
  <div v-if="!lights.length" class="tip">
    Place a light in the world or attach it to a moving model. Place it above the ground, then set its height and
    colour.
  </div>
  <template v-if="selected">
    <select aria-label="Light source" v-model.number="s.light" @change="shop.cancel()">
      <option v-for="(l, i) of lights" :key="i" :value="i">
        {{ i + 1 }} · {{ l.label }}{{ l.off ? " · Off" : "" }}
      </option>
    </select>
    <input
      aria-label="Light name"
      :value="selected.label"
      type="text"
      maxlength="64"
      @change="
        selected.label = ($event.target as HTMLInputElement).value.trim() || 'Point';
        commit();
      "
    />
    <label class="pair"
      >On<input
        type="checkbox"
        :checked="!selected.off"
        @change="
          selected.off = !selected.off;
          commit();
        "
    /></label>
    <div class="swatches">
      <button
        v-for="c of swatches"
        :key="c"
        :style="{ backgroundColor: c }"
        :title="c"
        :aria-label="'Light colour ' + c"
        @click="
          selected.color = c;
          commit();
        "
      />
      <input
        aria-label="Custom light colour"
        type="color"
        v-model="selected.color"
        @input="change('objects')"
        @change="commit()"
      />
    </div>
    <Meter
      label="Intensity"
      :value="selected.power"
      :min="0"
      :max="Math.max(160, selected.power)"
      :step="0.2"
      unit="cd"
      @slide="
        selected.power = $event;
        change('objects');
      "
      @done="finish"
    />
    <Meter
      label="Reach"
      :value="selected.reach"
      :min="0.1"
      :max="Math.max(36, selected.reach)"
      :step="0.1"
      unit="m"
      @slide="
        selected.reach = $event;
        change('objects');
      "
      @done="finish"
    />
    <Meter
      label="Glow"
      :value="selected.glow"
      :min="0"
      :max="Math.max(16, selected.glow)"
      :step="0.05"
      unit="m"
      @slide="
        selected.glow = $event;
        change('objects');
      "
      @done="finish"
    />
    <h4>Attached to</h4>
    <select
      aria-label="Light attachment"
      :value="selected.mount ?? ''"
      @change="attach(($event.target as HTMLSelectElement).value)"
    >
      <option value="">Environment</option>
      <option v-for="p in doc.stage.objects" :key="p.id" :value="p.id">{{ p.label }}</option>
    </select>
    <XYZ :values="selected.at" @done="commit" />
    <p class="tip">
      {{
        selected.mount
          ? "Model coordinates. Removing this model also removes its lights."
          : "World coordinates in metres."
      }}
      The five nearest custom lights illuminate surfaces in the live view.
    </p>
    <div class="segments">
      <button :disabled="lights.length >= 64" @click="duplicate">Duplicate</button>
      <button @click="remove">Remove</button>
    </div>
  </template>
</template>
<style scoped>
.swatches {
  display: flex;
  align-items: center;
  gap: 8px;
}
.swatches button {
  width: 23px;
  min-width: 0;
  min-height: 23px;
  height: 23px;
  padding: 0;
  border-radius: 50%;
}
.swatches input {
  width: 38px;
  min-width: 0;
  padding: 1px;
  margin-left: auto;
}
</style>
