<script setup lang="ts">
import { computed } from "vue";
import Icon from "./StudioIcon.vue";
import { tr } from "../i18n";
import { audiences, localRule, schedules, type Access } from "../utils/visibility";
const props = defineProps<{ access?: Access; label?: boolean; editable?: boolean; name?: string }>();
const emit = defineEmits<{ edit: [] }>();
const rule = computed<Access>(() => props.access || localRule);
const audience = computed(() => audiences[rule.value.visibility]);
const activity = computed(() => {
  const { receipt, paused } = rule.value;
  return receipt?.pending
    ? "pending"
    : paused || receipt?.error
      ? "error"
      : receipt?.last || rule.value.uploads
        ? "sent"
        : "";
});
const hint = computed(() => {
  const { receipt, visibility, source, mode, paused } = rule.value;
  const parts = [props.name, tr("Studio sharing"), tr(audience.value.label)];
  if (visibility !== "local") parts.push(tr(schedules[mode]));
  if (source && !source.asset) parts.push(source.folder || tr("Project default"));
  if (rule.value.uploads) parts.push(tr("Assets uploaded from Companion") + " · " + rule.value.uploads);
  if (receipt?.last) parts.push(tr("Last upload") + " · " + tr(audiences[receipt.last.visibility].label));
  if (receipt?.pending) parts.push(tr("Publishing…"));
  else if (receipt?.error || paused) parts.push(receipt?.error || tr("Automatic publishing paused"));
  return parts.filter(Boolean).join(" · ");
});
function click(event: Event) {
  if (!props.editable) return;
  event.stopPropagation();
  emit("edit");
}
</script>
<template>
  <component
    :is="editable ? 'button' : 'span'"
    :type="editable ? 'button' : undefined"
    :class="['visibility-badge', { labelled: label }]"
    :data-visibility="rule.visibility"
    :data-status="activity || undefined"
    :aria-label="hint"
    :title="hint"
    :aria-haspopup="editable ? 'dialog' : undefined"
    @click="click"
  >
    <Icon :name="audience.icon" :size="15" />
    <span v-if="label">{{ tr(audience.label) }}</span>
    <i v-if="activity" :class="activity" aria-hidden="true" />
  </component>
</template>
<style scoped>
.visibility-badge.visibility-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  position: relative;
  gap: 6px;
  box-sizing: border-box;
  color: var(--muted, var(--text-dim, #a5aebb));
  width: 23px;
  height: 23px;
  vertical-align: middle;
  border: 0;
  padding: 0;
  background: transparent;
  border-radius: 7px;
  font-size: 12px;
  line-height: 1.25;
  font-weight: 550;
}
.visibility-badge[data-visibility="private"] {
  color: var(--lilac, #a2b3ff);
}
.visibility-badge[data-visibility="unlisted"] {
  color: var(--orange, #ffc380);
}
.visibility-badge[data-visibility="public"] {
  color: var(--mint, #5ddeae);
}
.visibility-badge.labelled {
  width: auto;
  padding: 6px 9px;
  min-height: 30px;
  height: auto;
  background: color-mix(in srgb, currentColor 9%, transparent);
  white-space: nowrap;
}
button.visibility-badge {
  cursor: pointer;
  min-height: 29px;
  min-width: 29px;
}
button.visibility-badge.visibility-badge:hover {
  background: color-mix(in srgb, currentColor 17%, transparent);
  color: var(--txt, var(--text-main));
}
.visibility-badge > i {
  display: block;
  position: absolute;
  right: 2px;
  top: 3px;
  background: var(--mint, #53dda9);
  width: 6px;
  height: 6px;
  border-radius: 100%;
  box-shadow: 0 0 0 1px var(--tile, #181c24);
}
.visibility-badge > i.error {
  background: #ef885b;
}
.visibility-badge > i.pending {
  background: #79afff;
}
</style>
