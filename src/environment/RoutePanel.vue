<script setup lang="ts">
import { shallowRef, watch } from "vue";
import type { RouteCheck } from "./inspection.ts";
import type { Stats, Viewport } from "./viewport.ts";
import Icon from "../components/StudioIcon.vue";
const props = defineProps<{ stats: Stats; view: Viewport }>();
const emit = defineEmits<{ visit: [at: number] }>();
const report = shallowRef<RouteCheck>();
watch(
  () => [props.stats.revision, props.stats.moving, props.stats.ready] as const,
  ([, moving, ready]) => {
    report.value = ready && !moving ? props.view.journey.inspect() : undefined;
  },
  { immediate: true },
);
function fraction(at: number) {
  return (100 * (at - props.stats.start)) / Math.max(0.01, props.stats.end - props.stats.start) + "%";
}
const distance = (at: number) => Math.max(0, at - props.stats.start).toFixed(1) + " m";
</script>
<template>
  <section v-if="report" class="trip-report" :data-clear="report.clear" aria-live="polite">
    <div class="check-title">
      <strong>{{ report.path }}</strong>
      <span :class="{ failed: !report.clear }">{{ report.clear ? "Route clear" : "Blocked" }}</span>
    </div>
    <div class="check-track" aria-hidden="true">
      <i
        v-for="b of report.blocked"
        :key="b.from"
        :style="{ left: fraction(b.from), right: 'calc(100% - ' + fraction(b.to) + ')' }"
      />
      <b :style="{ left: fraction(stats.at) }" />
    </div>
    <div class="pair">
      <small>0 m</small><small>{{ (100 * report.maxGrade).toFixed(1) }}% max grade</small
      ><small>{{ distance(report.to) }}</small>
    </div>
    <button
      class="first-stop"
      v-if="!report.clear"
      @click="emit('visit', Math.max(report.from, report.blocked[0].from - 0.7))"
    >
      <span
        >First stop · {{ distance(report.blocked[0].from) }}<strong>{{ report.blocked[0].label }}</strong></span
      >
      <Icon name="arrow-right" :size="16" />
    </button>
    <button v-if="stats.aperture !== null" class="switch" @click="view.door(undefined, stats.aperture < 0.99)">
      {{ stats.aperture >= 0.99 ? "Close passage" : "Open passage" }}
    </button>
    <template v-if="report.near.length">
      <h4>Closest gaps</h4>
      <button
        v-for="r of report.near"
        :key="r.label"
        @click="emit('visit', r.at)"
        :title="'Inspect ' + r.label + ' at ' + distance(r.at)"
      >
        <span
          >{{ r.label }}<small>at {{ distance(r.at) }}</small></span
        >
        <span class="gap" :class="{ failed: r.gap < report.buffer }">{{
          r.gap < report.buffer ? "Blocked" : r.gap.toFixed(2) + " m"
        }}</span>
      </button>
    </template>
    <p class="tip">
      {{ report.samples.toLocaleString() }} samples · model bounds and ground. Excludes scattered vegetation and
      rocks. Select a row to drive to that point.
    </p>
  </section>
  <p v-else class="tip">{{ stats.moving ? "Waiting for motion to finish…" : "Waiting for all models…" }}</p>
</template>
<style scoped>
.trip-report {
  padding: 2px 6px 6px;
}
.trip-report .check-title,
.trip-report button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}
.trip-report .check-title {
  margin: 5px 0 14px;
  font-size: 14px;
}
.trip-report .check-title strong,
.trip-report button span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.trip-report button {
  margin-top: 4px;
  padding: 8px 10px;
}
.trip-report button small,
.trip-report button strong {
  display: block;
  font-size: 11px;
}
.trip-report .first-stop {
  background: #fa8b6e21;
  color: #ffc196;
  font-weight: 400;
}
.trip-report .first-stop strong {
  font-size: 14px;
}
.trip-report .switch {
  justify-content: center;
}
.trip-report .gap,
.check-title span {
  color: var(--mint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-size: 12px;
}
.trip-report .failed {
  color: #ffba95;
}
.check-track {
  position: relative;
  height: 7px;
  background: var(--mint);
  border-radius: 4px;
  margin-bottom: 5px;
}
.check-track i {
  position: absolute;
  inset: 0;
  background: #ff845c;
  min-width: 3px;
}
.check-track b {
  position: absolute;
  top: -4px;
  width: 4px;
  margin-left: -2px;
  height: 15px;
  background: #fff;
  border: 1px solid #1a2932;
  border-radius: 5px;
}
.trip-report h4 {
  font-size: 12px;
  font-weight: 550;
  margin: 13px 0 6px;
}
.trip-report .tip {
  padding-top: 12px;
}
</style>
