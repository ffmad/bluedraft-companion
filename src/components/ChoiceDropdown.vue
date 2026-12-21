<template>
  <DropdownMenu
    listbox
    :label="label"
    :aria-description="current?.label"
    :title="current ? label + ' · ' + current.label : label"
    :disabled="disabled || !options.length"
    :align-end="alignEnd"
    :searchable="options.length > 12"
    v-bind="$attrs"
  >
    <template #trigger>
      <slot name="trigger">
        <StudioIcon v-if="icon" :name="icon" :size="17" />
        <span class="choice-value">{{ current?.label || label }}</span>
        <span v-if="current?.count != null" class="choice-count">{{ current.count }}</span>
      </slot>
      <StudioIcon class="choice-chevron" name="chevron-down" :size="15" />
    </template>
    <template #default="{ term }">
      <div v-if="heading" aria-hidden="true" class="choice-heading">{{ label }}</div>
      <button
        v-for="option in matchingOptions(options, term)"
        :key="option.value"
        type="button"
        role="option"
        tabindex="-1"
        :lang="option.lang"
        :translate="option.lang ? 'no' : undefined"
        :data-label="option.label"
        :aria-selected="option.value === modelValue"
        @click="$emit('update:modelValue', option.value)"
      >
        <img v-if="option.thumb" :src="option.thumb" class="choice-thumb" loading="lazy" alt="" width="52" height="40" style="object-fit:cover;border-radius:8px;flex:none"/>
        <span v-if="option.code" aria-hidden="true" class="choice-code">{{ option.code }}</span>
        <StudioIcon v-else-if="option.icon" :name="option.icon" :size="17" />
        <span class="choice-label">{{ option.label }}<small v-if="option.detail" style="display:block;margin-top:3px;font-weight:450;color:var(--text-muted)">{{option.detail}}</small></span>
        <span v-if="option.count != null" class="choice-count">{{ option.count }}</span>
        <StudioIcon class="choice-check" name="check" :size="17" :stroke-width="2.35" />
      </button>
      <div class="choice-empty" v-if="term" role="status">{{ tr("No matches") }}</div>
    </template>
  </DropdownMenu>
</template>
<script setup lang="ts" generic="T extends string">
import { matchingOptions } from "../utils/dropdown";
import { tr } from "../i18n";
import { computed } from "vue";
import DropdownMenu from "./DropdownMenu.vue";
import StudioIcon from "./StudioIcon.vue";
defineOptions({ inheritAttrs: false });
const props = defineProps<{
  label: string;
  modelValue: T;
  options: ReadonlyArray<{ value: T; label: string; thumb?:string; detail?:string; lang?: string; code?: string; icon?: string; count?: number }>;
  alignEnd?: boolean;
  disabled?: boolean;
  icon?: string;
  heading?: boolean;
}>();
defineEmits<{ "update:modelValue": [value: T] }>();
const current = computed(() => props.options.find((o) => o.value === props.modelValue));
</script>
