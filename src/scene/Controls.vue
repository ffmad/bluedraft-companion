<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "../components/StudioIcon.vue";
import { workspace, type Panel } from "./context";
import { tr } from "../i18n";
import MotionChoices from "./MotionChoices.vue";
import { studios } from "./light";
import { eases, FPS, MAX_FRAMES, looks, type Look, type ObjectPose } from "./timeline";
import { readable } from "./actors";
import { isAngularJoint } from "../../packages/viewer/stageJoints.ts";
import { type Point } from "../../packages/viewer/cameraPath.ts";
import { dimensionsFor } from "./output";
import Actions from "./Actions.vue";
import Takes from "./Takes.vue";
import PathMap from "./PathMap.vue";
import { freeSpin } from "../../packages/viewer/performance";
import { steadyCamera } from "./travel";
import LightPad from "../components/LightPad.vue";
const quality = ref(true);
const s = workspace();
const {
  reel,
  pose,
  actors,
  selection,
  selected,
  playing,
  tool,
  all,
  motion,
  values,
  object,
  key,
  shotIndex,
  panel,
  renderedLength,
  duration,
  playhead,
} = s;
const query = ref("");
const title: Record<Panel, string> = {
  motion: "Motion",
  actions: "Object actions",
  camera: "Camera",
  library: "Add object",
  look: "Lighting",
  shot: "Shot settings",
  objects: "Objects",
  export: "Export",
  takes: "Takes",
};
const search = (q: string) => q.toLowerCase().includes(query.value.trim().toLowerCase());
const catalog = computed(() =>
  s.projects.filter(
    (p) => p.primaryGlbUrl && !p.archived && !p.study && search([p.displayName, p.name, p.category].join(" ")),
  ),
);
const clip = computed(() => reel.value?.clips[selected.value]);
const start = computed(() => reel.value?.shots[shotIndex.value - 1]?.frame || 0);
const joints = computed(() => selection.value?.joints.filter((j) => !j.driven_by) ?? []);
const concrete = computed(() => actors.value.filter((a) => search(a.label)));
const nick: Record<Look, string> = {
  day: "Daylight",
  night: "Midnight",
  warm: "Sunset",
  cool: "Marine",
  ink: "Neon",
  draft: "Frost",
};
function num(e: Event) {
  return (e.target as HTMLInputElement).valueAsNumber;
}
function read(e: Event) {
  return (e.target as HTMLInputElement).value;
}
function setVector(k: "rotation" | "at", index: number, v: number) {
  if (!Number.isFinite(v) || !object.value) return;
  const next = [...object.value[k]] as Point;
  next[index] = v;
  s.patch({ [k]: next }, k + index);
}
function number(v: number, scale = 1) {
  return Number((v * scale).toFixed(3));
}
function showObject(id: string) {
  s.select(id);
  panel.value = "objects";
}
async function add(id: string) {
  const newId = await s.add(id);
  if (newId) showObject(newId);
}
function adjustBlur(e: Event) {
  const blur = (e.target as HTMLInputElement).valueAsNumber / 100;
  if (Number.isFinite(blur)) s.edit(() => ({ ...reel.value!, blur }), "aperture");
}
function resetFocus() {
  s.edit(() => ({ ...reel.value!, shots: reel.value!.shots.map(({ focus: _, ...o }) => o) }));
}
function target(i: number) {
  if (!key.value) return;
  s.reorder(key.value.id, shotIndex.value + i);
}
watch(panel, () => (query.value = ""));
</script>
<template>
  <aside class="dir-panel" v-if="panel && reel" :inert="s.aiming.value">
    <div class="dir-heading">
      <h2>{{ tr(title[panel]) }}</h2>
      <div v-if="panel === 'camera'" class="aim-group">
        <button class="dir-pick" @click="s.aimMode(true)">
          <Icon name="focus" :size="16" />{{ tr(reel.track ? "Pick again" : "Aim at a detail") }}
        </button>
        <button
          class="release-lock"
          v-if="reel.track"
          :title="tr('Release tracking')"
          :aria-label="tr('Release tracking')"
          @click="s.stopTracking"
        >
          <Icon name="reset" :size="15" />
        </button>
      </div>
      <button class="only-icon" :aria-label="tr('Close')" @click="panel = undefined">
        <Icon name="x" :size="17" />
      </button>
    </div>
    <div class="dir-pages" :key="panel">
      <Actions v-if="panel === 'actions'" />
      <Takes v-if="panel === 'takes'" />
      <template v-if="panel === 'export'">
        <div class="dir-poster" :style="{ aspectRatio: String(s.ratio.value) }">
          <img
            v-if="s.thumbs.value[reel.shots[shotIndex].id] || s.thumbs.value[reel.shots[0].id]"
            :src="s.thumbs.value[reel.shots[shotIndex].id] || s.thumbs.value[reel.shots[0].id]"
            alt=""
          />
        </div>
        <div v-if="reel.trim" class="trim-indicator">{{ tr("Trimmed range") }}</div>
        <h3>{{ tr("Movie") }} · {{ +(renderedLength / FPS).toFixed(2) }} s</h3>
        <label
          >{{ tr("Resolution") }}
          <select v-model="quality" class="dir-quality">
            <option v-for="full in [true, false]" :value="full" :key="String(full)">
              {{ dimensionsFor(reel, full).w }} × {{ dimensionsFor(reel, full).h }} ·
              {{ tr(full ? "Full" : "Small") }}
            </option>
          </select>
        </label>
        <button class="primary save-mp4" @click="s.save('mp4', quality)">
          <Icon name="film" :size="17" />{{ tr("Export MP4") }}
        </button>
        <button class="save-png" @click="s.save('image', quality)">
          <Icon name="image" :size="17" />{{ tr("Save frame as PNG") }}
        </button>
        <p>
          {{ tr("H.264 · 30 fps · Silent") }}<br />{{
            tr("Rendered on this device. Only the scene appears in the file.")
          }}
        </p>
      </template>
      <template v-if="panel === 'export'"
        ><h3>{{ tr("3D scene") }}</h3>
        <button class="save-glb" @click="s.save('glb')">
          <Icon name="cube" :size="16" />{{ tr("Export animated GLB") }}
        </button>
        <p>{{ tr("Includes all models, textures and motion. Lighting depends on the viewer.") }}</p></template
      >
      <button v-if="panel === 'export'" class="save-take" @click="s.takes.writeJSON">
        <Icon name="download" :size="16" />{{ tr("Download scene JSON") }}
      </button>
      <template v-if="panel === 'library'">
        <input
          type="search"
          :placeholder="tr('Search projects')"
          :aria-label="tr('Search projects')"
          v-model="query"
        />
        <div class="dir-assets">
          <button
            v-for="p of catalog"
            :key="p.id"
            @click="add(p.id)"
            :data-project="p.id"
            :title="p.displayName || p.name"
          >
            <img
              v-if="p.thumbnailUrl || p.heroCardUrl"
              :src="p.thumbnailUrl || p.heroCardUrl || ''"
              alt=""
              loading="lazy"
            />
            <Icon v-else name="cube" :size="28" />
            <span>{{ p.displayName || p.name }}</span>
          </button>
        </div>
        <p v-if="!catalog.length">{{ tr("No matching models") }}</p>
      </template>
      <template v-if="panel === 'objects'">
        <input
          v-if="actors.length > 5"
          type="search"
          v-model="query"
          :placeholder="tr('Find an object')"
          :aria-label="tr('Find an object')"
        />
        <div class="dir-actor-list">
          <div v-for="a of concrete" :key="a.id" :class="{ active: selected === a.id }">
            <button :data-item="a.id" @click="s.select(a.id)">
              <Icon :name="a.linked ? 'link' : 'cube'" :size="16" /><span>{{ a.label }}</span>
            </button>
            <button
              class="only-icon"
              :title="tr('Frame object')"
              :aria-label="tr('Frame object')"
              @click="
                s.select(a.id);
                s.frameObject(a.id);
              "
            >
              <Icon name="focus" :size="16" />
            </button>
          </div>
        </div>
        <button class="dir-wide" @click="panel = 'library'">
          <Icon name="plus" :size="16" />{{ tr("Add object") }}
        </button>
      </template>
      <template v-if="panel === 'motion'">
        <button class="dir-wide edit-cues" @click="panel = 'actions'">
          <Icon name="layers" :size="16" />{{ tr("Object actions")
          }}<span v-if="reel.cues?.length">{{ reel.cues.length }}</span>
        </button>
        <h3>{{ tr("Starting moves") }}</h3>
        <MotionChoices />
        <p>{{ tr("A starting move replaces the shots. Undo brings them back.") }}</p>
        <template v-if="panel === 'motion' && actors.length > 1">
          <label
            >{{ tr("Object")
            }}<select :value="selected" @change="s.select(read($event))">
              <option v-for="a of actors" :value="a.id" :key="a.id">{{ a.label }}</option>
            </select></label
          >
        </template>
      </template>
      <template v-if="panel === 'camera' && pose">
        <button class="dir-wide free-camera" @click="s.beginExplore" :title="tr('Try an angle') + ' (E)'">
          <Icon name="eye" :size="17" />{{ tr("Try an angle") }}
        </button>
        <PathMap />
        <template v-if="reel.shots.length > 2">
          <label class="dir-check"
            ><input
              type="checkbox"
              class="cam-glide"
              :checked="!!reel.glide"
              @change="s.edit(() => ({ ...s.reel.value!, glide: !s.reel.value!.glide }))"
            />{{ tr("Fly through views") }}</label
          >
          <p v-if="reel.glide">
            {{ tr("Continuous camera speed through views. Cuts and part timing stay intact.") }}
          </p>
          <button
            v-if="reel.shots.length >= 5"
            class="dir-wide cam-steady"
            @click="s.edit(() => steadyCamera(s.reel.value!))"
          >
            <Icon name="focus" :size="16" />{{ tr("Steady camera") }}
          </button>
        </template>
        <label class="dir-field"
          >{{ tr("Field of view") }}<output>{{ number(pose.camera.fov) }}°</output>
          <input
            type="range"
            min="10"
            max="90"
            step="1"
            :value="pose.camera.fov"
            @input="s.cameraTo({ ...pose.camera, fov: num($event) }, 'lens')"
        /></label>
        <div class="dir-pair">
          <button @click="s.frameObject()"><Icon name="focus" :size="16" />{{ tr("Fit") }}</button
          ><button @click="s.frameObject(undefined, 'hero')">{{ tr("Reset view") }}</button>
        </div>
        <button v-if="!reel.track && !reel.eyeLevel" class="dir-wide fit-camera" @click="s.fitMotion()">
          <Icon name="focus" :size="16" /> {{ tr("Fit full motion") }}
        </button>
        <label class="dir-field"
          >{{ tr("Depth of field")
          }}<output>{{ reel.blur ? Math.round(reel.blur * 100) + "%" : tr("Off") }}</output>
          <input
            class="cam-dof"
            type="range"
            min="0"
            max="100"
            step="1"
            :value="Math.round((reel.blur || 0) * 100)"
            @input="adjustBlur"
          />
        </label>
        <div class="dir-pair">
          <button class="pick-focus" @click="s.aimMode(true, true)">
            <Icon name="focus" :size="16" />{{ tr("Pick focus") }}
          </button>
          <button v-if="reel.shots.some((k) => k.focus != null)" class="clear-focus" @click="resetFocus">
            {{ tr("Reset focus") }}
          </button>
        </div>
        <p v-if="reel.blur">
          {{ tr("Focus follows the camera target. Pick another depth in each shot to pull focus.") }}
        </p>
        <button class="dir-wide" @click="panel = 'shot'">
          <Icon name="clock" :size="16" />{{ tr("Edit transition") }}
        </button>
      </template>
      <template v-if="(panel === 'motion' || panel === 'objects') && object && selection">
        <div class="dir-section">
          <h3>{{ selection.label }}</h3>
          <label class="dir-check"><input type="checkbox" v-model="all" />{{ tr("Apply to all shots") }}</label>
        </div>
        <template v-if="panel === 'objects'">
          <button
            class="dir-wide dir-surface"
            @click="
              panel = undefined;
              s.beginPlacement();
            "
          >
            <Icon name="focus" :size="17" />{{ tr("Place on surface") }}
          </button>
          <div v-for="prop in ['at', 'rotation'] as const" :key="prop" class="dir-vector">
            <span
              >{{ tr(prop === "at" ? "Position" : "Rotation") }}
              <small>{{ prop === "at" ? "m" : "°" }}</small></span
            >
            <div>
              <label v-for="(axis, i) of ['X', 'Y', 'Z']" :key="axis"
                >{{ axis }}
                <input
                  type="number"
                  :data-field="prop + i"
                  :value="number(object[prop][i])"
                  :step="prop === 'at' ? 0.005 : 5"
                  @change="setVector(prop, i, num($event))"
                />
              </label>
            </div>
          </div>
          <label class="dir-field"
            >{{ tr("Scale") }}<output>{{ number(object.size, 100) }}%</output>
            <input
              type="range"
              min=".01"
              :max="Math.max(3, object.size)"
              step=".01"
              :value="object.size"
              @input="s.patch({ size: num($event) }, 'size')"
            />
          </label>
          <div class="dir-pair">
            <button @click="s.floorSelected()">{{ tr("On floor") }}</button>
            <button @click="s.patch({ ...selection.rest })">{{ tr("Reset pose") }}</button>
          </div>
          <button class="dir-wide edit-cues" @click="panel = 'actions'">
            <Icon name="layers" :size="16" />{{ tr("Object actions") }}
          </button>
          <button v-if="selection.motions.length || selection.canSpread" class="dir-wide" @click="panel = 'motion'">
            <Icon name="joint" />{{ tr("Motion") }}
          </button>
          <div class="dir-pair" v-if="!selection.source.linked">
            <button class="dir-copy" @click="s.add(selection.source.ref.project, selection.id)">
              <Icon name="copy" :size="15" />{{ tr("Duplicate") }}
            </button>
            <button v-if="selection.id !== 'root'" class="warn" @click="s.removeModel(selection.id)">
              <Icon name="trash" :size="15" />{{ tr("Remove") }}
            </button>
          </div>
        </template>
        <template v-if="panel === 'motion'">
          <template v-if="s.needsScreen.value">
            <button class="dir-wide dir-activate" @click="s.enableScreen()">{{ tr("Run local display") }}</button>
            <p>
              {{ tr("Runs this model’s local screen code for this session. Only use with a project you trust.") }}
            </p>
          </template>
          <template v-if="selection.motions.length">
            <label
              >{{ tr("Part motion")
              }}<select :value="clip?.name || ''" class="dir-clip" @change="s.setClip(read($event))">
                <option value="">{{ tr("Manual") }}</option>
                <option v-for="v of selection.motions" :key="v.name" :value="v.name">
                  {{ tr(v.label) }} · {{ number(v.duration) }} s
                </option>
              </select></label
            >
            <template v-if="clip">
              <div class="dir-pair">
                <label
                  >{{ tr("Start") }} (s)<input
                    type="number"
                    min="0"
                    step=".1"
                    :max="duration / FPS"
                    :value="number(clip.start / FPS)"
                    @change="
                      s.setClip({ start: Math.round(Math.max(0, Math.min(duration, num($event) * FPS || 0))) })
                    "
                /></label>
                <label
                  >{{ tr("Speed")
                  }}<select :value="clip.speed" @change="s.setClip({ speed: +read($event) })">
                    <option v-for="rate of [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]" :key="rate" :value="rate">
                      {{ rate }}×
                    </option>
                  </select></label
                >
              </div>
              <label class="dir-check"
                ><input type="checkbox" :checked="clip.loop" @change="s.setClip({ loop: !clip.loop })" />{{
                  tr("Loop")
                }}</label
              >
            </template>
          </template>
          <label v-if="selection.canSpread && !motion?.track" class="dir-field"
            >{{ tr("Explode") }}<output>{{ number(object.spread, 100) }}%</output>
            <input
              type="range"
              min="0"
              max="1"
              step=".01"
              :value="object.spread"
              @input="s.patch({ spread: num($event) }, 'spread')"
            />
          </label>
          <p v-if="motion?.joints.length">{{ tr("Choose Manual to pose the moving parts yourself.") }}</p>
          <label v-for="j of joints" :key="j.id" class="dir-field"
            ><span>{{ readable(j.id) }}</span
            ><output
              >{{ +values[j.id]?.toFixed(2)
              }}{{ isAngularJoint(j) ? "°" : selection.source.blueprint?.units }}</output
            >
            <input
              type="range"
              :data-joint="j.id"
              :disabled="motion?.joints.includes(j.id)"
              :min="freeSpin(j) ? Math.min(j.range[0], Math.floor(values[j.id] / 360) * 360) : Math.min(...j.range)"
              :max="freeSpin(j) ? Math.max(j.range[1], Math.ceil(values[j.id] / 360) * 360) : Math.max(...j.range)"
              step="any"
              :value="values[j.id]"
              @input="s.part(j.id, num($event))"
            />
          </label>
        </template>
      </template>

      <template v-if="panel === 'shot'">
        <button v-if="reel.trim" class="untrim" @click="s.trim(0, duration)">
          {{ tr("Reset trim") }} · {{ +(renderedLength / FPS).toFixed(2) }} s
        </button>
        <label
          >{{ tr("Total duration") }} (s)<input
            type="number"
            class="dir-length"
            min=".1"
            max="120"
            step=".1"
            :value="number(duration / FPS)"
            @change="s.length(num($event))"
        /></label>
        <template v-if="key">
          <h3>{{ tr("Shot") }} {{ shotIndex + 1 }}</h3>
          <label
            >{{ tr("Label")
            }}<input
              type="text"
              maxlength="48"
              :value="key.caption"
              :placeholder="tr('Optional')"
              @input="s.shot({ caption: read($event) })"
          /></label>
          <template v-if="shotIndex">
            <label
              >{{ tr("Transition time") }} (s)<input
                type="number"
                min=".033"
                max="120"
                step=".1"
                :value="number((key.frame - start) / FPS)"
                @change="s.arrival(start + num($event) * FPS, true)"
            /></label>
            <label
              >{{ tr("Transition")
              }}<select
                class="dir-ease"
                :value="key.ease"
                @change="s.shot({ ease: read($event) as typeof key.ease })"
              >
                <option v-for="ease in eases" :value="ease" :key="ease">{{ tr(readable(ease)) }}</option>
              </select></label
            >
            <label v-if="key.ease !== 'cut'"
              >{{ tr("Camera orbit")
              }}<select :value="key.turns" @change="s.shot({ turns: +read($event) })">
                <option v-for="n in [0, 1, -1, 2, -2]" :key="n" :value="n">
                  {{ n ? (n > 0 ? "+" : "") + n * 360 + "°" : tr("Shortest path") }}
                </option>
              </select></label
            >
          </template>
          <p v-else>{{ tr("Choose the next shot to edit its transition.") }}</p>
          <div class="dir-pair">
            <button :disabled="shotIndex === 0" @click="target(-1)">
              <Icon name="arrow-left" :size="16" />{{ tr("Earlier") }}
            </button>
            <button :disabled="shotIndex === reel.shots.length - 1" @click="target(1)">
              {{ tr("Later") }}<Icon name="arrow-right" :size="16" />
            </button>
          </div>
          <button class="warn" :disabled="reel.shots.length <= 2" @click="s.remove()">
            <Icon name="trash" :size="15" />{{ tr("Remove shot") }}
          </button>
        </template>
        <template v-else>
          <p>{{ tr("The playhead is between two shots. Add a shot here or select one below.") }}</p>
          <button class="dir-wide" @click="s.insert">{{ tr("Add shot") }}</button>
        </template>
      </template>
      <template v-if="panel === 'look' && s.lamp.value">
        <div class="dir-looks">
          <button
            v-for="v of looks"
            :key="v"
            :data-look="v"
            :aria-pressed="reel.style.look === v"
            @click="s.setStyle({ look: v })"
          >
            <span
              :style="{
                background: 'radial-gradient(ellipse at 58% 35%,' + studios[v].sky + ',' + studios[v].edge + ')',
              }"
              ><i
            /></span>
            {{ tr(nick[v]) }}
          </button>
        </div>
        <div class="dir-section light-tools">
          <label class="dir-check"
            ><input
              class="light-keys"
              type="checkbox"
              :checked="s.keyedLights.value"
              @change="s.keyLights(s.keyedLights.value ? 'off' : 'on')"
            />{{ tr("Per shot") }}</label
          >
          <button class="light-sweep" @click="s.keyLights('sweep')">
            <Icon name="sun" :size="16" />{{ tr("Light sweep") }}
          </button>
        </div>
        <LightPad :value="s.lamp.value" @begin="s.beginCamera" @end="s.endCamera" @adjust="s.adjustLight" />
        <label class="dir-field"
          >{{ tr("Exposure") }}<output>{{ number(s.lamp.value.power) }}×</output>
          <input
            type="range"
            min=".25"
            max="2.7"
            step=".01"
            :value="s.lamp.value.power"
            @input="s.adjustLight({ power: num($event) })"
          />
        </label>
        <label class="dir-field"
          >{{ tr("Contact shading") }}<output>{{ Math.round((reel.style.occlusion || 0) * 100) }}%</output>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            class="scene-ao"
            :value="Math.round((reel.style.occlusion || 0) * 100)"
            @input="s.setStyle({ occlusion: num($event) / 100 }, 'occlusion')"
          />
        </label>
        <p>
          {{
            tr(
              s.keyedLights.value
                ? "Drag the light for this shot. Turn off Per shot to hold this light through the take."
                : "Drag the light across the sphere. Light sweep animates its direction across the take.",
            )
          }}
        </p>
        <label class="dir-check"
          ><input
            type="checkbox"
            :checked="reel.style.ground"
            @change="s.setStyle({ ground: !reel.style.ground })"
          />{{ tr("Floor shadows") }}</label
        >
        <label class="dir-check"
          ><input
            type="checkbox"
            :checked="reel.style.grid"
            :disabled="!reel.style.ground"
            @change="s.setStyle({ grid: !reel.style.grid })"
          />{{ tr("Floor grid") }}</label
        >
      </template>
    </div>
  </aside>
</template>
