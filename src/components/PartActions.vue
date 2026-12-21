<script setup lang="ts">
import { nextTick, ref, watch, onBeforeUnmount } from "vue";
import StudioIcon from "./StudioIcon.vue";
import { tr } from "../i18n";
import type { PartModuleGroup } from "../utils/partGrouping";
const props = defineProps<{
  part: { id: string; title: string; color: string };
  group: PartModuleGroup | null;
  move: boolean;
  animate: boolean;
  place?: boolean;
  sole: boolean;
  hidden: boolean;
}>();
const emit = defineEmits<{
  play: [];
  record: [];
  focus: [];
  animate: [];
  place: [];
  isolate: [id: string];
  hide: [];
  restore: [];
  close: [];
}>();
const expanded = ref(false),
  trigger = ref<HTMLButtonElement>(),
  menu = ref<HTMLDivElement>();
function close(e: Event) {
  if (!expanded.value) return;
  if (e instanceof KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    trigger.value?.focus({ preventScroll: true });
  } else if (menu.value?.contains(e.target as Node) || trigger.value?.contains(e.target as Node)) return;
  expanded.value = false;
}
function listen(on: boolean) {
  if (on) {
    document.addEventListener("keydown", close, true);
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close, true);
  } else {
    document.removeEventListener("keydown", close, true);
    document.removeEventListener("pointerdown", close, true);
    document.removeEventListener("focusin", close, true);
  }
}
watch(expanded, listen);
watch(
  () => props.part.id,
  () => (expanded.value = false),
);
onBeforeUnmount(() => listen(false));
async function toggle(e: MouseEvent) {
  expanded.value = !expanded.value;
  if (expanded.value && !e.detail) {
    await nextTick();
    menu.value?.querySelector("button")?.focus();
  }
}
</script>
<template>
  <span class="part-inspect-name" :title="part.title"
    ><span class="part-swatch" :style="{ background: part.color }" /><span>{{ part.title }}</span></span
  >
  <div class="part-inspect-actions">
    <button class="btn ctrl-sm" :title="tr('Focus')" :aria-label="tr('Focus')" @click="emit('focus')">
      <StudioIcon name="focus" :size="16" /><span class="action-label">{{ tr("Focus") }}</span>
    </button>
    <button
      class="btn ctrl-sm solo-action"
      :class="{ primary: !move && !sole }"
      :title="tr(sole ? 'Show All' : 'Isolate')"
      :aria-label="tr(sole ? 'Show All' : 'Isolate')"
      @click="sole ? emit('restore') : emit('isolate', part.id)"
    >
      <StudioIcon :name="sole ? 'layers' : 'eye'" :size="16" /><span class="action-label">{{
        tr(sole ? "Show All" : "Isolate")
      }}</span>
    </button>
    <button
      v-if="move"
      class="btn ctrl-sm play-part"
      :title="tr('Move this part')"
      :aria-label="tr('Move this part')"
      @click="emit('play')"
    >
      <StudioIcon name="play" :size="16" /><span class="action-label">{{ tr("Move") }}</span>
    </button>
    <button
      v-if="animate"
      class="btn ctrl-sm direct-joint primary"
      :title="tr('Animate this part')"
      :aria-label="tr('Animate this part')"
      @click="emit('animate')"
    >
      <StudioIcon name="scene" :size="16" /><span class="action-label">{{ tr("Animate") }}</span>
    </button>
    <button
      ref="trigger"
      class="btn icon-only ctrl-sm part-more"
      :class="{ active: expanded }"
      :title="tr('More actions')"
      :aria-label="tr('More actions')"
      :aria-expanded="expanded"
      @click="toggle"
    >
      <StudioIcon name="more" :size="16" />
    </button>
    <div
      v-if="expanded"
      ref="menu"
      class="part-options"
      :aria-label="part.title"
      role="group"
      @click="expanded = false"
    >
      <strong>{{ part.title }}</strong>
      <button v-if="place" @click="emit('place')"><StudioIcon name="move" :size="16"/>{{tr("Try placement")}}</button>
      <button v-if="animate" class="record-part" @click="emit('record')">
        <i class="record-dot"></i> {{ tr("Record a move") }}
      </button>
      <button v-if="group && group.id !== part.id && group.memberIds.length > 1" @click="emit('isolate', group.id)">
        <StudioIcon name="layers" :size="16" />{{ tr("Isolate") }} {{ group.label }} ({{ group.memberIds.length }})
      </button>
      <button class="hide-part" @click="emit('hide')">
        <StudioIcon name="eye-off" :size="16" />{{ tr("Hide") }}
      </button>
      <button v-if="hidden" @click="emit('restore')">
        <StudioIcon name="eye" :size="16" />{{ tr("Show All") }}
      </button>
    </div>
    <button
      class="btn icon-only ctrl-sm clear-part"
      :title="tr('Clear selection')"
      :aria-label="tr('Clear selection')"
      @click="emit('close')"
    >
      <StudioIcon name="x" :size="16" />
    </button>
  </div>
</template>
