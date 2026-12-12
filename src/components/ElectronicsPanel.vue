<template>
  <div class="ecad-panel">
    <!-- Empty state when project has neither constraints nor routed ECAD report -->
    <div v-if="!hasAnyEcad" class="list-card">
      <div class="list-card-head">
        <span>{{ tr('No circuit board') }}</span>
        <span class="pill">MCAD ONLY</span>
      </div>
      <div class="list-card-detail" style="margin-top: 4px; line-height: 1.5;">
        Declare a <code>pcb_fr4</code> part with <code>ecad_source = "ecad/main_pcb.tsx"</code> in your
        <code>.bp.toml</code> and run <code>bluedraft build --strict</code> to autoroute copper, run KiCad DRC/ERC,
        export Gerbers/BOM/PnP, and mount the real 3D PCB inside your enclosure.
      </div>
    </div>

    <!-- Constraints-only state (MCAD contract emitted, awaiting TSX board) -->
    <template v-else-if="!boards.length && constraintBoards.length">
      <div class="hero-health-card">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <div>
            <div style="font-size: 13px; font-weight: 700; color: var(--text-main);">
              MCAD → ECAD Contract Ready
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
              {{ constraintBoards.length }} board slot{{ constraintBoards.length > 1 ? "s" : "" }} locked in
              <code>pcb_constraints.json</code>
            </div>
          </div>
          <span class="pill cyan">CONTRACT READY</span>
        </div>
      </div>

      <div v-for="cb in constraintBoards" :key="cb.board_id" class="list-card" style="margin-bottom: 8px;">
        <div class="list-card-head">
          <span>{{ cb.label || humanizeLabel(cb.board_id) }}</span>
          <span class="pill">
            {{ fmtNum(cb.outline?.width_mm, 1) }} × {{ fmtNum(cb.outline?.height_mm, 1) }} ×
            {{ fmtNum(cb.outline?.thickness_mm, 2) }} mm
          </span>
        </div>
        <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10.5px;">
          {{ tr('Mounting holes') }} {{ cb.mounting_holes?.length || 0 }} {{ tr('Ports') }} {{ cb.ports?.length || 0 }} {{ tr('Actuators') }} {{ cb.actuator_pads?.length || cb.actuators?.length || 0 }} {{ tr('Keepouts') }} {{ cb.keepouts?.length || 0 }}
        </div>
      </div>

      <div v-if="ecad?.constraintsUrl" style="display: flex; gap: 6px; margin-top: 6px;">
        <a :href="ecad.constraintsUrl" download="pcb_constraints.json" class="btn ctrl-sm">
          <StudioIcon name="download" :size="12" /> Download pcb_constraints.json
        </a>
      </div>
    </template>

    <!-- Full Routed ECAD Workbench -->
    <template v-else-if="activeBoard">
      <!-- Multi-board selector -->
      <div v-if="boards.length > 1" class="diffs-view-chips" style="margin-bottom: 8px;">
        <button
          v-for="b in boards"
          :key="b.board_id"
          class="btn ctrl-sm"
          :class="{ active: activeBoard.board_id === b.board_id }"
          @click="selectedBoardId = b.board_id"
        >
          <StudioIcon name="cpu" :size="11" />
          <span>{{ humanizeLabel(b.board_id) }}</span>
          <span
            style="font-family: var(--font-mono); font-size: 10px;"
            :style="{ color: b.passed ? 'var(--green)' : 'var(--red)' }"
          >
            {{ b.passed ? "PASS" : `${b.drc_errors} ERR` }}
          </span>
        </button>
      </div>

      <!-- Hero Health Card -->
      <div class="hero-health-card">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <div style="min-width: 0;">
            <div style="font-size: 13px; font-weight: 700; color: var(--text-main); truncate: true;">
              {{ activeBoard.label || humanizeLabel(activeBoard.board_id) }}
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px; font-family: var(--font-mono);">
              {{ fmtNum(activeBoard.dims_mm?.width, 1) }} × {{ fmtNum(activeBoard.dims_mm?.height, 1) }} ×
              {{ fmtNum(activeBoard.dims_mm?.thickness, 2) }} mm · {{ activeBoard.layers }}L
              <template v-if="activeBoard.copper_pour_count"> · {{ activeBoard.copper_pour_count }} pour{{ activeBoard.copper_pour_count > 1 ? "s" : "" }}</template>
            </div>
          </div>
          <span class="pill" :class="activeBoard.passed ? 'pass' : 'fail'">
            <StudioIcon :name="activeBoard.passed ? 'check-circle' : 'alert'" :size="12" />
            {{ activeBoard.passed ? "DRC PASS" : `${activeBoard.drc_errors} DRC ERR` }}
          </span>
        </div>

        <div class="ecad-oracle-row">
          <span class="pill cyan" style="font-size: 10px;">
            {{ activeBoard.oracle.toUpperCase() }}
            <template v-if="activeBoard.kicad_version"> {{ activeBoard.kicad_version }}</template>
          </span>
          <span style="font-size: 10.5px; color: var(--text-muted); font-family: var(--font-mono);">
            {{ (activeBoard.duration_ms / 1000).toFixed(1) }}s build · {{ activeBoard.source }}
          </span>
        </div>
      </div>

      <!-- 2D Schematic / PCB Top / PCB Bottom / 3D Preview Card -->
      <div class="ecad-viewer-card">
        <div class="ecad-viewer-bar">
          <div class="seg-group ctrl-sm">
            <button
              v-for="tab in viewTabs"
              :key="tab.id"
              class="seg-btn"
              :class="{ active: viewMode === tab.id }"
              :disabled="!tab.url"
              @click="viewMode = tab.id"
            >
              {{ tab.label }}
            </button>
          </div>
          <button
            v-if="activeViewUrl"
            class="tiny-btn"
            :title="tr('Zoom')"
            @click="openEcadLightbox"
          >
            <StudioIcon name="maximize" :size="13" />
          </button>
        </div>

        <div
          v-if="activeViewUrl"
          class="ecad-preview-stage"
          :class="{ 'is-dark-pcb': viewMode === 'pcb_top' || viewMode === 'pcb_bottom' || viewMode === 'preview_3d' }"
          role="button"
          tabindex="0"
          @click="openEcadLightbox"
          @keydown.enter="openEcadLightbox"
        >
          <img :src="activeViewUrl" :alt="activeViewTitle" loading="lazy" decoding="async" />
          <span class="blueprint-preview-hint">
            <StudioIcon name="zoom-in" :size="11" /> {{ tr('Zoom') }}
          </span>
        </div>
        <div v-else class="list-card-detail" style="padding: 16px; text-align: center;">
          {{ tr('No preview available for this layer.') }}
        </div>
      </div>

      <!-- Quantitative Metrics Grid -->
      <div class="stat-grid">
        <div class="stat-card">
          <div class="stat-label">PCB DRC / Unrouted</div>
          <div
            class="stat-value"
            :style="{ color: activeBoard.drc_errors === 0 && activeBoard.unconnected_items === 0 ? 'var(--green)' : 'var(--red)' }"
          >
            {{ activeBoard.drc_errors }} err · {{ activeBoard.unconnected_items }} open
          </div>
          <div class="stat-sub">
            {{ activeBoard.shorts_count }} shorts · {{ activeBoard.drc_warnings }} warn
          </div>
        </div>

        <div class="stat-card">
          <div class="stat-label">{{ tr('Routing Topology') }}</div>
          <div class="stat-value">
            {{ activeBoard.track_count }} tracks · {{ activeBoard.via_count }} vias
          </div>
          <div class="stat-sub">
            {{ activeBoard.net_count }} nets · {{ activeBoard.hole_count }} drills
          </div>
        </div>

        <div class="stat-card">
          <div class="stat-label">Schematic ERC</div>
          <div
            class="stat-value"
            :style="{ color: activeBoard.erc_errors === 0 ? 'var(--green)' : 'var(--amber)' }"
          >
            {{ activeBoard.erc_errors }} err · {{ activeBoard.erc_warnings }} warn
          </div>
          <div class="stat-sub">
            {{ activeBoard.erc_errors === 0 ? "All power & signal pins verified" : "Inspect ERC notes below" }}
          </div>
        </div>

        <div class="stat-card">
          <div class="stat-label">{{ tr('Placed Components') }}</div>
          <div class="stat-value">{{ activeBoard.component_count }} {{ tr('parts') }}</div>
          <div class="stat-sub">{{ jlcpcbMatchedCount }}/{{ activeBoard.bom.length }} JLCPCB LCSC matched</div>
        </div>
      </div>

      <!-- Mechanical Contract Lock -->
      <div v-if="activeConstraint" class="list-card" style="border-color: rgba(56, 189, 248, 0.3); margin-bottom: 10px;">
        <div class="list-card-head">
          <span style="color: var(--cyan);">MCAD ↔ ECAD Mechanical Lock</span>
          <span class="pill pass">SYNCED</span>
        </div>
        <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10.5px;">
          {{ tr('Mounting holes') }} {{ activeConstraint.mounting_holes?.length || 0 }} {{ tr('Ports') }} {{ activeConstraint.ports?.length || 0 }} {{ tr('Actuators') }} {{ activeConstraint.actuator_pads?.length || activeConstraint.actuators?.length || 0 }} {{ tr('Keepouts') }} {{ activeConstraint.keepouts?.length || 0 }}
        </div>
      </div>

      <!-- Manufacturing Exports & Actions -->
      <div class="section-title">
        <span>{{ tr('Fabrication & EDA Exports') }}</span>
        <button
          class="btn ctrl-sm"
          :disabled="rebuilding"
          title="Re-run bluedraft build (autoroute + KiCad DRC + 3D mount)"
          @click="triggerRebuild"
        >
          <StudioIcon name="refresh" :size="11" />
          <span>{{ rebuilding ? "Routing…" : "Re-route & DRC" }}</span>
        </button>
      </div>

      <div v-if="rebuildMsg" class="list-card" :class="{ fail: rebuildErr }" style="margin-bottom: 8px;">
        <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10.5px;">
          {{ rebuildMsg }}
        </div>
      </div>

      <div class="ecad-export-grid">
        <a
          v-if="activeBoard.artifactUrls?.gerbers_zip"
          :href="activeBoard.artifactUrls.gerbers_zip"
          :download="`${activeBoard.board_id}_gerbers.zip`"
          class="btn ctrl-sm"
        >
          <StudioIcon name="download" :size="11" /> Gerbers (.zip)
        </a>
        <a
          v-if="activeBoard.artifactUrls?.kicad_zip"
          :href="activeBoard.artifactUrls.kicad_zip"
          :download="`${activeBoard.board_id}_kicad.zip`"
          class="btn ctrl-sm"
        >
          <StudioIcon name="download" :size="11" /> KiCad (.zip)
        </a>
        <a
          v-if="activeBoard.artifactUrls?.bom_csv"
          :href="activeBoard.artifactUrls.bom_csv"
          :download="`${activeBoard.board_id}_bom.csv`"
          class="btn ctrl-sm"
        >
          <StudioIcon name="download" :size="11" /> BOM (.csv)
        </a>
        <a
          v-if="activeBoard.artifactUrls?.pnp_csv"
          :href="activeBoard.artifactUrls.pnp_csv"
          :download="`${activeBoard.board_id}_pnp.csv`"
          class="btn ctrl-sm"
        >
          <StudioIcon name="download" :size="11" /> PnP (.csv)
        </a>
        <a
          v-if="ecad?.constraintsUrl"
          :href="ecad.constraintsUrl"
          download="pcb_constraints.json"
          class="btn ctrl-sm"
        >
          <StudioIcon name="blueprint" :size="11" /> {{ tr('Constraints') }}
        </a>
        <button
          class="btn ctrl-sm"
          title="Highlight this PCB assembly inside the 3D viewport"
          @click="$emit('select-part', activeBoard.board_id)"
        >
          <StudioIcon name="focus" :size="11" /> {{ tr('Focus in 3D') }}
        </button>
      </div>

      <!-- Searchable BOM & Pick-and-Place -->
      <div class="section-title" style="margin-top: 12px;">
        <span>{{tr('Bill of materials')}} ({{ filteredBom.length }}/{{ activeBoard.bom.length }})</span>
      </div>
      <div style="margin-bottom: 8px;">
        <input
          v-model="bomQuery"
          type="search"
          class="input-sm"
          style="width: 100%;"
          :placeholder="tr('Filter components')"
        />
      </div>

      <div class="ecad-bom-list">
        <div v-for="item in filteredBom" :key="item.designator" class="ecad-bom-row">
          <div class="ecad-bom-main">
            <span class="ecad-refdes">{{ item.designator }}</span>
            <span class="ecad-val">{{ item.value || item.comment || "—" }}</span>
            <span class="ecad-fp">{{ item.footprint }}</span>
          </div>
          <div class="ecad-bom-meta">
            <span class="ecad-xy">
              {{ item.layer.toUpperCase() }}
              <template v-if="item.x_mm != null && item.y_mm != null">
                ({{ fmtNum(item.x_mm, 1) }}, {{ fmtNum(item.y_mm, 1) }})
              </template>
            </span>
            <a
              v-if="item.jlcpcb_part"
              :href="`https://jlcpcb.com/partdetail/${encodeURIComponent(item.jlcpcb_part)}`"
              target="_blank"
              rel="noopener"
              class="ecad-lcsc-pill"
              title="Inspect part on JLCPCB"
              @click.stop
            >
              {{ item.jlcpcb_part }}
            </a>
          </div>
        </div>
      </div>

      <!-- DRC & ERC Diagnostics -->
      <div v-if="activeBoard.drc_violations.length || activeBoard.erc_violations.length" style="margin-top: 12px;">
        <div class="section-title">
          <span>{{tr('Diagnostics')}} ({{ activeBoard.drc_violations.length }} DRC · {{ activeBoard.erc_violations.length }} ERC)</span>
          <button class="tiny-btn" @click="showDiagnostics = !showDiagnostics">
            {{ showDiagnostics ? "Hide" : "Show" }}
          </button>
        </div>

        <template v-if="showDiagnostics">
          <div
            v-for="(v, idx) in [...activeBoard.drc_violations, ...activeBoard.erc_violations]"
            :key="idx"
            class="list-card"
            :class="{ fail: v.severity === 'error' }"
            style="margin-bottom: 6px;"
          >
            <div class="list-card-head">
              <span style="font-family: var(--font-mono); font-size: 11px;">{{ v.type }}</span>
              <span class="pill" :class="v.severity === 'error' ? 'fail' : 'warn'">
                {{ v.source }} · {{ v.severity }}
              </span>
            </div>
            <div class="list-card-detail">{{ v.message }}</div>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { computed, ref, watch } from "vue";
import StudioIcon from "./StudioIcon.vue";
import { fmtNum, humanizeLabel } from "../utils/format";
import type { ProjectManifest } from "../types";

const props = defineProps<{
  project: ProjectManifest | null;
}>();

const emit = defineEmits<{
  (e: "select-part", partId: string): void;
  (
    e: "open-lightbox",
    payload: {
      items: Array<{ url: string; title: string; subtitle?: string; isBlueprint?: boolean }>;
      index: number;
    }
  ): void;
}>();

const selectedBoardId = ref<string | null>(null);
const viewMode = ref<"pcb_top" | "pcb_bottom" | "schematic" | "preview_3d">("pcb_top");
const bomQuery = ref("");
const showDiagnostics = ref(false);
const rebuilding = ref(false);
const rebuildMsg = ref<string | null>(null);
const rebuildErr = ref(false);

const ecad = computed(() => props.project?.ecad || null);
const boards = computed(() => ecad.value?.report?.boards || []);
const constraintBoards = computed(() => ecad.value?.constraints?.boards || []);
const hasAnyEcad = computed(() => boards.value.length > 0 || constraintBoards.value.length > 0);

const activeBoard = computed(() => {
  if (!boards.value.length) return null;
  return boards.value.find((b) => b.board_id === selectedBoardId.value) || boards.value[0];
});

const activeConstraint = computed(() => {
  if (!activeBoard.value) return null;
  return constraintBoards.value.find((c) => c.board_id === activeBoard.value?.board_id) || null;
});

watch(
  () => props.project?.id,
  () => {
    selectedBoardId.value = boards.value[0]?.board_id || null;
    bomQuery.value = "";
    rebuildMsg.value = null;
    rebuildErr.value = false;
  }
);

const viewTabs = computed(() => {
  const urls = activeBoard.value?.artifactUrls || {};
  return [
    { id: "pcb_top" as const, label: "PCB Top", url: urls.pcb_top_svg || null },
    { id: "pcb_bottom" as const, label: "Bottom", url: urls.pcb_bottom_svg || null },
    { id: "schematic" as const, label: "Schematic", url: urls.schematic_svg || null },
    { id: "preview_3d" as const, label: "3D", url: urls.preview_3d_png || null },
  ];
});

const activeViewUrl = computed(() => {
  const found = viewTabs.value.find((t) => t.id === viewMode.value && t.url);
  if (found) return found.url;
  return viewTabs.value.find((t) => t.url)?.url || null;
});

const activeViewTitle = computed(() => {
  const b = activeBoard.value;
  const label = b?.label || humanizeLabel(b?.board_id || "PCB");
  const modeLabel = viewTabs.value.find((t) => t.id === viewMode.value)?.label || "PCB";
  return `${label} — ${modeLabel}`;
});

const jlcpcbMatchedCount = computed(
  () => (activeBoard.value?.bom || []).filter((r) => Boolean(r.jlcpcb_part)).length
);

const filteredBom = computed(() => {
  const list = activeBoard.value?.bom || [];
  const q = bomQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (r) =>
      r.designator.toLowerCase().includes(q) ||
      r.value.toLowerCase().includes(q) ||
      r.comment.toLowerCase().includes(q) ||
      r.footprint.toLowerCase().includes(q) ||
      r.jlcpcb_part.toLowerCase().includes(q)
  );
});

function openEcadLightbox() {
  const b = activeBoard.value;
  if (!b) return;
  const label = b.label || humanizeLabel(b.board_id);
  const sub = `${fmtNum(b.dims_mm?.width, 1)} × ${fmtNum(b.dims_mm?.height, 1)} mm · ${b.component_count} parts · ${b.track_count} tracks · ${b.drc_errors} DRC err`;
  const items = viewTabs.value
    .filter((t) => Boolean(t.url))
    .map((t) => ({
      url: t.url as string,
      title: `${label} — ${t.label}`,
      subtitle: sub,
      isBlueprint: t.id === "schematic",
    }));
  const idx = Math.max(
    0,
    items.findIndex((it) => it.url === activeViewUrl.value)
  );
  if (items.length) {
    emit("open-lightbox", { items, index: idx });
  }
}

async function triggerRebuild() {
  if (!props.project || rebuilding.value) return;
  rebuilding.value = true;
  rebuildMsg.value = null;
  rebuildErr.value = false;
  try {
    const res = await fetch(`/api/ecad/rebuild/${encodeURIComponent(props.project.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    rebuildMsg.value = "Autoroute, KiCad DRC, and 3D assembly completed.";
  } catch (err) {
    rebuildErr.value = true;
    rebuildMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    rebuilding.value = false;
  }
}
</script>
