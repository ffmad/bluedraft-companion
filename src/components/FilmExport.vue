<template>
  <section class="delivery" :aria-label="tr('Export film')" @keydown.stop="onKey">
    <div class="delivery-bar">
      <button type="button" class="delivery-back" ref="back" @click="close" :disabled="busy">
        <StudioIcon name="arrow-left" :size="18" />{{ tr(angle ? "Build" : "Creation film") }}
      </button>
      <div><StudioIcon name="lock" :size="15" />{{ tr("Local only") }}</div>
    </div>
    <div class="delivery-content">
      <div class="delivery-preview">
        <canvas
          ref="preview"
          :aria-label="tr('Export preview')"
          :style="{ aspectRatio: format.width + '/' + format.height }"
        ></canvas>
      </div>
      <div class="delivery-options">
        <div class="delivery-name">
          <h2>{{ tr(angle ? (angle.turn ? "Turntable" : "Your angle") : "Export") }}</h2>
          <p>
            {{ title }} &nbsp;·&nbsp; {{ lengthCaption }} s
            <template v-if="renderer.info.custom"> · {{ tr("My mix") }}</template>
          </p>
        </div>
        <div class="delivery-mode" role="group" :aria-label="tr('Export type')">
          <button
            v-for="t in modes"
            :key="t.id"
            :aria-pressed="mode === t.id"
            :disabled="busy"
            @click="mode = t.id"
            type="button"
          >
            {{ tr(t.label) }}
          </button>
        </div>
        <div class="delivery-length" v-if="mode !== 'still'" role="group" :aria-label="tr('Length')">
          <button
            type="button"
            v-for="v in options"
            :key="v.label"
            :aria-pressed="short === v.short"
            @click="chooseLength(v.short)"
            :disabled="busy"
          >
            {{ tr(v.label) }}<span>{{ v.edit.duration }} s</span>
          </button>
        </div>
        <fieldset :disabled="busy">
          <legend>{{ tr("Frame") }}</legend>
          <div class="delivery-frames">
            <button
              v-for="f in formats"
              :key="f.ratio"
              type="button"
              :aria-pressed="f.ratio === format.ratio"
              @click="format = f"
            >
              <i
                :style="{
                  width: (f.width / f.height > 1 ? 30 : (24 * f.width) / f.height) + 'px',
                  height: (f.width / f.height > 1 ? (30 * f.height) / f.width : 24) + 'px',
                }"
              ></i>
              <strong>{{ f.ratio }}</strong>
              <span>{{ tr(f.label) }}</span>
            </button>
          </div>
        </fieldset>
        <fieldset :disabled="busy">
          <legend>{{ tr("Graphics") }}</legend>
          <div class="delivery-titles">
            <button
              type="button"
              v-for="o in styles"
              :key="o.key"
              :aria-pressed="graphics === o.key"
              @click="graphics = o.key"
            >
              {{ tr(o.label) }}
            </button>
          </div>
        </fieldset>
        <div v-if="mode === 'clip'" class="delivery-sound" :class="{ pair: availableLog }">
          <label v-if="availableLog" class="delivery-audio replay-switch"
            >{{ tr("Build replay") }}<input type="checkbox" v-model="includeRun" :disabled="busy"
          /></label>
          <label class="delivery-audio"
            >{{ tr("Soundtrack") }}<input type="checkbox" v-model="music" :disabled="busy || audioFailed"
          /></label>
        </div>
        <label v-if="mode === 'cover' && graphics === 'story'" class="delivery-heading"
          >{{ tr("Title") }}
          <input type="text" :aria-label="tr('Title')" maxlength="36" v-model="heading" :placeholder="title" />
        </label>
        <p class="delivery-spec">
          {{ format.width }} × {{ format.height }} &nbsp;·&nbsp; {{ mode === "clip" ? "30 fps · MP4" : "PNG" }}
        </p>
        <template v-if="busy">
          <div role="status" class="completion">
            <b>{{ Math.round(pct * 100) }}%</b
            ><span>{{ pct > 0.999 ? tr("Finishing file") : tr("Rendering frames") }}</span>
            <button type="button" class="cancel-render" @click="cancel">{{ tr("Cancel") }}</button>
          </div>
          <progress :value="pct" max="1"></progress>
        </template>
        <button v-else type="button" class="save-film" @click="save">
          <StudioIcon name="download" :size="18" />{{
            done ? tr("Download again") : tr(mode === "clip" ? "Download MP4" : "Download PNG")
          }}
        </button>
        <p class="delivery-error" v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="done && !busy" class="delivery-message" role="status">
          {{ tr(mode === "clip" ? "MP4 ready" : "PNG ready") }} &nbsp;·&nbsp; {{ mb }} MB
        </p>
        <p v-else class="delivery-message">{{ tr("Rendered on this device. Nothing is uploaded.") }}</p>
      </div>
      <div class="delivery-scrub">
        <label v-if="mode === 'cover'" class="orbit">
          <span>{{ tr("Angle") }}</span>
          <input type="range" min="-180" max="180" step="1" v-model.number="yaw" :aria-label="tr('Angle')" />
          <span>{{ yaw }}°</span>
        </label>
        <div v-else class="preview-transport">
          <button
            v-if="mode === 'clip'"
            type="button"
            class="preview-toggle"
            :disabled="busy"
            :aria-label="tr(playing ? 'Pause' : previewTime >= edit.duration ? 'Replay' : 'Play')"
            @click="togglePlayback"
          >
            <StudioIcon :name="playing ? 'pause' : 'play'" :size="18" />
          </button>
          <input
            type="range"
            min="0"
            :max="edit.duration"
            step=".01"
            v-model.number="previewTime"
            :disabled="busy"
            :aria-label="tr('Preview frame')"
            @input="stopPlayback"
          />
          <span>{{ previewTime.toFixed(1) }} s</span>
        </div>
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from "vue";
import StudioIcon from "./StudioIcon.vue";
import { tr } from "../i18n";
import { editFilm } from "../creation/edit";
import { rotation, type DirectorView } from "../creation/framing";
import { Monitor } from "../creation/audio";
import { replayFrames } from "../creation/replay";
import { type Journal } from "../creation/journal";
import type { CreationScene } from "../creation/scene";
import { titleFrame, type Captions } from "../creation/titles";
const props = defineProps<{
  renderer: CreationScene;
  journal?: Journal;
  angle?: DirectorView;
  frame: HTMLCanvasElement;
  text: HTMLCanvasElement;
  title: string;
  audio: () => Promise<AudioBuffer | undefined>;
  audioFailed: boolean;
  initialTime: number;
}>();
const emit = defineEmits<{ close: [] }>();
const formats = [
  { label: "Feed", width: 1080, height: 1350, ratio: "4:5" },
  { label: "Wide", width: 1920, height: 1080, ratio: "16:9" },
  { label: "Vertical", width: 1044, height: 1856, ratio: "9:16" },
];
const styles = [
  { label: "Story", key: "story" },
  { label: "Logo", key: "minimal" },
  { label: "Clean", key: "clean" },
] as const;
const modes = [
  { label: "Video", id: "clip" },
  { label: "Cover", id: "cover" },
  { label: "Still", id: "still" },
] as const;
const mode = ref<(typeof modes)[number]["id"]>("clip");
const short = ref(false);
const cameraCuts = props.angle ? [] : props.renderer.cuts;
const options = [
  { short: false, label: "Full film", edit: editFilm(false, cameraCuts) },
  { short: true, label: "Highlights", edit: editFilm(true, cameraCuts) },
];
const includeRun = ref(false);
const availableLog = props.journal?.events.length ? props.journal : undefined;
const withLog = computed(() => availableLog && includeRun.value && mode.value !== "still");
const edit = computed(() =>
  withLog.value
    ? editFilm(short.value, cameraCuts, availableLog)
    : options[short.value && mode.value !== "still" ? 1 : 0].edit,
);
const lengthCaption = computed(() => Number(edit.value.duration.toFixed(2)));
let replay: ReturnType<typeof replayFrames> | undefined;
const heading = ref("");
const yaw = ref(
  props.angle
    ? Math.round(((props.angle.pan + (props.angle.turn ? rotation(props.angle.time) : 0) + 540) % 360) - 180)
    : 27,
);
const format = ref(formats[0]),
  graphics = ref<Captions>("story");
const preview = ref<HTMLCanvasElement>(),
  back = ref<HTMLButtonElement>();
const previewTime = ref(props.angle || (props.initialTime > 1 && props.initialTime < 30) ? props.initialTime : 9.2);
const pct = ref(0),
  busy = ref(false),
  error = ref(""),
  music = ref(!props.audioFailed),
  done = ref(false),
  mb = ref("");
let controller: AbortController | undefined;
let movie: string | undefined;
let playhead = 0;
// Downsample once for the visible preview. Letting CSS scale the high-resolution
// canvas down to a phone thumbnail skips narrow screen printing and bevels.
const out = document.createElement("canvas");
const mips: HTMLCanvasElement[] = [];
let observer: ResizeObserver | undefined;
function present() {
  const target = preview.value;
  if (!target || !target.parentElement) return;
  const { clientWidth: w, clientHeight: h } = target.parentElement;
  if (!w || !h) return;
  const s = Math.min(1, Math.min(w / out.width, h / out.height) * window.devicePixelRatio);
  const width = Math.round(out.width * s),
    height = Math.round(out.height * s);
  if (target.width !== width || target.height !== height) {
    target.width = width;
    target.height = height;
  }
  // Chrome can switch to a single bilinear tap for a GPU-backed canvas.
  // Limit each reduction to at most 2:1, including during live scrubbing.
  let from = out;
  for (let i = 0; from.width > width * 2; i++) {
    const step = (mips[i] ??= document.createElement("canvas"));
    const w = Math.ceil(from.width / 2),
      h = Math.ceil(from.height / 2);
    if (step.width !== w || step.height !== h) {
      step.width = w;
      step.height = h;
    }
    step.getContext("2d", { alpha: false })!.drawImage(from, 0, 0, w, h);
    from = step;
  }
  const ctx = target.getContext("2d", { alpha: false })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(from, 0, 0, width, height);
}
function paint(time: number, fps?: number) {
  const t = edit.value.source(time);
  const dim = format.value;
  if (out.width !== dim.width || out.height !== dim.height) {
    out.width = dim.width;
    out.height = dim.height;
  }
  if (props.text.width !== dim.width || props.text.height !== dim.height) {
    props.text.width = dim.width;
    props.text.height = dim.height;
  }
  props.renderer.resize(dim.width, dim.height);
  if (t < 0 && availableLog && replay) {
    replay.paint(time, props.renderer, props.frame, out);
    if (graphics.value !== "clean") {
      titleFrame(props.text, props.renderer, time, graphics.value, undefined, edit.value.duration, availableLog);
      out.getContext("2d")!.drawImage(props.text, 0, 0);
    }
    playhead = time;
    if (!fps) present();
    return;
  }
  const cover = mode.value === "cover";
  if (cover) {
    const portrait = dim.height > dim.width,
      story = graphics.value === "story";
    const stack = props.renderer.info.parts > 1;
    props.renderer.cover(
      {
        pan: yaw.value,
        elevation: props.angle?.elevation ?? (stack ? 19 : 36),
        step: "final",
        seconds: 0,
        zoom: 1,
        controls: {},
      },
      stack ? 2 : 4,
      story
        ? portrait
          ? { x: 0, y: -0.071, width: 1.07, height: 0.626 }
          : { x: -0.178, y: -0.012, width: 0.625, height: 0.8 }
        : { x: 0, y: -0.015, width: 1.02, height: 0.88 },
    );
  } else if (props.angle) props.renderer.direct(props.angle, t, fps);
  else if (fps) props.renderer.renderForExport(t, fps);
  else props.renderer.render(t);
  titleFrame(
    props.text,
    props.renderer,
    cover ? 9 : t,
    graphics.value,
    cover ? heading.value.trim() || props.title : undefined,
    lengthCaption.value,
    undefined,
    !!props.angle,
  );
  const ctx = out.getContext("2d", { alpha: false })!;
  ctx.drawImage(props.frame, 0, 0);
  if (graphics.value !== "clean") ctx.drawImage(props.text, 0, 0);
  playhead = time;
  if (!fps) present();
}
function drawPreview() {
  if (!preview.value || busy.value) return;
  paint(previewTime.value);
}
function chooseLength(v: boolean) {
  if (short.value !== v && !busy.value) {
    stopPlayback();
    short.value = v;
  }
}
const monitor = new Monitor();
const playing = ref(false);
let frameId = 0,
  generation = 0;
function stopPlayback() {
  generation++;
  cancelAnimationFrame(frameId);
  monitor.stop();
  playing.value = false;
}
async function togglePlayback() {
  if (playing.value) {
    stopPlayback();
    return;
  }
  if (mode.value !== "clip" || busy.value) return;
  const stamp = ++generation;
  playing.value = true;
  if (previewTime.value >= edit.value.duration - 0.005) previewTime.value = 0;
  if (music.value) {
    try {
      const [ready, track] = await Promise.all([monitor.unlock(), props.audio()]);
      if (generation !== stamp) return;
      if (ready && track) {
        monitor.buffer = edit.value.soundtrack(track);
        monitor.sync(previewTime.value);
      }
    } catch {
      /* The local preview remains usable without audio. */
    }
  }
  if (generation !== stamp) return;
  const begin = performance.now() - previewTime.value * 1000;
  const tick = () => {
    if (generation !== stamp) return;
    const seconds = monitor.position() ?? (performance.now() - begin) / 1000;
    previewTime.value = Math.min(edit.value.duration, Math.max(seconds, 0));
    if (previewTime.value >= edit.value.duration) stopPlayback();
    else frameId = requestAnimationFrame(tick);
  };
  frameId = requestAnimationFrame(tick);
}
function onVisibility() {
  if (document.hidden) stopPlayback();
}
let imageRequest = 0;
function discard() {
  imageRequest++;
  if (movie) URL.revokeObjectURL(movie);
  movie = undefined;
  error.value = "";
  done.value = false;
}
function download() {
  if (!movie) return;
  const a = document.createElement("a");
  const stem =
    props.title
      .replace(/[^a-z0-9_-]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "creation";
  const label =
    mode.value === "still"
      ? "at-" + Math.round(previewTime.value * 1000) + "ms"
      : "cover-" + (yaw.value < 0 ? "left" : "right") + Math.abs(yaw.value) + "deg";
  const ext = mode.value === "clip" ? ".mp4" : "-" + label + "-" + graphics.value + ".png";
  a.download =
    stem +
    (props.angle ? (props.angle.turn ? "-turntable" : "-my-angle") : "") +
    "-" +
    format.value.ratio.replace(":", "x") +
    (short.value && mode.value !== "still" ? "-highlights" : "") +
    (withLog.value ? "-replay" : "") +
    (props.renderer.info.custom ? "-my-mix" : "") +
    "-Bluedraft" +
    ext;
  a.href = movie;
  a.click();
}
async function save() {
  if (!preview.value || busy.value) return;
  stopPlayback();
  if (movie) {
    download();
    return;
  }
  error.value = "";
  if (mode.value !== "clip") {
    drawPreview();
    const modeAtClick = mode.value;
    const id = ++imageRequest;
    out.toBlob((file) => {
      if (!preview.value || id !== imageRequest || mode.value !== modeAtClick) return;
      if (!file) {
        error.value = tr("PNG unavailable");
        return;
      }
      movie = URL.createObjectURL(file);
      mb.value = (file.size / 1e6).toFixed(1);
      done.value = true;
      download();
    }, "image/png");
    return;
  }
  pct.value = 0;
  busy.value = true;
  const { signal } = (controller = new AbortController());
  try {
    const [{ encodeFilm }, track] = await Promise.all([
      import("../creation/encode"),
      music.value ? props.audio() : null,
      withLog.value ? replay?.available : null,
    ]);
    signal.throwIfAborted();
    if (music.value && !track) throw Error(tr("Sound unavailable"));
    const file = await encodeFilm({
      frame: out,
      audio: track ? edit.value.soundtrack(track) : null,
      signal,
      render: paint,
      edit: edit.value,
      progress: (f) => {
        pct.value = f;
        previewTime.value = playhead;
        present();
      },
    });
    signal.throwIfAborted();
    movie = URL.createObjectURL(file);
    mb.value = (file.size / 1e6).toFixed(1);
    done.value = true;
    download();
  } catch (e) {
    if (!signal.aborted) error.value = e instanceof Error ? tr(e.message) : String(e);
  } finally {
    busy.value = false;
    if (done.value) previewTime.value = edit.value.locate(29.68);
    drawPreview();
  }
}
function cancel() {
  controller?.abort();
}
function close() {
  if (!busy.value) emit("close");
}
function onKey(e: KeyboardEvent) {
  if (e.code === "Space" && mode.value === "clip" && !e.repeat && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    void togglePlayback();
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (busy.value) cancel();
    else close();
  }
}
watch(edit, (now, prev) => {
  if (now.intro && !prev.intro && availableLog) {
    replay ??= replayFrames(availableLog, drawPreview);
    previewTime.value = 0;
  } else {
    previewTime.value = now.locate(prev.source(previewTime.value));
  }
});
watch([format, graphics, music, mode, heading, yaw, short, includeRun], () => {
  stopPlayback();
  discard();
  drawPreview();
});
watch(previewTime, () => {
  if (mode.value === "still") discard();
  drawPreview();
});
watch(
  () => props.audioFailed,
  (failed) => {
    if (failed) music.value = false;
  },
);
onMounted(() => {
  document.addEventListener("visibilitychange", onVisibility);
  back.value?.focus();
  observer = new ResizeObserver(present);
  observer.observe(preview.value!.parentElement!);
  drawPreview();
});
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", onVisibility);
  stopPlayback();
  monitor.dispose();
  replay?.dispose();
  observer?.disconnect();
  cancel();
  discard();
});
</script>
<style scoped>
.delivery {
  --faint: #92a2b5;
  --hairline: #ffffff20;
  --aqua: #84ecfa;
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  color: #f6faff;
  z-index: 3;
  background: radial-gradient(ellipse at 32% 40%, #17252f 0%, #0c1015 60%, #080b0f 100%);
  font-size: 14px;
  overflow: auto;
}
.delivery button,
.delivery label {
  font: inherit;
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: inherit;
  border: none;
  background: none;
}
.delivery button:disabled,
.delivery input:disabled {
  opacity: 0.6;
  cursor: default;
}
.delivery button:focus-visible {
  outline: 2px solid var(--aqua);
  outline-offset: 3px;
}
.delivery-bar {
  padding: calc(env(safe-area-inset-top) + 14px) 3.1vw 14px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.delivery-back {
  height: 40px;
  padding: 0;
}
.delivery-bar > div {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--faint);
}
.delivery-content {
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  display: grid;
  align-content: center;
  grid-template-columns: minmax(0, 1fr) min(31vw, 350px);
  grid-template-rows: minmax(0, 1fr) 48px;
  column-gap: min(6vw, 90px);
  padding: 1vw 6vw max(32px, 5vh);
}
.delivery-preview {
  min-width: 0;
  min-height: 0;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}
.delivery-preview canvas {
  position: absolute;
  inset: 0;
  margin: auto;
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  box-shadow: 0 22px 62px #0007;
  outline: 1px solid #ffffff12;
  border-radius: 9px;
}
.delivery-scrub {
  grid-column: 1;
  display: grid;
  place-items: center;
}
.delivery-scrub input {
  accent-color: var(--aqua);
  height: 30px;
  max-width: 440px;
  width: 80%;
  cursor: pointer;
}
.preview-transport {
  display: flex;
  align-items: center;
  gap: 9px;
  width: min(100%, 520px);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.preview-transport span {
  min-width: 50px;
  text-align: right;
  color: #cee2e9;
}
.delivery-scrub .preview-transport input {
  flex: 1;
  min-width: 0;
  padding: 0;
  margin: 0;
}
.delivery .preview-toggle {
  height: 39px;
  width: 39px;
  flex-shrink: 0;
  color: var(--aqua);
  border-radius: 50%;
  background: #ffffff0a;
}
.delivery .preview-toggle:hover {
  background: #ffffff24;
}
.delivery-options {
  grid-column: 2;
  grid-row: 1/3;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-self: center;
  width: 100%;
  padding: 6px 0;
}
.delivery-name h2 {
  margin: 0 0 8px;
  font-size: clamp(26px, 3.2vw, 46px);
  line-height: 1.07;
  letter-spacing: -0.048em;
  color: #fff;
  font-weight: 610;
}
.delivery p {
  margin: 0;
  color: var(--faint);
  line-height: 1.5;
}
.delivery-name p {
  font-size: 15px;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.delivery fieldset {
  display: block;
  min-width: 0;
  border: 0;
  padding: 0;
  margin: 20px 0 0;
}
.delivery legend {
  font-size: 13px;
  font-weight: 570;
  color: #f0f5f8;
  padding: 0 0 12px;
}
.delivery-frames,
.delivery-titles {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 7px;
}
.delivery-frames button,
.delivery-titles button {
  min-width: 0;
  min-height: 41px;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  padding: 8px 2px;
  font-size: 13px;
  background: #ffffff06;
}
.delivery-frames button {
  height: 100px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.delivery-frames i {
  border-radius: 3px;
  border: 1.5px solid currentColor;
  margin-bottom: 7px;
  background: #ffffff09;
}
.delivery-frames span {
  color: var(--faint);
  font-size: 12px;
}
.delivery button[aria-pressed="true"],
.delivery button[aria-pressed="true"] span {
  color: var(--aqua);
  border-color: #76ecff;
  background: #21dfff0c;
}
.delivery button[aria-pressed="false"]:hover {
  border-color: #ffffff61;
}
.delivery-mode {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
  background: #0003;
  border-radius: 28px;
  border: 1px solid var(--hairline);
  padding: 3px;
  margin-top: 20px;
}
.delivery .delivery-mode button {
  min-height: 36px;
  border-radius: 24px;
  font-size: 13px;
  letter-spacing: 0.007em;
}
.delivery .delivery-mode [aria-pressed="true"] {
  background: #e7f9ff;
  color: #0c1a25;
  font-weight: 600;
}
.delivery-length {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
  margin-top: 12px;
}
.delivery .delivery-length button {
  justify-content: space-between;
  gap: 5px;
  min-width: 0;
  min-height: 40px;
  font-size: 13px;
  line-height: 1.15;
  border-radius: 10px;
  border: 1px solid var(--hairline);
  background: #ffffff06;
  padding: 6px 10px;
}
.delivery .delivery-length button[aria-pressed="true"] {
  border-color: #76ecff;
  background: #21dfff0c;
}
.delivery-length button span {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--faint);
}
.delivery .delivery-heading {
  font-size: 13px;
  justify-content: start;
  margin-top: 16px;
}
.delivery .delivery-heading input {
  display: block;
  flex: 1;
  background: #0002;
  border: 1px solid #cfeeff40;
  color: white;
  font: inherit;
  margin: 0;
  border-radius: 8px;
  padding: 11px 12px;
  min-width: 0;
}
.delivery .delivery-heading input::placeholder {
  color: #bacada;
}
.delivery .orbit {
  width: 94%;
  max-width: 540px;
  display: flex;
  gap: 15px;
  align-items: center;
  font-size: 13px;
  color: #d5dfec;
  font-variant-numeric: tabular-nums;
}
.orbit span:last-child {
  min-width: 34px;
}
.delivery-sound.pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 14px;
}
.delivery-sound.pair .delivery-audio {
  min-width: 0;
  line-height: 1.15;
  column-gap: 7px;
  font-size: 13px;
}
.delivery .delivery-audio {
  justify-content: space-between;
  padding: 20px 0;
  border-bottom: 1px solid var(--hairline);
  font-weight: 520;
}
.delivery-audio input {
  flex: none;
  appearance: none;
  display: block;
  box-sizing: border-box;
  border: none;
  background: #34414b;
  width: 37px;
  height: 22px;
  border-radius: 25px;
  cursor: pointer;
  margin: 0;
  padding: 3px;
}
.delivery-audio input:before {
  content: "";
  display: block;
  border-radius: 50%;
  height: 16px;
  width: 16px;
  background: #fff;
}
.delivery-audio input:checked {
  background: var(--aqua);
}
.delivery-audio input:checked:before {
  transform: translateX(15px);
  background: #0e1b20;
}
.delivery .delivery-spec {
  font-size: 13px;
  margin: 19px 0;
  text-align: center;
}
.delivery .save-film {
  background: var(--aqua);
  color: #06151c;
  font-weight: 620;
  width: 100%;
  padding: 15px;
  border-radius: 12px;
}
.delivery .save-film:hover {
  filter: brightness(1.09);
}
.delivery .delivery-message,
.delivery .delivery-error {
  margin-top: 12px;
  min-height: 19px;
  font-size: 12px;
  text-align: center;
}
.delivery .delivery-error {
  color: #ffac9f;
}
.completion {
  display: flex;
  gap: 10px;
  align-items: center;
  min-height: 36px;
}
.completion b {
  font-variant-numeric: tabular-nums;
  color: var(--aqua);
}
.delivery .cancel-render {
  margin-left: auto;
  min-height: 37px;
  color: var(--faint);
}
.delivery progress {
  height: 10px;
  width: 100%;
  accent-color: var(--aqua);
}
@media (min-width: 831px) and (max-height: 840px) {
  .delivery-name h2 {
    font-size: 33px;
  }
  .delivery-frames button {
    height: 78px;
  }
  .delivery-content {
    padding-bottom: 20px;
  }
  .delivery fieldset {
    margin-top: 13px;
  }
  .delivery .delivery-spec {
    margin: 11px 0;
  }
  .delivery .delivery-audio {
    padding: 13px 0;
  }
  .delivery-mode {
    margin-top: 12px;
  }
  .delivery-bar {
    padding-block: 7px;
  }
  .delivery legend {
    padding-bottom: 7px;
  }
}
@media (max-width: 830px), (max-height: 685px) {
  .delivery-length {
    margin-top: 8px;
  }
  .delivery .delivery-length button {
    font-size: 12px;
    min-height: 36px;
    padding: 4px 8px;
  }
  .delivery .preview-toggle {
    height: 34px;
    width: 34px;
  }
  .delivery-content {
    flex: auto;
    min-height: max-content;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding: 0 18px max(25px, env(safe-area-inset-bottom));
  }
  .delivery-mode {
    margin-top: 12px;
  }
  .delivery-preview {
    height: clamp(150px, 26vh, 300px);
    min-height: 144px;
  }
  .delivery-scrub {
    order: 1;
    min-height: 35px;
  }
  .delivery-options {
    order: 2;
    max-width: 420px;
    padding: 0;
  }
  .delivery-name {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 13px;
  }
  .delivery-name h2 {
    font-size: 23px;
    margin: 0;
  }
  .delivery-name p {
    font-size: 12px;
  }
  .delivery fieldset {
    margin-top: 16px;
  }
  .delivery-frames button {
    height: 80px;
  }
  .delivery-frames i {
    margin-bottom: 2px;
  }
  .delivery legend {
    padding-bottom: 7px;
  }
  .delivery-bar {
    padding-block: calc(4px + env(safe-area-inset-top)) 5px;
  }
  .delivery .delivery-spec {
    margin: 12px 0;
  }
  .delivery .delivery-audio {
    padding: 14px 0;
  }
}
@media (max-width: 830px) and (max-height: 749px) {
  .delivery-preview {
    height: clamp(120px, 26vh, 177px);
    min-height: 0;
  }
  .delivery-bar {
    padding-top: max(2px, env(safe-area-inset-top));
    padding-bottom: 0;
  }
  .delivery-scrub {
    min-height: 30px;
  }
  .delivery-frames i,
  .delivery-name h2 {
    display: none;
  }
  .delivery-mode {
    margin-top: 8px;
  }
  .delivery-frames button {
    height: 51px;
    gap: 2px;
    padding: 4px;
  }
  .delivery-frames span,
  .delivery-frames strong {
    font-size: 12px;
  }
  .delivery legend {
    padding-bottom: 4px;
    font-size: 12px;
  }
  .delivery fieldset {
    margin-top: 10px;
  }
  .delivery .delivery-audio {
    padding: 10px 0;
  }
  .delivery .delivery-spec {
    margin: 6px 0;
  }
  .delivery .save-film {
    padding: 11px 10px;
    min-height: 44px;
  }
  .delivery .delivery-message,
  .delivery .delivery-error {
    margin-top: 6px;
  }
  .delivery .delivery-mode button {
    font-size: 12px;
    padding: 0 3px;
  }
  .delivery .delivery-titles button {
    font-size: 12px;
  }
}
@media (max-width: 530px) and (max-height: 620px) {
  .delivery-preview {
    height: 106px;
  }
  .delivery-name {
    display: none;
  }
  .delivery .delivery-length button {
    min-height: 33px;
  }
  .delivery-mode {
    margin-top: 5px;
  }
  .delivery fieldset {
    margin-top: 6px;
  }
  .delivery .delivery-spec {
    margin: 4px 0;
  }
  .delivery-content {
    padding-bottom: 10px;
  }
}
@media (min-width: 655px) and (max-height: 685px) and (min-aspect-ratio: 4/3) {
  .delivery {
    overflow: hidden;
  }
  .delivery-content {
    min-height: 0;
    display: grid;
    flex: 1;
    grid-template-columns: 1fr min(47vw, 420px);
    column-gap: 4vw;
    grid-template-rows: minmax(0, 1fr) 44px;
    padding: 0 3.5vw max(8px, env(safe-area-inset-bottom));
  }
  .delivery-options {
    min-height: 0;
    align-self: stretch;
    overflow: auto;
    justify-content: flex-start;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    padding: 0 8px 15px;
    box-sizing: border-box;
  }
  .delivery-preview {
    height: auto;
    min-height: 0;
  }
  .delivery-scrub {
    grid-row: 2;
  }
  .delivery fieldset {
    margin-top: 10px;
  }
  .delivery-mode {
    margin-top: 6px;
  }
  .delivery-frames i {
    display: none;
  }
  .delivery-frames button {
    height: 48px;
    gap: 2px;
    padding: 3px;
  }
  .delivery .delivery-audio {
    padding: 8px 0;
  }
  .delivery .delivery-spec {
    margin: 5px 0;
  }
  .delivery legend {
    font-size: 12px;
    padding-bottom: 4px;
  }
  .delivery .save-film {
    padding: 11px;
    min-height: 40px;
  }
  .delivery .delivery-message {
    margin-top: 6px;
  }
}
@media (min-width: 655px) and (max-height: 426px) and (min-aspect-ratio: 4/3) {
  .delivery-name {
    display: none;
  }
  .delivery-mode {
    margin-top: 1px;
  }
  .delivery .delivery-options fieldset {
    margin-top: 8px;
  }
  .delivery .delivery-spec {
    font-size: 12px;
  }
  .delivery .delivery-audio,
  .delivery .delivery-heading {
    min-height: 28px;
    padding: 6px 0;
    margin: 0;
  }
}
</style>
