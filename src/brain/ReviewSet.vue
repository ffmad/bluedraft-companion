<script setup lang="ts">
import { computed, ref, nextTick } from "vue";
import { tr } from "../i18n";
import type { Mode, Photo, Scope, Selection, Example } from "./photos";
import Icon from "../components/StudioIcon.vue";
import OutlineReview from "./OutlineReview.vue";

// A draft may contain already-saved exemplars. They keep only the small
// preview and the measured profile. Never infer a new outline from a preview.
const props = defineProps<{ mode: Mode; context: Scope; photos: (Example | Photo)[]; disabled: boolean }>();
const emit = defineEmits<{ apply: [index: number, selection: Selection | undefined] }>();
const dialog = ref<HTMLDialogElement>();
const active = ref(-1);
const rows = computed(() =>
  props.photos.flatMap((row, i) => {
    if (!row.dataUrl || ("id" in row && row.id)) return [];
    const photo: Photo = {
      ...row,
      dataUrl: row.dataUrl,
      name: "name" in row ? row.name : tr("Photo") + " " + (i + 1),
    };
    return [{ index: i, photo }];
  }),
);
const current = computed(() => rows.value.find((r) => r.index === active.value));
const completed = computed(() => rows.value.filter((r) => !!r.photo.selection).length);
const next = computed(
  () =>
    rows.value.find((r) => r.index > active.value && !r.photo.selection) ||
    rows.value.find((r) => r.index !== active.value && !r.photo.selection),
);
async function go(index: number) {
  active.value = index;
  if (!dialog.value?.open) dialog.value?.showModal();
  await nextTick();
  const tab = dialog.value?.querySelector<HTMLElement>('[aria-current="true"]');
  tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (dialog.value) dialog.value.scrollTop = 0;
}
function close() {
  dialog.value?.close();
  active.value = -1;
}
function apply(selection: Selection) {
  const pending = next.value;
  emit("apply", active.value, selection);
  if (pending) void go(pending.index);
  else close();
}
function start() {
  const first = rows.value.find((r) => !r.photo.selection) || rows.value[0];
  if (first && !props.disabled) void go(first.index);
}
</script>
<template>
  <div v-if="mode !== 'appearance' && rows.length" class="pd-review-set">
    <button class="btn pd-review-start" type="button" @click="start" :disabled="disabled">
      <Icon name="sliders" :size="16" />{{ tr("Review outlines") }}
      <span>{{ completed }} / {{ rows.length }}</span>
    </button>
    <small>{{
      tr(
        "Use for busy backgrounds, thin edges or missing gaps. Only accepted outlines change the comparison.",
      )
    }}</small>
    <dialog ref="dialog" class="pd-mask-review" :aria-label="tr('Review outlines')" @cancel.prevent="close">
      <template v-if="current">
        <nav :aria-label="tr('Photos to review')">
          <button
            v-for="row in rows"
            type="button"
            :key="row.index"
            :aria-current="active === row.index"
            @click="go(row.index)"
            :aria-label="
              tr('Photo') +
              ' ' +
              (row.index + 1) +
              (row.photo.selection ? ' · ' + tr('Reviewed outline') : '')
            "
          >
            <img :src="row.photo.dataUrl" alt="" />
            <span>{{ row.index + 1 }}</span>
            <b v-if="row.photo.selection"><Icon name="check" :size="14" /></b>
          </button>
        </nav>
        <OutlineReview
          :photo="current.photo"
          :mode="mode"
          :context="context"
          :key="current.index"
          batch
          :next="!!next"
          @apply="apply"
          @cancel="close"
        />
        <div class="pd-header-row">
          <button
            type="button"
            v-if="current.photo.selection"
            class="pd-link"
            @click="
              emit('apply', active, undefined);
              close();
            "
          >
            {{ tr("Use original outline") }}
          </button>
          <button type="button" v-if="next" class="pd-link" @click="go(next.index)">
            {{ tr("Skip this photo") }}
          </button>
          <span>{{ tr("Reviewed") }} · {{ completed }} / {{ rows.length }}</span>
        </div>
      </template>
    </dialog>
  </div>
</template>
<style scoped>
.pd-review-set {
  display: flex;
  gap: 6px;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
}
.pd-review-set small,
.pd-mask-review > .pd-header-row {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
.pd-review-set .pd-review-start {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pd-review-start span {
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}
.pd-mask-review {
  --photo-h: clamp(170px, 42dvh, 460px);
  width: min(560px, 94vw);
  max-height: 94dvh;
  max-width: 94vw;
  margin: auto;
  padding: 16px;
  border: 1px solid var(--sheet-border);
  color: var(--text-main);
  background: var(--bg-panel);
  box-shadow: 0 16px 60px #0003;
  border-radius: 16px;
  overscroll-behavior: contain;
}
.pd-mask-review[open] {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pd-mask-review:not([open]) {
  display: none;
}
.pd-mask-review::backdrop {
  background: rgb(6 16 28 / 60%);
}
.pd-mask-review > * {
  flex: none;
  min-width: 0;
}
.pd-mask-review nav {
  display: flex;
  gap: 6px;
  overflow: auto;
  padding: 4px;
}
.pd-mask-review nav button {
  position: relative;
  width: 62px;
  height: 50px;
  flex: none;
  padding: 3px;
  cursor: pointer;
  border: 1px solid var(--sheet-border);
  border-radius: 8px;
  color: var(--text-main);
  background: var(--bg-elev);
}
.pd-mask-review nav img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.pd-mask-review nav button[aria-current="true"] {
  border-color: var(--cyan);
  box-shadow: 0 0 0 1px var(--cyan);
}
.pd-mask-review nav :is(b, span) {
  position: absolute;
  display: grid;
  place-items: center;
  bottom: 1px;
  left: 1px;
  border-radius: 6px;
  font-size: 11px;
  min-width: 16px;
  height: 16px;
  color: white;
  background: #112134e0;
}
.pd-mask-review nav b {
  background: #50e7c8;
  color: #142033;
  left: auto;
  right: 1px;
}
.pd-mask-review :deep(.pd-signal) {
  border: 0;
  background: none;
  padding: 0;
}
</style>
