<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import Icon from "./StudioIcon.vue";
import { tr } from "../i18n";
import { title, cover, version, elapsed, elapsedHuman, status, progress, failed, timeOf, type Board } from "../utils/projectSpace";
const props = defineProps<{ board: Board; scope?: string; overview?: boolean }>();
defineEmits<{ inspect: [id: string]; all: []; review: [key: string] }>();
const now = ref(Date.now());
let clock: number;
onMounted(() => {
  clock = window.setInterval(() => (now.value = Date.now()), 1000);
});
onUnmounted(() => clearInterval(clock));
const runs = computed(() => props.board.runs.filter((r) => !props.scope || r.a.project === props.scope));
const active = computed(() =>
  runs.value.filter((r) => r.build.pipeline?.active).map((r) => ({ ...r, meter: progress(r.build) })),
);
const history = computed(() =>
  runs.value.filter((r) => !r.build.pipeline?.active).slice(0, props.overview ? 3 : undefined),
);
const fmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
</script>

<template>
  <section>
    <div class="sHead">
      <h2>
        <i v-if="active.length" class="live" />{{
          tr(active.length ? "Running now" : overview ? "Recent activity" : "Running now")
        }}
        <span v-if="active.length || !overview" class="n">{{ active.length }}</span>
      </h2>
      <button v-if="overview" class="link" @click="$emit('all')">
        {{ tr("All activity") }}<Icon name="chevron-right" />
      </button>
    </div>
    <div v-if="active.length" class="runbox">
      <button v-for="{ a, build: p, meter } in active" :key="p.id" class="run" @click="$emit('inspect', p.id)">
        <img v-if="cover(p)" :src="cover(p)" alt="" /><span v-else class="noimage"><Icon name="cube" /></span>
        <div class="name">
          <h3 class="trim">{{ title(p) }}</h3>
          <p class="small trim">
            {{ board.projects.get(a.project)?.name }} · {{ p.pipeline?.producer || version(p) }}
          </p>
        </div>
        <div class="progress">
          <div class="between">
            <span class="trim" :title="p.pipeline?.message">{{ meter.stage }}</span>
            <span class="num">{{ meter.label }}</span>
          </div>
          <span
            v-if="p.pipeline?.progress && meter.fraction != null"
            class="bar live"
            role="progressbar"
            :aria-label="meter.stage"
            :aria-valuenow="Math.round(meter.fraction * 100)"
          >
            <i :style="{ width: meter.fraction * 100 + '%' }" />
          </span>
          <span
            v-else-if="p.pipeline?.stages?.length"
            class="stage-bar"
            role="progressbar"
            :aria-label="meter.stage"
            :aria-valuenow="p.pipeline.currentStage || 1"
            :aria-valuemax="p.pipeline.stages.length"
          >
            <i
              v-for="s in p.pipeline.stages"
              :key="s.id"
              :class="[s.state, { current: s.id === p.pipeline.currentStage && p.pipeline.active }]"
              :title="tr(s.label)"
            />
          </span>
          <span
            v-else-if="meter.fraction != null"
            class="bar"
            role="progressbar"
            :aria-label="meter.stage"
            :aria-valuenow="Math.round(meter.fraction * 100)"
          >
            <i :style="{ width: meter.fraction * 100 + '%' }" />
          </span>
          <p v-if="p.pipeline?.message && p.pipeline.message !== meter.stage" class="tiny trim run-msg" :title="p.pipeline.message">
            {{ p.pipeline.message }}
          </p>
          <small v-if="status(p, now) === 'No heartbeat'" class="orange"
            >{{ tr("No heartbeat") }} ·
            {{ p.pipeline?.updatedAt ? fmt.format(new Date(p.pipeline.updatedAt)) : "" }}</small
          >
        </div>
        <span class="time">{{ elapsed(p, now) }}</span
        ><span class="hub-btn">{{ tr("Inspect") }} <Icon name="external-link" /></span>
      </button>
    </div>
    <div v-else-if="!overview || !history.length" class="empty box">{{ tr("No active builds") }}</div>
    <template v-if="history.length && (!overview || !active.length)">
      <div v-if="!overview" class="sHead section">
        <h2>{{ tr("Build history") }}</h2>
      </div>
      <div class="box">
        <button v-for="{ a, build: p } in history" :key="p.id" class="item" @click="$emit('inspect', p.id)">
          <img v-if="cover(p)" :src="cover(p)" loading="lazy" alt="" /><span v-else class="noimage"
            ><Icon name="cube"
          /></span>
          <div class="grow">
            <h3 class="trim">{{ title(p) }}</h3>
            <p class="trim">
              {{
                [board.projects.get(a.project)?.name, p.pipeline?.producer, elapsedHuman(p, now)]
                  .filter(Boolean)
                  .join(" · ")
              }}
            </p>
          </div>
          <span class="end dim small">{{ timeOf(p) ? fmt.format(timeOf(p)) : "" }}</span>
          <span class="pill" :class="failed(p) ? 'orange' : status(p, now) === 'Completed' ? 'mint' : ''">{{
            tr(status(p, now))
          }}</span
          ><Icon name="chevron-right" />
        </button>
      </div>
    </template>
  </section>
</template>
