<template>
  <aside class="inspector-dock" :class="{ folded: !open }" :aria-label="tr('Inspector')">
    <div class="dock-strip">
      <nav :aria-label="tr('Inspector')">
        <button
          v-for="item in sections"
          :key="item.key"
          type="button"
          :title="tr(item.hint)"
          :aria-label="tr(item.label)"
          :aria-controls="id"
          :aria-pressed="open && current === item.key"
          @click="$emit('choose', item.key)"
        >
          <StudioIcon :name="item.icon" :size="17" /><span>{{ tr(item.label) }}</span>
        </button>
      </nav>
      <button
        ref="toggle"
        type="button"
        class="dock-toggle"
        :title="toggleLabel"
        :aria-label="toggleLabel"
        :aria-controls="id"
        :aria-expanded="open"
        @click="$emit('toggle')"
      >
        <StudioIcon class="dock-symbol" name="sidebar" :size="18" />
        <StudioIcon class="dock-chevron" :name="open ? 'chevron-right' : 'chevron-left'" :size="16" />
      </button>
    </div>
    <div :id="id" v-show="open" class="dock-content" @keydown.esc="dismiss">
      <slot />
    </div>
  </aside>
</template>
<script setup lang="ts">
import { computed, ref, useId } from "vue";
import StudioIcon from "./StudioIcon.vue";
import { tr } from "../i18n";
import type { PanelSection } from "../utils/workbench";
const props = defineProps<{ open: boolean; current: PanelSection }>();
const emit = defineEmits<{ choose: [section: PanelSection]; toggle: [] }>();
const id = useId();
const toggle = ref<HTMLButtonElement>();
const sections = [
  { key: "details", label: "Details", hint: "Details", icon: "sliders" },
  { key: "brain", label: "Brain", hint: "Design Brain", icon: "brain" },
  { key: "doctor", label: "Tools", hint: "Tools & export", icon: "wrench" },
] as const;
const toggleLabel = computed(() => tr(props.open ? "Collapse inspector" : "Expand inspector"));
function dismiss(event: KeyboardEvent) {
  if (event.defaultPrevented || (event.target as Element)?.closest("input,textarea,[contenteditable]")) return;
  event.stopPropagation();
  emit("toggle");
  toggle.value?.focus();
}
</script>
<style scoped>
.inspector-dock {
  flex: 0 0 clamp(366px, 28vw, 476px);
  container: dock / inline-size;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  z-index: 15;
}
.dock-strip,
nav,
button {
  display: flex;
  align-items: center;
}
.dock-strip {
  flex: none;
  padding: 6px 8px;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle);
}
nav {
  flex: 1;
  min-width: 0;
  gap: 2px;
}
button {
  min-height: 40px;
  gap: 6px;
  padding: 4px 7px;
  justify-content: center;
  font-size: 14px;
  font-weight: 560;
  color: var(--text-muted);
  border-radius: 8px;
  background: transparent;
  border: 0;
}
button:hover {
  color: var(--text-main);
  background: var(--bg-elev);
}
nav button[aria-pressed="true"] {
  color: var(--cyan);
  background: var(--cyan-soft);
}
.dock-toggle {
  min-width: 44px;
  gap: 1px;
  padding-inline: 5px;
}
.dock-content {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
}
.dock-content :deep(.pane-right) {
  position: static;
  width: 100%;
  border: none;
  flex: 1;
}
.folded {
  flex-basis: 54px;
}
.folded .dock-strip,
.folded nav {
  flex-direction: column;
  padding: 5px 0;
}
.folded .dock-strip {
  border-bottom: 0;
}
.folded nav {
  border-top: 1px solid var(--border-subtle);
}
.folded button {
  min-width: 44px;
  min-height: 44px;
}
.folded .dock-toggle {
  order: -1;
}
.folded nav span {
  display: none;
}
@media (max-width: 960px) {
  .inspector-dock:not(.folded) {
    position: absolute;
    inset: 0 0 0 auto;
    width: min(440px, 100%);
    z-index: 48;
    box-shadow: var(--shadow-soft);
  }
  button {
    min-height: 44px;
  }
}
@media (max-width: 960px) and (orientation: portrait) {
  .inspector-dock {
    border: 0;
    border-top: 1px solid var(--border-subtle);
  }
  .inspector-dock:not(.folded) {
    inset: auto 0 0;
    width: 100%;
    height: min(78dvh, 100%);
    border-radius: 16px 16px 0 0;
  }
  .folded {
    flex-basis: auto;
  }
  .folded .dock-strip,
  .folded nav {
    flex-direction: row;
  }
  .folded .dock-strip {
    padding: 4px 8px max(env(safe-area-inset-bottom), 4px);
  }
  .folded nav {
    border: 0;
    padding: 0;
  }
  .folded nav span {
    display: inline;
  }
  .folded .dock-toggle {
    order: 0;
  }
  .dock-toggle .dock-symbol {
    display: none !important;
  }
  .dock-toggle .dock-chevron {
    width: 22px;
    height: 22px;
    transform: rotate(90deg);
  }
}
nav button {
  flex: 1;
}
@container dock (min-width: 100px) and (max-width: 405px) {
  nav button {
    flex-direction: column;
    gap: 3px;
    font-size: 13px;
    min-width: 0;
    padding: 3px;
  }
}
@media (max-width: 380px) {
  .dock-strip,
  .folded .dock-strip {
    padding-inline: 4px;
    gap: 2px;
  }
}
</style>
