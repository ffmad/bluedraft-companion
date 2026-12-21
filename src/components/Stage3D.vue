<template>
  <div class="studio-canvas-area">
    <div ref="stageWrap" class="stage-wrap" :class="[`backdrop-${backdrop}`,{placing:!!trial,'model-view':!creationOpen && !showStageBoard,'use-pan':panMode,'has-tools':!!activeSheet,'touching':showHotspots}]">
      <canvas
        ref="canvasEl"
        class="stage-canvas"
        :data-labels="labelsVisible && labels.length ? (gpuLabels ? 'ultra-text' : 'html') : undefined"
        tabindex="0"
        :aria-label="tr('3D view')"
        @wheel.passive="cancelNavigation"
        @lostpointercapture="onLostPointer"
        :class="canvasCursorClass"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @pointerleave="onPointerLeave"
      />

      <button v-if="usingHands && hands?.turnHandle" type="button" aria-label="Drag to turn" title="Drag to turn" class="spin-grip"
        :style="hands.turnHandle" @pointerdown.stop.prevent="hands.spin($event)" @keydown.left.prevent="hands.turn(-5)" @keydown.right.prevent="hands.turn(5)">
        <StudioIcon name="refresh" :size="19"/>
      </button>
      <PlacementPanel v-if="trial" :body="trial.body" :name="trial.title" :units="units" :camera="trial.camera"
        @redraw="showTrial" @close="closeTrial()" @pin="requestPlacement" />
      <div v-if="trialError" class="live-toast" role="status">{{trialError}}</div>
      <ShaderLab ref="lookSheet" class="stage-look" v-if="labOpen && !suspended && !creationOpen && lookPlan.length && !showStageBoard"
        floating :settings="look" :plan="lookPlan" :status="lookStatus" :can-save="canSaveLook"
        :project="projectId" :asset="lookAsset" @change="emit('preview-look',$event)" @commit="emit('save-look')" @close="labOpen=false"/>
      <div v-if="labelsVisible && labels.length" class="part-annotations">
        <svg width="100%" height="100%" aria-hidden="true">
          <g v-for="p in labels" :key="p.id" :class="{ chosen: selectedPartId === p.id }">
            <line :x1="p.x + (p.ax - p.x) / edgeScale(p)" :y1="p.y + (p.ay - p.y) / edgeScale(p)" :x2="p.ax" :y2="p.ay" />
            <circle :cx="p.ax" :cy="p.ay" r="3.5" />
          </g>
        </svg>
        <button
          v-for="p in labels" :key="p.id" class="part-tag" type="button"
          :style="{ left: p.x+'px', top: p.y+'px', width: labelWidth+'px', height: labelHeight+'px' }"
          :aria-label="p.description" :aria-pressed="selectedPartId === p.id" :title="p.description"
          @click="emit('select-part', selectedPartId === p.id ? null : p.id)"
        >
          <template v-if="!gpuLabels"><strong>{{ p.name }}</strong><span>{{ p.size }}</span></template>
        </button>
      </div>

      <canvas v-if="partLabels" v-show="labelsVisible && gpuLabels && labels.length" class="part-label-canvas" ref="labelCanvas" aria-hidden="true" />

      <div v-if="gpuError" class="gpu-required" role="alert">{{ gpuError }}</div>
      <TakeRecorder ref="recorder" :read="readTake" :turns="spinChannels" :spans="channelRanges" :disabled="!canRecord" :revision="glbUrl||projectId"
        @active="capturing=$event" @capture="startTake" />
      <StageAxes ref="stageAxes" :units="units" @fit="frameVisibleParts" @face="flyToFace" @turn="orbitFromCube"
         :class="{ 'creation-axes': creationOpen }"
         v-show="meshCount && !showStageBoard && !compareConcept && !focusedDisplayId && !activeSheet && !replaying" />

      <!-- Inline Draggable Creation Split Curtain (60fps WebGPU Clay<->PBR + Edge Diff / Concept / Render) -->
      <div
        v-if="creationOpen && creationCompareActive"
        ref="splitCurtainEl"
        class="creation-split-overlay"
        :class="`mode-${creationSession?.compareMode}`"
      >
        <div
          v-if="creationCompareImage"
          class="split-image-layer"
          :style="{ clipPath: `inset(0 ${100 - (creationSession?.splitPos ?? 50)}% 0 0)` }"
        >
          <img :src="creationCompareImage.url" :alt="creationCompareImage.label" />
        </div>

        <div class="split-badge left">{{ creationCompareLabels.left }}</div>
        <div class="split-badge right">{{ creationCompareLabels.right }}</div>

        <div
          class="split-divider"
          :style="{ left: (creationSession?.splitPos ?? 50) + '%' }"
          role="slider"
          tabindex="0"
          :aria-label="tr('Drag comparison divider')"
          aria-valuemin="5"
          aria-valuemax="95"
          :aria-valuenow="Math.round(creationSession?.splitPos ?? 50)"
          @pointerdown.stop.prevent="onStartSplitDrag"
          @keydown.left.prevent="nudgeSplit(-5)"
          @keydown.right.prevent="nudgeSplit(5)"
        >
          <span class="split-knob">
            <StudioIcon name="chevron-left" :size="12" />
            <StudioIcon name="chevron-right" :size="12" />
          </span>
        </div>

        <button
          type="button"
          class="split-close-btn"
          :title="tr('Close comparison')"
          @click="creationSession && (creationSession.compareMode = 'off')"
        >
          <StudioIcon name="x" :size="13" />
        </button>
      </div>

      <!-- Concept <-> 3D Split Compare Panel -->
      <div v-if="compareConcept && conceptRefUrl && !showStageBoard" class="compare-split-overlay">
        <div class="compare-concept-pane">
          <span class="pill cyan compare-concept-badge">
            <StudioIcon name="image" :size="11" /> {{ tr('Reference') }}
          </span>
          <img :src="conceptRefUrl" :alt="tr('Reference')" />
        </div>
        <div />
      </div>

      <!-- Pre-3D or Time-Machine Stage 1 Reference & Trace Board -->
      <div v-if="showPre3DBoard" class="pre3d-board">
        <div class="pre3d-inner">
          <div class="pre3d-head">
            <div>
              <div class="pre3d-title">
                <StudioIcon name="image" :size="18" style="color: var(--cyan);" />
                <span>{{ inspectingStageId ? tr('Concept & Trace') : tr('Reference moodboard & plans') }}</span>
                <span v-if="pipeline?.active" class="pill cyan" style="font-size: 10.5px;">
                  {{ tr('Live') }} · S{{ pipeline.currentStage || 1 }}/{{ pipeline.stages.length }}
                </span>
              </div>
              <div class="pre3d-sub">
                <template v-if="pipeline?.active && pipeline?.message">
                  {{ pipeline.message }}
                </template>
                <template v-else>
                  {{ tr('Reference images') }} · {{ conceptMediaItems.length }}
                </template>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <button v-if="pipeline?.active && !creationOpen" class="btn primary" @click="emit('show-creation')">
                <StudioIcon name="activity" :size="13" /> {{ tr('Open Creation') }}
              </button>
              <button v-if="inspectingStageId && (glbUrl || blueprint)" class="btn primary" @click="exitStageInspect">
                <StudioIcon name="cube" :size="13" /> {{ tr('Back to model') }}
              </button>
            </div>
          </div>

          <!-- Interactive Single-Sheet Stage 1 Card when refs/sheet_manifest.json is present -->
          <div v-if="sheetManifest?.sheetUrl" class="pre3d-sheet-card">
            <div class="pre3d-sheet-stage">
              <img :src="sheetManifest.sheetUrl" :alt="tr('Concept sheet')" class="pre3d-sheet-img" />
              <button
                v-for="(vp, vIdx) in sheetManifest.views"
                :key="vp.name + vIdx"
                type="button"
                class="pre3d-sheet-cell"
                :style="sheetCellStyle(vp)"
                @click="openSheetPanel(vp)"
              >
                <span class="pre3d-cell-badge">
                  {{ humanizeLabel(vp.name) }}
                  <small v-if="vp.element_count >= 2">· {{ vp.element_count }} {{ tr('parts') }}</small>
                </span>
              </button>
            </div>
            <div class="pre3d-sheet-meta">
              <span class="pill cyan">{{ sheetManifest.grid[0] }}×{{ sheetManifest.grid[1] }} {{ tr('sheet') }}</span>
              <span v-if="sheetManifest.orthoMetrics?.estimated_dims" class="pill">
                {{ sheetManifest.orthoMetrics.estimated_dims.width }} × {{ sheetManifest.orthoMetrics.estimated_dims.height }} × {{ sheetManifest.orthoMetrics.estimated_dims.depth }} {{ props.project?.units || 'mm' }}
              </span>
              <span v-else-if="sheetManifest.orthoMetrics?.inferred_d_over_w != null" class="pill">
                D/W {{ sheetManifest.orthoMetrics.inferred_d_over_w.toFixed(2) }}
              </span>
              <span
                v-if="sheetManifest.orthoMetrics?.front_side_height_drift_pct != null"
                class="pill"
                :class="sheetManifest.orthoMetrics.front_side_height_drift_pct <= 6 ? 'ok' : 'warn'"
              >
                {{ tr('Ortho drift') }} {{ sheetManifest.orthoMetrics.front_side_height_drift_pct }}%
              </span>
              <span v-if="sheetManifest.mirrorPairs?.length" class="pill cyan">
                {{ sheetManifest.mirrorPairs.length }} {{ tr('mirrored pair') }} ({{ sheetManifest.mirrorPairs[0].mirror_axis.toUpperCase() }})
              </span>
              <span
                v-if="stage1DecisionGate && stage1DecisionGate.status !== 'skipped'"
                class="pill"
                :class="stage1DecisionGate.status === 'passed' ? 'ok' : 'warn'"
              >
                Decision 2 · {{ stage1DecisionGate.status.toUpperCase() }}<template v-if="stage1DecisionGate.elapsedMs"> ({{ stage1DecisionGate.elapsedMs }}ms)</template>
              </span>
            </div>
          </div>

          <div v-if="conceptMediaItems.length > 0" class="pre3d-grid" :class="{ single: conceptMediaItems.length === 1 }">
            <div
              v-for="(img, idx) in conceptMediaItems"
              :key="img.url"
              class="pre3d-card"
              style="cursor: pointer;"
              @click="openBoardMedia(conceptMediaItems, idx)"
            >
              <img :src="img.url" :alt="img.key" loading="lazy" decoding="async" />
              <div class="pre3d-card-foot">
                <span class="pre3d-card-name">{{ humanizeLabel(img.key) }}</span>
                <span class="pill cyan" style="padding: 1px 6px; font-size: 9.5px;">{{ img.tag }}</span>
              </div>
            </div>
          </div>
          <div v-else class="pre3d-empty">
            <StudioIcon name="sparkles" :size="24" style="color: var(--cyan);" />
            <strong>{{ tr('Preparing concept references and blueprint') }}</strong>
            <span>{{ pipeline?.message || tr('Waiting for reference images or solved 3D geometry…') }}</span>
          </div>

          <div v-if="pipeline?.events?.length" class="list-card pre3d-timeline">
            <div class="stat-label" style="margin-bottom: 6px;">{{ tr('Timeline') }}</div>
            <div
              v-for="(ev, idx) in [...pipeline.events].reverse().slice(0, 8)"
              :key="idx"
              class="pre3d-ev"
            >
              <span style="color: var(--text-dim);">{{ ev.time?.slice(11, 19) || "—" }}</span>
              <span style="color: var(--cyan); margin: 0 6px;">[S{{ ev.stage }}]</span>
              <span style="color: var(--text-main);">{{ ev.message }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Stage 5 & Stage 3 opaque takeovers retired in Creation v2 (replaced by live 3D + inline Split Curtain) -->

      <!-- Keep recorded history reachable through Creation. Only live work needs a persistent rail. -->
      <div v-if="pipeline && !creationOpen" v-show="pipeline.active || timelineOpen || inspectingStageId || replaying || showStageBoard" class="creation-rail" :class="{busy:pipeline.active}">
        <button ref="timelineTrigger" class="rail-info" :title="tr('Build history')" :aria-expanded="timelineOpen" @click="cameraMenuOpen=false;timelineOpen=!timelineOpen">
          <span><StudioIcon :name="pipeline.active?'activity':'clock'" :size="15"/>
           <b>{{ inspectingStageId||pipeline.active ? tr(activeStageObj?.label||'Stage') : tr('Creation') }}</b>
           <small>{{ railStepDisplay }}/{{pipeline.stages.length}}</small>
           <strong v-if="liveElapsedDisplay && liveElapsedDisplay !== '—'" :title="tr(inspectingStageId||pipeline.active?'Stage time':'Total elapsed')">{{liveElapsedDisplay}}</strong>
           <StudioIcon :name="timelineOpen?'chevron-down':'chevron-right'" :size="14"/>
          </span>
          <span class="micro-stages" aria-hidden="true"><i v-for="s in pipeline.stages" :key="s.id" :class="[s.state,{chosen:inspectingStageId===s.id}]" :title="tr(s.label)+(stageDurationText(s) && stageDurationText(s)!=='—' ? ' · '+stageDurationText(s) : '')"/></span>
        </button>
        <button class="rail-replay" :disabled="!replaying && (pipeline.active || (!liveMediaItems.length && !blueprint && !glbUrl && !comparison))" :title="tr(replaying?'Stop':pipeline.active?'Build in progress':'Replay')" @click="emit('play-creation')"><StudioIcon :name="replaying?'pause':'film'" :size="18"/><span>{{tr(replaying?'Stop':'Replay')}}</span></button>
        <span v-if="pipeline.active && pipeline.message" class="rail-detail" :title="pipeline.message">{{pipeline.message}} · {{lastUpdatedAgo}}</span>
      </div>

      <!-- Expanded Creation Timeline Popover -->
      <div v-if="timelineOpen && pipeline" ref="timelinePopoverEl" class="timeline-popover" role="region" :aria-label="tr('Build history')">
        <div class="timeline-popover-head">
          <div>
            <button class="text-action" @click="emit('show-creation')"><StudioIcon name="film" :size="16"/>{{tr('Creation')}} <StudioIcon name="arrow-right" :size="15"/></button>
            <div style="font-size: 11px; color: var(--text-muted);">
              <template v-if="totalElapsedDisplay && totalElapsedDisplay !== '—'">{{ tr('Total elapsed') }} {{ totalElapsedDisplay }}</template>
              <template v-if="(pipeline.sessions || 1) > 1"> · {{ pipeline.sessions }} {{ tr('sessions') }}</template>
              <template v-if="subParts?.length"> · {{ subParts.filter((s) => s.hasGlb).length }}/{{ subParts.length }} {{ tr('Subassemblies') }}</template>
            </div>
          </div>
          <div style="display: flex; gap: 5px;">
            <button v-if="inspectingStageId" class="btn active" style="padding: 4px 8px; font-size: 11px;" @click="exitStageInspect">
              {{ tr('Latest') }}
            </button>
            <button class="btn icon-only" :title="tr('Close')" @click="timelineOpen = false">
              <StudioIcon name="x" :size="13" />
            </button>
          </div>
        </div>

        <div style="display: flex; flex-direction: column; gap: 4px;">
          <button
            v-for="(s, idx) in pipeline.stages"
            :key="s.id"
            :data-stage-id="s.id"
            class="timeline-stage-row"
            :class="{
              active: inspectingStageId === s.id || (!inspectingStageId && pipeline.active && pipeline.currentStage === s.id),
              disabled: !usableStage(s),
            }"
            :disabled="!usableStage(s)" @click="onSelectTimelineStage(s.id)"
          >
            <div class="timeline-stage-icon" :class="s.state">
              <StudioIcon :name="stageIcon(s.key, s.state)" :size="14" />
            </div>
            <div style="flex: 1; min-width: 0;">
              <div style="font-size: 12px; font-weight: 600; display: flex; justify-content: space-between; gap: 6px;">
                <span>{{ idx + 1 }}. {{ tr(s.label) }}</span>
                <span v-if="stageDurationText(s) && stageDurationText(s) !== '—'" style="font-family: var(--font-mono); font-size: 11px; color: var(--cyan);">
                  {{ stageDurationText(s) }}
                </span>
              </div>
              <div style="font-size: 11px; color: var(--text-muted);">{{ stageDetail(s.detail) }}</div>
            </div>
          </button>
        </div>

        <div v-if="pipeline.events?.length" style="margin-top: 10px; border-top: 1px solid var(--border-subtle); padding-top: 8px;">
          <div class="stat-label" style="margin-bottom: 4px;">{{ tr('Recent Events') }}</div>
          <div
            v-for="(ev, idx) in [...pipeline.events].reverse().slice(0, 5)"
            :key="idx"
            style="font-family: var(--font-mono); font-size: 10px; color: var(--text-muted); padding: 2px 0;"
          >
            <span style="color: var(--text-dim);">{{ ev.time?.slice(11, 19) || "—" }}</span>
            <span style="color: var(--cyan); margin: 0 5px;">S{{ ev.stage }}</span>
            <span>{{ ev.message }}</span>
          </div>
        </div>
      </div>

      <!-- Compact Top-Right Corner Camera, Touch Hotspots & Backdrop Controls -->
      <CameraDock v-show="!labOpen" ref="cameraDock" :find-actions="() => emit('search')" :shelf="viewShelf" v-if="!creationOpen && !showStageBoard && !focusedDisplayId" v-model:open="viewOpen"
        :current="viewCurrent" :pan="panMode" :dark="backdrop !== 'paper'" expand selectable
        :resettable="viewDirty" @action="navigate" @face="flyToFace" @menu="onViewMenu">
        <template #help>
          <p class="nav-guidance">{{ tr("Drag an object to move it. Drag the background to orbit.") }}</p>
          <p v-if="namedPoses.length > 1" class="nav-guidance">{{ tr("Press 1–5 to switch saved poses.") }}</p>
          <p v-if="viewShelf" class="nav-guidance">{{tr("Press V over the model to save a view.")}}</p>
        </template>
        <template #views>
          <button v-if="canRecord && !capturing" type="button" class="auto-orbit from-product" @click="makeProduct"><StudioIcon name="film" :size="17"/>{{ tr("Product film") }} · 10s</button>
          <button v-if="canRecord && !capturing" type="button" class="auto-orbit from-current" @click="startHere()">
            <StudioIcon name="scene" :size="17"/> {{tr("Animate this view")}}
          </button>
          <button v-if="canRecord && !capturing" type="button" class="auto-orbit record-menu" @click="armGesture">
            <i class="record-dot"></i> {{tr("Record camera move")}}
          </button>
          <button class="auto-orbit" :aria-pressed="turning" @click="toggleTurn">
            <StudioIcon :name="turning?'pause':'orbit'" :size="17" /> {{tr(turning?'Pause rotation':'Auto rotate')}}
          </button>
        </template>
        <section class="nav-look">
          <h4>{{tr('Studio Backdrop')}}</h4>
          <div class="nav-finish-row">
            <button v-for="b in backgrounds" :key="b.id" :aria-pressed="backdrop===b.id" @click="setBackdrop(b.id)">
              <i :class="'sample-'+b.id"></i>{{tr(b.name)}}
            </button>
          </div>
          <h4>{{tr('Studio Lighting')}}</h4>
          <div class="nav-finish-row">
            <button v-for="l in lightOptions" :key="l.id" :aria-pressed="lightingMode===l.id" @click="setLightingMode(l.id)">
              <StudioIcon :name="l.icon"/>{{tr(l.name)}}
            </button>
          </div>
          <template v-if="canRelight && lightingMode==='studio' && backdrop!=='blueprint'">
            <h4>{{tr("Drag to relight")}}</h4>
            <LightPad :value="modelLamp" compact @adjust="adjustModelLight"/>
          </template>
          <button type="button" class="auto-orbit" @click="useProjectStudio"><StudioIcon name="reset" :size="16"/> {{tr('Use project lighting')}}</button>
          <div class="nav-scene-stats"><span>{{isBlockoutMode ? tr("3D Blockout") : meshCount + ' ' + tr("meshes") }}</span><span>{{triCount.toLocaleString()}} {{tr('tris')}}</span></div>
        </section>
      </CameraDock>
      <div v-if="!creationOpen && !showStageBoard && !replaying && !focusedDisplayId && !labOpen && !activeSheet && !measuring && !pinMode && !viewOpen && !selectedPartId && !hiddenParts.size && !labelsVisible" class="nav-nudge" :class="{durable:panMode || showHotspots || turning}" :key="projectId">
        <template v-if="panMode || showHotspots || turning">
          <StudioIcon :name="panMode?'hand':turning?'orbit':'joint'" :size="16"/>
          <template v-if="showHotspots&&motion.editing&&!draggingJointId">
            {{tr("Your pull")}} {{Math.round(Math.abs(motion.draft.fraction)*100)}}%
            <button @click="toggleSheet('move')">{{tr("Adjust & save")}}</button>
          </template>
          <template v-else>{{ tr(panMode ? 'Drag to pan' : turning ? 'Auto rotate' : 'Tap or drag the marked parts') }}</template>
          <button @click="returnToOrbit">{{tr(turning?'Stop':'Done')}}</button>
        </template>
        <template v-else-if="meshCount && !loading && !viewUsed">
          <StudioIcon name="orbit" :size="17"/><span>{{tr('Drag to turn')}}</span><i/>{{tr('Scroll or pinch to zoom')}}
        </template>
      </div>
      <div v-if="!showStageBoard && (creationOpen || focusedDisplayId)" class="corner-camera-wrap" :class="{ 'creation-camera-wrap': creationOpen }">
        <button
          class="glass-fab"
          ref="cameraTrigger"
          :aria-expanded="cameraMenuOpen"
          :class="{ active: cameraMenuOpen }"
          :title="tr('Camera angles & studio backdrops')"
          @click="timelineOpen=false;cameraMenuOpen = !cameraMenuOpen"
        >
          <StudioIcon name="camera" :size="15" />
          <span class="hide-mobile">{{tr(activePresetLabel==='Back'?'Rear':activePresetLabel)}}</span>
          <StudioIcon class="choice-chevron" name="chevron-down" :size="14" />
        </button>
        <div v-if="cameraMenuOpen" ref="cameraPanel" class="camera-popover" role="region" :aria-label="tr('Camera angles & studio backdrops')">
          <div class="stat-label" style="margin: 0;">{{ tr('Camera View') }}</div>
          <div class="camera-grid">
            <button
              v-for="preset in cameraPresets"
              :key="preset.id"
              class="btn"
              :class="{ active: activePreset === preset.id }"
              @click="pickCameraPreset(preset.id)"
            >
              {{tr(preset.label==='Back'?'Rear':preset.label)}}
            </button>
          </div>
          <div class="stat-label" style="margin: 4px 0 0;">{{ tr('Studio Lighting') }}</div>
          <div class="seg-group ctrl-sm" style="width: 100%;">
            <button
              class="seg-btn"
              style="flex: 1;"
              :class="{ active: lightingMode === 'studio' }"
              :title="tr('Studio Lighting')"
              @click="setLightingMode('studio')"
            >
              Studio
            </button>
            <button
              class="seg-btn"
              style="flex: 1;"
              :class="{ active: lightingMode === 'bright' }"
              title="High-key bright CAD inspection lighting"
              @click="setLightingMode('bright')"
            >
              {{ tr('Bright') }}
            </button>
            <button
              class="seg-btn"
              style="flex: 1;"
              :class="{ active: lightingMode === 'fixed' }"
              title="Stationary world-locked gallery lighting"
              @click="setLightingMode('fixed')"
            >
              {{ tr('Fixed') }}
            </button>
          </div>
          <div class="stat-label" style="margin: 4px 0 0;">{{ tr('Studio Backdrop') }}</div>
          <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px;">
            <button class="btn ctrl-sm" :class="{ active: backdrop === 'midnight' }" @click="setBackdrop('midnight')">{{ tr('Dark') }}</button>
            <button class="btn ctrl-sm" :class="{ active: backdrop === 'studio' }" @click="setBackdrop('studio')">{{ tr('Gray') }}</button>
            <button class="btn ctrl-sm" :class="{ active: backdrop === 'paper' }" @click="setBackdrop('paper')">{{ tr('Light') }}</button>
            <button class="btn ctrl-sm" :class="{ active: backdrop === 'blueprint' }" @click="setBackdrop('blueprint')">{{ tr('X-Ray') }}</button>
          </div>
          <div style="font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); display: flex; justify-content: space-between; padding-top: 2px; border-top: 1px solid var(--border-subtle);">
            <span>{{ isBlockoutMode ? "3D Blockout" : `${meshCount} meshes` }}</span>
            <span>{{ triCount.toLocaleString() }} tris</span>
          </div>
        </div>

        <button
          v-if="joints.length > 0"
          class="glass-fab"
          :class="{ active: showHotspots }"
          :title="tr('Touch')"
          @click="toggleHotspots"
        >
          <StudioIcon name="hand" :size="15" />
          <span class="hide-mobile">{{ tr('Touch') }}</span>
        </button>

        <button
          v-if="mountedDisplayList.length > 0"
          class="glass-fab"
          :class="{ active: Boolean(focusedDisplayId) }"
          :title="tr('Screen')"
          @click="toggleScreenFocus"
        >
          <StudioIcon name="monitor" :size="15" />
          <span class="hide-mobile">{{ tr('Screen') }}</span>
        </button>

        <button
          class="glass-fab"
          :class="{ active: backdrop === 'blueprint' }"
          :title="tr('X-Ray')"
          @click="toggleBlueprintMode"
        >
          <StudioIcon name="layers" :size="15" />
          <span class="hide-mobile">{{ tr('X-Ray') }}</span>
        </button>

        <button
          v-if="showHotspots || Boolean(focusedDisplayId)"
          class="glass-fab"
          :class="{ active: soundEnabled }"
          :title="tr(soundEnabled?'Mute':'Enable sound')"
          @click="toggleTactileSound"
        >
          <StudioIcon :name="soundEnabled ? 'volume-on' : 'volume-off'" :size="15" />
        </button>


      </div>

      <!-- Creation Replay Story Banner -->
      <div v-if="replaying" class="replay-caption">
        <StudioIcon name="film" :size="14" style="color: var(--violet);" />
        <span>{{ replayCaption }}</span>
        <button class="tiny-btn" @click="stopReplay(true)">
          <StudioIcon name="x" :size="13" />
        </button>
      </div>

      <svg v-if="measuring" ref="markerLayer" class="ruler-overlay" aria-hidden="true">
        <line v-show="marks.length===2" stroke="currentColor" stroke-width="2.5"/>
        <circle v-for="(_,i) in marks" :key="i" r="5" fill="currentColor" stroke="white" stroke-width="2"/>
      </svg>
      <button v-if="measuring" class="ruler-tooltip btn" @click="clearMeasure">
        {{marks.length===2?numberLabel(marks[0].distanceTo(marks[1])/(bpToWorld||1),3)+' '+units:tr(marks.length?'Pick the second point':'Pick the first point')}}
        <StudioIcon name="x"/>
      </button>
      <!-- Direct 3D Tactile Affordance Pill (Hover or Drag on any interactive part!) -->
      <div
        v-if="!measuring && activeAffordance && !replaying && !timelineOpen && !showStageBoard"
        class="interact-affordance-pill"
        :class="{ dragging: isDraggingJoint }"
      >
        <StudioIcon name="hand" :size="13" :style="{ color: isDraggingJoint ? 'var(--amber)' : 'var(--cyan)' }" />
        <span>{{ activeAffordance.title }}</span>
        <span class="interact-affordance-verb">{{ activeAffordance.verb }}</span>
        <span class="interact-affordance-val">{{ activeAffordance.valueText }}</span>
      </div>

      <PartRail v-if="selectedPartInfo && control && controlMax>controlMin && !isMomentaryJoint(control) && !hiddenParts.has(selectedPartInfo.id) && !creationOpen && !measuring && !pinMode && !activeSheet && !showHotspots && !showModel && !replaying && !timelineOpen && !showStageBoard && !focusedDisplayId && !viewOpen && !playingDemo && !loading && !panMode && !explodePct"
        ref="partRail" :key="control.id" :name="selectedPartInfo.title" :value="current"
        :text="formatJointVal(control,current)" :min="controlMin" :max="controlMax" :step="control.step_deg"
        :cyclic="freeSpin(control)" :angular="isAngularJoint(control)" :rest="defaultJointRestValue(control)"
        @set="setControl" @begin="beginGrip" @end="endGrip" />

      <!-- On-Canvas Part & Sub-Assembly Isolation Bar (Always visible when a part is selected or isolated!) -->
      <div
        v-if="!usingHands && !capturing && !creationOpen && !measuring && !pinMode && !activeSheet && !showHotspots && ((selectedPartInfo && !showModel) || hiddenParts.size > 0) && !replaying && !timelineOpen && !showStageBoard && !focusedDisplayId"
        class="part-inspect-bar"
        :class="{ isolated: Boolean(isolatedLabel), 'below-affordance': Boolean(activeAffordance) }"
        @click.stop
      >
        <PartActions v-if="selectedPartInfo" :part="selectedPartInfo" :group="selectedPartModule"
          :place="canPlace" @place="arrange" :move="!!control" :animate="!!control && canRecord" :sole="isPartSoleVisible" :hidden="hiddenParts.size>0"
          @play="control && tapJointById(control.id)" @focus="focusSelected" @animate="startHere(true)" @record="armGesture"
          @isolate="$emit('isolate-part',$event)" @hide="$emit('hide-part',selectedPartInfo.id)"
          @restore="$emit('show-all-parts')" @close="$emit('select-part', null)" />
        <template v-else>
          <span class="part-inspect-name" style="color: var(--cyan);">
            <StudioIcon :name="isolatedLabel ? 'focus' : 'eye-off'" :size="13" />
            <span>
              {{ isolatedLabel ? tr('Isolated')+' · '+isolatedLabel : tr('Hidden parts')+' · '+hiddenParts.size }}
            </span>
          </span>
          <div class="part-inspect-actions">
            <button
              v-if="isolatedLabel"
              class="btn ctrl-sm"
              :title="tr('Fit to view')"
              @click="frameVisibleParts()"
            >
              <StudioIcon name="focus" :size="12" /> {{ tr('Fit') }}
            </button>
            <button
              class="btn ctrl-sm primary"
              :title="tr('Show All')"
              @click="$emit('show-all-parts')"
            >
              <StudioIcon name="eye" :size="12" /> {{ tr('Show All') }}
            </button>
          </div>
        </template>
      </div>

      <!-- Pulsing 3D Touch Discovery Hotspots (Tap any dot to actuate that part directly!) -->
      <template v-if="showHotspots && !showStageBoard && !pinMode && !measuring">
        <button
          v-for="hs in projectedHotspots"
          :key="hs.jointId"
          class="hotspot-dot"
          :class="{ active: hoveredJointId === hs.jointId || draggingJointId === hs.jointId }"
          :style="{ left: `${hs.x}px`, top: `${hs.y}px`, pointerEvents: hs.isPassthrough ? 'none' : 'auto' }"
          :title="`${hs.title} · ${hs.verb}`"
          @pointerenter="hoverJointById(hs.jointId)"
          @pointerleave="hoverJointById(null)"
          @click.stop="tapJointById(hs.jointId)"
        />
      </template>

      <!-- Numbered Interactive 3D Callout Badges (Shown ONLY when user enables Pins — zero mystery pink dots!) -->
      <template v-if="showPins && !showStageBoard">
        <button
          v-for="c in projectedCallouts"
          :key="c.id"
          class="callout-pin"
          :class="c.kind"
          :style="{ left: `${c.x}px`, top: `${c.y}px` }"
          :title="`${c.title}: ${c.detail}`"
          @click.stop="selectCallout(c)"
        >
          {{ c.num }}
        </button>
      </template>

      <!-- Selected Callout Popover -->
      <div v-if="activeCallout" class="callout-popover">
        <div class="list-card-head">
          <span style="display: inline-flex; align-items: center; gap: 6px;">
            <span class="pill" :class="activeCallout.kind === 'p0' ? 'fail' : activeCallout.kind === 'resolved' ? 'pass' : 'cyan'">
              #{{ activeCallout.num }} {{ activeCallout.badge }}
            </span>
            <span>{{ humanizeLabel(activeCallout.title) }}</span>
          </span>
          <button class="tiny-btn" @click="activeCallout = null">
            <StudioIcon name="x" :size="13" />
          </button>
        </div>
        <div class="list-card-detail" style="color: var(--text-main); margin-top: 6px;">
          {{ activeCallout.detail }}
        </div>
        <div class="list-card-detail" style="font-family: var(--font-mono); font-size: 10px;">
          ({{ activeCallout.point.map((n) => n.toFixed(1)).join(", ") }} {{ units }})
        </div>
      </div>

      <!-- Contextual Director PiP Card (Model view only — Creation top bar owns live status) -->
      <div
        v-if="!creationOpen && pipeline?.active && directorPip && !pipDismissed && !showStageBoard && !compareConcept && !activeSheet && !focusedDisplayId"
        class="director-pip"
        @click="$emit('open-tab', directorPip.targetTab)"
      >
        <div style="display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; font-weight: 700;">
          <span style="color: var(--cyan);">{{ directorPip.title }}</span>
          <button class="tiny-btn" style="padding: 1px;" @click.stop="pipDismissed = true">
            <StudioIcon name="x" :size="11" />
          </button>
        </div>
        <img v-if="directorPip.imgUrl" :src="directorPip.imgUrl" :alt="directorPip.title" loading="lazy" />
        <div style="font-size: 10.5px; color: var(--text-muted);">{{ directorPip.subtitle }}</div>
      </div>

      <!-- Pin Note Creation Bar -->
      <div v-if="pendingPin" class="pin-banner">
        <span class="pill cyan">
          <StudioIcon name="pin" :size="11" />
          {{ humanizeLabel(pendingPin.part) }} ({{ pendingPin.point.map((v) => v.toFixed(1)).join(", ") }} {{ units }})
        </span>
        <input
          v-model="pendingNote"
          class="pin-input"
          :placeholder="tr('Describe issue or tweak for AI…')"
          @keydown.enter="submitPin"
        />
        <ChoiceDropdown class="pin-severity" v-model="pendingSeverity" :label="tr('Severity')"
          :options="[{value:'P1',label:'P1'}, {value:'P0',label:'P0'}] as const" />
        <button class="btn primary ctrl-sm" :disabled="!pendingNote.trim()" @click="submitPin">{{ tr('Save') }}</button>
        <button class="btn ctrl-sm" @click="pendingPin = null">{{ tr('Cancel') }}</button>
      </div>

      <!-- Live Stage Transition Toast -->
      <div v-if="liveNotice" class="live-toast">
        {{ liveNotice }}
      </div>

      <!-- Non-Blocking Instant Model Loading Progress Pill -->
      <div v-if="(loading || props.switchingLabel) && !showStageBoard" class="stage-loading-pill" :class="{ 'in-creation': creationOpen }" role="status" aria-live="polite">
        <div class="stage-loading-row">
          <span class="stage-loading-dot" />
          <span class="stage-loading-text">
            {{
              props.switchingLabel
                ? `Loading ${props.switchingLabel}…`
                : loadStatusText || "Loading 3D…"
            }}
          </span>
          <span v-if="loadProgressPct !== null && !props.switchingLabel" class="stage-loading-pct">
            {{ loadProgressPct }}%
          </span>
        </div>
        <div class="stage-loading-track">
          <div
            class="stage-loading-bar"
            :class="{ indeterminate: loadProgressPct === null || Boolean(props.switchingLabel) }"
            :style="loadProgressPct !== null && !props.switchingLabel ? { width: `${loadProgressPct}%` } : undefined"
          />
        </div>
      </div>

      <!-- Digital Screens v2.5 Pro Hardware Bar (Shown when Screen Focus is active!) -->
      <div v-if="focusedDisplayId && mountedDisplayList.length > 0 && !showStageBoard" class="floating-bottom-dock screen-focus-dock">
        <div class="floating-sheet screen-focus-sheet" style="padding: 8px 12px; gap: 7px;" @click.stop>
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap;">
            <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
              <button
                v-for="dm in mountedDisplayList"
                :key="dm.id"
                class="btn"
                :class="{ active: focusedDisplayId === dm.id }"
                style="padding: 4px 9px; font-size: 11px;"
                @click="focusDisplayById(dm.id)"
              >
                <StudioIcon name="monitor" :size="11" />
                {{ dm.label }}
              </button>
              <template v-if="hasActiveAudioDisplay">
                <span style="width: 1px; height: 14px; background: var(--border-subtle); margin: 0 2px;" />
                <button
                  v-for="pg in (['tape', 'fft', 'scope'] as const)"
                  :key="pg"
                  class="btn"
                  :class="{ active: audioOsPage === pg }"
                  style="padding: 4px 8px; font-size: 10.5px; text-transform: uppercase;"
                  @click="setAudioOsPage(pg)"
                >
                  {{ pg }}
                </button>
              </template>
            </div>
            <button class="btn icon-only" :title="tr('Exit Screen Focus')" @click="exitScreenFocus">
              <StudioIcon name="x" :size="12" />
            </button>
          </div>

          <div v-if="hasActiveViewfinder" style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
            <button class="btn primary" style="padding: 4px 9px; font-size: 11px;" @click="captureCameraPhoto">
              <StudioIcon name="camera" :size="12" /> {{ tr('Capture') }}
            </button>
            <button
              class="btn"
              :class="{ active: galleryOpen }"
              style="padding: 4px 9px; font-size: 11px;"
              :disabled="photoCount === 0"
              @click="togglePhotoGallery"
            >
              <StudioIcon name="image" :size="12" /> {{tr('Gallery')}} ({{ photoCount }})
            </button>
            <button
              v-if="photoCount > 0"
              class="btn"
              style="padding: 4px 9px; font-size: 11px;"
              @click="downloadActivePhoto"
            >
              <StudioIcon name="download" :size="12" /> {{ tr('Save PNG') }}
            </button>
            <button
              class="btn"
              :class="{ active: webcamActive }"
              style="padding: 4px 9px; font-size: 11px;"
              @click="toggleWebcam"
            >
              <StudioIcon name="eye" :size="12" /> {{ tr(webcamActive ? "Stop" : "Live camera") }}
            </button>
          </div>

          <div v-if="hasActiveViewfinder" style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
            <button
              class="btn"
              style="padding: 3px 8px; font-size: 10.5px;"
              :title="tr('Scene')"
              @click="cycleViewfinderScene"
            >
              {{tr('Scene')}} · {{ vfSceneId === "kyoto" ? "Kyoto" : vfSceneId === "lab" ? "Leica Lab" : "Tokyo Neon" }}
            </button>
            <button
              class="btn"
              :class="{ active: vfFilmSim !== 'STD' }"
              style="padding: 3px 8px; font-size: 10.5px;"
              title="Cycle Film Simulation (STD / MONO / PORTRA / VELVIA / NOIR)"
              @click="cycleFilmSim"
            >
              {{tr('Film')}} · {{ vfFilmSim }}
            </button>
            <button
              class="btn"
              :class="{ active: vfPeaking !== 'off' }"
              style="padding: 3px 8px; font-size: 10.5px;"
              title="Cycle optical focus peaking (Red / Cyan / Off)"
              @click="cyclePeakingMode"
            >
              Peak: {{ vfPeaking.toUpperCase() }}
            </button>
            <button
              class="btn"
              :class="{ active: vfZebra }"
              style="padding: 3px 8px; font-size: 10.5px;"
              title="Toggle overexposure highlight zebras"
              @click="toggleZebra"
            >
              Zebra
            </button>
          </div>

          <div v-if="hasActiveAudioDisplay" style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
            <button
              class="btn"
              :class="{ primary: !audioPlaying, active: audioPlaying }"
              style="padding: 4px 9px; font-size: 11px;"
              @click="toggleAudioDeckPlay"
            >
              <StudioIcon :name="audioPlaying ? 'pause' : 'play'" :size="11" />
              {{ tr(audioPlaying ? "Stop" : "Play") }}
            </button>
            <button
              class="btn"
              :class="{ active: recordingActive || micRecording }"
              style="padding: 4px 9px; font-size: 11px;"
              @click="toggleAudioDeckRec"
            >
              ● {{ tr(micRecording ? "Save" : "Record") }}
            </button>
            <button
              class="btn"
              style="padding: 4px 8px; font-size: 10.5px; text-transform: capitalize;"
              title="Cycle studio tape loop preset (Rhodes / Synth / Vinyl / Mic Take)"
              @click="cycleAudioPreset"
            >
              Tape: {{ audioPreset }}
            </button>
            <button
              class="btn"
              :class="{ active: micActive }"
              style="padding: 4px 9px; font-size: 11px;"
              @click="toggleLiveMic"
            >
              <StudioIcon name="mic" :size="12" /> {{ tr(micActive ? "Stop" : "Microphone") }}
            </button>
          </div>

          <div
            v-if="!hasActiveViewfinder && !hasActiveAudioDisplay && focusedDisplayControls.length > 0"
            style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;"
          >
            <button
              v-for="ctrl in focusedDisplayControls"
              :key="ctrl.id"
              class="btn"
              :class="{ active: ctrl.active }"
              style="padding: 4px 9px; font-size: 11px;"
              @click="triggerFocusedDisplayControl(ctrl.action)"
            >
              {{ ctrl.label }}
            </button>
          </div>
        </div>
      </div>

      <!-- Domain-Agnostic Live Sim Telemetry Pill (Shown during Interact for live state visibility without hijacking the tool drawer) -->
      <div
        v-if="showHotspots && !focusedDisplayId && !activeSheet && !showStageBoard && liveSimTelemetry.length > 0"
        class="sim-telemetry-pill"
        @click.stop
      >
        <span
          v-for="item in liveSimTelemetry"
          :key="item.id"
          class="sim-telemetry-item"
        >
          <span class="sim-telemetry-k">{{ item.label }}</span>
          <span class="sim-telemetry-v">{{ item.value }}</span>
        </span>
      </div>

      <!-- ONE SLEEK FLOATING BOTTOM ACTION CAPSULE (Hidden in Creation where Director's Filmstrip owns bottom edge) -->
      <div
        v-if="!showStageBoard && !creationOpen"
        class="floating-bottom-dock"
        :class="{ 'is-explode-active': activeSheet === 'explode' }"
      >
        <!-- Expandable Translucent Control Sheet (Used by Animate / Cut / Inspect; Explode lives inline in the bottom bar!) -->
        <div v-if="activeSheet && activeSheet !== 'explode'" ref="toolSheet" class="floating-sheet" @click.stop>
          <div class="floating-sheet-head">
            <span style="display: inline-flex; align-items: center; gap: 6px;">
              <StudioIcon
                :name="activeSheet === 'move' ? 'play' : activeSheet === 'section' ? 'scissors' : 'sparkles'"
                :size="14"
                style="color: var(--cyan);"
              />
              <span>
                {{
                  activeSheet === "move"
                    ? tr("Motion") + " · " + joints.length
                    : activeSheet === "section"
                      ? tr("Section")
                      : tr("Inspect")
                }}
              </span>
            </span>
            <div style="display: flex; gap: 6px; align-items: center;">
              <button
                v-if="activeSheet === 'move' && joints.length > 0"
                class="btn icon-only ctrl-sm"
                :class="{ active: soundEnabled }"
                :title="tr(soundEnabled?'Mute':'Enable sound')"
                @click="toggleTactileSound"
              >
                <StudioIcon :name="soundEnabled ? 'volume-on' : 'volume-off'" :size="13" />
              </button>
              <button
                v-if="activeSheet === 'move' && joints.length > 0"
                class="btn ctrl-sm"
                :title="tr('Reset')"
                @click="resetAllJoints"
              >
                {{ tr('Reset') }}
              </button>
              <button
                v-if="activeSheet === 'move' && joints.length > 0"
                class="btn primary ctrl-sm"
                @click="togglePlayDemo"
              >
                <StudioIcon :name="playingDemo ? 'pause' : 'play'" :size="12" />
                {{ tr(playingDemo ? "Pause" : "Play") }}
              </button>
              <button class="btn icon-only ctrl-sm sheet-close" :aria-label="tr('Close')" @click="activeSheet = null">
                <StudioIcon name="x" :size="13" />
              </button>
            </div>
          </div>

          <!-- SHEET: MOVE / JOINTS -->
          <MotionFeel v-if="activeSheet==='move'&&motion.reading&&!playingDemo" :motion="motion"/>
          <div v-if="activeSheet === 'move' && hands" class="dock-row">
            <button class="btn" @click="openMovement(false)">Move objects</button>
            <button class="btn" @click="openMovement(true)">Movement timeline</button>
          </div>
          <div v-if="activeSheet === 'move'" class="dock-row">
            <button v-if="project?.glbs.length" class="btn timeline-link" @click="activeSheet=null;emit('timeline-studio')">
              <StudioIcon name="scene"/> {{tr('Timeline Studio')}} <span>{{tr("Cameras & shots")}}</span>
            </button>
            <!-- Named Mechanical Choreography Sequences (v0.4 [[sequences]] + Smart Fallbacks) -->
            <div v-if="availableSequences.length > 0" style="display: flex; gap: 5px; width: 100%; flex-wrap: wrap; align-items: center;">
              <button
                v-for="seq in availableSequences"
                :key="seq.id"
                class="btn"
                :class="{ active: playingDemo && activeSequenceId === seq.id }"
                style="padding: 5px 10px; font-size: 11.5px;"
                :title="seq.description || seq.label"
                @click="playSequence(seq)"
              >
                <StudioIcon :name="playingDemo && activeSequenceId === seq.id ? 'pause' : 'play'" :size="11" />
                {{ seq.label }}
              </button>
              <button
                v-if="joints.length > 6"
                class="btn"
                :class="{ active: showManualSliders }"
                style="margin-left: auto; padding: 5px 9px; font-size: 11px;"
                @click="showManualSliders = !showManualSliders"
              >
                <StudioIcon :name="showManualSliders ? 'chevron-down' : 'sliders'" :size="11" />
                {{tr('Movement')}} ({{ joints.length }})
              </button>
            </div>
            <div class="sequence-time" v-if="timelineSequence||joints.length" :title="timelineSequence?.label||tr('Movement preview')">
              <button type="button" :aria-label="tr('Restart sequence')" :title="tr('Restart sequence')" @click="restartSequence">
                <StudioIcon name="refresh" :size="14"/>
              </button>
              <input type="range" :aria-label="tr('Sequence time')" min="0" :max="sequenceEnd" step=".001" :value="sequenceTime" @input="scrubSequence" :aria-valuetext="sequenceTime.toFixed(2)+' '+tr('seconds')">
              <output>{{sequenceTime.toFixed(1)}} / {{sequenceEnd.toFixed(1)}}s</output>
            </div>
            <!-- 1-Click Named Pose Switcher (Closed / Open / Presented from production.json or [[sequences]]) -->
            <div v-if="namedPoses.length > 1" class="pose-pill-strip">
              <span class="pose-strip-label">{{ tr('Poses') }}</span>
              <div class="pose-pill-row">
                <button
                  v-for="pose in namedPoses"
                  :key="pose.id"
                  type="button"
                  class="btn ctrl-sm"
                  :class="{ active: activePoseId === pose.id }"
                  @click="applyNamedPose(pose.id)"
                >
                  {{ pose.label }}
                </button>
              </div>
            </div>

            <details v-if="project && releaseControl && activeSheet==='move' && !playingDemo"
              class="motion-lab" :open="!motion.reading">
              <summary v-show="motion.reading">{{tr("Advanced measurements")}}</summary>
              <PhysicalLearning :key="project.id+releaseControl.joint.id" :project-id="project.id" joint
                :domains="[releaseControl.domain]" :target="humanizeLabel(releaseControl.joint.id)"
                :try-response="playResponse" />
            </details>
            <div v-if="joints.length === 0" style="font-size: 12px; color: var(--text-muted);">
              {{ tr('No articulated joints defined on this blueprint.') }}
            </div>
            <template v-if="showManualSliders || availableSequences.length === 0 || joints.length <= 6">
              <div v-for="j in joints" :key="j.id" class="slider-control">
                <span class="slider-label" :title="`${j.kind}${j.motion_profile ? ` · ${j.motion_profile}` : ''}`">
                  {{ humanizeLabel(j.id) }}
                </span>
                <button
                  v-if="isMomentaryJoint(j)"
                  class="tiny-btn active"
                  style="padding: 2px 7px; font-size: 10.5px; flex-shrink: 0;"
                  title="Momentary press & spring return"
                  @click="triggerMomentaryJoint(j)"
                >
                  {{ tr('Tap') }}
                </button>
                <input
                  type="range"
                  :min="Math.min(j.range[0], j.range[1])"
                  :max="Math.max(j.range[0], j.range[1])"
                  :step="j.step_deg && j.step_deg > 0 ? j.step_deg : (Math.abs(j.range[1] - j.range[0]) / 120 || 0.5)"
                  :aria-label="humanizeLabel(j.id)" :value="jointValues[j.id] ?? defaultJointRestValue(j)"
                  @input="onJointSlider(j.id, Number(($event.target as HTMLInputElement).value))"
                  @change="motion.release(j.id, Number(($event.target as HTMLInputElement).value))"
                />
                <span class="slider-val">{{ formatJointVal(j, jointValues[j.id] ?? defaultJointRestValue(j)) }}</span>
              </div>
            </template>
          </div>

          <!-- SHEET: SECTION CUT -->
          <div v-else-if="activeSheet === 'section'" class="dock-row section-list">
            <div style="display: flex; gap: 5px; width: 100%; flex-wrap: wrap;">
              <button
                v-for="ax in (['off', 'z', 'x', 'y'] as SectionAxis[])"
                :key="ax"
                class="btn"
                style="flex: 1;"
                :class="sectionAxis === ax ? (ax === 'off' ? 'active' : 'active-amber') : ''"
                @click="sectionAxis = ax"
              >
                {{ ax === "off" ? tr("Off") : ax.toUpperCase() }}
              </button>
            </div>
            <template v-if="sectionAxis !== 'off'">
              <div class="slider-control" style="width: 100%;">
                <span class="slider-label">{{ tr('Slice Position') }}</span>
                <input v-model.number="sectionPos" :aria-label="tr('Slice Position')" type="range" min="-100" max="100" step="1" />
                <span class="slider-val">{{ sectionPosDisplay }}</span>
              </div>
              <div style="display: flex; gap: 6px; width: 100%;">
                <button class="btn" style="flex: 1;" :class="{ active: sectionFlip }" @click="sectionFlip = !sectionFlip">
                  {{ tr('Flip Side') }}
                </button>
                <button
                  class="btn"
                  style="flex: 1;"
                  :class="{ 'active-amber': sectionScope === 'shells' }"
                  @click="sectionScope = sectionScope === 'shells' ? 'all' : 'shells'"
                >
                  {{ tr(sectionScope === "shells" ? "Shells only" : "Slice all") }}
                </button>
              </div>
            </template>
          </div>

          <!-- SHEET: INSPECT & CALLOUTS -->
          <div v-else-if="activeSheet === 'inspect'" class="dock-row inspect-list">
            <button v-if="lookPlan.length && !creationOpen" class="btn stage-shaders" type="button"
              :aria-expanded="labOpen" @click="activeSheet=null;labOpen=!labOpen">
              <StudioIcon name="palette" :size="14"/> {{tr("Surface finishes")}}
            </button>
            <button v-if="blueprint?.parts.length" class="btn part-label-toggle" type="button"
              :class="{active: partLabels}" :aria-pressed="partLabels" :disabled="pinMode" @click="togglePartLabels">
              <StudioIcon name="layers" :size="14"/> {{tr("Part labels")}}
            </button>
            <button class="btn" :class="{active: sectionAxis !== 'off'}" @click="toggleSheet('section')"><StudioIcon name="scissors" :size="15"/>{{tr('Section')}}</button>
            <button class="btn" :class="{active:measuring}" @click="toggleMeasure"><StudioIcon name="compass" :size="15"/>{{tr('Measure')}}</button>
            <button v-if="mountedDisplayList.length" class="btn" @click="toggleScreenFocus"><StudioIcon name="monitor" :size="15"/>{{tr('Screen')}}</button>
            <button class="btn" :class="{ active: xrayShell }" @click="xrayShell = !xrayShell">
              <StudioIcon name="eye" :size="13" /> {{ tr('X-Ray') }}
            </button>
            <button class="btn" :class="{ active: wireframe }" @click="wireframe = !wireframe">
              <StudioIcon name="grid" :size="13" /> {{ tr('Wireframe') }}
            </button>
            <button class="btn" :class="{ active: densityHeatmap }" :disabled="!texReport" @click="densityHeatmap = !densityHeatmap">
              <StudioIcon name="palette" :size="13" /> {{ tr('UV Heat') }}
            </button>
            <button class="btn" :class="{ active: showComGizmo }" :disabled="!blueprint?.mass_balance" @click="showComGizmo = !showComGizmo">
              <StudioIcon name="compass" :size="13" /> {{ tr('CoM') }}
            </button>
            <button
              class="btn"
              :class="{ active: showPins }"
              :disabled="allCallouts.length === 0"
              @click="showPins = !showPins"
            >
              <StudioIcon name="alert" :size="13" /> {{tr('Pins')}} ({{ allCallouts.length }})
            </button>
            <button class="btn" :class="{ active: pinMode }" @click="togglePinMode">
              <StudioIcon name="pin" :size="13" /> {{ pinMode ? "Cancel Pin" : "+ Pin Note" }}
            </button>
            <button v-if="hasSvg" class="btn" @click="$emit('open-blueprint')">
              <StudioIcon name="blueprint" :size="16"/> {{ tr('Drawing') }}
            </button>
          </div>
        </div>

        <!-- Compact 1-Row Floating Action Bar (Explode expands INLINE on desktop — 0px extra vertical stack!) -->
        <Movement v-if="usingHands && hands" :h="hands" :version="handVersion" @study="pinArrangement"/>
        <div v-else class="action-capsule" :class="{ 'explode-expanded': activeSheet === 'explode' }">
          <div class="capsule-nav-group">
            <button v-if="studioClip" class="capsule-btn action-primary" :aria-pressed="gltfAnimPlaying"
              :title="tr('Play movement preview')" @click="playFromBar">
              <StudioIcon :name="gltfAnimPlaying?'pause':'play'" :size="18"/>
              <span>{{ tr(gltfAnimPlaying?'Pause':'Play') }}</span>
            </button>
            <button v-else class="capsule-btn action-primary" :aria-pressed="joints.length ? playingDemo||!!motion.running : turning"
              :title="motion.active?tr('Play movement preview'):undefined"
              @click="playFromBar">
              <StudioIcon :name="(joints.length ? playingDemo||motion.running : turning) ? 'pause':'play'" :size="18"/>
              <span>{{ tr(joints.length ? motion.running ? 'Stop' : playingDemo ? 'Pause' : 'Play' : turning ? 'Pause' : 'Rotate') }}</span>
            </button>
            <button v-if="joints.length || mountedDisplayList.length" class="capsule-btn" :class="{active:showHotspots, 'has-live-sim': mountedDisplayList.length > 0 || Boolean(props.blueprint?.sim)}"
              :aria-pressed="showHotspots" :title="tr('Tap or drag the marked parts')" @click="activateTouch">
              <StudioIcon name="touch" :size="18"/><span>{{tr('Interact')}}</span><i v-if="(mountedDisplayList.length > 0 || Boolean(props.blueprint?.sim)) && !showHotspots" class="live-sim-dot" aria-hidden="true" />
            </button>
            <button v-if="!joints.length && hands" class="capsule-btn" @click="openMovement(false)">
              <StudioIcon name="move" :size="18"/><span>Move</span>
            </button>
            <button v-if="joints.length" class="capsule-btn" :class="{active:activeSheet==='move'}"
              :title="tr('Animate & Joints')" :aria-expanded="activeSheet==='move'" @click="toggleSheet('move')">
              <StudioIcon name="joint" :size="18"/><span>{{tr('Motion')}}</span><i v-if="motion.active" aria-hidden="true" class="live-sim-dot" :title="tr('Movement preview available')"/>
            </button>

            <button
              class="capsule-btn capsule-explode-btn"
              :class="explodePct > 0 || activeSheet === 'explode' ? 'active' : ''"
              :title="explodePct > 0 ? 'Click to reassemble assembly (0%)' : 'Click to explode assembly (100%)'"
              @click="toggleSheet('explode')"
            >
              <StudioIcon name="explode" :size="14" />
              <span>{{ tr('Explode') }}</span>
              <span v-if="explodePct > 0 && activeSheet !== 'explode'" class="capsule-badge-pct">
                {{ Math.round(explodePct) }}%
              </span>
            </button>

            <button
              class="capsule-btn"
              :class="activeSheet === 'inspect' || activeSheet === 'section' || sectionAxis!=='off' || measuring || xrayShell || wireframe || densityHeatmap || showPins || partLabels ? 'active' : ''"
              :title="tr('Inspect & Overlays')"
              @click="toggleSheet('inspect')"
            >
              <StudioIcon name="sparkles" :size="14" />
              <span>{{ tr('Inspect') }}</span>
            </button>

            <button v-if="sectionAxis!=='off' && activeSheet!=='section'" class="capsule-btn active" @click="toggleSheet('section')"><StudioIcon name="scissors"/>{{tr('Section')}}</button>
            <button v-if="measuring" class="capsule-btn active" @click="clearMeasure"><StudioIcon name="x"/>{{tr('Measure')}}</button>
            <button v-if="showHotspots" class="capsule-btn" @click="toggleTactileSound" :aria-label="tr(soundEnabled?'Mute':'Enable sound')"><StudioIcon :name="soundEnabled?'volume-on':'volume-off'"/></button>
          </div>

          <div v-if="activeSheet === 'explode'" class="explode-inline-controls" @click.stop>
            <span class="capsule-sep" />
            <div class="seg-group ctrl-sm">
              <button
                class="seg-btn"
                :class="{ active: Math.round(explodePct) === 0 }"
                :title="tr('Assembled (0%)')"
                @click="animateExplodeTo(0)"
              >
                0%
              </button>
              <button
                class="seg-btn"
                :class="{ active: Math.round(explodePct) === 50 }"
                :title="tr('Half exploded (50%)')"
                @click="animateExplodeTo(50)"
              >
                50%
              </button>
              <button
                class="seg-btn"
                :class="{ active: Math.round(explodePct) === 100 }"
                :title="tr('Full exploded (100%)')"
                @click="animateExplodeTo(100)"
              >
                100%
              </button>
            </div>
            <div class="explode-slider-wrap">
              <input
                :value="Math.round(explodePct)"
                type="range"
                min="0"
                max="100"
                step="1"
                :aria-label="tr('Explode spread')"
                @input="onExplodeSliderInput(Number(($event.target as HTMLInputElement).value))"
              />
              <span class="slider-val">{{ Math.round(explodePct) }}%</span>
            </div>
            <div class="seg-group ctrl-sm">
              <button
                class="seg-btn"
                :class="{ active: explodeMode === 'layered' }"
                title="Clean orthogonal non-overlapping industrial teardown"
                @click="explodeMode = 'layered'"
              >
                {{ tr('Layered') }}
              </button>
              <button
                class="seg-btn"
                :class="{ active: explodeMode === 'raw' }"
                title="Exact blueprint TOML explode vectors"
                @click="explodeMode = 'raw'"
              >
                {{ tr('Raw') }}
              </button>
            </div>
            <button
              class="btn ctrl-sm"
              :class="{ active: showExplodeGuides }"
              :title="tr('Guides')"
              @click="showExplodeGuides = !showExplodeGuides"
            >
              {{ tr('Guides') }}
            </button>
          </div>
        </div>
        <div v-if="$slots.revise" class="revise-slot" :class="{'with-motion':activeSheet==='move'&&motion.reading}" v-show="(!activeSheet||activeSheet==='move'&&motion.reading) && !showHotspots && !trial && !pinMode && !measuring && !viewOpen && !replaying && !timelineOpen && !capturing && !focusedDisplayId && !loading && !labOpen && !playingDemo">
          <slot name="revise" :part="selectedPartInfo"
            :adjust-motion="motion.reading&&(!selectedPartInfo||releaseControl?.joint.part_ids.includes(selectedPartInfo.id))?adjustMotion:undefined"/>
        </div>
      </div>
    </div>
    <Teleport defer to="#model-panel" v-if="showModel && project">
      <section class="model-inspector" :inert="!!trial">
        <header class="sheet-label">
          <span><StudioIcon :name="selectedPartInfo?'cube':'layers'" :size="17"/> {{selectedPartInfo?tr('Selected part'):tr('Assembly')}}</span>
          <button class="icon-action" v-if="selectedPartInfo" @click="$emit('select-part',null)" :title="tr('Clear selection')"><StudioIcon name="x"/></button>
          <button v-else-if="joints.length && stageVisible" class="text-action" @click="toggleSheet('move')"><StudioIcon name="joint" :size="17"/> {{joints.length}} {{tr('joints')}}</button>
          <span v-else-if="joints.length"><StudioIcon name="joint" :size="17"/> {{joints.length}} {{tr('joints')}}</span>
        </header>
        <h2>{{selectedPartInfo?.title||project.displayName||humanizeLabel(project.name)}}</h2>
        <p class="part-size" v-if="selection">{{selection.size.map(n=>numberLabel(n,2)).join(' × ')}} {{units}}</p>
        <p class="part-finish" v-if="selection && (selectedSurface || selection.material_class)">
          <i v-if="selection.color" class="surface-swatch" :style="{backgroundColor:selection.color}"/>
          {{tr("Surface")}} · <b>{{selectedSurface?tr(selectedSurface):humanizeLabel(selection.material_class||"")}}</b>
        </p>
        <details v-if="selection?.material_class" class="part-physical">
          <summary>{{tr("Physical properties")}}</summary>
          {{tr("Material class")}} · {{humanizeLabel(selection.material_class)}}
        </details>
        <p class="part-size" v-else-if="blueprint?.envelope">{{[blueprint.envelope.width,blueprint.envelope.height,blueprint.envelope.depth].map(n=>numberLabel(n,2)).join(' × ')}} {{units}}</p>
        <button v-if="!stageVisible" class="btn demo-cta" @click="$emit('show-model')">
          <StudioIcon name="cube" :size="17"/> {{tr('Back to model')}}
        </button>
        <template v-if="control">
          <div class="joint-editor">
            <ChoiceDropdown icon="sliders" :model-value="control.id" :label="tr('Movement')" @update:model-value="pickControl"
              :options="controlsList.map(j=>({value:j.id,label:humanizeLabel(j.id)}))" />
            <button class="icon-action" @click="setControl(defaultJointRestValue(control))" :title="tr('Reset')"><StudioIcon name="refresh" :size="17"/></button>
          </div>
          <button v-if="isMomentaryJoint(control)" class="btn primary" @click="triggerMomentaryJoint(control)">{{ tr('Tap') }}</button>
          <template v-else>
            <div class="calibrated">
              <input type="range" :min="controlMin" :max="controlMax" :step="control.step_deg || 'any'" :value="current" :aria-label="humanizeLabel(control.id)"
                @input="setControl(($event.target as HTMLInputElement).valueAsNumber)"/>
            </div>
            <div class="joint-value">
              <span>{{formatJointVal(control,controlMin)}}</span>
              <label><input type="number" :aria-label="tr('Value')" :value="Number(current.toFixed(3))" :min="controlMin" :max="controlMax" step="any"
               @change="setControl(($event.target as HTMLInputElement).valueAsNumber);($event.target as HTMLInputElement).value=String(current)"/> {{isAngularJoint(control)?'°':units}}</label>
              <span>{{formatJointVal(control,controlMax)}}</span>
            </div>
          </template>
        </template>
        <button v-if="mountedDisplayList.length" class="display-preview" @click="revealDisplay" :title="tr('Screen')">
          <canvas ref="replica" />
          <span><StudioIcon name="maximize" :size="18"/></span>
        </button>
        <div v-if="liveSimTelemetry.length" class="telemetry">
          <span v-for="v in liveSimTelemetry" :key="v.id">{{v.label}} <b>{{v.value}}</b></span>
        </div>
        <div v-if="selection" class="part-note-links">
          <button class="text-action" @click="emit('show-brain')">{{tr(project.reviews.some(p=>p.part===selection?.id)?"Notes for this part":"Open part notes")}} <span aria-hidden="true">→</span></button>
          <p v-for="pin in project.reviews.filter(p=>p.part===selection?.id)" :key="pin.id">{{pin.resolved?'✓':pin.severity}} · {{pin.note}}</p>
        </div>
        <button v-if="selection && canPlace" class="btn demo-cta" @click="arrange()"><StudioIcon name="move" :size="16"/>{{tr("Try placement")}}</button>
        <div class="part-tools" v-if="selection && stageVisible">
          <button class="btn" @click="focusPart(selection.id)"><StudioIcon name="focus" :size="16"/> {{tr('Focus')}}</button>
          <button class="btn" @click="$emit('isolate-part',selection.id)"><StudioIcon name="layers" :size="16"/> {{tr('Isolate')}}</button>
          <button class="btn" @click="$emit('hide-part',selection.id)"><StudioIcon name="eye-off" :size="16"/> {{tr('Hide')}}</button>
        </div>
        <button v-if="!selection && joints.length && stageVisible" class="btn demo-cta" @click="togglePlayDemo"><StudioIcon :name="playingDemo?'pause':'play'"/> {{tr(playingDemo?'Pause':'Play demo')}}</button>
        <button class="review-link" v-if="reviewCount(project)" @click="$emit('open-tab',belowTarget(project).length?'diffs':'reviews')">
          <span class="signal"><StudioIcon name="alert" :size="16"/> {{tr('Review')}} · {{reviewCount(project)}}</span>
          <span>{{tr(belowTarget(project).length?'Below target':'Pins')}}</span><StudioIcon name="arrow-right"/>
        </button>
        <ModelFacts v-if="!selection" :project />
        <section v-if="!selection && project.mechReport" class="mech-summary">
          <div class="mech-head">
            <span>{{ tr('Physics & Stability') }}</span>
            <span class="mech-pill" :class="project.mechReport.passed ? 'pass' : 'fail'">
              {{ project.mechReport.passed ? tr('STABLE') : tr('TIP RISK') }}
            </span>
          </div>
          <div class="mech-grid">
            <div class="mech-stat">
              <div class="mech-label">{{ tr('Mesh mass estimate') }}</div>
              <div class="mech-value">
                {{ project.mechReport.total_mass_g >= 1000 ? `${(project.mechReport.total_mass_g / 1000).toFixed(2)} kg` : `${project.mechReport.total_mass_g.toFixed(1)} g` }}
              </div>
              <div class="mech-sub">
                {{ project.mechReport.total_volume_cm3.toFixed(1) }} cm³ · {{ new Set(project.mechReport.bom.map(b => b.part_id)).size }} {{ tr('physical parts') }}<template v-if="new Set(project.mechReport.bom.map(b => b.part_id)).size !== project.mechReport.bom.length"> ({{ project.mechReport.bom.length }} {{ tr('solids') }})</template>
              </div>
            </div>
            <div class="mech-stat">
              <div class="mech-label">{{ tr('Min Tip Margin') }}</div>
              <div class="mech-value">
                {{ project.mechReport.min_tip_margin_mm >= 0 ? '+' : '' }}{{ project.mechReport.min_tip_margin_mm.toFixed(1) }} mm
              </div>
              <div class="mech-sub">
                {{ tr('Worst') }}: {{ project.mechReport.worst_pose }} ({{ project.mechReport.poses.length }})
              </div>
            </div>
          </div>
          <div v-if="project.mechReport.bom.length" class="mech-bom">
            <span
              v-for="item in project.mechReport.bom.slice(0, 4)"
              :key="item.part_id + ':' + item.mesh_name"
              class="mech-chip"
              :title="`${item.mesh_name} · ${item.material_class} (${item.density_g_cm3} g/cm³)`"
            >
              {{ project.mechReport.bom.filter(b => b.part_id === item.part_id).length > 1 ? item.mesh_name : item.part_id }} · {{ item.mass_g >= 1000 ? `${(item.mass_g / 1000).toFixed(1)} kg` : `${item.mass_g.toFixed(1)} g` }} ({{ item.mass_pct.toFixed(0) }}%)
            </span>
          </div>
        </section>
        <section class="context-note">
          <button class="brain-heading" @click="$emit('show-brain')"><StudioIcon name="brain" :size="19"/> {{ tr('Memory') }} <StudioIcon name="chevron-right"/></button>
          <template v-if="suggestion">
            <div class="sheet-label">{{tr(suggestion.confidence==='inferred'?'Suggested':suggestion.confidence==='confirmed_by_user'?'Confirmed':suggestion.type)}}</div>
            <strong>{{suggestion.title}}</strong>
            <p v-if="suggestion.type==='project'">{{tr('Saved project note. Open the original to check its date and measurements.')}}</p>
            <p v-else>{{excerpt(suggestion.compiledTruth,140)}}</p>
            <button class="text-action" @click="$emit('show-brain',suggestion.id)">{{tr('View source')}} ↗</button>
            <button class="btn primary" @click="toggleNote(suggestion)">{{tr(selectedNote(suggestion)?'Remove from brief':'Add to brief')}}</button>
          </template>
        </section>
      </section>
    </Teleport>

  </div>
</template>

<script setup lang="ts">
import "../viewport.css";
import "../part-labels.css";
import { usePartLabels } from "../utils/usePartLabels";
import { labelWidth, labelHeight, edgeScale, wantsPartLabels } from "../utils/partLabels";
import { tr, stageDetail } from "../i18n";
import PartRail from "./PartRail.vue";
import {railAt,spinValue} from "@bluedraft/viewer/rail.ts"
import PlacementPanel from "./PlacementStudy.vue";
import Movement from "../mechanics/Movement.vue";
import type {Hands} from "../mechanics/hands";
import { placementStudy, placementInstruction, type PlacementStudy } from "../utils/placementStudy";
import PartActions from "./PartActions.vue";
import LightPad from "./LightPad.vue";
import {fromDirection,toDirection,type Lamp} from "@bluedraft/viewer/relight.ts";
import PhysicalLearning from "../brain/PhysicalLearning.vue";
import {followHandle} from "../../packages/simulation/naturalMotion";
import MotionFeel from "../brain/MotionFeel.vue";
import {hostMotion, useMotionPreview, type MotionChange} from "../brain/motionPreview";
import {releaseDomain,releaseValues} from "@bluedraft/simulation/release.ts";
import type {Domain,Params} from "@bluedraft/simulation/response.ts";
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { cloneStageMaterial } from "../utils/cloneStageMaterial.ts";
import ShaderLab from "../shaders/ShaderLab.vue";
import { surfaceResolver } from "../../packages/viewer/finish.ts";
import { StageFinishes } from "../../packages/viewer/stageFinishes.ts";
import type { Settings as LookSettings, Recommendation } from "@bluedraft/brain/shaders.mjs";
import { isShellLike, disposeMaterialAndTextures, createBlockout } from "@bluedraft/viewer/stageMeshes.ts";
import {motionFraming} from "@bluedraft/viewer/motionFraming.ts";
import { bindJoints, applyJoints, applySequence, matchMesh, smoothstep, type ManagedJoint } from "@bluedraft/viewer/kinematics.ts";
import { isAngularJoint, isMomentaryJoint, isContinuousOrFlybackJoint, defaultJointRestValue, isBipolarMomentary, isSamePartStackedChild, evalDemoJointValue, driveJoints } from "@bluedraft/viewer/stageJoints.ts";
import * as THREE from "three";
import { ClippingGroup, WebGPURenderer, PMREMGenerator } from "three/webgpu";
import {makeLightCards} from "@bluedraft/viewer/studioCards.ts";
import { positionWorld, uniform } from "three/tsl";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import ChoiceDropdown from "./ChoiceDropdown.vue";
import {useDismiss} from "../utils/dropdown";
import StudioIcon from "./StudioIcon.vue";
import {clock,elapsed,duration,usableStage,stageAsset,buildRecordedReplaySteps} from "../utils/creation";
import { formatTimeAgo, humanizeLabel } from "../utils/format";
import { findParentModuleForPart, resolveSoloKeepIds } from "../utils/partGrouping";
import { tactileAudio } from "@bluedraft/simulation/tactileAudio.ts";
import { clearGizmoGroup, populateJointGizmo } from "../utils/interactGizmo";
import { computeLayeredExplodeVectors } from "@bluedraft/viewer/explodeLayout.ts";
import {
  createEditorialLightingRig,
  createStagePostPipeline,
  createStudioLightRig,
  createStudioLightTentEnv,
  getRendererBackendLabel,
  prepareShadowReceivers,
  resolveLightingSpec,
  createWebGPU, initWebGPU,
  toThreeToneMapping,
  type EditorialLightingHandle,
  type StagePostHandle,
  type StudioLightRig,
  type StudioLightingMode,
  upgradeFurMaterial,
  upgradeStandardToNodeMaterial,
} from "@bluedraft/viewer/stageLighting.ts";
import { evalSimBool, MechatronicsSim, type IndicatorEvalState } from "@bluedraft/simulation/simEngine.ts";
import type { FirmwareInstance } from "../utils/firmwareHost";
import {
  disposeMountedDisplay,
  formatBoundValue,
  hasActiveDisplayFx,
  hitTestDisplayUv,
  mountLiveDisplay,
  renderLiveDisplay,
  triggerDisplayRipple,
  type DisplayRuntimeContext,
  type MountedDisplay,
} from "../utils/displayRenderer";
import type {
  FilmSimId,
  FocusPeakingMode,
  OpticalViewfinder,
  ViewfinderSceneId,
} from "@bluedraft/viewer/opticalViewfinder.ts";
import type { LiveAudioTapeEngine, TapePresetId } from "@bluedraft/simulation/liveAudioEngine.ts";
import type {
  BlueprintJoint,
  BlueprintSequence,
  CameraPreset,
  EdgeDiffEntry,
  GeoVerifyReport,
  InspectorTab,
  PipelineStageItem,
  PipelineStatus,
  RefImageEntry,
  ReviewPin,
  SectionAxis,
  SectionScope,
  SimInputSpec,
  SimTouchAction,
  SimValue,
  SimVariantSpec,
  SolvedBlueprint,
  SubPartStatus,
  TexVerifyReport,
} from "../types";

import type {BrainPage,ProjectManifest} from "../types";
import {relevantNotes,reviewCount,belowTarget,excerpt} from "../utils/review";
import {toggleNote,selectedNote} from "../utils/brief";
import {numberLabel} from "../i18n";
import {
  evaluateCheckpointLoadState,
  poseForScrub,
  stageToScrub,
  type CreationSessionState,
  type GlbMountTracker,
} from "../utils/creationSession";
import {
  buildTraceRigGroup,
  computeTopologicalBuildRanks,
  createAlphaCutoutClayMaterial,
  createClayOverrideMaterial,
  createNormalOverrideMaterial,
  disposeThreeGroup,
} from "../utils/creationStageFx";
const props = defineProps<{
  look?:LookSettings;
  lookStatus?:string;
  canSaveLook?:boolean;
  showModel:boolean;
  project:ProjectManifest|null;
  theme:"dark"|"light";
  suspended:boolean;
  sceneCovered?:boolean;
  deferContent?:boolean;
  projectId: string;
  glbUrl: string | null;
  blueprint: SolvedBlueprint | null;
  geoReport: GeoVerifyReport | null;
  texReport: TexVerifyReport | null;
  diffs?: EdgeDiffEntry[];
  reviews: ReviewPin[];
  refs?: RefImageEntry[];
  traces?: RefImageEntry[];
  decals?: RefImageEntry[];
  renders?: RefImageEntry[];
  subParts?: SubPartStatus[];
  pipeline?: PipelineStatus | null;
  liveNotice?: string;
  switchingLabel?: string;
  compareConcept?: boolean;
  creationOpen?: boolean;
  creationSession?: CreationSessionState | null;
  stageVisible?: boolean;
  hasSvg?: boolean;
  hiddenParts: Set<string>;
  selectedPartId: string | null;
  isolatedLabel?: string | null;
}>();

const emit = defineEmits<{
  (e:"search"): void;
  (e:"timeline-studio"): void;
  (e:"tool-sheet"): void;
  (e:"preview-look",value:LookSettings):void;
  (e:"save-look"):void;
  (e:"show-brain",noteId?:string):void;
  (e:"camera-take",view:ViewTake):void;
  (e: "select-part", partId: string | null): void;
  (e: "isolate-part", partId: string): void;
  (e: "hide-part", partId: string): void;
  (e: "show-all-parts"): void;
  (e: "inspect-stage", stageId: number): void;
  (e: "replay-status",playing:boolean,stage:number,checkpointUrl?:string|null, checkpointId?:string):void;
  (e: "replay-error", message: string): void;
  (e: "show-creation"):void;
  (e: "play-creation"):void;
  (e: "show-model"): void;
  (e: "present"): void;
  (e: "open-parts"): void;
  (e: "open-tab", tab: InspectorTab): void;
  (e: "open-blueprint"): void;
  (e: "open-lightbox", payload: { items: Array<{ url: string; title: string; subtitle?: string }>; index: number }): void;
  (
    e: "create-pin",
    payload: {
      part: string;
      point: [number, number, number];
      normal: [number, number, number];
      note: string;
      severity: "P0" | "P1";
    },
    complete?: (error?:string)=>void
  ): void;
}>();

const stageWrap = ref<HTMLDivElement | null>(null);
const gpuError = ref("");
const labelCanvas = ref<HTMLCanvasElement | null>(null);
const partLabels = ref(typeof window !== "undefined" && wantsPartLabels(window.location.search));
const { labels, gpuLabels, draw: drawLabels, dispose: disposeLabels } = usePartLabels(requestRender);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const timelinePopoverEl = ref<HTMLDivElement | null>(null);

const loading = ref(false);
const loadProgressPct = ref<number | null>(null);
const loadStatusText = ref("");
const isBlockoutMode = ref(false);
const forceBlockout = ref(false);
const inspectingStageId = ref<number | null>(null);
const showGeoDiff = ref(false);
const timelineOpen = ref(false);
function revealDisplay() {
  if (!props.stageVisible || props.suspended) emit("show-model");
  nextTick(() => toggleScreenFocus());
}
const cameraMenuOpen = ref(false);
const cameraTrigger = ref<HTMLButtonElement | null>(null);
const cameraPanel = ref<HTMLDivElement | null>(null);
const timelineTrigger = ref<HTMLButtonElement | null>(null);
useDismiss(cameraMenuOpen, cameraTrigger, cameraPanel);
useDismiss(timelineOpen, timelineTrigger, timelinePopoverEl);
const pipDismissed = ref(false);
import StageAxes from "./StageAxes.vue";
import {restoreFraming,type ViewShelf} from "@bluedraft/viewer/bookmarks.ts";
import TakeRecorder from "./TakeRecorder.vue";
import type {ViewTake} from "@bluedraft/viewer/performance.ts";
import CameraDock from "./CameraDock.vue";
import {sightline} from "@bluedraft/viewer/sightline.ts";
import {makeFootlight} from "@bluedraft/viewer/grounding.ts";
import { GestureGuard, applyCamera, configureNavigation, cameraPose, panZoom, preferStill, sampleFlight, settleCamera, turnCamera, type Flight, type ViewFace } from "@bluedraft/viewer/cameraPath.ts";
const stageAxes=ref<InstanceType<typeof StageAxes>>();
const meshCount = ref(0);
const triCount = ref(0);

// Starts collapsed (`null`) so ~82% of mobile & desktop is pure unobstructed 3D product!
const activeSheet = ref<"move" | "section" | "explode" | "inspect" | null>(null);
const activePreset = ref<CameraPreset>("hero");
type StudioBackdrop = "midnight" | "studio" | "paper" | "blueprint";
function suggestedBackdrop(): Exclude<StudioBackdrop,'blueprint'|'studio'> {
  const preset=props.blueprint?.lighting?.preset;
  if(preset==="studio_dark")return "midnight";
  if(preset==="studio_light")return "paper";
  return props.theme==="light"?"paper":"midnight";
}
const backdrop = ref<StudioBackdrop>(
  (localStorage.getItem("bd_backdrop") as StudioBackdrop) || suggestedBackdrop()
);
const lightingMode = ref<StudioLightingMode>(
  (localStorage.getItem("bd_lighting") as StudioLightingMode) || "studio"
);
let prevNonBlueprintBackdrop: "midnight" | "studio" | "paper" =
  backdrop.value === "blueprint" ? "midnight" : backdrop.value;

const xrayShell = ref(false);
const wireframe = ref(false);
const densityHeatmap = ref(false);
const showComGizmo = ref(false);
const showPins = ref(false); // Opt-in numbered callouts (never mystery pink dots by default!)
const pinMode = ref(false);
const playingDemo = ref(false);
const activeSequenceId = ref<string | null>(null);
const showManualSliders = ref(false);
const explodePct = ref(0);
const explodeMode = ref<"layered" | "raw">("layered");
const showExplodeGuides = ref(true);

// Phase 1 + 2 Direct 3D Tactile Interaction + Digital Screens v2 State
const showHotspots = ref(false);
const soundEnabled = ref(true);
const hoveredJointId = ref<string | null>(null);
const draggingJointId = ref<string | null>(null);
const isDraggingJoint = computed(() => draggingJointId.value !== null);
const recordingActive = ref(false);

const mountedDisplayList = ref<Array<{ id: string; label: string; hasViewfinder: boolean; hasAudio: boolean }>>([]);
const focusedDisplayId = ref<string | null>(null);
const webcamActive = ref(false);
const micActive = ref(false);
const micRecording = ref(false);
const audioPlaying = ref(false);
const audioOsPage = ref<"tape" | "fft" | "scope">("tape");
const audioPreset = ref<TapePresetId>("rhodes");
const vfSceneId = ref<ViewfinderSceneId>("kyoto");
const vfFilmSim = ref<FilmSimId>("STD");
const vfPeaking = ref<FocusPeakingMode>("red");
const vfZebra = ref(false);
const photoCount = ref(0);
const galleryOpen = ref(false);
const hasActiveViewfinder = computed(() => mountedDisplayList.value.some((d) => d.hasViewfinder));
const hasActiveAudioDisplay = computed(() => mountedDisplayList.value.some((d) => d.hasAudio));
const simVarsRevision = ref(0);

const focusedDisplayControls = computed(() => {
  void simVarsRevision.value;
  if (!focusedDisplayId.value || !simEngine) return [];
  const d = mountedDisplays.find((m) => m.spec.id === focusedDisplayId.value);
  if (!d) return [];
  const env = simEngine.buildEnv(jointValues);
  const out: Array<{ id: string; label: string; active: boolean; action: SimTouchAction }> = [];
  (d.spec.widgets || []).forEach((w, idx) => {
    if (!w.on_tap) return;
    if (w.visible_if && !evalSimBool(w.visible_if, env)) return;
    const label = w.label || (w.bind ? String(env[w.bind] ?? w.bind) : w.on_tap.target || `Control ${idx + 1}`);
    const active = w.active_if ? evalSimBool(w.active_if, env) : false;
    out.push({ id: `${d.spec.id}_${idx}`, label, active, action: w.on_tap });
  });
  return out;
});

const liveSimTelemetry = computed(() => {
  void simVarsRevision.value;
  if (!simEngine) return [];
  const spec = simEngine.getSpec();
  const out: Array<{ id: string; label: string; value: string }> = [];
  for (const v of spec.vars || []) {
    if (!v.unit && v.kind !== "enum") continue;
    const raw = simEngine.vars[v.id];
    if (raw === undefined) continue;
    let formatted: string;
    if (typeof raw === "number") {
      const n = Math.abs(raw) >= 100 || Number.isInteger(raw) ? raw.toFixed(0) : raw.toFixed(1);
      formatted = v.unit ? `${n}${v.unit.startsWith("%") || v.unit.startsWith("°") ? "" : " "}${v.unit}` : n;
    } else {
      formatted = String(raw);
    }
    out.push({
      id: v.id,
      label: v.id.replace(/_/g, " "),
      value: formatted,
    });
    if (out.length >= 5) break;
  }
  return out;
});
let lastDisplayTapMs = 0;
let lastDisplayTapId = "";

interface ProjectedHotspot {
  jointId: string;
  title: string;
  verb: string;
  x: number;
  y: number;
  isPassthrough?: boolean;
}
const projectedHotspots = ref<ProjectedHotspot[]>([]);

// Interactive spring pulses (momentary pushers), smooth tap-toggles, turntable inertia & live triggers
const activePulses = new Map<string, { startMs: number; durationMs: number; lo: number; hi: number; firedEdge: boolean }>();
const smoothJointTargets = new Map<string, { target: number; snapSound?: boolean }>();
const spinInertia = new Map<string, { velDegPerSec: number }>();
const runningTriggers = new Set<string>();
const prevDriverPressed = new Map<string, boolean>();
const lastTickBucket = new Map<string, number>();

interface DualFulcrumDrag {
  pressDir1: THREE.Vector3;
  pressDir2: THREE.Vector3;
  armR1: number;
  armR2: number;
  screenArm1: THREE.Vector2;
  screenArm2: THREE.Vector2;
  lastDirKey: string;
}

interface DragSession {
  pointerId: number;
  primary: ManagedJoint;
  stackedChild: ManagedJoint | null;
  active: ManagedJoint;
  disambiguated: boolean;
  dualFulcrum?: DualFulcrumDrag;
  // Screen path for lightweight, single-degree passive handles.
  handle?:{x:number;y:number;value:number}[];
  momentaryPressDownMs?: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  movedPx: number;
  startVal: number;
  pivotScreen: THREE.Vector2;
  slideAxisScreen: THREE.Vector2;
  tangentScreen: THREE.Vector2;
  lastAngleRad: number;
  useCircularAngle: boolean;
  spinSign: number;
  lastMoveMs: number;
  recentVelDegPerSec: number;
}
let activeDrag: DragSession | null = null;
let lastHoverCheckMs = 0;

const sectionAxis = ref<SectionAxis>("off");
const sectionPos = ref(0);
const sectionFlip = ref(false);
const sectionScope = ref<SectionScope>("shells");

// Live 1-second clock tick for active builds
const nowMs = ref(Date.now());
let clockInterval: ReturnType<typeof setInterval> | null = null;

// Creation Replay sequencer
const replaying = ref(false);
const replayCaption = ref("");
let replayTimers: ReturnType<typeof setTimeout>[] = [];

const jointValues = reactive<Record<string, number>>({});

const pendingPin = ref<{
  part: string;
  point: [number, number, number];
  normal: [number, number, number];
} | null>(null);
const pendingNote = ref("");
const pendingSeverity = ref<"P0" | "P1">("P1");

interface CalloutItem {
  id: string;
  num: number;
  kind: "p0" | "p1" | "review" | "resolved";
  badge: string;
  title: string;
  detail: string;
  point: [number, number, number];
}
interface ProjectedCallout extends CalloutItem {
  x: number;
  y: number;
}
const projectedCallouts = ref<ProjectedCallout[]>([]);
const activeCallout = ref<CalloutItem | null>(null);

const units = computed(() => props.blueprint?.units || "mm");
const joints = computed<BlueprintJoint[]>(() => props.blueprint?.joints || []);

const activeStageObj = computed(() => {
  const id = inspectingStageId.value || props.pipeline?.currentStage || 1;
  return props.pipeline?.stages.find((s) => s.id === id) || props.pipeline?.stages[0] || null;
});

const completedStagesCount = computed(
  () => (props.pipeline?.stages || []).filter((s) => s.state === "done").length
);

const railStepDisplay = computed(() => {
  const stages = props.pipeline?.stages || [];
  if (inspectingStageId.value) {
    const idx = stages.findIndex((s) => s.id === inspectingStageId.value);
    return idx >= 0 ? idx + 1 : completedStagesCount.value;
  }
  if (props.pipeline?.active) {
    const idx = stages.findIndex((s) => s.id === props.pipeline?.currentStage);
    return idx >= 0 ? idx + 1 : 1;
  }
  return completedStagesCount.value;
});

const totalElapsedDisplay = computed(() => {
  const p=props.pipeline;
  return p?clock(elapsed(p,nowMs.value),p.estimated??!p.events.length):"";
});
const liveElapsedDisplay = computed(() => {
  if((inspectingStageId.value||props.pipeline?.active)&&activeStageObj.value)return stageDurationText(activeStageObj.value);
  return totalElapsedDisplay.value;
});

const lastUpdatedAgo = computed(() => formatTimeAgo(props.pipeline?.updatedAt, nowMs.value));

const selection=computed(()=>props.blueprint?.parts.find(p=>p.id===props.selectedPartId));
const noteIndex=ref<BrainPage[]>([]);
const suggestion=computed(()=>relevantNotes(noteIndex.value,props.project,props.selectedPartId)[0]);
watch(()=>[props.projectId,props.showModel] as const, async ([id,open],_,cleanup)=>{
 if(!id||!open)return;
 const controller=new AbortController();
 cleanup(()=>controller.abort());
 try{
  const response=await fetch('/api/brain/pages?scope=all',{signal:controller.signal});
  if(response.ok)noteIndex.value=(await response.json()).pages||[];
 }catch{/* The workbench can run without Brain. */}
},{immediate:true});
const controlsList=computed(()=>joints.value.filter(j=>!j.driven_by));
const chosenJoint=ref("");
const control=computed(()=>{
 const all=controlsList.value;
 const sid=props.selectedPartId;
 const candidates=sid?all.filter(j=>j.part_ids.includes(sid)):all;
 return candidates.find(j=>j.id===chosenJoint.value) || candidates.find(j=>j.step_deg && !isMomentaryJoint(j)) || candidates[0];
});
const controlMin=computed(()=>control.value?Math.min(...control.value.range):0);
const controlMax=computed(()=>control.value?Math.max(...control.value.range):0);
const current=computed(()=>control.value?jointValues[control.value.id]??defaultJointRestValue(control.value):0);
function pickControl(id:string){
 chosenJoint.value=id;
 const joint=controlsList.value.find(j=>j.id===id);
 if(joint)emit("select-part",joint.part_ids[0]||null);
}
const partRail=ref<InstanceType<typeof PartRail>>()
watch(partRail,()=>requestRender(4))
function endGrip(accepted:boolean){
  if(accepted&&control.value)motion.release(control.value.id,current.value,true);
  requestRender(3);
}
function beginGrip(){
  motion.stop(false);
  cancelNavigation()
  if(playingDemo.value)togglePlayDemo()
}
function syncGrip(){
 const el=partRail.value
 if(!el || !control.value || !camera || !canvasEl.value)return
 const id=control.value.id
 const mj=managedJoints.find(j=>j.def.id===id)
 if(!mj){el.sync(null);return}
 const {pivot,axis,halfSize}=getJointWorldBounds(mj)
 const w=canvasEl.value.clientWidth,h=canvasEl.value.clientHeight
 const spin=freeSpin(control.value)
 // Travel stays anchored to the fixed rail or hinge, even after the grip is released.
 let anchor=spin||!mj.pivotGroup.parent?pivot:mj.basePos.clone().applyMatrix4(mj.pivotGroup.parent.matrixWorld)
 let ndc=anchor.clone().project(camera)
 let cx=(ndc.x+1)*.5*w,cy=(1-ndc.y)*.5*h
 let useSpin=spin
 // If a tightly framed offset sub-part pushes the joint pivot off-screen, anchor to the selected part center instead of hiding the rail.
 if(ndc.z>1||ndc.z< -1||cx<0||cx>w||cy<0||cy>h){
   const sid=props.selectedPartId?.toLowerCase()
   const selMesh=sid?managedMeshes.find(mm=>mm.partId.toLowerCase()===sid&&mm.mesh.visible):null
   if(selMesh){
     selMesh.mesh.updateMatrixWorld(true)
     const b=new THREE.Box3().setFromObject(selMesh.mesh)
     if(!b.isEmpty()){
       anchor=b.getCenter(new THREE.Vector3())
       ndc=anchor.clone().project(camera)
       cx=(ndc.x+1)*.5*w;cy=(1-ndc.y)*.5*h
       useSpin=false
     }
   }
 }
 if(ndc.z>1||ndc.z< -1){el.sync(null);return}
 const size=!useSpin?42:Math.max(...halfSize.toArray())*camera.projectionMatrix.elements[5]*h*.5/Math.max(.00001,-anchor.clone().applyMatrix4(camera.matrixWorldInverse).z)
 const face=useSpin?axis.dot(camera.position.clone().sub(anchor).normalize()):undefined
 const top= h<380&&w>=670?62:w<1121?122:85
 el.sync(railAt({w,h,top,bottom:h<380?72:108,side:w<620?0:58},cx,cy,size,face))
}
function setControl(value:number){
 const j=control.value;
 if(!j || !Number.isFinite(value))return;
 const step=j.step_deg||0;
 const v=step>0?controlMin.value+Math.round((value-controlMin.value)/step)*step:value;
 smoothJointTargets.delete(j.id);
 spinInertia.delete(j.id);
 onJointSlider(j.id,Math.max(controlMin.value,Math.min(controlMax.value,v)));
 if(simEngine)stepMechatronicsSim(0.016,true);
 requestRender(4);
}
const replica=ref<HTMLCanvasElement>();
function mirrorDisplay(){
 const src=(mountedDisplays.find(d=>d.spec.id===focusedDisplayId.value)||mountedDisplays[0])?.canvas;
 const dest=replica.value;
 if(!dest || !src || !src.width || !src.height)return;
 const ratio=Math.min(1,640/src.width);
 const w=Math.round(src.width*ratio),h=Math.round(src.height*ratio);
 if(dest.width!==w||dest.height!==h){dest.width=w;dest.height=h}
 dest.getContext('2d')?.drawImage(src,0,0,w,h);
}
watch(replica,mirrorDisplay,{flush:'post'});
const measuring=ref(false);
const marks=ref<THREE.Vector3[]>([]);
const markerLayer=ref<SVGSVGElement>();
function clearMeasure(){
 marks.value=[];
 measuring.value=false;
}
function toggleMeasure(){
 if(pinMode.value)togglePinMode();
 if(measuring.value)clearMeasure();
 else {activeSheet.value=null;measuring.value=true}
}
function drawRuler(){
 const layer=markerLayer.value;
 if(!layer||!camera)return;
 const positions=marks.value.map(p=>p.clone().project(camera!));
 for(const [index,p] of positions.entries()){
   const x=(p.x+1)*layer.clientWidth/2, y=(1-p.y)*layer.clientHeight/2;
   const node=layer.querySelectorAll('circle')[index];
   node?.setAttribute('cx',String(x));
   node?.setAttribute('cy',String(y));
   layer.firstElementChild?.setAttribute('x'+(index+1),String(x));
   layer.firstElementChild?.setAttribute('y'+(index+1),String(y));
 }
}
watch(marks,drawRuler,{flush:"post",deep:true});
watch(()=>props.projectId,()=>{clearMeasure();chosenJoint.value="";noteIndex.value=[]});
watch([explodePct,sectionAxis,()=>props.glbUrl],clearMeasure);


const selectedSurface = computed(() => {
  const tag = props.selectedPartId && props.project?.surfaceHints?.[props.selectedPartId];
  if (!tag) return;
  const labels: Record<string,string> = { nap:"Fabric nap", stone:"Stone", foam:"Foam", glaze:"Glaze", metal:"Metal", timber:"Wood" };
  return labels[tag] || humanizeLabel(tag);
});
const selectedPartInfo = computed(() => {
  const sid = props.selectedPartId;
  if (!sid) return null;
  const p = (props.blueprint?.parts || []).find((x) => x.id === sid);
  return {
    id: sid,
    title: p?.label||humanizeLabel(sid),
    color: p?.color || "#38bdf8",
  };
});

const selectedPartModule = computed(() => {
  const sid = props.selectedPartId;
  if (!sid || !props.blueprint?.parts) return null;
  return findParentModuleForPart(props.blueprint.parts, sid);
});

const isPartSoleVisible = computed(() => {
  const sid = props.selectedPartId;
  if (!sid || props.hiddenParts.size === 0) return false;
  const leaves = (props.blueprint?.parts || []).filter((p) => p.detail_level !== "expanded");
  const visible = leaves.filter((p) => !props.hiddenParts.has(p.id));
  return visible.length === 1 && visible[0].id === sid;
});

function stageDurationText(s: PipelineStageItem):string {
 return clock(duration(s,nowMs.value),s.estimated??props.pipeline?.estimated??!props.pipeline?.events.length);
}

const conceptRefUrl = computed(() => {
  const r =
    (props.refs || []).find((x) => x.key.includes("hero")) ||
    (props.refs || []).find((x) => x.key.includes("front")) ||
    (props.refs || [])[0];
  return r?.url || null;
});

const comparison = computed(() =>
  props.diffs?.find(d => d.overlayUrl && /front/i.test(d.label)) || props.diffs?.find(d => d.overlayUrl)
);
const sheetManifest = computed(() => props.project?.sheetManifest || null);
const stage1DecisionGate = computed(() => props.project?.decisionGates?.stage1 || null);
function sheetCellStyle(vp: { cell_norm?: [number, number, number, number] }) {
  const n = vp.cell_norm;
  if (!n) return {};
  return {
    left: `${(n[0] * 100).toFixed(2)}%`,
    top: `${(n[1] * 100).toFixed(2)}%`,
    width: `${(n[2] * 100).toFixed(2)}%`,
    height: `${(n[3] * 100).toFixed(2)}%`,
  };
}
function openSheetPanel(vp: { name: string; url?: string | null }) {
  const list = (sheetManifest.value?.views || [])
    .filter((x) => Boolean(x.url))
    .map((x) => ({ url: x.url!, key: x.name, tag: x.element_count >= 2 ? `${x.element_count} PARTS` : "PANEL" }));
  const idx = list.findIndex((x) => x.key === vp.name);
  if (list.length) openBoardMedia(list, idx >= 0 ? idx : 0);
}

const conceptMediaItems = computed(() => {
  const out: Array<{ url: string; key: string; tag: string }> = [];
  for (const r of props.refs || []) out.push({ url: r.url, key: r.key, tag: "REF" });
  for (const t of props.traces || []) out.push({ url: t.url, key: t.key, tag: "TRACE" });
  if (!out.length) {
    for (const d of props.decals || []) out.push({ url: d.url, key: d.key, tag: "DECAL" });
  }
  return out;
});
const verifyMediaItems = computed(() => {
  const out: Array<{ url: string; key: string; tag: string }> = [];
  for (const rd of props.renders || []) out.push({ url: rd.url, key: rd.key, tag: "RENDER" });
  for (const d of props.diffs || []) {
    if (d.overlayUrl) out.push({ url: d.overlayUrl, key: `diff_${d.label}`, tag: "DIFF" });
  }
  return out;
});
const showVerifyBoard = computed(() => false);
const showPre3DBoard = computed(() => {
  // Never replace the 3D stage with a white card wall once any blueprint or 3D GLB exists!
  return !props.glbUrl && !props.blueprint;
});
const showStageBoard = computed(() => showPre3DBoard.value);

const splitCurtainEl = ref<HTMLDivElement | null>(null);
const orderedConceptRefs = computed(() => {
  const list = [...(props.refs || []), ...(props.traces || [])];
  const refFile = props.project?.reviewCamera?.reference?.split("/").pop()?.toLowerCase() || "";
  const rank = (r: { key?: string; url?: string }) => {
    const k = String(r.key || "").toLowerCase();
    const u = String(r.url || "").toLowerCase();
    if (refFile && (u.includes(refFile) || k === refFile.replace(/\.[^.]+$/, ""))) return 100;
    if (/concept_sheet|ortho_sheet/.test(k)) return 10;
    if (/concept_hero|hero/.test(k)) return 85;
    if (/concept/.test(k)) return 75;
    if (/front/.test(k)) return 55;
    if (/side/.test(k)) return 25;
    if (/back|rear/.test(k)) return 15;
    return 35;
  };
  return list.slice().sort((a, b) => rank(b) - rank(a));
});

const orderedStudioRenders = computed(() => {
  const list = (props.renders || []).filter((r) => r.kind !== "debug");
  const rank = (r: { key?: string; url?: string }) => {
    const k = String(r.key || "").toLowerCase();
    if (k === "hero" || /^hero\b/.test(k)) return 100;
    if (/hero/.test(k)) return 85;
    if (/pose/.test(k)) return 45;
    if (/rear|back/.test(k)) return 35;
    if (/four|4view|sheet|grid/.test(k)) return 5;
    return 50;
  };
  return list.slice().sort((a, b) => rank(b) - rank(a));
});

const creationCompareImage = computed<{ url: string; label: string; view?: string; key?: string } | null>(() => {
  const sess = props.creationSession;
  if (!sess || sess.compareMode === "off" || sess.compareMode === "clay_pbr") return null;
  if (sess.compareMode === "edge_diff") {
    const list = (props.diffs || []).filter((d) => Boolean(d.overlayUrl));
    const d = list[sess.activeDiffIndex] || list[0];
    if (!d?.overlayUrl) return null;
    const iou = d.report?.silhouette_iou != null ? ` · IoU ${d.report.silhouette_iou.toFixed(3)}` : "";
    return { url: d.overlayUrl, label: `Edge Diff ${d.label}${iou}`, view: d.id };
  }
  if (sess.compareMode === "concept_split") {
    const list = orderedConceptRefs.value;
    const r = list[sess.activeRefIndex] || list[0];
    return r ? { url: r.url, label: humanizeLabel(r.key), key: r.key } : null;
  }
  if (sess.compareMode === "render_split") {
    const list = orderedStudioRenders.value;
    const r = list[sess.activeRenderIndex] || list[0] || props.renders?.[0];
    return r ? { url: r.url, label: humanizeLabel(r.key), key: r.key } : null;
  }
  return null;
});
const creationCompareActive = computed(() => {
  if (!props.creationOpen || !props.creationSession) return false;
  if (props.creationSession.compareMode === "off") return false;
  if (props.creationSession.compareMode === "clay_pbr") return !isBlockoutMode.value && managedMeshes.length > 0;
  return Boolean(creationCompareImage.value);
});
const creationCompareLabels = computed(() => {
  const mode = props.creationSession?.compareMode;
  if (mode === "clay_pbr") return { left: tr("Clay Sculpt"), right: tr("Final PBR") };
  if (mode === "edge_diff") return { left: creationCompareImage.value?.label || tr("Edge Diff"), right: tr("3D Geometry") };
  if (mode === "concept_split") return { left: creationCompareImage.value?.label || tr("Reference"), right: tr("Live WebGPU") };
  if (mode === "render_split") return { left: creationCompareImage.value?.label || tr("Studio Render"), right: tr("Live WebGPU") };
  return { left: "", right: "" };
});

function onStartSplitDrag(e: PointerEvent) {
  if (!props.creationSession || !splitCurtainEl.value) return;
  const el = splitCurtainEl.value;
  const update = (clientX: number) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !props.creationSession) return;
    const pct = Math.max(5, Math.min(95, ((clientX - rect.left) / rect.width) * 100));
    props.creationSession.splitPos = Math.round(pct * 10) / 10;
    requestRender(4);
  };
  update(e.clientX);
  const onMove = (ev: PointerEvent) => update(ev.clientX);
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

function nudgeSplit(delta: number) {
  if (!props.creationSession) return;
  props.creationSession.splitPos = Math.max(5, Math.min(95, props.creationSession.splitPos + delta));
  requestRender(4);
}
function openBoardMedia(list: Array<{ url: string; key: string; tag: string }>, index: number) {
  emit("open-lightbox", {
    items: list.map((x) => ({ url: x.url, title: humanizeLabel(x.key), subtitle: x.tag })),
    index,
  });
}

const liveMediaItems = computed(() => {
  const out: Array<{ url: string; key: string; tag: string }> = [];
  for (const r of props.refs || []) out.push({ url: r.url, key: r.key, tag: "REF" });
  for (const t of props.traces || []) out.push({ url: t.url, key: t.key, tag: "TRACE" });
  for (const d of props.decals || []) out.push({ url: d.url, key: d.key, tag: "DECAL" });
  for (const rd of props.renders || []) out.push({ url: rd.url, key: rd.key, tag: "RENDER" });
  return out;
});

const allCallouts = computed<CalloutItem[]>(() => {
  const list: CalloutItem[] = [];
  let n = 1;
  for (const d of props.geoReport?.defects || []) {
    if (!d.location) continue;
    list.push({
      id: `def_${n}`,
      num: n++,
      kind: d.severity === "P0" ? "p0" : "p1",
      badge: d.severity,
      title: d.part || d.category || "Geometry Issue",
      detail: d.message,
      point: d.location,
    });
  }
  for (const r of props.reviews || []) {
    list.push({
      id: r.id,
      num: n++,
      kind: r.resolved ? "resolved" : "review",
      badge: r.resolved ? "Resolved" : r.severity,
      title: r.part,
      detail: r.note,
      point: r.point,
    });
  }
  return list;
});

function toStageThumb(url: string | null, w = 360): string | null {
  if (!url) return null;
  if (url.startsWith("/api/thumb/") || /\.svg(\?|$)/i.test(url)) return url;
  if (url.startsWith("/api/file/")) {
    const [base, qs] = url.split("?");
    return `${base.replace(/^\/api\/file\//, "/api/thumb/")}?w=${w}${qs ? `&${qs}` : ""}`;
  }
  return url;
}

const directorPip = computed<{ title: string; subtitle: string; imgUrl: string | null; targetTab: InspectorTab } | null>(() => {
  const stage = props.pipeline?.currentStage || 0;
  if (stage === 3 && props.diffs?.length) {
    const first = props.diffs[0];
    const summary = props.diffs
      .slice(0, 3)
      .map((d) => `${d.label} ${d.report ? Math.round(d.report.silhouette_iou * 100) + "%" : ""}`)
      .join(" · ");
    return {
      title: "Red/Blue Edge Diffs",
      subtitle: summary,
      imgUrl: toStageThumb(first.overlayUrl, 360),
      targetTab: "diffs",
    };
  }
  if (stage === 4 && props.decals?.length) {
    return {
      title: "2D Vector Decals",
      subtitle: `${props.decals.length} crisp artwork sheet(s)`,
      imgUrl: toStageThumb(props.decals[0].url, 360),
      targetTab: "diffs",
    };
  }
  if (props.renders?.length) {
    const hero = props.renders.find((r) => r.key.includes("showcase") || r.key.includes("front")) || props.renders[0];
    return {
      title: "Studio PT Render",
      subtitle: `${props.renders.length} Metal 3 render(s) · tap to view`,
      imgUrl: toStageThumb(hero.url, 360),
      targetTab: "diffs",
    };
  }
  return null;
});


// Navigation owns the camera only while the model is open. Simulated hardware,
// creation replay and screen focus keep their existing controls.
const viewOpen = ref(false);
const viewUsed = ref(false);
const viewCurrent = ref<ViewFace | undefined>("hero");
const viewDirty = ref(false);
let fittedAspect = 0;
const panMode = ref(false);
const turning = ref(false);
const gesture = new GestureGuard();
let flight: Flight | null = null;

const backgrounds = [
  {id:"paper",name:"Light"},{id:"studio",name:"Gray"},{id:"midnight",name:"Dark"},{id:"blueprint",name:"Blueprint"},
] as const;
const lightOptions = [
  {id:"studio",name:"Studio",icon:"sun"},{id:"bright",name:"Bright",icon:"sparkles"},{id:"fixed",name:"Fixed",icon:"pin"},
] as const;

function onViewMenu(value:boolean) {
  if (value) { timelineOpen.value = false; activeSheet.value = null; }
}
function returnToOrbit(){
  panMode.value=false;
  turning.value=false;
  if(showHotspots.value)toggleHotspots();
  hoverJointById(null);
}
function activateTouch(){
  viewOpen.value=false;
  if(!joints.value.length){toggleScreenFocus();return}
  const enabling=!showHotspots.value;
  if(enabling){
    clearMeasure();
    if(pinMode.value)togglePinMode();
    activeSheet.value=null;
    panMode.value=false;
    playingDemo.value=false;
    turning.value=false;
    if(props.isolatedLabel) emit("show-all-parts");
    else emit("select-part",null);
  }
  toggleHotspots();
  if(enabling && !props.creationOpen){
    nextTick(() => {
      const { curBox } = getVisibleBoundsPair(explodePct.value / 100);
      if (!curBox.isEmpty()) frameWorldBoxPreservingAngle(curBox, true);
    });
  }
}
function playFromBar(){
  if(motion.running){motion.stop();return}
  viewOpen.value=false;
  if(studioClip.value){
    turning.value=false;
    gltfAnimPlaying.value=!gltfAnimPlaying.value;
    requestRender(4);
    return;
  }
  if(!joints.value.length){toggleTurn();return}
  activeSheet.value=null;
  clearMeasure();
  if(pinMode.value)togglePinMode();
  returnToOrbit();
  if(!playingDemo.value&&motion.active&&motionReady())void motion.play();
  else togglePlayDemo();
}
function toggleTurn(){
  viewOpen.value=false;
  const start=!turning.value;
  returnToOrbit();
  turning.value=start;
  flight=null;
  viewUsed.value=true;
  requestRender(3);
}
function cancelNavigation() {
  sheetView=null;
  viewCurrent.value=undefined;
  viewUsed.value=true;
  viewDirty.value=true;
  flight=null;
  turning.value=false;
}
function glideCamera(change:()=>void,ms=390) {
  if(!camera || !controls || !meshCount.value || props.creationOpen || focusedDisplayId.value || preferStill()){
    change();
    return;
  }
  flight=null;
  turning.value=false;
  settleCamera(controls);
  const from=cameraPose(camera,controls);
  change();
  const to=cameraPose(camera,controls);
  applyCamera(camera,controls,from);
  flight={from,to,start:performance.now(),ms};
  requestRender(3);
}
const recorder=ref<InstanceType<typeof TakeRecorder>>()
const capturing=ref(false)
const canRelight=ref(false)
const localLamp=ref<Lamp>()
const modelLamp=computed(()=>localLamp.value??fromDirection(props.blueprint?.lighting?.sun?.dir??[-.77,1.27,.54]))
function adjustModelLight(patch:Partial<Lamp>){
 localLamp.value={...modelLamp.value,...patch}
 syncStudioLighting()
 requestRender(5)
}
watch(()=>props.projectId,()=>localLamp.value=undefined)
const canRecord=computed(()=>!!props.glbUrl &&!loading.value&&!props.suspended&&!props.creationOpen&&!replaying.value&&!isBlockoutMode.value&&!showStageBoard.value&&!props.hiddenParts.size&&sectionAxis.value==="off")
import {freeSpin} from "@bluedraft/viewer/performance.ts"
const spinChannels=computed(()=>controlsList.value.filter(freeSpin).map(j=>j.id))
const channelRanges=computed(()=>Object.fromEntries(controlsList.value.map(j=>[j.id,Math.abs(j.range[1]-j.range[0])])))
function readTake():ViewTake|undefined{
  if(!canRecord.value||!camera||!controls)return
  const pose=cameraPose(camera,controls)
  return {aspect:camera.aspect,backdrop:backdrop.value,lighting:lightingMode.value,dark:backdrop.value!=="paper",lamp:lightingMode.value==="studio"&&localLamp.value?{...localLamp.value}:undefined,samples:[{camera:pose,frame:0,spread:explodePct.value/100,
    joints:Object.fromEntries(controlsList.value.map(j=>[j.id,jointValues[j.id]??defaultJointRestValue(j)]))}]}
}
const cameraDock=ref<InstanceType<typeof CameraDock>>()
const viewShelf=computed<ViewShelf|undefined>(()=>canRecord.value&&!capturing.value&&!focusedDisplayId.value&&!props.compareConcept?{
 revision:JSON.stringify([props.projectId,props.glbUrl]),
 read:readTake,
 preview(){
  if(!camera||!renderer||!rendererReady||!scene)return
  renderer.render(scene,camera)
  return renderer.domElement
 },
 restore(view){
  if(!canRecord.value||!camera||!controls)return
  const first=view.samples[0]
  if(!first)return
  if(playingDemo.value)togglePlayDemo()
  cancelNavigation()
  returnToOrbit()
  spinInertia.clear()
  const pose=restoreFraming(view,camera.aspect)
  const snap=takePoseSnapshot()
  snap.demo=false
  snap.joints={...snap.joints,...first.joints}
  snap.spread=Math.max(0,Math.min(1,first.spread))*100
  // Recall these locally without changing the user's cross-project preferences.
  backdrop.value=view.backdrop??backdrop.value
  snap.backdrop=backdrop.value
  if(backdrop.value!=="blueprint")prevNonBlueprintBackdrop=backdrop.value
  lightingMode.value=view.lighting??"studio"
  localLamp.value=view.lamp?{...view.lamp}:undefined
  applyPoseSnapshot(snap)
  updateGridTheme()
  glideCamera(()=>{if(camera&&controls)applyCamera(camera,controls,pose)},490)
  requestRender(4)
 },
 animate:startTake,
}:undefined)
import ModelFacts from "./ModelFacts.vue";
import {command} from "@bluedraft/viewer/finder.ts"
import {faces} from "@bluedraft/viewer/cameraPath.ts"
function modelOptions(){
 const results=[
  command(tr("Fit to view"),"focus",()=>navigate("fit"),"fit frame all center", "F"),
  command(tr("Reset view"),"home",()=>navigate("reset"),"reset","Home"),
  command(tr("Lighting"),"sun",()=>cameraDock.value?.menu("style"),"studio look backdrop lights shadow background color"),
 ]
 if(viewShelf.value)results.push(
  command(tr("Save view"),"camera",()=>cameraDock.value?.save(),"bookmark","V"),
  command(tr("Saved views"),"star",()=>cameraDock.value?.menu("saved"),"bookmark tour"))
 if(canRecord.value)results.push(
  command(tr("Product film"),"film",makeProduct,"create automatic movie demo video"),
  command(tr("Animate this view"),"scene",()=>startHere(),"scene camera create video animation"),
  command(tr("Record a move"),"activity",recordPerformance,"capture gesture object hand"),command(tr("Record camera move"),"activity",armGesture,"capture camera gesture"))
 results.push(
  command(tr("Explode"),"explode",()=>toggleSheet("explode"),"explode spread disassemble assembly"),
  command(tr("Measure"),"sliders",toggleMeasure,"ruler dimension distance"),
  command(tr("Inspect"),"eye",()=>toggleSheet("inspect"),"wireframe x ray density"),
  command(tr("Section"),"scissors",()=>toggleSheet("section"),"slice cut"),
  command(tr(turning.value?"Pause rotation":"Auto rotate"),"orbit",toggleTurn,"turntable spin"),
  command(tr("Navigation help"),"compass",()=>cameraDock.value?.menu("help"),"how controls shortcuts"))
 if(props.hiddenParts.size)results.push(command(tr("Show all"),"layers",()=>emit("show-all-parts"),"restore unhide"))
 if(joints.value.length)results.push(command(tr("Motion"),"joint",()=>toggleSheet("move"),"joints play animate"))
 if(joints.value.length||mountedDisplayList.value.length)results.push(command(tr("Interact"),"touch",activateTouch,"touch play hotspots"))
 for(const f of faces)results.push(command(tr(f.label),"cube",()=>flyToFace(f.id),f.label+" camera angle view","",tr("View")))
 for(const part of props.blueprint?.parts||[]){
  if(part.detail_level==="expanded")continue
  const id=part.id
  results.push({...command(part.label||humanizeLabel(id),"cube",()=>{
   returnToOrbit()
   activeSheet.value=null
   if(props.hiddenParts.has(id))emit("show-all-parts")
   emit("select-part",id)
   nextTick(()=>focusPart(id))
  },[id,part.role,"select focus"].join(" "),"",tr("Parts")),preview:(on:boolean)=>previewPart(on?id:null)})
 }
 if(canRecord.value)for(const j of controlsList.value){
  const title=humanizeLabel(j.id)
  const tags=[j.id,...j.part_ids,"animate move motion joint spin"].join(" ")
  results.push({...command(tr("Animate")+" · "+title,"joint",()=>{
   const take=readTake()
   if(take){take.joint=j.id;take.subject=title;startTake(take)}
  },tags,"",tr("Motion")),preview:(on:boolean)=>previewPart(on?j.part_ids[0]||null:null)})
 }
 return results
}
function recordPerformance(){
 const h=hands.value
 if(!h||handPaused.value||!canRecord.value){armGesture();return}
 if(!h.open)openMovement(false)
 h.record()
}
const recordingPerformance=computed(()=>{void handVersion.value;return !!hands.value?.recording});
function armGesture(){
  viewOpen.value=false
  if(canRecord.value)recorder.value?.arm()
}
function makeProduct(){
 const take=readTake()
 if(take)startTake({...take,film:"product",subject:tr("Product film")})
}
function startHere(part=false){
 const take=readTake()
 if(!take)return
 if(part&&control.value){take.joint=control.value.id;take.subject=humanizeLabel(control.value.id)}
 startTake(take)
}
function startTake(take:ViewTake){
  viewOpen.value=false
  cancelNavigation()
  if(playingDemo.value)togglePlayDemo()
  emit("camera-take",take)
}
function orbitFromCube(yaw:number,tilt:number){
  if(!camera||!controls)return;
  cancelNavigation();
  settleCamera(controls);
  applyCamera(camera,controls,turnCamera(cameraPose(camera,controls),yaw,tilt));
  requestRender(3)
}
function flyToFace(id:ViewFace){
  viewUsed.value=true;
  viewDirty.value=id!=="hero";
  viewCurrent.value=id;
  glideCamera(()=>setCameraPreset(id));
}
function navigate(action:"in"|"out"|"pan"|"fit"|"reset"|"expand"){
  viewUsed.value=true;
  if(action==="expand"){emit("present");return}
  if(action==="pan"){
    const was=panMode.value;
    returnToOrbit();
    panMode.value=!was;
    clearMeasure();
    if(pinMode.value)togglePinMode();
    return;
  }
  if(action==="reset"){
    returnToOrbit();
    if(studioClip.value){
      gltfAnimPlaying.value=false;
      gltfMixer?.setTime(0);
    }
    flyToFace("hero");
    return;
  }
  if(action==="fit"){
    if(openingShot()) cancelNavigation();
    glideCamera(()=>frameVisibleParts());
    return;
  }
  if(!camera||!controls)return;
  const start=flight?.to ?? cameraPose(camera,controls);
  const target=panZoom(start,action==="in"?.76:1/.76, Math.max(.0001,modelRadius*.008), Math.max(1,modelRadius*48));
  viewDirty.value=true;
  glideCamera(()=>applyCamera(camera!,controls!,target),195);
}

function updateNavigation(now:number,dt:number){
  if(!controls || !camera)return;
  if(flight){
    const sample=sampleFlight(flight,now);
    applyCamera(camera,controls,sample.pose);
    if(sample.done)flight=null;
  }else if(turning.value){
    viewCurrent.value=undefined;
    viewDirty.value=true;
    applyCamera(camera,controls,turnCamera(cameraPose(camera,controls),dt*Math.PI/11));
  }
}
watch(panMode,pan=>{if(controls)configureNavigation(controls,pan?'pan':'orbit')},{flush:'sync'});
watch([()=>props.creationOpen,()=>props.suspended,()=>props.projectId],([creation,suspended,id],[, ,prev])=>{
  if(creation || suspended || id!==prev){
    flight=null;
    viewOpen.value=false;
    turning.value=false;
    gesture.clear();
    if(creation || id!==prev)panMode.value=false;
  }
  if(id!==prev){
    if(usingShotLens && camera){camera.fov=36; camera.updateProjectionMatrix(); usingShotLens=false;}
    sheetView=null;
    viewCurrent.value="hero";viewUsed.value=false;viewDirty.value=false;
    activeSheet.value=null;
    if(showHotspots.value)toggleHotspots();
  }
});

const cameraPresets: Array<{ id: CameraPreset; label: string }> = [
  { id: "hero", label: "3/4" },
  { id: "front", label: "Front" },
  { id: "side", label: "Side" },
  { id: "back", label: "Back" },
  { id: "top", label: "Top" },
  { id: "bottom", label: "Bottom" },
];
const activePresetLabel = computed(() => cameraPresets.find((c) => c.id === activePreset.value)?.label || "3/4");

let explodeTween: {
  startMs: number;
  durationMs: number;
  from: number;
  to: number;
  closeSheetOnDone: boolean;
} | null = null;

function cancelExplodeTween() {
  explodeTween = null;
}

function animateExplodeTo(targetPct: number, opts?: { durationMs?: number; closeSheetOnDone?: boolean }) {
  const clamped = Math.max(0, Math.min(100, targetPct));
  const cur = explodePct.value;
  // Explode scales the current framing. Undo single-part zoom before it starts.
  if (clamped > cur && cur < 0.5 && !props.creationOpen) frameVisibleParts();
  if (Math.abs(clamped - cur) < 0.25) {
    cancelExplodeTween();
    explodePct.value = clamped;
    if (opts?.closeSheetOnDone && activeSheet.value === "explode") {
      activeSheet.value = null;
    }
    applyKinematics();
    return;
  }
  explodeTween = {
    startMs: performance.now(),
    durationMs: opts?.durationMs ?? (Math.abs(clamped - cur) > 60 ? 340 : 220),
    from: cur,
    to: clamped,
    closeSheetOnDone: Boolean(opts?.closeSheetOnDone),
  };
  requestRender(6);
}

function onExplodeSliderInput(val: number) {
  cancelExplodeTween();
  if (val>0 && explodePct.value===0 && !props.creationOpen) frameVisibleParts();
  explodePct.value = Math.max(0, Math.min(100, val));
}

function toggleSheet(mode: "move" | "section" | "explode" | "inspect") {
  if (!props.creationOpen && activeSheet.value!==mode) emit("tool-sheet");
  labOpen.value=false;
  returnToOrbit();
  viewOpen.value=false;
  clearMeasure();
  cameraMenuOpen.value = false;
  timelineOpen.value = false;
  if (mode === "explode") {
    if (activeSheet.value === "explode") {
      if (explodePct.value > 0.5 || (explodeTween && explodeTween.to > 0.5)) {
        animateExplodeTo(0, { durationMs: 300, closeSheetOnDone: true });
      } else {
        cancelExplodeTween();
        activeSheet.value = null;
      }
    } else if (explodePct.value > 0.5 && activeSheet.value === null) {
      animateExplodeTo(0, { durationMs: 300, closeSheetOnDone: true });
    } else {
      activeSheet.value = "explode";
      if (explodePct.value < 1) {
        animateExplodeTo(100, { durationMs: 360 });
      }
    }
    return;
  }
  activeSheet.value = activeSheet.value === mode ? null : mode;
  if(activeSheet.value==="move")motion.refresh();
}

function stageIcon(key: string, state: string): string {
  if (state === "done") return "check";
  if (state === "error") return "alert";
  switch (key) {
    case "concept":
      return "image";
    case "trace":
      return "focus";
    case "blueprint":
      return "blueprint";
    case "geometry":
    case "sculpt":
      return "cube";
    case "diff_geo":
      return "compare";
    case "look_motion":
    case "bake":
      return "palette";
    case "animate":
      return "play";
    case "verify":
      return "shield";
    default:
      return "cube";
  }
}

watch([()=>props.theme,()=>props.projectId,()=>props.blueprint?.lighting?.preset],()=>{
  if(localStorage.getItem("bd_backdrop"))return;
  applyProjectLook();
});
function useProjectStudio(){
  localLamp.value=undefined;
  try{localStorage.removeItem("bd_backdrop");localStorage.removeItem("bd_lighting")}catch{}
  lightingMode.value="studio";
  applyProjectLook();
}
function applyProjectLook(){
  backdrop.value=suggestedBackdrop();
  prevNonBlueprintBackdrop=backdrop.value;
  applyMaterialState();
  updateGridTheme();
  syncStudioLighting();
  requestRender(4);
}
function setBackdrop(b: StudioBackdrop) {
  if (b !== "blueprint") prevNonBlueprintBackdrop = b;
  backdrop.value = b;
  try {
    localStorage.setItem("bd_backdrop", b);
  } catch {}
  updateGridTheme();
  applyMaterialState();
  syncStudioLighting();
  updateExplodeLeaderLines();
  requestRender(3);
}

function setLightingMode(mode: StudioLightingMode) {
  lightingMode.value = mode;
  try {
    localStorage.setItem("bd_lighting", mode);
  } catch {}
  syncStudioLighting();
  requestRender(4);
}

function toggleBlueprintMode() {
  if (backdrop.value === "blueprint") {
    setBackdrop(prevNonBlueprintBackdrop || "midnight");
  } else {
    setBackdrop("blueprint");
  }
}

function pickCameraPreset(id: CameraPreset) {
  setCameraPreset(id);
  cameraMenuOpen.value = false;
}

function clearPreview(){
  stopReplay();
  timelineOpen.value=false;
  inspectingStageId.value=null;
  showGeoDiff.value=false;
  forceBlockout.value=false;
}
function previewStage(id: number, opts?: { preserveScrub?: boolean }) {
  stopReplay(false);
  timelineOpen.value = false;
  cameraMenuOpen.value = false;
  activeSheet.value = null;
  inspectingStageId.value = id || null;
  const wasBlockout = forceBlockout.value;
  forceBlockout.value = id === 2 && !props.glbUrl && Boolean(props.blueprint?.parts?.length);
  if (wasBlockout && !forceBlockout.value) {
    // Leaving Stage 2 Blueprint cleanly collapses blueprint unpack so Stage 3/4/5 stay assembled!
    cancelExplodeTween();
    explodePct.value = 0;
    if (props.creationSession) props.creationSession.blueprintUnpackPct = 0;
  }
  if (props.creationSession && id >= 1 && id <= 5) {
    props.creationSession.stage = id;
    if (!opts?.preserveScrub) {
      const targetPct = stageToScrub(id);
      const pose = poseForScrub(targetPct);
      props.creationSession.scrubPct = targetPct;
      props.creationSession.blueprintUnpackPct = pose.blueprintUnpackPct;
      props.creationSession.buildUpPct = pose.buildUpPct;
    }
    if (id === 3) {
      props.creationSession.materialPass = "clay";
      if (props.creationSession.compareMode === "concept_split" || props.creationSession.compareMode === "render_split") {
        props.creationSession.compareMode = "off";
      }
    } else if (id === 4 || id === 5) {
      if (props.creationSession.materialPass === "clay" || props.creationSession.materialPass === "wireframe") {
        props.creationSession.materialPass = "final";
      }
      if (props.creationSession.compareMode === "edge_diff") {
        props.creationSession.compareMode = "off";
      }
    } else if (id === 2) {
      props.creationSession.compareMode = "off";
    } else if (id === 1) {
      props.creationSession.materialPass = "final";
      if (props.creationSession.compareMode === "clay_pbr" || props.creationSession.compareMode === "edge_diff") {
        props.creationSession.compareMode = "off";
      }
    }
  }
  emit("inspect-stage", id);
  nextTick(() => {
    syncTraceRig();
    applyMaterialState();
    requestRender(4);
  });
}
function onSelectTimelineStage(id:number) {
  previewStage(inspectingStageId.value===id?0:id);
}
function exitStageInspect(){previewStage(0)}

function selectCallout(c: CalloutItem) {
  activeCallout.value = c;
  focusPoint(c.point);
}

/**
 * Full scene state snapshot for 100% pose, camera, section, explode & sim restoration
 * across Creation sessions and Guided Tour / Recorded Replay runs.
 */
interface StagePoseSnapshot {
  camPos: [number, number, number] | null;
  camTarget: [number, number, number] | null;
  joints: Record<string, number>;
  simVars: Record<string, SimValue> | null;
  axis: SectionAxis;
  pos: number;
  scope: SectionScope;
  spread: number;
  demo: boolean;
  backdrop: "midnight" | "studio" | "paper" | "blueprint";
}
let beforeCreationSnap: StagePoseSnapshot | null = null;
let beforeTour: StagePoseSnapshot | null = null;
let playbackToken = 0;

function rebindAndRedrawDisplays() {
  if (!simEngine) {
    if (props.blueprint?.sim && !isBlockoutMode.value && managedMeshes.length > 0) {
      setupMechatronicsSim();
    }
    return;
  }
  const env = simEngine.buildEnv(jointValues);
  const runtime = buildDisplayRuntimeContext();
  for (const d of mountedDisplays) {
    d.mesh.visible = !densityHeatmap.value;
    renderLiveDisplay(d, env, simEngine.clockSec, true, runtime);
    d.texture.needsUpdate = true;
    d.material.needsUpdate = true;
  }
  stepMechatronicsSim(0, true);
  mirrorDisplay();
  requestRender(6);
}

async function waitUntilModelReady(wantNonBlockout = true, timeoutMs = 5000): Promise<boolean> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    if (!loading.value && (!wantNonBlockout || !isBlockoutMode.value)) {
      await nextPaintFrame();
      await nextPaintFrame();
      return true;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  return false;
}

function takePoseSnapshot(): StagePoseSnapshot {
  return {
    camPos: camera ? [camera.position.x, camera.position.y, camera.position.z] : null,
    camTarget: controls ? [controls.target.x, controls.target.y, controls.target.z] : null,
    joints: { ...jointValues },
    simVars: simEngine ? { ...simEngine.vars } : null,
    axis: sectionAxis.value,
    pos: sectionPos.value,
    scope: sectionScope.value,
    spread: explodePct.value,
    demo: playingDemo.value,
    backdrop: backdrop.value,
  };
}

function applyPoseSnapshot(snap: StagePoseSnapshot | null) {
  if (!snap) return;
  cancelExplodeTween();
  sectionAxis.value = snap.axis;
  sectionPos.value = snap.pos;
  sectionScope.value = snap.scope;
  explodePct.value = snap.spread;
  playingDemo.value = snap.demo;
  if (backdrop.value !== snap.backdrop) setBackdrop(snap.backdrop);
  for (const [k, v] of Object.entries(snap.joints)) {
    jointValues[k] = v;
  }
  for (const mj of managedJoints) {
    if (!mj.def.driven_by) propagateDrivenJoints(mj.def.id);
  }
  if (simEngine && snap.simVars) {
    for (const [k, v] of Object.entries(snap.simVars)) {
      simEngine.vars[k] = v;
    }
  }
  applyKinematics();
  rebindAndRedrawDisplays();
  if (camera && controls && snap.camPos && snap.camTarget) {
    camera.position.set(snap.camPos[0], snap.camPos[1], snap.camPos[2]);
    controls.target.set(snap.camTarget[0], snap.camTarget[1], snap.camTarget[2]);
    controls.update();
    syncStudioLighting();
  }
  applyMaterialState();
  requestRender(8);
}

function captureCreationSnapshot() {
  beforeCreationSnap = takePoseSnapshot();
}

function restoreCreationSnapshot() {
  stopReplay(false);
  forceBlockout.value = false;
  inspectingStageId.value = null;
  if (beforeCreationSnap) {
    const snap = beforeCreationSnap;
    beforeCreationSnap = null;
    applyPoseSnapshot(snap);
  } else {
    rebindAndRedrawDisplays();
  }
}

async function waitForStageRendered(
  token: number,
  timeoutMs = 4500,
  expectedUrl?: string | null,
  minSeq = 0,
): Promise<{ ok: boolean; reason?: string }> {
  const start = performance.now();
  let finalStatus: "waiting" | "mounted" | "failed" = "waiting";
  let failReason: string | undefined;
  while (performance.now() - start < timeoutMs) {
    if (token !== playbackToken) return { ok: false };
    glbMountTracker.loading = loading.value;
    const verdict = evaluateCheckpointLoadState(glbMountTracker, expectedUrl, minSeq);
    if (verdict.status === "failed") {
      return { ok: false, reason: verdict.reason || "Checkpoint failed to load" };
    }
    if (verdict.status === "mounted") {
      finalStatus = "mounted";
      break;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  if (finalStatus !== "mounted" || token !== playbackToken) {
    return { ok: false, reason: failReason || "Timed out waiting for checkpoint to mount" };
  }
  await nextPaintFrame();
  if (token !== playbackToken) return { ok: false };
  await nextPaintFrame();
  return token === playbackToken ? { ok: true } : { ok: false };
}

async function sleepCancelable(token: number, ms: number): Promise<boolean> {
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const speed = props.creationSession?.playbackSpeed || 1;
  const eff = Math.max(350, (reduced ? ms * 0.55 : ms) / speed);
  const start = performance.now();
  while (performance.now() - start < eff) {
    if (token !== playbackToken) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return token === playbackToken;
}

/**
 * Readiness-aware Recorded Replay vs. Guided Tour:
 * - Recorded Replay (when checkpoints or multi-event build history exist): steps through real
 *   chronological checkpoints / recorded milestone transitions with their authentic labels.
 * - Guided Tour (sparse/saved-only builds): walks the 5 saved chapters with a live WebGPU Clay<->PBR sweep.
 * Both prefetch adjacent assets, wait for rendered frames, pause on user interaction, and restore
 * the exact entry GLB, live displays, joint pose, and camera on stop or completion.
 */
async function startReplay() {
  stopReplay(false);
  cancelExplodeTween();
  beforeTour = takePoseSnapshot();
  activeSheet.value = null;
  cameraMenuOpen.value = false;
  playingDemo.value = false;
  sectionAxis.value = "off";
  explodePct.value = 0;
  replaying.value = true;
  const token = ++playbackToken;
  const sess = props.creationSession;
  const isRecordedReplay = Boolean(props.pipeline?.hasCheckpoints || props.pipeline?.hasRecordedHistory);
  if (sess) {
    sess.playbackMode = isRecordedReplay ? "replay" : "tour";
    sess.followLive = false;
  }

  // Prefetch distinct stage & checkpoint GLBs ahead of playback so transitions are sub-15ms
  const files = props.project?.glbs || [];
  const cpUrls = (props.pipeline?.checkpoints || [])
    .filter((c) => c.url && c.relPath.endsWith(".glb"))
    .map((c) => c.url!);
  const prefetchUrls = [
    ...cpUrls,
    ...[3, 4].map((sid) => stageAsset(sid, files)?.url).filter((u): u is string => Boolean(u)),
  ];
  if (prefetchUrls.length) void prefetchGlbUrls(prefetchUrls);

  const stages = (props.pipeline?.stages || []).filter(usableStage);
  const beats: Array<{ stage: number; label: string; ms: number; checkpointUrl?: string | null; checkpointId?: string; run?: () => Promise<void> | void }> = [];

  const recordedSteps = buildRecordedReplaySteps(props.pipeline);
  if (recordedSteps.length > 0) {
    // True Recorded Replay over immutable chronological checkpoints (preserving A -> B -> A)
    // or chronological event transitions (preserving retries)!
    for (const step of recordedSteps) {
      beats.push({
        stage: step.stage,
        label: step.label,
        ms: step.ms,
        checkpointUrl: step.checkpointUrl || null,
        checkpointId: step.checkpointId,
        run: step.checkpointUrl
          ? () => {
              if (sess) {
                sess.compareMode = "off";
                sess.materialPass = step.stage === 3 ? "clay" : "final";
              }
            }
          : async () => {
              if (sess) {
                sess.blueprintUnpackPct = step.stage === 2 ? 30 : 0;
                sess.materialPass = step.stage === 3 ? "clay" : "final";
                sess.compareMode = step.stage === 4 ? "clay_pbr" : "off";
                if (step.stage === 4) {
                  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                  sess.splitPos = reduced ? 50 : 84;
                  if (!reduced) {
                    for (let k = 0; k <= 24; k++) {
                      if (token !== playbackToken) return;
                      sess.splitPos = Math.round((84 - (68 * k) / 24) * 10) / 10;
                      requestRender(2);
                      await new Promise((r) => setTimeout(r, Math.max(18, 1000 / (24 * (sess.playbackSpeed || 1)))));
                    }
                  }
                }
              }
            },
      });
    }
  }

  // Fallback / Guided Tour over saved chapters (no destructive cartridge ejection left dirty!)
  if (beats.length === 0) {
    if (stages.some((s) => s.id === 1)) {
      beats.push({
        stage: 1,
        label: "Concept & Trace",
        ms: 2100,
        run: () => {
          if (sess) {
            sess.compareMode = (props.refs?.length || 0) > 0 ? "concept_split" : "off";
            sess.splitPos = 42;
            sess.showRegisteredTrace = true;
          }
        },
      });
    }
    if (stages.some((s) => s.id === 2) && props.blueprint?.parts?.length) {
      beats.push({
        stage: 2,
        label: "Blueprint",
        ms: 2200,
        run: () => {
          if (sess) {
            sess.compareMode = "off";
            sess.blueprintUnpackPct = 35;
          }
        },
      });
    }
    if (stages.some((s) => s.id === 3) && (props.glbUrl || files.length)) {
      beats.push({
        stage: 3,
        label: "Geometry",
        ms: 2300,
        run: () => {
          if (sess) {
            sess.blueprintUnpackPct = 0;
            sess.materialPass = "clay";
            sess.buildUpPct = 100;
            sess.compareMode = "off";
          }
        },
      });
    }
    if (stages.some((s) => s.id === 4) && (props.glbUrl || files.length)) {
      beats.push({
        stage: 4,
        label: "Look & Motion",
        ms: 2800,
        run: async () => {
          if (sess) {
            sess.materialPass = "final";
            sess.compareMode = "clay_pbr";
            sess.splitPos = 86;
          }
          requestRender(4);
          const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
          if (sess && !reduced) {
            const steps = 28;
            const stepMs = Math.max(18, 1200 / (steps * (sess.playbackSpeed || 1)));
            for (let i = 0; i <= steps; i++) {
              if (token !== playbackToken) return;
              sess.splitPos = Math.round((86 - (72 * i) / steps) * 10) / 10;
              requestRender(2);
              await new Promise((r) => setTimeout(r, stepMs));
            }
          }
        },
      });
    }
    if (stages.some((s) => s.id === 5)) {
      beats.push({
        stage: 5,
        label: "Proof",
        ms: 2000,
        run: () => {
          if (sess) {
            sess.compareMode = "off";
            sess.materialPass = "final";
          }
        },
      });
    }
  }

  for (let i = 0; i < beats.length; i++) {
    if (token !== playbackToken) return;
    const beat = beats[i];
    inspectingStageId.value = beat.stage;
    forceBlockout.value = beat.stage === 2 && !props.glbUrl && Boolean(props.blueprint?.parts?.length);
    if (beat.stage !== 2) {
      explodePct.value = 0;
      if (sess) sess.blueprintUnpackPct = 0;
    }
    if (sess) {
      sess.stage = beat.stage;
      sess.scrubPct = stageToScrub(beat.stage);
    }
    const expectedBase = beat.checkpointUrl ? beat.checkpointUrl.split("?")[0] : null;
    const needsNewMount = Boolean(expectedBase && glbMountTracker.mountedUrlBase !== expectedBase);
    const minSeq = needsNewMount ? glbLoadSeq + 1 : glbMountTracker.mountedSeq;
    replayCaption.value = `${i + 1}/${beats.length} · ${tr(beat.label)}`;
    emit("replay-status", true, beat.stage, beat.checkpointUrl || null, beat.checkpointId);
    await nextTick();
    const waitRes = await waitForStageRendered(token, 4500, beat.checkpointUrl || null, minSeq);
    if (!waitRes.ok) {
      if (token === playbackToken) {
        // Failed 404/parse error or timed-out checkpoint — abort immediately, restore entry state & inform user!
        await stopReplay(true);
        emit("replay-error", `Replay stopped on ${beat.label}: ${waitRes.reason || "checkpoint could not be loaded"}`);
      }
      return;
    }
    if (beat.run) await beat.run();
    if (!(await sleepCancelable(token, beat.ms))) return;
  }

  if (token === playbackToken) {
    await stopReplay(true);
  }
}

async function stopReplay(restore = true) {
  playbackToken++;
  for (const timer of replayTimers) clearTimeout(timer);
  replayTimers = [];
  if (props.creationSession) {
    props.creationSession.playbackMode = "idle";
  }
  if (!replaying.value) return;
  replaying.value = false;
  replayCaption.value = "";
  const targetStage = props.creationOpen ? props.creationSession?.stage || 5 : 0;
  const snap = beforeTour;
  beforeTour = null;
  if (restore) {
    inspectingStageId.value = props.creationOpen ? targetStage : null;
    forceBlockout.value = Boolean(props.creationOpen && targetStage === 2 && !props.glbUrl);
    if (props.creationSession) {
      props.creationSession.compareMode = "off";
      props.creationSession.blueprintUnpackPct = 0;
      props.creationSession.materialPass = targetStage === 3 ? "clay" : "final";
    }
  }
  // Notify parent first so parent restores the entry GLB before we rebind displays & pose!
  emit("replay-status", false, targetStage);
  if (restore && snap) {
    await nextTick();
    await waitUntilModelReady(targetStage !== 2, 4500);
    applyPoseSnapshot(snap);
  }
}

// Auto-center active stage inside Timeline popover when opened during a live/inspected stage
watch(timelineOpen, async (open) => {
  if (!open) return;
  await nextTick();
  if (document.activeElement === timelineTrigger.value)
    timelinePopoverEl.value?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll:true });
  if (props.pipeline?.active || inspectingStageId.value) {
    const sid = inspectingStageId.value || props.pipeline?.currentStage || 1;
    const row = timelinePopoverEl.value?.querySelector(`[data-stage-id="${sid}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  } else if (timelinePopoverEl.value) {
    timelinePopoverEl.value.scrollTop = 0;
  }
});

// Three.js scene state (WebGPURenderer)
let renderer: WebGPURenderer | null = null;
let rendererReady = false;
let rendererInitPromise: Promise<void> | null = null;
let componentUnmounted = false;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let controls: OrbitControls | null = null;
let resizeObserver: ResizeObserver | null = null;
let rafId = 0;
let lastFrameTime = performance.now();
let demoClock = 0;

let modelContainer: ClippingGroup | null = null;
const uShellClipPlane = uniform(new THREE.Vector4(0, 0, -1, 0));
const uShellClipActive = uniform(0);
let traceRigGroup: THREE.Group | null = null;
let sharedClayMat: THREE.MeshStandardMaterial | null = null;
let sharedNormalMat: THREE.MeshNormalMaterial | null = null;
const clayCutoutCache = new WeakMap<THREE.Material, THREE.MeshStandardMaterial>();
let buildRanks: number[] = [];
let livePulseUntilMs = 0;
let livePulsePartIds = new Set<string>();
let comGroup: THREE.Group | null = null;
let interactGizmoGroup: THREE.Group | null = null;
let explodeLeaderGroup: THREE.Group | null = null;
let studioLightRig: StudioLightRig | null = null;
let explodeGuideIndices: number[] = [];
let explodedLayeredBox = new THREE.Box3();
let explodedRawBox = new THREE.Box3();
let lastExplodeCamScale = 1.0;
const lastExplodeTargetOffset = new THREE.Vector3();
let sectionHelper: THREE.Mesh | null = null;
let groundGrid: THREE.GridHelper | null = null;
let contact:ReturnType<typeof makeFootlight>=null;
let envTexture: THREE.Texture | null = null;
let reflectionTarget: THREE.RenderTarget | null = null;
function contrastEnv(renderer:WebGPURenderer){
  if (!reflectionTarget) {
    const pmrem = new PMREMGenerator(renderer);
    const {lights,dispose} = makeLightCards();
    try{reflectionTarget=pmrem.fromScene(lights,.024,.2,40)}
    finally{dispose();pmrem.dispose()}
  }
  return reflectionTarget.texture;
}
let editorialLighting: EditorialLightingHandle | null = null;
let stagePost: StagePostHandle | null = null;
let backdropBgTexture: THREE.Texture | null = null;
let simEngine: MechatronicsSim | null = null;
let mountedDisplays: MountedDisplay[] = [];
let simIndicatorMap = new Map<string, IndicatorEvalState>();
let simVariantMap = new Map<string, SimVariantSpec>();
let firmwareHosts = new Map<string, FirmwareInstance>();
const activeHardwareKeys = new Set<string>();
const prevGamepadButtons = new Map<string, boolean>();
let opticalViewfinder: OpticalViewfinder | null = null;
let liveAudioEngine: LiveAudioTapeEngine | null = null;
let screenSubsystemToken = 0;
let simContinuousTick = false;

let dirtyFrames = 0;
let rafActive = false;

// The animation editor owns a second GPU surface. Keep this model ready
// for Back, but never run an underlying simulation/render loop behind it.
watch(() => props.sceneCovered, (covered) => {
  if (covered) {
    if (playingDemo.value) playingDemo.value = false;
    if (rafActive) cancelAnimationFrame(rafId);
    rafActive = false;
  } else {
    requestRender();
  }
});
function requestRender(frames = 3) {
  if (props.sceneCovered || !renderer || !rendererReady || !scene || !camera) return;
  dirtyFrames = Math.max(dirtyFrames, frames);
  if (!rafActive) {
    rafActive = true;
    lastFrameTime = performance.now();
    rafId = requestAnimationFrame(animate);
  }
}

const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
let bpToWorld = 0.001;
let modelBox = new THREE.Box3();
let modelCenter = new THREE.Vector3(0, 0.025, 0);
let modelRadius = 0.04;
let lastLoadedProjectId = "";
let hasFramedOnce = false;

interface ManagedMesh {
  mesh: THREE.Mesh;
  partId: string;
  role: string;
  originalMaterials: THREE.Material[];
  clonedMaterials: THREE.Material[];
  hasCustomClone?: boolean;
  blueprintEdges?: THREE.LineSegments | null;
  baseLocalPos: THREE.Vector3;
  explodeVec: THREE.Vector3;
  layeredExplodeWorld?: THREE.Vector3;
  rawExplodeWorld?: THREE.Vector3;
  texelDensity: number | null;
}

let managedMeshes: ManagedMesh[] = [];
let managedJoints: ManagedJoint[] = [];

const pointerDownPos = { x: 0, y: 0 };
let lastPartClickId = "";
let lastPartClickMs = 0;

const sectionPosDisplay = computed(() => {
  if (sectionAxis.value === "off") return "";
  const axisIdx = sectionAxis.value === "x" ? 0 : sectionAxis.value === "y" ? 1 : 2;
  const minW = modelBox.isEmpty() ? -0.03 : modelBox.min.getComponent(axisIdx);
  const maxW = modelBox.isEmpty() ? 0.03 : modelBox.max.getComponent(axisIdx);
  const t = (sectionPos.value + 100) / 200;
  const worldVal = minW + t * (maxW - minW);
  const bpVal = worldVal / (bpToWorld || 1);
  return `${bpVal.toFixed(1)}${units.value}`;
});




function formatJointVal(j: BlueprintJoint, val: number): string {
  if (j.kind === "screw") {
    const lo = j.range[0] ?? 0;
    const span = (j.range[1] ?? 360) - lo || 360;
    const travel =
      j.pitch_per_rev != null
        ? ((val - lo) / 360) * j.pitch_per_rev
        : j.lift
          ? ((val - lo) / span) * j.lift
          : 0;
    return `${val.toFixed(0)}°${travel ? `/${Math.abs(travel).toFixed(1)}${units.value}` : ""}`;
  }
  if (isAngularJoint(j)) return `${val.toFixed(0)}°`;
  return `${val.toFixed(1)}${units.value}`;
}

const availableSequences = computed<BlueprintSequence[]>(() => {
  const explicit = props.blueprint?.sequences;
  if (explicit && explicit.length > 0) return explicit;
  const list = joints.value;
  if (list.length < 3) return [];

  // Smart horological/mechanical fallback sequences when blueprint.sequences isn't baked yet
  const startPusher = list.find((j) => /start/i.test(j.id));
  const resetPusher = list.find((j) => /reset/i.test(j.id));
  const sweepHand = list.find((j) => /sweep|chrono|second/i.test(j.id) && j.kind === "spin");
  const caseback = list.find((j) => /caseback|hatch|lid/i.test(j.id));
  const crown = list.find((j) => /crown/i.test(j.id));
  const rotor = list.find((j) => /rotor/i.test(j.id));

  if (sweepHand && (startPusher || resetPusher)) {
    const seqs: BlueprintSequence[] = [];
    const chronoSteps: BlueprintSequence["steps"] = [];
    if (startPusher) {
      chronoSteps.push({ joint: startPusher.id, start_s: 0.2, duration_s: 0.35, easing: "pulse" });
    }
    chronoSteps.push({
      joint: sweepHand.id,
      start_s: 0.4,
      duration_s: 3.4,
      from: sweepHand.range[0],
      to: sweepHand.range[1],
      easing: "linear",
    });
    if (startPusher) {
      chronoSteps.push({ joint: startPusher.id, start_s: 3.85, duration_s: 0.35, easing: "pulse" });
    }
    if (resetPusher) {
      chronoSteps.push({ joint: resetPusher.id, start_s: 4.55, duration_s: 0.35, easing: "pulse" });
    }
    chronoSteps.push({
      joint: sweepHand.id,
      start_s: 4.65,
      duration_s: 0.14,
      from: sweepHand.range[1],
      to: sweepHand.range[0],
      easing: "snap",
    });
    seqs.push({
      id: "auto_chrono_cycle",
      label: "Chrono Cycle",
      description: "Press Start → Sweep 360° → Press Stop → Press Reset (flyback snap)",
      camera: "front",
      duration_s: 5.5,
      loop: true,
      steps: chronoSteps,
    });

    const inspectSteps: BlueprintSequence["steps"] = [];
    if (caseback) {
      inspectSteps.push({
        joint: caseback.id,
        start_s: 0.3,
        duration_s: 1.6,
        from: caseback.range[0],
        to: caseback.range[1],
        easing: "smooth",
      });
      inspectSteps.push({
        joint: caseback.id,
        start_s: 3.4,
        duration_s: 1.5,
        from: caseback.range[1],
        to: caseback.range[0],
        easing: "smooth",
      });
    }
    if (rotor) {
      inspectSteps.push({
        joint: rotor.id,
        start_s: 1.4,
        duration_s: 2.2,
        from: rotor.range[0],
        to: rotor.range[1],
        easing: "smooth",
      });
    }
    if (crown) {
      inspectSteps.push({
        joint: crown.id,
        start_s: 0.9,
        duration_s: 1.0,
        from: crown.range[0],
        to: crown.range[1],
        easing: "smooth",
      });
      inspectSteps.push({
        joint: crown.id,
        start_s: 3.0,
        duration_s: 0.9,
        from: crown.range[1],
        to: crown.range[0],
        easing: "smooth",
      });
    }
    if (inspectSteps.length > 0) {
      seqs.push({
        id: "auto_caseback_crown",
        label: "Caseback & Crown",
        description: "Open caseback & inspect crown pull without triggering pushers",
        camera: "back",
        duration_s: 5.4,
        loop: true,
        steps: inspectSteps,
      });
    }
    return seqs;
  }
  return [];
});


function resolveAudioTransportVar(): string {
  if (!simEngine) return "transport";
  const specVars = simEngine.getSpec().vars || [];
  for (const name of ["transport", "mode", "playback_state", "deck_mode"]) {
    if (name in simEngine.vars) return name;
  }
  const enumHit = specVars.find(
    (v) =>
      v.kind === "enum" &&
      Array.isArray(v.values) &&
      v.values.some((x) => String(x).toUpperCase() === "PLAY") &&
      v.values.some((x) => String(x).toUpperCase() === "STOP")
  );
  return enumHit?.id || "transport";
}

function resolveAudioOutputVar(): string | null {
  if (!simEngine) return null;
  for (const name of ["hp_connected", "jack_plugged", "headphones_connected", "headphones"]) {
    if (name in simEngine.vars) return name;
  }
  const specVars = simEngine.getSpec().vars || [];
  const hit = specVars.find((v) => v.kind === "bool" && /jack|hp|headphone/i.test(v.id));
  return hit?.id || null;
}

function resetAllJoints() {
  playingDemo.value = false;
  activeSequenceId.value = null;
  demoClock = 0;
  sequenceTime.value = 0;
  recordingActive.value = false;
  activePulses.clear();
  smoothJointTargets.clear();
  spinInertia.clear();
  runningTriggers.clear();
  prevDriverPressed.clear();
  for (const j of joints.value) {
    jointValues[j.id] = defaultJointRestValue(j);
  }
  for (const j of joints.value) {
    if (!j.driven_by) propagateDrivenJoints(j.id);
  }
  simEngine?.reset();
  if (simEngine) {
    stepMechatronicsSim(0, true);
  }
  applyKinematics();
  applyMaterialState();
  requestRender(6);
}

function toggleTactileSound() {
  soundEnabled.value = !soundEnabled.value;
  tactileAudio.setEnabled(soundEnabled.value);
  liveAudioEngine?.setMuted(!soundEnabled.value);
  if (soundEnabled.value) tactileAudio.playSwitchClick(false);
}

function buildDisplayRuntimeContext(): DisplayRuntimeContext {
  let cameraYawRad = 0;
  let cameraPitchRad = 0;
  if (camera) {
    const dir = camera.position.clone().sub(modelCenter).normalize();
    // Relative pan/tilt around rear viewing hemisphere so orbiting the camera pans the 3D viewfinder!
    cameraYawRad = Math.atan2(dir.x, -dir.z) * 0.45;
    cameraPitchRad = Math.asin(Math.max(-0.9, Math.min(0.9, dir.y))) * 0.35;
  }
  return {
    renderer: rendererReady ? renderer : null,
    viewfinder: opticalViewfinder,
    onViewfinderReady: () => {
      if (componentUnmounted || !simEngine || !mountedDisplays.length) return;
      const env = simEngine.buildEnv(jointValues);
      const rt = buildDisplayRuntimeContext();
      for (const d of mountedDisplays) {
        if ((d.spec.widgets || []).some((w) => w.kind === "viewfinder_sim")) {
          renderLiveDisplay(d, env, simEngine.clockSec, true, rt);
        }
      }
      requestRender(3);
    },
    audio: liveAudioEngine ? liveAudioEngine.getTelemetry(simEngine?.clockSec) : null,
    cameraYawRad,
    cameraPitchRad,
    audioPage: audioOsPage.value,
    firmwareHosts: firmwareHosts.size > 0 ? firmwareHosts : null,
  };
}

/**
 * Invert the blueprint's exact focus_m rule (`map_table` or `map_linear`) so Touch-to-Focus
 * racks the physical helical focus ring to the EXACT degree where `FOC == targetFocusM`!
 */
function solveFocusJointAngle(focusJoint: BlueprintJoint, targetFocusM: number): number {
  const [lo, hi] = focusJoint.range;
  const rule = (simEngine?.spec.rules || []).find(
    (r) => r.source === focusJoint.id && r.target_var === "focus_m"
  );
  if (rule?.op === "map_table" && Array.isArray(rule.table) && rule.table.length >= 2) {
    const tbl = rule.table.map(Number);
    let norm = 0;
    if (targetFocusM <= tbl[0]) {
      norm = 0;
    } else if (targetFocusM >= tbl[tbl.length - 1]) {
      norm = 1;
    } else {
      for (let i = 0; i < tbl.length - 1; i++) {
        const a = tbl[i];
        const b = tbl[i + 1];
        if (targetFocusM >= a && targetFocusM <= b) {
          const frac = (targetFocusM - a) / Math.max(b - a, 1e-6);
          norm = (i + frac) / (tbl.length - 1);
          break;
        }
      }
    }
    return lo + (hi - lo) * norm;
  }
  if (rule?.op === "map_linear" && rule.out_min !== undefined && rule.out_max !== undefined) {
    const norm = Math.max(0, Math.min(1, (targetFocusM - rule.out_min) / Math.max(rule.out_max - rule.out_min, 1e-6)));
    return lo + (hi - lo) * norm;
  }
  const norm = Math.max(0, Math.min(1, Math.log(targetFocusM / 0.7) / Math.log(15.0 / 0.7)));
  return lo + (hi - lo) * norm;
}

function focusDisplayById(id: string) {
  const d = mountedDisplays.find((m) => m.spec.id === id);
  if (!d || !camera || !controls) return;
  focusedDisplayId.value = id;
  activeSheet.value = null;

  d.mesh.updateWorldMatrix(true, false);
  const worldCenter = new THREE.Vector3();
  d.mesh.getWorldPosition(worldCenter);
  const worldQuat = new THREE.Quaternion();
  d.mesh.getWorldQuaternion(worldQuat);
  const worldNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(worldQuat).normalize();

  const wM = d.spec.size_mm[0] * bpToWorld;
  const hM = d.spec.size_mm[1] * bpToWorld;
  const maxDim = Math.max(wM, hM, modelRadius * 0.25);
  const dist = Math.max(maxDim * 2.55, modelRadius * 1.15);

  controls.target.copy(worldCenter);
  camera.position.copy(worldCenter).addScaledVector(worldNormal, dist);
  controls.update();
  tactileAudio.playSwitchClick(false);
  requestRender(8);
}

function exitScreenFocus() {
  focusedDisplayId.value = null;
  setCameraPreset(activePreset.value);
}

function toggleScreenFocus() {
  if (focusedDisplayId.value) {
    exitScreenFocus();
    return;
  }
  const preferred =
    mountedDisplayList.value.find((d) => d.hasViewfinder) || mountedDisplayList.value[0];
  if (preferred) focusDisplayById(preferred.id);
}

let lastCaptureMs = 0;

function captureCameraPhoto() {
  if (!opticalViewfinder || !simEngine) return;
  const shutterBtn = joints.value.find(
    (j) => /press.*shutter|shutter.*btn|shutter.*button|shutter.*release/i.test(j.id) && !/dial/i.test(j.id)
  );
  // If blueprint wires a declarative shutter_curtain rule on press_shutter, let the physical
  // button pulse drive shot_count + flash + SD LED + audio once while snapping the frame immediately.
  const hasSimShutterAudio =
    !!shutterBtn &&
    (simEngine.spec.audio || []).some((a) => a.source === shutterBtn.id && a.kind === "shutter_curtain");
  const hasSimShotRule =
    !!shutterBtn &&
    (simEngine.spec.rules || []).some((r) => r.source === shutterBtn.id && r.target_var === "shot_count");

  if (shutterBtn) {
    if (simEngine.vars.power_on === false) {
      simEngine.vars.power_on = true;
    }
    triggerMomentaryJoint(shutterBtn);
  }
  if (!hasSimShutterAudio) {
    tactileAudio.playShutterCurtain(0.85);
  }
  const expectedShotNum =
    typeof simEngine.vars.shot_count === "number"
      ? simEngine.vars.shot_count + 1
      : photoCount.value + 1;
  if (!hasSimShotRule && typeof simEngine.vars.shot_count === "number") {
    simEngine.vars.shot_count = expectedShotNum;
  }
  if (!hasSimShotRule) {
    simEngine.vars.shutter_flash_t = 0.22;
  }
  captureCurrentViewfinderFrame(expectedShotNum);
}

function captureCurrentViewfinderFrame(shotNumOverride?: number) {
  if (!opticalViewfinder || !simEngine || !renderer || !rendererReady) return;
  const now = performance.now();
  if (now - lastCaptureMs < 550) return;
  lastCaptureMs = now;
  const env = simEngine.buildEnv(jointValues);
  const fStop = Number(env.aperture_f ?? 2.8);
  const shutterS = Number(env.shutter_s ?? 1 / 250);
  const iso = Number(env.iso ?? 400);
  const focusM = Number(env.focus_m ?? 2.2);
  const ev = Number(env.ev_delta ?? 0);
  const shotNum = shotNumOverride ?? Number(env.shot_count ?? photoCount.value + 1);
  const rtCtx = buildDisplayRuntimeContext();
  const frameParams = {
    ev,
    fStop,
    focusM,
    yawRad: rtCtx.cameraYawRad ?? 0,
    pitchRad: rtCtx.cameraPitchRad ?? 0,
    flashT: 0,
  };
  void opticalViewfinder
    .captureSnapshot(
      renderer,
      frameParams,
      {
        shotNum,
        aperture: formatBoundValue(fStop, "fstop"),
        shutter: formatBoundValue(shutterS, "shutter_frac"),
        iso: Math.round(iso),
        focusM: formatBoundValue(focusM, "focus_m"),
        ev: formatBoundValue(ev, "ev"),
      },
      rtCtx.onViewfinderReady
    )
    .then(() => {
      if (componentUnmounted) return;
      photoCount.value = opticalViewfinder?.photos.length || 0;
      stepMechatronicsSim(0, true);
      requestRender(4);
    });
}

function setViewfinderScene(id: ViewfinderSceneId) {
  if (!opticalViewfinder) return;
  opticalViewfinder.setScene(id);
  vfSceneId.value = opticalViewfinder.sceneId;
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function cycleViewfinderScene() {
  if (!opticalViewfinder) return;
  vfSceneId.value = opticalViewfinder.cycleScene();
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function setFilmSim(sim: FilmSimId) {
  if (!opticalViewfinder) return;
  opticalViewfinder.setFilmSim(sim);
  vfFilmSim.value = opticalViewfinder.filmSim;
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function cycleFilmSim() {
  if (!opticalViewfinder) return;
  vfFilmSim.value = opticalViewfinder.cycleFilmSim();
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function setPeakingMode(mode: FocusPeakingMode) {
  if (!opticalViewfinder) return;
  opticalViewfinder.setPeakingMode(mode);
  vfPeaking.value = opticalViewfinder.peakingMode;
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function cyclePeakingMode() {
  if (!opticalViewfinder) return;
  vfPeaking.value = opticalViewfinder.cyclePeakingMode();
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function toggleZebra() {
  if (!opticalViewfinder) return;
  vfZebra.value = opticalViewfinder.toggleZebra();
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function setAudioOsPage(p: "tape" | "fft" | "scope") {
  audioOsPage.value = p;
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(8);
}

function cycleAudioPreset() {
  if (!liveAudioEngine) return;
  audioPreset.value = liveAudioEngine.cyclePreset();
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(8);
}

function toggleAudioDeckPlay() {
  if (!simEngine) return;
  const trVar = resolveAudioTransportVar();
  const cur = String(simEngine.vars[trVar] ?? "STOP").toUpperCase();
  const next = cur === "PLAY" || cur === "REC" ? "STOP" : "PLAY";
  const keyJoint = joints.value.find((j) =>
    next === "PLAY" ? /play/i.test(j.id) : /stop/i.test(j.id)
  );
  if (keyJoint) triggerMomentaryJoint(keyJoint);
  simEngine.vars[trVar] = next;
  if ("prev_mode" in simEngine.vars) simEngine.vars.prev_mode = next;
  if (next === "STOP") {
    recordingActive.value = false;
    liveAudioEngine?.stopMicRecording();
    micRecording.value = false;
    liveAudioEngine?.stopPlayback();
    audioPlaying.value = false;
  } else {
    audioPlaying.value = true;
    if (soundEnabled.value && liveAudioEngine && !liveAudioEngine.isMicActive()) {
      liveAudioEngine.setPlayback(true, 1.0, Number(simEngine.vars.timecode_s ?? 0));
    }
  }
  tactileAudio.playSwitchClick(true);
  stepMechatronicsSim(0, true);
  requestRender(12);
}

function toggleAudioDeckRec() {
  if (!simEngine) return;
  const trVar = resolveAudioTransportVar();
  const recKey = joints.value.find((j) => /rec/i.test(j.id));
  if (recKey) triggerMomentaryJoint(recKey);
  if (liveAudioEngine?.isMicActive()) {
    if (micRecording.value) {
      liveAudioEngine.stopMicRecording();
      micRecording.value = false;
      simEngine.vars[trVar] = "STOP";
      if ("prev_mode" in simEngine.vars) simEngine.vars.prev_mode = "STOP";
      recordingActive.value = false;
      audioPlaying.value = false;
    } else {
      liveAudioEngine.startMicRecording();
      micRecording.value = true;
      simEngine.vars[trVar] = "REC";
      if ("prev_mode" in simEngine.vars) simEngine.vars.prev_mode = "REC";
      recordingActive.value = true;
      audioPlaying.value = true;
    }
  } else {
    const isRec = String(simEngine.vars[trVar] ?? "").toUpperCase() === "REC";
    const next = isRec ? "STOP" : "REC";
    simEngine.vars[trVar] = next;
    if ("prev_mode" in simEngine.vars) simEngine.vars.prev_mode = next;
    recordingActive.value = !isRec;
    audioPlaying.value = !isRec;
    if (isRec) {
      liveAudioEngine?.stopPlayback();
    } else if (soundEnabled.value && liveAudioEngine) {
      liveAudioEngine.setPlayback(true, 1.0, Number(simEngine.vars.timecode_s ?? 0));
    }
  }
  tactileAudio.playSwitchClick(true);
  stepMechatronicsSim(0, true);
  requestRender(12);
}

function togglePhotoGallery() {
  if (!opticalViewfinder || opticalViewfinder.photos.length === 0) return;
  opticalViewfinder.galleryOpen = !opticalViewfinder.galleryOpen;
  galleryOpen.value = opticalViewfinder.galleryOpen;
  tactileAudio.playSwitchClick(false);
  stepMechatronicsSim(0, true);
  requestRender(4);
}

function downloadActivePhoto() {
  if (!opticalViewfinder || opticalViewfinder.photos.length === 0) return;
  const photo = opticalViewfinder.photos[opticalViewfinder.galleryIndex] || opticalViewfinder.photos[0];
  const a = document.createElement("a");
  a.href = photo.dataUrl;
  a.download = `bluedraft_shot_${String(photo.shotNum).padStart(3, "0")}.png`;
  a.click();
}

async function toggleWebcam() {
  if (!opticalViewfinder) return;
  if (opticalViewfinder.webcamActive) {
    opticalViewfinder.stopWebcam();
    webcamActive.value = false;
  } else {
    const ok = await opticalViewfinder.startWebcam();
    webcamActive.value = ok;
  }
  stepMechatronicsSim(0, true);
  requestRender(6);
}

async function toggleLiveMic() {
  if (!liveAudioEngine) return;
  if (liveAudioEngine.isMicActive()) {
    liveAudioEngine.stopMic();
    micActive.value = false;
  } else {
    const ok = await liveAudioEngine.startMic();
    micActive.value = ok;
  }
  stepMechatronicsSim(0, true);
  requestRender(6);
}

function tryHandleDisplayTouch(clientX: number, clientY: number): boolean {
  if (!canvasEl.value || !camera || !simEngine || mountedDisplays.length === 0) return false;
  const rect = canvasEl.value.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  const rc = new THREE.Raycaster();
  rc.setFromCamera(ndc, camera);
  const dispMeshes = mountedDisplays.filter((d) => d.mesh.visible && d.parentMesh.visible).map((d) => d.mesh);
  const hits = rc.intersectObjects(dispMeshes, false);
  if (hits.length === 0 || !hits[0].uv) return false;

  const mounted = mountedDisplays.find((d) => d.mesh === hits[0].object);
  if (!mounted) return false;

  // Double-tap any 3D screen => smoothly zoom straight into Screen Focus Mode!
  const nowMs = performance.now();
  if (lastDisplayTapId === mounted.spec.id && nowMs - lastDisplayTapMs < 360) {
    lastDisplayTapMs = 0;
    focusDisplayById(mounted.spec.id);
    return true;
  }
  lastDisplayTapMs = nowMs;
  lastDisplayTapId = mounted.spec.id;

  const env = simEngine.buildEnv(jointValues);
  const runtime = buildDisplayRuntimeContext();
  const touch = hitTestDisplayUv(mounted, hits[0].uv, env, runtime);
  if (!touch) return false;

  // Immediate tactile capacitive touch ripple right on the 3D display glass!
  triggerDisplayRipple(mounted, hits[0].uv.x, 1 - hits[0].uv.y);
  requestRender(28);

  const act = touch.action;
  if (act.action === "touch_focus" && opticalViewfinder) {
    const { focusM } = opticalViewfinder.touchFocusAt(touch.localU, touch.localV);
    // Smoothly rack the physical Focus Ring joint to match optical distance!
    const focusJoint = joints.value.find((j) => /focus/i.test(j.id));
    if (focusJoint) {
      const targetDeg = solveFocusJointAngle(focusJoint, focusM);
      smoothJointTargets.set(focusJoint.id, { target: targetDeg, snapSound: false });
    }
    simEngine.vars.focus_m = focusM;
    tactileAudio.playBeep(2093, 0.08);
    stepMechatronicsSim(0, true);
    requestRender(8);
    return true;
  }
  if (act.action === "cycle_page") {
    if (act.value === "audio_next") {
      const order: Array<"tape" | "fft" | "scope"> = ["tape", "fft", "scope"];
      audioOsPage.value = order[(order.indexOf(audioOsPage.value) + 1) % order.length];
      tactileAudio.playSwitchClick(false);
      stepMechatronicsSim(0, true);
      requestRender(24);
      return true;
    }
    if (opticalViewfinder && (act.value === "gallery" || act.value === "live")) {
      opticalViewfinder.galleryOpen = act.value === "gallery";
      galleryOpen.value = opticalViewfinder.galleryOpen;
      tactileAudio.playSwitchClick(false);
      stepMechatronicsSim(0, true);
      requestRender(4);
      return true;
    }
    if (mounted.spec.page_var && mounted.spec.pages?.length) {
      const cur = String(simEngine.vars[mounted.spec.page_var] ?? mounted.spec.pages[0]);
      const idx = mounted.spec.pages.indexOf(cur);
      simEngine.vars[mounted.spec.page_var] = mounted.spec.pages[(idx + 1) % mounted.spec.pages.length];
      tactileAudio.playSwitchClick(false);
      stepMechatronicsSim(0, true);
      requestRender(4);
      return true;
    }
  }
  if (act.action === "gallery_prev" && opticalViewfinder && opticalViewfinder.photos.length > 0) {
    opticalViewfinder.galleryIndex =
      (opticalViewfinder.galleryIndex - 1 + opticalViewfinder.photos.length) % opticalViewfinder.photos.length;
    tactileAudio.playSwitchClick(false);
    stepMechatronicsSim(0, true);
    requestRender(4);
    return true;
  }
  if (act.action === "gallery_next" && opticalViewfinder && opticalViewfinder.photos.length > 0) {
    opticalViewfinder.galleryIndex = (opticalViewfinder.galleryIndex + 1) % opticalViewfinder.photos.length;
    tactileAudio.playSwitchClick(false);
    stepMechatronicsSim(0, true);
    requestRender(4);
    return true;
  }
  if (act.action === "capture_photo") {
    captureCameraPhoto();
    return true;
  }
  return applySimTouchAction(act, mounted);
}

function applySimTouchAction(act: SimTouchAction, mounted?: MountedDisplay): boolean {
  if (!simEngine) return false;
  if (act.action === "set_var" && act.target && act.value !== undefined) {
    simEngine.vars[act.target] = act.value;
    tactileAudio.playSwitchClick(false);
    stepMechatronicsSim(0, true);
    requestRender(4);
    return true;
  }
  if (act.action === "toggle_var" && act.target) {
    simEngine.vars[act.target] = !Boolean(simEngine.vars[act.target]);
    tactileAudio.playSwitchClick(false);
    stepMechatronicsSim(0, true);
    requestRender(4);
    return true;
  }
  if (act.action === "step_var" && act.target) {
    const cur = typeof simEngine.vars[act.target] === "number" ? (simEngine.vars[act.target] as number) : 0;
    const varDef = simEngine.getSpec().vars?.find((v) => v.id === act.target);
    let next = cur + (act.step ?? 1);
    const lo = act.min ?? varDef?.min;
    const hi = act.max ?? varDef?.max;
    if (varDef?.wrap && lo !== undefined && hi !== undefined && hi >= lo) {
      const span = hi - lo + 1;
      next = lo + ((((Math.round(next) - lo) % span) + span) % span);
    } else {
      if (lo !== undefined) next = Math.max(lo, next);
      if (hi !== undefined) next = Math.min(hi, next);
    }
    simEngine.vars[act.target] = next;
    tactileAudio.playSwitchClick(false);
    stepMechatronicsSim(0, true);
    requestRender(4);
    return true;
  }
  if (act.action === "cycle_page" && mounted?.spec.page_var && mounted.spec.pages?.length) {
    const cur = String(simEngine.vars[mounted.spec.page_var] ?? mounted.spec.pages[0]);
    const idx = mounted.spec.pages.indexOf(cur);
    simEngine.vars[mounted.spec.page_var] = mounted.spec.pages[(idx + 1) % mounted.spec.pages.length];
    tactileAudio.playSwitchClick(false);
    stepMechatronicsSim(0, true);
    requestRender(4);
    return true;
  }
  return false;
}

function triggerFocusedDisplayControl(act: SimTouchAction) {
  const d = mountedDisplays.find((m) => m.spec.id === focusedDisplayId.value);
  if (d) triggerDisplayRipple(d, 0.5, 0.72);
  applySimTouchAction(act, d);
}

function toggleHotspots() {
  showHotspots.value = !showHotspots.value;
  if (showHotspots.value) {
    tactileAudio.playSwitchClick(false);
    updateProjectedHotspots();
  } else {
    projectedHotspots.value = [];
  }
  requestRender(3);
}


/**
 * Domain-agnostic detector for 2-axis bipolar hinge fulcrums (e.g. 4-way D-pads, rocker crosses, thumbsticks):
 * two stacked orthogonal momentary bipolar hinges driving the same cap around a shared fulcrum pivot.
 */
function isDualBipolarFulcrum(primary: BlueprintJoint, stackedChild: BlueprintJoint | null): boolean {
  if (!stackedChild) return false;
  const k1 = (primary.kind || "hinge").toLowerCase();
  const k2 = (stackedChild.kind || "hinge").toLowerCase();
  if (k1 !== "hinge" || k2 !== "hinge") return false;
  if (!isBipolarMomentary(primary) || !isBipolarMomentary(stackedChild)) return false;
  const a1 = new THREE.Vector3(primary.axis[0], primary.axis[1], primary.axis[2]).normalize();
  const a2 = new THREE.Vector3(stackedChild.axis[0], stackedChild.axis[1], stackedChild.axis[2]).normalize();
  return Math.abs(a1.dot(a2)) < 0.35;
}

/**
 * Physics-exact torque law `pressDir = (-outwardNormal) × hingeAxis`:
 * Pushing inward (-N) on the arm along +pressDir generates positive rotation around hingeAxis.
 */
function computeDualFulcrumGeometry(primary: ManagedJoint, stackedChild: ManagedJoint) {
  const b1 = getJointWorldBounds(primary);
  const b2 = getJointWorldBounds(stackedChild);
  const axis1 = b1.axis.clone().normalize();
  const axis2 = b2.axis.clone().normalize();
  const pressNormal = new THREE.Vector3().crossVectors(axis1, axis2);
  if (pressNormal.lengthSq() < 1e-6) pressNormal.set(0, 0, 1);
  else pressNormal.normalize();
  const outFromModel = b1.center.clone().sub(modelCenter);
  if (pressNormal.dot(outFromModel) < 0) pressNormal.negate();

  const inward = pressNormal.clone().negate();
  const pressDir1 = new THREE.Vector3().crossVectors(inward, axis1).normalize();
  const pressDir2 = new THREE.Vector3().crossVectors(inward, axis2).normalize();
  const halfAlong = (d: THREE.Vector3) =>
    Math.abs(d.x) * b1.halfSize.x + Math.abs(d.y) * b1.halfSize.y + Math.abs(d.z) * b1.halfSize.z;
  const armR1 = Math.max(halfAlong(pressDir1) * 0.62, b1.radius * 0.32, 0.002);
  const armR2 = Math.max(halfAlong(pressDir2) * 0.62, b1.radius * 0.32, 0.002);
  return { bounds: b1, axis1, axis2, pressNormal, pressDir1, pressDir2, armR1, armR2 };
}

/**
 * Crisp 8-way cardinal-biased snapping for 2-axis D-pads:
 * Prevents accidental Up/Jump bleed when clicking slightly high on the Left or Right arm,
 * while preserving responsive 45° diagonals when rolling between adjacent arms.
 */
function evalFulcrumSnap(u1Raw: number, u2Raw: number): [number, number] {
  const mag = Math.hypot(u1Raw, u2Raw);
  if (mag < 0.16) return [0, 0];
  const d1 = u1Raw / mag;
  const d2 = u2Raw / mag;
  if (Math.abs(d1) >= Math.abs(d2) * 1.65) {
    return [Math.sign(d1), 0];
  }
  if (Math.abs(d2) >= Math.abs(d1) * 1.65) {
    return [0, Math.sign(d2)];
  }
  return [Math.sign(d1) * 0.85, Math.sign(d2) * 0.85];
}

function applyDualFulcrumRaw(drag: DragSession, u1Raw: number, u2Raw: number) {
  if (!drag.dualFulcrum || !drag.stackedChild) return;
  const [n1, n2] = evalFulcrumSnap(u1Raw, u2Raw);
  const j1 = drag.primary.def;
  const j2 = drag.stackedChild.def;
  const v1 = n1 >= 0 ? n1 * j1.range[1] : -n1 * j1.range[0];
  const v2 = n2 >= 0 ? n2 * j2.range[1] : -n2 * j2.range[0];
  const dirKey = `${Math.sign(n1)},${Math.sign(n2)}`;
  const changedDir = dirKey !== drag.dualFulcrum.lastDirKey;
  drag.dualFulcrum.lastDirKey = dirKey;

  const prev1 = jointValues[j1.id] ?? 0;
  const prev2 = jointValues[j2.id] ?? 0;
  if (Math.abs(v1 - prev1) > 1e-4 || Math.abs(v2 - prev2) > 1e-4 || changedDir) {
    jointValues[j1.id] = v1;
    jointValues[j2.id] = v2;
    propagateDrivenJoints(j1.id);
    propagateDrivenJoints(j2.id);
    if (changedDir && (n1 !== 0 || n2 !== 0)) {
      tactileAudio.playSwitchClick(false);
    }
    applyKinematics();
    if (simEngine) stepMechatronicsSim(0.016, true);
    refreshInteractGizmo();
    requestRender(6);
  }
}

function isStackedControlChild(parent: BlueprintJoint, child: BlueprintJoint | null | undefined): boolean {
  if (!child) return false;
  return isSamePartStackedChild(parent, child) || isDualBipolarFulcrum(parent, child);
}

function describeJointVerb(primary: BlueprintJoint, stackedChild: BlueprintJoint | null): string {
  if (isDualBipolarFulcrum(primary, stackedChild)) return "Press or Drag 4-Way";
  if (stackedChild && isSamePartStackedChild(primary, stackedChild)) return "Pull or Twist";
  if (isBipolarMomentary(primary)) return "Hold & Tilt";
  if (isMomentaryJoint(primary)) return "Tap to press";
  if (primary.motion_profile === "ratchet_step") return "Click or Turn";
  const k = (primary.kind || "").toLowerCase();
  if (k === "slide") return "Drag or Tap";
  if (k === "hinge" || k === "pop_pivot") return "Swing or Tap";
  if (k === "screw") return "Twist to unscrew";
  if (k === "bayonet") return "Twist to unlock";
  if (k === "oscillate") return "Sweep or Drag";
  if (k === "spin") {
    const span = Math.abs((primary.range[1] ?? 360) - (primary.range[0] ?? 0));
    return span <= 120 ? "Turn or Tap" : "Drag to spin";
  }
  return "Drag to move";
}

function findJointsForObject(obj: THREE.Object3D): ManagedJoint[] {
  const found: ManagedJoint[] = [];
  const seen = new Set<string>();
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== modelContainer) {
    const mj = managedJoints.find((m) => m.pivotGroup === cur);
    if (mj && mj.heldValue === undefined && !seen.has(mj.def.id)) {
      seen.add(mj.def.id);
      found.push(mj);
    }
    cur = cur.parent;
  }
  if (found.length === 0) {
    const mm = managedMeshes.find((m) => m.mesh === obj);
    if (mm) {
      for (const mj of managedJoints) {
        if (
          mj.heldValue === undefined && mj.def.part_ids.some(
            (pid) => pid.toLowerCase() === mm.partId.toLowerCase() || pid.toLowerCase() === mm.mesh.name.toLowerCase()
          )
        ) {
          if (!seen.has(mj.def.id)) {
            seen.add(mj.def.id);
            found.push(mj);
          }
        }
      }
      // Prefer innermost (direct owning) joint first in fallback matches as well.
      found.sort((a, b) => (a.def.parent_joint === b.def.id ? -1 : b.def.parent_joint === a.def.id ? 1 : 0));
    }
  }
  if (found.length === 0) return [];
  const direct = found[0];
  // Pair with parent ONLY for same-part stacked 2-DOF controls (e.g. pull+spin crown or dual fulcrum),
  // so distinct links of articulated chains (lamp arm -> head, fan neck -> blades) stay directly clickable.
  const stackedParent = direct.def.parent_joint
    ? found.find((p) => p.def.id === direct.def.parent_joint && isStackedControlChild(p.def, direct.def)) || null
    : null;
  if (stackedParent) return [stackedParent, direct];
  return [direct];
}

function getJointWorldBounds(mj: ManagedJoint): {
  center: THREE.Vector3;
  pivot: THREE.Vector3;
  axis: THREE.Vector3;
  radius: number;
  halfSize: THREE.Vector3;
} {
  mj.pivotGroup.updateWorldMatrix(true, true);
  const pivot = new THREE.Vector3();
  mj.pivotGroup.getWorldPosition(pivot);

  const worldQuat = new THREE.Quaternion();
  if (mj.pivotGroup.parent) mj.pivotGroup.parent.getWorldQuaternion(worldQuat);
  const axis = mj.axis.clone().applyQuaternion(worldQuat).normalize();

  const box = new THREE.Box3().setFromObject(mj.pivotGroup);
  const center = box.isEmpty() ? pivot.clone() : box.getCenter(new THREE.Vector3());
  const size = box.isEmpty() ? new THREE.Vector3(modelRadius * 0.25, modelRadius * 0.25, modelRadius * 0.25) : box.getSize(new THREE.Vector3());
  const halfSize = size.clone().multiplyScalar(0.5);
  const radius = Math.max(size.length() * 0.5, modelRadius * 0.14);
  return { center, pivot, axis, radius, halfSize };
}

function refreshInteractGizmo() {
  if (!interactGizmoGroup) return;
  const targetId = draggingJointId.value || hoveredJointId.value;
  if (!targetId || pinMode.value || Boolean(props.isolatedLabel)) {
    clearGizmoGroup(interactGizmoGroup);
    interactGizmoGroup.visible = false;
    return;
  }
  const mj = managedJoints.find((m) => m.def.id === targetId);
  if (!mj) {
    clearGizmoGroup(interactGizmoGroup);
    interactGizmoGroup.visible = false;
    return;
  }
  const stackedChild = managedJoints.find((m) => isStackedControlChild(mj.def, m.def)) || null;
  const bounds = getJointWorldBounds(mj);
  const lo = mj.def.range[0] ?? 0;
  const hi = mj.def.range[1] ?? 1;
  const curVal = jointValues[mj.def.id] ?? lo;
  const span = hi - lo || 1;
  const progress = Math.max(0, Math.min(1, (curVal - lo) / span));
  const clampedScale = Math.min(Math.max(bounds.radius * 0.88, modelRadius * 0.17), modelRadius * 0.42);
  const dualFulcrum = Boolean(stackedChild && isDualBipolarFulcrum(mj.def, stackedChild.def));
  let secondaryAxis: THREE.Vector3 | undefined;
  let fulcrumState: [number, number] | undefined;
  if (dualFulcrum && stackedChild) {
    const childBounds = getJointWorldBounds(stackedChild);
    secondaryAxis = childBounds.axis;
    const v1 = jointValues[mj.def.id] ?? 0;
    const v2 = jointValues[stackedChild.def.id] ?? 0;
    const n1 = v1 >= 0 ? v1 / Math.max(mj.def.range[1], 1e-4) : -v1 / Math.max(Math.abs(mj.def.range[0]), 1e-4);
    const n2 =
      v2 >= 0
        ? v2 / Math.max(stackedChild.def.range[1], 1e-4)
        : -v2 / Math.max(Math.abs(stackedChild.def.range[0]), 1e-4);
    fulcrumState = [n1, n2];
  }
  populateJointGizmo(interactGizmoGroup, {
    kind: mj.def.kind,
    worldCenter: bounds.center,
    worldPivot: bounds.pivot,
    worldAxis: bounds.axis,
    modelCenter,
    partHalfSize: bounds.halfSize,
    scale: clampedScale,
    isDragging: draggingJointId.value === targetId,
    hasStackedSpin: Boolean(stackedChild && stackedChild.def.kind === "spin"),
    isMomentary: isMomentaryJoint(mj.def),
    isBipolar: isBipolarMomentary(mj.def),
    secondaryAxis,
    fulcrumState,
    progress,
  });
  requestRender(2);
}

const activeAffordance = computed(() => {
  if (props.isolatedLabel) return null;
  const id = draggingJointId.value || hoveredJointId.value;
  if (!id) return null;
  const j = joints.value.find((x) => x.id === id);
  if (!j) return null;
  const stackedChild = joints.value.find((x) => isStackedControlChild(j, x)) || null;
  if (stackedChild && isDualBipolarFulcrum(j, stackedChild)) {
    const v1 = jointValues[j.id] ?? 0;
    const v2 = jointValues[stackedChild.id] ?? 0;
    const xVal = /[_-]x$/i.test(stackedChild.id) ? v2 : /[_-]x$/i.test(j.id) ? v1 : v2;
    const yVal = /[_-]y$/i.test(j.id) ? v1 : /[_-]y$/i.test(stackedChild.id) ? v2 : v1;
    const dirs: string[] = [];
    if (yVal > 2.0) dirs.push("UP");
    else if (yVal < -2.0) dirs.push("DOWN");
    if (xVal < -2.0) dirs.push("LEFT");
    else if (xVal > 2.0) dirs.push("RIGHT");
    const cleanBase = j.id.replace(/^tilt_/i, "").replace(/[_-][xy]$/i, "");
    const title = /^dpad$/i.test(cleanBase) ? "D-Pad" : humanizeLabel(cleanBase || j.id);
    return {
      title,
      verb: describeJointVerb(j, stackedChild),
      valueText: dirs.length > 0 ? dirs.join("-") : "4-Way",
    };
  }
  const val = jointValues[j.id] ?? j.range[0] ?? 0;
  let valueText = formatJointVal(j, val);
  if (recordingActive.value && /rec|reel|tape/i.test(j.id)) valueText = `REC ● ${valueText}`;
  else if (runningTriggers.has(j.id)) valueText = `▶ ${valueText}`;
  return {
    title: humanizeLabel(j.id),
    verb: describeJointVerb(j, stackedChild),
    valueText,
  };
});

const canvasCursorClass = computed(() => {
  if (pinMode.value || measuring.value) return "cursor-pointer";
  if (draggingJointId.value) return "cursor-grabbing";
  if (hoveredJointId.value) {
    const j = joints.value.find((x) => x.id === hoveredJointId.value);
    if (j && isMomentaryJoint(j) && !isBipolarMomentary(j)) return "cursor-pointer";
    return "cursor-grab";
  }
  return "";
});

function hoverJointById(id: string | null) {
  if (hoveredJointId.value === id) return;
  hoveredJointId.value = id;
  refreshInteractGizmo();
  applyMaterialState();
}

/**
 * Generic physical cause-and-effect reactions when a user directly presses buttons/keys/pushers
 * (augments declarative `driven_by` with natural transport & chronograph state transitions).
 */
function fireTransportReactions(driverDef: BlueprintJoint) {
  // Declarative BlueDraft v0.5 `[sim]` blueprints drive their own state transitions cleanly!
  if (simEngine) return;
  const id = driverDef.id.toLowerCase();
  const mainSpin =
    joints.value.find((j) => /tape_reel|reel|platter/i.test(j.id) && j.kind === "spin") ||
    joints.value.find((j) => /sweep_chrono|chrono_hand/i.test(j.id) && j.kind === "spin");

  if (/press_rec|^rec\b/i.test(id)) {
    recordingActive.value = true;
    if (mainSpin) runningTriggers.add(mainSpin.id);
    applyMaterialState();
    requestRender(6);
  } else if (/press_play|^play\b/i.test(id)) {
    recordingActive.value = false;
    if (mainSpin) runningTriggers.add(mainSpin.id);
    applyMaterialState();
    requestRender(6);
  } else if (/press_stop|^stop\b/i.test(id)) {
    recordingActive.value = false;
    if (mainSpin) runningTriggers.delete(mainSpin.id);
    for (const j of joints.value) {
      if (j.motion_profile === "continuous" && /reel|sweep/i.test(j.id)) runningTriggers.delete(j.id);
    }
    applyMaterialState();
    requestRender(4);
  } else if (/pusher_start|start/i.test(id) && mainSpin) {
    // Chronograph Start/Stop toggle on single Start pusher
    if (runningTriggers.has(mainSpin.id)) runningTriggers.delete(mainSpin.id);
    else runningTriggers.add(mainSpin.id);
    requestRender(6);
  } else if (/pusher_reset|reset/i.test(id)) {
    // Chronograph Flyback Zero-Reset!
    tactileAudio.playFlybackSnap();
    for (const j of joints.value) {
      if (j.motion_profile === "flyback" || /sweep_chrono|subdial_min|subdial_hr/i.test(j.id)) {
        runningTriggers.delete(j.id);
        smoothJointTargets.set(j.id, { target: j.range[0] ?? 0, snapSound: false });
      }
    }
    requestRender(6);
  }
}

function tapJointById(id: string) {
  const j = joints.value.find((x) => x.id === id);
  if (!j) return;
  playingDemo.value = false;
  if (isMomentaryJoint(j) && !isBipolarMomentary(j)) {
    tactileAudio.playSwitchClick(/key|rec|play|stop/i.test(j.id));
    triggerMomentaryJoint(j);
    fireTransportReactions(j);
  } else if (isBipolarMomentary(j)) {
    // Quick nudge tilt forward then spring back
    tactileAudio.playSwitchClick(false);
    jointValues[j.id] = j.range[1];
    smoothJointTargets.set(j.id, { target: 0, snapSound: false });
    applyKinematics();
  } else if (freeSpin(j)) {
    // Give wheel/rotor a fun tactile flick spin!
    tactileAudio.playRatchetTick(1.0);
    spinInertia.set(j.id, { velDegPerSec: 260 });
    requestRender(6);
  } else {
    // Smooth tap-toggle between closed (range[0]) and open (range[1])!
    const [lo, hi] = j.range;
    const cur = jointValues[j.id] ?? lo;
    const goOpen = Math.abs(cur - lo) <= Math.abs(cur - hi);
    const target = goOpen ? hi : lo;
    tactileAudio.playDetentSnap(!goOpen);
    smoothJointTargets.set(j.id, { target, snapSound: true });
    requestRender(6);
  }
}

function maybePlayStepTick(j: BlueprintJoint, val: number) {
  const bucketSize = isAngularJoint(j) ? 22 : Math.max(Math.abs(j.range[1] - j.range[0]) / 10, 0.4);
  const bucket = Math.floor(val / bucketSize);
  const prev = lastTickBucket.get(j.id);
  if (prev !== undefined && prev !== bucket) {
    tactileAudio.playRatchetTick(j.kind === "screw" ? 0.75 : 1.0);
  }
  lastTickBucket.set(j.id, bucket);
}

function sequenceLeadTime(seq: BlueprintSequence | null | undefined): number {
  if (!seq || !Array.isArray(seq.steps) || seq.steps.length === 0) return 0;
  const dur = Math.max(0.5, seq.duration_s || 4.0);
  const firstStart = Math.min(...seq.steps.map((s) => Math.max(0, Number(s.start_s) || 0)));
  return firstStart < dur - 0.1 ? firstStart : 0;
}

interface NamedPoseOption {
  id: string;
  label: string;
  sequenceId?: string | null;
  timeSec?: number | null;
  joints?: Record<string, number> | null;
}



const namedPoses = computed<NamedPoseOption[]>(() => {
  if (!joints.value.length) return [];
  const hasBipolarOrRotaryOnly = joints.value.some((j) => j.range[0] < -1e-4 && j.range[1] > 1e-4) ||
    joints.value.every((j) => j.kind === "spin" || j.motion_profile === "momentary");
  const out: NamedPoseOption[] = [{ id: "rest", label: tr(hasBipolarOrRotaryOnly ? "Rest" : "Closed") }];
  const prod = props.project?.productionPoses || [];
  if (prod.length > 0) {
    for (const p of prod.slice(0, 4)) {
      out.push({
        id: p.name,
        label: humanizeLabel(p.name),
        sequenceId: p.clip || null,
        timeSec: p.time ?? null,
        joints: p.joints || null,
      });
    }
    return out;
  }
  const seq = availableSequences.value[0];
  if (seq && seq.steps.length > 0) {
    const ends: Array<{ time: number; jointId: string; toV: number }> = [];
    for (const st of seq.steps) {
      const j = joints.value.find((x) => x.id === st.joint);
      const rest = j ? defaultJointRestValue(j) : 0;
      const fromV = st.from ?? rest;
      const toV = st.to ?? (j ? j.range[1] : 1);
      if (Math.abs(toV - rest) > Math.abs(fromV - rest) + 1e-4) {
        ends.push({ time: Math.min(seq.duration_s || 4, st.start_s + st.duration_s), jointId: st.joint, toV });
      }
    }
    ends.sort((a, b) => a.time - b.time);
    const dedup: Array<{ time: number; jointId: string; toV: number }> = [];
    for (const e of ends) {
      if (!dedup.length || e.time - dedup[dedup.length - 1].time > 0.25) dedup.push(e);
    }
    const picked = dedup.slice(0, 3);
    const jointCounts = new Map<string, number>();
    for (const e of picked) jointCounts.set(e.jointId, (jointCounts.get(e.jointId) || 0) + 1);
    picked.forEach((e, idx) => {
      const j = joints.value.find((x) => x.id === e.jointId);
      const baseLabel = picked.length === 1 ? tr("Open") : humanizeLabel(e.jointId);
      const label = (jointCounts.get(e.jointId) || 0) > 1 && j ? `${baseLabel} ${formatJointVal(j, e.toV)}` : baseLabel;
      out.push({
        id: `seq_${seq.id}_${idx}`,
        label,
        sequenceId: seq.id,
        timeSec: e.time,
      });
    });
  }
  return out;
});

// Compare what is on the stage, including all independent axes. A named
// endpoint is not active merely because it was the last control clicked.
const poseSamples=computed(()=>{
  const list=joints.value;
  return namedPoses.value.map(opt=>{
    const values:Record<string,number>=Object.create(null);
    for(const j of list)values[j.id]=defaultJointRestValue(j);
    if(opt.joints&&Object.keys(opt.joints).length){
      for(const [k,v] of Object.entries(opt.joints))if(Number.isFinite(Number(v)))values[k]=Number(v);
    }else if(opt.timeSec!=null){
      const raw=String(opt.sequenceId||"").replace(/^seq_/,"");
      const seq=availableSequences.value.find(s=>s.id===opt.sequenceId||s.id===raw)||availableSequences.value[0];
      if(seq)applySequence(seq,opt.timeSec,list,values);
    }
    return {id:opt.id,values};
  });
});
const activePoseId=computed(()=>{
  const axes=joints.value.filter(j=>!j.driven_by);
  if(!axes.length)return "";
  const hit=poseSamples.value.find(p=>axes.every(j=>{
    const span=Math.abs(j.range[1]-j.range[0]);
    return Math.abs((jointValues[j.id]??defaultJointRestValue(j))-p.values[j.id])<=Math.max(1e-8,span*1e-5);
  }));
  return hit?.id||"";
});
const sequenceTime=ref(0);
const timelineSequence=computed(()=>availableSequences.value.find(s=>s.id===activeSequenceId.value)??availableSequences.value[0]);
const demoRange=computed(()=>{
  const count=joints.value.length;
  const stagger=count>2?.85:1.4,openSpan=1.4,peakEnd=Math.max(0,count-1)*stagger+openSpan+1.2;
  return {stagger,openSpan,peakEnd,end:peakEnd+openSpan+.6};
});
const sequenceEnd=computed(()=>timelineSequence.value?Math.max(.01,timelineSequence.value.duration_s||4):demoRange.value.end);
function evaluatePreview(t:number){
  const {openSpan,stagger,peakEnd,end}=demoRange.value;
  const cycle=t%end;
  sequenceTime.value=cycle;
  joints.value.forEach((joint,i)=>{
    if(!joint.driven_by)jointValues[joint.id]=evalDemoJointValue(joint,i,t,cycle,stagger,openSpan,peakEnd);
  });
  for(const joint of joints.value)if(!joint.driven_by)propagateDrivenJoints(joint.id);
}
function restartSequence(){
  const selected=timelineSequence.value;
  resetAllJoints();
  if(selected)playSequence(selected);
  else togglePlayDemo();
}
function showSequenceFrame(seq:BlueprintSequence,t:number){
  sequenceTime.value=t;
  applySequence(seq,t,joints.value,jointValues,propagateDrivenJoints);
  applyKinematics();
  requestRender(4);
}
function scrubSequence(event:Event){
  const seq=timelineSequence.value;
  const t=(event.target as HTMLInputElement).valueAsNumber;
  if(!Number.isFinite(t))return;
  if(!seq){
    playingDemo.value=false;
    demoClock=Math.min(sequenceEnd.value,Math.max(0,t));
    evaluatePreview(demoClock);
    sequenceTime.value=demoClock;
    applyKinematics();
    requestRender(4);
    return;
  }
  if(activeSequenceId.value!==seq.id){
    resetAllJoints();
    activeSequenceId.value=seq.id;
  }
  playingDemo.value=false;
  demoClock=Math.min(sequenceEnd.value,Math.max(0,t));
  showSequenceFrame(seq,demoClock);
}

function applyNamedPose(poseId: string) {
  playingDemo.value = false;
  if (poseId === "rest") {
    resetAllJoints();
    return;
  }
  const opt = namedPoses.value.find((p) => p.id === poseId);
  if (!opt) return;
  resetAllJoints();
  if (opt.joints && Object.keys(opt.joints).length > 0) {
    for (const [jid, val] of Object.entries(opt.joints)) {
      if (Number.isFinite(Number(val))) {
        jointValues[jid] = Number(val);
        propagateDrivenJoints(jid);
      }
    }
  } else if (opt.timeSec != null) {
    const rawClip = String(opt.sequenceId || "").replace(/^seq_/, "");
    const seq =
      availableSequences.value.find((s) => s.id === opt.sequenceId || s.id === rawClip) ||
      availableSequences.value[0];
    if (seq) {
      applySequence(seq, opt.timeSec, joints.value, jointValues, propagateDrivenJoints);
    }
  }
  applyKinematics();
  // Keep the user's framing unless a requested pose leaves the view.
  if(camera&&controls&&managedMeshes.length&&!props.creationOpen){
    const {curBox}=getVisibleBoundsPair(explodePct.value/100);
    if(!curBox.isEmpty()){
      const eye=camera.position.clone().sub(controls.target);
      const dir=eye.clone().normalize();
      const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0).normalize();
      const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1).normalize();
      const needed=fitAssembly(curBox,dir,right,up,computeHudSafeBand());
      if(needed.dist>eye.length()*1.035||needed.target.distanceTo(controls.target)>eye.length()*.10)
        glideCamera(()=>frameWorldBoxPreservingAngle(curBox,true));
    }
  }
  requestRender(6);
}
function makeRoomForMotion(seq:BlueprintSequence){
  const cam=camera,orbit=controls;
  if(!cam||!orbit||props.creationOpen||props.compareConcept||viewDirty.value||flight||turning.value||
     focusedDisplayId.value||props.selectedPartId||explodePct.value||trial.value||capturing.value)return;
  const delta=motionFraming(cam,computeHudSafeBand(),seq,managedMeshes,managedJoints,joints.value,jointValues,bpToWorld);
  if(!delta)return;
  const offset=new THREE.Vector3(delta.x,delta.y,0).applyQuaternion(cam.quaternion);
  const back=new THREE.Vector3(0,0,delta.dolly).applyQuaternion(cam.quaternion);
  orbit.target.add(offset);
  cam.position.add(offset).add(back);
  orbit.update();
}
function playSequence(seq:BlueprintSequence){
  if(activeSequenceId.value===seq.id){
    if(playingDemo.value){playingDemo.value=false;return}
    if(demoClock<sequenceEnd.value){
      playingDemo.value=true;
      requestRender(4);
      return;
    }
  }
  resetAllJoints();
  activeSequenceId.value=seq.id;
  demoClock=sequenceLeadTime(seq);
  showSequenceFrame(seq,demoClock);
  // An explicitly authored shot can redirect the eye. Never refit the
  // bounding box just for pressing Play on the assembled model.
  const preset=seq.camera;
  if(!viewDirty.value&&!capturing.value&&!props.creationOpen)glideCamera(()=>{
    if(preset&&preset!==activePreset.value)setCameraPreset(preset);
    makeRoomForMotion(seq);
  },310);
  playingDemo.value=true;
}
function togglePlayDemo(){
  if(playingDemo.value){playingDemo.value=false;return}
  if(timelineSequence.value){playSequence(timelineSequence.value);return}
  playingDemo.value=true;
  requestRender(6);
}

function propagateDrivenJoints(changedDriverId: string) {
  driveJoints(changedDriverId, joints.value, jointValues, prevDriverPressed, runningTriggers, requestRender);
}

function triggerMomentaryJoint(j: BlueprintJoint) {
  playingDemo.value = false;
  activePulses.set(j.id, {
    startMs: performance.now(),
    durationMs: Math.max(220, Math.min(450, (j.duration_s || 0.3) * 1000)),
    lo: j.range[0] ?? 0,
    hi: j.range[1] ?? 1,
    firedEdge: false,
  });
  requestRender(6);
}

function syncActivePoseForManualMove() {
  activeSequenceId.value=null;
  demoClock=0;
  sequenceTime.value=0;
}

const releaseControl=computed(()=>{
  const joint=joints.value.length===1?joints.value[0]:null;
  const domain=joint&&releaseDomain(joint);
  return joint&&domain?{joint,domain}:null;
});
let undoResponse:(()=>void)|undefined;
function motionReady(){
  return !!releaseControl.value&&managedJoints.some(j=>j.def.id===releaseControl.value?.joint.id)&&
    !props.suspended&&!props.creationOpen&&!props.sceneCovered&&!loading.value&&!showStageBoard.value&&
    !replaying.value&&!explodePct.value&&!isBlockoutMode.value&&!capturing.value&&!timelineOpen.value;
}
const motion=useMotionPreview({
  current:()=>hostMotion()&&releaseControl.value&&props.project?.id&&!props.project.archived&&
    !props.pipeline?.active&&props.glbUrl&&!props.creationOpen&&!loading.value&&!isBlockoutMode.value?
    JSON.stringify([props.project.id,props.glbUrl,props.blueprint?.spec_hash,releaseControl.value.joint.id]):null,
  id:()=>props.project!.id,
  joint:()=>releaseControl.value?.joint.id,
  usable:motionReady,
  position:id=>jointValues[id]??releaseControl.value?.joint.initial??0,
  prepare(){
    undoResponse?.();playingDemo.value=false;
    const id=releaseControl.value!.joint.id;
    smoothJointTargets.delete(id);spinInertia.delete(id);
    syncActivePoseForManualMove();
  },
  drive(id,value){
    jointValues[id]=value;
    applyKinematics();requestRender(2);
  }
});
function adjustMotion(change:MotionChange){
  if(!motion.reading)return;
  if(activeSheet.value!=="move"){
    returnToOrbit();viewOpen.value=false;clearMeasure();
    activeSheet.value="move";
    emit("tool-sheet");
  }
  motion.adjust(change);
}
watch([playingDemo,capturing,replaying,explodePct,timelineOpen],()=>{
  if(playingDemo.value||capturing.value||replaying.value||explodePct.value||timelineOpen.value)motion.stop(false);
},{flush:"sync"});
function playResponse(domain:Domain,p:Params,_index:number,lengthMm:number,input:number){
  motion.stop();
  const control=releaseControl.value;
  if(!control||domain!==control.domain||!managedJoints.some(m=>m.def.id===control.joint.id))
    throw Error("Wait until the mechanism is loaded.");
  const j=control.joint;
  const duration=domain==="swing"?12:3;
  const values=releaseValues(j,p,lengthMm,bpToWorld,input,Array.from({length:120*duration+1},(_,i)=>i/120));
  undoResponse?.();
  const old=jointValues[j.id]??defaultJointRestValue(j);
  const start=performance.now();
  let handle=0,stopped=false;
  function frame(){
    if(stopped||playingDemo.value||activeSheet.value!=="move"||releaseControl.value!==control)return;
    const step=Math.min(values.length-1,Math.max(0,Math.floor((performance.now()-start)*.12)));
    jointValues[j.id]=values[step];
    applyKinematics();
    if(step<values.length-1)handle=requestAnimationFrame(frame);
  }
  const stop=()=>{
    if(stopped)return;
    stopped=true;cancelAnimationFrame(handle);undoResponse=undefined;
    if(releaseControl.value===control&&!playingDemo.value){
      jointValues[j.id]=old;applyKinematics();
    }
  };
  undoResponse=stop;frame();
  return stop;
}
function onJointSlider(id: string, val: number) {
  motion.stop(false);
  undoResponse?.();
  playingDemo.value = false;
  const j = joints.value.find((x) => x.id === id);
  let nextVal = val;
  if (j?.step_deg && j.step_deg > 0) {
    const lo = Math.min(j.range[0], j.range[1]);
    const hi = Math.max(j.range[0], j.range[1]);
    nextVal = Math.max(lo, Math.min(hi, lo + Math.round((val - lo) / j.step_deg) * j.step_deg));
  }
  jointValues[id] = nextVal;
  propagateDrivenJoints(id);
  syncActivePoseForManualMove();
  applyKinematics();
}

function togglePinMode() {
  clearMeasure();
  pinMode.value = !pinMode.value;
  if (pinMode.value) {
    showPins.value = true;
    activeSheet.value = null;
  } else {
    pendingPin.value = null;
  }
}

const trial=shallowRef<{body:PlacementStudy;camera:THREE.PerspectiveCamera;title:string;part:string;eye:THREE.Vector3;aim:THREE.Vector3;aspect:number}>();
const trialError=ref("");
const hands=shallowRef<Hands>();
let handTicket=0;
const handVersion=ref(0);
const handPaused=computed(()=>props.suspended||props.creationOpen||props.stageVisible===false||!!props.sceneCovered||!!trial.value||!!explodePct.value||showStageBoard.value||replaying.value||capturing.value);
const usingHands=computed(()=>{void handVersion.value;return !!hands.value?.open&&!handPaused.value&&!activeSheet.value&&!showHotspots.value&&!measuring.value&&!pinMode.value&&!playingDemo.value});
watch(handPaused,on=>hands.value?.pause(!!on,!!explodePct.value));
function disposeHands(){handTicket++;hands.value?.dispose();hands.value=undefined}
function openMovement(time:boolean){
  const h=hands.value;if(!h)return;
  playingDemo.value=false;showHotspots.value=false;activeSheet.value=null;
  if(!h.select(selectedPartInfo.value?.id||""))h.select((h.states.find(b=>!b.locked)||h.states[0])?.def.id||"")
  h.timeline=time;handVersion.value++;
}
function pinArrangement(){
  const item=hands.value?.active;
  if(!item)return;
  hands.value?.close();
  emit("select-part",item.members[0].partId);
  nextTick(()=>arrange(true));
}
async function attachHands(root:THREE.Object3D){
  const ticket=++handTicket;
  await nextTick();
  const canvas=canvasEl.value,cam=camera,sc=scene,bp=props.blueprint;
  if(!bp?.parts?.length||!canvas||!sc||!cam||!managedMeshes.length||ticket!==handTicket)return;
  try{
    const {mountHands}=await import("../mechanics/hands")
    if(ticket!==handTicket)return
    const h=await mountHands({
      root,projectId:props.projectId,revision:bp.spec_hash||"",workspace:props.project?.workspace||"",clips:gltfAnimations,
      ambient:(on:boolean)=>{gltfAnimPlaying.value=on&&gltfActions.length>0;requestRender()},
      key:props.projectId+"/"+(bp.spec_hash||props.glbUrl?.split("?")[0]),blueprint:bp,canvas,camera:cam,scene:sc,
      meshes:managedMeshes,joints:managedJoints,values:jointValues,scale:bpToWorld,
      render:()=>{contact?.invalidate();requestRender(3)},update:()=>{handVersion.value++},
      active:()=>!handPaused.value&&!loading.value&&!showHotspots.value&&!playingDemo.value&&!activeSheet.value&&!viewOpen.value&&!measuring.value&&!pinMode.value&&!focusedDisplayId.value&&!panMode.value&&!labOpen.value&&(!gltfAnimPlaying.value||!!hands.value?.hasRig)&&!turning.value&&!timelineOpen.value&&!props.hiddenParts.size,
      cancel:()=>{cancelNavigation();syncActivePoseForManualMove();hoverJointById(null)},
      hit:(x,y)=>raycastVisibleMeshes(x,y)[0],select:(id,focus)=>{emit("select-part",id);if(focus)focusPart(id)},
      pose:()=>{for(const j of managedJoints)if(!j.def.driven_by)propagateDrivenJoints(j.def.id);applyJoints(managedJoints,jointValues,bpToWorld)},
      trackCamera:d=>{if(controls){cam.position.add(d);controls.target.add(d);controls.update()}}
    },()=>handTicket===ticket)
    if(handTicket!==ticket){h?.dispose();return}
    hands.value=h;h?.pause(!!handPaused.value,!!explodePct.value)
  }catch(e){console.warn("Movement unavailable",e)}
}
let trialTimer=0;
const canPlace=computed(()=>!!selection.value&&props.stageVisible!==false&&!props.creationOpen&&!props.suspended&&
 !props.hiddenParts.size&&!loading.value&&!pinMode.value&&!activeDrag&&!showStageBoard.value&&!explodePct.value&&!measuring.value&&!replaying.value&&!timelineOpen.value);
function showTrial(){contact?.invalidate();requestRender(4)}
function closeTrial(){
  if(!trial.value)return;
  const {eye,aim,aspect}=trial.value;
  trial.value.body.reset();
  if(camera && controls){
    camera.position.copy(eye).sub(aim).multiplyScalar(Math.min(1,aspect)/Math.min(1,camera.aspect)).add(aim);
    controls.target.copy(aim);controls.update();
  }
  trial.value=undefined;
  showTrial();
  returnToOrbit();
  nextTick(()=>canvasEl.value?.focus({preventScroll:true}));
}
function arrange(study=false){
  if(typeof study!=="boolean")study=false;
  if(!study&&selectedPartInfo.value&&hands.value?.select(selectedPartInfo.value.id)){
    showHotspots.value=false;playingDemo.value=false;activeSheet.value=null;cancelNavigation();return;
  }
  const current=selectedPartInfo.value;
  if(!canPlace.value||!current||!camera||!controls||trial.value)return;
  const roots=new Set<THREE.Object3D>(managedJoints.map(j=>j.pivotGroup));
  const body=!gltfAnimPlaying.value&&!activePulses.size&&!runningTriggers.size&&!smoothJointTargets.size&&!explodeTween?
    placementStudy(managedMeshes,hands.value?.room.byId.get(current.id)?.members[0]?.partId||current.id,roots,bpToWorld):undefined;
  window.clearTimeout(trialTimer);
  if(!body){
    trialError.value=tr("Placement needs a stationary rigid part. Pause movement and try again.");
    trialTimer=window.setTimeout(()=>trialError.value="",3600);
    return;
  }
  trialError.value="";
  playingDemo.value=false;activeSheet.value=null;
  cancelNavigation();
  emit("tool-sheet");
  trial.value={body,camera,title:current.title,part:current.id,eye:camera.position.clone(),aim:controls.target.clone(),aspect:camera.aspect};
  frameVisibleParts();
  showTrial();
}
function requestPlacement(complete:(error?:string)=>void){
  const session=trial.value;
  if(!session||!session.body.delta.lengthSq()){complete(tr("Choose a new position."));return}
  const {body,part}=session;
  emit("create-pin",{part,point:body.point,normal:[0,1,0],note:placementInstruction(body,units.value),severity:"P1"},error=>{
    complete(error);
    if(!error&&trial.value===session){closeTrial();showPins.value=true}
  });
}
watch([canPlace,()=>props.selectedPartId,()=>props.glbUrl,()=>props.projectId,()=>props.blueprint],()=>closeTrial(),{flush:"sync"});
onBeforeUnmount(()=>{undoResponse?.();window.clearTimeout(trialTimer);closeTrial()});
function submitPin() {
  if (!pendingPin.value || !pendingNote.value.trim()) return;
  emit("create-pin", {
    part: pendingPin.value.part,
    point: pendingPin.value.point,
    normal: pendingPin.value.normal,
    note: pendingNote.value.trim(),
    severity: pendingSeverity.value,
  });
  pendingPin.value = null;
  pendingNote.value = "";
  pinMode.value = false;
}

function resolvePartForMesh(meshName:string,obj?:THREE.Object3D) {
  return matchMesh(props.blueprint?.parts || [], meshName, obj);
}

function updateBackdropBackground() {
  if (!scene) return;
  const stops: Record<StudioBackdrop, [string, string, string]> = {
    midnight: ["#32363e", "#22262e", "#171a20"],
    studio: ["#47505e", "#2b313c", "#1d2129"],
    paper: ["#fffbf5", "#def2ff", "#7abbff"],
    blueprint: ["#0f3470", "#08204a", "#04112b"],
  };
  scene.backgroundIntensity = backdrop.value==='paper' && renderer?.toneMapping===THREE.AgXToneMapping ? 2.85 : 1;
  const [c0, c1, c2] = stops[backdrop.value] || stops.midnight;
  if (backdropBgTexture) {
    backdropBgTexture.dispose();
    backdropBgTexture = null;
  }
  const cnv = document.createElement("canvas");
  cnv.width = 256;
  cnv.height = 256;
  const ctx = cnv.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 106, 8, 128, 128, 178);
    grad.addColorStop(0, c0);
    grad.addColorStop(0.62, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    if (backdrop.value === "blueprint") {
      // Subtle cyanotype technical graph-paper texture in the studio backdrop
      ctx.strokeStyle = "rgba(120, 195, 255, 0.09)";
      ctx.lineWidth = 1;
      for (let g = 0; g <= 256; g += 16) {
        ctx.beginPath();
        ctx.moveTo(g + 0.5, 0);
        ctx.lineTo(g + 0.5, 256);
        ctx.moveTo(0, g + 0.5);
        ctx.lineTo(256, g + 0.5);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(145, 215, 255, 0.16)";
      for (let g = 0; g <= 256; g += 64) {
        ctx.beginPath();
        ctx.moveTo(g + 0.5, 0);
        ctx.lineTo(g + 0.5, 256);
        ctx.moveTo(0, g + 0.5);
        ctx.lineTo(256, g + 0.5);
        ctx.stroke();
      }
    }
    const tex = new THREE.CanvasTexture(cnv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    backdropBgTexture = tex;
    scene.background = tex;
  } else {
    scene.background = new THREE.Color(c1);
  }
}

function updateGridTheme() {
  if (!scene) return;
  updateBackdropBackground();
  if (groundGrid) {
    scene.remove(groundGrid);
    groundGrid.geometry.dispose();
    (groundGrid.material as THREE.Material).dispose();
    groundGrid = null;
  }
  const gridSize = Math.max(modelRadius * 5.0, 0.1);
  const c1 =
    backdrop.value === "blueprint"
      ? 0x5bb2ff
      : backdrop.value === "paper"
        ? 0x94a3b8
        : backdrop.value === "studio"
          ? 0x525d6e
          : 0x1e3a5f;
  const c2 =
    backdrop.value === "blueprint"
      ? 0x1c4f94
      : backdrop.value === "paper"
        ? 0xcbd5e1
        : backdrop.value === "studio"
          ? 0x3b4350
          : 0x102036;
  groundGrid = new THREE.GridHelper(gridSize, backdrop.value === "blueprint" ? 28 : 20, c1, c2);
  groundGrid.position.y = (modelBox.isEmpty() ? 0 : modelBox.min.y) - modelRadius * 0.004;
  groundGrid.visible=backdrop.value==="blueprint" || backdrop.value==="studio";
  scene.add(groundGrid);
}

function initThree() {
  if (renderer || !canvasEl.value || !stageWrap.value) return;

  renderer = createWebGPU({
    canvas: canvasEl.value,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",

  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.18;
  renderer.shadowMap.enabled = false;

  scene = new THREE.Scene();
  updateBackdropBackground();

  // Lazy 360° Softbox Light-Tent PMREM (only built when a "studio" preset project needs it!)
  scene.environment = null;
  scene.environmentIntensity = 1.26;

  const w = stageWrap.value.clientWidth || 800;
  const h = stageWrap.value.clientHeight || 560;
  camera = new THREE.PerspectiveCamera(36, w / h, 0.001, 50);
  fittedAspect = camera.aspect;
  camera.position.set(0.08, 0.06, 0.11);

  controls = new OrbitControls(camera, renderer.domElement);
  configureNavigation(controls, panMode.value?'pan':'orbit');
  controls.addEventListener("change", () => {
    syncStudioLighting();
    if (opticalViewfinder && simEngine && mountedDisplays.length > 0 && !opticalViewfinder.galleryOpen) {
      const env = simEngine.buildEnv(jointValues);
      const runtime = buildDisplayRuntimeContext();
      for (const d of mountedDisplays) {
        if ((d.spec.widgets || []).some((w) => w.kind === "viewfinder_sim")) {
          renderLiveDisplay(d, env, simEngine.clockSec, true, runtime);
        }
      }
    }
    requestRender(2);
  });
  controls.addEventListener("start", () => {
    // OrbitControls starts on pointer down, before any motion. Preserve a
    // deliberate click and record actual navigation on change.
    if(flight || turning.value) cancelNavigation();
    requestRender(6);
  });
  controls.addEventListener("end", () => requestRender(48));

  studioLightRig = createStudioLightRig(scene);
  syncStudioLighting();

  modelContainer = new ClippingGroup();
  modelContainer.name = "bluedraft_model_container";
  modelContainer.enabled = false;
  scene.add(modelContainer);

  comGroup = new THREE.Group();
  comGroup.name = "bluedraft_com_gizmo";
  comGroup.visible = false;
  scene.add(comGroup);

  interactGizmoGroup = new THREE.Group();
  interactGizmoGroup.name = "bluedraft_interact_gizmo";
  interactGizmoGroup.visible = false;
  scene.add(interactGizmoGroup);

  explodeLeaderGroup = new THREE.Group();
  explodeLeaderGroup.name = "bluedraft_explode_leaders";
  explodeLeaderGroup.visible = false;
  scene.add(explodeLeaderGroup);

  const planeGeo = new THREE.PlaneGeometry(1, 1);
  const planeMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  sectionHelper = new THREE.Mesh(planeGeo, planeMat);
  sectionHelper.visible = false;
  scene.add(sectionHelper);

  handleResize();
  resizeObserver = new ResizeObserver(() => handleResize());
  resizeObserver.observe(stageWrap.value);

  const activeRenderer = renderer;
  rendererInitPromise = initWebGPU(activeRenderer)
    .then(() => {
      if (componentUnmounted || renderer !== activeRenderer) return;
      rendererReady = true;
      handleResize();
      requestRender(4);
    })
    .catch((err) => {
      if (!componentUnmounted) gpuError.value = String(err?.message || "WebGPU is unavailable.");
    });
}

async function ensureRendererReady(): Promise<boolean> {
  if (!renderer) initThree();
  if (rendererInitPromise) {
    await rendererInitPromise;
  }
  return Boolean(renderer && rendererReady && !componentUnmounted);
}

// Use the real sheet bounds for both pointer projection and the camera fit.
// This also works when the inspector, a translation or a sequence changes its size.
const toolSheet = ref<HTMLElement | null>(null);
const lookSheet = ref<InstanceType<typeof ShaderLab> | null>(null);
const visibleSheet = computed<HTMLElement|null>(()=>lookSheet.value?.$el ?? toolSheet.value);
let safePanel = {side:0, bottom:0};
let sheetView: ReturnType<typeof cameraPose> | null = null;

function syncPanel(fit=true) {
  const el = stageWrap.value;
  if(!el || !camera || !controls || !el.clientWidth || !el.clientHeight)return;
  const space=el.getBoundingClientRect(), sheet=visibleSheet.value?.getBoundingClientRect();
  const toSide=sheet && sheet.width && sheet.left-space.left >= space.width*.45;
  const side=toSide ? space.right-sheet.left+9:0;
  const bottom=sheet && !toSide && sheet.height ? space.bottom-sheet.top+6:0;
  if(Math.abs(safePanel.side-side)<1 && Math.abs(safePanel.bottom-bottom)<1)return;
  const enters=!(safePanel.side || safePanel.bottom) && !!(side||bottom);
  safePanel={side,bottom};
  applyCompareViewOffset(el.clientWidth,el.clientHeight);
  camera.updateProjectionMatrix();
  if(fit && !props.creationOpen && !props.compareConcept && !focusedDisplayId.value && meshCount.value) {
    if(enters) sheetView=flight?.to ?? cameraPose(camera,controls);
    if(side || bottom) glideCamera(frameVisibleParts,235);
    else {
      const earlier = sheetView;
      glideCamera(()=>earlier ? applyCamera(camera!,controls!,earlier) : frameVisibleParts(),235);
      sheetView=null;
    }
  }else if(!side&&!bottom)sheetView=null;
  requestRender(4);
}
watch(visibleSheet,(el,_,cleanup)=>{
  const observer=el?new ResizeObserver(()=>syncPanel()):null;
  if(el)observer?.observe(el);
  syncPanel();
  cleanup(()=>observer?.disconnect());
},{flush:'post'});

function applyCompareViewOffset(w: number, h: number) {
  if (!camera) return;
  if (props.compareConcept && conceptRefUrl.value && !showPre3DBoard.value) {
    if (w > 960) {
      // Desktop: left 44% is Concept pane -> center 3D inside right 56%
      camera.setViewOffset(w, h, -w * 0.22, 0, w, h);
    } else {
      // Mobile: top 42% is Concept pane -> center 3D inside bottom 58%
      camera.setViewOffset(w, h, 0, -h * 0.21, w, h);
    }
  } else if(!props.creationOpen && safePanel.side) {
    camera.setViewOffset(w,h,safePanel.side*.5,0,w,h);
  } else {
    camera.clearViewOffset();
  }
}

function handleResize() {
  if (!renderer || !camera || !stageWrap.value) return;
  const w = Math.max(stageWrap.value.clientWidth, 1);
  const h = Math.max(stageWrap.value.clientHeight, 1);
  if (w <= 1 || h <= 1) return;
  const oldAspect = camera.aspect;
  if(Math.abs(Math.log((w/h)/oldAspect))>0.06) { sheetView=null;flight=null; }
  syncPanel(false);
  renderer.setSize(w, h, false);
  stagePost?.resize(w, h, renderer.getPixelRatio());
  camera.aspect = w / h;
  applyCompareViewOffset(w, h);
  camera.updateProjectionMatrix();
  // A dragged window or animated panel can narrow the canvas by many
  // small steps. Measure automatic framing from the last fit, while
  // leaving user-controlled views and replay on their own resize paths.
  const refitModel = !props.creationOpen && !viewDirty.value && !flight && !replaying.value &&
    fittedAspect > 0 && Math.abs(Math.log(camera.aspect / fittedAspect)) > 0.08;
  if (controls && meshCount.value && !focusedDisplayId.value && !props.compareConcept &&
      (refitModel || Math.abs(Math.log(camera.aspect / oldAspect)) > 0.18)) {
    const session = props.creationOpen ? props.creationSession : null;
    const subject = session?.activeSubAssemblyId
      ? props.subParts?.find(s => s.id === session.activeSubAssemblyId && s.hasAssembledInRoot)
      : null;
    const target = session?.focusedPartId || subject?.partIds?.[0] ||
      (!session && viewDirty.value && props.selectedPartId && !props.hiddenParts.has(props.selectedPartId) ? props.selectedPartId : undefined);
    if (!capturing.value) {
      if (!session && (trial.value || explodePct.value>0)) frameVisibleParts();
      else if (target) focusPart(target);
      else if (!session && viewDirty.value && !replaying.value) {
        // Closing a dock or rotating a phone must not undo the user's pan.
        const ratio = Math.min(1,oldAspect) / Math.min(1,camera.aspect);
        camera.position.sub(controls.target).multiplyScalar(ratio).add(controls.target);
        controls.update();
      } else if (!session && !viewDirty.value && !replaying.value && openingShot()) {
        setCameraPreset("hero");
      } else frameVisibleParts();
    }
  }
  requestRender(3);
}


function disposeScreenSubsystems() {
  screenSubsystemToken++;
  if (opticalViewfinder) {
    opticalViewfinder.dispose();
    opticalViewfinder = null;
  }
  if (liveAudioEngine) {
    liveAudioEngine.dispose();
    liveAudioEngine = null;
  }
  for (const fw of firmwareHosts.values()) fw.dispose();
  firmwareHosts.clear();
  activeHardwareKeys.clear();
  prevGamepadButtons.clear();
  mountedDisplayList.value = [];
  focusedDisplayId.value = null;
  webcamActive.value = false;
  micActive.value = false;
  micRecording.value = false;
  audioPlaying.value = false;
  audioOsPage.value = "tape";
  audioPreset.value = "rhodes";
  vfSceneId.value = "kyoto";
  vfFilmSim.value = "STD";
  vfPeaking.value = "red";
  vfZebra.value = false;
  photoCount.value = 0;
  galleryOpen.value = false;
}

const labOpen = ref(false);
const lookPlan = ref<Recommendation[]>([]);
let finishes:StageFinishes|undefined;
const lookAsset = computed(()=>props.project?.glbs.find(g=>g.url===props.glbUrl?.split("?")[0])?.name);
function isRawOrClayModel(url?: string | null): boolean {
  const base = (url || "").split("?")[0];
  return /(?:^|\/)(?:\.studio-clay|.*_raw)\.glb$/i.test(base);
}
function surfaceHintsDigest(hints?: Record<string, string>): string {
  if (!hints) return "";
  const entries = Object.entries(hints).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? JSON.stringify(entries) : "";
}
function activeSurfaceHintsForUrl(url?: string | null): Record<string, string> | undefined {
  if (!url || isRawOrClayModel(url)) return undefined;
  return props.project?.surfaceHints;
}
function showFinishes(value?: StageFinishes, keepLab = false) {
  finishes = value;
  finishes?.apply(props.creationOpen ? {enabled:false,gains:{}} : props.look);
  lookPlan.value = finishes?.plan || [];
  if (!keepLab) labOpen.value = false;
}
function remountActiveFinishes() {
  if (!finishes || !activeCachedModelKey || isBlockoutMode.value || !props.glbUrl || glbMountTracker.loading) return;
  if (glbMountTracker.mountedUrlBase !== props.glbUrl.split("?")[0]) return;
  const entry = parsedModelCache.get(activeCachedModelKey);
  if (!entry || entry.finishes !== finishes) return;
  // Restore any per-mesh override clones before StageFinishes resets source materials.
  for (const mm of managedMeshes) {
    if (mm.hasCustomClone) {
      const origSet = new Set(mm.originalMaterials);
      for (const m of mm.clonedMaterials) {
        if (m && !origSet.has(m)) m.dispose();
      }
      mm.mesh.material = mm.originalMaterials.length > 1 ? mm.originalMaterials : mm.originalMaterials[0];
      mm.clonedMaterials = mm.originalMaterials;
      mm.hasCustomClone = false;
    }
  }
  const hints = activeSurfaceHintsForUrl(props.glbUrl);
  finishes.mount(entry.root, surfaceResolver(hints));
  for (const mm of managedMeshes) {
    const curMats = Array.isArray(mm.mesh.material) ? [...mm.mesh.material] : [mm.mesh.material];
    mm.originalMaterials = curMats;
    mm.clonedMaterials = curMats;
    mm.hasCustomClone = false;
  }
  const nextKey = `${props.glbUrl}|${props.blueprint?.spec_hash || ""}|${props.blueprint?.joints?.length || 0}|${surfaceHintsDigest(hints)}`;
  if (nextKey !== activeCachedModelKey) {
    const displaced = parsedModelCache.get(nextKey);
    if (displaced && displaced !== entry) disposeCachedEntry(displaced);
    parsedModelCache.delete(activeCachedModelKey);
    entry.key = nextKey;
    parsedModelCache.set(nextKey, entry);
    activeCachedModelKey = nextKey;
  }
  showFinishes(finishes, true);
  applyMaterialState();
  requestRender(3);
}
watch(()=>[props.look,props.creationOpen] as const,()=>{
  // Build history replays the original engineering artifact.
  finishes?.apply(props.creationOpen ? {enabled:false,gains:{}} : props.look);
  requestRender(3);
}, {deep:true});
watch(()=>surfaceHintsDigest(props.project?.surfaceHints), (next, prev) => {
  if (next !== prev) remountActiveFinishes();
});
interface CachedParsedModel {
  finishes:StageFinishes;
  key: string;
  root: THREE.Object3D;
  managedMeshes: ManagedMesh[];
  managedJoints: ManagedJoint[];
  bpToWorld: number;
  totalTris: number;
  modelBox: THREE.Box3;
  modelCenter: THREE.Vector3;
  modelRadius: number;
  explodeGuideIndices: number[];
  explodedLayeredBox: THREE.Box3;
  explodedRawBox: THREE.Box3;
  mountedDisplays: MountedDisplay[];
  mountedDisplayList: Array<{ id: string; label: string; hasViewfinder: boolean; hasAudio: boolean }>;
  simEngine: MechatronicsSim | null;
  opticalViewfinder: OpticalViewfinder | null;
  liveAudioEngine: LiveAudioTapeEngine | null;
  firmwareHosts: Map<string, FirmwareInstance>;
  simContinuousTick: boolean;
  gltfMixer: THREE.AnimationMixer | null;
  gltfAnimations: THREE.AnimationClip[];
  gltfActions: THREE.AnimationAction[];
  gltfAnimPlaying: boolean;
}
const parsedModelCache = new Map<string, CachedParsedModel>();
const MAX_PARSED_CACHE = 4;
let activeCachedModelKey: string | null = null;
let gltfMixer: THREE.AnimationMixer | null = null;
let gltfAnimations: THREE.AnimationClip[] = [];
let gltfActions: THREE.AnimationAction[] = [];
const gltfAnimPlaying = ref(false);
const studioClip = ref(false);

// Keep the directed opening pose still until the viewer asks to move it.
// Other assets retain their usual ambient animation and joint controls.
function startEmbeddedPlayback(ambient: boolean) {
  studioClip.value = !!props.project?.presentation?.openingShot &&
    /\/scene\.glb$/.test(props.glbUrl?.split("?")[0]||"") &&
    !props.blueprint?.joints?.length && gltfActions.length > 0;
  if(studioClip.value) gltfMixer?.setTime(0);
  gltfAnimPlaying.value = !studioClip.value && ambient;
}

function setupEmbeddedAnimations(root: THREE.Object3D, clips: THREE.AnimationClip[]) {
  gltfMixer = null;
  gltfAnimations = [];
  gltfActions = [];
  gltfAnimPlaying.value = false;
  if (!clips || clips.length === 0) return;

  const mixer = new THREE.AnimationMixer(root);
  const grouped = new Map<string, THREE.AnimationClip[]>();
  for (const clip of clips) {
    const prefix = clip.name.includes("__") ? clip.name.split("__")[0] : "";
    const list = grouped.get(prefix) || [];
    list.push(clip);
    grouped.set(prefix, list);
  }
  const hasBlueprintJoints = (props.blueprint?.joints?.length || 0) > 0;
  const actions: THREE.AnimationAction[] = [];
  for (const list of grouped.values()) {
    const ambient = list.find((c) => /idle|breath|rest|sunbeam|loop|sway|wind/i.test(c.name));
    // Never auto-play mechanical seq_*/joint_* clips on top of interactive blueprint joints & live displays!
    const preferred = hasBlueprintJoints ? ambient : (ambient || list[0]);
    if (!preferred) continue;
    const action = mixer.clipAction(preferred);
    action.reset();
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.play();
    actions.push(action);
  }
  if (actions.length > 0) mixer.update(0);
  gltfMixer = mixer;
  gltfAnimations = clips;
  gltfActions = actions;
  const reduced =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  startEmbeddedPlayback(actions.length > 0 && !reduced);
}

function disposeCachedEntry(entry: CachedParsedModel) {
  if (entry.gltfMixer) {
    entry.gltfMixer.stopAllAction();
    entry.gltfMixer.uncacheRoot(entry.root);
    entry.gltfMixer = null;
    entry.gltfAnimations = [];
    entry.gltfActions = [];
    entry.gltfAnimPlaying = false;
  }
  for (const d of entry.mountedDisplays) disposeMountedDisplay(d);
  entry.mountedDisplays = [];
  for (const fw of entry.firmwareHosts.values()) fw.dispose();
  entry.firmwareHosts.clear();
  if (entry.opticalViewfinder) {
    entry.opticalViewfinder.dispose();
    entry.opticalViewfinder = null;
  }
  if (entry.liveAudioEngine) {
    entry.liveAudioEngine.dispose();
    entry.liveAudioEngine = null;
  }
  entry.finishes.dispose();
  const disposedTex = new Set<THREE.Texture>();
  const disposedMats = new Set<THREE.Material>();
  for (const mm of entry.managedMeshes) {
    mm.mesh.geometry?.dispose();
    const curMats = Array.isArray(mm.mesh.material) ? mm.mesh.material : mm.mesh.material ? [mm.mesh.material] : [];
    for (const m of curMats) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        disposeMaterialAndTextures(m, disposedTex);
      }
    }
    for (const m of mm.clonedMaterials) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        disposeMaterialAndTextures(m, disposedTex);
      }
    }
    for (const m of mm.originalMaterials) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        disposeMaterialAndTextures(m, disposedTex);
      }
    }
  }
}

function disposeModel(preserveIfCached = true) {
  studioClip.value = false;
  disposeHands();
  closeTrial();
  const activeFinishes = finishes;
  showFinishes();
  disposeLabels();
  contact?.dispose();
  contact=null;
  tactileAudio.stopAllLoops();
  simIndicatorMap.clear();
  simVariantMap.clear();
  activeHardwareKeys.clear();
  prevGamepadButtons.clear();
  clearExplodeLeaderLines();
  simVarsRevision.value++;

  const keepEntry =
    preserveIfCached && activeCachedModelKey !== null
      ? parsedModelCache.get(activeCachedModelKey) || null
      : null;

  if (keepEntry) {
    // Park GPU-warm scene + live displays + OpticalViewfinder + WebAudio without destroying shaders or textures!
    screenSubsystemToken++;
    if (liveAudioEngine) {
      liveAudioEngine.stopPlayback();
      liveAudioEngine.stopMic();
    }
    if (opticalViewfinder) {
      opticalViewfinder.stopWebcam();
      opticalViewfinder.galleryOpen = false;
    }
    for (const fw of firmwareHosts.values()) fw.onPowerOff();
    keepEntry.mountedDisplays = mountedDisplays;
    keepEntry.mountedDisplayList = [...mountedDisplayList.value];
    keepEntry.simEngine = simEngine;
    keepEntry.opticalViewfinder = opticalViewfinder;
    keepEntry.liveAudioEngine = liveAudioEngine;
    keepEntry.firmwareHosts = firmwareHosts;
    keepEntry.simContinuousTick = simContinuousTick;
    keepEntry.gltfMixer = gltfMixer;
    keepEntry.gltfAnimations = gltfAnimations;
    keepEntry.gltfActions = gltfActions;
    keepEntry.gltfAnimPlaying = gltfAnimPlaying.value;

    mountedDisplays = [];
    mountedDisplayList.value = [];
    simEngine = null;
    opticalViewfinder = null;
    liveAudioEngine = null;
    firmwareHosts = new Map();
    simContinuousTick = false;
    gltfMixer = null;
    gltfAnimations = [];
    gltfActions = [];
    gltfAnimPlaying.value = false;
    focusedDisplayId.value = null;
    webcamActive.value = false;
    micActive.value = false;
    micRecording.value = false;
    audioPlaying.value = false;
    galleryOpen.value = false;

    if (modelContainer) {
      while (modelContainer.children.length > 0) {
        modelContainer.remove(modelContainer.children[0]);
      }
    }
    activeCachedModelKey = null;
    managedMeshes = [];
    managedJoints = [];
    return;
  }

  for (const d of mountedDisplays) disposeMountedDisplay(d);
  mountedDisplays = [];
  simContinuousTick = false;
  simEngine = null;
  if (gltfMixer) {
    gltfMixer.stopAllAction();
    if (modelContainer) {
      for (const ch of modelContainer.children) gltfMixer.uncacheRoot(ch);
    }
    gltfMixer = null;
  }
  gltfAnimations = [];
  gltfActions = [];
  gltfAnimPlaying.value = false;
  disposeScreenSubsystems();

  activeCachedModelKey = null;
  if (activeFinishes && !Array.from(parsedModelCache.values()).some((e) => e.finishes === activeFinishes)) {
    activeFinishes.dispose();
  }
  const disposedTex = new Set<THREE.Texture>();
  const disposedMats = new Set<THREE.Material>();
  for (const mm of managedMeshes) {
    mm.mesh.geometry?.dispose();
    const curMats = Array.isArray(mm.mesh.material) ? mm.mesh.material : mm.mesh.material ? [mm.mesh.material] : [];
    for (const m of curMats) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        disposeMaterialAndTextures(m, disposedTex);
      }
    }
    for (const m of mm.clonedMaterials) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        disposeMaterialAndTextures(m, disposedTex);
      }
    }
    for (const m of mm.originalMaterials) {
      if (!disposedMats.has(m)) {
        disposedMats.add(m);
        disposeMaterialAndTextures(m, disposedTex);
      }
    }
  }
  if (modelContainer) {
    modelContainer.traverse((obj) => {
      if ((obj as THREE.LineSegments).isLineSegments) {
        (obj as THREE.LineSegments).geometry?.dispose();
        const lm = (obj as THREE.LineSegments).material;
        if (Array.isArray(lm)) lm.forEach((m) => m.dispose());
        else lm?.dispose();
      }
    });
    while (modelContainer.children.length > 0) {
      modelContainer.remove(modelContainer.children[0]);
    }
  }
  managedMeshes = [];
  managedJoints = [];
}

function setupMechatronicsSim() {
  for (const d of mountedDisplays) disposeMountedDisplay(d);
  mountedDisplays = [];
  simIndicatorMap.clear();
  simContinuousTick = false;
  simEngine = null;
  disposeScreenSubsystems();

  const simSpec = props.blueprint?.sim;
  if (!simSpec) return;

  simEngine = new MechatronicsSim(simSpec);
  const myToken = screenSubsystemToken;

  let needsViewfinder = false;
  let needsAudio = false;
  const list: Array<{ id: string; label: string; hasViewfinder: boolean; hasAudio: boolean }> = [];

  for (const dispSpec of simSpec.displays || []) {
    const tgtLower = dispSpec.target_part.toLowerCase();
    const mm = managedMeshes.find(
      (m) =>
        m.partId.toLowerCase() === tgtLower ||
        m.mesh.name.toLowerCase() === tgtLower ||
        m.mesh.name.toLowerCase().endsWith("__" + tgtLower)
    );
    if (!mm) continue;
    const mounted = mountLiveDisplay(dispSpec, mm.mesh, bpToWorld);
    mountedDisplays.push(mounted);

    const hasVf = (dispSpec.widgets || []).some((w) => w.kind === "viewfinder_sim" || w.kind === "photo_gallery");
    const hasAu = (dispSpec.widgets || []).some(
      (w) => w.kind === "waveform" || w.kind === "vu_meter" || w.kind === "spectrum_fft" || w.kind === "oscilloscope"
    );
    if (hasVf) needsViewfinder = true;
    if (hasAu) needsAudio = true;
    list.push({
      id: dispSpec.id,
      label: humanizeLabel(dispSpec.id),
      hasViewfinder: hasVf,
      hasAudio: hasAu,
    });
  }
  mountedDisplayList.value = list;

  // Lazy-load heavy optical viewfinder / live audio chunks ONLY when this asset uses them!
  // Defer OpticalViewfinder instantiation by 1 paint frame so the 3D body renders immediately at 60fps!
  if (needsViewfinder) {
    import("@bluedraft/viewer/opticalViewfinder.ts").then(({ OpticalViewfinder }) => {
      if (myToken !== screenSubsystemToken) return;
      requestAnimationFrame(() => {
        if (myToken !== screenSubsystemToken) return;
        opticalViewfinder = new OpticalViewfinder();
        stepMechatronicsSim(0, true);
        requestRender(4);
      });
    });
  }
  if (needsAudio) {
    import("@bluedraft/simulation/liveAudioEngine.ts").then(({ LiveAudioTapeEngine }) => {
      if (myToken !== screenSubsystemToken) return;
      liveAudioEngine = new LiveAudioTapeEngine();
      liveAudioEngine.setMuted(!soundEnabled.value);
      stepMechatronicsSim(0, true);
      requestRender(4);
    });
  }

  // Lazy-load project-local display firmware modules ONLY when declared via `display.firmware`!
  const firmwareDisplays = (simSpec.displays || []).filter((d) => Boolean(d.firmware));
  if (firmwareDisplays.length > 0 && props.projectId) {
    const pid = props.projectId;
    import("../utils/firmwareHost").then(({ FirmwareInstance }) => {
      if (myToken !== screenSubsystemToken) return;
      for (const dispSpec of firmwareDisplays) {
        const inst = new FirmwareInstance(dispSpec);
        firmwareHosts.set(dispSpec.id, inst);
        inst.load(pid).then(() => {
          if (myToken !== screenSubsystemToken) return;
          stepMechatronicsSim(0, true);
          requestRender(6);
        });
      }
    });
  }

  stepMechatronicsSim(0, true);
}

function stepMechatronicsSim(dt: number, forceRedraw = false): boolean {
  if (!simEngine) {
    simContinuousTick = false;
    return false;
  }
  const res = simEngine.step(dt, joints.value, jointValues, draggingJointId.value);
  simContinuousTick = res.needsContinuousTick;

  let kinChanged = false;
  for (const drv of res.drivenJointDeltas) {
    const j = joints.value.find((x) => x.id === drv.jointId);
    if (!j) continue;
    const [lo, hi] = j.range;
    const span = hi - lo || 360;
    const cur = jointValues[j.id] ?? lo;
    const next =
      j.motion_profile === "continuous"
        ? lo + ((((cur - lo + drv.delta) % span) + span) % span)
        : Math.max(lo, Math.min(hi, cur + drv.delta));
    jointValues[j.id] = next;
    propagateDrivenJoints(j.id);
    kinChanged = true;
  }

  let shutterFired = false;
  for (const ev of res.audioEvents) {
    if (ev.kind === "shutter_curtain") {
      tactileAudio.playShutterCurtain(ev.gain);
      shutterFired = true;
    } else if (ev.kind === "tape_scrub") tactileAudio.playTapeScrub(ev.speedRatio ?? 1.0, ev.gain);
    else if (ev.kind === "beep") tactileAudio.playBeep(1760, ev.gain);
    else if (ev.kind === "chime") tactileAudio.playChime(ev.closing !== true, ev.gain);
    else if (ev.kind === "detent_snap") tactileAudio.playDetentSnap(ev.closing !== false);
    else if (ev.kind === "heavy_key") tactileAudio.playSwitchClick(true);
    else if (ev.kind === "detent_tick") tactileAudio.playRatchetTick(1.0);
    else tactileAudio.playSwitchClick(false);
  }

  // Sync declarative continuous procedural WebAudio channels (`steam_hiss`, `pump_hum`)
  for (const ch of ["steam_hiss", "pump_hum"] as const) {
    const lvl = soundEnabled.value ? (res.continuousAudio[ch] ?? 0) : 0;
    tactileAudio.setContinuousLoop(ch, lvl);
  }

  // Real photo snapshot capture whenever the physical camera shutter clicks!
  if (shutterFired && opticalViewfinder) {
    captureCurrentViewfinderFrame();
  }

  // Sync live audio loop & HP/SPK speaker EQ with any audio transport blueprint dynamically
  if (liveAudioEngine) {
    const env = simEngine.buildEnv(jointValues);
    const outVar = resolveAudioOutputVar();
    const hpConn = outVar && env[outVar] !== undefined ? Boolean(env[outVar]) : true;
    liveAudioEngine.setSpeakerMode(hpConn ? "HP" : "SPK");
    const trVar = resolveAudioTransportVar();
    const tr = String(env[trVar] ?? "").toUpperCase();
    const tc = Number(env.timecode_s ?? 0);
    const powered = "power_on" in env ? Boolean(env.power_on) : true;
    const activeTr = powered && (tr === "PLAY" || tr === "REC");
    if (audioPlaying.value !== activeTr) audioPlaying.value = activeTr;
    if (recordingActive.value !== (powered && tr === "REC")) recordingActive.value = powered && tr === "REC";
    const curPreset = liveAudioEngine.getPreset();
    if (audioPreset.value !== curPreset) audioPreset.value = curPreset;
    if (soundEnabled.value && activeTr && !liveAudioEngine.isMicActive()) {
      const rockVal = Number(jointValues.rock_ff_rew ?? 0);
      const rate = Math.abs(rockVal) > 0.35 ? Math.max(0.4, 1 + rockVal * 0.35) : 1.0;
      liveAudioEngine.setPlayback(true, rate, tc);
    } else if (!activeDrag && spinInertia.size === 0) {
      liveAudioEngine.stopPlayback();
    }
  }

  // Update reactive emissive LED map (active-wins merge so multi-color RGB indicators on one LED work cleanly!)
  const mergedIndicators = new Map<string, IndicatorEvalState>();
  for (const ind of res.indicators) {
    const key = ind.targetPart.toLowerCase();
    const existing = mergedIndicators.get(key);
    if (!existing || ind.active) {
      mergedIndicators.set(key, ind);
    }
  }
  let indChanged = false;
  for (const [key, ind] of mergedIndicators.entries()) {
    const prev = simIndicatorMap.get(key);
    if (
      !prev ||
      prev.active !== ind.active ||
      prev.color !== ind.color ||
      Math.abs(prev.intensity - ind.intensity) > 0.04
    ) {
      indChanged = true;
    }
    simIndicatorMap.set(key, ind);
  }
  if (indChanged) {
    applyMaterialState();
  }

  // Evaluate declarative part appearance variants (`[[sim.variants]]`)
  const simSpec = simEngine.getSpec();
  if (simSpec.variants && simSpec.variants.length > 0) {
    const varEnv = simEngine.buildEnv(jointValues);
    const nextVariants = new Map<string, SimVariantSpec>();
    for (const v of simSpec.variants) {
      if (evalSimBool(v.when, varEnv)) {
        nextVariants.set(v.target_part.toLowerCase(), v);
      }
    }
    let varChanged = nextVariants.size !== simVariantMap.size;
    if (!varChanged) {
      for (const [k, v] of nextVariants.entries()) {
        const prev = simVariantMap.get(k);
        if (!prev || prev.id !== v.id) {
          varChanged = true;
          break;
        }
      }
    }
    if (varChanged) {
      simVariantMap = nextVariants;
      applyMaterialState();
    }
  }

  // Tick any loaded project-local display firmware modules (100% domain-agnostic!)
  let anyFirmwareActive = false;
  if (firmwareHosts.size > 0) {
    const fwEnv = simEngine.buildEnv(jointValues);
    const outVar = resolveAudioOutputVar();
    const hpConn = outVar && fwEnv[outVar] !== undefined ? Boolean(fwEnv[outVar]) : false;
    const eqMode: "speaker" | "headphones" = hpConn ? "headphones" : "speaker";
    for (const fw of firmwareHosts.values()) {
      const powered = fw.spec.power_var ? evalSimBool(fw.spec.power_var, fwEnv) : true;
      const gainRaw =
        fw.spec.audio_gain_var && typeof fwEnv[fw.spec.audio_gain_var] === "number"
          ? Number(fwEnv[fw.spec.audio_gain_var])
          : 0.7;
      fw.setAudioState(soundEnabled.value && powered, powered ? gainRaw : 0, eqMode);
      if (powered && fw.isLoaded()) {
        fw.update(dt, fwEnv, (k, val) => {
          if (simEngine) simEngine.vars[k] = val;
        });
        anyFirmwareActive = true;
      } else if (!powered) {
        fw.onPowerOff();
      }
    }
  }
  if (anyFirmwareActive) {
    simContinuousTick = true;
  }

  if (res.dirty || forceRedraw || anyFirmwareActive) {
    simVarsRevision.value++;
  }

  // Update live CanvasTexture displays (passing real 3D optical viewfinder + Web Audio + Firmware hosts!)
  const nowMs = performance.now();
  const displayFxActive = hasActiveDisplayFx(mountedDisplays, nowMs);
  const needsLiveRedraw =
    forceRedraw ||
    res.dirty ||
    simContinuousTick ||
    anyFirmwareActive ||
    displayFxActive ||
    Boolean(opticalViewfinder?.webcamActive) ||
    Boolean(liveAudioEngine?.isMicActive() || liveAudioEngine?.isPlaying()) ||
    Boolean(opticalViewfinder && nowMs < opticalViewfinder.afPoint.pulseUntilMs);
  if (mountedDisplays.length > 0 && needsLiveRedraw) {
    const env = simEngine.buildEnv(jointValues);
    const runtime = buildDisplayRuntimeContext();
    for (const d of mountedDisplays) {
      renderLiveDisplay(
        d,
        env,
        simEngine.clockSec,
        forceRedraw || res.dirty || displayFxActive || anyFirmwareActive,
        runtime
      );
    }
    mirrorDisplay();
  }

  return kinChanged;
}

function finalizeLoadedRoot(root: THREE.Object3D, preserveCamera: boolean, previewOnly = false) {
  root.updateMatrixWorld(true);
  modelBox = new THREE.Box3().setFromObject(root);
  const size = modelBox.getSize(new THREE.Vector3());
  modelCenter = modelBox.getCenter(new THREE.Vector3());
  modelRadius = Math.max(size.length() * 0.5, 0.01);

  applySceneLighting(root);
  contact?.dispose();
  contact=!previewOnly && scene && modelContainer && managedMeshes.length<1400 ?
    makeFootlight(scene,modelContainer,modelBox,window.innerWidth<=760,props.blueprint?.lighting?.sun?.dir) : null;

  if (!previewOnly) {
    setupJoints(root);
  }
  updateGridTheme();

  if (camera) {
    camera.near = Math.max(modelRadius * 0.008, 0.0002);
    camera.far = Math.max(modelRadius * 120, 10);
    camera.updateProjectionMatrix();
  }

  for (const mm of managedMeshes) {
    mm.baseLocalPos.copy(mm.mesh.position);
  }

  // Precompute orthogonal non-overlapping Layered Teardown offsets on assembled world boxes!
  root.updateMatrixWorld(true);
  const explodeInputs = managedMeshes.map((mm, idx) => ({
    index: idx,
    meshName: mm.mesh.name || mm.partId,
    partId: mm.partId,
    role: mm.role,
    rawExplodeVec: mm.explodeVec,
    worldBox: new THREE.Box3().setFromObject(mm.mesh),
  }));
  const computedExplode = computeLayeredExplodeVectors(explodeInputs, {
    bpToWorld,
    modelBox,
    modelRadius,
  });
  const layeredBox = new THREE.Box3();
  const rawBox = new THREE.Box3();
  for (let i = 0; i < managedMeshes.length; i++) {
    managedMeshes[i].layeredExplodeWorld = computedExplode.layeredWorldOffsets[i];
    managedMeshes[i].rawExplodeWorld = computedExplode.rawWorldOffsets[i];
    const baseB = explodeInputs[i].worldBox;
    if (!baseB.isEmpty()) {
      layeredBox.union(baseB.clone().translate(computedExplode.layeredWorldOffsets[i]));
      rawBox.union(baseB.clone().translate(computedExplode.rawWorldOffsets[i]));
    }
  }
  explodedLayeredBox = layeredBox.isEmpty() ? modelBox.clone() : layeredBox;
  explodedRawBox = rawBox.isEmpty() ? modelBox.clone() : rawBox;
  explodeGuideIndices = computedExplode.guideMeshIndices;

  if (!previewOnly) {
    setupMechatronicsSim();
    rebuildComGizmo();
    buildRanks = computeTopologicalBuildRanks(
      managedMeshes.map((m) => ({ partId: m.partId, role: m.role, meshName: m.mesh.name || "" })),
      props.blueprint,
    );
    syncTraceRig();
    applyMaterialState();
    applyKinematics();
  }

  if (!preserveCamera || !hasFramedOnce) {
    setCameraPreset("hero");
    hasFramedOnce = true;
  }
  if (!previewOnly && props.creationOpen) {
    setTimeout(() => captureStageThumbnails(), 120);
  }
  requestRender(6);
}

function syncTraceRig() {
  if (!scene) return;
  if (traceRigGroup) {
    scene.remove(traceRigGroup);
    disposeThreeGroup(traceRigGroup);
    traceRigGroup = null;
  }
  const sess = props.creationSession;
  if (!props.creationOpen || !sess) return;
  const focusedPart = sess.focusedPartId
    ? (props.blueprint?.parts || []).find((p) => p.id.toLowerCase() === sess.focusedPartId?.toLowerCase()) || null
    : null;
  const traces = sess.stage === 1 && sess.showRegisteredTrace ? props.project?.traceData || [] : [];
  if (!traces.length && !focusedPart) return;
  traceRigGroup = buildTraceRigGroup(traces, modelBox, bpToWorld, focusedPart);
  scene.add(traceRigGroup);
  requestRender(3);
}

function captureStageThumbnails() {
  const sess = props.creationSession;
  if (!renderer || !rendererReady || !scene || !camera || !sess || !props.projectId || isBlockoutMode.value || !managedMeshes.length) return;
  const keyPrefix = `${props.projectId}:`;
  if (sess.stageThumbs[`${keyPrefix}4`] && sess.stageThumbs[`${keyPrefix}3`]) return;

  const snapCanvas = document.createElement("canvas");
  snapCanvas.width = 184;
  snapCanvas.height = 128;
  const ctx = snapCanvas.getContext("2d");
  if (!ctx) return;

  const capture = () => {
    ctx.clearRect(0, 0, snapCanvas.width, snapCanvas.height);
    ctx.drawImage(renderer!.domElement, 0, 0, snapCanvas.width, snapCanvas.height);
    return snapCanvas.toDataURL("image/jpeg", 0.78);
  };

  // Capture same-camera Final PBR thumbnail (Stages 4 & 5)
  const prevOverride = scene.overrideMaterial;
  try {
    scene.overrideMaterial = null;
    renderer.render(scene, camera);
    const pbrUrl = capture();
    sess.stageThumbs[`${keyPrefix}4`] = pbrUrl;
    if (!sess.stageThumbs[`${keyPrefix}5`]) sess.stageThumbs[`${keyPrefix}5`] = pbrUrl;

    // Capture same-camera Clay Sculpt thumbnail (Stage 3)
    if (!sharedClayMat) sharedClayMat = createClayOverrideMaterial(props.theme);
    scene.overrideMaterial = sharedClayMat;
    renderer.render(scene, camera);
    sess.stageThumbs[`${keyPrefix}3`] = capture();
  } catch {
    // non-fatal on headless/preserveDrawingBuffer edge cases
  } finally {
    scene.overrideMaterial = prevOverride;
    requestRender(2);
  }
}

function pulseActiveParts(partIds: string[]) {
  livePulsePartIds = new Set((partIds || []).map((p) => p.toLowerCase()));
  livePulseUntilMs = performance.now() + 1600;
  applyMaterialState();
  requestRender(10);
}

function sectionThroughPart(partId: string) {
  const bp = (props.blueprint?.parts || []).find((p) => p.id.toLowerCase() === partId.toLowerCase());
  if (!bp || modelBox.isEmpty()) return;
  if (sectionAxis.value === "x") {
    sectionAxis.value = "off";
  } else {
    sectionAxis.value = "x";
    sectionScope.value = "shells";
    const worldX = bp.pos[0] * bpToWorld;
    const minX = modelBox.min.x;
    const maxX = modelBox.max.x;
    const t = maxX > minX ? (worldX - minX) / (maxX - minX) : 0.5;
    sectionPos.value = Math.round(Math.max(-95, Math.min(95, t * 200 - 100)));
  }
  applyMaterialState();
  requestRender(6);
}

function actuateJointById(jointId: string) {
  const mj = managedJoints.find((j) => j.def.id === jointId);
  if (!mj) {
    togglePlayDemo();
    return;
  }
  tapJointById(jointId);
  requestRender(8);
}

function buildBlueprintBlockout(bp: SolvedBlueprint, preserveCamera: boolean, previewOnly = false) {
  if (!scene || !modelContainer) return;
  disposeModel(previewOnly);
  // Keep GPU-warm GLB cache intact during Creation stage scrubbing so Stage 2 <-> 3 <-> 4 swaps are instant!
  if (!previewOnly && !props.creationOpen && !forceBlockout.value) {
    for (const entry of parsedModelCache.values()) {
      disposeCachedEntry(entry);
    }
    parsedModelCache.clear();
    glbBufferCache.clear();
  }
  isBlockoutMode.value = true;
  const { root, bpToWorld: scale, totalTris, meshes } = createBlockout(bp);
  bpToWorld = scale;
  for (const mesh of meshes) managedMeshes.push(mesh);
  modelContainer.add(root);
  meshCount.value = managedMeshes.length;
  triCount.value = Math.round(totalTris);
  finalizeLoadedRoot(root, preserveCamera, previewOnly);
}

const sharedGltfLoader = new GLTFLoader();
const glbBufferCache = new Map<string, ArrayBuffer>();
const MAX_GLB_CACHE = 8;
let glbLoadSeq = 0;
const glbMountTracker: GlbMountTracker = {
  loading: false,
  mountedUrlBase: null,
  mountedSeq: 0,
  failedUrlBase: null,
  failedSeq: 0,
  failedReason: null,
};
let glbFetchAbort: AbortController | null = null;
let prefetchAbort: AbortController | null = null;

function abortBackgroundPrefetch() {
  if (prefetchAbort) {
    prefetchAbort.abort();
    prefetchAbort = null;
  }
}

async function prefetchGlbUrls(urls: string[]) {
  abortBackgroundPrefetch();
  const ac = new AbortController();
  prefetchAbort = ac;
  for (const url of urls) {
    if (ac.signal.aborted) break;
    if (glbBufferCache.has(url) || loading.value) continue;
    try {
      const res = await fetch(url, { signal: ac.signal });
      if (!res.ok || ac.signal.aborted) continue;
      const buf = await res.arrayBuffer();
      if (!ac.signal.aborted) putGlbCache(url, buf);
    } catch {
      if (ac.signal.aborted) break;
    }
  }
  if (prefetchAbort === ac) prefetchAbort = null;
}

function putGlbCache(url: string, buf: ArrayBuffer) {
  if (glbBufferCache.has(url)) glbBufferCache.delete(url);
  glbBufferCache.set(url, buf);
  while (glbBufferCache.size > MAX_GLB_CACHE) {
    const oldest = glbBufferCache.keys().next().value;
    if (oldest) glbBufferCache.delete(oldest);
  }
}

function nextPaintFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function fetchGlbWithProgress(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const cached = glbBufferCache.get(url);
  if (cached) {
    // Refresh LRU order
    glbBufferCache.delete(url);
    glbBufferCache.set(url, cached);
    return cached;
  }

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);

  const totalBytes = Number(res.headers.get("content-length") || 0);
  if (!res.body) {
    const buf = await res.arrayBuffer();
    putGlbCache(url, buf);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  let lastUiUpdate = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const now = performance.now();
      if (now - lastUiUpdate > 55) {
        lastUiUpdate = now;
        if (totalBytes > 0) {
          const pct = Math.min(99, Math.round((loaded / totalBytes) * 100));
          loadProgressPct.value = pct;
          loadStatusText.value = `Streaming 3D · ${(loaded / 1048576).toFixed(2)} / ${(totalBytes / 1048576).toFixed(2)} MB`;
        } else {
          loadProgressPct.value = null;
          loadStatusText.value =
            loaded > 0 ? `Streaming 3D · ${(loaded / 1048576).toFixed(2)} MB` : "Optimizing textures for WebGPU…";
        }
      }
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const ch of chunks) {
    combined.set(ch, offset);
    offset += ch.byteLength;
  }
  const buf = combined.buffer;
  putGlbCache(url, buf);
  return buf;
}

// Creation renders its own verified assets. Avoid building a second WebGPU
// scene behind it. Keep a mounted model and its user's orbit for the return.
let pendingContent=false;
async function syncStageContent() {
  if (props.deferContent) { pendingContent=true; return; }
  pendingContent=false;
  if (props.switchingLabel) return;
  const needs3D = Boolean(props.glbUrl) || Boolean(props.blueprint && props.blueprint.parts.length > 0);
  if (!needs3D) {
    if (glbFetchAbort) {
      glbFetchAbort.abort();
      glbFetchAbort = null;
    }
    glbLoadSeq++;
    loading.value = false;
    loadProgressPct.value = null;
    loadStatusText.value = "";
    if (modelContainer) disposeModel();
    isBlockoutMode.value = false;
    meshCount.value = 0;
    triCount.value = 0;
    requestRender(1);
    return;
  }

  const ready = await ensureRendererReady();
  if (props.deferContent) { pendingContent=true; return; }
  if (!ready || !scene || !modelContainer) return;

  const sameProject = props.projectId === lastLoadedProjectId && lastLoadedProjectId !== "";
  lastLoadedProjectId = props.projectId;

  if (!sameProject) {
    stopReplay();
    for (const k of Object.keys(jointValues)) delete jointValues[k];
    playingDemo.value = false;
    activeSequenceId.value = null;
    demoClock=sequenceTime.value=0;
    recordingActive.value = false;
    hoveredJointId.value = null;
    draggingJointId.value = null;
    activeDrag = null;
    activePulses.clear();
    smoothJointTargets.clear();
    spinInertia.clear();
    runningTriggers.clear();
    prevDriverPressed.clear();
    if (traceRigGroup) {
    scene?.remove(traceRigGroup);
    disposeThreeGroup(traceRigGroup);
    traceRigGroup = null;
  }
  sharedClayMat?.dispose();
  sharedNormalMat?.dispose();
  if (interactGizmoGroup) clearGizmoGroup(interactGizmoGroup);
    inspectingStageId.value = null;
    forceBlockout.value = false;
    activeCallout.value = null;
    pipDismissed.value = false;
    cancelExplodeTween();
    explodePct.value = 0;
    if (activeSheet.value === "explode") activeSheet.value = null;
    lastExplodeCamScale = 1.0;
    lastExplodeTargetOffset.set(0, 0, 0);
  }

  if (forceBlockout.value && props.blueprint && props.blueprint.parts.length > 0) {
    if (glbFetchAbort) {
      glbFetchAbort.abort();
      glbFetchAbort = null;
    }
    glbLoadSeq++;
    loading.value = false;
    buildBlueprintBlockout(props.blueprint, sameProject);
  } else if (props.glbUrl) {
    await loadGlb(props.glbUrl, sameProject);
  } else if (props.blueprint && props.blueprint.parts.length > 0) {
    buildBlueprintBlockout(props.blueprint, sameProject);
  }
}

async function loadGlb(url: string, preserveCamera: boolean) {
  if (!scene || !modelContainer) return;
  abortBackgroundPrefetch();
  const seq = ++glbLoadSeq;
  const reqBase = url.split("?")[0];
  glbMountTracker.loading = true;
  if (glbMountTracker.failedUrlBase === reqBase) {
    glbMountTracker.failedUrlBase = null;
    glbMountTracker.failedReason = null;
  }
  if (glbFetchAbort) {
    glbFetchAbort.abort();
    glbFetchAbort = null;
  }

  const hints = activeSurfaceHintsForUrl(url);
  const parsedKey = `${url}|${props.blueprint?.spec_hash || ""}|${props.blueprint?.joints?.length || 0}|${surfaceHintsDigest(hints)}`;
  const warmHit = parsedModelCache.get(parsedKey);
  if (warmHit) {
    // Refresh LRU order and mount GPU-warm scene + displays + viewfinder in <15ms (ZERO parse/compile/upload!)
    parsedModelCache.delete(parsedKey);
    parsedModelCache.set(parsedKey, warmHit);
    disposeModel(true);
    isBlockoutMode.value = false;
    activeCachedModelKey = parsedKey;
    bpToWorld = warmHit.bpToWorld;
    managedMeshes = warmHit.managedMeshes;
    showFinishes(warmHit.finishes);
    managedJoints = warmHit.managedJoints;
    for (const mj of managedJoints) {
      if (jointValues[mj.def.id] === undefined) {
        jointValues[mj.def.id] = defaultJointRestValue(mj.def);
      }
    }
    for (const mj of managedJoints) {
      if (!mj.def.driven_by) propagateDrivenJoints(mj.def.id);
    }
    modelContainer.add(warmHit.root);
    gltfMixer = warmHit.gltfMixer;
    gltfAnimations = warmHit.gltfAnimations;
    gltfActions = warmHit.gltfActions;
    startEmbeddedPlayback(warmHit.gltfAnimPlaying);
    meshCount.value = managedMeshes.length;
    triCount.value = Math.round(warmHit.totalTris);

    // Reuse cached bounds (skip 50k-vertex Box3.setFromObject CPU scan!)
    modelBox = warmHit.modelBox.clone();
    modelCenter = warmHit.modelCenter.clone();
    modelRadius = warmHit.modelRadius;
    explodeGuideIndices = warmHit.explodeGuideIndices || [];
    explodedLayeredBox = warmHit.explodedLayeredBox ? warmHit.explodedLayeredBox.clone() : modelBox.clone();
    explodedRawBox = warmHit.explodedRawBox ? warmHit.explodedRawBox.clone() : modelBox.clone();
    updateGridTheme();
    applySceneLighting(warmHit.root);
    if (camera) {
      camera.near = Math.max(modelRadius * 0.008, 0.0002);
      camera.far = Math.max(modelRadius * 120, 10);
      camera.updateProjectionMatrix();
    }

    if (warmHit.simEngine || warmHit.mountedDisplays.length > 0) {
      mountedDisplays = warmHit.mountedDisplays;
      mountedDisplayList.value = warmHit.mountedDisplayList;
      simEngine = warmHit.simEngine;
      opticalViewfinder = warmHit.opticalViewfinder;
      liveAudioEngine = warmHit.liveAudioEngine;
      firmwareHosts = warmHit.firmwareHosts || new Map();
      simContinuousTick = warmHit.simContinuousTick;
      photoCount.value = opticalViewfinder?.photos.length || 0;
      if (opticalViewfinder) {
        vfSceneId.value = opticalViewfinder.sceneId;
        vfFilmSim.value = opticalViewfinder.filmSim;
        vfPeaking.value = opticalViewfinder.peakingMode;
        vfZebra.value = opticalViewfinder.zebraEnabled;
      }
      if (liveAudioEngine) {
        liveAudioEngine.setMuted(!soundEnabled.value);
        audioPreset.value = liveAudioEngine.getPreset();
      }
      stepMechatronicsSim(0, true);
    } else if (props.blueprint?.sim) {
      setupMechatronicsSim();
    }

    rebuildComGizmo();
    buildRanks = computeTopologicalBuildRanks(
      managedMeshes.map((m) => ({ partId: m.partId, role: m.role, meshName: m.mesh.name || "" })),
      props.blueprint,
    );
    syncTraceRig();
    applyMaterialState();
    applyKinematics();
    rebindAndRedrawDisplays();
    if (!preserveCamera || !hasFramedOnce) {
      setCameraPreset("hero");
      hasFramedOnce = true;
    }
    loading.value = false;
    loadProgressPct.value = null;
    loadStatusText.value = "";
    glbMountTracker.loading = false;
    glbMountTracker.mountedUrlBase = reqBase;
    glbMountTracker.mountedSeq = seq;
    void attachHands(warmHit.root);
    glbMountTracker.failedUrlBase = null;
    glbMountTracker.failedReason = null;
    if (props.creationOpen) setTimeout(() => captureStageThumbnails(), 100);
    requestRender(4);
    return;
  }

  const isCached = glbBufferCache.has(url);
  loading.value = true;
  loadProgressPct.value = isCached ? 90 : null;
  loadStatusText.value = isCached ? "Switching 3D…" : "Optimizing textures for WebGPU…";

  // Double-buffer in Creation & hot-reloads: NEVER flash a grey blockout over a live 3D object while streaming!
  // On cold entry when zero 3D geometry is mounted yet, show the blueprint blockout so the canvas is never blank.
  let showedPreviewBlockout = false;
  const isOrganicCat = ["botanical", "creature", "character", "living"].includes(
    (props.blueprint?.category || "").toLowerCase()
  );
  if (
    !isCached &&
    !preserveCamera &&
    managedMeshes.length === 0 &&
    !isOrganicCat &&
    props.blueprint &&
    props.blueprint.parts.length > 0
  ) {
    buildBlueprintBlockout(props.blueprint, false, true);
    showedPreviewBlockout = true;
  }

  const ac = new AbortController();
  glbFetchAbort = ac;
  try {
    const rawBuf = await fetchGlbWithProgress(url, ac.signal);
    if (seq !== glbLoadSeq) return;

    loadProgressPct.value = 100;
    loadStatusText.value = "Preparing 3D…";
    // Yield one paint frame so the loading bar & drawer close animate smoothly before parsing!
    await nextPaintFrame();
    if (seq !== glbLoadSeq) return;

    const gltf = await sharedGltfLoader.parseAsync(rawBuf.slice(0), "");
    if (seq !== glbLoadSeq) return;

    disposeModel(true);
    isBlockoutMode.value = false;
    const root = gltf.scene;
    const modelFinishes = new StageFinishes();
    modelFinishes.mount(root, surfaceResolver(activeSurfaceHintsForUrl(url)));
    showFinishes(modelFinishes);
    modelContainer.add(root);
    root.updateMatrixWorld(true);

    const tmpBox = new THREE.Box3().setFromObject(root);
    const size = tmpBox.getSize(new THREE.Vector3());
    const bpEnvW = props.blueprint?.envelope?.width || 0;
    if (bpEnvW > 0 && size.x > 0) {
      const ratio = size.x / bpEnvW;
      if (ratio < 0.004) bpToWorld = 0.001;
      else if (ratio < 0.04) bpToWorld = 0.01;
      else bpToWorld = 1.0;
    } else {
      bpToWorld = units.value === "mm" ? 0.001 : units.value === "cm" ? 0.01 : 1.0;
    }

    const densityMap = new Map<string, number>();
    for (const m of props.texReport?.mesh_metrics || []) {
      densityMap.set(m.mesh_name.toLowerCase(), m.texel_density_px_per_unit);
      if (m.blueprint_part) densityMap.set(m.blueprint_part.toLowerCase(), m.texel_density_px_per_unit);
    }

    let totalTris = 0;
    const allMeshes: THREE.Mesh[] = [];
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) allMeshes.push(obj as THREE.Mesh);
    });

    const maxAniso = renderer ? Math.min(16, (renderer as any).backend?.getMaxAnisotropy?.() || 16) : 1;
    const configuredTextures = new Set<THREE.Texture>();
    for (const mesh of allMeshes) {
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        mesh.frustumCulled = false;
      }
      const geom = mesh.geometry;
      if (geom.index) totalTris += geom.index.count / 3;
      else if (geom.attributes.position) totalTris += geom.attributes.position.count / 3;

      let resolved = resolvePartForMesh(mesh.name || mesh.parent?.name || "mesh", mesh);
      // Multi-primitive glTF nodes often gain a generated suffix in Three.
      // Look up the author's node name before accepting a fallback id.
      if (!props.blueprint?.parts.some(p=>p.id===resolved.partId)){
        let node:THREE.Object3D|null=mesh;
        while(node&&node!==root){
          const index=gltf.parser.associations.get(node)?.nodes;
          const name=index!=null?gltf.parser.json.nodes?.[index]?.name:node.userData?.name;
          if(name){
            const candidate=resolvePartForMesh(name);
            if(props.blueprint?.parts.some(p=>p.id===candidate.partId)){resolved=candidate;break}
          }
          node=node.parent;
        }
      }
      const origMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      // Enable maximum GPU anisotropic filtering (up to 16x) so oblique macro close-ups stay razor-sharp!
      if (maxAniso > 1) {
        for (const m of origMats) {
          const sm = m as THREE.MeshStandardMaterial;
          if (!sm) continue;
          for (const tex of [sm.map, sm.normalMap, sm.roughnessMap, sm.metalnessMap, sm.aoMap, sm.emissiveMap]) {
            if (tex && !configuredTextures.has(tex)) {
              tex.anisotropy = maxAniso;
              tex.needsUpdate = true;
              configuredTextures.add(tex);
            }
          }
        }
      }
      // Share GLB materials initially (cuts 45 -> 1 shader compile!); lazy-clone per mesh ONLY when highlighted/clipped!
      managedMeshes.push({
        mesh,
        partId: resolved.partId,
        role: resolved.role,
        originalMaterials: origMats,
        clonedMaterials: origMats,
        hasCustomClone: false,
        baseLocalPos: mesh.position.clone(),
        explodeVec: resolved.explodeVec,
        texelDensity:
          densityMap.get(mesh.name.toLowerCase()) ??
          densityMap.get(resolved.partId.toLowerCase()) ??
          null,
      });
    }

    meshCount.value = managedMeshes.length;
    triCount.value = Math.round(totalTris);
    setupEmbeddedAnimations(root, gltf.animations || []);
    // Always re-frame to the real GLB bounds (never stay locked to a coarse blockout preview box!)
    finalizeLoadedRoot(root, preserveCamera);

    // Store GPU-warm scene graph + subsystems in bounded LRU cache (last 4 models) for instant repeat switching!
    const cacheEntry: CachedParsedModel = {
      finishes:modelFinishes,
      key: parsedKey,
      root,
      managedMeshes,
      managedJoints,
      bpToWorld,
      totalTris,
      modelBox: modelBox.clone(),
      modelCenter: modelCenter.clone(),
      modelRadius,
      explodeGuideIndices: [...explodeGuideIndices],
      explodedLayeredBox: explodedLayeredBox.clone(),
      explodedRawBox: explodedRawBox.clone(),
      mountedDisplays,
      mountedDisplayList: [...mountedDisplayList.value],
      simEngine,
      opticalViewfinder,
      liveAudioEngine,
      firmwareHosts,
      simContinuousTick,
      gltfMixer,
      gltfAnimations,
      gltfActions,
      gltfAnimPlaying: gltfAnimPlaying.value,
    };
    parsedModelCache.set(parsedKey, cacheEntry);
    activeCachedModelKey = parsedKey;
    glbMountTracker.mountedUrlBase = reqBase;
    glbMountTracker.mountedSeq = seq;
    void attachHands(root);
    glbMountTracker.failedUrlBase = null;
    glbMountTracker.failedReason = null;
    while (parsedModelCache.size > MAX_PARSED_CACHE) {
      const oldestKey = parsedModelCache.keys().next().value;
      if (!oldestKey || oldestKey === activeCachedModelKey) break;
      const evicted = parsedModelCache.get(oldestKey);
      parsedModelCache.delete(oldestKey);
      if (evicted) disposeCachedEntry(evicted);
    }
  } catch (err) {
    if ((err as Error)?.name === "AbortError") return;
    if (seq === glbLoadSeq) {
      glbMountTracker.failedUrlBase = reqBase;
      glbMountTracker.failedSeq = seq;
      glbMountTracker.failedReason = err instanceof Error ? err.message : String(err || "GLB load failed");
    }
    console.error("[Stage3D] Failed to load GLB:", err);
  } finally {
    if (glbFetchAbort === ac) glbFetchAbort = null;
    if (seq === glbLoadSeq) {
      loading.value = false;
      glbMountTracker.loading = false;
      loadProgressPct.value = null;
      loadStatusText.value = "";
    }
  }
}

function setupJoints(root: THREE.Object3D) {
  managedJoints = bindJoints(root, joints.value, managedMeshes, bpToWorld, jointValues, props.blueprint?.parts);
  for (const j of joints.value) if (!j.driven_by) propagateDrivenJoints(j.id);
}

function applyKinematics() {
  if(trial.value)closeTrial();
  contact?.invalidate();
  applyJoints(managedJoints, jointValues, bpToWorld);

  const ex = explodePct.value / 100;
  const useLayered = explodeMode.value === "layered";
  for (const mm of managedMeshes) {
    if ((mm.mesh as THREE.SkinnedMesh).isSkinnedMesh && ex < 1e-4) {
      continue;
    }
    const baseWorldVec = useLayered
      ? mm.layeredExplodeWorld || mm.explodeVec.clone().multiplyScalar(bpToWorld)
      : mm.rawExplodeWorld || mm.explodeVec.clone().multiplyScalar(bpToWorld);
    const offset = baseWorldVec.clone().multiplyScalar(ex);
    if (mm.mesh.parent) {
      const parentQuat = new THREE.Quaternion();
      mm.mesh.parent.getWorldQuaternion(parentQuat);
      offset.applyQuaternion(parentQuat.invert());
    }
    mm.mesh.position.copy(mm.baseLocalPos).add(offset);
  }

  hands.value?.apply(ex>0);
  // Sync adaptive studio lighting (tracks camera orbit + lifts internal fill during explode)
  syncStudioLighting();

  // Exact exploded bounding-box camera framing so the full assembly stays inside the HUD-free canvas band
  if (camera && controls && hasFramedOnce) {
    camera.updateMatrixWorld();
    const offsetFromTarget = camera.position.clone().sub(controls.target);
    const curDist = offsetFromTarget.length();
    if (curDist > 1e-5) {
      const dir = offsetFromTarget.clone().divideScalar(curDist);
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      const hudBase = computeHudSafeBand(false);
      const hudActive = computeHudSafeBand(ex > 1e-4);
      const { baseBox, curBox } = getVisibleBoundsPair(ex);
      if (groundGrid && !curBox.isEmpty()) {
        const floorY = Math.min(modelBox.isEmpty() ? 0 : modelBox.min.y, curBox.min.y);
        groundGrid.position.y = floorY - modelRadius * 0.004;
      }
      const baseFrame = computeBoxFraming(baseBox, dir, right, camUp, hudBase);
      const curFrame = ex > 1e-4 ? computeBoxFraming(curBox, dir, right, camUp, hudActive) : baseFrame;

      const targetScale = ex > 1e-4 ? Math.max(1.0, Math.min(3.4, curFrame.dist / Math.max(baseFrame.dist, 1e-4))) : 1.0;
      const targetOffset = ex > 1e-4 ? curFrame.target.clone().sub(baseFrame.target) : new THREE.Vector3();

      const scaleRatio = targetScale / Math.max(lastExplodeCamScale, 1e-4);
      const deltaTarget = targetOffset.clone().sub(lastExplodeTargetOffset);

      if (Math.abs(scaleRatio - 1) > 1e-4 || deltaTarget.lengthSq() > 1e-10) {
        offsetFromTarget.multiplyScalar(scaleRatio);
        controls.target.add(deltaTarget);
        camera.position.copy(controls.target).add(offsetFromTarget);
        controls.update();
        lastExplodeCamScale = targetScale;
        lastExplodeTargetOffset.copy(targetOffset);
      }
    }
  }

  updateExplodeLeaderLines();
  updateDynamicComMarker();
  requestRender(3);
}

function clearExplodeLeaderLines() {
  if (!explodeLeaderGroup) return;
  while (explodeLeaderGroup.children.length > 0) {
    const ch = explodeLeaderGroup.children[0] as THREE.Line;
    explodeLeaderGroup.remove(ch);
    ch.geometry?.dispose();
    const m = ch.material;
    if (Array.isArray(m)) m.forEach((x) => x.dispose());
    else m?.dispose();
  }
  explodeLeaderGroup.visible = false;
}

/**
 * Render crisp, understated architectural projection guide threads along each exploded layer's
 * exact insertion vector across ALL studio modes (toggleable via Guides button).
 */
function updateExplodeLeaderLines() {
  if (!explodeLeaderGroup) return;
  const ex = explodePct.value / 100;
  const guidesVisible = backdrop.value === "blueprint" || showExplodeGuides.value;
  if (!guidesVisible || ex <= 0.02 || managedMeshes.length === 0) {
    clearExplodeLeaderLines();
    return;
  }
  clearExplodeLeaderLines();

  const isBp = backdrop.value === "blueprint";
  const isPaper = backdrop.value === "paper";
  const lineColor = isBp ? 0xa5ddff : isPaper ? 0x0284c7 : 0x7dd3fc;
  const lineOpacity = isBp ? 0.72 : isPaper ? 0.44 : 0.34;
  const dotColor = isBp ? 0x7dd3fc : isPaper ? 0x0369a1 : 0x38bdf8;
  const dotOpacity = isBp ? 0.9 : 0.62;

  const dashMat = new THREE.LineDashedMaterial({
    color: lineColor,
    transparent: true,
    opacity: lineOpacity,
    dashSize: Math.max(modelRadius * 0.036, 0.0016),
    gapSize: Math.max(modelRadius * 0.026, 0.0012),
    depthWrite: false,
  });
  const endMat = new THREE.MeshBasicMaterial({
    color: dotColor,
    transparent: true,
    opacity: dotOpacity,
    depthWrite: false,
  });
  const dotGeo = new THREE.SphereGeometry(Math.max(modelRadius * 0.0072, 0.0004), 8, 8);

  const useLayered = explodeMode.value === "layered";
  const candidateIndices =
    useLayered && explodeGuideIndices.length > 0
      ? explodeGuideIndices
      : managedMeshes.map((_, idx) => idx);
  const seenParts = new Set<string>();

  modelContainer?.updateMatrixWorld(true);
  for (const idx of candidateIndices) {
    const mm = managedMeshes[idx];
    if (!mm || !mm.mesh.visible) continue;
    const baseWorldVec = useLayered
      ? mm.layeredExplodeWorld || mm.explodeVec.clone().multiplyScalar(bpToWorld)
      : mm.rawExplodeWorld || mm.explodeVec.clone().multiplyScalar(bpToWorld);
    if (baseWorldVec.lengthSq() < 1e-8) continue;
    if (seenParts.has(mm.partId)) continue;
    seenParts.add(mm.partId);

    if (!mm.mesh.geometry.boundingBox) mm.mesh.geometry.computeBoundingBox();
    const localCenter = new THREE.Vector3();
    mm.mesh.geometry.boundingBox?.getCenter(localCenter);
    const curWorld = localCenter.clone().applyMatrix4(mm.mesh.matrixWorld);
    const deltaW = baseWorldVec.clone().multiplyScalar(ex);
    const restWorld = curWorld.clone().sub(deltaW);
    if (restWorld.distanceTo(curWorld) < modelRadius * 0.05) continue;

    const lineGeo = new THREE.BufferGeometry().setFromPoints([restWorld, curWorld]);
    const line = new THREE.Line(lineGeo, dashMat.clone());
    line.computeLineDistances();
    explodeLeaderGroup.add(line);

    const anchorDot = new THREE.Mesh(dotGeo.clone(), endMat.clone());
    anchorDot.position.copy(restWorld);
    explodeLeaderGroup.add(anchorDot);
  }
  dashMat.dispose();
  endMat.dispose();
  dotGeo.dispose();
  explodeLeaderGroup.visible = explodeLeaderGroup.children.length > 0;
}

function applySectionPlane() {
  const active = sectionAxis.value !== "off";
  if (sectionHelper) sectionHelper.visible = active;
  if (!active) {
    uShellClipActive.value = 0;
    if (modelContainer) {
      modelContainer.enabled = false;
      modelContainer.clippingPlanes = [];
      modelContainer.clipShadows = false;
    }
    return;
  }

  const axisIdx = sectionAxis.value === "x" ? 0 : sectionAxis.value === "y" ? 1 : 2;
  const minW = modelBox.isEmpty() ? -0.03 : modelBox.min.getComponent(axisIdx);
  const maxW = modelBox.isEmpty() ? 0.03 : modelBox.max.getComponent(axisIdx);
  const t = (sectionPos.value + 100) / 200;
  const worldCoord = minW + t * (maxW - minW);

  const normal = new THREE.Vector3(
    sectionAxis.value === "x" ? -1 : 0,
    sectionAxis.value === "y" ? -1 : 0,
    sectionAxis.value === "z" ? -1 : 0
  );
  if (sectionFlip.value) normal.negate();

  const planePoint = modelCenter.clone();
  planePoint.setComponent(axisIdx, worldCoord);
  clipPlane.setFromNormalAndCoplanarPoint(normal, planePoint);
  uShellClipPlane.value.set(clipPlane.normal.x, clipPlane.normal.y, clipPlane.normal.z, clipPlane.constant);
  uShellClipActive.value = sectionAxis.value !== "off" && sectionScope.value === "shells" ? 1 : 0;

  if (modelContainer) {
    const clipAll = sectionAxis.value !== "off" && sectionScope.value === "all";
    modelContainer.enabled = clipAll;
    modelContainer.clippingPlanes = clipAll ? [clipPlane] : [];
    modelContainer.clipShadows = clipAll;
  }

  if (sectionHelper) {
    const span = Math.max(modelRadius * 2.4, 0.05);
    sectionHelper.scale.set(span, span, 1);
    sectionHelper.position.copy(planePoint);
    sectionHelper.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  }
}

function applyMaterialState() {
  applySectionPlane();

  const activeClip = sectionAxis.value !== "off";
  const densities = managedMeshes.map((m) => m.texelDensity).filter((v): v is number => v !== null);
  const medianTd = densities.length
    ? [...densities].sort((a, b) => a - b)[Math.floor(densities.length / 2)]
    : 6.5;

  const sess = props.creationOpen ? props.creationSession : null;
  const creationPass = sess && sess.compareMode !== "clay_pbr" ? sess.materialPass : "final";
  const focusedPartLow = sess?.focusedPartId ? sess.focusedPartId.toLowerCase() : "";
  const activeSubObj =
    sess?.activeSubAssemblyId && props.subParts
      ? props.subParts.find((s) => s.id === sess.activeSubAssemblyId) || null
      : null;
  const activeSubPartSet = activeSubObj?.partIds?.length
    ? new Set(activeSubObj.partIds.map((id) => id.toLowerCase()))
    : null;
  const buildUpCutoff = sess && sess.stage === 3 && sess.buildUpPct < 99.5 ? sess.buildUpPct / 100 : 1.01;
  const pulseActive = performance.now() < livePulseUntilMs && livePulsePartIds.size > 0;
  const isCreationBlueprintBlockout = Boolean(props.creationOpen && isBlockoutMode.value);

  for (let mIdx = 0; mIdx < managedMeshes.length; mIdx++) {
    const mm = managedMeshes[mIdx];
    const partLow = mm.partId.toLowerCase();
    const meshLow = (mm.mesh.name || "").toLowerCase();
    const isFocusedLineagePart =
      Boolean(focusedPartLow) && (partLow === focusedPartLow || meshLow === focusedPartLow);
    const isHiddenByBuildUp =
      buildUpCutoff <= 1 && !isFocusedLineagePart && (buildRanks[mIdx] ?? 0) > buildUpCutoff;
    const isHidden = props.hiddenParts.has(mm.partId) || props.hiddenParts.has(mm.mesh.name) || isHiddenByBuildUp;
    mm.mesh.visible = !isHidden;

    const shellLike = isShellLike(mm.role, mm.partId);
    const shouldClip = activeClip && (sectionScope.value === "all" || shellLike);
    const isSelected = (previewId || props.selectedPartId) === mm.partId || isFocusedLineagePart;
    const isGhostedByLineage = Boolean(focusedPartLow) && !isFocusedLineagePart;
    const isGhostedBySub =
      !focusedPartLow &&
      Boolean(activeSubPartSet) &&
      !activeSubPartSet!.has(partLow) &&
      !activeSubPartSet!.has(meshLow);
    const isGhosted = isGhostedByLineage || isGhostedBySub;
    const isPulsed = pulseActive && (livePulsePartIds.has(partLow) || livePulsePartIds.has(meshLow));
    const activeInteractId = draggingJointId.value || hoveredJointId.value;
    const isInteractHighlighted = Boolean(
      activeInteractId &&
        managedJoints.some(
          (mj) =>
            mj.def.id === activeInteractId &&
            (mj.def.part_ids.some((pid) => pid.toLowerCase() === mm.partId.toLowerCase()) ||
              mm.mesh.parent === mj.pivotGroup)
        )
    );
    const isRecLed = /rec_led|record_led/i.test(mm.partId) || /rec_led|record_led/i.test(mm.mesh.name);

    const isBlueprint = backdrop.value === "blueprint" || isCreationBlueprintBlockout;
    const simInd =
      simIndicatorMap.get(partLow) ||
      simIndicatorMap.get(meshLow);
    const simVar =
      simVariantMap.get(partLow) ||
      simVariantMap.get(meshLow);
    const needsOverride =
      isBlueprint ||
      wireframe.value ||
      creationPass !== "final" ||
      isGhosted ||
      isPulsed ||
      shouldClip ||
      (xrayShell.value && shellLike) ||
      (densityHeatmap.value && mm.texelDensity !== null) ||
      Boolean(simInd) ||
      Boolean(simVar) ||
      (!simEngine && isRecLed && recordingActive.value) ||
      isInteractHighlighted ||
      isSelected;

    // Toggle crisp hard-edge CAD technical outline segments for Blueprint & Clay modes
    const pickedEdge = isSelected && creationPass === "final" && !isBlueprint && !isGhosted &&
      !densityHeatmap.value && mm.mesh.geometry.attributes.position.count < 110_000 &&
      !(mm.mesh as THREE.SkinnedMesh).isSkinnedMesh;
    const wantCadEdges = isBlueprint || creationPass === "clay" || pickedEdge;
    if (wantCadEdges) {
      if (!mm.blueprintEdges && mm.mesh.geometry) {
        const edgeGeo = new THREE.EdgesGeometry(mm.mesh.geometry, 24);
        const edgeMat = new THREE.LineBasicMaterial({
          color: isBlueprint ? (shellLike ? 0xc8ebff : 0x67d4ff) : 0x64748b,
          transparent: true,
          opacity: isBlueprint ? (shellLike ? 0.88 : 0.72) : 0.24,
          depthWrite: false,
        });
        const segs = new THREE.LineSegments(edgeGeo, edgeMat);
        segs.name = `bd_bp_edges_${mm.partId}`;
        segs.raycast = () => {};
        segs.renderOrder = 2;
        mm.mesh.add(segs);
        mm.blueprintEdges = segs;
      }
      if (mm.blueprintEdges) {
        mm.blueprintEdges.visible = !isHidden && !isGhosted;
        const em = mm.blueprintEdges.material as THREE.LineBasicMaterial;
        em.color.setHex(pickedEdge ? 0x54b8ff : isBlueprint ? (shellLike ? 0xc8ebff : 0x67d4ff) : 0x64748b);
        em.opacity = pickedEdge ? 0.85 : isBlueprint ? (shellLike ? 0.88 : 0.72) : 0.24;
        em.clippingPlanes = shouldClip ? [clipPlane] : [];
      }
    } else if (mm.blueprintEdges) {
      mm.blueprintEdges.visible = false;
    }

    // Normals pass uses a lightweight shared MeshNormalMaterial cleanly; Clay pass on alpha-cutout foliage preserves leaf silhouettes
    const isCutoutMesh =
      creationPass === "clay" &&
      !isGhosted &&
      mm.originalMaterials.some((m) => {
        const sm = m as THREE.MeshStandardMaterial;
        return Boolean(sm && (sm.alphaMap || sm.alphaTest > 0 || (sm.transparent && sm.map)));
      });
    if (isCutoutMesh) {
      const nextMats = mm.originalMaterials.map((origRaw) => {
        const orig = origRaw as THREE.MeshStandardMaterial;
        if (orig && (orig.alphaMap || orig.alphaTest > 0 || (orig.transparent && orig.map))) {
          let cm = clayCutoutCache.get(orig);
          if (!cm) {
            cm = createAlphaCutoutClayMaterial(orig, props.theme);
            clayCutoutCache.set(orig, cm);
          }
          cm.clippingPlanes = shouldClip ? [clipPlane] : [];
          return cm;
        }
        if (!sharedClayMat) sharedClayMat = createClayOverrideMaterial(props.theme);
        return sharedClayMat;
      });
      mm.mesh.material = nextMats.length > 1 ? nextMats : nextMats[0];
      mm.hasCustomClone = true;
      continue;
    } else if (creationPass === "normals" && !isGhosted) {
      if (!sharedNormalMat) sharedNormalMat = createNormalOverrideMaterial();
      sharedNormalMat.clippingPlanes = shouldClip ? [clipPlane] : [];
      sharedNormalMat.side = shouldClip ? THREE.DoubleSide : THREE.FrontSide;
      mm.mesh.material = sharedNormalMat;
      mm.hasCustomClone = true;
      continue;
    } else if (
      (sharedNormalMat && mm.mesh.material === sharedNormalMat) ||
      (sharedClayMat && mm.mesh.material === sharedClayMat) ||
      (Array.isArray(mm.mesh.material)
        ? mm.mesh.material.some((m) => m === sharedClayMat || m === sharedNormalMat || Array.from(mm.originalMaterials).some((o) => clayCutoutCache.get(o) === m))
        : mm.originalMaterials.some((o) => clayCutoutCache.get(o) === mm.mesh.material))
    ) {
      mm.mesh.material =
        mm.clonedMaterials.length > 0
          ? mm.clonedMaterials.length > 1
            ? mm.clonedMaterials
            : mm.clonedMaterials[0]
          : mm.originalMaterials.length > 1
            ? mm.originalMaterials
            : mm.originalMaterials[0];
    }

    // Fast path: untouched mesh shares its original GLB material with ZERO shader recompile!
    if (!needsOverride && !mm.hasCustomClone) continue;

    if (needsOverride && (!mm.hasCustomClone || mm.clonedMaterials.length === 0)) {
      const freshClones = mm.originalMaterials.map((m) => {
        const cloned = cloneStageMaterial(m);
        return upgradeFurMaterial(cloned, mm.mesh);
      });
      mm.clonedMaterials = freshClones;
      mm.mesh.material = mm.originalMaterials.length > 1 ? freshClones : freshClones[0];
      mm.hasCustomClone = true;
    }

    const wantShellClipMask = shouldClip && sectionScope.value === "shells";
    if (wantShellClipMask) {
      let upgradedAny = false;
      for (let i = 0; i < mm.clonedMaterials.length; i++) {
        const cur = mm.clonedMaterials[i];
        if (!cur) continue;
        if (!(cur as any).isNodeMaterial || !(cur as any).userData?.__bdShellClipMask) {
          const nm = upgradeStandardToNodeMaterial(cur);
          nm.maskNode = positionWorld
            .dot(uShellClipPlane.xyz)
            .add(uShellClipPlane.w)
            .greaterThanEqual(0.0)
            .or(uShellClipActive.lessThan(0.5));
          nm.userData = { ...nm.userData, __bdShellClipMask: true };
          nm.needsUpdate = true;
          mm.clonedMaterials[i] = nm;
          upgradedAny = true;
        }
      }
      if (upgradedAny) {
        mm.mesh.material = mm.clonedMaterials.length > 1 ? mm.clonedMaterials : mm.clonedMaterials[0];
      }
    }

    for (let i = 0; i < mm.clonedMaterials.length; i++) {
      const mat = mm.clonedMaterials[i] as THREE.MeshStandardMaterial;
      const orig = mm.originalMaterials[i] as THREE.MeshStandardMaterial;
      if (!mat) continue;

      const prevWire = mat.wireframe;
      const prevClipLen = mat.clippingPlanes?.length || 0;
      const prevSide = mat.side;
      const prevTrans = mat.transparent;
      const prevHasMap = Boolean(mat.map);

      mat.wireframe = wireframe.value || creationPass === "wireframe";
      mat.clippingPlanes = shouldClip ? [clipPlane] : [];
      mat.clipShadows = shouldClip;
      mat.side = shouldClip ? THREE.DoubleSide : orig.side;

      if (isGhosted) {
        mat.transparent = true;
        mat.opacity = isBlueprint ? 0.16 : 0.14;
        mat.depthWrite = false;
      } else if (isBlueprint) {
        const blockoutVis = isBlockoutMode.value;
        mat.transparent = true;
        mat.opacity = simInd?.active
          ? 0.96
          : blockoutVis
            ? 0.055
            : shellLike
              ? 0.34
              : 0.62;
        mat.depthWrite = Boolean(simInd?.active);
      } else if (xrayShell.value && shellLike) {
        mat.transparent = true;
        mat.opacity = 0.24;
        mat.depthWrite = false;
      } else if (simVar?.opacity !== undefined) {
        mat.transparent = simVar.opacity < 0.99;
        mat.opacity = simVar.opacity;
        mat.depthWrite = simVar.opacity >= 0.99;
      } else {
        mat.transparent = orig.transparent;
        mat.opacity = orig.opacity;
        mat.depthWrite = orig.depthWrite;
      }

      if (densityHeatmap.value && mm.texelDensity !== null) {
        const ratio = mm.texelDensity / Math.max(medianTd, 0.01);
        let hex = 0x34d399;
        if (ratio < 0.6 || ratio > 1.75) hex = 0xfb7185;
        else if (ratio < 0.8 || ratio > 1.35) hex = 0xfbbf24;
        mat.map = null;
        mat.color.setHex(hex);
        mat.emissive.setHex(isSelected ? 0x0ea5e9 : 0x000000);
        mat.emissiveIntensity = isSelected ? 0.45 : 0;
      } else if (isBlueprint) {
        mat.map = null;
        if (simInd && simInd.active && simInd.intensity > 0.01) {
          mat.color.set(simInd.color);
          mat.emissive.set(simInd.color);
          mat.emissiveIntensity = simInd.intensity;
        } else {
          mat.color.setHex(shellLike ? 0x16519e : 0x2a7ee0);
          mat.emissive.setHex(isInteractHighlighted ? 0x38bdf8 : isSelected ? 0x60a5fa : shellLike ? 0x0a2b61 : 0x10438a);
          mat.emissiveIntensity = isInteractHighlighted ? 0.85 : isSelected ? 0.82 : 0.52;
        }
      } else if (creationPass === "clay") {
        mat.map = null;
        mat.roughness = 0.78;
        mat.metalness = 0.04;
        mat.color.setHex(props.theme === "dark" ? 0xcfd7e4 : 0xdce2eb);
        mat.emissive.setHex(isSelected ? 0x38bdf8 : isPulsed ? 0x0ea5e9 : 0x000000);
        mat.emissiveIntensity = isSelected ? 0.36 : isPulsed ? 0.45 : 0;
      } else if (creationPass === "albedo") {
        mat.map = orig.map;
        mat.color.copy(orig.color);
        mat.roughness = 0.98;
        mat.metalness = 0.0;
        mat.emissive.setHex(isSelected ? 0x38bdf8 : 0x000000);
        mat.emissiveIntensity = isSelected ? 0.25 : 0;
      } else if (creationPass === "roughness") {
        mat.map = null;
        const rVal = Math.max(0.08, Math.min(0.95, orig.roughness ?? 0.5));
        mat.color.setRGB(rVal, rVal, rVal);
        mat.roughness = 0.95;
        mat.metalness = 0.0;
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      } else {
        mat.map = orig.map;
        mat.roughness = orig.roughness;
        mat.metalness = orig.metalness;
        mat.color.copy(orig.color);
        if (orig.emissive) mat.emissive.copy(orig.emissive);
        mat.emissiveIntensity = orig.emissiveIntensity ?? 1;
        if (simVar) {
          if (simVar.color) mat.color.set(simVar.color);
          if (simVar.emissive) {
            mat.emissive.set(simVar.emissive);
            mat.emissiveIntensity = simVar.emissive_intensity ?? 0.6;
          }
        }
        if (simInd) {
          if (simInd.active && simInd.intensity > 0.01) {
            mat.color.set(simInd.color);
            mat.emissive.set(simInd.color);
            mat.emissiveIntensity = simInd.intensity;
          } else {
            mat.color.set(simInd.offColor || "#3a1e1c");
            mat.emissive.set("#000000");
            mat.emissiveIntensity = 0.0;
          }
        } else if (!simEngine && isRecLed && recordingActive.value) {
          mat.emissive.setHex(0xff3b30);
          mat.emissiveIntensity = 2.6;
        } else if (isPulsed) {
          mat.emissive.setHex(0x38bdf8);
          mat.emissiveIntensity = 0.52;
        } else if (isInteractHighlighted) {
          mat.emissive.setHex(draggingJointId.value ? 0xfbbf24 : 0x38bdf8);
          mat.emissiveIntensity = draggingJointId.value ? 0.34 : 0.2;
        } else if (isSelected) {
          // Keep the surface legible during inspection. Brighten the design
          // edges rather than painting over its albedo and inscriptions.
          mat.emissive.multiplyScalar(mat.emissiveIntensity).add(new THREE.Color(0x2298ff).multiplyScalar(pickedEdge ? 0.033 : 0.09));
          mat.emissiveIntensity=1;
        }
      }
      // Only trigger WebGPU shader recompile when a program-defining flag actually changed!
      if (
        prevWire !== mat.wireframe ||
        prevClipLen !== (mat.clippingPlanes?.length || 0) ||
        prevSide !== mat.side ||
        prevTrans !== mat.transparent ||
        prevHasMap !== Boolean(mat.map)
      ) {
        mat.needsUpdate = true;
      }
    }
  }
  // Sync section clip planes & heatmap visibility onto mounted live CanvasTexture displays
  for (const d of mountedDisplays) {
    d.mesh.visible = !densityHeatmap.value;
    const prevWire = d.material.wireframe;
    const prevClipLen = d.material.clippingPlanes?.length || 0;
    d.material.wireframe = wireframe.value;
    d.material.clippingPlanes = activeClip ? [clipPlane] : [];
    if (prevWire !== d.material.wireframe || prevClipLen !== (d.material.clippingPlanes?.length || 0)) {
      d.material.needsUpdate = true;
    }
  }
  requestRender(3);
}

function rebuildComGizmo() {
  if (!comGroup) return;
  while (comGroup.children.length > 0) comGroup.remove(comGroup.children[0]);
  comGroup.visible = showComGizmo.value;
  const mb = props.blueprint?.mass_balance;
  if (!mb) return;

  const [x0, x1, z0, z1] = mb.support_xz_bounds;
  const yFloor = (modelBox.isEmpty() ? 0 : modelBox.min.y) + modelRadius * 0.005;

  const pts = [
    new THREE.Vector3(x0 * bpToWorld, yFloor, z0 * bpToWorld),
    new THREE.Vector3(x1 * bpToWorld, yFloor, z0 * bpToWorld),
    new THREE.Vector3(x1 * bpToWorld, yFloor, z1 * bpToWorld),
    new THREE.Vector3(x0 * bpToWorld, yFloor, z1 * bpToWorld),
    new THREE.Vector3(x0 * bpToWorld, yFloor, z0 * bpToWorld),
  ];
  comGroup.add(
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: mb.stable ? 0x34d399 : 0xfb7185 })
    )
  );

  const comSphere = new THREE.Mesh(
    new THREE.SphereGeometry(modelRadius * 0.055, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthTest: false })
  );
  comSphere.name = "com_sphere";
  comSphere.renderOrder = 20;
  comGroup.add(comSphere);

  const plumbLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: 0xfbbf24, depthTest: false })
  );
  plumbLine.name = "com_plumb";
  plumbLine.renderOrder = 19;
  comGroup.add(plumbLine);

  updateDynamicComMarker();
}

function updateDynamicComMarker() {
  if (!comGroup || !props.blueprint?.mass_balance) return;
  const sphere = comGroup.getObjectByName("com_sphere");
  const plumb = comGroup.getObjectByName("com_plumb") as THREE.Line | undefined;
  if (!sphere || !plumb) return;

  const mb = props.blueprint.mass_balance;
  let cx = mb.com_closed[0];
  let cy = mb.com_closed[1];
  let cz = mb.com_closed[2];

  if (mb.worst_open_com && joints.value.length > 0) {
    const j0 = joints.value[0];
    const span = j0.range[1] - j0.range[0] || 1;
    const t = Math.max(0, Math.min(1, ((jointValues[j0.id] ?? j0.range[0]) - j0.range[0]) / span));
    cx = cx + (mb.worst_open_com[0] - cx) * t;
    cy = cy + (mb.worst_open_com[1] - cy) * t;
    cz = cz + (mb.worst_open_com[2] - cz) * t;
  }

  const yFloor = modelBox.isEmpty() ? 0 : modelBox.min.y;
  sphere.position.set(cx * bpToWorld, cy * bpToWorld, cz * bpToWorld);
  const posAttr = plumb.geometry.getAttribute("position") as THREE.BufferAttribute;
  posAttr.setXYZ(0, cx * bpToWorld, cy * bpToWorld, cz * bpToWorld);
  posAttr.setXYZ(1, cx * bpToWorld, yFloor, cz * bpToWorld);
  posAttr.needsUpdate = true;
}

function updateProjectedCallouts() {
  if (!showPins.value || !camera || !stageWrap.value || allCallouts.value.length === 0) {
    if (projectedCallouts.value.length) projectedCallouts.value = [];
    return;
  }
  const w = stageWrap.value.clientWidth;
  const h = stageWrap.value.clientHeight;
  const out: ProjectedCallout[] = [];
  const v = new THREE.Vector3();
  for (const c of allCallouts.value) {
    v.set(c.point[0] * bpToWorld, c.point[1] * bpToWorld, c.point[2] * bpToWorld);
    v.project(camera);
    if (v.z > 1) continue;
    const x = Math.round((v.x * 0.5 + 0.5) * w);
    const y = Math.round((-v.y * 0.5 + 0.5) * h);
    if (x >= 10 && x <= w - 10 && y >= 10 && y <= h - 10) {
      out.push({ ...c, x, y });
    }
  }
  projectedCallouts.value = out;
}

function getJointOwnAnchor(mj: ManagedJoint): {
  center: THREE.Vector3;
  radius: number;
  ownMeshes: THREE.Mesh[];
} {
  mj.pivotGroup.updateWorldMatrix(true, true);
  const childPivotGroups = new Set<THREE.Object3D>();
  for (const other of managedJoints) {
    if (other.def.id !== mj.def.id && other.def.parent_joint) {
      childPivotGroups.add(other.pivotGroup);
    }
  }
  // Collect only direct visible meshes owned by this joint (stop at child joint pivotGroups so
  // L-shaped / nested articulated assemblies never land their hotspot anchor in empty air).
  const allOwnMeshes: THREE.Mesh[] = [];
  const visit = (obj: THREE.Object3D) => {
    if (obj !== mj.pivotGroup && childPivotGroups.has(obj)) return;
    if ((obj as THREE.Mesh).isMesh && obj.visible) {
      allOwnMeshes.push(obj as THREE.Mesh);
    }
    for (const ch of obj.children) visit(ch);
  };
  visit(mj.pivotGroup);

  // Prefer exterior/control meshes over hidden internal shafts when computing the touch anchor
  const exteriorOwn = allOwnMeshes.filter((m) => {
    const mm = managedMeshes.find((x) => x.mesh === m);
    return !mm || mm.role !== "internal";
  });
  const ownMeshes = exteriorOwn.length > 0 ? exteriorOwn : allOwnMeshes;

  const ownBox = new THREE.Box3();
  for (const m of ownMeshes) ownBox.expandByObject(m);

  if (ownBox.isEmpty()) {
    const b = getJointWorldBounds(mj);
    return { center: b.center, radius: b.radius, ownMeshes };
  }

  const center = ownBox.getCenter(new THREE.Vector3());
  const size = ownBox.getSize(new THREE.Vector3());
  const radius = Math.max(size.length() * 0.5, modelRadius * 0.12);

  // If the bounding-box center lies in empty space (e.g. hollow bezel/dial ring or C-bracket),
  // snap deterministically onto the nearest vertex of the joint's own geometry so the hotspot
  // rests on solid material instead of floating in a hole or covering a recessed screen.
  if (camera && ownMeshes.length > 0) {
    const probeRay = new THREE.Raycaster();
    const probeDir = center.clone().sub(camera.position);
    const probeDist = probeDir.length();
    let centerOnOwnSurface = false;
    if (probeDist > 1e-5) {
      probeRay.set(camera.position, probeDir.divideScalar(probeDist));
      const ownHits = probeRay.intersectObjects(ownMeshes, false);
      // Front-face solid check: Three.js Raycaster hits FrontSide triangles only.
      // For a solid part (`start_button`, arm, knob), the ray enters the front face BEFORE `center`
      // (`ownHits[0].distance <= probeDist`). For a hollow ring/frame (`dial_ring`), the ray passes
      // through the empty bore past `center` and only hits the far back wall (`distance > probeDist`)
      // or misses completely, triggering the deterministic rim snap.
      if (ownHits.length > 0 && ownHits[0].distance <= probeDist + radius * 0.04) {
        centerOnOwnSurface = true;
      }
    }
    if (!centerOnOwnSurface) {
      // Bias toward the solid front 1:30-o'clock ring face (outside the inner bore lip and
      // clear of 12-o'clock index pips) so hollow rotary bezels anchor squarely on solid metal.
      const biasRef = center.clone();
      biasRef.x += radius * 0.56;
      biasRef.y += radius * 0.54;
      biasRef.z += radius * 0.35;
      const vTmp = new THREE.Vector3();
      let bestDistSq = Infinity;
      let bestPt: THREE.Vector3 | null = null;
      for (const m of ownMeshes) {
        const pos = m.geometry?.attributes?.position;
        if (!pos || pos.count === 0) continue;
        const step = Math.max(1, Math.floor(pos.count / 240));
        for (let i = 0; i < pos.count; i += step) {
          vTmp.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
          const dSq = vTmp.distanceToSquared(biasRef);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            if (!bestPt) bestPt = vTmp.clone();
            else bestPt.copy(vTmp);
          }
        }
      }
      if (bestPt) center.copy(bestPt);
    }
  }

  return { center, radius, ownMeshes };
}

function updateProjectedHotspots() {
  if (!showHotspots.value || !camera || !stageWrap.value || managedJoints.length === 0) {
    if (projectedHotspots.value.length) projectedHotspots.value = [];
    return;
  }
  const w = stageWrap.value.clientWidth;
  const h = stageWrap.value.clientHeight;
  const out: ProjectedHotspot[] = [];
  const usedIds = new Set<string>();
  const visibleMeshes = managedMeshes.filter((m) => m.mesh.visible).map((m) => m.mesh);
  const raycaster = new THREE.Raycaster();
  const rayDir = new THREE.Vector3();
  for (const mj of managedJoints) {
    // Skip 2nd axis of a stacked dual-bipolar fulcrum (parent hotspot drives both axes) or
    // child joints bound to the exact same primary part as their parent; keep distinct links
    // of articulated chains (e.g. lower arm -> upper arm -> lamp head) individually clickable!
    if (mj.def.parent_joint) {
      const parentDef = joints.value.find((p) => p.id === mj.def.parent_joint) || null;
      const samePart = Boolean(
        parentDef &&
          mj.def.part_ids[0] &&
          parentDef.part_ids.includes(mj.def.part_ids[0]),
      );
      if ((parentDef && isDualBipolarFulcrum(parentDef, mj.def)) || samePart) continue;
    }
    if (mj.def.driven_by?.mode === "gear" && /motor|hour/i.test(mj.def.id)) continue;
    if (usedIds.has(mj.def.id)) continue;
    usedIds.add(mj.def.id);

    const anchor = getJointOwnAnchor(mj);
    // Exact raycast occlusion check so rear-side parts (e.g. back cover / caseback) never bleed through solid chassis
    if (!xrayShell.value) {
      rayDir.copy(anchor.center).sub(camera.position);
      const distToJoint = rayDir.length();
      if (distToJoint > 1e-5) {
        raycaster.set(camera.position, rayDir.divideScalar(distToJoint));
        const hits = raycaster.intersectObjects(visibleMeshes, false);
        if (hits.length > 0) {
          const hitObj = hits[0].object;
          const hitOwn = anchor.ownMeshes.includes(hitObj as THREE.Mesh);
          const hitJoints = findJointsForObject(hitObj);
          const hitSelf = hitOwn || hitJoints.some((hj) => hj.def.id === mj.def.id);
          if (!hitSelf && hits[0].distance < distToJoint - anchor.radius * 0.35) continue;
        }
      }
    }

    const v = anchor.center.clone().project(camera);
    if (v.z > 1 || v.z < -1) continue;
    const x = Math.round((v.x * 0.5 + 0.5) * w);
    const y = Math.round((-v.y * 0.5 + 0.5) * h);
    if (x >= 18 && x <= w - 18 && y >= 58 && y <= h - 68) {
      const child = joints.value.find((c) => isStackedControlChild(mj.def, c)) || null;
      const isFulcrum = Boolean(child && isDualBipolarFulcrum(mj.def, child));
      const cleanFulcrum = mj.def.id.replace(/^tilt_/i, "").replace(/[_-][xy]$/i, "");
      out.push({
        jointId: mj.def.id,
        title: isFulcrum ? (/^dpad$/i.test(cleanFulcrum) ? "D-Pad" : humanizeLabel(cleanFulcrum)) : humanizeLabel(mj.def.id),
        verb: describeJointVerb(mj.def, isFulcrum ? child : null),
        x,
        y,
        isPassthrough: isFulcrum,
      });
    }
  }
  projectedHotspots.value = out;
}

function computeHudSafeBand(forExplode = activeSheet.value === "explode"): {
  safeV: number;
  safeH: number;
  ndcCenterShiftUp: number;
} {
  const el = canvasEl.value;
  const cw = Math.max(el?.clientWidth || window.innerWidth || 1200, 320);
  const ch = Math.max(el?.clientHeight || window.innerHeight || 720, 200);
  const aspect = cw / ch;
  const isCreation = Boolean(props.creationOpen);
  const isShortLandscape = ch <= 460;
  const topHudPx = isCreation
    ? isShortLandscape
      ? 48
      : 68
    : props.pipeline?.active ? 68 : isShortLandscape ? 58 : 42;
  if(!isCreation && !props.compareConcept && (safePanel.side || safePanel.bottom)){
    const top = isShortLandscape ? 54:56;
    const bottom = safePanel.bottom || (isShortLandscape ? 68:100);
    const usableH = Math.max(ch*.27,ch-top-bottom);
    return {
      safeV:usableH/ch*.88,safeH:Math.max(.32,(cw-safePanel.side)/cw*.88),
      ndcCenterShiftUp:(bottom-top)/ch
    };
  }
  const isInlineExplode = forExplode && cw >= 760;
  // Fit the assembly above both control rows, including when the
  // compact details drawer changes the stage height during selection.
  const revisionVisible=!isCreation && !activeSheet.value && !showHotspots.value &&
    !!stageWrap.value?.querySelector(".revision-bar") &&
    !window.matchMedia("(max-height:545px),(max-width:840px) and (max-height:660px)").matches;
  const bottomHudPx = isCreation
    ? isShortLandscape
      ? 116
      : cw <= 760
        ? 132
        : 162
    : forExplode
      ? isInlineExplode
        ? 84
        : 132
      : activeSheet.value && activeSheet.value !== "explode"
        ? 152
        : showHotspots.value
          ? liveSimTelemetry.value.length > 0
            ? 176
            : 142
          : revisionVisible ? (isShortLandscape ? 129 : 147) : isShortLandscape ? 68 : 100;
  const usableH = Math.max(ch * 0.42, ch - topHudPx - bottomHudPx);
  const safeV = (usableH / ch) * (aspect < 0.85 ? 0.88 : 0.94);
  const safeH = props.compareConcept ? 0.64 : aspect < 0.85 ? 0.9 : isCreation ? 0.88 : 0.82;
  const ndcCenterShiftUp = Math.max(0, (bottomHudPx - topHudPx) / ch);
  return { safeV, safeH, ndcCenterShiftUp };
}

function getActiveExplodedBox(ex: number): THREE.Box3 {
  if (ex <= 1e-4 || modelBox.isEmpty()) return modelBox.clone();
  const fullBox = explodeMode.value === "layered" ? explodedLayeredBox : explodedRawBox;
  if (fullBox.isEmpty()) return modelBox.clone();
  return new THREE.Box3(
    modelBox.min.clone().lerp(fullBox.min, ex),
    modelBox.max.clone().lerp(fullBox.max, ex)
  );
}

/**
 * Returns assembled & live-exploded world bounding boxes scoped to ONLY currently visible meshes
 * when the user has isolated a part or Russian-Doll sub-assembly (zero overhead on full assembly!).
 */
function getVisibleBoundsPair(ex: number): { baseBox: THREE.Box3; curBox: THREE.Box3 } {
  if (props.hiddenParts.size === 0 || managedMeshes.length === 0) {
    return { baseBox: modelBox.clone(), curBox: getActiveExplodedBox(ex) };
  }
  const curBox = new THREE.Box3();
  const baseBox = new THREE.Box3();
  const useLayered = explodeMode.value === "layered";
  for (const mm of managedMeshes) {
    if (!mm.mesh.visible) continue;
    mm.mesh.updateWorldMatrix(true, false);
    const liveB = new THREE.Box3().setFromObject(mm.mesh);
    if (liveB.isEmpty()) continue;
    curBox.union(liveB);
    if (ex > 1e-4) {
      const worldOff = (
        useLayered
          ? mm.layeredExplodeWorld || mm.explodeVec.clone().multiplyScalar(bpToWorld)
          : mm.rawExplodeWorld || mm.explodeVec.clone().multiplyScalar(bpToWorld)
      )
        .clone()
        .multiplyScalar(-ex);
      baseBox.union(liveB.clone().translate(worldOff));
    } else {
      baseBox.union(liveB);
    }
  }
  if (curBox.isEmpty()) return { baseBox: modelBox.clone(), curBox: getActiveExplodedBox(ex) };
  return { baseBox: baseBox.isEmpty() ? curBox.clone() : baseBox, curBox };
}

function computeBoxFraming(
  box: THREE.Box3,
  dir: THREE.Vector3,
  right: THREE.Vector3,
  camUp: THREE.Vector3,
  hud: { safeV: number; safeH: number; ndcCenterShiftUp: number }
): { dist: number; target: THREE.Vector3 } {
  const aspect = Math.max(camera?.aspect || 1, 0.35);
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad((camera?.fov || 38) * 0.5));
  const center = !box.isEmpty() ? box.getCenter(new THREE.Vector3()) : modelCenter.clone();
  const size = new THREE.Vector3();
  if (!box.isEmpty()) box.getSize(size);
  else size.setScalar(Math.max(modelRadius * 2, 0.04));
  const boxRadius = Math.max(size.length() * 0.5, 0.002);
  const half = size.multiplyScalar(0.5);
  // Fit the actual projected corners. The highest point and nearest point
  // rarely coincide, especially for a wide assembly in three-quarter view.
  let dist=0;
  for(const x of [-half.x,half.x]) for(const y of [-half.y,half.y]) for(const z of [-half.z,half.z]){
    const corner=new THREE.Vector3(x,y,z);
    const depth=corner.dot(dir);
    dist=Math.max(dist,depth+Math.abs(corner.dot(right))/(tanHalfFov*aspect*hud.safeH),
      depth+Math.abs(corner.dot(camUp))/(tanHalfFov*hud.safeV));
  }
  dist=Math.max(dist,boxRadius*1.2,0.008);
  // Shifting controls.target DOWN along camUp centers the 3D bounding box inside the HUD-free vertical band
  const worldShiftDown = dist * tanHalfFov * hud.ndcCenterShiftUp;
  const target = center.clone().addScaledVector(camUp, -worldShiftDown);
  return { dist, target };
}

/** Fit a sparse assembly without treating its empty corners as geometry.
 * Project the eight bounds of each visible mesh onto the four safe frustum
 * planes. Solve left/right and top/bottom independently for the minimum
 * distance, then center in the remaining slack. Only runs on explicit fits. */
function fitAssembly(box: THREE.Box3, dir: THREE.Vector3, right: THREE.Vector3,
  up: THREE.Vector3, hud: ReturnType<typeof computeHudSafeBand>) {
  const fallback = () => computeBoxFraming(box, dir, right, up, hud);
  if (!camera || (props.creationOpen && !props.project?.presentation?.cameraDirection) || managedMeshes.length < 2) return fallback();
  const center = box.getCenter(new THREE.Vector3());
  const f = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
  const w = f * camera.aspect * hud.safeH;
  const hi = f * (hud.ndcCenterShiftUp + hud.safeV);
  const lo = f * (hud.ndcCenterShiftUp - hud.safeV);
  let left = Infinity, rightmost = -Infinity, bottom = Infinity, top = -Infinity, near = -Infinity;
  const v = new THREE.Vector3();
  for (const {mesh} of managedMeshes) {
    if (!mesh.visible) continue;
    if ("isSkinnedMesh" in mesh || "isInstancedMesh" in mesh) return fallback();
    mesh.updateWorldMatrix(true, false);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    if (!b || b.isEmpty()) continue;
    for (let i = 0; i < 8; ++i) {
      v.set((i & 1 ? b.max : b.min).x, (i & 2 ? b.max : b.min).y, (i & 4 ? b.max : b.min).z)
        .applyMatrix4(mesh.matrixWorld).sub(center);
      const x = v.dot(right), y = v.dot(up), z = v.dot(dir);
      near = Math.max(near, z);
      left = Math.min(left, x - w*z);
      rightmost = Math.max(rightmost, x + w*z);
      top = Math.max(top, y + hi*z);
      bottom = Math.min(bottom, y + lo*z);
    }
  }
  if (!Number.isFinite(near)) return fallback();
  const dist = Math.max((rightmost-left)/(2*w), (top-bottom)/(hi-lo), near+camera.near*2, 0.008);
  const target = center.addScaledVector(right, (rightmost+left)/2)
    .addScaledVector(up, (top + bottom - dist*(hi+lo))/2);
  return { target, dist };
}

function frameWorldBoxPreservingAngle(box: THREE.Box3, assembly = false) {
  if (!camera || !controls || box.isEmpty()) return;
  if (assembly) fittedAspect = camera.aspect;
  camera.updateMatrixWorld();
  const offset = camera.position.clone().sub(controls.target);
  const dir = offset.lengthSq() > 1e-8 ? offset.normalize() : new THREE.Vector3(0.72, 0.42, 0.86).normalize();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const ex = explodePct.value / 100;
  const hud = computeHudSafeBand(ex > 1e-4);
  const size = box.getSize(new THREE.Vector3());
  const boxRadius = Math.max(size.length() * 0.5, 0.002);
  camera.near = Math.max(boxRadius * 0.006, 0.0001);
  camera.far = Math.max(Math.max(modelRadius, boxRadius) * 140, 10);
  camera.updateProjectionMatrix();

  const framed = (assembly ? fitAssembly : computeBoxFraming)(box, dir, right, camUp, hud);
  camera.position.copy(framed.target).addScaledVector(dir, framed.dist * (trial.value ? 1.26 : 1));
  controls.target.copy(framed.target);
  controls.update();
  syncStudioLighting();
  requestRender(6);
}

/**
 * Center & tightly frame all currently visible parts (e.g. an isolated Cartridge Module, Mainboard PCB,
 * single leaf part, or full product when exiting isolation).
 */
function frameVisibleParts() {
  if (!camera || !controls) return;
  applyMaterialState();
  const ex = explodePct.value / 100;
  const { baseBox, curBox } = getVisibleBoundsPair(ex);
  if (curBox.isEmpty()) return;
  camera.updateMatrixWorld();
  const offset = camera.position.clone().sub(controls.target);
  const dir = offset.lengthSq() > 1e-8 ? offset.normalize() : new THREE.Vector3(0.72, 0.42, 0.86).normalize();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const hudBase = computeHudSafeBand(false);
  const hudActive = computeHudSafeBand(ex > 1e-4);
  const baseFrame = computeBoxFraming(baseBox, dir, right, camUp, hudBase);
  const curFrame = ex > 1e-4 ? computeBoxFraming(curBox, dir, right, camUp, hudActive) : baseFrame;
  lastExplodeCamScale = ex > 1e-4 ? Math.max(1.0, Math.min(3.4, curFrame.dist / Math.max(baseFrame.dist, 1e-4))) : 1.0;
  lastExplodeTargetOffset.copy(ex > 1e-4 ? curFrame.target.clone().sub(baseFrame.target) : new THREE.Vector3());
  frameWorldBoxPreservingAngle(curBox, true);
}

/**
 * Smoothly center & zoom onto a single part or sub-assembly while keeping surrounding context visible.
 */
function focusSelected(){
  if(props.selectedPartId) focusPart(props.selectedPartId);
}
function focusPart(partId: string) {
  if (!camera || !controls || !partId) return;
  const box = new THREE.Box3();
  const resolved = resolveSoloKeepIds(props.blueprint?.parts || [], partId);
  const keepLower = new Set(Array.from(resolved.keepIds).map((s) => s.toLowerCase()));
  keepLower.add(partId.toLowerCase());
  const focusMeshes:THREE.Mesh[]=[];
  for (const mm of managedMeshes) {
    if (!mm.mesh.visible) continue;
    if (keepLower.has(mm.partId.toLowerCase()) || keepLower.has(mm.mesh.name.toLowerCase())) {
      focusMeshes.push(mm.mesh);
      mm.mesh.updateWorldMatrix(true, false);
      box.union(new THREE.Box3().setFromObject(mm.mesh));
    }
  }
  if (box.isEmpty()) {
    const bp = (props.blueprint?.parts || []).find((p) => keepLower.has(p.id.toLowerCase()));
    if (bp?.aabb) {
      box.set(
        new THREE.Vector3(bp.aabb.min[0] * bpToWorld, bp.aabb.min[1] * bpToWorld, bp.aabb.min[2] * bpToWorld),
        new THREE.Vector3(bp.aabb.max[0] * bpToWorld, bp.aabb.max[1] * bpToWorld, bp.aabb.max[2] * bpToWorld)
      );
    }
  }
  if (!box.isEmpty()) {
    viewDirty.value=true;
    const angle=camera.position.clone().sub(controls.target).normalize().toArray()
    const next=sightline(managedMeshes.map(m=>m.mesh),focusMeshes,angle)
    glideCamera(()=>{
      if(next!==angle&&camera&&controls){
        camera.position.fromArray(next).add(controls.target)
        camera.lookAt(controls.target)
      }
      frameWorldBoxPreservingAngle(box)
    });
  }
}

/**
 * Aspect-aware smart camera framing: ensures tall watches, boxy appliances, isolated sub-assemblies
 * & exploded views sit cleanly centered between top capsule and bottom bar on desktop and mobile!
 */
/**
 * Exact 1:1 camera match for Jolteon's `frame_aabb(bounds, fill, az, el, aspect)` studio renders:
 * centers target identically (`ndcCenterShiftUp = 0`) and matches vertical FOV & bounding-sphere
 * distance so left path-traced studio renders and right Live WebGPU align to the sub-pixel.
 */
function setStudioMatchCamera(azDeg: number, elDeg: number, fovDeg = 38, fill = 0.88) {
  if (!camera || !controls) return;
  const ex = explodePct.value / 100;
  const { curBox } = getVisibleBoundsPair(ex);
  if (curBox.isEmpty()) return;
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  ).normalize();
  const center = curBox.getCenter(new THREE.Vector3());
  const size = curBox.getSize(new THREE.Vector3());
  const radius = Math.max(size.length() * 0.5, 0.01);
  // Match `object-fit: cover` of 16:9 (1600x900) studio render inside current canvas aspect:
  // when canvas is narrower than 16:9 (e.g. 1440x900 = 1.60), cover fits height 1:1 -> exact fovY!
  // when canvas is wider than 16:9 (ultrawide), cover fits width -> scale tan(fovY/2) by (16/9)/aspect.
  const cw = Math.max(canvasEl.value?.clientWidth || window.innerWidth || 1440, 320);
  const ch = Math.max(canvasEl.value?.clientHeight || window.innerHeight || 900, 200);
  const canvasAspect = cw / ch;
  const imgAspect = 16 / 9;
  const baseHalfFovY = (fovDeg * 0.5 * Math.PI) / 180;
  const effHalfFovY = canvasAspect > imgAspect
    ? Math.atan(Math.tan(baseHalfFovY) * (imgAspect / canvasAspect))
    : baseHalfFovY;
  const dist = radius / (Math.sin(baseHalfFovY) * Math.max(0.15, Math.min(3.0, fill)));
  camera.fov = (effHalfFovY * 2 * 180) / Math.PI;
  camera.near = Math.max(radius * 0.006, 0.0001);
  camera.far = Math.max(Math.max(modelRadius, radius) * 140, 10);
  camera.updateProjectionMatrix();
  camera.position.copy(center).addScaledVector(dir, dist);
  controls.target.copy(center);
  controls.update();
  syncStudioLighting();
  requestRender(6);
}

function setCameraAngles(azDeg: number, elDeg: number, fovDeg?: number, distScale = 1.0) {
  if (!camera || !controls) return;
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  ).normalize();
  const upHint = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(upHint, dir).normalize();
  const camUp = new THREE.Vector3().crossVectors(dir, right).normalize();
  if (fovDeg && Number.isFinite(fovDeg) && fovDeg >= 15 && fovDeg <= 80) {
    camera.fov = fovDeg;
  }
  const ex = explodePct.value / 100;
  const hudBand = computeHudSafeBand(ex > 1e-4);
  const { curBox } = getVisibleBoundsPair(ex);
  const frame = fitAssembly(curBox, dir, right, camUp, hudBand);
  camera.updateProjectionMatrix();
  camera.position.copy(frame.target).addScaledVector(dir, frame.dist * distScale);
  controls.target.copy(frame.target);
  controls.update();
  syncStudioLighting();
  requestRender(6);
}

// A film set includes distant cycloramas, lights and scenery. Fitting its
// full extent hides the subject and puts the viewer outside interior walls.
let usingShotLens = false;
function openingShot(){
  if(props.creationOpen || props.compareConcept || props.hiddenParts.size ||
     trial.value || explodePct.value>0 || !/\/scene\.glb$/.test(props.glbUrl?.split("?")[0]||"")) return;
  const style=props.project?.presentation;
  if(!style?.cameraDirection) return style?.openingShot;
}
function setCameraPreset(preset: CameraPreset) {
  if (!camera || !controls) return;
  activePreset.value = preset;
  const shot = preset==="hero" ? openingShot() : undefined;
  if (shot) {
    settleCamera(controls);
    fittedAspect=camera.aspect;
    const eye=new THREE.Vector3(...shot.eye), target=new THREE.Vector3(...shot.target);
    const dist=eye.distanceTo(target);
    // Widen the lens on narrow screens instead of backing through the set.
    const angle=THREE.MathUtils.degToRad(shot.fov/2);
    const fit=THREE.MathUtils.radToDeg(2*Math.atan(Math.tan(angle)*Math.max(1,(16/9)/camera.aspect)));
    camera.near=Math.max(.00001,Math.min(.002,dist*.001));
    camera.far=Math.max(10,dist+eye.distanceTo(modelCenter)+modelRadius*140);
    usingShotLens=true;
    lastExplodeCamScale=1;
    lastExplodeTargetOffset.set(0,0,0);
    applyCamera(camera,controls,{...shot,fov:Math.min(fit,Math.max(96,shot.fov))});
    camera.updateProjectionMatrix();
    syncStudioLighting();
    requestRender(6);
    return;
  }
  if(usingShotLens){camera.fov=36;camera.updateProjectionMatrix();usingShotLens=false;}
  const dir = new THREE.Vector3();
  const upHint = new THREE.Vector3(0, 1, 0);
  switch (preset) {
    case "front":
      dir.set(0, 0, 1);
      break;
    case "back":
      dir.set(0, 0, -1);
      break;
    case "left":
      dir.set(-1, 0, 0);
      break;
    case "side":
      dir.set(1, 0, 0);
      break;
    case "top":
      dir.set(0, 1, 0.01).normalize();
      upHint.set(0, 0, -1);
      break;
    case "bottom":
      dir.set(0, -1, 0.01).normalize();
      upHint.set(0, 0, 1);
      break;
    case "hero":
    default:
      dir.fromArray(props.project?.presentation?.cameraDirection ?? [0.63, 0.62, 0.95]).normalize();
      break;
  }

  const right = new THREE.Vector3().crossVectors(upHint, dir).normalize();
  const camUp = new THREE.Vector3().crossVectors(dir, right).normalize();
  const ex = explodePct.value / 100;
  const hudBase = computeHudSafeBand(false);
  const hudActive = computeHudSafeBand(ex > 1e-4);
  const { baseBox, curBox } = getVisibleBoundsPair(ex);
  const baseFrame = (ex > 1e-4 ? computeBoxFraming : fitAssembly)(baseBox, dir, right, camUp, hudBase);
  const curFrame = ex > 1e-4 ? computeBoxFraming(curBox, dir, right, camUp, hudActive) : baseFrame;

  const activeSize = curBox.isEmpty() ? new THREE.Vector3(modelRadius * 2, modelRadius * 2, modelRadius * 2) : curBox.getSize(new THREE.Vector3());
  const activeRadius = Math.max(activeSize.length() * 0.5, 0.002);
  camera.near = Math.max(activeRadius * 0.006, 0.0001);
  camera.far = Math.max(Math.max(modelRadius, activeRadius) * 140, 10);
  camera.updateProjectionMatrix();

  lastExplodeCamScale = ex > 1e-4 ? Math.max(1.0, Math.min(3.4, curFrame.dist / Math.max(baseFrame.dist, 1e-4))) : 1.0;
  lastExplodeTargetOffset.copy(ex > 1e-4 ? curFrame.target.clone().sub(baseFrame.target) : new THREE.Vector3());

  camera.position.copy(curFrame.target).addScaledVector(dir, curFrame.dist);
  controls.target.copy(curFrame.target);
  controls.update();
  syncStudioLighting();
  requestRender(6);
}

function syncManagedOriginalMaterials() {
  for (const mm of managedMeshes) {
    if (!mm.hasCustomClone) {
      mm.originalMaterials = Array.isArray(mm.mesh.material) ? [...mm.mesh.material] : [mm.mesh.material];
    }
  }
}

function applySceneLighting(root: THREE.Object3D) {
  if (!renderer || !rendererReady || !scene || !camera || !stageWrap.value) return;
  stagePost?.dispose();
  stagePost = null;
  editorialLighting?.dispose();
  editorialLighting = null;

  const size = modelBox.isEmpty() ? new THREE.Vector3() : modelBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  // Explicit material inspection overrides the auto-sun for large furniture
  // and interiors. Leave all other projects on their normal lighting preset.
  const lighting = props.project?.presentation?.lighting === "soft"
    ? { preset: "studio" as const } : props.blueprint?.lighting;
  const resolved = resolveLightingSpec(lighting, {
    maxDim,
    category: props.blueprint?.category,
  });

  canRelight.value=resolved.preset==="studio" && props.project?.presentation?.lighting!=="soft";
  if (resolved.preset === "studio") {
    studioLightRig?.setVisible(true);
    renderer.toneMapping = props.blueprint?.lighting?.tone_mapping ? toThreeToneMapping(resolved.tone_mapping) : THREE.NeutralToneMapping;
    const shadows=!props.creationOpen && props.project?.presentation?.lighting!=="soft" && managedMeshes.length<1400 && !!studioLightRig;
    if(studioLightRig){
      const k=studioLightRig.key
      k.castShadow=shadows
      if(shadows){
        k.shadow.mapSize.setScalar(window.innerWidth<=740?1024:2048)
        k.shadow.bias=-0.00012
        k.shadow.normalBias=modelRadius*.00087
        k.shadow.radius=2.6
        k.shadow.intensity=.76
        k.shadow.needsUpdate=true
      }
    }
    renderer.shadowMap.enabled=shadows
    renderer.shadowMap.type=THREE.PCFShadowMap
    if(props.project?.presentation?.lighting==="soft"){
      if (!envTexture) envTexture = createStudioLightTentEnv(renderer);
      scene.environment = envTexture;
    }else scene.environment=contrastEnv(renderer);
    prepareShadowReceivers(root, shadows);
    syncManagedOriginalMaterials();
    syncStudioLighting();
    return;
  }

  if(studioLightRig)studioLightRig.key.castShadow=false
  studioLightRig?.setVisible(false);
  prepareShadowReceivers(root, resolved.sun.enabled);
  editorialLighting = createEditorialLightingRig(scene, renderer, resolved, modelBox, bpToWorld, () => requestRender(3));
  syncManagedOriginalMaterials();

  const w = Math.max(stageWrap.value.clientWidth, 1);
  const h = Math.max(stageWrap.value.clientHeight, 1);
  const allowPost = !isBlockoutMode.value && window.innerWidth >= 768;
  // In the interactive workbench the automatic sun preset can wash out a
  // dark surface enough to hide the gap between moving parts. Keep authored
  // lighting (including explicitly enabled bloom) and contact AO intact.
  const viewportPost = props.blueprint?.lighting ? resolved.post : { ...resolved.post, bloom: false };
  stagePost = createStagePostPipeline(renderer, scene, camera, viewportPost, w, h, { allowPost });
  syncStudioLighting();
}

function syncStudioLighting() {
  if (!studioLightRig || !camera || !controls || !renderer || !scene) return;
  const custom=!props.creationOpen && canRelight.value && lightingMode.value==="studio" && localLamp.value
  scene.environmentRotation.y=custom?custom.angle*Math.PI/180:0
  contact?.direction(custom?toDirection(custom):undefined)
  if (editorialLighting) {
    const baseExp = editorialLighting.spec.exposure;
    const brightBoost = lightingMode.value === "bright" ? 1.16 : 1.0;
    const paperAdjust = backdrop.value === "paper" ? 0.96 : 1.0;
    renderer.toneMappingExposure = baseExp * brightBoost * paperAdjust;
    scene.environmentIntensity = editorialLighting.spec.environment.intensity * brightBoost;
    return;
  }
  const { exposure, envIntensity } = studioLightRig.updateForCamera(
    camera,
    controls.target,
    lightingMode.value,
    explodePct.value / 100,
    backdrop.value === "paper"
  );
  // The rig resets these intensities on each update. For material inspection
  // use the broad light tent instead of several strong point-like highlights.
  if (props.project?.presentation?.lighting === "soft") {
    studioLightRig.key.intensity *= 0.45;
    studioLightRig.rim.intensity *= 0.27;
    studioLightRig.fill.intensity *= 0.55;
    studioLightRig.under.intensity *= 0.5;
    studioLightRig.hemi.intensity *= 1.15;
    renderer.toneMappingExposure = exposure * 0.80;
    scene.environmentIntensity = envIntensity * 0.38;
    return;
  }
  if(lightingMode.value==="studio"){
    const {key,rim,hemi,under,fill}=studioLightRig;
    const sun=props.blueprint?.lighting?.sun;
    const [x,y,z]=custom?toDirection(custom):sun?.dir||[-.77,1.27,.54];
    key.position.set(x,y,z).multiplyScalar(4).add(controls.target);
    rim.position.set(.66,.88,-1).applyAxisAngle(new THREE.Vector3(0,1,0),scene.environmentRotation.y).multiplyScalar(4).add(controls.target);
    key.color.set(sun?.color||0xffefd9);rim.color.setHex(backdrop.value==="paper"?0xb3d9ff:0x7bbcff);
    key.intensity=2.06;
    rim.intensity=1.92;
    hemi.intensity=.64+explodePct.value*.003;
    fill.intensity*=.27;
    under.intensity*=.59;
    renderer.toneMappingExposure=props.blueprint?.lighting?.exposure||1.04;
    scene.environmentIntensity=backdrop.value==="paper"?.96:.88;
    locateKeyShadow(studioLightRig)
    return;
  }
  renderer.toneMappingExposure = exposure;
  scene.environmentIntensity = envIntensity;
  locateKeyShadow(studioLightRig)
}

// Anchor the shadow frustum to the assembly. Targeting the selected part
// instead would shift the texel grid with every zoom or pan.
function locateKeyShadow(rig:ReturnType<typeof createStudioLightRig>){
  const key=rig.key
  if(!key.castShadow)return
  const r=modelRadius*(1.025+explodePct.value*.015)
  const v=key.position.clone().sub(key.target.position).normalize()
  key.position.copy(modelCenter).addScaledVector(v,r*3)
  key.target.position.copy(modelCenter)
  key.target.updateMatrixWorld(true)
  const cam=key.shadow.camera
  cam.left=cam.bottom=-r
  cam.right=cam.top=r
  cam.near=r;cam.far=5*r
  cam.updateProjectionMatrix()
}

function focusPoint(ptBp: [number, number, number]) {
  if (!camera || !controls) return;
  const target = new THREE.Vector3(ptBp[0] * bpToWorld, ptBp[1] * bpToWorld, ptBp[2] * bpToWorld);
  const dir = camera.position.clone().sub(controls.target).normalize();
  const dist = Math.max(modelRadius * 1.75, 0.04);
  controls.target.copy(target);
  camera.position.copy(target).add(dir.multiplyScalar(dist));
  controls.update();
  requestRender(6);
}

function projectWorldToScreen(pt: THREE.Vector3): THREE.Vector2 {
  if (!camera || !canvasEl.value) return new THREE.Vector2(0, 0);
  const rect = canvasEl.value.getBoundingClientRect();
  const v = pt.clone().project(camera);
  return new THREE.Vector2(((v.x + 1) * 0.5) * rect.width, ((-v.y + 1) * 0.5) * rect.height);
}

function raycastVisibleMeshes(clientX: number, clientY: number) {
  if (!canvasEl.value || !camera) return [];
  const rect = canvasEl.value.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const visibleMeshes = managedMeshes.filter((m) => m.mesh.visible).map((m) => m.mesh);
  return raycaster.intersectObjects(visibleMeshes, false);
}

function onLostPointer(e:PointerEvent) {
  gesture.end(e);
  if(activeDrag && activeDrag.pointerId===e.pointerId) onPointerUp(e);
}
function onPointerDown(e: PointerEvent) {
  if(!gesture.begin(e))return;
  pointerDownPos.x = e.clientX;
  pointerDownPos.y = e.clientY;
  // Pause Guided Tour / Recorded Replay cleanly on any user interaction with the 3D stage
  if (replaying.value) stopReplay(false);
  if (props.creationOpen && props.creationSession?.followLive && props.pipeline?.active) {
    props.creationSession.followLive = false;
  }
  if(panMode.value || (!props.creationOpen && !showHotspots.value && !focusedDisplayId.value))return;
  if (e.button !== 0 || measuring.value || pinMode.value || Boolean(props.isolatedLabel) || !canvasEl.value || !camera) return;

  const hits = raycastVisibleMeshes(e.clientX, e.clientY);
  if (hits.length === 0) return;

  const hit = hits[0];
  motion.stop(false);
  let matched = findJointsForObject(hit.object);
  // Generous circular well hit-catch for narrow cross D-pads / 2-axis fulcrums so clicking slightly
  // in the diagonal corner or arm edge never slips onto the housing and spins the camera!
  if (matched.length === 0) {
    for (const mj of managedJoints) {
      if (mj.def.parent_joint) continue;
      const child = managedJoints.find((c) => c.def.parent_joint === mj.def.id) || null;
      if (!child || !isDualBipolarFulcrum(mj.def, child.def)) continue;
      const fg = computeDualFulcrumGeometry(mj, child);
      const delta = hit.point.clone().sub(fg.bounds.pivot);
      const normalDist = Math.abs(delta.dot(fg.pressNormal));
      const p1 = delta.dot(fg.pressDir1);
      const p2 = delta.dot(fg.pressDir2);
      const planarDist = Math.hypot(p1, p2);
      const catchRadius = Math.max(fg.armR1, fg.armR2) * 1.95;
      if (planarDist <= catchRadius && normalDist <= catchRadius * 0.7) {
        matched = [mj, child];
        break;
      }
    }
  }
  if (matched.length === 0) return;

  const primary = matched[0];
  const stackedChild =
    matched.length > 1
      ? matched[1]
      : managedJoints.find((m) => isStackedControlChild(primary.def, m.def)) || null;

  const rect = canvasEl.value.getBoundingClientRect();
  const localX = e.clientX - rect.left;
  const localY = e.clientY - rect.top;

  const bounds = getJointWorldBounds(primary);
  const pivotScreen = projectWorldToScreen(bounds.pivot);
  const centerScreen = projectWorldToScreen(bounds.center);
  const axisTipScreen = projectWorldToScreen(bounds.center.clone().addScaledVector(bounds.axis, bounds.radius * 0.6));
  const slideAxisScreen = axisTipScreen.clone().sub(centerScreen);
  if (slideAxisScreen.lengthSq() < 1e-4) slideAxisScreen.set(1, 0);
  else slideAxisScreen.normalize();

  // Compute screen tangent vector for hinges/rockers/pop-pivots
  const rVec = bounds.center.clone().sub(bounds.pivot);
  const worldTangent = new THREE.Vector3().crossVectors(bounds.axis, rVec);
  if (worldTangent.lengthSq() < 1e-8) {
    const up = Math.abs(bounds.axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    worldTangent.crossVectors(bounds.axis, up);
  }
  worldTangent.normalize();
  const tangTipScreen = projectWorldToScreen(bounds.center.clone().addScaledVector(worldTangent, bounds.radius * 0.6));
  const tangentScreen = tangTipScreen.clone().sub(centerScreen);
  if (tangentScreen.lengthSq() < 1e-4) tangentScreen.set(0, -1);
  else tangentScreen.normalize();

  const camToPivot = bounds.pivot.clone().sub(camera.position).normalize();
  const axisFacingCam = bounds.axis.dot(camToPivot);
  const useCircularAngle = Math.abs(axisFacingCam) > 0.42;
  const spinSign = axisFacingCam >= 0 ? 1 : -1;

  playingDemo.value = false;
  smoothJointTargets.delete(primary.def.id);
  spinInertia.delete(primary.def.id);
  if (stackedChild) {
    smoothJointTargets.delete(stackedChild.def.id);
    spinInertia.delete(stackedChild.def.id);
  }

  const isFulcrum = Boolean(stackedChild && isDualBipolarFulcrum(primary.def, stackedChild.def));
  const isMomentaryPush = Boolean(!stackedChild && isMomentaryJoint(primary.def) && !isBipolarMomentary(primary.def));
  let dualFulcrum: DualFulcrumDrag | undefined;
  let initialHitU1 = 0;
  let initialHitU2 = 0;

  if (isFulcrum && stackedChild) {
    const fg = computeDualFulcrumGeometry(primary, stackedChild);
    const screenArm1 = projectWorldToScreen(fg.bounds.pivot.clone().addScaledVector(fg.pressDir1, fg.armR1)).sub(pivotScreen);
    const screenArm2 = projectWorldToScreen(fg.bounds.pivot.clone().addScaledVector(fg.pressDir2, fg.armR2)).sub(pivotScreen);
    dualFulcrum = {
      pressDir1: fg.pressDir1,
      pressDir2: fg.pressDir2,
      armR1: fg.armR1,
      armR2: fg.armR2,
      screenArm1,
      screenArm2,
      lastDirKey: "0,0",
    };
    const hitArm = hit.point.clone().sub(fg.bounds.pivot);
    initialHitU1 = hitArm.dot(fg.pressDir1) / fg.armR1;
    initialHitU2 = hitArm.dot(fg.pressDir2) / fg.armR2;
  }

  activeDrag = {
    pointerId: e.pointerId,
    primary,
    stackedChild,
    active: primary,
    disambiguated: !stackedChild || isFulcrum,
    dualFulcrum,
    momentaryPressDownMs: isMomentaryPush ? performance.now() : undefined,
    startX: localX,
    startY: localY,
    lastX: localX,
    lastY: localY,
    movedPx: 0,
    startVal: jointValues[primary.def.id] ?? primary.def.range[0] ?? 0,
    pivotScreen,
    slideAxisScreen,
    tangentScreen,
    lastAngleRad: Math.atan2(localY - pivotScreen.y, localX - pivotScreen.x),
    useCircularAngle,
    spinSign,
    lastMoveMs: performance.now(),
    recentVelDegPerSec: 0,
  };

  if(!stackedChild&&motion.reading?.mechanism.jointId===primary.def.id&&motionReady()){
    const [lo,hi]=primary.def.range;
    const start=activeDrag.startVal;
    const offset=hit.point.clone().sub(bounds.pivot);
    const parentScale=primary.pivotGroup.parent?.getWorldScale(new THREE.Vector3()).x??1;
    // Project the actual point picked, not the middle of the bounding box.
    activeDrag.handle=Array.from({length:49},(_,i)=>{
      const value=lo+(hi-lo)*i/48;
      const pt=primary.def.kind==="slide"?
        hit.point.clone().addScaledVector(bounds.axis,(value-start)*bpToWorld*parentScale):
        offset.clone().applyAxisAngle(bounds.axis,(value-start)*Math.PI/180).add(bounds.pivot);
      const point=projectWorldToScreen(pt);
      return {value,x:point.x,y:point.y};
    });
  }
  // Lock OrbitControls during interactive part drag so camera doesn't fight the mechanism!
  if (controls) controls.enabled = false;
  try {
    canvasEl.value.setPointerCapture(e.pointerId);
  } catch {}
  draggingJointId.value = primary.def.id;
  hoveredJointId.value = primary.def.id;
  if (dualFulcrum) {
    // Engage the clicked D-pad arm immediately on press (Left / Right / Up / Down / Diagonal)!
    applyDualFulcrumRaw(activeDrag, initialHitU1, initialHitU2);
  } else if (isMomentaryPush) {
    // Depress tactile push-buttons immediately on pointerdown so BOTH quick taps AND press-and-hold work!
    activePulses.delete(primary.def.id);
    jointValues[primary.def.id] = primary.def.range[1];
    propagateDrivenJoints(primary.def.id);
    tactileAudio.playSwitchClick(/key|rec|play|stop|press_[ab]/i.test(primary.def.id));
    fireTransportReactions(primary.def);
    applyKinematics();
    if (simEngine) stepMechatronicsSim(0.016, true);
    requestRender(6);
  }
  refreshInteractGizmo();
  applyMaterialState();
}

function onPointerMove(e: PointerEvent) {
  gesture.move(e);
  if(e.buttons && !activeDrag && !flight && !props.creationOpen && !focusedDisplayId.value &&
    Math.hypot(e.clientX-pointerDownPos.x,e.clientY-pointerDownPos.y)>4) cancelNavigation();
  if (!canvasEl.value || !camera) return;
  const rect = canvasEl.value.getBoundingClientRect();
  const localX = e.clientX - rect.left;
  const localY = e.clientY - rect.top;

  // 1. Active direct manipulation drag
  if (activeDrag && e.pointerId === activeDrag.pointerId) {
    const dx = localX - activeDrag.lastX;
    const dy = localY - activeDrag.lastY;
    activeDrag.lastX = localX;
    activeDrag.lastY = localY;
    activeDrag.movedPx = Math.hypot(localX - activeDrag.startX, localY - activeDrag.startY);

    // 1a. Momentary tactile push-button stays solidly depressed while held (ignore tiny pointer jitter!)
    if (activeDrag.momentaryPressDownMs != null) {
      return;
    }

    // 1a. Continuous 2D rolling/sliding across a 2-axis bipolar fulcrum (D-pad / thumbstick)!
    if (activeDrag.dualFulcrum && activeDrag.stackedChild) {
      if (activeDrag.movedPx < 5) return;
      const df = activeDrag.dualFulcrum;
      const px = localX - activeDrag.pivotScreen.x;
      const py = localY - activeDrag.pivotScreen.y;
      const v1 = df.screenArm1;
      const v2 = df.screenArm2;
      const det = v1.x * v2.y - v1.y * v2.x;
      let u1 = 0;
      let u2 = 0;
      if (Math.abs(det) > 2.0) {
        u1 = (px * v2.y - py * v2.x) / det;
        u2 = (v1.x * py - v1.y * px) / det;
      } else {
        const l1 = Math.max(v1.length(), 14);
        const l2 = Math.max(v2.length(), 14);
        u1 = (px * v1.x + py * v1.y) / (l1 * l1);
        u2 = (px * v2.x + py * v2.y) / (l2 * l2);
      }
      applyDualFulcrumRaw(activeDrag, u1, u2);
      return;
    }

    if (activeDrag.movedPx < 4) return;

    // Multi-DOF auto-disambiguation (e.g. Watch Crown: pull along stem vs twist perpendicular!)
    if (!activeDrag.disambiguated && activeDrag.stackedChild && activeDrag.movedPx >= 7) {
      const dragDir = new THREE.Vector2(localX - activeDrag.startX, localY - activeDrag.startY).normalize();
      const alongSlide = Math.abs(dragDir.dot(activeDrag.slideAxisScreen));
      if (alongSlide < 0.58) {
        activeDrag.active = activeDrag.stackedChild;
        activeDrag.startVal = jointValues[activeDrag.stackedChild.def.id] ?? activeDrag.stackedChild.def.range[0] ?? 0;
        // Recompute screen tangent for the newly activated child joint
        const cBounds = getJointWorldBounds(activeDrag.stackedChild);
        const cCenterScr = projectWorldToScreen(cBounds.center);
        const cRVec = cBounds.center.clone().sub(cBounds.pivot);
        const cTangW = new THREE.Vector3().crossVectors(cBounds.axis, cRVec);
        if (cTangW.lengthSq() < 1e-8) {
          const up = Math.abs(cBounds.axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
          cTangW.crossVectors(cBounds.axis, up);
        }
        cTangW.normalize();
        const cTangTip = projectWorldToScreen(cBounds.center.clone().addScaledVector(cTangW, cBounds.radius * 0.6));
        const cTangScr = cTangTip.sub(cCenterScr);
        if (cTangScr.lengthSq() >= 1e-4) activeDrag.tangentScreen.copy(cTangScr.normalize());
        draggingJointId.value = activeDrag.stackedChild.def.id;
        hoveredJointId.value = activeDrag.stackedChild.def.id;
        refreshInteractGizmo();
        applyMaterialState();
      }
      activeDrag.disambiguated = true;
    }

    const mj = activeDrag.active;
    const j = mj.def;
    const [lo, hi] = j.range;
    const minV = Math.min(lo, hi);
    const maxV = Math.max(lo, hi);
    const span = hi - lo || 1;
    const kind = (j.kind || "hinge").toLowerCase();
    const curVal = jointValues[j.id] ?? lo;
    const nowMs = performance.now();
    const dtSec = Math.max(0.004, (nowMs - activeDrag.lastMoveMs) / 1000);
    activeDrag.lastMoveMs = nowMs;

    let nextVal = curVal;
    const hand=activeDrag.handle&&followHandle(activeDrag.handle,localX,localY,curVal);
    if(hand!=null)nextVal=hand;
    else if (kind === "slide") {
      const proj = dx * activeDrag.slideAxisScreen.x + dy * activeDrag.slideAxisScreen.y;
      const dragRangePx = Math.max(70, Math.min(200, Math.abs(span) * 8));
      nextVal = Math.max(minV, Math.min(maxV, curVal + (proj / dragRangePx) * span));
    } else if (kind === "hinge" || kind === "pop_pivot" || kind === "bayonet") {
      const proj = dx * activeDrag.tangentScreen.x + dy * activeDrag.tangentScreen.y;
      const dragRangePx = isBipolarMomentary(j) ? 55 : 140;
      nextVal = Math.max(minV, Math.min(maxV, curVal + (proj / dragRangePx) * Math.abs(span)));
    } else {
      // spin / screw / oscillate
      let deltaDeg = 0;
      if (activeDrag.useCircularAngle && !activeDrag.stackedChild) {
        const angle = Math.atan2(localY - activeDrag.pivotScreen.y, localX - activeDrag.pivotScreen.x);
        let dRad = angle - activeDrag.lastAngleRad;
        if (dRad > Math.PI) dRad -= Math.PI * 2;
        if (dRad < -Math.PI) dRad += Math.PI * 2;
        activeDrag.lastAngleRad = angle;
        deltaDeg = THREE.MathUtils.radToDeg(dRad) * activeDrag.spinSign;
      } else {
        // Sideways axis (e.g. Watch Crown): roll perpendicular to stem!
        const perpX = -activeDrag.slideAxisScreen.y;
        const perpY = activeDrag.slideAxisScreen.x;
        const proj = dx * perpX + dy * perpY;
        deltaDeg = proj * 2.2;
      }
      activeDrag.recentVelDegPerSec = activeDrag.recentVelDegPerSec * 0.4 + (deltaDeg / dtSec) * 0.6;
      if (freeSpin(j)) {
        nextVal = spinValue(curVal + deltaDeg,minV);
      } else {
        nextVal = Math.max(minV, Math.min(maxV, curVal + deltaDeg));
      }
    }

      if (nextVal !== curVal) {
      jointValues[j.id] = nextVal;
      propagateDrivenJoints(j.id);
      maybePlayStepTick(j, nextVal);
      if (liveAudioEngine && soundEnabled.value && /tape_reel|reel/i.test(j.id)) {
        liveAudioEngine.scrubPulse(activeDrag.recentVelDegPerSec, Number(simEngine?.vars?.timecode_s ?? 0));
      }
      applyKinematics();
      refreshInteractGizmo();
    }
    return;
  }

  // 2. Hover affordance detection (desktop mouse only, throttled to ~30Hz)
  if(!props.creationOpen && !showHotspots.value && !focusedDisplayId.value)return;
  if (e.pointerType === "touch" || measuring.value || pinMode.value || !modelContainer) return;
  if (props.isolatedLabel) {
    hoverJointById(null);
    return;
  }
  const now = performance.now();
  if (now - lastHoverCheckMs < 32) return;
  lastHoverCheckMs = now;

  const hits = raycastVisibleMeshes(e.clientX, e.clientY);
  if (hits.length > 0) {
    let matched = findJointsForObject(hits[0].object);
    if (matched.length === 0) {
      for (const mj of managedJoints) {
        if (mj.def.parent_joint) continue;
        const child = managedJoints.find((c) => c.def.parent_joint === mj.def.id) || null;
        if (!child || !isDualBipolarFulcrum(mj.def, child.def)) continue;
        const fg = computeDualFulcrumGeometry(mj, child);
        const delta = hits[0].point.clone().sub(fg.bounds.pivot);
        const normalDist = Math.abs(delta.dot(fg.pressNormal));
        const planarDist = Math.hypot(delta.dot(fg.pressDir1), delta.dot(fg.pressDir2));
        const catchRadius = Math.max(fg.armR1, fg.armR2) * 1.95;
        if (planarDist <= catchRadius && normalDist <= catchRadius * 0.7) {
          matched = [mj, child];
          break;
        }
      }
    }
    hoverJointById(matched.length > 0 ? matched[0].def.id : null);
  } else {
    hoverJointById(null);
  }
}

function onPointerLeave() {
  if (!activeDrag) hoverJointById(null);
}

function onPointerUp(e: PointerEvent) {
  const tap=gesture.end(e);
  if (!canvasEl.value || !camera || !modelContainer) return;

  // Complete active direct 3D interaction gesture
  if (activeDrag && e.pointerId === activeDrag.pointerId) {
    const drag = activeDrag;
    activeDrag = null;
    draggingJointId.value = null;
    if (controls) controls.enabled = true;
    try {
      canvasEl.value.releasePointerCapture(e.pointerId);
    } catch {}

    const j = drag.active.def;
    if(drag.handle&&e.type!=="pointerup"){
      jointValues[j.id]=drag.startVal;
      applyKinematics();refreshInteractGizmo();applyMaterialState();requestRender(2);
      return;
    }
    if (!tap) drag.movedPx=Math.max(6,drag.movedPx);
    if (drag.momentaryPressDownMs != null) {
      // Smooth spring-return momentary push-button back to rest after click or hold (never double-fires!)
      smoothJointTargets.set(j.id, { target: j.range[0] ?? 0, snapSound: false });
      if (drag.movedPx < 6) {
        emit("select-part", j.part_ids[0] || j.id);
      }
      requestRender(8);
    } else if (drag.dualFulcrum && drag.stackedChild) {
      // Smooth spring-return BOTH orthogonal fulcrum axes cleanly back to center (never override with fake UP tap!)
      smoothJointTargets.set(drag.primary.def.id, { target: 0, snapSound: false });
      smoothJointTargets.set(drag.stackedChild.def.id, { target: 0, snapSound: false });
      if (drag.movedPx < 6) {
        emit("select-part", drag.primary.def.part_ids[0] || drag.primary.def.id);
      }
      requestRender(8);
    } else if (drag.movedPx < 6) {
      // If user tapped directly onto a capacitive live display mounted on a hinged part (e.g. tilting camera LCD),
      // execute touchscreen interaction (Touch-to-Focus / Gallery) instead of swinging the hinge!
      if (!tryHandleDisplayTouch(e.clientX, e.clientY)) {
        tapJointById(j.id);
        emit("select-part", j.part_ids[0] || j.id);
      }
    } else {
      if(e.type==="pointerup"&&Math.abs((jointValues[j.id]??0)-drag.startVal)>.0001&&
          motion.release(j.id,jointValues[j.id]??0,true)){
        refreshInteractGizmo();applyMaterialState();return;
      }
      // Clean DRAG release: spring-return bipolar rockers, magnetic detent snap, or turntable flick inertia!
      if (isBipolarMomentary(j)) {
        smoothJointTargets.set(j.id, { target: 0, snapSound: false });
      } else if (j.kind === "spin" && Math.abs(j.range[1] - j.range[0]) >= 359 && Math.abs(drag.recentVelDegPerSec) > 45) {
        spinInertia.set(j.id, { velDegPerSec: Math.max(-720, Math.min(720, drag.recentVelDegPerSec)) });
      } else if (j.kind === "slide" || j.kind === "hinge" || j.kind === "bayonet") {
        const [lo, hi] = j.range;
        const cur = jointValues[j.id] ?? lo;
        const span = Math.abs(hi - lo) || 1;
        if (Math.abs(cur - lo) / span < 0.1) {
          smoothJointTargets.set(j.id, { target: lo, snapSound: true });
        } else if (Math.abs(cur - hi) / span < 0.1) {
          smoothJointTargets.set(j.id, { target: hi, snapSound: true });
        }
      }
      requestRender(6);
    }
    refreshInteractGizmo();
    applyMaterialState();
    return;
  }

  if (!tap || panMode.value || Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 5) return;

  // Direct capacitive tap on non-joint live displays (e.g. TP-7 OLED or top OLED)!
  if ((showHotspots.value || props.creationOpen || focusedDisplayId.value) && !pinMode.value && !measuring.value && tryHandleDisplayTouch(e.clientX, e.clientY)) return;

  // Tapping the canvas dismisses stacked popovers cleanly (keep inline Explode bar open while inspecting parts!)
  if (cameraMenuOpen.value) cameraMenuOpen.value = false;
  if (timelineOpen.value) timelineOpen.value = false;
  if (activeSheet.value && activeSheet.value !== "explode" && !pinMode.value) activeSheet.value = null;

  const hits = raycastVisibleMeshes(e.clientX, e.clientY);
  if (hits.length === 0) {
    hoverJointById(null);
    if (!pinMode.value) emit("select-part", null);
    return;
  }

  const hit = hits[0];
  if(measuring.value){
    marks.value = marks.value.length===1?[marks.value[0],hit.point.clone()]:[hit.point.clone()];
    return;
  }
  const mm = managedMeshes.find((m) => m.mesh === hit.object);
  const partId = mm?.partId || hit.object.name || "unknown";
  hoverJointById(null);

  if (pinMode.value) {
    const p = hit.point;
    const inv = 1 / (bpToWorld || 1);
    const n = hit.face
      ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
      : new THREE.Vector3(0, 1, 0);
    pendingPin.value = {
      part: partId,
      point: [p.x * inv, p.y * inv, p.z * inv],
      normal: [n.x, n.y, n.z],
    };
  } else {
    const nowClick = performance.now();
    if (lastPartClickId === partId && nowClick - lastPartClickMs < 360) {
      lastPartClickId = "";
      lastPartClickMs = 0;
      if(props.creationOpen)emit("isolate-part",partId);
      else { emit("select-part",partId); focusPart(partId); }
    } else {
      lastPartClickId = partId;
      lastPartClickMs = nowClick;
      emit("select-part", partId);
    }
  }
}

function animate() {
  if (document.hidden || props.sceneCovered) {
    rafActive = false;
    return;
  }

  const now = performance.now();
  const dt = Math.min((now - lastFrameTime) / 1000, 0.1);
  lastFrameTime = now;

  let kinematicsDirty = false;
  if(!props.sceneCovered)hands.value?.tick(dt);

  // 0. Smooth 1-click Explode / Collapse animation
  if (explodeTween) {
    const u = Math.min(1, (now - explodeTween.startMs) / Math.max(explodeTween.durationMs, 1));
    const eased = 1 - Math.pow(1 - u, 3);
    const nextVal = explodeTween.from + (explodeTween.to - explodeTween.from) * eased;
    explodePct.value = u >= 1 ? explodeTween.to : nextVal;
    if (u >= 1) {
      const shouldClose = explodeTween.closeSheetOnDone;
      explodeTween = null;
      if (shouldClose && activeSheet.value === "explode") {
        activeSheet.value = null;
      }
    }
    kinematicsDirty = true;
  }

  // 1. Interactive momentary pulses (user clicked "Tap" on a pusher!)
  if (activePulses.size > 0) {
    for (const [jid, pulse] of Array.from(activePulses.entries())) {
      const u = (now - pulse.startMs) / pulse.durationMs;
      if (u >= 1) {
        jointValues[jid] = pulse.lo;
        propagateDrivenJoints(jid);
        activePulses.delete(jid);
      } else {
        const tri = u < 0.4 ? u / 0.4 : 1 - (u - 0.4) / 0.6;
        const eased = tri * tri * (3 - 2 * tri);
        jointValues[jid] = pulse.lo + (pulse.hi - pulse.lo) * eased;
        propagateDrivenJoints(jid);
      }
      kinematicsDirty = true;
    }
  }

  // 2. Smooth tap-toggles, bipolar rocker spring-return & flyback snaps
  if (smoothJointTargets.size > 0) {
    for (const [jid, item] of Array.from(smoothJointTargets.entries())) {
      const j = joints.value.find((x) => x.id === jid);
      if (!j) {
        smoothJointTargets.delete(jid);
        continue;
      }
      const cur = jointValues[jid] ?? j.range[0] ?? 0;
      const diff = item.target - cur;
      const tol = Math.max(Math.abs(j.range[1] - j.range[0]) * 0.004, 0.02);
      if (Math.abs(diff) <= tol) {
        jointValues[jid] = item.target;
        propagateDrivenJoints(jid);
        smoothJointTargets.delete(jid);
      } else {
        const rate = isBipolarMomentary(j) || j.motion_profile === "flyback" ? 14 : 9;
        jointValues[jid] = cur + diff * Math.min(1, dt * rate);
        propagateDrivenJoints(jid);
      }
      kinematicsDirty = true;
    }
  }

  // 2b. Turntable flick inertia (TP-7 tape reel / watch rotor coasting)
  if (spinInertia.size > 0) {
    for (const [jid, state] of Array.from(spinInertia.entries())) {
      const j = joints.value.find((x) => x.id === jid);
      if (!j || Math.abs(state.velDegPerSec) < 4) {
        spinInertia.delete(jid);
        continue;
      }
      const cur = jointValues[jid] ?? 0;
      const next = spinValue(cur + state.velDegPerSec * dt,Math.min(...j.range));
      jointValues[jid] = next;
      state.velDegPerSec *= Math.exp(-3.2 * dt);
      propagateDrivenJoints(jid);
      maybePlayStepTick(j, next);
      kinematicsDirty = true;
    }
  }

  // 2c. Live bipolar rocker scrub (e.g. holding TP-7 Left FF/REW rocker scrubs Tape Reel!)
  if (activeDrag && !activeDrag.dualFulcrum && isBipolarMomentary(activeDrag.active.def)) {
    const rVal = jointValues[activeDrag.active.def.id] ?? 0;
    const mainReel = joints.value.find((x) => /tape_reel|reel|platter/i.test(x.id) && x.kind === "spin");
    if (mainReel && Math.abs(rVal) > 0.35) {
      const cur = jointValues[mainReel.id] ?? 0;
      const next = (((cur + rVal * 68 * dt) % 360) + 360) % 360;
      jointValues[mainReel.id] = next;
      propagateDrivenJoints(mainReel.id);
      maybePlayStepTick(mainReel, next);
      kinematicsDirty = true;
    }
  }

  // 2d. Interactive continuous running triggers (e.g. TP-7 Tape Reel or Chrono Sweep!)
  if (runningTriggers.size > 0) {
    for (const jid of runningTriggers) {
      const j = joints.value.find((x) => x.id === jid);
      if (!j) continue;
      const [lo, hi] = j.range;
      const span = hi - lo || 360;
      const dur = Math.max(0.5, j.duration_s || 4.0);
      const cur = jointValues[jid] ?? lo;
      const rawNext = (cur - lo) + (span / dur) * dt;
      if (rawNext >= span && /sweep_chrono/i.test(jid)) {
        // Tick chronograph 3h minute subdial +12° per full 360° revolution!
        const minSub = joints.value.find((x) => /subdial_min/i.test(x.id));
        if (minSub) jointValues[minSub.id] = ((jointValues[minSub.id] ?? 0) + 12) % 360;
      }
      jointValues[jid] = lo + (rawNext % span);
      propagateDrivenJoints(jid);
      kinematicsDirty = true;
    }
  }

  // 3. Play Demo / Named Sequence Choreography
  if (playingDemo.value && joints.value.length > 0) {
    demoClock += dt;
    const activeSeq = activeSequenceId.value
      ? availableSequences.value.find((s) => s.id === activeSequenceId.value)
      : null;

    if (activeSeq) {
      const dur=Math.max(.01,activeSeq.duration_s||4);
      if(activeSeq.loop!==false)demoClock%=dur;
      else if(demoClock>=dur){demoClock=dur;playingDemo.value=false}
      sequenceTime.value=demoClock;
      // applySequence includes phase, hold and rest for oscillators.
      // A second oscillator here used to run through authored pauses.
      applySequence(activeSeq,demoClock,joints.value,jointValues,propagateDrivenJoints);
    } else {
      evaluatePreview(demoClock);
    }
    kinematicsDirty = true;
  }

  // 3b. Poll declarative USB/Bluetooth Gamepad inputs (`[[sim.inputs]]`)
  if (pollHardwareGamepads()) {
    kinematicsDirty = true;
  }

  // 4. Declarative BlueDraft v0.5 mechatronics simulation step (live screens, LEDs, audio, driven motors)
  if (simEngine) {
    if (stepMechatronicsSim(dt, false)) {
      kinematicsDirty = true;
    }
  }

  // 4b. Embedded glTF skeletal / morph animations (living creatures, characters, continuous rigs)
  if (gltfMixer && gltfAnimPlaying.value) {
    gltfMixer.update(dt);
  }

  if (kinematicsDirty) applyKinematics();

  updateNavigation(now,dt);
  const moved = controls?.update() ?? false;
  if (renderer && rendererReady && scene && camera) {
    if(contact) {
      const hide=props.creationOpen||props.hiddenParts.size||xrayShell.value||wireframe.value||
        densityHeatmap.value||sectionAxis.value!=="off"||backdrop.value==="blueprint"||gltfAnimPlaying.value;
      const slope=controls? (camera.position.y-controls.target.y) / Math.max(.00001,camera.position.distanceTo(controls.target)) : 0;
      contact.draw(renderer,now,hide ? 0 : (backdrop.value==="paper"?.80:1.02)*
        smoothstep(.015,.19,slope)*(1-smoothstep(0,18,explodePct.value)));
    }
    const isClayPbrSplit = Boolean(
      props.creationOpen &&
        props.creationSession?.compareMode === "clay_pbr" &&
        !isBlockoutMode.value &&
        managedMeshes.length > 0,
    );
    const usePost =
      Boolean(stagePost) &&
      !isClayPbrSplit &&
      !xrayShell.value &&
      !wireframe.value &&
      !densityHeatmap.value &&
      sectionAxis.value === "off";

    if (isClayPbrSplit && canvasEl.value) {
      const cw = Math.max(1, canvasEl.value.clientWidth);
      const ch = Math.max(1, canvasEl.value.clientHeight);
      const splitX = Math.max(1, Math.min(cw - 1, Math.round(((props.creationSession?.splitPos ?? 50) / 100) * cw)));
      if (!sharedClayMat) sharedClayMat = createClayOverrideMaterial(props.theme);
      sharedClayMat.color.setHex(props.theme === "dark" ? 0xcfd7e4 : 0xdce2eb);
      sharedClayMat.clippingPlanes = sectionAxis.value !== "off" ? [clipPlane] : [];
      sharedClayMat.side = sectionAxis.value !== "off" ? THREE.DoubleSide : THREE.FrontSide;

      renderer.setScissorTest(true);
      // Right pass: full baked PBR + live screens
      renderer.setScissor(splitX, 0, cw - splitX, ch);
      renderer.setViewport(0, 0, cw, ch);
      scene.overrideMaterial = null;
      renderer.render(scene, camera);

      // Left pass: sculpted CAD Clay in the exact same camera & joint pose!
      // Preserve alpha-cutout silhouettes (e.g. botanical leaf cards) instead of turning leaves into squares!
      renderer.setScissor(0, 0, splitX, ch);
      renderer.setViewport(0, 0, cw, ch);
      const hasAlphaCutout = managedMeshes.some((mm) =>
        mm.originalMaterials.some((m) => {
          const sm = m as THREE.MeshStandardMaterial;
          return Boolean(sm && (sm.alphaMap || sm.alphaTest > 0 || (sm.transparent && sm.map)));
        }),
      );
      if (hasAlphaCutout) {
        const savedMats: Array<{ mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }> = [];
        for (const mm of managedMeshes) {
          if (!mm.mesh.visible) continue;
          savedMats.push({ mesh: mm.mesh, mat: mm.mesh.material });
          const nextMats = mm.originalMaterials.map((origRaw) => {
            const orig = origRaw as THREE.MeshStandardMaterial;
            if (orig && (orig.alphaMap || orig.alphaTest > 0 || (orig.transparent && orig.map))) {
              let cm = clayCutoutCache.get(orig);
              if (!cm) {
                cm = createAlphaCutoutClayMaterial(orig, props.theme);
                clayCutoutCache.set(orig, cm);
              }
              cm.clippingPlanes = sectionAxis.value !== "off" ? [clipPlane] : [];
              return cm;
            }
            return sharedClayMat!;
          });
          mm.mesh.material = nextMats.length > 1 ? nextMats : nextMats[0];
        }
        scene.overrideMaterial = null;
        renderer.render(scene, camera);
        for (const item of savedMats) item.mesh.material = item.mat;
      } else {
        scene.overrideMaterial = sharedClayMat;
        renderer.render(scene, camera);
      }

      scene.overrideMaterial = null;
      renderer.setScissorTest(false);
    } else if (usePost && stagePost) {
      stagePost.render();
    } else {
      renderer.render(scene, camera);
    }
    if(controls && canvasEl.value)stageAxes.value?.sync(camera,controls.target,canvasEl.value.clientHeight,bpToWorld);
    if (labelsVisible.value && props.blueprint && stageWrap.value && managedMeshes.length) {
      drawLabels(renderer, camera, getRendererBackendLabel(renderer) === "WebGPU" ? labelCanvas.value : null,
        props.blueprint.parts, managedMeshes, units.value,
        stageWrap.value.clientWidth, stageWrap.value.clientHeight, props.selectedPartId);
    }
    if (measuring.value) drawRuler();
    updateProjectedCallouts();
    syncGrip();
    updateProjectedHotspots();
  }

  const keepRunning =
    playingDemo.value ||
    gltfAnimPlaying.value ||
    simContinuousTick ||
    hasActiveDisplayFx(mountedDisplays, now) ||
    Boolean(opticalViewfinder?.webcamActive) ||
    Boolean(liveAudioEngine?.isMicActive() || liveAudioEngine?.isPlaying()) ||
    Boolean(opticalViewfinder && performance.now() < opticalViewfinder.afPoint.pulseUntilMs) ||
    performance.now() < livePulseUntilMs ||
    activePulses.size > 0 ||
    smoothJointTargets.size > 0 ||
    spinInertia.size > 0 ||
    runningTriggers.size > 0 ||
    Boolean(explodeTween) ||
    Boolean(activeDrag) ||
    Boolean(flight) || turning.value ||
    moved ||
    dirtyFrames > 1;
  if (keepRunning) {
    dirtyFrames = Math.max(0, dirtyFrames - 1);
    rafId = requestAnimationFrame(animate);
  } else {
    dirtyFrames = 0;
    rafActive = false;
  }
}

watch(
  [() => props.projectId, () => props.glbUrl, () => props.blueprint?.spec_hash, () => props.blueprint?.parts.length, () => props.switchingLabel, forceBlockout],
  () => {
    syncStageContent();
  }
);
watch(() => props.deferContent, deferred => {
  if (!deferred && pendingContent) void syncStageContent();
});

watch(
  () => props.isolatedLabel,
  (lbl) => {
    if (lbl) hoverJointById(null);
    else refreshInteractGizmo();
  }
);

watch(
  [xrayShell, wireframe, densityHeatmap, sectionAxis, sectionPos, sectionFlip, sectionScope, () => props.selectedPartId, () => props.hiddenParts],
  () => {
    applyMaterialState();
  },
  { deep: true }
);

watch(showComGizmo, (v) => {
  if (comGroup) comGroup.visible = v;
  requestRender(2);
});

function togglePartLabels() {
  if (!partLabels.value) {
    showHotspots.value = showPins.value = false;
    if (focusedDisplayId.value) exitScreenFocus();
    if (measuring.value) clearMeasure();
    sectionAxis.value = "off";
  }
  partLabels.value = !partLabels.value;
  activeSheet.value = null;
  const url = new URL(window.location.href);
  if (partLabels.value) url.searchParams.set("labels","1");
  else url.searchParams.delete("labels");
  history.replaceState(history.state, "", url);
}

const labelsVisible = computed(() => partLabels.value && !loading.value && !showStageBoard.value &&
  !focusedDisplayId.value && !pinMode.value && !showPins.value && !showHotspots.value &&
  !props.creationOpen && !capturing.value && !replaying.value && !measuring.value &&
  !props.compareConcept && sectionAxis.value === "off" && (!activeSheet.value || activeSheet.value === "explode"));
watch([partLabels, () => props.blueprint], disposeLabels);
watch(labelsVisible, () => requestRender(), { flush:"post" });

watch(showPins, () => {
  updateProjectedCallouts();
});

watch(playingDemo, (v) => {
  if (v) requestRender(4);
});

watch([explodePct, explodeMode, showExplodeGuides], () => {
  applyKinematics();
  if(activeSheet.value==="explode" && !props.creationOpen && explodePct.value>=100) frameVisibleParts();
});

watch(
  () => props.pipeline?.active,
  (isActive) => {
    if (clockInterval) {
      clearInterval(clockInterval);
      clockInterval = null;
    }
    if (isActive) {
      nowMs.value = Date.now();
      clockInterval = setInterval(() => {
        nowMs.value = Date.now();
      }, 1000);
    }
  },
  { immediate: true }
);

function onVisibilityChange() {
  if (!document.hidden) requestRender(2);
}

/**
 * Domain-agnostic hardware input router (`[[sim.inputs]]`):
 * Maps keyboard keys and USB/BT gamepad buttons/axes to physical 3D joints so pressing keys
 * physically tilts/depresses the 3D CAD controls and feeds live `[sim]` / firmware state!
 */
function getDeclaredSimInputs(): SimInputSpec[] {
  return props.blueprint?.sim?.inputs || [];
}

function applyHoldInputsForJoints(affectedJointIds?: Set<string>): boolean {
  const inputs = getDeclaredSimInputs().filter((i) => (i.mode || "hold") === "hold");
  if (inputs.length === 0) return false;
  const byJoint = new Map<string, SimInputSpec[]>();
  for (const inp of inputs) {
    if (affectedJointIds && !affectedJointIds.has(inp.joint)) continue;
    const arr = byJoint.get(inp.joint) || [];
    arr.push(inp);
    byJoint.set(inp.joint, arr);
  }
  const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
  let changed = false;
  for (const [jid, list] of byJoint.entries()) {
    const j = joints.value.find((x) => x.id === jid);
    if (!j) continue;
    const [lo, hi] = j.range;
    const rest = list[0]?.rest_value ?? defaultJointRestValue(j);
    let targetSum = 0;
    let activeCount = 0;
    for (const inp of list) {
      let pressed = false;
      for (const k of inp.keys || []) {
        if (activeHardwareKeys.has(k)) {
          pressed = true;
          break;
        }
      }
      if (!pressed && pads) {
        for (const pad of pads) {
          if (!pad) continue;
          if (inp.gamepad_button != null && pad.buttons[inp.gamepad_button]?.pressed) {
            pressed = true;
            break;
          }
          if (inp.gamepad_axis != null) {
            const ax = pad.axes[inp.gamepad_axis] ?? 0;
            const dir = inp.axis_dir ?? 1;
            if ((dir > 0 && ax > 0.35) || (dir < 0 && ax < -0.35)) {
              pressed = true;
              break;
            }
          }
        }
      }
      if (pressed) {
        activeCount++;
        const tgt = inp.target_value ?? hi;
        targetSum += tgt - rest;
      }
    }
    const nextVal = Math.max(lo, Math.min(hi, rest + (activeCount > 0 ? targetSum : 0)));
    if (Math.abs((jointValues[jid] ?? rest) - nextVal) > 1e-4) {
      jointValues[jid] = nextVal;
      propagateDrivenJoints(jid);
      changed = true;
    }
  }
  return changed;
}

function pollHardwareGamepads(): boolean {
  const inputs = getDeclaredSimInputs();
  if (inputs.length === 0 || typeof navigator === "undefined" || !navigator.getGamepads) return false;
  const pads = navigator.getGamepads();
  if (!pads || !Array.from(pads).some(Boolean)) return false;

  let changed = applyHoldInputsForJoints();
  for (const inp of inputs) {
    if ((inp.mode || "hold") === "hold" || inp.gamepad_button == null) continue;
    let pressed = false;
    for (const pad of pads) {
      if (pad?.buttons[inp.gamepad_button]?.pressed) {
        pressed = true;
        break;
      }
    }
    const prev = prevGamepadButtons.get(inp.id) ?? false;
    prevGamepadButtons.set(inp.id, pressed);
    if (pressed && !prev) {
      if (triggerNonHoldInput(inp)) changed = true;
    }
  }
  return changed;
}

function triggerNonHoldInput(inp: SimInputSpec): boolean {
  const j = joints.value.find((x) => x.id === inp.joint);
  if (!j) return false;
  const [lo, hi] = j.range;
  const cur = jointValues[j.id] ?? defaultJointRestValue(j);
  const mode = inp.mode || "hold";
  if (mode === "toggle") {
    const mid = (lo + hi) * 0.5;
    jointValues[j.id] = cur >= mid ? lo : hi;
  } else if (mode === "step") {
    const step = inp.step ?? (hi - lo) * 0.1;
    jointValues[j.id] = Math.max(lo, Math.min(hi, cur + step));
  } else {
    return false;
  }
  propagateDrivenJoints(j.id);
  tactileAudio.playSwitchClick(false);
  return true;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function onHardwareKeyDown(e: KeyboardEvent) {
  if(props.suspended||e.defaultPrevented||props.stageVisible===false)return;
  if(e.key==="Escape" && labOpen.value){labOpen.value=false;return}
  if(e.key==="Escape" && activeSheet.value && !props.creationOpen){activeSheet.value=null;return}
  if(e.key==="Escape" && (panMode.value||turning.value||showHotspots.value) && !props.creationOpen){returnToOrbit();return}
  if(e.key==="Escape" && measuring.value){ clearMeasure();return }
  if(e.key==="Escape" && pinMode.value){ togglePinMode();return }
  if (isEditableEventTarget(e.target)) return;
  if((e.target as HTMLElement)?.closest?.(".light-pad"))return;
  if (e.key === "Escape") {
    if (props.hiddenParts.size > 0) {
      e.preventDefault();
      emit("show-all-parts");
      return;
    }
    if (props.selectedPartId) {
      e.preventDefault();
      emit("select-part", null);
      return;
    }
  }
  const inputs = getDeclaredSimInputs();
  if(!props.creationOpen && !focusedDisplayId.value && !e.metaKey && !e.ctrlKey && !e.altKey &&
      !(e.target as Element)?.closest?.('button,dialog,[role="dialog"],[contenteditable],a,summary') &&
      !inputs.some(i=>i.keys?.includes(e.code)||i.keys?.includes(e.key))){
    const key=e.key.toLowerCase();
    if(key==='v'&&viewShelf.value){e.preventDefault();if(!e.repeat) cameraDock.value?.save();return}
    if(['f','+','=','-','home',' '].includes(key)){
      e.preventDefault();
      if(key===' ') {if(!e.repeat) playFromBar()}
      else navigate(key==='f'?'fit':key==='home'?'reset':key==='-'?'out':'in');
      return;
    }
  }
  if (inputs.length === 0) return;
  const matched = inputs.filter((i) => (i.keys || []).includes(e.code) || (i.keys || []).includes(e.key));
  if (matched.length === 0) return;
  e.preventDefault();
  if (e.repeat) return;

  const holdJoints = new Set<string>();
  let nonHoldChanged = false;
  for (const inp of matched) {
    if ((inp.mode || "hold") === "hold") {
      activeHardwareKeys.add(e.code);
      activeHardwareKeys.add(e.key);
      holdJoints.add(inp.joint);
    } else {
      if (triggerNonHoldInput(inp)) nonHoldChanged = true;
    }
  }
  const holdChanged = holdJoints.size > 0 ? applyHoldInputsForJoints(holdJoints) : false;
  if (holdChanged) tactileAudio.playSwitchClick(false);
  if (holdChanged || nonHoldChanged) {
    applyKinematics();
    if (simEngine) stepMechatronicsSim(0.016, true);
    requestRender(6);
  }
}

function onHardwareKeyUp(e: KeyboardEvent) {
  if (!activeHardwareKeys.has(e.code) && !activeHardwareKeys.has(e.key)) return;
  activeHardwareKeys.delete(e.code);
  activeHardwareKeys.delete(e.key);
  const inputs = getDeclaredSimInputs();
  const holdJoints = new Set<string>();
  for (const inp of inputs) {
    if ((inp.mode || "hold") === "hold" && ((inp.keys || []).includes(e.code) || (inp.keys || []).includes(e.key))) {
      holdJoints.add(inp.joint);
    }
  }
  if (holdJoints.size > 0 && applyHoldInputsForJoints(holdJoints)) {
    applyKinematics();
    if (simEngine) stepMechatronicsSim(0.016, true);
    requestRender(6);
  }
}

function onWindowBlur() {
  gesture.clear();
  if (activeHardwareKeys.size === 0) return;
  activeHardwareKeys.clear();
  if (applyHoldInputsForJoints()) {
    applyKinematics();
    if (simEngine) stepMechatronicsSim(0.016, true);
    requestRender(6);
  }
}

watch(
  () => [props.compareConcept, showPre3DBoard.value],
  () => {
    handleResize();
    if (camera && camera.aspect < 0.85) {
      setCameraPreset(activePreset.value);
    }
    requestRender(4);
  }
);

// Reactive bridge for Creation v2 session state -> live 3D morphing stage!
watch(
  () => [
    props.creationOpen,
    props.creationSession?.materialPass,
    props.creationSession?.buildUpPct,
    props.creationSession?.focusedPartId,
    props.creationSession?.activeSubAssemblyId,
    props.creationSession?.showRegisteredTrace,
    props.creationSession?.stage,
  ],
  () => {
    syncTraceRig();
    applyMaterialState();
    requestRender(4);
  },
);

watch(
  () => props.creationSession?.compareMode,
  (mode, prevMode) => {
    if (mode === "edge_diff") {
      const list = (props.diffs || []).filter((d) => Boolean(d.overlayUrl));
      const d = list[props.creationSession?.activeDiffIndex || 0] || list[0];
      const v = d?.id?.toLowerCase() || "";
      if (v === "front" || v === "back" || v === "side" || v === "top" || v === "bottom") {
        setCameraPreset(v as CameraPreset);
      }
    } else if (mode === "concept_split") {
      const rc = props.project?.reviewCamera;
      if (rc && Number.isFinite(rc.az) && Number.isFinite(rc.el)) {
        setCameraAngles(rc.az, rc.el, rc.fov || 38, 1.08);
      } else {
        setCameraPreset("hero");
      }
    } else if (mode === "render_split") {
      const rk = (creationCompareImage.value?.key || "").toLowerCase();
      if (/rear|back/.test(rk)) {
        setStudioMatchCamera(212, 20, 38, 0.88);
      } else if (!/four|4view|sheet/.test(rk)) {
        setStudioMatchCamera(32, 20, 38, 0.88);
      }
    } else if ((prevMode === "concept_split" || prevMode === "render_split") && camera && camera.fov !== 36) {
      camera.fov = 36;
      setCameraPreset(activePreset.value);
    }
    applyMaterialState();
    requestRender(4);
  },
);

watch(
  () => props.creationSession?.splitPos,
  () => {
    if (props.creationSession?.compareMode === "clay_pbr") requestRender(3);
  },
);

watch(
  () => props.creationSession?.blueprintUnpackPct,
  (pct) => {
    if (!props.creationOpen || !isBlockoutMode.value || pct == null) return;
    cancelExplodeTween();
    explodePct.value = pct;
    applyKinematics();
    requestRender(4);
  },
);

watch(
  () => props.creationOpen,
  (open) => {
    nextTick(() => {
      handleResize();
      if (open) {
        if (!props.creationSession?.focusedPartId) setCameraPreset(activePreset.value);
        setTimeout(() => captureStageThumbnails(), 140);
      } else {
        syncTraceRig();
        applyMaterialState();
      }
      requestRender(4);
    });
  },
);

onMounted(() => {
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("keydown", onHardwareKeyDown);
  window.addEventListener("keyup", onHardwareKeyUp);
  window.addEventListener("blur", onWindowBlur);
  (window as unknown as Record<string, unknown>).__bdStage = {
    getLoadState: () => ({
      url: glbMountTracker.mountedUrlBase,
      meshes: managedMeshes.length,
      loading: loading.value || glbMountTracker.loading,
      blockout: isBlockoutMode.value,
      error: glbMountTracker.failedUrlBase && glbMountTracker.failedUrlBase === props.glbUrl?.split("?")[0]
        ? glbMountTracker.failedReason : null,
      clips: gltfAnimations.map(clip => clip.name),
      backend: getRendererBackendLabel(renderer),
    }),
    getRendererBackend: () => getRendererBackendLabel(renderer),
    getSimVars: () => (simEngine ? { ...simEngine.vars } : null),
    getJointValues: () => ({ ...jointValues }),
    setJointValue: (id: string, val: number) => {
      playingDemo.value = false;
      jointValues[id] = val;
      propagateDrivenJoints(id);
      syncActivePoseForManualMove();
      if (simEngine) stepMechatronicsSim(0.016, true);
      applyKinematics();
      requestRender(4);
    },
    tapJoint: (id: string) => tapJointById(id),
    setCameraPreset: (p: CameraPreset) => setCameraPreset(p),
    focusPoint: (pt: [number, number, number]) => focusPoint(pt),
    setCamera: (posBp: [number, number, number], targetBp: [number, number, number]) => {
      if (!camera || !controls) return;
      camera.position.set(posBp[0] * bpToWorld, posBp[1] * bpToWorld, posBp[2] * bpToWorld);
      controls.target.set(targetBp[0] * bpToWorld, targetBp[1] * bpToWorld, targetBp[2] * bpToWorld);
      controls.update();
      syncStudioLighting();
      requestRender(8);
    },
    setExplode: (pct: number) => {
      cancelExplodeTween();
      explodePct.value = Math.max(0, Math.min(100, pct));
      requestRender(8);
    },
    getAnimationClips: () => gltfAnimations.map((c) => ({ name: c.name, duration: c.duration })),
    setAnimationPlaying: (playing: boolean) => {
      gltfAnimPlaying.value = Boolean(playing) && gltfActions.length > 0;
      if (gltfAnimPlaying.value) requestRender(4);
    },
    setAnimationTime: (sec: number) => {
      if (!gltfMixer) return false;
      gltfAnimPlaying.value = false;
      gltfMixer.setTime(sec);
      gltfMixer.update(0);
      requestRender(4);
      return true;
    },
    resetAll: () => resetAllJoints(),
  };
  syncStageContent();
});

onBeforeUnmount(() => {
  componentUnmounted = true;
  rendererReady = false;
  tactileAudio.stopAllLoops();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("keydown", onHardwareKeyDown);
  window.removeEventListener("keyup", onHardwareKeyUp);
  window.removeEventListener("blur", onWindowBlur);
  clearExplodeLeaderLines();
  if (clockInterval) clearInterval(clockInterval);
  stopReplay();
  abortBackgroundPrefetch();
  cancelAnimationFrame(rafId);
  rafActive = false;
  resizeObserver?.disconnect();
  if (traceRigGroup) {
    scene?.remove(traceRigGroup);
    disposeThreeGroup(traceRigGroup);
    traceRigGroup = null;
  }
  sharedClayMat?.dispose();
  sharedNormalMat?.dispose();
  if (interactGizmoGroup) clearGizmoGroup(interactGizmoGroup);
  disposeModel(false);
  for (const entry of parsedModelCache.values()) {
    disposeCachedEntry(entry);
  }
  parsedModelCache.clear();
  glbBufferCache.clear();
  stagePost?.dispose();
  editorialLighting?.dispose();
  envTexture?.dispose();
  reflectionTarget?.dispose();
  studioLightRig?.key.shadow.dispose();
  backdropBgTexture?.dispose();
  controls?.dispose();
  groundGrid?.geometry.dispose();
  (groundGrid?.material as THREE.Material | undefined)?.dispose();
  renderer?.dispose();
});

let previewId:string|null=null;
function previewPart(id:string|null){
  if(id===previewId)return;
  previewId=id;
  applyMaterialState();
  requestRender(2);
}
defineExpose({
  async tryMovement(version:string) {
    // The Creation canvas defers the real viewer. Its GLB, blueprint and
    // managed joints can arrive on different frames after the page switches.
    const project=props.project?.id;
    const until=performance.now()+6500;
    const cancelled=()=>!project||props.project?.id!==project||props.creationOpen||props.suspended||
      !!activeSheet.value&&activeSheet.value!=="move"||playingDemo.value||timelineOpen.value;
    while(!motionReady()||!motion.reading){
      if(cancelled()||performance.now()>until)return;
      await new Promise<void>(done=>setTimeout(done,45));
    }
    if(cancelled())return;
    if(activeSheet.value!=="move")toggleSheet("move");
    if(motion.reading.version===version)await motion.play();
    else motion.message="Movement changed. Review it before playing.";
  },
  dismissPlacement(){if(!trial.value)return false;closeTrial();return true},
  modelOptions,
  closeToolSheet: () => {activeSheet.value=null;labOpen.value=false},
  closeViewMenu: () => {viewOpen.value=false},
  capturing,canRecord,armGesture,recordPerformance,recordingPerformance,
  previewPart,
  startReviewPin:()=>{if(!pinMode.value)togglePinMode()},
  setCameraPreset,
  focusPoint,
  focusPart,
  frameVisibleParts,
  setBackdrop,
  startReplay,
  stopReplay,
  previewStage,
  clearPreview,
  toggleTimeline: (v?: boolean) => {
    timelineOpen.value = v !== undefined ? v : !timelineOpen.value;
  },
  openSheet: (m: "move" | "section" | "explode" | "inspect" | null) => {
    activeSheet.value = m;
  },
  setJointValue: (id: string, val: number) => {
    playingDemo.value = false;
    jointValues[id] = val;
    propagateDrivenJoints(id);
    syncActivePoseForManualMove();
    applyKinematics();
  },
  resetAllJoints,
  togglePlayDemo,
  applyNamedPose,
  namedPoses,
  activePoseId,
  playSequenceById: (id: string) => {
    const seq = availableSequences.value.find((s) => s.id === id);
    if (seq) playSequence(seq);
  },
  setShowHotspots: (v: boolean) => {
    showHotspots.value = v;
    if (v) updateProjectedHotspots();
    else projectedHotspots.value = [];
    requestRender(3);
  },
  hoverJointById,
  tapJointById,
  focusDisplayById,
  exitScreenFocus,
  captureCameraPhoto,
  togglePhotoGallery,
  setViewfinderScene,
  setFilmSim,
  setPeakingMode,
  toggleZebra,
  setAudioOsPage,
  toggleAudioDeckPlay,
  toggleAudioDeckRec,
  cycleAudioPreset,
  touchViewfinderAt: (u: number, v: number) => {
    if (!opticalViewfinder || !simEngine) return null;
    const hit = opticalViewfinder.touchFocusAt(u, v);
    const focusJoint = joints.value.find((j) => /focus/i.test(j.id));
    if (focusJoint) {
      jointValues[focusJoint.id] = solveFocusJointAngle(focusJoint, hit.focusM);
      propagateDrivenJoints(focusJoint.id);
      applyKinematics();
    }
    simEngine.vars.focus_m = hit.focusM;
    stepMechatronicsSim(0, true);
    requestRender(4);
    return hit;
  },
  exportDisplaySnapshots: () => {
    if (simEngine && mountedDisplays.length > 0) {
      const env = simEngine.buildEnv(jointValues);
      const runtime = buildDisplayRuntimeContext();
      for (const d of mountedDisplays) renderLiveDisplay(d, env, simEngine.clockSec, true, runtime);
    }
    return mountedDisplays.map((d) => ({
      id: d.spec.id,
      targetPart: d.spec.target_part,
      sizeMm: d.spec.size_mm,
      pos: d.spec.pos || null,
      normal: d.spec.normal || [0, 0, 1],
      up: d.spec.up || [0, 1, 0],
      offsetMm: d.spec.offset_mm ?? 0.05,
      emissiveIntensity: d.spec.emissive_intensity ?? 1.2,
      theme: d.spec.theme || "oled_mono",
      dataUrl: d.canvas.toDataURL("image/png"),
    }));
  },
  setSoundEnabled: (v: boolean) => {
    soundEnabled.value = v;
    tactileAudio.setEnabled(v);
    liveAudioEngine?.setMuted(!v);
  },
  setSectionCut: (axis: SectionAxis, pos: number, scope: SectionScope = "shells") => {
    sectionAxis.value = axis;
    sectionPos.value = pos;
    sectionScope.value = scope;
    applyMaterialState();
  },
  getSimState: () => {
    if (!simEngine) return null;
    const indicators: Record<string, IndicatorEvalState> = {};
    for (const [k, v] of simIndicatorMap.entries()) indicators[k] = { ...v };
    return {
      clockSec: simEngine.clockSec,
      vars: { ...simEngine.vars },
      joints: { ...jointValues },
      indicators,
      displays: mountedDisplays.map((d) => d.spec.id),
      continuousTick: simContinuousTick,
    };
  },
  setSimVar: (id: string, val: SimValue) => {
    if (!simEngine) return false;
    simEngine.vars[id] = val;
    stepMechatronicsSim(0.016, true);
    requestRender(6);
    return true;
  },
  prefetchGlbUrls,
  getAnimationClips: () => gltfAnimations.map((c) => ({ name: c.name, duration: c.duration })),
  setAnimationPlaying: (playing: boolean) => {
    gltfAnimPlaying.value = Boolean(playing) && gltfActions.length > 0;
    if (gltfAnimPlaying.value) requestRender(4);
  },
  setAnimationTime: (sec: number) => {
    if (!gltfMixer) return false;
    gltfAnimPlaying.value = false;
    gltfMixer.setTime(sec);
    gltfMixer.update(0);
    requestRender(4);
    return true;
  },
  setExplodeRatio: (ratio: number) => {
    cancelExplodeTween();
    explodePct.value = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    applyKinematics();
    requestRender(4);
  },
  captureCreationSnapshot,
  restoreCreationSnapshot,
  waitUntilModelReady,
  rebindAndRedrawDisplays,
  captureStageThumbnails,
  sectionThroughPart,
  actuateJointById,
  pulseActiveParts,
  syncTraceRig,
  toggleSectionQuick: () => {
    sectionAxis.value = sectionAxis.value === "off" ? "x" : "off";
    sectionPos.value = 0;
    sectionScope.value = "shells";
    applyMaterialState();
    requestRender(6);
  },
  toggleExplodeQuick: () => {
    animateExplodeTo(explodePct.value > 25 ? 0 : 75, { durationMs: 420 });
  },
});
</script>
<style scoped>
.revise-slot.with-motion {display:none}
@container orbit (min-width:940px) and (min-height:620px) {
  .floating-bottom-dock:has(.floating-sheet) .revise-slot.with-motion {
    display:flex;position:absolute;bottom:19px;
    width: min(480px,calc(100% - var(--tool-w) - 48px));
    left:calc((100% - var(--tool-w) - 18px) / 2);transform:translateX(-50%);
  }
  .floating-bottom-dock:has(.revise-slot.with-motion) .action-capsule {bottom:91px !important}
}
.motion-lab {font-size:12px;color:var(--text-muted);margin:0 6px}
.motion-lab summary {cursor:pointer;padding:7px 0}

.stage-wrap .spin-grip{position:absolute;transform:translate(-50%,-50%);z-index:11;display:grid;place-items:center;border-radius:50%;height:41px;width:41px;border:2px solid white;box-shadow:0 3px 14px #18386a45;cursor:ew-resize;touch-action:none;color:white;background:#215bf0}
.stage-wrap:has(.movement) .nav-nudge{display:none}
.stage-wrap.placing > :deep(:not(.stage-canvas,.arrange-overlay)){visibility:hidden!important;pointer-events:none!important}
.stage-wrap.placing > .stage-canvas{pointer-events:none}

.sequence-time{width:100%;display:flex;gap:8px;align-items:center;color:var(--text-muted)}
.sequence-time button{width:34px;height:34px;border-radius:12px;background:var(--bg-root);border:1px solid var(--border-subtle);display:grid;place-items:center;color:var(--text-main);cursor:pointer}
.sequence-time input{min-width:0;flex:1;cursor:ew-resize;accent-color:var(--cyan);touch-action:none;height:34px}
.sequence-time output{font:500 11px/1.1 ui-monospace,monospace;white-space:nowrap}
@media(pointer:coarse){.sequence-time button,.sequence-time input{height:44px}.sequence-time button{width:44px}}
</style>
