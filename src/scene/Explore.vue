<script setup lang="ts">
import { ref, onBeforeUnmount, watch, nextTick } from "vue";
import { workspace } from "./context";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import { timecode } from "./timeline";
const s = workspace();
const { playhead, exploringPan, reel, key } = s;
const guide = ref(true),
  split = ref(false),
  before = ref<HTMLCanvasElement>(),
  percent = ref(50);
function scrub(e: PointerEvent) {
  const input = e.currentTarget as HTMLInputElement;
  if (e.type === "pointerdown") input.setPointerCapture(e.pointerId);
  if (!input.hasPointerCapture(e.pointerId)) return;
  const rect = input.closest(".safe-frame")!.getBoundingClientRect();
  percent.value = Math.max(0, Math.min(100, ((e.clientX - rect.left) * 100) / rect.width));
}
watch(split, async (v) => {
  await nextTick();
  s.compareAngle(v ? before.value : undefined);
});
onBeforeUnmount(() => s.compareAngle());
</script>
<template>
  <div class="try-angle">
    <div class="safe-frame">
      <template v-if="split">
        <canvas
          ref="before"
          class="original"
          :style="{ clipPath: 'inset(0 ' + (100 - percent) + '% 0 0)' }"
        ></canvas>
        <label class="wipe" :style="{ left: percent + '%' }">
          <input
            type="range"
            @pointerdown.prevent="scrub"
            @pointermove.prevent="scrub"
            min="0"
            max="100"
            step="0.1"
            :value="percent"
            :aria-label="tr('Compare')"
            @input="percent = +($event.target as HTMLInputElement).value"
          />
          <span><Icon name="compare" :size="17" /></span>
        </label>
      </template>
      <div v-if="guide && !split" class="thirds"></div>
    </div>
    <div class="test-mode">
      <button
        class="discard-angle"
        @click="s.endExplore()"
        :aria-label="tr('Cancel')"
        :title="tr('Cancel') + ' (Esc)'"
      >
        <Icon name="x" :size="18" />
      </button>
      <strong
        >{{ tr("Try an angle") }} <small>{{ timecode(playhead) }}</small></strong
      >
      <button class="primary adopt-angle" @click="s.endExplore(true)">
        <Icon name="check" :size="16" />{{ tr(key ? "Use view" : "Add shot") }}
      </button>
    </div>
    <p v-if="!split" class="free-caption">{{ tr("Look around without changing the shot.") }}</p>
    <div class="tools">
      <button
        v-if="!reel?.track"
        :aria-pressed="exploringPan"
        :title="tr('Pan')"
        :aria-label="tr('Pan')"
        @click="s.exploreAction('pan')"
      >
        <Icon name="hand" :size="17" />
      </button>
      <button
        class="explore-fit"
        :title="tr('Fit to view')"
        :aria-label="tr('Fit to view')"
        @click="s.exploreAction('fit')"
      >
        <Icon name="focus" :size="17" />
      </button>
      <button
        class="explore-reset"
        :title="tr('Reset view')"
        :aria-label="tr('Reset view')"
        @click="s.exploreAction('reset')"
      >
        <Icon name="undo" :size="17" />
      </button>
      <button
        :aria-pressed="guide && !split"
        :aria-label="tr('Composition grid')"
        :title="tr('Composition grid')"
        @click="
          split = false;
          guide = !guide;
        "
      >
        <Icon name="grid" :size="17" />
      </button>
      <button class="angle-compare" :aria-pressed="split" @click="split = !split" :title="tr('Compare')">
        <Icon name="compare" :size="17" />{{ tr("Compare") }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.try-angle {
  pointer-events: none;
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  isolation: isolate;
}
.safe-frame {
  position: relative;
  width: var(--frame-width);
  height: var(--frame-height);
  overflow: hidden;
}
.original,
.thirds {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.thirds:before,
.thirds:after {
  content: "";
  position: absolute;
  inset: 0 33.3333%;
  border-inline: 1px solid #ffffff55;
  box-shadow:
    1px 0 #12192222,
    -1px 0 #12192222;
}
.thirds:after {
  inset: 33.3333% 0;
  border-inline: none;
  border-block: 1px solid #ffffff55;
  box-shadow:
    0 1px #12192222,
    0 -1px #12192222;
}
.wipe {
  height: 100%;
  position: absolute;
  top: 0;
  border-left: 2px solid #ffffff;
  filter: drop-shadow(0 1px 4px #0005);
}
.wipe input {
  position: absolute;
  margin: 0;
  opacity: 0;
  inset: 0 auto 0 0;
  transform: translateX(-50%);
  width: 42px;
  height: 100%;
  pointer-events: auto;
  cursor: ew-resize;
  touch-action: none;
}
.wipe span {
  display: grid;
  place-items: center;
  background: #fff;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: #19202d;
  position: absolute;
  top: 50%;
  left: 0;
  transform: translate(-50%, -50%);
}
.wipe:focus-within span {
  outline: 2px solid #3780ff;
}
.tools,
.test-mode,
.free-caption {
  position: absolute;
  display: flex;
  align-items: center;
  pointer-events: auto;
  background: #13161cea;
  box-shadow: 0 2px 16px #05081140;
  border-radius: 15px;
  border: 1px solid #ffffff29;
  padding: 5px;
  gap: 4px;
  color: white;
  max-width: calc(100% - 14px);
}
.free-caption {
  max-width: calc(100% - 28px);
  font-size: 12px;
  text-align: center;
  pointer-events: none;
  padding: 5px 10px;
  bottom: max(calc(env(safe-area-inset-bottom) + 72px), 88px);
  margin: 0;
}
.tools {
  bottom: max(calc(env(safe-area-inset-bottom) + 12px), 20px);
}
.try-angle button {
  min-height: 40px;
  min-width: 40px;
  justify-content: center;
}
.try-angle .angle-compare {
  gap: 6px;
}
.try-angle button[aria-pressed="true"] {
  background: #275fd1;
  color: white;
}
.test-mode {
  top: max(calc(env(safe-area-inset-top) + 8px), 16px);
}
.test-mode strong {
  margin: 0 12px;
  text-align: center;
}
.test-mode small {
  margin-left: 9px;
  font:
    500 11px/1.2 ui-monospace,
    monospace;
  color: #c6cfdf;
}
@container orbit (max-width:550px) {
  .test-mode small {
    display: none;
  }
  .test-mode strong {
    font-size: 12px;
    margin: 0 6px;
  }
  .try-angle button {
    font-size: 12px;
    padding-inline: 6px;
    min-width: 36px;
  }
}
@container orbit (max-height:440px) {
  .free-caption {
    display: none;
  }
  .test-mode {
    top: 5px;
  }
  .tools {
    bottom: max(env(safe-area-inset-bottom), 5px);
  }
}
</style>
