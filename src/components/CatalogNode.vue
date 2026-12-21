<template>
  <div class="catalog-node" :style="{ paddingLeft: depth > 0 ? '10px' : '0' }">
    <div
      class="catalog-folder-row"
      :class="{ workspace: node.kind === 'workspace' }"
      @click="expanded = !expanded"
    >
      <StudioIcon :name="expanded ? 'chevron-down' : 'chevron-right'" :size="13" />
      <StudioIcon :name="node.kind === 'workspace' ? 'layers' : 'folder'" :size="13" />
      <span class="catalog-folder-name">{{ humanizeLabel(node.name) }}</span>
      <Badge :access="node.access" />
      <span class="badge-count">{{ node.totalCount }}</span>
    </div>

    <div v-if="expanded" class="catalog-children">
      <CatalogNode
        v-for="sub in node.folders"
        :key="sub.key"
        :node="sub" :models="models"
        :depth="depth + 1"
        :active-project-id="activeProjectId"
        @select-project="$emit('select-project', $event)"
        @edit-classify="$emit('edit-classify', $event)"
        @move-order="$emit('move-order', $event)"
      />

      <div
        v-for="(p, idx) in node.projects"
        :key="p.id"
        class="project-card" v-model-cover="models?.get(p.id)"
        :class="{ selected: activeProjectId === p.id || p.iterationIds?.includes(activeProjectId) }"
        @click="$emit('select-project', p.id)"
      >
        <img
          v-if="picture(p)"
          :src="picture(p)"
          :alt="p.name"
          class="project-thumb"
          loading="lazy"
          decoding="async"
        />
        <div v-else class="project-thumb-placeholder">
          <StudioIcon name="cube" :size="18" />
        </div>

        <div class="part-meta">
          <div class="part-id" style="display: flex; align-items: center; gap: 5px;">
            <span
              class="live-dot"
              style="width: 6px; height: 6px; flex-shrink: 0;"
              :style="{
                background: p.liveActive
                  ? 'var(--cyan)'
                  : p.summary.geoPassed === false || p.summary.texPassed === false
                    ? 'var(--red)'
                    : p.summary.geoPassed === true && p.summary.texPassed === true
                      ? 'var(--green)'
                      : p.summary.geoPassed === true || p.summary.texPassed === true
                        ? 'var(--amber)'
                        : 'var(--text-dim)',
                boxShadow: p.liveActive ? '0 0 8px var(--cyan)' : 'none',
              }"
            />
            <span style="overflow: hidden; text-overflow: ellipsis;">{{ p.iterationIds ? p.name : humanizeLabel(p.name) }}</span>
          </div>
          <div class="part-sub">
            <template v-if="p.liveActive">{{ tr('Stage') }} {{ p.currentStage }}/7 · Streaming</template>
            <template v-else-if="p.iterationIds && p.iterationIds.length>1">{{p.iterationIds.length}} {{tr('versions')}}</template>
            <template v-else-if="p.summary.parts">{{ p.summary.parts }} {{tr(p.summary.parts===1?'part':'parts')}}</template>
            <template v-else>{{tr("Model")}}</template>
          </div>
        </div>

        <Badge :access="p.access" />
        <div class="part-actions" @click.stop>
          <button
            v-if="idx > 0"
            class="tiny-btn"
            :title="tr('Move up')"
            @click="$emit('move-order', { project: p, delta: -15 })"
          >
            <StudioIcon name="arrow-up" :size="12" />
          </button>
          <button
            v-if="idx < node.projects.length - 1"
            class="tiny-btn"
            :title="tr('Move down')"
            @click="$emit('move-order', { project: p, delta: 15 })"
          >
            <StudioIcon name="arrow-down" :size="12" />
          </button>
          <button
            class="tiny-btn"
            :title="tr('Organize')"
            @click="$emit('edit-classify', p)"
          >
            <StudioIcon name="edit" :size="12" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { ref } from "vue";
import Badge from "./VisibilityBadge.vue";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import {galleryCover, vModelCover} from "../utils/gallery";
import type { CatalogTreeNode, CatalogTreeProject, ProjectSummary } from "../types";

defineOptions({ name: "CatalogNode" });

const props=defineProps<{
  models?:ReadonlyMap<string,ProjectSummary>;
  node: CatalogTreeNode;
  depth: number;
  activeProjectId: string;
}>();

function picture(p:CatalogTreeProject){
  const model=props.models?.get(p.id);
  return (model && galleryCover(model)) || p.thumbnailUrl || undefined;
}

defineEmits<{
  (e: "select-project", id: string): void;
  (e: "edit-classify", project: CatalogTreeProject): void;
  (e: "move-order", payload: { project: CatalogTreeProject; delta: number }): void;
}>();

const expanded = ref(true);
</script>
