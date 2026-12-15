<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import {
  capturePayload, fileProblem, imagePoint, inspectFrame, photoTypes, qualityHint, videoBytes, videoSeconds, videoTypes,
  type CaptureKind, type CapturePayload, type Point, type Quality,
} from "./captureQuality";

const OrbitDraft=defineAsyncComponent(()=>import("./OrbitDraft.vue"));
const previewing=ref(false);
const props = defineProps<{ busy: boolean; error: string; progress: string; initialKind?: CaptureKind }>();
const emit = defineEmits<{ close: []; submit: [payload: CapturePayload] }>();
const dialog = ref<HTMLDialogElement>();
const picker = ref<HTMLInputElement>();
const nativeCapture = ref<HTMLInputElement>();
const live = ref<HTMLVideoElement>();
const clip = ref<HTMLVideoElement>();

type Shot = {
  file: File;
  url: string;
  point?: Point;
  quality?: Quality;
  matte?: boolean;
  ratio?: number;
  duration?: number;
  unavailable?: boolean;
};
type Draft = { shots: [Shot?, Shot?]; active: 0 | 1; width: string };
const draft = (): Draft => ({ shots: [], active: 0, width: "" });
const drafts = reactive({ object: draft(), room: draft(), video: draft(), "object-video": draft() });
const modes = [
  { id: "object", label: "Object", icon: "cube" },
  { id: "room", label: "Room", icon: "home" },
  { id: "object-video", label: "Object video", icon: "orbit" },
  { id: "video", label: "Walkthrough", icon: "film" },
] as const;
const detail = {
  title: "Detail photo", icon: "focus",
  tip: "Move closer to the object. Include its full outline and a little background.",
};
const shots = {
  object: [
    { title: "Front photo", icon: "image", tip: "Face the object straight on. Leave a little space around its outline." },
    { title: "Side photo", icon: "orbit", tip: "Photograph the right side at the same height, with the front facing left." },
  ],
  room: [
    { title: "Wide photo", icon: "home", tip: "Stand in a corner. Frame the floor and two walls." },
    detail,
  ],
  "object-video": [
    { title: "Object clip", icon: "orbit", tip: "Move slowly around one still object. Keep its outline clear and include a higher angle. Avoid zooming." },
  ],
  video: [
    { title: "Video clip", icon: "film", tip: "Walk slowly in a short arc. Keep the same features in view and avoid zooming." },
    detail,
  ],
};
const kind = ref<CaptureKind>(props.initialKind || "object");
const current = computed(() => drafts[kind.value]);
const active = computed(() => current.value.active);
const shot = computed(() => current.value.shots[active.value]);
const step = computed(() => shots[kind.value][active.value]);
const objectVideo = computed(() => kind.value === "object-video");
const object = computed(() => kind.value === "object" || objectVideo.value);
const video = computed(() => (kind.value === "video" || objectVideo.value) && active.value === 0);
const reviewClip = ref(false);
const placement = computed(() => kind.value === "room" && active.value === 0 && !!current.value.shots[1]);
const markable = computed(() => placement.value || (object.value ? active.value === 0 : active.value === 1));
const hasWidth = computed(() => kind.value === "object" || !!current.value.shots[1]);
const width = computed(() => current.value.width.trim() && hasWidth.value
  ? Number(current.value.width.trim().replace(",", ".")) : undefined);
const invalidWidth = computed(() => width.value !== undefined &&
  (!Number.isFinite(width.value) || width.value < 1 || width.value > 100000));
const tooLong = computed(() => (kind.value === "video" || objectVideo.value) && (current.value.shots[0]?.duration || 0) > videoSeconds);
const payload = computed(() => capturePayload(kind.value, current.value.shots[0], current.value.shots[1], width.value));
const localError = ref("");
const edited = ref(false);
const dragging = ref(false);
const camera = ref<"off" | "opening" | "live" | "recording" | "saving">("off");
const locked = computed(() => props.busy || camera.value === "recording" || camera.value === "saving");
const liveQuality = ref<Quality>();
const quality = computed(() => camera.value === "off" ? shot.value?.quality : liveQuality.value);
const warning = computed(() => quality.value && qualityHint(quality.value));
const elapsed = ref(0);
const isMobile = matchMedia("(pointer:coarse)").matches;
const sample = document.createElement("canvas");

function resetError() {
  localError.value = "";
  edited.value = true;
}
function select(mode: CaptureKind, index: 0 | 1) {
  if (locked.value) return;
  stopCamera();
  resetError();
  kind.value = mode;
  current.value.active = index;
  reviewClip.value = false;
  warmDepth();
}
function clear(index: 0 | 1) {
  const old = current.value.shots[index];
  if (old) URL.revokeObjectURL(old.url);
  current.value.shots[index] = undefined;
  const wide = current.value.shots[0];
  if (kind.value === "room" && index === 1 && wide) wide.point = undefined;
  resetError();
}
function takeFiles(files: FileList | File[]) {
  if (!files.length || locked.value) return;
  stopCamera();
  resetError();
  const picked = Array.from(files);
  if (objectVideo.value && picked.length > 1) {
    localError.value = "Choose one object video.";
    return;
  }
  if (picked.length > 2) {
    localError.value = "Choose up to two files for this capture.";
    return;
  }
  const first = picked.length === 2 ? 0 : active.value;
  if (picked.length === 2 && kind.value === "video" && !fileProblem(picked[1], true)) picked.reverse();
  for (const [i, file] of picked.entries()) {
    const problem = fileProblem(file, objectVideo.value || (kind.value === "video" && first + i === 0));
    if (problem) {
      localError.value = problem;
      return;
    }
  }
  for (const [i, file] of picked.entries()) {
    const index = (first + i) as 0 | 1;
    clear(index);
    current.value.shots[index] = { file, url: URL.createObjectURL(file) };
  }
  current.value.active = first;
  reviewClip.value = false;
}
function fromInput(event: Event) {
  const source = event.target as HTMLInputElement;
  if (source.files) takeFiles(source.files);
  source.value = "";
}
function drop(event: DragEvent) {
  dragging.value = false;
  if (event.dataTransfer) takeFiles(event.dataTransfer.files);
}
function measure(source: HTMLImageElement | HTMLVideoElement, w: number, h: number) {
  if (!w || !h) return;
  const scale = Math.min(1, 320 / Math.max(w, h));
  sample.width = Math.max(3, Math.round(w * scale));
  sample.height = Math.max(3, Math.round(h * scale));
  const context = sample.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  context.drawImage(source, 0, 0, sample.width, sample.height);
  const frame=context.getImageData(0, 0, sample.width, sample.height);
  if (source instanceof HTMLImageElement && shot.value) {
    let transparent=0;
    for(let i=3;i<frame.data.length;i+=4)if(frame.data[i]<128)transparent++;
    shot.value.matte=transparent>frame.width*frame.height*0.01;
  }
  return inspectFrame(frame);
}
function preview(event: Event) {
  const media = event.target as HTMLImageElement | HTMLVideoElement;
  const item = shot.value;
  if (!item || media.src !== item.url) return;
  if (event.type === "error") {
    // The local importer may still support HEIC and QuickTime codecs.
    item.unavailable = true;
    return;
  }
  if (media instanceof HTMLImageElement) {
    item.ratio = media.naturalWidth / media.naturalHeight;
    item.quality = measure(media, media.naturalWidth, media.naturalHeight);
  } else {
    if (Number.isFinite(media.duration)) item.duration = media.duration;
    if (event.type === "loadeddata") {
      if (objectVideo.value && media.videoHeight) item.ratio = media.videoWidth / media.videoHeight;
      item.quality = measure(media, media.videoWidth, media.videoHeight);
    }
  }
}
function toggleClip() {
  if (reviewClip.value && clip.value) {
    clip.value.pause();
    clip.value.currentTime = 0;
  }
  reviewClip.value = !reviewClip.value;
}
function mark(event: MouseEvent) {
  if (!shot.value?.ratio || !markable.value || props.busy) return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  shot.value.point = event.detail ? imagePoint(rect, event.clientX, event.clientY) : [0.5, 0.5];
  resetError();
}
function moveMark(event: KeyboardEvent) {
  if (!markable.value || !shot.value?.ratio || props.busy) return;
  const offset: Record<string, Point> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  const delta = offset[event.key];
  if (!delta) return;
  event.preventDefault();
  const [x, y] = shot.value.point || [0.5, 0.5];
  const unit = (n: number) => Math.min(1, Math.max(0, n));
  shot.value.point = [unit(x + delta[0] * 0.01), unit(y + delta[1] * 0.01)];
  resetError();
}

let stream: MediaStream | undefined;
let recorder: MediaRecorder | undefined;
let session = 0;
let sampling: number | undefined;
let timer: number | undefined;
function stopCamera() {
  session++;
  clearInterval(sampling);
  clearInterval(timer);
  if (recorder?.state === "recording") recorder.stop();
  recorder = undefined;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  if (live.value) live.value.srcObject = null;
  camera.value = "off";
  liveQuality.value = undefined;
}
function cameraFailure(message: string) {
  stopCamera();
  localError.value = message;
}
const recordType = typeof MediaRecorder === "undefined" ? undefined :
  ["video/mp4", "video/webm;codecs=vp8", "video/webm"].find(type => MediaRecorder.isTypeSupported(type));
async function openCamera() {
  resetError();
  if (!navigator.mediaDevices?.getUserMedia || (video.value && !recordType)) {
    if (isMobile) nativeCapture.value?.click();
    else localError.value = "Live capture needs camera support and HTTPS or localhost. Choose a file instead.";
    return;
  }
  const id = ++session;
  camera.value = "opening";
  try {
    const opened = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    if (session !== id) return opened.getTracks().forEach(track => track.stop());
    stream = opened;
    stream.getVideoTracks()[0].onended = () => {
      if (id === session) cameraFailure("Camera disconnected. Reopen it or choose a file.");
    };
    await nextTick();
    if (!live.value || session !== id) return;
    live.value.srcObject = opened;
    await live.value.play();
    if (session !== id) return;
    camera.value = "live";
    const start = () => live.value && (liveQuality.value = measure(live.value, live.value.videoWidth, live.value.videoHeight));
    start();
    sampling = window.setInterval(start, 650);
  } catch {
    if (id === session) cameraFailure("Camera unavailable. Allow camera access in your browser or choose a file.");
  }
}
function shutter() {
  if (camera.value === "recording") return finishRecording();
  if (camera.value !== "live" || !stream || !live.value) return;
  const id = session;
  if (!video.value) {
    camera.value = "saving";
    const frame = document.createElement("canvas");
    frame.width = live.value.videoWidth;
    frame.height = live.value.videoHeight;
    frame.getContext("2d")!.drawImage(live.value, 0, 0);
    frame.toBlob(blob => {
      if (id !== session) return;
      if (!blob) return cameraFailure("Could not save the photo. Take another shot.");
      stopCamera();
      takeFiles([new File([blob], "photo-" + Date.now() + ".jpg", { type: "image/jpeg" })]);
    }, "image/jpeg", 0.94);
    return;
  }
  try {
    const writer = recorder = new MediaRecorder(stream, { mimeType: recordType, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    let size = 0;
    writer.ondataavailable = ({ data }) => {
      if (session !== id) return;
      chunks.push(data);
      size += data.size;
      if (size >= videoBytes * 0.98) finishRecording();
    };
    writer.onerror = () => {
      if (id === session) cameraFailure("Could not record a clip. Try a shorter take or choose a file.");
    };
    writer.onstop = () => {
      if (session !== id) return;
      const type = writer.mimeType.split(";")[0];
      const name = "clip-" + Date.now() + (type === "video/mp4" ? ".mp4" : ".webm");
      stopCamera();
      takeFiles([new File(chunks, name, { type })]);
    };
    writer.start(1000);
    elapsed.value = 0;
    const started = performance.now();
    camera.value = "recording";
    clearInterval(timer);
    timer = window.setInterval(() => {
      elapsed.value = Math.floor((performance.now() - started) / 1000);
      if (elapsed.value >= videoSeconds - 1) finishRecording();
    }, 250);
  } catch {
    cameraFailure("Recording unavailable. Choose a video from this device.");
  }
}
function finishRecording() {
  if (recorder?.state !== "recording") return;
  camera.value = "saving";
  clearInterval(timer);
  recorder.stop();
}
function hidden() {
  if (!document.hidden) return;
  if (camera.value === "recording") finishRecording();
  else if (camera.value !== "saving") stopCamera();
}
function cancel() {
  if (props.busy) return;
  if (camera.value !== "off") stopCamera();
  else emit("close");
}
function submit() {
  if (!payload.value || props.busy || tooLong.value || camera.value !== "off") return;
  edited.value = false;
  localError.value = "";
  emit("submit", payload.value);
}
let warmed = false;
function warmDepth() {
  // Object scans use the native multi-view solver without a depth worker.
  if (objectVideo.value || warmed) return;
  warmed = true;
  void fetch("/api/capture/warm", {method:"POST",headers:{"X-Capture-Warm":"1"},redirect:"error"}).catch(()=>{});
}
onMounted(() => {
  dialog.value?.showModal();
  // No source file or identifier goes to the server until the user submits.
  warmDepth();
  document.addEventListener("visibilitychange", hidden);
});
onBeforeUnmount(() => {
  stopCamera();
  document.removeEventListener("visibilitychange", hidden);
  for (const d of Object.values(drafts)) for (const item of d.shots) if (item) URL.revokeObjectURL(item.url);
  dialog.value?.close();
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="capture-guide" role="dialog" aria-labelledby="capture-title"
      @cancel.prevent="cancel" @dragover.prevent @drop.prevent="drop">
      <header>
        <h2 id="capture-title" tabindex="-1" autofocus><Icon name="focus" :size="22" />{{ tr("Guided capture") }}</h2>
        <span class="privacy"><Icon name="lock" :size="14" />{{ tr("Local only") }}</span>
        <button class="close" :aria-label="tr('Close')" :disabled="busy" @click="emit('close')"><Icon name="x" /></button>
      </header>
      <div class="modes" role="group" :aria-label="tr('Capture mode')">
        <button v-for="mode in modes" :key="mode.id" :disabled="locked"
          :aria-pressed="mode.id === kind" @click="select(mode.id, drafts[mode.id].active)">
          <Icon :name="mode.icon" :size="16" />{{ tr(mode.label) }}
        </button>
      </div>
      <div class="workspace" :inert="busy">
        <section class="stage" :class="{ dragging }"
          @dragenter.prevent="dragging = !locked" @dragleave="dragging = false">
          <div class="view" :class="{ empty: !shot && camera === 'off' }">
            <template v-if="camera !== 'off'">
              <video ref="live" playsinline autoplay muted></video>
              <span v-if="camera === 'opening'" class="message">{{ tr("Waiting for camera access…") }}</span>
              <div v-if="camera === 'recording'" class="timer"><i></i>{{ elapsed }} s / {{ videoSeconds }} s</div>
              <span class="framing"></span>
            </template>
            <template v-else-if="shot">
              <div v-if="shot.unavailable" class="message">
                <Icon :name="step.icon" :size="34" />
                <strong>{{ shot.file.name }}</strong>
                {{ tr("Preview unavailable. The local importer will try to read this file.") }}
              </div>
              <template v-else>
                <video v-if="video" ref="clip" :key="shot.url" :src="shot.url" :controls="!objectVideo || reviewClip" playsinline muted preload="auto"
                  @loadeddata="preview" @durationchange="preview" @error="preview"></video>
                <!-- Keep the marker inside the first frame, excluding letterboxing and playback controls. -->
                <button v-if="!video || (objectVideo && !reviewClip && shot.ratio)" :inert="previewing" class="photo"
                  :class="{ selectable: markable, 'clip-target': objectVideo }" :disabled="!markable || busy"
                  :style="{ '--ratio': shot.ratio || 1 }" @click="mark" @keydown="moveMark"
                  :aria-label="tr(!markable ? step.title : placement ? 'Mark object position' : 'Mark subject')">
                  <img v-if="!video" :key="shot.url" :src="shot.url" :alt="tr(step.title)" draggable="false" @load="preview" @error="preview" />
                  <span v-if="shot.point" class="cross" :style="{ left: shot.point[0] * 100 + '%', top: shot.point[1] * 100 + '%' }"></span>
                </button>
              </template>
            </template>
            <template v-else>
              <span class="framing"></span>
              <svg class="guide" viewBox="0 0 280 168" fill="none" stroke="currentColor"
                stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <g stroke-width=".8" opacity=".25">
                  <path d="M15 111l96-48m-68 62 96-48m-68 62 96-48m-68 62 96-48m-68 62 96-48M29 97l132 66M57 83l132 66M85 69l132 66M113 55l132 66M141 41l124 62" />
                </g>
                <g v-if="object || active">
                  <g :transform="kind === 'object' && active === 1 ? 'translate(280 0) scale(-1 1)' : ''">
                    <path d="M85 39l47-24 63 32-47 24Z" fill="#47504f"/>
                    <path d="M85 39l63 32v63l-63-32Z" fill="#343d3c"/>
                    <path d="M195 47l-47 24v63l47-24Z" fill="#242b2c"/>
                    <path d="M85 102l47-24 63 32M132 78V15" stroke-dasharray="3 5" opacity=".45"/>
                    <path d="M94 53l45 23v44L94 97Z" fill="#262f2f" stroke="#f0ba77" />
                    <path d="M102 90l8-6 7 9 8-5 9 21-32-16Z" fill="#f0ba77" stroke="#f0ba77" />
                    <ellipse cx="109" cy="73" rx="3.5" ry="4.7" transform="rotate(-31 109 73)" fill="#f0ba77" stroke="none"/>
                  </g>
                  <path d="M65 84H49V68m165 16h16V68M65 22H49v16m165-16h16v16" stroke="#f4c485" stroke-width="2"/>
                  <g v-if="objectVideo || (kind === 'object' && active === 1)" stroke="#f4c485" stroke-width="2">
                    <path d="M51 103c-21 47 155 76 185 11m-12 6 12-6 1 13"/>
                  </g>
                </g>
                <g v-else>
                  <path d="M39 101L140 52l101 49-101 51Z" fill="#323b3d"/>
                  <path d="M39 101V48l101-46v50Z" fill="#374241"/>
                  <path d="M140 52V2l101 46v53Z" fill="#283132"/>
                  <path d="M162 23l57 26v30l-57-27Zm29 13v30m-29-29 57 26" stroke="#f0ba77" fill="#554d40"/>
                  <path d="M54 93V74l58-28 8 4v14l20 10v20l-59 29-27-13Z" fill="#333f40"/>
                  <path d="M54 74l8 4 58-28M81 123v-20l59-29M81 103 62 93V78m0 15 58-29m-29 14 19 11" />
                  <path v-if="kind === 'video'" d="M94 150c43 22 131-18 123-49m-7 11 7-11 10 8" stroke="#f4c485" stroke-width="2" />
                  <g v-else stroke="#f4c485"><ellipse cx="169" cy="108" rx="22" ry="9" stroke-dasharray="3 4"/><path d="M169 82v25m-9-8 9 8 9-8"/></g>
                </g>
              </svg>
              <strong>{{ tr(step.title) }}</strong>
              <span class="drop-hint">{{ tr(video ? "Drop a clip here" : active ? "Drop a photo here" : "Drop one or two photos in order") }}</span>
              <small>{{ tr(video ? "MP4, MOV or WebM · Up to 2 min" : "JPEG, PNG, WebP or HEIC · Up to 24 MiB") }}</small>
            </template>
            <OrbitDraft v-if="kind==='object' && !active && camera==='off'" :file="shot?.file" :focus="shot?.point"
              :busy="busy" @active="previewing=$event"/>
            <div v-if="dragging" class="drop">{{ tr("Drop files here") }}</div>
          </div>
          <div v-if="shot && camera === 'off' && markable && !shot.unavailable" class="picking">
            <Icon :name="placement ? 'pin' : 'focus'" :size="16"/>
            <span v-if="objectVideo && reviewClip">{{ tr(shot.point ? "First frame marked" : "Automatic selection") }}</span>
            <span v-else-if="objectVideo && !shot.point">{{ tr("Tap inside the object on the first frame or leave it automatic.") }}</span>
            <span v-else-if="previewing">{{ tr("Switch to Photo to change the subject.") }}</span>
            <span v-else-if="shot.point">{{ tr(placement ? "Position marked" : "Subject marked") }}</span>
            <span v-else>{{ tr(placement ? "Tap the object’s position or leave it automatic." : "Tap inside the subject or leave it automatic.") }}</span>
            <button v-if="shot.point" :disabled="busy" @click="shot.point = undefined; resetError()">{{ tr("Reset") }}</button>
            <button v-if="objectVideo" :disabled="busy" @click="toggleClip">{{ tr(reviewClip ? "Mark first frame" : "Review clip") }}</button>
          </div>
          <div v-if="shot?.matte && camera==='off'" class="quality" role="status">
            <Icon name="check-circle" :size="16"/>{{ tr("Transparent background detected") }}
          </div>
          <div v-else-if="quality" class="quality" :class="{ caution: warning }" role="status">
            <Icon :name="warning ? 'alert' : 'check-circle'" :size="16"/>
            <span><template v-if="video && camera === 'off'">{{ tr("First frame") }} · </template>{{ tr(warning || "Good light and visible detail") }}</span>
          </div>
          <div class="tools">
            <template v-if="camera === 'off'">
              <button class="choose" :disabled="busy" @click="picker?.click()">
                <Icon :name="shot ? 'refresh' : 'folder'" :size="17"/>{{ tr(shot ? "Replace" : video ? "Choose video" : "Choose photo") }}
              </button>
              <button :disabled="busy" @click="openCamera">
                <Icon name="camera" :size="17"/>{{ tr(shot ? "Retake" : "Use camera") }}
              </button>
              <button v-if="shot" class="remove" :disabled="busy" :aria-label="tr('Remove')" :title="tr('Remove')" @click="clear(active)">
                <Icon name="trash" :size="17"/>
              </button>
            </template>
            <template v-else>
              <button class="choose" :disabled="camera === 'opening' || camera === 'saving'" @click="shutter">
                <Icon :name="camera === 'recording' ? 'square' : video ? 'film' : 'camera'" :size="17"/>
                {{ tr(camera === "saving" ? "Saving…" : camera === "recording" ? "Stop recording" : video ? "Record video" : "Take photo") }}
              </button>
              <button @click="stopCamera">{{ tr("Cancel") }}</button>
            </template>
          </div>
        </section>

        <section class="shots" :aria-label="tr('Capture list')">
          <button v-for="(item, i) in shots[kind]" :key="i" :aria-pressed="i === active" :disabled="locked"
            @click="select(kind, i as 0 | 1)">
            <span class="badge" :class="{ ready: current.shots[i] }">
              <Icon v-if="current.shots[i]" name="check" :size="16"/><template v-else>{{ i + 1 }}</template>
            </span>
            <span class="shot-info"><strong>{{ tr(item.title) }}</strong>
              <small>{{ current.shots[i]?.file.name || tr(i === 1 ? "Optional" : "Required") }}</small>
            </span>
            <Icon class="indicator" name="chevron-right" :size="16"/>
          </button>
        </section>
        <p class="tip"><Icon name="aperture" :size="17"/>
          <span>{{ tr(step.tip) }}
            <template v-if="!object && !active && !current.shots[1]">{{ tr("Add a detail photo for a separate object.") }}</template>
            <template v-if="kind === 'room' && active && shot && current.shots[0]">{{ tr("To set its position, return to the wide photo and tap a spot.") }}</template>
          </span>
        </p>
        <section class="finish">
          <label v-if="hasWidth" class="scale">
            <span>{{ tr("Object width") }}<small>{{ tr("Optional") }}</small></span>
            <span class="size"><input type="text" inputmode="decimal" :placeholder="tr('Auto')" v-model="current.width"
              :disabled="busy" :aria-invalid="invalidWidth" @input="resetError" /> mm</span>
          </label>
          <p v-if="invalidWidth" role="alert">{{ tr("Enter a width from 1 to 100,000 mm.") }}</p>
          <p v-if="tooLong" role="alert">{{ tr("Trim the video to 2 minutes or less.") }}</p>
          <p v-if="localError || (error && !edited)" role="alert">{{ localError ? tr(localError) : error }}</p>
          <button v-if="active && !current.shots[0]" class="build"
            :disabled="camera !== 'off' || busy" @click="select(kind, 0)">
            <Icon name="arrow-left" :size="16"/>{{ tr(kind === "room" ? "Add wide photo" : kind === "video" ? "Add video clip" : "Add front photo") }}
          </button>
          <button v-else class="build" :disabled="!payload || tooLong || camera !== 'off' || busy" @click="submit">
            {{ tr(busy ? "Refining…" : object ? "Create 3D object" : "Create 3D scene") }}<Icon name="arrow-right" :size="16" />
          </button>
        </section>
      </div>
      <input ref="picker" type="file" hidden :accept="video ? videoTypes : photoTypes" :multiple="active === 0 && !video" @change="fromInput"/>
      <input ref="nativeCapture" type="file" hidden capture="environment" :accept="video ? 'video/*' : 'image/*'" @change="fromInput"/>
      <div v-if="busy && !previewing" class="working" role="status">
        <Icon name="cube" :size="36"/>
        <strong>{{ tr(object ? "Creating your object" : "Creating your scene") }}</strong>
        <progress :aria-label="tr('Progress')"></progress>
        <span>{{ progress }}</span>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.capture-guide {
  --line: #343940;
  --muted: #aab1ba;
  --warm: #f3c384;
  --soft: #62e2ad;
  color-scheme: dark;
  background: #17191d;
  color: #f3f5f7;
  font: 14px/1.45 var(--font-sans, system-ui, sans-serif);
  font-variant-numeric: tabular-nums;
  width: min(900px, 96vw);
  max-width: 100%;
  max-height: calc(100dvh - 28px);
  border: 1px solid var(--line);
  border-radius: 20px;
  padding: 0;
  margin: auto;
  overflow: auto;
  overscroll-behavior: contain;
  box-shadow: 0 26px 100px #000a;
}
.capture-guide::backdrop { background: #07090cbb; backdrop-filter: blur(8px); }
header, h2, .privacy, .modes, button, .tools, .quality, .picking, .scale, .size, .timer { display: flex; align-items: center; }
header { padding: 16px 18px 16px 24px; gap: 18px; }
h2 { margin: 0; font-size: 19px; font-weight: 620; letter-spacing: -.035em; gap: 10px; }
h2:focus { outline: none; }
h2 svg, .tip svg, .picking svg { color: var(--warm); }
.privacy { color: var(--muted); margin-left: auto; font-size: 12px; gap: 6px; }
button {
  font: inherit;
  font-weight: 540;
  color: inherit;
  cursor: pointer;
  justify-content: center;
  min-height: 42px;
  gap: 8px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  padding: 7px 12px;
  transition: background .15s, border-color .15s;
  touch-action: manipulation;
}
button:hover:not(:disabled) { background: #ffffff0b; }
button:focus-visible, .size:focus-within { outline: 2px solid var(--warm); outline-offset: 2px; }
button:disabled:not(.photo) { opacity: .5; cursor: default; }
.close { color: var(--muted); width: 42px; padding: 0; }
.modes { position: absolute; top: 15px; left: 50%; transform: translateX(-50%); background: #0f1114; padding: 3px; border-radius: 11px; }
.modes button { color: var(--muted); min-height: 36px; padding: 5px 11px; font-size: 13px; white-space: nowrap; }
.modes button[aria-pressed=true] { color: var(--warm); background: #302b26; border-color: #6d563b; }
.workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(250px, 32%);
  grid-template-rows: auto 1fr auto;
  grid-template-areas: "stage shots" "stage tip" "stage finish";
  gap: 16px 24px;
  padding: 0 24px 24px;
}
.stage { grid-area: stage; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.view {
  flex: 1 1 auto;
  min-height: clamp(250px, 46dvh, 400px);
  position: relative;
  container-type: size;
  isolation: isolate;
  overflow: hidden;
  background: #0a0c0e;
  border-radius: 13px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
}
.view.empty {
  background:
    radial-gradient(ellipse at 50% 40%, #2d41402e 10%, #101316 78%),
    radial-gradient(#43484e 1px, transparent 1px) 0 0/16px 16px,
    #101316;
  border: 1px dashed #42484e;
}
.guide { height: 50cqh; max-width: 90%; color: #bfd1ce; margin-bottom: 4px; }
.drop-hint { color: #d5d9df; font-size: 13px; }
@media (pointer: coarse), (max-height: 550px), (max-width: 680px) { .drop-hint { display: none; } }
.view strong, .working strong { font-size: 18px; font-weight: 580; letter-spacing: -.025em; }
small { color: var(--muted); font-size: 12px; }
.framing {
  position: absolute;
  inset: 18px;
  pointer-events: none;
  border: 2px solid #f1ce9b99;
  border-radius: 5px;
  mask: conic-gradient(at 17px 17px, transparent 75%, black 0) 0 0 / calc(100% - 17px) calc(100% - 17px);
}
.drop, .working, .message {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 16px;
  gap: 10px;
  overflow-wrap: anywhere;
  color: var(--muted);
}
.message strong { color: #fff; max-width: 100%; }
.drop { background: #161715ee; border-radius: 12px; border: 2px dashed currentColor; color: var(--warm); }
.dragging * { pointer-events: none; }
.view video, .photo img { display: block; width: 100%; height: 100%; object-fit: contain; }
.photo, .photo:hover:not(:disabled) {
  background: none;
  position: relative;
  min-height: 0;
  width: min(100cqw, calc(100cqh * var(--ratio)));
  aspect-ratio: var(--ratio);
  padding: 0;
  border: 0;
  border-radius: 0;
  cursor: default;
}
.photo:focus-visible { outline-offset: -3px; }
.photo.selectable { cursor: crosshair; }
.photo img { image-orientation: from-image; }
.photo.clip-target, .photo.clip-target:hover:not(:disabled) {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
}
.cross, .cross::before, .cross::after {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.cross { width: 32px; height: 32px; border: 2px solid #ffd194; border-radius: 50%; filter: drop-shadow(0 1px 2px #000); }
.cross::before, .cross::after { content: ""; background: #fff; width: 14px; height: 2px; }
.cross::after { width: 2px; height: 14px; }
.timer { background: #131417cf; position: absolute; top: 20px; border-radius: 15px; padding: 5px 12px; gap: 8px; }
.timer i { background: #ff6e68; border-radius: 50%; width: 8px; height: 8px; }
.quality, .picking { font-size: 13px; gap: 8px; color: #d8dde3; }
.quality { color: var(--soft); }
.caution { color: var(--warm); }
.picking button { color: var(--warm); min-height: 30px; margin-left: auto; padding: 3px 8px; flex: none; }
.picking button + button { margin-left: 0; }
.tools { gap: 10px; }
.tools button { background: #20242a; border-color: #3e444d; flex: 1; }
.tools button:hover { background: #2c3138; border-color: #5a626d; }
.tools .choose { color: #ffdaa7; border-color: #705538; background: #342b22; }
.tools .choose:hover { color: var(--warm); background: #46382a; }
.tools .remove { flex: 0 0 42px; color: var(--muted); }
.shots { grid-area: shots; display: grid; gap: 10px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.shots button { padding: 13px; gap: 12px; border: 1px solid var(--line); text-align: left; }
.shots button[aria-pressed=true] { border-color: #93714a; background: #f3c3840a; }
.shot-info { min-width: 0; margin-right: auto; }
.shot-info strong { display: block; font-weight: 580; }
.shot-info small { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; margin-top: 2px; }
.badge { border-radius: 50%; display: grid; place-items: center; width: 29px; height: 29px; flex: none; font-size: 13px; color: var(--muted); background: #2c3037; }
.indicator { color: var(--muted); }
[aria-pressed=true] .badge { color: #2b2217; background: var(--warm); }
[aria-pressed=true] .indicator { color: var(--warm); }
.shots .badge.ready { color: var(--soft); background: #224037; }
.tip { grid-area: tip; display: flex; gap: 10px; align-items: start; line-height: 1.55; color: #c0c6cf; margin: 0; padding: 0 3px; font-size: 13px; }
.tip svg { margin-top: 2px; }
.finish { grid-area: finish; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.scale { justify-content: space-between; gap: 12px; font-size: 13px; }
.scale small { display: block; }
.size { background: #101215; border: 1px solid #3e444d; border-radius: 9px; padding: 8px 10px; gap: 5px; color: var(--muted); }
.size input { width: 67px; background: transparent; color: #fff; font-size: 15px; text-align: right; outline: none; border: none; padding: 1px; }
.size input::placeholder { color: var(--muted); }
.build { width: 100%; background: var(--warm); font-weight: 630; color: #211c16; }
.finish .build:disabled { background: #32363c; color: #a5acb6; opacity: 1; }
.build:hover:not(:disabled) { background: #ffd59c; }
[role=alert] { color: #ffac9d; margin: 0; overflow-wrap: anywhere; }
.working { z-index: 2; background: #121417f5; color: var(--warm); }
.working progress { accent-color: var(--warm); width: min(250px, 80%); }
.working span { color: #d1d5dc; }
@media (max-width: 865px) {
  header { padding: 8px 12px 8px 16px; gap: 8px; }
  h2 { font-size: 17px; }
  .modes { top: 8px; }
  .modes button { padding-inline: 8px; }
  .workspace { gap: 14px; padding: 4px 16px 16px; grid-template-columns: minmax(0, 1fr) 228px; }
  .shots button { padding: 10px; gap: 8px; }
  .tools { gap: 6px; }
  .tools button { padding-inline: 6px; font-size: 13px; gap: 5px; }
}
@media (max-width: 680px) and (min-height: 501px), (max-width: 560px) {
  .capture-guide { width: 100%; max-height: 100dvh; border-radius: 0; height: 100dvh; border: 0; padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom); }
  .modes { position: static; transform: none; margin: 0 14px; }
  .modes button { flex: 1; min-height: 39px; padding-inline: 5px; }
  .workspace {
    padding: 12px 14px;
    grid-template-columns: minmax(0, 1fr);
    min-height: calc(100dvh - 103px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    grid-template-rows: auto auto 1fr auto;
    grid-template-areas: "shots" "tip" "stage" "finish";
    gap: 12px;
  }
  .shots { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .shots button:only-child { grid-column: 1 / -1; }
  .shots button { padding: 8px; min-height: 54px; gap: 7px; font-size: 13px; }
  .indicator { display: none !important; }
  .badge { width: 22px; height: 22px; }
  .shot-info small { font-size: 11px; margin-top: 1px; }
  .tip { padding: 0; line-height: 1.4; }
  .stage { gap: 8px; }
  .view { min-height: clamp(210px, calc(100dvh - 530px), 50dvh); }
  .view.empty { min-height: clamp(210px, calc(100dvh - 466px), 50dvh); }
  .view small { font-size: 11px; }
  .scale { justify-content: flex-start; }
  .scale small { display: inline; margin-left: 8px; }
  .size { margin-left: auto; }
  .size input { font-size: 16px; }
  .build { min-height: 46px; }
  .working { position: fixed; }
}
@media (orientation: landscape) and (max-height: 500px) and (min-width: 561px) {
  .capture-guide { width: 100%; max-height: 100dvh; height: 100dvh; border: 0; border-radius: 0; padding: 0 env(safe-area-inset-right) 0 env(safe-area-inset-left); }
  header { padding: 4px 12px; }
  .modes { top: 3px; }
  .privacy { visibility: hidden; }
  .workspace { min-height: calc(100dvh - 50px); gap: 8px 14px; padding: 0 12px 10px; grid-template-columns: minmax(0, 1fr) minmax(220px, 36%); }
  .shots { gap: 4px; }
  .shots button { padding: 3px 8px; min-height: 38px; gap: 6px; }
  .shot-info { display: flex; align-items: center; gap: 8px; }
  .shot-info strong { flex: none; font-size: 13px; }
  .shot-info small { font-size: 11px; }
  .badge { width: 23px; height: 23px; }
  .indicator { display: none !important; }
  .stage, .finish { gap: 6px; }
  .tip, .quality, .picking { font-size: 12px; line-height: 1.3; }
  .view { min-height: 130px; }
  .view.empty { min-height: max(145px, calc(100dvh - 112px)); }
  .size { padding: 6px; }
  .tools button { padding-inline: 5px; font-size: 13px; }
  .working { position: fixed; }
}
@media (max-width: 655px) and (orientation: landscape) {
  h2 { font-size: 14px; gap: 4px; }
  .modes button { gap: 3px; }
}
@media (min-width: 561px) and (max-width: 655px) and (max-height: 500px) {
  .modes { left: auto; right: 64px; transform: none; }
}
@media (min-width: 561px) and (max-width: 820px) {
  .modes button svg { display: none !important; }
  .modes button { padding-inline: 5px; }
}
@media (pointer: coarse) {
  .picking button { min-height: 42px; }
}
@media (max-width: 500px) {
  .modes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .workspace { min-height: calc(100dvh - 145px - env(safe-area-inset-top) - env(safe-area-inset-bottom)); }
}
</style>
