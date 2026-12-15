<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, watch, onMounted, onBeforeUnmount } from "vue";
import Icon from "../components/StudioIcon.vue";
import type { ProjectSummary } from "../types";
import { type Environment, starters, starter, parseDocument } from "./document.ts";
import { drafts, loadSite, removeDraft, type LocalDraft } from "./archive.ts";

const Editor = defineAsyncComponent(() => import("./SiteEditor.vue"));
const props = defineProps<{ projects: ProjectSummary[]; scope?: string; members?: string[] }>();
const list = computed(() =>
  props.projects.filter(
    (p) => !p.archived && (!props.members || props.members.includes(p.id)) && p.tags?.includes("environment"),
  ),
);
const worlds = shallowRef<LocalDraft[]>([]);
const draftScope = ref<string>();
const picture = ref<Record<string, string>>({});
const key = ref(""),
  doc = shallowRef<Environment | null>(null),
  draft = ref(""),
  origin = ref(""),
  error = ref(""),
  file = ref<HTMLInputElement>(),
  deleting = ref("");
let job: AbortController | undefined,
  disposed = false;
function poster(p: ProjectSummary) {
  const src = p.heroCardUrl || p.thumbnailUrl || "";
  return src.startsWith("/api/thumb/") && list.value.length === 1 ? src.replace(/\?w=\d+/, "?w=1440") : src;
}
function dropPictures() {
  Object.values(picture.value).forEach((s) => URL.revokeObjectURL(s));
  picture.value = {};
}
async function refresh() {
  try {
    const data = await drafts();
    if (disposed) return;
    dropPictures();
    worlds.value = data.filter(
      (d) =>
        !props.scope || d.scope === props.scope || (!d.scope && d.origin && props.members?.includes(d.origin)),
    );
    for (const w of worlds.value) if (w.picture) picture.value[w.id] = URL.createObjectURL(w.picture);
  } catch {
    error.value = "Local drafts unavailable. Download a copy to keep your edits.";
  }
}
function route(id: string, replace = false) {
  const u = new URL(location.href);
  u.hash = "";
  if (props.scope) {
    u.searchParams.set("space", props.scope);
    u.searchParams.set("tab", "environments");
    u.searchParams.delete("section");
  } else u.searchParams.set("section", "environments");
  if (id) u.searchParams.set("world", id);
  else u.searchParams.delete("world");
  history[replace ? "replaceState" : "pushState"]({}, "", u);
}
async function open(id: string, fromURL = false) {
  job?.abort();
  const signal = (job = new AbortController()).signal;
  if (!fromURL) route(id);
  key.value = id;
  deleting.value = "";
  doc.value = null;
  origin.value = "";
  draft.value = "";
  error.value = "";
  draftScope.value = props.scope;
  if (!id) return;
  try {
    const local = worlds.value.find((d) => d.id === id);
    if (local) {
      draftScope.value = local.scope || props.scope;
      draft.value = id;
      origin.value = local.origin ?? "";
      doc.value = parseDocument(local.json);
    } else if (id.startsWith("new-") && starters.some((s) => s.id === id.slice(4))) {
      doc.value = starter(id.slice(4));
    } else {
      const item = list.value.find((p) => p.id === id);
      if (!item) {
        if (!props.projects.length) return;
        throw Error("Environment unavailable in this local library.");
      }
      const loaded = await loadSite(item, signal);
      if (!signal.aborted) {
        origin.value = id;
        doc.value = loaded;
      }
    }
  } catch (e) {
    if (!signal.aborted) error.value = e instanceof Error ? e.message : String(e);
  }
}
async function read() {
  const id = new URLSearchParams(location.search).get("world") || "";
  if (!id || id.startsWith("local-")) await refresh();
  if (!disposed && id === (new URLSearchParams(location.search).get("world") || "")) await open(id, true);
}
async function exit() {
  job?.abort();
  route("", true);
  key.value = "";
  doc.value = null;
  await refresh();
}
function remember(id: string) {
  draft.value = id;
  route(id, true);
}
async function upload(e: Event) {
  const el = e.target as HTMLInputElement,
    f = el.files?.[0];
  el.value = "";
  if (!f) return;
  try {
    if (f.size > 8388608) throw Error("Maximum size is 8 MiB.");
    const d = parseDocument(await f.text());
    job?.abort();
    doc.value = d;
    draftScope.value = props.scope;
    origin.value = "";
    draft.value = "";
    key.value = "import";
    error.value = "";
    route("", false);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}
async function remove(id: string) {
  if (deleting.value !== id) {
    deleting.value = id;
    return;
  }
  try {
    await removeDraft(id);
    deleting.value = "";
    await refresh();
  } catch {
    error.value = "Could not remove draft.";
  }
}
watch(
  () => props.projects.length,
  () => {
    if (key.value && !doc.value) read();
  },
);
onMounted(async () => {
  window.addEventListener("popstate", read);
  await refresh();
  if (!disposed) read();
});
onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("popstate", read);
  job?.abort();
  dropPictures();
});
</script>
<template>
  <section class="sites" aria-label="Environments">
    <Teleport to="body">
      <Editor
        v-if="doc"
        :key="key"
        :initial="doc"
        :projects="projects"
        :draft="draft"
        :origin="origin"
        :scope="draftScope"
        @exit="exit"
        @save="remember"
      />
    </Teleport>
    <p v-if="error" role="alert">
      {{ error }}
      <button
        @click="
          exit();
          error = '';
        "
      >
        Back
      </button>
    </p>
    <div v-if="key && !doc && !error" class="loading">
      Opening environment… <button @click="exit">Cancel</button>
    </div>
    <div class="titles">
      <span>Local environments</span
      ><button @click="file?.click()"><Icon name="upload" :size="15" />Import environment</button
      ><input ref="file" type="file" accept=".json,application/json" hidden @change="upload" />
    </div>
    <div class="world-grid" :class="{ feature: list.length === 1 }">
      <button v-for="p in list" :key="p.id" @click="open(p.id)" class="tile" :data-world="p.id">
        <img v-if="p.heroCardUrl || p.thumbnailUrl" :src="poster(p)" alt="" />
        <span
          ><strong>{{ p.displayName || p.name }}</strong
          ><small><Icon name="folder" :size="13" /> {{ p.workspace || "Local workspace" }}</small></span
        ><span v-if="list.length === 1" class="enter-site"
          >Open environment <Icon name="arrow-right" :size="17"
        /></span>
      </button>
      <p v-if="!list.length && !worlds.length">Start below or import a .bdenv.json file.</p>
    </div>
    <div v-if="worlds.length" class="titles">Your drafts</div>
    <div class="world-grid" v-if="worlds.length">
      <article v-for="w in worlds" :key="w.id">
        <button class="tile" :data-world="w.id" @click="open(w.id)">
          <img v-if="picture[w.id]" :src="picture[w.id]" alt="" /><span
            ><strong>{{ w.title }}</strong
            ><small><Icon name="lock" :size="13" /> {{ new Date(w.ms).toLocaleString() }}</small></span
          >
        </button>
        <div class="erase">
          <button :aria-label="'Remove draft ' + w.title" @click="remove(w.id)">
            <Icon name="trash" :size="15" />{{ deleting === w.id ? "Delete draft" : "" }}</button
          ><button v-if="deleting === w.id" @click="deleting = ''">Cancel</button>
        </div>
      </article>
    </div>
    <div class="titles">Start a landscape</div>
    <div class="world-grid">
      <button
        v-for="item in starters"
        :key="item.id"
        class="tile"
        :class="item.id"
        @click="open('new-' + item.id)"
        :data-start="item.id"
      >
        <img :src="'/environment/' + item.id + '.jpg'" alt="" /><span
          ><strong>{{ item.label }}</strong
          ><small>{{ item.sub }}</small></span
        ><Icon name="plus" :size="16" />
      </button>
    </div>
    <p class="hint">
      <Icon name="lock" :size="14" /> Edits stay in this browser. Opening a workspace creates a local copy on the
      first edit.
    </p>
  </section>
</template>
<style scoped>
.sites {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.sites .titles,
.sites .titles button,
.sites small,
.sites .hint,
.sites .erase,
.sites .loading {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sites .titles {
  justify-content: space-between;
  margin-top: 8px;
  font-weight: 620;
}
.sites .titles button,
.sites .erase button {
  padding: 8px 11px;
  border: 1px solid #8197a644;
  background: #8197a615;
  border-radius: 8px;
  font-size: 12px;
  cursor: pointer;
}
.world-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
  gap: 14px;
}
.sites article,
.sites .tile {
  position: relative;
  min-width: 0;
}
.sites .tile {
  display: flex;
  align-items: end;
  justify-content: space-between;
  overflow: hidden;
  border-radius: 15px;
  border: 1px solid #8a929738;
  text-align: left;
  width: 100%;
  aspect-ratio: 1.74;
  padding: 18px;
  color: #f7fbfe;
  cursor: pointer;
  background: linear-gradient(150deg, #94acba, #465967 41%, #1c2c3b);
}
.sites .feature {
  display: block;
}
.sites .feature .tile {
  height: clamp(228px, 26vw, 380px);
  padding: clamp(18px, 2.5vw, 42px);
  gap: 1rem;
}
.sites .feature .tile:after {
  background:
    linear-gradient(90deg, #07172399, transparent 49%), linear-gradient(0deg, #061527cc, transparent 47%);
}
.sites .feature .tile img {
  object-position: center 52%;
}
.sites .feature .tile:hover img {
  transform: scale(1.018);
}
.sites .feature strong {
  font-size: clamp(23px, 3.2vw, 48px);
  font-weight: 560;
  letter-spacing: -0.045em;
}
.sites .feature small {
  font-size: 14px;
  margin-top: 8px;
}
.sites .enter-site {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #0a2036;
  background: #f1f8ff;
  white-space: nowrap;
  font-weight: 620;
  flex: none;
  font-size: 13px;
  border-radius: 2em;
  padding: 12px 18px;
}
@media (max-width: 760px) {
  .sites .feature .tile {
    flex-direction: column;
    align-items: start;
    justify-content: end;
  }
  .sites .enter-site {
    padding: 8px 13px;
    font-size: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .sites .tile img {
    transition: none !important;
  }
}
.sites .tile.valley {
  background: linear-gradient(150deg, #e4a662, #ad5a41 42%, #4b231a);
}
.sites .tile.isles {
  background: linear-gradient(150deg, #76aba1, #277a88 42%, #123a49);
}
.sites .tile.blank {
  background: linear-gradient(150deg, #737e84, #283039 80%);
}
.sites .tile:after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, transparent 20%, #080e1799 95%);
}
.sites .tile img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.35s;
}
.sites .tile:hover img {
  transform: scale(1.055);
}
.sites .tile:hover {
  box-shadow: 0 0 0 2px #68a6cc;
}
.sites .tile span,
.sites .tile > svg {
  position: relative;
  z-index: 1;
  min-width: 0;
}
.sites strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 17px;
  letter-spacing: -0.03em;
}
.sites .erase {
  position: absolute;
  right: 9px;
  top: 9px;
  gap: 4px;
}
.sites .erase button {
  background: #12212dd9;
  color: white;
  display: flex;
  gap: 6px;
}
.sites small {
  margin-top: 6px;
  font-size: 12px;
  color: #e0ebf1;
}
.sites .hint {
  font-size: 12px;
  opacity: 0.75;
}
</style>
