<template>
  <details v-if="report?.attempts" class="repair-history" :open="report.open > 0">
    <summary>
      <strong>{{ tr("Repair history") }}</strong>
      <span>{{ report.attempts }} {{ tr(report.attempts === 1 ? "attempt" : "attempts") }} · {{ report.open }} {{ tr("open") }}</span>
    </summary>
    <p class="context">{{ tr("Latest build checks for this version and its verified parents. Visual approval is separate.") }}</p>
    <div v-for="step in report.next" :key="step.id ?? step.check" class="next">
      <strong>{{ step.check }}</strong>
      <div v-if="step.change" class="change">
        {{ step.change.key }} &nbsp;{{ step.change.from }} → {{ step.change.to }}
        <span v-if="step.count && step.count > 1"> · {{ step.count }} {{ tr("ineffective edits") }}</span>
      </div>
      {{ tr(step.reason) }}
    </div>
    <ol reversed>
      <li v-for="attempt in report.history.slice().reverse()" :key="attempt.id">
        <span v-if="attempt.number">v{{ attempt.number }} · </span>{{ tr(attempt.phase) }} ·
        <b>{{ tr(attempt.decision) }}</b>
        <span v-if="attempt.elapsedMs != null"> · {{ (attempt.elapsedMs/1000).toFixed(2) }} s</span>
        <div v-if="attempt.sameOutput">{{ tr("Previously exported mesh file") }}</div>
        <div v-if="attempt.evidenceMissing">{{ tr("Incomplete evidence") }}</div>
        <div v-for="edit in attempt.changed" :key="edit.key" class="change">{{ edit.key }} &nbsp;{{ edit.from }} → {{ edit.to }}</div>
        <div v-for="item in attempt.effects" :key="item.id">
          {{ item.check }} · {{ tr(item.effect) }}
          <span v-if="item.after != null">{{ item.before != null ? item.before + ' → ' : '' }}{{ item.after }} {{ item.unit }}</span>
        </div>
      </li>
    </ol>
  </details>
  <p v-else-if="unavailable" class="context">{{ tr("Repair history is unavailable. Recheck this version locally.") }}</p>
</template>

<script setup lang="ts">
import { inject, ref, watch } from "vue";
import type { ProjectManifest } from "../types";
import { tr } from "../i18n";

type Change = {key: string; from: number; to: number};
interface Report {
  open: number;
  attempts: number;
  next: {id?: string; check: string; reason: string; change?: Change; count?: number}[];
  history: {
    id: string; number: number | null; phase: string; decision: string; elapsedMs: number | null;
    sameOutput: boolean; evidenceMissing: boolean; changed: Change[];
    effects: {id: string; check: string; effect: string; before?: number; after?: number; unit?: string}[];
  }[];
}
const props = defineProps<{project: ProjectManifest}>();
const sync = inject("bluedraft.repairSync", ref(0));
const report = ref<Report>();
const unavailable = ref(false);
watch(() => [sync.value, props.project.id, props.project.workspace, props.project.pipeline?.runId,
  props.project.pipeline?.updatedAt, props.project.pipeline?.events?.length, props.project.archived],
  async (_, __, cleanup) => {
    report.value = undefined;
    unavailable.value = false;
    const p = props.project;
    if (!p.pipeline?.hasRecordedHistory || p.archived ||
        !["localhost","127.0.0.1","[::1]"].includes(location.hostname)) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    try {
      const response = await fetch("/api/projects/" + encodeURIComponent(p.id) +
        "/advisor?scope=" + encodeURIComponent(p.workspace), {signal: controller.signal, cache:"no-store"});
      if (response.status === 403) return;
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!controller.signal.aborted) report.value = data;
    } catch {
      if (!controller.signal.aborted) unavailable.value = true;
    }
  }, {immediate:true});
</script>

<style scoped>
.repair-history { margin: 0 0 12px; border: 1px solid #8295ac4d; border-radius: 9px; padding: 10px 12px; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
summary { cursor: pointer; }
summary span { margin-left: 8px; opacity: .78; }
.context { opacity: .75; font-size: 12px; line-height: 1.5; }
.next { padding: 8px 10px; border-left: 2px solid #de9c45; margin: 6px 0; background: #de9c4512; }
.next strong { display: block; }
.change { font-family: ui-monospace, monospace; font-variant-numeric: tabular-nums; }
ol { margin: 10px 0 0; padding-left: 22px; }
li { padding: 6px 0; border-top: 1px solid #8295ac30; }
li div { opacity: .85; }
</style>
