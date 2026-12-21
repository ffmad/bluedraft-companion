<script setup lang="ts">
import { computed, ref } from "vue";
import type { ProjectManifest, BlueprintPart } from "../types";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
const props = defineProps<{
  project: ProjectManifest;
  cover?: string | null;
  imported?: boolean;
  selected: string | null;
  hidden: Set<string>;
}>();
defineEmits<{
  pick: [id: string];
  visibility: [part: BlueprintPart];
  all: [];
  parts: [];
  tools: [];
  replay: [];
  blueprint: [];
  files: [];
  brain: [];
  photo: [i: number];
  collapse: [];
}>();
const expanded = ref(new Set<string>());
const parts = computed(() => props.project.blueprint?.parts || []);
const nodes = computed(() => {
  const ids = new Set(parts.value.map((p) => p.id)),
    groups = new Map<string, BlueprintPart[]>();
  for (const p of parts.value) {
    const key = p.parent && ids.has(p.parent) ? p.parent : "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }
  const list: { part: BlueprintPart; depth: number; children: boolean }[] = [];
  const seen = new Set<string>();
  function visit(id: string, depth: number) {
    for (const part of groups.get(id) || []) {
      if (seen.has(part.id)) continue;
      seen.add(part.id);
      list.push({ part, depth, children: groups.has(part.id) });
      if (expanded.value.has(part.id)) visit(part.id, depth + 1);
    }
  }
  visit("", 0);
  return list;
});
const photos = computed(() => props.project.refs.filter((r) => r.kind !== "debug"));
const poster = computed(
  () => props.cover || props.project.heroCardUrl || props.project.thumbnailUrl || photos.value[0]?.url,
);
function toggle(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
}
</script>
<template>
  <aside class="scene-rail" :aria-label="tr('Scene')">
    <div class="rail-head">
      <strong>{{ tr("Scene") }}</strong>
      <button v-if="!imported||parts.length" :title="tr('Parts')" :aria-label="tr('Parts')" @click="$emit('parts')">
        <Icon name="layers" />{{ parts.length }}
      </button>
      <button :aria-label="tr('Collapse scene')" :title="tr('Collapse scene')" @click="$emit('collapse')">
        <Icon name="sidebar" />
      </button>
    </div>
    <button class="whole" :aria-pressed="!selected && !hidden.size" @click="$emit('all')">
      <Icon name="cube" />{{ tr("Whole scene") }}
    </button>
    <div class="tree" v-if="nodes.length">
      <div
        v-for="{ part, depth, children } in nodes"
        :key="part.id"
        class="rail-item"
        :style="{ paddingLeft: Math.min(3, depth) * 13 + 'px' }"
        :class="{ picked: selected === part.id, muted: hidden.has(part.id) }"
      >
        <button
          v-if="children"
          class="expand"
          :aria-expanded="expanded.has(part.id)"
          :aria-label="tr('Expand') + ' ' + part.label"
          @click="toggle(part.id)"
        >
          <Icon :name="expanded.has(part.id) ? 'chevron-down' : 'chevron-right'" :size="13" /></button
        ><span v-else class="expand" />
        <button
          class="rail-part"
          :title="part.label || part.id"
          :aria-pressed="selected === part.id"
          @click="$emit('pick', part.id)"
        >
          <Icon v-if="children" name="layers" :size="16" />
          <i v-else :style="{ backgroundColor: part.color }"></i><span>{{ part.label || part.id }}</span>
        </button>
        <button
          class="rail-eye"
          :aria-label="tr(hidden.has(part.id) ? 'Show' : 'Hide') + ' ' + (part.label || part.id)"
          @click="$emit('visibility', part)"
        >
          <Icon :name="hidden.has(part.id) ? 'eye-off' : 'eye'" :size="15" />
        </button>
      </div>
    </div>
    <button class="replay-art" @click="$emit('replay')">
      <img v-if="poster" :src="poster" alt="" />
      <span><Icon name="play" :size="14" />{{ tr(imported?"View model & clips":"Replay creation") }}</span>
    </button>
    <div class="rail-refs" v-if="photos.length">
      <div class="rail-head">
        <b>{{ tr("References") }}</b
        ><button @click="$emit('photo', 0)">{{ tr("View all") }}</button>
      </div>
      <div class="rail-photos">
        <button
          v-for="(p, i) in photos.slice(0, 3)"
          :key="p.url"
          :aria-label="tr('Reference') + ' ' + (i + 1)"
          @click="$emit('photo', i)"
        >
          <img :src="p.url" alt="" />
        </button>
      </div>
    </div>
    <nav>
      <button v-if="!imported" @click="$emit('blueprint')"><Icon name="blueprint" />{{ tr("Blueprint") }}</button>
      <button @click="$emit('files')"><Icon name="folder" />{{ tr("Files & sources") }}</button>
      <button @click="$emit('brain')"><Icon name="brain" />{{ tr("Memory") }}</button>
      <button class="rail-tools" @click="$emit('tools')">
        <Icon name="grid" />{{ tr("All tools") }}<kbd>⌘ K</kbd>
      </button>
    </nav>
  </aside>
</template>
<style scoped>
.scene-rail {
  flex: 0 0 clamp(224px, 17vw, 278px);
  width: clamp(224px, 17vw, 278px);
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 9px 12px 14px;
  gap: 7px;
  overflow: auto;
  background: var(--bg-panel);
  border-right: 1px solid var(--border-subtle);
  color: var(--text-main);
  font-size: 13px;
  letter-spacing: -0.01em;
}
:global([data-theme="light"]) .scene-rail {
  background: #f8fbff;
  color: #12253c;
}
button,
.rail-head,
.rail-item,
.rail-photos {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 8px;
}
button {
  color: inherit;
  font: inherit;
  cursor: pointer;
  border: 0;
  background: none;
  min-height: 35px;
  padding: 6px 9px;
  border-radius: 9px;
  text-align: left;
}
button:hover {
  background: var(--cyan-soft);
  color: var(--cyan);
}
button svg {
  flex: none;
}
.rail-head {
  padding-left: 7px;
  gap: 2px;
}
.rail-head strong,
.rail-head b {
  margin-right: auto;
}
.rail-head strong {
  font-size: 15px;
}
.rail-head button {
  color: var(--text-muted);
  padding-inline: 6px;
  font-size: 12px;
}
.whole {
  flex-shrink: 0;
  font-weight: 620;
}
.whole[aria-pressed="true"],
.picked {
  background: var(--cyan-soft);
  color: var(--cyan);
}
.tree {
  overflow: auto;
  min-height: 80px;
  flex: 1 1 220px;
  padding-bottom: 8px;
  margin-bottom: 2px;
  border-bottom: 1px solid var(--border-subtle);
  scrollbar-width: thin;
}
.rail-item {
  gap: 0;
  border-radius: 8px;
}
.rail-part {
  padding: 8px 2px;
  flex: 1 1 auto;
  min-height: 39px;
  font-size: 12.5px;
  font-weight: 570;
  line-height: 1.35;
}
.rail-part i {
  width: 14px;
  height: 14px;
  flex: none;
  border-radius: 50%;
  border: 1px solid #1028441f;
  box-shadow: inset -3px -4px 7px #08152835;
}
.rail-part span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.expand {
  width: 18px;
  padding: 0;
  justify-content: center;
  flex: none;
}
.rail-eye {
  padding: 6px;
  color: var(--text-dim);
}
.muted .rail-part {
  opacity: 0.52;
}
.replay-art {
  flex: none;
  position: relative;
  height: clamp(75px, 12vh, 125px);
  overflow: hidden;
  align-items: end;
  background-color: var(--cyan-soft);
  background-image:
    linear-gradient(90deg, #2374ee22 1px, transparent 1px), linear-gradient(#2374ee22 1px, transparent 1px);
  background-size: 15px 15px;
  border: 1px solid var(--border-subtle);
  padding: 7px;
}
.replay-art img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  mask-image: linear-gradient(115deg, transparent 6%, #000 73%);
  transition: transform 0.4s ease;
}
.replay-art:hover img {
  transform: scale(1.06);
}
.replay-art span {
  display: flex;
  gap: 5px;
  align-items: center;
  position: relative;
  background: var(--bg-glass);
  padding: 7px 9px;
  font-size: 12px;
  border-radius: 16px;
  color: var(--cyan);
  font-weight: 600;
}
.rail-refs {
  padding-bottom: 13px;
  border-bottom: 1px solid var(--border-subtle);
}
.rail-refs button {
  color: var(--cyan);
}
.rail-photos button {
  padding: 0;
  width: 31%;
  aspect-ratio: 1.23;
  overflow: hidden;
}
.rail-photos img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
nav button {
  width: 100%;
}
nav button svg {
  color: var(--text-muted);
}
.rail-tools {
  border: 1px solid var(--border-subtle);
  margin-top: 4px;
}
kbd {
  margin-left: auto;
  color: var(--text-muted);
  font: 12px system-ui;
}
@media (prefers-reduced-motion: reduce) {
  .replay-art img {
    transition: none;
  }
}
</style>
