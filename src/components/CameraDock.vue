<template>
  <div class="camera-dock" :class="{ 'with-panel': open, 'is-slim': slim, 'on-dark': dark }" @pointerdown.stop>
    <div class="nav-bar" ref="trigger">
      <button
        class="choose-view"
        type="button"
        :aria-label="tr('Camera View')"
        :title="tr('Camera View')"
        :aria-expanded="open && tab === 'views'"
        @click="menu('views')"
      >
        <StudioIcon name="camera" :size="18" /><span>{{ tr("View") }}</span
        ><StudioIcon name="chevron-down" :size="14" />
      </button>
      <button v-if="slots.default" class="choose-light" type="button" :aria-label="tr('Studio Lighting')" :aria-expanded="open && tab==='style'" :title="tr('Studio Lighting')" @click="menu('style')"><StudioIcon name="sun" :size="17"/><span>{{tr('Light')}}</span></button>
      <button
        type="button"
        :title="tr('Fit to view') + ' (F)'"
        :aria-label="tr('Fit to view')"
        @click="execute('fit')"
      >
        <StudioIcon name="focus" />
      </button>
      <button
        v-if="shelf"
        class="show-saved"
        type="button"
        :title="tr('Saved views')"
        :aria-label="tr('Saved views')"
        :aria-expanded="open && tab === 'saved'"
        @click="menu('saved')"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          :fill="num ? 'currentColor' : 'none'"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linejoin="round"
        >
          <path d="M5.5 5q0-2 2-2h9q2 0 2 2v16l-6.5-4.8L5.5 21Z" />
        </svg>
      </button>
      <button
        v-if="expand"
        type="button"
        :title="tr('Full screen')"
        :aria-label="tr('Full screen')"
        @click="execute('expand')"
      >
        <StudioIcon name="maximize" />
      </button>
      <button
        v-if="resettable"
        type="button"
        class="restore"
        :aria-label="tr('Reset view')"
        :title="tr('Reset view')"
        @click="execute('reset')"
      >
        <StudioIcon name="home" />
      </button>
    </div>
    <div class="nav-zoom" v-show="!open">
      <button type="button" :aria-label="tr('Zoom in')" :title="tr('Zoom in') + ' (+)'" @click="execute('in')">
        <StudioIcon name="plus" :size="20" />
      </button>
      <button type="button" :aria-label="tr('Zoom out')" :title="tr('Zoom out') + ' (−)'" @click="execute('out')">
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
        >
          <path d="M5 12H19" />
        </svg>
      </button>
      <button
        class="ctrl-pan"
        type="button"
        :title="tr('Pan')"
        :aria-label="tr('Pan')"
        :aria-pressed="pan"
        @click="execute('pan')"
      >
        <StudioIcon name="hand" :size="17" />
      </button>
      <button
        type="button"
        :title="tr('Navigation help')"
        :aria-label="tr('Navigation help')"
        :aria-expanded="open && tab === 'help'"
        @click="menu('help')"
      >
        <span class="question">?</span>
      </button>
    </div>
    <div v-show="open" class="nav-menu" ref="panel" role="region" :aria-label="tr('Camera View')">
      <div class="nav-tabs">
        <button type="button" v-for="t of tabs" :key="t.id" :aria-pressed="tab === t.id" @click="tab = t.id">
          {{ tr(t.label) }}
        </button>
        <button type="button" class="close-nav" :title="tr('Close')" :aria-label="tr('Close')" @click="close">
          <StudioIcon name="x" :size="16" />
        </button>
      </div>
      <SavedViews
        v-if="shelf"
        v-show="open && tab === 'saved'"
        :shelf="shelf"
        @change="num = $event"
        @close="close"
        ref="saved"
      />
      <template v-if="open && tab === 'views'">
        <button v-if="options || findActions" type="button" class="nav-find" @click="findActions ? findActions() : finder?.open()">
          <StudioIcon name="search" :size="16" />{{ tr("Find an action or part")
          }}<kbd>{{ mac ? "⌘ K" : "Ctrl K" }}</kbd>
        </button>
        <div class="faces">
          <button
            v-for="f in faces"
            type="button"
            :key="f.id"
            :aria-pressed="f.id === current"
            :data-face="f.id"
            @click="pick(f.id)"
          >
            <svg
              width="27"
              height="27"
              viewBox="0 0 32 32"
              stroke="currentColor"
              stroke-linejoin="round"
              stroke-width="1.2"
              aria-hidden="true"
            >
              <g :transform="cubeTransform(f.id)">
                <path
                  d="M16 2 29 9 16 16 3 9Z"
                  fill="currentColor"
                  :fill-opacity="f.id === 'top' || f.id === 'bottom' ? '.9' : '.1'"
                />
                <path
                  d="M3 9 16 16V30L3 23Z"
                  fill="currentColor"
                  :fill-opacity="f.id === 'hero' ? '.35' : ['front', 'back'].includes(f.id) ? '.88' : '.08'"
                />
                <path
                  d="M29 9 16 16V30L29 23Z"
                  fill="currentColor"
                  :fill-opacity="['left', 'side'].includes(f.id) ? '.88' : '.2'"
                />
              </g></svg
            >{{ tr(f.label) }}
          </button>
        </div>
        <div class="nav-options">
          <button type="button" @click="execute('fit')">
            <StudioIcon name="focus" :size="16" />{{ tr("Fit") }}
          </button>
          <button type="button" @click="execute('pan')" :aria-pressed="pan">
            <StudioIcon name="hand" :size="16" />{{ tr("Pan") }}
          </button>
          <button type="button" @click="execute('reset')">
            <StudioIcon name="home" :size="16" />{{ tr("Reset view") }}
          </button>
        </div>
        <slot name="views" />
      </template>
      <template v-if="open && tab === 'style'"><slot /></template>
      <div v-if="open && tab === 'help'" class="nav-help">
        <p v-for="[verb, gesture] in help" :key="verb">
          <b>{{ tr(verb) }}</b
          ><span>{{ tr(gesture) }}</span>
        </p>
        <slot name="help" />
      </div>
    </div>
    <ActionFinder v-if="options" :list="options" ref="finder" @start="close" />
  </div>
</template>
<script setup lang="ts">
import ActionFinder from "./ActionFinder.vue";
import type { Finder } from "@bluedraft/viewer/finder.ts";
const finder = ref<InstanceType<typeof ActionFinder>>();
const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
import SavedViews from "./SavedViews.vue";
import type { ViewShelf } from "@bluedraft/viewer/bookmarks.ts";
const num = ref(0),
  saved = ref<InstanceType<typeof SavedViews>>();
import { computed, ref, useSlots, watch } from "vue";
import { faces, type ViewFace } from "@bluedraft/viewer/cameraPath.ts";
import StudioIcon from "./StudioIcon.vue";
import { useDismiss } from "../utils/dropdown";
import { tr } from "../i18n";
const props = defineProps<{
  options?: Finder;
  findActions?: () => void;
  pan?: boolean;
  expand?: boolean;
  resettable?: boolean;
  current?: ViewFace;
  dark?: boolean;
  slim?: boolean;
  selectable?: boolean;
  shelf?: ViewShelf;
}>();
type Action = "fit" | "expand" | "in" | "out" | "pan" | "reset";
const emit = defineEmits<{ action: [value: Action]; face: [id: ViewFace]; menu: [value: boolean] }>();
const open = defineModel<boolean>("open", { default: false });
const trigger = ref<HTMLElement | null>(null),
  panel = ref<HTMLElement | null>(null);
useDismiss(open, trigger, panel);
type Page = "views" | "style" | "help" | "saved";
watch(
  () => props.shelf?.revision,
  (key) => {
    if (!key) {
      num.value = 0;
      if (tab.value === "saved") close();
    }
  },
);
const slots = useSlots();
const tab = ref<Page>("views");
const tabs = computed<{ id: Page; label: string }[]>(() => [
  { id: "views", label: "Angles" },
  ...(slots.default ? [{ id: "style" as const, label: "Studio" }] : []),
  ...(props.shelf ? [{ id: "saved" as const, label: "Saved" }] : []),
  { id: "help", label: "Help" },
]);
const help = computed(() => [
  ["Orbit", "Drag to turn"],
  ["Pan", "Right drag or slide two fingers"],
  ["Zoom", "Scroll or pinch"],
  ["Fit", "Press F or use the fit button"],
  ...(props.selectable ? [["Focus", "Double-click or double-tap a part"]] : []),
]);
function cubeTransform(id: ViewFace) {
  return (
    {
      bottom: "translate(0 32) scale(1 -1)",
      back: "translate(32 0) scale(-1 1)",
      left: "translate(32 0) scale(-1 1)",
    }[id as "bottom" | "back" | "left"] || ""
  );
}
function menu(t: Page) {
  open.value = !(open.value && tab.value === t);
  tab.value = t;
}
function close() {
  open.value = false;
  trigger.value?.querySelector("button")?.focus({ preventScroll: true });
}
function execute(act: Action) {
  open.value = false;
  emit("action", act);
}
function pick(face: ViewFace) {
  open.value = false;
  emit("face", face);
}
watch(open, (value) => emit("menu", value));
defineExpose({
  menu,
  save: () => {
    if (saved.value) {
      open.value = true;
      tab.value = "saved";
      saved.value.save();
    }
  },
});
</script>
<style scoped>
.camera-dock {
  --gl: color-mix(in srgb, var(--bg-panel) 94%, transparent);
  --edge: color-mix(in srgb, var(--text-main) 10%, transparent);
  position: absolute;
  top: var(--view-inset, 18px);
  right: var(--view-inset, 18px);
  z-index: 16;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
  pointer-events: none;
  font: 550 13px/1.28 var(--font-sans);
  color: var(--text-main);
}
.camera-dock.with-panel {
  z-index: 31;
}
.nav-bar,
.nav-menu,
.nav-zoom {
  pointer-events: auto;
  display: flex;
  gap: 1px;
  align-items: center;
  border: 1px solid var(--edge);
  background: var(--gl);
  border-radius: 14px;
  box-shadow:
    0 3px 16px #121b2c0c,
    0 1px 3px #121b2c08;
  padding: 4px;
  backdrop-filter: blur(14px);
}
.camera-dock button {
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  gap: 7px;
  min-width: 36px;
  min-height: 36px;
  cursor: pointer;
  color: inherit;
  font: inherit;
  border-radius: 10px;
  background: none;
  border: 0;
  transition:
    color 0.14s,
    background 0.14s;
}
.camera-dock .choose-view {
  padding-inline: 10px 8px;
}
.camera-dock button:hover {
  background: var(--bg-card);
}
.camera-dock button[aria-pressed="true"],
.camera-dock button[aria-expanded="true"] {
  color: var(--cyan);
  background: var(--cyan-soft);
}
.nav-zoom {
  flex-direction: column;
}
.nav-zoom .ctrl-pan {
  margin-top: 4px;
  position: relative;
}
.ctrl-pan:before {
  content: "";
  position: absolute;
  top: -3px;
  right: 6px;
  left: 6px;
  border-top: 1px solid var(--edge);
}
.question {
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 660;
  height: 17px;
  width: 17px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.nav-menu {
  padding: 10px;
  gap: 12px;
  flex-direction: column;
  align-items: stretch;
  max-width: calc(100vw - 30px);
  width: min(336px, calc(var(--nav-width, 100cqw) - 28px));
  max-height: calc(var(--nav-height, 100cqh) - 88px);
  overflow: auto;
  overscroll-behavior: contain;
  box-shadow: var(--shadow-soft);
}
.nav-tabs,
.nav-options {
  display: flex;
  align-items: center;
  gap: 4px;
}
.nav-tabs button,
.nav-options button {
  flex: 1;
}
.camera-dock .nav-tabs button:not(.close-nav) {
  min-width: 0;
  flex: auto;
  font-size: 12px;
  overflow-wrap: anywhere;
  line-height: 1.24;
  padding-inline: 4px;
}
@container (max-width:440px) {
  .camera-dock .nav-bar button {
    min-width: 35px;
    padding-inline: 4px;
  }
  .camera-dock .show-saved {
    display: none;
  }
}
.nav-tabs button.close-nav {
  flex: none;
}
.camera-dock .nav-options {
  display: grid;
  grid-template-columns: 1fr 1.12fr 1.4fr;
}
.camera-dock .nav-options button {
  flex: none;
  flex-direction: column;
  min-width: 0;
  min-height: 56px;
  font-size: clamp(11.25px, 3.4cqw, 12px);
  letter-spacing: -0.014em;
  hyphens: auto;
  gap: 4px;
  line-height: 1.2;
  overflow-wrap: anywhere;
  padding: 4px 3px;
}
.nav-tabs {
  border-bottom: 1px solid var(--edge);
  padding-bottom: 9px;
}
.faces {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.faces button {
  padding: 8px 3px;
  flex-direction: column;
  gap: 4px;
  overflow-wrap: anywhere;
  font-size: 12px;
  min-height: 60px;
  background: var(--bg-elev);
}
.faces button:first-child {
  grid-column: span 2;
}
.faces button svg {
  color: var(--text-muted);
}
.faces button[aria-pressed="true"] svg {
  color: inherit;
}
.nav-help p {
  display: grid;
  grid-template-columns: minmax(76px, 0.37fr) 1fr;
  gap: 14px;
  margin: 0;
  padding: 10px 6px;
  border-bottom: 1px solid var(--edge);
  align-items: center;
}
.nav-help p:last-of-type {
  border: none;
}
.nav-help span {
  color: var(--text-muted);
  font-weight: 450;
}
@media (pointer: coarse) {
  .camera-dock button {
    min-height: 40px;
    min-width: 40px;
  }
}
@container (max-width:620px) {
  .camera-dock {
    gap: 7px;
    --view-inset: 10px;
  }
  .camera-dock .choose-view span {
    display: none;
  }
  .camera-dock .choose-view {
    padding-inline: 7px;
    gap: 4px;
  }
  .nav-zoom > button:not(.ctrl-pan) {
    display: none;
  }
  .nav-zoom .ctrl-pan {
    margin: 0;
  }
  .ctrl-pan:before {
    display: none;
  }
}
@container (max-height:420px) {
  .camera-dock {
    gap: 6px;
    --view-inset: 9px;
  }
  .nav-zoom {
    display: none;
  }
  .nav-menu {
    max-height: calc(var(--nav-height, 100cqh) - 70px);
  }
}
.camera-dock.is-slim {
  --view-inset: 10px;
  gap: 6px;
}
.is-slim .nav-zoom,
.is-slim .choose-view span {
  display: none;
}
.camera-dock button.nav-find {
  flex-shrink: 0;
  width: 100%;
  display: flex;
  gap: 9px;
  min-height: 39px;
  padding: 6px 8px;
  text-align: left;
  justify-content: flex-start;
  line-height: 1.2;
  white-space: normal;
  border: 1px solid var(--edge);
  border-radius: 10px;
  background: var(--bg-card);
  color: var(--text-muted);
  margin: 4px 0 10px;
}
.nav-find kbd {
  margin-left: auto;
  color: var(--text-muted);
  font: 500 12px/1.3 system-ui;
  white-space: nowrap;
}
@media (hover: none) {
  .nav-find kbd {
    display: none;
  }
}
</style>
