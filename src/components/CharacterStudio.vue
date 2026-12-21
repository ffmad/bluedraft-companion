<template>
  <section ref="studioRoot" class="char-studio" :class="{ 'film-mode': filmOpen && take }" aria-label="Human Character Studio" @drop.prevent.stop @keydown.esc.stop="filmOpen ? (filmOpen = false) : emit('close')">
    <FilmStage
      v-if="filmOpen && take"
      :catalog
      :source="take.glbUrl"
      :clip="0"
      :camera="currentTrackedCamera"
      @close="filmOpen = false"
    />
    <template v-else>
      <header class="cs-header">
        <div class="cs-head-left">
          <button type="button" class="cs-back" :disabled="busy" @click="emit('close')">{{ backLabel || "← Direction" }}</button>
          <strong>Human studio</strong>
        </div>
        <select
          v-if="takes.length"
          class="cs-take-select"
          aria-label="Recent character takes"
          :value="take?.takeId || ''"
          :disabled="busy"
          @change="selectTake(($event.target as HTMLSelectElement).value)"
        >
          <option value="" disabled>Recent rehearsals</option>
          <option v-for="row in takes" :key="row.takeId" :value="row.takeId">
            {{
              row.integrityOk === false
                ? `${row.title || row.takeId} · stale`
                : row.needsRecheck
                  ? `${row.title || row.takeId} · needs recheck`
                  : row.mode === "dialogue"
                    ? row.title
                    : `${row.title}${row.emotion ? ` · ${String(row.emotion).replaceAll("_", " ")}` : ""}`
            }}
          </option>
        </select>
        <div v-if="take" class="cs-head-actions">
          <a
            v-if="take.integrityOk !== false"
            class="link-btn"
            :href="take.glbUrl"
            :download="`${take.actorId}.glb`"
          >Download GLB ↓</a>
          <button
            v-else
            type="button"
            disabled
            title="Cannot download a stale or modified take"
          >Download GLB ↓</button>
          <button
            type="button"
            :disabled="busy || savingProject || take.integrityOk === false || !isTakeVerified"
            @click="saveToProjects"
          >{{ savingProject ? "Saving…" : savedProjectId ? "Saved ✓" : "Save to Projects" }}</button>
          <button
            type="button"
            class="blue"
            :disabled="busy || take.integrityOk === false"
            @click="filmOpen = true"
          >Edit shots ↗</button>
        </div>
      </header>

      <div v-if="error" class="alert" role="alert">{{ error }}</div>
      <div v-if="notice" class="notice-bar" role="status">{{ notice }}</div>
      <div v-if="busy" class="working" role="status">{{ busyLabel }}</div>

      <div v-if="!phase4Available && !take && loaded" class="upgrade-banner" role="status">
        <strong>Phase 4 CLI capabilities not detected on current binary</strong>
        <p>{{ capabilityError || "Switch BLUEDRAFT_BIN to a Phase 4 build with export_human_glb, face_perform, and human_perform to compile live characters." }}</p>
      </div>

      <div class="work">
        <div class="char-stage-pane">
          <div class="stagebar">
            <div class="stage-meta">
              <strong>{{ take ? take.title : "Live Anatomical Character" }}</strong>
              <span v-if="take && take.integrityOk !== false">
                {{ take.counts?.bones ?? 26 }} bones
                <template v-if="take.counts?.finger_joints"> · {{ take.counts.finger_joints }} finger joints</template>
                · {{ take.counts?.morph_targets ?? 18 }} morphs
                <template v-if="take.counts?.ponytail_segments"> · 3D ponytail</template>
                <template v-if="take.counts?.glasses_triangles"> · glasses</template>
                <template v-if="take.counts?.terrain_triangles"> · 3D {{ take.terrainKind }}</template>
                <template v-if="take.counts?.stage_prop_triangles"> · {{ take.actionPreset === "sit_bench" ? "3D bench" : "3D plinth" }}</template>
              </span>
              <span v-else-if="take && take.integrityOk === false">
                Integrity check failed ({{ take.integrityError || "stale file" }})
              </span>
            </div>
            <div v-if="take && take.integrityOk !== false" class="shot-switch" role="group" aria-label="Camera framing">
              <button
                v-if="take.mode === 'dialogue'"
                type="button"
                class="autocut-btn"
                :aria-pressed="autoCutSpeaker"
                @click="toggleAutoCut"
              >Auto-cut</button>
              <button
                v-for="shot in activeShotButtons"
                :key="shot.id"
                type="button"
                :aria-pressed="shotKind === shot.id"
                @click="selectShot(shot.id)"
              >{{ shot.label }}</button>
            </div>
          </div>

          <div
            ref="pictureEl"
            class="picture"
            @pointerdown="userOrbited = true"
            @wheel.passive="userOrbited = true"
          >
            <SceneExplore
              v-if="take && take.integrityOk !== false"
              ref="viewer"
              :key="take.takeId"
              :src="take.glbUrl"
              :entry="activeCamera"
              :director="true"
              :animated="true"
              :bones="showBones"
              :rate="playbackRate"
              :floor="0"
              @ready="onViewerReady"
              @position="onPosition"
              @error="error = $event"
            />
            <div v-else-if="take && take.integrityOk === false" class="empty-stage">
              <div class="empty-card">
                <small>TAKE INTEGRITY MISMATCH</small>
                <h2>Saved take is stale or modified</h2>
                <p>
                  This take failed SHA-256 / report verification ({{ take.integrityError || "modified file" }}) and cannot be previewed or exported to Projects. Rehearse a fresh take or select another verified rehearsal.
                </p>
                <button
                  type="button"
                  class="blue launch-btn"
                  :disabled="busy || !phase4Available"
                  @click="rehearse"
                >Compile fresh rehearsal →</button>
              </div>
            </div>
            <div v-else class="empty-stage">
              <div class="empty-card">
                <small>PURE-RUST BIOMECHANICS · LIVE EYES · ARKIT-52 · BRAIN-FIRST</small>
                <h2>Direct an expressive human performance</h2>
                <p>
                  Configure proportions, terrain (flat, ramp, stairs), emotion, autonomic pupil lighting, and
                  spoken dialogue. Design Brain applies your scoped consented style defaults before compiling
                  a verified 26-bone + 18-morph + eye-tracked glTF 2.0 character.
                </p>
                <button
                  type="button"
                  class="blue launch-btn"
                  :disabled="busy || !phase4Available"
                  @click="rehearse"
                >Rehearse Aria (walk, reach &amp; smile) →</button>
              </div>
            </div>
            <div v-if="take && take.integrityOk !== false" class="inset-bar">
              <span class="inset">
                {{ playing ? "Playing" : "Paused" }} · {{ shotLabel }}
                <template v-if="playbackRate !== 1"> · {{ playbackRate }}×</template>
                <template v-if="take.brainPlan?.memory_applied"> · Brain style active</template>
              </span>
              <button
                v-if="userOrbited"
                type="button"
                class="relock-btn"
                @click="relockCamera"
              >Re-lock camera</button>
            </div>
            <div v-if="activeSubtitle && take?.integrityOk !== false" class="subtitle-ribbon" role="status">
              <strong>{{ activeSubtitle.speaker }}</strong>
              <span>“{{ activeSubtitle.text }}”</span>
            </div>
          </div>

          <div v-if="take && take.integrityOk !== false" class="transport">
            <button type="button" class="play" :disabled="!viewerReady" @click="viewer?.togglePlay()">
              {{ playing ? "Pause" : "Play" }}
            </button>
            <button type="button" class="t-mini" :disabled="!viewerReady" title="Previous frame" aria-label="Previous frame" @click="stepFrame(-1)">−1f</button>
            <button type="button" class="t-mini" :disabled="!viewerReady" title="Next frame" aria-label="Next frame" @click="stepFrame(1)">+1f</button>
            <time>{{ time.toFixed(2) }} s</time>
            <input
              type="range"
              min="0"
              :max="take.duration_s || 2.6"
              step="0.01"
              :value="time"
              aria-label="Character rehearsal time"
              @input="viewer?.jump(Number(($event.target as HTMLInputElement).value))"
            />
            <time>{{ Number((take.duration_s || 2.6).toFixed(2)) }} s</time>
            <button
              type="button"
              class="t-mini"
              :aria-pressed="playbackRate !== 1"
              title="Toggle playback speed (1× / 0.5× / 0.25×)"
              @click="cycleRate"
            >{{ playbackRate }}×</button>
            <button
              type="button"
              class="t-mini"
              :aria-pressed="showBones"
              title="Toggle 3D skeleton overlay (B)"
              @click="showBones = !showBones"
            >Rig</button>
          </div>
          <div v-if="take && take.integrityOk !== false" class="kbd-hint" aria-hidden="true">
            <span><kbd>Space</kbd> Play/Pause</span>
            <span><kbd>←</kbd><kbd>→</kbd> Step frame</span>
            <span><kbd>1</kbd>–<kbd>{{ activeShotButtons.length }}</kbd> Camera</span>
            <span><kbd>B</kbd> Rig</span>
            <span><kbd>R</kbd> Re-lock</span>
          </div>

          <div v-if="take" class="metrics-strip">
            <span class="pill" :class="take.integrityOk === false || take.needsRecheck ? 'warn' : isTakeVerified ? 'ok' : 'warn'">
              {{
                take.integrityOk === false
                  ? "STALE / MODIFIED"
                  : take.needsRecheck
                    ? "NEEDS RECHECK"
                    : isTakeVerified
                      ? "VERIFIED"
                      : "UNVERIFIED"
              }}
            </span>
            <button
              v-if="take.integrityOk !== false && take.needsRecheck"
              type="button"
              class="t-mini recheck-btn"
              :disabled="busy || !phase4Available"
              @click="take.mode === 'dialogue' ? rehearseDialogue() : rehearse()"
            >Re-rehearse &amp; verify →</button>
            <span v-if="take.integrityOk === false" class="pill warn">
              {{ take.integrityError || "integrity_failed" }} · telemetry hidden
            </span>
            <span v-else-if="take.needsRecheck && take.recheckReason === 'needs_recheck:missing_sustained_reach_audit'" class="pill warn">
              Hold duration unverified
            </span>
            <template v-else-if="take.mode === 'dialogue'">
              <span class="pill">2 actors · {{ take.counts?.animation_channels ?? 136 }} tracks</span>
              <span v-if="take.checks?.social?.min_interpersonal_clearance_m" class="pill">
                Spacing {{ Number(take.checks.social.min_interpersonal_clearance_m).toFixed(2) }} m
              </span>
              <span v-if="take.checks?.social?.mutual_eye_contact_fraction !== undefined" class="pill">
                Planned eye contact {{ Math.round(Number(take.checks.social.mutual_eye_contact_fraction) * 100) }}%
              </span>
              <span class="pill">
                Morph fold {{ take.checks?.morph_skin_fold_passed ? "0 creases" : "check" }}
              </span>
            </template>
            <template v-else>
              <span v-if="take.checks?.body" class="pill">
                Slip {{ Number(take.checks.body.max_stance_foot_slip_mm ?? 0).toFixed(2) }} mm
              </span>
              <span v-if="take.checks?.body" class="pill">
                Hyperext {{ Number(take.checks.body.knee_hyperextension_violations ?? 0) + Number(take.checks.body.elbow_hyperextension_violations ?? 0) }}
              </span>
              <span class="pill">
                Morph fold {{ take.checks?.morph_skin_fold_passed ? "0 creases" : "check" }}
              </span>
              <span v-if="take.checks?.face" class="pill">
                VOR {{ Number(take.checks.face.max_vor_slip_deg ?? 0).toFixed(2) }}°
              </span>
              <span v-if="take.checks?.face?.max_pupil_mm" class="pill">
                Pupil {{ Number(take.checks.face.min_pupil_mm ?? 0).toFixed(1) }}–{{ Number(take.checks.face.max_pupil_mm ?? 0).toFixed(1) }} mm
              </span>
              <span v-if="take.checks?.min_hand_orb_hold_clearance_mm != null || take.checks?.min_hand_orb_clearance_mm != null" class="pill">
                {{
                  take.checks?.prop_placement_mode === "fixed_world_near_reach" || take.checks?.prop_placement_mode === "fixed_world_contact_ik"
                    ? "Fixed near-reach gap"
                    : take.checks?.prop_placement_mode === "auto_fitted_preview"
                      ? "Preview orb gap"
                      : "Fixed orb gap"
                }}
                {{ Number(take.checks.min_hand_orb_hold_clearance_mm ?? take.checks.min_hand_orb_clearance_mm).toFixed(1) }} mm
                <template
                  v-if="
                    take.checks?.min_hand_prop_clearance_mm != null &&
                    Number(take.checks.min_hand_orb_hold_clearance_mm ?? take.checks.min_hand_orb_clearance_mm) - Number(take.checks.min_hand_prop_clearance_mm) >= 0.5
                  "
                >
                  · plinth {{ Number(take.checks.min_hand_prop_clearance_mm).toFixed(1) }} mm
                </template>
                <template v-if="take.checks?.prop_placement_mode === 'auto_fitted_preview' && Number(take.checks?.prop_target_shift_mm || 0) > 0.5">
                  · shifted {{ Math.round(Number(take.checks.prop_target_shift_mm)) }} mm
                </template>
                <template v-else-if="take.checks?.prop_placement_mode === 'fixed_world_near_reach' || take.checks?.prop_placement_mode === 'fixed_world_contact_ik'">
                  · shift 0 mm
                </template>
              </span>
              <span v-if="take.checks?.body?.terrain_elevation_gain_m" class="pill">
                Climb {{ Number(take.checks.body.terrain_elevation_gain_m).toFixed(2) }} m
              </span>
              <span v-if="take.checks?.secondary" class="pill">
                Hair pen {{ Number(take.checks.secondary.max_capsule_penetration_mm ?? 0).toFixed(2) }} mm
              </span>
            </template>
          </div>
        </div>

        <aside>
          <div class="mode-tabs" role="tablist" aria-label="Character rehearsal mode">
            <button
              type="button"
              role="tab"
              :aria-selected="studioMode === 'single'"
              :disabled="busy"
              @click="studioMode = 'single'"
            >Single actor</button>
            <button
              type="button"
              role="tab"
              :aria-selected="studioMode === 'dialogue'"
              :disabled="busy"
              @click="studioMode = 'dialogue'"
            >Two-person dialogue</button>
          </div>

          <form v-if="studioMode === 'dialogue'" @submit.prevent="rehearseDialogue">
            <section class="group">
              <small>ARIA · 1.72 M</small>
              <label>Aria’s line
                <textarea rows="2" maxlength="180" v-model="dialogueForm.ariaLine" :disabled="busy" />
              </label>
              <label>Aria expression
                <select v-model="dialogueForm.ariaEmotion" :disabled="busy">
                  <option v-for="emo in emotionOptions" :key="emo.id" :value="emo.id">{{ emo.label }}</option>
                </select>
              </label>
              <div class="pair">
                <label>Wardrobe
                  <select v-model="dialogueForm.ariaWardrobe" :disabled="busy">
                    <option value="studio">Slate Navy</option>
                    <option value="crimson">Studio Crimson</option>
                    <option value="emerald">Forest Emerald</option>
                    <option value="amber">Warm Amber</option>
                    <option value="charcoal">Charcoal</option>
                  </select>
                </label>
                <label>Hairstyle
                  <select v-model="dialogueForm.ariaHairstyle" :disabled="busy">
                    <option value="classic">Classic</option>
                    <option value="bob">Sculpted bob</option>
                    <option value="bun">High bun</option>
                    <option value="side_part">Side part</option>
                    <option value="short_crop">Short crop</option>
                  </select>
                </label>
              </div>
              <div class="pair">
                <label>Skin tone
                  <select v-model="dialogueForm.ariaSkinTone" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="fair">Studio fair</option>
                    <option value="warm_olive">Warm olive</option>
                    <option value="golden_tan">Golden tan</option>
                    <option value="rich_bronze">Rich bronze</option>
                    <option value="deep_espresso">Deep espresso</option>
                  </select>
                </label>
                <label>Hair color
                  <select v-model="dialogueForm.ariaHairColor" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="espresso">Espresso</option>
                    <option value="chestnut">Chestnut</option>
                    <option value="auburn">Auburn</option>
                    <option value="blonde">Blonde</option>
                    <option value="silver">Silver</option>
                    <option value="raven">Raven black</option>
                  </select>
                </label>
              </div>
              <label class="check-row">
                <input type="checkbox" v-model="dialogueForm.ariaGlasses" :disabled="busy" />
                <span>Aria studio eyeglasses</span>
              </label>
            </section>
            <section class="group">
              <small>MARCUS · 1.80 M</small>
              <label>Marcus’s reply
                <textarea rows="2" maxlength="180" v-model="dialogueForm.marcusLine" :disabled="busy" />
              </label>
              <label>Marcus expression
                <select v-model="dialogueForm.marcusEmotion" :disabled="busy">
                  <option v-for="emo in emotionOptions" :key="emo.id" :value="emo.id">{{ emo.label }}</option>
                </select>
              </label>
              <div class="pair">
                <label>Wardrobe
                  <select v-model="dialogueForm.marcusWardrobe" :disabled="busy">
                    <option value="emerald">Forest Emerald</option>
                    <option value="studio">Slate Navy</option>
                    <option value="charcoal">Charcoal</option>
                    <option value="amber">Warm Amber</option>
                    <option value="crimson">Studio Crimson</option>
                  </select>
                </label>
                <label>Hairstyle
                  <select v-model="dialogueForm.marcusHairstyle" :disabled="busy">
                    <option value="short_crop">Short crop</option>
                    <option value="side_part">Side part</option>
                    <option value="classic">Classic</option>
                    <option value="bob">Sculpted bob</option>
                    <option value="bun">High bun</option>
                  </select>
                </label>
              </div>
              <div class="pair">
                <label>Skin tone
                  <select v-model="dialogueForm.marcusSkinTone" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="fair">Studio fair</option>
                    <option value="warm_olive">Warm olive</option>
                    <option value="golden_tan">Golden tan</option>
                    <option value="rich_bronze">Rich bronze</option>
                    <option value="deep_espresso">Deep espresso</option>
                  </select>
                </label>
                <label>Hair color
                  <select v-model="dialogueForm.marcusHairColor" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="espresso">Espresso</option>
                    <option value="chestnut">Chestnut</option>
                    <option value="auburn">Auburn</option>
                    <option value="blonde">Blonde</option>
                    <option value="silver">Silver</option>
                    <option value="raven">Raven black</option>
                  </select>
                </label>
              </div>
              <label class="check-row">
                <input type="checkbox" v-model="dialogueForm.marcusGlasses" :disabled="busy" />
                <span>Marcus studio eyeglasses</span>
              </label>
            </section>
            <section class="group">
              <small>STAGE &amp; SOCIAL PROXEMICS</small>
              <label>Aria follow-up (optional 3rd turn)
                <input
                  type="text"
                  maxlength="180"
                  v-model="dialogueForm.ariaReply"
                  :disabled="busy"
                  placeholder="Optional: e.g. Great, let’s lock the rig."
                />
              </label>
              <div class="pair">
                <label>Distance · m
                  <input type="number" min="0.95" max="2.10" step="0.01" v-model.number="dialogueForm.separation_m" :disabled="busy" />
                </label>
                <label>Lighting · lux
                  <select v-model.number="dialogueForm.ambient_lux" :disabled="busy">
                    <option :value="15">Dim · 15 lux</option>
                    <option :value="350">Studio · 350 lux</option>
                    <option :value="15000">Day · 15k lux</option>
                  </select>
                </label>
              </div>
              <label class="check-row">
                <input type="checkbox" v-model="dialogueForm.withPonytail" :disabled="busy" />
                <span>Aria 3D animated ponytail (XPBD)</span>
              </label>
            </section>
            <button type="submit" class="blue wide" :disabled="busy || !phase4Available">
              {{ busy ? "Directing dialogue…" : "Rehearse two-person dialogue →" }}
            </button>
          </form>

          <form v-else @submit.prevent="rehearse">
            <section class="group">
              <small>BODY &amp; MOVEMENT</small>
              <div class="pair">
                <label>Preset
                  <select v-model="form.bodyPreset" :disabled="busy">
                    <option value="athletic">Athletic</option>
                    <option value="adult_average">Adult average</option>
                    <option value="tall_slender">Tall slender</option>
                    <option value="child">Child</option>
                    <option value="stylized_heroic">Stylized heroic</option>
                  </select>
                </label>
                <label>Stature · m
                  <input type="number" min="0.90" max="2.20" step="0.02" v-model.number="form.stature_m" :disabled="busy" />
                </label>
              </div>
              <div class="pair">
                <label>Action
                  <select v-model="form.actionPreset" :disabled="busy" @change="syncTerrainFromAction">
                    <option value="walk_reach">Walk &amp; reach</option>
                    <option value="reach_overhead">Reach overhead</option>
                    <option value="climb_stairs">Climb stairs</option>
                    <option value="uphill_ramp">12° Uphill ramp</option>
                    <option value="explain_wave">Wave &amp; explain</option>
                    <option value="speak_gesture">Speak &amp; gesture</option>
                    <option value="sit_bench">Sit &amp; speak</option>
                    <option value="bow_greet">Bow &amp; greet</option>
                    <option value="present_showcase">Present &amp; showcase</option>
                    <option value="nod_agree">Nod &amp; agree</option>
                    <option value="shake_disagree">Head shake &amp; decline</option>
                    <option value="shrug_question">Shrug &amp; question</option>
                    <option value="startle_recoil">Startle &amp; recoil</option>
                    <option value="crouch_inspect">Crouch &amp; inspect</option>
                    <option value="turn_greet">Pivot &amp; greet</option>
                    <option value="look_around">Look around</option>
                  </select>
                </label>
                <label>Wardrobe
                  <select v-model="form.wardrobe" :disabled="busy">
                    <option value="studio">Slate Navy</option>
                    <option value="emerald">Forest Emerald</option>
                    <option value="crimson">Studio Crimson</option>
                    <option value="charcoal">Charcoal</option>
                    <option value="amber">Warm Amber</option>
                  </select>
                </label>
              </div>
              <div class="pair">
                <label>Hairstyle
                  <select v-model="form.hairstyle" :disabled="busy">
                    <option value="classic">Classic</option>
                    <option value="short_crop">Short crop</option>
                    <option value="side_part">Side part</option>
                    <option value="bob">Sculpted bob</option>
                    <option value="bun">High bun</option>
                  </select>
                </label>
                <label>Posture
                  <select v-model="form.posture" :disabled="busy">
                    <option value="">Auto (Brain)</option>
                    <option value="neutral">Neutral</option>
                    <option value="confident">Confident</option>
                    <option value="eager">Eager</option>
                    <option value="relaxed">Relaxed</option>
                    <option value="guarded">Guarded</option>
                    <option value="tired">Tired</option>
                  </select>
                </label>
              </div>
              <div class="pair">
                <label>Skin tone
                  <select v-model="form.skinTone" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="fair">Studio fair</option>
                    <option value="warm_olive">Warm olive</option>
                    <option value="golden_tan">Golden tan</option>
                    <option value="rich_bronze">Rich bronze</option>
                    <option value="deep_espresso">Deep espresso</option>
                  </select>
                </label>
                <label>Hair color
                  <select v-model="form.hairColor" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="espresso">Espresso</option>
                    <option value="chestnut">Chestnut</option>
                    <option value="auburn">Auburn</option>
                    <option value="blonde">Blonde</option>
                    <option value="silver">Silver</option>
                    <option value="raven">Raven black</option>
                  </select>
                </label>
              </div>
              <div class="pair">
                <label>Eye color
                  <select v-model="form.eyeColor" :disabled="busy">
                    <option value="auto">Wardrobe default</option>
                    <option value="cobalt">Cobalt blue</option>
                    <option value="emerald">Emerald green</option>
                    <option value="hazel">Warm hazel</option>
                    <option value="amber">Golden amber</option>
                    <option value="brown">Deep brown</option>
                  </select>
                </label>
                <label>Terrain
                  <select v-model="form.terrainKind" :disabled="busy">
                    <option value="flat">Flat floor</option>
                    <option value="ramp">12° Ramp</option>
                    <option value="stairs">Stairs (15 cm)</option>
                  </select>
                </label>
              </div>
              <label>Hand gesture
                <select v-model="form.handPose" :disabled="busy">
                  <option value="auto">Auto (choreographed)</option>
                  <option value="wave_splay">Open wave splay</option>
                  <option value="point_index">Point index</option>
                  <option value="precision_pinch">Precision pinch</option>
                  <option value="power_cylinder">Power cylinder</option>
                  <option value="thumbs_up">Thumbs up</option>
                  <option value="peace_sign">Peace sign</option>
                  <option value="fist">Closed fist</option>
                  <option value="flat_palm_rest">Flat palm rest</option>
                  <option value="tripod_pen">Tripod pen grip</option>
                  <option value="open_relax">Relaxed curl</option>
                </select>
              </label>
              <label v-if="form.actionPreset === 'walk_reach' || form.actionPreset === 'reach_overhead'">Stage prop
                <select v-model="form.propMode" :disabled="busy" @change="form.withStageProp = form.propMode !== 'off'">
                  <option value="auto">Auto-fitted preview plinth</option>
                  <option value="fixed_ik">Fixed world target (near reach)</option>
                  <option value="off">None</option>
                </select>
              </label>
              <label v-else-if="form.actionPreset === 'crouch_inspect' || form.actionPreset === 'sit_bench'" class="check-row">
                <input type="checkbox" v-model="form.withStageProp" :disabled="busy" />
                <span>{{
                  form.actionPreset === "sit_bench"
                    ? "3D studio bench"
                    : "3D inspect pedestal & cue sphere (fixed)"
                }}</span>
              </label>
            </section>

            <section class="group">
              <small>LIVE EYES, FACE &amp; SPEECH</small>
              <div class="pair">
                <label>Expression
                  <select v-model="form.emotion" :disabled="busy">
                    <option v-for="emo in emotionOptions" :key="emo.id" :value="emo.id">{{ emo.label }}</option>
                  </select>
                </label>
                <label>Reaction arc
                  <select v-model="form.endEmotion" :disabled="busy">
                    <option value="">Hold expression</option>
                    <option v-for="emo in emotionOptions" :key="emo.id" :value="emo.id">→ {{ emo.label }}</option>
                  </select>
                </label>
              </div>
              <div class="pair">
                <label>Eye gaze
                  <select v-model="form.gazePreset" :disabled="busy">
                    <option value="auto">Auto (action)</option>
                    <option value="camera">Camera (direct)</option>
                    <option value="near_vergence">Near · 0.45 m</option>
                    <option value="look_left">Look left</option>
                    <option value="look_right">Look right</option>
                    <option value="look_up">Look up</option>
                    <option value="look_down">Look down</option>
                  </select>
                </label>
                <label>Lighting · lux
                  <select v-model.number="form.ambient_lux" :disabled="busy">
                    <option :value="15">Dim · 15 lux (dilated)</option>
                    <option :value="350">Studio · 350 lux</option>
                    <option :value="15000">Day · 15k lux (constricted)</option>
                  </select>
                </label>
              </div>
              <label>Spoken dialogue (Cohen-Massaro visemes)
                <input
                  type="text"
                  maxlength="240"
                  v-model="form.dialogueText"
                  :disabled="busy"
                  placeholder="Optional: e.g. Ready to inspect the prototype?"
                />
              </label>
              <div class="pair">
                <label>Blinks / min
                  <input type="number" min="0" max="30" step="1" v-model="form.blink_rate_per_min" :disabled="busy" placeholder="Brain / 17" />
                </label>
                <label>VOR gain
                  <input type="number" min="0.7" max="1.0" step="0.02" v-model="form.vor_gain" :disabled="busy" placeholder="Brain / 0.98" />
                </label>
              </div>
              <div class="pair">
                <label class="check-row">
                  <input type="checkbox" v-model="form.withPonytail" :disabled="busy" />
                  <span>3D ponytail (XPBD)</span>
                </label>
                <label class="check-row">
                  <input type="checkbox" v-model="form.withGlasses" :disabled="busy" />
                  <span>Studio eyeglasses</span>
                </label>
              </div>
            </section>

            <button type="submit" class="blue wide" :disabled="busy || !phase4Available">
              {{ busy ? "Compiling character…" : "Rehearse character →" }}
            </button>
          </form>

          <details class="brain-card" open>
            <summary>
              Design Brain · Character Style
              <span v-if="hasStoredPrefs" class="brain-dot">Saved</span>
            </summary>
            <p class="small-copy">
              Two-bucket separation: verified anatomical receipts stay pinned to exact rig digests; personal expressive style requires explicit consent and never weakens joint/eye safety gates.
            </p>
            <template v-if="studioMode === 'single'">
              <label class="check-row">
                <input type="checkbox" v-model="form.allowStyleMemory" :disabled="busy" />
                <span>Apply saved workspace style before generating</span>
              </label>
              <div v-if="take?.mode !== 'dialogue' && take?.brainPlan" class="prov-box">
                <div><strong>Plan fingerprint</strong> <code>{{ take.brainPlan.causal_fingerprint.slice(0, 12) }}</code></div>
                <div>
                  <strong>Memory applied</strong>
                  <span>{{ take.brainPlan.memory_applied ? `Yes (${take.brainPlan.memory_keys_applied} keys)` : "No (defaults / explicit)" }}</span>
                </div>
                <div>
                  <strong>Default posture</strong>
                  <span>{{ take.brainPlan.resolved_style.posture_feel.default_posture }} ({{ shortProv(take.brainPlan.provenance.posture_feel.default_posture) }})</span>
                </div>
                <div>
                  <strong>Eye blinks / VOR</strong>
                  <span>{{ take.brainPlan.resolved_style.eye_feel.blink_rate_per_min }}/m · {{ take.brainPlan.resolved_style.eye_feel.vor_gain }} ({{ shortProv(take.brainPlan.provenance.eye_feel.vor_gain) }})</span>
                </div>
              </div>
              <label class="check-row consent-row">
                <input type="checkbox" v-model="consentSave" :disabled="busy || workspaceStyleOutOfBounds" />
                <span>
                  I consent to save workspace defaults:
                  <strong>{{ pendingStyleToSave.posture_feel.default_posture }}</strong> posture ·
                  <strong>{{ pendingStyleToSave.eye_feel.blink_rate_per_min }}</strong>/min ·
                  VOR <strong>{{ pendingStyleToSave.eye_feel.vor_gain }}</strong>
                </span>
              </label>
              <p v-if="workspaceStyleOutOfBounds" class="small-copy">
                Workspace blink defaults require 8–30/min (per-take {{ pendingStyleToSave.eye_feel.blink_rate_per_min }}/min stays local to this take).
              </p>
              <div class="pair">
                <button type="button" :disabled="busy || !consentSave || workspaceStyleOutOfBounds" @click="rememberStyle">Remember style</button>
                <button type="button" :disabled="busy || !hasStoredPrefs" @click="forgetStyle">Forget style</button>
              </div>
            </template>
            <template v-else>
              <p class="small-copy">
                Workspace expressive style defaults apply to single-actor rehearsals. Switch to Single actor to inspect or save eye &amp; posture defaults.
              </p>
              <button v-if="hasStoredPrefs" type="button" :disabled="busy" @click="forgetStyle">Forget saved workspace style</button>
            </template>
          </details>

          <details v-if="take && take.integrityOk !== false" class="receipt-card">
            <summary>Verified Evidence &amp; Digests</summary>
            <div class="kv"><span>GLB SHA-256</span><code>{{ String(take.glbSha256 || "").slice(0, 16) }}…</code></div>
            <div class="kv"><span>Geometry</span><span>{{ (take.counts?.body_triangles ?? 0) + (take.counts?.head_triangles ?? 0) + (take.counts?.terrain_triangles ?? 0) + (take.counts?.stage_prop_triangles ?? 0) }} tris · {{ Math.round((take.glbBytes || 0) / 1024) }} KB</span></div>
            <div class="kv"><span>Outward winding</span><span>{{ Number((take.checks?.min_outward_winding_ratio ?? 1) * 100).toFixed(1) }}%</span></div>
            <div class="kv" v-if="take.brainReceipts?.human_body"><span>Body receipt</span><code>{{ take.brainReceipts.human_body.slice(0, 14) }}</code></div>
            <div class="kv" v-if="take.brainReceipts?.face"><span>Face receipt</span><code>{{ take.brainReceipts.face.slice(0, 14) }}</code></div>
          </details>
        </aside>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import type { useDesktopModels } from "../utils/desktopModels";
import FilmStage from "./FilmStage.vue";
import SceneExplore from "./SceneExplore.vue";

defineProps<{ catalog: ReturnType<typeof useDesktopModels>; backLabel?: string }>();
const emit = defineEmits<{ close: []; saved: [projectId: string] }>();

type CameraPose = { eye: number[]; target: number[]; fov: number; focus_distance_m?: number; eye_ndc_y?: number };
type DialogueTurn = { speaker_id: string; listener_id: string; text: string; start_s: number; end_s: number; emotion?: string };
type CharacterTake = {
  takeId: string;
  mode?: "single" | "dialogue";
  actorId: string;
  title: string;
  createdAt: string;
  verified?: boolean;
  needsRecheck?: boolean;
  recheckReason?: string | null;
  integrityOk?: boolean;
  integrityError?: string | null;
  glbUrl: string;
  glbBytes: number;
  glbSha256: string;
  duration_s: number;
  bodyPreset?: string;
  stature_m: number;
  actionPreset: string;
  posture?: string;
  terrainKind: string;
  emotion: string;
  endEmotion?: string;
  gazePreset?: string;
  ariaLine?: string;
  marcusLine?: string;
  ariaReply?: string;
  ariaEmotion?: string;
  marcusEmotion?: string;
  ariaWardrobe?: string;
  marcusWardrobe?: string;
  ariaHairstyle?: string;
  marcusHairstyle?: string;
  ariaSkinTone?: string;
  marcusSkinTone?: string;
  ariaHairColor?: string;
  marcusHairColor?: string;
  ariaGlasses?: boolean;
  marcusGlasses?: boolean;
  separation_m?: number;
  ambient_lux?: number;
  blink_rate_per_min?: number | null;
  vor_gain?: number | null;
  wardrobe?: string;
  hairstyle?: string;
  skinTone?: string;
  hairColor?: string;
  eyeColor?: string;
  handPose?: string;
  withPonytail?: boolean;
  withGlasses?: boolean;
  withTerrainMesh?: boolean;
  withStageProp?: boolean;
  propMode?: "auto" | "fixed_ik" | "off";
  dialogueText: string;
  schedule?: DialogueTurn[];
  counts?: {
    bones: number;
    finger_joints?: number;
    ponytail_segments?: number;
    terrain_triangles?: number;
    stage_prop_triangles?: number;
    glasses_triangles?: number;
    morph_targets: number;
    body_triangles: number;
    head_triangles: number;
    animation_channels?: number;
    actors?: number;
  };
  checks?: {
    passed?: boolean;
    sole_clearance_passed?: boolean;
    min_skinned_sole_clearance_mm?: number;
    hand_prop_clearance_passed?: boolean | null;
    hand_orb_goal_passed?: boolean | null;
    min_hand_prop_clearance_mm?: number | null;
    min_hand_orb_clearance_mm?: number | null;
    min_hand_orb_hold_clearance_mm?: number | null;
    prop_placement_mode?: string | null;
    prop_target_shift_mm?: number | null;
    morph_skin_fold_passed?: boolean;
    min_outward_winding_ratio?: number;
    body?: Record<string, number | boolean>;
    face?: Record<string, number | boolean>;
    secondary?: Record<string, number | boolean>;
    social?: Record<string, number | boolean>;
  };
  cameraShots?: Record<string, CameraPose>;
  headRef?: number[];
  headTrack?: number[][];
  brainPlan?: {
    memory_applied: boolean;
    memory_keys_applied: number;
    resolved_style: {
      eye_feel: { blink_rate_per_min: number; vor_gain: number };
      posture_feel: { default_posture: string };
    };
    provenance: {
      eye_feel: Record<string, string>;
      posture_feel: Record<string, string>;
    };
    causal_fingerprint: string;
  } | null;
  brainReceipts?: { human_body?: string | null; face?: string | null } | null;
};

const emotionOptions = [
  { id: "warm_smile", label: "Warm smile" },
  { id: "joy", label: "Joy (Duchenne)" },
  { id: "focused", label: "Focused" },
  { id: "surprise", label: "Surprise" },
  { id: "skeptical", label: "Skeptical" },
  { id: "smirk", label: "Smirk" },
  { id: "sadness", label: "Sadness" },
  { id: "anger", label: "Anger" },
  { id: "fear", label: "Fear" },
  { id: "disgust", label: "Disgust" },
  { id: "embarrassed", label: "Embarrassed" },
  { id: "wink_left", label: "Wink left" },
  { id: "wink_right", label: "Wink right" },
  { id: "neutral", label: "Neutral" },
] as const;

const singleShotButtons = [
  { id: "full_body", label: "Full body" },
  { id: "medium", label: "Medium" },
  { id: "medium_closeup", label: "Portrait" },
  { id: "close_up", label: "Face close-up" },
] as const;

const dialogueShotButtons = [
  { id: "two_shot", label: "Two-shot" },
  { id: "ots_aria", label: "OTS Aria" },
  { id: "ots_marcus", label: "OTS Marcus" },
  { id: "close_up_aria", label: "Aria face" },
  { id: "close_up_marcus", label: "Marcus face" },
] as const;

const loaded = ref(false);
const phase4Available = ref(true);
const capabilityError = ref<string | null>(null);
const busy = ref(false);
const busyLabel = ref("Compiling verified character…");
const savingProject = ref(false);
const savedProjectId = ref("");
const error = ref("");
const notice = ref("");
const filmOpen = ref(false);
const consentSave = ref(false);
const studioMode = ref<"single" | "dialogue">("single");
const shotKind = ref<string>("full_body");

const takes = ref<CharacterTake[]>([]);
const take = shallowRef<CharacterTake | null>(null);
const storedPrefs = ref<Record<string, Record<string, unknown>>>({});
const viewer = ref<InstanceType<typeof SceneExplore>>();
const studioRoot = ref<HTMLElement>();
const pictureEl = ref<HTMLDivElement>();
const viewerReady = ref(false);
const playing = ref(true);
const time = ref(0);
const playbackRate = ref(1);
const showBones = ref(false);
const userOrbited = ref(false);
const autoCutSpeaker = ref(false);
const stageAspect = ref(1.6);
let stageResizeObserver: ResizeObserver | null = null;

const form = reactive({
  actorId: "aria_live",
  scope: "live",
  bodyPreset: "athletic",
  stature_m: 1.72,
  actionPreset: "walk_reach",
  wardrobe: "studio",
  hairstyle: "classic",
  skinTone: "auto",
  hairColor: "auto",
  eyeColor: "auto",
  handPose: "auto",
  posture: "",
  terrainKind: "flat",
  emotion: "warm_smile",
  endEmotion: "",
  gazePreset: "auto",
  ambient_lux: 350,
  dialogueText: "",
  blink_rate_per_min: "" as string | number,
  vor_gain: "" as string | number,
  withPonytail: true,
  withGlasses: false,
  withStageProp: true,
  propMode: "auto" as "auto" | "fixed_ik" | "off",
  allowStyleMemory: true,
});

const dialogueForm = reactive({
  ariaLine: "Are the joint limits and balance checks holding on this prototype?",
  ariaEmotion: "warm_smile",
  ariaWardrobe: "studio",
  ariaHairstyle: "classic",
  ariaSkinTone: "auto",
  ariaHairColor: "auto",
  ariaGlasses: false,
  marcusLine: "Yes, zero foot slip and smooth eye tracking on every frame.",
  marcusEmotion: "joy",
  marcusWardrobe: "emerald",
  marcusHairstyle: "short_crop",
  marcusSkinTone: "auto",
  marcusHairColor: "auto",
  marcusGlasses: false,
  ariaReply: "",
  separation_m: 1.4,
  ambient_lux: 350,
  withPonytail: true,
});

const hasStoredPrefs = computed(() => Object.keys(storedPrefs.value || {}).length > 0);
const pendingStyleToSave = computed(() => {
  const singlePlan = take.value?.mode !== "dialogue" ? take.value?.brainPlan?.resolved_style : null;
  const rawBlink = form.blink_rate_per_min;
  const hasBlink = rawBlink !== "" && rawBlink !== null && rawBlink !== undefined && Number.isFinite(Number(rawBlink));
  const blink = hasBlink
    ? Math.max(0, Math.min(30, Number(rawBlink)))
    : typeof singlePlan?.eye_feel?.blink_rate_per_min === "number"
      ? singlePlan.eye_feel.blink_rate_per_min
      : 17;
  const rawVor = form.vor_gain;
  const hasVor = rawVor !== "" && rawVor !== null && rawVor !== undefined && Number.isFinite(Number(rawVor));
  const vor = hasVor
    ? Math.max(0.7, Math.min(1.0, Number(rawVor)))
    : typeof singlePlan?.eye_feel?.vor_gain === "number"
      ? singlePlan.eye_feel.vor_gain
      : 0.98;
  const posture = form.posture || singlePlan?.posture_feel?.default_posture || "neutral";
  return {
    eye_feel: { blink_rate_per_min: blink, vor_gain: vor },
    posture_feel: { default_posture: posture },
  };
});
const workspaceStyleOutOfBounds = computed(() => {
  const b = pendingStyleToSave.value.eye_feel.blink_rate_per_min;
  const v = pendingStyleToSave.value.eye_feel.vor_gain;
  return b < 8 || b > 30 || v < 0.7 || v > 1.0;
});
watch(
  [
    studioMode,
    () => take.value?.takeId,
    () => form.posture,
    () => form.blink_rate_per_min,
    () => form.vor_gain,
  ],
  () => {
    consentSave.value = false;
  },
);
const activeShotButtons = computed(() =>
  take.value?.mode === "dialogue" ? dialogueShotButtons : singleShotButtons,
);
const shotLabel = computed(
  () => activeShotButtons.value.find((s) => s.id === shotKind.value)?.label || activeShotButtons.value[0].label,
);
const activeSubtitle = computed(() => {
  const sched = take.value?.schedule;
  if (!Array.isArray(sched) || sched.length === 0) return null;
  const cur = sched.find((turn) => time.value >= turn.start_s && time.value <= turn.end_s + 0.12);
  if (!cur) return null;
  return {
    speaker: cur.speaker_id === "aria" ? "Aria" : cur.speaker_id === "marcus" ? "Marcus" : cur.speaker_id,
    text: cur.text,
  };
});

const isTakeVerified = computed(() => {
  const t = take.value;
  if (!t || t.integrityOk === false || t.needsRecheck) return false;
  if (typeof t.verified === "boolean") return t.verified;
  const c = t.checks;
  if (!c || c.passed !== true) return false;
  if (c.sole_clearance_passed === false || c.morph_skin_fold_passed === false) return false;
  if (c.body && c.body.passed !== true) return false;
  if (c.face && c.face.passed !== true) return false;
  if (c.secondary && c.secondary.passed !== true) return false;
  return true;
});

function interpolateHeadAt(tSec: number): [number, number, number] {
  const track = take.value?.headTrack;
  const fallback = take.value?.headRef;
  if (!Array.isArray(track) || track.length === 0) {
    if (Array.isArray(fallback) && fallback.length === 3) {
      return [fallback[0], fallback[1], fallback[2]];
    }
    return [0, (take.value?.stature_m || 1.72) * 0.9, 0];
  }
  if (tSec <= track[0][0] || track.length === 1) {
    return [track[0][1], track[0][2], track[0][3]];
  }
  const last = track[track.length - 1];
  if (tSec >= last[0]) {
    return [last[1], last[2], last[3]];
  }
  let lo = 0;
  let hi = track.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid][0] <= tSec) lo = mid;
    else hi = mid;
  }
  const a = track[lo];
  const b = track[hi];
  const span = Math.max(1e-6, b[0] - a[0]);
  const alpha = Math.max(0, Math.min(1, (tSec - a[0]) / span));
  return [
    a[1] + (b[1] - a[1]) * alpha,
    a[2] + (b[2] - a[2]) * alpha,
    a[3] + (b[3] - a[3]) * alpha,
  ];
}

function baseShotCamera(kind: string): CameraPose {
  const shot = take.value?.cameraShots?.[kind];
  if (shot?.eye?.length === 3 && shot?.target?.length === 3) return shot;
  if (take.value?.mode === "dialogue") {
    return { eye: [2.4, 1.48, 0.0], target: [0, 1.32, 0], fov: 36 };
  }
  const h = take.value?.stature_m || 1.72;
  if (kind === "close_up") {
    return { eye: [0.1, h * 0.93, 0.56], target: [0, h * 0.92, 0], fov: 28 };
  }
  if (kind === "medium_closeup") {
    return { eye: [0.35, h * 0.88, 1.05], target: [0, h * 0.84, 0], fov: 32 };
  }
  if (kind === "medium") {
    return { eye: [0.65, h * 0.78, 1.85], target: [0, h * 0.68, 0], fov: 34 };
  }
  return { eye: [1.15, h * 0.72, 2.75], target: [0, h * 0.52, 0], fov: 36 };
}

function trackedCameraAt(tSec: number, kind = shotKind.value): CameraPose {
  const base = baseShotCamera(kind);
  const el = pictureEl.value;
  const aspect = el && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : stageAspect.value;
  const pull = aspect < 1.15 ? Math.min(1.45, 1.15 / Math.max(0.6, aspect)) : 1.0;

  if (take.value?.mode === "dialogue") {
    const [tx, ty, tz] = base.target;
    const dx = base.eye[0] - tx;
    const dy = base.eye[1] - ty;
    const dz = base.eye[2] - tz;
    let scale = pull;
    if (kind === "two_shot") {
      // Exact horizontal-FOV trigonometric span fit so BOTH actors & gesturing hands stay framed on ANY viewport!
      const sep = Number(take.value?.separation_m ?? dialogueForm.separation_m ?? 1.4);
      const halfSpan = sep * 0.5 + 0.68;
      const fovRad = ((base.fov || 36) * Math.PI) / 180;
      const tanHalfH = Math.tan(fovRad * 0.5) * Math.max(0.55, aspect);
      const curDist = Math.hypot(dx, dy, dz) || 2.4;
      const minDist = halfSpan / Math.max(0.15, tanHalfH);
      scale = Math.max(1.0, minDist / curDist);
    }
    return {
      eye: [tx + dx * scale, ty + dy * scale, tz + dz * scale],
      target: [tx, ty, tz],
      fov: base.fov,
    };
  }

  const refH = take.value?.headRef;
  const rx = Array.isArray(refH) && refH.length === 3 ? refH[0] : 0;
  const ry = Array.isArray(refH) && refH.length === 3 ? refH[1] : (take.value?.stature_m || 1.72) * 0.9;
  const rz = Array.isArray(refH) && refH.length === 3 ? refH[2] : 0;
  const [hx, hy, hz] = interpolateHeadAt(tSec);
  const dx = hx - rx;
  const dy = hy - ry;
  const dz = hz - rz;

  const tx = base.target[0] + dx;
  const ty = base.target[1] + dy;
  const tz = base.target[2] + dz;
  const vx = (base.eye[0] - base.target[0]) * pull;
  const vy = (base.eye[1] - base.target[1]) * pull;
  const vz = (base.eye[2] - base.target[2]) * pull;
  return {
    eye: [tx + vx, ty + vy, tz + vz],
    target: [tx, ty, tz],
    fov: base.fov,
  };
}

const activeCamera = computed<CameraPose>(() => trackedCameraAt(0));
const currentTrackedCamera = computed<CameraPose>(() => trackedCameraAt(time.value));

function selectShot(id: string) {
  autoCutSpeaker.value = false;
  shotKind.value = id;
  userOrbited.value = false;
  viewer.value?.restore(trackedCameraAt(time.value, id));
}

function relockCamera() {
  userOrbited.value = false;
  viewer.value?.restore(trackedCameraAt(time.value, shotKind.value));
}

function stepFrame(delta: number) {
  const dur = take.value?.duration_s || 2.6;
  const nextT = Math.max(0, Math.min(dur, time.value + delta * (1 / 30)));
  viewer.value?.jump(nextT);
}

function cycleRate() {
  playbackRate.value = playbackRate.value === 1 ? 0.5 : playbackRate.value === 0.5 ? 0.25 : 1;
}

function desiredDialogueShotAt(tSec: number): string {
  const sched = take.value?.schedule;
  if (!Array.isArray(sched) || sched.length === 0) return "two_shot";
  const cur = sched.find((turn) => tSec >= turn.start_s && tSec <= turn.end_s + 0.08);
  if (!cur) return "two_shot";
  // OTS Marcus looks over Marcus's shoulder AT Aria; OTS Aria looks over Aria's shoulder AT Marcus!
  if (cur.speaker_id === "aria") return "ots_marcus";
  if (cur.speaker_id === "marcus") return "ots_aria";
  return "two_shot";
}

function toggleAutoCut() {
  autoCutSpeaker.value = !autoCutSpeaker.value;
  if (autoCutSpeaker.value && take.value?.mode === "dialogue") {
    userOrbited.value = false;
    const targetShot = desiredDialogueShotAt(time.value);
    shotKind.value = targetShot;
    viewer.value?.restore(trackedCameraAt(time.value, targetShot));
  }
}

function shortProv(p: string | undefined) {
  if (p === "brain_consented_preference") return "Brain";
  if (p === "explicit_request") return "Explicit";
  return "Default";
}

function syncTerrainFromAction() {
  if (form.actionPreset === "climb_stairs") form.terrainKind = "stairs";
  else if (form.actionPreset === "uphill_ramp") form.terrainKind = "ramp";
  else form.terrainKind = "flat";
  if (
    form.actionPreset === "walk_reach" ||
    form.actionPreset === "reach_overhead" ||
    form.actionPreset === "crouch_inspect" ||
    form.actionPreset === "sit_bench"
  ) {
    form.withStageProp = true;
    if (form.propMode === "off") form.propMode = "auto";
  }
}

function onViewerReady() {
  viewerReady.value = true;
  userOrbited.value = false;
  viewer.value?.restore(trackedCameraAt(time.value));
}

function onPosition(t: number, active: boolean) {
  if (!viewerReady.value) viewerReady.value = true;
  time.value = t;
  playing.value = active;
  if (userOrbited.value) return;
  if (take.value?.mode === "dialogue") {
    if (autoCutSpeaker.value) {
      const nextShot = desiredDialogueShotAt(t);
      if (nextShot !== shotKind.value) {
        shotKind.value = nextShot;
        viewer.value?.restore(trackedCameraAt(t, nextShot));
      }
    }
    return;
  }
  viewer.value?.restore(trackedCameraAt(t));
}

function syncFormFromTake(t: CharacterTake | null) {
  if (!t) return;
  if (t.mode === "dialogue") {
    studioMode.value = "dialogue";
    const s0 = Array.isArray(t.schedule) ? t.schedule[0] : undefined;
    const s1 = Array.isArray(t.schedule) ? t.schedule[1] : undefined;
    const s2 = Array.isArray(t.schedule) ? t.schedule[2] : undefined;
    if (typeof t.ariaLine === "string" && t.ariaLine.trim()) dialogueForm.ariaLine = t.ariaLine;
    else if (s0?.text) dialogueForm.ariaLine = s0.text;
    if (typeof t.marcusLine === "string" && t.marcusLine.trim()) dialogueForm.marcusLine = t.marcusLine;
    else if (s1?.text) dialogueForm.marcusLine = s1.text;
    dialogueForm.ariaReply = typeof t.ariaReply === "string" ? t.ariaReply : s2?.text || "";

    const emoParts = typeof t.emotion === "string" ? t.emotion.split("/").map((p) => p.trim()) : [];
    const nextAriaEmo = t.ariaEmotion || s0?.emotion || emoParts[0];
    const nextMarcusEmo = t.marcusEmotion || s1?.emotion || emoParts[1];
    if (nextAriaEmo) dialogueForm.ariaEmotion = nextAriaEmo;
    if (nextMarcusEmo) dialogueForm.marcusEmotion = nextMarcusEmo;
    dialogueForm.ariaWardrobe = t.ariaWardrobe || "studio";
    dialogueForm.marcusWardrobe = t.marcusWardrobe || "emerald";
    dialogueForm.ariaHairstyle = t.ariaHairstyle || "classic";
    dialogueForm.marcusHairstyle = t.marcusHairstyle || "short_crop";
    dialogueForm.ariaSkinTone = t.ariaSkinTone || "auto";
    dialogueForm.marcusSkinTone = t.marcusSkinTone || "auto";
    dialogueForm.ariaHairColor = t.ariaHairColor || "auto";
    dialogueForm.marcusHairColor = t.marcusHairColor || "auto";
    dialogueForm.ariaGlasses = t.ariaGlasses === true;
    dialogueForm.marcusGlasses = t.marcusGlasses === true;
    consentSave.value = false;

    const nextSep =
      typeof t.separation_m === "number" && Number.isFinite(t.separation_m)
        ? t.separation_m
        : Number(t.checks?.social?.min_interpersonal_clearance_m);
    if (Number.isFinite(nextSep) && nextSep >= 0.95 && nextSep <= 2.2) {
      dialogueForm.separation_m = Number(nextSep.toFixed(2));
    }
    if (typeof t.ambient_lux === "number" && Number.isFinite(t.ambient_lux)) {
      dialogueForm.ambient_lux = t.ambient_lux;
    }
    if (typeof t.withPonytail === "boolean") {
      dialogueForm.withPonytail = t.withPonytail;
    } else if (typeof t.counts?.ponytail_segments === "number") {
      dialogueForm.withPonytail = t.counts.ponytail_segments > 0;
    }
    // Clear transient single-actor overrides so switching back to Single actor starts clean without stale leaks
    form.posture = "";
    form.endEmotion = "";
    form.blink_rate_per_min = "";
    form.vor_gain = "";
    form.dialogueText = "";
    return;
  }
  studioMode.value = "single";
  form.bodyPreset = t.bodyPreset || "athletic";
  form.stature_m = typeof t.stature_m === "number" && Number.isFinite(t.stature_m) ? t.stature_m : 1.72;
  form.actionPreset = t.actionPreset || "walk_reach";
  form.wardrobe = t.wardrobe || "studio";
  form.hairstyle = t.hairstyle || "classic";
  form.skinTone = t.skinTone || "auto";
  form.hairColor = t.hairColor || "auto";
  form.eyeColor = t.eyeColor || "auto";
  form.handPose = t.handPose || "auto";
  if (t.propMode === "auto" || t.propMode === "fixed_ik" || t.propMode === "off") {
    form.propMode = t.propMode;
    form.withStageProp = t.propMode !== "off";
  } else if (t.checks?.prop_placement_mode === "fixed_world_near_reach" || t.checks?.prop_placement_mode === "fixed_world_contact_ik") {
    form.propMode = "fixed_ik";
    form.withStageProp = true;
  } else if (typeof t.withStageProp === "boolean") {
    form.withStageProp = t.withStageProp;
    form.propMode = t.withStageProp ? "auto" : "off";
  } else {
    form.withStageProp = Boolean(t.counts?.stage_prop_triangles);
    form.propMode = form.withStageProp ? "auto" : "off";
  }
  form.posture = typeof t.posture === "string" ? t.posture : "";
  form.terrainKind = t.terrainKind || "flat";
  form.emotion = t.emotion || "warm_smile";
  form.endEmotion = typeof t.endEmotion === "string" ? t.endEmotion : "";
  form.gazePreset = typeof t.gazePreset === "string" && t.gazePreset ? t.gazePreset : "auto";
  form.ambient_lux = typeof t.ambient_lux === "number" && Number.isFinite(t.ambient_lux) ? t.ambient_lux : 350;
  // Restore explicit eye overrides (including exact numeric 0!), and explicitly clear absent overrides so
  // switching takes NEVER leaks controls from a previously selected take!
  if (typeof t.blink_rate_per_min === "number" && Number.isFinite(t.blink_rate_per_min)) {
    form.blink_rate_per_min = t.blink_rate_per_min;
  } else if (
    t.brainPlan?.provenance?.eye_feel?.blink_rate_per_min === "explicit_request" &&
    typeof t.brainPlan?.resolved_style?.eye_feel?.blink_rate_per_min === "number"
  ) {
    form.blink_rate_per_min = t.brainPlan.resolved_style.eye_feel.blink_rate_per_min;
  } else {
    form.blink_rate_per_min = "";
  }
  if (typeof t.vor_gain === "number" && Number.isFinite(t.vor_gain)) {
    form.vor_gain = t.vor_gain;
  } else if (
    t.brainPlan?.provenance?.eye_feel?.vor_gain === "explicit_request" &&
    typeof t.brainPlan?.resolved_style?.eye_feel?.vor_gain === "number"
  ) {
    form.vor_gain = t.brainPlan.resolved_style.eye_feel.vor_gain;
  } else {
    form.vor_gain = "";
  }
  if (typeof t.withPonytail === "boolean") form.withPonytail = t.withPonytail;
  else if (typeof t.counts?.ponytail_segments === "number") form.withPonytail = t.counts.ponytail_segments > 0;
  else form.withPonytail = false;
  form.withGlasses = typeof t.withGlasses === "boolean" ? t.withGlasses : Boolean(t.counts?.glasses_triangles);
  form.dialogueText = typeof t.dialogueText === "string" ? t.dialogueText : "";
  consentSave.value = false;
}

function selectTake(id: string) {
  const found = takes.value.find((t) => t.takeId === id) || null;
  if (found && found.takeId !== take.value?.takeId) {
    take.value = found;
    syncFormFromTake(found);
    shotKind.value = found.mode === "dialogue" ? "two_shot" : "full_body";
    savedProjectId.value = "";
    error.value = "";
    notice.value = "";
    viewerReady.value = false;
    userOrbited.value = false;
    time.value = 0;
  }
}

async function apiPost(payload: Record<string, unknown>) {
  const res = await fetch("/api/character-studio", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-BlueDraft-Build": "1" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data?.error || `HTTP ${res.status}`);
  return data;
}

async function refreshStatus() {
  try {
    const res = await fetch(`/api/character-studio?scope=${encodeURIComponent(form.scope)}&actorId=${encodeURIComponent(form.actorId)}`);
    const data = await res.json();
    phase4Available.value = Boolean(data.phase4Available);
    capabilityError.value = data.capabilityError || null;
    takes.value = Array.isArray(data.takes) ? data.takes : [];
    storedPrefs.value = data.preferences || {};
    if (!take.value && takes.value.length > 0) {
      const validTake =
        takes.value.find((t) => t.integrityOk !== false && !t.needsRecheck) ||
        takes.value.find((t) => t.integrityOk !== false) ||
        null;
      if (validTake) {
        take.value = validTake;
        syncFormFromTake(validTake);
        shotKind.value = validTake.mode === "dialogue" ? "two_shot" : "full_body";
      }
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loaded.value = true;
  }
}

async function rehearse() {
  busy.value = true;
  busyLabel.value = "Planning with Design Brain & compiling verified character…";
  error.value = "";
  notice.value = "";
  savedProjectId.value = "";
  try {
    const data = await apiPost({
      action: "rehearse",
      scope: form.scope,
      actorId: form.actorId,
      bodyPreset: form.bodyPreset,
      stature_m: form.stature_m,
      actionPreset: form.actionPreset,
      wardrobe: form.wardrobe,
      hairstyle: form.hairstyle,
      skinTone: form.skinTone,
      hairColor: form.hairColor,
      eyeColor: form.eyeColor,
      handPose: form.handPose,
      posture: form.posture || undefined,
      terrainKind: form.terrainKind,
      emotion: form.emotion,
      endEmotion: form.endEmotion || undefined,
      gazePreset: form.gazePreset,
      ambient_lux: form.ambient_lux,
      dialogueText: form.dialogueText,
      blink_rate_per_min: form.blink_rate_per_min === "" ? undefined : Number(form.blink_rate_per_min),
      vor_gain: form.vor_gain === "" ? undefined : Number(form.vor_gain),
      withPonytail: form.withPonytail,
      withGlasses: form.withGlasses,
      withStageProp:
        form.actionPreset === "walk_reach" || form.actionPreset === "reach_overhead"
          ? form.propMode !== "off"
          : form.withStageProp,
      propMode:
        form.actionPreset === "walk_reach" || form.actionPreset === "reach_overhead"
          ? form.propMode
          : form.withStageProp
            ? "auto"
            : "off",
      allowStyleMemory: form.allowStyleMemory,
    });
    take.value = data.take;
    shotKind.value = "full_body";
    if (Array.isArray(data.takes)) takes.value = data.takes;
    viewerReady.value = false;
    userOrbited.value = false;
    time.value = 0;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function rehearseDialogue() {
  busy.value = true;
  busyLabel.value = "Coordinating Argyle-Cook gaze & compiling two-person dialogue scene…";
  error.value = "";
  notice.value = "";
  savedProjectId.value = "";
  try {
    const data = await apiPost({
      action: "rehearse_dialogue",
      ariaLine: dialogueForm.ariaLine,
      ariaEmotion: dialogueForm.ariaEmotion,
      ariaWardrobe: dialogueForm.ariaWardrobe,
      ariaHairstyle: dialogueForm.ariaHairstyle,
      ariaSkinTone: dialogueForm.ariaSkinTone,
      ariaHairColor: dialogueForm.ariaHairColor,
      ariaGlasses: dialogueForm.ariaGlasses,
      marcusLine: dialogueForm.marcusLine,
      marcusEmotion: dialogueForm.marcusEmotion,
      marcusWardrobe: dialogueForm.marcusWardrobe,
      marcusHairstyle: dialogueForm.marcusHairstyle,
      marcusSkinTone: dialogueForm.marcusSkinTone,
      marcusHairColor: dialogueForm.marcusHairColor,
      marcusGlasses: dialogueForm.marcusGlasses,
      ariaReply: dialogueForm.ariaReply,
      separation_m: dialogueForm.separation_m,
      ambient_lux: dialogueForm.ambient_lux,
      withPonytail: dialogueForm.withPonytail,
    });
    take.value = data.take;
    shotKind.value = "two_shot";
    if (Array.isArray(data.takes)) takes.value = data.takes;
    viewerReady.value = false;
    userOrbited.value = false;
    time.value = 0;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function rememberStyle() {
  if (!consentSave.value || studioMode.value !== "single") return;
  busy.value = true;
  busyLabel.value = "Saving consented character style to Design Brain…";
  error.value = "";
  notice.value = "";
  try {
    const payload = pendingStyleToSave.value;
    const data = await apiPost({
      action: "remember_style",
      scope: form.scope,
      actorId: form.actorId,
      consented: true,
      eye_feel: payload.eye_feel,
      posture_feel: payload.posture_feel,
    });
    storedPrefs.value = data.preferences || {};
    consentSave.value = false;
    notice.value = `Saved workspace defaults (${payload.posture_feel.default_posture} posture · ${payload.eye_feel.blink_rate_per_min}/min · VOR ${payload.eye_feel.vor_gain}).`;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function forgetStyle() {
  busy.value = true;
  busyLabel.value = "Forgetting workspace character style…";
  error.value = "";
  notice.value = "";
  try {
    const data = await apiPost({
      action: "forget_style",
      scope: form.scope,
      actorId: form.actorId,
      bucket: "expressive",
    });
    storedPrefs.value = data.preferences || {};
    consentSave.value = false;
    notice.value = "Workspace character expressive style cleared.";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function saveToProjects() {
  if (!take.value) return;
  savingProject.value = true;
  error.value = "";
  notice.value = "";
  try {
    const data = await apiPost({
      action: "save_to_project",
      takeId: take.value.takeId,
      title: take.value.title,
    });
    savedProjectId.value = data.projectId || "";
    notice.value = `Saved "${take.value.title}" to Projects.`;
    if (data.projectId) emit("saved", data.projectId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    savingProject.value = false;
  }
}

function onStudioKeydown(e: KeyboardEvent) {
  if (filmOpen.value || !take.value || take.value.integrityOk === false) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
  if (e.code === "Space") {
    e.preventDefault();
    if (viewerReady.value) viewer.value?.togglePlay();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    if (viewerReady.value) stepFrame(-1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    if (viewerReady.value) stepFrame(1);
  } else if (e.key === "b" || e.key === "B") {
    showBones.value = !showBones.value;
  } else if (e.key === "r" || e.key === "R") {
    relockCamera();
  } else if (/^[1-5]$/.test(e.key)) {
    const idx = Number(e.key) - 1;
    const btn = activeShotButtons.value[idx];
    if (btn) selectShot(btn.id);
  }
}

onMounted(() => {
  window.addEventListener("keydown", onStudioKeydown);
  if (studioRoot.value) studioRoot.value.scrollTop = 0;
  if (pictureEl.value && typeof ResizeObserver !== "undefined") {
    stageResizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.height <= 0) return;
      const next = rect.width / rect.height;
      if (Math.abs(next - stageAspect.value) > 0.03) {
        stageAspect.value = next;
        if (viewerReady.value && !userOrbited.value && take.value) {
          viewer.value?.restore(trackedCameraAt(time.value));
        }
      }
    });
    stageResizeObserver.observe(pictureEl.value);
  }
  void refreshStatus();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onStudioKeydown);
  stageResizeObserver?.disconnect();
  stageResizeObserver = null;
});
</script>

<style scoped>
.char-studio {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #f4f6fa;
  color: #162238;
}
.char-studio.film-mode {
  background: #0d1118;
  color: #f2f5fb;
}
.cs-header,
.cs-head-left,
.cs-head-actions,
.stagebar,
.stage-meta,
.transport,
.metrics-strip,
.shot-switch,
.kv,
.prov-box > div {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cs-header,
.stagebar {
  padding: 12px 16px;
  background: #fff;
  border-bottom: 1px solid #dde3ed;
}
.cs-header {
  justify-content: space-between;
  flex-wrap: wrap;
}
.cs-head-left strong {
  font-weight: 650;
  font-size: 18px;
  letter-spacing: -0.04em;
  white-space: nowrap;
}
.cs-take-select {
  flex: 1 1 220px;
  max-width: 460px;
}
.cs-head-actions {
  flex-wrap: wrap;
}
.stagebar {
  justify-content: space-between;
  flex-wrap: wrap;
}
.grow {
  flex: 1;
}
button,
input[type="text"],
input[type="number"],
.link-btn {
  font: inherit;
  min-width: 0;
  min-height: 36px;
  background: #f2f5f9;
  color: #16223c;
  border: 1px solid #dce2ec;
  border-radius: 10px;
  padding: 6px 11px;
  line-height: 1.35;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
}
select {
  font: inherit;
  min-width: 0;
  height: 38px;
  width: 100%;
  display: block;
  appearance: none;
  -webkit-appearance: none;
  background-color: #fff;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%234b5a72' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  background-size: 12px;
  color: #16223c;
  border: 1px solid #dce2ec;
  border-radius: 10px;
  padding: 0 34px 0 11px;
  line-height: 36px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
input[type="text"],
input[type="number"] {
  background: #fff;
  display: block;
  width: 100%;
}
textarea {
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.38;
  color: #16223c;
  background: #fff;
  border: 1px solid #dce2ec;
  border-radius: 10px;
  padding: 8px 11px;
  width: 100%;
  min-height: 54px;
  resize: vertical;
  display: block;
  box-sizing: border-box;
}
button,
select,
summary,
.link-btn {
  cursor: pointer;
}
button:hover:not(:disabled),
.link-btn:hover,
.shot-switch button[aria-pressed="true"] {
  background: #e5edff;
  color: #153ab2;
  border-color: #a9c3ff;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.blue,
.play {
  background: #214ee9;
  color: #fff;
  border-color: transparent;
  font-weight: 600;
}
.blue:hover:not(:disabled),
.play:hover:not(:disabled) {
  background: #133bbf;
  color: #fff;
}
.wide {
  width: 100%;
  min-height: 44px;
}
.alert {
  padding: 10px 18px;
  background: #ffe9e6;
  color: #932919;
  font-size: 13px;
}
.notice-bar {
  padding: 10px 18px;
  background: #e2f6ef;
  color: #115c4d;
  font-size: 13px;
}
.working {
  padding: 10px 18px;
  background: #e5efff;
  color: #183b8c;
  font-size: 13px;
}
.upgrade-banner {
  margin: 12px 14px 0;
  padding: 12px 16px;
  border-radius: 14px;
  background: #fff4dd;
  color: #7c3f0c;
  font-size: 13px;
}
.upgrade-banner p {
  margin: 4px 0 0;
}
.work {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  min-height: 0;
  flex: 1;
  gap: 12px;
  padding: 12px;
}
.char-stage-pane,
aside {
  background: #fff;
  border-radius: 18px;
  border: 1px solid #e2e7f0;
  overflow: auto;
}
.char-stage-pane {
  display: flex;
  flex-direction: column;
}
.stagebar span,
.transport time {
  color: #536178;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.shot-switch button {
  font-size: 12px;
  min-height: 30px;
  padding: 4px 10px;
}
.picture {
  position: relative;
  flex: 1;
  min-height: 340px;
  background: #e9ecf2;
  overflow: hidden;
}
.picture :deep(.explore),
.picture :deep(.viewport) {
  height: 100%;
  width: 100%;
  border-radius: 0;
  aspect-ratio: auto;
}
.picture :deep(.explore > small) {
  display: none;
}
.empty-stage {
  height: 100%;
  display: grid;
  place-items: center;
  padding: 28px;
  background: radial-gradient(circle at 50% 35%, #f8fbff, #e4eaf6);
}
.empty-card {
  max-width: 480px;
  text-align: center;
  display: grid;
  gap: 12px;
  justify-items: center;
}
.empty-card small {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.13em;
  color: #214ee9;
}
.empty-card h2 {
  margin: 0;
  font-size: 28px;
  letter-spacing: -0.04em;
  line-height: 1.1;
}
.empty-card p {
  margin: 0;
  color: #4f5d75;
  font-size: 14px;
  line-height: 1.5;
}
.launch-btn {
  min-height: 46px;
  padding: 0 20px;
}
.inset-bar {
  position: absolute;
  top: 14px;
  left: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 2;
}
.inset {
  padding: 6px 12px;
  border-radius: 99px;
  background: #ffffffde;
  backdrop-filter: blur(10px);
  font-size: 12px;
  pointer-events: none;
}
.relock-btn {
  min-height: 28px;
  padding: 4px 11px;
  border-radius: 99px;
  font-size: 12px;
  font-weight: 600;
  background: #214ee9;
  color: #fff;
  border-color: transparent;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.22);
}
.relock-btn:hover:not(:disabled) {
  background: #133bbf;
  color: #fff;
}
.t-mini {
  min-height: 30px;
  padding: 4px 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.t-mini[aria-pressed="true"] {
  background: #e5edff;
  color: #153ab2;
  border-color: #a9c3ff;
}
.subtitle-ribbon {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 14px;
  margin: 0 auto;
  max-width: 620px;
  padding: 9px 14px;
  border-radius: 12px;
  background: rgba(17, 25, 42, 0.84);
  color: #f4f7fc;
  backdrop-filter: blur(10px);
  font-size: 13px;
  line-height: 1.4;
  display: flex;
  align-items: baseline;
  gap: 8px;
  pointer-events: none;
}
.subtitle-ribbon strong {
  color: #8bb4ff;
  font-weight: 700;
  white-space: nowrap;
}
.mode-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  background: #eef2f8;
  border-radius: 12px;
}
.mode-tabs button {
  min-height: 32px;
  border: 0;
  background: transparent;
  border-radius: 9px;
  font-size: 12px;
  font-weight: 600;
  color: #4b5a72;
}
.mode-tabs button[aria-selected="true"] {
  background: #fff;
  color: #153ab2;
  box-shadow: 0 1px 4px rgba(17, 36, 84, 0.1);
}
.transport {
  padding: 12px 16px;
  flex-wrap: wrap;
}
.transport input {
  flex: 1 1 120px;
  min-width: 0;
  accent-color: #214ee9;
}
.metrics-strip {
  flex-wrap: wrap;
  padding: 0 16px 14px;
  gap: 6px;
}
.pill {
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 4px 9px;
  border-radius: 99px;
  background: #eef2f8;
  color: #36455e;
}
.pill.ok {
  background: #def5ec;
  color: #0e604c;
}
.pill.warn {
  background: #fff0d6;
  color: #8a4308;
}
aside {
  padding: 15px;
  display: grid;
  gap: 16px;
  align-content: start;
}
form,
.group {
  display: grid;
  gap: 10px;
}
.group small {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.13em;
  color: #214ee9;
}
label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  font-weight: 560;
  color: #4b5a72;
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.check-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-weight: 500;
  color: #26354d;
}
.check-row input {
  margin-top: 2px;
  accent-color: #214ee9;
}
details {
  border-top: 1px solid #e4e8ef;
  padding-top: 12px;
  display: grid;
  gap: 10px;
}
summary {
  font-size: 13px;
  font-weight: 650;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.brain-dot {
  font-size: 11px;
  background: #e1f5ef;
  color: #115c4d;
  padding: 2px 8px;
  border-radius: 99px;
}
.small-copy {
  margin: 0;
  font-size: 12px;
  color: #54627a;
  line-height: 1.45;
}
.prov-box {
  background: #f5f8fd;
  border: 1px solid #e1e8f5;
  border-radius: 10px;
  padding: 10px;
  display: grid;
  gap: 5px;
  font-size: 12px;
}
.prov-box > div,
.kv {
  justify-content: space-between;
  font-size: 12px;
  gap: 10px;
}
.prov-box code,
.kv code {
  font-family: ui-monospace, monospace;
  font-size: 11px;
  color: #1c3d90;
}
@media (max-width: 820px) {
  .char-studio:not(.film-mode) {
    overflow: auto;
    display: block;
  }
  .cs-header {
    padding: 10px 12px;
    gap: 8px;
  }
  .cs-head-left {
    width: 100%;
    justify-content: space-between;
  }
  .cs-take-select {
    flex: 1 1 100%;
    max-width: none;
  }
  .cs-head-actions {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }
  .cs-head-actions button,
  .cs-head-actions .link-btn {
    font-size: 11.5px;
    padding: 6px 4px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .work {
    grid-template-columns: minmax(0, 1fr);
    padding: 8px;
    flex: none;
  }
  .char-stage-pane,
  aside {
    overflow: visible;
  }
  .stagebar {
    padding: 10px 12px;
    gap: 8px;
  }
  .picture {
    flex: none;
    height: 360px;
    min-height: 320px;
  }
  .shot-switch {
    width: 100%;
    flex-wrap: wrap;
    gap: 6px;
  }
  .shot-switch button {
    flex: 0 1 auto;
  }
  .transport {
    padding: 10px 12px;
  }
  .metrics-strip {
    padding: 0 12px 12px;
  }
}
.kbd-hint {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 2px 14px 6px;
  font-size: 11px;
  color: #64748b;
}
.kbd-hint kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  color: #334155;
  margin-right: 3px;
}
@media (max-width: 700px) {
  .kbd-hint {
    display: none;
  }
}
</style>

<style>
/* Native Dark Mode support for Human Studio (scoped to :not(.film-mode) so FilmStage keeps its own buttons) */
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) {
  background: #0b101b;
  color: #eef2fb;
  color-scheme: dark;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .cs-header,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .stagebar {
  background: #121926;
  border-bottom-color: #243044;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .char-stage-pane,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) aside {
  background: #121926;
  border-color: #243044;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) button,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) input[type="text"],
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) input[type="number"],
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) textarea,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .link-btn {
  background: #192233;
  color: #eef2fb;
  border-color: #2b384f;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) select {
  background-color: #192233;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%2394a3b8' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E");
  color: #eef2fb;
  border-color: #2b384f;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) button:hover:not(:disabled),
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .link-btn:hover,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .shot-switch button[aria-pressed="true"] {
  background: #1d3257;
  color: #93c5fd;
  border-color: #3b66b8;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .blue,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .play,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .relock-btn {
  background: #2563eb;
  color: #ffffff;
  border-color: transparent;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .blue:hover:not(:disabled),
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .play:hover:not(:disabled),
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .relock-btn:hover:not(:disabled) {
  background: #1d4ed8;
  color: #ffffff;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .stagebar span,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .transport time,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .small-copy,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .empty-card p {
  color: #94a3b8;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) label {
  color: #a7b6cd;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .check-row {
  color: #dce5f4;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .group small,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .empty-card small {
  color: #60a5fa;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .picture {
  background: #151d2e;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .empty-stage {
  background: radial-gradient(circle at 50% 35%, #172338, #0d1320);
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .inset {
  background: rgba(15, 23, 42, 0.86);
  color: #e2e8f0;
  border: 1px solid rgba(148, 163, 184, 0.22);
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .t-mini[aria-pressed="true"] {
  background: #1d3560;
  color: #bfdbfe;
  border-color: #3b82f6;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .mode-tabs {
  background: #0d1320;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .mode-tabs button {
  background: transparent;
  border-color: transparent;
  color: #94a3b8;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .mode-tabs button[aria-selected="true"] {
  background: #1e293b;
  color: #93c5fd;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .pill {
  background: #1b2538;
  color: #cbd5e1;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .kbd-hint {
  color: #7e8da4;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .kbd-hint kbd {
  background: #182234;
  border-color: #2b384f;
  color: #cbd5e1;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .pill.ok,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .brain-dot {
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .pill.warn {
  background: rgba(251, 191, 36, 0.16);
  color: #fcd34d;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) details {
  border-top-color: #243044;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .prov-box {
  background: #0e1523;
  border-color: #243044;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .prov-box code,
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .kv code {
  color: #93c5fd;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .alert {
  background: rgba(244, 63, 94, 0.16);
  color: #fda4af;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .notice-bar {
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .working {
  background: rgba(59, 130, 246, 0.16);
  color: #93c5fd;
}
html[data-theme="dark"] .char-studio.char-studio:not(.film-mode) .upgrade-banner {
  background: rgba(245, 158, 11, 0.15);
  color: #fcd34d;
}
</style>
