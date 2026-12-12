<template>
  <Teleport to="body">
    <div
      v-if="activeItem"
      class="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="activeItem.title"
      @click.self="$emit('close')"
    >
      <!-- Top Control Bar -->
      <header class="lightbox-header">
        <div class="lightbox-title-group">
          <span class="lightbox-kind-badge" :class="activeItem.isBlueprint ? 'blueprint' : ''">
            <StudioIcon :name="activeItem.isBlueprint ? 'blueprint' : 'image'" :size="13" />
            {{ activeItem.isBlueprint ? "2D CAD Blueprint" : "Media Inspector" }}
          </span>
          <div class="lightbox-title-stack">
            <h2 class="lightbox-title">{{ activeItem.title }}</h2>
            <span v-if="activeItem.subtitle" class="lightbox-sub">{{ activeItem.subtitle }}</span>
          </div>
        </div>

        <div class="lightbox-controls">
          <!-- Zoom Controls (Unified 34px scale) -->
          <div class="seg-group">
            <button class="seg-btn icon-only" :title="tr('Zoom out (-)')" @click="stepZoom(-0.35)">
              <StudioIcon name="zoom-out" :size="14" />
            </button>
            <button
              class="seg-btn"
              :class="{ active: zoom === 1 && panX === 0 && panY === 0 }"
              :title="tr('Fit to screen (0)')"
              @click="resetView"
            >
              {{ tr('Fit') }}
            </button>
            <button
              class="seg-btn"
              :class="{ active: Math.abs(zoom - 1.75) < 0.05 }"
              title="175% engineering detail zoom"
              @click="setZoom(1.75)"
            >
              175%
            </button>
            <button
              class="seg-btn"
              :class="{ active: Math.abs(zoom - 3.0) < 0.05 }"
              title="300% dimension callout zoom"
              @click="setZoom(3.0)"
            >
              300%
            </button>
            <button class="seg-btn icon-only" :title="tr('Zoom in (+)')" @click="stepZoom(0.35)">
              <StudioIcon name="zoom-in" :size="14" />
            </button>
          </div>

          <span class="lightbox-zoom-readout">{{ Math.round(zoom * 100) }}%</span>

          <!-- Blueprint Canvas Contrast Mode -->
          <div v-if="activeItem.isBlueprint" class="seg-group hide-mobile">
            <button
              class="seg-btn"
              :class="{ active: canvasTone === 'cyanotype' }"
              @click="canvasTone = 'cyanotype'"
            >
              {{ tr('Blueprint') }}
            </button>
            <button
              class="seg-btn"
              :class="{ active: canvasTone === 'obsidian' }"
              @click="canvasTone = 'obsidian'"
            >
              {{ tr('Dark') }}
            </button>
            <button
              class="seg-btn"
              :class="{ active: canvasTone === 'paper' }"
              @click="canvasTone = 'paper'"
            >
              {{ tr('Print') }}
            </button>
          </div>

          <a
            :href="activeItem.url"
            target="_blank"
            rel="noopener"
            class="btn ctrl-md"
            :title="tr('New tab')"
          >
            <StudioIcon name="external-link" :size="13" />
            <span class="hide-mobile">{{ tr('Raw') }}</span>
          </a>

          <a
            :href="activeItem.url"
            download
            class="btn ctrl-md hide-mobile"
            :title="tr('Download file')"
          >
            <StudioIcon name="download" :size="13" />
            <span>{{ tr('Save') }}</span>
          </a>

          <button class="btn icon-only ctrl-md" :title="tr('Close')" @click="$emit('close')">
            <StudioIcon name="x" :size="15" />
          </button>
        </div>
      </header>

      <!-- Interactive Pan & Zoom Viewport -->
      <div
        ref="viewportEl"
        class="lightbox-stage"
        :class="[`tone-${canvasTone}`, { dragging: isDragging }]"
        @wheel.prevent="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @dblclick="toggleDoubleClickZoom"
      >
        <!-- Prev / Next Gallery Arrows -->
        <button
          v-if="items.length > 1"
          class="lightbox-nav-arrow prev"
          :title="tr('Previous (←)')"
          @click.stop="stepIndex(-1)"
        >
          <StudioIcon name="chevron-left" :size="20" />
        </button>

        <div
          class="lightbox-media-wrap"
          :style="{
            transform: `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`,
          }"
        >
          <img
            :src="activeItem.url"
            :alt="activeItem.title"
            class="lightbox-media"
            :class="{ 'is-svg': activeItem.isBlueprint }"
            draggable="false"
          />
        </div>

        <button
          v-if="items.length > 1"
          class="lightbox-nav-arrow next"
          :title="tr('Next (→)')"
          @click.stop="stepIndex(1)"
        >
          <StudioIcon name="chevron-right" :size="20" />
        </button>
      </div>

      <!-- Bottom Hint Bar / Gallery Filmstrip -->
      <footer class="lightbox-footer">
        <span class="lightbox-hint">
          Scroll to zoom · Drag to pan · Double-click to toggle 250% · Esc to close
        </span>
        <span v-if="items.length > 1" class="lightbox-counter">
          {{ activeIndex + 1 }} / {{ items.length }}
        </span>
      </footer>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import StudioIcon from "./StudioIcon.vue";

export interface LightboxItem {
  url: string;
  title: string;
  subtitle?: string;
  isBlueprint?: boolean;
}

const props = defineProps<{
  items: LightboxItem[];
  index: number;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "update:index", idx: number): void;
}>();

const activeIndex = ref(props.index);
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const isDragging = ref(false);
const canvasTone = ref<"cyanotype" | "obsidian" | "paper">("cyanotype");
const viewportEl = ref<HTMLElement | null>(null);

let dragStartX = 0;
let dragStartY = 0;
let startPanX = 0;
let startPanY = 0;

const activeItem = computed(() => {
  if (!props.items.length) return null;
  const idx = Math.max(0, Math.min(props.items.length - 1, activeIndex.value));
  return props.items[idx] || null;
});

watch(
  () => [props.items, props.index] as const,
  ([items, idx]) => {
    activeIndex.value = Math.max(0, Math.min(Math.max(0, items.length - 1), idx));
    resetView();
    const cur = items[activeIndex.value];
    canvasTone.value = cur?.isBlueprint ? "cyanotype" : "obsidian";
  },
  { immediate: true }
);

function clampZoom(v: number): number {
  return Math.max(0.5, Math.min(6, Math.round(v * 100) / 100));
}

function resetView() {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

function setZoom(next: number) {
  zoom.value = clampZoom(next);
  if (zoom.value <= 1) {
    panX.value = 0;
    panY.value = 0;
  }
}

function stepZoom(delta: number) {
  const factor = delta > 0 ? 1.3 : 1 / 1.3;
  setZoom(zoom.value * factor);
}

function toggleDoubleClickZoom() {
  if (zoom.value > 1.2) {
    resetView();
  } else {
    zoom.value = 2.5;
  }
}

function stepIndex(delta: number) {
  if (props.items.length <= 1) return;
  const next = (activeIndex.value + delta + props.items.length) % props.items.length;
  activeIndex.value = next;
  emit("update:index", next);
  resetView();
}

function onWheel(ev: WheelEvent) {
  const vp = viewportEl.value;
  const factor = ev.deltaY < 0 ? 1.16 : 1 / 1.16;
  const prevZoom = zoom.value;
  const nextZoom = clampZoom(prevZoom * factor);
  if (nextZoom === prevZoom) return;

  if (vp) {
    const rect = vp.getBoundingClientRect();
    const cx = ev.clientX - (rect.left + rect.width / 2);
    const cy = ev.clientY - (rect.top + rect.height / 2);
    const ratio = nextZoom / prevZoom;
    panX.value = cx - (cx - panX.value) * ratio;
    panY.value = cy - (cy - panY.value) * ratio;
  }
  zoom.value = nextZoom;
  if (zoom.value <= 1.01) {
    panX.value = 0;
    panY.value = 0;
  }
}

function onPointerDown(ev: PointerEvent) {
  if (ev.button !== 0) return;
  isDragging.value = true;
  dragStartX = ev.clientX;
  dragStartY = ev.clientY;
  startPanX = panX.value;
  startPanY = panY.value;
  (ev.currentTarget as HTMLElement)?.setPointerCapture?.(ev.pointerId);
}

function onPointerMove(ev: PointerEvent) {
  if (!isDragging.value) return;
  panX.value = startPanX + (ev.clientX - dragStartX);
  panY.value = startPanY + (ev.clientY - dragStartY);
}

function onPointerUp(ev: PointerEvent) {
  if (!isDragging.value) return;
  isDragging.value = false;
  try {
    (ev.currentTarget as HTMLElement)?.releasePointerCapture?.(ev.pointerId);
  } catch {}
}

function onKeyDown(ev: KeyboardEvent) {
  if (!activeItem.value) return;
  if (ev.key === "Escape") {
    ev.preventDefault();
    emit("close");
  } else if (ev.key === "+" || ev.key === "=") {
    ev.preventDefault();
    stepZoom(0.35);
  } else if (ev.key === "-" || ev.key === "_") {
    ev.preventDefault();
    stepZoom(-0.35);
  } else if (ev.key === "0") {
    ev.preventDefault();
    resetView();
  } else if (ev.key === "ArrowLeft") {
    ev.preventDefault();
    stepIndex(-1);
  } else if (ev.key === "ArrowRight") {
    ev.preventDefault();
    stepIndex(1);
  }
}

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
</script>
