<template>
  <section class="creation-hud" :class="{ 'has-drawer': Boolean(session.drawerTab) }" :aria-label="tr('Creation')">
    <!-- 1. SLIM FLOATING TOP CREATION HEADER -->
    <header class="creation-topbar">
      <div class="ct-left">
        <!-- Compact Mobile Stage + Check Status Chip (visible <= 760px so mobile topbar is never empty!) -->
        <button
          type="button"
          class="ct-mobile-pill"
          :class="mobileScopeSummary.tone"
          @click="toggleDrawer('checks')"
        >
          <strong>S{{ activeStage }} · {{ shortStageName(currentStep || { id: activeStage, key: 'proof', label: 'Proof', state: 'done', detail: '' }) }}</strong>
          <span v-if="mobileScopeSummary.text" class="ct-mobile-badge">{{ mobileScopeSummary.text }}</span>
        </button>
        <div class="ct-crumb" :title="projectTitle">
          <span class="ct-project hide-mobile-crumb">{{ projectTitle }}</span>
          <span v-if="iterationTag" class="ct-sep hide-mobile-crumb">›</span>
          <span v-if="iterationTag" class="ct-iter hide-mobile-crumb">{{ iterationTag }}</span>
          <template v-if="activeSub">
            <span class="ct-sep hide-mobile-crumb">›</span>
            <button
              type="button"
              class="ct-chip active-sub"
              :title="tr('Exit subassembly focus')"
              @click="emit('select-subassembly', null)"
            >
              <StudioIcon name="layers" :size="12" />
              <span>{{ activeSub.label || activeSub.id }}</span>
              <StudioIcon name="x" :size="11" />
            </button>
          </template>
          <template v-else-if="subParts.length">
            <span class="ct-sep hide-mobile-crumb">›</span>
            <button
              type="button"
              class="ct-chip subtle"
              @click="toggleDrawer('subassemblies')"
            >
              <StudioIcon name="layers" :size="12" />
              <span>{{ assembledSubCount }}/{{ subParts.length }} <em class="hide-sm" style="font-style:normal">{{ tr("Subassemblies") }}</em></span>
            </button>
          </template>
          <template v-if="focusedLineage">
            <span class="ct-sep hide-when-compact-chip">›</span>
            <button
              type="button"
              class="ct-chip active-part hide-when-compact-chip"
              :title="tr('Clear part lineage focus')"
              @click="emit('select-part', null)"
            >
              <StudioIcon name="focus" :size="12" />
              <span>{{ focusedLineage.label }}</span>
              <StudioIcon name="x" :size="11" />
            </button>
          </template>
        </div>

        <!-- Live / Stale / Failure / Iteration Delta Status Pill -->
        <div v-if="pipeline.active" class="ct-status live" :class="{ stale: pipeline.staleHeartbeat }">
          <i class="pulse-dot" aria-hidden="true" />
          <strong>{{ pipeline.staleHeartbeat ? tr("Stale") : tr("Live") }}</strong>
          <span class="ct-status-msg">{{ liveHeadline }}</span>
          <em v-if="activeProgressText" class="ct-progress-pill">{{ activeProgressText }}</em>
        </div>
        <div v-else-if="hasFailure" class="ct-status error">
          <StudioIcon name="alert" :size="13" />
          <strong>{{ tr("Failed") }}</strong>
          <span class="ct-status-msg">{{ failureHeadline }}</span>
        </div>
        <button
          v-else-if="session.iterationDiff"
          type="button"
          class="ct-chip delta-pill"
          :class="{ chosen: session.drawerTab === 'changes' }"
          @click="toggleDrawer('changes')"
        >
          <StudioIcon name="sparkles" :size="12" />
          <span>{{ tr("What changed since") }} V{{ session.iterationDiff.fromNumber }}</span>
        </button>

        <button
          v-if="session.pendingLiveUpdates > 0"
          type="button"
          class="ct-chip jump-live"
          @click="emit('jump-live')"
        >
          <i class="pulse-dot" aria-hidden="true" />
          <span>{{ session.pendingLiveUpdates }} {{ tr("new") }} · {{ tr("Jump to live") }}</span>
        </button>

        <span v-if="totalDisplay !== '—'" class="ct-clock" :title="clockTooltip">
          <StudioIcon name="clock" :size="12" />
          <span>{{ totalDisplay }}</span>
        </span>
      </div>

      <div class="ct-right">
        <button v-if="canRebuild && project.glbs.length" type="button" class="ct-chip ct-rebuild" :title="tr('Rebuild & play')" :aria-label="tr('Rebuild & play')" @click="emit('rebuild')"><StudioIcon name="refresh" :size="13"/><span class="hide-sm">{{ tr("Rebuild & play") }}</span></button>
        <button v-if="project.glbs.length && !pipeline.active" type="button" class="ct-chip ct-film" :title="tr('Creation film')" :aria-label="tr('Creation film')" @click="emit('cover')"><StudioIcon name="film" :size="14"/><span class="hide-sm">{{ tr("Creation film") }}</span></button>
        <button v-else-if="project.glbs.length" type="button" class="ct-chip ct-film" :title="tr('Watch creation')" :aria-label="tr('Watch creation')" @click="emit('film')"><StudioIcon name="play" :size="13"/><span class="hide-sm">{{ tr("Watch creation") }}</span></button>
        <!-- Scoped Check Pills (Never hide DFM advisories behind Texture PASS!) -->
        <div v-if="session.otherActiveRun && !runDismissed" class="concurrent-run-toast">
          <i class="pulse-dot" aria-hidden="true" />
          <span class="run-name hide-md">{{ session.otherActiveRun.name }}</span>
          <button
            type="button"
            class="text-action" :title="session.otherActiveRun.name"
            @click="emit('watch-project', session.otherActiveRun.projectId, session.otherActiveRun.runId || null)"
          >
            {{ tr("Watch") }}
          </button>
          <button type="button" class="tiny-x" :aria-label="tr('Dismiss')" @click="dismissOtherRun">
            <StudioIcon name="x" :size="12" />
          </button>
        </div>

        <div v-if="visibleScopes.length" class="ct-scopes" role="group" :aria-label="tr('Verification scopes')">
          <button
            v-for="sc in visibleScopes"
            :key="sc.scope"
            type="button"
            class="scope-pill"
            :class="[sc.status, { chosen: session.drawerTab === 'checks' && session.checkScopeFilter === sc.scope }]"
            :title="`${activeSub ? 'Root · ' : ''}${sc.label}: ${sc.headline}`"
            @click="openScopeChecks(sc.scope)"
          >
            <i class="scope-dot" aria-hidden="true" />
            <span>{{ shortScopeLabel(sc.scope) }}</span>
            <small v-if="sc.p0 > 0">{{ sc.p0 }}</small>
            <small v-else-if="sc.p1 > 0">{{ sc.p1 }}</small>
          </button>
        </div>

        <button
          type="button"
          class="ct-icon-btn"
          :class="{ chosen: Boolean(session.drawerTab) }"
          :title="tr('Inspect checks, files & events')"
          @click="toggleDrawer(session.drawerTab ? null : 'checks')"
        >
          <StudioIcon name="sliders" :size="15" />
          <span class="hide-sm">{{ tr("Inspect") }}</span>
        </button>
      </div>
    </header>

    <!-- FIRST-CLASS FAILURE RECOVERY BAR (keeps last good 3D object on screen!) -->
    <div v-if="hasFailure" class="failure-recovery-bar" role="alert">
      <div class="fr-text">
        <StudioIcon name="alert" :size="15" />
        <div>
          <strong>{{ failureTitle }}</strong>
          <p>{{ failureDetailText }}</p>
        </div>
      </div>
      <div class="fr-actions">
        <button type="button" class="btn ctrl-sm" @click="emit('focus-failure')">
          <StudioIcon name="focus" :size="13" /> {{ tr("Focus") }}
        </button>
        <button
          v-if="pipeline.lastGoodGlbUrl"
          type="button"
          class="btn ctrl-sm"
          @click="emit('compare-last-good')"
        >
          <StudioIcon name="eye" :size="13" /> {{ tr("View last saved") }}
        </button>
        <button type="button" class="btn primary ctrl-sm" @click="copyFixBrief">
          <StudioIcon :name="session.copiedBriefFlash ? 'check' : 'copy'" :size="13" />
          {{ tr(session.copiedBriefFlash ? "Copied brief" : "Copy fix brief") }}
        </button>
      </div>
    </div>

    <!-- NON-INTRUSIVE CONCURRENT BUILD NOTICE (never hijacks active project!) -->
    <!-- 2. FLOATING PART-FIRST REVERSE LINEAGE CARD (absolute-positioned so it NEVER pushes bottom dock off-screen!) -->
    <template v-if="focusedLineage">
      <!-- Compact landscape chip toggle (visible at <=460px height when sheet is collapsed) -->
      <button
        type="button"
        class="lineage-compact-chip"
        :class="{ open: lineageSheetOpen }"
        @click="lineageSheetOpen = !lineageSheetOpen"
      >
        <StudioIcon name="focus" :size="12" />
        <span>S{{ activeStage }}/{{ stages.length }} · {{ focusedLineage.label }}</span>
        <StudioIcon :name="lineageSheetOpen ? 'chevron-down' : 'chevron-right'" :size="12" />
      </button>

      <aside
        ref="lineageCardEl"
        class="lineage-card"
        :class="{ 'sheet-open': lineageSheetOpen }"
        :aria-label="focusedLineage.label"
      >
        <div class="lc-head">
          <div>
            <span class="lc-eyebrow">{{ tr("Part lineage") }} · S{{ activeStage }}/{{ stages.length }}</span>
            <h3>{{ focusedLineage.label }}</h3>
          </div>
          <button
            type="button"
            class="tiny-x"
            :title="tr('Clear selection')"
            @click="lineageSheetOpen = false; emit('select-part', null)"
          >
            <StudioIcon name="x" :size="14" />
          </button>
        </div>
        <p class="lc-sentence">{{ focusedLineage.stageHeadline(activeStage) }}</p>
        <div v-if="lineageMetrics.length" class="lc-metrics">
          <div v-for="(m, idx) in lineageMetrics" :key="idx" class="lc-metric" :class="m.tone || ''">
            <small>{{ m.label }}</small>
            <b>{{ m.value }}</b>
          </div>
        </div>
        <div class="lc-actions">
          <button
            v-if="focusedLineage.joint"
            type="button"
            class="btn ctrl-sm primary"
            @click="emit('actuate-part', focusedLineage.joint.id)"
          >
            <StudioIcon name="play" :size="12" /> {{ tr("Test") }} {{ focusedLineage.joint.label || focusedLineage.joint.id }}
          </button>
          <button
            v-if="focusedLineage.part"
            type="button"
            class="btn ctrl-sm"
            @click="emit('section-part', focusedLineage.partId)"
          >
            <StudioIcon name="scissors" :size="12" /> {{ tr("Section") }}
          </button>
          <button
            v-if="activeStage >= 3"
            type="button"
            class="btn ctrl-sm"
            :class="{ active: session.compareMode === 'clay_pbr' }"
            @click="toggleCompare('clay_pbr')"
          >
            <StudioIcon name="compare" :size="12" /> Clay ↔ PBR
          </button>
          <button
            v-if="focusedLineage.subAssembly && session.activeSubAssemblyId !== focusedLineage.subAssembly.id"
            type="button"
            class="btn ctrl-sm"
            @click="emit('select-subassembly', focusedLineage.subAssembly.id)"
          >
            <StudioIcon name="layers" :size="12" /> {{ focusedLineage.subAssembly.label || focusedLineage.subAssembly.id }}
          </button>
        </div>
        <small class="lc-hint">{{ tr("Drag the timeline below backward or forward to trace this feature.") }}</small>
      </aside>
    </template>

    <!-- 3. FLOATING STAGE 1 COMPACT REFERENCE EASEL (never replaces 3D stage!) -->
    <aside
      v-if="activeStage === 1 && project.glbs.length && conceptItems.length && !focusedLineage && session.compareMode !== 'concept_split'"
      class="concept-easel"
      :aria-label="tr('Reference images')"
    >
      <div class="ce-head">
        <span>
          <StudioIcon name="image" :size="13" />
          {{ tr("References") }} ({{ conceptItems.length }})
        </span>
        <span v-if="project.sheetManifest" class="ce-reg-badge">
          {{ project.sheetManifest.grid[0] }}×{{ project.sheetManifest.grid[1] }}
          <template v-if="project.sheetManifest.orthoMetrics?.inferred_d_over_w != null"> · D/W {{ project.sheetManifest.orthoMetrics.inferred_d_over_w.toFixed(2) }}</template>
          <template v-if="project.sheetManifest.mirrorPairs?.length"> · {{ project.sheetManifest.mirrorPairs.length }}× mirror</template>
        </span>
        <span v-else-if="registeredTraces.length" class="ce-reg-badge">
          {{ registeredTraces.length }} {{ tr("registered") }}
        </span>
      </div>
      <div class="ce-strip">
        <button
          v-for="(item, idx) in conceptItems.slice(0, 6)"
          :key="item.url"
          type="button"
          class="ce-thumb"
          :class="{ chosen: session.activeRefIndex === idx }"
          @click="selectRef(idx)"
          @dblclick="emit('open-lightbox', conceptItems, idx)"
        >
          <img :src="thumbOf(item.url, 220)" :alt="item.label" loading="lazy" />
          <span>{{ item.tag }}</span>
        </button>
      </div>
    </aside>

    <!-- 4. ON-DEMAND RIGHT CONTEXTUAL DRAWER (closed by default, zero permanent squeeze) -->
    <aside v-if="session.drawerTab" class="creation-drawer" :aria-label="tr('Creation details')">
      <div class="cd-head">
        <nav class="cd-tabs">
          <button
            v-for="tab in drawerTabs"
            :key="tab.id"
            type="button"
            :aria-label="tr(tab.ariaLabel || tab.label)"
            :class="{ chosen: session.drawerTab === tab.id }"
            @click="session.drawerTab = tab.id"
          >
            {{ tr(tab.label) }}
            <small v-if="tab.count != null">{{ tab.count }}</small>
          </button>
        </nav>
        <button type="button" class="tiny-x" :aria-label="tr('Close')" @click="session.drawerTab = null">
          <StudioIcon name="x" :size="15" />
        </button>
      </div>

      <div class="cd-body">
        <!-- TAB: CHECKS -->
        <template v-if="session.drawerTab === 'checks'">
          <RepairHistory :key="project.id" :project="project" />
          <ReferenceCheck v-if="project.hasReferenceBrief" :project="project" />
          <div class="cd-filter-row">
            <button
              type="button"
              class="filter-chip"
              :class="{ chosen: session.checkScopeFilter === 'all' }"
              @click="session.checkScopeFilter = 'all'"
            >
              {{ tr("All") }} ({{ allChecks.length }})
            </button>
            <button
              v-for="sc in visibleScopes"
              :key="sc.scope"
              type="button"
              class="filter-chip"
              :class="[sc.status, { chosen: session.checkScopeFilter === sc.scope }]"
              @click="session.checkScopeFilter = sc.scope"
            >
              {{ shortScopeLabel(sc.scope) }}
              <small v-if="sc.p0">{{ sc.p0 }} P0</small>
              <small v-else-if="sc.p1">{{ sc.p1 }} P1</small>
            </button>
          </div>
          <p v-if="checksScopeNote" class="cd-scope-note">{{ checksScopeNote }}</p>
          <p v-if="!filteredChecks.length" class="cd-empty">{{ tr("No checks recorded for this scope.") }}</p>
          <button
            v-for="chk in filteredChecks"
            :key="chk.id"
            type="button"
            class="check-row"
            :class="chk.severity"
            @click="emit('focus-check', chk)"
          >
            <div class="cr-top">
              <span class="cr-scope">{{ chk.scope.toUpperCase() }}</span>
              <span v-if="!chk.partId && (focusedLineage || activeSub)" class="cr-root-tag">{{ tr("ROOT") }}</span>
              <span class="cr-sev" :class="chk.severity">
                {{ chk.severity === "fail" ? "P0" : chk.severity === "advisory" ? "P1" : "PASS" }}
              </span>
              <strong class="cr-title">{{ chk.title }}</strong>
            </div>
            <div v-if="chk.measured || chk.threshold" class="cr-measure">
              <span v-if="chk.measured">{{ chk.measured }}</span>
              <small v-if="chk.threshold">req {{ chk.threshold }}</small>
            </div>
            <p v-if="chk.detail" class="cr-detail">{{ chk.detail }}</p>
          </button>
        </template>

        <!-- TAB: WHAT CHANGED SINCE V<prev> -->
        <template v-else-if="session.drawerTab === 'changes'">
          <template v-if="session.iterationDiff">
            <div class="diff-summary-box">
              <div class="ds-head">
                <strong>V{{ session.iterationDiff.fromNumber }} → V{{ session.iterationDiff.toNumber }}</strong>
                <span v-if="session.iterationDiff.toLabel">{{ session.iterationDiff.toLabel }}</span>
              </div>
              <div class="ds-metrics">
                <span v-if="session.iterationDiff.metrics.partsDelta">
                  {{ signed(session.iterationDiff.metrics.partsDelta) }} parts
                </span>
                <span v-if="session.iterationDiff.metrics.jointsDelta">
                  {{ signed(session.iterationDiff.metrics.jointsDelta) }} joints
                </span>
                <span v-if="session.iterationDiff.metrics.trisDelta">
                  {{ signed(session.iterationDiff.metrics.trisDelta) }} tris
                </span>
                <span v-if="session.iterationDiff.metrics.massDeltaG">
                  {{ signed(session.iterationDiff.metrics.massDeltaG) }} g
                </span>
              </div>
              <ul class="ds-bullets">
                <li v-for="(line, i) in session.iterationDiff.summaryLines" :key="i">{{ line }}</li>
              </ul>
            </div>

            <div v-if="session.iterationDiff.scopeDeltas.length" class="cd-group">
              <h4>{{ tr("Check changes") }}</h4>
              <div v-for="sd in session.iterationDiff.scopeDeltas" :key="sd.scope" class="cd-kv">
                <span>{{ sd.label }}</span>
                <b>{{ sd.fromHeadline }} → {{ sd.toHeadline }}</b>
              </div>
            </div>

            <div v-if="session.iterationDiff.partsAdded.length" class="cd-group">
              <h4>{{ tr("Added parts") }} ({{ session.iterationDiff.partsAdded.length }})</h4>
              <button
                v-for="p in session.iterationDiff.partsAdded"
                :key="p.id"
                type="button"
                class="cd-item-btn"
                @click="emit('select-part', p.id)"
              >
                <span class="tag-add">+</span>
                <span>{{ p.label }}</span>
                <small>{{ p.layer }}</small>
              </button>
            </div>

            <div v-if="session.iterationDiff.partsChanged.length" class="cd-group">
              <h4>{{ tr("Modified parts") }} ({{ session.iterationDiff.partsChanged.length }})</h4>
              <button
                v-for="p in session.iterationDiff.partsChanged"
                :key="p.id"
                type="button"
                class="cd-item-btn"
                @click="emit('select-part', p.id)"
              >
                <span class="tag-mod">Δ</span>
                <span>{{ p.label }}</span>
                <small v-if="p.materialChanged">material</small>
                <small v-else>{{ formatDeltaVec(p.sizeDelta, p.posDelta) }}</small>
              </button>
            </div>

            <div v-if="session.iterationDiff.varsChanged.length" class="cd-group">
              <h4>{{ tr("Parameters") }} ({{ session.iterationDiff.varsChanged.length }})</h4>
              <div v-for="v in session.iterationDiff.varsChanged" :key="v.key" class="cd-kv mono">
                <span>{{ v.key }}</span>
                <b>{{ v.from ?? "—" }} → {{ v.to ?? "—" }}</b>
              </div>
            </div>
          </template>
          <p v-else class="cd-empty">{{ tr("No previous iteration found for this project.") }}</p>
        </template>

        <!-- TAB: RUSSIAN-DOLL SUBASSEMBLIES -->
        <template v-else-if="session.drawerTab === 'subassemblies'">
          <p v-if="!subParts.length" class="cd-empty">{{ tr("No nested subassemblies in this project.") }}</p>
          <button
            v-if="session.activeSubAssemblyId"
            type="button"
            class="btn full"
            style="margin-bottom: 8px"
            @click="emit('select-subassembly', null)"
          >
            <StudioIcon name="cube" :size="14" /> {{ tr("Show full root assembly") }}
          </button>
          <button
            v-for="sp in subParts"
            :key="sp.id"
            type="button"
            class="sub-row"
            :class="{ selected: session.activeSubAssemblyId === sp.id }"
            @click="emit('select-subassembly', session.activeSubAssemblyId === sp.id ? null : sp.id)"
          >
            <span class="sub-glyph"><StudioIcon name="layers" :size="15" /></span>
            <span class="sub-info">
              <b>{{ sp.label || sp.id }}</b>
              <small>
                {{ sp.state }}
                <template v-if="sp.partCount"> · {{ sp.partCount }} parts</template>
                <template v-if="sp.sizeKb"> · {{ numberLabel(sp.sizeKb) }} KB</template>
              </small>
            </span>
            <StudioIcon :name="session.activeSubAssemblyId === sp.id ? 'eye' : 'chevron-right'" :size="15" />
          </button>
        </template>

        <!-- TAB: CURATED GALLERY -->
        <template v-else-if="session.drawerTab === 'gallery'">
          <div class="cd-gallery-bar">
            <span>{{ curatedGallery.length }} {{ tr("items") }}</span>
            <label v-if="debugRenderCount > 0" class="cd-toggle">
              <input v-model="session.showDebugCaptures" type="checkbox" />
              <span>{{ tr("Debug QA captures") }} ({{ debugRenderCount }})</span>
            </label>
          </div>
          <div class="cd-gallery-grid">
            <button
              v-for="(item, idx) in curatedGallery"
              :key="item.url"
              type="button"
              class="cd-gal-card"
              @click="emit('open-lightbox', curatedGallery, idx)"
            >
              <img :src="thumbOf(item.url, 320)" :alt="item.label" loading="lazy" />
              <div class="cd-gal-meta">
                <span>{{ item.label }}</span>
                <em class="cd-gal-tag" :class="{ warn: Boolean(item.lineageWarning) }">
                  {{ item.lineageWarning ? item.lineageWarning : item.tag }}
                </em>
              </div>
            </button>
          </div>
        </template>

        <!-- TAB: MODEL FILES & CHECKPOINTS -->
        <template v-else-if="session.drawerTab === 'files'">
          <div v-if="checkpoints.length" class="cd-group">
            <h4>{{ tr("Recorded checkpoints") }} ({{ checkpoints.length }})</h4>
            <button
              v-for="cp in checkpoints"
              :key="cp.id"
              type="button"
              class="file-row"
              :class="{ selected: project.viewedCheckpoint?.id === cp.id }"
              @click="cp.url && emit('version', cp.url, cp.id)"
            >
              <StudioIcon name="clock" :size="15" />
              <span>
                <b>S{{ cp.stage }} · {{ cp.label }}</b>
                <small>{{ cp.role }} · {{ cp.hash.slice(0, 8) }} · {{ numberLabel(cp.sizeKb) }} KB</small>
              </span>
            </button>
          </div>
          <div class="cd-group">
            <h4>{{ tr("Model files") }} ({{ files.length }})</h4>
            <p v-if="!files.length" class="cd-empty">{{ tr("No model files") }}</p>
            <button
              v-for="file in files"
              :key="file.url"
              type="button"
              class="file-row"
              :class="{ selected: activeUrl === file.url, debug: isDebugGlb(file.name) }"
              @click="emit('version', file.url)"
            >
              <StudioIcon name="cube" :size="15" />
              <span>
                <b>{{ file.name }}</b>
                <small>
                  {{ stamp(file.mtimeMs) }} · {{ numberLabel(file.sizeKb) }} KB
                  <template v-if="isDebugGlb(file.name)"> · QA</template>
                </small>
              </span>
            </button>
          </div>
        </template>

        <!-- TAB: EVENTS -->
        <template v-else-if="session.drawerTab === 'events'">
          <p v-if="!pipeline.events.length" class="cd-empty">{{ tr("No recorded events") }}</p>
          <button
            v-for="(event, i) in recentEvents"
            :key="i"
            type="button"
            class="ev-row"
            :disabled="!stages.some((s) => s.id === event.stage && usableStage(s))"
            @click="emit('stage', event.stage)"
          >
            <div class="ev-top">
              <span class="ev-stage">S{{ event.stage }} · {{ stageLabelFor(event.stage) }}</span>
              <span class="ev-status" :class="event.status">{{ event.status }}</span>
              <time>{{ stamp(event.time) }}</time>
            </div>
            <p>{{ event.task || event.message || event.phase }}</p>
          </button>
        </template>
      </div>
    </aside>

    <!-- 5. BOTTOM FLOATING STACK: INLINE STAGE CONTROLS + DIRECTOR'S FILMSTRIP -->
    <div class="creation-bottom-stack">
      <!-- Contextual Stage Controls Pill (strictly capability-driven) -->
      <div class="stage-subbar" role="toolbar" :aria-label="tr('Stage controls')">
        <template v-if="activeStage === 1">
          <button type="button" class="sub-pill" v-if="!project.archived && project.refs.length"
            @click="studyOpen=true" aria-haspopup="dialog">
            <StudioIcon name="image" :size="14"/>{{tr("Study photos")}}
          </button>
          <StudyDialog v-if="studyOpen" :project="project" @close="studyOpen=false"/>
          <SpatialReview v-if="project.spatial?.available || project.spatial?.sources.length"
            :key="project.id" :project="project" />
          <button v-if="referenceSubject" type="button" class="sub-pill"
            :class="{active: activeSub?.id === referenceSubject.id}"
            @click="emit('select-subassembly', activeSub?.id === referenceSubject.id ? null : referenceSubject.id)">
            <StudioIcon name="focus" :size="13" />
            {{ activeSub?.id === referenceSubject.id ? tr("Full scene") : tr("Frame") + " " + referenceSubject.id }}
          </button>
          <button
            v-if="conceptItems.length"
            type="button"
            class="sub-pill"
            :class="{ active: session.compareMode === 'concept_split' }"
            @click="toggleCompare('concept_split')"
          >
            <StudioIcon name="compare" :size="13" /> {{ tr("Split Reference") }}
          </button>
          <button
            v-if="registeredTraces.length"
            type="button"
            class="sub-pill"
            :class="{ active: session.showRegisteredTrace }"
            @click="session.showRegisteredTrace = !session.showRegisteredTrace"
          >
            <StudioIcon name="blueprint" :size="13" /> {{ tr("Registered Trace") }}
          </button>
          <button
            v-if="conceptItems.length"
            type="button"
            class="sub-pill"
            @click="emit('open-lightbox', conceptItems, session.activeRefIndex)"
          >
            <StudioIcon name="maximize" :size="13" /> {{ tr("Full Sheet") }}
          </button>
        </template>

        <template v-else-if="activeStage === 2">
          <label class="sub-slider">
            <StudioIcon name="explode" :size="13" />
            <span>{{ tr("Unpack") }}</span>
            <input
              v-model.number="session.blueprintUnpackPct"
              type="range"
              min="0"
              max="100"
              step="1"
              :aria-label="tr('Unpack blueprint')"
            />
            <small>{{ session.blueprintUnpackPct }}%</small>
          </label>
          <button v-if="project.svgUrl" type="button" class="sub-pill" @click="emit('open-blueprint')">
            <StudioIcon name="blueprint" :size="13" /> {{ tr("2D Blueprint") }}
          </button>
        </template>

        <template v-else-if="activeStage === 3">
          <span class="sub-provenance" :class="stage3Resolution.source">
            {{ stage3SourceLabel }}
          </span>
          <div class="sub-seg">
            <button
              type="button"
              :class="{ active: session.materialPass === 'clay' }"
              @click="session.materialPass = 'clay'"
            >
              Clay
            </button>
            <button
              type="button"
              :class="{ active: session.materialPass === 'wireframe' }"
              @click="session.materialPass = 'wireframe'"
            >
              Wire
            </button>
          </div>
          <label class="sub-slider hide-xs">
            <span>{{ tr("Build-up") }}</span>
            <input
              v-model.number="session.buildUpPct"
              type="range"
              min="15"
              max="100"
              step="1"
              :aria-label="tr('Build-up layers')"
            />
            <small>{{ session.buildUpPct }}%</small>
          </label>
          <button
            v-if="availableDiffs.length"
            type="button"
            class="sub-pill"
            :class="{ active: session.compareMode === 'edge_diff' }"
            @click="toggleCompare('edge_diff')"
          >
            <StudioIcon name="compare" :size="13" />
            {{ tr("Edge Diff") }}
            <small v-if="activeDiffIou">{{ activeDiffIou }}</small>
          </button>
        </template>

        <template v-else-if="activeStage === 4">
          <button
            type="button"
            class="sub-pill"
            :class="{ active: session.compareMode === 'clay_pbr' }"
            @click="toggleCompare('clay_pbr')"
          >
            <StudioIcon name="compare" :size="13" /> Clay ↔ PBR
          </button>
          <div v-if="session.compareMode !== 'clay_pbr'" class="sub-seg hide-xs">
            <button
              v-for="pass in materialPasses"
              :key="pass.id"
              type="button"
              :class="{ active: session.materialPass === pass.id }"
              @click="session.materialPass = pass.id"
            >
              {{ pass.label }}
            </button>
          </div>
          <button
            v-if="hasJoints"
            type="button"
            class="sub-pill"
            @click="emit('toggle-demo')"
          >
            <StudioIcon name="play" :size="13" /> {{ tr("Motion") }}
          </button>
          <div v-if="posePresets.length > 1" class="sub-seg hide-xs" role="group" :aria-label="tr('Poses')">
            <button
              v-for="p in posePresets"
              :key="p.id"
              type="button"
              :class="{ active: activePoseId === p.id }"
              @click="selectPose(p.id)"
            >
              {{ p.label }}
            </button>
          </div>
          <button type="button" class="sub-pill" @click="emit('toggle-section')">
            <StudioIcon name="scissors" :size="13" /> {{ tr("Section") }}
          </button>
          <button type="button" class="sub-pill" @click="emit('toggle-explode')">
            <StudioIcon name="explode" :size="13" /> {{ tr("Explode") }}
          </button>
        </template>

        <template v-else>
          <button
            v-if="heroRenders.length"
            type="button"
            class="sub-pill"
            :class="{ active: session.compareMode === 'render_split' }"
            @click="toggleCompare('render_split')"
          >
            <StudioIcon name="compare" :size="13" /> {{ tr("Split Render") }}
          </button>
          <button
            v-if="conceptItems.length"
            type="button"
            class="sub-pill"
            :class="{ active: session.compareMode === 'concept_split' }"
            @click="toggleCompare('concept_split')"
          >
            <StudioIcon name="image" :size="13" /> {{ tr("Split Concept") }}
          </button>
          <button
            type="button"
            class="sub-pill"
            :class="{ active: session.compareMode === 'clay_pbr' }"
            @click="toggleCompare('clay_pbr')"
          >
            <StudioIcon name="palette" :size="13" /> Clay ↔ PBR
          </button>
          <button
            v-if="curatedGallery.length"
            type="button"
            class="sub-pill"
            @click="toggleDrawer('gallery')"
          >
            <StudioIcon name="grid" :size="13" /> {{ tr("Renders") }} ({{ heroRenders.length }})
          </button>
          <div v-if="posePresets.length > 1" class="sub-seg hide-xs" role="group" :aria-label="tr('Poses')">
            <button
              v-for="p in posePresets"
              :key="p.id"
              type="button"
              :class="{ active: activePoseId === p.id }"
              @click="selectPose(p.id)"
            >
              {{ p.label }}
            </button>
          </div>
        </template>
      </div>

      <!-- Compact Director's Filmstrip Dock (96-112px desktop / 68-80px phone) -->
      <div class="creation-dock">
        <!-- Continuous Scrub Rail with distinct Live Marker vs Inspection Cursor -->
        <div class="scrub-rail-wrap">
          <div class="scrub-track">
            <div class="scrub-fill" :style="{ width: session.scrubPct + '%' }" />
            <span
              v-if="pipeline.active"
              class="scrub-live-marker"
              :style="{ left: liveMarkerPct + '%' }"
              :title="tr('Live build position')"
            />
            <span
              v-for="cp in checkpointMarkers"
              :key="cp.id"
              class="scrub-cp-tick"
              :style="{ left: cp.pct + '%' }"
              :title="cp.label"
            />
          </div>
          <input
            class="scrub-input"
            type="range"
            min="0"
            max="100"
            step="1"
            :value="session.scrubPct"
            :aria-label="tr('Scrub creation timeline')"
            @input="onScrubInput"
          />
        </div>

        <div class="dock-main">
          <!-- Transport Controls -->
          <div class="dock-transport">
            <button
              v-if="pipeline.active && !playing"
              type="button"
              class="transport-live"
              :class="{ behind: session.pendingLiveUpdates > 0 || activeStage !== (pipeline.currentStage || 1) }"
              :title="tr(session.pendingLiveUpdates > 0 || activeStage !== (pipeline.currentStage || 1) ? 'Jump to live stage' : 'Following live build')"
              @click="emit('jump-live')"
            >
              <i class="pulse-dot" aria-hidden="true" />
              <span class="hide-xs">{{
                tr(
                  session.pendingLiveUpdates > 0 || activeStage !== (pipeline.currentStage || 1)
                    ? "Follow live"
                    : "Following live",
                )
              }}</span>
            </button>
            <button
              v-else
              type="button"
              class="transport-play"
              :class="{ playing }"
              :disabled="!playing && !canReplay"
              :title="tr(playing ? 'Stop' : canReplay ? playbackLabel : 'No recorded checkpoints yet')"
              @click="emit('replay')"
            >
              <StudioIcon :name="playing ? 'square' : 'play'" :size="14" />
              <span class="hide-xs">{{ tr(playing ? "Stop" : playbackLabel) }}</span>
            </button>
            <div class="transport-step-group" role="group" :aria-label="tr('Build history')">
              <button
                type="button"
                class="transport-icon"
                :title="tr('Previous stage')"
                :aria-label="tr('Previous stage')"
                :disabled="!previous"
                @click="previous && emit('stage', previous.id)"
              >
                <StudioIcon name="chevron-left" :size="15" />
              </button>
              <button
                type="button"
                class="transport-icon"
                :title="tr('Next stage')"
                :aria-label="tr('Next stage')"
                :disabled="!next"
                @click="next && emit('stage', next.id)"
              >
                <StudioIcon name="chevron-right" :size="15" />
              </button>
            </div>
            <button
              type="button"
              class="speed-pill hide-sm"
              :title="tr('Playback speed')"
              @click="cycleSpeed"
            >
              {{ session.playbackSpeed }}×
            </button>
          </div>

          <!-- 5 Same-Camera Chapter Cards -->
          <div class="chapter-strip" role="tablist" :aria-label="tr('Creation chapters')">
            <button
              v-for="(s, idx) in stages"
              :key="s.id"
              type="button"
              role="tab"
              class="chapter-card"
              :data-stage-id="s.id"
              :class="[
                s.state,
                {
                  selected: activeStage === s.id,
                  live: pipeline.active && pipeline.currentStage === s.id,
                  advisory: s.id === 5 && hasDfmAdvisories && s.state === 'done',
                },
              ]"
              :aria-selected="activeStage === s.id"
              :aria-label="shortStageName(s)"
              :disabled="!usableStage(s)"
              @click="emit('stage', s.id)"
            >
              <div class="cc-thumb">
                <img
                  v-if="thumbForStage(s.id)"
                  :src="thumbForStage(s.id) || ''"
                  :alt="tr(s.label)"
                  loading="lazy"
                />
                <StudioIcon v-else :name="stageIcons[s.key] || 'cube'" :size="16" />
                <span class="cc-num">{{ idx + 1 }}</span>
                <i class="cc-state-dot" :class="stageDotClass(s)" aria-hidden="true" />
              </div>
              <div class="cc-meta">
                <b class="cc-long">{{ shortStageName(s) }}</b>
                <b class="cc-short">{{ tr(["", "Ref", "Plan", "Form", "Look", "Proof"][s.id] || s.label) }}</b>
                <small v-if="stageClock(s)">{{ stageClock(s) }}</small>
                <small v-else-if="s.state === 'running'" class="live-txt">{{ tr("Live") }}</small>
                <small v-else-if="s.provenance === 'saved'" class="muted-txt">{{ tr("Saved") }}</small>
              </div>
            </button>
          </div>

          <!-- Concise 1-Sentence Narrative + 1 Non-Duplicate Primary Action -->
          <div class="dock-summary hide-md">
            <p class="dock-sentence" :title="narrative.sentence">{{ narrative.sentence }}</p>
            <button
              v-if="dockAction"
              type="button"
              class="btn ctrl-sm dock-cta"
              @click="runContextAction(dockAction.id)"
            >
              <StudioIcon :name="dockAction.icon" :size="13" />
              <span>{{ tr(dockAction.label) }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch, defineAsyncComponent } from "vue";
import { tr, locale, numberLabel } from "../i18n";
import { humanizeLabel } from "../utils/labels";
import {
  buildFixBrief,
  buildPartLineage,
  checkMatchesPart,
  checkPartIds,
  clock,
  distinctStageAsset,
  duration,
  elapsed,
  isDebugGlb,
  STAGE_SHORT_LABELS,
  stageIcons,
  stageSummaryAndAction,
  usableStage,
  versions,
  type StageContextAction,
} from "../utils/creation";
import {
  createCreationSession,
  stageToScrub,
  type CreationCompareMode,
  type CreationDrawerTab,
  type CreationMaterialPass,
  type CreationSessionState,
} from "../utils/creationSession";
import type {
  CheckScopeKey,
  PipelineStageItem,
  PipelineStatus,
  ProjectManifest,
  ScopedCheckItem,
} from "../types";
import StudioIcon from "./StudioIcon.vue";
import SpatialReview from "./SpatialReview.vue";
import RepairHistory from "./RepairHistory.vue";
import ReferenceCheck from "./ReferenceCheck.vue";
const StudyDialog=defineAsyncComponent(()=>import("../brain/StudyDialog.vue"));
const studyOpen=ref(false);

const props = defineProps<{
  project: ProjectManifest;
  pipeline: PipelineStatus;
  stage: number;
  playing: boolean;
  canRebuild?: boolean;
  activeUrl?: string;
  session?: CreationSessionState;
}>();

const emit = defineEmits<{
  stage: [id: number];
  scrub: [pct: number];
  replay: [];
  film: [];
  cover: [];
  rebuild: [];
  version: [url: string, checkpointId?: string];
  exit: [];
  "select-part": [partId: string | null];
  "select-subassembly": [subId: string | null];
  "focus-check": [check: ScopedCheckItem];
  "focus-failure": [];
  "compare-last-good": [];
  "jump-live": [];
  "watch-project": [projectId: string, runId?: string | null];
  "actuate-part": [jointId: string];
  "section-part": [partId: string];
  "toggle-demo": [];
  "apply-pose": [poseId: string];
  "toggle-section": [];
  "toggle-explode": [];
  "open-blueprint": [];
  "open-lightbox": [items: Array<{ url: string; title: string; subtitle?: string }>, index: number];
}>();

const fallbackSession = createCreationSession();
watch(()=>props.project.id,()=>studyOpen.value=false);
const session = computed(() => props.session ?? fallbackSession);
// Do not let repeated SSE heartbeats resurrect a dismissed build.
const runKey = computed(() => JSON.stringify([session.value.otherActiveRun?.projectId, session.value.otherActiveRun?.runId]));
const dismissedRuns = ref(new Set<string>());
const runDismissed = computed(() => dismissedRuns.value.has(runKey.value));
function dismissOtherRun() {
  dismissedRuns.value.add(runKey.value);
  session.value.otherActiveRun = null;
}

const lineageSheetOpen = ref(false);
const lineageCardEl = ref<HTMLElement | null>(null);
watch(
  () => session.value.focusedPartId,
  () => {
    lineageSheetOpen.value = false;
    if (lineageCardEl.value) lineageCardEl.value.scrollTop = 0;
  },
);

const now = ref(Date.now());
watch(
  () => props.pipeline.active,
  (active, _, cleanup) => {
    now.value = Date.now();
    if (!active) return;
    const timer = setInterval(() => {
      now.value = Date.now();
    }, 1000);
    cleanup(() => clearInterval(timer));
  },
  { immediate: true },
);

const stages = computed(() => props.pipeline.stages || []);
const usableSteps = computed(() => stages.value.filter(usableStage));
const activeStage = computed(() => props.stage || session.value.stage || props.pipeline.currentStage || 5);
watch(activeStage, () => {
  if (lineageCardEl.value) lineageCardEl.value.scrollTop = 0;
});
const currentStep = computed(
  () => usableSteps.value.find((s) => s.id === activeStage.value) || usableSteps.value.at(-1) || stages.value.at(-1),
);
const previous = computed(() => usableSteps.value.filter((s) => s.id < (currentStep.value?.id ?? 0)).at(-1));
const next = computed(() => usableSteps.value.find((s) => s.id > (currentStep.value?.id ?? 0)));

const projectTitle = computed(() => props.project.displayName?.trim() || formatProjectTitle(props.project.name));
const iterationTag = computed(() => {
  const it = props.project.iteration;
  if (!it || typeof it !== "object" || !it.number) return "";
  const tag = `V${it.number}`;
  return new RegExp(`\\b${tag}\\b`, "i").test(projectTitle.value) ? "" : tag;
});

const subParts = computed(() => props.project.subParts || []);
const assembledSubCount = computed(() => subParts.value.filter((s) => s.hasGlb).length);
const activeSub = computed(() =>
  session.value.activeSubAssemblyId
    ? subParts.value.find((s) => s.id === session.value.activeSubAssemblyId) || null
    : null,
);

const focusedLineage = computed(() => buildPartLineage(props.project, session.value.focusedPartId));
const lineageMetrics = computed(() => focusedLineage.value?.stageMetrics(activeStage.value) || []);
const narrative = computed(() =>
  stageSummaryAndAction(activeStage.value, props.project, focusedLineage.value, activeSub.value),
);
const canReplay = computed(
  () => checkpoints.value.length > 0 || usableSteps.value.length > 1 || Boolean(props.project.glbs?.length),
);
const dockAction = computed<StageContextAction | null>(() => {
  const act = narrative.value.action;
  if (!act) return null;
  if (focusedLineage.value) return act;
  // Avoid duplicating a button already displayed directly above in the contextual sub-bar
  const st = activeStage.value;
  if (st === 1 && act.id === "split_ref" && conceptItems.value.length > 0) return null;
  if (st === 2 && act.id === "unpack_bp") return null;
  if (st === 3 && act.id === "compare_diff" && availableDiffs.value.length > 0) return null;
  if (st === 4 && act.id === "clay_pbr") return null;
  if (st === 5 && act.id === "split_render" && heroRenders.value.length > 0) {
    return allChecks.value.length > 0 ? { id: "open_checks", label: "All Checks", icon: "shield" } : null;
  }
  return act;
});

const totalDisplay = computed(() => {
  const est = props.pipeline.estimated ?? !props.pipeline.events?.length;
  return clock(elapsed(props.pipeline, now.value), est);
});
const clockTooltip = computed(() => {
  const wall = clock(props.pipeline.wallDurationSec, false);
  return wall !== "—" && wall !== totalDisplay.value
    ? `${tr("Active task time")} · ${tr("Wall span")} ${wall}`
    : tr("Active task time");
});

const activeProgressText = computed(() => {
  const curStageObj = stages.value.find((s) => s.id === props.pipeline.currentStage);
  const pr = curStageObj?.progress || props.pipeline.progress;
  if (!pr || !pr.total) return "";
  return `${pr.done}/${pr.total}${pr.unit ? ` ${pr.unit}` : ""}`;
});

const liveHeadline = computed(() => {
  const p = props.pipeline;
  const parts: string[] = [];
  if (p.partPath) parts.push(p.partPath);
  if (p.task) parts.push(p.task);
  else if (p.message) parts.push(p.message);
  return parts.join(" · ") || tr("Building…");
});

const hasFailure = computed(
  () => props.pipeline.status === "error" || stages.value.some((s) => s.state === "error"),
);
const failingStage = computed(() => stages.value.find((s) => s.state === "error") || null);
const failureHeadline = computed(
  () =>
    props.pipeline.errorDetail?.part ||
    failingStage.value?.errorDetail?.part ||
    failingStage.value?.label ||
    tr("Build error"),
);
const failureTitle = computed(() => {
  const part = props.pipeline.errorDetail?.part || failingStage.value?.errorDetail?.part;
  return part ? `${tr("Failed on")} ${part}` : `${tr("Stage failed")} · ${failingStage.value?.label || ""}`;
});
const failureDetailText = computed(
  () =>
    props.pipeline.errorDetail?.message ||
    failingStage.value?.errorDetail?.message ||
    props.pipeline.message ||
    tr("Last saved 3D build kept on screen."),
);

const visibleScopes = computed(() => {
  const map = props.project.checkScopes;
  if (!map) return [];
  const order: CheckScopeKey[] = ["blueprint", "geo", "dfm", "tex", "ecad"];
  return order.map((k) => map[k]).filter((s) => s && s.status !== "none");
});

const mobileScopeSummary = computed(() => {
  const list = visibleScopes.value;
  if (!list.length) return { tone: "info", text: "" };
  const totalP0 = list.reduce((s, x) => s + (x.p0 || 0), 0);
  const totalP1 = list.reduce((s, x) => s + (x.p1 || 0), 0);
  if (totalP0 > 0) return { tone: "fail", text: `${totalP0} P0` };
  if (totalP1 > 0) return { tone: "advisory", text: `${totalP1} P1` };
  const passedCount = list.filter((x) => x.status === "pass").length;
  return { tone: "pass", text: `${passedCount}/${list.length} PASS` };
});

const activePoseId = ref<string>("rest");
watch(() => props.project.id, () => {
  activePoseId.value = "rest";
});
const posePresets = computed(() => {
  const joints = props.project.blueprint?.joints || [];
  if (!joints.length) return [];
  const hasBipolarOrRotaryOnly = joints.some((j) => j.range[0] < -1e-4 && j.range[1] > 1e-4) ||
    joints.every((j) => j.kind === "spin" || j.motion_profile === "momentary");
  const out: Array<{ id: string; label: string }> = [{ id: "rest", label: tr(hasBipolarOrRotaryOnly ? "Rest" : "Closed") }];
  const prod = props.project.productionPoses || [];
  if (prod.length > 0) {
    for (const p of prod.slice(0, 3)) {
      out.push({ id: p.name, label: humanize(p.name) });
    }
    return out;
  }
  const seq = (props.project.blueprint?.sequences || [])[0];
  if (seq && seq.steps?.length) {
    const ends: Array<{ time: number; jointId: string }> = [];
    for (const st of seq.steps) {
      const j = joints.find((x) => x.id === st.joint);
      const rest = j ? (j.initial ?? j.range[0]) : 0;
      const fromV = st.from ?? rest;
      const toV = st.to ?? (j ? j.range[1] : 1);
      if (Math.abs(toV - rest) > Math.abs(fromV - rest) + 1e-4) {
        ends.push({ time: Math.min(seq.duration_s || 4, st.start_s + st.duration_s), jointId: st.joint });
      }
    }
    ends.sort((a, b) => a.time - b.time);
    const dedup: Array<{ time: number; jointId: string }> = [];
    for (const e of ends) {
      if (!dedup.length || e.time - dedup[dedup.length - 1].time > 0.25) dedup.push(e);
    }
    dedup.slice(0, 3).forEach((e, idx) => {
      out.push({
        id: `seq_${seq.id}_${idx}`,
        label: dedup.length === 1 ? tr("Open") : humanize(e.jointId),
      });
    });
  }
  return out;
});
function selectPose(poseId: string) {
  activePoseId.value = poseId;
  emit("apply-pose", poseId);
}
const hasDfmAdvisories = computed(() => (props.project.checkScopes?.dfm?.p1 || 0) > 0);
const allChecks = computed(() => props.project.checks || []);
const filteredChecks = computed(() => {
  const subPartIds = activeSub.value?.partIds?.map((p) => p.toLowerCase()) || [];
  const partTarget = focusedLineage.value?.partId || session.value.focusedPartId || "";
  const list = allChecks.value.filter((c) => {
    if (session.value.checkScopeFilter !== "all" && c.scope !== session.value.checkScopeFilter) return false;
    const ids = checkPartIds(c);
    if (partTarget) {
      // Keep root-level checks (no partId) + exact multi-part token matches for this part
      return ids.length === 0 || checkMatchesPart(c, partTarget);
    }
    if (subPartIds.length) {
      return ids.length === 0 || ids.some((id) => subPartIds.includes(id.toLowerCase()));
    }
    return true;
  });
  const rank = (s: string) => (s === "fail" ? 0 : s === "advisory" ? 1 : 2);
  return [...list].sort((a, b) => rank(a.severity) - rank(b.severity));
});
const checksScopeNote = computed(() => {
  if (focusedLineage.value) {
    const matched = focusedLineage.value.checks.length;
    if (matched === 0) {
      return filteredChecks.value.length > 0
        ? `No checks for ${focusedLineage.value.label} · showing ${filteredChecks.value.length} root-level check${filteredChecks.value.length === 1 ? "" : "s"}.`
        : `No checks recorded for ${focusedLineage.value.label}.`;
    }
    return `Filtered for ${focusedLineage.value.label} (${matched} part check${matched === 1 ? "" : "s"}).`;
  }
  if (activeSub.value) {
    return `${activeSub.value.label || activeSub.value.id} · root-level assembly checks labeled ROOT.`;
  }
  return "";
});

const conceptItems = computed(() => {
  const out: Array<{ url: string; title: string; label: string; tag: string; subtitle: string; lineageWarning?: string | null }> = [];
  for (const r of props.project.refs || []) {
    const label = humanize(r.key);
    out.push({ url: r.url, title: label, label, tag: "REF", subtitle: "REF" });
  }
  for (const t of props.project.traces || []) {
    const label = humanize(t.key);
    out.push({ url: t.url, title: label, label, tag: "TRACE", subtitle: "TRACE" });
  }
  return out;
});
const registeredTraces = computed(() => (props.project.traceData || []).filter((t) => t.registered));
const availableDiffs = computed(() => (props.project.diffs || []).filter((d) => Boolean(d.overlayUrl)));
const activeDiffIou = computed(() => {
  const d = availableDiffs.value[session.value.activeDiffIndex] || availableDiffs.value[0];
  const iou = d?.report?.silhouette_iou;
  return iou != null && Number.isFinite(iou) ? `IoU ${iou.toFixed(3)}` : "";
});

const heroRenders = computed(() => (props.project.renders || []).filter((r) => r.kind !== "debug"));
const debugRenderCount = computed(() => (props.project.renders || []).filter((r) => r.kind === "debug").length);
const curatedGallery = computed(() => {
  const out: Array<{ url: string; title: string; label: string; tag: string; subtitle: string; lineageWarning?: string | null }> = [];
  for (const r of props.project.renders || []) {
    if (r.kind === "debug" && !session.value.showDebugCaptures) continue;
    const label = humanize(r.key);
    out.push({
      url: r.url,
      title: label,
      label,
      tag: r.kind === "debug" ? "QA" : r.kind === "sheet" ? "SHEET" : "RENDER",
      subtitle: r.lineageWarning || (r.kind === "debug" ? "QA Capture" : "Render"),
      lineageWarning: r.lineageWarning,
    });
  }
  for (const d of availableDiffs.value) {
    if (!d.overlayUrl) continue;
    out.push({
      url: d.overlayUrl,
      title: `Diff ${d.label}`,
      label: `Diff ${d.label}`,
      tag: "DIFF",
      subtitle: d.report?.silhouette_iou != null ? `IoU ${d.report.silhouette_iou.toFixed(3)}` : "DIFF",
    });
  }
  for (const r of conceptItems.value) out.push(r);
  return out;
});

const files = computed(() => versions(props.project.glbs || []));
const checkpoints = computed(() => props.pipeline.checkpoints || []);
const recentEvents = computed(() => [...(props.pipeline.events || [])].reverse());
const hasJoints = computed(() => (props.project.blueprint?.joints?.length || 0) > 0);
const playbackLabel = computed(() =>
  props.pipeline.hasCheckpoints || props.pipeline.hasRecordedHistory ? "Replay" : "Tour",
);

const stage3Resolution = computed(() =>
  distinctStageAsset(3, props.project.glbs || [], props.pipeline.checkpoints || []),
);
const stage3SourceLabel = computed(() => {
  switch (stage3Resolution.value.source) {
    case "checkpoint":
      return tr("Recorded checkpoint");
    case "saved":
      return tr("Saved sculpt");
    case "clay_fallback":
      return tr("Clay over saved mesh");
    default:
      return tr("Blockout");
  }
});

const materialPasses: Array<{ id: CreationMaterialPass; label: string }> = [
  { id: "final", label: "Final" },
  { id: "clay", label: "Clay" },
  { id: "albedo", label: "Albedo" },
  { id: "normals", label: "Normals" },
  { id: "roughness", label: "Rough" },
];

const drawerTabs = computed(() => {
  const list: Array<{ id: Exclude<CreationDrawerTab, null>; label: string; ariaLabel?: string; count?: number }> = [
    { id: "checks", label: "Checks", count: allChecks.value.length },
  ];
  if (session.value.iterationDiff) list.push({ id: "changes", label: "Changes" });
  if (subParts.value.length) list.push({ id: "subassemblies", label: "Parts", count: subParts.value.length });
  if (curatedGallery.value.length || debugRenderCount.value) {
    list.push({ id: "gallery", label: "Gallery", count: heroRenders.value.length + conceptItems.value.length });
  }
  list.push({ id: "files", label: "Files", ariaLabel: "Model files", count: files.value.length + checkpoints.value.length });
  list.push({ id: "events", label: "Events", count: props.pipeline.events?.length || 0 });
  return list;
});

const liveMarkerPct = computed(() => stageToScrub(props.pipeline.currentStage || 1));
const checkpointMarkers = computed(() =>
  checkpoints.value.map((cp) => ({
    id: cp.id,
    pct: stageToScrub(cp.stage),
    label: `S${cp.stage} · ${cp.label}`,
  })),
);

function formatProjectTitle(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/\s/.test(trimmed) || /[A-Z]/.test(trimmed)) return trimmed;
  return humanize(trimmed);
}

function humanize(raw: string): string {
  return humanizeLabel(raw);
}

function thumbOf(url: string, w = 240): string {
  if (!url) return "";
  if (url.startsWith("/api/thumb/") || /\.svg(\?|$)/i.test(url)) return url;
  if (url.startsWith("/api/file/")) {
    const [base, qs] = url.split("?");
    return `${base.replace(/^\/api\/file\//, "/api/thumb/")}?w=${w}${qs ? `&${qs}` : ""}`;
  }
  return url;
}

function thumbForStage(stageId: number): string | null {
  const key = `${props.project.id}:${stageId}`;
  if (session.value.stageThumbs[key]) return session.value.stageThumbs[key];
  if (stageId === 1) {
    const ref = props.project.refs?.[0] || props.project.traces?.[0];
    return ref ? thumbOf(ref.url, 180) : null;
  }
  if (stageId === 2 && props.project.svgUrl) return props.project.svgUrl;
  if (stageId === 5) {
    const hero = heroRenders.value[0];
    return hero ? thumbOf(hero.url, 180) : null;
  }
  return null;
}

function shortScopeLabel(scope: CheckScopeKey): string {
  if (scope === "blueprint") return "BP";
  return scope.toUpperCase();
}

function shortStageName(s: PipelineStageItem): string {
  return tr(STAGE_SHORT_LABELS[s.id] || s.label);
}

function stageClock(s: PipelineStageItem): string {
  const est = s.estimated ?? (props.pipeline.estimated ?? !props.pipeline.events?.length);
  const txt = clock(duration(s, now.value), est);
  return txt === "—" ? "" : txt;
}

function stageDotClass(s: PipelineStageItem): string {
  if (s.state === "error") return "bad";
  if (s.state === "running") return "live";
  if (s.id === 5 && hasDfmAdvisories.value && s.state === "done") return "warn";
  if (s.state === "done") return "ok";
  return "pending";
}

function stageLabelFor(stageId: number): string {
  const match = stages.value.find((s) => s.id === stageId);
  return match ? tr(match.label) : `${tr("Stage")} ${stageId}`;
}

function toggleDrawer(tab: CreationDrawerTab) {
  session.value.drawerTab = session.value.drawerTab === tab ? null : tab;
}

function openScopeChecks(scope: CheckScopeKey) {
  if (session.value.drawerTab === "checks" && session.value.checkScopeFilter === scope) {
    session.value.drawerTab = null;
    return;
  }
  session.value.checkScopeFilter = scope;
  session.value.drawerTab = "checks";
}

function toggleCompare(mode: CreationCompareMode) {
  session.value.compareMode = session.value.compareMode === mode ? "off" : mode;
}

const referenceSubject = computed(() => {
  const file = props.project.refs?.[session.value.activeRefIndex]?.name;
  const id = file && props.project.presentation?.referenceSubjects?.[file];
  return id && subParts.value.find(sub => sub.id === id && sub.hasAssembledInRoot);
});
function selectRef(idx: number) {
  session.value.activeRefIndex = idx;
  if (referenceSubject.value) emit("select-subassembly", referenceSubject.value.id);
  if (session.value.compareMode === "off") {
    session.value.compareMode = "concept_split";
  }
}

function onScrubInput(e: Event) {
  const val = Number((e.target as HTMLInputElement).value);
  if (Number.isFinite(val)) emit("scrub", val);
}

function cycleSpeed() {
  const order: Array<0.5 | 1 | 2> = [0.5, 1, 2];
  const idx = order.indexOf(session.value.playbackSpeed);
  session.value.playbackSpeed = order[(idx + 1) % order.length];
}

function runContextAction(id: StageContextAction["id"]) {
  switch (id) {
    case "split_ref":
      toggleCompare("concept_split");
      break;
    case "unpack_bp":
      session.value.blueprintUnpackPct = session.value.blueprintUnpackPct > 20 ? 0 : 75;
      break;
    case "compare_diff":
      toggleCompare("edge_diff");
      break;
    case "clay_pbr":
      toggleCompare("clay_pbr");
      break;
    case "actuate":
      if (focusedLineage.value?.joint) emit("actuate-part", focusedLineage.value.joint.id);
      else emit("toggle-demo");
      break;
    case "split_render":
      toggleCompare("render_split");
      break;
    case "open_checks":
      toggleDrawer("checks");
      break;
  }
}

async function copyFixBrief() {
  const errDetail = props.pipeline.errorDetail || failingStage.value?.errorDetail || null;
  const failing = errDetail?.part
    ? allChecks.value.find((c) => c.severity === "fail" && checkMatchesPart(c, errDetail.part)) || null
    : allChecks.value.find((c) => c.severity === "fail") || null;
  const text = buildFixBrief(props.project, errDetail, failing);
  try {
    await navigator.clipboard.writeText(text);
    session.value.copiedBriefFlash = true;
    setTimeout(() => {
      session.value.copiedBriefFlash = false;
    }, 2200);
  } catch {
    // ignore clipboard fallback
  }
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function formatDeltaVec(sizeDelta: number[], posDelta: number[]): string {
  const maxS = Math.max(...sizeDelta.map(Math.abs));
  if (maxS >= 0.05) return `size Δ ${sizeDelta.map((v) => signed(v)).join("/")}`;
  return `pos Δ ${posDelta.map((v) => signed(v)).join("/")}`;
}

function stamp(when?: string | number) {
  if (!when || !Number.isFinite(new Date(when).valueOf())) return "—";
  return new Date(when).toLocaleString(locale.value, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
</script>

<style scoped>
.creation-hud {
  position: absolute;
  inset: 0;
  z-index: 15;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px 14px 12px;
  gap: 8px;
  overflow: hidden;
}

/* 1. TOP FLOATING HEADER */
.creation-topbar {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  min-height: 44px;
  border-radius: 14px;
  background: var(--bg-glass);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-soft);
}
.ct-left,
.ct-right,
.ct-crumb,
.ct-scopes {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ct-left {
  flex: 1;
  overflow: hidden;
}
.ct-crumb {
  flex-shrink: 1;
  overflow: hidden;
  font-size: 13px;
}
.ct-project {
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ct-sep {
  color: var(--text-dim);
  font-size: 12px;
}
.ct-iter {
  font: 600 11.5px var(--font-mono);
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--cyan-soft);
  color: var(--cyan);
  flex-shrink: 0;
}
.ct-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: border-color 0.14s, background 0.14s;
}
.ct-chip.ct-film{color:white;background:#1854e9;border:0;min-height:31px;padding:0 12px}
.ct-chip.ct-film:hover{background:#0d41c5}
.ct-chip:hover {
  border-color: var(--border-strong);
}
.ct-chip.active-part {
  background: var(--cyan-soft);
  border-color: color-mix(in srgb, var(--cyan) 50%, transparent);
  color: var(--cyan);
}
.ct-chip.active-sub {
  background: var(--violet-soft);
  border-color: color-mix(in srgb, var(--violet) 45%, transparent);
  color: var(--violet);
}
.ct-chip.delta-pill {
  background: var(--cyan-soft);
  color: var(--cyan);
  border-color: color-mix(in srgb, var(--cyan) 32%, transparent);
}
.ct-chip.delta-pill.chosen {
  background: var(--cyan);
  color: #fff;
}
.ct-chip.jump-live {
  background: var(--primary-bg);
  color: #fff;
  border-color: transparent;
}
.ct-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  font-size: 12px;
  max-width: min(640px, 46vw);
  overflow: hidden;
  flex-shrink: 1;
}
.ct-status.live {
  background: var(--cyan-soft);
  color: var(--cyan);
  border: 1px solid color-mix(in srgb, var(--cyan) 38%, transparent);
}
.ct-status.live.stale {
  background: var(--amber-soft);
  color: var(--amber);
  border-color: color-mix(in srgb, var(--amber) 45%, transparent);
}
.ct-status.error {
  background: var(--red-soft);
  color: var(--red);
  border: 1px solid color-mix(in srgb, var(--red) 45%, transparent);
}
.ct-status-msg {
  color: var(--text-main);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ct-progress-pill {
  font-style: normal;
  font: 600 11px var(--font-mono);
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  flex-shrink: 0;
}
.ct-clock {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: 500 12px var(--font-mono);
  color: var(--text-muted);
  padding: 0 6px;
  flex-shrink: 0;
}
.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 25%, transparent);
  animation: bdPulse 1.6s ease-in-out infinite;
  flex-shrink: 0;
}
@keyframes bdPulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.84); }
}

.scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font: 600 11px var(--font-mono);
  cursor: pointer;
}
.scope-pill.chosen {
  border-color: var(--cyan);
  background: var(--cyan-soft);
}
.scope-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
}
.scope-pill.pass .scope-dot { background: var(--green); }
.scope-pill.info .scope-dot { background: var(--text-dim); }
.scope-pill.info { color: var(--text-muted); }
.scope-pill.advisory .scope-dot { background: var(--amber); }
.scope-pill.advisory small { color: var(--amber); }
.scope-pill.fail .scope-dot { background: var(--red); }
.scope-pill.fail small { color: var(--red); }

.ct-icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.ct-icon-btn:hover { border-color: var(--border-strong); }
.ct-icon-btn.chosen { background: var(--cyan-soft); color: var(--cyan); border-color: var(--cyan); }
.ct-icon-btn.exit-btn { background: var(--bg-card); }
.ct-mobile-pill {
  display: none;
  align-items: center;
  gap: 7px;
  min-height: 28px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.ct-mobile-pill strong { font-weight: 650; }
.ct-mobile-badge {
  font: 700 10px var(--font-mono);
  padding: 1px 6px;
  border-radius: 999px;
}
.ct-mobile-pill.pass .ct-mobile-badge { background: var(--green-soft); color: var(--green); }
.ct-mobile-pill.advisory .ct-mobile-badge { background: var(--amber-soft); color: var(--amber); }
.ct-mobile-pill.fail .ct-mobile-badge { background: var(--red-soft); color: var(--red); }
.ct-mobile-pill.info .ct-mobile-badge { background: var(--cyan-soft); color: var(--cyan); }

/* FAILURE RECOVERY & CONCURRENT TOAST */
.failure-recovery-bar {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  max-width: min(1040px, calc(100% - 126px));
  padding: 10px 14px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--red) 14%, var(--bg-panel));
  border: 1px solid color-mix(in srgb, var(--red) 45%, transparent);
  box-shadow: var(--shadow-soft);
}
.fr-text {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--text-main);
}
.fr-text svg { color: var(--red); margin-top: 2px; }
.fr-text p { margin: 2px 0 0; font-size: 12px; color: var(--text-muted); }
.fr-actions { display: flex; gap: 6px; flex-wrap: wrap; }

.concurrent-run-toast {
  pointer-events: auto;
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  border: 1px solid var(--border-strong);
  font-size: 12px;
  color: var(--text-main);
  box-shadow: var(--shadow-soft);
}
.concurrent-run-toast .pulse-dot { color: var(--cyan); }
.concurrent-run-toast { box-shadow: none; flex-shrink: 0; gap: 5px; padding: 2px 6px; font-size: 11px; }
.run-name { max-width: 108px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cc-meta .cc-short { display: none; }
@media (max-width: 540px) {
  .cc-meta .cc-long, .dock-main .transport-step-group, .concurrent-run-toast .pulse-dot { display: none; }
  .cc-meta .cc-short { display: block; }
  .concurrent-run-toast { gap: 2px; padding: 1px 4px; }
}

/* 2. PART-FIRST REVERSE LINEAGE CARD (positioned out of flex flow so bottom dock NEVER overflows) */
.lineage-compact-chip {
  display: none;
  pointer-events: auto;
  position: absolute;
  top: 46px;
  left: 8px;
  z-index: 18;
  align-items: center;
  gap: 6px;
  max-width: min(260px, calc(100vw - 140px));
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  border: 1px solid color-mix(in srgb, var(--cyan) 42%, var(--border-subtle));
  color: var(--text-main);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--shadow-soft);
}
.lineage-compact-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lineage-card {
  pointer-events: auto;
  position: absolute;
  top: 64px;
  left: 14px;
  z-index: 18;
  width: min(330px, calc(100vw - 32px));
  max-height: calc(100% - 210px);
  overflow-y: auto;
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--bg-glass);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid color-mix(in srgb, var(--cyan) 36%, var(--border-subtle));
  box-shadow: var(--shadow-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.lc-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.lc-eyebrow {
  font: 600 10.5px var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--cyan);
}
.lc-head h3 {
  margin: 2px 0 0;
  font-size: 15px;
  line-height: 1.2;
}
.lc-sentence {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--text-muted);
}
.lc-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.lc-metric {
  padding: 6px 8px;
  border-radius: 9px;
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  display: grid;
  gap: 2px;
}
.lc-metric small { font-size: 10.5px; color: var(--text-dim); }
.lc-metric b { font: 600 12px var(--font-mono); color: var(--text-main); }
.lc-metric.ok b { color: var(--green); }
.lc-metric.warn b { color: var(--amber); }
.lc-metric.bad b { color: var(--red); }
.lc-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.lc-hint { font-size: 11px; color: var(--text-dim); }

/* 3. COMPACT STAGE 1 REFERENCE EASEL */
.concept-easel {
  pointer-events: auto;
  position: absolute;
  top: 64px;
  left: 14px;
  z-index: 17;
  max-width: min(350px, calc(100vw - 32px));
  max-height: calc(100% - 210px);
  overflow-y: auto;
  padding: 9px 10px;
  border-radius: 14px;
  background: var(--bg-glass);
  backdrop-filter: blur(18px);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ce-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
}
.ce-head span { display: inline-flex; align-items: center; gap: 5px; }
.ce-reg-badge {
  font: 600 10.5px var(--font-mono);
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--green-soft);
  color: var(--green);
}
.ce-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.ce-thumb {
  position: relative;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  overflow: hidden;
  background: var(--bg-card);
  padding: 0;
  aspect-ratio: 4/3;
  cursor: pointer;
}
.ce-thumb.chosen { border-color: var(--cyan); box-shadow: 0 0 0 1px var(--cyan); }
.ce-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ce-thumb span {
  position: absolute;
  right: 4px;
  bottom: 4px;
  font: 700 9px var(--font-mono);
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(10, 15, 25, 0.78);
  color: #fff;
}

/* 4. ON-DEMAND RIGHT CONTEXTUAL DRAWER */
.creation-drawer {
  pointer-events: auto;
  position: absolute;
  top: 64px;
  right: 14px;
  bottom: 164px;
  width: min(398px, calc(100vw - 28px));
  border-radius: 16px;
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.22);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 20;
}
.cd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 10px 0;
  border-bottom: 1px solid var(--border-subtle);
}
.cd-tabs {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}
.cd-tabs button {
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  padding: 8px 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.cd-tabs button.chosen { color: var(--cyan); border-color: var(--cyan); }
.cd-tabs small { font: 500 10.5px var(--font-mono); opacity: 0.8; }
.cd-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cd-empty { color: var(--text-muted); font-size: 12.5px; margin: 12px 0; text-align: center; }
.cd-filter-row { display: flex; flex-wrap: wrap; gap: 5px; }
.filter-chip {
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-muted);
  font: 600 11px var(--font-mono);
  cursor: pointer;
}
.filter-chip.chosen { background: var(--cyan-soft); color: var(--cyan); border-color: var(--cyan); }
.filter-chip.advisory small { color: var(--amber); margin-left: 3px; }
.filter-chip.fail small { color: var(--red); margin-left: 3px; }

.check-row,
.sub-row,
.file-row,
.ev-row,
.cd-item-btn {
  width: 100%;
  text-align: left;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  border-radius: 10px;
  padding: 8px 10px;
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s;
}
.check-row:hover,
.sub-row:hover,
.file-row:hover,
.ev-row:hover:not(:disabled),
.cd-item-btn:hover { border-color: var(--border-strong); }
.check-row.fail { border-left: 3px solid var(--red); }
.check-row.advisory { border-left: 3px solid var(--amber); }
.check-row.pass { border-left: 3px solid var(--green); }
.cr-top { display: flex; align-items: center; gap: 6px; font-size: 12.5px; }
.cr-scope { font: 700 10px var(--font-mono); color: var(--text-dim); }
.cr-root-tag {
  font: 700 9.5px var(--font-mono);
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  color: var(--text-dim);
}
.cd-scope-note {
  margin: 0 0 6px;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.35;
}
.cr-sev {
  font: 700 10px var(--font-mono);
  padding: 1px 5px;
  border-radius: 5px;
}
.cr-sev.pass { background: var(--green-soft); color: var(--green); }
.cr-sev.advisory { background: var(--amber-soft); color: var(--amber); }
.cr-sev.fail { background: var(--red-soft); color: var(--red); }
.cr-title { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cr-measure {
  margin-top: 4px;
  display: flex;
  justify-content: space-between;
  font: 600 11.5px var(--font-mono);
}
.cr-measure small { color: var(--text-dim); font-weight: 500; }
.cr-detail { margin: 4px 0 0; font-size: 11.5px; color: var(--text-muted); line-height: 1.35; }

.diff-summary-box {
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--cyan-soft);
  border: 1px solid color-mix(in srgb, var(--cyan) 28%, transparent);
}
.ds-head { display: flex; flex-direction: column; gap: 2px; }
.ds-head span { font-size: 12px; color: var(--text-muted); }
.ds-metrics { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; font: 600 11.5px var(--font-mono); color: var(--cyan); }
.ds-bullets { margin: 6px 0 0; padding-left: 16px; font-size: 12px; color: var(--text-main); }
.cd-group { display: flex; flex-direction: column; gap: 5px; }
.cd-group h4 { margin: 4px 0 2px; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-dim); }
.cd-kv {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--bg-elev);
}
.cd-kv.mono { font-family: var(--font-mono); font-size: 11px; }
.cd-item-btn { display: flex; align-items: center; gap: 8px; font-size: 12.5px; padding: 7px 9px; }
.cd-item-btn small { margin-left: auto; color: var(--text-dim); font: 500 11px var(--font-mono); }
.tag-add { color: var(--green); font-weight: 800; }
.tag-mod { color: var(--cyan); font-weight: 800; }

.sub-row,
.file-row { display: flex; align-items: center; gap: 9px; }
.sub-row.selected,
.file-row.selected { background: var(--cyan-soft); border-color: var(--cyan); }
.file-row.debug { opacity: 0.68; }
.sub-glyph {
  width: 28px; height: 28px; border-radius: 8px; background: var(--bg-card);
  display: grid; place-items: center; color: var(--cyan); flex-shrink: 0;
}
.sub-info,
.file-row > span { flex: 1; min-width: 0; display: grid; gap: 2px; }
.sub-info b,
.file-row b { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub-info small,
.file-row small { font-size: 11px; color: var(--text-muted); }

.cd-gallery-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-muted);
}
.cd-toggle { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.cd-gallery-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.cd-gal-card {
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  overflow: hidden;
  background: var(--bg-elev);
  padding: 0;
  text-align: left;
  cursor: pointer;
}
.cd-gal-card img { width: 100%; aspect-ratio: 4/3; object-fit: cover; display: block; background: var(--bg-card); }
.cd-gal-meta { padding: 6px 7px; display: grid; gap: 2px; }
.cd-gal-meta span { font-size: 11px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-gal-tag { font-style: normal; font: 600 9.5px var(--font-mono); color: var(--cyan); }
.cd-gal-tag.warn { color: var(--amber); }

.ev-top { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted); }
.ev-stage { font-weight: 700; color: var(--cyan); }
.ev-status { font: 600 10px var(--font-mono); text-transform: uppercase; }
.ev-status.error { color: var(--red); }
.ev-status.running { color: var(--cyan); }
.ev-top time { margin-left: auto; font-family: var(--font-mono); font-size: 10.5px; }
.ev-row p { margin: 4px 0 0; font-size: 12px; line-height: 1.35; }

/* 5. BOTTOM FLOATING STACK */
.creation-bottom-stack {
  pointer-events: none;
  margin-top: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.stage-subbar {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: center;
  max-width: min(860px, 100%);
  padding: 5px 8px;
  border-radius: 999px;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-soft);
}
.sub-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-main);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.sub-pill:hover { background: var(--bg-elev); }
.sub-pill.active {
  background: var(--cyan-soft);
  color: var(--cyan);
  border-color: color-mix(in srgb, var(--cyan) 42%, transparent);
}
.sub-pill small { font: 600 10.5px var(--font-mono); opacity: 0.85; }
.sub-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
}
.sub-seg button {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.sub-seg button.active { background: var(--bg-panel); color: var(--cyan); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12); }
.sub-provenance {
  font: 600 11px var(--font-mono);
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-elev);
  color: var(--text-muted);
}
.sub-provenance.checkpoint { background: var(--green-soft); color: var(--green); }
.sub-provenance.clay_fallback { background: var(--amber-soft); color: var(--amber); }
.sub-slider {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.sub-slider input { width: 84px; accent-color: var(--cyan); }
.sub-slider small { font: 600 11px var(--font-mono); min-width: 30px; }

/* BOTTOM DIRECTOR'S FILMSTRIP (96-112px desktop) */
.creation-dock {
  pointer-events: auto;
  width: min(1290px, 100%);
  border-radius: 16px;
  background: var(--bg-glass);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border: 1px solid var(--border-subtle);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.16);
  padding: 8px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scrub-rail-wrap {
  position: relative;
  height: 16px;
  display: flex;
  align-items: center;
}
.scrub-track {
  position: relative;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: var(--border-subtle);
}
.scrub-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--cyan), #60a5fa);
  transition: width 0.08s linear;
}
.scrub-live-marker {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--green);
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--green) 26%, transparent);
}
.scrub-cp-tick {
  position: absolute;
  top: -3px;
  width: 2px;
  height: 10px;
  border-radius: 2px;
  background: var(--cyan);
  transform: translateX(-50%);
}
.scrub-input {
  position: absolute;
  inset: -4px 0;
  width: 100%;
  margin: 0;
  opacity: 0;
  cursor: ew-resize;
}

.dock-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) minmax(235px, 295px);
  align-items: center;
  gap: 10px;
}
.dock-transport {
  display: flex;
  align-items: center;
  gap: 6px;
}
.transport-play {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 44px;
  padding: 0 14px;
  border-radius: 12px;
  border: 0;
  background: var(--primary-bg);
  color: #fff;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
}
.transport-play.playing { background: var(--red); }
.transport-play:disabled { opacity: 0.42; cursor: default; }
.transport-live {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 44px;
  padding: 0 13px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--cyan) 42%, var(--border-subtle));
  background: var(--cyan-soft);
  color: var(--cyan);
  font-size: 12.5px;
  font-weight: 650;
  cursor: pointer;
  white-space: nowrap;
}
.transport-live.behind {
  background: var(--primary-bg);
  border-color: transparent;
  color: #fff;
}
.transport-step-group { display: flex; gap: 3px; }
.transport-icon {
  width: 34px;
  height: 44px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.transport-icon:disabled { opacity: 0.38; cursor: default; }
.speed-pill {
  height: 32px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  font: 600 11.5px var(--font-mono);
  color: var(--text-muted);
  cursor: pointer;
}

.chapter-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  min-width: 0;
}
.chapter-card {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  padding: 5px 8px 5px 6px;
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: border-color 0.14s, background 0.14s, transform 0.12s;
}
.chapter-card:hover:not(:disabled) { border-color: var(--border-strong); }
.chapter-card:disabled { opacity: 0.45; cursor: default; }
.chapter-card.selected {
  background: var(--cyan-soft);
  border-color: var(--cyan);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--cyan) 35%, transparent);
}
.cc-thumb {
  position: relative;
  width: 46px;
  height: 38px;
  border-radius: 7px;
  overflow: hidden;
  background: var(--bg-card);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  color: var(--cyan);
}
.cc-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cc-num {
  position: absolute;
  left: 3px;
  top: 2px;
  font: 700 9.5px var(--font-mono);
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(11, 15, 24, 0.72);
  color: #fff;
}
.cc-state-dot {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  border: 1.5px solid var(--bg-panel);
}
.cc-state-dot.ok { background: var(--green); }
.cc-state-dot.warn { background: var(--amber); }
.cc-state-dot.bad { background: var(--red); }
.cc-state-dot.live { background: var(--cyan); animation: bdPulse 1.4s infinite; }
.cc-state-dot.pending { background: var(--text-dim); }
.cc-meta { display: grid; gap: 1px; min-width: 0; }
.cc-meta b {
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cc-meta small { font: 500 10.5px var(--font-mono); color: var(--text-muted); }
.cc-meta small.live-txt { color: var(--cyan); }

.dock-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-left: 10px;
  border-left: 1px solid var(--border-subtle);
  min-width: 0;
}
.dock-sentence {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.3;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.dock-cta {
  flex-shrink: 0;
  white-space: nowrap;
  max-width: 146px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tiny-x {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.tiny-x:hover { background: var(--bg-elev); color: var(--text-main); }

/* RESPONSIVE: TABLET & PHONE PORTRAIT / LANDSCAPE */
@media (max-width: 1120px) {
  .dock-main { grid-template-columns: auto minmax(0, 1fr); }
  .hide-md { display: none; }
}
@media (max-width: 760px) {
  .creation-hud { padding: 8px; gap: 6px; }
  .creation-topbar { padding: 4px 8px; min-height: 40px; }
  .ct-mobile-pill { display: inline-flex; }
  .ct-scopes, .ct-clock, .hide-sm, .hide-mobile-crumb, .hide-when-compact-chip { display: none; }
  /* Portrait & narrow phones: keep 3D model unobstructed via compact toggle chip + height-limited sheet */
  .lineage-compact-chip { display: inline-flex; top: 52px; left: 8px; max-width: calc(100vw - 72px); }
  .lineage-card {
    display: none;
    top: 86px;
    left: 8px;
    width: min(300px, calc(100vw - 24px));
    max-height: calc(100% - 196px);
    overflow-y: auto;
    padding: 10px 12px;
  }
  .lineage-card.sheet-open { display: flex; }
  .lc-hint { display: none; }
  .stage-subbar {
    padding: 4px 18px 4px 6px;
    gap: 4px;
    max-width: 100%;
    flex-wrap: nowrap;
    overflow-x: auto;
    justify-content: flex-start;
    scrollbar-width: none;
    -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 calc(100% - 22px), transparent 100%);
    mask-image: linear-gradient(90deg, #000 0%, #000 calc(100% - 22px), transparent 100%);
  }
  .stage-subbar::-webkit-scrollbar { display: none; }
  .stage-subbar > * { flex-shrink: 0; }
  .hide-xs { display: none; }
  .creation-dock { padding: 6px 8px 8px; gap: 6px; }
  .dock-main { gap: 6px; }
  .transport-play { width: 34px; padding: 0; }
  .chapter-strip { gap: 3px; }
  .transport-icon { width: 32px; }
  .chapter-card { flex-direction: column; justify-content: center; padding: 4px; gap: 2px; min-height: 46px; }
  .cc-thumb { width: 100%; height: 26px; }
  .cc-meta b { font-size: 10.5px; }
  .cc-meta small { display: none; }
  .creation-drawer {
    top: 64px;
    left: 8px;
    right: 8px;
    bottom: 112px;
    width: auto;
    max-height: none;
    border-radius: 16px;
  }
  .concept-easel { display: none; }
}
@media (max-height: 460px) {
  /* Phone landscape (e.g. 844x390): reserve bottom dock unconditionally; collapse part lineage to chip + scrollable sheet */
  .creation-hud { padding: 6px 8px; gap: 4px; }
  .creation-topbar { min-height: 36px; padding: 3px 8px; }
  .hide-mobile-crumb, .hide-sm, .hide-when-compact-chip { display: none; }
  .stage-subbar { display: inline-flex; flex-wrap: nowrap; overflow-x: auto; justify-content: flex-start;
    padding: 2px 5px; max-width: 100%; }
  .stage-subbar > * { flex-shrink: 0; }
  .sub-pill { min-height: 28px; padding: 4px 8px; }
  .stage-subbar .sub-seg.hide-xs, .ct-scopes { display: none; }
  .concept-easel { display: none; }
  .creation-dock { padding: 4px 8px 6px; gap: 4px; }
  .scrub-rail-wrap { height: 10px; }
  .chapter-card { min-height: 40px; padding: 3px 6px; }
  .cc-thumb { width: 32px; height: 26px; }
  @media (max-width: 960px) {
    .cc-meta .cc-long { display: none; }
    .cc-meta .cc-short { display: block; }
  }
  .transport-play, .transport-icon { height: 38px; }
  .lineage-compact-chip { display: inline-flex; }
  .lineage-card {
    display: none;
    top: 82px;
    left: 8px;
    width: min(320px, calc(100vw - 120px));
    max-height: calc(100% - 154px);
    overflow-y: auto;
    padding: 8px 10px;
  }
  .lineage-card.sheet-open { display: flex; }
  .lc-hint { display: none; }
}
</style>
