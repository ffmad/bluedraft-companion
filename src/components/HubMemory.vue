<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
const PhotoDesk=defineAsyncComponent(()=>import("../brain/PhotoDesk.vue"));
const PartMemoryCard=defineAsyncComponent(()=>import("../brain/PartMemoryCard.vue"));
const photos=ref(false);
import Icon from "./StudioIcon.vue";
import { type Board, type SpaceProject, title } from "../utils/projectSpace";
import { copyText } from "../utils/projectShare";
import { tr } from "../i18n";

const props = defineProps<{ board: Board; project: SpaceProject; busy: boolean; revision: number }>();
const emit = defineEmits<{
  action: [data: Record<string, unknown>];
  notify: [message: string];
  review: [key: string];
  inspect: [id: string];
}>();
const p = props.project;
const owner = ref(p.owner || ""),
  budget = ref(p.budget || ""),
  instructions = ref(p.instructions || "");
const form = computed(() => ({ owner: owner.value, budget: budget.value, instructions: instructions.value }));
function fields(project: SpaceProject) {
  return { owner: project.owner || "", budget: project.budget || "", instructions: project.instructions || "" };
}
const initial = ref(fields(p));
const stale = computed(() => JSON.stringify(fields(props.project)) !== JSON.stringify(initial.value));
const dirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(initial.value));
function reset() {
  initial.value = fields(props.project);
  owner.value = initial.value.owner;
  budget.value = initial.value.budget;
  instructions.value = initial.value.instructions;
}
watch(
  () => props.project,
  () => {
    if (!dirty.value || JSON.stringify(fields(props.project)) === JSON.stringify(form.value)) reset();
  },
);
const active = computed(() => props.board.runs.filter((r) => r.a.project === p.id && r.build.pipeline?.active));
const decisions = computed(() =>
  props.project.assets.flatMap((a) => a.decisions.map((d) => ({ a, d }))).sort((a, b) => b.d.at - a.d.at),
);
const brief = ref("");
const key = ref(""),
  person = ref(""),
  task = ref("");
const jobs = computed(() => props.project.assets.filter((a) => a.assignment));
const primaryScope = computed(() => {
  const ws = props.project.assets
    .map((a) => a.build.workspace)
    .find((w) => w && w !== "global" && w !== "all");
  if (ws) return ws;
  return props.project.id.startsWith("ws-") ? props.project.id.slice(3) : "live";
});
function assign() {
  emit("action", { action: "assign", asset: key.value, owner: person.value, task: task.value, project: p.id });
}
watch(key, () => {
  const job = jobs.value.find((a) => a.key === key.value)?.assignment;
  person.value = job?.owner || "";
  task.value = job?.task || "";
});
watch(
  () => [props.revision, props.board],
  () => (brief.value = ""),
);
async function copy() {
  try {
    const response = await fetch("/api/project-space?brief=" + encodeURIComponent(p.id));
    if (!response.ok) throw new Error("Cannot load project brief");
    brief.value = JSON.stringify(await response.json(), null, 2);
    await copyText(brief.value);
    emit("notify", tr("Agent brief copied"));
  } catch (e) {
    emit("notify", String(e));
  }
}
</script>
<template>
  <section>
    <div class="sHead">
      <h2>{{ tr("Workspace memory") }}</h2>
      <button class="hub-btn" :disabled="dirty || busy" @click="copy">
        <Icon name="copy" />{{ tr("Copy agent brief") }}
      </button>
    </div>
    <button class="hub-btn" type="button" :aria-expanded="photos" @click="photos=!photos">
      <Icon name="photo-match"/>{{tr(photos?"Close photo search":"Search project photos")}}
    </button>
    <PhotoDesk v-if="photos" :key="project.id" :space-project="project.id" :scopes="project.assets.map(a=>a.build.workspace || 'live')"/>
    <p class="small">
      {{
        tr(
          "Agents can read this project’s brief, active work, review history and pinned dependencies through Design Brain.",
        )
      }}
    </p>
    <form class="box details sub" @submit.prevent="$emit('action', { action: 'edit', project: p.id, ...form })">
      <div class="pair">
        <label class="lab"
          >{{ tr("Coordinator") }}<input v-model="owner" maxlength="120" :placeholder="tr('Person or agent')"
        /></label>
        <label class="lab"
          >{{ tr("Budgets and quality targets")
          }}<input v-model="budget" maxlength="500" :placeholder="tr('Time, triangle count, fidelity…')"
        /></label>
      </div>
      <label class="lab"
        >{{ tr("Instructions and references")
        }}<textarea
          v-model="instructions"
          rows="6"
          maxlength="6000"
          :placeholder="tr('Record decisions, references, recurring defects and constraints for future work.')"
        />
      </label>
      <div class="between sub">
        <code>brain_project_brief({ project_id: "{{ p.id }}" })</code>
        <button class="hub-btn primary" :disabled="!dirty || stale || busy">{{ tr("Save memory") }}</button>
      </div>
      <p v-if="stale" class="orange sub">
        {{ tr("The saved brief changed while you were editing.") }}
        <button class="link" type="button" @click="reset">{{ tr("Reload saved brief") }}</button>
      </p>
    </form>
    <details v-if="brief" class="sub">
      <summary>{{ tr("View brief") }}</summary>
      <pre>{{ brief }}</pre>
    </details>
  </section>
  <section>
    <PartMemoryCard
      :scope="primaryScope"
      :space-project="project.id"
      :revision="revision"
      @notify="emit('notify', $event)"
    />
  </section>
  <section>
    <div class="sHead">
      <h2>
        {{ tr("Assignments") }}
        <span class="n">{{ jobs.filter((a) => a.assignment?.done).length }} / {{ jobs.length }}</span>
      </h2>
    </div>
    <p class="small">
      {{
        tr(
          "Record ownership and next steps for agents and collaborators. Assignments are included in the brief and do not start a run.",
        )
      }}
    </p>
    <div v-if="jobs.length" class="box sub">
      <div v-for="a in jobs" :key="a.key" class="item row">
        <button class="grow file" @click="key = a.key">
          <div>
            <strong>{{ title(a.build) }} · {{ a.assignment?.owner }}</strong>
            <p>{{ a.assignment?.task }}</p>
          </div>
        </button>
        <button
          class="hub-btn"
          :disabled="busy"
          @click="$emit('action', { action: 'assign', ...a.assignment, asset: a.key, done: !a.assignment?.done })"
        >
          <Icon :name="a.assignment?.done ? 'refresh' : 'check'" />{{
            tr(a.assignment?.done ? "Reopen" : "Complete")
          }}
        </button>
        <button
          class="glyphBtn"
          :disabled="busy"
          :aria-label="tr('Clear assignment')"
          @click="$emit('action', { action: 'assign', asset: a.key, project: p.id, clear: true })"
        >
          <Icon name="x" />
        </button>
      </div>
    </div>
    <form class="row sub" @submit.prevent="assign">
      <select class="grow" v-model="key" required aria-label="Assignment">
        <option value="">{{ tr("Choose an asset") }}</option>
        <option v-for="a in project.assets" :key="a.key" :value="a.key">{{ title(a.build) }}</option>
      </select>
      <input class="grow" required v-model="person" maxlength="120" :placeholder="tr('Person or agent')" />
      <input class="grow" required v-model="task" maxlength="500" :placeholder="tr('Next step')" />
      <button class="hub-btn" :disabled="busy || !key || !person.trim() || !task.trim()">{{ tr("Assign") }}</button>
    </form>
  </section>
  <section v-if="active.length">
    <div class="sHead">
      <h2>{{ tr("Working now") }}</h2>
    </div>
    <div class="box">
      <button v-for="{ build } in active" :key="build.id" class="item" @click="$emit('inspect', build.id)">
        <Icon name="activity" />{{ build.pipeline?.producer || tr("Unassigned")
        }}<span class="grow">{{ title(build) }}</span
        >{{ build.pipeline?.task || build.pipeline?.phase }}
      </button>
    </div>
  </section>
  <section>
    <div class="sHead">
      <h2>{{ tr("Decision history") }}</h2>
    </div>
    <div class="box">
      <p v-if="!decisions.length" class="empty">{{ tr("Review decisions and notes will appear here.") }}</p>
      <button v-for="{ a, d } in decisions" :key="a.key + d.at" class="item" @click="$emit('review', a.key)">
        <div class="grow">
          <h3>{{ title(a.build) }} · {{ tr(d.verdict) }}</h3>
          <p>{{ d.note }}</p>
        </div>
        <div class="tiny">{{ d.actor }}<br />{{ new Date(d.at).toLocaleString() }}</div>
      </button>
    </div>
  </section>
</template>
