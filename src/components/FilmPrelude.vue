<template>
  <div class="prelude">
    <canvas ref="paper" class="study" aria-hidden="true" />
    <canvas ref="hardware" class="study" aria-hidden="true" />
    <div class="state">
      <div class="running" v-if="job.stage === 'complete'"><b aria-hidden="true">✓</b>{{ tr("Model verified") }}</div>
      <div class="running" v-else>
        <i />{{ tr("Local build") }}<time>{{ elapsed }} s</time>
      </div>
      <strong role="status">{{ tr(label) }}</strong>
      <span>{{ tr("From a saved blueprint") }}</span>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from "vue";
import { machineStudy } from "../creation/study";
import { draftingModel, drawStudy } from "../creation/draft";
import { tr } from "../i18n";
import type { LiveStatus } from "../creation/live";
const props = defineProps<{ job: LiveStatus }>();
import { statusLabels as labels } from "../creation/journal";
const label = computed(() => labels[props.job.stage || "unpack"] || labels.unpack);
const start = performance.now();
const now = ref(0);
const elapsed = computed(() => (now.value / 1000).toFixed(2));
const paper = ref<HTMLCanvasElement>();
const hardware = ref<HTMLCanvasElement>();
const lifetime = new AbortController();
let live: Awaited<ReturnType<typeof machineStudy>>;
let requested = false,
  arrived = Infinity;
let frame = 0,
  seen = Infinity,
  baked = Infinity,
  ready = Infinity;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
let model: ReturnType<typeof draftingModel>;
watch(
  [() => props.job, hardware],
  ([job]) => {
    const t = performance.now();
    if (!requested && job.study && hardware.value && !reduced) {
      requested = true;
      void machineStudy(hardware.value, job.study, lifetime.signal)
        .then((study) => {
          if (!study) return;
          if (lifetime.signal.aborted) {
            study.dispose();
            return;
          }
          live = study;
          arrived = performance.now();
        })
        .catch((error) => {
          // The measured drafting projection and build status remain usable.
          if (!lifetime.signal.aborted) console.warn("Raw mesh study unavailable", error);
        });
    }
    if (!model && job.outlines?.length) {
      model = draftingModel(job.outlines);
      seen = t;
    }
    if (["bake", "animate", "verify", "validate", "complete"].includes(job.stage ?? "")) baked = Math.min(baked, t);
    if (["verify", "validate", "complete"].includes(job.stage ?? "")) ready = Math.min(ready, t);
  },
  { immediate: true },
);
onMounted(() => {
  const el = paper.value!;
  const c = el.getContext("2d");
  const tick = (t: number) => {
    frame = requestAnimationFrame(tick);
    if (t - start - now.value >= 32) now.value = t - start;
    if (!c) return;
    const w = el.clientWidth,
      h = el.clientHeight;
    const ratio = Math.min(window.devicePixelRatio, 2);
    if (!w || !h) return;
    if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
      el.width = Math.round(w * ratio);
      el.height = Math.round(h * ratio);
    }
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (reduced) drawStudy(c, model, w, h, 0.7, 0.96, -1, -1);
    else {
      const view = drawStudy(
        c,
        model,
        w,
        h,
        (t - start) / 1000,
        (t - seen) / 1000,
        (t - baked) / 1000,
        (t - ready) / 1000,
        (t - arrived) / 1000,
      );
      if (view) live?.draw(view, w, h, ratio);
    }
  };
  frame = requestAnimationFrame(tick);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  lifetime.abort();
  live?.dispose();
});
</script>
<style scoped>
.prelude {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: radial-gradient(ellipse 70% 84% at 50% 42%, #074766, #001628 65%, #020914);
  pointer-events: none;
}
.prelude:before {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(#a5edff21 1px, transparent 1px), linear-gradient(90deg, #a5edff21 1px, transparent 1px);
  background-position: center;
  background-size: 5vmin 5vmin;
  mask-image: radial-gradient(#000, #0000 74%);
}
.study {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.state {
  position: absolute;
  bottom: 11%;
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 0.55em;
}
.running {
  font:
    600 12px ui-monospace,
    monospace;
  display: flex;
  align-items: center;
  gap: 10px;
  color: #96efff;
}
.running i {
  background: currentColor;
  width: 7px;
  height: 7px;
  border-radius: 100%;
  box-shadow: 0 0 11px;
  animation: glow 1.2s infinite alternate;
}
.running time {
  min-width: 7ch;
  padding-left: 10px;
  border-left: 1px solid #95d4e987;
}
.state strong {
  font-size: clamp(21px, 3.77vmin, 46px);
  font-weight: 540;
  letter-spacing: -0.035em;
}
.state span {
  color: #a7bcd1;
  font-size: 14px;
}
@media (min-height: 625px) {
  .state {
    gap: clamp(10px, 1.36vmin, 18px);
  }
  .running {
    font-size: clamp(13px, 1.78vmin, 22px);
  }
  .state span {
    font-size: clamp(14px, 1.86vmin, 22px);
  }
}
@media (max-aspect-ratio: 1/1) and (min-height: 650px) {
  .state {
    bottom: 15%;
  }
  .state strong {
    font-size: clamp(24px, 4.5vmin, 56px);
  }
  .running {
    font-size: clamp(14px, 2.1vmin, 25px);
  }
  .state span {
    font-size: clamp(15px, 2.2vmin, 27px);
  }
}
@keyframes glow {
  to {
    opacity: 0.35;
  }
}
@media (max-height: 485px) {
  .state {
    bottom: 5%;
    gap: 3px;
  }
  .state span {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .running i {
    animation: none;
  }
}
</style>
