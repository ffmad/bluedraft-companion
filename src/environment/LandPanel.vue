<script setup lang="ts">
import { computed, ref } from "vue";
import type { Workshop } from "./editing.ts";
import { type Environment, type Op, type Path, clamp } from "./document.ts";
import { type Edit, retitlePath, smoothGrade } from "./history.ts";
import { loadElevation } from "./HeightMap.ts";
import type { Field } from "./field.ts";
import Icon from "../components/StudioIcon.vue";
import Meter from "./Meter.vue";
import XYZ from "./Coordinates.vue";
const props = defineProps<{
  doc: Environment;
  shop: Workshop;
  field: Field;
  change: (k?: Edit) => void;
  finish: () => void;
  notify: (s: string) => void;
}>();
const { doc, shop, change, finish } = props,
  s = shop.s;
const t = computed(() => doc.terrain),
  half = computed(() => t.value.span / 2);
const peak = computed(() => t.value.peaks[s.peak]);
const path = computed(() => doc.paths[s.path]);
const route = computed(() => props.field.routes[s.path]);
const point = computed(() => path.value?.points[s.knot]);
const labels: Record<Op, string> = {
  raise: "Raise",
  lower: "Lower",
  level: "Flatten",
  smooth: "Smooth",
  rock: "Stone",
  soil: "Earth",
  snow: "Snow",
  water: "Water",
  clear: "Erase paint",
  exclude: "Clear plants",
};
const forms: Op[] = ["raise", "lower", "level", "smooth"];
const paints: Op[] = ["rock", "soil", "snow", "water", "exclude", "clear"];
const paths: Path["kind"][] = ["road", "trail", "stream"];
const heightFile = ref<HTMLInputElement>();
async function load(e: Event) {
  const el = e.target as HTMLInputElement,
    file = el.files?.[0];
  el.value = "";
  if (!file) return;
  try {
    const elevation = await loadElevation(file, s.span);
    t.value.elevation = elevation;
    t.value.relief = 0;
    t.value.peaks = [];
    t.value.erosion = 0;
    t.value.crags = 0;
    s.peak = 0;
    shop.commit();
    props.notify("Height field loaded. Roads and edits remain above it.");
  } catch (err) {
    props.notify(err instanceof Error ? err.message : String(err));
  }
}
function rename(e: Event) {
  const el = e.target as HTMLInputElement;
  if (!retitlePath(doc, s.path, el.value)) {
    el.value = path.value.id;
    props.notify("Use a unique path name.");
    return;
  }
  shop.commit();
}
function setKnot(i: number) {
  s.knot = clamp(i, 0, path.value.points.length - 1);
  shop.cancel();
}
function randomize() {
  t.value.seed = crypto.getRandomValues(new Uint32Array(1))[0];
  shop.commit();
}
const profile = computed(() => {
  const pts = path.value.points,
    stations = [0];
  let min = Infinity,
    max = -Infinity;
  pts.forEach((p, i) => {
    if (i) stations.push(stations[i - 1] + Math.hypot(p[0] - pts[i - 1][0], p[2] - pts[i - 1][2]));
    min = Math.min(min, p[1]);
    max = Math.max(max, p[1]);
  });
  const range = Math.max(0.5, max - min);
  const dots = pts.map((p, i) => [
    8 + (228 * stations[i]) / (stations.at(-1) || 1),
    29 + (((min + max) / 2 - p[1]) / range) * 42,
  ]);
  return { dots, line: dots.map((d) => d.join(",")).join(" ") };
});
</script>
<template>
  <template v-if="s.tool === 'Terrain'">
    <div class="pair">
      <span>Site extent</span><strong>{{ t.span }} × {{ t.span }} m</strong>
    </div>
    <div class="pair">
      <span>Grid spacing</span><strong>{{ field.pitch.toFixed(2) }} m</strong>
    </div>
    <div class="pair">
      <span>Seed</span
      ><span class="button-group"
        ><input
          type="number"
          aria-label="Landscape seed"
          min="0"
          max="4294967295"
          :value="t.seed"
          @change="
            t.seed = Number(($event.target as HTMLInputElement).value) >>> 0;
            shop.commit();
          " /><button title="Try another seed" @click="randomize"><Icon name="refresh" :size="15" /></button
      ></span>
    </div>
    <Meter
      label="Relief"
      :value="t.relief"
      :min="0"
      :max="Math.max(120, t.span * 0.7)"
      :step="0.5"
      unit="m"
      @slide="
        t.relief = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Frequency"
      :value="t.frequency"
      :min="0.25"
      :max="16"
      :step="0.05"
      @slide="
        t.frequency = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Roughness"
      :value="t.roughness"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        t.roughness = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Rock relief"
      :value="t.crags ?? 0"
      :min="0"
      :max="1"
      :step="0.01"
      percent
      @slide="
        t.crags = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Erosion"
      :value="t.erosion"
      :min="0"
      :max="40"
      unit="passes"
      @slide="
        t.erosion = $event;
        change();
      "
      @done="finish"
    />
    <details>
      <summary>Peaks and depressions · {{ t.peaks.length }}</summary>
      <div class="block">
        <button
          class="wide"
          :class="{ lit: s.action === 'peak' }"
          :disabled="t.peaks.length >= 64"
          @click="shop.action('peak')"
        >
          <Icon name="plus" :size="15" />{{ s.action === "peak" ? "Click ground · Cancel" : "Add peak" }}
        </button>
        <template v-if="peak">
          <select v-model="s.peak" aria-label="Peak">
            <option v-for="(p, i) of t.peaks" :key="i" :value="i">
              {{ p.rise < 0 ? "Basin" : "Peak" }} {{ i + 1 }} · {{ +p.rise.toFixed(1) }} m
            </option>
          </select>
          <XYZ :values="peak.at" :limit="t.span" @done="shop.commit()" />
          <XYZ
            :values="peak.size"
            :names="['Radius X', 'Radius Z']"
            :min="0.2"
            :limit="t.span * 2"
            @done="shop.commit()"
          />
          <Meter
            label="Rise"
            :value="peak.rise"
            :min="-120"
            :max="200"
            :step="0.25"
            unit="m"
            @slide="
              peak.rise = $event;
              change();
            "
            @done="finish"
          />
          <Meter
            label="Rotation"
            :value="peak.yaw || 0"
            :min="-180"
            :max="180"
            unit="°"
            @slide="
              peak.yaw = $event;
              change();
            "
            @done="finish"
          />
          <button
            class="subtle"
            @click="
              t.peaks.splice(s.peak, 1);
              shop.sync();
              shop.commit();
            "
          >
            Remove peak
          </button>
        </template>
      </div>
    </details>
    <details>
      <summary>Height map and resolution</summary>
      <div class="block">
        <Meter
          label="Terrain datum"
          :value="t.datum"
          :min="-100"
          :max="100"
          :step="0.1"
          unit="m"
          @slide="
            t.datum = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Site width"
          :value="t.span"
          :min="8"
          :max="4096"
          unit="m"
          @slide="
            t.span = $event;
            change();
          "
          @done="finish"
        />
        <small class="tip">Positions stay in metres. A smaller site can crop your objects.</small>
        <div class="pair">
          <span>Resolution</span
          ><select
            :value="t.cells"
            aria-label="Terrain cells"
            @change="
              t.cells = Number(($event.target as HTMLSelectElement).value);
              shop.commit();
            "
          >
            <option
              v-for="n in [...new Set([128, 256, 384, t.cells, 448, 512, 640, 768])].sort((a, b) => a - b)"
              :key="n"
              :value="n"
            >
              {{ n }} × {{ n }}
            </option>
          </select>
        </div>
        <Meter label="PNG height range" :min="1" :max="500" :value="s.span" unit="m" @slide="s.span = $event" />
        <p class="tip">
          Use a greyscale PNG or a JSON grid in metres. Import replaces relief and peaks. North is up.
        </p>
        <input type="file" hidden ref="heightFile" accept="image/png,application/json,.json" @change="load" />
        <button @click="heightFile?.click()"><Icon name="upload" :size="14" />Import height map</button>
        <button
          class="subtle"
          v-if="t.elevation"
          @click="
            delete t.elevation;
            shop.commit();
          "
        >
          Remove {{ t.elevation.width }} × {{ t.elevation.depth }} map
        </button>
      </div>
    </details>
  </template>
  <template v-else-if="s.tool === 'Sculpt'">
    <h4>Shape ground</h4>
    <div class="tile-switch">
      <button v-for="k in forms" :key="k" :class="{ lit: s.op === k }" @click="s.op = k">{{ labels[k] }}</button>
    </div>
    <h4>Paint surface</h4>
    <div class="tile-switch">
      <button v-for="k in paints" :key="k" :class="{ lit: s.op === k }" @click="s.op = k">
        <i :class="['chip', k]" />{{ labels[k] }}
      </button>
    </div>
    <Meter
      label="Brush radius"
      unit="m"
      :min="Math.max(0.05, field.pitch / 2)"
      :max="half"
      :step="0.1"
      :value="s.radius"
      @slide="s.radius = $event"
    />
    <Meter
      v-if="s.op === 'raise' || s.op === 'lower'"
      label="Height"
      unit="m"
      :min="0.02"
      :max="Math.min(100, t.span / 5)"
      :step="0.02"
      :value="s.strength"
      @slide="s.strength = $event"
    />
    <Meter
      v-else
      label="Strength"
      percent
      :min="0.01"
      :max="1"
      :step="0.01"
      :value="s.paint"
      @slide="s.paint = $event"
    />
    <p class="tip">
      Drag on the ground. Hold Alt to orbit.
      {{ s.op === "level" ? "The first point sets the elevation." : "Graded routes and pads keep their shape." }}
    </p>
    <details v-if="doc.strokes.length">
      <summary>{{ doc.strokes.length }} brush strokes</summary>
      <div class="block">
        <button
          v-for="(stroke, i) of doc.strokes"
          :key="i"
          class="between"
          @click="
            doc.strokes.splice(i, 1);
            shop.commit();
          "
        >
          {{ i + 1 }} · {{ labels[stroke.op] }} · {{ stroke.radius.toFixed(1) }} m <Icon name="trash" :size="13" />
        </button>
      </div>
    </details>
  </template>
  <template v-else-if="s.tool === 'Paths'">
    <div class="segments">
      <button v-for="kind in paths" :key="kind" :class="{ lit: s.style === kind }" @click="s.style = kind">
        {{ kind }}
      </button>
    </div>
    <template v-if="s.action === 'drawing'">
      <p class="tip">Tap at least two points. A new road grades smoothly between the first and last elevation.</p>
      <div class="segments">
        <button
          @click="
            s.curve.pop();
            shop.guides();
          "
          :disabled="!s.curve.length"
        >
          Undo point</button
        ><button @click="shop.cancel()">Cancel</button>
      </div>
      <button class="primary" :disabled="s.curve.length < 2" @click="shop.makePath()">
        Create {{ s.style }} · {{ s.curve.length }} points
      </button>
    </template>
    <template v-else>
      <button :disabled="doc.paths.length >= 16" @click="shop.action('drawing')">
        <Icon name="plus" :size="15" />Draw {{ s.style }}
      </button>
      <template v-if="path">
        <select
          :value="s.path"
          @change="
            s.path = Number(($event.target as HTMLSelectElement).value);
            s.knot = 0;
            shop.cancel();
          "
          aria-label="Path"
        >
          <option v-for="(p, i) of doc.paths" :key="p.id" :value="i">{{ p.id }}</option>
        </select>
        <div v-if="route" class="pair">
          <b>{{ route.length.toFixed(1) }} m</b
          ><small :class="{ warn: route.maxGrade() > 0.18 }"
            >{{ (100 * route.maxGrade()).toFixed(1) }}% max grade</small
          >
        </div>
        <svg class="profile" viewBox="0 0 244 58" aria-label="Vertical profile">
          <path d="M0 29H244 M0 8H244 M0 50H244" stroke="#fff2" stroke-dasharray="2 3" />
          <polyline :points="profile.line" stroke="#84dcca" fill="none" stroke-width="1.5" />
          <circle
            v-for="([x, y], i) in profile.dots"
            :key="i"
            :cx="x"
            :cy="y"
            :r="s.knot === i ? 4 : 2.6"
            :fill="s.knot === i ? '#ffcc74' : '#bce7f3'"
            @click="setKnot(i)"
          />
        </svg>
        <div class="pair">
          <span>Point {{ s.knot + 1 }} / {{ path.points.length }}</span
          ><span class="button-group">
            <button title="Previous point" :disabled="s.knot === 0" @click="setKnot(s.knot - 1)">
              <Icon name="chevron-left" :size="15" />
            </button>
            <button title="Next point" :disabled="s.knot >= path.points.length - 1" @click="setKnot(s.knot + 1)">
              <Icon name="chevron-right" :size="15" />
            </button>
          </span>
        </div>
        <XYZ v-if="point" :values="point" :limit="half" @done="shop.commit()" />
        <div class="segments">
          <button :class="{ lit: s.action === 'anchor' }" @click="shop.action('anchor')">
            {{ s.action === "anchor" ? "Cancel" : "Move" }}
          </button>
          <button @click="shop.splitSegment()" :disabled="path.points.length >= 96">Insert</button>
          <button @click="shop.removeKnot()" :disabled="path.points.length < 3">Remove</button>
        </div>
        <Meter
          label="Width"
          :min="0.2"
          :max="Math.min(half, Math.max(30, path.width))"
          :value="path.width"
          :step="0.1"
          unit="m"
          @slide="
            path.width = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Shoulder"
          :min="0"
          :max="Math.min(half, Math.max(40, path.shoulder))"
          :value="path.shoulder"
          :step="0.1"
          unit="m"
          @slide="
            path.shoulder = $event;
            change();
          "
          @done="finish"
        />
        <details>
          <summary>Profile and grading</summary>
          <div class="block">
            <input type="text" :value="path.id" maxlength="64" aria-label="Path name" @change="rename" />
            <div class="segments">
              <button
                v-for="k in paths"
                :key="k"
                :class="{ lit: path.kind === k }"
                @click="
                  path.kind = k;
                  shop.commit();
                "
              >
                {{ k }}
              </button>
            </div>
            <Meter
              :label="path.kind === 'stream' ? 'Depth' : 'Crown'"
              :min="0"
              :max="1"
              :step="0.005"
              unit="m"
              :value="path.crown"
              @slide="
                path.crown = $event;
                change();
              "
              @done="finish"
            />
            <button
              @click="
                smoothGrade(doc, s.path);
                shop.commit();
              "
            >
              Even out grade
            </button>
            <button class="subtle" @click="shop.dropPath()">Remove path</button>
          </div>
        </details>
      </template>
      <p class="tip" v-if="s.action === 'anchor'">Click a new location to move the selected point.</p>
    </template>
  </template>
  <template v-else-if="s.tool === 'Scatter'">
    <p class="tip">Seeded placement respects slope, clearances and exclusions. Counts are upper limits.</p>
    <Meter
      label="Boulders"
      :min="0"
      :max="8192"
      :step="10"
      :value="doc.scatter.rocks"
      @slide="
        doc.scatter.rocks = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Conifers"
      :min="0"
      :max="2000"
      :step="1"
      :value="doc.scatter.trees"
      @slide="
        doc.scatter.trees = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Grasses"
      :min="0"
      :max="16000"
      :step="10"
      :value="doc.scatter.grass"
      @slide="
        doc.scatter.grass = $event;
        change();
      "
      @done="finish"
    />
    <Meter
      label="Path clearance"
      :min="0"
      :max="30"
      :step="0.05"
      unit="m"
      :value="doc.scatter.gap"
      @slide="
        doc.scatter.gap = $event;
        change();
      "
      @done="finish"
    />
    <div class="pair">
      <span>Placed</span><b>{{ (field.instances.length / 8).toLocaleString() }}</b>
    </div>
    <button
      @click="
        s.op = 'exclude';
        shop.open('Sculpt');
      "
    >
      <Icon name="brush" :size="15" />Paint exclusion
    </button>
  </template>
</template>
