<template>
  <Teleport to="body">
    <section
      class="bdp"
      role="dialog"
      aria-modal="true"
      :aria-label="tr('Blueprint workspace')"
      @keydown.esc.stop="close"
      @keydown.stop
    >
      <header>
        <strong>{{ slug ? title : projectName || title || "BlueDraft Projects" }}</strong
        ><small
          >{{ slug ? "Studio" : "Companion" }} · {{ pkg?.revision.slice(0, 10) || tr("New project")
          }}{{ dirty ? " •" : "" }}</small
        >
        <div class="grow"></div>
        <slot name="preferences" />
        <button @click="picker?.click()" :disabled="busy">{{ tr('Import') }}</button>
        <input ref="picker" type="file" hidden accept=".bdproject" @change="openFile" />
        <button
          @click="download"
          :title="dirty ? 'Download unbuilt draft source' : 'Download this source revision'"
          :disabled="busy || !source"
        >
          ↓ .bdproject
        </button>
        <button :aria-label="tr('Close workspace')" @click="close">✕</button>
      </header>
      <main>
        <section class="stage">
          <div class="bar">
            <button v-if="registrySnapshot" :class="{ chosen: !drawing && showSnapshot }"
              @click="drawing = false; showSnapshot = true">{{ tr('Linked scene') }}</button>
            <button :class="{ chosen: !drawing && !(registrySnapshot && showSnapshot) }"
              @click="drawing = false; showSnapshot = false">{{ tr('3D assembly') }}</button>
            <button :class="{ chosen: drawing }" @click="drawing = true">{{ tr('Drawing') }}</button>
            <span class="grow"></span>
            <small v-if="report"
              >{{ tr(registrySnapshot && showSnapshot && !drawing ? "Embedded preview" : report.profile === "layout" ? "Layout preview" : "Sculta geometry") }} ·
              {{ result.blueprint.parts.length }} {{ tr('parts') }}</small
            >
          </div>
          <div class="canvas">
            <template v-if="result?.model">
              <ProjectView
                v-if="!drawing"
                :model="(showSnapshot && registrySnapshot) || result.model"
                :lighting="result?.blueprint?.lighting"
                :units="result?.blueprint?.units"
              />
              <img v-else :src="svgUrl" :alt="tr('Solved blueprint')" />
              <span class="pending" v-if="dirty || pkg?.revision !== report?.revision || busy"
                >{{ tr('Earlier preview') }}</span
              >
            </template>
            <div v-else class="blank">
              <strong>{{ tr(state || "Start with a blueprint") }}</strong>
              <span>{{
                tr(busy ? "Evaluating this revision…" : "Open a .bdproject or try the editable table.")
              }}</span>
              <button v-if="!busy" @click="example">{{ tr('Try worktable') }}</button>
            </div>
          </div>
          <div class="bar checks" v-if="report">
            <span :class="report.constraints ? 'good' : 'bad'"
              >{{ tr('Constraints') }} {{ tr(report.constraints ? "passed" : "failed") }}</span
            >
            <span>{{ tr('Geometry') }} {{ tr(report.geometry) }}</span
            ><span>{{ tr('Textures') }} {{ tr(report.textures) }}</span>
            <small>{{ result.blueprint.units }} · v{{ report.engine }}</small>
          </div>
        </section>
        <aside>
          <nav class="bar">
            <button v-for="item in tabs" :key="item" :class="{ chosen: tab === item }" @click="tab = item">
              {{ tr(item) }}
            </button>
          </nav>
          <div class="panel" v-if="tab === 'Blueprint'">
            <div class="source-file">
              <span>{{ tr('Source file') }}</span>
              <Dropdown v-if="Dropdown" v-model="active" :disabled="busy" :label="tr('Source file')" icon="blueprint"
                :options="Object.keys(files).filter(isBlueprint).map(value=>({value,label:value}))" />
              <select v-else v-model="active" :disabled="busy" :aria-label="tr('Source file')">
                <option v-for="f in Object.keys(files).filter(isBlueprint)" :key="f" :value="f">{{ f }}</option>
              </select>
            </div>
            <div v-if="params.length" class="params">
              <label v-for="p in params" :key="p.line"
                >{{ p.name }}
                <input
                  type="number"
                  step="any"
                  :value="p.value"
                  :disabled="busy"
                  @change="adjust(p.name, ($event.target as HTMLInputElement).value)"
                />
              </label>
            </div>
            <textarea
              class="editor"
              aria-label="Blueprint TOML"
              spellcheck="false"
              :value="source"
              :readonly="busy"
              @input="edit(($event.target as HTMLTextAreaElement).value)"
            />
            <div v-if="!slug" class="row">
              <input type="checkbox" id="bd-live" v-model="live" /><label for="bd-live">{{ tr('Live preview') }}</label
              ><span class="grow"></span><button :disabled="busy" @click="build(false)">{{ tr('Preview') }}</button>
            </div>
          </div>
          <div v-else-if="tab === 'Files'" class="panel scroll">
            <template v-if="!slug">
              <button :disabled="busy || dirty || !pkg" @click="sendDraft">{{ tr('Copy to private Studio draft') }}</button>
              <a class="good" v-if="draftUrl" :href="draftUrl" target="_blank" rel="noreferrer"
                >{{ tr('Open copied draft in Studio ↗') }}</a
              >
            </template>
            <button :disabled="busy" @click="example">{{ tr('Start a new worktable') }}</button>
            <button :disabled="busy" @click="room">{{ tr('Try nested room · m → cm → mm') }}</button>
            <small>{{ paths.length }} {{ tr('files · Inspect sources before sharing') }}</small>
            <button v-for="f in paths" :key="f" :disabled="!(f in files) || busy" @click="selectFile(f)">
              {{ f }}
            </button>
            <form class="row" @submit.prevent="add">
              <input v-model="newName" placeholder="parts/hinge.bp.toml" /><button :disabled="busy">
                {{ tr('Add child') }}
              </button>
            </form>
            <p>
              Reference the child from its parent with sub_blueprint and set detail_level to expanded. Source
              files stay inside the project.
            </p>
          </div>
          <div v-else-if="tab === 'History'" class="panel scroll">
            <small>{{
              tr(slug ? "Restore a draft as a new revision." : sourceId ? "Iterations" : "Saved locally in ~/.bluedraft/projects")
            }}</small>
            <template v-if="sourceId">
              <button v-for="version in versions" :key="version.id" :disabled="busy || version.id === sourceId"
                @click="restoreVersion(version.id)">
                V{{ version.number }} {{ version.label }}
              </button>
            </template>
            <template v-else>
            <p v-if="!history.length">{{ tr('Your first save will appear here.') }}</p>
            <button v-for="r in history" :key="r.id || r.revision" :disabled="busy" @click="restore(r)">
              {{ r.name ? r.name + " · " : "" }}{{ (r.digest || r.revision).slice(0, 10) }} ·
              {{ new Date(r.created_at || r.date).toLocaleString(locale?.value) }}
            </button>
            </template>
          </div>
          <div v-else class="panel scroll">
            <template v-if="slug">
              <label v-if="owner">Invite an editor by handle</label>
              <form v-if="owner" class="row" @submit.prevent="team(handle, false)">
                <input v-model="handle" placeholder="@creator" /><button>{{ tr('Invite') }}</button>
              </form>
              <div class="row" v-for="e in editors" :key="e">
                @{{ e }} <button v-if="owner" @click="team(e, true)">{{ tr('Remove') }}</button>
              </div>
              <label>Review this revision<textarea rows="3" v-model="note" maxlength="3000" /></label>
              <button :disabled="!note.trim() || busy" @click="postNote">{{ tr('Add note') }}</button>
              <p v-for="n in notes" :key="n.id">
                <b>@{{ n.handle }}</b> · {{ n.revision_id?.slice(0, 8) }}<br />{{ n.note }}
              </p>
            </template>
            <details ref="knowledgePanel">
              <summary>{{tr('Design Brain')}} · {{ knowledge.length }} {{ tr('project notes') }}</summary>
              <p>{{ tr('Only notes you attach travel with the project. Source releases include these notes.') }}</p>
              <form class="row" @submit.prevent="searchBrain">
                <input
                  :aria-label="tr('Search Design Brain')"
                  :placeholder="tr('Find a rule or lesson')"
                  maxlength="120"
                  v-model="query"
                />
                <button :disabled="busy || !query.trim()">{{ tr('Find') }}</button>
              </form>
              <div v-for="hit in hits" :key="hit.id">
                <p>{{ hit.scope || hit.tier }} · {{ hit.title }}</p>
                <pre>{{ hit.compiledTruth }}</pre>
                <button :disabled="busy" @click="attach(hit)">{{ tr('Attach a copy') }}</button>
              </div>
              <div v-for="path in knowledge" :key="path">
                <label
                  >{{ path
                  }}<textarea
                    rows="4"
                    :value="files[path]"
                    :readonly="busy"
                    @input="writeNote(path, ($event.target as HTMLTextAreaElement).value)"
                  />
                </label>
              </div>
            </details>
            <label
              >{{ tr('Change request') }}<textarea
                v-model="intent"
                rows="2"
                :placeholder="tr('Keep the part within its clearance')"
              />
            </label>
            <button v-if="provider" :disabled="busy || !intent.trim() || !params.length" @click="suggest">
              {{ tr('Request changes from') }} {{ provider }}
            </button>
            <button @click="copyBrief">{{ tr('Copy AI review brief') }}</button>
            <label
              >{{ tr('Suggested changes · JSON parameter values') }}<textarea
                v-model="suggestion"
                rows="3"
                placeholder='{"W":1000}'
              />
            </label>
            <button @click="previewPatch">{{ tr('Review changes') }}</button>
            <template v-if="candidate">
              <pre>{{ changes }}</pre>
              <button :disabled="busy" @click="apply">{{ tr('Apply to draft') }}</button></template
            >
          </div>
          <footer>
            <p role="alert" class="bad" v-if="error">{{ error }}</p>
            <small v-else aria-live="polite">{{ tr(state) }}</small>
            <button v-if="pending && !busy && !dirty" @click="task(() => watchJob(pending))">
              {{ tr('Check build status') }}
            </button>
            <div class="row">
              <button class="primary" :disabled="busy || !source" @click="build(true)">
                {{ tr(slug ? "Save & build layout" : sourceId ? "Save as new iteration" : canIterate && !localId?.startsWith("scene:") ? "Save project" : "Save local revision") }}
              </button>
              <button v-if="canDetail" :disabled="busy" @click="build(true, true)">{{ tr('Build geometry') }}</button>
            </div>
            <div v-if="slug && owner" class="row">
              <input id="share-source" type="checkbox" v-model="include" :disabled="busy" />
              <label for="share-source">Include all source files · {{ visibility }}</label>
              <div class="grow"></div>
              <button :disabled="!ready" @click="release">Release {{ report?.profile }}</button>
            </div>
          </footer>
        </aside>
      </main>
    </section>
  </Teleport>
</template>
<script setup lang="ts">
import { inject, type Component } from "vue";
// Companion supplies its themed control. Standalone hosts can use the platform picker.
const Dropdown = inject<Component | null>("bluedraft.dropdown", null);
const locale = inject<{value:string}|null>("bluedraft.locale", null);
const tr = inject<(value:string)=>string>("bluedraft.translate", value=>value);
import { nextTick, ref, shallowRef, computed, onMounted, onBeforeUnmount } from "vue";
import loft from "./loft.bdproject?raw";
import ProjectView from "@bluedraft/viewer/ProjectView.vue";
import {
  changeParameter,
  policy,
  requireProject,
  decode,
  parameters,
  starter,
  saveFile,
  snapshot,
  type ProjectPackage,
} from "@bluedraft/project-runtime/blueprint.ts";
const props = defineProps<{
  title?: string;
  slug?: string;
  localId?: string;
  canIterate?: boolean;
  versions?: { id: string; number: number; label: string }[];
  initial?: string;
  sampleRoom?: boolean;
  initialFile?: File;
  headers?: () => Record<string, string>;
}>();
const emit = defineEmits<{ close: []; iteration: [saved: { id: string; warning?: string }] }>();
const sourceId = ref("");
const baseRevision = ref("");
const pkg = shallowRef<ProjectPackage | null>(null),
  result = shallowRef<any>(null),
  files = ref<Record<string, string>>({});
const active = ref("main.bp.toml"),
  tab = ref("Blueprint"),
  tabs = ["Blueprint", "Files", "History", "Review"];
const picker = ref<HTMLInputElement>(),
  busy = ref(false),
  dirty = ref(false),
  unsaved = ref(false),
  imported = ref(false);
const state = ref(""),
  error = ref(""),
  revisionId = ref<string | null>(null),
  jobId = ref(""),
  newName = ref("");
const drawing = ref(false),
  live = ref(true),
  include = ref(false),
  owner = ref(false),
  canDetail = ref(false);
const history = ref<any[]>([]),
  notes = ref<any[]>([]),
  editors = ref<string[]>([]),
  handle = ref(""),
  note = ref("");
const intent = ref(""),
  candidate = ref(""),
  suggestion = ref(""),
  changes = ref("");
const query = ref(""),
  hits = ref<any[]>([]),
  draftUrl = ref(""),
  pending = ref(""),
  visibility = ref("");
const knowledgePanel = ref<HTMLDetailsElement>();
const isBlueprint = (path: string) => path.endsWith(".bp.toml");
const isNote = (path: string) => /^knowledge\/[a-zA-Z0-9_-]+\.md$/.test(path);
const knowledge = computed(() => Object.keys(files.value).filter(isNote));
const projectName = computed(() => {
  const root = pkg.value?.root || "main.bp.toml";
  return (
    (files.value[root] || "").match(/^\s*name\s*=\s*["']([^"'\n]{1,100})["']/m)?.[1] ||
    root.replace(/\.bp\.toml$/, "")
  );
});
function selectFile(f: string) {
  if (isNote(f)) {
    tab.value = "Review";
    nextTick(() => {
      if (knowledgePanel.value) knowledgePanel.value.open = true;
    });
  } else {
    active.value = f;
    tab.value = "Blueprint";
  }
}
const paths = computed(() =>
  Array.from(new Set([...(pkg.value?.files.map((f) => f.path) || []), ...Object.keys(files.value)])),
);
const source = computed(() => files.value[active.value] || "");
const params = computed(() => parameters(source.value));
const report = computed(() => result.value?.report);
const showSnapshot = ref(true);
// A registry snapshot is a local presentation layer. It must never replace
// the solver result, affect a release, or remain visible after layout edits.
const registrySnapshot = computed(() => {
  const p = pkg.value;
  if (!p || dirty.value || report.value?.revision !== p.revision || p.root !== "scene.bp.toml") return;
  if (p.files.filter(f => isBlueprint(f.path)).length !== 1 || !p.files.some(f => f.path === "registry/scene.lock.json")) return;
  const sha = p.files.find(f => f.path === p.root)?.sha256;
  return p.files.find(f => f.path === "registry/preview-" + sha + ".glb")?.data;
});
const svgUrl = computed(
  () => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(result.value?.svg || ""),
);
const ready = computed(
  () =>
    !busy.value &&
    !dirty.value &&
    !error.value &&
    jobId.value &&
    report.value?.revision === pkg.value?.revision &&
    report.value?.constraints &&
    report.value?.geometry !== "failed",
);
const endpoint = props.slug ? "/api/app/projects/" + encodeURIComponent(props.slug) : "/api/portable";
let disposed = false,
  timer: number | undefined;
const provider = ref<string | null>(null);
const controller = new AbortController();
async function request(tail: string, body?: any) {
  const res = await fetch(endpoint + tail, {
    method: body ? "POST" : "GET",
    headers: { ...props.headers?.(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: controller.signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data == null)
    throw Error(
      data?.error && typeof data?.message !== "string"
        ? data.error
        : data?.message || "Request failed (" + res.status + ")",
    );
  return data;
}
async function task(fn: () => Promise<void>) {
  if (busy.value) return;
  clearTimeout(timer);
  busy.value = true;
  error.value = "";
  try {
    await fn();
  } catch (e: any) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
const localEngine = ref<string>();
function usePackage(p: ProjectPackage) {
  requireProject(p, localEngine.value);
  const next: Record<string, string> = {};
  for (const f of p.files)
    if (isBlueprint(f.path) || isNote(f.path))
      next[f.path] = new TextDecoder("utf-8", { fatal: true }).decode(decode(f.data));
  if (!isBlueprint(p.root) || !next[p.root]) throw Error("Missing root blueprint");
  if (p.revision !== pkg.value?.revision) {
    showSnapshot.value = true;
    draftUrl.value = "";
    include.value = false;
    pending.value = "";
    candidate.value = "";
    suggestion.value = "";
  }
  files.value = next;
  pkg.value = p;
  if (!next[active.value]) active.value = p.root;
  dirty.value = false;
}
async function sync() {
  const d = await request(props.slug ? "/draft" : "");
  localEngine.value = props.slug ? undefined : d.engine || undefined;
  history.value = d.history;
  provider.value = d.assistant;
  canDetail.value = d.canDetail;
  if (props.slug) {
    notes.value = d.notes;
    editors.value = d.editors;
    owner.value = d.owner;
    visibility.value = d.visibility;
  }
  return d;
}
async function watchJob(id: string) {
  jobId.value = "";
  pending.value = id;
  for (let i = 0; i < 70 && !disposed; i++) {
    const b = await request("/builds/" + id);
    if (b.state === "failed" || b.state === "cancelled") {
      pending.value = "";
      throw Error(b.error || "Build cancelled");
    }
    if (b.state === "ready") {
      pending.value = "";
      result.value = b.result;
      jobId.value = id;
      state.value = "Built · draft only";
      return;
    }
    state.value = b.state === "running" ? "Solving assembly…" : "Waiting for a Studio worker…";
    if (i >= 8 && b.state === "queued") {
      state.value = "Draft saved. Build still queued.";
      return;
    }
    await new Promise((r) => setTimeout(r, Math.min(1800, 300 + i * 100)));
  }
  if (!disposed) state.value = "Draft saved. Reopen to check the worker.";
}
function edits() {
  const original = new Map(pkg.value?.files.map((f) => [f.path, f.data]));
  return Object.fromEntries(
    Object.entries(files.value).filter(([name, text]) => {
      const data = original.get(name);
      return !data || new TextDecoder().decode(decode(data)) !== text;
    }),
  );
}
async function run(save = false, detail = false, restore?: string) {
  candidate.value = "";
  state.value = "Solving…";
  if (props.slug) {
    const j = await request("/builds", {
      replace: !restore && !pkg.value,
      base: revisionId.value,
      ...(restore ? { restore } : { package: imported.value ? pkg.value : undefined, edits: edits() }),
      detail,
    });
    revisionId.value = j.revision_id;
    imported.value = false;
    unsaved.value = false;
    dirty.value = false;
    jobId.value = "";
    const d = await sync();
    if (d.revisionId !== revisionId.value)
      throw Error("Another editor saved a newer draft. Reopen the workspace.");
    usePackage(d.package);
    await watchJob(j.id);
  } else {
    const d = await request("", {
      package: pkg.value, edits: edits(), save, detail, name: projectName.value,
      ...(save && sourceId.value ? { iterationOf: sourceId.value, baseRevision: baseRevision.value } :
        { newProject: !!props.canIterate && !props.localId?.startsWith("scene:") }),
    });
    usePackage(d.package);
    result.value = d.result;
    if (save) {
      unsaved.value = false;
      if (d.saved) {
        emit("iteration", d.saved);
        return;
      }
      if (d.unchanged) {
        state.value = "No changes";
        return;
      }
      await sync();
    }
    state.value = save ? "Saved on this device" : "Layout · local preview";
  }
  if (report.value && !report.value.constraints)
    error.value =
      report.value.errors?.join("\n") || "Resolve " + report.value.failures + " constraint failures";
}
function build(save: boolean, detail = false) {
  return task(() => run(save, detail));
}
function edit(text: string) {
  files.value[active.value] = text;
  changed();
}
function changed() {
  draftUrl.value = "";
  include.value = false;
  dirty.value = true;
  unsaved.value = true;
  error.value = "";
  candidate.value = "";
  clearTimeout(timer);
  if (!props.slug && live.value) timer = window.setTimeout(() => build(false), 650);
}
function adjust(key: string, value: string) {
  try {
    edit(changeParameter(source.value, key, value));
  } catch (e: any) {
    error.value = e.message;
  }
}
function add() {
  const path = newName.value.trim();
  if (!/^[\w-]+(?:\/[\w-]+)*\.bp\.toml$/.test(path) || path in files.value) {
    error.value = "Choose a new relative .bp.toml name";
    return;
  }
  active.value = path;
  newName.value = "";
  tab.value = "Blueprint";
  edit(starter()["main.bp.toml"]);
}
async function openFile(e: Event) {
  const input = e.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = "";
  if (!file || !discard()) return;
  await task(()=>importArchive(file));
}
async function importArchive(file:File){

    if (file.size > 48 * 1024 * 1024) throw Error("Project exceeds 48 MiB");
    const data = JSON.parse(await file.text());
    if (data.format !== "bluedraft.project" || data.version !== policy.projectFormat) throw Error("Unknown project format");
    usePackage(data);
    sourceId.value = "";
    active.value = data.root;
    result.value = null;
    jobId.value = "";
    include.value = false;
    imported.value = true;
    unsaved.value = true;
    dirty.value = !!props.slug;
    state.value = "Imported locally. Review files before saving.";
    if (!props.slug) await run();
}
async function download() {
  try {
    const draft = dirty.value || !pkg.value;
    const copy = draft ? await snapshot(pkg.value, edits(), localEngine.value) : pkg.value!;
    saveFile(
      new Blob([JSON.stringify(copy)], { type: "application/json" }),
      copy.root.replace(/\.bp\.toml$/, draft ? "-draft.bdproject" : ".bdproject"),
    );
    if (draft) state.value = "Downloaded draft source. Build to validate.";
  } catch (e: any) {
    error.value = e.message;
  }
}
function discard() {
  return !unsaved.value || window.confirm(tr("Discard unsaved changes?"));
}
function close() {
  if (discard()) emit("close");
}
function example() {
  if (!discard()) return;
  sourceId.value = "";
  pkg.value = null;
  draftUrl.value = "";
  include.value = false;
  result.value = null;
  files.value = starter();
  active.value = "main.bp.toml";
  jobId.value = "";
  dirty.value = true;
  unsaved.value = true;
  imported.value = false;
  tab.value = "Blueprint";
  if (!props.slug) void build(false);
}
function room() {
  if (!discard()) return;
  sourceId.value = "";
  usePackage(JSON.parse(loft));
  active.value = "loft.bp.toml";
  result.value = null;
  jobId.value = "";
  include.value = false;
  imported.value = true;
  unsaved.value = true;
  dirty.value = !!props.slug;
  tab.value = "Blueprint";
  state.value = "Two desks share the same appliance and fasteners";
  if (!props.slug) void build(false);
}
async function loadVersion(id: string) {
  const loaded = await request("/" + encodeURIComponent(id));
  usePackage(loaded);
  if (props.canIterate && props.versions?.some(v => v.id === id)) {
    sourceId.value = id;
    // Preview builds replace pkg. Keep the parent's hash until an explicit save.
    baseRevision.value = loaded.revision;
  }
}
function restoreVersion(id: string) {
  if (!discard()) return;
  task(async () => {
    await loadVersion(id);
    unsaved.value = false;
    result.value = null;
    tab.value = "Blueprint";
    await run();
  });
}
function restore(r: any) {
  if (!discard()) return;
  task(async () => {
    if (props.slug) await run(true, false, r.id);
    else {
      usePackage(await request("/saved-" + r.revision));
      sourceId.value = "";
      unsaved.value = false;
      await run();
    }
    tab.value = "Blueprint";
  });
}
function release() {
  if (
    !ready.value ||
    !window.confirm(
      "Replace the released model with this " +
        report.value.profile +
        "? Visibility follows the project settings." +
        (include.value ? " All bundled files will be available when downloads are enabled." : ""),
    )
  )
    return;
  task(async () => {
    await request("/releases", { buildId: jobId.value, includeSource: include.value });
    state.value = "Released. Check visibility in the workbench.";
    include.value = false;
  });
}
function team(name: string, remove: boolean) {
  task(async () => {
    await request("/team", { handle: name, remove });
    handle.value = "";
    await sync();
  });
}
function postNote() {
  task(async () => {
    await request("/notes", { note: note.value });
    note.value = "";
    await sync();
  });
}
async function sendDraft() {
  await task(async () => {
    if (!pkg.value || dirty.value) throw Error("Preview before copying");
    const status = await (await fetch("/api/studio/status")).json();
    if (!status.connected) throw Error("Connect your Studio account in Companion before copying.");
    const { studioUrl, handle } = status;
    if (
      !window.confirm(
        "Send all " +
          paths.value.length +
          " files to a new private draft for @" +
          handle +
          " on " +
          studioUrl +
          "?\n\n" +
          paths.value.slice(0, 15).join("\n") +
          (paths.value.length > 15 ? "\n…see Files for the full list" : ""),
      )
    )
      return;
    const res = await fetch("/api/studio/draft", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studioUrl, handle, package: pkg.value, name: projectName.value }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "Could not copy draft");
    draftUrl.value = data.url;
    state.value = "Private draft copied to Studio";
  });
}
async function searchBrain() {
  await task(async () => {
    hits.value = [];
    const res = await fetch(
      (props.slug ? "/api/brain?q=" : "/api/brain/search?q=") + encodeURIComponent(query.value.trim()),
      { headers: props.headers?.(), signal: controller.signal },
    );
    if (!res.ok) throw Error("Could not search the Design Brain");
    const data = await res.json();
    hits.value = (Array.isArray(data) ? data : data.entries).slice(0, 5);
    state.value = hits.value.length ? "Choose a note to attach" : "No matching notes";
  });
}
function writeNote(path: string, text: string) {
  files.value[path] = text;
  changed();
}
function attach(hit: any) {
  const text = "# " + hit.title + "\n\n" + hit.compiledTruth + "\n";
  if (new TextEncoder().encode(text).length > 65536) {
    error.value = "Note exceeds 64 KiB";
    return;
  }
  if (
    !window.confirm(
      "Copy this text into the project? Editors and anyone receiving its source files can read it.",
    )
  )
    return;
  let i = 1;
  while (paths.value.includes("knowledge/note-" + i + ".md")) i++;
  writeNote("knowledge/note-" + i + ".md", text);
  hits.value = [];
}
async function suggest() {
  if (
    !window.confirm(
      "Send your request, " +
        active.value +
        " and " +
        knowledge.value.length +
        " attached notes to " +
        provider.value +
        " for a review?",
    )
  )
    return;
  await task(async () => {
    const file = active.value;
    const answer = await request("/suggest", {
      provider: provider.value,
      intent: intent.value,
      source: source.value,
      knowledge: knowledge.value.map((path) => files.value[path]),
    });
    if (file !== active.value) return;
    suggestion.value = JSON.stringify(answer.values, null, 2);
    previewPatch();
  });
}
async function copyBrief() {
  try {
    await navigator.clipboard.writeText(
      JSON.stringify(
        {
          intent: intent.value,
          file: active.value,
          source: source.value,
          review: notes.value,
          knowledge: knowledge.value.map((path) => files.value[path]),
          checks: report.value,
          reply: "Return a JSON object of changed numeric variables only.",
        },
        null,
        2,
      ),
    );
    state.value = "Copied this blueprint and its review context";
  } catch {
    error.value = "Clipboard unavailable";
  }
}
function previewPatch() {
  try {
    candidate.value = "";
    changes.value = "";
    error.value = "";
    const input = JSON.parse(suggestion.value);
    let text = source.value;
    for (const [key, value] of Object.entries(input)) {
      if (typeof value !== "number") throw Error("Use numeric parameters only");
      const old = parameters(text).find((x) => x.name === key);
      text = changeParameter(text, key, String(value));
      changes.value += key + "   " + old?.value + " → " + value + "\n";
    }
    if (text === source.value) throw Error("No changes");
    candidate.value = text;
  } catch (e: any) {
    error.value = e.message;
  }
}
function apply() {
  previewPatch();
  if (candidate.value) {
    edit(candidate.value);
    tab.value = "Blueprint";
  }
}
function warn(e: BeforeUnloadEvent) {
  if (unsaved.value) {
    e.preventDefault();
    e.returnValue = "";
  }
}
onMounted(() => {
  window.addEventListener("beforeunload", warn);
  task(async () => {
    const d = await sync();
    if (props.slug) {
      revisionId.value = d.revisionId;
      if (d.package) {
        usePackage(d.package);
        if (d.job) await watchJob(d.job.id);
        return;
      }
      files.value = props.initial ? { "main.bp.toml": props.initial } : starter();
      dirty.value = true;
      state.value = "Review the blueprint and build your first draft.";
    } else {
      if (props.initialFile) return importArchive(props.initialFile);
      if (props.sampleRoom) usePackage(JSON.parse(loft));
      else if (props.localId) await loadVersion(props.localId);
      else files.value = starter();
      await run();
    }
  });
});
onBeforeUnmount(() => {
  disposed = true;
  controller.abort();
  clearTimeout(timer);
  window.removeEventListener("beforeunload", warn);
});
</script>
<style scoped>
.bdp summary {
  cursor: pointer;
  color: #9ce2da;
  font-size: 13px;
}
.bdp details pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 130px;
  overflow: auto;
  font-size: 12px;
}
.bdp details > div {
  margin: 12px 0;
}
.bdp a {
  font-size: 13px;
}
.bdp {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: #0b131c;
  color: #e7f1f6;
  font:
    14px/1.45 Inter,
    system-ui,
    sans-serif;
  text-align: left;
  display: grid;
  grid-template-rows: auto 1fr;
  color-scheme: dark;
}
.bdp * {
  box-sizing: border-box;
  min-width: 0;
}
.bdp header,
.bar,
.row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.bdp header {
  padding: 13px 20px;
  border-bottom: 1px solid #293d4e;
  background: #101d29;
}
.bdp strong {
  letter-spacing: -0.025em;
  font-size: 17px;
}
.grow {
  flex: 1;
}
.bdp main {
  display: grid;
  grid-template-columns: 1fr clamp(355px, 34vw, 550px);
  min-height: 0;
}
.bdp aside,
.stage {
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.bdp aside {
  border-left: 1px solid #293d4e;
  background: #101d29;
}
.bar {
  padding: 12px 16px;
  gap: 7px;
}
.bdp nav {
  border-bottom: 1px solid #293d4e;
}
.bdp button,
.bdp input,
.bdp select,
.bdp textarea {
  border: 1px solid #33495d;
  background: #142637;
  color: inherit;
  border-radius: 7px;
  padding: 8px 11px;
  font: inherit;
  font-size: 13px;
  line-height: 1.4;
}
.bdp button {
  cursor: pointer;
  font-weight: 550;
  text-overflow: ellipsis;
  overflow: hidden;
}
.bdp button:not(:disabled):hover,
.bdp button.chosen {
  background: #193d4a;
  color: #9af6ea;
  border-color: #337575;
}
.bdp button:disabled {
  cursor: default;
  opacity: 0.48;
}
.bdp .primary {
  background: #69dfc9;
  color: #071c20;
  border-color: transparent;
}
.source-file { display:grid; gap:4px; min-width:0; }
.bdp small,
.bdp label,
.bdp .source-file,
.bdp p {
  color: #a5bbcd;
  font:
    12px/1.5 Inter,
    system-ui,
    sans-serif;
}
.bdp textarea,
.bdp input,
.bdp select {
  color: #ecf6ff;
  background: #091622;
  display: block;
  width: 100%;
  margin-top: 3px;
}
.bdp input[hidden] {
  display: none;
}
.bdp input[type="checkbox"] {
  width: auto;
  accent-color: #69dfc9;
}
.bdp .row input:not([type="checkbox"]) {
  flex: 1;
}
.bdp :focus-visible {
  outline: 2px solid #69dfc9;
  outline-offset: 1px;
}
.bdp .bad {
  color: #ffb495;
  max-height: 100px;
  margin: 0;
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.bdp .good {
  color: #72dfb4;
}
.panel,
footer {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 16px;
  overflow: auto;
}
.panel {
  flex: 1;
}
.bdp footer {
  border-top: 1px solid #293d4e;
  max-height: 40%;
  flex-shrink: 0;
}
.panel.scroll > * {
  flex-shrink: 0;
}
.bdp .params {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(80px, 1fr));
  gap: 8px;
  max-height: 144px;
  overflow: auto;
  flex-shrink: 0;
}
.bdp .editor {
  font:
    13px/1.65 ui-monospace,
    monospace;
  color: #cfe6f6;
  white-space: pre;
  resize: none;
  flex: 1;
  min-height: 145px;
  tab-size: 2;
  padding: 15px;
}
.canvas {
  position: relative;
  flex: 1;
  min-height: 0;
  background:
    radial-gradient(ellipse at 45% 45%, #26394a, transparent 70%),
    linear-gradient(#22354855 1px, transparent 1px), linear-gradient(90deg, #22354855 1px, transparent 1px);
  background-size:
    auto,
    28px 28px,
    28px 28px;
}
.canvas img {
  object-fit: contain;
  width: 100%;
  height: 100%;
}
.blank {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: #aac5d9;
  text-align: center;
}
.pending {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #152537;
  padding: 5px 10px;
  border-radius: 4px;
  color: #ffc77d;
  font-size: 12px;
}
.checks {
  border-top: 1px solid #293d4e;
  font-size: 12px;
  color: #b8cedb;
  justify-content: space-between;
}
@media (max-width: 760px) {
  .bdp main {
    grid-template-columns: 1fr;
    grid-template-rows: 35% 65%;
  }
  .bdp header,
  .bar,
  .panel,
  .bdp footer {
    padding: 8px;
    gap: 6px;
  }
  .bdp header small,
  .checks small {
    display: none;
  }
  .bdp button {
    padding: 6px 8px;
    font-size: 12px;
  }
  .bdp strong {
    font-size: 14px;
    max-width: 25vw;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .blank span {
    display: none;
  }
  .checks {
    font-size: 10px;
  }
  .bdp .params {
    max-height: 74px;
  }
}
@media (max-height: 530px) and (orientation: landscape) {
  .bdp main {
    grid-template-columns: 1fr 325px;
    grid-template-rows: 100%;
  }
  .bdp header,
  .bar,
  .panel,
  .bdp footer {
    padding: 6px;
  }
  .bdp button {
    font-size: 11px;
    padding: 4px 7px;
  }
}
</style>
