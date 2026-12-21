<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch, nextTick, useId } from "vue";
import { findCommands, isFind, type Finder, type Option } from "@bluedraft/viewer/finder.ts";
import StudioIcon from "./StudioIcon.vue";
import { tr } from "../i18n";
const props = defineProps<{ list: Finder }>();
const emit = defineEmits<{ start: [] }>();
function shortcut(e: KeyboardEvent) {
  if (
    !isFind(e) ||
    e.defaultPrevented ||
    e.isComposing ||
    document.querySelector("dialog[open],.modal-backdrop,.media-lightbox,[role=dialog][aria-modal=true]") ||
    (e.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true]")
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) open();
}
onMounted(() => window.addEventListener("keydown", shortcut, true));
onBeforeUnmount(() => window.removeEventListener("keydown", shortcut, true));
const box = ref<HTMLDialogElement>(),
  input = ref<HTMLInputElement>(),
  opened = ref(false),
  q = ref(""),
  cursor = ref(0);
const matches = computed(() => (opened.value ? findCommands(props.list(), q.value) : []));
const limit = ref(55);
const rows = computed(() => matches.value.slice(0, limit.value));
const current = computed(() => rows.value[cursor.value]);
const uid = "choose-" + useId();
function open() {
  if (!box.value || box.value.open || document.querySelector("dialog[open],.modal-backdrop")) return;
  emit("start");
  opened.value = true;
  cursor.value = 0;
  q.value = "";
  limit.value = 55;
  box.value.showModal();
  input.value?.focus({ preventScroll: true });
  nextTick(() => highlight());
}
defineExpose({ open });
function close() {
  opened.value = false;
  box.value?.close();
}
onBeforeUnmount(close);
function run(item?: Option) {
  if (!item) return;
  close();
  nextTick(() => item.enter());
}
watch(current, (o, _, cleanup) => {
  if (!o?.preview) return;
  o.preview(true);
  cleanup(() => o.preview?.(false));
});
function highlight() {
  nextTick(() => document.getElementById(uid + "-" + cursor.value)?.scrollIntoView({ block: "nearest" }));
}
watch(q, () => {
  cursor.value = 0;
  limit.value = 55;
  highlight();
});
function key(e: KeyboardEvent) {
  e.stopPropagation();
  if (e.isComposing) return;
  const key = e.key;
  if (key === "Escape") {
    e.preventDefault();
    close();
    return;
  }
  if (e.target !== input.value) return;
  if (key === "Enter") {
    e.preventDefault();
    run(current.value);
  }
  if ((key !== "ArrowDown" && key !== "ArrowUp") || !matches.value.length) return;
  e.preventDefault();
  const n = matches.value.length;
  cursor.value = (cursor.value + (key === "ArrowDown" ? 1 : -1) + n) % n;
  if (cursor.value >= limit.value) limit.value = cursor.value + 25;
  highlight();
}
function grow(e: Event) {
  const el = e.target as HTMLElement;
  if (el.scrollTop + el.clientHeight > el.scrollHeight - 160) limit.value += 30;
}
</script>
<template>
  <dialog
    class="action-finder"
    ref="box"
    :aria-label="tr('Find an action or part')"
    @cancel.prevent="close"
    @pointerdown.self="close"
    @keydown="key"
  >
    <div>
      <header>
        <StudioIcon name="search" /><input
          type="text"
          inputmode="search"
          :placeholder="tr('Find an action or part')"
          v-model="q"
          ref="input"
          role="combobox"
          aria-autocomplete="list"
          :aria-controls="uid"
          :aria-activedescendant="current ? uid + '-' + cursor : undefined"
          :aria-expanded="opened"
          :aria-label="tr('Find an action or part')"
          autocomplete="off"
          autofocus
        />
        <button type="button" :aria-label="tr('Close')" @click="close"><StudioIcon name="x" /></button>
      </header>
      <div class="finder-list" :id="uid" role="listbox" @scroll="grow">
        <p v-if="!rows.length" role="status">{{ tr("No results") }}</p>
        <button
          v-for="(item, i) in rows"
          :key="i"
          :id="uid + '-' + i"
          type="button"
          role="option"
          tabindex="-1"
          :aria-selected="cursor === i"
          @pointermove="cursor = i"
          @pointerdown.prevent
          @click="run(item)"
        >
          <StudioIcon :name="item.icon" :size="17" /><b>{{ item.label }}</b
          ><small v-if="item.secondary">{{ item.secondary }}</small
          ><kbd v-if="item.hint">{{ item.hint }}</kbd>
        </button>
      </div>
    </div>
  </dialog>
</template>
<style scoped>
.action-finder {
  pointer-events: auto;
  color: var(--text-main, #f7f9ff);
  background: var(--bg-panel, #191d27);
  width: min(518px, calc(100% - 30px));
  max-height: calc(100dvh - 28px);
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  border-radius: 18px;
  box-shadow:
    0 25px 90px #00112e50,
    0 2px 14px #0010211a;
  margin: max(12px, min(14dvh, calc((100dvh - 490px) / 2))) auto 0;
  font: 500 14px/1.33 var(--font-sans, system-ui);
  padding: 0;
}
.action-finder::backdrop {
  background: #070f2436;
}
.action-finder header {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 9px 12px 9px 18px;
  border-bottom: 1px solid color-mix(in srgb, currentColor 13%, transparent);
}
.action-finder header input {
  flex: 1;
  display: block;
  min-width: 0;
  font: inherit;
  font-size: 16px;
  outline: none;
  border: none;
  color: inherit;
  padding: 7px 0;
  height: 38px;
  box-shadow: none;
  background: transparent;
  border-radius: 0;
}
.action-finder button {
  font: inherit;
  color: inherit;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  background: none;
  cursor: pointer;
  border: 0;
}
.action-finder header button {
  width: 36px;
  justify-content: center;
  padding: 7px;
}
.finder-list {
  padding: 6px 6px 14px;
  scroll-padding-bottom: 14px;
  max-height: min(420px, calc(100dvh - 92px));
  overflow: auto;
  overscroll-behavior: contain;
}
.action-finder .finder-list button {
  gap: 12px;
  min-height: 44px;
  padding: 6px 12px;
  border-radius: 10px;
  width: 100%;
  text-align: left;
  justify-content: flex-start;
}
.action-finder .finder-list button[aria-selected="true"] {
  color: var(--cyan, #447eff);
  background: var(--cyan-soft, #2672ff21);
}
.action-finder .finder-list b {
  margin-right: auto;
  min-width: 0;
  font-weight: 560;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
  white-space: normal;
  overflow: hidden;
}
.action-finder .finder-list small {
  font-size: 12px;
  color: var(--text-muted);
  flex: none;
  max-width: 39%;
  white-space: normal;
  overflow-wrap: break-word;
  line-height: 1.25;
}
.action-finder .finder-list kbd {
  font: inherit;
  font-size: 12px;
  border: 1px solid #8884;
  border-bottom-width: 2px;
  min-width: 19px;
  text-align: center;
  border-radius: 5px;
  padding: 2px 6px;
}
.action-finder .finder-list p {
  font-size: 14px;
  text-align: center;
  color: var(--text-muted);
  padding: 16px;
}
@media (min-width: 1220px) {
  .action-finder {
    width: 390px;
    margin-left: auto;
    margin-right: 26px;
  }
}
@media (max-width: 680px) {
  .action-finder {
    margin-top: 12px;
  }
  .finder-list {
    max-height: min(330px, calc(46dvh - 74px));
  }
  .action-finder .finder-list kbd {
    display: none;
  }
}
@media (max-height: 490px) {
  .finder-list {
    max-height: calc(100dvh - 92px);
  }
}
</style>
