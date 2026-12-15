<template>
  <section class="hands" :aria-label="tr('Explore model')" @keydown.stop="keys">
    <div
      class="glass"
      ref="glass"
      tabindex="0"
      role="group"
      :aria-label="tr('Orbit model with arrow keys')"
      :class="{ moving: dragging, grab: hover }"
      @wheel.prevent="wheel"
      @pointerdown.prevent="touch"
      @pointermove="drag"
      @pointerup="release"
      @pointercancel="release"
      @lostpointercapture="release"
      @pointerleave="clearTip"
      @dblclick="reset"
    />
    <svg v-if="lead.length" aria-hidden="true" class="touch-map metronome">
      <g
        v-for="label in lead"
        :key="label.deck"
        :transform="label.transform"
        :style="{ color: label.deck ? '#ffaf80' : '#85f2ff' }"
      >
        <circle r="50" class="print" />
        <circle r="46" class="ticks" />
        <circle r="93" class="sweep" transform="rotate(-90)" pathLength="1" :stroke-dasharray="leadProgress + ' 1'" />
        <text y="1" text-anchor="middle" dominant-baseline="central">{{ countIn }}</text>
      </g>
    </svg>
    <svg v-if="marks.length" class="touch-map" aria-hidden="true">
      <g v-for="m in marks" :key="m.id" :style="{ color: m.color, opacity: m.fade }">
        <path :d="m.base" :class="m.kind" />
        <path v-if="m.follow" :d="m.follow" class="wake" />
        <path v-if="m.follow" :d="m.follow" class="arc" />
        <circle :cx="m.x" :cy="m.y" :r="m.kind === 'slide' ? 24 : 18" class="halo" />
        <circle :cx="m.x" :cy="m.y" :r="m.kind === 'slide' ? 13 : 9" />
        <circle v-if="m.kind === 'spin'" :cx="m.x" :cy="m.y" r="3.5" class="dot" />
      </g>
    </svg>
    <header ref="head" class="hands-top">
      <span class="live-name" v-if="slot"><StudioIcon name="cube" :size="21" />BlueDraft</span>
      <button v-else type="button" class="return" @click="emit('close')" :aria-label="tr('Back to film')">
        <StudioIcon name="arrow-left" :size="19" /><span>{{ tr("Back to film") }}</span>
      </button>
      <div v-if="fresh" class="hands-steps use-take" role="group" :aria-label="tr('Mix ready')">
        <button type="button" @click="fresh = undefined">{{ tr("Discard") }}</button>
        <button type="button" @click="record">{{ tr("Retake") }}</button>
        <button type="button" class="accept" @click="emit('take', fresh)">{{ tr("Use in film") }}</button>
      </div>
      <div v-else-if="recording" class="hands-steps tracking" role="group" :aria-label="tr('Recording mix')">
        <span class="dots" aria-hidden="true"
          ><i v-for="beat in 16" :key="beat" :class="{ struck: beat <= beatNo }"
        /></span>
        <time v-if="elapsed < 0" role="status">{{ tr("Count in") }} · {{ countIn }}</time>
        <time v-else>{{ Math.max(0, 8 - elapsed).toFixed(1) }} s</time>
        <button type="button" class="cancel-take" @click="abortTake">{{ tr("Cancel") }}</button>
      </div>
      <div v-else class="hands-steps" role="group" :aria-label="tr('Stage')">
        <button
          type="button"
          v-for="opt in steps"
          :key="opt.key"
          :aria-pressed="step === opt.key"
          @click="choose(opt.key)"
        >
          {{ tr(opt.label) }}
        </button>
      </div>
      <div class="hands-tools">
        <button
          v-if="onDeck && !recording && !unavailable && !fresh"
          type="button"
          class="record"
          :aria-label="tr('Record 8 s')"
          :title="tr('Record 8 s')"
          @click="record"
          @pointerenter="recordHint = true"
          @pointerleave="recordHint = false"
          @blur="recordHint = false"
        >
          <i /><span>{{ tr("Record 8 s") }}</span>
        </button>
        <button
          type="button"
          class="reset-camera"
          :aria-label="tr('Reset view')"
          :title="tr('Reset view')"
          @click="reset"
        >
          <StudioIcon name="refresh" :size="17" />
        </button>
        <button
          v-if="deck || guiding"
          type="button"
          class="headphones"
          :disabled="unavailable || recording"
          :title="tr(muted ? 'Enable sound' : 'Mute')"
          :aria-label="tr(muted ? 'Enable sound' : 'Mute')"
          @click="mute"
        >
          <StudioIcon :name="muted ? 'volume-off' : 'volume-on'" :size="19" />
        </button>
      </div>
    </header>
    <footer ref="foot" class="hands-bottom">
      <div v-if="onDeck" class="closeups" role="group" :aria-label="tr('Camera')">
        <button v-for="(v, i) in views" :key="v" :aria-pressed="view === i" @click="focus(i)" type="button">
          {{ tr(v) }}
        </button>
      </div>
      <div v-if="step === 'room'" class="hands-steps room-views" role="group" :aria-label="tr('Camera')">
        <button v-for="(v, i) in roomViews" :key="v.label" type="button" :aria-pressed="view === i" @click="lookAround(i)">
          {{ tr(v.label) }}
        </button>
      </div>
      <div v-else class="hands-hint" :class="{ highlight: tip }">
        <span v-if="unavailable">{{ tr("Sound unavailable") }}</span>
        <span v-if="fresh" role="status">{{ tr("Mix ready. Use it in the film to hear it.") }}</span>
        <span v-else-if="recording && elapsed < 0">{{ tr("Both decks start on the next bar.") }}</span>
        <span v-else-if="recording">{{ tip || tr("Scratch a platter or move the crossfader.") }}</span>
        <span v-else-if="recordHint && !recording">{{ tr("Four beats in. Deck audio only.") }}</span>
        <span v-else>{{ notice || tip || hint }}</span>
      </div>
      <div v-show="onDeck" class="performance">
        <div v-for="(side, index) in ['A', 'B']" :key="side" class="channel" :class="'channel-' + side">
          <button
            type="button"
            class="play-channel"
            :class="{ active: playing[index] }"
            :title="tr(playing[index] ? 'Pause' : 'Play') + ' ' + side"
            :aria-label="tr(playing[index] ? 'Pause' : 'Play') + ' ' + side"
            @click="toggleDeck(index)"
          >
            <StudioIcon :name="playing[index] ? 'pause' : 'play'" :size="17" />{{ side }}
          </button>
          <button
            class="sample"
            :title="tr('Focus deck') + ' ' + side"
            :aria-label="tr('Focus deck') + ' ' + side"
            type="button"
            :aria-pressed="view === 1 + 2 * index"
            @click="focus(view === 1 + 2 * index ? 0 : 1 + 2 * index)"
          >
            <canvas ref="waves" aria-hidden="true" />
          </button>
        </div>
        <div class="fade">
          <label
            ><span>{{ tr("Crossfader") }}</span>
            <input
              type="range"
              :value="cross"
              :aria-label="tr('Crossfader')"
              min="0"
              step=".001"
              max="1"
              @input="adjust(fader, Number(($event.target as HTMLInputElement).value))"
          /></label>
        </div>
      </div>
      <div v-if="guiding" class="director" :aria-label="tr('Build')" role="group">
        <nav :aria-label="tr('Stage')">
          <button
            v-for="(ch, index) in chapters"
            type="button"
            :key="ch.at"
            :aria-pressed="chapterAt(cursor) === index"
            :aria-label="tr(chapterName(index, film.info))"
            :title="tr(chapterName(index, film.info))"
            @click="scrub(stops[index])"
          >
            <span class="chapter-number" aria-hidden="true">0{{ index + 1 }}</span>
            <span class="chapter-text">{{ tr(chapterName(index, film.info)) }}</span>
          </button>
        </nav>
        <div class="director-row">
          <button
            class="play-channel guide-play"
            type="button"
            :aria-label="tr(rolling ? 'Pause' : 'Play')"
            @click="roll"
          >
            <StudioIcon :name="rolling ? 'pause' : 'play'" :size="17" />
          </button>
          <input
            type="range"
            min="0"
            :max="DURATION"
            step=".01"
            :value="cursor"
            :aria-label="tr('Scrub the build')"
            :style="{ '--fill': (cursor * 100) / DURATION + '%' }"
            @input="scrub(Number(($event.target as HTMLInputElement).value))"
          />
          <time>{{ cursor.toFixed(1) }} s</time>
          <button
            type="button"
            class="turntable"
            :aria-label="tr('Turntable')"
            :title="tr('Turntable')"
            :aria-pressed="turning"
            @click="toggleSpin"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                d="M16 6.5c3.7.8 6.2 2.8 6.2 5.5 0 3.4-4.3 6-10.2 6S1.8 15.4 1.8 12c0-2.6 2.4-4.6 6.5-5.5M5 4l3.8 2.3L6 10"
              />
              <ellipse cx="12" cy="12" rx="3.5" ry="1.9" />
            </svg>
          </button>
          <button
            class="take-angle"
            type="button"
            :title="tr('Export this angle')"
            :aria-label="tr('Export this angle')"
            @click="exportAngle"
          >
            <StudioIcon name="download" :size="16" />
            <span>{{ tr("Export") }}</span>
          </button>
        </div>
      </div>
      <div v-else-if="!deck && channels.length && (step === 'final' || step === 'room')" class="poses">
        <button class="play-channel" type="button" :aria-label="tr(animating ? 'Pause' : 'Play')" @click="animate">
          <StudioIcon :name="animating ? 'pause' : 'play'" :size="17" />
        </button>
        <select v-model="selection" :aria-label="tr('Motion')" @change="setPosition(0)">
          <option v-for="c in channels" :value="c.name" :key="c.name">
            {{ c.name.replace(/^joint_/, "").replaceAll("_", " ") }}
          </option>
        </select>
        <input
          type="range"
          :value="progress"
          :aria-label="tr('Motion position')"
          min="0"
          max="1"
          step=".001"
          @input="setPosition(Number(($event.target as HTMLInputElement).value))"
        />
      </div>
      <div v-else-if="!onDeck" class="orbit-buttons">
        <button type="button" @click="zoom(1 / 1.2)" :aria-label="tr('Zoom out')">
          <StudioIcon name="zoom-out" />
        </button>
        <button type="button" @click="zoom(1.2)" :aria-label="tr('Zoom in')"><StudioIcon name="zoom-in" /></button>
      </div>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef } from "vue";
import { usable, type Take } from "../creation/take";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";
import { clamp, cycle, chapters, chapterAt, chapterName, DURATION } from "../creation/score";
import { rotation, type DirectorView } from "../creation/framing";
import { Monitor, type LiveSlot } from "../creation/audio";
import { deckControls, deltaAngle, type Contact } from "../creation/control";
import { PerformanceBus, turn, tempo, fader, level, waveforms, bars } from "../creation/playback";
import type { CreationScene } from "../creation/scene";
import type { OrbitPose } from "../creation/motion";

const props = defineProps<{
  renderer: CreationScene;
  frame: HTMLCanvasElement;
  audio: () => Promise<AudioBuffer | undefined>;
  score: () => Promise<AudioBuffer | undefined>;
  resume?: DirectorView;
  slot?: LiveSlot;
  quiet: boolean;
}>();
const emit = defineEmits<{ close: []; take: [value: Take]; angle: [view: DirectorView] }>();
const film = props.renderer,
  deck = film.hasDeck,
  channels = film.controls;
const steps = [
  { key: "assembly", label: "Build" },
  { key: "form", label: "Form" },
  { key: "final", label: "Finish" },
  ...(film.hasRoom ? [{ key: "room" as const, label: "Room" }] : []),
] as const;
const step = ref<OrbitPose["step"]>(props.resume ? "assembly" : film.hasRoom ? "room" : "final");
const onDeck = computed(() => deck && step.value === "final");
const selection = ref(channels[0]?.name || ""),
  progress = ref(0),
  animating = ref(false);
const head = ref<HTMLElement>(),
  foot = ref<HTMLElement>();
const glass = ref<HTMLDivElement>(),
  waves = ref<HTMLCanvasElement[]>([]);
const playing = ref([false, false]),
  muted = ref(props.quiet),
  unavailable = ref(false),
  cross = ref(0.5);
const hover = ref(false),
  dragging = ref(false),
  tip = ref("");
const recording = ref(false),
  recordHint = ref(false),
  elapsed = ref(-2),
  notice = ref("");
const fresh = shallowRef<Take>();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const countIn = computed(() => Math.min(4, Math.ceil(-2 * elapsed.value)));
const leadProgress = computed(() => (reduceMotion.matches ? 1 : clamp(1 + elapsed.value / 2)));
const lead = shallowRef<ReturnType<ReturnType<typeof deckControls>["labels"]>>([]);
const beatNo = computed(() => (elapsed.value < 0 ? 0 : Math.floor(elapsed.value * 2) + 1));
const hint = computed(() =>
  tr(
    guiding.value
      ? "Drag to orbit. Scrub to build."
      : onDeck.value
        ? "Play A or B, then drag a platter or fader."
        : "Drag to orbit. Scroll or pinch to zoom.",
  ),
);
const pose: OrbitPose = { pan: 0, elevation: 0, zoom: 1, step: step.value, controls: {}, seconds: 0 };
const guiding = computed(() => step.value === "assembly");
const cursor = ref(props.resume?.time ?? 9.18);
const turning = ref(props.resume?.turn ?? false);
const rolling = ref(false),
  guideMonitor = new Monitor();
const stops = [2.48, 4.67, 9.18, 18.93, 28.53];
let guideEpoch = 0,
  attempt = 0;
function angle(): DirectorView {
  return { time: cursor.value, turn: turning.value, pan: pose.pan, elevation: pose.elevation, zoom: pose.zoom };
}
function toggleSpin() {
  const offset = rotation(cursor.value) * (turning.value ? 1 : -1);
  pose.pan = ((pose.pan + offset + 540) % 360) - 180;
  turning.value = !turning.value;
  idle();
}
function hold() {
  attempt++;
  guideMonitor.stop();
  rolling.value = false;
}
function scrub(t: number) {
  hold();
  cursor.value = clamp(t, DURATION);
  idle();
}
async function roll() {
  if (rolling.value) {
    hold();
    return;
  }
  const ticket = ++attempt;
  if (cursor.value >= DURATION - 0.01) cursor.value = 0;
  if (!muted.value) {
    try {
      const [ok, song] = await Promise.all([guideMonitor.unlock(), props.score()]);
      if (ticket !== attempt) return;
      if (ok && song) {
        guideMonitor.buffer = song;
        guideMonitor.sync(cursor.value);
      }
    } catch {
      /* The camera remains usable without audio. */
    }
  }
  if (ticket !== attempt) return;
  guideEpoch = performance.now() - cursor.value * 1000;
  rolling.value = true;
  idle();
}
function exportAngle() {
  hold();
  emit("angle", angle());
}
function drawModel() {
  if (guiding.value) film.direct(angle(), cursor.value, undefined, pose.space);
  else film.inspect(pose);
}
const bus = new PerformanceBus(
  props.audio,
  () => {
    muted.value = true;
    unavailable.value = true;
    recording.value = false;
    if (props.slot && alive) emit("close");
  },
  props.slot,
);
type Touch = Contact & { x: number; y: number; offset: number; travel: number };
const contacts = new Map<number, Touch>();
const released = new Map<number, { hit: Touch; at: number }>();
const marks = shallowRef<
  (NonNullable<ReturnType<ReturnType<typeof deckControls>["track"]>> & {
    id: number;
    fade: number;
    color: string;
    kind: Contact["type"];
  })[]
>([]);
function drawGestures(now: number, dt: number) {
  if (!contacts.size && !released.size && !marks.value.length) return;
  const active: typeof marks.value = [];
  function show(id: number, hit: Touch, fade: number) {
    if (hit.type === "orbit" || pose.step !== "final") return;
    const s = hit.type === "slide" ? hit.slider.clip : null;
    const stroke = map.track(hit, s ? pose.controls[s] : hit.travel);
    if (!stroke) return;
    const b = "deck" in hit ? hit.deck === 1 : s === tempo[1] || s === level[1];
    active.push({ ...stroke, id, kind: hit.type, fade, color: b ? "#ffb280" : s === fader ? "#ffffff" : "#92faff" });
    hit.travel *= Math.exp(-9 * dt);
  }
  contacts.forEach((contact, id) => show(id, contact, 1));
  released.forEach(({ hit, at }, id) => {
    const fade = 1 - clamp((now - at) / 255);
    if (fade === 0) released.delete(id);
    else show(id, hit, fade);
  });
  marks.value = active;
}
let map: ReturnType<typeof deckControls>,
  frame = 0,
  then = 0,
  tail = 0,
  alive = true,
  pinch = 0;
let ro: ResizeObserver | undefined,
  peaks: Float32Array[] = [];
const sides = ["A", "B"];
const views = ["Full", "Deck A", "Mixer", "Deck B"];
const view = ref(0);
let reframing: { from: OrbitPose; to: OrbitPose; time: number; duration: number } | undefined;
function setFrame(next: OrbitPose, animated = false, duration = 390) {
  if (animated && !reduceMotion.matches) {
    reframing = { from: { ...pose }, to: next, time: performance.now(), duration };
  } else {
    reframing = undefined;
    Object.assign(pose, next);
  }
  idle();
}
const roomViews = [
  { label: "Aisle", pan: -13, elevation: 4, zoom: 1 },
  { label: "Counter", pan: -30, elevation: -3, zoom: 1.73 },
  { label: "Alcove", pan: -56, elevation: -2, zoom: 1.27 },
  { label: "Table", pan: 8, elevation: 44, zoom: 1, close: true },
];
function lookAround(i: number) {
  const { pan, elevation, zoom, close } = roomViews[i];
  view.value = i;
  setFrame({ ...pose,pan,elevation,zoom,crop:close ? 1 : 0 },true,720);
}
function focus(i: number) {
  if (!i) {
    reset();
    return;
  }
  view.value = i;
  setFrame({ ...pose, pan: 0, elevation: 77, zoom: 1, focus: i - 2, crop: 1 }, true);
}
function moveCamera(now: number) {
  if (!reframing) return;
  const { from, to, time } = reframing,
    t = clamp((now - time) / reframing.duration);
  const eased = t * t * (3 - 2 * t);
  for (const k of ["pan", "elevation", "zoom", "focus", "crop"] as const) {
    const a = from[k] || 0;
    pose[k] = a + eased * ((to[k] || 0) - a);
  }
  if (t < 1) idle();
  else reframing = undefined;
}

function idle() {
  if (!frame && alive) frame = requestAnimationFrame(update);
}
function update(now: number) {
  frame = 0;
  const dt = then ? clamp((now - then) / 1000, 0.06) : 0;
  then = now;
  pose.seconds += dt;
  moveCamera(now);
  if (onDeck.value) {
    bus.sample(dt, pose.controls);
    pose.pulse = bus.pulse;
    if (recording.value) elapsed.value = bus.elapsed;
    drawWaves();
  } else if (guiding.value && rolling.value) {
    cursor.value = clamp(guideMonitor.position() ?? (now - guideEpoch) / 1000, DURATION);
    if (cursor.value >= DURATION) hold();
  } else if (animating.value) {
    const duration = channels.find((c) => c.name === selection.value)?.duration || 2;
    progress.value = cycle(progress.value + dt / duration);
    pose.controls[selection.value] = progress.value;
  }
  drawModel();
  if (recording.value && elapsed.value < 0) lead.value = map.labels();
  else if (lead.value.length) lead.value = [];
  drawGestures(now, dt);
  if (
    (pose.step === "room" && !reduceMotion.matches && !document.hidden && film.hasVapor && film.shaders.level("vapor").value > 0) ||
    playing.value.some(Boolean) ||
    animating.value ||
    rolling.value ||
    now < tail ||
    contacts.size ||
    recording.value
  )
    idle();
}
function sustain() {
  tail = performance.now() + 320;
  idle();
}
function sound() {
  bus.set(playing.value, pose.controls, muted.value);
  if (playing.value.some(Boolean)) void bus.start();
  sustain();
}
async function record() {
  if (recording.value || unavailable.value) return;
  recordHint.value = false;
  if (muted.value) {
    notice.value = tr("Enable sound before recording.");
    return;
  }
  notice.value = "";
  fresh.value = undefined;
  recording.value = true;
  elapsed.value = -2;
  stop();
  const started = await bus.record((t) => {
    if (!alive || !recording.value) return;
    recording.value = false;
    stop();
    if (props.slot) {
      if (usable(t)) emit("take", t);
      else emit("close");
      return;
    }
    if (usable(t)) fresh.value = t;
    else notice.value = tr("Silent take. Raise the levels and try again.");
  });
  if (!alive || !recording.value) return;
  if (!started) {
    recording.value = false;
    if (props.slot) {
      emit("close");
      return;
    }
    notice.value = tr("Sound unavailable");
    return;
  }
  playing.value = [true, true];
  sound();
}
function abortTake() {
  recording.value = false;
  bus.cancel();
  stop();
  if (props.slot && alive) emit("close");
}
function mute() {
  notice.value = "";
  muted.value = !muted.value;
  if (guiding.value) {
    if (rolling.value) {
      hold();
      void roll();
    }
    return;
  }
  sound();
}
function toggleDeck(index: number) {
  notice.value = "";
  playing.value[index] = !playing.value[index];
  sound();
}
function adjust(name: string, value: number) {
  const v = clamp(value);
  pose.controls[name] = v;
  if (name === fader) cross.value = v;
  if (deck) sound();
  else {
    selection.value = name;
    progress.value = v;
    animating.value = false;
    idle();
  }
}
function animate() {
  animating.value = !animating.value;
  idle();
}
function setPosition(p: number) {
  animating.value = false;
  progress.value = clamp(p);
  pose.controls[selection.value] = progress.value;
  idle();
}
function stop() {
  hold();
  playing.value = [false, false];
  animating.value = false;
  for (const id of contacts.keys()) release({ pointerId: id });
  sound();
}
function hidden() {
  if (document.hidden) abortTake();
  else if (pose.step === "room") idle();
}
function reset() {
  view.value = 0;
  if (guiding.value) turning.value = false;
  setFrame(
    {
      ...pose,
      pan: step.value === "room" ? -13 : onDeck.value ? -8 : 24,
      elevation: step.value === "room" ? 4 : onDeck.value ? 63 : step.value === "assembly" ? 24 : 31,
      zoom: 1,
      crop: 0,
      focus: 0,
    },
    !!map && onDeck.value,
  );
}
function choose(s: OrbitPose["step"]) {
  stop();
  notice.value = "";
  pose.step = step.value = s;
  reset();
}
function resize() {
  const { clientWidth: w, clientHeight: h } = props.frame;
  if (!w || !h) return;
  const factor = Math.min(devicePixelRatio || 1, Math.sqrt(2270000 / (w * h)), 2);
  film.resize(Math.round(w * factor), Math.round(h * factor));
  const above = head.value?.clientHeight || 0,
    below = foot.value?.clientHeight || 0;
  pose.space = { usable: Math.max(0.42, 1 - (above + below) / h), offset: (below - above) / (2 * h) };
  for (const c of waves.value) {
    const width = Math.max(1, c.clientWidth),
      height = Math.max(1, c.clientHeight);
    c.width = width * 2;
    c.height = height * 2;
  }
  if (w / h < 0.84 && onDeck.value && w > 0 && !map) {
    view.value = 1;
    setFrame({ ...pose, pan: 0, elevation: 77, zoom: 1, focus: -1, crop: 1 });
  }
  idle();
}
function drawWaves() {
  for (const [i, c] of waves.value.entries()) {
    if (!peaks[i]) continue;
    const ctx = c.getContext("2d")!,
      w = c.width,
      h = c.height;
    const pos = bus.position[i] / bars,
      side = i ? "#ff9977" : "#7df1ff";
    ctx.clearRect(0, 0, w, h);
    const count = Math.ceil(w / 5);
    for (let j = 0; j < count; j++) {
      const x = j / count,
        wave = peaks[i],
        k = cycle(pos + (x - 0.5) * 0.5);
      const a = Math.min(0.45, 0.033 + wave[Math.floor(k * wave.length)] * 1.36) * h;
      ctx.fillStyle = x < 0.5 ? "#8597af" : side;
      ctx.fillRect(j * 5, h * 0.5 - a, 3, a * 2);
    }
    ctx.fillStyle = "#f5fbff";
    ctx.fillRect(w * 0.5 - 1, 0, 2, h);
  }
}
function zoom(factor: number) {
  reframing = undefined;
  pose.zoom = pose.step === "room"
    ? Math.max(0.8, Math.min(3.6, pose.zoom * factor))
    : Math.max(0.62, Math.min(2.4, pose.zoom * factor));
  idle();
}
function wheel(e: WheelEvent) {
  zoom(Math.exp(-clampWheel(e.deltaY) * 0.0016));
}
function clampWheel(d: number) {
  return Math.max(-160, Math.min(160, d));
}
function orbit(dx: number, dy: number) {
  reframing = undefined;
  if (pose.step === "room") {
    view.value = -1;
    pose.pan = Math.max(-68,Math.min(46,pose.pan - dx / pose.zoom));
    pose.elevation = Math.max(pose.crop === 1 ? 8 : -28,Math.min(76,pose.elevation + dy / pose.zoom));
  } else {
    pose.pan = ((pose.pan - dx + 540) % 360) - 180;
    pose.elevation = Math.min(89.8, Math.max(4, pose.elevation + dy));
  }
  idle();
}
function label(t: Contact) {
  switch (t.type) {
    case "slide":
      if (t.slider.clip === fader) return tr("Crossfader");
      if (tempo.includes(t.slider.clip)) return tr("Tempo") + " " + sides[tempo.indexOf(t.slider.clip)];
      if (level.includes(t.slider.clip)) return tr("Volume") + " " + sides[level.indexOf(t.slider.clip)];
      return t.slider.clip.replace(/^joint_/, "").replaceAll("_", " ");
    case "spin":
      return tr("Scratch") + " " + sides[t.deck];
    case "pad":
      return (
        tr(t.preset === 0 ? "Cue" : t.preset === 1 ? "Play / pause" : "Jump to bar") +
        (t.preset > 1 ? " " + (t.preset - 1) : "") +
        " · " +
        sides[t.deck]
      );
    default:
      return "";
  }
}
function pick(p: PointerEvent): Contact {
  return step.value === "final" ? map.pick(p) : { type: "orbit" };
}
function separation() {
  const a = [...contacts.values()];
  return a.length === 2 && a.every((c) => c.type === "orbit") ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0;
}
function touch(e: PointerEvent) {
  if (e.button !== 0) return;
  glass.value?.focus({ preventScroll: true });
  reframing = undefined;
  glass.value?.setPointerCapture(e.pointerId);
  const hit = pick(e);
  let offset = 0;
  if (hit.type === "slide") {
    const cur = pose.controls[hit.slider.clip] ?? 0;
    if (Math.abs(cur - hit.value) < 0.19) offset = cur - hit.value;
    else adjust(hit.slider.clip, hit.value);
  } else if (hit.type === "spin") {
    void bus.start();
    bus.turn(hit.deck, 0, hit.angle);
  } else if (hit.type === "pad") {
    if (hit.preset === 1) toggleDeck(hit.deck);
    else bus.cue(hit.deck, hit.preset === 0 ? 0 : (hit.preset - 2) * 2);
  }
  released.delete(e.pointerId);
  contacts.set(e.pointerId, { ...hit, x: e.clientX, y: e.clientY, offset, travel: 0 });
  pinch = separation();
  dragging.value = true;
  tip.value = label(hit);
  sustain();
}
function drag(e: PointerEvent) {
  const hit = contacts.get(e.pointerId);
  if (!hit) {
    if (e.pointerType === "mouse" && !contacts.size) {
      const item = pick(e);
      hover.value = item.type !== "orbit";
      tip.value = label(item);
    }
    return;
  }
  const dx = e.clientX - hit.x,
    dy = e.clientY - hit.y;
  hit.x = e.clientX;
  hit.y = e.clientY;
  if (hit.type === "slide") {
    const v = clamp(map.slide(e, hit.slider).value + hit.offset);
    adjust(hit.slider.clip, v);
    const value = tempo.includes(hit.slider.clip)
      ? (v > 0.5 ? "+" : "") + ((v - 0.5) * 16).toFixed(1) + "%"
      : hit.slider.clip === fader
        ? "A " + Math.round(100 * (1 - v)) + "  /  " + Math.round(100 * v) + " B"
        : Math.round(100 * v) + "%";
    tip.value = label(hit) + " · " + value;
  } else if (hit.type === "spin") {
    const a = map.dialAngle(e, hit.deck);
    if (a !== null) {
      const by = deltaAngle(hit.angle, a);
      bus.turn(hit.deck, by, a);
      hit.travel = Math.max(-Math.PI, Math.min(Math.PI, hit.travel + by));
      hit.angle = a;
    }
  } else if (hit.type === "orbit") {
    const gap = separation();
    if (gap > 0 && pinch > 0) {
      zoom(gap / pinch);
      pinch = gap;
    } else if (contacts.size === 1) orbit(dx * 0.36, dy * 0.32);
  }
  idle();
}
function clearTip() {
  if (!contacts.size) {
    tip.value = "";
    hover.value = false;
  }
}
function release(e: { pointerId: number }) {
  const hit = contacts.get(e.pointerId);
  if (!hit) return;
  if (hit.type === "spin") bus.drop(hit.deck);
  if (hit.type !== "orbit") released.set(e.pointerId, { hit, at: performance.now() });
  contacts.delete(e.pointerId);
  pinch = separation();
  dragging.value = !!contacts.size;
  clearTip();
  sustain();
}
function keys(e: KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (recording.value) abortTake();
    else emit("close");
    return;
  }
  if ((e.target as HTMLElement)?.matches("input,select")) return;
  const key = e.key.toLowerCase();
  if (e.repeat && ["a", "b"].includes(key)) return;
  if (guiding.value && key === " " && !(e.target as HTMLElement).closest("button")) void roll();
  else if (guiding.value && /^[1-5]$/.test(key)) scrub(stops[Number(key) - 1]);
  else if (guiding.value && key === "t" && !e.repeat) toggleSpin();
  else if (onDeck.value && (key === "a" || key === "b")) toggleDeck(key === "b" ? 1 : 0);
  else if (onDeck.value && /^[0123]$/.test(key)) focus(Number(key));
  else if (pose.step === "room" && /^[0123]$/.test(key)) lookAround(Number(key));
  else if (key === "r") reset();
  else if (key === "arrowleft" || key === "arrowright") orbit(key === "arrowleft" ? -5 : 5, 0);
  else if (key === "arrowup" || key === "arrowdown") orbit(0, (key === "arrowup" ? 4 : -4) * (pose.step === "room" ? -1 : 1));
  else if (key === "+" || key === "=") zoom(1.16);
  else if (key === "-") zoom(1 / 1.16);
  else return;
  e.preventDefault();
}
onMounted(() => {
  if (deck) {
    for (const c of level) pose.controls[c] = 0.82;
    for (const c of tempo) pose.controls[c] = 0.5;
    pose.controls[fader] = cross.value;
    pose.controls[turn[0]] = pose.controls[turn[1]] = 0;
    bus.set(playing.value, pose.controls, muted.value);
    props.audio().then((song) => {
      if (!alive) return;
      if (song) peaks = waveforms(song);
      else unavailable.value = true;
      idle();
    });
  }
  if (props.resume)
    Object.assign(pose, { pan: props.resume.pan, zoom: props.resume.zoom, elevation: props.resume.elevation });
  else reset();
  resize();
  if (props.slot && !reduceMotion.matches) {
    // Settle on the actual playable framing before the first downbeat.
    const target = { ...pose };
    pose.pan -= 12;
    pose.elevation -= 16;
    pose.zoom *= 0.86;
    setFrame(target, true, 1740);
  }
  drawModel();
  map = deckControls(film, props.frame);
  ro = new ResizeObserver(resize);
  ro.observe(props.frame);
  ro.observe(head.value!);
  ro.observe(foot.value!);
  waves.value.forEach((c) => ro?.observe(c));
  document.addEventListener("visibilitychange", hidden);
  glass.value?.focus({ preventScroll: true });
  if (props.slot) void record();
});
onBeforeUnmount(() => {
  alive = false;
  document.removeEventListener("visibilitychange", hidden);
  ro?.disconnect();
  cancelAnimationFrame(frame);
  hold();
  guideMonitor.dispose();
  bus.dispose();
});
</script>

<style scoped>
.hands {
  position: absolute;
  inset: 0;
  overflow: hidden;
  touch-action: none;
  --line: #acd2e138;
  --glass: #061018c7;
  --cyan: #8fefff;
  user-select: none;
}
.glass {
  position: absolute;
  inset: 0;
  cursor: grab;
  outline: none;
}
.touch-map {
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2px;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.metronome .print {
  fill: #081622;
  stroke-width: 1.2px;
}
.metronome circle.ticks {
  fill: none;
  stroke-dasharray: 0.65 5.3714;
  opacity: 0.78;
}
.metronome circle.sweep {
  fill: none;
  stroke-width: 3px;
}
.metronome text {
  stroke: none;
  fill: currentColor;
  font:
    600 64px/1 system-ui,
    sans-serif;
  font-variant-numeric: tabular-nums;
}
.touch-map .spin {
  stroke-opacity: 0.72;
}
.touch-map .wake {
  stroke-width: 13px;
  stroke-opacity: 0.27;
}
.touch-map .halo {
  fill: currentColor;
  fill-opacity: 0.19;
  stroke-opacity: 0.64;
  stroke-width: 1.5px;
}
.touch-map .slide {
  stroke-width: 3px;
  stroke-opacity: 0.7;
}
.touch-map .arc {
  stroke-width: 5px;
  filter: drop-shadow(0 0 5px currentColor);
}
.touch-map .pad {
  fill: currentColor;
  fill-opacity: 0.23;
}
.touch-map circle {
  fill: #04283ccf;
  filter: drop-shadow(0 0 4px currentColor);
}
.touch-map .dot {
  fill: white;
  stroke: none;
}
.glass.grab {
  cursor: pointer;
}
.glass.moving {
  cursor: grabbing;
}
.glass:focus-visible {
  box-shadow: inset 0 0 0 1px #9cf4ff70;
}
.hands button,
.hands select {
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: none;
  min-height: 40px;
  min-width: 40px;
  border-radius: 24px;
  color: #f2f8ff;
  font:
    600 13px system-ui,
    sans-serif;
  padding: 0;
  background: transparent;
}
.hands button:focus-visible,
.hands select:focus-visible,
.hands input:focus-visible {
  outline: 2px solid var(--cyan);
  outline-offset: 3px;
}
.hands button:disabled {
  opacity: 0.44;
}
.hands-top {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  padding: calc(var(--safe) + env(safe-area-inset-top)) var(--safe) 32px;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  pointer-events: none;
  background: linear-gradient(#010611c9, transparent);
}
.hands-top > * {
  pointer-events: auto;
}
.hands-steps,
.hands-top .return,
.hands-tools,
.performance,
.poses,
.orbit-buttons {
  background: var(--glass);
  backdrop-filter: blur(20px);
  box-shadow: 0 6px 25px #0002;
  border: 1px solid var(--line);
}
.hands-steps,
.hands-tools,
.orbit-buttons {
  display: flex;
  align-items: center;
  border-radius: 28px;
  padding: 3px;
  gap: 2px;
}
.hands-steps button {
  padding: 0 19px;
  color: #bdcbdb;
  min-height: 36px;
}
.hands button:hover {
  background: #a2dbff17;
  color: white;
}
.hands-steps button[aria-pressed="true"] {
  background: #ecf7ff;
  color: #081424;
}
.hands-top .return {
  padding: 0 17px;
  justify-self: start;
  min-height: 44px;
}
.hands-tools {
  justify-self: end;
}
.hands-bottom {
  position: absolute;
  inset: auto 0 0;
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 20px var(--safe) calc(var(--safe) + env(safe-area-inset-bottom));
  pointer-events: none;
  background: linear-gradient(transparent, #03081099);
}
.hands-bottom .room-views {justify-self:center;}
.hands-bottom > * {
  pointer-events: auto;
}
.hands-hint {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 480;
  color: #c6d7e6;
  text-shadow: 0 2px 5px #0008;
  pointer-events: none;
}
.hands-hint.highlight {
  color: var(--cyan);
}
.performance {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 22% minmax(0, 1fr);
  align-items: center;
  width: min(800px, 100%);
  border-radius: 44px;
  box-sizing: border-box;
  padding: 8px 11px;
  gap: 22px;
  box-shadow:
    inset 0 1px 2px #d1eeff0a,
    0 9px 38px #0004;
}
.channel {
  display: flex;
  align-items: center;
  gap: 14px;
  --tone: var(--cyan);
}
.channel-B {
  grid-column: 3;
  grid-row: 1;
  flex-direction: row-reverse;
  --tone: #ffa68a;
}
.fade {
  grid-row: 1;
  grid-column: 2;
}
.fade label {
  display: grid;
  gap: 4px;
  justify-items: center;
  font-size: 11px;
  line-height: 1.2;
  font-weight: 520;
  letter-spacing: 0.01em;
  color: #d3dfec;
}
.fade input,
.poses input {
  width: 100%;
  margin: 0;
  background: none;
  accent-color: #edf9ff;
  cursor: pointer;
  min-width: 0;
}
.fade input {
  -webkit-appearance: none;
  appearance: none;
  height: 22px;
}
.fade input::-webkit-slider-runnable-track {
  height: 3px;
  background: linear-gradient(to right, var(--cyan), #526276, #ff9a74);
  border-radius: 3px;
}
.fade input::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 13px;
  height: 20px;
  border-radius: 3px;
  margin-top: -8px;
  border: 2px solid #ddd;
  background: linear-gradient(90deg, #e4f0fa 43%, #10141b 44%, #0b1525 57%, #fdfefd 58%);
  box-shadow: 0 1px 5px #05080e99;
}
.channel .play-channel {
  color: var(--tone);
  border: 1px solid color-mix(in srgb, var(--tone), transparent 72%);
  background: color-mix(in srgb, var(--tone) 10%, transparent);
  min-width: 70px;
  font-size: 15px;
  min-height: 44px;
}
.channel .play-channel.active,
.channel .play-channel:hover {
  background: var(--tone);
  color: #031228;
}
.hands .sample {
  flex: 1;
  position: relative;
  height: 36px;
  min-width: 0;
  min-height: 36px;
}
.hands .sample[aria-pressed="true"] {
  box-shadow: 0 2px 0 -1px var(--tone);
}
.closeups {
  display: none;
}
@media (max-aspect-ratio: 21/25) and (min-height: 530px) {
  .closeups {
    display: flex;
    gap: 3px;
    border-radius: 28px;
    padding: 3px;
    background: var(--glass);
    backdrop-filter: blur(20px);
    border: 1px solid var(--line);
  }
  .closeups button {
    padding: 0 clamp(10px, 3.6vw, 20px);
    font-size: 12px;
    min-height: 37px;
  }
  .hands .closeups [aria-pressed="true"] {
    background: #ecf7ff;
    color: #081424;
  }
  .hands .closeups :nth-child(2)[aria-pressed="true"] {
    background: var(--cyan);
  }
  .hands .closeups :nth-child(4)[aria-pressed="true"] {
    background: #ffa68a;
  }
}
.sample canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.poses {
  border-radius: 48px;
  display: flex;
  gap: 14px;
  align-items: center;
  padding: 4px 18px 4px 4px;
  width: min(580px, 100%);
  box-sizing: border-box;
}
.poses input {
  flex: 1 1 0;
  width: auto;
}
.poses select {
  flex: 0 0 auto;
  min-width: 6.5rem;
  max-width: 40%;
  text-transform: capitalize;
}
.hands-tools .record {
  padding: 0 11px;
  font-size: 12px;
}
.record i,
.tracking:before {
  content: "";
  display: inline-block;
  width: 11px;
  height: 11px;
  border-radius: 100%;
  background: #ff6a70;
  box-shadow: 0 0 10px #ff4a4952;
}
.record:hover i {
  box-shadow:
    0 0 0 3px #260d1066,
    0 0 0 4px #ff8b8b;
}
.hands .use-take .accept {
  background: var(--cyan);
  color: #071623;
}
.tracking {
  padding-left: 16px;
  gap: 13px;
}
.tracking time {
  font:
    600 13px/1 ui-monospace,
    monospace;
  font-variant-numeric: tabular-nums;
  min-width: 10ch;
  text-align: center;
}
.hands .cancel-take {
  background: #f6fbff16;
}
.dots {
  display: flex;
  align-items: center;
  gap: 4px;
}
.dots i {
  width: 4px;
  height: 10px;
  background: #99bad744;
  border-radius: 2px;
}
.dots i:nth-child(4n + 1) {
  height: 15px;
}
.dots .struck {
  background: #ff6a70;
}
@media (max-width: 830px) {
  .hands-tools .record span {
    display: none;
  }
  .hands .record {
    padding: 0 4px;
  }
  .tracking time {
    min-width: 6ch;
  }
  .dots {
    display: none;
  }
}
@media (max-width: 660px) {
  .hands-top {
    gap: 4px;
  }
  .hands-top .return {
    width: 40px;
    padding: 0;
  }
  .return span {
    display: none;
  }
  .hands-steps button {
    padding: 0 12px;
    font-size: 12px;
  }
  .hands-tools {
    gap: 0;
    padding: 1px;
  }
  .hands-tools button {
    min-width: 34px;
    min-height: 38px;
  }
  .hands-tools .reset-camera:not(:only-child) {
    display: none;
  }
  .performance {
    grid-template-columns: minmax(0, 1fr) 24% minmax(0, 1fr);
    gap: 10px;
    padding: 6px 8px;
  }
  .channel {
    gap: 6px;
  }
  .channel .play-channel {
    min-width: 55px;
    font-size: 13px;
    gap: 4px;
  }
  .hands-hint {
    font-size: 12px;
    text-align: center;
  }
  .fade label {
    font-size: 10px;
  }
}
@media (max-width: 970px) {
  .hands-top {
    grid-template-columns: auto 1fr auto;
  }
  .hands-steps {
    justify-self: center;
  }
}
@media (max-width: 459px) {
  .hands-top {
    grid-template-columns: auto 1fr auto;
    padding-inline: 9px;
  }
  .hands-steps button {
    padding: 0 clamp(5px, 2.1vw, 10px);
  }
  .hands .closeups button {
    padding-inline: clamp(6px, 2.25vw, 11px);
  }
  .tracking time {
    line-height: 1.2;
  }
}
@media (max-width: 408px) {
  .hands-top {
    padding-inline: 9px;
    grid-template-columns: auto 1fr auto;
  }
  .hands-steps {
    justify-self: center;
  }
  .hands-steps button {
    min-width: 35px;
    line-height: 1.14;
    padding: 0 6px;
    font-size: 11.5px;
  }
  .use-take button {
    padding: 0 6px;
    font-size: 11px;
  }
  .hands-top:has(.use-take) .hands-tools,
  .hands-top:has(.tracking) .hands-tools {
    display: none;
  }
  .hands-top:has(.use-take),
  .hands-top:has(.tracking) {
    grid-template-columns: auto 1fr;
  }
  .hands .closeups button {
    padding-inline: 6px;
    font-size: 11px;
  }
  .tracking {
    padding-left: 9px;
    gap: 6px;
  }
  .tracking time {
    font-size: 11px;
  }
}
@media (max-width: 345px) {
  .hands-steps button {
    padding: 0 4px;
    font-size: 11px;
  }
  .hands-steps {
    padding: 2px;
    gap: 1px;
  }
  .hands-tools button {
    min-width: 32px;
  }
  .hands-top {
    padding-inline: 6px;
  }
}
@media (max-height: 480px) {
  .hands-top {
    padding-top: 6px;
    padding-bottom: 2px;
  }
  .hands-bottom {
    gap: 0;
    padding-top: 2px;
    padding-bottom: max(6px, env(safe-area-inset-bottom));
  }
  .performance {
    width: min(590px, 96vw);
    padding: 4px 7px;
    gap: 12px;
  }
  .hands-hint {
    display: none;
  }
  .channel .play-channel {
    min-height: 38px;
  }
  .hands .sample {
    height: 28px;
    min-height: 28px;
  }
}

.director {
  box-sizing: border-box;
  width: min(624px, 100%);
  color: #f5fafc;
  background: var(--glass);
  border: 1px solid var(--line);
  box-shadow: 0 9px 28px #0003;
  border-radius: 24px;
  backdrop-filter: blur(20px);
  padding: 6px;
}
.director nav {
  display: flex;
  align-items: center;
  margin-bottom: 5px;
}
.director nav button {
  flex: 1 1 auto;
  white-space: nowrap;
}
.director .chapter-number {
  display: none;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 520px) {
  .director nav button {
    flex: 0 0 15%;
  }
  .director nav button[aria-pressed="true"] {
    flex: 1;
  }
  .director nav button[aria-pressed="false"] .chapter-number {
    display: inline;
  }
  .director nav button[aria-pressed="false"] .chapter-text {
    display: none;
  }
}
.director nav button {
  min-width: 0;
  min-height: 34px;
  padding: 4px;
  line-height: 1.14;
  font-size: 12px;
  color: #adc2cf;
}
.director .director-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.director .director-row input {
  display: block;
  flex: 1;
  height: 34px;
  min-width: 30px;
  margin: 0;
  cursor: pointer;
  appearance: none;
  background: linear-gradient(90deg, var(--cyan) var(--fill), #7893aa62 var(--fill)) no-repeat center/100% 4px;
  accent-color: var(--cyan);
}
.director input::-webkit-slider-thumb {
  appearance: none;
  background: #ecfdff;
  box-shadow: 0 0 0 3px #97fdff33;
  border-radius: 50%;
  width: 13px;
  height: 13px;
}
.director .guide-play {
  background: var(--cyan);
  color: #04111f;
}
.director time {
  font-size: 12px;
  color: #d5e9f2;
  min-width: 38px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.director .take-angle {
  background: #d8faff;
  color: #03121e;
  padding: 0 16px;
}
.director button[aria-pressed="true"] {
  color: var(--cyan);
  background: #7cedff1a;
}
.director .take-angle:hover,
.director .guide-play:hover {
  background: #fff;
  color: #081322;
}
@media (max-width: 670px) {
  .director .director-row {
    gap: 8px;
  }
  .director .take-angle {
    padding: 0;
  }
  .director .take-angle span {
    display: none;
  }
  .director nav button {
    font-size: 11px;
    padding: 3px;
  }
}
@media (max-height: 480px) {
  .director {
    width: min(94%, 624px);
    padding: 4px;
  }
  .director nav {
    margin-bottom: 2px;
  }
  .director nav button {
    min-height: 27px;
    font-size: 11px;
  }
  .director .director-row button {
    min-height: 33px;
  }
}
.live-name {
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 650;
  font-size: 18px;
  letter-spacing: -0.04em;
  color: white;
}
@media (max-width: 600px) {
  .hands-top:has(.live-name) {
    grid-template-columns: auto 1fr;
  }
  .live-name {
    font-size: 0;
    gap: 0;
  }
  .live-name :deep(svg) {
    width: 25px;
    height: 25px;
  }
}
@media (min-width: 890px) and (min-height: 1070px) and (max-aspect-ratio: 1/1) {
  .live-name {
    font-size: 26px;
  }
  .live-name :deep(svg) {
    width: 32px;
    height: 32px;
  }
  .tracking time,
  .hands-hint {
    font-size: 18px;
  }
  .tracking .dots {
    height: 23px;
  }
  .hands .closeups button,
  .hands .channel button,
  .tracking button {
    font-size: 16px;
  }
}
</style>
