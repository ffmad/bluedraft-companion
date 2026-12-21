<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import Icon from "../components/StudioIcon.vue";
import type { ProjectSummary } from "../types";
import { localAddress, matchesLook, readLandmark, takeName, type Landmark } from "./landmarks.ts";
import { type Environment, copy, slug, parseDocument, encodeDocument, weatherOnly } from "./document.ts";
import { EditHistory, tools, type Tool, type Edit, duplicateSite } from "./history.ts";
import { workshop } from "./editing.ts";
import type { Field } from "./field.ts";
import type { Mode } from "./journey.ts";
import { Viewport, freshStats } from "./viewport.ts";
import { saveFile, saveDraft, record, newId } from "./archive.ts";
import SiteMap from "./SiteMap.vue";
import LandPanel from "./LandPanel.vue";
import SitePanel from "./SitePanel.vue";
import LookPanel from "./LookPanel.vue";
import RoutePanel from "./RoutePanel.vue";
import TravelPanel from "./TravelPanel.vue";
import "./site.css";

const props = defineProps<{
  initial: Environment;
  projects: ProjectSummary[];
  draft: string;
  origin: string;
  scope?: string;
  saveVersion?: (doc:Environment)=>Promise<void>;
  focusObject?: string;
  protectedCopy?: boolean;
}>();
const emit = defineEmits<{ exit: []; save: [id: string] }>();
const shell = ref<HTMLDialogElement>(),
  canvas = ref<HTMLCanvasElement>(),
  ribbon = ref<HTMLElement>(),
  panel = ref<HTMLElement>(),
  titleBox = ref<HTMLInputElement>();
const stats = shallowRef(freshStats()),
  view = shallowRef<Viewport>(),
  field = shallowRef<Field>();
const doc = reactive(copy(props.initial)) as Environment;
const bookmark = readLandmark(doc.stage, location.hash);
const preset = doc.stage.looks?.find((l) => l.label === bookmark.look);
if (preset) Object.assign(doc.stage.climate, weatherOnly(preset.climate));
const revisions = new EditHistory(doc),
  version = ref(0);
const saveID = ref(props.draft);
const editingTitle = ref(false),
  entry = ref(doc.title);
const cameraIndex = ref(
  Math.max(
    0,
    doc.stage.views.findIndex((v) => v.label === (bookmark.camera ?? doc.stage.start)),
  ),
);
const flash = ref(""),
  error = ref(""),
  saveState = ref(props.draft ? "Saved locally" : "Local only"),
  busy = ref("");
const canUndo = computed(() => version.value >= 0 && revisions.canUndo),
  canRedo = computed(() => version.value >= 0 && revisions.canRedo);
const panelMenu = ref<"" | "export" | "help" | "detail" | "route">("");
const smallScreen = matchMedia("(max-width:820px),(max-height:590px)");
const clean = ref(false),
  map = ref(!smallScreen.matches),
  freeze = ref(false);
const modes: { id: Mode; label: string; icon: string }[] = [
  { id: "orbit", label: "Orbit", icon: "orbit" },
  { id: "drive", label: "Drive", icon: "wheel" },
  { id: "walk", label: "Walk", icon: "walk" },
];
const cancel = new AbortController();
let transient = false,
  lastSaved = props.draft ? revisions.current.key : "",
  reservedID = "",
  revisionToken = 0,
  pendingSave: Promise<boolean> | undefined;
let auto = 0,
  toast = 0,
  fallback = 0,
  provisional = 0;
const shop = workshop(doc, () => view.value!, change, finish, notify, cancel.signal),
  s = shop.s;
const motion = computed(() => stats.value.mode !== "orbit");
const selectedTool = computed(() => tools.find((t) => s.tool === t.name));
const waiting = computed(() =>
  stats.value.building && !field.value
    ? "Generating terrain"
    : stats.value.pending
      ? "Loading " + stats.value.pending + " local model" + (stats.value.pending > 1 ? "s" : "")
      : busy.value,
);
const title = computed(() =>
  stats.value.mode === "walk"
    ? "Walk"
    : stats.value.mode === "drive"
      ? "Drive"
      : (doc.stage.views[cameraIndex.value]?.label ?? "Viewport"),
);
const hint = computed(() => {
  if (s.tool === "Sculpt") return s.op[0].toUpperCase() + s.op.slice(1) + " · Drag on the ground";
  if (s.action === "drawing") return "Add points on the ground · Enter to finish";
  if (s.action === "line") return s.first ? "Set the end point" : "Set the first point";
  if (s.action) return "Pick a location · Esc to cancel";
  return "";
});
const openedFrom = document.activeElement as HTMLElement | null;
function notify(message: string) {
  flash.value = message;
  clearTimeout(toast);
  toast = window.setTimeout(() => (flash.value = ""), 3000);
}
function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
function change(k: Edit = "terrain") {
  const v = view.value;
  if (!v) return;
  transient = true;
  error.value = "";
  try {
    if (k !== "terrain") {
      // Check budgets on edited fittings before allocating repeated geometry.
      if (k === "site" || k === "objects")
        parseDocument(
          JSON.stringify({ version: 1, terrain: { span: doc.terrain.span }, paths: doc.paths, stage: doc.stage }),
        );
      v.stageChanged(doc, k);
    } else v.submit(doc);
  } catch (e) {
    error.value = message(e);
  }
}
function finish() {
  if (!transient || !view.value) return;
  if (error.value) {
    restoreGood();
    return;
  }
  if (!view.value.building) accept();
  else provisional = 1;
}
function accept() {
  provisional = 0;
  transient = false;
  if (revisions.commit(doc)) {
    version.value++;
    saveState.value = "Saving…";
    schedule();
  }
}
function compiled(f: Field) {
  field.value = f;
  if (provisional) accept();
  shop.guides();
}
function restoreGood() {
  const message = error.value;
  Object.assign(doc, copy(revisions.current.doc));
  provisional = 0;
  transient = false;
  shop.sync();
  if (view.value) view.value.submit(doc);
  notify(message || "Restored last valid edit.");
  error.value = "";
}
function failed(e: string) {
  error.value = e;
  if (e && view.value && field.value && transient) restoreGood();
}
function schedule() {
  clearTimeout(auto);
  auto = window.setTimeout(() => void save(), 700);
}
async function save(force = false) {
  while (pendingSave) {
    await pendingSave;
    if (cancel.signal.aborted) return false;
  }
  const current = copy(revisions.current.doc),
    content = revisions.current.key;
  if (!force && ((!saveID.value && !version.value) || lastSaved === content)) {
    saveState.value = saveID.value ? "Saved locally" : "Local only";
    return true;
  }
  const id = saveID.value || (reservedID ||= newId());
  const v = view.value;
  const generation = ++revisionToken;
  saveState.value = "Saving…";
  const run = async () => {
    try {
      let pic: Blob | undefined;
      if (v?.stats().ready && !cancel.signal.aborted)
        pic = await v.snapshot(512, 288, "image/jpeg", 0.86).catch(() => undefined);
      if (generation !== revisionToken || cancel.signal.aborted) return false;
      await saveDraft(record(id, current, pic, props.origin, props.scope));
      if (generation !== revisionToken || cancel.signal.aborted) return true;
      saveID.value = id;
      lastSaved = content;
      emit("save", id);
      if (content === revisions.current.key) saveState.value = "Saved locally";
      else schedule();
      return true;
    } catch (e) {
      saveState.value = "Unsaved";
      error.value = "Could not save. Download a recipe before closing. " + message(e);
      return false;
    }
  };
  pendingSave = run();
  try {
    return await pendingSave;
  } finally {
    pendingSave = undefined;
  }
}
async function fork() {
  if (transient) return;
  if (!(await save())) return;
  clearTimeout(auto);
  saveID.value = "";
  reservedID = "";
  lastSaved = "";
  detachedCopy.value = true;
  Object.assign(doc, duplicateSite(doc));
  change("views");
  finish();
  if (await save(true)) notify("Saved a new local copy");
}
function history(back: boolean) {
  if (back ? !revisions.canUndo : !revisions.canRedo) return;
  transient = false;
  provisional = 0;
  Object.assign(doc, back ? revisions.undo() : revisions.redo());
  cameraIndex.value = Math.min(cameraIndex.value, doc.stage.views.length - 1);
  version.value++;
  error.value = "";
  shop.sync();
  view.value?.submit(doc);
  saveState.value = "Saving…";
  schedule();
}
function editName() {
  entry.value = doc.title;
  editingTitle.value = true;
  nextTick(() => titleBox.value?.select());
}
function rename() {
  if (!editingTitle.value) return;
  editingTitle.value = false;
  if (entry.value.trim()) {
    doc.title = entry.value.trim();
    change("views");
    finish();
  }
}
const address = ref("");
async function linkHere(ride = false) {
  const v = view.value;
  if (!v || !v.stats().ready || transient) return;
  const viewName = doc.stage.views[cameraIndex.value]?.label;
  const loc: Landmark = { camera: viewName, look: matchesLook(doc.stage) };
  if (ride) {
    const j = v.journey;
    j.playing = false;
    v.invalidate();
    loc.ride = { at: j.at, seat: j.seat, speed: j.speed, sync: v.linkWeather };
  }
  const world = new URLSearchParams(location.search).get("world");
  if (version.value || !world || saveID.value) {
    if (!(await save(!world))) return;
  }
  const id = saveID.value || world;
  if (!id || cancel.signal.aborted) return;
  const link = localAddress(location.href, id, props.scope, loc);
  closeMenu();
  try {
    await navigator.clipboard.writeText(link);
    notify(
      id.startsWith("local-") ? "Link copied for this browser profile" : "Link copied for this local library",
    );
  } catch {
    address.value = link;
    nextTick(() => shell.value?.querySelector<HTMLInputElement>("[data-local-address]")?.select());
  }
}
let restoreLink = true;
watch(
  () => stats.value.ready,
  (ready) => {
    if (!ready || !restoreLink) return;
    restoreLink = false;
    const v = view.value,
      r = bookmark.ride;
    if (bookmark.camera)
      nextTick(() =>
        ribbon.value
          ?.querySelector("[aria-current=true]")
          ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
      );
    if (props.protectedCopy) notify("Locked scene · Any edits stay in a separate local copy.");
    const model = props.focusObject && v?.models.active.get(props.focusObject);
    if(model && v && !r && !bookmark.camera) {
      const [x,y,z] = model.position;
      const scale = model.cfg.scale;
      const height = model.size.y*scale;
      const size = Math.max(height,model.size.x*scale,model.size.z*scale);
      const distance = Math.max(0.65,size*Math.max(1.6,1.45/v.cam.aspect));
      v.view({label:"Selected asset",eye:[x+distance*.43,y+height*.55+distance*.42,z+distance],
        target:[x,y+height*.46,z],fov:46},true);
    }
    if (!r || !v) return;
    const j = v.journey;
    if (!j.who || r.at < j.start || r.at > j.end) {
      notify("Saved position is outside this route.");
      return;
    }
    if (j.limit || !j.seek(r.at, true)) {
      notify(j.limit || "Saved position unavailable.");
      return;
    }
    j.speed = r.speed;
    j.seat = r.seat;
    v.linkWeather = r.sync;
    mode("drive", false);
    // Manual Drive normally rewinds a finished route. A link can point to its end.
    if (j.at !== r.at) j.seek(r.at);
    j.follow(1);
    v.invalidate();
  },
);
function closeMenu() {
  panelMenu.value = "";
}
function menu(k: typeof panelMenu.value) {
  panelMenu.value = panelMenu.value === k ? "" : k;
  if (panelMenu.value === "route" && view.value) {
    shop.open(null);
    view.value.journey.playing = false;
    view.value.invalidate();
  }
}
function visit(at: number) {
  const v = view.value;
  if (!v || !v.journey.who) return;
  mode("drive", false);
  v.journey.seek(at, true);
  v.journey.follow(1);
  v.invalidate();
}
function tool(t: Tool | null) {
  closeMenu();
  shop.open(t);
  nextTick(() => {
    panel.value?.scrollTo(0, 0);
  });
}
function show(i: number, instant = false) {
  if (!doc.stage.views[i]) return;
  cameraIndex.value = i;
  view.value?.view(doc.stage.views[i], instant);
  nextTick(() => {
    const el = ribbon.value?.querySelector("[aria-current=true]") as HTMLElement | undefined;
    if (el && ribbon.value)
      ribbon.value.scrollTo({
        left: el.offsetLeft - ribbon.value.clientWidth * 0.5 + el.clientWidth * 0.5,
        behavior: "auto",
      });
  });
}
function mode(k: Mode, play = false) {
  const v = view.value;
  if (!v) return;
  closeMenu();
  shop.open(null);
  if (!v.explore(k, play)) notify(v.journey.limit || "Link a model to a path in Place.");
}
function startRoute() {
  const v = view.value;
  if (!v?.journey.who) return;
  v.journey.seek(v.journey.start);
  mode("drive", true);
}
function toggleRunning() {
  const v = view.value;
  if (!v) return;
  if (stats.value.mode === "drive") {
    if (v.journey.at >= v.journey.end - 0.02) v.journey.seek(v.journey.start);
    v.journey.playing = !v.journey.playing;
    v.invalidate();
  } else if (!motion.value && stats.value.vehicle) mode("drive", true);
  else toggleClock();
}
function toggleClock() {
  freeze.value = !freeze.value;
  if (view.value) {
    view.value.freeze = freeze.value;
    view.value.invalidate();
  }
}
function toggleClean() {
  clean.value = !clean.value;
  panelMenu.value = "";
  if (clean.value) shop.open(null);
}
function move(x: number, z: number) {
  const v = view.value;
  if (!v) return;
  if (v.journey.mode === "orbit") v.focus(x, z);
  else {
    const hint = v.journey.locate(x, z);
    if (hint && hint !== v.journey.limit) notify(hint);
    v.invalidate();
  }
  if (smallScreen.matches) map.value = false;
}
function handleDown(e: KeyboardEvent) {
  const v = view.value;
  if (!v || e.defaultPrevented) return;
  const input = (e.target as HTMLElement)?.closest("input,select,textarea,[contenteditable=true]");
  if (e.code === "Escape" && editingTitle.value) {
    editingTitle.value = false;
    return;
  }
  if (input && e.code !== "Escape") return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.code === "KeyZ") {
    e.preventDefault();
    history(!e.shiftKey);
    return;
  }
  if (ctrl && e.code === "KeyS") {
    e.preventDefault();
    void save(true);
    return;
  }
  if (ctrl) return;
  if (e.code === "Escape") {
    e.preventDefault();
    if (panelMenu.value) closeMenu();
    else if (clean.value) toggleClean();
    else if (s.action) shop.cancel();
    else if (s.tool) tool(null);
    else if (motion.value) mode("orbit");
    else void exit();
    return;
  }
  if (e.repeat) return;
  if (panelMenu.value) return;
  if (e.code === "Enter" && s.action === "drawing") {
    e.preventDefault();
    shop.makePath();
    return;
  }
  if (
    motion.value &&
    ["KeyW", "KeyS", "KeyA", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft"].includes(
      e.code,
    )
  ) {
    e.preventDefault();
    v.journey.keys.add(e.code);
    v.invalidate();
    return;
  }
  if (e.code === "Space" && !(e.target as HTMLElement)?.closest("button")) {
    e.preventDefault();
    toggleRunning();
  } else if (e.code === "KeyH") toggleClean();
  else if (e.code === "KeyF") v.overview(false);
  else if (e.code === "KeyT") v.overview(true);
  else if (e.code === "KeyO") mode("orbit");
  else if (e.code === "KeyG") v.door();
  else if (e.code === "KeyP") void capture();
  else if (e.code === "Slash") menu("help");
  else if (e.code === "KeyM") map.value = !map.value;
  else if (!motion.value && e.code.startsWith("Digit")) show(Number(e.code.slice(5)) - 1);
}
function handleUp(e: KeyboardEvent) {
  view.value?.journey.keys.delete(e.code);
}
function captureName(v: Viewport) {
  const j = v.journey;
  return takeName(doc.title, title.value, matchesLook(doc.stage), j.mode === "drive" ? j : undefined);
}
async function capture(w = 1920, h = 1080) {
  const v = view.value;
  if (!v?.stats().ready || busy.value) return;
  closeMenu();
  busy.value = "Capturing still";
  try {
    const name = captureName(v);
    saveFile(await v.snapshot(w, h), name + ".png");
    notify(w + " × " + h + " still saved");
  } catch (e) {
    notify(message(e));
  } finally {
    busy.value = "";
  }
}
async function exportModel(pack: boolean, split = false) {
  const v = view.value;
  if (!v?.stats().ready || busy.value) return;
  closeMenu();
  busy.value = "Baking surfaces";
  const running = v.journey.playing;
  v.journey.playing = false;
  try {
    const name = captureName(v);
    const { exportScene } = await import("./export.ts");
    const blob = await exportScene(v, doc, pack, (s) => (busy.value = s), split);
    saveFile(blob, name + (split ? "-layers.zip" : pack ? "-set.zip" : ".glb"));
    notify((blob.size / 1048576).toFixed(1) + " MiB saved");
  } catch (e) {
    error.value = message(e);
  } finally {
    v.journey.playing = running;
    v.invalidate();
    busy.value = "";
  }
}
function download() {
  closeMenu();
  const data = copy(doc);
  for (const model of data.stage.objects) {
    const loaded = view.value?.models.active.get(model.id);
    if (loaded && !model.revision) model.revision = loaded.revision;
  }
  saveFile(new Blob([encodeDocument(data)], { type: "application/json" }), slug(doc.title) + ".bdenv.json");
}
const savingVersion = ref(false);
const detachedCopy = ref(false);
async function exit() {
  if (busy.value || savingVersion.value) return;
  clearTimeout(auto);
  if (transient) {
    finish();
    if (view.value?.building) {
      notify("Finishing the last edit…");
      return;
    }
  }
  if (props.saveVersion && !detachedCopy.value && version.value) {
    savingVersion.value = true;
    try {
      await save();
      const point = revisions.current;
      await props.saveVersion(copy(point.doc));
      if (point.key !== revisions.current.key) {
        notify("Saved a version. Finish the latest edit to leave.");
        return;
      }
      lastSaved = point.key;
    } catch (e) {
      // The working copy remains in Environments for recovery after a conflict.
      error.value = message(e) + (saveID.value && lastSaved===revisions.current.key
        ? " Your local draft is in Environments. Use Back again to leave it there."
        : " Download a copy before leaving.");
      detachedCopy.value = true;
      return;
    } finally {
      savingVersion.value = false;
    }
  }
  if (!(await save()) && saveState.value === "Unsaved") {
    download();
  }
  emit("exit");
}
function safetySave() {
  if (version.value && lastSaved !== revisions.current.key) {
    ++revisionToken;
    const id = saveID.value || (reservedID ||= newId());
    saveID.value = id;
    void saveDraft(record(id, revisions.current.doc, undefined, props.origin, props.scope)).catch(() => {});
  }
}
watch(
  () => props.projects,
  (ps) => {
    const v = view.value;
    if (v) v.models.projects = ps;
  },
);
function mapFit() {
  map.value = !smallScreen.matches;
}
onMounted(async () => {
  smallScreen.addEventListener("change", mapFit);
  shell.value?.showModal();
  try {
    const v = await Viewport.create(canvas.value!, props.projects, {
      compiled,
      input: shop.input,
      status: (v) => (stats.value = v),
      error: failed,
    });
    if (cancel.signal.aborted) {
      v.dispose();
      return;
    }
    view.value = v;
    v.models.projects = props.projects;
    freeze.value = v.freeze;
    if (bookmark.camera) v.view(doc.stage.views[cameraIndex.value], true);
    v.submit(doc, true);
    window.addEventListener("keydown", handleDown, { signal: cancel.signal });
    window.addEventListener("keyup", handleUp, { signal: cancel.signal });
    window.addEventListener("pagehide", safetySave, { signal: cancel.signal });
    canvas.value!.focus({ preventScroll: true });
  } catch (e) {
    stats.value = { ...stats.value, building: false };
    error.value = message(e);
  }
});
onBeforeUnmount(() => {
  smallScreen.removeEventListener("change", mapFit);
  clearTimeout(toast);
  clearTimeout(auto);
  clearTimeout(fallback);
  cancel.abort();
  safetySave();
  view.value?.dispose();
  shell.value?.close();
  openedFrom?.focus?.({ preventScroll: true });
});
</script>
<template>
  <dialog
    ref="shell"
    class="site-editor"
    :data-ready="stats.ready"
    :data-mode="stats.mode"
    :data-draft="saveID"
    :data-active="s.tool || ''"
    :class="{ inspecting: s.tool, travelling: motion, clean }"
    @cancel.prevent
    aria-label="Environment editor"
  >
    <canvas
      ref="canvas"
      class="landscape"
      tabindex="0"
      aria-label="3D environment"
      :class="{ paint: !!s.action || s.tool === 'Sculpt' }"
      @pointerdown="closeMenu"
    ></canvas>
    <template v-if="!clean">
      <header class="site-head">
        <div class="site-file">
          <button class="square" :aria-label="saveVersion && !detachedCopy ? 'Save and return to project' : 'Back to environments'" :disabled="savingVersion" :title="saveVersion && !detachedCopy?'Save and return to project':'Environments'" @click="exit">
            <Icon name="arrow-left" :size="18" />
          </button>
          <span class="separator"></span>
          <input
            v-if="editingTitle"
            ref="titleBox"
            class="rename"
            aria-label="Name of environment"
            v-model="entry"
            maxlength="90"
            @blur="rename"
            @keydown.enter="rename"
          />
          <button v-else class="site-title" @click="editName" title="Rename environment">
            <strong>{{ doc.title }}</strong
            ><small><Icon v-if="protectedCopy||!saveVersion" name="lock" :size="11" /> {{ protectedCopy?'Locked · local copy':savingVersion?'Saving version…':saveVersion&&!detachedCopy?(version?'Save version on exit':'Project scene'):saveState }}</small>
          </button>
          <div class="edits">
            <button class="square" aria-label="Undo" title="Undo" :disabled="!canUndo" @click="history(true)">
              <Icon name="undo" :size="16" />
            </button>
            <button class="square" aria-label="Redo" title="Redo" :disabled="!canRedo" @click="history(false)">
              <Icon name="redo" :size="16" />
            </button>
          </div>
        </div>
        <div class="modes glass">
          <button
            v-for="m of modes.filter((m) => m.id !== 'drive' || !!stats.vehicle)"
            :key="m.id"
            :data-mode-button="m.id"
            :class="{ lit: m.id === stats.mode }"
            :title="m.label"
            :aria-label="m.label"
            :disabled="!field"
            @click="mode(m.id, m.id === 'drive')"
          >
            <Icon :name="m.icon" :size="17" /><span>{{ m.label }}</span>
          </button>
        </div>
        <div class="site-actions">
          <button
            class="square smart"
            title="Keyboard shortcuts"
            aria-label="Keyboard shortcuts"
            @click="menu('help')"
          >
            <Icon name="help" :size="17" />
          </button>
          <button class="square" title="Hide interface · H" aria-label="Hide interface" @click="toggleClean">
            <Icon name="maximize" :size="17" />
          </button>
          <button
            class="square smart"
            :disabled="!stats.ready || !!busy"
            title="Save 1080p still · P"
            aria-label="Save still"
            @click="capture()"
          >
            <Icon name="camera" :size="18" />
          </button>
          <button
            class="export-site"
            @click="menu('export')"
            aria-label="Export"
            :aria-expanded="panelMenu === 'export'"
          >
            <Icon name="download" :size="16" /><span>Export</span><Icon name="chevron-down" :size="12" />
          </button>
        </div>
      </header>
      <template v-if="field && view">
        <nav class="site-tools glass" v-if="!motion" aria-label="Edit environment">
          <button
            v-for="t in tools"
            :key="t.name"
            :class="{ chosen: s.tool === t.name }"
            :data-tool="t.name"
            :title="t.hint"
            :aria-label="t.name"
            :aria-pressed="t.name === s.tool"
            @click="tool(t.name)"
          >
            <Icon :name="t.icon" :size="18" /><span>{{ t.label }}</span>
          </button>
        </nav>
        <section v-if="s.tool && !motion" ref="panel" class="inspector glass" :aria-label="s.tool + ' settings'">
          <div class="panel-head">
            <h3><Icon :name="selectedTool?.icon || 'layers'" :size="17" />{{ s.tool }}</h3>
            <button class="square" aria-label="Close settings" @click="tool(null)">
              <Icon name="x" :size="16" />
            </button>
          </div>
          <div class="panel-content" :key="s.tool">
            <LandPanel
              v-if="['Terrain', 'Sculpt', 'Paths', 'Scatter'].includes(s.tool)"
              :doc
              :shop
              :field
              :change
              :finish
              :notify
            />
            <SitePanel
              v-else-if="s.tool === 'Build' || s.tool === 'Models'"
              :doc
              :shop
              :view
              :stats
              :projects
              :change
              :finish
              :notify
            />
            <LookPanel
              v-else
              :doc
              :shop
              :view
              :stats
              :change
              :finish
              :notify
              :selected="cameraIndex"
              :weather="s.tool === 'Weather'"
              @show="show"
              @select="cameraIndex = $event"
              @bookmark="linkHere()"
            />
          </div>
        </section>
        <div class="site-right" v-show="!panelMenu">
          <div class="glass right-nav">
            <button
              class="square"
              @click="menu('detail')"
              title="Scene information"
              aria-label="Scene information"
            >
              <Icon name="layers" :size="16" />
            </button>
            <button
              v-if="stats.vehicle"
              class="square"
              @click="menu('route')"
              title="Check route"
              aria-label="Check route"
              data-check-route
            >
              <Icon name="route" :size="16" />
            </button>
            <button
              v-if="!motion"
              class="square"
              title="Overview · F"
              aria-label="Overview"
              @click="view.overview(false)"
            >
              <Icon name="focus" :size="16" />
            </button>
            <button
              v-if="!motion"
              class="square"
              title="Top view · T"
              aria-label="Top view"
              @click="view.overview(true)"
            >
              <Icon name="blueprint" :size="16" />
            </button>
            <button
              class="square"
              title="Freeze weather"
              aria-label="Freeze weather"
              :class="{ lit: freeze }"
              @click="toggleClock"
            >
              <Icon :name="freeze ? 'play' : 'pause'" :size="15" />
            </button>
            <button
              class="square map-toggle"
              :class="{ active: map }"
              title="Map · M"
              aria-label="Map"
              @click="map = !map"
            >
              <Icon name="compass" :size="16" />
            </button>
          </div>
          <button
            v-if="stats.aperture !== null"
            class="glass square door"
            :class="{ lit: stats.aperture > 0.5 }"
            :title="stats.aperture > 0.98 ? 'Close passage · G' : 'Open passage · G'"
            :aria-label="stats.aperture > 0.98 ? 'Close passage' : 'Open passage'"
            data-door
            @click="view.door()"
          >
            <Icon name="doors" :size="18" />
          </button>
        </div>
        <SiteMap
          v-if="map"
          :field
          :stats
          :doc
          @move="move"
          @plan="stats.mode === 'orbit' ? view.overview(true) : notify('Tap a point on the map.')"
        />
        <div v-if="!motion" class="dock-anchor">
          <div class="dock glass">
            <button v-if="stats.vehicle" class="ride primary" @click="startRoute" aria-label="Drive route">
              <Icon name="play" :size="14" /><span>Drive route</span>
            </button>
            <div ref="ribbon" class="ribbon">
              <button
                v-for="(v, i) in doc.stage.views"
                :key="i"
                :data-camera="v.label"
                :aria-current="i === cameraIndex"
                :title="v.label"
                @click="show(i)"
              >
                {{ v.label }}
              </button>
            </div>
            <button class="square" title="Compose views" aria-label="Compose views" @click="tool('Cameras')">
              <Icon name="camera" :size="17" />
            </button>
          </div>
        </div>
        <TravelPanel v-else :stats :view @mode="mode($event, false)" />
      </template>

      <div class="pop glass" v-if="panelMenu" :class="panelMenu" :aria-label="panelMenu">
        <div class="panel-head">
          <h3>
            {{
              panelMenu === "export"
                ? "Keep a copy"
                : panelMenu === "help"
                  ? "Controls"
                  : panelMenu === "route"
                    ? "Route check"
                    : "Scene information"
            }}
          </h3>
          <button class="square" aria-label="Dismiss" @click="closeMenu"><Icon name="x" :size="15" /></button>
        </div>
        <template v-if="panelMenu === 'export'">
          <p
            v-if="stats.mode === 'drive' && stats.seat === 'cab' && view?.journey.who?.cfg.ride?.aperture"
            class="tip"
          >
            3D exports include the window cut. Switch to Orbit for the intact exterior.
          </p>
          <button
            @click="
              closeMenu();
              fork();
            "
            :disabled="!!busy || !field"
          >
            <Icon name="copy" :size="16" /><span>Duplicate locally</span>
          </button>
          <button
            data-route-link
            v-if="stats.mode === 'drive'"
            @click="linkHere(true)"
            :disabled="!stats.ready || !!busy"
          >
            <Icon name="link" :size="16" /><span
              >Copy local route link<small>Seat, distance and speed · opens paused</small></span
            >
          </button>
          <button data-export="recipe" @click="download" :disabled="!!busy">
            <Icon name="blueprint" :size="16" /><span
              >Editable recipe<small>JSON · local project references</small></span
            >
          </button>
          <button :disabled="!stats.ready || !!busy" data-export="scene" @click="exportModel(false)">
            <Icon name="cube" :size="16" /><span>Scene GLB<small>Current pose · embedded materials</small></span>
          </button>
          <button :disabled="!stats.ready || !!busy" data-export="set" @click="exportModel(true)">
            <Icon name="layers" :size="16" /><span
              >Jolteon set<small>GLB, lights, paths and recipe · ZIP</small></span
            >
          </button>
          <button
            v-if="stats.vehicle"
            :disabled="!stats.ready || !!busy"
            data-export="split"
            @click="exportModel(true, true)"
          >
            <Icon name="layers" :size="16" /><span
              >Split Jolteon set<small>Location and route models in separate GLBs</small></span
            >
          </button>
          <button :disabled="!stats.ready || !!busy" @click="capture()">
            <Icon name="image" :size="16" /><span>Still image<small>1920 × 1080 · PNG</small></span>
          </button>
          <button :disabled="!stats.ready || !!busy" @click="capture(3840, 2160)">
            <Icon name="camera" :size="16" /><span>4K still<small>3840 × 2160 · PNG</small></span>
          </button>
        </template>
        <RoutePanel v-if="panelMenu === 'route' && view" :view :stats @visit="visit" />
        <template v-if="panelMenu === 'detail'">
          <div class="pair">
            <span>Site extent</span><b>{{ doc.terrain.span }} m</b>
          </div>
          <div class="pair">
            <span>Terrain</span><b>{{ stats.terrain.toLocaleString() }} triangles</b>
          </div>
          <div class="pair">
            <span>Rust generation</span><b>{{ stats.time.toFixed(1) }} ms</b>
          </div>
          <div class="pair">
            <span>Models</span><b>{{ stats.models }} / {{ doc.stage.objects.length }}</b>
          </div>
          <div class="pair">
            <span>Natural cover</span><b>{{ stats.instances.toLocaleString() }} instances</b>
          </div>
          <div class="pair">
            <span>Viewport</span><b>{{ stats.fps ? stats.fps + " fps" : "Still" }} · {{ stats.draws }} calls</b>
          </div>
          <div class="pair">
            <span>Eye XYZ</span><b>{{ stats.camera.map((x) => x.toFixed(1)).join(" / ") }}</b>
          </div>
          <div class="pair">
            <span>Lens</span><b>{{ stats.fov.toFixed(1) }}°</b>
          </div>
          <p class="tip">Local metres · Y up · north toward −Z</p>
        </template>
        <template v-if="panelMenu === 'help'">
          <div
            v-for="r of [
              ['Orbit', 'Drag'],
              ['Pan', 'Right drag'],
              ['Zoom', 'Pinch or scroll'],
              ['Frame site / plan', 'F / T'],
              ['Hide controls', 'H'],
              ['Save still', 'P'],
              ['Drive or pause', 'Space'],
              ['Walk / drive', 'W A S D'],
              ['Doors', 'G'],
              ['Orbit mode', 'O'],
              ['Cancel or leave', 'Esc'],
            ]"
            :key="r[0]"
            class="pair"
          >
            <span>{{ r[0] }}</span
            ><kbd>{{ r[1] }}</kbd>
          </div>
        </template>
      </div>
    </template>
    <button v-else class="restore" title="Show interface · H" aria-label="Show interface" @click="toggleClean">
      <Icon name="eye" :size="16" />
    </button>
    <div class="site-feedback" aria-live="polite">
      <div v-if="address" class="toast glass">
        <input
          aria-label="Local link"
          data-local-address
          readonly
          :value="address"
          @focus="($event.target as HTMLInputElement).select()"
        /><button @click="address = ''" aria-label="Close link"><Icon name="x" :size="13" /></button>
      </div>
      <div class="toast glass warning" v-if="error || stats.issues.length">
        {{ error || stats.issues[0] }} <button v-if="stats.issues.length" @click="view?.refresh()">Retry</button
        ><button v-if="error" @click="error = ''"><Icon name="x" :size="13" /></button>
      </div>
      <div class="toast glass" v-else-if="waiting"><i class="spinner" />{{ waiting }}</div>
      <div class="toast glass" v-else-if="flash">{{ flash }}</div>
      <div class="toast glass warning" v-else-if="stats.blocked && !clean">
        {{ stats.blocked }}
        <button v-if="stats.aperture !== null && stats.aperture < 0.95" @click="view?.door(undefined, true)">
          Open passage
        </button>
      </div>
      <div class="toast glass assistance" v-else-if="hint && !clean">{{ hint }}</div>
    </div>
  </dialog>
</template>
