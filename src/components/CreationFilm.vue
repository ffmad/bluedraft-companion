<template>
  <dialog
    ref="root"
    class="creation-film"
    :data-look="JSON.stringify({version:1,...shaderSettings})"
    :aria-label="tr('Creation film')"
    :data-backend="ready && scene?.backend"
    :data-context="ready && scene?.context"
    :class="{ clean: running && !controls && !handling && !labOpen, pristine, ended: time >= DURATION }"
    @cancel.prevent="cancelDialog"
    @mousemove="showControls"
    @pointerdown="showControls"
    @keydown.stop="onKey"
    @focusin="keyboardFocus"
  >
    <canvas
      ref="screen"
      :style="{ visibility: ready ? 'visible' : 'hidden' }"
      class="film-screen"
      @click="toggle"
      :aria-label="title"
    />
    <canvas v-show="!handling" ref="lettering" class="film-lettering" aria-hidden="true" />
    <FilmPrelude v-if="!ready && job && !error" :job="job" />
    <div v-else-if="!ready && poster && !error" class="curtain" role="status">
      <div ref="posterHost" aria-hidden="true"></div>
      <span>{{tr("Preparing the stage")}}</span>
      <button type="button" :aria-label="tr('Close')" @click="leave">✕</button>
    </div>
    <div v-else-if="!ready" class="pending" role="status">
      <div v-if="!error" class="spindle"></div>
      <b>{{ error ? tr("Film unavailable") : tr("Preparing the stage") }}</b>
      <span>{{ error || title }}</span>
      <button v-if="error" @click="load(!!job)">{{ tr("Retry") }}</button>
      <button v-if="error && job" @click="load(false)">{{ tr("Watch saved model") }}</button>
    </div>
    <div
      class="cue-live"
      v-if="ready && finale && running && scene?.hasDeck && audible && time >= 17 && time < 19.9"
      role="status"
    >
      <i />{{ tr("Play live") }} · {{ Math.ceil(startAt - time) }} s
    </div>
    <HandsOn
      :slot="slot"
      v-if="handling && scene && screen"
      :renderer="scene"
      :frame="screen"
      :quiet="explicitMute"
      :audio="sourceTrack"
      :score="getAudio"
      :resume="angle"
      @close="closeHands"
      @take="acceptTake"
      @angle="exportAngle"
    />
    <FilmExport
      v-if="exporting && scene && screen && lettering"
      :renderer="scene"
      :frame="screen"
      :text="lettering"
      :journal="log"
      :angle="angle"
      :initial-time="angle?.time ?? time"
      :title="title"
      :audio-failed="soundFailed"
      :audio="getAudio"
      @close="closeExport"
    />
    <ShaderLab v-if="labOpen && ready && scene && !handling && !exporting"
      floating :status="lookStatus" :can-save="canSaveLook" :plan="effects" :settings="shaderSettings" :fps="running ? displayFps : 0"
      @change="tune" @commit="storeLook" @close="labOpen = false">
      <details v-if="project && !run && previewModel">
        <summary>Offline preview</summary>
        <small>Includes the full model and the current look. No build verification is claimed.</small>
        <button type="button" class="preview-player" :disabled="packing" @click="savePlayer(true)">{{packing?'Preparing…':'Download preview HTML'}}</button>
        <small v-if="playerError" role="alert">Could not package this preview.</small>
      </details>
    </ShaderLab>
    <div v-show="!handling" class="film-toolbar film-ui" :inert="exporting">
      <button class="film-round" :title="tr('Back to project')" :aria-label="tr('Back to project')" @click="leave">
        <StudioIcon name="arrow-left" :size="20" />
      </button>
      <div>
        <span v-if="!run || !ready">{{ previewPlayer ? "Model preview" : tr("Creation film") }}</span>
        <button v-else type="button" class="film-run" :aria-expanded="proof" @click="toggleProof">
          {{ tr(run.preview ? "Preview build" : "Rebuilt") }} · {{ (run.elapsed / 1000).toFixed(2) }} s
          <span aria-hidden="true">⌄</span></button
        ><strong>{{ title }}</strong>
      </div>
      <button
        v-if="ready && scene && !scene.hasDeck"
        class="film-look"
        type="button"
        :aria-label="tr('Paper and ink')"
        :aria-pressed="paper"
        :title="tr('Paper and ink')"
        @click="changeLook"
      >
        <span aria-hidden="true" />{{ tr(paper ? "Paper" : "Technical") }}
      </button>
      <button v-if="ready && effects.length" type="button" class="film-shaders"
        aria-label="Shader lab" :aria-expanded="labOpen" @click="labOpen = !labOpen; proof = false">
        <StudioIcon name="sliders" :size="17"/><span>Shaders</span>
      </button>
      <button
        type="button"
        class="fresh-film"
        v-if="revision && ready"
        @click="load(true)"
        :title="tr('Rebuild & play')"
        :aria-label="tr('Rebuild & play')"
      >
        <StudioIcon name="refresh" :size="17" /><span>{{ tr("Rebuild & play") }}</span>
      </button>
      <button
        type="button"
        class="open-delivery"
        ref="exportButton"
        v-if="ready"
        @click="openExport"
        :aria-label="tr('Export film')"
      >
        <StudioIcon name="download" :size="17" /><span>{{ tr("Export MP4") }}</span>
      </button>
      <button
        class="film-round film-audio"
        :class="{ on: audible }"
        :title="soundLabel"
        :aria-label="soundLabel"
        :aria-pressed="audible"
        :disabled="soundFailed"
        @click="sound"
      >
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M3 9v6h4l5 4V5L7 9z" />
          <path v-if="audible" d="M15.5 8a6 6 0 0 1 0 8M18.5 5a10 10 0 0 1 0 14" />
          <path v-else d="M16.5 9.5l5 5m0-5-5 5" />
        </svg>
      </button>
      <button
        class="film-round film-expand"
        v-if="fullscreenAvailable"
        @click="fullscreen"
        :aria-label="tr('Full screen')"
        :title="tr('Full screen')"
      >
        <StudioIcon name="maximize" :size="19" />
      </button>
    </div>
    <div v-if="proof && run && ready" class="film-proof film-ui" :inert="exporting">
      <p>{{ tr("From a saved blueprint") }} · {{ run.revision.slice(0, 8) }}</p>
      <dl>
        <dt>{{ tr("Native build") }}</dt>
        <dd>{{ (run.compute / 1000).toFixed(2) }} s</dd>
        <dt>{{ tr("Cached stages") }}</dt>
        <dd>{{ run.cached }}</dd>
        <dt>{{ tr("Closed meshes") }}</dt>
        <dd>{{ run.checks.verify_geo.closed }} / {{ run.checks.verify_geo.meshes }}</dd>
        <dt>{{ tr("Joint sweeps") }}</dt>
        <dd>{{ run.checks.verify_geo.sweeps }}</dd>
        <dt>{{ tr("Advisories") }}</dt>
        <dd>{{ Object.values(run.checks).reduce((n, c) => n + c.p1, 0) }}</dd>
        <dt>{{ tr("glTF errors") }}</dt>
        <dd>{{ run.gltf.errors }}</dd>
      </dl>
      <p>SHA-256 · {{ run.sha.slice(0, 16) }}</p>
      <button v-if="verifiedModel" type="button" class="run-model" @click="saveModel">
        <StudioIcon name="cube" :size="16" />{{ tr("Download model") }} · GLB
      </button>
      <button type="button" class="run-report" @click="saveProof">
        <StudioIcon name="download" :size="16" />{{ tr("Download build report") }}
      </button>
      <div class="player-export" v-if="verifiedModel && !run.preview">
        <button
          type="button"
          class="run-player"
          :disabled="packing"
          aria-describedby="player-disclosure"
          @click="savePlayer(false)"
        >
          <StudioIcon name="play" :size="16" />{{ tr(packing ? "Preparing the stage" : "Save interactive player") }} ·
          HTML
        </button>
        <p id="player-disclosure">{{ tr("Includes the full 3D model. Anyone with the file can extract it.") }}</p>
        <p role="alert" v-if="playerError">{{ tr("Could not save the player.") }}</p>
      </div>
    </div>
    <div v-if="ready && !handling" class="transport film-ui" :inert="exporting">
      <div class="film-actions">
        <div v-if="recorded && scene?.hasDeck" class="mix-mode" role="group" :aria-label="tr('Performance')">
          <button type="button" @click="reviewMix(false)" :aria-pressed="!remix">{{ tr("Original") }}</button>
          <button type="button" @click="reviewMix(true)" :aria-pressed="remix">{{ tr("My mix") }}</button>
        </div>
        <button
          v-if="scene"
          ref="tryButton"
          type="button"
          class="go-hands"
          :class="{ finished: time >= DURATION }"
          @click="enterHands"
        >
          <StudioIcon name="hand" :size="17" />{{ tr(scene.hasDeck ? "Play the deck" : "Explore in 3D") }}
        </button>
      </div>
      <div class="cue-track">
        <button
          v-for="(item, i) in chapters"
          :key="item.at"
          :class="{ selected: i === chapterAt(time) }"
          :aria-current="i === chapterAt(time) ? 'step' : undefined"
          @click="seek(item.at)"
          :title="clock(item.at)"
        >
          <small>{{ String(i + 1).padStart(2, "0") }}</small
          >{{ tr(chapterName(i, scene?.info)) }}
        </button>
      </div>
      <div class="deck">
        <button
          class="film-round primary"
          :aria-label="tr(running ? 'Pause' : time >= DURATION ? 'Replay' : 'Play')"
          @click="toggle"
        >
          <StudioIcon :name="running ? 'pause' : time >= DURATION ? 'refresh' : 'play'" :size="19" />
        </button>
        <time>{{ clock(time) }}</time>
        <input
          :aria-label="tr('Film position')"
          type="range"
          min="0"
          :max="DURATION"
          step="0.01"
          :value="time"
          @input="seek(Number(($event.target as HTMLInputElement).value))"
          :style="{ '--played': (time * 100) / DURATION + '%' }"
          :aria-valuetext="clock(time)"
        />
        <time>{{ clock(DURATION) }}</time>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { buildProof, performBuild, type LiveStatus, type RunReceipt } from "../creation/live";
import ShaderLab from "../shaders/ShaderLab.vue";
import { playerPrefix } from "../shaders/playerLook.ts";
import { normalizeShaders } from "@bluedraft/brain/shaders.mjs";
import type { Settings, Recommendation } from "@bluedraft/brain/shaders.mjs";
import FilmPrelude from "./FilmPrelude.vue";
import HandsOn from "./HandsOn.vue";
import FilmExport from "./FilmExport.vue";
import { watch, ref, shallowRef, onMounted, onBeforeUnmount, computed, nextTick } from "vue";
import { mixTrack, startAt, length as setSeconds, type Take } from "../creation/take";
import { tr } from "../i18n";
import { observeRun, type Journal } from "../creation/journal";
import StudioIcon from "./StudioIcon.vue";
import { chapterAt, chapterName, chapters, clamp, DURATION } from "../creation/score";
import { titleFrame, type Captions } from "../creation/titles";
import type { DirectorView } from "../creation/framing";
import { Monitor, scoreBuffer, type LiveSlot } from "../creation/audio";
import { openFilm, type CreationScene } from "../creation/scene";
const props = defineProps<{
  source: string | ArrayBuffer;
  poster?: HTMLCanvasElement;
  label: string;
  project: string;
  surfaceHints?:Record<string,string>;
  previewPlayer?:boolean;
  look?: Settings;
  lookStatus?: string;
  canSaveLook?: boolean;
  revision?: string;
  variant?: string;
  perform?: boolean;
  live?: boolean;
  handsFirst?: boolean;
  mix?: { take: Take; enabled: boolean };
}>();
const emit = defineEmits<{ mounted: []; "preview-look":[value:Settings]; "save-look":[]; close: []; mix: [take: Take, enabled: boolean] }>();
const finale = ref(!!props.live);
const slot = shallowRef<LiveSlot>();
const root = ref<HTMLDialogElement>();
const screen = ref<HTMLCanvasElement>();
const posterHost=ref<HTMLElement>();
watch(posterHost,host=>{if(host&&props.poster)host.replaceChildren(props.poster)},{flush:"post"});
const lettering = ref<HTMLCanvasElement>();
const labOpen = ref(false);
const effects = shallowRef<Recommendation[]>([]);
const shaderSettings = ref<Settings>(normalizeShaders(props.look));
const displayFps = ref(0);
let fpsFrom = 0, frameCount = 0;
function storeLook() {
  emit("save-look");
}
function tune(v: Settings) {
  emit("preview-look",v);
  applyLook(v);
}
watch(()=>props.look, look=>{
  if (JSON.stringify(look)!==JSON.stringify(shaderSettings.value)) applyLook(normalizeShaders(look));
});
function applyLook(v: Settings) {
  shaderSettings.value = v;
  scene?.shaders.apply(v);
  if (!running.value) draw(time.value);
}
const paper = ref(false);
function changeLook() {
  if (!scene) return;
  paper.value = !paper.value;
  scene.setPresentation(paper.value ? "paper" : "technical");
  draw(time.value);
  showControls();
}
const captions = ref<Captions>("story");
const pristine = ref(true),
  controls = ref(true),
  time = ref(0),
  ready = ref(false),
  running = ref(false),
  error = ref("");
const exporting = ref(false);
const handling = ref(false),
  explicitMute = ref(false);
const tryButton = ref<HTMLButtonElement>();
let original: AudioBuffer | undefined, edited: AudioBuffer | undefined;
const recorded = shallowRef<Take | undefined>(props.mix?.take);
const remix = ref(props.mix?.enabled ?? false);
async function sourceTrack() {
  await soundReady;
  return original;
}
async function acceptTake(t: Take) {
  if (!original || !scene?.hasDeck) return;
  recorded.value = t;
  edited = mixTrack(original, t);
  if (slot.value) {
    remix.value = true;
    applyMix();
    emit("mix", t, true);
    await closeHands();
    return;
  }
  if (!audible.value) void sound();
  await closeHands();
  reviewMix(true);
}
function applyMix() {
  const active = remix.value && scene?.hasDeck && recorded.value;
  monitor.buffer = active ? edited : original;
  scene?.setTake(active || undefined);
}
function reviewMix(enabled: boolean) {
  pause();
  remix.value = enabled;
  if (recorded.value) emit("mix", recorded.value, enabled);
  applyMix();
  seek(startAt - 0.47);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches && !document.hidden) play(true);
}
const angle = ref<DirectorView>();
function exportAngle(view: DirectorView) {
  angle.value = view;
  handling.value = false;
  openExport();
}
function enterHands() {
  proof.value = false;
  pause();
  handling.value = true;
}
async function closeHands() {
  if (!handling.value) return;
  const live = slot.value;
  angle.value = undefined;
  handling.value = false;
  slot.value = undefined;
  await nextTick();
  if (live) {
    live.restore();
    if (running.value) {
      time.value = monitor.position() ?? (performance.now() - epoch) / 1000;
      controls.value = false;
      clearTimeout(timer);
    }
  }
  size();
  if (!live) tryButton.value?.focus();
  else if (running.value) frame = requestAnimationFrame(tick);
}
const job = shallowRef<LiveStatus>(),
  run = ref<RunReceipt>(),
  proof = ref(false);
let verifiedModel: ArrayBuffer | undefined;
function saveModel() {
  if (!verifiedModel || !run.value) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([verifiedModel], { type: "model/gltf-binary" }));
  a.download = ["Bluedraft", props.variant, run.value.sha.slice(0, 12)].filter(Boolean).join("-") + ".glb";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
const packing = ref(false),
  playerError = ref(false);
let previewModel:ArrayBuffer|undefined;
async function savePlayer(preview=false) {
  const model = preview ? previewModel : verifiedModel,
    build = run.value,
    signal = iterator?.signal;
  if (!model || packing.value || signal?.aborted) return;
  if (preview ? (!props.project || !!build) : (!build || build.preview)) return;
  const snapshot=normalizeShaders(shaderSettings.value);
  packing.value = true;
  playerError.value = false;
  try {
    const response = await fetch("/creation-player.json", { signal, cache: "no-cache", redirect: "error" });
    if (!response.ok) throw Error();
    const { prefix, suffix } = await response.json();
    if (!prefix?.startsWith("<!doctype html>") || !suffix?.endsWith("</html>")) throw Error();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.readAsDataURL(new Blob([model]));
    });
    if (signal?.aborted || build !== run.value || !data) return;
    const a = document.createElement("a");
    const head=playerPrefix(prefix,snapshot);
    a.href = URL.createObjectURL(new Blob([preview?head.replace('id="bd-model"','id="bd-model" data-preview="1"'):head, data, suffix], { type: "text/html;charset=utf-8" }));
    a.download = preview ? "Bluedraft-preview.html" : ["Bluedraft", props.variant, build!.sha.slice(0, 12), "player"].filter(Boolean).join("-") + ".html";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  } catch {
    if (!signal?.aborted) playerError.value = true;
  } finally {
    packing.value = false;
  }
}
function saveProof() {
  if (!run.value) return;
  const result = buildProof(run.value, log.value);
  const file = new Blob([JSON.stringify(result, null, 2) + "\n"], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = "Bluedraft-" + run.value.sha.slice(0, 12) + "-run.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
function toggleProof() {
  labOpen.value = false;
  pause();
  proof.value = !proof.value;
}
const exportButton = ref<HTMLButtonElement>();
const monitor = new Monitor();
async function getAudio() {
  await soundReady;
  return monitor.buffer;
}
function openExport() {
  proof.value = false;
  pause();
  exporting.value = true;
}
async function closeExport() {
  exporting.value = false;
  if (angle.value) {
    handling.value = true;
    return;
  }
  await nextTick();
  size();
  exportButton.value?.focus();
}
function cancelDialog() {
  if (handling.value) void closeHands();
  else if (!exporting.value) leave();
}
const audioLifetime = new AbortController();
const soundFailed = ref(false),
  audible = ref(false);
const soundLabel = computed(() =>
  tr(soundFailed.value ? "Sound unavailable" : audible.value ? "Mute" : "Enable sound"),
);
async function sound() {
  if (audible.value) {
    explicitMute.value = true;
    audible.value = false;
    monitor.stop();
    return;
  }
  explicitMute.value = false;
  try {
    audible.value = await monitor.unlock();
    if (running.value) monitor.sync(time.value);
    else if (job.value && !ready.value) displayProgress(job.value);
  } catch {
    audible.value = false;
    soundFailed.value = true;
  }
}
const fullscreenAvailable = !!document.fullscreenEnabled;
const title = computed(() =>
  [(ready.value && scene?.info.title) || props.label.replace(/[_]+/g, " "), props.variant].filter(Boolean).join(" · "),
);
const clock = (t: number) => "0:" + String(Math.floor(t)).padStart(2, "0");
let scene: CreationScene | undefined;
let epoch = 0,
  frame = 0,
  timer = 0,
  iterator: AbortController | undefined;
let observer: ResizeObserver | undefined;
let preparing = false;
function size() {
  if (!screen.value || !scene || exporting.value || handling.value || preparing) return;
  const { clientWidth: w, clientHeight: h } = screen.value;
  if (!w || !h) return;
  const factor = Math.min(window.devicePixelRatio || 1, Math.sqrt(2270000 / (w * h)), 2);
  scene.resize(Math.round(w * factor), Math.round(h * factor));
  lettering.value!.width = screen.value.width;
  lettering.value!.height = screen.value.height;
  draw(time.value);
}
function draw(t: number) {
  time.value = clamp(t, DURATION);
  // The exported loop returns to its macro opening. End the interactive
  // player with the complete object in reach, ready to enter the instrument.
  if (scene && scene.context !== "cafe" && time.value === DURATION) {
    const h = screen.value!.clientHeight;
    scene.cover(
      {
        pan: scene.hasDeck ? -15 : 23,
        elevation: scene.hasDeck ? 49 : 31,
        zoom: 1,
        step: "final",
        seconds: 0,
        controls: {},
      },
      4,
      { x: 0, y: h > 475 ? 0.062 : 0, width: 0.91, height: h > 475 ? 0.593 : 0.687 },
    );
    return;
  }
  scene?.render(time.value);
  if (scene && lettering.value) titleFrame(lettering.value, scene, time.value, captions.value);
}
function tick() {
  if (labOpen.value && running.value) {
    const now = performance.now();
    if (!fpsFrom) fpsFrom = now;
    else if (++frameCount && now - fpsFrom >= 500) {
      displayFps.value = Math.round(1000*frameCount/(now-fpsFrom));
      frameCount = 0;
      fpsFrom = now;
    }
  } else { frameCount = fpsFrom = 0; }
  if (!running.value) return;
  draw(monitor.position() ?? (performance.now() - epoch) / 1000);
  if (time.value >= DURATION) {
    pause();
    return;
  }
  // A live finale is one explicit performance on this visit. Never arm
  // from the URL, playback of a mix, a repeated loop, or a muted track.
  if (finale.value && time.value >= 19.88) {
    finale.value = false;
    if (scene?.hasDeck && audible.value && original && time.value < startAt - 0.3) {
      const punch = monitor.slot(startAt, setSeconds);
      if (punch) {
        slot.value = punch;
        handling.value = true;
        return;
      }
    }
  }
  frame = requestAnimationFrame(tick);
}
function showControls() {
  pristine.value = false;
  controls.value = true;
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    controls.value = false;
  }, 1750);
}
function keyboardFocus(e: FocusEvent) {
  if ((e.target as HTMLElement)?.matches(":focus-visible")) showControls();
}
function pause() {
  displayFps.value = frameCount = fpsFrom = 0;
  monitor.stop();
  running.value = false;
  controls.value = true;
  cancelAnimationFrame(frame);
}
function play(intro = false) {
  if (!ready.value || running.value) return;
  proof.value = false;
  if (time.value >= DURATION) draw(0);
  epoch = performance.now() - time.value * 1000;
  running.value = true;
  if (audible.value) monitor.sync(time.value);
  frame = requestAnimationFrame(tick);
  if (intro) {
    pristine.value = true;
    controls.value = false;
    clearTimeout(timer);
  } else showControls();
}
function toggle() {
  running.value ? pause() : play();
}
function seek(t: number) {
  draw(t);
  if (audible.value && running.value) monitor.sync(time.value);
  epoch = performance.now() - time.value * 1000;
  showControls();
}
function leave() {
  pause();
  emit("close");
}
async function fullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await root.value?.requestFullscreen();
}
function onKey(e: KeyboardEvent) {
  if (handling.value || exporting.value || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape" && labOpen.value) { e.preventDefault(); labOpen.value = false; return; }
  if (e.key === "Escape" && proof.value) {
    e.preventDefault();
    proof.value = false;
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    leave();
    return;
  }
  if (!ready.value) return;
  if (e.key === " " && !(e.target as HTMLElement).closest("button")) toggle();
  else if (e.key === "ArrowRight" || e.key === "ArrowLeft") seek(time.value + (e.key === "ArrowRight" ? 1 : -1));
  else if (e.key.toLowerCase() === "f" && fullscreenAvailable) void fullscreen();
  else if (e.key.toLowerCase() === "m") void sound();
  else if (/^[1-5]$/.test(e.key)) seek(chapters[Number(e.key) - 1].at);
  else return;
  e.preventDefault();
}
function onVisibility() {
  if (!document.hidden) return;
  pause();
  if (slot.value) void closeHands();
}
let lastTone = -1;
let recording: ReturnType<typeof observeRun> | undefined;
const log = shallowRef<Journal>();
function displayProgress(status: LiveStatus) {
  job.value = status;
  recording?.record(status);
  const tone = recording?.currentTone() ?? -1;
  if (!document.hidden && audible.value && tone > lastTone) {
    monitor.progress(tone);
    lastTone = tone;
  }
}
function reset(unmount = false) {
  pause();
  iterator?.abort();
  scene?.dispose(unmount);
  scene = undefined;
  labOpen.value = false;
  ready.value = false;
}
async function load(fresh = false) {
  if (exporting.value) return;
  reset();
  time.value = 0;
  proof.value = false;
  run.value = undefined;
  verifiedModel = undefined;
  playerError.value = false;
  lastTone = -1;
  log.value = undefined;
  recording = fresh ? observeRun() : undefined;
  job.value = fresh ? { available: true } : undefined;
  if (job.value) displayProgress(job.value);
  error.value = "";
  const controller = (iterator = new AbortController());
  try {
    const canvas = screen.value!;
    let input: string | ArrayBuffer = props.source;
    if (fresh) {
      if (!props.revision) throw Error(tr("Prepare a local blueprint before rebuilding."));
      const result = await performBuild(
        props.project,
        props.revision,
        controller.signal,
        displayProgress,
        props.variant,
      );
      if (controller.signal.aborted) return;
      run.value = result.receipt;
      verifiedModel = result.model;
      input = result.model;
      displayProgress({ ...job.value!, stage: "complete" });
    }
    previewModel=undefined;
    const next = await openFilm(canvas, input, controller.signal, innerWidth < 740, bytes=>{
      if (props.project && !fresh && bytes.byteLength<=128*1024*1024) previewModel=bytes;
    },props.surfaceHints);
    if (controller.signal.aborted) {
      next.dispose();
      return;
    }
    preparing = true;
    scene = next;
    effects.value = next.shaders.plan;
    next.shaders.apply(shaderSettings.value);
    paper.value = scene.presentation === "paper";
    scene.info.receipt = run.value;
    applyMix();
    try {
      await scene.prime(controller.signal, fresh);
    } finally {
      preparing = false;
    }
    if (controller.signal.aborted) return;
    size();
    if (audible.value) await soundReady;
    if (controller.signal.aborted) return;
    log.value = recording?.finish();
    recording = undefined;
    ready.value = true;
    if (props.handsFirst) enterHands();
    else if (!matchMedia("(prefers-reduced-motion: reduce)").matches && !document.hidden) play(true);
  } catch (e) {
    if (!controller.signal.aborted) {
      monitor.stop();
      error.value = e instanceof Error ? tr(e.message) : String(e);
    }
  }
}
let soundReady: Promise<void>;
onMounted(() => {
  soundReady = scoreBuffer(audioLifetime.signal)
    .then((buffer) => {
      original = buffer;
      if (recorded.value) edited = mixTrack(buffer, recorded.value);
      applyMix();
      if (audible.value && running.value) monitor.sync(time.value);
    })
    .catch(() => {
      soundFailed.value = true;
      audible.value = false;
    });
  if(posterHost.value&&props.poster)posterHost.value.replaceChildren(props.poster);
  root.value?.showModal();
  emit("mounted");
  root.value?.focus();
  observer = new ResizeObserver(size);
  observer.observe(root.value!);
  document.addEventListener("visibilitychange", onVisibility);
  void load(props.perform);
  if (navigator.userActivation?.isActive) void sound();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  document.removeEventListener("visibilitychange", onVisibility);
  clearTimeout(timer);
  reset(true);
  audioLifetime.abort();
  monitor.dispose();
  root.value?.close();
});
</script>

<style scoped>
.creation-film {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  padding: 0;
  border: 0;
  margin: 0;
  color: #f7fbff;
  background: #05080e;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  color-scheme: dark;
  --cyan: #84f2ff;
  --safe: max(20px, 3.1vmin);
  outline: none;
}
.curtain,.curtain>div,.curtain>div :deep(canvas){position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.curtain{background:radial-gradient(ellipse at 65% 40%,#243955,#081223)}
.curtain span,.curtain button{position:absolute;border-radius:32px;background:#081628de;color:white;border:1px solid #ffffff47}
.curtain span{padding:12px 20px;bottom:max(5%,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);white-space:nowrap;font-size:14px;font-weight:500}
.curtain button{right:var(--safe);top:var(--safe);width:44px;height:44px;cursor:pointer}
.creation-film::backdrop {
  background: #05080e;
}
.film-screen {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
  cursor: pointer;
}
.film-lettering {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  transition: opacity 0.27s;
}
.creation-film:not(.clean) .film-lettering {
  opacity: 0;
}
.film-ui {
  transition:
    opacity 0.32s ease,
    transform 0.4s ease;
  position: absolute;
  left: 0;
  right: 0;
}
.film-ui button,
.pending button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  border: none;
  background: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.film-toolbar {
  top: 0;
  display: flex;
  align-items: center;
  gap: 14px;
  background: linear-gradient(#030915e0, #030915a8 55%, transparent);
  padding: calc(var(--safe) + env(safe-area-inset-top)) var(--safe) 52px;
}
.film-toolbar > div {
  display: grid;
  gap: 2px;
}
.film-toolbar span {
  font-size: 11px;
  color: #b3c2d5;
}
.film-toolbar strong {
  font-weight: 550;
  font-size: 15px;
}
.film-toolbar .film-shaders {flex:none;min-height:42px;gap:7px;padding:0 14px;border:1px solid #ffffff40;background:#101a29bb;border-radius:24px}
.film-toolbar .film-shaders span{font-size:13px;color:inherit}
.film-toolbar .film-shaders[aria-expanded=true]{background:#9be5d5;color:#112825}
.film-toolbar .film-shaders ~ .open-delivery{margin-left:0}
.film-toolbar div + .film-shaders{margin-left:auto}
@media(max-width:800px){.film-toolbar .film-shaders{padding:0;width:40px}.film-toolbar .film-shaders span{display:none}}
.film-toolbar .film-look {
  flex: none;
  margin-left: auto;
  border: 1px solid #ffffff40;
  background: #101a29a0;
  min-height: 42px;
  padding: 0 13px;
  border-radius: 24px;
  gap: 7px;
  font-size: 13px;
}
.film-look span {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: linear-gradient(130deg, #50d0e5, #182840 68%);
  box-shadow: inset 0 0 0 1px #ffffff5e;
}
.film-look[aria-pressed="true"] span {
  background: linear-gradient(130deg, #fff9e9, #ccac7d);
}
.film-toolbar .film-look ~ .fresh-film,
.film-toolbar .film-look + .open-delivery {
  margin-left: 0;
}
@media (max-width: 740px) {
  .film-toolbar .film-look {
    width: 40px;
    min-height: 40px;
    padding: 0;
    font-size: 0;
    gap: 0;
  }
  .film-toolbar > div {
    min-width: 0;
  }
  .film-toolbar strong {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
.film-toolbar .film-audio,
.film-toolbar .open-delivery {
  margin-left: auto;
}
.film-toolbar .open-delivery + .film-audio {
  margin-left: 0;
}
.film-toolbar .open-delivery {
  border: 1px solid #ffffff36;
  backdrop-filter: blur(18px);
  border-radius: 24px;
  padding: 0 18px;
  gap: 8px;
  font-size: 14px;
  font-weight: 550;
  min-height: 44px;
  background: #1119258c;
}
.film-toolbar .open-delivery:hover {
  color: var(--cyan);
  background: #142831;
}
.film-audio.on {
  color: var(--cyan);
  border-color: #84f2ff80;
}
.film-audio:disabled {
  opacity: 0.4;
}
.film-ui .film-round {
  border: 1px solid #ffffff30;
  border-radius: 50%;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  background: #11192580;
  backdrop-filter: blur(20px);
}
.film-ui .film-round:hover {
  background: #283444;
}
.film-ui .primary,
.film-ui .primary:hover {
  background: #e9faff;
  color: #081116;
  border-color: transparent;
}
.film-ui .primary:hover {
  background: var(--cyan);
}
.transport {
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 48px var(--safe) calc(var(--safe) + env(safe-area-inset-bottom));
  background: linear-gradient(transparent, #020509d6);
}
.film-actions {
  display: flex;
  gap: 12px;
  align-items: center;
  margin-bottom: 7px;
}
.mix-mode {
  display: flex;
  align-items: center;
  padding: 3px;
  border: 1px solid #ffffff30;
  background: #010a17ce;
  border-radius: 36px;
}
.mix-mode button {
  font:
    550 13px system-ui,
    sans-serif;
  min-height: 34px;
  padding: 0 13px;
  border-radius: 24px;
}
.mix-mode button[aria-pressed="true"] {
  background: #eaf8ff;
  color: #020e12;
}
@media (max-width: 445px) {
  .film-actions {
    gap: 6px;
  }
  .mix-mode button {
    font-size: 11px;
    padding: 0 8px;
  }
  .film-actions .go-hands {
    font-size: 12px;
    padding: 0 9px;
  }
}
.transport .go-hands {
  min-height: 42px;
  border: 1px solid #ffffff45;
  border-radius: 24px;
  height: 42px;
  gap: 8px;
  padding: 0 18px;
  font-size: 14px;
  background: #0e1923cf;
  backdrop-filter: blur(18px);
  font-weight: 540;
}
.transport .go-hands:hover,
.go-hands.finished {
  background: var(--cyan);
  border-color: var(--cyan);
  color: #062331;
}
.ended .film-actions {
  margin-bottom: 18px;
}
.ended .go-hands {
  height: 49px;
  padding: 0 24px;
  font-size: 16px;
  font-weight: 630;
  box-shadow: 0 0 36px #1d9ce640;
}
.ended .film-lettering {
  transition: none;
}
.cue-track,
.deck {
  display: flex;
  width: min(100%, 800px);
  align-items: center;
  justify-content: space-between;
}
.cue-track button {
  padding: 10px 4px;
  min-height: 44px;
  display: flex;
  gap: 8px;
  font-weight: 550;
  font-size: 13px;
  color: #bac7da;
}
.cue-track small {
  font:
    500 11px ui-monospace,
    monospace;
  color: #8f9bad;
}
.cue-track .selected,
.cue-track .selected small,
.cue-track button:hover {
  color: var(--cyan);
}
.deck {
  gap: 16px;
}
.deck time {
  color: #d7e0eb;
  font:
    12px ui-monospace,
    monospace;
  white-space: nowrap;
}
.deck input {
  appearance: none;
  flex: 1;
  width: 0;
  height: 34px;
  cursor: pointer;
  outline-offset: 0;
  background: transparent;
  margin: 0;
  border: none;
  padding: 0;
  accent-color: var(--cyan);
}
.deck input::-webkit-slider-runnable-track {
  height: 4px;
  background: linear-gradient(90deg, var(--cyan) var(--played), #fffc var(--played), #ffffff42 var(--played));
  border-radius: 6px;
}
.deck input::-webkit-slider-thumb {
  appearance: none;
  width: 12px;
  height: 12px;
  background: #f2ffff;
  margin-top: -4px;
  border-radius: 100%;
}
.film-toolbar .film-run {
  justify-self: start;
  gap: 6px;
  font-size: 12px;
  padding: 0;
  color: var(--cyan);
  white-space: nowrap;
}
.film-toolbar .film-run span {
  font-weight: bold;
  color: inherit;
}
.film-proof {
  top: calc(var(--safe) + env(safe-area-inset-top) + 59px);
  left: var(--safe);
  right: auto;
  z-index: 1;
  background: #081725f2;
  max-height: calc(100% - 105px);
  overflow: auto;
  border: 1px solid #6cacc859;
  border-radius: 16px;
  box-shadow: 0 18px 50px #030c2170;
  backdrop-filter: blur(14px);
  padding: 17px 21px;
  font-size: 14px;
}
.film-proof {
  max-width: calc(100vw - var(--safe) * 2);
  box-sizing: border-box;
}
.film-proof .run-player,
.film-proof .run-model,
.film-proof .run-report {
  display: flex;
  margin: 14px 0 0;
  color: var(--cyan);
  min-height: 34px;
  padding: 0;
  gap: 8px;
  font-size: 13px;
  font-weight: 530;
}
.film-proof .run-model + .run-report {
  margin-top: 0;
}
.film-proof p {
  margin: 0;
  color: #9cb6c9;
  font:
    12px ui-monospace,
    monospace;
}
.film-proof dl {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 7px 32px;
}
.player-export {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid #8befff3b;
  width: min(286px, 100%);
}
.film-proof .run-player {
  margin: 0;
  text-align: left;
}
.film-proof .player-export p {
  color: #abc4d8;
  font:
    12px/1.4 system-ui,
    sans-serif;
}
.film-proof .player-export p[role="alert"] {
  color: #ff9898;
}
.film-proof dd {
  margin: 0;
  font:
    14px ui-monospace,
    monospace;
  text-align: right;
}
.film-toolbar .fresh-film {
  margin-left: auto;
  gap: 8px;
  color: #94eeff;
  background: #0e2c38ab;
  border: 1px solid #48b0bf78;
  padding: 0 16px;
  border-radius: 28px;
  min-height: 44px;
}
.fresh-film span,
.open-delivery span {
  font-size: 14px;
  color: inherit;
}
.fresh-film:hover {
  background: #174658;
}
.film-toolbar .fresh-film + .open-delivery {
  margin-left: 0;
}
@media (max-width: 830px) {
  .film-toolbar .fresh-film {
    width: 44px;
    padding: 0;
    flex-shrink: 0;
  }
  .fresh-film span {
    display: none;
  }
}
@media (max-width: 480px) {
  .film-toolbar .film-expand {
    display: none;
  }
  .film-toolbar .film-run {
    font-size: 10px;
  }
  .film-toolbar .open-delivery {
    flex-shrink: 0;
  }
}
.pending {
  background: #05080e;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  position: absolute;
  inset: 0;
  gap: 10px;
  font-size: 14px;
}
.pending span {
  color: #a8b6cb;
  max-width: 80vw;
  word-break: break-word;
}
.pending button {
  color: var(--cyan);
}
.spindle {
  width: 52px;
  height: 52px;
  margin-bottom: 22px;
  border-radius: 100%;
  border: 1px solid #466379;
  border-top-color: var(--cyan);
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.clean .film-ui {
  opacity: 0;
  pointer-events: none;
}
.clean .film-screen {
  cursor: none;
}
.clean.pristine .film-ui,
.clean.pristine .film-lettering {
  transition: none;
}
@media (max-width: 510px) {
  .ended .film-actions {
    margin-bottom: 9px;
  }
  .ended .go-hands {
    height: 44px;
    font-size: 13px;
    padding: 0 11px;
  }
}
@media (max-width: 630px) {
  .film-toolbar .open-delivery {
    padding: 0;
    width: 44px;
  }
  .open-delivery span {
    display: none;
  }
  .film-toolbar {
    gap: 7px;
  }
  .film-toolbar > div {
    min-width: 0;
  }
  .film-toolbar strong {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 13px;
  }
  .cue-track small {
    display: none;
  }
  .cue-track button {
    font-size: 12px;
  }
  .deck {
    gap: 9px;
  }
  .creation-film {
    --safe: 14px;
  }
}
@media (max-width: 385px) {
  .cue-track button {
    font-size: clamp(10px, 3.24vw, 12px);
    padding-inline: 2px;
  }
  .film-actions {
    max-width: 100%;
  }
  .film-toolbar .film-run {
    max-width: 100%;
    text-overflow: ellipsis;
    overflow: hidden;
  }
}
@media (max-height: 475px) {
  .creation-film {
    --safe: 10px;
  }
  .transport {
    padding-top: 4px;
  }
  .film-toolbar {
    padding-bottom: 5px;
  }
  .cue-track {
    display: none;
  }
  .transport {
    flex-direction: row;
    gap: 12px;
  }
  .transport .film-actions {
    order: 2;
    margin-bottom: 0;
  }
  .transport .go-hands {
    order: 2;
    white-space: nowrap;
    height: 40px;
    margin: 0;
    font-size: 12px;
  }
}
@media (max-aspect-ratio: 1/1) and (min-width: 780px) {
  .ended .go-hands {
    min-height: 60px;
    font-size: 22px;
    border-radius: 38px;
    padding: 0 29px;
  }
  .cue-track button {
    font-size: 17px;
  }
  .cue-track small,
  .deck time {
    font-size: 14px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .film-ui {
    transition: none;
  }
  .spindle {
    animation: none;
  }
}
.cue-live {
  position: absolute;
  z-index: 2;
  top: 14%;
  right: 4.55%;
  border-radius: 30px;
  padding: 11px 16px;
  background: #03111de6;
  border: 1px solid #fff3;
  display: flex;
  align-items: center;
  gap: 9px;
  color: #fff;
  font:
    600 clamp(12px, 1.32vw, 22px) system-ui,
    sans-serif;
  pointer-events: none;
}
.cue-live i {
  width: 0.68em;
  height: 0.68em;
  background: #ff6248;
  border-radius: 50%;
  box-shadow: 0 0 9px #ff674599;
}
@media (max-height: 475px) and (min-width: 560px) {
  .film-proof {
    top: calc(59px + env(safe-area-inset-top));
    max-height: calc(100% - 70px - env(safe-area-inset-top));
    width: min(495px, 100vw - 24px);
    padding: 12px 18px;
    font-size: 13px;
  }
  .film-proof dl {
    grid-template-columns: 1fr auto 1fr auto;
    gap: 5px 13px;
    margin: 9px 0;
  }
  .film-proof dd:nth-child(4n + 2) {
    padding-right: 12px;
  }
  .film-proof .run-report,
  .film-proof .run-model,
  .film-proof .run-model + .run-report {
    display: inline-flex;
    margin: 6px 12px 0 0;
    min-height: 34px;
  }
  .film-proof .player-export {
    width: auto;
    margin-top: 3px;
    padding-top: 1px;
  }
  .film-proof .run-player {
    min-height: 35px;
  }
  .film-toolbar {
    background: linear-gradient(#040915d9, #0409159c 87%, transparent);
  }
}
</style>
