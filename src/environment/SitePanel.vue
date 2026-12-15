<script setup lang="ts">
import { computed } from "vue";
import Icon from "../components/StudioIcon.vue";
import type { ProjectSummary } from "../types";
import { type Workshop, type BuildTab } from "./editing.ts";
import { type Environment, type SiteLine } from "./document.ts";
import type { Edit } from "./history.ts";
import type { Viewport, Stats } from "./viewport.ts";
import Meter from "./Meter.vue";
import XYZ from "./Coordinates.vue";

const props = defineProps<{
  doc: Environment;
  shop: Workshop;
  view: Viewport;
  stats: Stats;
  projects: ProjectSummary[];
  change: (k?: Edit) => void;
  finish: () => void;
  notify: (s: string) => void;
}>();
const { doc, shop, change, finish } = props,
  s = shop.s;
const item = computed(() => doc.stage.objects[s.item]),
  model = computed(() => {
    void props.stats.models;
    void props.stats.pending;
    return props.view.models.active.get(item.value?.id);
  });
const pad = computed(() => doc.pads[s.pad]),
  line = computed(() => doc.stage.lines?.[s.line]),
  gallery = computed(() => doc.stage.corridors[s.passage]);
function toggleWindow() {
  const r = item.value?.ride;
  if (!r) return;
  if (r.aperture) delete r.aperture;
  else
    r.aperture = { depth: 0.55, width: 1.3, height: 0.71, tilt: 0, offset: -0.06, lining: true, color: "#586365" };
  shop.commit("objects");
}
function tryWindow() {
  shop.open(null);
  const j = props.view.journey;
  j.seat = "cab";
  props.view.explore("drive", false);
}
const tabs: BuildTab[] = ["pad", "line", "passage"],
  fits: SiteLine["kind"][] = ["rail", "light", "wall", "post"];
const found = computed(() => {
  const term = s.search.trim().toLowerCase();
  return props.projects
    .filter(
      (p) =>
        p.primaryGlbUrl &&
        !p.archived &&
        !p.tags?.includes("environment") &&
        [p.id, p.displayName, p.name, p.workspace].join(" ").toLowerCase().includes(term),
    )
    .slice(0, 30);
});
const clipProgress = computed(() => {
  void props.stats.aperture;
  return model.value?.progress ?? item.value?.progress ?? 0;
});
function drop() {
  if (s.tab === "line") doc.stage.lines?.splice(s.line, 1);
  else if (s.tab === "pad") doc.pads.splice(s.pad, 1);
  else doc.stage.corridors.splice(s.passage, 1);
  shop.sync();
  shop.commit(s.tab === "line" ? "site" : "terrain");
}
function switchLevel() {
  const a = item.value,
    m = model.value;
  if (!a || !m) return;
  const [x, y, z] = m.position;
  a.fixed = !a.fixed;
  a.at[1] = a.fixed ? y : y - (props.view.field?.surface(x, z).y ?? 0);
  shop.commit("objects");
}
function acceptUpdate() {
  if (!model.value) return;
  item.value.revision = model.value.revision;
  props.view.models.changed.delete(item.value.id);
  shop.commit("objects");
}
function fit() {
  const a = item.value,
    m = model.value;
  if (!a || !m) return;
  const size = Math.max(m.size.length() * m.cfg.scale, 1);
  const box = m.box(),
    y = box.y + box.height * 0.45;
  const yaw = box.yaw - 0.49;
  props.view.view({
    label: "Object",
    eye: [box.x + Math.sin(yaw) * size * 1.35, y + size * 0.37, box.z + Math.cos(yaw) * size * 1.35],
    target: [box.x, y, box.z],
    fov: 43,
  });
}
function setProgress(t: number) {
  if (!model.value) return;
  props.view.journey.desired.delete(model.value.cfg.id);
  item.value.progress = t;
  change("objects");
}
</script>
<template>
  <template v-if="s.tool === 'Build'">
    <div class="segments">
      <button
        v-for="tab in tabs"
        :key="tab"
        :class="{ lit: s.tab === tab }"
        @click="
          s.tab = tab;
          shop.cancel();
        "
      >
        {{ tab }}
      </button>
    </div>
    <template v-if="s.tab === 'pad'">
      <p class="tip">Level a site at the clicked elevation. An opening removes ground for a lower level.</p>
      <button :disabled="doc.pads.length >= 128" :class="{ lit: s.action === 'pad' }" @click="shop.action('pad')">
        <Icon name="plus" :size="15" />{{ s.action === "pad" ? "Pick ground · Cancel" : "Place pad" }}
      </button>
      <template v-if="pad">
        <select aria-label="Pad" v-model="s.pad">
          <option v-for="(v, i) in doc.pads" :key="i" :value="i">
            {{ i + 1 }} · {{ v.cut ? "Opening" : v.hardscape ? "Paved" : "Level" }} · {{ v.size[0] }} m
          </option>
        </select>
        <XYZ :values="pad.at" :limit="doc.terrain.span" @done="shop.commit()" />
        <XYZ
          :values="pad.size"
          :names="['Width', 'Depth']"
          :min="0.05"
          :limit="doc.terrain.span * 2"
          @done="shop.commit()"
        />
        <Meter
          label="Heading"
          unit="°"
          :value="pad.yaw ?? 0"
          :min="-180"
          :max="180"
          @slide="
            pad.yaw = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Feather"
          unit="m"
          :step="0.1"
          :value="pad.feather"
          :min="0"
          :max="Math.min(doc.terrain.span, 50)"
          @slide="
            pad.feather = $event;
            change();
          "
          @done="finish"
        />
        <div class="segments">
          <button
            :class="{ lit: !pad.hardscape && !pad.cut }"
            @click="
              pad.hardscape = pad.cut = false;
              shop.commit();
            "
          >
            Level
          </button>
          <button
            :class="{ lit: pad.hardscape }"
            @click="
              pad.cut = false;
              pad.hardscape = true;
              shop.commit();
            "
          >
            Pave
          </button>
          <button
            :class="{ lit: pad.cut }"
            @click="
              pad.hardscape = false;
              pad.cut = true;
              shop.commit();
            "
          >
            Open
          </button>
        </div>
      </template>
    </template>
    <template v-else-if="s.tab === 'line'">
      <div class="tile-switch">
        <button v-for="k in fits" :key="k" :class="{ lit: s.fit === k }" @click="s.fit = k">{{ k }}</button>
      </div>
      <button :class="{ lit: s.action === 'line' }" @click="shop.action('line')">
        <Icon name="plus" :size="15" />{{ s.action === "line" ? "Cancel line" : "Draw " + s.fit }}
      </button>
      <p v-if="s.action === 'line'" class="tip">
        {{
          s.first
            ? "Set the end. Repeat the point for a single post or lamp."
            : "Pick the first point on the ground."
        }}
      </p>
      <template v-if="line">
        <select aria-label="Site fitting" v-model="s.line" @change="shop.guides()">
          <option v-for="(l, i) in doc.stage.lines" :key="i" :value="i">
            {{ i + 1 }} · {{ l.kind }} · {{ l.height }} m
          </option>
        </select>
        <h4>From</h4>
        <XYZ :values="line.from" @done="shop.commit('site')" />
        <h4>To</h4>
        <XYZ :values="line.to" @done="shop.commit('site')" />
        <Meter
          label="Height"
          :min="0.1"
          :max="24"
          :step="0.05"
          unit="m"
          :value="line.height"
          @slide="
            line.height = $event;
            change('site');
          "
          @done="finish"
        />
        <Meter
          label="Thickness"
          :min="0.01"
          :max="3"
          :step="0.01"
          unit="m"
          :value="line.width"
          @slide="
            line.width = $event;
            change('site');
          "
          @done="finish"
        />
        <Meter
          label="Spacing"
          :min="0.25"
          :max="48"
          :step="0.25"
          unit="m"
          :value="line.interval"
          @slide="
            line.interval = $event;
            change('site');
          "
          @done="finish"
        />
        <label class="pair"
          >Absolute heights<input type="checkbox" v-model="line.fixed" @change="shop.commit('site')"
        /></label>
      </template>
    </template>
    <template v-if="s.tab === 'passage'">
      <button :class="{ lit: s.action === 'passage' }" @click="shop.action('passage')">
        <Icon name="plus" :size="15" />{{ s.action === "passage" ? "Select entrance · Cancel" : "Add gallery" }}
      </button>
      <p class="tip">
        Place the entrance, then set the heading. Covered passages carve the entrance and raise earth above the
        roof.
      </p>
      <template v-if="gallery">
        <select aria-label="Passage" v-model="s.passage">
          <option v-for="(v, i) in doc.stage.corridors" :key="i" :value="i">
            Gallery {{ i + 1 }} · {{ v.depth }} m
          </option>
        </select>
        <select aria-label="Passage ground" v-model="gallery.grading" @change="shop.commit()">
          <option value="existing">Existing ground</option>
          <option value="level">Level site</option>
          <option value="covered">Covered passage</option>
        </select>
        <XYZ :values="gallery.at" @done="shop.commit()" />
        <Meter
          label="Heading"
          unit="°"
          :value="gallery.yaw"
          :min="-180"
          :max="180"
          @slide="
            gallery.yaw = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Width"
          :min="1"
          :max="40"
          :step="0.1"
          unit="m"
          :value="gallery.width"
          @slide="
            gallery.width = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Height"
          :min="1"
          :max="28"
          :step="0.1"
          unit="m"
          :value="gallery.height"
          @slide="
            gallery.height = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Length"
          :min="1"
          :max="200"
          unit="m"
          :value="gallery.depth"
          @slide="
            gallery.depth = $event;
            change();
          "
          @done="finish"
        />
        <Meter
          label="Bay spacing"
          :min="0.8"
          :max="12"
          :step="0.1"
          unit="m"
          :value="gallery.spacing"
          @slide="
            gallery.spacing = $event;
            change('site');
          "
          @done="finish"
        />
      </template>
    </template>
    <button v-if="s.tab === 'pad' ? pad : s.tab === 'line' ? line : gallery" class="subtle" @click="drop">
      Remove {{ s.tab }}
    </button>
  </template>
  <template v-if="s.tool === 'Models'">
    <template v-if="s.action === 'place' || s.waiting">
      <p class="tip">
        {{ s.waiting ? "Reading the local model…" : "Click the terrain to place " + s.newAsset?.label + "." }}
      </p>
      <button @click="shop.cancel()">Cancel</button>
    </template>
    <details v-else :open="!doc.stage.objects.length" class="model-list">
      <summary>Add from library</summary>
      <div class="block">
        <input
          type="search"
          v-model="s.search"
          placeholder="Search local assets"
          aria-label="Search local assets"
        />
        <div class="catalog">
          <button v-for="p of found" :key="p.id" @click="shop.pickModel(p.id)" :data-add="p.id">
            <img v-if="p.thumbnailUrl" :src="p.thumbnailUrl" alt="" loading="lazy" /><Icon
              v-else
              name="cube"
              :size="22"
            />
            <span>{{ p.displayName || p.name }}</span><Icon name="plus" :size="13" />
          </button>
          <p v-if="!found.length" class="tip">No matching models in this library.</p>
        </div>
      </div>
    </details>
    <template v-if="item">
      <div class="pair">
        <select class="expand" v-model="s.item" aria-label="Selected asset" @change="shop.cancel()">
          <option v-for="(o, i) in doc.stage.objects" :key="o.id" :value="i">{{ o.label }}</option>
        </select>
        <button title="Frame selected model" :disabled="!model" @click="fit">
          <Icon name="focus" :size="15" />
        </button>
      </div>
      <template v-if="model">
        <div class="pair">
          <span class="muted"
            >{{ (model.size.x * item.scale).toFixed(2) }} × {{ (model.size.y * item.scale).toFixed(2) }} ×
            {{ (model.size.z * item.scale).toFixed(2) }} m</span
          >
        </div>
        <button v-if="item.revision !== model.revision" @click="acceptUpdate">
          {{ item.revision ? "Accept updated model" : "Pin current revision" }}
        </button>
      </template>
      <template v-if="!item.ride">
        <XYZ :values="item.at" @done="shop.commit('objects')" />
        <div class="segments">
          <button :class="{ lit: s.action === 'move' }" @click="shop.action('move')">
            {{ s.action === "move" ? "Cancel" : "Move" }}</button
          ><button @click="shop.duplicate()">Duplicate</button>
        </div>
        <Meter
          label="Heading"
          :min="-180"
          :max="180"
          unit="°"
          :value="item.yaw"
          @slide="
            item.yaw = $event;
            change('objects');
          "
          @done="finish"
        />
        <Meter
          label="Weather exposure"
          :min="0"
          :max="1"
          :step="0.01"
          percent
          :value="item.weathering ?? 0"
          @slide="
            item.weathering = $event;
            change('objects');
          "
          @done="finish"
        />
        <Meter
          label="Scale"
          :min="0.01"
          :max="Math.max(12, Math.ceil(item.scale))"
          :step="0.01"
          unit="×"
          :value="item.scale"
          @slide="
            item.scale = $event;
            change('objects');
          "
          @done="finish"
        />
        <label class="pair"
          >Follow ground<input type="checkbox" :checked="!item.fixed" @change="switchLevel"
        /></label>
        <label v-if="!item.fixed" class="pair"
          >Match slope<input type="checkbox" v-model="item.align" @change="shop.commit('objects')"
        /></label>
        <button :disabled="!model" @click="shop.addFootprint">
          <Icon name="grid" :size="15" />Level footprint
        </button>
        <template v-if="model?.clips.length">
          <h4>Motion</h4>
          <select v-model="item.clip" aria-label="Action" @change="shop.commit('objects')">
            <option :value="undefined">Static</option>
            <option v-for="c in model.clips" :key="c.uuid" :value="c.name">{{ c.name }}</option>
          </select>
          <Meter
            v-if="item.clip"
            label="Pose"
            :value="clipProgress"
            :min="0"
            :max="1"
            :step="0.01"
            percent
            @slide="setProgress"
            @done="finish"
          />
          <button v-if="item.clip" @click="view.door(item.id)">
            <Icon name="play" :size="14" />Preview motion
          </button>
          <label class="pair"
            >Passable opening<input
              type="checkbox"
              :checked="!!item.opening"
              @change="
                item.opening = item.opening ? undefined : [model.size.x * 0.4, model.size.y * 0.7];
                shop.commit('objects');
              "
          /></label>
          <XYZ
            v-if="item.opening"
            :values="item.opening"
            :names="['Width', 'Height']"
            :min="0.1"
            :limit="400"
            @done="shop.commit('objects')"
          />
        </template>
      </template>
      <template v-if="doc.paths.length">
        <label class="pair"
          >Follow route
          <select
            :value="item.ride?.path || ''"
            :disabled="!model"
            @change="shop.linkRoute(($event.target as HTMLSelectElement).value)"
          >
            <option value="">None</option>
            <option v-for="p in doc.paths.filter((p) => p.kind !== 'stream')" :key="p.id" :value="p.id">
              {{ p.id }}
            </option>
          </select>
        </label>
        <template v-if="item.ride">
          <p class="tip">Forward is +Z. Set contact positions relative to the model origin, in metres.</p>
          <Meter
            label="Offset"
            :value="item.ride.offset || 0"
            :min="-8"
            :max="8"
            :step="0.05"
            unit="m"
            @slide="
              item.ride.offset = $event;
              change('objects');
            "
            @done="finish"
          />
          <Meter
            label="Wheel diameter"
            :value="item.ride.diameter"
            :min="0.05"
            :max="4"
            :step="0.01"
            unit="m"
            @slide="
              item.ride.diameter = $event;
              change('objects');
            "
            @done="finish"
          />
          <Meter
            label="Track width"
            :value="item.ride.track || 0"
            :min="0"
            :max="10"
            :step="0.01"
            unit="m"
            @slide="
              item.ride.track = $event;
              change('objects');
            "
            @done="finish"
          />
          <Meter
            label="Front contact"
            :value="item.ride.front"
            :min="item.ride.rear + 0.04"
            :max="20"
            :step="0.02"
            unit="m"
            @slide="
              item.ride.front = $event;
              change('objects');
            "
            @done="finish"
          />
          <Meter
            label="Rear contact"
            :value="item.ride.rear"
            :min="-20"
            :max="item.ride.front - 0.04"
            :step="0.02"
            unit="m"
            @slide="
              item.ride.rear = $event;
              change('objects');
            "
            @done="finish"
          />
          <h4>Onboard view</h4>
          <XYZ :values="item.ride.eye" @done="shop.commit('objects')" />
          <label class="pair"
            >Viewing window<input
              type="checkbox"
              aria-label="Viewing window"
              :checked="!!item.ride.aperture"
              @change="toggleWindow"
          /></label>
          <template v-if="item.ride.aperture">
            <p class="tip">
              Look through a solid shell from this seat. The opening is measured from the eye in model space.
              Onboard exports keep this cut.
            </p>
            <Meter
              label="Window depth"
              :value="item.ride.aperture.depth"
              :min="0.01"
              :max="Math.max(2, item.ride.aperture.depth)"
              :step="0.01"
              unit="m"
              @slide="
                item.ride.aperture.depth = $event;
                change('objects');
              "
              @done="finish"
            />
            <Meter
              label="Window width"
              :value="item.ride.aperture.width"
              :min="0.01"
              :max="Math.max(5, item.ride.aperture.width)"
              :step="0.01"
              unit="m"
              @slide="
                item.ride.aperture.width = $event;
                change('objects');
              "
              @done="finish"
            />
            <Meter
              label="Window height"
              :value="item.ride.aperture.height"
              :min="0.01"
              :max="Math.max(3, item.ride.aperture.height)"
              :step="0.01"
              unit="m"
              @slide="
                item.ride.aperture.height = $event;
                change('objects');
              "
              @done="finish"
            />
            <Meter
              label="Window tilt"
              :value="item.ride.aperture.tilt"
              :min="-80"
              :max="80"
              :step="0.5"
              unit="°"
              @slide="
                item.ride.aperture.tilt = $event;
                change('objects');
              "
              @done="finish"
            />
            <Meter
              label="Vertical offset"
              :value="item.ride.aperture.offset ?? 0"
              :min="-1"
              :max="1"
              :step="0.01"
              unit="m"
              @slide="
                item.ride.aperture.offset = $event;
                change('objects');
              "
              @done="finish"
            />
            <Meter
              label="Glass moisture"
              :value="item.ride.aperture.moisture ?? 0"
              :min="0"
              :max="1"
              :step="0.01"
              @slide="
                item.ride.aperture.moisture = $event;
                change('objects');
              "
              @done="finish"
            />
            <label class="pair"
              >Inner frame<input
                type="checkbox"
                v-model="item.ride.aperture.lining"
                @change="shop.commit('objects')"
            /></label>
            <label v-if="item.ride.aperture.lining" class="pair"
              >Frame colour<input type="color" v-model="item.ride.aperture.color" @change="shop.commit('objects')"
            /></label>
          </template>
          <button v-if="item.id === view.journey.who?.cfg.id" @click="tryWindow">Preview onboard</button>
        </template>
      </template>
      <details>
        <summary>Source</summary>
        <p class="tip address">{{ item.project }} / {{ item.asset }}</p>
      </details>
      <button class="subtle" @click="shop.dropObject()">Remove from site</button>
    </template>
  </template>
</template>
