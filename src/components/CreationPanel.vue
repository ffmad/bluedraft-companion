<template>
  <section class="creation-panel" :aria-label="tr('Creation')">
    <header class="build-summary">
      <div>
        <span><StudioIcon name="clock" :size="16" />{{ tr("Total elapsed") }}</span>
        <strong>{{ clock(total, estimated) }}</strong>
      </div>
      <button
        class="btn primary"
        @click="
          view = 'Timeline';
          emit('replay');
        "
        :disabled="
          !project.glbs.length &&
          !project.blueprint &&
          !project.refs.length &&
          !project.traces?.length &&
          !project.diffs.some((d) => d.overlayUrl) &&
          !project.renders?.length &&
          !project.decals?.length
        "
      >
        <StudioIcon :name="playing ? 'pause' : 'film'" :size="17" />{{ tr(playing ? "Stop" : "Replay") }}
      </button>
    </header>
    <nav class="build-tabs" :aria-label="tr('Build history')">
      <button
        v-for="tab in tabs"
        :key="tab.label"
        :class="{ chosen: view === tab.label }"
        :aria-pressed="view === tab.label"
        @click="view = tab.label"
      >
        <StudioIcon :name="tab.icon" :size="16" />{{ tr(tab.label) }}
        <small v-if="tab.count != null">{{ tab.count }}</small>
      </button>
    </nav>
    <div ref="scroller" class="build-scroll" :key="view">
      <template v-if="view === 'Timeline'">
        <div class="build-transport">
          <button
            class="icon-action"
            :title="tr('Previous stage')"
            :disabled="!previous"
            @click="previous && emit('stage', previous.id)"
          >
            <StudioIcon name="chevron-left" />
          </button>
          <div class="build-now">
            <small>{{ tr("Stage") }} {{ current?.id ?? "—" }} / {{ pipeline.stages.length }}</small>
            <b>{{ current ? tr(current.label) : tr("Draft") }}</b>
          </div>
          <button
            class="icon-action"
            :title="tr('Next stage')"
            :disabled="!next"
            @click="next && emit('stage', next.id)"
          >
            <StudioIcon name="chevron-right" />
          </button>
        </div>
        <div v-if="pipeline.active && pipeline.message" class="current-log">{{ pipeline.message }}</div>
        <button
          v-for="s in pipeline.stages"
          :key="s.id"
          class="build-row"
          :data-stage-id="s.id"
          :class="[s.state, { selected: current?.id === s.id }]"
          :aria-pressed="current?.id === s.id"
          :disabled="!usableStage(s)"
          @click="emit('stage', s.id)"
        >
          <span class="stage-glyph"><StudioIcon :name="stageIcons[s.key] || 'circle'" :size="18" /></span>
          <span class="step-name"
            ><b>{{ s.id }} · {{ tr(s.label) }}</b
            ><small>{{ stageDetail(s.detail) }}</small></span
          >
          <span class="run-length"
            >{{ clock(duration(s, now), s.estimated ?? estimated) }}
            <StudioIcon
              :name="
                s.state === 'done'
                  ? 'check-circle'
                  : s.state === 'error'
                    ? 'alert'
                    : s.state === 'running'
                      ? 'activity'
                      : 'clock'
              "
              :size="14"
          /></span>
          <i class="duration-track"><i :style="{ width: bar(s) + '%' }" /></i>
        </button>
        <div class="build-notes">
          <span v-if="project.subParts?.length"
            >{{ tr("Subassemblies") }} · {{ project.subParts.filter((s) => s.hasGlb).length }}/{{
              project.subParts.length
            }}</span
          >
          <span
            v-if="
              stage > 2 &&
              !playing &&
              !stageAsset(stage, project.glbs) &&
              !(stage === 4 && project.diffs.some((d) => d.overlayUrl))
            "
            >{{ tr("No snapshot") }} · {{ tr("Stage") }} {{ stage }}</span
          >
          <span v-if="estimated || pipeline.stages.some((s) => s.estimated)">≈ {{ tr("Estimated from files") }}</span>
          <span v-if="pipeline.stages.some((s) => clock(duration(s, now), s.estimated ?? estimated) === '—')"
            >— {{ tr("No recorded time") }}</span
          >
        </div>
        <button v-if="current?.id === 2 && project.blueprint" class="btn full" @click="emit('inspect', 'blueprint')">
          <StudioIcon name="blueprint" :size="17" />{{ tr("Blueprint") }}
        </button>
        <button
          v-if="current?.id === 4 || current?.id === 7"
          class="btn full"
          @click="emit('inspect', current.id === 4 && project.diffs.length ? 'diffs' : 'verify')"
        >
          <StudioIcon name="shield" :size="17" />{{
            tr(current.id === 4 && project.diffs.length ? "Compare" : "Verify")
          }}
        </button>
        <article v-if="selectedEvent" class="excerpt">
          <small
            ><StudioIcon name="activity" :size="14" /> {{ tr("Stage") }} {{ selectedEvent.stage }} ·
            {{ stamp(selectedEvent.time) }}</small
          >
          <p>{{ selectedEvent.message || selectedEvent.phase }}</p>
        </article>
      </template>
      <template v-else-if="view === 'Model files'">
        <p v-if="!files.length">{{ tr("No model files") }}</p>
        <button
          v-for="file in files"
          :key="file.url"
          class="build-row file"
          :aria-pressed="activeUrl === file.url && !isBoard"
          :class="{ selected: activeUrl === file.url && !isBoard }"
          @click="emit('version', file.url)"
        >
          <span class="stage-glyph"><StudioIcon name="cube" :size="18" /></span>
          <span class="step-name"
            ><b>{{ file.name }}</b
            ><small>{{ stamp(file.mtimeMs) }} · {{ numberLabel(file.sizeKb) }} KB</small></span
          >
          <StudioIcon :name="activeUrl === file.url && !isBoard ? 'eye' : 'chevron-right'" :size="17" />
        </button>
        <button class="btn full" v-if="project.glbs.some((f) => f.name.startsWith('sub/'))" @click="emit('parts')">
          <StudioIcon name="layers" :size="17" />{{ tr("Files & subassemblies") }}
        </button>
      </template>
      <template v-else>
        <p v-if="!pipeline.events.length">{{ tr("No recorded events") }}</p>
        <button
          v-for="(event, i) in recent"
          :key="i"
          class="log-entry"
          @click="jump(event)"
          :disabled="!pipeline.stages.some((s) => s.id === event.stage && usableStage(s))"
        >
          <small
            ><StudioIcon name="activity" :size="15" /> {{ tr("Stage") }} {{ event.stage }} · {{ tr(event.status) }}
            <time>{{ stamp(event.time) }}</time></small
          >
          <span>{{ event.message || event.phase }}</span>
        </button>
      </template>
    </div>
    <footer class="build-foot">
      <span :title="displayed"><StudioIcon name="eye" :size="16" />{{ displayed }}</span>
      <button
        class="text-action"
        @click="emit('stage', 0)"
        :disabled="!stage && !playing && activeUrl === project.glbs[0]?.url"
      >
        <StudioIcon name="refresh" :size="14" />{{ tr("Latest") }}
      </button>
    </footer>
  </section>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr, locale, numberLabel, stageDetail } from "../i18n";
import { clock, duration, elapsed, versions, usableStage, stageIcons, stageAsset } from "../utils/creation";
import type { ProjectManifest, PipelineStatus, PipelineStageItem, PipelineEvent, InspectorTab } from "../types";
import StudioIcon from "./StudioIcon.vue";
const props = defineProps<{
  project: ProjectManifest;
  pipeline: PipelineStatus;
  stage: number;
  playing: boolean;
  activeUrl?: string;
}>();
const emit = defineEmits<{
  stage: [id: number];
  replay: [];
  version: [url: string];
  parts: [];
  inspect: [tab: InspectorTab];
}>();
const view = ref("Timeline");
const scroller = ref<HTMLElement>();
const chosenEvent = ref<PipelineEvent>();
const now = ref(Date.now());
watch(
  () => props.pipeline.active,
  (active, _, cleanup) => {
    now.value = Date.now();
    if (!active) return;
    const timer = setInterval(() => (now.value = Date.now()), 1000);
    cleanup(() => clearInterval(timer));
  },
  { immediate: true },
);
watch(
  () => props.project.id,
  () => {
    view.value = "Timeline";
    chosenEvent.value = undefined;
  },
);
const isBoard = computed(
  () => [1, 2].includes(props.stage) || (props.stage === 4 && props.project.diffs.some((d) => d.overlayUrl)),
);
const files = computed(() => versions(props.project.glbs));
const tabs = computed(() => [
  { label: "Timeline", icon: "clock" },
  { label: "Model files", icon: "layers", count: files.value.length },
  { label: "Events", icon: "activity", count: props.pipeline.events.length },
]);
const steps = computed(() => props.pipeline.stages.filter(usableStage));
const selectedStage = computed(() => {
  if (props.stage) return props.stage;
  if (props.activeUrl && props.activeUrl !== props.project.glbs[0]?.url) {
    const match = [3, 5, 6].find((id) => stageAsset(id, props.project.glbs)?.url === props.activeUrl);
    if (match) return match;
  }
  return props.pipeline.currentStage;
});
const current = computed(() => steps.value.find((s) => s.id === selectedStage.value) || steps.value.at(-1));
const previous = computed(() => steps.value.filter((s) => s.id < (current.value?.id ?? 0)).at(-1));
const next = computed(() => steps.value.find((s) => s.id > (current.value?.id ?? 0)));
const total = computed(() => elapsed(props.pipeline, now.value));
const estimated = computed(() => props.pipeline.estimated ?? !props.pipeline.events.length);
const recent = computed(() => [...props.pipeline.events].reverse());
const selectedEvent = computed(() =>
  chosenEvent.value?.stage === current.value?.id
    ? chosenEvent.value
    : recent.value.find((e) => e.stage === current.value?.id),
);
watch(
  [() => current.value?.id, view],
  ([id, tab]) => {
    if (chosenEvent.value?.stage !== id || props.playing) chosenEvent.value = undefined;
    if (tab !== "Timeline" || !id) return;
    const sc = scroller.value;
    const row = sc?.querySelector<HTMLElement>('[data-stage-id="' + id + '"]');
    if (!row || !sc) return;
    const bounds = row.getBoundingClientRect(),
      container = sc.getBoundingClientRect();
    const top = container.top + (sc.querySelector(".build-transport")?.clientHeight || 0);
    if (bounds.top < top) sc.scrollTop += bounds.top - top - 5;
    else if (bounds.bottom > container.bottom) sc.scrollTop += bounds.bottom - container.bottom + 6;
  },
  { flush: "post" },
);
const displayed = computed(() => {
  const p = props.project;
  if (props.stage === 1) return tr("Concept & Trace");
  if (props.stage === 2 && p.blueprint) return tr("Blueprint");
  if (props.stage === 4 && p.diffs.some((d) => d.overlayUrl)) return tr("Diff/Geo");
  const file = p.glbs.find((f) => f.url === props.activeUrl)?.name;
  if (props.stage > 0 && !props.playing && !stageAsset(props.stage, p.glbs))
    return [tr("No snapshot"), file].filter(Boolean).join(" · ");
  return file || tr("Draft");
});
function jump(event: PipelineEvent) {
  chosenEvent.value = event;
  emit("stage", event.stage);
  view.value = "Timeline";
}
function stamp(when?: string | number) {
  if (!when || !Number.isFinite(new Date(when).valueOf())) return "—";
  return new Date(when).toLocaleString(locale.value, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
function bar(s: PipelineStageItem) {
  const val = duration(s, now.value);
  return val && total.value ? Math.min(100, Math.max(1, (100 * val) / total.value)) : 0;
}
</script>
<style scoped>
.creation-panel {
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}
.build-summary,
.build-tabs,
.build-summary span,
.build-row,
.build-foot,
.build-foot span,
.build-transport,
.run-length,
.log-entry small,
.excerpt small,
.build-notes {
  display: flex;
  align-items: center;
  gap: 8px;
}
.build-summary,
.build-foot,
.build-transport {
  justify-content: space-between;
}
.build-summary {
  padding: 20px 20px 10px;
}
.build-summary span,
.build-notes,
.build-row small,
.build-now small,
.excerpt small,
.log-entry small,
.build-foot span {
  color: var(--text-muted);
  font-size: 13px;
}
.build-summary strong {
  display: block;
  font: 600 clamp(23px, 7cqw, 32px) var(--font-mono);
  letter-spacing: -0.05em;
  margin-top: 6px;
}
.build-tabs {
  padding: 0 15px;
  gap: 10px;
  border-bottom: 1px solid var(--border-subtle);
  overflow-x: auto;
  scrollbar-width: thin;
  flex-shrink: 0;
}
.build-tabs button,
.build-row,
.log-entry {
  background: none;
  border: 0;
  color: var(--text-main);
  text-align: left;
}
.build-tabs button {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  font-weight: 550;
  color: var(--text-muted);
  font-size: 14px;
  border-bottom: 3px solid transparent;
  white-space: nowrap;
  padding: 0 2px;
}
.build-tabs .chosen {
  color: var(--cyan);
  border-color: var(--cyan);
}
.build-scroll {
  overflow-y: auto;
  min-height: 0;
  flex: 1;
  padding: 12px 14px;
  scrollbar-width: thin;
}
.build-transport {
  padding: 6px 0 10px;
  position: sticky;
  top: -12px;
  z-index: 1;
  background: var(--bg-panel);
}
.build-now {
  display: grid;
  text-align: center;
  gap: 3px;
}
.build-row {
  position: relative;
  width: 100%;
  padding: 10px 9px 13px;
  border-radius: 10px;
  margin: 2px 0;
  gap: 11px;
}
.build-row:hover:not(:disabled),
.log-entry:hover:not(:disabled) {
  background: var(--bg-elev);
}
.build-row.selected {
  background: var(--cyan-soft);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cyan) 22%, transparent);
}
.build-row:disabled,
.build-foot button:disabled {
  opacity: 0.6;
}
.step-name {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
}
.step-name b {
  font-weight: 620;
}
.stage-glyph {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: 8px;
  background: var(--bg-card);
}
.selected .stage-glyph,
.running .stage-glyph,
.running .run-length,
.file svg,
.selected .step-name b,
.excerpt svg,
.log-entry svg {
  color: var(--cyan);
}
.run-length {
  font: 500 13px var(--font-mono);
  white-space: nowrap;
}
.done .run-length svg {
  color: var(--green);
}
.error .run-length {
  color: var(--red);
}
.duration-track {
  position: absolute;
  bottom: 5px;
  height: 3px;
  border-radius: 3px;
  left: 52px;
  right: 10px;
  background: var(--border-subtle);
}
.duration-track i {
  display: block;
  height: 3px;
  background: var(--cyan);
  border-radius: inherit;
}
.build-notes {
  flex-wrap: wrap;
  gap: 5px 12px;
  padding: 10px 6px;
}
.current-log,
.excerpt,
.log-entry {
  display: block;
  font-size: 14px;
  line-height: 1.48;
  border-radius: 9px;
  overflow-wrap: anywhere;
  padding: 12px;
  width: 100%;
}
.excerpt,
.current-log {
  background: var(--bg-elev);
  margin: 8px 0;
}
.excerpt p {
  margin: 6px 0 0;
}
.log-entry {
  border-bottom: 1px solid var(--border-subtle);
}
.log-entry small {
  margin-bottom: 6px;
  flex-wrap: wrap;
}
.log-entry time {
  margin-left: auto;
}
.full {
  width: 100%;
  margin-top: 10px;
}
.build-foot {
  border-top: 1px solid var(--border-subtle);
  padding: 7px 16px;
  min-height: 50px;
}
.build-foot span {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font: 12px var(--font-mono);
}
.build-foot button {
  flex: none;
}
@container (max-width:395px) {
  .build-tabs {
    gap: 7px;
    padding-inline: 10px;
  }
  .build-tabs button {
    font-size: 13px;
  }
}
@container (max-width:350px) {
  .build-tabs svg {
    display: none;
  }
}
</style>
