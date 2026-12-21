<template>
  <section class="pane-right" :data-tab="activeTab" :class="{'full-review':mode==='review','blueprint-page':mode==='blueprint'}">
    <nav v-if="mode!=='model' && tabs.length > 1" class="mode-switch inspector-tabs">
      <button v-for="item in tabs" :key="item.tab" :class="{chosen:activeTab===item.tab}" :aria-pressed="activeTab===item.tab" @click="$emit('set-tab',item.tab)">
       <StudioIcon :name="tabIcon[item.tab]" :size="17"/> {{tr(item.label)}} <span v-if="item.count" class="attention">{{item.count}}</span>
      </button>
    </nav>
    <div v-if="mode==='review'" class="review-head">
      <div>
        <strong><StudioIcon name="focus" :size="17"/> {{tr('Reference match')}}</strong>
        <span v-if="belowTarget(project).length" class="signal">{{tr('Below target')}} · {{belowTarget(project).length}} / {{diffs.length}}</span>
        <span v-else>{{diffs.length ? tr('Views')+' · '+diffs.length : '—'}}</span>
      </div>
      <div><strong><StudioIcon name="cube" :size="17"/> {{tr('Geometry')}}</strong><span>{{needsFitCheck ? tr('Recheck') : geo ? tr(geo.passed?'Passed':'Check failed') : '—'}}</span></div>
      <div><strong><StudioIcon name="palette" :size="17"/> {{tr('Textures')}}</strong><span>{{tex ? tr(tex.passed?'Passed':'Check failed') : '—'}}</span></div>
      <div class="action-row">
        <button class="btn" :aria-label="tr('Pin note')" :title="tr('Pin note')" @click="$emit('pin',activeDiff?.id)"><StudioIcon name="pin"/> {{ tr('Pin note') }}</button>
        <button v-if="project?.tomlFile && !project.archived && !project.pipeline?.active" class="btn edit-model" :class="{primary:activeTab!=='diffs'}" @click="$emit('request-changes')"><StudioIcon name="edit"/> {{tr(project.managed?'Edit project':'Edit model')}}</button>
        <span id="review-actions" v-if="activeTab==='diffs'"></span>
        <button class="btn copy-notes" :aria-label="tr(copiedBrief?'Copied':'Copy AI fix brief')" :title="tr(copiedBrief?'Copied':'Copy AI fix brief')" @click="copyAiBrief"><StudioIcon :name="copiedBrief?'check':'copy'" :size="17"/><span>{{tr(copiedBrief?'Copied':'Copy brief')}}{{briefNotes.length?' + '+briefNotes.length:''}}</span></button>
      </div>
    </div>
    <VerdictBadges v-if="mode==='review' && project?.produceVerdicts" :verdicts="project.produceVerdicts" compact style="margin: 8px 12px 0;" />
    <div class="panel-scroll" :class="{'brain-container':activeTab==='brain'}" :key="activeTab">
      <ModelFacts v-if="project && (activeTab==='blueprint'||activeTab==='verify')" :project/>
      <button v-if="activeTab==='blueprint'  && project?.tomlFile" class="btn primary edit-source" @click="$emit('edit')">
        <StudioIcon name="edit" :size="17"/> {{ tr('Edit blueprint') }}
      </button>

      <!-- TAB 1: BLUEPRINT 2D & SOLVED CONSTRAINTS -->
      <template v-if="activeTab === 'blueprint'">
        <!-- Hero Health Summary Card -->
        <div v-if="bp" class="hero-health-card">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
            <div>
              <div style="font-size: 13px; font-weight: 700; color: var(--text-main);">
                {{ project?.displayName || (/[A-Z\s]/.test(project?.name || bp.name || "") ? (project?.name || bp.name) : humanizeLabel(project?.name || bp.name)) }}
              </div>
              <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
                {{ bp.parts.length }} {{tr('blueprint entries')}} · {{ bp.joints.length }} {{tr('joints')}} · {{massDisplayG!=null ? tr(mech?'Mesh estimate':'Blueprint estimate'):''}} {{ massDisplayG != null ? (massDisplayG >= 1000 ? `${(massDisplayG / 1000).toFixed(2)} kg` : `${fmtNum(massDisplayG, 1)} g`) : units }}
              </div>
            </div>
            <span class="pill" :class="bp.passed ? 'pass' : 'fail'">
              <StudioIcon :name="bp.passed ? 'check-circle' : 'alert'" :size="12" />
              {{ passedConstraints }}/{{ bp.constraints.length }} {{ tr('Passed') }}
            </span>
          </div>
          <div class="progress-bar">
            <div
              class="progress-fill"
              :class="bp.passed ? '' : 'fail'"
              :style="{ width: `${bp.constraints.length ? Math.round((passedConstraints / bp.constraints.length) * 100) : 100}%` }"
            />
          </div>
        </div>

        <div
          v-if="project?.svgUrl"
          class="blueprint-preview-card"
          role="button"
          tabindex="0"
          :title="tr('Zoom')"
          @click="openBlueprintLightbox"
          @keydown.enter="openBlueprintLightbox"
          @keydown.space.prevent="openBlueprintLightbox"
        >
          <div class="blueprint-preview-bar">
            <span class="blueprint-preview-bar-title">
              <StudioIcon name="blueprint" :size="13" />
              <span>{{ tr('2D Orthographic Sheet') }}</span>
            </span>
            <span class="blueprint-expand-cta">
              <StudioIcon name="maximize" :size="11" />
              <span>{{ tr('Expand CAD') }}</span>
            </span>
          </div>
          <div class="blueprint-preview-stage">
            <img :src="project.svgUrl" :alt="tr('2D Orthographic Sheet')" loading="lazy" decoding="async" />
            <span class="blueprint-preview-hint">
              <StudioIcon name="zoom-in" :size="11" /> {{ tr('Zoom') }}
            </span>
          </div>
        </div>

        <div v-if="bp" class="stat-grid">
          <div class="stat-card">
            <div class="stat-label">{{tr('Envelope')}} ({{ units }})</div>
            <div class="stat-value">
              {{ bp.envelope ? `${fmtNum(bp.envelope.width, 1)} × ${fmtNum(bp.envelope.height, 1)} × ${fmtNum(bp.envelope.depth, 1)}` : "—" }}
            </div>
            <div class="stat-sub">
              <template v-if="envelopeMetaParts.length">{{ envelopeMetaParts.join(" · ") }}</template>
              <template v-else>{{ tr('Envelope solved') }}</template>
            </div>
          </div>

          <div class="stat-card">
            <div class="stat-label">{{ tr('Mass & Stability') }}</div>
            <div class="stat-value">
              {{ massDisplayG != null ? (massDisplayG >= 1000 ? `${(massDisplayG / 1000).toFixed(2)} kg` : `${fmtNum(massDisplayG, 1)} g`) : "—" }}
            </div>
            <div class="stat-sub" :style="{ color: stabilityPassed === false ? 'var(--red)' : 'var(--green)' }">
              <template v-if="mech">
                {{ tr(mech.passed ? "Stable" : "Tip risk") }} · {{ tr('Margin') }}
                {{ mech.min_tip_margin_mm >= 0 ? "+" : "" }}{{ fmtNum(mech.min_tip_margin_mm, 1) }}{{ units }} · {{ tr('Mesh') }}
              </template>
              <template v-else-if="bp.mass_balance">
                {{ tr(bp.mass_balance.stable ? "Stable" : "Unstable") }} · {{tr('Open margin')}}
                +{{ fmtNum(bp.mass_balance.worst_open_margin ?? bp.mass_balance.closed_margin, 1) }}{{ units }}
              </template>
            </div>
          </div>

          <div class="stat-card">
            <div class="stat-label">{{ tr('Solved Constraints') }}</div>
            <div class="stat-value" :style="{ color: bp.passed ? 'var(--green)' : 'var(--red)' }">
              {{ passedConstraints }}/{{ bp.constraints.length }}
            </div>
            <div class="stat-sub">{{ bp.passed ? tr("Checks passed") : bp.fail_count + " " + tr("failed") }}</div>
          </div>

          <div class="stat-card">
            <div class="stat-label">{{ tr('Assembly Spec') }}</div>
            <div class="stat-value">{{ bp.parts.length }} {{tr('blueprint entries')}} · {{ bp.joints.length }} {{ tr('joints') }}</div>
            <div class="stat-sub">{{ project?.category }} · hash {{ bp.spec_hash?.slice(0, 8) || "local" }}</div>
          </div>
        </div>

        <div v-if="project?.recursiveReport" class="list-card" style="border-color: rgba(56, 189, 248, 0.32); margin-bottom: 10px;">
          <div class="list-card-head">
            <span style="color: var(--cyan);">{{ tr('Subassemblies') }}</span>
            <span class="pill" :class="(project.recursiveReport as any).passed !== false ? 'pass' : 'fail'">
              {{ (project.recursiveReport as any).passed !== false ? "CONTRACTS PASS" : "CHECK" }}
            </span>
          </div>
          <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10.5px;">
            {{ tr('Blueprint') }} {{ (project.recursiveReport as any).blueprint_count ?? (project.subParts?.length || 0) + 1 }} {{ tr('Total mass') }} {{ Number((project.recursiveReport as any).total_mass_g ?? bp?.mass_balance?.total_mass_g ?? 0).toFixed(1) }}g
          </div>
        </div>

        <div v-if="!bp && project?.planReport" class="list-card" style="margin-bottom: 10px;">
          <div class="list-card-head">
            <span style="color: var(--cyan);">{{ tr('Project overview') }}</span>
            <span class="pill cyan">{{ tr('Live') }}</span>
          </div>
          <div class="list-card-detail">
            {{ tr('Missing views') }} {{ ((project.planReport as any).missing_views || []).length }} {{ tr('Decisions') }} {{ ((project.planReport as any).decision_directions || []).length }}
          </div>
        </div>

        <div v-if="bp?.description" class="list-card" style="margin-bottom: 12px;">
          <div class="stat-label">{{ tr('Design Brief') }}</div>
          <div class="list-card-detail" style="color: var(--text-main);">{{ bp.description }}</div>
        </div>

        <div v-if="bp" class="section-title">
          <span>{{tr('Constraints')}} ({{ bp.constraints.length }})</span>
          <span class="pill" :class="bp.passed ? 'pass' : 'fail'">{{ tr(bp.passed ? "Passed" : "Check failed") }}</span>
        </div>

        <div
          v-for="c in bp?.constraints || []"
          :key="c.index"
          class="list-card"
          :class="{ fail: !c.passed }"
        >
          <div class="list-card-head">
            <span>{{ c.summary }}</span>
            <span class="pill" :class="c.passed ? 'pass' : 'fail'">
              {{ c.passed ? `+${fmtNum(c.margin, 2)}` : `FAIL` }}
            </span>
          </div>
          <div class="list-card-detail">{{ c.detail }}</div>
        </div>
      </template>

      <!-- TAB 1B: HEADLESS ECAD / PCB SCHEMATIC, COPPER, BOM & DRC -->
      <template v-else-if="activeTab === 'ecad'">
        <ElectronicsPanel
          :project="project"
          @select-part="$emit('select-part', $event)"
          @open-lightbox="$emit('open-lightbox', $event)"
        />
      </template>

      <!-- TAB 2: WRONGNEBULA RED/BLUE DIFFS & REFERENCES -->
      <template v-else-if="activeTab === 'diffs'">
        <slot name="comparison"/>
        <div v-if="diffs.length === 0" class="list-card">
          <div class="list-card-detail">
            {{tr("No measured reference comparison yet. You can still inspect the model or pin a note.")}}
            <details><summary>{{tr('How to generate a comparison')}}</summary>
            <code>bluedraft diff-edges --ref ref_front.jpg --glb model.glb --view front --out diff_front.png</code></details>
          </div>
        </div>

        <template v-else>
          <div class="diffs-toolbar">
            <div class="diffs-view-chips">
              <button
                v-for="d in diffs"
                :key="d.id"
                class="btn ctrl-sm"
                :class="{ active: activeDiff?.id === d.id }"
                @click="selectedDiffId = d.id"
              >
                <span>{{ viewLabel(d.label) }}</span>
                <span
                  v-if="d.report"
                  style="font-family: var(--font-mono); font-size: 10px;"
                  :style="{ color: (d.report.silhouette_iou??1)>=silhouetteTarget ? 'var(--green)' : 'var(--amber)' }"
                >
                  {{ fmtNum(d.report.silhouette_iou != null ? d.report.silhouette_iou * 100 : null, 1, "%") }}
                </span>
              </button>
            </div>

            <div class="seg-group ctrl-sm">
              <button class="seg-btn" :class="{ active: compareMode === 'side' }" @click="compareMode = 'side'">
                {{ tr('Side-by-Side') }}
              </button>
              <button class="seg-btn" :class="{ active: compareMode === 'swipe' }" @click="compareMode = 'swipe'">
                {{ tr('Swipe') }}
              </button>
            </div>
          </div>

          <template v-if="activeDiff">
            <!-- Interactive Swipe or Side-by-Side Comparator -->
            <div v-if="compareMode === 'swipe'" style="margin-bottom: 10px;">
              <div
                ref="compareBox"
                class="compare-box"
                @pointerdown="startSwipe"
                @pointermove="moveSwipe"
                @pointerup="endSwipe"
              >
                <div v-if="activeDiff.overlayUrl" class="diff-img-stage">
                  <div class="diff-square-frame">
                    <img
                      class="compare-layer"
                      :src="activeDiff.overlayUrl"
                      :alt="tr('Red/Blue Edge Diff')"
                    />
                    <div
                      v-if="activeClusterBox"
                      class="drift-cluster-box"
                      :style="activeClusterBox.style"
                    >
                      <span>{{ activeClusterBox.label }}</span>
                    </div>
                  </div>
                </div>
                <img
                  v-if="activeDiff.referenceUrl"
                  class="compare-layer"
                  :src="activeDiff.referenceUrl"
                  :alt="tr('Reference')"
                  :style="{ clipPath: `inset(0 ${100 - swipePct}% 0 0)` }"
                />
                <template v-if="activeDiff.referenceUrl && activeDiff.overlayUrl">
                  <div class="compare-divider" :style="{ left: `${swipePct}%` }">
                    <div class="compare-handle">⇆</div>
                  </div>
                  <div class="compare-label left">{{ tr('Reference') }}</div>
                  <div class="compare-label right">{{ tr('Red/Blue Edge Diff') }}</div>
                </template>
              </div>
              <div v-if="activeDiff.referenceUrl && activeDiff.overlayUrl" style="display: flex; align-items: center; gap: 8px; margin-top: 6px;">
                <span class="slider-label">{{ tr('Reference') }}</span>
                <input v-model.number="swipePct" :aria-label="tr('Swipe')" type="range" min="0" max="100" step="1" />
                <span class="slider-label">{{ tr('Differences') }}</span>
              </div>
            </div>

            <div v-else class="side-by-side" style="margin-bottom: 10px;">
              <div>
                <div class="stat-label" style="margin-bottom: 4px;">{{ tr('Reference') }}</div>
                <button
                  v-if="activeDiff.referenceUrl"
                  type="button"
                  class="side-by-side-btn"
                  :title="tr('Zoom')"
                  @click="openActiveDiffLightbox(0)"
                >
                  <img :src="activeDiff.referenceUrl" :alt="tr('Reference')" />
                </button>
                <div v-else class="list-card-detail">{{ tr('No matched reference image') }}</div>
              </div>
              <div>
                <div class="stat-label" style="margin-bottom: 4px;">{{ tr('Red/Blue Edge Diff') }}</div>
                <button
                  v-if="activeDiff.overlayUrl"
                  type="button"
                  class="side-by-side-btn diff-img-stage"
                  :title="tr('Zoom')"
                  @click="openActiveDiffLightbox(1)"
                >
                  <div class="diff-square-frame">
                    <img :src="activeDiff.overlayUrl" :alt="tr('Red/Blue Edge Diff')" />
                    <div
                      v-if="activeClusterBox"
                      class="drift-cluster-box"
                      :style="activeClusterBox.style"
                    >
                      <span>{{ activeClusterBox.label }}</span>
                    </div>
                  </div>
                </button>
              </div>
            </div>

            <!-- Quantitative Metrics (when diff_*.json report is present) -->
            <div v-if="activeDiff.report" class="stat-grid">
              <div class="stat-card">
                <div class="stat-label">{{ tr('Silhouette IoU') }}</div>
                <div class="stat-value" :style="{ color: (activeDiff.report.silhouette_iou ?? 0) >= 0.85 ? 'var(--green)' : 'var(--amber)' }">
                  {{ fmtNum(activeDiff.report.silhouette_iou, 4) }}
                </div>
                <div class="stat-sub">{{ tr('Pass threshold ≥ 0.85') }}</div>
              </div>

              <div class="stat-card">
                <div class="stat-label">{{ tr('Chamfer Distance') }}</div>
                <div class="stat-value">
                  {{ fmtNum(activeDiff.report.chamfer_px, 2, " px") }}
                </div>
                <div class="stat-sub">
                  {{ activeDiff.report.chamfer_units != null ? `${fmtNum(activeDiff.report.chamfer_units, 3)} ${units}` : "pixel-space only" }}
                </div>
              </div>

              <div class="stat-card">
                <div class="stat-label">Edge F1 @ 2px</div>
                <div class="stat-value">{{ fmtNum(activeDiff.report.edge_f1_2px != null ? activeDiff.report.edge_f1_2px * 100 : null, 1, "%") }}</div>
                <div class="stat-sub">{{ tr('Tight contour lock') }}</div>
              </div>

              <div class="stat-card">
                <div class="stat-label">Edge F1 @ 4px</div>
                <div class="stat-value">{{ fmtNum(activeDiff.report.edge_f1_4px != null ? activeDiff.report.edge_f1_4px * 100 : null, 1, "%") }}</div>
                <div class="stat-sub">{{ tr('Macro contour lock') }}</div>
              </div>
            </div>

            <!-- Drift Clusters (hover or click to highlight quadrant on Edge Diff) -->
            <div v-if="activeDiff.report?.worst_drift_clusters?.length" class="section-title">
              <span>{{ tr('Top Drift Clusters') }}</span>
              <span v-if="pinnedClusterIdx !== null" class="drift-clear-link" @click="pinnedClusterIdx = null">{{ tr('Clear highlight') }}</span>
            </div>
            <button
              v-for="(cl, idx) in activeDiff.report?.worst_drift_clusters?.slice(0, 4) || []"
              :key="idx"
              type="button"
              class="list-card drift-cluster-card"
              :class="{ active: highlightedClusterIdx === idx }"
              @pointerenter="hoveredClusterIdx = idx"
              @pointerleave="hoveredClusterIdx = null"
              @click="pinnedClusterIdx = pinnedClusterIdx === idx ? null : idx"
            >
              <div class="list-card-head">
                <span>{{ cl.quadrant }}</span>
                <span class="pill" :class="cl.severity > 4 ? 'warn' : 'pass'">
                  sev {{ fmtNum(cl.severity, 2) }}
                </span>
              </div>
              <div class="list-card-detail">
                {{tr('Center')}} ({{ fmtNum(cl.units_center?.[0], 1) }}, {{ fmtNum(cl.units_center?.[1], 1) }} {{ units }}) ·
                Ref unmatched {{ cl.unmatched_ref_edge_px }}px · Cand {{ cl.unmatched_cand_edge_px }}px
              </div>
            </button>
          </template>
        </template>

        <!-- 2D Vector Decals Strip (Stage 6) -->
        <div v-if="project?.decals?.length" class="section-title">
          <span>{{tr('Decals')}} ({{ project.decals.length }})</span>
        </div>
        <div v-if="project?.decals?.length" class="media-thumb-grid">
          <button
            v-for="(d, idx) in project.decals"
            :key="d.name"
            type="button"
            class="media-thumb-card contain"
            @click="openGalleryLightbox('decals', idx)"
          >
            <img :src="d.url" :alt="d.name" loading="lazy" decoding="async" />
            <div class="media-thumb-caption">{{ humanizeLabel(d.key) }}</div>
          </button>
        </div>

        <!-- Metal 3 / Look-Dev Renders Strip (Stage 7) -->
        <div v-if="project?.renders?.length" class="section-title">
          <span>{{tr('Renders')}} ({{ project.renders.length }})</span>
        </div>
        <div v-if="project?.renders?.length" class="media-thumb-grid">
          <button
            v-for="(rd, idx) in project.renders"
            :key="rd.name"
            type="button"
            class="media-thumb-card"
            @click="openGalleryLightbox('renders', idx)"
          >
            <img :src="rd.url" :alt="rd.name" loading="lazy" decoding="async" />
            <div class="media-thumb-caption">{{ humanizeLabel(rd.key) }}</div>
          </button>
        </div>

        <!-- Reference Gallery -->
        <div v-if="project?.refs.length" class="section-title">
          <span>{{tr('Reference images')}} ({{ project.refs.length }})</span>
        </div>
        <div v-if="project?.refs.length" class="media-thumb-grid cols-3">
          <button
            v-for="(r, idx) in project.refs"
            :key="r.name"
            type="button"
            class="media-thumb-card"
            @click="openGalleryLightbox('refs', idx)"
          >
            <img :src="r.url" :alt="r.name" loading="lazy" decoding="async" />
            <div class="media-thumb-caption">{{ humanizeLabel(r.key) }}</div>
          </button>
        </div>
      </template>

      <!-- TAB 3: GEO + TEX VERIFICATION -->
      <template v-else-if="activeTab === 'verify'">
        <VerdictBadges v-if="project?.produceVerdicts" :verdicts="project.produceVerdicts" default-open style="margin-bottom: 10px;" />
        <MateChecks :rows="fitRows" />
        <!-- Geometry Verification -->
        <div class="section-title" style="margin-top: 2px;">
          <span>{{ tr('Geometry & Kinematics') }}</span>
          <span v-if="needsFitCheck" class="pill">{{ tr('Recheck') }}</span>
          <span v-else-if="geo" class="pill" :class="geo.passed ? 'pass' : 'fail'">
            {{ geo.passed ? "PASS (0 P0)" : `FAIL (${geo.p0_count} P0)` }}
          </span>
        </div>

        <div v-if="!geo" class="list-card">
          <div class="list-card-detail">
            {{ charReport ? tr('Untested (unknown) · no static mesh GeoVerifyReport') : tr('No report') }} · <code>geo_*.json</code>
          </div>
        </div>

        <template v-else>
          <div class="hero-health-card">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <span style="font-weight: 700; font-size: 12.5px;">{{ tr('Watertight Integrity') }}</span>
              <span class="pill" :class="geo.watertight_meshes === geo.mesh_count ? 'pass' : 'fail'">
                {{ geo.watertight_meshes }}/{{ geo.mesh_count }} {{ tr('Meshes') }}
              </span>
            </div>
            <div class="progress-bar">
              <div
                class="progress-fill"
                :class="geo.watertight_meshes === geo.mesh_count ? '' : 'fail'"
                :style="{ width: `${geo.mesh_count ? Math.round((geo.watertight_meshes / geo.mesh_count) * 100) : 0}%` }"
              />
            </div>
            <div style="font-size: 11px; color: var(--text-muted); display: flex; justify-content: space-between;">
              <span>{{ geo.total_tris.toLocaleString(locale) }} {{ tr('triangles') }}</span>
              <span>Z-Fighting {{ fmtNum(geo.zfight_total_area, 2) }} {{ units }}² · Drift ≤ {{ fmtNum(geo.blueprint_drift_max, 2) }}{{ units }}</span>
            </div>
          </div>

          <!-- Compact Collapsible Kinematic Layer Connectivity Summary -->
          <div v-if="(geo.layer_connectivity?.length || 0) > 0" class="layer-summary-card">
            <button
              type="button"
              class="layer-summary-toggle"
              @click="layersExpanded = !layersExpanded"
            >
              <span style="display: inline-flex; align-items: center; gap: 6px;">
                <StudioIcon :name="layersExpanded || failedLayerCount > 0 ? 'chevron-down' : 'chevron-right'" :size="13" style="color: var(--text-dim);" />
                <span>{{tr('Kinematic layers')}} ({{ geo.layer_connectivity.length }})</span>
              </span>
              <span class="pill" :class="failedLayerCount === 0 ? 'pass' : 'fail'">
                {{ failedLayerCount === 0 ? `All ${geo.layer_connectivity.length} CC=1 Pass` : `${failedLayerCount} Failed` }}
              </span>
            </button>
            <div v-if="layersExpanded || failedLayerCount > 0" class="layer-pill-grid">
              <span
                v-for="lc in geo.layer_connectivity"
                :key="lc.layer"
                class="layer-pill"
                :class="{ fail: !lc.passed }"
                :title="`${lc.layer}: CC=${lc.components} (${lc.mesh_count} meshes)`"
              >
                {{ lc.layer }} · CC={{ lc.components }}
              </span>
            </div>
          </div>

          <!-- Compact Collapsible Sweep Clearance Summary -->
          <div v-if="(geo.sweep_checks?.length || 0) > 0" class="layer-summary-card">
            <button
              type="button"
              class="layer-summary-toggle"
              @click="sweepsExpanded = !sweepsExpanded"
            >
              <span style="display: inline-flex; align-items: center; gap: 6px;">
                <StudioIcon :name="sweepsExpanded || failedSweepCount > 0 ? 'chevron-down' : 'chevron-right'" :size="13" style="color: var(--text-dim);" />
                <span>{{tr('Kinematic sweeps')}} ({{ geo.sweep_checks.length }})</span>
              </span>
              <span class="pill" :class="failedSweepCount === 0 ? 'pass' : 'fail'">
                {{ failedSweepCount === 0 ? `All ${geo.sweep_checks.length} Clear` : `${failedSweepCount} Collision` }}
              </span>
            </button>
            <div v-if="sweepsExpanded || failedSweepCount > 0" class="layer-pill-grid">
              <span
                v-for="sw in geo.sweep_checks"
                :key="sw.joint_id"
                class="layer-pill"
                :class="{ fail: !sw.passed }"
                :title="`${sw.joint_id}: ${sw.steps} steps (${sw.moving_meshes} moving vs ${sw.obstacle_meshes} obstacle)`"
              >
                {{ sw.joint_id }} · {{ sw.passed ? `${sw.steps}st` : "COLLISION" }}
              </span>
            </div>
          </div>

          <div
            v-for="(d, idx) in (geo.defects || [])"
            :key="idx"
            class="list-card fail"
            style="cursor: pointer;"
            @click="d.location && $emit('focus-point', d.location)"
          >
            <div class="list-card-head">
              <span>{{ d.severity }} · {{ d.part || d.category || "defect" }}</span>
              <span v-if="d.location" class="pill cyan">{{ tr('Focus in 3D') }}</span>
            </div>
            <div class="list-card-detail">{{ d.message }}</div>
          </div>
        </template>

        <!-- Character Motion & Rig Verification (strictly separate from static GeoVerifyReport) -->
        <template v-if="charReport">
          <div class="section-title" style="margin-top: 10px;">
            <span>{{ tr('Character Motion & Rig') }}</span>
            <span class="pill" :class="charReport.integrity_mismatch ? 'fail' : charReport.motion_verification?.passed ? 'pass' : charReport.motion_verification?.needs_recheck ? 'warn' : 'fail'">
              {{
                charReport.integrity_mismatch
                  ? "INTEGRITY MISMATCH"
                  : charReport.motion_verification?.passed
                    ? "MOTION VERIFIED"
                    : charReport.motion_verification?.needs_recheck
                      ? "NEEDS RECHECK"
                      : "UNVERIFIED"
              }}
            </span>
          </div>
          <div class="hero-health-card">
            <template v-if="charReport.integrity_mismatch">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <span style="font-weight: 700; font-size: 12.5px; color: var(--red, #e11d48);">{{ tr('Stale or Modified Evidence') }}</span>
                <code style="font-size: 10.5px; color: var(--text-muted);">{{ charReport.actual_glb_sha256 ? String(charReport.actual_glb_sha256).slice(0, 12) : "missing" }}</code>
              </div>
              <div style="font-size: 11px; color: var(--text-muted); margin-top: 4px; line-height: 1.45;">
                {{ charReport.stale_reason || tr('Recorded motion metrics and mesh counts are hidden because actor.glb no longer matches its verified SHA-256 digest.') }}
              </div>
              <div style="font-size: 10.5px; color: var(--text-dim); margin-top: 6px;">
                <template v-if="charReport.glb_sha256 && charReport.actual_glb_sha256 && charReport.glb_sha256 === charReport.actual_glb_sha256">
                  GLB SHA-256: <code>{{ String(charReport.actual_glb_sha256).slice(0, 12) }}</code> · report evidence mismatch
                </template>
                <template v-else>
                  Recorded GLB: <code>{{ String(charReport.glb_sha256 || "none").slice(0, 12) }}</code> ·
                  On disk: <code>{{ charReport.actual_glb_sha256 ? String(charReport.actual_glb_sha256).slice(0, 12) : "missing" }}</code>
                </template>
              </div>
            </template>
            <template v-else>
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <span style="font-weight: 700; font-size: 12.5px;">{{ tr('Measured GLB Geometry') }}</span>
                <code style="font-size: 10.5px; color: var(--text-muted);">{{ String(charReport.actual_glb_sha256 || charReport.glb_sha256 || "").slice(0, 12) }}</code>
              </div>
              <div v-if="charReport.measured_geometry" style="font-size: 11px; color: var(--text-muted); display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px;">
                <span>{{ charReport.measured_geometry.meshes }} meshes · {{ charReport.measured_geometry.primitives }} primitives · {{ charReport.measured_geometry.mesh_nodes }} nodes</span>
                <span>{{ Number(charReport.measured_geometry.unique_triangles || 0).toLocaleString(locale) }} unique tris · {{ Number(charReport.measured_geometry.instanced_triangles || 0).toLocaleString(locale) }} instanced tris</span>
              </div>
              <div v-if="charReport.motion_verification?.needs_recheck" style="font-size: 11px; color: var(--amber, #d97706); margin-top: 4px; line-height: 1.45;">
                {{ charReport.motion_verification.check_failure_reason === "needs_recheck:missing_sustained_reach_audit"
                  ? "Rehearse again in Human Studio to check the hand position throughout each hold."
                  : "Legacy export predates 60 Hz articulated-hand self-overlap verification. Re-rehearse in Human Studio to certify." }}
              </div>
              <div v-else-if="charReport.motion_verification?.passed === false && charReport.motion_verification?.check_failure_reason" style="font-size: 11px; color: var(--red, #e11d48); margin-top: 4px; line-height: 1.45;">
                Verification failed ({{ charReport.motion_verification.check_failure_reason }}).
              </div>
              <div v-if="charReport.motion_verification?.checks" style="font-size: 11px; color: var(--text-muted); margin-top: 6px; display: flex; flex-wrap: wrap; gap: 8px;">
                <span v-if="charReport.motion_verification.checks.min_outward_winding_ratio != null">
                  Outward winding {{ (Number(charReport.motion_verification.checks.min_outward_winding_ratio) * 100).toFixed(1) }}%
                </span>
                <span v-if="charReport.motion_verification.checks.body?.max_stance_foot_slip_mm != null">
                  Foot slip {{ Number(charReport.motion_verification.checks.body.max_stance_foot_slip_mm).toFixed(2) }} mm
                </span>
                <span v-if="charReport.motion_verification.checks.min_hand_orb_hold_clearance_mm != null || charReport.motion_verification.checks.min_hand_orb_clearance_mm != null || charReport.motion_verification.checks.min_hand_prop_clearance_mm != null">
                  {{
                    charReport.motion_verification.checks.prop_placement_mode === 'fixed_world_near_reach' || charReport.motion_verification.checks.prop_placement_mode === 'fixed_world_contact_ik'
                      ? 'Fixed near-reach gap'
                      : charReport.motion_verification.checks.prop_placement_mode === 'auto_fitted_preview'
                        ? 'Preview orb gap'
                        : 'Fixed prop gap'
                  }}
                  {{ Number(charReport.motion_verification.checks.min_hand_orb_hold_clearance_mm ?? charReport.motion_verification.checks.min_hand_orb_clearance_mm ?? charReport.motion_verification.checks.min_hand_prop_clearance_mm).toFixed(1) }} mm
                  <template
                    v-if="
                      charReport.motion_verification.checks.min_hand_prop_clearance_mm != null &&
                      (charReport.motion_verification.checks.min_hand_orb_hold_clearance_mm ?? charReport.motion_verification.checks.min_hand_orb_clearance_mm) != null &&
                      Number(charReport.motion_verification.checks.min_hand_orb_hold_clearance_mm ?? charReport.motion_verification.checks.min_hand_orb_clearance_mm) - Number(charReport.motion_verification.checks.min_hand_prop_clearance_mm) >= 0.5
                    "
                  >
                    · plinth {{ Number(charReport.motion_verification.checks.min_hand_prop_clearance_mm).toFixed(1) }} mm
                  </template>
                  <template v-if="charReport.motion_verification.checks.prop_placement_mode === 'auto_fitted_preview' && Number(charReport.motion_verification.checks.prop_target_shift_mm || 0) > 0.5">
                    (shifted {{ Math.round(Number(charReport.motion_verification.checks.prop_target_shift_mm)) }} mm)
                  </template>
                  <template v-else-if="charReport.motion_verification.checks.prop_placement_mode === 'fixed_world_near_reach' || charReport.motion_verification.checks.prop_placement_mode === 'fixed_world_contact_ik'">
                    (shift 0 mm)
                  </template>
                </span>
                <span v-if="charReport.motion_verification.checks.face?.max_vor_slip_deg != null">
                  VOR {{ Number(charReport.motion_verification.checks.face.max_vor_slip_deg).toFixed(2) }}°
                </span>
              </div>
              <div style="font-size: 10.5px; color: var(--text-dim); margin-top: 6px;">
                {{ tr('Static watertight / z-fighting QA: untested (unknown).') }}
              </div>
            </template>
          </div>
        </template>

        <!-- Physics & Articulated Tip-Over Stability -->
        <template v-if="mech">
          <div class="section-title">
            <span>{{ tr('Physics & Stability') }}</span>
            <span class="pill" :class="mech.passed ? 'pass' : 'fail'">
              {{ mech.passed ? tr('STABLE') : tr('TIP RISK') }}
            </span>
          </div>
          <div class="stat-grid">
            <div class="stat-card">
              <div class="stat-label">{{ tr('Estimated Mass') }}</div>
              <div class="stat-value">
                {{ mech.total_mass_g >= 1000 ? `${(mech.total_mass_g / 1000).toFixed(2)} kg` : `${mech.total_mass_g.toFixed(1)} g` }}
              </div>
              <div class="stat-sub">
                {{ fmtNum(mech.total_volume_cm3, 1) }} cm³ · {{ new Set(mech.bom.map(b => b.part_id)).size }} {{ tr('parts') }}<template v-if="new Set(mech.bom.map(b => b.part_id)).size !== mech.bom.length"> ({{ mech.bom.length }} {{ tr('solids') }})</template>
              </div>
            </div>
            <div class="stat-card">
              <div class="stat-label">{{ tr('Min Tip Margin') }}</div>
              <div class="stat-value">
                {{ mech.min_tip_margin_mm >= 0 ? "+" : "" }}{{ fmtNum(mech.min_tip_margin_mm, 1) }} mm
              </div>
              <div class="stat-sub">
                {{ tr('Worst') }}: {{ mech.worst_pose }} ({{ mech.poses.length }} {{ tr('poses') }})
              </div>
            </div>
          </div>
          <div v-if="mech.bom.length" class="layer-summary-card">
            <div class="layer-summary-head">
              <span>{{ tr('Mass BOM') }}</span>
              <span class="pill cyan">{{ tr('Support') }} {{ fmtNum(mech.support_area_cm2, 1) }} cm²</span>
            </div>
            <div class="layer-chips">
              <span
                v-for="item in mech.bom.slice(0, 6)"
                :key="item.part_id + ':' + item.mesh_name"
                class="layer-chip pass"
                :title="`${item.mesh_name} · ${item.material_class} (${item.density_g_cm3} g/cm³)`"
              >
                {{ mech.bom.filter(b => b.part_id === item.part_id).length > 1 ? item.mesh_name : item.part_id }} · {{ item.mass_g >= 1000 ? `${(item.mass_g / 1000).toFixed(1)} kg` : `${item.mass_g.toFixed(1)} g` }} ({{ item.mass_pct.toFixed(0) }}%)
              </span>
              <span v-if="mech.bom.length > 6" class="layer-chip" style="color: var(--text-muted);">
                +{{ mech.bom.length - 6 }} {{ tr('other parts') }} ({{ Math.max(0, Math.round(mech.bom.slice(6).reduce((s, b) => s + b.mass_pct, 0))) }}%)
              </span>
            </div>
          </div>
        </template>

        <!-- Texture & PBR Verification -->
        <div class="section-title">
          <span>{{ tr('Texture / PBR QA') }}</span>
          <span v-if="tex" class="pill" :class="tex.passed ? 'pass' : 'fail'">
            {{ tex.passed ? "PASS (0 P0)" : `FAIL (${tex.p0_count} P0)` }}
          </span>
        </div>

        <div v-if="!tex" class="list-card">
          <div class="list-card-detail">{{tr('No report')}} · <code>tex_*.json</code></div>
        </div>

        <template v-else>
          <div class="stat-grid">
            <div class="stat-card">
              <div class="stat-label">{{ tr('Texel Density') }}</div>
              <div class="stat-value">
                {{ fmtNum(tex.texel_density_min, 1) }}–{{ fmtNum(tex.texel_density_max, 1) }} px/{{ units }}
              </div>
              <div class="stat-sub">Ratio {{ fmtNum(tex.texel_density_ratio, 2, "×") }}</div>
            </div>

            <div class="stat-card">
              <div class="stat-label">{{ tr('Materials & VRAM') }}</div>
              <div class="stat-value">
                {{ tex.material_count }} mat · {{ tex.texture_count }} tex
              </div>
              <div class="stat-sub">
                {{ fmtNum(tex.estimated_vram_mb, 1) }} MB {{ tr('uncompressed') }} · Normals {{ tex.normal_map_checks_passed ? "OK" : "ERR" }}
              </div>
            </div>
          </div>

          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width: 38%;">{{ tr('Mesh') }}</th>
                  <th style="width: 24%;">{{ tr('Class') }}</th>
                  <th style="width: 14%; text-align: right;">px/{{ units }}</th>
                  <th style="width: 12%; text-align: right;">Rgh</th>
                  <th style="width: 12%; text-align: right;">Mtl</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="m in tex.mesh_metrics"
                  :key="m.mesh_name"
                  style="cursor: pointer;"
                  :title="`${m.mesh_name} (${m.material_class || '—'})`"
                  @click="$emit('select-part', m.blueprint_part || m.mesh_name)"
                >
                  <td class="mono-truncate" :style="{ color: selectedPartId === (m.blueprint_part || m.mesh_name) ? 'var(--cyan)' : '' }">
                    {{ m.mesh_name }}
                  </td>
                  <td class="mono-truncate" style="color: var(--text-muted);">{{ m.material_class || "—" }}</td>
                  <td style="text-align: right;">{{ fmtNum(m.texel_density_px_per_unit, 1) }}</td>
                  <td style="text-align: right;">{{ fmtNum(m.mean_roughness, 2) }}</td>
                  <td style="text-align: right;">{{ fmtNum(m.mean_metallic, 2) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </template>

      <!-- TAB 4: HUMAN -> AI REVIEW PINS -->
      <template v-else-if="activeTab === 'reviews'">
        <div v-if="reviews.length === 0" class="list-card">
          <div class="list-card-detail">
            {{ tr('Pin a note on the model to start a review.') }}
          </div>
        </div>

        <div
          v-for="r in reviews"
          :key="r.id"
          class="list-card"
          :style="{ opacity: r.resolved ? 0.55 : 1 }"
        >
          <div class="list-card-head">
            <span style="cursor: pointer; color: var(--cyan);" @click="$emit('focus-point', r.point)">
              {{ r.part }}
            </span>
            <div style="display: flex; gap: 4px;">
              <span class="pill" :class="r.resolved ? 'pass' : r.severity === 'P0' ? 'fail' : 'warn'">
                {{ r.resolved ? "RESOLVED" : r.severity }}
              </span>
              <button class="tiny-btn" :title="tr('Focus camera')" @click="$emit('focus-point', r.point)">◎</button>
              <button class="tiny-btn" :title="tr('Toggle resolved')" @click="$emit('toggle-review', r.id)">✓</button>
              <button class="tiny-btn" :title="tr('Delete pin')" @click="$emit('delete-review', r.id)">✕</button>
            </div>
          </div>
          <div class="list-card-detail" style="color: var(--text-main); margin-top: 5px;">
            {{ r.note }}
          </div>
          <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10px; margin-top: 4px;">
            pos=({{ r.point.map((n) => n.toFixed(2)).join(", ") }} {{ r.units }})
          </div>
        </div>
      </template>

      <!-- TAB 5: DESIGN BRAIN (GBRAIN-COMPATIBLE KNOWLEDGE GRAPH) -->
      <template v-else-if="activeTab === 'brain'">
        <BrainPanel :note-id="noteId" compact :models="models" @go-model="$emit('go-model',$event)" @all-memory="$emit('all-memory')" :part="selectedPartId" @open-model="$emit('open-model')" ref="brainPanelRef" :project="project" :workspaces="workspaces" />
      </template>

      <!-- TAB 6: ECOSYSTEM DOCTOR & PUBLISH EXPORT -->
      <template v-else-if="activeTab === 'doctor'">
        <button v-if="project" type="button" class="btn" style="min-height:44px;margin-bottom:12px;width:100%" @click="emit('export')"><StudioIcon name="download"/>{{tr('Share & export')}}</button>
        <details class="tools-disclosure">
          <summary style="cursor:pointer;min-height:44px;padding:10px 0">{{tr("Software updates")}} <span v-if="updates?.hasUpdate"> · {{tr("Update available")}}</span></summary>
        <!-- Software Updates Card -->
        <div class="list-card" :style="updates?.hasUpdate ? { borderColor: 'rgba(245, 158, 11, 0.48)' } : undefined" style="margin-bottom: 12px;">
          <div class="list-card-head">
            <span style="display: inline-flex; align-items: center; gap: 6px;">
              <i v-if="updates?.hasUpdate" class="update-dot" aria-hidden="true" />
              <StudioIcon v-else name="update" :size="14" style="color: var(--cyan);" />
              <span>{{ tr('Software updates') }}</span>
            </span>
            <span class="pill" :class="updates?.hasUpdate ? 'warn' : updates && !updates.offline ? 'pass' : ''">
              {{ checkingUpdates ? tr('Checking…') : updates?.hasUpdate ? tr('Update available') : updates?.offline ? tr('Offline') : updates ? tr('Up to date') : '—' }}
            </span>
          </div>
          <div v-if="updates?.components?.length" class="list-card-detail" style="margin-top: 5px; font-family: var(--font-mono); font-size: 10.5px; display: flex; flex-direction: column; gap: 2px;">
            <div v-for="c in updates.components" :key="c.id" style="display: flex; justify-content: space-between; gap: 8px;">
              <span style="color: var(--text-main);">{{ c.name }}</span>
              <span :style="{ color: c.status === 'update-available' || c.status === 'rebuild-needed' ? 'var(--amber)' : 'var(--text-dim)' }">
                {{ c.installedVersion ? 'v' + c.installedVersion : '—' }}
                <template v-if="c.status === 'update-available' && (c.latestVersion || c.latestShortSha)">
                  → {{ c.latestVersion ? 'v' + c.latestVersion : '' }} {{ c.latestShortSha || '' }}
                </template>
                <template v-else-if="c.installedShortSha"> · {{ c.installedShortSha }}</template>
              </span>
            </div>
          </div>
          <div class="panel-toolbar wrap" style="margin-top: 8px; margin-bottom: 0;">
            <button v-if="updates?.hasUpdate" class="btn primary ctrl-sm" style="flex: 1;" @click="$emit('open-updates')">
              <StudioIcon name="sparkles" :size="12" /> {{ tr('Ask your AI to update') }}
            </button>
            <button class="btn ctrl-sm" :style="{ flex: updates?.hasUpdate ? '0 0 auto' : '1' }" :disabled="checkingUpdates" @click="$emit('check-updates')">
              <StudioIcon name="refresh" :size="12" /> {{ tr('Check now') }}
            </button>
            <button v-if="!updates?.hasUpdate && updates" class="btn ctrl-sm" @click="$emit('open-updates')">
              {{ tr('Details') }}
            </button>
          </div>
        </div>



        </details>
        <details class="tools-disclosure">
          <summary style="cursor:pointer;min-height:44px;padding:10px 0">{{tr("Local tools")}} <span v-if="doctor"> · {{doctor.installedCount}}/{{doctor.totalCount}} {{tr("installed")}}</span></summary>
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;">
          <div v-if="doctor">
            <span class="pill" :class="doctor.ready ? 'pass' : 'fail'">
              {{ doctor.ready ? "ECOSYSTEM READY" : "CORE TOOLS MISSING" }}
            </span>
            <span style="margin-left: 8px; font-family: var(--font-mono); font-size: 11px; color: var(--text-muted);">
              {{ doctor.installedCount }}/{{ doctor.totalCount }} {{ tr('installed') }}
            </span>
          </div>
          <button class="btn" @click="$emit('refresh-doctor')">{{ tr('Re-check') }}</button>
        </div>

        <div v-if="doctor" class="stat-grid">
          <div class="stat-card">
            <div class="stat-label">{{ tr('Platform') }}</div>
            <div class="stat-value">{{ doctor.platform }}</div>
            <div class="stat-sub">Node {{ doctor.nodeVersion }}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">{{ tr('Folder path') }}</div>
            <div class="stat-value" style="font-size: 11px; overflow: hidden; text-overflow: ellipsis;">
              {{ doctor.repoRoot.split("/").slice(-2).join("/") }}
            </div>
            <div class="stat-sub">Standalone Rust baker + plugin</div>
          </div>
        </div>

        <div
          v-for="t in doctor?.tools || []"
          :key="t.id"
          class="list-card"
          :class="{ fail: (!t.installed || t.compatible === false) && t.tier === 'core' }"
        >
          <div class="list-card-head">
            <span>{{ t.name }}</span>
            <div style="display: flex; gap: 4px;">
              <span class="pill">{{ t.tier }}</span>
              <span class="pill" :class="t.installed && t.compatible !== false ? 'pass' : t.tier === 'core' ? 'fail' : 'warn'">
                {{ t.compatible === false ? "INCOMPATIBLE" : t.installed ? "OK" : "MISSING" }}
              </span>
            </div>
          </div>
          <div class="list-card-detail">{{ t.role }}</div>
          <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10px; margin-top: 4px; color: var(--text-dim);">
            <template v-if="t.installed">
              {{ t.version }} · {{ t.path }}
            </template>
            <template v-else>
              Install: <code>{{ t.installHint }}</code>
            </template>
          </div>
        </div>
        </details>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">

import { tr,locale } from "../i18n";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import MateChecks from "./MateChecks.vue";
import { mateRows } from "../../packages/project-runtime/typed-mates.mjs";
import StudioIcon from "./StudioIcon.vue";
import { belowTarget,silhouetteTarget } from "../utils/review";
import {briefNotes,noteSources} from "../utils/brief";
import { humanizeLabel,fmtNum } from "../utils/format";

function viewLabel(label: string) {
  const low = String(label || "").trim().toLowerCase();
  if (!/^(front|side|back|rear|left|right|top|bottom|hero|iso|open)$/i.test(low)) return label;
  if (low === "back" || low === "rear") return tr("Rear");
  return tr(low[0].toUpperCase() + low.slice(1));
}

const DIFF_VIEW_ORDER: Record<string, number> = {
  front: 0,
  side: 1,
  right: 2,
  left: 3,
  back: 4,
  rear: 4,
  top: 5,
  bottom: 6,
  hero: 7,
};

const BrainPanel = defineAsyncComponent(() => import("./BrainPanel.vue"));
const ElectronicsPanel = defineAsyncComponent(() => import("./ElectronicsPanel.vue"));
import ModelFacts from "./ModelFacts.vue";
import VerdictBadges from "./VerdictBadges.vue";
import type { DoctorReport, ProjectSummary, InspectorTab, ProjectManifest, UpdateCheckReport, WorkspaceEntry } from "../types";

const props = defineProps<{
  noteId?:string;
  mode:"model"|"blueprint"|"review";
  tab:InspectorTab;
  project: ProjectManifest | null;
  workspaces: WorkspaceEntry[];
  doctor: DoctorReport | null;
  models?: ProjectSummary[];
  updates?: UpdateCheckReport | null;
  checkingUpdates?: boolean;
  selectedPartId: string | null;
}>();

const emit = defineEmits<{
  (e:"export"):void;
  (e:"set-tab",tab:InspectorTab):void;
  (e:"pin",id?:string):void;
  (e:"edit"):void;
  (e:"open-model"):void;
  (e:"go-model", id:string):void;
  (e:"all-memory"):void;
  (e: "select-part", partId: string): void;
  (e: "focus-point", pt: [number, number, number]): void;
  (e: "request-changes"): void;
  (e: "toggle-review", id: string): void;
  (e: "delete-review", id: string): void;
  (e: "refresh-doctor"): void;
  (e: "check-updates"): void;
  (e: "open-updates"): void;
  (
    e: "open-lightbox",
    payload: {
      items: Array<{ url: string; title: string; subtitle?: string; isBlueprint?: boolean }>;
      index: number;
    }
  ): void;
}>();

const activeTab = computed({get:()=>props.tab,set:(tab:InspectorTab)=>emit("set-tab",tab)});
const tabIcon:Record<string,string>={diffs:'compare',verify:'shield',reviews:'pin',blueprint:'blueprint',brain:'brain',ecad:'cpu',doctor:'wrench'};
const tabs=computed<Array<{tab:InspectorTab;label:string;count?:number}>>(()=>props.mode==="review"?[
  {tab:"diffs",label:"Compare"},{tab:"verify",label:"Verify"},
  {tab:"reviews",label:"Pins",count:unresolvedReviewCount.value},
]:[
  {tab:"blueprint",label:"Overview"},...(hasEcad.value?[{tab:"ecad" as const,label:"PCB"}]:[]),
]);
const brainPanelRef = ref<InstanceType<typeof BrainPanel> | null>(null);
const selectedDiffId = ref<string | null>(null);
const hoveredClusterIdx = ref<number | null>(null);
const pinnedClusterIdx = ref<number | null>(null);
const compareMode = ref<"swipe" | "side">("side");
const swipePct = ref(50);
const draggingSwipe = ref(false);
const compareBox = ref<HTMLDivElement | null>(null);
const copiedBrief = ref(false);
const layersExpanded = ref(false);
const sweepsExpanded = ref(false);
const bp = computed(() => props.project?.blueprint || null);
const units = computed(() => props.project?.units || "mm");
const diffs = computed(() => {
  const list = props.project?.diffs || [];
  return [...list].sort((a, b) => {
    const ka = String(a.id || a.label || "").toLowerCase();
    const kb = String(b.id || b.label || "").toLowerCase();
    const oa = DIFF_VIEW_ORDER[ka] ?? 50;
    const ob = DIFF_VIEW_ORDER[kb] ?? 50;
    return oa - ob || ka.localeCompare(kb);
  });
});

const highlightedClusterIdx = computed(() =>
  hoveredClusterIdx.value !== null ? hoveredClusterIdx.value : pinnedClusterIdx.value,
);

const activeClusterBox = computed(() => {
  const idx = highlightedClusterIdx.value;
  if (idx === null) return null;
  const cl = activeDiff.value?.report?.worst_drift_clusters?.[idx];
  if (!cl) return null;
  // Parse 4x4 grid coordinate `(gx,gy)` emitted by `bluedraft diff`, falling back to `norm_center`
  const m = String(cl.quadrant || "").match(/\((\d+)\s*,\s*(\d+)\)/);
  let leftPct = 37.5;
  let topPct = 37.5;
  const sizePct = 25;
  if (m) {
    const gx = Math.max(0, Math.min(3, Number(m[1])));
    const gy = Math.max(0, Math.min(3, Number(m[2])));
    leftPct = gx * 25;
    topPct = gy * 25;
  } else if (Array.isArray(cl.norm_center) && cl.norm_center.length >= 2) {
    leftPct = Math.max(0, Math.min(75, (cl.norm_center[0] + 0.5) * 100 - sizePct / 2));
    topPct = Math.max(0, Math.min(75, (1 - cl.norm_center[1]) * 100 - sizePct / 2));
  }
  return {
    label: `sev ${fmtNum(cl.severity, 1)}`,
    style: {
      left: `${leftPct}%`,
      top: `${topPct}%`,
      width: `${sizePct}%`,
      height: `${sizePct}%`,
    },
  };
});

watch(selectedDiffId, () => {
  hoveredClusterIdx.value = null;
  pinnedClusterIdx.value = null;
});
const geo = computed(() => props.project?.geoReport || null);
const charReport = computed(() => props.project?.characterReport || null);
const fitRows = computed(() => mateRows(bp.value, geo.value, props.project?.produceVerdicts?.currentModelSha256));
const needsFitCheck = computed(() => geo.value?.passed &&
  fitRows.value.some(row => row.state === "unverified" || row.state === "failed"));
const mech = computed(() => props.project?.mechReport || null);
const tex = computed(() => props.project?.texReport || null);

const envelopeMetaParts = computed(() => {
  const env = bp.value?.envelope;
  const vars = bp.value?.vars || {};
  const wallRaw =
    env?.wall_thickness && env.wall_thickness > 0
      ? env.wall_thickness
      : vars.wall ?? vars.wall_t ?? vars.wall_thickness ?? null;
  const radiusRaw =
    env?.corner_radius && env.corner_radius > 0
      ? env.corner_radius
      : vars.corner_r ?? vars.cap_r ?? vars.fillet_r ?? vars.corner_radius ?? null;
  const parts: string[] = [];
  if (typeof wallRaw === "number" && Number.isFinite(wallRaw) && wallRaw > 0) {
    parts.push(`${tr("Wall")} ${fmtNum(wallRaw, 1)}${units.value}`);
  }
  if (typeof radiusRaw === "number" && Number.isFinite(radiusRaw) && radiusRaw > 0) {
    parts.push(`R${fmtNum(radiusRaw, 1)}`);
  }
  return parts;
});

const massDisplayG = computed<number | null>(() => {
  if (mech.value && Number.isFinite(mech.value.total_mass_g)) return mech.value.total_mass_g;
  if (bp.value?.mass_balance && Number.isFinite(bp.value.mass_balance.total_mass_g)) {
    return bp.value.mass_balance.total_mass_g;
  }
  return null;
});

const stabilityPassed = computed<boolean | null>(() => {
  if (mech.value) return Boolean(mech.value.passed);
  if (bp.value?.mass_balance) return Boolean(bp.value.mass_balance.stable);
  return null;
});
const reviews = computed(() => props.project?.reviews || []);
const hasEcad = computed(
  () =>
    Boolean(props.project?.ecad?.report?.boards?.length) ||
    Boolean(props.project?.ecad?.constraints?.boards?.length)
);
const ecadBoardCount = computed(
  () =>
    props.project?.ecad?.report?.boards?.length ||
    props.project?.ecad?.constraints?.boards?.length ||
    0
);
const ecadPassed = computed(() =>
  props.project?.ecad?.report ? Boolean(props.project.ecad.report.passed) : null
);

const passedConstraints = computed(() => (bp.value?.constraints || []).filter((c) => c.passed).length);
const unresolvedReviewCount = computed(() => reviews.value.filter((r) => !r.resolved).length);
const failedLayerCount = computed(() => (geo.value?.layer_connectivity || []).filter((lc) => !lc.passed).length);
const failedSweepCount = computed(() => (geo.value?.sweep_checks || []).filter((sw) => !sw.passed).length);

function openBlueprintLightbox() {
  if (!props.project?.svgUrl) return;
  const env = bp.value?.envelope;
  const sub = env
    ? `${fmtNum(env.width, 1)} × ${fmtNum(env.height, 1)} × ${fmtNum(env.depth, 1)} ${units.value} · ${bp.value?.parts.length || 0} parts · ${bp.value?.joints.length || 0} joints`
    : undefined;
  emit("open-lightbox", {
    items: [
      {
        url: props.project.svgUrl,
        title: `${props.project.displayName || humanizeLabel(props.project.name)} — 2D Orthographic Blueprint`,
        subtitle: sub,
        isBlueprint: true,
      },
    ],
    index: 0,
  });
}

function openActiveDiffLightbox(preferredIdx: number) {
  const d = activeDiff.value;
  if (!d) return;
  const items: Array<{ url: string; title: string; subtitle?: string }> = [];
  if (d.referenceUrl) {
    items.push({ url: d.referenceUrl, title: `${d.label} — Orthographic Reference` });
  }
  if (d.overlayUrl) {
    items.push({
      url: d.overlayUrl,
      title: `${d.label} — Red/Blue Edge Alignment Diff`,
      subtitle: d.report ? `IoU ${fmtNum(d.report.silhouette_iou, 4)} · Chamfer ${fmtNum(d.report.chamfer_px, 2, " px")}` : undefined,
    });
  }
  if (items.length) {
    emit("open-lightbox", { items, index: Math.min(preferredIdx, items.length - 1) });
  }
}

function openGalleryLightbox(kind: "decals" | "renders" | "refs", idx: number) {
  const list =
    kind === "decals"
      ? props.project?.decals || []
      : kind === "renders"
        ? props.project?.renders || []
        : props.project?.refs || [];
  if (!list.length) return;
  const label = kind === "decals" ? "2D Vector Decal" : kind === "renders" ? "Studio Render" : "Reference Sheet";
  emit("open-lightbox", {
    items: list.map((it) => ({
      url: it.url,
      title: humanizeLabel(it.key),
      subtitle: `${label} · ${it.name}`,
    })),
    index: idx,
  });
}

const activeDiff = computed(() => {
  if (!diffs.value.length) return null;
  return diffs.value.find((d) => d.id === selectedDiffId.value) || diffs.value[0];
});

watch(
  () => props.project?.id,
  () => {
    selectedDiffId.value = belowTarget(props.project)[0]?.id || diffs.value[0]?.id || null;
  },{immediate:true}
);

function updateSwipeFromEvent(e: PointerEvent) {
  if (!compareBox.value) return;
  const rect = compareBox.value.getBoundingClientRect();
  const pct = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 100;
  swipePct.value = Math.max(0, Math.min(100, Math.round(pct)));
}

function startSwipe(e: PointerEvent) {
  draggingSwipe.value = true;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  updateSwipeFromEvent(e);
}

function moveSwipe(e: PointerEvent) {
  if (!draggingSwipe.value) return;
  updateSwipeFromEvent(e);
}

function endSwipe(e: PointerEvent) {
  draggingSwipe.value = false;
  try {
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
}

async function copyAiBrief() {
  const unresolved = reviews.value.filter((r) => !r.resolved);
  const payload = {
    project: props.project?.name,
    dir: props.project?.dir,
    units: units.value,
    selected_part:props.selectedPartId,
    selected_view:activeDiff.value?.id,
    silhouette_target:silhouetteTarget,
    views:diffs.value.map(d=>({view:d.id,silhouette:d.report?.silhouette_iou,reference:d.referenceUrl,drift:d.report?.worst_drift_clusters?.slice(0,4)})),
    design_notes:noteSources(),
    unresolved_review_pins: unresolved.map((r) => ({
      id: r.id,
      severity: r.severity,
      part: r.part,
      point: r.point,
      normal: r.normal,
      note: r.note,
    })),
  };
  const text = `Please review this design and its unresolved issues from Bluedraft (${props.project?.name}):\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
  try {
    await navigator.clipboard.writeText(text);
    copiedBrief.value = true;
    setTimeout(() => (copiedBrief.value = false), 1800);
  } catch {
    console.warn("Clipboard unavailable");
  }
}

defineExpose({
  setTab: (tab: InspectorTab) => {
    activeTab.value = tab;
  },
  setDiffView: (id: string) => {
    selectedDiffId.value = id;
  },
  setBrainView: (v: "truths" | "graph" | "brief") => {
    activeTab.value = "brain";
    setTimeout(() => brainPanelRef.value?.setSubView(v), 60);
  },
  refreshBrain: () => {
    brainPanelRef.value?.refresh();
  },
});
</script>
