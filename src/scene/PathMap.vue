<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount, watch, nextTick } from "vue";
import { Box3 } from "three";
import { directed } from "./actions";
import { footprint } from "./pathMap";
import { workspace } from "./context";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import { type CameraPose } from "../../packages/viewer/cameraPath.ts";
import {
  type Handle,
  type Section,
  type Plane,
  pathAt,
  relocate,
  traceCamera,
  mapWindow,
  project,
} from "./pathMap";
import { makeDiagram } from "./diagram";
const s = workspace();
const { stage, reel, pose, playhead, playing, busy, actors } = s;
const canvas = ref<HTMLCanvasElement>(),
  surface = ref<HTMLElement>(),
  section = ref<Section>("top");
const extents = shallowRef(stage.value?.bounds || new Box3());
const dims = ref({ width: 260, height: 203 });
const trace = computed(() => traceCamera(reel.value!));
const locked = shallowRef<Plane>();
const f = computed(
  () =>
    locked.value ??
    mapWindow(extents.value, reel.value!, trace.value, section.value, dims.value.width, dims.value.height, 25),
);
const points = computed(() =>
  trace.value.map((path) =>
    path
      .map((p) =>
        project(f.value, p.point)
          .map((x) => x.toFixed(1))
          .join(","),
      )
      .join(" "),
  ),
);
const handles = computed(() => ({
  eye: project(f.value, pose.value!.camera.eye),
  target: project(f.value, s.trackTarget.value ?? pose.value!.camera.target),
}));
const aim = computed(() => {
  const {
    eye: [x, y],
    target: [u, v],
  } = handles.value;
  return {
    cone: footprint(
      { ...pose.value!.camera, target: s.trackTarget.value ?? pose.value!.camera.target },
      f.value,
      s.ratio.value,
    ),
    collapsed: Math.hypot(v - y, u - x) < 33,
  };
});
const dots = computed(() =>
  reel.value!.shots.map((k, i) => {
    const [x, y] = project(f.value, k.camera.eye);
    return { x, y, id: k.id, i, frame: k.frame };
  }),
);
let raf = 0;
const diagram = makeDiagram();
let signature = "",
  lastUpdate = 0;
const expanded = ref(false),
  active = ref<Handle>("eye");
function schedule() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const a = stage.value,
      el = canvas.value,
      v = pose.value;
    if (!a || !el || !v || s.busy.value || s.preview.value) return;
    const space = f.value;
    const next = JSON.stringify([
      space,
      reel.value?.sources,
      v.objects,
      reel.value?.clips,
      Object.keys(reel.value!.clips).length ? playhead.value : 0,
    ]);
    if (signature === next || (playing.value && performance.now() - lastUpdate < 90)) return;
    a.pose(directed(reel.value!, playhead.value, v.objects), reel.value!.clips, playhead.value);
    diagram.draw(a, el, space);
    signature = next;
    lastUpdate = performance.now();
  });
}
let resize: ResizeObserver | undefined;
onMounted(() => {
  const el = surface.value!;
  resize = new ResizeObserver(() => {
    if (el.clientWidth > 0 && el.clientHeight > 0) dims.value = { width: el.clientWidth, height: el.clientHeight };
  });
  resize.observe(el);
  schedule();
});
watch([pose, f, busy, playing, actors], schedule, { flush: "post" });
watch(actors, () => {
  if (stage.value) extents.value = stage.value.bounds;
});
onBeforeUnmount(() => {
  end();
  resize?.disconnect();
  cancelAnimationFrame(raf);
  diagram.dispose();
});
const handlesShown: Handle[] = ["target", "eye"];
let drag: { id: number; x: number; y: number; source: CameraPose; handle: Handle; moved: boolean } | undefined;
function pointer(e: PointerEvent, handle?: Handle) {
  if (!pose.value || busy.value || drag || e.button !== 0) return;
  const box = surface.value!.getBoundingClientRect();
  const x = e.clientX - box.left,
    y = e.clientY - box.top;
  if (!handle) {
    const hit = pathAt(f.value, trace.value, [x, y], 13);
    if (hit != null) s.seek(hit);
    return;
  }
  active.value = handle;
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  s.beginCamera();
  locked.value = f.value;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, source: pose.value.camera, handle, moved: false };
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId || !pose.value) return;
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  if (Math.hypot(dx, dy) < 2 && !drag.moved) return;
  drag.moved = true;
  s.setCamera(relocate(drag.source, f.value, drag.handle, dx, dy, e.shiftKey));
}
function end(e?: PointerEvent) {
  if (!drag || (e && e.pointerId !== drag.id)) return;
  drag = undefined;
  locked.value = undefined;
  s.endCamera();
}
function nudge(e: KeyboardEvent, handle: Handle) {
  const arrows: Record<string, [number, number]> = {
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
  };
  if (!arrows[e.key] || !pose.value) return;
  e.preventDefault();
  e.stopPropagation();
  const [x, y] = arrows[e.key],
    stride = e.shiftKey ? 6 : 1;
  s.cameraTo(relocate(pose.value.camera, f.value, handle, x * stride, y * stride), "map-" + handle);
}
function toggleSize() {
  expanded.value = !expanded.value;
  nextTick(() => surface.value?.scrollIntoView({ block: "nearest" }));
}
</script>
<template>
  <section v-if="pose && reel" class="path-tool" :class="{ expanded }">
    <div class="path-title">
      <h3>{{ tr("Camera path") }}</h3>
      <div class="path-tools">
        <button
          type="button"
          v-for="p in ['top', 'front'] as const"
          :key="p"
          :aria-pressed="p === section"
          :data-plane="p"
          @click="section = p"
        >
          {{ tr(p === "top" ? "Top" : "Front") }}
        </button>
      </div>
      <button
        type="button"
        class="path-zoom"
        :aria-pressed="expanded"
        :title="tr('Enlarge path')"
        :aria-label="tr('Enlarge path')"
        @click="toggleSize"
      >
        <Icon :name="expanded ? 'x' : 'maximize'" :size="15" />
      </button>
    </div>
    <div class="path-surface" ref="surface" @pointerdown="pointer($event)" :class="{ 'is-dragging': locked }">
      <canvas ref="canvas" aria-hidden="true" />
      <svg
        class="path-overlay"
        :viewBox="`0 0 ${f.width} ${f.height}`"
        width="100%"
        height="100%"
        aria-hidden="true"
      >
        <polygon :points="aim.cone" fill="#59adff" opacity=".12" />
        <line
          :x1="handles.eye[0]"
          :y1="handles.eye[1]"
          :x2="handles.target[0]"
          :y2="handles.target[1]"
          stroke="#ffd49b"
          stroke-dasharray="4,4"
        />
        <g v-for="(path, i) in points" :key="i">
          <template v-if="path">
            <polyline :points="path" fill="none" stroke="#0d1f38" stroke-width="5" stroke-linecap="round" />
            <polyline :points="path" fill="none" stroke="#67adff" stroke-width="2" stroke-linecap="round" />
          </template>
        </g>
      </svg>
      <button
        type="button"
        v-for="k in dots"
        :key="k.id"
        class="path-key"
        :style="{ left: k.x + 'px', top: k.y + 'px' }"
        :aria-label="tr('Shot') + ' ' + (k.i + 1)"
        :title="tr('Shot') + ' ' + (k.i + 1)"
        :tabindex="dots.length > 9 ? -1 : 0"
        @pointerdown.stop
        @click="s.goShot(k.i)"
      >
        <span>{{ dots.length > 9 ? "" : k.i + 1 }}</span>
      </button>
      <button
        v-for="h in handlesShown"
        :key="h"
        type="button"
        class="path-pin"
        :class="[h, { fore: active === h }]"
        :data-grip="h"
        :disabled="h === 'target' && !!reel.track"
        :style="{ left: handles[h][0] + 'px', top: handles[h][1] + 'px' }"
        :aria-label="tr(h === 'eye' ? 'Move camera' : 'Move aim point')"
        :title="tr(h === 'eye' ? 'Move camera' : 'Move aim point')"
        @focus="active = h"
        @keydown="nudge($event, h)"
        @pointerdown.stop="pointer($event, h)"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="end"
        @lostpointercapture="end"
      >
        <span><Icon :name="h === 'eye' ? 'camera' : 'focus'" :size="16" /></span>
      </button>
    </div>
    <p v-if="reel.track">{{ tr("The camera follows the selected surface.") }}</p>
    <div v-else-if="aim.collapsed" class="path-tools overlap">
      <button v-for="h in handlesShown" :key="h" type="button" :aria-pressed="active === h" @click="active = h">
        {{ tr(h === "eye" ? "Camera" : "Aim point") }}
      </button>
    </div>
    <p v-else>{{ tr("Drag the camera or target. Tap the path to scrub.") }}</p>
  </section>
</template>
<style scoped>
.path-tool {
  display: grid;
  gap: 9px;
  min-width: 0;
}
.path-title,
.path-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}
.path-title h3 {
  flex: 1;
}
.path-tools {
  background: #090c10;
  border-radius: 8px;
  padding: 3px;
  gap: 0;
}
.path-tools button,
.path-title button.path-zoom {
  min-height: 30px;
  background: transparent;
  border: 0;
  font-size: 12px;
  border-radius: 6px;
  padding: 0 8px;
  color: #aab4c6;
}
.path-tools button[aria-pressed="true"],
.path-tools button:hover,
.path-title button.path-zoom:hover {
  background: #353c47;
  color: white;
}
.path-surface {
  position: relative;
  isolation: isolate;
  height: clamp(186px, 22dvh, 265px);
  outline: 1px solid #c4e0ff1c;
  border-radius: 11px;
  overflow: hidden;
  touch-action: none;
  cursor: crosshair;
  background:
    radial-gradient(rgba(143, 177, 222, 0.22) 0.83px, transparent 0.97px) center / 15px 15px,
    #0a0d13;
}
.path-surface canvas,
.path-overlay {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.path-surface button {
  position: absolute;
  transform: translate(-50%, -50%);
  background: transparent;
  border: 0;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 0;
  border-radius: 100%;
}
.path-surface .path-key {
  width: 24px;
  height: 24px;
}
.path-surface .path-key span {
  display: grid;
  place-items: center;
  font-size: 10px;
  font-weight: 650;
  min-width: 7px;
  min-height: 7px;
  width: 16px;
  height: 16px;
  background: #152c4e;
  color: #e4f0ff;
  border-radius: 50%;
  border: 1px solid #7db9fb;
}
.path-surface .path-key span:empty {
  width: 7px;
  height: 7px;
}
.path-surface .path-key:hover span {
  background: white;
  color: #21508d;
}
.path-surface .path-pin {
  width: 37px;
  height: 37px;
  z-index: 2;
  cursor: grab;
}
.path-pin span {
  border-radius: 50%;
  box-shadow:
    0 1px 6px #0008,
    0 0 0 2px #111521;
  width: 25px;
  height: 25px;
  display: grid;
  place-items: center;
  color: #040b17;
  background: #6dbdff;
}
.path-pin.target span {
  background: #ffb558;
}
.path-pin:hover span,
.path-pin:focus-visible span {
  transform: scale(1.13);
}
.path-pin.fore {
  z-index: 3;
}
.is-dragging .path-pin {
  cursor: grabbing;
}
.path-tools.overlap {
  justify-content: center;
}
@media (min-width: 1000px) {
  :global(.director .dir-panel:has(.path-tool.expanded)) {
    width: clamp(420px, 40vw, 680px);
  }
  .expanded .path-surface {
    height: clamp(280px, 42dvh, 485px);
  }
}
@media (max-width: 999px) {
  .path-title button.path-zoom {
    display: none;
  }
}
@media (max-width: 650px), (max-height: 575px) {
  .path-surface {
    height: clamp(130px, 17.9dvh, 178px);
  }
  .path-tool {
    gap: 7px;
  }
}
</style>
