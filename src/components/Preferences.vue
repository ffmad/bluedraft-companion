<template>
  <div class="preferences">
    <ChoiceDropdown
      class="language-picker"
      :label="tr('Language')"
      :model-value="locale"
      :options="languages"
      heading
      align-end
      @update:model-value="setLanguage"
    >
      <template #trigger>
        <svg
          viewBox="0 0 24 24"
          width="19"
          height="19"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <path d="M3 12h18" />
        </svg>
        <span :lang="locale" translate="no">{{ shortCode(locale) }}</span>
      </template>
    </ChoiceDropdown>
    <button
      type="button"
      class="icon-action"
      :title="tr(theme === 'dark' ? 'Light theme' : 'Dark theme')"
      @click="$emit('toggle')"
    >
      <StudioIcon :name="theme === 'dark' ? 'sun' : 'moon'" :size="19" />
    </button>
  </div>
</template>
<script setup lang="ts">
import ChoiceDropdown from "./ChoiceDropdown.vue";
import StudioIcon from "./StudioIcon.vue";
import { languageNames, locale, setLanguage, tr, type Language } from "../i18n";
const shortCode = (id: Language) =>
  id === "zh-Hans" ? "简" : id === "zh-Hant" ? "繁" : id.split("-")[0].toUpperCase();
const languages = (Object.keys(languageNames) as Language[]).map((value) => ({
  value,
  label: languageNames[value],
  lang: value,
  code: shortCode(value),
}));
defineProps<{ theme: "light" | "dark" }>();
defineEmits<{ toggle: [] }>();
</script>
