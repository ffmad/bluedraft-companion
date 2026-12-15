<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import { cutoutTransfer, type Ticket } from "./cutoutTransfer";
import {
  StudyExpired,
  inferredShape,
  rememberCapture,
  requestCapture,
  submitCapture,
  type Capture,
} from "../capture/captureTypes";
import type { Photo } from "./photos";
import type { StudyMatte } from "./shapeFit";
import { modelSource } from "./modelSource";
import { projectionMatte, type Proposal } from "./projectionMatte";

const props = defineProps<{
  photo: Photo;
  transfer?: Ticket;
  proposal?: Proposal;
  side?: Photo;
  flip?: boolean;
  matte?: StudyMatte;
  trial?: boolean;
  disabled?: boolean;
  pending?: boolean;
}>();
const loadStage = () => import("../capture/PhotoStage.vue");
const PhotoStage = defineAsyncComponent(loadStage);
const dialog = ref<HTMLDialogElement>();
const capture = shallowRef<Capture>();
const shown = ref(false),
  waiting = ref(false),
  running = ref(false),
  problem = ref("");
const base = computed(() => "/api/capture/" + capture.value?.id);
const name = computed(() =>
  props.trial
    ? "Build with cutout"
    : props.side
      ? "Build from both views"
      : props.matte || props.photo.selection
        ? "Build from outline"
        : "Build textured 3D",
);
let mounted = true;
let serial = 0;
let warming = false;
function prepare() {
  if (warming || capture.value || running.value || props.disabled) return;
  warming = true;
  // Same local-only warmup as the capture guide. No image or study data.
  void fetch("/api/capture/warm", {
    method: "POST",
    headers: { "X-Capture-Warm": "1" },
    redirect: "error",
  }).catch(() => {});
}
function close() {
  if (running.value) return;
  waiting.value = false;
  shown.value = false;
  dialog.value?.close();
}
watch(
  () => [props.photo, props.matte, props.side, props.flip],
  () => {
    ++serial;
    running.value = false;
    close();
    capture.value = undefined;
  },
);
onBeforeUnmount(() => {
  mounted = false;
  ++serial;
  dialog.value?.close();
});
// The parent keys this instance to one analysis. Cancellation, navigation
// and a new query all invalidate a queued click before any photo is saved.
watch(
  () => props.pending,
  (pending) => {
    if (!pending && waiting.value && mounted && !props.disabled) {
      waiting.value = false;
      void produce();
    }
  },
  { flush: "post" },
);
let spentTicket = "";
function build() {
  if (running.value || waiting.value || props.disabled) return;
  if (!dialog.value?.open) dialog.value?.showModal();
  shown.value = true;
  if (capture.value) return;
  problem.value = "";
  void loadStage().catch(() => {});
  if (props.pending) {
    prepare();
    waiting.value = true;
    return;
  }
  void produce();
}
async function produce() {
  running.value = true;
  const ticket = ++serial;
  try {
    const proposal = props.photo.selection || props.matte ? undefined : props.proposal;
    let original: ImageData | undefined;
    const handoff = !props.side && !props.matte && !props.photo.selection && !props.trial && props.transfer;
    const beforeResize = (image: ImageBitmap) => {
      if (!handoff || handoff.until <= Date.now() || Math.max(image.width, image.height) > 1600) return;
      try {
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d", {
          willReadFrequently: true,
        });
        ctx?.drawImage(image, 0, 0);
        original = ctx?.getImageData(0, 0, image.width, image.height);
      } catch {
        /* full image upload still works */
      }
    };
    const [primary, side] = await Promise.all([
      proposal
        ? modelSource({ ...props.photo, selection: proposal }, projectionMatte(proposal), false, beforeResize)
        : modelSource(props.photo, props.matte),
      props.side ? modelSource(props.side, undefined, props.flip) : undefined,
    ]);
    if (!mounted || ticket !== serial) return;
    let record: Capture | undefined;
    if (handoff && spentTicket !== handoff.key) {
      const body = await cutoutTransfer(handoff, primary, !!proposal, original).catch(() => undefined);
      if (!mounted || ticket !== serial) return;
      if (body) {
        spentTicket = handoff.key;
        try {
          record = await requestCapture("", { method: "POST", body });
        } catch (error) {
          if (!(error instanceof StudyExpired)) throw error;
        }
      }
    }
    if (!mounted || ticket !== serial) return;
    record ??= await requestCapture("", {
      method: "POST",
      body: submitCapture({ kind: "object", primary, side }),
    });
    if (!record.photo?.object) throw Error("The model is incomplete. Check the subject outline.");
    rememberCapture(record);
    if (ticket === serial) capture.value = record;
  } catch (error) {
    if (ticket === serial)
      problem.value = tr(error instanceof Error ? error.message : "The model could not be built.");
  } finally {
    if (ticket === serial) running.value = false;
  }
}
</script>
<template>
  <button
    type="button"
    class="create-study btn primary"
    :disabled="disabled || running || waiting"
    @pointerenter="prepare"
    @focus="prepare"
    @click="build"
  >
    <Icon name="cube" :size="17" />{{ tr(capture ? "View saved 3D" : name) }}
  </button>
  <Teleport to="body">
    <dialog
      class="model-dialog"
      ref="dialog"
      aria-labelledby="built-title"
      @cancel.prevent.stop="close"
      @click.self="close"
      @keydown.stop
    >
      <section v-if="shown">
        <header>
          <div>
            <small>{{ tr(capture ? "Saved on this Companion" : "Local capture") }}</small>
            <h2 id="built-title">{{ photo.name }}</h2>
          </div>
          <button
            type="button"
            v-if="!running"
            class="dismiss"
            :aria-label="tr('Back to study')"
            autofocus
            @click="close"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <path d="m5 5 14 14M5 19 19 5" />
            </svg>
          </button>
        </header>
        <div v-if="waiting || running || problem" class="making">
          <img :src="photo.dataUrl" alt="" />
          <div v-if="problem" role="alert">
            <b>{{ problem }}</b>
            <button type="button" class="create-study" @click="build">{{ tr("Retry") }}</button>
          </div>
          <div v-else role="status">
            <progress />
            <p>
              {{ tr(waiting ? "Finding the subject…" : "Estimating depth and projecting photo colour…") }}
            </p>
          </div>
        </div>
        <template v-else-if="capture?.photo?.object">
          <PhotoStage :base="base" :photo="capture.photo" mode="object" source="source/primary" />
          <footer>
            <div>
              <strong>{{
                tr(
                  capture.photo.object.side_profile
                    ? "Side view aligned"
                    : side
                      ? "Side view rejected · front only"
                      : "One-photo estimate",
                )
              }}</strong>
              <span
                >{{
                  tr(
                    inferredShape(capture.photo.object) ??
                      (capture.depth === "local" ? "Local depth estimate" : "Outline estimate"),
                  )
                }}
                · {{ capture.photo.object.triangles.toLocaleString() }} {{ tr("triangles") }}</span
              >
              <span v-if="capture.photo.object.fit?.openings?.count">{{
                tr("Check the inferred openings from the side.")
              }}</span>
              <span v-else-if="proposal">{{
                tr("Automatic subject outline · check edges and openings")
              }}</span>
              <span>{{ tr("Hidden surfaces, materials and scale are inferred.") }}</span>
            </div>
            <a :href="'/?section=capture#capture-' + capture.id" target="_blank" rel="noopener noreferrer">
              {{ tr("Adjust in Capture") }} <Icon name="external-link" :size="16" />
            </a>
          </footer>
        </template>
      </section>
    </dialog>
  </Teleport>
</template>
<style scoped>
.photo-desk .pd-make .create-study.btn {
  background: var(--primary-bg, #174bff);
  color: white;
  min-height: 40px;
  border-color: transparent;
}
.photo-desk .pd-make .create-study.btn:hover:not(:disabled) {
  background: var(--primary-hover, #113cd6);
  color: white;
}
.create-study,
.model-dialog a,
.dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 14px;
  font: inherit;
  font-size: 14px;
  font-weight: 650;
  background: #9ae8d3;
  color: #12242a;
  border: 1px solid transparent;
  border-radius: 11px;
  text-decoration: none;
  cursor: pointer;
}
.create-study:hover:not(:disabled),
.model-dialog a:hover {
  background: #baf7e7;
}
.create-study:disabled {
  opacity: 0.55;
  cursor: wait;
}
.model-dialog {
  box-sizing: border-box;
  width: min(990px, 96vw);
  max-width: 96vw;
  max-height: 95dvh;
  margin: auto;
  padding: 0;
  color: #edf6fa;
  background: #131e28;
  border: 1px solid #ffffff24;
  border-radius: 20px;
  overflow: auto;
  overscroll-behavior: contain;
  line-height: 1.4;
  color-scheme: dark;
}
.model-dialog::backdrop {
  background: #020910cc;
  backdrop-filter: blur(6px);
}
.model-dialog section {
  padding: 18px;
  display: grid;
  gap: 14px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.model-dialog header,
.model-dialog footer {
  display: flex;
  align-items: center;
  gap: 12px;
  justify-content: space-between;
}
.model-dialog header > div {
  min-width: 0;
}
.model-dialog h2 {
  font-size: 18px;
  font-weight: 600;
  margin: 3px 0 0;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
.model-dialog small {
  font-size: 12px;
  color: #95d9c5;
}
.dismiss {
  flex-shrink: 0;
  min-width: 40px;
  padding: 6px;
  color: inherit;
  background: #ffffff09;
  border-color: #ffffff24;
}
.dismiss:hover {
  background: #ffffff18;
}
.model-dialog footer {
  flex-wrap: wrap;
  font-size: 14px;
}
.model-dialog footer span {
  display: block;
  color: #acbfd1;
  font-size: 13px;
  margin-top: 2px;
}
.model-dialog :deep(.photo-stage .area) {
  height: clamp(320px, 57dvh, 680px);
}
.making {
  min-height: 350px;
  text-align: center;
  display: grid;
  align-content: center;
  gap: 16px;
}
.making img {
  width: 220px;
  height: 160px;
  object-fit: contain;
  margin: auto;
  border-radius: 9px;
}
.making progress {
  accent-color: #87dfc6;
}
.making b {
  margin: 12px;
  display: block;
}
@media (max-width: 600px) {
  .model-dialog section {
    padding: 11px;
    gap: 10px;
  }
  .model-dialog footer a {
    width: 100%;
  }
  .model-dialog :deep(.photo-stage .area) {
    height: clamp(302px, 49dvh, 515px);
  }
}
</style>
