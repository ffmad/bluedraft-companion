<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import {
  observeSelection,
  traceChoices,
  tracePixels,
  selectionGaps,
} from "../../packages/design-brain/outline.mjs";
import { api, failure, type Photo, type Scope, type Selection } from "./photos";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";

type Box = [number, number, number, number];
type Proposal = { source: string; status: string; mask?: string; boxes: Box[] };
const props = defineProps<{
  photo: Photo;
  seed?: Selection;
  context: Scope;
  aspect?: number;
  batch?: boolean;
  mode?: string;
  next?: boolean;
}>();
const ratio = ref(1);
function loaded(e: Event) {
  const img = e.target as HTMLImageElement;
  ratio.value = img.naturalWidth / img.naturalHeight;
}
const aspect = computed(() => props.aspect || ratio.value);
const emit = defineEmits<{ cancel: []; crop: [box?: Box]; apply: [selection: Selection] }>();
const canvas = ref<HTMLCanvasElement>();
const hint = ref<Proposal>();
const error = ref("");
const controller = new AbortController();
const pixels = shallowRef<Uint8Array>();
const proposal = shallowRef<Uint8Array>();
const variants = computed(() =>
  proposal.value ? traceChoices(proposal.value).sort((a, b) => a.cut - b.cut) : [],
);
const cutouts = computed(() => (pixels.value ? selectionGaps(pixels.value) : []));
const disputed = computed(
  () => variants.value.length > 1 && variants.value.some((item) => !item.boxes.length),
);
function tryCut(cut: number) {
  if (!proposal.value) return;
  remember();
  pixels.value = tracePixels(proposal.value, cut);
  shown.value = true;
  draw();
}
function fillGap(i: number) {
  if (!cutouts.value[i]) return;
  remember();
  pixels.value = cutouts.value[i].fill();
  shown.value = true;
  draw();
}
const history = shallowRef<Uint8Array[]>([]);
const shown = ref(true);
const tool = ref<"add" | "erase">("erase");
const radius = ref(2);
const size = 96;
const x = ref(48),
  y = ref(48),
  hover = ref(false);
let held: number | null = null;

const shapeNow = computed(() => pixels.value && observeSelection(pixels.value, aspect.value, 1));
const gaps = computed(() => (shapeNow.value?.usable ? shapeNow.value.openings : undefined));
const invalid = computed(() => {
  const shape = shapeNow.value;
  if (!shape) return "";
  if (shape.usable) {
    if (disputed.value && proposal.value === pixels.value)
      return tr(
        "The edge changes whether a gap is visible. Compare the outlines or correct the trace before confirming.",
      );
    if ((props.mode === "opening" || props.mode === "cutout") && !shape.openings)
      return tr("The gap changes with the edge threshold. Check thin edges or choose another photo.");
    if (props.mode === "span" && !shape.support)
      return tr("The base is unclear. Include all points where it touches the ground.");
    return "";
  }
  return tr(
    (
      {
        multiple_objects: "Keep a single connected subject. Erase any extra pieces.",
        clipped: "The outline touches the frame. Try a wider view to capture the entire shape.",
        too_small: "The subject is too small to compare. Try a closer view.",
      } as Record<string, string>
    )[shape.reason] || "The outline is uncertain. Check its edges or use a closer view.",
  );
});
const note = computed(() =>
  tr(
    (
      {
        ambiguous_multi_object: "Choose a numbered subject, then adjust the crop.",
        isolated_single_border_clipped:
          "The subject runs off the edge. Try a wider shot or focus on one detail.",
        unsupported_os: "This feature needs a Mac running macOS 14 or later. You can still crop the image.",
        vision_failed: "The local model couldn’t isolate this subject. Try a closer view.",
      } as Record<string, string>
    )[hint.value?.status || ""] ||
      "No single outline stands out. Try a clearer background or focus on one detail.",
  ),
);

function draw() {
  const ctx = canvas.value?.getContext("2d");
  const src = pixels.value;
  if (!ctx || !src) return;
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < src.length; i++) {
    const edge = src[i] >= 128 && [i - 1, i + 1, i - size, i + size].some((j) => src[j] < 128);
    image.data.set(edge ? [53, 237, 204, 246] : [5, 17, 40, Math.round((255 - src[i]) * 0.68)], 4 * i);
  }
  ctx.putImageData(image, 0, 0);
}
function mutate(a: number, b: number, c: number, d: number) {
  if (!pixels.value) return;
  const src = pixels.value.slice();
  const steps = Math.ceil(Math.hypot(c - a, d - b)) || 1;
  const r = radius.value;
  for (let step = 0; step <= steps; step++) {
    const u = a + ((c - a) * step) / steps,
      v = b + ((d - b) * step) / steps;
    for (let i = Math.max(0, Math.floor(v - r)); i < Math.min(size, v + r + 1); i++) {
      for (let j = Math.max(0, Math.floor(u - r)); j < Math.min(size, u + r + 1); j++) {
        if ((j + 0.5 - u) ** 2 + (i + 0.5 - v) ** 2 <= r * r)
          src[i * size + j] = tool.value === "erase" ? 0 : 255;
      }
    }
  }
  pixels.value = src;
  draw();
}
function remember() {
  if (pixels.value) history.value = [...history.value.slice(-15), pixels.value];
}
function undo() {
  const last = history.value.at(-1);
  if (!last) return;
  history.value = history.value.slice(0, -1);
  pixels.value = last;
  shown.value = true;
  draw();
}
function point(e: PointerEvent) {
  const box = canvas.value!.getBoundingClientRect();
  x.value = Math.max(0, Math.min(size, ((e.clientX - box.left) * size) / box.width));
  y.value = Math.max(0, Math.min(size, ((e.clientY - box.top) * size) / box.height));
  hover.value = true;
}
function down(e: PointerEvent) {
  if (e.button !== 0 || held !== null || !shown.value) return;
  canvas.value!.setPointerCapture(e.pointerId);
  held = e.pointerId;
  point(e);
  remember();
  mutate(x.value, y.value, x.value, y.value);
}
function move(e: PointerEvent) {
  if (held !== null && e.pointerId !== held) return;
  const a = x.value,
    b = y.value;
  point(e);
  if (held === e.pointerId) mutate(a, b, x.value, y.value);
}
function release(e: PointerEvent) {
  if (held === e.pointerId) held = null;
}
function arrows(e: KeyboardEvent) {
  if (!shown.value) return;
  if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    e.stopPropagation();
    remember();
    mutate(x.value, y.value, x.value, y.value);
    return;
  }
  if (!e.key.startsWith("Arrow")) return;
  e.preventDefault();
  e.stopPropagation();
  hover.value = true;
  const delta = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1;
  const coord = e.key === "ArrowLeft" || e.key === "ArrowRight" ? x : y;
  coord.value = Math.min(size - 0.5, Math.max(0.5, coord.value + delta));
}
function apply() {
  if (!pixels.value || !hint.value || invalid.value) return;
  emit("apply", {
    source: hint.value.source,
    mask: btoa(String.fromCharCode(...pixels.value)),
    ...(gaps.value ? { reviewedGaps: gaps.value.count } : {}),
  });
}
onMounted(async () => {
  try {
    // A 3D preview may seed the editor. It is provisional until Apply.
    const current = props.seed || props.photo.selection;
    hint.value = current
      ? { ...current, status: "reviewed", boxes: [] }
      : await api<Proposal>(
          "isolate",
          { ...props.context, image: { dataUrl: props.photo.dataUrl } },
          controller.signal,
        );
    if (hint.value?.mask) {
      pixels.value = Uint8Array.from(atob(hint.value.mask), (c) => c.charCodeAt(0));
      if (!current) proposal.value = pixels.value;
      await nextTick();
      draw();
    }
  } catch (e) {
    if (!controller.signal.aborted) error.value = failure(e);
  }
});
onBeforeUnmount(() => controller.abort());
</script>
<template>
  <section class="pd-signal pd-outline" @keydown.esc.stop="emit('cancel')" :aria-label="tr('Review outline')">
    <div class="pd-header-row">
      <b>{{ tr(pixels ? "Review the outline" : "Find a subject") }}</b>
      <button type="button" class="pd-link" @click="emit('cancel')">
        {{ tr(batch ? "Back" : "Cancel") }}
      </button>
    </div>
    <div class="pd-image-field">
      <div class="pd-main-image">
        <div class="pd-img-bound" :style="{ '--ratio': aspect }">
          <img :src="photo.dataUrl" :alt="photo.name" @load="loaded" draggable="false" />
          <template v-if="pixels">
            <canvas
              ref="canvas"
              :width="size"
              :height="size"
              class="pd-mask"
              :class="{ uncovered: !shown }"
              tabindex="0"
              :aria-label="tr('Outline brush. Use arrows to move, then Space to paint.')"
              @pointerdown="down"
              @pointermove="move"
              @pointerup="release"
              @lostpointercapture="release"
              @pointerleave="hover = false"
              @keydown="arrows"
            />
            <span
              v-for="({ box }, i) in shown ? cutouts : []"
              :key="'gap' + i"
              class="pd-detected-gap"
              :style="{
                left: box[0] * 100 + '%',
                top: box[1] * 100 + '%',
                width: box[2] * 100 + '%',
                height: box[3] * 100 + '%',
              }"
              ><b v-if="cutouts.length > 1">{{ i + 1 }}</b></span
            >
            <span
              v-if="shown && hover"
              class="pd-brush"
              :style="{
                left: (x * 100) / size + '%',
                top: (y * 100) / size + '%',
                width: (radius * 200) / size + '%',
                height: (radius * 200) / size + '%',
              }"
            />
          </template>
          <button
            v-for="(box, i) in batch ? [] : hint?.boxes"
            type="button"
            :key="i"
            class="pd-choice"
            :aria-label="tr('Focus on subject') + ' ' + (i + 1)"
            :style="{
              left: box[0] * 100 + '%',
              top: box[1] * 100 + '%',
              width: box[2] * 100 + '%',
              height: box[3] * 100 + '%',
            }"
            @click="emit('crop', box)"
          >
            <b>{{ i + 1 }}</b>
          </button>
        </div>
      </div>
      <div v-if="!hint && !error" class="pd-scanner" aria-hidden="true" />
    </div>
    <template v-if="pixels">
      <div class="pd-tools">
        <button
          type="button"
          class="pd-spot"
          :aria-pressed="shown && tool === 'erase'"
          @click="
            shown = true;
            tool = 'erase';
          "
        >
          {{ tr("Erase") }}
        </button>
        <button
          type="button"
          class="pd-spot"
          :aria-pressed="shown && tool === 'add'"
          @click="
            shown = true;
            tool = 'add';
          "
        >
          {{ tr("Add") }}
        </button>
        <label class="pd-hint"
          >{{ tr("Size") }}<input type="range" min="1" max="8" v-model.number="radius"
        /></label>
        <button type="button" class="btn" @click="undo" :disabled="!history.length">
          <Icon name="undo" />{{ tr("Undo") }}
        </button>
      </div>
      <div v-if="variants.length > 1" class="pd-traces" :aria-label="tr('Compare edges')">
        <span>{{ tr("Compare edges") }}</span>
        <button type="button" class="pd-spot" v-for="(v, i) in variants" :key="v.cut" @click="tryCut(v.cut)">
          {{ tr(i === 0 ? "Fuller" : i === variants.length - 1 ? "Tighter" : "Middle") }} ·
          {{ v.boxes.length }} {{ tr(v.boxes.length === 1 ? "gap" : "gaps") }}
        </button>
      </div>
      <div class="pd-review-count" aria-live="polite">
        <strong v-if="gaps">{{ tr("Visible gaps") }} · {{ gaps.count }}</strong>
        <template v-if="cutouts.length">
          <button type="button" class="pd-link" v-for="(_, i) in cutouts" :key="i" @click="fillGap(i)">
            {{ tr("Fill gap") }} {{ cutouts.length > 1 ? i + 1 : "" }}
          </button>
        </template>
        <span>{{
          tr(
            gaps?.count
              ? "Amber marks possible gaps. Fill any that are shadows or markings."
              : "Check thin edges and any gaps the outline filled in.",
          )
        }}</span>
      </div>
      <p v-if="seed" class="pd-hint">
        {{ tr("Started from the 3D preview. Use outline compares your edit on this Companion host.") }}
      </p>
      <p class="pd-hint">
        {{ tr("Confirm only the shape visible in this photo. Another angle may show a different opening.") }}
      </p>
      <p role="alert" class="pd-error" v-if="invalid">{{ invalid }}</p>
      <div class="pd-header-row">
        <button type="button" class="pd-link" @click="shown = !shown">
          {{ tr(shown ? "Show photo" : "Show outline") }}
        </button>
        <button type="button" class="btn primary" @click="apply" :disabled="!!invalid">
          {{ tr(next ? "Use & continue" : "Use outline") }}
        </button>
      </div>
    </template>
    <template v-else>
      <p class="pd-hint" role="status">
        {{ error || (hint ? note : tr("Finding a subject on this host…")) }}
      </p>
      <div class="pd-actions" v-if="!batch && (hint || error)">
        <button
          type="button"
          v-for="(_, i) in hint?.boxes"
          :key="i"
          class="btn"
          @click="emit('crop', hint?.boxes[i])"
        >
          {{ tr("Subject") }} {{ i + 1 }}
        </button>
        <button type="button" class="pd-link" @click="emit('crop')">{{ tr("Choose a detail") }}</button>
      </div>
    </template>
  </section>
</template>
<style scoped>
.pd-review-count {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
  font-size: 13px;
  line-height: 1.5;
}
.pd-traces {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 12px;
}
.pd-detected-gap b {
  position: absolute;
  right: -2px;
  bottom: 100%;
  padding: 0 4px;
  line-height: 16px;
  color: #402f11;
  background: #ffbd4f;
  border-radius: 3px 3px 0 0;
  font-size: 11px;
}
.pd-detected-gap {
  position: absolute;
  pointer-events: none;
  border: 2px solid #ffbd4f;
  box-shadow:
    0 0 0 1px #2f1d065e,
    inset 0 0 0 1px #2f1d066e;
  border-radius: 3px;
}
.pd-outline {
  gap: 12px;
}
.pd-outline input {
  vertical-align: middle;
  width: 68px;
  accent-color: var(--cyan);
  margin-left: 6px;
}
.pd-choice,
.pd-brush,
.pd-mask {
  position: absolute;
}
.pd-mask {
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: crosshair;
  outline-offset: -3px;
}
.pd-mask.uncovered {
  opacity: 0;
  pointer-events: none;
}
.pd-brush {
  border-radius: 50%;
  border: 1px solid white;
  box-shadow: 0 0 0 1px #001522cc;
  pointer-events: none;
  transform: translate(-50%, -50%);
}
.pd-outline button.pd-choice {
  box-shadow:
    inset 0 0 0 1px #153c4266,
    0 0 0 1px #08142666;
  border: 2px solid #59ffe1;
  background: #33e2ca21;
  border-radius: 7px;
  cursor: pointer;
  display: flex;
  align-items: flex-start;
  padding: 0;
}
.pd-outline .pd-choice:hover,
.pd-outline .pd-choice:focus-visible {
  background: #33e2ca55;
}
.pd-choice b {
  background: #59ffe1;
  color: #062730;
  font: 600 13px/22px system-ui;
  width: 22px;
  min-width: 22px;
  border-radius: 0 0 6px 0;
}
</style>
