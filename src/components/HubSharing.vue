<script setup lang="ts">
import { computed, ref, watch } from "vue";
import Icon from "./StudioIcon.vue";
import { tr } from "../i18n";
import { type Board, type SpaceProject, resolveLink, rev, title, cover, version } from "../utils/projectSpace";
import Badge from "./VisibilityBadge.vue";
import { groupAccess, type Scope } from "../utils/visibility";
import { snapshot, approvedModels, copyText } from "../utils/projectShare";

const props = defineProps<{ board: Board; project: SpaceProject; busy: boolean }>();
const emit = defineEmits<{
  visibility: [scope: Scope];
  action: [data: Record<string, unknown>];
  inspect: [id: string];
  go: [id: string];
  notify: [message: string];
}>();
const approved = computed(() => approvedModels(props.project));
const selected = ref<string[]>([]);
watch(
  approved,
  (items, old) => {
    selected.value = items.map((x) => rev(x.build)).filter((key) => !old || selected.value.includes(key));
  },
  { immediate: true },
);
const exporting = ref(false);
const choices = computed(() =>
  props.board.main
    .filter((a) => a.project !== props.project.id && !props.project.links.some((l) => l.source === a.key))
    .flatMap((a) => a.versions.filter((p) => !p.pipeline?.active).map((p) => ({ a, p }))),
);
const incoming = computed(() => props.project.links.map((l) => ({ l, ...resolveLink(props.board, l) })));
const outgoing = computed(() =>
  props.board.groups.flatMap((g) =>
    g.links.flatMap((l) => (props.project.assets.some((a) => a.key === l.source) ? [{ g, l }] : [])),
  ),
);
const choice = ref("");
const url = computed(() => location.origin + "/?space=" + encodeURIComponent(props.project.id));
async function share() {
  try {
    await copyText(url.value);
    emit("notify", tr("Project link copied"));
  } catch (e) {
    emit("notify", String(e));
  }
}
async function download() {
  exporting.value = true;
  try {
    const missing = await snapshot(
      props.project.name,
      approved.value.filter((x) => selected.value.includes(rev(x.build))),
      props.project.id,
    );
    emit(
      "notify",
      missing ? tr("Snapshot downloaded. Missing previews") + " · " + missing : tr("Snapshot downloaded"),
    );
  } catch (e) {
    emit("notify", String(e));
  } finally {
    exporting.value = false;
  }
}
function link(revisionId: string) {
  const a = props.board.main.find((a) => a.versions.some((p) => rev(p) === revisionId));
  if (a) emit("action", { action: "link", asset: a.key, project: props.project.id, revisionId });
  choice.value = "";
}
</script>
<template>
  <section>
    <div class="sHead">
      <h2>{{ tr("Project access") }}</h2>
    </div>
    <div class="box details access-summary">
      <h3 class="grow">{{ tr("Studio sharing") }}</h3>
      <Badge
        label
        editable
        :access="groupAccess(board, { project: project.id })"
        :name="project.name"
        @edit="emit('visibility', { project: project.id })"
      />
      <p class="small">{{ tr("Folders and assets use this default unless they have their own settings.") }}</p>
    </div>
    <div class="box details sub">
      <h3>{{ tr("Live workspace link") }}</h3>
      <p class="small">
        {{
          tr(
            "For teammates who already have access to this Bluedraft server. The link opens the full app with their existing access.",
          )
        }}
      </p>
      <div class="row sub">
        <input
          class="grow"
          :value="url"
          readonly
          aria-label="Project link"
          @focus="($event.target as HTMLInputElement).select()"
        />
        <button class="hub-btn" @click="share"><Icon name="copy" />{{ tr("Copy link") }}</button>
      </div>
    </div>
    <div class="box details sub">
      <div class="between">
        <h3>{{ tr("Approved snapshot") }}</h3>
        <button class="hub-btn" :disabled="!selected.length || exporting" @click="download">
          <Icon name="download" />{{ exporting ? tr("Preparing…") : tr("Export HTML") }} · {{ selected.length }}
        </button>
      </div>
      <p class="small">
        {{
          tr(
            "A self-contained preview sheet for the selected approved versions. Excludes source files, project notes and live access.",
          )
        }}
      </p>
      <p v-if="!approved.length" class="sub small">{{ tr("Approve a model in Review to include its preview.") }}</p>
      <label v-for="{ a, build: p } in approved" :key="a.key" class="item">
        <input v-model="selected" type="checkbox" :value="rev(p)" /><img v-if="cover(p)" :src="cover(p)" alt="" />
        <strong class="grow">{{ title(a.build) }}</strong
        >{{ version(p) }}
      </label>
    </div>
  </section>
  <section>
    <div class="sHead">
      <h2>
        {{ tr("Dependencies") }} <span class="n">{{ incoming.length }}</span>
      </h2>
    </div>
    <p class="small">
      {{
        tr(
          "Link an existing build from another project. Updates require acceptance. A replaced file needs a saved iteration to stay accessible.",
        )
      }}
    </p>
    <div class="row sub">
      <select v-model="choice" class="grow" aria-label="Link an asset">
        <option value="">{{ tr("Choose a source asset") }}</option>
        <option v-for="{ a, p } in choices" :key="rev(p)" :value="rev(p)">
          {{ board.projects.get(a.project)?.name }} / {{ title(a.build) }} · {{ version(p) }}
        </option>
      </select>
      <button class="hub-btn" :disabled="!choice || busy" @click="link(choice)">
        <Icon name="link" />{{ tr("Link version") }}
      </button>
    </div>
    <div v-if="incoming.length" class="box sub">
      <div v-for="{ l, source, pinned, status } in incoming" :key="l.source" class="item row">
        <img v-if="pinned && cover(pinned)" :src="cover(pinned)" alt="" />
        <div class="grow">
          <h3>{{ l.title }} · {{ l.version }}</h3>
          <button v-if="source" class="link" @click="$emit('go', source.project)">
            {{ board.projects.get(source.project)?.name }}<Icon name="external-link" />
          </button>
          <p :class="{ orange: status !== 'Up to date' }">{{ tr(status) }}</p>
        </div>
        <button v-if="pinned" class="link" @click="$emit('inspect', pinned.id)">{{ tr("Inspect") }}</button>
        <button
          v-if="source && status !== 'Up to date'"
          class="hub-btn"
          :disabled="busy || source.build.pipeline?.active"
          @click="link(rev(source.build))"
        >
          {{ tr("Accept update") }} · {{ version(source.build) }}
        </button>
        <button
          class="link"
          :disabled="busy"
          @click="$emit('action', { action: 'unlink', project: project.id, asset: l.source })"
        >
          {{ tr("Unlink") }}
        </button>
      </div>
    </div>
  </section>
  <section v-if="outgoing.length">
    <div class="sHead">
      <h2>{{ tr("Used by") }}</h2>
    </div>
    <div class="box">
      <button v-for="{ g, l } in outgoing" :key="g.id + l.source" class="item" @click="$emit('go', g.id)">
        <span class="grow">{{ l.title }} · {{ l.version }}</span
        >{{ g.name }} <Icon name="chevron-right" />
      </button>
    </div>
  </section>
</template>
