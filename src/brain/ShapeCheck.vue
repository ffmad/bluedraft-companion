<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import type { Query, Selection, ProjectedEdge } from "./photos";
import { scopeRisk, requiresConfirmation, alternativeRegion, maskPath } from "./shapeRegion";
import { loadPhoto, photoTypes, type Photo } from "./photos";
import ShapeStage from "./ShapeStage.vue";
import BuildFromStudy from "./BuildFromStudy.vue";
import ShapeWitness from "./ShapeWitness.vue";
import type { WitnessScan } from "./shapeProjection";
import ShapeComparison from "./ShapeComparison.vue";
import type { ShapeStudy } from "./shapeFit";
import { proposedSurface } from "./projectionMatte";

const props = defineProps<{
  photos: { original: Photo; current: Photo }[];
  active: number;
  query?: Query;
  pending?: boolean;
}>();
const emit = defineEmits<{ close: []; review: [input?: Selection] }>();
const primary = props.photos[props.active].current;
const otherViews = props.photos.filter(
  ({ current }, i) =>
    i !== props.active &&
    (!current.parent || !!current.libraryRef) &&
    current.view !== "context" &&
    current.view !== "detail",
);
const dialog = ref<HTMLDialogElement>();
const stage = ref<InstanceType<typeof ShapeStage>>();
const panel = ref<HTMLElement>();
const front = shallowRef<ShapeStudy>(),
  pair = shallowRef<ShapeStudy>();
const edge = shallowRef<ProjectedEdge>();
const excess = ref<number>();
const border = shallowRef<ShapeStudy>(),
  candidate = shallowRef<ShapeStudy>();
const comparingRegion = ref(false),
  subjectMethod = ref(false);
let requestedSubject = false;
const regionError = ref("");
const choice = computed(() =>
  border.value && !primary.selection && globalThis.crypto?.subtle
    ? alternativeRegion(border.value.front, props.query?.projectionMask)
    : undefined,
);
const options = computed(() => {
  const c = choice.value;
  if (!c) return [];
  return [
    { label: "Border", subject: false, shape: maskPath(c.border) },
    {
      label: c.proposal.method === "subject" ? "Subject" : "Contrast",
      subject: true,
      shape: maskPath(c.candidate),
    },
  ];
});
function chooseOutline(alternate: boolean) {
  if (!choice.value || busy.value || !!pair.value || alternate === subjectMethod.value) return;
  if (!worker) return fail();
  requestedSubject = alternate;
  comparingRegion.value = true;
  regionError.value = "";
  request({ ...primary, selection: alternate ? choice.value.proposal : undefined });
}
// Offer the full, isolated subject first when the border fit omits
// visible structure. Retain the border branch and the disagreement gate.
let choseDefault = false;
function initialOutline() {
  if (choseDefault || props.pending || !border.value || busy.value || pair.value) return;
  choseDefault = true;
  if (choice.value && proposedSurface(primary, props.query)) chooseOutline(true);
}
watch(() => props.pending, initialOutline);
const divergent = computed(() => !!choice.value?.inspect);

const risk = computed(() =>
  front.value && !primary.selection
    ? scopeRisk(front.value.front, edge.value, props.query, excess.value)
    : undefined,
);
const released = ref(false);
const hold = computed(
  () =>
    !primary.selection &&
    (props.pending || ((divergent.value || requiresConfirmation(risk.value)) && !released.value)),
);
const reason = computed(() => {
  if (props.pending) return tr("Checking the rest of the photo…");
  if (divergent.value)
    return tr(
      choice.value?.openings
        ? "These outlines disagree about a gap. Compare the clay and check the source photo."
        : "The outlines enclose different areas. Check which parts belong to the subject.",
    );
  switch (risk.value) {
    case "frame":
      return tr("Another outline reaches the frame. The preview may cover only part of the subject.");
    case "selection":
      return tr("Several subjects may be visible. Check which one is inside the green line.");
    case "extent":
      return tr("Two outline methods picked different areas. Check the green line.");
    case "surround":
      return tr(
        "There is detail just outside the outline. Check for parts left out or a textured background.",
      );
    case "round":
      return tr(
        "The outline follows one oval. Check from the side to distinguish a flat outline from a tilted circle.",
      );
    case "edge":
      return tr("The outline follows a single oval. It may show just one face or marking.");
    default:
      return "";
  }
});
async function edit() {
  if (busy.value) return;
  if (primary.selection) {
    emit("review");
    return;
  }
  const scan = baseline.value?.front;
  if (!scan || !globalThis.crypto?.subtle) {
    emit("review", props.query?.projectionMask);
    return;
  }
  const bytes = Uint8Array.from(atob(primary.dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
  const id = serial;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  if (id !== serial) return;
  const source = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
  emit("review", { source, mask: btoa(String.fromCharCode(...scan.mask.map((v) => (v ? 255 : 0)))) });
}
const side = shallowRef<Photo>();
const witness = shallowRef<WitnessScan>();
const checking = ref(false);
const choices = computed(() =>
  otherViews.map((p) => p.current).filter((p) => p.dataUrl !== side.value?.dataUrl),
);
function inspect(photo?: Photo) {
  serial++;
  witness.value = undefined;
  error.value = "";
  if (!photo) return;
  if (!worker) return fail();
  busy.value = true;
  worker.postMessage({
    id: serial,
    witness: { dataUrl: photo.dataUrl, selection: photo.selection && { ...photo.selection } },
  });
}
function tab(v: boolean) {
  checking.value = v;
  if (panel.value) panel.value.scrollTop = 0;
}
const busy = ref(false),
  error = ref(""),
  flip = ref(false),
  rake = ref(false),
  colour = ref(false);
const withSide = ref(false);
const singleTrial = shallowRef<ShapeStudy>(),
  doubleTrial = shallowRef<ShapeStudy>();
const testing = ref(false);
const trial = computed(() => (pair.value ? doubleTrial.value : singleTrial.value));
const baseline = computed(() => (testing.value && trial.value ? singleTrial.value : front.value));
const plus = computed(() => (testing.value && trial.value ? doubleTrial.value : pair.value));
const gapCount = computed(() => front.value?.assessment.gaps.filter((g) => g.blocked >= 0.6).length || 0);
const fitted = computed(() => Boolean(withSide.value && pair.value));
const current = computed(() => (fitted.value ? plus.value : baseline.value));
const metrics = computed(() =>
  fitted.value ? plus.value?.assessment : plus.value?.first || baseline.value?.assessment,
);
const level = computed(() =>
  hold.value || metrics.value?.front.clipped ? undefined : metrics.value?.depthRatio,
);
let worker: Worker | undefined,
  serial = 0;
function fail() {
  busy.value = false;
  error.value = tr("Could not start the local solver. Reopen this check to retry.");
  worker?.terminate();
  worker = undefined;
}
function request(photo: Photo, second = false) {
  error.value = "";
  busy.value = true;
  const input = { dataUrl: photo.dataUrl, selection: photo.selection && { ...photo.selection } };
  if (!worker) return fail();
  worker.postMessage({ id: ++serial, ...(second ? { profile: input, flip: flip.value } : { front: input }) });
}
function checkProfile() {
  if (side.value && front.value && !busy.value) request(side.value, true);
}
function reset(p?: Photo) {
  serial++;
  busy.value = false;
  error.value = "";
  pair.value = undefined;
  doubleTrial.value = undefined;
  withSide.value = false;
  checking.value = false;
  witness.value = undefined;
  side.value = p;
}
function pick(p?: Photo) {
  reset(p);
  flip.value = false;
}
async function load(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.item(0);
  input.value = "";
  if (!file) return;
  pick();
  const id = serial;
  busy.value = true;
  try {
    const p = await loadPhoto(file);
    if (id === serial) pick(p);
  } catch {
    if (id === serial) error.value = tr("Use a clear photo in a supported format.");
  } finally {
    if (id === serial) busy.value = false;
  }
}
watch(
  () => props.photos[props.active]?.current,
  () => emit("close"),
);
onMounted(() => {
  dialog.value?.showModal();
  try {
    worker = new Worker(new URL("./shape.worker.ts", import.meta.url), { type: "module" });
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.onmessage = async ({
      data,
    }: {
      data: {
        id: number;
        primary?: boolean;
        edge?: ProjectedEdge;
        excess?: number;
        error?: string;
        study?: ShapeStudy;
        trial?: ShapeStudy;
        witness?: WitnessScan;
      };
    }) => {
      if (data.id !== serial) return;
      busy.value = false;
      if (data.witness) {
        witness.value = data.witness;
        return;
      }
      if (!data.study || data.error) {
        if (comparingRegion.value) {
          regionError.value = tr(
            "This outline could not form a separate shape. The previous estimate is unchanged.",
          );
          comparingRegion.value = false;
          return;
        }
        error.value = tr(data.error || "Unable to compare this shape.");
        return;
      }
      if (data.primary) {
        if (requestedSubject) candidate.value = data.study;
        else border.value = data.study;
        subjectMethod.value = requestedSubject;
        testing.value = false;
        released.value = false;
        comparingRegion.value = false;
        edge.value = data.edge;
        excess.value = data.excess;
        front.value = data.study;
        singleTrial.value = data.trial;
        initialOutline();
      } else {
        pair.value = data.study;
        doubleTrial.value = data.trial;
        if (!data.trial) testing.value = false;
        withSide.value = true;
        await nextTick();
        if (data.id === serial) {
          stage.value?.orient("side");
          if (panel.value) panel.value.scrollTop = 0;
          if (dialog.value) dialog.value.scrollTop = 0;
        }
      }
    };
    request(primary);
  } catch {
    fail();
  }
});
onBeforeUnmount(() => {
  serial++;
  worker?.terminate();
  dialog.value?.close();
});
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="shape-dialog"
      aria-labelledby="shape-title"
      @cancel.prevent="emit('close')"
      @keydown.stop
      @click.self="emit('close')"
    >
      <header>
        <Icon name="cube" :size="21" />
        <div>
          <h2 id="shape-title">{{ tr("Shape check") }}</h2>
          <small>{{ primary.name }}</small>
        </div>
        <span>{{ tr("Local preview") }}</span>
        <button class="sc-close" :aria-label="tr('Close shape check')" autofocus @click="emit('close')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M6 6l12 12M6 18L18 6" />
          </svg>
        </button>
      </header>
      <div class="sc-layout" v-if="front && baseline && current && metrics">
        <section>
          <div class="sc-toolbar">
            <div class="sc-switch" role="group" :aria-label="tr('Surface')">
              <button :aria-pressed="!colour" @click="colour = false">{{ tr("Clay") }}</button>
              <button :aria-pressed="colour" @click="colour = true">{{ tr("Photo colour") }}</button>
            </div>
            <button class="sc-light" :aria-pressed="rake" @click="rake = !rake">
              <svg
                viewBox="0 0 24 24"
                width="17"
                height="17"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
              >
                <circle cx="6" cy="8" r="3" />
                <path d="M2 18h20M10 5l8-2M11 8h10M10 11l9 4" /></svg
              >{{ tr("Raking light") }}
            </button>
          </div>
          <ShapeStage
            ref="stage"
            :model="current.model"
            :alternative="
              fitted ? baseline.model : plus?.model || (subjectMethod ? border?.model : candidate?.model)
            "
            :surface="colour"
            :rake="rake"
          />
          <div class="sc-under">
            <div v-if="pair" class="sc-switch" role="group" :aria-label="tr('Shape estimate')">
              <button :aria-pressed="!fitted" @click="withSide = false">{{ tr("Front only") }}</button>
              <button :aria-pressed="fitted" @click="withSide = true">{{ tr("With side") }}</button>
            </div>
            <b v-else>{{ tr(risk ? "Region estimate" : "One-photo estimate") }}</b>
            <span v-if="level"
              >{{ tr("Depth / width") }} <strong>{{ level.toFixed(2) }}</strong></span
            ><span v-else class="sc-error">{{
              tr(metrics.front.clipped ? "Incomplete outline" : "Check the outline")
            }}</span>
          </div>
          <p class="sc-note">
            {{
              colour
                ? tr("Colour comes from the first photo. It can hide missing geometry.")
                : tr("Drag to rotate. Hidden surfaces and depth are inferred. The scale is relative.")
            }}
          </p>
        </section>
        <aside ref="panel">
          <div class="sc-switch sc-tabs" v-if="plus" role="group" :aria-label="tr('Comparison mode')">
            <button type="button" :aria-pressed="!checking" :disabled="busy" @click="tab(false)">
              {{ tr("Fit photos") }}
            </button>
            <button type="button" :aria-pressed="checking" :disabled="busy" @click="tab(true)">
              {{ tr("Third view") }}
            </button>
          </div>
          <ShapeWitness
            v-if="plus"
            v-show="checking"
            :photos="choices"
            :front="baseline.model"
            :pair="plus.model"
            :fit="fitted"
            :busy="busy"
            :error="error"
            :scan="witness"
            :trial="testing"
            @inspect="inspect"
            @orient="stage?.orientYaw($event)"
            @toggle="withSide = $event"
          />
          <template v-if="!checking">
            <h3>{{ tr("Silhouette check") }}</h3>
            <div class="sc-outline-options" v-if="choice && !pair">
              <div class="sc-methods" role="group" :aria-label="tr('Compare outlines')">
                <button
                  v-for="option in options"
                  type="button"
                  :key="option.label"
                  :aria-pressed="subjectMethod === option.subject"
                  :disabled="busy"
                  @click="chooseOutline(option.subject)"
                >
                  <svg
                    width="38"
                    height="38"
                    aria-hidden="true"
                    :viewBox="'0 0 ' + border!.front.size[0] + ' ' + border!.front.size[1]"
                  >
                    <path
                      :d="option.shape"
                      fill="currentColor"
                      :transform="
                        'scale(' + border!.front.size[0] / 96 + ' ' + border!.front.size[1] / 96 + ')'
                      "
                    />
                  </svg>
                  <span>{{ tr(option.label) }}</span>
                </button>
              </div>
              <small role="status">{{
                comparingRegion
                  ? tr("Fitting this outline…")
                  : tr("Same photo") +
                    " · " +
                    Math.round(choice.disagreement * 100) +
                    "% " +
                    tr("of the combined area differs")
              }}</small>
              <small class="sc-error" v-if="regionError" role="alert">{{ regionError }}</small>
            </div>
            <div class="sc-scope" :class="{ advisory: !hold }" v-if="reason" role="status">
              <strong>{{
                tr(
                  hold
                    ? "Is this the intended area?"
                    : released
                      ? "Checking this region"
                      : "Check the outline",
                )
              }}</strong>
              <p>{{ reason }}</p>
              <div v-if="hold && !pending && !comparingRegion">
                <button type="button" @click="edit">{{ tr("Edit outline") }}</button>
                <button type="button" class="sc-region" @click="released = true">
                  {{ tr("Check this region") }}
                </button>
              </div>
            </div>
            <p>
              {{
                tr("Front means the selected photo. Check the green outline before trusting the comparison.")
              }}
            </p>
            <ShapeComparison
              :scan="baseline.front"
              :hideScore="hold || divergent"
              :check="metrics.front"
              :source="primary.dataUrl"
              :gaps="metrics.gaps"
              :label="tr(testing ? 'Front · trial outline' : 'Front · used for fit')"
            />
            <div class="sc-dispute" role="status" v-if="gapCount && !hold">
              <p>
                {{
                  tr(
                    testing
                      ? "Trial only. Turn the object to check the cut. A mark can look like a gap."
                      : "Clay covers a patch that looks like the background. Is it an opening?",
                  )
                }}
              </p>
              <button
                v-if="trial"
                :aria-pressed="testing"
                :disabled="busy"
                @click="
                  testing = !testing;
                  colour = false;
                  stage?.orient('front');
                "
              >
                {{ tr(testing ? "Original shape" : "Test cutouts") }}
              </button>
              <small v-else>{{ tr("Check the gap from a different angle.") }}</small>
            </div>
            <template v-if="side && plus?.side && metrics.side">
              <ShapeComparison
                :scan="plus.side"
                :gaps="metrics.profileGaps"
                :check="metrics.side"
                :source="side.dataUrl"
                :mirrored="flip"
                :label="tr(fitted ? 'Side · used for fit' : 'Side · held out')"
              />
              <p v-if="metrics.profileGaps.some((g) => g.blocked >= 0.6)" class="sc-error">
                {{ tr("The shape covers a possible side opening. The fit only uses its outer profile.") }}
              </p>
              <div class="sc-gain" v-if="plus.first?.side && plus.assessment.side">
                <span>{{ tr("Side overlap") }}</span>
                <b
                  >{{ (100 * plus.first.side.agreement).toFixed(1) }}% →
                  {{ (100 * plus.assessment.side.agreement).toFixed(1) }}%</b
                >
              </div>
            </template>
            <div class="sc-key">
              <span>{{ tr("Both") }}</span
              ><span>{{ tr("Photo only") }}</span
              ><span>{{ tr("Shape only") }}</span>
            </div>
            <p class="sc-small">
              {{
                tr(
                  "Overlap checks the model against the selected outline. It cannot tell whether the outline includes the whole object.",
                )
              }}
              {{ pair ? tr("Only the front-only estimate predicts the unseen profile.") : "" }}
            </p>
            <button type="button" v-if="!hold" class="sc-edit" :disabled="busy" @click="edit">
              {{ tr("Edit front outline") }}
            </button>
            <template v-if="!front.assessment.front.clipped && !hold">
              <hr />
              <h3>{{ tr(pair ? "Profile photo" : "Check the depth") }}</h3>
              <p v-if="!pair">
                {{
                  tr(
                    "Add the same object turned a quarter turn. Keep the camera level and show the entire object.",
                  )
                }}
              </p>
              <div v-if="side" class="sc-profile">
                <img :src="side.dataUrl" :alt="side.name" />
                <div>
                  <b>{{ tr("Front points") }}</b>
                  <div class="sc-switch" role="group" :aria-label="tr('Front points')">
                    <button
                      v-for="dir of [false, true]"
                      :key="+dir"
                      :disabled="busy"
                      :aria-pressed="flip === dir"
                      @click="
                        if (flip !== dir) {
                          reset(side);
                          flip = dir;
                        }
                      "
                    >
                      {{ tr(dir ? "Right" : "Left") }}
                    </button>
                  </div>
                </div>
                <button class="sc-remove" :disabled="busy" @click="pick()">{{ tr("Remove") }}</button>
              </div>
              <div v-else class="sc-picker">
                <button
                  v-for="{ current: p } in otherViews"
                  :key="p.name"
                  class="sc-thumb"
                  :disabled="busy"
                  :title="p.name"
                  @click="pick(p)"
                >
                  <img :src="p.dataUrl" :alt="p.name" />
                </button>
                <label :class="{ disabled: busy }"
                  ><input type="file" :accept="photoTypes" :disabled="busy" @change="load" />{{
                    tr("Add side photo")
                  }}</label
                >
              </div>
              <button v-if="side && !pair" class="sc-compare" :disabled="busy" @click="checkProfile">
                {{ tr(busy ? "Comparing…" : "Check profile") }}
              </button>
              <small v-if="flip">{{ tr("The profile is mirrored for alignment.") }}</small>
              <span v-if="error" class="sc-error" role="alert">{{ error }}</span>
            </template>
          </template>
          <div v-if="!checking && !hold && current.matte && !metrics.front.clipped" class="sc-build">
            <BuildFromStudy
              :photo="primary"
              :matte="current.matte"
              :side="fitted ? side : undefined"
              :flip="flip"
              :trial="testing"
              :disabled="busy || comparingRegion"
            />
            <p class="sc-small">
              {{
                tr(
                  "Build saves the chosen views and textured model in local Capture. The depth solver may refine the shape.",
                )
              }}
            </p>
          </div>
          <p class="sc-small">{{ tr("Closing a preview leaves the Brain unchanged.") }}</p>
        </aside>
      </div>
      <div class="sc-wait" v-else>
        <img :src="primary.dataUrl" alt="" />
        <span role="alert" class="sc-error" v-if="error">{{ error }}</span>
        <span v-else role="status">{{ tr("Building an estimate on this device…") }}</span>
        <button type="button" v-if="error" class="sc-edit" @click="edit">
          {{ tr("Edit front outline") }}
        </button>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.sc-build {
  display: grid;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--outline);
}
.sc-build p {
  margin: 0;
}
.shape-dialog {
  box-sizing: border-box;
  background: #131e28;
  color: #eff7ff;
  --outline: #ffffff21;
  --mint: #a0ebd6;
  border: 1px solid var(--outline);
  border-radius: 20px;
  padding: 0;
  margin: auto;
  width: min(1140px, 96vw);
  max-width: 96vw;
  height: min(824px, 94dvh);
  max-height: 94dvh;
  overflow: auto;
  overscroll-behavior: contain;
  box-shadow: 0 25px 95px #030a15b0;
  color-scheme: dark;
  line-height: 1.35;
  font-size: 14px;
}
.shape-dialog::backdrop {
  background: #020910b8;
  backdrop-filter: blur(6px);
}
header {
  height: 66px;
  box-sizing: border-box;
  background: #17242e;
  border-bottom: 1px solid var(--outline);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 18px;
  color: var(--mint);
}
header > div {
  flex: 1;
  min-width: 0;
}
header > div small {
  display: block;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
  color: #abbdc9;
  font-size: 12px;
}
header > span {
  font-size: 12px;
  white-space: nowrap;
}
button,
.sc-picker label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 5px 12px;
  border-radius: 10px;
  box-sizing: border-box;
  background: transparent;
  border: 1px solid transparent;
  font: inherit;
  font-size: 13px;
  color: #c9d5df;
  cursor: pointer;
  font-weight: 550;
}
button:hover,
.sc-picker label:hover {
  color: white;
  background: #ffffff0e;
}
button:focus-visible,
.sc-picker label:focus-within {
  outline: 2px solid var(--mint);
  outline-offset: 1px;
}
button:disabled,
.disabled {
  opacity: 0.45;
  cursor: wait;
}
.sc-close,
.sc-light {
  border: 1px solid var(--outline);
}
.sc-close {
  width: 36px;
  padding: 6px;
}
.sc-light[aria-pressed="true"] {
  color: #ffdfa6;
  border-color: #ffdfab70;
  background: #ffd98f14;
}
p {
  margin: 0;
  color: #c0cfda;
  font-size: 13px;
  line-height: 1.5;
  text-wrap: pretty;
}
h2,
h3 {
  margin: 0;
  font-weight: 620;
  line-height: 1.3;
  font-size: 16px;
  color: #eff7ff;
}
.sc-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(330px, 35%, 405px);
  height: calc(100% - 66px);
}
section {
  display: grid;
  grid-template-rows: auto 1fr auto auto;
  min-width: 0;
}
.sc-toolbar,
.sc-under,
.sc-gain,
.sc-picker,
.sc-profile,
.sc-key {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.sc-under,
.sc-toolbar {
  padding: 12px 16px;
  font-size: 13px;
}
.sc-under span,
.sc-small {
  color: #aec0cd;
  font-size: 12px;
}
strong {
  color: #fff;
  font-size: 15px;
  margin-left: 5px;
  font-variant-numeric: tabular-nums;
}
.sc-switch {
  display: inline-flex;
  border-radius: 12px;
  background: #0c161d;
  padding: 3px;
  gap: 2px;
  border: 1px solid var(--outline);
}
.sc-tabs {
  position: sticky;
  top: 0;
  z-index: 2;
}
.sc-tabs button {
  flex: 1;
}
.sc-switch button[aria-pressed="true"],
.sc-compare {
  color: #142a2b;
  background: var(--mint);
}
.sc-compare:hover {
  background: #c6f8ea;
  color: #142a2b;
}
.sc-note {
  font-size: 13px;
  min-height: 46px;
  padding: 0 16px 10px;
  box-sizing: border-box;
}
aside {
  min-width: 0;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: #192730;
  overflow: auto;
  border-left: 1px solid var(--outline);
  scrollbar-width: thin;
  scrollbar-color: #586878 transparent;
}
aside > * {
  flex-shrink: 0;
}
hr {
  border: none;
  border-top: 1px solid var(--outline);
  width: 100%;
  margin: 4px 0;
}
.sc-key {
  font-size: 12px;
  color: #c5d3dc;
  justify-content: flex-start;
  gap: 14px;
}
.sc-key span::before {
  content: "";
  display: inline-block;
  width: 9px;
  height: 9px;
  margin-right: 5px;
  border-radius: 2px;
  background: #dee6e4;
}
.sc-key span:nth-child(2)::before {
  background: #ff9e57;
}
.sc-key span:nth-child(3)::before {
  background: #4cc1fb;
}
.sc-outline-options {
  display: grid;
  gap: 5px;
  color: #abbec7;
  font-size: 13px;
}
.sc-methods {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.sc-methods button {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 9px;
  padding: 5px 9px;
  border: 1px solid #65788255;
  border-radius: 10px;
  background: #12212e;
  color: #c7d4dd;
}
.sc-methods button[aria-pressed="true"] {
  color: #82f3d1;
  background: #153832;
  border-color: #82f3d1;
}
.sc-methods button:disabled {
  opacity: 0.65;
}
.sc-scope {
  display: grid;
  gap: 7px;
  background: #392e23;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid #ffb76555;
}
.sc-scope strong,
.sc-scope p {
  color: #ffdcac;
}
.sc-scope.advisory {
  background: #203036;
  border-color: #68beb742;
}
.sc-scope.advisory strong,
.sc-scope.advisory p {
  color: #c6edec;
}
.sc-scope > div {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.sc-scope button,
.sc-edit {
  border: 1px solid #ffffff35;
}
.sc-scope .sc-region {
  color: #1a241e;
  background: #f0d1a8;
}
.sc-dispute {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
  background: #352e28;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid #ffb76555;
}
.sc-dispute p {
  color: #ffdaac;
  font-size: 12px;
}
.sc-dispute button {
  background: #523e2a;
  color: #ffe2c0;
  font-size: 12px;
  min-width: 86px;
  padding: 6px;
}
.sc-dispute button:hover {
  background: #684d34;
}
.sc-gain {
  font-size: 13px;
}
.sc-gain b {
  font-variant-numeric: tabular-nums;
}
.sc-profile > img,
.sc-thumb img {
  width: 64px;
  height: 64px;
  object-fit: contain;
  background: #0e171e;
  border-radius: 7px;
}
.sc-profile > div {
  display: grid;
  gap: 2px;
  font-size: 12px;
}
.sc-picker {
  justify-content: flex-start;
}
.sc-picker label {
  position: relative;
  flex: 1;
  min-width: 108px;
  color: var(--mint);
  border: 1px dashed #a0ebd679;
  min-height: 48px;
}
.sc-picker input {
  position: absolute;
  inset: 0;
  opacity: 0;
  width: 100%;
  cursor: pointer;
}
.sc-thumb {
  padding: 2px;
  border: 1px solid var(--outline);
}
.sc-thumb img {
  width: 53px;
  height: 53px;
}
.sc-remove {
  padding: 3px;
}
.sc-error {
  color: #ffdaab;
  font-size: 14px;
}
.sc-wait {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 16px;
  padding: 24px;
  text-align: center;
  height: calc(100% - 66px);
  box-sizing: border-box;
}
.sc-wait img {
  max-width: min(100%, 360px);
  max-height: 50dvh;
  border-radius: 16px;
}
@media (max-width: 780px), (max-height: 560px) {
  .shape-dialog {
    height: 96dvh;
    max-height: 96dvh;
    width: min(620px, 96vw);
    border-radius: 16px;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 2;
    height: 58px;
    padding: 8px 12px;
    gap: 8px;
  }
  header > span {
    display: none;
  }
  .sc-layout {
    display: block;
    height: auto;
  }
  aside {
    overflow: visible;
    padding: 16px;
    border: 0;
  }
  section {
    grid-template-rows: auto clamp(256px, 43dvh, 450px) auto auto;
  }
  section :deep(.shape-stage) {
    min-height: 240px;
  }
  .sc-toolbar,
  .sc-under {
    padding: 9px 10px;
    gap: 5px;
  }
  button,
  .sc-key span {
    font-size: 12px;
  }
  button {
    padding: 4px 8px;
  }
  .sc-note {
    min-height: 0;
    padding: 0 12px 12px;
    font-size: 12px;
  }
}
</style>
