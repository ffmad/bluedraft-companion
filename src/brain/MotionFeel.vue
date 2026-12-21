<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import type { Preview } from "./motionPreview";

const props = defineProps<{ motion: Preview }>();
const view = computed(() => props.motion.reading);
const swing = computed(() => view.value?.mechanism.domain === "swing");
const choosing = ref(false),
  choices = ref<HTMLElement>();
watch(
  choosing,
  (visible) => {
    if (visible) choices.value?.scrollIntoView({ block: "nearest", behavior: "instant" });
  },
  { flush: "post" },
);
watch(
  () => view.value?.version,
  () => {
    choosing.value = false;
  },
);
const provenance = computed(() => {
  const v = view.value;
  if (!v) return "";
  if (v.owned)
    return tr(v.basis === "personal" ? "Personal motion" : v.basis === "project" ? "Project motion" : "Saved here");
  if (v.basis === "video") return tr("From your video");
  if (v.basis === "project" || v.basis === "personal")
    return tr(v.basis === "project" ? "From this project" : "From another project");
  if (v.basis === "measured") return tr("From measurements");
  return tr(swing.value ? "Free swing" : "Free slide");
});
const evidence = computed(() => {
  const r = view.value;
  const { fraction, correction, gesture } = props.motion.draft;
  if (!r) return "";
  const parts: string[] = [];
  if (r.fromVideo)
    parts.push(
      r.cycles ? r.cycles + " " + tr("cycles in video") : r.params.seconds.toFixed(1) + " " + tr("s in video"),
    );
  if (gesture) parts.push(tr("Pull") + " " + Math.round(Math.abs(fraction) * 100) + "%");
  if (correction) parts.push(tr(correction > 0 ? "Quicker stop" : "Longer glide") + " ×" + Math.abs(correction));
  return parts.join(" · ") || tr("Move the part to show its travel");
});
const canSave = computed(() => {
  const v = view.value;
  return (
    (v && !v.owned && v.basis === "video") ||
    (v &&
      props.motion.editing &&
      (props.motion.draft.gesture || props.motion.draft.correction !== 0 || v.basis === "video"))
  );
});
const lines = computed(() => {
  const r = view.value;
  if (!r) return ["", ""];
  const times = Array.from({ length: 151 }, (_, i) => (i * props.motion.duration) / 150);
  const m = r.mechanism;
  return [true, false].map((baseline) =>
    props.motion
      .sample(times, baseline)
      .map((n, i) => {
        const y = ((n - m.rest) / m.max) * m.direction;
        return (i ? "L" : "M") + 2 * i + " " + (swing.value ? 23 - 20 * y : 42 - 37 * y).toFixed(2);
      })
      .join(""),
  );
});
</script>

<template>
  <section class="feel" v-if="view" aria-label="Movement preview" :data-motion="view.basis">
    <header>
      <div>
        <strong>{{ provenance }}</strong
        ><small>{{ evidence }}</small>
      </div>
      <button
        type="button"
        class="play"
        :aria-pressed="!!motion.running"
        :disabled="motion.pending"
        @click="motion.running ? motion.stop() : motion.play()"
      >
        <Icon :name="motion.running ? 'pause' : 'play'" :size="13" />
        {{ tr(motion.running ? "Stop" : swing ? "Try swing" : "Try slide") }}
      </button>
    </header>
    <svg v-if="!choosing" viewBox="0 0 300 46" preserveAspectRatio="none" aria-hidden="true">
      <path class="rest" :d="swing ? 'M0 23H300' : 'M0 42H300'" />
      <path class="reference" :d="lines[0]" />
      <path class="response" :d="lines[1]" />
      <path v-if="motion.running" class="cursor" :d="'M' + motion.progress * 300 + ' 0v46'" />
    </svg>
    <div class="tools" v-if="!choosing">
      <button :disabled="motion.pending || motion.draft.correction >= 3" @click="motion.adjust('sooner')">
        {{ tr("Settle sooner") }}
      </button>
      <button :disabled="motion.pending || motion.draft.correction <= -3" @click="motion.adjust('longer')">
        {{ tr("Keep moving") }}
      </button>
      <button
        class="text"
        v-if="motion.active"
        :disabled="motion.pending"
        @click="motion.play(true)"
        :aria-pressed="motion.running === 'standard'"
      >
        {{ tr("Compare") }}
      </button>
    </div>
    <div class="actions">
      <button
        v-if="motion.editing && !choosing"
        class="text"
        :disabled="motion.pending"
        @click="
          motion.reset();
          choosing = false;
        "
      >
        {{ tr("Undo") }}
      </button>
      <button
        v-if="canSave"
        class="text accent"
        :disabled="motion.pending"
        :aria-expanded="choosing"
        @click="choosing = !choosing"
      >
        {{ tr(choosing ? "Cancel" : "Remember…") }}
      </button>
      <button v-else-if="view.canForget" class="text" :disabled="motion.pending" @click="motion.commit('forget')">
        {{ tr(view.basis === "ignored" ? "Use memory again" : "Forget movement") }}
      </button>
      <button
        v-if="view.canDismiss && !motion.editing"
        class="text"
        :disabled="motion.pending"
        @click="motion.commit('dismiss')"
      >
        {{ tr("Use standard") }}
      </button>
    </div>
    <div ref="choices" class="choose" v-if="choosing && canSave">
      <p>{{ tr("Where should similar parts use this movement? Settings stay on this computer.") }}</p>
      <p v-if="view.fromVideo && !view.canRemoveVideo">
        {{ tr("This uses a linked video estimate. Forgetting the original will also stop this version.") }}
      </p>
      <div class="tools">
        <button :disabled="motion.pending" @click="motion.commit('local')">{{ tr("This model") }}</button>
        <button :disabled="motion.pending" @click="motion.commit('project')">{{ tr("This project") }}</button>
        <button v-if="!view.projectBound" :disabled="motion.pending" @click="motion.commit('personal')">
          {{ tr("My projects") }}
        </button>
      </div>
    </div>
    <button
      v-if="!choosing && view.canExport && motion.active"
      class="download"
      :aria-label="tr('Download animated copy')"
      :title="tr('Download animated copy')"
      :disabled="motion.pending"
      @click="motion.download()"
    >
      <Icon name="download" :size="15" /> {{ tr("Download animated copy") }}
    </button>
    <p role="status" v-if="motion.message">{{ tr(motion.message) }}</p>
    <details v-if="!choosing">
      <summary>{{ tr("About this preview") }}</summary>
      <p>
        {{
          tr(
            "Solid shows your movement. Dashes show the standard response to the same pull. An animated copy puts this movement first and keeps your original animation. The project stays unchanged.",
          )
        }}
      </p>
      <p v-if="view.fromVideo">
        {{
          tr(
            swing
              ? "Settling was estimated from a single clip. The shape and speed of this model may differ."
              : "The clip gives the slide its timing. The joint sets travel. Friction was not measured.",
          )
        }}
      </p>
      <p v-if="view.sourceGesture && !view.owned">
        {{ tr("The pull came from a saved demonstration on a similar part.") }}
      </p>
      <button
        v-if="view.canRemoveVideo"
        class="text"
        :disabled="motion.pending"
        @click="motion.commit('remove-video')"
      >
        {{ tr("Forget video motion and linked preference") }}
      </button>
    </details>
  </section>
</template>

<style scoped>
.feel {
  border-bottom: 1px solid var(--border-subtle);
  padding: 12px 14px 10px;
  min-width: 0;
  background: linear-gradient(154deg, color-mix(in srgb, var(--cyan) 8%, var(--bg-panel)), var(--bg-panel) 74%);
  color: var(--text-main);
  font-size: 13px;
  line-height: 1.3;
}
header,
.tools,
.actions,
button {
  display: flex;
  align-items: center;
  gap: 6px;
}
header,
.actions {
  justify-content: space-between;
}
header strong {
  display: block;
  font-weight: 650;
  font-size: 14px;
}
small,
details,
p {
  font-size: 12px;
  color: var(--text-muted);
}
small {
  display: block;
  margin-top: 2px;
}
button {
  border: 0;
  background: var(--bg-elev);
  border-radius: 11px;
  min-height: 36px;
  font: inherit;
  font-size: 12px;
  letter-spacing: -0.01em;
  font-weight: 570;
  justify-content: center;
  color: inherit;
  padding: 5px 8px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
.play {
  color: white;
  background: #2458d9;
  padding: 6px 12px;
  flex: none;
}
.tools button {
  flex: auto;
}
.tools {
  flex-wrap: wrap;
}
button.download {
  width: 100%;
  margin: 4px 0;
}
@media (max-width: 840px) {
  .feel {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    padding: 8px 10px;
  }
  .feel header,
  .feel .tools,
  .feel details,
  .feel p,
  .feel .choose {
    width: 100%;
  }
  .feel > svg {
    margin: 2px auto;
  }
  .feel .actions {
    gap: 9px;
  }
  .feel button.download {
    width: auto;
    font-size: 0;
    padding-inline: 12px;
    margin: 0 0 0 auto;
  }
}
button.text {
  background: transparent;
  padding-inline: 2px;
}
.text.accent,
.text[aria-pressed="true"] {
  color: var(--cyan);
}
button:hover {
  box-shadow: inset 0 0 0 1px var(--cyan);
}
.actions {
  justify-content: flex-start;
  gap: 14px;
  flex-wrap: wrap;
}
p {
  margin: 4px 0 8px;
  line-height: 1.45;
}
summary {
  padding: 5px 0;
  cursor: pointer;
}
.feel > svg {
  margin: 8px 0;
  width: 100%;
  height: 42px;
  overflow: visible;
  display: block;
}
path {
  stroke: var(--text-muted);
  stroke-width: 1.7;
  vector-effect: non-scaling-stroke;
  fill: none;
  stroke-linejoin: round;
}
path.response {
  stroke: var(--cyan);
  stroke-width: 2.2;
}
path.reference {
  stroke-dasharray: 3 4;
  opacity: 0.7;
}
path.rest {
  opacity: 0.23;
  stroke-width: 1;
}
path.cursor {
  stroke: var(--text-main);
}
@media (pointer: coarse) {
  button {
    min-height: 42px;
  }
  summary {
    min-height: 32px;
  }
  .feel > svg {
    height: 32px;
  }
}
</style>
