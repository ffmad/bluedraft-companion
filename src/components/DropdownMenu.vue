<template>
  <button
    ref="trigger"
    type="button"
    :class="listbox ? 'choice-trigger' : 'icon-action menu-trigger'"
    :title="label"
    :aria-label="label"
    :aria-haspopup="listbox ? 'listbox' : 'menu'"
    :aria-expanded="open"
    :aria-controls="open ? id : undefined"
    :disabled="disabled"
    v-bind="$attrs"
    @click="open = !open"
    @keydown.stop="onTriggerKey"
  >
    <slot name="trigger"><StudioIcon name="more" :size="20" /></slot>
  </button>
  <Teleport to="body" :disabled="!open || supportsPopover">
    <div
      v-if="open || (listbox && !searchable)"
      :hidden="!open"
      ref="panel"
      popover="manual"
      class="dropdown-panel"
      tabindex="-1"
      @keydown.stop="onKey"
      @click.stop="onClick"
    >
      <div v-if="searchable" class="choice-search">
        <StudioIcon name="search" :size="17" />
        <input
          ref="searchField"
          v-model="term"
          type="search"
          autocomplete="off"
          :aria-controls="id"
          :aria-label="tr('Search') + ' · ' + label"
          :placeholder="tr('Search')"
        />
      </div>
      <div :id="id" :role="listbox ? 'listbox' : 'menu'" :aria-label="label" class="dropdown-rows" ref="rowsEl">
        <slot :term="term" />
      </div>
    </div>
  </Teleport>
</template>
<script setup lang="ts">
import { ref, useId, watch } from "vue";
import { dropdownPlacement, prefixIndex, useDismiss } from "../utils/dropdown";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  label: string;
  listbox?: boolean;
  alignEnd?: boolean;
  disabled?: boolean;
  searchable?: boolean;
}>();
const trigger = ref<HTMLButtonElement | null>(null),
  panel = ref<HTMLDivElement | null>(null);
const open = ref(false);
const id = useId();
const rowsEl = ref<HTMLDivElement>();
const searchField = ref<HTMLInputElement | null>(null),
  term = ref("");
watch(open, (visible) => {
  if (!visible) term.value = "";
});
watch(term, () => {
  if (rowsEl.value) rowsEl.value.scrollTop = 0;
});
const supportsPopover = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
let initial = "",
  query = "",
  lastKey = 0;
useDismiss(open, trigger, panel);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) open.value = false;
  },
);

function position() {
  const anchor = trigger.value,
    el = panel.value;
  if (!open.value || !anchor || !el) return;
  const box = anchor.getBoundingClientRect();
  const viewport = window.visualViewport ?? {
    width: window.innerWidth,
    height: window.innerHeight,
    offsetLeft: 0,
    offsetTop: 0,
  };
  if (!box.width || box.bottom <= viewport.offsetTop || box.top >= viewport.offsetTop + viewport.height) {
    open.value = false;
    return;
  }
  // Measure intrinsic size each time a panel flips, wraps or crosses a breakpoint.
  Object.assign(el.style, {
    width: "max-content",
    maxWidth: Math.min(440, viewport.width - 16) + "px",
    maxHeight: "",
  });
  const rect = el.getBoundingClientRect();
  const pos = dropdownPlacement(box, rect, viewport, props.alignEnd ?? !props.listbox);
  Object.assign(el.style, {
    top: pos.top + "px",
    left: pos.left + "px",
    width: pos.width + "px",
    maxHeight: pos.height + "px",
  });
}

function items() {
  return [...panel.value!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter(
    (b) => b.getClientRects().length,
  );
}
function focusRow(row?: HTMLButtonElement) {
  (row || panel.value)?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

watch(
  open,
  (visible, _, cleanup) => {
    if (!visible || !panel.value) return;
    const el = panel.value;
    el.showPopover?.();
    position();
    const rows = items();
    const selected = rows.find((b) => b.getAttribute("aria-selected") === "true");
    if (searchField.value && initial.length === 1) startSearch(initial);
    else {
      const index = initial.length === 1 ? prefixIndex(rows.map(labelFor), initial, 0) : -1;
      focusRow(rows[index] || selected || rows[initial === "ArrowUp" ? rows.length - 1 : 0]);
    }
    query = initial.length === 1 ? initial : "";
    initial = "";
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    window.addEventListener("resize", position, opts);
    window.visualViewport?.addEventListener("resize", position, opts);
    window.visualViewport?.addEventListener("scroll", position, opts);
    document.addEventListener(
      "scroll",
      (e) => {
        if (!el.contains(e.target as Node)) position();
      },
      { ...opts, capture: true },
    );
    cleanup(() => {
      controller.abort();
      if (el.isConnected) el.hidePopover?.();
    });
  },
  { flush: "post" },
);

function printable(e: KeyboardEvent) {
  return !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && e.key.length === 1 && e.key !== " ";
}
function labelFor(b: HTMLButtonElement) {
  return b.dataset.label || b.textContent || "";
}
function onTriggerKey(e: KeyboardEvent) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && !(props.listbox && printable(e))) return;
  e.preventDefault();
  initial = e.key;
  lastKey = e.timeStamp;
  open.value = true;
}
function close() {
  open.value = false;
  if (panel.value?.contains(document.activeElement) || document.activeElement === document.body)
    trigger.value?.focus({ preventScroll: true });
}
function onClick(e: MouseEvent) {
  if ((e.target as Element).closest("button:not(:disabled)")) close();
}
function startSearch(key: string) {
  term.value = key;
  searchField.value?.focus({ preventScroll: true });
}
function onKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Tab") {
    close();
    return;
  }
  if (e.target === searchField.value) {
    if (e.key === "Enter") {
      e.preventDefault();
      items()[0]?.click();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  } else if (searchField.value && (printable(e) || e.key === "Backspace")) {
    e.preventDefault();
    startSearch(e.key === "Backspace" ? "" : e.key);
    return;
  }
  const rows = items();
  if (!rows.length) return;
  const i = rows.indexOf(document.activeElement as HTMLButtonElement);
  let next;
  switch (e.key) {
    case "ArrowDown":
      next = (i + 1) % rows.length;
      break;
    case "ArrowUp":
      next = i <= 0 ? rows.length - 1 : i - 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = rows.length - 1;
      break;
    default: {
      if (!printable(e)) return;
      if (e.timeStamp - lastKey > 700 || query === e.key) query = "";
      query += e.key;
      lastKey = e.timeStamp;
      next = prefixIndex(rows.map(labelFor), query, query.length === 1 ? i + 1 : Math.max(i, 0));
    }
  }
  e.preventDefault();
  if (next >= 0) focusRow(rows[next]);
}
</script>
