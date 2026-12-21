<template>
  <section v-if="verdicts" class="verdict-strip" :class="{ compact }" aria-label="Production verdicts">
    <div class="verdict-pills">
      <button
        type="button"
        class="verdict-pill"
        :class="technicalTone"
        :aria-expanded="hasDetails ? expanded : undefined"
        @click="hasDetails && (expanded = !expanded)"
      >
        <span class="vp-label">Technical</span>
        <strong class="vp-value">{{ technicalPassedSafe ? "PASS" : "FAIL" }}</strong>
      </button>

      <button
        type="button"
        class="verdict-pill"
        :class="visualTone"
        :aria-expanded="hasDetails ? expanded : undefined"
        @click="hasDetails && (expanded = !expanded)"
      >
        <span class="vp-label">Visual</span>
        <strong class="vp-value">{{ visualLabel }}</strong>
      </button>

      <button
        type="button"
        class="verdict-pill"
        :class="releaseTone"
        :aria-expanded="hasDetails ? expanded : undefined"
        @click="hasDetails && (expanded = !expanded)"
      >
        <span class="vp-label">Release</span>
        <strong class="vp-value">{{ releaseLabel }}</strong>
      </button>

      <button
        v-if="hasDetails"
        type="button"
        class="verdict-toggle"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? "Hide details" : `${detailCount} detail${detailCount === 1 ? "" : "s"}` }}
      </button>
    </div>

    <div v-if="expanded && hasDetails" class="verdict-details">
      <div v-if="verdicts.technical.blockers.length" class="vd-group fail">
        <div class="vd-head">Technical blockers ({{ verdicts.technical.blockers.length }})</div>
        <ul>
          <li v-for="(item, idx) in verdicts.technical.blockers" :key="'tb-' + idx">{{ item }}</li>
        </ul>
      </div>

      <div v-if="verdicts.visual.blockers.length" class="vd-group fail">
        <div class="vd-head">Visual blockers ({{ verdicts.visual.blockers.length }})</div>
        <ul>
          <li v-for="(item, idx) in verdicts.visual.blockers" :key="'vb-' + idx">{{ item }}</li>
        </ul>
      </div>

      <div v-if="verdicts.visual.uncertain.length" class="vd-group warn">
        <div class="vd-head">Visual uncertain / stale ({{ verdicts.visual.uncertain.length }})</div>
        <ul>
          <li v-for="(item, idx) in verdicts.visual.uncertain" :key="'vu-' + idx">{{ item }}</li>
        </ul>
      </div>

      <div v-if="verdicts.visual.status === 'skipped' && verdicts.visual.skipReason" class="vd-group muted">
        <div class="vd-head">Visual QA skipped ({{ verdicts.visual.review }})</div>
        <p>{{ verdicts.visual.skipReason }}</p>
      </div>

      <div v-if="!verdicts.release.ready && extraReleaseReasons.length" class="vd-group" :class="releaseTone">
        <div class="vd-head">Release gate ({{ releaseLabel }})</div>
        <ul>
          <li v-for="(item, idx) in extraReleaseReasons" :key="'rr-' + idx">{{ item }}</li>
        </ul>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ProduceVerdicts } from "../types";

const props = defineProps<{
  verdicts: ProduceVerdicts | null | undefined;
  compact?: boolean;
  defaultOpen?: boolean;
}>();

const expanded = ref(Boolean(props.defaultOpen));
watch(
  () =>
    props.verdicts
      ? `${props.verdicts.technical.status}|${props.verdicts.visual.status}|${props.verdicts.release.status}|${props.verdicts.technical.blockers.length}|${props.verdicts.visual.blockers.length}`
      : "",
  (next, prev) => {
    if (next !== prev) expanded.value = Boolean(props.defaultOpen);
  },
);

const technicalPassedSafe = computed(
  () => Boolean(props.verdicts?.technical.passed && !props.verdicts?.technical.blockers.length),
);

const visualFailedSafe = computed(() =>
  Boolean(
    props.verdicts &&
      (props.verdicts.visual.status === "failed" ||
        props.verdicts.visual.state === "failed" ||
        props.verdicts.visual.blockers.length > 0),
  ),
);

const visualPassedSafe = computed(() =>
  Boolean(
    props.verdicts &&
      technicalPassedSafe.value &&
      !visualFailedSafe.value &&
      props.verdicts.visual.status === "passed" &&
      props.verdicts.visual.passed &&
      !props.verdicts.visual.uncertain.length,
  ),
);

const releaseReadySafe = computed(() =>
  Boolean(
    props.verdicts &&
      !props.verdicts.stale &&
      technicalPassedSafe.value &&
      visualPassedSafe.value &&
      props.verdicts.release.ready &&
      props.verdicts.release.status === "ready",
  ),
);

const releaseBlockedSafe = computed(() =>
  Boolean(
    props.verdicts &&
      (!technicalPassedSafe.value || visualFailedSafe.value || props.verdicts.release.status === "blocked"),
  ),
);

const technicalTone = computed(() => (technicalPassedSafe.value ? "pass" : "fail"));

const visualTone = computed(() => {
  if (visualFailedSafe.value) return "fail";
  if (visualPassedSafe.value) return "pass";
  const s = props.verdicts?.visual.status;
  if (s === "uncertain" || (props.verdicts?.visual.uncertain.length ?? 0) > 0) return "warn";
  return "muted";
});

const releaseTone = computed(() => {
  if (releaseReadySafe.value) return "pass";
  if (releaseBlockedSafe.value) return "fail";
  return "warn";
});

const visualLabel = computed(() => {
  if (visualFailedSafe.value) return "FAILED";
  if (visualPassedSafe.value) return "PASSED";
  const s = props.verdicts?.visual.status || "pending";
  return s === "passed" ? "PENDING" : s.toUpperCase();
});

const releaseLabel = computed(() => {
  if (releaseBlockedSafe.value) return "BLOCKED";
  if (props.verdicts?.stale) return "STALE";
  if (releaseReadySafe.value) return "READY";
  return "NEEDS REVIEW";
});

const extraReleaseReasons = computed(() => {
  if (!props.verdicts) return [];
  const shown = new Set([
    ...props.verdicts.technical.blockers,
    ...props.verdicts.visual.blockers,
    ...props.verdicts.visual.uncertain,
    ...(props.verdicts.visual.status === "skipped" && props.verdicts.visual.skipReason
      ? [props.verdicts.visual.skipReason]
      : []),
  ]);
  return props.verdicts.release.reasons.filter((r) => !shown.has(r));
});

const detailCount = computed(() => {
  if (!props.verdicts) return 0;
  return (
    props.verdicts.technical.blockers.length +
    props.verdicts.visual.blockers.length +
    props.verdicts.visual.uncertain.length +
    (props.verdicts.visual.status === "skipped" && props.verdicts.visual.skipReason ? 1 : 0) +
    (!props.verdicts.release.ready ? extraReleaseReasons.value.length : 0)
  );
});

const hasDetails = computed(() => detailCount.value > 0);
</script>

<style scoped>
.verdict-strip {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-card);
}
.verdict-strip.compact {
  padding: 8px 10px;
}
.verdict-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.verdict-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  font-size: 11px;
  line-height: 1.2;
  cursor: pointer;
}
.verdict-pill .vp-label {
  color: var(--text-muted);
  font-weight: 500;
}
.verdict-pill .vp-value {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.03em;
}
.verdict-pill.pass {
  background: var(--green-soft);
  border-color: color-mix(in srgb, var(--green) 42%, transparent);
}
.verdict-pill.pass .vp-value {
  color: var(--green);
}
.verdict-pill.fail {
  background: var(--red-soft);
  border-color: color-mix(in srgb, var(--red) 45%, transparent);
}
.verdict-pill.fail .vp-value {
  color: var(--red);
}
.verdict-pill.warn {
  background: var(--amber-soft);
  border-color: color-mix(in srgb, var(--amber) 45%, transparent);
}
.verdict-pill.warn .vp-value {
  color: var(--amber);
}
.verdict-pill.muted {
  background: var(--bg-card);
  border-color: var(--border-subtle);
}
.verdict-pill.muted .vp-value {
  color: var(--text-muted);
}
.verdict-toggle {
  margin-left: auto;
  background: transparent;
  border: none;
  color: var(--cyan);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 6px;
}
.verdict-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
  font-size: 12px;
}
.vd-group {
  padding: 8px 10px;
  border-radius: var(--radius-ctrl);
  background: var(--bg-card);
  border-left: 3px solid var(--border-subtle);
}
.vd-group.fail {
  border-left-color: var(--red);
}
.vd-group.warn {
  border-left-color: var(--amber);
}
.vd-group.muted {
  border-left-color: var(--text-dim);
}
.vd-head {
  font-weight: 700;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
  margin-bottom: 4px;
}
.vd-group ul {
  margin: 0;
  padding-left: 16px;
  color: var(--text-main);
}
.vd-group p {
  margin: 0;
  color: var(--text-main);
}
</style>
