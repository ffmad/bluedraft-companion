<script setup lang="ts">
import { computed, ref } from "vue";
import { climates, clamp, copy, unique, type Climate, type Environment } from "./document.ts";
import type { Edit } from "./history.ts";
import type { Viewport, Stats } from "./viewport.ts";
import type { Workshop } from "./editing.ts";
import Looks from "./Looks.vue";
import Emitters from "./Emitters.vue";
import Icon from "../components/StudioIcon.vue";
import XYZ from "./Coordinates.vue";
import ShaderLab from "../shaders/ShaderLab.vue";
import { shaderPlan, type Settings } from "../../packages/design-brain/shaders.mjs";
import Meter from "./Meter.vue";

const props = defineProps<{
  shop: Workshop;
  doc: Environment;
  view: Viewport;
  stats: Stats;
  selected: number;
  weather: boolean;
  change: (k?: Edit) => void;
  finish: () => void;
  notify: (s: string) => void;
}>();
const { doc, view, change, finish } = props;
const emit = defineEmits<{ show: [i: number]; select: [i: number]; bookmark: [] }>();
const c = computed(() => doc.stage.climate),
  camera = computed(() => doc.stage.views[props.selected]);
const states: Climate["weather"][] = ["dry", "snow", "rain"];
const effects = ref(view.optics.enabled),
  includePose = ref(true);
const hour = computed(() => {
  const n = Math.round(c.value.hour * 60);
  return String(Math.floor(n / 60) % 24).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
});
function commit(k: Edit) {
  change(k);
  finish();
}
const plan = computed(()=>shaderPlan({climate:c.value, lights:true}));
function tune(v:Settings) {
  c.value.shaders = v;
  change("views"); // Copy stage settings, keep the baked sky and world intact.
}
function preset(key: string) {
  Object.assign(c.value, { strike: 0, strikeCycle: false }, climates[key]);
  commit("sky");
}
function add() {
  if (doc.stage.views.length >= 64) return;
  const name = unique(
    "View",
    doc.stage.views.map((v) => v.label),
  );
  doc.stage.views.push(view.current(name, includePose.value));
  emit("select", doc.stage.views.length - 1);
  commit("views");
}
function rename(e: Event) {
  const el = e.target as HTMLInputElement,
    label = el.value.trim();
  if (!label || doc.stage.views.some((q) => q !== camera.value && q.label === label)) {
    el.value = camera.value.label;
    props.notify("Give each viewpoint its own name.");
    return;
  }
  if (doc.stage.start === camera.value.label) doc.stage.start = label;
  camera.value.label = label;
  commit("views");
}
function remove() {
  const [v] = doc.stage.views.splice(props.selected, 1);
  if (doc.stage.start === v.label) doc.stage.start = doc.stage.views[0].label;
  emit("select", Math.min(props.selected, doc.stage.views.length - 1));
  commit("views");
}
function store() {
  doc.stage.views[props.selected] = view.current(camera.value.label, includePose.value);
  commit("views");
  props.notify("Updated viewpoint");
}
function aim() {
  view.view(camera.value, true);
  commit("views");
}
</script>
<template>
  <div v-if="weather" class="segments">
    <button
      v-for="t in ['Sky', 'Lights', 'Looks', 'Shaders']"
      :key="t"
      :data-light-tab="t"
      :class="{ lit: shop.s.lightTab === t }"
      @click="
        shop.cancel();
        shop.s.lightTab = t;
      "
    >
      {{ t }}
    </button>
  </div>
  <Emitters v-if="weather && shop.s.lightTab === 'Lights'" :doc :shop :view :change :finish />
  <Looks v-else-if="weather && shop.s.lightTab === 'Looks'" :stage="doc.stage" :notify @commit="commit" />
  <template v-else-if="weather && shop.s.lightTab === 'Shaders'">
    <ShaderLab v-if="effects" :plan :settings="c.shaders" :fps="view.freeze ? 0 : stats.fps"
      @change="tune" @commit="finish" @close="shop.s.lightTab='Sky'"/>
    <button v-else @click="view.optics.enabled = effects = true; view.invalidate()">Enable effects to preview shaders</button>
  </template>
  <template v-else-if="weather">
    <div class="tile-switch climates">
      <button v-for="(_, key) in climates" :key="key" @click="preset(String(key))">
        <i :class="['chip', key]" />{{ key }}
      </button>
    </div>
    <Meter
      :label="'Local time · ' + hour"
      :value="c.hour"
      :min="0"
      :max="24"
      :step="0.05"
      unit="h"
      @slide="
        c.hour = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Light direction"
      :value="c.azimuth"
      :min="0"
      :max="360"
      unit="°"
      @slide="
        c.azimuth = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Exposure"
      :value="c.exposure"
      :min="0.15"
      :max="3"
      :step="0.01"
      unit="×"
      @slide="
        c.exposure = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Clouds"
      :value="c.clouds"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.clouds = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Haze"
      :value="c.fog"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.fog = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      :label="effects ? 'Low mist' : 'Low mist · needs effects'"
      :value="c.mist ?? 0"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.mist = $event;
        change('sky');
      "
      @done="finish"
    />
    <template v-if="effects && c.mist">
      <Meter
        label="Height above datum"
        :value="c.mistLevel ?? 3"
        :min="-Math.max(30, doc.terrain.relief)"
        :max="Math.max(60, doc.terrain.relief * 2)"
        :step="0.5"
        unit="m"
        @slide="
          c.mistLevel = $event;
          change('sky');
        "
        @done="finish"
      />
      <Meter
        label="Layer depth"
        :value="c.mistDepth ?? 13"
        :min="1"
        :max="100"
        :step="0.5"
        unit="m"
        @slide="
          c.mistDepth = $event;
          change('sky');
        "
        @done="finish"
      />
    </template>
    <div class="segments">
      <button
        v-for="k in states"
        :key="k"
        :class="{ lit: c.weather === k }"
        @click="
          c.weather = k;
          if (k !== 'dry' && !c.precipitation) c.precipitation = 0.54;
          commit('sky');
        "
      >
        {{ k }}
      </button>
    </div>
    <Meter
      v-if="c.weather !== 'dry'"
      label="Precipitation"
      :value="c.precipitation"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.precipitation = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Lightning"
      :value="c.strike ?? 0"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.strike = $event;
        change('sky');
      "
      @done="finish"
    />
    <template v-if="c.strike">
      <Meter
        label="Bearing"
        :value="c.strikeBearing ?? 0"
        :min="0"
        :max="360"
        unit="°"
        @slide="
          c.strikeBearing = $event;
          change('sky');
        "
        @done="finish"
      />
      <button
        class="outlined"
        @click="
          c.strikeBearing = Math.round(((stats.angle * 180) / Math.PI + 360) % 360);
          commit('sky');
        "
      >
        Aim at view
      </button>
      <label class="pair"
        >Every 18 seconds<input type="checkbox" v-model="c.strikeCycle" @change="commit('sky')"
      /></label>
      <p class="tip">
        {{ c.strikeCycle ? "Freeze weather to disable flashes." : "Holding one strike for composition." }}
      </p>
    </template>
    <Meter
      label="Wet ground"
      :value="c.wet"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.wet = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Snow cover"
      :value="c.snow"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.snow = $event;
        change('sky');
      "
      @done="finish"
    />
    <Meter
      label="Wind"
      :value="c.wind"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        c.wind = $event;
        change('sky');
      "
      @done="finish"
    />
    <details>
      <summary>Horizon, water and optics</summary>
      <div class="block">
        <Meter
          label="Distant peaks"
          :value="c.range ?? 1"
          :min="0"
          :max="2"
          :step="0.05"
          unit="×"
          @slide="
            c.range = $event;
            change('sky');
          "
          @done="finish"
        />
        <label class="pair"
          >Water plane<input
            type="checkbox"
            :checked="c.water != null"
            @change="
              c.water = c.water == null ? doc.terrain.datum : undefined;
              commit('sky');
            "
        /></label>
        <Meter
          v-if="c.water != null"
          label="Water level"
          :value="c.water"
          :min="-100"
          :max="100"
          :step="0.1"
          unit="m"
          @slide="
            c.water = $event;
            change('sky');
          "
          @done="finish"
        />
        <label class="pair"
          >Reflections and glow<input
            type="checkbox"
            :checked="effects"
            :disabled="!view.optics.supported"
            @change="
              effects = !effects;
              view.optics.enabled = effects;
              view.invalidate();
            "
        /></label>
      </div>
    </details>
  </template>
  <template v-else>
    <button class="primary" @click="add" :disabled="doc.stage.views.length >= 64">
      <Icon name="plus" :size="14" />Save current view
    </button>
    <label v-if="stats.vehicle || stats.aperture != null" class="pair"
      >Remember model positions<input type="checkbox" v-model="includePose"
    /></label>
    <div class="segments">
      <button @click="view.overview(false)">Overview</button><button @click="view.overview(true)">Top view</button>
    </div>
    <Meter
      label="Field of view"
      unit="°"
      :min="10"
      :max="110"
      :value="stats.fov"
      @slide="
        view.journey.setFov($event);
        view.invalidate();
      "
    />
    <p class="tip">Orbit to compose, then save a new view or update the selected one.</p>
    <select
      aria-label="Viewpoint"
      :value="selected"
      @change="emit('show', Number(($event.target as HTMLSelectElement).value))"
    >
      <option v-for="(v, i) of doc.stage.views" :value="i" :key="i">{{ v.label }}</option>
    </select>
    <template v-if="camera">
      <div v-if="camera.blocking" class="pair">
        <span>Saved pose</span
        ><span v-if="camera.blocking.travel">{{ camera.blocking.travel.distance.toFixed(1) }} m along route</span
        ><span v-else>With clips</span>
      </div>
      <input type="text" aria-label="View name" :value="camera.label" maxlength="64" @change="rename" />
      <div class="segments">
        <button @click="emit('show', selected)">Recall</button><button @click="store">Update</button>
      </div>
      <button
        data-view-link
        :disabled="!stats.ready"
        title="Copy the saved camera and its pose for this local library"
        @click="emit('bookmark')"
      >
        <Icon name="link" :size="15" />Copy local view link
      </button>
      <button
        v-if="doc.stage.start !== camera.label"
        @click="
          doc.stage.start = camera.label;
          commit('views');
        "
      >
        <Icon name="home" :size="14" />Set opening view
      </button>
      <div v-else class="pair">Opening view <Icon name="check" :size="15" /></div>
      <details>
        <summary>Camera coordinates</summary>
        <div class="block">
          <h4>Position</h4>
          <XYZ :values="camera.eye" @done="aim" />
          <h4>Look at</h4>
          <XYZ :values="camera.target" @done="aim" />
        </div>
      </details>
      <button class="subtle" @click="remove" :disabled="doc.stage.views.length < 2">Remove view</button>
    </template>
  </template>
</template>
