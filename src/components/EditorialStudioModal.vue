<template>
  <div class="editorial-backdrop" role="dialog" aria-modal="true" aria-label="Bluedraft Editorial Studio">
    <LiveShot v-if="liveShot" :source="liveShot.source" @close="finishLiveShot"/>
    <div class="editorial-shell" :inert="!!liveShot">
      <header class="ed-header">
        <div class="ed-brand">
          <span class="ed-badge">FILM</span>
          <h2>{{ detail?.title || "Editorial Studio" }}</h2>
          <span v-if="detail?.accepted" class="ed-verify-pill" :class="detail.accepted.verified ? 'pass' : 'fail'">
            {{ detail.accepted.verified ? "VERIFIED" : "INTEGRITY ERROR" }}
          </span>
        </div>

        <div class="ed-header-controls">
          <button v-if="!hostOnly" type="button" class="ed-btn primary" :disabled="busy || loading || editorDirty"
            @click="startLiveShot()"><Icon name="camera" :size="16"/> Film a model</button>
          <label v-if="workspaces.length" class="ed-select-wrap">
            <span class="ed-select-label">Workspace</span>
            <select v-model="selectedId" :disabled="busy || loading" @change="loadWorkspace(selectedId)">
              <option v-if="!workspaces.length" value="">No editorial workspaces</option>
              <option v-for="ws in workspaces" :key="ws.id" :value="ws.id">
                {{ ws.title }} ({{ ws.revisionCount }} rev{{ ws.revisionCount === 1 ? "" : "s" }})
              </option>
            </select>
          </label>
          <button
            v-if="!hostOnly"
            type="button"
            class="ed-btn"
            :disabled="busy || loading"
            @click="toggleNewWorkspaceForm"
          >
            {{ showCreateForm ? "Cancel New" : "+ New" }}
          </button>
          <button
            v-if="workspaces.length && activeWorkspaceId"
            type="button"
            class="ed-btn"
            :disabled="busy || loading"
            @click="runIncrementalBuild"
          >
            {{ busyAction === "build" ? "Building…" : newStageDraft ? "Build film" : "Rebuild" }}
          </button>
          <button
            v-if="workspaces.length && activeWorkspaceId && detail?.accepted?.verified"
            type="button"
            class="ed-btn primary"
            :disabled="busy || loading"
            @click="runExportDelivery(false)"
          >
            {{ busyAction === "export" ? "Exporting…" : "Export Delivery" }}
          </button>
          <button type="button" v-if="!hostOnly" class="ed-btn" :disabled="busy || loading" @click="refreshAll">Refresh</button>
          <button type="button" ref="dismiss" class="ed-btn close" aria-label="Close editorial studio" @click="$emit('close')">Close</button>
        </div>
      </header>

      <!-- Inline New Workspace Drawer -->
      <section v-if="showCreateForm && !hostOnly" class="ed-create-drawer" aria-label="Create editorial workspace">
        <form class="ed-create-form" @submit.prevent="submitCreateWorkspace">
          <div class="ed-create-head">
            <strong>New Editorial Workspace</strong>
            <span class="ed-sub">Creates a validated bluedraft.editorial.v1 timeline inside the local editorial root</span>
          </div>
          <div class="ed-create-grid">
            <label class="ed-field">
              <span>Slug</span>
              <input v-model.trim="createDraft.id" type="text" placeholder="my-short-film" required pattern="[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}" :disabled="busy" />
            </label>
            <label class="ed-field">
              <span>Title</span>
              <input v-model.trim="createDraft.title" type="text" placeholder="My Short Film" required :disabled="busy" />
            </label>
            <label class="ed-field">
              <span>Resolution</span>
              <select v-model="createDraft.res" :disabled="busy">
                <option value="1920x1080">1920×1080 (1080p)</option>
                <option value="1280x720">1280×720 (720p)</option>
                <option value="640x360">640×360 (Draft)</option>
              </select>
            </label>
            <label class="ed-field">
              <span>FPS</span>
              <input v-model.number="createDraft.fps" type="number" min="1" max="120" step="1" :disabled="busy" />
            </label>
          </div>
          <div class="ed-create-grid">
            <label class="ed-field">
              <span>Initial Shot Kind</span>
              <select v-model="createDraft.shotKind" :disabled="busy">
                <option value="clip">Video Clip (.mp4)</option>
                <option value="reel">Bluedraft Hero Reel</option>
                <option value="environment_shot">Environment Shot</option>
              </select>
            </label>
            <label class="ed-field">
              <span>Shot ID</span>
              <input v-model.trim="createDraft.shotId" type="text" placeholder="shot_1" required :disabled="busy" />
            </label>
            <label class="ed-field ed-field-wide">
              <span>Asset Path (or pick from local catalog)</span>
              <div class="ed-input-combo">
                <input v-model.trim="createDraft.assetPath" type="text" :placeholder="createAssetPlaceholder" required :disabled="busy" />
                <select v-if="createCatalogOptions.length" @change="onPickCreateCatalog($event)" :disabled="busy">
                  <option value="">Catalog…</option>
                  <option v-for="item in createCatalogOptions" :key="item.path" :value="item.path">
                    {{ item.label }}
                  </option>
                </select>
              </div>
            </label>
          </div>
          <div class="ed-create-actions">
            <label class="ed-check">
              <input v-model="createDraft.build" type="checkbox" :disabled="busy" />
              <span>Build &amp; promote initial cut immediately</span>
            </label>
            <div class="ed-btn-row">
              <button type="button" class="ed-btn" :disabled="busy || loading" @click="showCreateForm = false">Cancel</button>
              <button type="submit" class="ed-btn primary" :disabled="busy || loading">
                {{ busyAction === "create" ? "Creating…" : createDraft.build ? "Create & Build" : "Create Draft" }}
              </button>
            </div>
          </div>
        </form>
      </section>

      <div v-if="errorMsg" class="ed-banner error" role="alert">
        <strong>Error:</strong> {{ errorMsg }}
      </div>
      <div v-if="detail?.timelineError" class="ed-banner error" role="alert">
        <strong>Timeline Error:</strong> {{ detail.timelineError }}
      </div>
      <div v-if="detail?.notesError" class="ed-banner error" role="alert">
        <strong>Review Notes Error:</strong> {{ detail.notesError }}
      </div>
      <div v-if="detail?.accepted && !detail.accepted.verified" class="ed-banner error" role="alert">
        <strong>Accepted revision failed integrity verification:</strong>
        {{ detail.accepted.blockers?.join("; ") || "Unverified revision artifacts" }}
      </div>
      <div v-if="detail?.draftModified" class="ed-banner warn ed-banner-flex" role="status">
        <span><strong>Draft modified:</strong> <code>timeline.json</code> has unbuilt changes newer than {{ detail.accepted?.revisionId || "accepted" }}.</span>
        <button type="button" class="ed-btn sm primary" :disabled="busy || loading" @click="runIncrementalBuild">
          Build &amp; Promote
        </button>
      </div>
      <div v-if="lastOperation" class="ed-banner success" role="status">
        <strong>{{ lastOperation.label }}</strong> — {{ lastOperation.detail }}
      </div>

      <!-- 3-Tier Canonical Film Verdict Strip + M6-M8 Film Craft QA Strip -->
      <div v-if="detail?.verdicts && workspaces.length" class="ed-verdict-row">
        <span v-if="newStageDraft" class="ed-draft-caption"><strong>Draft</strong>
          {{ busyAction==="build" ? "Rendering your film…" : "Build the film to review playback and run checks." }}
        </span>
        <VerdictBadges v-else :verdicts="detail.verdicts" compact />
        <div class="ed-craft-chips">
          <div v-if="filmQa" class="ed-filmqa-chip mono" :class="filmQa.ok ? 'pass' : 'fail'">
            <span v-if="!filmQa.enabled">Film-QA skipped</span>
            <span v-else-if="filmQa.ok">
              Film-QA: 0 defects · {{ filmQa.expectedCuts ?? 0 }} cuts{{ filmQa.reusedFromPicture ? " (reused)" : "" }}
            </span>
            <span v-else>
              Film-QA: {{ filmQa.defectCount }} defect{{ filmQa.defectCount === 1 ? "" : "s" }}
            </span>
          </div>
          <div
            v-if="filmCraftQa?.motion?.enabled && ((filmCraftQa.motion.evaluatedShots ?? 1) > 0 || !filmCraftQa.motion.ok)"
            class="ed-filmqa-chip mono"
            :class="filmCraftQa.motion.ok ? 'pass' : 'fail'"
            title="Pre-composite motion & stall verification"
          >
            Motion: {{ filmCraftQa.motion.ok ? "OK" : `${filmCraftQa.motion.defectCount} defect(s)` }}
          </div>
          <div
            v-if="filmCraftQa?.continuity?.enabled && ((filmCraftQa.continuity.transitions ?? 0) > 0 || !filmCraftQa.continuity.ok)"
            class="ed-filmqa-chip mono"
            :class="filmCraftQa.continuity.ok ? 'pass' : 'fail'"
            title="Cross-shot actor station & clip continuity"
          >
            Continuity: {{ filmCraftQa.continuity.ok ? `OK (${filmCraftQa.continuity.transitions})` : `${filmCraftQa.continuity.defectCount} defect(s)` }}
          </div>
          <div
            v-if="filmCraftQa?.cinematography?.enabled"
            class="ed-filmqa-chip mono"
            :class="filmCraftQa.cinematography.ok ? 'pass' : 'fail'"
            title="Screen direction, 180-deg line, framing & tracking smoothness"
          >
            Cine: {{ filmCraftQa.cinematography.ok ? "OK" : `${filmCraftQa.cinematography.defectCount} defect(s)` }}
          </div>
          <div
            v-if="filmCraftQa?.physics?.enabled"
            class="ed-filmqa-chip mono"
            :class="filmCraftQa.physics.ok ? 'pass' : 'fail'"
            :title="physicsChipTooltip"
          >
            {{ physicsChipLabel }}
          </div>
          <div
            v-if="loudnessChipLabel"
            class="ed-filmqa-chip mono"
            :class="loudnessChipTone"
            :title="loudnessChipTooltip"
          >
            {{ loudnessChipLabel }}
          </div>
          <div
            v-if="finishChipLabel"
            class="ed-filmqa-chip mono info"
            :title="finishChipTooltip"
          >
            {{ finishChipLabel }}
          </div>
        </div>
      </div>

      <div v-if="loading && !detail" class="ed-empty">Loading editorial workspaces…</div>

      <div v-else-if="!workspaces.length" class="ed-empty ed-intro">
        <div>
          <div class="cut-card" aria-hidden="true"><i></i><i></i><i></i><b></b></div>
          <h3>{{ hostOnly ? 'Finish your film on the host computer' : errorMsg ? 'Your edits could not be loaded' : 'From scenes to a finished film' }}</h3>
          <p v-if="hostOnly">Open Bluedraft on the computer running this library. Choose Projects › Editorial Studio to edit the timeline, review cuts and approve a film.</p>
          <p v-else-if="!errorMsg">Create a workspace here or record a take in Scenes. Once you build an editorial timeline on this computer, it will appear here for review.</p>
          <div class="ed-intro-actions">
            <button v-if="!hostOnly" type="button" class="ed-btn see-scenes" @click="toggleNewWorkspaceForm">
              + New Editorial Workspace
            </button>
            <button v-if="showScenes" type="button" class="ed-btn" @click="emit('scenes')">Browse scenes <span aria-hidden="true">→</span></button>
            <button v-else type="button" class="ed-btn" @click="emit('close')">Go back</button>
          </div>
          <details v-if="!hostOnly && !errorMsg">
            <summary>Set up a timeline from the command line</summary>
            <p>Run this from the folder with your timeline, then choose Refresh.</p>
            <code>bluedraft-companion editorial build timeline.json --workspace "{{ editorialRoot || '$HOME/.bluedraft/editorial' }}/my-film"</code>
          </details>
        </div>
      </div>

      <div v-else-if="detail" class="ed-body">
        <!-- LEFT/MAIN COLUMN: Player + Pin Bar + Tabs (Timeline/Cuts | Shot Editor | Exports) -->
        <main class="ed-main">
          <section class="ed-player-card">
            <div v-if="isViewingHistorical && viewedRevision" class="ed-banner warn ed-banner-flex ed-hist-banner" role="status">
              <span><strong>Historical Preview:</strong> viewing <code class="mono">{{ viewedRevision.revisionId }}</code> (accepted is <code class="mono">{{ detail.accepted?.revisionId || "none" }}</code>).</span>
              <button type="button" class="ed-btn xs primary" @click="returnToAcceptedPreview">Return to Accepted</button>
            </div>
            <div v-if="liveShots.length && !isViewingHistorical" class="ed-live-shots">
              <b>Stage</b>
              <button v-for="shot in liveShots" :key="shot.id" type="button" class="ed-btn sm"
                :disabled="busy||loading||editorDirty" @click="startLiveShot(shot.id)">
                <Icon name="camera" :size="15"/> Open live shot · {{ shot.id }}
              </button>
              <small v-if="editorDirty">Save timeline changes to open a live shot.</small>
            </div>
            <div class="ed-video-stage">
              <video
                v-if="activeFilmUrl && (isViewingHistorical || detail.accepted?.verified)"
                ref="videoEl"
                :key="activeFilmUrl"
                :src="activeFilmUrl"
                controls
                playsinline
                preload="auto"
                class="ed-video"
                @loadedmetadata="onVideoLoadedMetadata"
                @timeupdate="onTimeUpdate"
              >
                <track
                  v-if="!isViewingHistorical && detail.accepted?.captionsVttUrl"
                  kind="subtitles"
                  srclang="en"
                  label="Captions"
                  :src="detail.accepted.captionsVttUrl"
                  default
                />
              </video>
              <button v-else-if="newStageDraft && !isViewingHistorical" type="button" class="ed-preview-still"
                :disabled="busy||loading||editorDirty" @click="startLiveShot(draftStill?.shotId||liveShots[0]?.id)">
                <img v-if="draftStill" :src="draftStill.image" alt="" />
                <span><Icon name="camera" :size="17"/> {{draftStill ? 'Preview · frame '+(draftStill.frame+1) : 'Frame your shot'}} <Icon name="chevron-right"/></span>
              </button>
              <div v-else class="ed-video-placeholder">
                {{ detail.accepted && !detail.accepted.verified ? "Playback blocked: accepted revision failed SHA-256 verification" : "No accepted revision video yet — open Shot Editor or click Rebuild" }}
              </div>
            </div>

            <div v-if="!newStageDraft" class="ed-telemetry-bar">
              <div class="ed-stat">
                <span>Accepted</span>
                <strong class="mono">{{ detail.accepted?.revisionId || "none" }}</strong>
              </div>
              <div class="ed-stat">
                <span>Format</span>
                <strong class="mono">
                  {{ videoMeta ? `${videoMeta.width}×${videoMeta.height} @ ${videoMeta.fps} fps` : "—" }}
                </strong>
              </div>
              <div class="ed-stat">
                <span>Frames</span>
                <strong class="mono">
                  {{ detail.accepted?.summary ? `${detail.accepted.summary.framesTotal}f (${detail.accepted.summary.framesTraced} traced / ${detail.accepted.summary.framesCached} cached)` : "—" }}
                </strong>
              </div>
              <div class="ed-stat">
                <span>A/V Sync</span>
                <strong class="mono" :class="syncTone">
                  {{ syncLabel }}
                </strong>
              </div>
              <div class="ed-stat">
                <span>Playhead</span>
                <div class="ed-playhead-ctrl">
                  <strong class="mono">f{{ currentFrame }} · {{ currentTime.toFixed(3) }}s</strong>
                  <span class="ed-step-btns">
                    <button type="button" class="ed-btn xs" :disabled="!videoMeta" @click="stepFrame(-1)" title="Previous frame">−1f</button>
                    <button type="button" class="ed-btn xs" :disabled="!videoMeta" @click="stepFrame(1)" title="Next frame">+1f</button>
                  </span>
                </div>
              </div>
            </div>

            <!-- Inline Quick Pin Director Note Bar -->
            <form v-if="!newStageDraft" class="ed-quick-pin" @submit.prevent="submitReviewNote">
              <span class="ed-pin-tag mono">Pin @ f{{ currentFrame }}</span>
              <input
                v-model.trim="noteDraft.text"
                type="text"
                :placeholder="isViewingHistorical ? 'Return to accepted revision to pin a new note…' : 'Pin a director note to this exact presented frame…'"
                maxlength="1000"
                :disabled="busy || loading || isViewingHistorical"
              />
              <select v-model="noteDraft.severity" aria-label="Note severity" :disabled="busy || loading || isViewingHistorical">
                <option value="blocker">Blocker</option>
                <option value="note">Note</option>
              </select>
              <button
                type="submit"
                class="ed-btn sm primary"
                :disabled="busy || loading || isViewingHistorical || !noteDraft.text"
                :title="isViewingHistorical ? 'Return to accepted revision to pin a note' : 'Pin note to presented frame'"
              >
                {{ busyAction === "note:add" ? "Pinning…" : "Pin Note" }}
              </button>
            </form>
          </section>

          <!-- Main Section Tabs -->
          <div class="ed-tabs" role="tablist" aria-label="Editorial workspace sections">
            <button
              type="button"
              role="tab"
              class="ed-tab"
              :class="{ active: activeTab === 'timeline' }"
              :aria-selected="activeTab === 'timeline'"
              @click="activeTab = 'timeline'"
            >
              Timeline &amp; Cuts ({{ shots.length }})
            </button>
            <button
              type="button"
              role="tab"
              class="ed-tab"
              :class="{ active: activeTab === 'editor' }"
              :aria-selected="activeTab === 'editor'"
              @click="openShotEditorTab"
            >
              Shot Editor ({{ editorShots.length }})
            </button>
            <button
              type="button"
              role="tab"
              class="ed-tab"
              :class="{ active: activeTab === 'exports' }"
              :aria-selected="activeTab === 'exports'"
              @click="activeTab = 'exports'"
            >
              Delivery Exports ({{ detail.exports?.length || 0 }})
            </button>
            <button
              type="button"
              role="tab"
              class="ed-tab"
              :class="{ active: activeTab === 'compare' }"
              :aria-selected="activeTab === 'compare'"
              @click="openCompareTab"
            >
              Compare A/B ({{ validRevisions.length }})
            </button>
          </div>

          <!-- TAB 1: Timeline, Note Pins, Film-QA Defects & Cut Boundaries -->
          <template v-if="activeTab === 'timeline'">
            <section class="ed-card">
              <div class="ed-card-head">
                <h3>Shot Timeline ({{ shots.length }} shot{{ shots.length === 1 ? "" : "s" }})</h3>
                <span class="ed-sub mono">
                  {{ detail.accepted?.summary?.timelinePictureCacheHit ? "Timeline picture: CACHE HIT (-c:v copy)" : "Timeline picture: ASSEMBLED" }}
                </span>
              </div>
              <div class="ed-track-wrap" v-if="shots.length">
                <div class="ed-track-bar">
                  <button
                    v-for="(shot, idx) in shotSegments"
                    :key="shot.id"
                    type="button"
                    class="ed-shot-seg"
                    :class="{ cached: shot.cacheHit, rendered: !shot.cacheHit }"
                    :style="{ flexGrow: Math.max(1, shot.framesTotal || 1) }"
                    :title="`${shot.id} (${shot.kind}): ${shot.framesTotal}f, traced=${shot.framesTraced}, cached=${shot.framesCached}`"
                    @click="seekTo(shot.startS)"
                  >
                    <span class="ed-shot-name">{{ idx + 1 }}. {{ shot.id }}</span>
                    <span class="ed-shot-meta mono">{{ shot.framesTotal }}f · {{ shot.cacheHit ? "HIT" : `${shot.framesTraced} traced` }}</span>
                  </button>
                </div>
                <!-- Frame-pinned note markers along the shot track -->
                <div v-if="openNotes.length && totalFramesCount > 0" class="ed-pin-rail" aria-label="Pinned review notes on timeline">
                  <button
                    v-for="n in openNotes"
                    :key="n.id"
                    type="button"
                    class="ed-pin-dot"
                    :class="n.severity"
                    :style="{ left: `${Math.min(98, Math.max(1, (n.frame / Math.max(1, totalFramesCount - 1)) * 100))}%` }"
                    :title="`f${n.frame} (${n.severity}): ${n.text}`"
                    @click="seekToNote(n)"
                  >
                    f{{ n.frame }}
                  </button>
                </div>
              </div>
              <div v-else class="ed-muted-note">No built shots yet. Switch to Shot Editor and click Save &amp; Build.</div>
            </section>

            <!-- Temporal Film-QA Findings (only shown when defects/advisories exist) -->
            <section v-if="filmQa && ((filmQa.defects?.length || 0) > 0 || (filmQa.advisories?.length || 0) > 0)" class="ed-card">
              <div class="ed-card-head">
                <h3>Temporal Film-QA Findings</h3>
                <span class="ed-sub mono">{{ filmQa.defectCount }} defect(s) · {{ filmQa.advisoryCount }} advisory</span>
              </div>
              <div class="ed-defect-list">
                <button
                  v-for="(d, idx) in filmQa.defects"
                  :key="'def-' + idx"
                  type="button"
                  class="ed-defect-item fail"
                  @click="seekToFrame(d.frame, d.time)"
                >
                  <span class="ed-pill fail mono">{{ d.type }} @ f{{ d.frame }}</span>
                  <span>{{ d.time }}s {{ d.detail || "" }}</span>
                </button>
                <button
                  v-for="(a, idx) in filmQa.advisories"
                  :key="'adv-' + idx"
                  type="button"
                  class="ed-defect-item warn"
                  @click="seekToFrame(a.frame, a.time)"
                >
                  <span class="ed-pill warn mono">{{ a.type }} @ f{{ a.frame }}</span>
                  <span>{{ a.time }}s {{ a.detail || "" }}</span>
                </button>
              </div>
            </section>

            <!-- Film Craft QA Defects (Motion / Continuity / Cinematography / Physics) -->
            <section v-if="craftDefects.length > 0" class="ed-card">
              <div class="ed-card-head">
                <h3>Film Craft QA Findings</h3>
                <span class="ed-sub mono">{{ craftDefects.length }} defect(s)</span>
              </div>
              <div class="ed-defect-list">
                <div v-for="(d, idx) in craftDefects" :key="'craft-' + idx" class="ed-defect-item fail">
                  <span class="ed-pill fail mono">{{ d.category }} · {{ d.type }}</span>
                  <span>{{ d.detail }}</span>
                </div>
              </div>
            </section>

            <!-- Cut Boundaries Filmstrip -->
            <section class="ed-card">
              <div class="ed-card-head">
                <h3>Cut Boundaries ({{ boundaries.length }})</h3>
                <span class="ed-sub">Click any cut to seek playhead</span>
              </div>
              <div v-if="!boundaries.length" class="ed-muted-note">Single-shot cut — no internal splice boundaries.</div>
              <div v-else class="ed-boundaries-grid">
                <div
                  v-for="b in boundaries"
                  :key="`${b.afterShot}-${b.beforeShot}-${b.cutFrame}`"
                  class="ed-boundary-card"
                  @click="seekTo(b.cutTimeS)"
                >
                  <div class="ed-boundary-head">
                    <strong>{{ b.afterShot }} → {{ b.beforeShot }}</strong>
                    <span class="ed-pill mono" :class="b.ok ? 'pass' : 'fail'">
                      f{{ b.cutFrame }} · Δ{{ b.gapErrorMs }}ms
                    </span>
                  </div>
                  <div v-if="detail.accepted?.verified && detail.accepted.revisionId" class="ed-boundary-thumbs">
                    <figure>
                      <img
                        :src="frameThumbUrl(detail.id, detail.accepted.revisionId, Math.max(0, b.cutFrame - 1))"
                        :alt="`Frame ${b.cutFrame - 1}`"
                        loading="lazy"
                      />
                      <figcaption class="mono">f{{ b.cutFrame - 1 }} (out)</figcaption>
                    </figure>
                    <figure>
                      <img
                        :src="frameThumbUrl(detail.id, detail.accepted.revisionId, b.cutFrame)"
                        :alt="`Frame ${b.cutFrame}`"
                        loading="lazy"
                      />
                      <figcaption class="mono">f{{ b.cutFrame }} (in)</figcaption>
                    </figure>
                  </div>
                </div>
              </div>
            </section>
            <!-- Storyboard Contact Sheet Preview (when generated by M9 finish) -->
            <section v-if="detail.accepted?.verified && detail.accepted?.storyboardUrl" class="ed-card">
              <div class="ed-card-head">
                <h3>Storyboard Contact Sheet</h3>
                <div class="ed-btn-row">
                  <a :href="detail.accepted.storyboardUrl" target="_blank" rel="noopener" class="ed-btn xs">storyboard.png</a>
                  <a v-if="detail.accepted.captionsVttUrl" :href="detail.accepted.captionsVttUrl" target="_blank" rel="noopener" class="ed-btn xs">captions.vtt</a>
                  <a v-if="detail.accepted.captionsSrtUrl" :href="detail.accepted.captionsSrtUrl" target="_blank" rel="noopener" class="ed-btn xs">captions.srt</a>
                </div>
              </div>
              <a :href="detail.accepted.storyboardUrl" target="_blank" rel="noopener" class="ed-storyboard-link">
                <img
                  :src="detail.accepted.storyboardUrl"
                  alt="Labeled storyboard contact sheet"
                  class="ed-storyboard-img"
                />
              </a>
            </section>
          </template>

          <!-- TAB 2: Visual Shot Editor & Camera Keyframe Authoring -->
          <section v-else-if="activeTab === 'editor'" class="ed-card ed-editor-card">
            <div class="ed-card-head">
              <h3>Visual Timeline Editor</h3>
              <div class="ed-btn-row">
                <button type="button" class="ed-btn sm" :disabled="busy || loading || (!editorDirty && !editorBaseDrifted)" @click="resetEditorFromDetail">
                  {{ editorBaseDrifted ? "Rebase to Latest" : "Reset" }}
                </button>
                <button type="button" class="ed-btn sm" :disabled="busy || loading || !editorShots.length || !hasKnownEditorBase" @click="saveTimeline(false)">
                  {{ busyAction === "timeline:save" ? "Saving…" : "Save Draft" }}
                </button>
                <button type="button" class="ed-btn sm primary" :disabled="busy || loading || !editorShots.length || !hasKnownEditorBase" @click="saveTimeline(true)">
                  {{ busyAction === "timeline:build" ? "Building…" : "Save & Build" }}
                </button>
              </div>
            </div>
            <div v-if="editorBaseDrifted" class="ed-inline-warn ed-drift-warn" role="alert">
              <span>Workspace changed remotely since your edits began — your unsaved shots are preserved, and Save will reject stale overwrites until you rebase.</span>
              <button type="button" class="ed-btn xs" :disabled="busy || loading" @click="resetEditorFromDetail">Rebase</button>
            </div>

            <div class="ed-editor-meta-grid">
              <label class="ed-field">
                <span>Title</span>
                <input v-model.trim="editorState.title" type="text" :disabled="busy" @input="editorDirty = true" />
              </label>
              <label class="ed-field">
                <span>FPS</span>
                <input v-model.number="editorState.fps" type="number" min="1" max="120" step="1" :disabled="busy" @input="editorDirty = true" />
              </label>
              <label class="ed-field">
                <span>Width</span>
                <input v-model.number="editorState.width" type="number" min="64" max="7680" step="2" :disabled="busy" @input="editorDirty = true" />
              </label>
              <label class="ed-field">
                <span>Height</span>
                <input v-model.number="editorState.height" type="number" min="64" max="7680" step="2" :disabled="busy" @input="editorDirty = true" />
              </label>
            </div>

            <div class="ed-shot-editor-list">
              <div v-for="(shot, idx) in editorShots" :key="shot._uid || idx" class="ed-shot-card">
                <div class="ed-shot-card-head">
                  <span class="ed-badge">{{ shot.kind }}</span>
                  <input
                    v-model.trim="shot.id"
                    type="text"
                    class="ed-shot-id-input mono"
                    aria-label="Shot ID"
                    :disabled="busy"
                    @input="editorDirty = true"
                  />
                  <div class="ed-btn-row">
                    <button type="button" class="ed-btn xs" :disabled="busy || idx === 0" @click="moveEditorShot(idx, -1)" title="Move up">↑</button>
                    <button type="button" class="ed-btn xs" :disabled="busy || idx === editorShots.length - 1" @click="moveEditorShot(idx, 1)" title="Move down">↓</button>
                    <button type="button" class="ed-btn xs danger" :disabled="busy || editorShots.length <= 1" @click="removeEditorShot(idx)" title="Delete shot">×</button>
                  </div>
                </div>

                <!-- Clip Shot Controls -->
                <div v-if="shot.kind === 'clip'" class="ed-shot-fields">
                  <label class="ed-field ed-field-wide">
                    <span>Clip Path</span>
                    <input v-model.trim="shot.path" type="text" class="mono" :disabled="busy" @input="editorDirty = true" />
                  </label>
                  <label class="ed-field">
                    <span>Trim In (s)</span>
                    <input
                      :value="shot.in_s ?? ''"
                      type="number"
                      step="0.04"
                      min="0"
                      placeholder="0"
                      :disabled="busy"
                      @input="setOptionalNumber(shot, 'in_s', ($event.target as HTMLInputElement).value)"
                    />
                  </label>
                  <label class="ed-field">
                    <span>Trim Out (s)</span>
                    <input
                      :value="shot.out_s ?? ''"
                      type="number"
                      step="0.04"
                      min="0.04"
                      placeholder="end"
                      :disabled="busy"
                      @input="setOptionalNumber(shot, 'out_s', ($event.target as HTMLInputElement).value)"
                    />
                  </label>
                </div>

                <div v-else-if="shot.kind === 'stage_shot'" class="ed-live-shots">
                  <button type="button" class="ed-btn sm" :disabled="busy||loading||editorDirty" @click="startLiveShot(shot.id)">
                    <Icon name="camera" :size="15"/> Open live shot
                  </button>
                  <span>Focus, lighting, camera and subject placement</span>
                </div>

                <!-- Reel Shot Controls -->
                <div v-else-if="shot.kind === 'reel'" class="ed-shot-fields">
                  <label class="ed-field ed-field-wide">
                    <span>Project Directory</span>
                    <input v-model.trim="shot.project" type="text" class="mono" :disabled="busy" @input="editorDirty = true" />
                  </label>
                  <label class="ed-field">
                    <span>Mode</span>
                    <select v-model="shot.options.mode" :disabled="busy" @change="editorDirty = true">
                      <option value="auto">auto</option>
                      <option value="reel">reel (hero + rig)</option>
                      <option value="turntable">turntable (360°)</option>
                      <option value="rig">rig (articulation)</option>
                    </select>
                  </label>
                  <label class="ed-field">
                    <span>Frames</span>
                    <input
                      :value="shot.options.frames ?? ''"
                      type="number"
                      min="1"
                      max="1200"
                      placeholder="auto"
                      :disabled="busy"
                      @input="setOptionalNumber(shot.options, 'frames', ($event.target as HTMLInputElement).value)"
                    />
                  </label>
                  <label class="ed-field">
                    <span>SPP</span>
                    <input
                      :value="shot.options.spp ?? ''"
                      type="number"
                      min="1"
                      max="4096"
                      placeholder="auto"
                      :disabled="busy"
                      @input="setOptionalNumber(shot.options, 'spp', ($event.target as HTMLInputElement).value)"
                    />
                  </label>
                </div>

                <!-- Environment Shot Controls + Camera Offsets Keyframe Editor -->
                <div v-else-if="shot.kind === 'environment_shot'" class="ed-shot-fields-col">
                  <div class="ed-shot-fields">
                    <label class="ed-field ed-field-wide">
                      <span>Environment Set Path</span>
                      <input v-model.trim="shot.set" type="text" class="mono" :disabled="busy" @input="editorDirty = true" />
                    </label>
                    <label v-if="typeof shot.plan === 'object' && shot.plan" class="ed-field">
                      <span>Frames</span>
                      <input v-model.number="shot.plan.frames" type="number" min="1" max="1200" :disabled="busy" @input="editorDirty = true" />
                    </label>
                    <label v-if="typeof shot.plan === 'object' && shot.plan" class="ed-check ed-check-inline">
                      <input v-model="shot.plan.air" type="checkbox" :disabled="busy" @change="editorDirty = true" />
                      <span>Atmosphere (air)</span>
                    </label>
                  </div>

                  <div v-if="typeof shot.plan === 'object' && shot.plan" class="ed-offsets-box">
                    <div class="ed-offsets-head">
                      <span>Camera Offsets Keyframes <code>[t, dx, dy, dz, tx, ty, tz, dfov]</code></span>
                      <button
                        type="button"
                        class="ed-btn xs"
                        :disabled="busy || !hasCameraBase(shot)"
                        :title="hasCameraBase(shot) ? 'Add localized camera offset keyframe' : 'Requires camera.keys or camera.seat in shot.plan.camera'"
                        @click="addCameraOffsetRow(shot)"
                      >
                        + Keyframe
                      </button>
                    </div>
                    <div v-if="getCameraOffsets(shot).length" class="ed-offsets-table">
                      <div v-for="(row, rIdx) in getCameraOffsets(shot)" :key="'kf-' + rIdx" class="ed-offset-row">
                        <label v-for="(lbl, cIdx) in OFFSET_LABELS" :key="lbl" class="ed-kf-cell">
                          <span>{{ lbl }}</span>
                          <input
                            v-model.number="row[cIdx]"
                            type="number"
                            step="0.1"
                            class="mono"
                            :disabled="busy"
                            @input="editorDirty = true"
                          />
                        </label>
                        <button type="button" class="ed-btn xs danger" :disabled="busy" @click="removeCameraOffsetRow(shot, rIdx)" title="Remove keyframe">×</button>
                      </div>
                    </div>
                    <div v-else class="ed-muted-note">
                      {{ hasCameraBase(shot) ? "No localized camera offsets — uses base environment camera path." : "Base camera path uses set defaults (define camera.keys or camera.seat to attach offsets)." }}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Add Shot Panel -->
            <div class="ed-add-shot-bar">
              <select v-model="addShotDraft.kind" :disabled="busy">
                <option value="clip">+ Clip (.mp4)</option>
                <option value="reel">+ Hero Reel</option>
                <option value="environment_shot">+ Environment Shot</option>
              </select>
              <input v-model.trim="addShotDraft.id" type="text" placeholder="shot_new" class="mono ed-id-sm" :disabled="busy" />
              <input v-model.trim="addShotDraft.path" type="text" :placeholder="addShotPlaceholder" class="mono ed-path-grow" :disabled="busy" />
              <select v-if="addShotCatalogOptions.length" @change="onPickAddShotCatalog($event)" :disabled="busy">
                <option value="">Pick from catalog…</option>
                <option v-for="item in addShotCatalogOptions" :key="item.path" :value="item.path">
                  {{ item.label }}
                </option>
              </select>
              <button type="button" class="ed-btn sm primary" :disabled="busy || !addShotDraft.path" @click="appendEditorShot">
                Add Shot
              </button>
            </div>
          </section>

          <!-- TAB 3: Verified Multi-Format Delivery Exports -->
          <section v-else-if="activeTab === 'exports'" class="ed-card">
            <div class="ed-card-head">
              <h3>Verified Delivery Bundles</h3>
              <div class="ed-btn-row">
                <label class="ed-check">
                  <input v-model="allowUnreadyExport" type="checkbox" :disabled="busy" />
                  <span>Allow workprint when not Release READY</span>
                </label>
                <button
                  type="button"
                  class="ed-btn sm primary"
                  :disabled="busy || loading || !detail.accepted?.verified"
                  @click="runExportDelivery(allowUnreadyExport)"
                >
                  {{ busyAction === "export" ? "Exporting…" : "Export Now" }}
                </button>
              </div>
            </div>

            <!-- M10 Multi-Format Delivery Profiles Selector -->
            <div class="ed-delivery-profiles-bar">
              <div class="ed-delivery-profiles-head">
                <strong>Additional Verified Profiles</strong>
                <span class="ed-sub">All selected profiles are transcoded, verified, and hashed into <code>SHA256SUMS.txt</code> alongside <code>film.mp4</code></span>
              </div>
              <div class="ed-profile-checks">
                <label v-for="prof in DELIVERY_PROFILE_OPTIONS" :key="prof.id" class="ed-check ed-check-sm">
                  <input v-model="exportProfiles" type="checkbox" :value="prof.id" :disabled="busy || loading" />
                  <span>{{ prof.label }}</span>
                </label>
                <label class="ed-check ed-check-sm">
                  <input v-model="exportIncludeExtras" type="checkbox" :disabled="busy || loading" />
                  <span>Bundle storyboard &amp; captions</span>
                </label>
                <label v-if="hasSocialExportProfile" class="ed-social-fit-inline">
                  <span>Social Fit:</span>
                  <select v-model="exportSocialFit" :disabled="busy || loading">
                    <option value="blur_pad">Blurred Ambient Fit</option>
                    <option value="crop">Center Fill Crop</option>
                  </select>
                </label>
              </div>
            </div>

            <div v-if="!detail.exports?.length" class="ed-muted-note">
              No delivery bundles exported yet. Exports package verified <code>film.mp4</code>, <code>cover.png</code>, <code>qa.json</code>, <code>delivery.json</code>, and <code>SHA256SUMS.txt</code> under <code>exports/&lt;revId&gt;/</code>.
            </div>
            <div v-else class="ed-exports-grid">
              <article v-for="exp in detail.exports" :key="exp.revisionId + ':' + (exp.exportedAt || '')" class="ed-export-card">
                <img :src="exportCoverSrc(exp)" :alt="`Cover frame ${exp.coverFrame} for ${exp.revisionId}`" class="ed-export-cover" loading="lazy" />
                <div class="ed-export-info">
                  <div class="ed-export-top">
                    <strong class="mono">{{ exp.revisionId }}</strong>
                    <span class="ed-pill" :class="exp.releaseReady ? 'pass' : 'warn'">
                      {{ exp.releaseReady ? "RELEASE READY" : "WORKPRINT" }}
                    </span>
                  </div>
                  <div class="ed-sub mono">cover f{{ exp.coverFrame }} · {{ exp.filmSha256?.slice(0, 12) }}…{{ exp.filmBytes ? ` · ${formatBytes(exp.filmBytes)}` : "" }}</div>
                  <div class="ed-btn-row">
                    <a v-if="exp.filmUrl" :href="exp.filmUrl" target="_blank" rel="noopener" class="ed-btn xs primary">film.mp4</a>
                    <a :href="exp.deliveryUrl" target="_blank" rel="noopener" class="ed-btn xs">delivery.json</a>
                    <a :href="exp.coverUrl" target="_blank" rel="noopener" class="ed-btn xs">cover.png</a>
                  </div>
                  <div v-if="exp.profiles?.length || exp.extras?.length" class="ed-btn-row ed-export-profiles-row">
                    <a
                      v-for="p in exp.profiles || []"
                      :key="p.id"
                      :href="p.url"
                      target="_blank"
                      rel="noopener"
                      class="ed-btn xs mono"
                      :title="`${p.videoCodec}/${p.audioCodec || 'none'} · ${p.width}×${p.height} · SHA ${p.sha256.slice(0, 12)}`"
                    >
                      {{ p.file }} ({{ formatBytes(p.bytes) }})
                    </a>
                    <a
                      v-for="x in exp.extras || []"
                      :key="x.file"
                      :href="x.url"
                      target="_blank"
                      rel="noopener"
                      class="ed-btn xs mono"
                    >
                      {{ x.file }}
                    </a>
                  </div>
                </div>
              </article>
            </div>
          </section>

          <!-- TAB 4: Automated A/B Revision Compare (M10) -->
          <section v-else-if="activeTab === 'compare'" class="ed-card ed-compare-card">
            <div class="ed-card-head">
              <h3>A/B Revision Compare</h3>
              <div class="ed-btn-row">
                <button type="button" class="ed-btn xs" :class="{ primary: compareMode === 'wipe' }" @click="compareMode = 'wipe'">Wipe Split</button>
                <button type="button" class="ed-btn xs" :class="{ primary: compareMode === 'diff' }" @click="compareMode = 'diff'">4× Diff Heatmap</button>
                <button type="button" class="ed-btn xs" :class="{ primary: compareMode === 'side_by_side' }" @click="compareMode = 'side_by_side'">Side by Side</button>
              </div>
            </div>

            <div v-if="validRevisions.length < 2" class="ed-muted-note">
              Build or remix at least 2 verified revisions to inspect A/B visual and loudness diffs.
            </div>
            <template v-else>
              <div class="ed-compare-controls">
                <label class="ed-field">
                  <span>Revision A (Baseline)</span>
                  <select v-model="compareRevA" @change="loadRevisionCompare">
                    <option v-for="rev in validRevisions" :key="'a-' + rev.revisionId" :value="rev.revisionId">
                      {{ rev.revisionId }}{{ rev.accepted ? " (ACCEPTED)" : "" }}
                    </option>
                  </select>
                </label>
                <label class="ed-field">
                  <span>Revision B (Candidate)</span>
                  <select v-model="compareRevB" @change="loadRevisionCompare">
                    <option v-for="rev in validRevisions" :key="'b-' + rev.revisionId" :value="rev.revisionId">
                      {{ rev.revisionId }}{{ rev.accepted ? " (ACCEPTED)" : "" }}
                    </option>
                  </select>
                </label>
                <div class="ed-field">
                  <span>Frame (0..{{ Math.max(0, compareMaxFrame) }})</span>
                  <div class="ed-btn-row">
                    <button type="button" class="ed-btn xs mono" @click="stepCompareFrame(-10)">−10f</button>
                    <button type="button" class="ed-btn xs mono" @click="stepCompareFrame(-1)">−1f</button>
                    <input v-model.number="compareFrame" type="number" min="0" :max="Math.max(0, compareMaxFrame)" class="ed-frame-input mono" @change="loadRevisionCompare" />
                    <button type="button" class="ed-btn xs mono" @click="stepCompareFrame(1)">+1f</button>
                    <button type="button" class="ed-btn xs mono" @click="stepCompareFrame(10)">+10f</button>
                  </div>
                </div>
              </div>

              <!-- Interactive Wipe Split OR Server-Rendered 4x Diff / Side-by-Side -->
              <div v-if="compareMode === 'wipe' && compareRevA && compareRevB" class="ed-wipe-stage">
                <div class="ed-wipe-viewport">
                  <img
                    :src="frameThumbUrl(detail.id, compareRevB, compareFrame)"
                    :alt="`Revision B frame ${compareFrame}`"
                    class="ed-wipe-img"
                  />
                  <div class="ed-wipe-overlay" :style="{ clipPath: `inset(0 ${100 - compareWipePct}% 0 0)` }">
                    <img
                      :src="frameThumbUrl(detail.id, compareRevA, compareFrame)"
                      :alt="`Revision A frame ${compareFrame}`"
                      class="ed-wipe-img"
                    />
                  </div>
                  <div class="ed-wipe-divider" :style="{ left: `${compareWipePct}%` }" aria-hidden="true" />
                  <span class="ed-wipe-tag left mono">A: {{ shortRevTag(compareRevA) }}</span>
                  <span class="ed-wipe-tag right mono">B: {{ shortRevTag(compareRevB) }}</span>
                </div>
                <label class="ed-wipe-slider-row">
                  <span class="ed-sub mono">Wipe Split ({{ compareWipePct }}% A / {{ 100 - compareWipePct }}% B)</span>
                  <input v-model.number="compareWipePct" type="range" min="2" max="98" step="1" />
                </label>
              </div>
              <div v-else-if="compareImageUrl" class="ed-compare-img-wrap">
                <img :src="compareImageUrl" :alt="`Revision compare ${compareMode} at f${compareFrame}`" class="ed-compare-img" />
              </div>

              <!-- Quantitative Telemetry Diff Matrix -->
              <div v-if="compareReport" class="ed-compare-matrix mono">
                <div class="ed-cmp-cell">
                  <span>Picture Stream</span>
                  <strong :class="compareReport.diff.pictureBitIdentical ? 'ok-text' : 'warn-text'">
                    {{ compareReport.diff.pictureBitIdentical ? "BIT-IDENTICAL" : compareReport.diff.rawPictureBitIdentical ? "RE-GRADED (RAW IDENTICAL)" : "CHANGED" }}
                  </strong>
                </div>
                <div class="ed-cmp-cell">
                  <span>Audio / ΔLUFS</span>
                  <strong>
                    {{ compareReport.revA.loudness?.integratedLufs ?? "—" }} → {{ compareReport.revB.loudness?.integratedLufs ?? "—" }} LUFS
                    ({{ compareReport.diff.lufsDelta != null ? `${compareReport.diff.lufsDelta > 0 ? "+" : ""}${compareReport.diff.lufsDelta}` : "—" }})
                  </strong>
                </div>
                <div class="ed-cmp-cell">
                  <span>True Peak (dBFS)</span>
                  <strong>
                    {{ compareReport.revA.loudness?.truePeakDbfs ?? "—" }} → {{ compareReport.revB.loudness?.truePeakDbfs ?? "—" }}
                  </strong>
                </div>
                <div class="ed-cmp-cell">
                  <span>Finish Look</span>
                  <strong>
                    {{ compareReport.revA.finish?.preset || "raw" }} → {{ compareReport.revB.finish?.preset || "raw" }}
                    {{ compareReport.revB.finish?.letterbox && compareReport.revB.finish.letterbox !== "none" ? `(${compareReport.revB.finish.letterbox})` : "" }}
                  </strong>
                </div>
                <div v-if="compareReport.frameMetrics" class="ed-cmp-cell">
                  <span>Frame f{{ compareReport.frameMetrics.frame }} Pixel Diff</span>
                  <strong>
                    PSNR {{ compareReport.frameMetrics.psnrDb }} dB · MAE {{ compareReport.frameMetrics.mae }} · {{ compareReport.frameMetrics.changedPixelsPct }}% px
                  </strong>
                </div>
                <div class="ed-cmp-cell">
                  <span>Sync Lag (ms)</span>
                  <strong>
                    {{ compareReport.revA.syncLagMs ?? "—" }} → {{ compareReport.revB.syncLagMs ?? "—" }} ms
                  </strong>
                </div>
              </div>
              <div v-else-if="compareLoading" class="ed-muted-note">Computing revision comparison…</div>
            </template>
          </section>
        </main>

        <!-- RIGHT RAIL: Director Review Notes + Live 0-Retrace Audio Mix + Revision History -->
        <aside class="ed-rail">
          <!-- Frame-Pinned Director Review Notes -->
          <section class="ed-card">
            <div class="ed-card-head">
              <h3>
                Director Notes
                <span v-if="openBlockerCount > 0" class="ed-pill fail mono">{{ openBlockerCount }} blocker{{ openBlockerCount === 1 ? "" : "s" }}</span>
                <span v-else class="ed-pill pass mono">{{ detail.notes?.openCount || 0 }} open</span>
              </h3>
              <div class="ed-filter-pills">
                <button type="button" class="ed-btn xs" :class="{ primary: noteFilter === 'all' }" @click="noteFilter = 'all'">All</button>
                <button type="button" class="ed-btn xs" :class="{ primary: noteFilter === 'open' }" @click="noteFilter = 'open'">Open</button>
                <button type="button" class="ed-btn xs" :class="{ primary: noteFilter === 'resolved' }" @click="noteFilter = 'resolved'">Done</button>
              </div>
            </div>

            <div v-if="!filteredNotes.length" class="ed-muted-note">
              No {{ noteFilter === "all" ? "" : noteFilter + " " }}director notes. Scrub the video and use "Pin Note" above.
            </div>
            <div v-else class="ed-notes-list">
              <div
                v-for="n in filteredNotes"
                :key="n.id"
                class="ed-note-item"
                :class="{ resolved: n.status === 'resolved', blocker: n.status !== 'resolved' && n.severity === 'blocker' }"
              >
                <div class="ed-note-top">
                  <button
                    type="button"
                    class="ed-btn xs mono"
                    @click="seekToNote(n)"
                    :title="n.revisionId && n.revisionId !== detail.accepted?.revisionId ? `Seek on matching revision ${n.revisionId}` : 'Seek to pinned frame'"
                  >
                    f{{ n.frame }} · {{ n.timeS.toFixed(2) }}s
                  </button>
                  <span class="ed-pill mono" :class="n.status === 'resolved' ? 'pass' : n.severity === 'blocker' ? 'fail' : 'warn'">
                    {{ n.status === "resolved" ? "RESOLVED" : n.severity.toUpperCase() }}
                  </span>
                </div>
                <p class="ed-note-text">{{ n.text }}</p>
                <div class="ed-note-foot">
                  <span class="ed-sub mono">
                    {{ n.shotId || "timeline" }}{{ n.revisionId && n.revisionId !== detail.accepted?.revisionId ? ` · ${n.revisionId.slice(0, 12)}` : "" }}
                  </span>
                  <div class="ed-btn-row">
                    <button
                      type="button"
                      class="ed-btn xs"
                      :disabled="busy || loading"
                      @click="toggleNoteStatus(n)"
                    >
                      {{ n.status === "resolved" ? "Reopen" : "Resolve" }}
                    </button>
                    <button type="button" class="ed-btn xs danger" :disabled="busy || loading" @click="deleteNoteItem(n.id)" title="Delete note">
                      ×
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <!-- Live 0-Retrace Audio Mix -->
          <section class="ed-card">
            <div class="ed-card-head">
              <h3>Live Audio Mix (0-Retrace)</h3>
              <span class="ed-sub mono">48 kHz · -c:v copy</span>
            </div>
            <div v-if="!hasAudio" class="ed-muted-note">This timeline has no audio section configured.</div>
            <form v-else class="ed-audio-form" @submit.prevent="applyAudioMix">
              <label class="ed-slider-row">
                <div class="ed-slider-label">
                  <span>Effects (Soundstage)</span>
                  <strong class="mono">{{ formatDb(audioDraft.effects_db) }}</strong>
                </div>
                <input v-model.number="audioDraft.effects_db" type="range" min="-60" max="18" step="0.5" :disabled="busy || loading" />
              </label>

              <label class="ed-slider-row">
                <div class="ed-slider-label">
                  <span>Score Bed</span>
                  <strong class="mono">{{ formatDb(audioDraft.score_db) }}</strong>
                </div>
                <input v-model.number="audioDraft.score_db" type="range" min="-60" max="18" step="0.5" :disabled="busy || loading" />
              </label>

              <label class="ed-slider-row">
                <div class="ed-slider-label">
                  <span>Master Trim</span>
                  <strong class="mono">{{ formatDb(audioDraft.master_gain_db) }}</strong>
                </div>
                <input v-model.number="audioDraft.master_gain_db" type="range" min="-60" max="18" step="0.5" :disabled="busy || loading" />
              </label>

              <div v-if="gainValidationError" class="ed-inline-warn">
                {{ gainValidationError }}
              </div>

              <!-- M8 Broadcast Mastering, Sidechain Ducking & Score Fit -->
              <div class="ed-mastering-box">
                <label class="ed-field">
                  <span>Broadcast Mastering (BS.1770-4)</span>
                  <select v-model="audioDraft.masteringPreset" :disabled="busy || loading" @change="onMasteringPresetChange">
                    <option value="off">Off (Legacy -1.8 dBFS Auto-Trim)</option>
                    <option value="web">Web / Streaming (-16 LUFS · -1.5 dBTP)</option>
                    <option value="cinema">Festival / Trailer (-18 LUFS · -1.5 dBTP)</option>
                    <option value="broadcast">Broadcast EBU R128 (-23 LUFS · -1.0 dBTP)</option>
                    <option value="custom">Custom LUFS / Ceiling</option>
                  </select>
                </label>

                <div v-if="audioDraft.masteringPreset !== 'off'" class="ed-mastering-grid">
                  <label class="ed-field">
                    <span>Target LUFS</span>
                    <input
                      v-model.number="audioDraft.target_lufs"
                      type="number"
                      min="-36"
                      max="-8"
                      step="0.5"
                      class="mono"
                      :disabled="busy || loading"
                      @input="audioDraft.masteringPreset = 'custom'"
                    />
                  </label>
                  <label class="ed-field">
                    <span>True Peak (dB)</span>
                    <input
                      v-model.number="audioDraft.true_peak_db"
                      type="number"
                      min="-6"
                      max="-0.3"
                      step="0.1"
                      class="mono"
                      :disabled="busy || loading"
                      @input="audioDraft.masteringPreset = 'custom'"
                    />
                  </label>
                  <label class="ed-field">
                    <span>HPF (Hz)</span>
                    <input
                      v-model.number="audioDraft.highpass_hz"
                      type="number"
                      min="0"
                      max="160"
                      step="2"
                      class="mono"
                      :disabled="busy || loading"
                    />
                  </label>
                  <label class="ed-check ed-check-sm">
                    <input v-model="audioDraft.verify_loudness" type="checkbox" :disabled="busy || loading" />
                    <span>Gate LUFS QA</span>
                  </label>
                </div>

                <div class="ed-mastering-subrow">
                  <label class="ed-check ed-check-sm">
                    <input v-model="audioDraft.duckingEnabled" type="checkbox" :disabled="busy || loading" />
                    <span>Sidechain duck score under FX</span>
                  </label>
                  <div v-if="audioDraft.duckingEnabled" class="ed-mastering-grid">
                    <label class="ed-field">
                      <span>Max Duck (dB)</span>
                      <input v-model.number="audioDraft.duck_max_db" type="number" min="0" max="24" step="0.5" class="mono" :disabled="busy || loading" />
                    </label>
                    <label class="ed-field">
                      <span>Thresh (dB)</span>
                      <input v-model.number="audioDraft.duck_threshold_db" type="number" min="-50" max="-6" step="1" class="mono" :disabled="busy || loading" />
                    </label>
                  </div>
                </div>

                <div class="ed-mastering-grid">
                  <label class="ed-field">
                    <span>Score Fit</span>
                    <select v-model="audioDraft.score_fit_mode" :disabled="busy || loading">
                      <option value="strict">strict (exact)</option>
                      <option value="trim">trim + fade</option>
                      <option value="loop">loop crossfade</option>
                      <option value="pad">pad + fade</option>
                    </select>
                  </label>
                  <label class="ed-check ed-check-sm ed-check-bottom">
                    <input v-model="audioDraft.export_stems" type="checkbox" :disabled="busy || loading" />
                    <span>Export 24-bit stems</span>
                  </label>
                </div>
              </div>

              <div v-if="audioTelemetry" class="ed-audio-levels mono">
                <div>
                  <span>RMS L/R: {{ audioTelemetry.rms }}</span>
                  <span>Over 0 dBFS: {{ audioTelemetry.clipped }}</span>
                </div>
                <div v-if="audioTelemetry.lufs !== null">
                  <span>{{ audioTelemetry.lufs.toFixed(1) }} LUFS · LRA {{ audioTelemetry.lra?.toFixed(1) ?? "—" }}</span>
                  <span>TP {{ audioTelemetry.truePeak?.toFixed(2) ?? "—" }} dB{{ audioTelemetry.hasStems ? " · STEMS" : "" }}</span>
                </div>
              </div>

              <button type="submit" class="ed-btn primary full" :disabled="busy || loading || Boolean(gainValidationError)">
                {{ busyAction === "audio" ? "Remixing & Verifying…" : "Apply Audio Mix (0-Retrace)" }}
              </button>
            </form>
          </section>

          <!-- Live 0-Retrace Picture Finishing (M9) -->
          <section v-if="detail.accepted?.verified" class="ed-card">
            <div class="ed-card-head">
              <h3>Live Picture Finish (0-Retrace)</h3>
              <button
                v-if="detail.accepted?.finishConfig"
                type="button"
                class="ed-btn xs"
                :disabled="busy || loading"
                @click="applyPictureFinish(true)"
                title="Clear color grade, letterbox, fades, titles, and captions back to raw render"
              >
                Reset Raw
              </button>
            </div>
            <form class="ed-finish-form" @submit.prevent="applyPictureFinish(false)">
              <div class="ed-mastering-grid">
                <label class="ed-field">
                  <span>Look Preset</span>
                  <select v-model="finishDraft.preset" :disabled="busy || loading" @change="onFinishPresetChange">
                    <option value="none">None (Raw Render)</option>
                    <option value="alpine_cinema">Alpine Cinema</option>
                    <option value="warm_golden">Warm Golden</option>
                    <option value="cold_steel">Cold Steel</option>
                    <option value="noir">High-Contrast Noir</option>
                    <option value="vivid">Vivid</option>
                  </select>
                </label>
                <label class="ed-field">
                  <span>Aspect Mask</span>
                  <select v-model="finishDraft.letterbox" :disabled="busy || loading">
                    <option value="none">16:9 Full</option>
                    <option value="1.85:1">1.85:1 Flat</option>
                    <option value="2.00:1">2.00:1 Univisium</option>
                    <option value="2.35:1">2.35:1 Cinema</option>
                    <option value="2.39:1">2.39:1 Scope</option>
                  </select>
                </label>
              </div>

              <div class="ed-mastering-grid">
                <label class="ed-field">
                  <span>Exposure (EV)</span>
                  <input v-model.number="finishDraft.exposure_ev" type="number" min="-2" max="2" step="0.01" class="mono" :disabled="busy || loading" />
                </label>
                <label class="ed-field">
                  <span>Contrast</span>
                  <input v-model.number="finishDraft.contrast" type="number" min="0.5" max="1.8" step="0.01" class="mono" :disabled="busy || loading" />
                </label>
                <label class="ed-field">
                  <span>Saturation</span>
                  <input v-model.number="finishDraft.saturation" type="number" min="0" max="2" step="0.01" class="mono" :disabled="busy || loading" />
                </label>
                <label class="ed-field">
                  <span>Vignette</span>
                  <input v-model.number="finishDraft.vignette" type="number" min="0" max="1" step="0.01" class="mono" :disabled="busy || loading" />
                </label>
                <label class="ed-field">
                  <span>Fade In (s)</span>
                  <input v-model.number="finishDraft.fade_in_s" type="number" min="0" max="10" step="0.05" class="mono" :disabled="busy || loading" />
                </label>
                <label class="ed-field">
                  <span>Fade Out (s)</span>
                  <input v-model.number="finishDraft.fade_out_s" type="number" min="0" max="10" step="0.05" class="mono" :disabled="busy || loading" />
                </label>
              </div>

              <div class="ed-mastering-subrow">
                <label class="ed-field">
                  <span>Opening Title Card (optional)</span>
                  <input v-model.trim="finishDraft.titleText" type="text" maxlength="120" placeholder="e.g. FIRST CLEARANCE" :disabled="busy || loading" />
                </label>
                <div v-if="finishDraft.titleText" class="ed-mastering-grid">
                  <label class="ed-field">
                    <span>Subtitle</span>
                    <input v-model.trim="finishDraft.titleSubtitle" type="text" maxlength="120" placeholder="Subtitle…" :disabled="busy || loading" />
                  </label>
                  <label class="ed-field">
                    <span>Duration (s)</span>
                    <input v-model.number="finishDraft.titleDurationS" type="number" min="0.5" max="15" step="0.05" class="mono" :disabled="busy || loading" />
                  </label>
                </div>
              </div>

              <label class="ed-check ed-check-sm">
                <input v-model="finishDraft.storyboard" type="checkbox" :disabled="busy || loading" />
                <span>Generate storyboard contact sheet</span>
              </label>

              <button type="submit" class="ed-btn primary full" :disabled="busy || loading">
                {{ busyAction === "finish" ? "Finishing & Verifying…" : "Apply Picture Finish (0-Retrace)" }}
              </button>
            </form>
          </section>

          <!-- Revisions & Atomic Rollback -->
          <section class="ed-card ed-history-card">
            <div class="ed-card-head">
              <h3>Revisions ({{ detail.revisions.length }})</h3>
              <span v-if="detail.stagingEntries.length" class="ed-pill warn mono" title="Isolated failed/abandoned staging directories">
                {{ detail.stagingEntries.length }} staged
              </span>
            </div>

            <div class="ed-rev-list">
              <div
                v-for="rev in detail.revisions"
                :key="rev.revisionId"
                class="ed-rev-item"
                :class="{ active: rev.accepted }"
              >
                <div class="ed-rev-top">
                  <strong class="mono ed-rev-id">{{ rev.revisionId }}</strong>
                  <span v-if="rev.accepted" class="ed-pill pass">ACCEPTED</span>
                  <button
                    v-else
                    type="button"
                    class="ed-btn sm"
                    :disabled="busy || loading || rev.corrupt"
                    @click="rollbackTo(rev.revisionId)"
                  >
                    {{ busyAction === "rollback:" + rev.revisionId ? "Rolling back…" : "Rollback" }}
                  </button>
                </div>
                <div class="ed-rev-meta mono">
                  <span v-if="rev.summary">
                    {{ rev.summary.framesTotal }}f · traced={{ rev.summary.framesTraced }} ·
                    {{ rev.summary.timelinePictureCacheHit ? "pic-hit" : "pic-built" }}
                  </span>
                  <span v-if="rev.qa?.audio?.sync">
                    lag={{ rev.qa.audio.sync.maxAbsoluteLagMs ?? "—" }}ms
                  </span>
                  <span v-if="rev.corrupt" class="err-text">CORRUPT</span>
                </div>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import Icon from "./StudioIcon.vue";
const LiveShot=defineAsyncComponent(()=>import("./LiveShot.vue"));
import VerdictBadges from "./VerdictBadges.vue";
import type { ProduceVerdicts } from "../types";

interface EditorialWorkspaceListItem {
  id: string;
  title: string;
  acceptedRevisionId: string | null;
  acceptedVerified: boolean | null;
  revisionCount: number;
  stagingCount: number;
  openBlockerNotes?: number;
  draftModified?: boolean;
  verdicts?: ProduceVerdicts | null;
  updatedAt: string | null;
}

interface EditorialShotInfo {
  id: string;
  kind: string;
  cacheHit: boolean;
  framesTotal: number;
  framesTraced: number;
  framesCached: number;
  duration: number;
}

interface EditorialBoundary {
  afterShot: string;
  beforeShot: string;
  cutFrame: number;
  cutTimeS: number;
  gapErrorMs: number;
  ok: boolean;
}

interface FilmQaIssue {
  type: string;
  severity: string;
  frame: number;
  lastFrame?: number;
  time: number;
  detail?: string;
}

interface EditorialFilmQa {
  enabled: boolean;
  reusedFromPicture?: boolean;
  ok: boolean;
  expectedCuts?: number;
  defectCount: number;
  advisoryCount: number;
  defects: FilmQaIssue[];
  advisories: FilmQaIssue[];
}

interface EditorialNote {
  id: string;
  frame: number;
  timeS: number;
  shotId: string | null;
  revisionId: string | null;
  text: string;
  severity: "blocker" | "note";
  status: "open" | "resolved";
  createdAt: string;
  resolvedAt: string | null;
  resolvedByRevisionId: string | null;
  resolutionNote: string | null;
}

interface EditorialNotesSummary {
  schema: string;
  notes: EditorialNote[];
  totalCount: number;
  openCount: number;
  openBlockerCount: number;
  resolvedCount: number;
}

interface EditorialExportItem {
  revisionId: string;
  exportedAt: string | null;
  releaseReady: boolean;
  releaseGateBypassed: boolean;
  coverFrame: number;
  filmSha256: string | null;
  filmBytes?: number | null;
  filmUrl?: string | null;
  coverUrl: string;
  deliveryUrl: string;
  profiles?: Array<{
    id: string;
    label: string;
    file: string;
    sha256: string;
    bytes: number;
    videoCodec: string;
    audioCodec?: string | null;
    width: number;
    height: number;
    url: string;
  }>;
  extras?: Array<{ file: string; sha256: string; bytes: number; url: string }>;
}

interface FilmCraftQaSummary {
  motion?: { enabled: boolean; ok: boolean; defectCount: number; evaluatedShots?: number; defects?: any[] } | null;
  continuity?: { enabled: boolean; ok: boolean; defectCount: number; transitions?: number; defects?: any[] } | null;
  cinematography?: { enabled: boolean; ok: boolean; defectCount: number; advisoryCount?: number; defects?: any[] } | null;
  physics?: {
    enabled: boolean;
    ok: boolean;
    defectCount: number;
    hasFullStop?: boolean;
    contactSummary?: {
      samples: number;
      minGapMm: number;
      maxGapMm: number;
      worstAbsGapMm: number;
      overLimitCount: number;
      maxSuspensionLocal: number;
      saturatedFrames: number;
    } | null;
    defects?: any[];
  } | null;
  loudness?: {
    standard?: string;
    integratedLufs: number | null;
    lraLu: number | null;
    truePeakDbfs: number | null;
    clippedSamples: number;
    mastered: boolean;
    targetLufs: number | null;
    ducked: boolean;
    maxDuckingDb: number | null;
    scoreFitMode: string | null;
    hasStems: boolean;
  } | null;
  finish?: {
    enabled: boolean;
    preset: string;
    letterbox: string;
    fadeInS: number;
    fadeOutS: number;
    titleCount: number;
    opticalCount?: number;
    captionsCount: number;
    softSubtitles: boolean;
    hasStoryboard: boolean;
  } | null;
}

interface EditorialRevisionItem {
  revisionId: string;
  accepted: boolean;
  corrupt?: boolean;
  title: string | null;
  filmUrl: string;
  picturePts?: number[] | null;
  summary: {
    framesTotal: number;
    framesTraced: number;
    framesCached: number;
    timelinePictureCacheHit: boolean;
    videoReencoded: boolean;
    audioCacheHit: boolean;
  } | null;
  qa: {
    ok: boolean;
    filmQa?: EditorialFilmQa | null;
    motionQa?: any;
    continuityQa?: any;
    cinematographyQa?: any;
    physicsQa?: any;
    video?: { width: number; height: number; fps: number; frames: number; duration: number; maxPtsDriftMs: number };
    audio?: {
      audible?: boolean;
      overFullScaleSamples: number;
      channelRmsDbfs: number[];
      loudness?: {
        integratedLufs: number | null;
        lraLu: number | null;
        truePeakDbfs: number | null;
        clippedSamples?: number;
      } | null;
      mastering?: any;
      ducking?: any;
      scoreFit?: any;
      stems?: { fx?: string; score?: string } | null;
      sync?: {
        enabled?: boolean;
        matched: number;
        checked: number;
        maxAbsoluteLagMs: number | null;
        maxAllowedLagMs: number;
      };
    };
  } | null;
}

interface EditorialTimelineDoc {
  schema?: string;
  title?: string;
  fps?: number;
  size?: [number, number];
  shots?: any[];
  transitions?: any[];
  audio?: { effects_db?: number; score_db?: number; master_gain_db?: number; [k: string]: any } | null;
  finish?: Record<string, any> | null;
  qa?: Record<string, any>;
}

interface EditorialDetail {
  id: string;
  title: string;
  timelineSha256?: string | null;
  timelineError?: string | null;
  notesError?: string | null;
  draftModified?: boolean;
  timeline: EditorialTimelineDoc | null;
  notes?: EditorialNotesSummary;
  verdicts?: ProduceVerdicts | null;
  exports?: EditorialExportItem[];
  accepted: {
    revisionId: string | null;
    verified: boolean;
    blockers: string[];
    filmUrl: string | null;
    summary: {
      framesTotal: number;
      framesTraced: number;
      framesCached: number;
      timelinePictureCacheHit: boolean;
      videoReencoded: boolean;
    } | null;
    shots: EditorialShotInfo[];
    boundaries: EditorialBoundary[];
    picturePts?: number[] | null;
    qa: EditorialRevisionItem["qa"];
    filmCraftQa?: FilmCraftQaSummary | null;
    audio?: {
      gains?: { effects_db?: number; score_db?: number; master_gain_db?: number };
      loudness?: { integratedLufs?: number | null; lraLu?: number | null; truePeakDbfs?: number | null };
      stems?: { fx?: string; score?: string } | null;
    } | null;
    audioConfig?: {
      effects_db?: number;
      score_db?: number;
      master_gain_db?: number;
      mastering?: any;
      ducking?: any;
      score_fit?: any;
      export_stems?: boolean;
    } | null;
    finishConfig?: Record<string, any> | null;
    storyboardUrl?: string | null;
    captionsVttUrl?: string | null;
    captionsSrtUrl?: string | null;
  } | null;
  revisions: EditorialRevisionItem[];
  stagingEntries: string[];
}

interface CatalogItem {
  kind: string;
  label: string;
  path: string;
}

interface EditorialCatalog {
  roots: string[];
  environments: CatalogItem[];
  reels: CatalogItem[];
  clips: CatalogItem[];
  audio: CatalogItem[];
}

const OFFSET_LABELS = ["t(s)", "dx", "dy", "dz", "tx", "ty", "tz", "dfov"];

const props = defineProps<{
  showScenes?: boolean;
  initialWorkspace?: string | null;
}>();

const emit = defineEmits<{ (e: "close"): void; (e: "scenes"): void }>();
const hostOnly = ref(!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname));
const opener = document.activeElement;
const dismiss = ref<HTMLButtonElement>();

const editorialRoot = ref("");
const workspaces = ref<EditorialWorkspaceListItem[]>([]);
const selectedId = ref(props.initialWorkspace || "");
const detail = ref<EditorialDetail | null>(null);
const globalCatalog = ref<EditorialCatalog>({ roots: [], environments: [], reels: [], clips: [], audio: [] });
const workspaceCatalog = ref<EditorialCatalog>({ roots: [], environments: [], reels: [], clips: [], audio: [] });
const loading = ref(false);
const busy = ref(false);
const busyAction = ref<string | null>(null);
const errorMsg = ref<string | null>(null);
const lastOperation = ref<{ label: string; detail: string } | null>(null);
const videoEl = ref<HTMLVideoElement | null>(null);
const currentTime = ref(0);
const previewRevisionId = ref<string | null>(null);
const pendingSeekSec = ref<number | null>(null);
const activeTab = ref<"timeline" | "editor" | "exports" | "compare">("timeline");
const showCreateForm = ref(false);
const allowUnreadyExport = ref(false);
const exportProfiles = ref<string[]>([]);
const exportSocialFit = ref<"blur_pad" | "crop">("blur_pad");
const exportIncludeExtras = ref(true);
const DELIVERY_PROFILE_OPTIONS = [
  { id: "prores_422hq", label: "ProRes 422 HQ (.mov)" },
  { id: "webm_vp9", label: "WebM VP9" },
  { id: "social_vertical_9x16", label: "9:16 Vertical" },
  { id: "social_square_1x1", label: "1:1 Square" },
  { id: "review_720p", label: "720p Proxy" },
];
const compareRevA = ref("");
const compareRevB = ref("");
const compareFrame = ref(0);
const compareMode = ref<"wipe" | "diff" | "side_by_side">("wipe");
const compareWipePct = ref(50);
const compareReport = ref<any>(null);
const compareLoading = ref(false);
const noteFilter = ref<"all" | "open" | "resolved">("all");

let loadSeq = 0;
let activeLoadController: AbortController | null = null;
let catalogSeq = 0;
let activeCatalogController: AbortController | null = null;
let shotUidSeq = 1;

const audioDraft = reactive({
  effects_db: 0,
  score_db: 0,
  master_gain_db: 0,
  masteringPreset: "off" as "off" | "web" | "cinema" | "broadcast" | "custom",
  target_lufs: -16,
  true_peak_db: -1.5,
  highpass_hz: 28,
  verify_loudness: true,
  duckingEnabled: false,
  duck_max_db: 7.0,
  duck_threshold_db: -26,
  score_fit_mode: "strict" as "strict" | "trim" | "loop" | "pad",
  export_stems: false,
});

const FINISH_PRESET_DEFAULTS: Record<string, { exposure_ev: number; contrast: number; saturation: number; vignette: number }> = {
  none: { exposure_ev: 0, contrast: 1.0, saturation: 1.0, vignette: 0 },
  alpine_cinema: { exposure_ev: 0.08, contrast: 1.09, saturation: 0.94, vignette: 0.22 },
  warm_golden: { exposure_ev: 0.1, contrast: 1.06, saturation: 1.08, vignette: 0.18 },
  cold_steel: { exposure_ev: -0.04, contrast: 1.14, saturation: 0.82, vignette: 0.28 },
  noir: { exposure_ev: -0.06, contrast: 1.28, saturation: 0.0, vignette: 0.36 },
  vivid: { exposure_ev: 0.12, contrast: 1.12, saturation: 1.22, vignette: 0.1 },
};

const finishDraft = reactive({
  preset: "none" as "none" | "alpine_cinema" | "warm_golden" | "cold_steel" | "noir" | "vivid",
  letterbox: "none" as "none" | "1.85:1" | "2.00:1" | "2.35:1" | "2.39:1",
  exposure_ev: 0,
  contrast: 1.0,
  saturation: 1.0,
  vignette: 0,
  fade_in_s: 0,
  fade_out_s: 0,
  titleText: "",
  titleSubtitle: "",
  titleDurationS: 2.6,
  storyboard: true,
});

const noteDraft = reactive<{ text: string; severity: "blocker" | "note" }>({
  text: "",
  severity: "blocker",
});

const createDraft = reactive({
  id: "",
  title: "",
  res: "1920x1080",
  fps: 24,
  shotKind: "clip" as "clip" | "reel" | "environment_shot",
  shotId: "shot_1",
  assetPath: "",
  build: false,
});

const editorState = reactive({
  title: "",
  fps: 24,
  width: 1920,
  height: 1080,
});
const editorShots = ref<any[]>([]);
const editorDirty = ref(false);
const liveShot=ref<{source:null|{workspaceId:string;shotId:string}}|null>(null);
const liveShots=computed(()=>editorShots.value.filter(s=>s.kind==="stage_shot"));
function startLiveShot(shotId?:string){
  if(hostOnly.value || editorDirty.value || loading.value || busy.value)return;
  videoEl.value?.pause();
  liveShot.value={source:shotId ? {workspaceId:activeWorkspaceId.value,shotId} : null};
}
type DraftStill={workspaceId:string;shotId:string;frame:number;image:string};
const newStageDraft=computed(()=>!!liveShots.value.length && !detail.value?.accepted && !!detail.value?.timeline && !detail.value.timelineError && !detail.value.notesError && !isViewingHistorical.value);
const lastStill=ref<(DraftStill & {revision:string})>();
const draftStill=computed(()=>lastStill.value?.workspaceId===activeWorkspaceId.value &&
  lastStill.value.revision===detail.value?.timelineSha256 && !editorDirty.value ? lastStill.value:null);
async function finishLiveShot(id:string|null,build:boolean,still?:DraftStill){
  liveShot.value=null;
  if(id){
    selectedId.value=id;
    activeTab.value="timeline";
    await Promise.all([loadWorkspacesListOnly(),loadWorkspace(id)]);
  }
  if(still && still.workspaceId===detail.value?.id && detail.value.timelineSha256 && !errorMsg.value) {
    lastStill.value={...still,revision:detail.value.timelineSha256};
  }
  if(build && activeWorkspaceId.value===id && !errorMsg.value)await runIncrementalBuild();
}
const editorBaseTimelineSha256 = ref<string | null>(null);
const editorBaseTimelineAbsent = ref(false);
const editorBaseRevisionId = ref<string | null>(null);

const addShotDraft = reactive({
  kind: "clip" as "clip" | "reel" | "environment_shot",
  id: "",
  path: "",
});

// Always mutate against the currently loaded detail workspace (never a racing dropdown value!).
const activeWorkspaceId = computed(() => detail.value?.id || "");
const viewedRevision = computed(() => {
  if (!previewRevisionId.value || !detail.value) return null;
  return detail.value.revisions.find((r) => r.revisionId === previewRevisionId.value && !r.corrupt) || null;
});
const isViewingHistorical = computed(() =>
  Boolean(viewedRevision.value && viewedRevision.value.revisionId !== detail.value?.accepted?.revisionId),
);
const activeFilmUrl = computed(() =>
  isViewingHistorical.value
    ? viewedRevision.value!.filmUrl
    : detail.value?.accepted?.verified
      ? detail.value.accepted.filmUrl
      : null,
);
const shots = computed(() => detail.value?.accepted?.shots || []);
const validRevisions = computed(() => (detail.value?.revisions || []).filter((r) => !r.corrupt));
const hasSocialExportProfile = computed(() =>
  exportProfiles.value.some((p) => p === "social_vertical_9x16" || p === "social_square_1x1"),
);
const compareMaxFrame = computed(() => {
  const c = compareReport.value?.diff?.commonFrames;
  if (typeof c === "number" && c > 0) return c - 1;
  return Math.max(0, totalFramesCount.value - 1);
});
const compareImageUrl = computed(() => {
  const wsId = activeWorkspaceId.value;
  if (!wsId || !compareRevA.value || !compareRevB.value || compareMode.value === "wipe") return "";
  return `/api/editorial/workspaces/${encodeURIComponent(wsId)}/compare/frame.png?a=${encodeURIComponent(compareRevA.value)}&b=${encodeURIComponent(compareRevB.value)}&frame=${compareFrame.value}&mode=${compareMode.value}`;
});
const boundaries = computed(() => detail.value?.accepted?.boundaries || []);
const videoMeta = computed(() => detail.value?.accepted?.qa?.video || null);
const filmQa = computed(() => detail.value?.accepted?.qa?.filmQa || null);
const filmCraftQa = computed<FilmCraftQaSummary | null>(() => {
  if (detail.value?.accepted?.filmCraftQa) return detail.value.accepted.filmCraftQa;
  const q = detail.value?.accepted?.qa;
  if (!q) return null;
  return {
    motion: q.motionQa ? { enabled: q.motionQa.enabled !== false, ok: Boolean(q.motionQa.ok), defectCount: Number(q.motionQa.defectCount ?? 0), defects: q.motionQa.defects || [] } : null,
    continuity: q.continuityQa ? { enabled: q.continuityQa.enabled !== false, ok: Boolean(q.continuityQa.ok), defectCount: Number(q.continuityQa.defectCount ?? 0), transitions: Number(q.continuityQa.transitions?.length ?? 0), defects: q.continuityQa.defects || [] } : null,
    cinematography: q.cinematographyQa ? { enabled: q.cinematographyQa.enabled === true, ok: Boolean(q.cinematographyQa.ok), defectCount: Number(q.cinematographyQa.defectCount ?? 0), defects: q.cinematographyQa.defects || [] } : null,
    physics: q.physicsQa ? { enabled: q.physicsQa.enabled === true, ok: Boolean(q.physicsQa.ok), defectCount: Number(q.physicsQa.defectCount ?? 0), contactSummary: q.physicsQa.contactSummary ?? null, defects: q.physicsQa.defects || [] } : null,
    loudness: q.audio?.loudness ? {
      integratedLufs: q.audio.loudness.integratedLufs ?? null,
      lraLu: q.audio.loudness.lraLu ?? null,
      truePeakDbfs: q.audio.loudness.truePeakDbfs ?? null,
      clippedSamples: Number(q.audio.loudness.clippedSamples ?? 0),
      mastered: Boolean(q.audio.mastering?.enabled),
      targetLufs: q.audio.mastering?.targetLufs ?? null,
      ducked: Boolean(q.audio.ducking?.enabled),
      maxDuckingDb: q.audio.ducking?.maxReductionDb ?? null,
      scoreFitMode: q.audio.scoreFit?.mode ?? null,
      hasStems: Boolean(q.audio.stems?.fx || q.audio.stems?.score),
    } : null,
  };
});
const physicsChipLabel = computed(() => {
  const p = filmCraftQa.value?.physics;
  if (!p) return "";
  if (!p.ok) return `Physics: ${p.defectCount} defect(s)`;
  const c = p.contactSummary;
  if (c && Number.isFinite(c.worstAbsGapMm)) {
    return `Physics: OK · ≤${c.worstAbsGapMm.toFixed(1)}mm`;
  }
  return "Physics: OK";
});
const physicsChipTooltip = computed(() => {
  const c = filmCraftQa.value?.physics?.contactSummary;
  if (!c) return "Physical believability (wheel slip, acceleration continuity, full stop)";
  return `Wheel-ground contact: ${c.samples} samples, [${c.minGapMm.toFixed(1)}, +${c.maxGapMm.toFixed(1)}] mm, over20mm=${c.overLimitCount}, sat=${c.saturatedFrames}`;
});
const loudnessChipLabel = computed(() => {
  const l = filmCraftQa.value?.loudness;
  if (!l || l.integratedLufs == null) return "";
  const tp = l.truePeakDbfs != null ? ` · TP ${l.truePeakDbfs.toFixed(1)}dB` : "";
  const tag = l.mastered ? (l.ducked ? " · M+D" : " · M") : l.ducked ? " · D" : "";
  return `${l.integratedLufs.toFixed(1)} LUFS · LRA ${l.lraLu?.toFixed(1) ?? "—"}${tp}${tag}`;
});
const loudnessChipTone = computed(() => {
  const l = filmCraftQa.value?.loudness;
  if (!l) return "pass";
  if (l.clippedSamples > 0 || (l.truePeakDbfs != null && l.truePeakDbfs > -0.5)) return "fail";
  return l.mastered ? "pass" : "info";
});
const loudnessChipTooltip = computed(() => {
  const l = filmCraftQa.value?.loudness;
  if (!l) return "";
  const parts = [`ITU-R BS.1770-4 Integrated: ${l.integratedLufs} LUFS`, `LRA: ${l.lraLu} LU`, `True Peak: ${l.truePeakDbfs} dBFS`];
  if (l.mastered && l.targetLufs != null) parts.push(`Mastered target: ${l.targetLufs} LUFS`);
  if (l.ducked) parts.push(`Sidechain ducked (max ${l.maxDuckingDb} dB)`);
  if (l.hasStems) parts.push("24-bit FX/Score stems exported");
  return parts.join(" · ");
});
const finishChipLabel = computed(() => {
  const f = filmCraftQa.value?.finish;
  if (!f || !f.enabled) return "";
  const parts = [`Finish: ${f.preset !== "none" ? f.preset : "grade"}`];
  if (f.letterbox && f.letterbox !== "none") parts.push(f.letterbox);
  if ((f.opticalCount ?? 0) > 0) parts.push(`${f.opticalCount}OPT`);
  if (f.titleCount > 0) parts.push(`${f.titleCount}T`);
  if (f.captionsCount > 0) parts.push("CC");
  if (f.hasStoryboard) parts.push("SB");
  return parts.join(" · ");
});
const finishChipTooltip = computed(() => {
  const f = filmCraftQa.value?.finish;
  if (!f) return "";
  return `Preset=${f.preset}, Letterbox=${f.letterbox}, Optical=${f.opticalCount || 0}, FadeIn=${f.fadeInS}s, FadeOut=${f.fadeOutS}s, Titles=${f.titleCount}, Captions=${f.captionsCount}`;
});
const craftDefects = computed(() => {
  const out: Array<{ category: string; type: string; detail: string }> = [];
  const fc = filmCraftQa.value;
  if (!fc) return out;
  for (const d of fc.motion?.defects || []) {
    out.push({ category: "Motion", type: d.type || "stall", detail: `${d.shotId || "shot"} f${d.frame}-f${d.lastFrame}: ${d.detail || ""}` });
  }
  for (const d of fc.continuity?.defects || []) {
    out.push({ category: "Continuity", type: d.type || "gap", detail: `${d.fromShot || ""} → ${d.toShot || ""}: ${d.detail || ""}` });
  }
  for (const d of fc.cinematography?.defects || []) {
    out.push({ category: "Cine", type: d.type || "framing", detail: d.detail || "" });
  }
  for (const d of fc.physics?.defects || []) {
    out.push({ category: "Physics", type: d.type || "violation", detail: `${d.shotId || "shot"}: ${d.detail || ""}` });
  }
  return out;
});
const hasAudio = computed(() => Boolean(detail.value?.accepted?.audio || detail.value?.timeline?.audio));

const activeVideoMeta = computed(() =>
  isViewingHistorical.value ? viewedRevision.value?.qa?.video || videoMeta.value : videoMeta.value,
);
const activePicturePts = computed(() =>
  isViewingHistorical.value
    ? viewedRevision.value?.picturePts || null
    : detail.value?.accepted?.picturePts || null,
);
const effectiveFps = computed(() => Number(activeVideoMeta.value?.fps || detail.value?.timeline?.fps || 24));
const totalFramesCount = computed(() =>
  isViewingHistorical.value
    ? Number(viewedRevision.value?.qa?.video?.frames ?? viewedRevision.value?.summary?.framesTotal ?? 0)
    : Number(videoMeta.value?.frames || detail.value?.accepted?.summary?.framesTotal || 0),
);

function presentedFrameForTime(timeS: number, fps: number, pts: number[] | null, totalFrames: number): number {
  const t = Math.max(0, Number.isFinite(timeS) ? timeS : 0);
  if (Array.isArray(pts) && pts.length > 0) {
    let lo = 0;
    let hi = pts.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid] <= t) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }
  const safeFps = Math.max(1, fps);
  let idx = Math.max(0, Math.floor(t * safeFps));
  if (totalFrames > 0) idx = Math.min(totalFrames - 1, idx);
  while (idx > 0 && t < idx / safeFps) idx--;
  while ((totalFrames <= 0 || idx + 1 < totalFrames) && t >= (idx + 1) / safeFps) idx++;
  return idx;
}

function canonicalTimeForFrame(frame: number, fps: number, pts: number[] | null): number {
  if (Array.isArray(pts) && Number.isFinite(pts[frame])) return pts[frame];
  return Math.max(0, frame) / Math.max(1, fps);
}

const currentFrame = computed(() =>
  presentedFrameForTime(currentTime.value, effectiveFps.value, activePicturePts.value, totalFramesCount.value),
);
const currentCanonicalFrameTime = computed(() =>
  canonicalTimeForFrame(currentFrame.value, effectiveFps.value, activePicturePts.value),
);

const hasKnownEditorBase = computed(() =>
  Boolean(editorBaseTimelineSha256.value || editorBaseTimelineAbsent.value),
);

const editorBaseDrifted = computed(() => {
  if (!editorDirty.value || !detail.value) return false;
  const curSha = detail.value.timelineSha256 ?? null;
  const curRev = detail.value.accepted?.revisionId ?? null;
  if (editorBaseTimelineAbsent.value && curSha !== null) return true;
  return curSha !== editorBaseTimelineSha256.value || curRev !== editorBaseRevisionId.value;
});

const allNotes = computed(() => detail.value?.notes?.notes || []);
const openNotes = computed(() => allNotes.value.filter((n) => n.status !== "resolved"));
const openBlockerCount = computed(() => detail.value?.notes?.openBlockerCount ?? 0);
const filteredNotes = computed(() => {
  if (noteFilter.value === "open") return allNotes.value.filter((n) => n.status !== "resolved");
  if (noteFilter.value === "resolved") return allNotes.value.filter((n) => n.status === "resolved");
  return allNotes.value;
});

const createCatalogOptions = computed(() => {
  if (createDraft.shotKind === "environment_shot") return globalCatalog.value.environments;
  if (createDraft.shotKind === "reel") return globalCatalog.value.reels;
  return globalCatalog.value.clips;
});

const addShotCatalogOptions = computed(() => {
  if (addShotDraft.kind === "environment_shot") return workspaceCatalog.value.environments;
  if (addShotDraft.kind === "reel") return workspaceCatalog.value.reels;
  return workspaceCatalog.value.clips;
});

const createAssetPlaceholder = computed(() => {
  if (createDraft.shotKind === "environment_shot") return "/path/to/environment-set";
  if (createDraft.shotKind === "reel") return "/path/to/bluedraft-project";
  return "/path/to/clip.mp4";
});

const addShotPlaceholder = computed(() => {
  if (addShotDraft.kind === "environment_shot") return "Environment set directory…";
  if (addShotDraft.kind === "reel") return "Bluedraft project directory…";
  return "Clip .mp4 path…";
});

const shotSegments = computed(() => {
  const bList = boundaries.value;
  let fallbackT = 0;
  return shots.value.map((s, idx) => {
    const startS = idx === 0 ? 0 : (bList[idx - 1]?.cutTimeS ?? fallbackT);
    fallbackT = startS + Number(s.duration || 0);
    return { ...s, startS };
  });
});

const gainValidationError = computed(() => {
  const effFx = audioDraft.effects_db + audioDraft.master_gain_db;
  const effScore = audioDraft.score_db + audioDraft.master_gain_db;
  if (effFx < -60 || effFx > 18) {
    return `Combined Effects + Master gain (${formatDb(effFx)}) must stay within [-60, +18] dB`;
  }
  if (effScore < -60 || effScore > 18) {
    return `Combined Score + Master gain (${formatDb(effScore)}) must stay within [-60, +18] dB`;
  }
  return null;
});

const syncTone = computed(() => {
  const qa = detail.value?.accepted?.qa;
  const a = qa?.audio;
  if (!a) return "";
  if (!qa.ok || a.overFullScaleSamples > 0) return "err-text";
  if (a.sync?.enabled === false) return "warn-text";
  if (a.audible && (a.sync?.checked ?? 0) > 0 && (a.sync?.matched ?? 0) === 0) return "err-text";
  const lag = a.sync?.maxAbsoluteLagMs;
  const maxLag = a.sync?.maxAllowedLagMs ?? 8;
  if (lag != null && lag > maxLag) return "err-text";
  return "ok-text";
});

const syncLabel = computed(() => {
  const a = detail.value?.accepted?.qa?.audio;
  if (!a) return detail.value?.timeline?.audio ? "Unchecked" : "Silent";
  if (a.sync?.enabled === false) return `Sync off · ${a.overFullScaleSamples} clip`;
  if (a.audible && (a.sync?.checked ?? 0) > 0 && (a.sync?.matched ?? 0) === 0) {
    return `Unmatched (0/${a.sync?.checked}) · ${a.overFullScaleSamples} clip`;
  }
  const lag = a.sync?.maxAbsoluteLagMs;
  return `${lag != null ? `${lag} ms lag` : "Audible OK"} · ${a.overFullScaleSamples} clip`;
});

const audioTelemetry = computed(() => {
  const a = detail.value?.accepted?.qa?.audio;
  if (!a) return null;
  const rms = Array.isArray(a.channelRmsDbfs)
    ? a.channelRmsDbfs.map((v) => (typeof v === "number" ? `${v.toFixed(1)} dB` : String(v))).join(" / ")
    : "—";
  const loud = a.loudness ?? detail.value?.accepted?.audio?.loudness ?? null;
  const stems = a.stems ?? detail.value?.accepted?.audio?.stems ?? null;
  return {
    rms,
    clipped: a.overFullScaleSamples,
    lufs: typeof loud?.integratedLufs === "number" ? loud.integratedLufs : null,
    lra: typeof loud?.lraLu === "number" ? loud.lraLu : null,
    truePeak: typeof loud?.truePeakDbfs === "number" ? loud.truePeakDbfs : null,
    hasStems: Boolean(stems?.fx || stems?.score),
  };
});

function onMasteringPresetChange() {
  if (audioDraft.masteringPreset === "web") {
    audioDraft.target_lufs = -16;
    audioDraft.true_peak_db = -1.5;
  } else if (audioDraft.masteringPreset === "cinema") {
    audioDraft.target_lufs = -18;
    audioDraft.true_peak_db = -1.5;
  } else if (audioDraft.masteringPreset === "broadcast") {
    audioDraft.target_lufs = -23;
    audioDraft.true_peak_db = -1.0;
  }
}

function onFinishPresetChange() {
  const d = FINISH_PRESET_DEFAULTS[finishDraft.preset] || FINISH_PRESET_DEFAULTS.none;
  finishDraft.exposure_ev = d.exposure_ev;
  finishDraft.contrast = d.contrast;
  finishDraft.saturation = d.saturation;
  finishDraft.vignette = d.vignette;
}

function syncFinishDraftFromDetail(d: EditorialDetail | null) {
  const f = d?.accepted?.finishConfig || d?.timeline?.finish || null;
  if (f && f.enabled !== false) {
    const preset = typeof f.preset === "string" && FINISH_PRESET_DEFAULTS[f.preset] ? f.preset : "none";
    const def = FINISH_PRESET_DEFAULTS[preset];
    finishDraft.preset = preset as any;
    const lb = typeof f.letterbox === "string" ? f.letterbox : "none";
    finishDraft.letterbox = (["none", "1.85:1", "2.00:1", "2.35:1", "2.39:1"].includes(lb) ? lb : "none") as any;
    finishDraft.exposure_ev = Number(f.grade?.exposure_ev ?? def.exposure_ev);
    finishDraft.contrast = Number(f.grade?.contrast ?? def.contrast);
    finishDraft.saturation = Number(f.grade?.saturation ?? def.saturation);
    finishDraft.vignette = Number(f.grade?.vignette ?? def.vignette);
    finishDraft.fade_in_s = Number(f.fade_in_s ?? 0);
    finishDraft.fade_out_s = Number(f.fade_out_s ?? 0);
    const firstTitle = Array.isArray(f.titles) && f.titles.length ? f.titles[0] : null;
    finishDraft.titleText = typeof firstTitle?.text === "string" ? firstTitle.text : "";
    finishDraft.titleSubtitle = typeof firstTitle?.subtitle === "string" ? firstTitle.subtitle : "";
    finishDraft.titleDurationS =
      firstTitle && Number.isFinite(firstTitle.end_s) && Number.isFinite(firstTitle.start_s)
        ? Math.max(0.5, Math.round((firstTitle.end_s - firstTitle.start_s) * 100) / 100)
        : 2.6;
    finishDraft.storyboard = Boolean(f.storyboard);
  } else {
    finishDraft.preset = "none";
    finishDraft.letterbox = "none";
    finishDraft.exposure_ev = 0;
    finishDraft.contrast = 1.0;
    finishDraft.saturation = 1.0;
    finishDraft.vignette = 0;
    finishDraft.fade_in_s = 0;
    finishDraft.fade_out_s = 0;
    finishDraft.titleText = "";
    finishDraft.titleSubtitle = "";
    finishDraft.titleDurationS = 2.6;
    finishDraft.storyboard = true;
  }
}

function formatDb(v: number) {
  const n = Number(v || 0);
  return `${n > 0 ? "+" : ""}${n.toFixed(1)} dB`;
}

function shortRevTag(revId: string) {
  const m = /^(rev-\d+)-\d{8}T\d{6}Z-[0-9a-f]+(?:-(.+))?$/.exec(revId || "");
  if (m) return m[2] ? `${m[1]} · ${m[2]}` : m[1];
  return (revId || "").slice(0, 24);
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function initCompareDefaults() {
  const revs = validRevisions.value;
  if (revs.length < 2) {
    compareRevA.value = "";
    compareRevB.value = "";
    compareReport.value = null;
    return;
  }
  const acceptedId = detail.value?.accepted?.revisionId || revs[0].revisionId;
  if (!compareRevB.value || !revs.some((r) => r.revisionId === compareRevB.value)) {
    compareRevB.value = acceptedId;
  }
  if (!compareRevA.value || !revs.some((r) => r.revisionId === compareRevA.value) || compareRevA.value === compareRevB.value) {
    const other = revs.find((r) => r.revisionId !== compareRevB.value) || revs[1];
    compareRevA.value = other.revisionId;
  }
}

async function loadRevisionCompare() {
  const wsId = activeWorkspaceId.value;
  if (!wsId || !compareRevA.value || !compareRevB.value) return;
  compareLoading.value = true;
  try {
    const f = Math.max(0, Math.min(Math.max(0, compareMaxFrame.value), Math.round(Number(compareFrame.value) || 0)));
    compareFrame.value = f;
    const res = await fetch(
      `/api/editorial/workspaces/${encodeURIComponent(wsId)}/compare?a=${encodeURIComponent(compareRevA.value)}&b=${encodeURIComponent(compareRevB.value)}&frame=${f}`,
    );
    const data = await readResponsePayload(res);
    if (res.ok) compareReport.value = data;
  } catch {
    // Non-fatal compare load.
  } finally {
    compareLoading.value = false;
  }
}

function openCompareTab() {
  activeTab.value = "compare";
  initCompareDefaults();
  if (compareFrame.value === 0 && currentFrame.value > 0) {
    compareFrame.value = currentFrame.value;
  } else if (compareFrame.value === 0 && totalFramesCount.value > 32) {
    compareFrame.value = Math.min(32, totalFramesCount.value - 1);
  }
  void loadRevisionCompare();
}

function stepCompareFrame(delta: number) {
  compareFrame.value = Math.max(0, Math.min(Math.max(0, compareMaxFrame.value), (Number(compareFrame.value) || 0) + delta));
  void loadRevisionCompare();
}

function frameThumbUrl(workspaceId: string, revisionId: string, frameNum: number) {
  return `/api/editorial/workspaces/${encodeURIComponent(workspaceId)}/revisions/${encodeURIComponent(revisionId)}/frame/${frameNum}.jpg`;
}

function exportCoverSrc(exp: EditorialExportItem) {
  return exp.exportedAt ? `${exp.coverUrl}?t=${encodeURIComponent(exp.exportedAt)}` : exp.coverUrl;
}

async function readResponsePayload(res: Response) {
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    return res.json();
  }
  const text = await res.text();
  return { error: text.trim() || `HTTP ${res.status}` };
}

function syncAudioDraftFromDetail(d: EditorialDetail | null) {
  const cfg = d?.accepted?.audioConfig || d?.timeline?.audio || null;
  const a = d?.accepted?.audio?.gains || cfg;
  audioDraft.effects_db = Number(a?.effects_db ?? 0);
  audioDraft.score_db = Number(a?.score_db ?? 0);
  audioDraft.master_gain_db = Number(a?.master_gain_db ?? 0);

  const m = cfg?.mastering;
  if (m && m.enabled !== false) {
    const tLufs = Number(m.target_lufs ?? -16);
    const tp = Number(m.true_peak_db ?? -1.5);
    audioDraft.target_lufs = tLufs;
    audioDraft.true_peak_db = tp;
    audioDraft.highpass_hz = Number(m.highpass_hz ?? 28);
    audioDraft.verify_loudness = m.verify_loudness !== false;
    if (Math.abs(tLufs - -16) < 0.05 && Math.abs(tp - -1.5) < 0.05) audioDraft.masteringPreset = "web";
    else if (Math.abs(tLufs - -18) < 0.05 && Math.abs(tp - -1.5) < 0.05) audioDraft.masteringPreset = "cinema";
    else if (Math.abs(tLufs - -23) < 0.05 && Math.abs(tp - -1.0) < 0.05) audioDraft.masteringPreset = "broadcast";
    else audioDraft.masteringPreset = "custom";
  } else {
    audioDraft.masteringPreset = "off";
    audioDraft.target_lufs = -16;
    audioDraft.true_peak_db = -1.5;
    audioDraft.highpass_hz = 28;
    audioDraft.verify_loudness = true;
  }

  const dk = cfg?.ducking;
  if (dk && dk.enabled !== false) {
    audioDraft.duckingEnabled = true;
    audioDraft.duck_max_db = Number(dk.max_reduction_db ?? 7.0);
    audioDraft.duck_threshold_db = Number(dk.threshold_db ?? -26);
  } else {
    audioDraft.duckingEnabled = false;
    audioDraft.duck_max_db = 7.0;
    audioDraft.duck_threshold_db = -26;
  }

  const sf = cfg?.score_fit;
  const sfMode = typeof sf === "string" ? sf : typeof sf?.mode === "string" ? sf.mode : "strict";
  audioDraft.score_fit_mode = (["strict", "trim", "loop", "pad"].includes(sfMode) ? sfMode : "strict") as any;
  audioDraft.export_stems = Boolean(cfg?.export_stems);
}

function normalizeEditorShot(raw: any) {
  const shot = JSON.parse(JSON.stringify(raw));
  shot._uid = `s-${shotUidSeq++}`;
  if (shot.kind === "reel") {
    if (!shot.options || typeof shot.options !== "object" || Array.isArray(shot.options)) {
      shot.options = { mode: "auto" };
    } else if (!shot.options.mode) {
      shot.options.mode = "auto";
    }
  }
  return shot;
}

function stripEditorUids(shotsList: any[]) {
  return shotsList.map((s) => {
    const clean = JSON.parse(JSON.stringify(s));
    delete clean._uid;
    return clean;
  });
}

function syncEditorFromDetail(d: EditorialDetail | null) {
  const tl = d?.timeline;
  editorState.title = tl?.title || d?.title || "";
  editorState.fps = Number(tl?.fps || 24);
  editorState.width = Number(tl?.size?.[0] || 1920);
  editorState.height = Number(tl?.size?.[1] || 1080);
  editorShots.value = Array.isArray(tl?.shots) ? tl.shots.map(normalizeEditorShot) : [];
  editorBaseTimelineSha256.value = d?.timelineSha256 ?? null;
  editorBaseTimelineAbsent.value = Boolean(d && !d.timelineSha256 && !d.timelineError);
  editorBaseRevisionId.value = d?.accepted?.revisionId ?? null;
  editorDirty.value = false;
}

function applyServerDetail(d: EditorialDetail, { forceSyncEditor = false, resetPreview = false } = {}) {
  detail.value = d;
  selectedId.value = d.id;
  if (resetPreview) {
    previewRevisionId.value = null;
    pendingSeekSec.value = null;
  }
  syncAudioDraftFromDetail(d);
  syncFinishDraftFromDetail(d);
  if (forceSyncEditor || !editorDirty.value) {
    syncEditorFromDetail(d);
  }
}

function resetEditorFromDetail() {
  syncEditorFromDetail(detail.value);
}

function setOptionalNumber(target: any, key: string, raw: string) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    delete target[key];
  } else {
    const num = Number(trimmed);
    if (Number.isFinite(num)) target[key] = num;
  }
  editorDirty.value = true;
}

function hasCameraBase(shot: any): boolean {
  const cam = shot?.plan?.camera;
  return Boolean(cam && (Array.isArray(cam.keys) || typeof cam.seat === "string"));
}

function getCameraOffsets(shot: any): number[][] {
  if (!shot?.plan || typeof shot.plan !== "object") return [];
  return Array.isArray(shot.plan.camera?.offsets) ? shot.plan.camera.offsets : [];
}

function addCameraOffsetRow(shot: any) {
  if (!hasCameraBase(shot)) return;
  if (!Array.isArray(shot.plan.camera.offsets)) shot.plan.camera.offsets = [];
  const lastT = shot.plan.camera.offsets.length ? Number(shot.plan.camera.offsets.at(-1)[0] ?? 0) + 0.5 : 0;
  shot.plan.camera.offsets.push([Math.round(lastT * 100) / 100, 0, 0, 0, 0, 0, 0, 0]);
  editorDirty.value = true;
}

function removeCameraOffsetRow(shot: any, rIdx: number) {
  if (!Array.isArray(shot.plan?.camera?.offsets)) return;
  shot.plan.camera.offsets.splice(rIdx, 1);
  if (!shot.plan.camera.offsets.length) {
    delete shot.plan.camera.offsets;
    if (shot.plan.camera && Object.keys(shot.plan.camera).length === 0) {
      delete shot.plan.camera;
    }
  }
  editorDirty.value = true;
}

function moveEditorShot(idx: number, delta: number) {
  const next = idx + delta;
  if (next < 0 || next >= editorShots.value.length) return;
  const copy = [...editorShots.value];
  const [item] = copy.splice(idx, 1);
  copy.splice(next, 0, item);
  editorShots.value = copy;
  editorDirty.value = true;
}

function removeEditorShot(idx: number) {
  if (editorShots.value.length <= 1) return;
  editorShots.value.splice(idx, 1);
  editorDirty.value = true;
}

function buildShotObject(kind: "clip" | "reel" | "environment_shot", id: string, assetPath: string) {
  const safeId = id.trim() || `shot_${editorShots.value.length + 1}`;
  if (kind === "clip") {
    return { _uid: `s-${shotUidSeq++}`, id: safeId, kind: "clip", path: assetPath };
  }
  if (kind === "reel") {
    return {
      _uid: `s-${shotUidSeq++}`,
      id: safeId,
      kind: "reel",
      project: assetPath,
      options: { mode: "reel", frames: 24, spp: 16 },
    };
  }
  return {
    _uid: `s-${shotUidSeq++}`,
    id: safeId,
    kind: "environment_shot",
    set: assetPath,
    plan: {
      version: 1,
      size: [editorState.width || 1920, editorState.height || 1080],
      fps: editorState.fps || 24,
      frames: 24,
      taa: 4,
      shadow_samples: 8,
      air: true,
    },
  };
}

function appendEditorShot() {
  if (!addShotDraft.path.trim()) return;
  const id = addShotDraft.id.trim() || `shot_${editorShots.value.length + 1}`;
  editorShots.value.push(buildShotObject(addShotDraft.kind, id, addShotDraft.path.trim()));
  addShotDraft.id = "";
  addShotDraft.path = "";
  editorDirty.value = true;
}

function onPickCreateCatalog(ev: Event) {
  const sel = ev.target as HTMLSelectElement;
  if (sel.value) {
    createDraft.assetPath = sel.value;
    sel.value = "";
  }
}

function onPickAddShotCatalog(ev: Event) {
  const sel = ev.target as HTMLSelectElement;
  const val = sel.value;
  if (val) {
    addShotDraft.path = val;
    if (!addShotDraft.id) {
      const base = val.split("/").filter(Boolean).pop()?.replace(/\.[^.]+$/, "") || "shot";
      const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^[^a-zA-Z0-9]+/, "").slice(0, 24) || "shot";
      addShotDraft.id = `${cleaned}_${editorShots.value.length + 1}`;
    }
    sel.value = "";
  }
}

async function loadGlobalCatalog() {
  try {
    const res = await fetch("/api/editorial/catalog");
    if (res.ok) {
      const data = await readResponsePayload(res);
      if (data && Array.isArray(data.environments)) {
        globalCatalog.value = data;
      }
    }
  } catch {
    // Non-fatal catalog fetch.
  }
}

async function loadWorkspaceCatalog(wsId: string) {
  const seq = ++catalogSeq;
  activeCatalogController?.abort();
  const controller = new AbortController();
  activeCatalogController = controller;
  try {
    const wsQ = wsId ? `?workspace=${encodeURIComponent(wsId)}` : "";
    const res = await fetch(`/api/editorial/catalog${wsQ}`, { signal: controller.signal });
    if (seq !== catalogSeq) return;
    if (res.ok) {
      const data = await readResponsePayload(res);
      if (seq === catalogSeq && data && Array.isArray(data.environments)) {
        workspaceCatalog.value = data;
      }
    }
  } catch {
    // Non-fatal catalog fetch or expected abort on workspace switch.
  }
}

function toggleNewWorkspaceForm() {
  showCreateForm.value = !showCreateForm.value;
  if (showCreateForm.value) void loadGlobalCatalog();
}

function openShotEditorTab() {
  activeTab.value = "editor";
  void loadWorkspaceCatalog(activeWorkspaceId.value);
}

async function loadWorkspaces() {
  const seq = ++loadSeq;
  activeLoadController?.abort();
  const controller = new AbortController();
  activeLoadController = controller;

  loading.value = true;
  errorMsg.value = null;
  try {
    const res = await fetch("/api/editorial/workspaces", { signal: controller.signal });
    if (seq !== loadSeq) return;
    if (res.status === 403) {
      hostOnly.value = true;
      return;
    }
    const data = await readResponsePayload(res);
    if (seq !== loadSeq) return;
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    editorialRoot.value = data.editorialRoot || "";
    workspaces.value = Array.isArray(data.workspaces) ? data.workspaces : [];
    if (selectedId.value && !workspaces.value.some((w) => w.id === selectedId.value)) {
      selectedId.value = workspaces.value[0]?.id || "";
    } else if (!selectedId.value && workspaces.value.length) {
      selectedId.value = workspaces.value[0].id;
    }
    if (selectedId.value) {
      await loadWorkspace(selectedId.value);
    } else {
      detail.value = null;
    }
  } catch (err: any) {
    if (err?.name === "AbortError" || seq !== loadSeq) return;
    errorMsg.value = err?.message || String(err);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function loadWorkspace(id: string) {
  if (!id) {
    detail.value = null;
    return;
  }
  const seq = ++loadSeq;
  activeLoadController?.abort();
  const controller = new AbortController();
  activeLoadController = controller;

  loading.value = true;
  errorMsg.value = null;
  try {
    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(id)}`, {
      signal: controller.signal,
    });
    const data = await readResponsePayload(res);
    if (seq !== loadSeq) return;
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    currentTime.value = 0;
    applyServerDetail(data, { forceSyncEditor: true, resetPreview: true });
    if (activeTab.value === "editor") {
      void loadWorkspaceCatalog(data.id);
    }
  } catch (err: any) {
    if (err?.name === "AbortError" || seq !== loadSeq) return;
    selectedId.value = detail.value?.id || "";
    errorMsg.value = err?.message || String(err);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function cancelPendingWorkspaceLoad() {
  ++loadSeq;
  activeLoadController?.abort();
  activeLoadController = null;
  loading.value = false;
}

async function refreshAll() {
  await loadWorkspaces();
}

async function submitCreateWorkspace() {
  if (busy.value || loading.value || !createDraft.id || !createDraft.assetPath) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = "create";
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    const [w, h] = createDraft.res.split("x").map(Number);
    const initialShot = stripEditorUids([
      buildShotObject(createDraft.shotKind, createDraft.shotId || "shot_1", createDraft.assetPath),
    ])[0];
    if (initialShot.kind === "environment_shot" && typeof initialShot.plan === "object") {
      initialShot.plan.size = [w, h];
      initialShot.plan.fps = createDraft.fps;
    }
    const timeline = {
      schema: "bluedraft.editorial.v1",
      title: createDraft.title || createDraft.id,
      fps: createDraft.fps,
      size: [w, h],
      shots: [initialShot],
      audio: null,
      qa: { verify_sync: true, max_lag_ms: 8, verify_boundaries: true, verify_visual: true },
    };
    const res = await fetch("/api/editorial/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: createDraft.id,
        timeline,
        build: createDraft.build,
      }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) {
      if (data.workspace) {
        showCreateForm.value = false;
        applyServerDetail(data.workspace, { forceSyncEditor: true, resetPreview: true });
        if (activeTab.value === "editor") {
          void loadWorkspaceCatalog(data.workspace.id);
        }
        await loadWorkspacesListOnly();
      }
      throw Error(data.error || `HTTP ${res.status}`);
    }
    showCreateForm.value = false;
    applyServerDetail(data.workspace, { forceSyncEditor: true, resetPreview: true });
    if (activeTab.value === "editor") {
      void loadWorkspaceCatalog(data.workspace.id);
    }
    lastOperation.value = {
      label: `Created ${data.workspace.id}`,
      detail: data.created?.built ? `Built ${data.created.result?.revisionId}` : "Saved initial draft timeline.json",
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function saveTimeline(buildNow: boolean) {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value || !editorShots.value.length) return;
  if (!hasKnownEditorBase.value) {
    errorMsg.value = "Cannot save from an unknown editor base — reload the workspace first.";
    return;
  }
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = buildNow ? "timeline:build" : "timeline:save";
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    const baseTl = detail.value?.timeline || {};
    const nextTimeline = {
      schema: "bluedraft.editorial.v1",
      title: editorState.title || detail.value?.title || wsId,
      fps: Number(editorState.fps) || 24,
      size: [Number(editorState.width) || 1920, Number(editorState.height) || 1080],
      shots: stripEditorUids(editorShots.value),
      ...(baseTl.transitions?.length ? {transitions:baseTl.transitions} : {}),
      audio: baseTl.audio ?? null,
      ...(baseTl.finish ? { finish: baseTl.finish } : {}),
      qa: baseTl.qa ?? { verify_sync: true, max_lag_ms: 8, verify_boundaries: true, verify_visual: true },
    };
    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/timeline`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timeline: nextTimeline,
        ...(editorBaseTimelineSha256.value
          ? { expectedTimelineSha256: editorBaseTimelineSha256.value }
          : editorBaseTimelineAbsent.value
            ? { expectedTimelineAbsent: true }
            : {}),
        ...(editorBaseRevisionId.value ? { expectedRevisionId: editorBaseRevisionId.value } : {}),
        build: buildNow,
        label: buildNow ? "studio-edit" : undefined,
      }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) {
      if (data.savedDraft && data.timelineSha256) {
        editorBaseTimelineSha256.value = data.timelineSha256;
        editorBaseTimelineAbsent.value = false;
        if (data.workspace && detail.value?.id === data.workspace.id) {
          detail.value = data.workspace;
        }
      } else if (data.workspace && detail.value?.id === data.workspace.id) {
        // Conflict or validation error without overwriting draft: update detail telemetry ONLY,
        // preserving editorBase* guards so user must explicitly rebase before retrying!
        detail.value = data.workspace;
      }
      throw Error(data.error || `HTTP ${res.status}`);
    }
    applyServerDetail(data.workspace, { forceSyncEditor: true, resetPreview: buildNow });
    if (activeTab.value === "editor") {
      void loadWorkspaceCatalog(data.workspace.id);
    }
    lastOperation.value = buildNow
      ? {
          label: `Built ${data.updated?.result?.revisionId}`,
          detail: `${data.updated?.result?.timingsMs?.total ?? "?"} ms · ${data.updated?.result?.summary?.framesTraced ?? 0} traced / ${data.updated?.result?.summary?.framesCached ?? 0} cached`,
        }
      : {
          label: "Saved draft timeline.json",
          detail: `${editorShots.value.length} shots · Click Build & Promote when ready`,
        };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function submitReviewNote() {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value || isViewingHistorical.value || !noteDraft.text.trim()) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = "note:add";
  errorMsg.value = null;
  try {
    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(detail.value?.accepted?.revisionId ? { expectedRevisionId: detail.value.accepted.revisionId } : {}),
        frame: currentFrame.value,
        timeS: currentCanonicalFrameTime.value,
        text: noteDraft.text.trim(),
        severity: noteDraft.severity,
      }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    applyServerDetail(data.workspace, { forceSyncEditor: false });
    noteDraft.text = "";
    lastOperation.value = {
      label: `Pinned note @ f${data.note.frame}`,
      detail: `${data.note.severity.toUpperCase()} — ${data.note.text}`,
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function toggleNoteStatus(note: EditorialNote) {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value) return;
  cancelPendingWorkspaceLoad();
  const nextStatus = note.status === "resolved" ? "open" : "resolved";
  busy.value = true;
  busyAction.value = `note:${note.id}`;
  errorMsg.value = null;
  try {
    const res = await fetch(
      `/api/editorial/workspaces/${encodeURIComponent(wsId)}/notes/${encodeURIComponent(note.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(detail.value?.accepted?.revisionId ? { expectedRevisionId: detail.value.accepted.revisionId } : {}),
          status: nextStatus,
        }),
      },
    );
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    applyServerDetail(data.workspace, { forceSyncEditor: false });
    lastOperation.value = {
      label: nextStatus === "resolved" ? `Resolved note @ f${note.frame}` : `Reopened note @ f${note.frame}`,
      detail: note.text,
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function deleteNoteItem(noteId: string) {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = `note:del:${noteId}`;
  errorMsg.value = null;
  try {
    const res = await fetch(
      `/api/editorial/workspaces/${encodeURIComponent(wsId)}/notes/${encodeURIComponent(noteId)}`,
      { method: "DELETE" },
    );
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    applyServerDetail(data.workspace, { forceSyncEditor: false });
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function runExportDelivery(allowUnready: boolean) {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = "export";
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(detail.value?.accepted?.revisionId ? { expectedRevisionId: detail.value.accepted.revisionId } : {}),
        allowUnready,
        ...(exportProfiles.value.length ? { profiles: [...exportProfiles.value], socialFit: exportSocialFit.value } : {}),
        ...(exportIncludeExtras.value ? { includeExtras: true } : {}),
      }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    applyServerDetail(data.workspace, { forceSyncEditor: false });
    activeTab.value = "exports";
    const exp = data.export;
    const profCount = Array.isArray(exp.delivery?.profiles) ? exp.delivery.profiles.length : 0;
    lastOperation.value = {
      label: `Exported ${exp.revisionId}`,
      detail: `${exp.delivery?.releaseReady ? "RELEASE READY" : "WORKPRINT"} · film SHA ${exp.delivery?.video?.sha256?.slice(0, 12)}… · cover f${exp.delivery?.cover?.frame}${profCount ? ` · +${profCount} profile(s)` : ""}`,
    };
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function applyAudioMix() {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value || gainValidationError.value) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = "audio";
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    const masteringPayload =
      audioDraft.masteringPreset === "off"
        ? null
        : {
            target_lufs: Number(audioDraft.target_lufs),
            true_peak_db: Number(audioDraft.true_peak_db),
            highpass_hz: Number(audioDraft.highpass_hz),
            verify_loudness: Boolean(audioDraft.verify_loudness),
          };
    const duckingPayload = audioDraft.duckingEnabled
      ? {
          threshold_db: Number(audioDraft.duck_threshold_db),
          max_reduction_db: Number(audioDraft.duck_max_db),
        }
      : null;
    const prevCfg = detail.value?.accepted?.audioConfig || detail.value?.timeline?.audio || null;
    const hadMastering = Boolean(prevCfg?.mastering && prevCfg.mastering.enabled !== false);
    const hadDucking = Boolean(prevCfg?.ducking && prevCfg.ducking.enabled !== false);
    const hadScoreFit = Boolean(prevCfg?.score_fit);
    const hadStems = Boolean(prevCfg?.export_stems);

    const payload: Record<string, any> = {
      ...(detail.value?.accepted?.revisionId ? { expectedRevisionId: detail.value.accepted.revisionId } : {}),
      effects_db: audioDraft.effects_db,
      score_db: audioDraft.score_db,
      master_gain_db: audioDraft.master_gain_db,
    };
    if (masteringPayload !== null || hadMastering) payload.mastering = masteringPayload;
    if (duckingPayload !== null || hadDucking) payload.ducking = duckingPayload;
    if (audioDraft.score_fit_mode !== "strict") payload.score_fit = audioDraft.score_fit_mode;
    else if (hadScoreFit) payload.score_fit = null;
    if (audioDraft.export_stems || hadStems) payload.export_stems = Boolean(audioDraft.export_stems);

    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/audio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    currentTime.value = 0;
    // Preserve dirty unsaved shot edits and editorBase* guards when remixing audio!
    applyServerDetail(data.workspace, { forceSyncEditor: false, resetPreview: true });
    const r = data.result;
    const syncInfo = r.qa?.audio?.sync;
    const lagStr =
      syncInfo?.enabled === false
        ? "sync off"
        : syncInfo?.maxAbsoluteLagMs != null
          ? `lag ${syncInfo.maxAbsoluteLagMs} ms`
          : "audio verified";
    const conflictNote = r.draftConflict ? ` · draft preserved (${r.draftConflict})` : "";
    lastOperation.value = {
      label: `Promoted ${r.revisionId}`,
      detail: `${r.timingsMs?.total ?? "?"} ms · ${r.summary?.framesTraced ?? 0} frames traced · ${r.summary?.timelinePictureCacheHit ? "picture cached (-c:v copy)" : "picture built"} · ${lagStr}${conflictNote}`,
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function applyPictureFinish(clearAll: boolean) {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = "finish";
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    let finishPayload: Record<string, any> | null = null;
    if (!clearAll) {
      const prev = detail.value?.accepted?.finishConfig || detail.value?.timeline?.finish || null;
      const existingRestTitles =
        Array.isArray(prev?.titles) && prev.titles.length > 1 ? prev.titles.slice(1) : [];
      const titles: any[] = [];
      if (finishDraft.titleText.trim()) {
        const startS = Math.min(0.45, Math.max(0, Number(finishDraft.fade_in_s || 0) * 0.5));
        titles.push({
          id: "opening_title",
          text: finishDraft.titleText.trim(),
          ...(finishDraft.titleSubtitle.trim() ? { subtitle: finishDraft.titleSubtitle.trim() } : {}),
          start_s: Math.round(startS * 100) / 100,
          end_s: Math.round((startS + Math.max(0.5, Number(finishDraft.titleDurationS || 2.6))) * 100) / 100,
          fade_s: 0.4,
          position: "center",
        });
      }
      titles.push(...existingRestTitles);
      finishPayload = {
        preset: finishDraft.preset,
        grade: {
          ...(prev?.grade && typeof prev.grade === "object" ? prev.grade : {}),
          exposure_ev: Number(finishDraft.exposure_ev),
          contrast: Number(finishDraft.contrast),
          saturation: Number(finishDraft.saturation),
          vignette: Number(finishDraft.vignette),
        },
        ...(prev?.lut ? { lut: prev.lut } : {}),
        letterbox: finishDraft.letterbox,
        fade_in_s: Number(finishDraft.fade_in_s || 0),
        fade_out_s: Number(finishDraft.fade_out_s || 0),
        ...(Array.isArray(prev?.dip_cuts) && prev.dip_cuts.length ? { dip_cuts: prev.dip_cuts } : {}),
        ...(titles.length ? { titles } : {}),
        ...(prev?.captions ? { captions: prev.captions } : {}),
        storyboard: Boolean(finishDraft.storyboard),
      };
    }

    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/finish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(detail.value?.accepted?.revisionId ? { expectedRevisionId: detail.value.accepted.revisionId } : {}),
        finish: finishPayload,
        label: clearAll ? "finish-raw" : `finish-${finishDraft.preset}`,
      }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    currentTime.value = 0;
    applyServerDetail(data.workspace, { forceSyncEditor: false, resetPreview: true });
    const r = data.result;
    lastOperation.value = {
      label: clearAll ? `Cleared Finish (${r.revisionId})` : `Finished ${r.revisionId}`,
      detail: `${r.timingsMs?.total ?? "?"} ms · ${r.summary?.framesTraced ?? 0} frames traced · ${clearAll ? "raw render restored" : `${finishDraft.preset} · ${finishDraft.letterbox}`}`,
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function runIncrementalBuild() {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = "build";
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/build`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "studio-rebuild" }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    currentTime.value = 0;
    applyServerDetail(data.workspace, { forceSyncEditor: false, resetPreview: true });
    const r = data.result;
    lastOperation.value = {
      label: `Built ${r.revisionId}`,
      detail: `${r.timingsMs?.total ?? "?"} ms · ${r.summary?.framesTraced ?? 0} traced / ${r.summary?.framesCached ?? 0} cached`,
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function rollbackTo(revisionId: string) {
  const wsId = activeWorkspaceId.value;
  if (!wsId || busy.value || loading.value) return;
  cancelPendingWorkspaceLoad();
  busy.value = true;
  busyAction.value = `rollback:${revisionId}`;
  errorMsg.value = null;
  lastOperation.value = null;
  try {
    const res = await fetch(`/api/editorial/workspaces/${encodeURIComponent(wsId)}/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revisionId }),
    });
    const data = await readResponsePayload(res);
    if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
    currentTime.value = 0;
    applyServerDetail(data.workspace, { forceSyncEditor: true, resetPreview: true });
    lastOperation.value = {
      label: `Rolled back to ${revisionId}`,
      detail: "SHA-256 verified and atomically promoted to accepted.json + current",
    };
    await loadWorkspacesListOnly();
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
    busyAction.value = null;
  }
}

async function loadWorkspacesListOnly() {
  try {
    const res = await fetch("/api/editorial/workspaces");
    const data = await readResponsePayload(res);
    if (res.ok && Array.isArray(data.workspaces)) {
      workspaces.value = data.workspaces;
    }
  } catch {
    // Non-fatal sidebar count refresh.
  }
}

function seekTo(sec: number) {
  const el = videoEl.value;
  if (!Number.isFinite(sec)) return;
  const clamped = Math.max(0, sec);
  if (el && el.readyState >= 1) {
    el.currentTime = clamped;
  } else {
    pendingSeekSec.value = clamped;
  }
  currentTime.value = clamped;
}

function seekToFrame(frame: number, fallbackTimeS?: number) {
  const baseSec =
    Array.isArray(activePicturePts.value) && Number.isFinite(activePicturePts.value[frame])
      ? activePicturePts.value[frame]
      : Number.isFinite(fallbackTimeS)
        ? Number(fallbackTimeS)
        : frame / Math.max(1, effectiveFps.value);
  // Nudge +0.1ms inside the frame interval so HTMLVideoElement always presents exact `frame`.
  seekTo(baseSec + 1e-4);
}

function seekToNote(note: EditorialNote) {
  const acceptedId = detail.value?.accepted?.revisionId ?? null;
  if (note.revisionId && note.revisionId !== acceptedId) {
    const matchRev = detail.value?.revisions.find((r) => r.revisionId === note.revisionId && !r.corrupt);
    if (matchRev) {
      const targetFps = Number(matchRev.qa?.video?.fps || effectiveFps.value || 24);
      const targetSec = canonicalTimeForFrame(note.frame, targetFps, matchRev.picturePts || null) + 1e-4;
      if (previewRevisionId.value !== matchRev.revisionId) {
        previewRevisionId.value = matchRev.revisionId;
        pendingSeekSec.value = targetSec;
        currentTime.value = targetSec;
        return;
      }
      seekTo(targetSec);
      return;
    }
  }
  if (previewRevisionId.value !== null) {
    const targetSec = canonicalTimeForFrame(note.frame, effectiveFps.value, detail.value?.accepted?.picturePts || null) + 1e-4;
    previewRevisionId.value = null;
    pendingSeekSec.value = targetSec;
    currentTime.value = targetSec;
    return;
  }
  seekToFrame(note.frame, note.timeS);
}

function returnToAcceptedPreview() {
  previewRevisionId.value = null;
  pendingSeekSec.value = 0;
  currentTime.value = 0;
}

function onVideoLoadedMetadata() {
  if (pendingSeekSec.value !== null && videoEl.value) {
    const target = Math.max(0, pendingSeekSec.value);
    pendingSeekSec.value = null;
    videoEl.value.currentTime = target;
    currentTime.value = target;
  }
}

function stepFrame(delta: number) {
  const next = Math.max(0, Math.min(Math.max(0, totalFramesCount.value - 1), currentFrame.value + delta));
  const sec = canonicalTimeForFrame(next, effectiveFps.value, activePicturePts.value);
  seekTo(sec + 1e-4);
}

function onTimeUpdate() {
  if (videoEl.value) currentTime.value = videoEl.value.currentTime;
}

function onGlobalKeydown(ev: KeyboardEvent) {
  if (ev.key === "Escape" && !busy.value && !liveShot.value) {
    ev.preventDefault();
    emit("close");
  }
}

watch(
  () => props.initialWorkspace,
  (val) => {
    if (!hostOnly.value && val && !busy.value && val !== selectedId.value) {
      selectedId.value = val;
      void loadWorkspace(val);
    }
  },
);

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  dismiss.value?.focus();
  if (!hostOnly.value) void loadWorkspaces().then(()=>{
    const id=new URLSearchParams(location.search).get("shot");
    if(id && props.initialWorkspace===activeWorkspaceId.value && liveShots.value.some(s=>s.id===id))startLiveShot(id);
  });
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  if (opener instanceof HTMLElement) queueMicrotask(() => opener.focus());
  activeLoadController?.abort();
  activeCatalogController?.abort();
});
</script>

<style scoped>
.ed-draft-caption {display:flex;align-items:center;gap:10px;font-size:12px;color:var(--text-muted)}
.ed-draft-caption strong {font-weight:600;border-radius:8px;padding:5px 9px;background:var(--cyan-soft);color:var(--cyan)}
.ed-preview-still {position:relative;width:100%;height:100%;background:linear-gradient(130deg,#19243c,#0d121d);border:0;cursor:pointer;color:white;display:grid;place-items:center}
.ed-preview-still img {position:absolute;inset:0;height:100%;width:100%;object-fit:contain}
.ed-preview-still span {display:flex;gap:8px;align-items:center;padding:10px 14px;border:1px solid #ffffff45;border-radius:20px;background:#101621ca;position:relative;font-size:13px}
.ed-preview-still img+span {align-self:end;margin-bottom:12px}
.ed-live-shots {
  display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:10px 12px;
  border-bottom:1px solid var(--border-subtle); color:var(--text-muted); font-size:12px;
}
.ed-live-shots button{max-width:100%;overflow:hidden}
.editorial-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(6, 10, 18, 0.82);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: stretch;
  justify-content: center;
  padding: 16px;
}
.editorial-shell {
  width: min(1440px, 100%);
  height: 100%;
  background: var(--bg-root);
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: var(--shadow-soft);
  color: var(--text-main);
}
.ed-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}
.ed-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ed-brand h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}
.ed-badge {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--cyan-soft);
  color: var(--cyan);
  letter-spacing: 0.05em;
}
.ed-verify-pill,
.ed-pill {
  font-size: 10px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: 999px;
  letter-spacing: 0.04em;
}
.ed-verify-pill.pass,
.ed-pill.pass {
  background: var(--green-soft);
  color: var(--green);
}
.ed-verify-pill.fail,
.ed-pill.fail {
  background: var(--red-soft);
  color: var(--red);
}
.ed-pill.warn {
  background: var(--amber-soft);
  color: var(--amber);
}
.ed-header-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  max-width: 100%;
}
.ed-select-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
  min-width: 0;
  max-width: 100%;
}
.ed-select-wrap select,
.ed-field select,
.ed-field input,
.ed-quick-pin input,
.ed-quick-pin select,
.ed-add-shot-bar select,
.ed-add-shot-bar input,
.ed-shot-id-input {
  height: var(--ctrl-sm);
  padding: 0 10px;
  border-radius: var(--radius-ctrl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  font-size: 12px;
  max-width: 100%;
  min-width: 0;
}
.ed-btn {
  height: var(--ctrl-sm);
  padding: 0 12px;
  border-radius: var(--radius-ctrl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}
.ed-btn:hover:not(:disabled) {
  border-color: var(--border-strong);
}
.ed-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ed-btn.primary {
  background: var(--primary-bg);
  border-color: transparent;
  color: var(--primary-fg);
}
.ed-btn.primary:hover:not(:disabled) {
  background: var(--primary-hover);
}
.ed-btn.danger {
  color: var(--red);
}
.ed-btn.full {
  width: 100%;
  height: var(--ctrl-md);
}
.ed-btn.sm {
  height: 26px;
  padding: 0 9px;
  font-size: 11px;
}
.ed-btn.xs {
  height: 22px;
  padding: 0 6px;
  font-size: 10px;
}
.ed-btn-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ed-banner {
  padding: 8px 18px;
  font-size: 12px;
  border-bottom: 1px solid var(--border-subtle);
}
.ed-banner-flex {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ed-banner.error {
  background: var(--red-soft);
  color: var(--red);
}
.ed-banner.warn {
  background: var(--amber-soft);
  color: var(--amber);
}
.ed-banner.success {
  background: var(--green-soft);
  color: var(--green);
}
.ed-verdict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 18px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}
.ed-verdict-row :deep(.verdict-strip) {
  flex: 1;
  min-width: min(260px, 100%);
}
.ed-craft-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ed-filmqa-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
}
.ed-filmqa-chip.pass {
  background: var(--green-soft);
  color: var(--green);
}
.ed-filmqa-chip.fail {
  background: var(--red-soft);
  color: var(--red);
}
.ed-filmqa-chip.info {
  background: var(--cyan-soft);
  color: var(--cyan);
}
.ed-create-drawer {
  padding: 12px 18px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border-subtle);
  max-height: 55vh;
  overflow: auto;
}
.ed-create-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ed-create-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ed-create-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}
.ed-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-muted);
  min-width: 0;
}
.ed-field-wide {
  grid-column: span 2;
}
.ed-input-combo {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.ed-input-combo input {
  flex: 1;
  min-width: 140px;
}
.ed-input-combo select {
  max-width: 100%;
}
.ed-create-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ed-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
  cursor: pointer;
}
.ed-check-inline {
  align-self: flex-end;
  height: var(--ctrl-sm);
}
.ed-hist-banner {
  border-radius: 8px;
  margin-bottom: 8px;
  padding: 6px 10px;
}
.ed-drift-warn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.ed-inline-warn {
  padding: 6px 8px;
  border-radius: var(--radius-ctrl);
  background: var(--amber-soft);
  color: var(--amber);
  font-size: 11px;
}
.ed-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 36px;
  color: var(--text-muted);
  text-align: center;
}
.ed-intro-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}
.ed-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 14px;
  padding: 14px 18px;
  overflow: auto;
}
@media (max-width: 980px) {
  .ed-body {
    grid-template-columns: 1fr;
  }
  .ed-field-wide {
    grid-column: span 1;
  }
}
.ed-main,
.ed-rail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.ed-player-card,
.ed-card {
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-card);
  padding: 12px 14px;
}
.ed-video-stage {
  background: #000;
  border-radius: 10px;
  overflow: hidden;
  width: 100%;
  height: 340px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ed-video {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.ed-video-placeholder {
  color: var(--text-muted);
  font-size: 13px;
  padding: 16px;
  text-align: center;
}
.ed-telemetry-bar {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.ed-stat {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ed-stat span {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.ed-stat strong {
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ed-playhead-ctrl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ed-step-btns {
  display: inline-flex;
  gap: 4px;
}
.ed-quick-pin {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}
.ed-pin-tag {
  font-size: 11px;
  font-weight: 700;
  color: var(--cyan);
}
.ed-quick-pin input {
  flex: 1;
  min-width: 180px;
}
.ed-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.ed-tab {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-ctrl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.ed-tab.active {
  background: var(--bg-card);
  color: var(--text-main);
  border-color: var(--cyan);
}
.ed-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.ed-card-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ed-sub {
  font-size: 11px;
  color: var(--text-muted);
}
.ed-track-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ed-track-bar {
  display: flex;
  gap: 6px;
  overflow-x: auto;
}
.ed-pin-rail {
  position: relative;
  height: 24px;
  background: var(--bg-elev);
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
}
.ed-pin-dot {
  position: absolute;
  top: 2px;
  transform: translateX(-50%);
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  border: none;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 700;
  cursor: pointer;
}
.ed-pin-dot.blocker {
  background: var(--red);
  color: #fff;
}
.ed-pin-dot.note {
  background: var(--amber);
  color: #111;
}
.ed-shot-seg {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--radius-ctrl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  cursor: pointer;
  min-width: 0;
  text-align: left;
}
.ed-shot-seg.cached {
  border-left: 3px solid var(--green);
}
.ed-shot-seg.rendered {
  border-left: 3px solid var(--cyan);
}
.ed-shot-name {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.ed-shot-meta {
  font-size: 10px;
  color: var(--text-muted);
}
.ed-defect-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ed-defect-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-ctrl);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}
.ed-boundaries-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: 10px;
}
.ed-boundary-card {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 8px 10px;
  cursor: pointer;
}
.ed-boundary-card:hover {
  border-color: var(--border-strong);
}
.ed-boundary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 8px;
}
.ed-boundary-thumbs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.ed-boundary-thumbs figure {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ed-boundary-thumbs img {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: 6px;
  background: #000;
}
.ed-boundary-thumbs figcaption {
  font-size: 10px;
  color: var(--text-muted);
}
.ed-editor-meta-grid {
  display: grid;
  grid-template-columns: 2fr 1fr 1fr 1fr;
  gap: 8px;
  margin-bottom: 12px;
}
@media (max-width: 720px) {
  .ed-editor-meta-grid {
    grid-template-columns: 1fr 1fr;
  }
}
.ed-shot-editor-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
}
.ed-shot-card {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ed-shot-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ed-shot-id-input {
  flex: 1;
  font-weight: 600;
}
.ed-shot-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
}
.ed-shot-fields-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ed-offsets-box {
  background: var(--bg-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ed-offsets-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
}
.ed-offsets-table {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ed-offset-row {
  display: grid;
  grid-template-columns: repeat(8, minmax(46px, 1fr)) auto;
  gap: 4px;
  align-items: end;
}
@media (max-width: 760px) {
  .ed-offset-row {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
.ed-kf-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 9px;
  color: var(--text-muted);
}
.ed-kf-cell input {
  height: 24px;
  padding: 0 4px;
  font-size: 11px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  width: 100%;
}
.ed-add-shot-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.ed-id-sm {
  width: 120px;
}
.ed-path-grow {
  flex: 1;
  min-width: 160px;
}
.ed-exports-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: 10px;
}
.ed-export-card {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.ed-export-cover {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  background: #000;
}
.ed-export-info {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ed-export-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.ed-filter-pills {
  display: inline-flex;
  gap: 4px;
}
.ed-notes-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 260px;
  overflow: auto;
}
.ed-note-item {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-left: 3px solid var(--amber);
  border-radius: var(--radius-ctrl);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ed-note-item.blocker {
  border-left-color: var(--red);
}
.ed-note-item.resolved {
  border-left-color: var(--green);
  opacity: 0.78;
}
.ed-note-top,
.ed-note-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ed-note-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-word;
}
.ed-audio-form,
.ed-finish-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ed-storyboard-link {
  display: block;
}
.ed-storyboard-img {
  width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #0b101b;
  display: block;
}
.ed-delivery-profiles-bar {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 10px 12px;
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ed-delivery-profiles-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.ed-profile-checks {
  display: flex;
  align-items: center;
  gap: 10px 14px;
  flex-wrap: wrap;
}
.ed-social-fit-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.ed-social-fit-inline select {
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  font-size: 11px;
}
.ed-export-profiles-row {
  padding-top: 4px;
  border-top: 1px solid var(--border-subtle);
}
.ed-compare-controls {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 10px;
  margin-bottom: 12px;
  align-items: end;
}
@media (max-width: 820px) {
  .ed-compare-controls {
    grid-template-columns: 1fr;
  }
}
.ed-frame-input {
  width: 68px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  color: var(--text-main);
  font-size: 11px;
}
.ed-wipe-stage {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}
.ed-wipe-viewport {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 8px;
  overflow: hidden;
  background: #000;
  border: 1px solid var(--border-subtle);
}
.ed-wipe-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.ed-wipe-overlay {
  position: absolute;
  inset: 0;
}
.ed-wipe-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: #fff;
  box-shadow: 0 0 8px rgba(0, 0, 0, 0.85);
  pointer-events: none;
}
.ed-wipe-tag {
  position: absolute;
  top: 8px;
  padding: 3px 7px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(6, 10, 18, 0.78);
  color: #f8fafc;
}
.ed-wipe-tag.left {
  left: 8px;
}
.ed-wipe-tag.right {
  right: 8px;
}
.ed-wipe-slider-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ed-wipe-slider-row input[type="range"] {
  flex: 1;
  accent-color: var(--cyan);
}
.ed-compare-img-wrap {
  margin-bottom: 12px;
}
.ed-compare-img {
  width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: #0c111b;
  display: block;
}
.ed-compare-matrix {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 8px;
}
.ed-cmp-cell {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 7px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ed-cmp-cell span {
  font-size: 10px;
  color: var(--text-muted);
  text-transform: uppercase;
}
.ed-cmp-cell strong {
  font-size: 11px;
}
.ed-slider-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ed-slider-label {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
}
.ed-slider-row input[type="range"] {
  width: 100%;
  accent-color: var(--cyan);
}
.ed-mastering-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
}
.ed-mastering-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 8px;
  align-items: end;
}
.ed-mastering-subrow {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid var(--border-subtle);
}
.ed-check-sm {
  font-size: 11px;
}
.ed-check-bottom {
  padding-bottom: 6px;
}
.ed-audio-levels {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--text-muted);
  padding: 6px 8px;
  background: var(--bg-elev);
  border-radius: var(--radius-ctrl);
}
.ed-audio-levels > div {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.ed-history-card {
  flex: 1;
  min-height: 180px;
  display: flex;
  flex-direction: column;
}
.ed-rev-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: auto;
}
.ed-rev-item {
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-ctrl);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ed-rev-item.active {
  border-color: color-mix(in srgb, var(--green) 55%, transparent);
}
.ed-rev-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ed-rev-id {
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ed-rev-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 10px;
  color: var(--text-muted);
}
.ed-muted-note {
  font-size: 12px;
  color: var(--text-muted);
}
.mono {
  font-family: var(--font-mono);
}
.ok-text {
  color: var(--green);
}
.warn-text {
  color: var(--amber);
}
.err-text {
  color: var(--red);
}
.ed-intro {
  overflow: auto;
  justify-content: flex-start;
  padding: 22px;
  background: radial-gradient(ellipse at 50% 32%, #748cff15, transparent 65%);
}
.ed-intro > div {
  margin: auto;
  max-width: 440px;
  width: 100%;
}
.ed-intro h3 {
  font-size: clamp(23px, 3vw, 32px);
  line-height: 1.1;
  letter-spacing: -0.045em;
  color: var(--text-main);
  text-wrap: balance;
  margin: 25px 0 12px;
}
.ed-intro p {
  font-size: 15px;
  line-height: 1.58;
  text-wrap: pretty;
  margin: 0 auto 20px;
}
.ed-intro .see-scenes {
  background: #3455ed;
  color: white;
  min-height: 46px;
  border-radius: 14px;
  font-size: 15px;
  padding: 10px 22px;
}
.ed-intro details {
  margin-top: 20px;
  font-size: 13px;
}
.ed-intro summary {
  cursor: pointer;
  padding: 10px;
}
.ed-intro details p {
  font-size: 13px;
  margin: 5px 0;
}
.ed-intro code {
  display: block;
  overflow-wrap: anywhere;
  user-select: text;
  text-align: left;
  padding: 12px;
  background: var(--bg-panel);
  border-radius: 10px;
}
.cut-card {
  position: relative;
  width: min(240px, 100%);
  height: 98px;
  display: flex;
  gap: 3px;
  background: #10152b;
  box-shadow: 0 18px 32px -14px #2433728a;
  padding: 9px 9px 29px;
  margin: 0 auto;
  border-radius: 16px;
  transform: rotate(-4deg);
}
.cut-card i {
  border-radius: 6px;
  flex: 1;
  background: radial-gradient(circle at 70% 68%, #ffebce 15%, transparent 16%), linear-gradient(22deg, #3853ad, #ff9e85 40%, #9265aa);
}
.cut-card i:nth-child(2) {
  flex: 1.6;
  background: radial-gradient(100% 136% at 15% 162%, #2e347d 65%, transparent 66%), linear-gradient(166deg, #769df5, #9de9fa 58%, #546adb 59%);
}
.cut-card i:last-of-type {
  background: radial-gradient(circle at 49% 44%, #fff 0, #8aacff 14%, #5044a5 50%, #301856);
}
.cut-card:after {
  content: "";
  position: absolute;
  left: 10px;
  bottom: 10px;
  height: 12px;
  right: 10px;
  background: repeating-linear-gradient(90deg, #879fff 0 2px, transparent 2px 4px);
  clip-path: polygon(0 40%, 10% 0, 25% 40%, 40% 12%, 49% 43%, 60% 0, 74% 35%, 90% 12%, 100% 43%, 100% 70%, 90% 90%, 75% 66%, 60% 100%, 44% 59%, 39% 87%, 24% 68%, 100% 100%, 0 65%);
}
.cut-card b {
  position: absolute;
  top: -4px;
  bottom: -3px;
  width: 2px;
  left: 55%;
  background: #fff;
  z-index: 1;
  box-shadow: 0 0 4px #1c215e;
}
.cut-card b:before {
  content: "";
  position: absolute;
  left: -4px;
  width: 10px;
  height: 10px;
  background: white;
  border-radius: 3px 3px 6px 6px;
}
@media (max-width: 600px) {
  .ed-header {
    padding: 10px 12px;
    gap: 6px;
  }
  .ed-header .ed-brand h2 {
    font-size: 16px;
  }
  .ed-header .ed-btn {
    min-height: 40px;
  }
  .ed-header .ed-brand {
    gap: 5px;
  }
  .ed-intro {
    padding: 16px;
  }
  .ed-video-stage {
    height: 220px;
  }
}
</style>
