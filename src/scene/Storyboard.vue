<script setup lang="ts">
import { ref, watch, computed, nextTick } from "vue";
import { workspace } from "./context";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import ActionLanes from "./ActionLanes.vue";
import Filmstrip from "./Filmstrip.vue";
import { FPS, MAX_KEYS, timecode } from "./timeline";
const s = workspace();
const {
  reel,
  playing,
  repeat,
  stripMode,
  range,
  shotIndex,
  playhead,
  duration,
  key,
  thumbs,
  panel,
  ratio,
  segment,
} = s;
const strip = ref<HTMLElement>(),
  dragging = ref(""),
  over = ref("");

function to(v: number) {
  if (!Number.isFinite(v)) return;
  s.seek(v);
}
function go(i: number) {
  const same = shotIndex.value === i && !!key.value;
  s.goShot(i);
  if (same) s.toggle("shot");
}
function scroll() {
  const root = strip.value,
    button = root?.querySelector<HTMLElement>(".shot.current");
  if (!button || !root) return;
  const a = button.getBoundingClientRect(),
    b = root.getBoundingClientRect();
  if (a.right > b.right - 8 || a.left < b.left + 8) root.scrollLeft += a.left - b.left - (b.width - a.width) * 0.5;
}
watch([shotIndex, playing, stripMode], () => nextTick(scroll));
function start(e: DragEvent, id: string) {
  dragging.value = id;
  e.dataTransfer?.setData("text/plain", id);
}
function drop(i: number) {
  if (dragging.value) s.reorder(dragging.value, i);
  end();
}
function end() {
  dragging.value = "";
  over.value = "";
}
const digits = (n: number) => String(n + 1).padStart(2, "0");
</script>
<template>
  <section class="dir-board" v-if="reel" :aria-label="tr('Storyboard')">
    <div class="dir-transport">
      <div class="dir-left">
        <button
          :aria-pressed="repeat"
          @click="repeat = !repeat"
          class="dir-repeat only-icon"
          :aria-label="tr('Loop')"
          :title="tr('Loop')"
        >
          <Icon name="repeat" :size="16" />
        </button>
        <button
          @click="s.relativeShot(-1)"
          class="only-icon prev"
          :disabled="!playhead"
          :title="tr('Previous shot')"
          :aria-label="tr('Previous shot')"
        >
          <Icon name="previous" :size="17" />
        </button>
        <button
          @click="s.play()"
          class="dir-play only-icon"
          :aria-label="tr(playing ? 'Pause' : 'Play')"
          :title="tr(playing ? 'Pause' : 'Play') + ' (Space)'"
        >
          <Icon :name="playing ? 'pause' : 'play'" :size="18" />
        </button>
        <button
          @click="s.relativeShot(1)"
          class="only-icon next"
          :disabled="playhead >= duration"
          :title="tr('Next shot')"
          :aria-label="tr('Next shot')"
        >
          <Icon name="next" :size="17" />
        </button>
      </div>
      <span class="dir-time" :title="tr('Minutes, seconds and frames')"
        >{{ timecode(playhead) }} <small>/ {{ timecode(duration) }}</small></span
      >
      <div class="dir-rail" :style="{ '--position': (playhead / duration) * 100 + '%' }">
        <div class="dir-ruler"></div>
        <template v-if="reel.trim">
          <div class="masked" :style="{ right: 100 * (1 - range[0] / duration) + '%' }"></div>
          <div class="masked" :style="{ left: (100 * range[1]) / duration + '%' }"></div>
          <div
            v-for="end of range"
            :key="end"
            class="trim-tick"
            :style="{ left: (100 * end) / duration + '%' }"
          ></div>
        </template>
        <input
          type="range"
          min="0"
          :max="duration"
          step="1"
          :value="playhead"
          :aria-label="tr('Time')"
          @input="to(Number(($event.target as HTMLInputElement).value))"
        />
        <button
          v-for="(v, i) of stripMode ? [] : reel.shots"
          :key="v.id"
          :class="{ at: playhead === v.frame }"
          :style="{ left: (v.frame / duration) * 100 + '%' }"
          :aria-label="tr('Shot') + ' ' + (i + 1)"
          :title="timecode(v.frame)"
          @click="s.goShot(i)"
        ></button>
        <i></i>
      </div>
      <div class="dir-right">
        <button
          class="toggle-strip"
          :aria-pressed="stripMode"
          :title="tr(stripMode ? 'Show individual shots' : 'Show filmstrip and trim')"
          :aria-label="tr(stripMode ? 'Show individual shots' : 'Show filmstrip and trim')"
          @click="panel === 'actions' ? (panel = undefined) : s.toggleStrip()"
        >
          <Icon v-if="!stripMode" name="film" :size="17" />
          <svg
            v-else
            width="18"
            height="18"
            viewBox="0 0 24 24"
            stroke="currentColor"
            fill="none"
            stroke-width="1.7"
          >
            <rect x="2" y="5" width="8" height="14" rx="2" />
            <rect x="14" y="5" width="8" height="14" rx="2" />
          </svg>
          <span>{{ tr(stripMode || panel === "actions" ? "Shots" : "Trim") }}</span>
        </button>
        <button
          class="dir-edit-shot"
          :aria-pressed="panel === 'shot'"
          @click="s.toggle('shot')"
          :title="tr('Shot settings')"
        >
          <Icon name="sliders" :size="16" /><span>{{ tr("Timing") }}</span>
        </button>
        <button
          class="insert"
          :disabled="reel.shots.length >= MAX_KEYS"
          @click="s.insert"
          :title="tr('Add shot') + ' (I)'"
        >
          <Icon name="plus" :size="17" />{{ tr("Add shot") }}
        </button>
      </div>
    </div>
    <ActionLanes v-if="panel === 'actions' && reel.cues?.length" />
    <Filmstrip v-else-if="stripMode" />
    <div ref="strip" v-else class="dir-strip">
      <template v-for="(v, i) of reel.shots" :key="v.id">
        <button
          v-if="i"
          class="dir-transition"
          :aria-label="tr('Transition') + ' ' + i"
          @click="
            s.goShot(i);
            panel = 'shot';
          "
        >
          <Icon :name="v.ease === 'cut' ? 'scissors' : v.turns ? 'orbit' : 'chevron-right'" :size="15" /><span
            >{{ +((v.frame - reel.shots[i - 1].frame) / FPS).toFixed(2) }}s</span
          >
        </button>
        <button
          class="shot"
          :data-index="i"
          :aria-current="shotIndex === i ? 'step' : undefined"
          :class="{
            current: i === shotIndex,
            target: over === v.id,
            'past-edit': v.frame < range[0] || v.frame > range[1],
          }"
          :title="v.caption || tr('Shot') + ' ' + (i + 1)"
          draggable="true"
          @click="go(i)"
          @dragstart="start($event, v.id)"
          @dragover.prevent="over = v.id"
          @drop.prevent="drop(i)"
          @dragend="end"
        >
          <img v-if="thumbs[v.id]" :src="thumbs[v.id]" alt="" draggable="false" />
          <span class="dir-no">{{ digits(i) }}</span>
          <span class="dir-when">{{ v.caption || timecode(v.frame).slice(3) }}</span>
          <i
            v-if="shotIndex === i && segment"
            :style="{ width: (i === reel.shots.length - 1 ? 100 : segment.t * 100) + '%' }"
          ></i>
        </button>
      </template>
    </div>
  </section>
</template>
