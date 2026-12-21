<script setup lang="ts">
import { provide, ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from "vue";
import type { Source } from "./library";
import type { ProjectSummary } from "../types";
import { useScene } from "./controller";
import { sceneKey, type Panel } from "./context";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import RouteEditor from "./RouteEditor.vue";
import CameraDock from "../components/CameraDock.vue";
import Storyboard from "./Storyboard.vue";
import SurfaceEditor from "./SurfaceEditor.vue";
import Walkthrough from "../../packages/viewer/Walkthrough.vue";
import AimEditor from "./AimEditor.vue";
import Player from "./Player.vue";
import Explore from "./Explore.vue";
import PointActions from "./PointActions.vue";
import Controls from "./Controls.vue";
import { type Tool } from "./stage";
import { aspects, type Aspect } from "./timeline";
import "./director.css";
const props = defineProps<{ source: Source; projects: ProjectSummary[]; requested?: string }>();
const emit = defineEmits<{ close: [] }>();
const canvas = ref<HTMLCanvasElement | null>(null),
  host = ref<HTMLElement>(),
  viewport = ref<HTMLElement>();
const scene = useScene(canvas, props.source, props.projects, props.requested);
const {
  stage,
  picked,
  placing,
  exploring,
  aiming,
  walking,
  canWalk,
  reel,
  pose,
  tool,
  selection,
  selected,
  playing,
  preview,
  repeat,
  busy,
  fatal,
  issue,
  status,
  undoable,
  redoable,
  playhead,
  duration,
  ratio,
  showGuide,
  shotIndex,
  segment,
} = scene;
const checkFormat = ref(false);
watch(walking, () => (checkFormat.value = false));
const panel = ref<Panel>(),
  cameraMenu = ref(false);
const tabs = [
  { value: "objects", label: "Objects", icon: "layers" },
  { value: "motion", label: "Motion", icon: "joint" },
  { value: "camera", label: "Camera", icon: "camera" },
  { value: "look", label: "Lighting", icon: "sun" },
] as const;
const tools: { value: Tool; icon: string; label: string }[] = [
  { value: "orbit", icon: "orbit", label: "Orbit" },
  { value: "pan", icon: "hand", label: "Pan" },
  { value: "move", icon: "move", label: "Move" },
  { value: "lift", icon: "lift", label: "Lift" },
  { value: "rotate", icon: "spin", label: "Rotate" },
  { value: "scale", icon: "scale", label: "Scale" },
];
const hint = computed(
  () =>
    ({
      orbit: "Drag to orbit · Scroll to zoom · Double-click to frame",
      pan: "Drag to pan · Scroll to zoom",
      move: "Drag an object along the floor",
      lift: "Drag up or down to change height",
      rotate: "Drag sideways to rotate",
      scale: "Drag up to make the object larger",
    })[tool.value],
);
const showPicked = computed(
  () =>
    !!picked.value &&
    !panel.value &&
    !cameraMenu.value &&
    !preview.value &&
    !busy.value &&
    !issue.value &&
    !playing.value &&
    !aiming.value &&
    !placing.value &&
    (tool.value === "orbit" || tool.value === "pan"),
);
watch(
  [tool, panel, cameraMenu, playing, preview, reel, playhead, placing, aiming, busy, scene.route],
  () => {
    picked.value = undefined;
  },
  { flush: "sync" },
);
const suggested = computed(() => {
  if (
    panel.value ||
    showPicked.value ||
    busy.value ||
    cameraMenu.value ||
    playing.value ||
    issue.value ||
    status.value ||
    scene.takes.saved.value !== "new" ||
    tool.value !== "orbit"
  )
    return;
  const available = scene.templates.value;
  return available.includes("product") ? "product" : available.includes("interior") ? "interior" : undefined;
});
const showHint = ref(true);
const narrow = ref(false);
const dirtyTool = computed(() => tool.value !== "pan" && tool.value !== "orbit");
function toggle(name: Panel) {
  if (busy.value) return;
  cameraMenu.value = false;
  if (panel.value !== name) {
    scene.pause();
    panel.value = name;
  } else panel.value = undefined;
}
function grabView() {
  if (preview.value || placing.value || aiming.value || busy.value) return;
  showHint.value = false;
  scene.status.value = "";
  if (playing.value) scene.pause();
}
function choose(t: Tool) {
  if (reel.value?.track && t === "pan") {
    scene.say("Release tracking to pan freely.");
    return;
  }
  scene.pause();
  tool.value = t;
  if (dirtyTool.value && !selected.value) scene.select(scene.actors.value[0]?.id ?? "");
  if (narrow.value) panel.value = undefined;
}
provide(sceneKey, { ...scene, panel, toggle, projects: props.projects });
watch(
  [panel, dirtyTool],
  () => {
    showGuide.value = panel.value === "objects" || dirtyTool.value;
  },
  { immediate: true },
);
watch(preview, (value) => {
  if (value) cameraMenu.value = false;
  else nextTick(() => host.value?.querySelector<HTMLButtonElement>(".dir-preview")?.focus({ preventScroll: true }));
});
watch(cameraMenu, (isOpen) => {
  if (isOpen && narrow.value) panel.value = undefined;
});
async function close() {
  if (preview.value) {
    scene.present();
    return;
  }
  if (busy.value && !fatal.value && reel.value) return;
  if (!fatal.value && reel.value) {
    await scene.takes.flush();
  }
  emit("close");
}
import { command } from "@bluedraft/viewer/finder.ts";
import { faces } from "@bluedraft/viewer/cameraPath.ts";
import { recipes, marks } from "./recipes";
function sceneOptions() {
  const openPanel = (name: Panel) => {
    scene.pause();
    panel.value = name;
  };
  const result = [
    command(
      tr("Try an angle"),
      "eye",
      scene.beginExplore,
      "explore inspect orbit view preview free compare before after",
      "E",
    ),
    command(tr("Fit to view"), "focus", () => scene.frameObject(), "fit frame all center", "F"),
    command(tr("Add shot"), "plus", scene.insert, "insert keyframe shot", "I"),
    command(tr("Preview"), "play", scene.present, "cinema fullscreen", "P"),
    command(
      tr("Export"),
      "download",
      () => openPanel("export"),
      "movie save mp4 glb png json video format resolution",
    ),
    command(tr("Add object"), "cube", () => openPanel("library"), "add library model"),
    command(tr("Takes"), "film", () => openPanel("takes"), "new take save version duplicate import"),
    command(tr("Actions"), "activity", () => openPanel("actions"), "layer animate spin rotate travel cue"),
    ...tabs.map((t) =>
      command(
        tr(t.label),
        t.icon,
        () => openPanel(t.value),
        t.label +
          " " +
          {
            look: "light studio ambient color shadows contact shading",
            motion: "animate clip joints assembly",
            camera: "depth of field focus path aim lens tracking steady",
            objects: "models place surface",
          }[t.value],
      ),
    ),
  ];
  if (selection.value)
    result.push(
      command(tr("Draw a path"), "edit", () => scene.startRoute(), "draw motion animate path stroke route"),
    );
  if (canWalk.value) result.push(command(tr("Walk"), "compass", scene.startWalk, "walkthrough room explore"));
  for (const id of scene.templates.value)
    result.push(
      command(
        tr(recipes[id]),
        marks[id],
        () => scene.useTemplate(id),
        recipes[id] + " preset animate film",
        "",
        tr("Replace shots"),
      ),
    );
  for (const t of tools)
    result.push(command(tr(t.label), t.icon, () => choose(t.value), t.label + " tools", "", tr("Scene tools")));
  for (const f of faces)
    result.push(
      command(
        tr(f.label),
        "camera",
        () => scene.frameObject(undefined, f.id),
        f.label + " view angle",
        "",
        tr("View"),
      ),
    );
  for (const a of scene.actors.value)
    result.push(
      command(
        a.label,
        "cube",
        () => {
          scene.select(a.id);
          openPanel("objects");
          scene.frameObject(a.id);
        },
        a.id + " object focus",
        "",
        tr("Objects"),
      ),
    );
  reel.value?.shots.forEach((v, i) =>
    result.push(
      command(
        tr("Shot") + " " + (i + 1),
        "film",
        () => scene.goShot(i),
        "keyframe #" + (i + 1),
        "",
        (v.frame / 30).toFixed(2) + " s",
      ),
    ),
  );
  return result;
}
function keydown(e: KeyboardEvent) {
  if (scene.route.value || document.querySelector(".action-finder[open]")) return;
  if (walking.value) return;
  if (exploring.value) {
    if (e.key === "Escape" || (e.key === "Enter" && !(e.target as HTMLElement)?.closest?.("button,input"))) {
      e.preventDefault();
      e.stopPropagation();
      scene.endExplore(e.key === "Enter");
    }
    return;
  }
  if (
    (e.target as HTMLElement)?.closest?.(".light-pad") &&
    ["Home", "ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key)
  )
    return;
  if ((e.target as HTMLElement)?.closest?.(".path-pin") && e.key.startsWith("Arrow")) return;
  const k = e.key.toLowerCase();
  const edit = e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable=true]");
  if (aiming.value) {
    if (k === "escape") {
      e.preventDefault();
      e.stopPropagation();
      scene.aimMode(false);
    }
    return;
  }
  if (placing.value) {
    if (k === "escape") {
      e.preventDefault();
      e.stopPropagation();
      scene.endPlacement();
    }
    return;
  }
  if (k === "escape") {
    if (e.defaultPrevented) return;
    e.stopPropagation();
    e.preventDefault();
    if (busy.value && reel.value) {
      scene.cancel();
      return;
    }
    if (showPicked.value) picked.value = undefined;
    else if (cameraMenu.value) cameraMenu.value = false;
    else if (preview.value) scene.present();
    else if (panel.value) panel.value = undefined;
    else if (playing.value) scene.pause();
    else close();
    return;
  }
  if (busy.value || !reel.value) return;
  if (preview.value && (e.ctrlKey || e.metaKey)) return;
  if (edit && (!preview.value || !["p", "k", "l", " "].includes(k))) return;
  if (k === " " && (e.target as HTMLElement)?.closest?.("button:focus-visible")) return;
  if ((e.ctrlKey || e.metaKey) && k === "z") {
    e.preventDefault();
    void scene.undo(e.shiftKey);
    return;
  }
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const shift = e.shiftKey ? 10 : 1;
  const keys: Record<string, () => void> = {
    " ": scene.play,
    k: scene.play,
    arrowleft: () => scene.seek(playhead.value - shift),
    arrowright: () => scene.seek(playhead.value + shift),
    arrowup: () => scene.relativeShot(-1),
    arrowdown: () => scene.relativeShot(1),
    home: () => scene.seek(0),
    end: () => scene.seek(duration.value),
    p: scene.present,
    l: () => {
      repeat.value = !repeat.value;
    },
  };
  if (!preview.value)
    Object.assign(keys, {
      f: () => scene.frameObject(panel.value === "objects" ? selected.value : undefined),
      "+": () => scene.cameraAction("in"),
      "=": () => scene.cameraAction("in"),
      "-": () => scene.cameraAction("out"),
      i: scene.insert,
      e: scene.beginExplore,
      delete: scene.remove,
      "1": () => choose("orbit"),
      "2": () => choose("move"),
      "3": () => choose("rotate"),
      "4": () => choose("scale"),
      "5": () => choose("lift"),
    });
  const fn = keys[k];
  if (!fn) return;
  e.preventDefault();
  e.stopPropagation();
  fn();
}
const original = document.activeElement as HTMLElement | null;
const previous = document.title;
let hide = 0,
  observer: ResizeObserver | undefined;
function fit() {
  const box = viewport.value;
  if (!box) return;
  const w = Math.max(1, Math.min(box.clientWidth, box.clientHeight * ratio.value));
  box.style.setProperty("--frame-width", w + "px");
  box.style.setProperty("--frame-height", w / ratio.value + "px");
  narrow.value = window.innerWidth <= 850 || window.innerHeight <= 495;
}
watch(ratio, () => nextTick(fit));
watch(tool, show);
function show() {
  showHint.value = true;
  clearTimeout(hide);
  hide = window.setTimeout(() => {
    showHint.value = false;
  }, 5600);
}
onMounted(() => {
  document.title = props.source.name + " · " + tr("Animate") + " · Bluedraft";
  host.value?.focus();
  observer = new ResizeObserver(fit);
  observer.observe(viewport.value!);
  fit();
  show();
  window.addEventListener("keydown", keydown, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", keydown, true);
  clearTimeout(hide);
  observer?.disconnect();
  if (document.title.includes(" · " + tr("Animate") + " · ")) document.title = previous;
  nextTick(() => original?.focus());
});
</script>
<template>
  <div
    class="director"
    role="dialog"
    aria-modal="true"
    :aria-label="tr('Animate scene')"
    tabindex="-1"
    ref="host"
    :class="{
      'full-preview': preview,
      'with-tools': panel && !preview,
      'is-busy': !!busy,
      'is-playing': playing,
      'is-launching': busy === 'Loading model' && !fatal,
    }"
  >
    <RouteEditor v-if="scene.route.value" :cue="scene.route.value" />
    <header class="dir-top" v-show="!preview" :inert="!!placing || aiming">
      <button class="dir-back only-icon" :aria-label="tr('Back')+' · '+source.name" :title="tr('Back')+' · '+source.name" @click="close">
        <Icon name="arrow-left" :size="19" />
      </button>
      <span class="timeline-breadcrumb">{{tr('Timeline Studio')}}</span>
      <span class="dir-separator"></span>
      <h1 :title="reel?.title || source.name">
        <button
          class="dir-name"
          data-pane="takes"
          :aria-pressed="panel === 'takes'"
          @click="toggle('takes')"
          :aria-label="tr('Takes')"
          :title="tr('Takes')"
        >
          <Icon name="scene" :size="21" /><span>{{ reel?.title || source.name }}</span
          ><Icon name="chevron-down" :size="14" />
        </button>
      </h1>
      <div class="dir-group dir-history">
        <button
          class="only-icon"
          :title="tr('Undo')"
          :aria-label="tr('Undo')"
          :disabled="!undoable || !!busy"
          @click="scene.undo(false)"
        >
          <Icon name="undo" :size="17" />
        </button>
        <button
          class="only-icon"
          :title="tr('Redo')"
          :aria-label="tr('Redo')"
          :disabled="!redoable || !!busy"
          @click="scene.undo(true)"
        >
          <Icon name="redo" :size="17" />
        </button>
      </div>
      <nav class="dir-tabs" :aria-label="tr('Scene tools')">
        <button
          v-for="tab in tabs"
          :key="tab.value"
          :title="tr(tab.label)"
          :aria-label="tr(tab.label)"
          :data-pane="tab.value"
          :aria-pressed="panel === tab.value"
          @click="toggle(tab.value)"
        >
          <Icon :name="tab.icon" :size="17" /><span>{{ tr(tab.label) }}</span>
        </button>
      </nav>
      <div class="dir-assist">
        <label v-if="reel" class="dir-ratio"
          ><span
            :style="{
              aspectRatio: String(ratio),
              width: ratio >= 1 ? '17px' : 'auto',
              height: ratio >= 1 ? 'auto' : '17px',
            }"
          ></span
          >{{ reel.aspect }}
          <Icon name="chevron-down" :size="13" />
          <select
            :value="reel.aspect"
            :aria-label="tr('Aspect ratio')"
            @change="scene.format(($event.target as HTMLSelectElement).value as Aspect)"
          >
            <option v-for="(dim, k) in aspects" :value="k" :key="k">{{ k }}</option>
          </select>
        </label>
        <button
          class="only-icon dir-preview"
          :title="tr('Preview') + ' (P)'"
          :aria-label="tr('Preview')"
          @click="scene.present"
        >
          <Icon name="maximize" :size="17" />
        </button>
        <button data-pane="export" class="primary" :aria-pressed="panel === 'export'" @click="toggle('export')">
          <Icon name="download" :size="16" /><span>{{ tr("Export") }}</span>
        </button>
      </div>
    </header>
    <main class="dir-main">
      <section class="dir-center">
        <div class="dir-viewport" ref="viewport">
          <div
            class="dir-film-frame"
            :class="{ 'is-ready': !!reel && !fatal, 'walk-window': walking && !checkFormat }"
          >
            <canvas
              ref="canvas"
              data-scene
              aria-label="3D"
              @pointerdown.capture="grabView"
              @wheel.capture.passive="grabView"
            />
            <span
              v-if="picked && showPicked"
              class="touch-marker"
              :style="{ left: picked.u * 100 + '%', top: picked.v * 100 + '%' }"
            ></span>
          </div>
          <Walkthrough
            v-if="walking && pose"
            :map="walking"
            :start="pose.camera"
            :tr="tr"
            :frame="() => canvas || undefined"
            :aspect="ratio"
            :format="reel!.aspect"
            v-model:framed="checkFormat"
            save
            @change="scene.walkView"
            @use="scene.finishWalk"
            @cancel="scene.finishWalk()"
            @film="scene.finishWalk(undefined, $event)"
          />
          <SurfaceEditor v-if="placing" />
          <AimEditor v-if="aiming" />
          <div v-if="reel && !preview && !fatal && !placing && !aiming" class="dir-visor">
            <PointActions v-if="showPicked" />
            <div class="dir-add-group">
              <button class="dir-add" @click="toggle('library')">
                <Icon name="plus" :size="17" /><span>{{ tr("Add object") }}</span>
              </button>
              <button
                class="dir-add walk-open"
                v-if="canWalk && !cameraMenu"
                @click="scene.startWalk"
                :aria-label="tr('Walk inside')"
                :title="tr('Walk inside')"
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <circle cx="13.5" cy="3.5" r="1.8" />
                  <path d="M5 12V9.5l6.5-2.5 4 4 4 1m-8-5-1.8 7 5.4 2.7 2 5.2M10 15l-2 5-4 1.8" /></svg
                ><span>{{ tr("Walk") }}</span>
              </button>
            </div>
            <button class="quick-film" v-if="suggested" @click="scene.useTemplate(suggested)">
              <Icon name="scene" :size="16" />{{ tr(recipes[suggested]) }}
              <small v-if="suggested === 'product'">10 s</small>
              <Icon name="arrow-right" :size="14" />
            </button>
            <CameraDock
              :options="!busy && !placing && !aiming && !walking && !preview ? sceneOptions : undefined"
              dark
              slim
              :pan="tool === 'pan'"
              resettable
              v-model:open="cameraMenu"
              @face="(v) => scene.frameObject(undefined, v)"
              @action="scene.cameraAction"
              ><template #views
                ><button
                  class="dir-wide free-camera"
                  @click="scene.beginExplore"
                  :title="tr('Try an angle') + ' (E)'"
                >
                  <Icon name="eye" :size="17" />{{ tr("Try an angle") }}
                </button></template
              ></CameraDock
            >
            <button
              v-if="reel.track && !playing && !cameraMenu"
              class="stop-track"
              @click="scene.stopTracking()"
              :title="tr('Release tracking')"
              :aria-label="tr('Release tracking')"
            >
              <Icon name="focus" :size="16" />{{ tr("Tracking") }}<Icon name="x" :size="13" />
            </button>
            <div class="dir-transform" v-show="!cameraMenu && !playing">
              <button
                v-for="t in tools"
                :key="t.value"
                :title="tr(t.label)"
                :data-tool="t.value"
                :aria-pressed="tool === t.value"
                :aria-label="tr(t.label)"
                @click="choose(t.value)"
              >
                <Icon :name="t.icon" :size="17" /><span v-if="t.value === tool">{{ tr(t.label) }}</span>
              </button>
            </div>
            <div
              class="dir-status"
              v-if="!showPicked && !cameraMenu && (status || (showHint && !playing))"
              :class="{ action: status }"
              role="status"
            >
              {{ tr(status || hint) }}
            </div>
          </div>
          <Explore v-if="exploring" /><Player v-else-if="preview && !walking" />
        </div>
      </section>
      <Controls v-if="panel && reel && !preview" />
    </main>
    <Storyboard v-if="reel && !preview" :inert="!!placing || aiming" />
    <div v-if="busy" role="status" class="dir-progress">
      <div>
        <span class="dir-spin"></span>{{ tr(busy) }}
        <template v-if="scene.progress.value != null">
          <b>{{ Math.round(scene.progress.value * 100) }}%</b>
          <progress max="1" :value="scene.progress.value"></progress>
          <button class="dir-cancel" @click="scene.cancel">{{ tr("Cancel") }}</button>
        </template>
        <button v-else-if="!reel" @click="close">{{ tr("Close") }}</button>
      </div>
    </div>
    <div class="dir-alert" v-if="issue" role="alert">
      <span>{{ tr(issue) }}</span
      ><button @click="fatal ? close() : (issue = '')" :aria-label="tr('Close')"><Icon name="x" /></button>
    </div>
  </div>
</template>
