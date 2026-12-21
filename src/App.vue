<template>
  <ProjectWorkspace v-if="portableOpen" :sample-room="sampleRoom" :local-id="portableId" :initial-file="archive"
    :can-iterate="canIterate" :versions="editorVersions" @iteration="openSavedIteration"
    :title="activeRoute==='project'?activeProject?.displayName||undefined:undefined" @close="closeEditor">
    <template #preferences><Preferences :theme="theme" @toggle="toggleTheme"/></template>
  </ProjectWorkspace>
  <SceneDirector v-if="directing" :source="directing" :requested="requestedTake" :projects="projects" @close="closeScene" />
  <EditorialStudioModal v-if="editorialOpen" :show-scenes="!!projectHub" @scenes="closeEditorial();projectHub?.openScenes()" :initial-workspace="editorialWorkspace" @close="closeEditorial" />
  <CreationFilm v-if="film" @mounted="modalMounted=true" :poster="film.poster" :surface-hints="activeProject?.id===film.project ? activeProject?.surfaceHints : undefined" :look :look-status :can-save-look @preview-look="previewLook" @save-look="saveLook" :project="film.project" :revision="film.edition?.revision || sourceRev" :variant="film.edition?.variant" :perform="film.run" :source="film.source" :label="film.label" :live="film.live" :mix="sessionMix" @mix="rememberMix" @close="closeFilm"/>
  <div class="studio-shell" :inert="portableOpen || !!film || !!directing || editorialOpen" :class="{'focus-view': focusMode,screening:sequenceOpen&&!focusMode&&activeRoute==='project'}">
    <input ref="archivePicker" type="file" accept=".bdproject" hidden @change="importFile" />
    <header v-if="activeRoute!=='home' || !quickOpen" class="app-bar" :class="{'project-bar':activeRoute==='project'}">
      <div class="app-identity">
        <button class="wordmark" :title="backLabel" :aria-label="backLabel" @click="backToLibrary">
          <StudioIcon v-if="activeRoute!=='home'" name="arrow-left" :size="18" /><img v-else class="home-logo" src="/icons/icon-192.png?switch" width="29" height="29" alt="">
          <span v-if="activeRoute!=='project'" class="studio-logo-text">Bluedraft</span>
          <template v-else><img class="rail-logo" src="/icons/icon-192.png?switch" width="29" height="29" alt=""/><span class="project-parent">{{ homeOrigin?.label || tr("Projects") }}</span></template>
        </button>
        <template v-if="activeRoute==='project'">
          <span class="crumb">/</span>
          <button class="quick-switch" v-model-cover="activeCoverModel" @click="toggleDrawer('catalog')" :title="tr('Switch model')">
            <img v-if="activeProjectThumb" class="switch-thumb" :src="activeProjectThumb" alt="" />
            <span>{{ activeProjectDisplayName }}</span><StudioIcon name="chevron-down" :size="15"/>
          </button>
          <ChoiceDropdown v-if="activeIteration" class="iteration-picker" :label="tr('Iterations')" heading
            :model-value="activeProjectId" :options="iterationOptions" @update:model-value="chooseIteration">
            <template #trigger><span>V{{ activeIteration.number }}</span></template>
          </ChoiceDropdown>
        </template>
      </div>
      <button v-if="activeRoute==='project' && mode!=='model'" class="return-work" :aria-label="tr('Workspace')" @click="showModel">
        <StudioIcon name="arrow-left"/><span>{{tr('Workspace')}}</span>
      </button>
      <button v-if="activeRoute==='home'" class="library-search" @click="projectHub?.search()" :aria-label="tr('Search everything')">
        <StudioIcon name="search" :size="17"/><span>{{tr("Search models, workspaces and tools…")}}</span><span class="compact-search">{{tr("Search")}}</span><kbd>⌘ K</kbd>
      </button>
      <strong v-else-if="activeRoute!=='project'" class="utility-title">{{ tr(activeRoute==='system'?'Settings':'Design Brain') }}</strong>
      <div class="app-actions">
        <span class="watch-state" :class="{online:sseConnected}" :title="lastReloadLabel"><i/>{{tr(sseConnected?'Live':'Offline')}}</span>
        <button
          v-if="activeRoute!=='project' && updates?.hasUpdate"
          type="button"
          class="btn update-pill"
          :title="updateActionTooltip"
          @click="openUpdateModal(false)"
        >
          <i class="update-dot" aria-hidden="true" />
          <StudioIcon name="update" :size="15" />
          <span class="update-pill-label">{{ updateActionLabel }}</span>
        </button>
        <Preferences v-if="activeRoute!=='project'" :theme="theme" @toggle="toggleTheme"/>
        <button v-if="activeRoute!=='project'" class="icon-action" :class="{chosen:activeRoute==='system'}" :title="tr('Settings')" @click="navigateTo('system')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9 4l1-2h4l1 2 2 1 2-.1 2.2 3.6-1 2V13l1 2.2-2.2 3.7-2-.1-2 1.1-1 2.1h-4l-1-2.1-2-1-2 .1-2.2-3.8 1-2.2v-2.5l-1-2L5 4.9 7 5z"/><circle cx="12" cy="12" r="3.6"/></svg>
        </button>
        <template v-else>
          <button class="icon-action work-search" :aria-label="tr('Search actions and parts')" :title="tr('Search actions and parts')+' (⌘ K)'" @click="actionFinder?.open()">
            <StudioIcon name="search" :size="19"/><kbd>⌘ K</kbd>
          </button>
          <button v-if="activeProject && mode==='model'" class="icon-action project-review" :aria-label="tr('Review')" :title="tr('Review')" @click="openTool('diffs')">
            <StudioIcon name="shield" :size="18"/><span>{{tr('Review')}}</span><b v-if="attention" class="attention">{{attention}}</b>
          </button>
          <button v-if="activeProject && !activeProject.archived && mode!=='creation' && nextBuildStep(activeProject)"
            type="button" class="btn direct-build" :class="{'make-copy':activeProject.managed}" :aria-label="tr(activeProject.managed?'Edit project':nextBuildStep(activeProject)||'Build model')" :title="tr(activeProject.managed?'Edit project':'Build model')"
            @click="!activeProject.managed && nextBuildStep(activeProject) ? openProjectCreation(activeProject.id) : showBuildOptions()">
            <StudioIcon :name="activeProject.managed?'edit':'bolt'" :size="16"/><span>{{tr(activeProject.managed?'Edit project':nextBuildStep(activeProject)||"Build")}}</span>
          </button>
          <button v-if="sequenceOpen" class="icon-action screening-panel" :aria-label="tr(inspectorOpen?'Collapse inspector':'Expand inspector')" :title="tr('Details, memory, files and tools')" :aria-expanded="inspectorOpen" @click="inspectorOpen ? inspectorOpen=false : showPanel(inspectorTab)"><StudioIcon name="sidebar" :size="18"/></button>
          <button class="btn direct-export" :aria-label="tr('Share & export')" :title="tr('Share & export')+' · '+studioActionTooltip" @click="openShareDesk()">
            <StudioIcon name="share" :size="18"/><span>{{tr('Share & export')}}</span>
          </button>
          <DropdownMenu :label="tr('More')">
            <button type="button" role="menuitem" tabindex="-1" @click="openTool('blueprint')"><StudioIcon name="blueprint"/> {{tr('Blueprint')}}</button>
            <button type="button" v-if="mode!=='model'" role="menuitem" tabindex="-1" @click="openTool('diffs')"><StudioIcon name="shield"/> {{tr('Review')}}</button>
            <button type="button" v-if="activeProject?.glbs.length" role="menuitem" tabindex="-1" @click="openScene"><StudioIcon name="scene"/> {{tr('Timeline Studio')}}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="openEditorial()"><StudioIcon name="film"/> {{tr('Editorial Studio')}}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="showPanel('files')"><StudioIcon name="folder"/> {{tr('Source & files')}}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="openMemory(false)"><StudioIcon name="brain"/> {{tr('Design Brain')}}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="navigateTo('system')"><StudioIcon name="wrench"/> {{tr('System & tools')}}</button>
            <button v-if="activeProject && !activeProject.archived" type="button" role="menuitem" tabindex="-1" @click="showBuildOptions()">
              <StudioIcon :name="activeProject.managed?'edit':'bolt'"/> {{ tr(activeProject.managed?'Edit project':'Build model') }}
            </button>
            <button v-if="canIterate && activeProject && !activeProject.archived" type="button" role="menuitem"
              tabindex="-1" :disabled="creatingIteration" @click="startIteration">
              <StudioIcon name="clock"/> {{tr('New iteration')}}
            </button>

            <button type="button" role="menuitem" tabindex="-1" v-if="selectedAsset" @click="changeAccess"><StudioIcon :name="audiences[publishAccess.visibility].icon"/> {{ tr("Studio sharing") }}</button>
            <button type="button" role="menuitem" tabindex="-1" v-if="hasConceptRef" @click="showModel();compareConcept=!compareConcept"><StudioIcon name="split"/> {{tr(compareConcept?'Close comparison':'Compare concept')}}</button>
            <button v-if="activeProject?.glbs.length" type="button" role="menuitem" tabindex="-1" @click="watchFilm()"><StudioIcon name="play"/> {{ tr('Watch creation') }}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="openCreationReplay"><StudioIcon name="film"/> {{ tr('Replay') }}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="enterFocus"><StudioIcon name="maximize"/> {{ tr('Presentation') }}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="openCreation"><StudioIcon name="clock"/> {{ tr('Build history') }}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="autoFollowLive=!autoFollowLive"><StudioIcon name="bolt"/>{{tr(autoFollowLive?'Pause live updates':'Follow live builds')}}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="studioConnectOpen=true"><StudioIcon name="link"/>{{studioStatus.connected?'@'+studioStatus.handle:tr('Connect Studio')}}</button>
            <button type="button" role="menuitem" tabindex="-1" @click="openUpdateModal(!updates)">
              <StudioIcon name="update"/>
              <span>{{ updates?.hasUpdate ? updateActionLabel : tr('Check for updates') }}</span>
              <i v-if="updates?.hasUpdate" class="update-dot" aria-hidden="true" style="margin-left: auto;" />
            </button>
            <span :title="lastReloadLabel">{{tr(sseConnected?'Connected':'Offline')}}</span>
          </DropdownMenu>
        </template>
      </div>
    </header>
    <button v-if="focusMode && !coverOpen && !sequenceOpen" class="exit-focus btn" @click="focusMode=false">Esc · {{tr('Exit')}}</button>

    <!-- VIEW 1: STUDIO HOMEPAGE VISUAL GALLERY (/) -->
    <main v-if="activeRoute === 'home'" class="studio-main studio-page-main">
      <QuickCreate v-if="quickOpen" :theme="theme" @toggle-theme="toggleTheme" :resume="homeDraft" :gallery="spaceBoard.main" @stash="homeDraft=$event" :projects="library" @open="openProjectRoute($event,true)" @added="openSavedIteration({id:$event})" @import="openArchive" @library="setQuick(false)" @guided="setQuick(false); startAssetBrief()" @brain="openMemory(false)" @system="navigateTo('system')" @watch="watchBuild" @editorial="openEditorial($event)"/>
      <ProjectHub v-else
        :scene-revision="sceneRevision" @animate="directFromHome" @workspace="openEditor"
        ref="projectHub" @editorial="openEditorial()" @human="openStudioMode('human')" @structures="openStudioMode('structures')" :draft="homeDraft" @brain="openMemory" @system="navigateTo('system')" :library="library" :builds="projects" :workspaces="workspaces" :connected="sseConnected" :sync="spaceSync" @state="spaceSettings=$event" @visibility="visibilityTarget=$event"
        @open="(id,file)=>openProjectRoute(id,true,false,file)" @activity="openProjectCreation" @archive="toggleArchiveProject"
        @organize="openOrganizeById" @pin="togglePinProject" @setup="setupModalOpen = true" @compose="setQuick(true)" @create="startAssetBrief"
        @import="archivePicker?.click()" @editor="openEditor()" @refresh="fetchCatalog(true,null,true)"
      >
        <template #default="{ projects: visibleLibrary }">
      <StudioHome
        :projects="visibleLibrary" :board="spaceBoard" @visibility="visibilityTarget=$event"
        :workspaces="workspaces"
        @open-creation="openProjectCreation" @open-project="openProjectRoute"
        @hover-project="onHoverProjectCard"
        @open-setup="setupModalOpen = true"
        @open-new-asset="newAssetModalOpen = true"
        @open-editor="openEditor"
        @import="archivePicker?.click()"
        :reload="libraryRevision"
        @organize-project="openOrganizeById($event.id)"
        @toggle-pin="togglePinProject"
        @toggle-archive="toggleArchiveProject"
        @delete-project="deleteProject"
        @copy-link="copyProjectLink"
        @unlink-workspace="unlinkWorkspace"
      />
        </template>
        <template #recovery>
          <div v-if="missingLink" class="model-missing" role="alert">
            <div><strong>{{tr("This model isn’t available here")}}</strong>
              <p>{{tr("The link may be out of date, or the model may be on another computer.")}}</p>
            </div>
            <button class="hub-btn" @click="projectHub?.search()"><StudioIcon name="search"/>{{tr("Find a model")}}</button>
            <button class="hub-btn" :disabled="retryLink" @click="recheckLink">{{tr(retryLink?'Checking…':'Try again')}}</button>
            <button class="glyphBtn" :aria-label="tr('Dismiss')" @click="missingLink=''"><StudioIcon name="x"/></button>
          </div>
        </template>
      </ProjectHub>
    </main>

    <!-- VIEW 2: FULL-WIDTH DESIGN BRAIN (/brain) -->
    <main v-else-if="activeRoute === 'brain'" class="studio-main studio-page-main">
      <BrainPanel ref="fullBrainRef" :models="library" @go-model="openProjectRoute" @photo-brief="startPhotoBrief" :project="activeProject" :workspaces="workspaces" @open-model="activeProject && openProjectRoute(activeProject.id)" />
    </main>

    <!-- VIEW 3: SYSTEM & TOOLCHAIN HUB (/system) -->
    <main v-else-if="activeRoute === 'system'" class="studio-main studio-page-main">
      <SystemHubView :connected="studioStatus.connected" :handle="studioStatus.handle" @connect="studioConnectOpen=true"
        :doctor="doctor"
        :updates="updates"
        :checking-updates="checkingUpdates"
        :projects="library"
        :workspaces="workspaces"
        @refresh-doctor="fetchDoctor(true)"
        @check-updates="fetchUpdates(true)"
        @open-updates="openUpdateModal(false)"
        @open-project="openProjectRoute"
        @open-setup="setupModalOpen = true"
        @unlink-workspace="unlinkWorkspace"
      />
    </main>

    <!-- VIEW 4: FOCUSED 3D ASSET WORKBENCH (/project/:id) -->
    <main v-else class="studio-main project-workbench" :data-project-id="activeProjectId">
      <ActionFinder ref="actionFinder" v-if="!film && !directing && !portableOpen" :list="allCommands" @start="stageRef?.closeViewMenu()"/>
      <ImportedPreview v-if="showImported&&importedModel&&activeGlbUrl" :key="activeGlbUrl" :project-src="activeGlbUrl" :project-name="activeProjectDisplayName" @close="showImported=false"/>
      <SceneRail :imported="importedModel" v-if="railVisible && activeProject" :cover="activeCoverModel && galleryCover(activeCoverModel)" :key="activeProject.id" :project="activeProject" :selected="selectedPartId" :hidden="hiddenParts"
        @collapse="railFolded=true" @parts="openDrawer('parts')" @tools="actionFinder?.open()" @pick="pickInScene"
        @visibility="toggleSceneVisibility($event.id)" @all="showAllParts"
        @replay="openCreationReplay" @blueprint="openTool('blueprint')" @files="showPanel('files')" @brain="showPanel('brain')" @photo="showReferences" />
      <div class="workspace-primary">
        <CreationCover ref="coverRef" :surface-hints="activeProject?.surfaceHints" :look v-if="coverOpen && (!film || !modalMounted) && filmSource" :key="activeProjectId || ''" :source="filmSource"
          :options="filmVariants" :selection="selectedFilmVariant" @choose="chooseFilmVariant"
          :prepared="!!sourceRev" :preview="currentEdition?.preview ?? previewSource" :label="activeProjectDisplayName" @history="coverMode='timeline'"
          :focused="focusMode" @focus="focusMode=!focusMode"
          @rebuild="watchFilm(true,$event)" @film="watchFilm(false,$event)" />
        <div class="stage-workspace" :class="{'creation-open':mode==='creation'}" v-show="showStage&&!coverOpen">
          <div class="orbit-area">
            <CreationSequence v-if="sequenceOpen && activeProject" :key="activeProject.id"
              ref="sequenceRef" :project="activeProject" :presenting="focusMode" @presentation="focusMode=!focusMode" :film-available="!!filmSource && !activeProject.pipeline?.active"
              @options="showBuildOptions()" @request-changes="showBuildOptions(true)" @focus-part="focusFromCreation"
              @reload="reloadBuild" @review="openTool('verify')" @revision-ready="reviewRevision"
              @try-movement="tryCreatedMovement" @exit="exitCreation" @film="openCover" @history="openInspectorHistory"/>
            <button v-if="inspectorHistory && mode==='creation'" class="btn return-sequence" @click="closeInspectorHistory">Six stages</button>
            <div class="model-launch" v-if="!focusMode && !showingStageBoard && mode !== 'creation'">
            <button v-if="!isMobileViewport && railFolded" class="btn unfold-rail" :aria-label="tr('Show scene')" @click="railFolded=false"><StudioIcon name="sidebar"/></button>
            <button v-if="!railVisible" class="btn parts-launch" :title="tr('Blueprint entries include assembly groups')" :aria-expanded="partsDocked" @click="toggleDrawer('parts')">
              <StudioIcon name="layers" :size="18"/> {{tr('Parts')}} {{activeProject?.blueprint?.parts.length}}
            </button>
            <button v-if="isMobileViewport && !partsDocked" class="btn quick-replay" :aria-label="tr(importedModel?'View model & clips':'Replay creation')" @click="openCreationReplay"><StudioIcon name="play"/><span>{{tr(importedModel?'Clips':'Replay')}}</span></button>
            <button v-if="!isMobileViewport && activeProject?.glbs.length" class="btn quick-film" @click="openScene"><StudioIcon name="film"/>{{tr('Film')}}</button>
            <button v-if="stageRef?.canRecord&&!stageRef?.capturing" type="button" class="btn arm-take" :title="tr(stageRef.recordingPerformance?'Stop recording':'Record a move')" @click="stageRef.recordPerformance()">
              <i class="record-dot"></i><span>{{tr(stageRef.recordingPerformance?'Stop recording':'Record a move')}}</span>
            </button>
            <div v-if="(stageRef?.namedPoses?.length || 0) > 1 && !stageRef?.capturing" class="model-pose-strip" role="group" :aria-label="tr('Poses')">
              <button
                v-for="(pose, pIdx) in (stageRef?.namedPoses || []).slice(0, 4)"
                :key="pose.id"
                type="button"
                class="model-pose-btn"
                :class="{ active: stageRef?.activePoseId === pose.id }"
                :aria-pressed="stageRef?.activePoseId === pose.id"
                :title="`${pose.label} (${pIdx + 1})`"
                @click="stageRef?.applyNamedPose(pose.id)"
              >
                {{ pose.label }}
              </button>
            </div>
            </div>
            <Stage3D
              :look :look-status :can-save-look @preview-look="previewLook" @save-look="saveLook"
              ref="stageRef" :theme="theme" :show-model="inspectorTab==='details' && inspectorOpen && !focusMode && mode !== 'creation'"
              :scene-covered="!!directing || sequenceOpen" :defer-content="sequenceOpen"
              :suspended="sequenceOpen || coverOpen || !!film || !!directing || !!shareDesk || portableOpen || !showStage" :project="viewedProject"
              @tool-sheet="onToolSheet" @search="actionFinder?.open()" @timeline-studio="openScene" @show-brain="inspectNote" @present="enterFocus" @camera-take="openFrom3D"
              :project-id="activeProject?.id || ''"
              :glb-url="activeGlbUrl"
              :blueprint="activeProject?.blueprint || null"
              :geo-report="viewedProject?.geoReport || null"
              :tex-report="viewedProject?.texReport || null"
              :diffs="viewedProject?.diffs || []"
              :reviews="activeProject?.reviews || []"
              :refs="activeProject?.refs || []"
              :traces="activeProject?.traces || []"
              :decals="activeProject?.decals || []"
              :renders="activeProject?.renders || []"
              :sub-parts="activeProject?.subParts || []"
              :pipeline="activeProject?.pipeline || null"
              :live-notice="liveNotice"
              :switching-label="switchingProjectLabel"
              :compare-concept="compareConcept"
              :creation-open="mode==='creation' && inspectorHistory"
              :creation-session="creationSession"
              :stage-visible="showStage"
              :has-svg="Boolean(activeProject?.svgUrl)"
              :hidden-parts="hiddenParts"
              :selected-part-id="selectedPartId"
              :isolated-label="isolatedLabel"
              @select-part="onStageSelectPart"
              @isolate-part="soloPart"
              @hide-part="hidePart"
              @show-all-parts="showAllParts"
              @inspect-stage="onInspectStage" @show-creation="openCreation" @play-creation="toggleReplay"
              @replay-status="setReplayStatus"
              @replay-error="flashNotice"
              @show-model="showModel"
              @open-parts="openDrawer('parts')"
              @open-tab="openTool"
              @open-blueprint="openActiveBlueprintLightbox"
              @open-lightbox="openLightbox"
              @create-pin="createPin"
            >
              <template #revise="{part,adjustMotion}" v-if="mode==='model' && activeProject?.tomlFile && !activeProject.managed && !activeProject.archived && !activeProject.pipeline?.active && activeGlbUrl && !focusMode && !compareConcept">
                <RevisionBar :adjust-motion="adjustMotion" :key="activeProject.id" :selection="part" :version="activeIteration?.number"
                  :pins="activeProject.reviews?.filter(p=>!p.resolved).length||0" @pin="startPin()"
                  @request="showBuildOptions(false,$event)" @deselect="selectedPartId=null"/>
              </template>
            </Stage3D>
            <CreationPanel
              v-if="inspectorHistory && mode==='creation' && !coverOpen && activeProject?.pipeline"
              :project="viewedProject!"
              :pipeline="activeProject.pipeline"
              :stage="previewStep"
              :playing="replaying"
              :active-url="activeGlbUrl?.split('?')[0]"
              :session="creationSession"
              @stage="chooseStage"
              @scrub="onCreationScrub"
              @version="chooseVersion"
              @replay="toggleReplay"
              :can-rebuild="!!sourceRev"
              @rebuild="watchFilm(true)"
              @film="watchFilm()"
              @cover="openCover"
              @exit="exitCreation"
              @select-part="onCreationSelectPart"
              @select-subassembly="onSelectSubassembly"
              @focus-check="onFocusCreationCheck"
              @focus-failure="onFocusCreationFailure"
              @compare-last-good="onCompareLastGood"
              @jump-live="onJumpToLive"
              @watch-project="onWatchOtherRun"
              @actuate-part="onActuateCreationPart"
              @section-part="onSectionCreationPart"
              @toggle-demo="stageRef?.togglePlayDemo()"
              @apply-pose="(id) => stageRef?.applyNamedPose(id)"
              @toggle-section="stageRef?.toggleSectionQuick()"
              @toggle-explode="stageRef?.toggleExplodeQuick()"
              @open-blueprint="openActiveBlueprintLightbox"
              @open-lightbox="(items, idx) => openLightbox({ items, index: idx })"
            />
          </div>
        </div>
        <InspectorDrawer v-show="!showStage" ref="workspaceRef" :mode="mode==='review'?'review':'blueprint'"
          :tab="activeTab" @set-tab="openTool" :project="activeProject" :workspaces="workspaces" :doctor="doctor"
          :selected-part-id="selectedPartId" @select-part="onSelectPartFromTree"
          @pin="startPin" @edit="openEditor(activeProject?.tomlFile?activeProject.id:undefined)"
          @request-changes="showBuildOptions(true,{text:''})"
          @focus-point="focus3dPoint" @toggle-review="toggleReview" @delete-review="deleteReview"
          @open-lightbox="openLightbox">
          <template #comparison v-if="selectedAsset && mode==='review' && activeTab==='diffs'">
            <div class="project-hub in-model-review">
              <HubReview toolbar :key="activeProjectId" :baseline-id="comparison?.id===activeProjectId ? comparison.base : undefined" :asset="selectedAsset" :current-id="activeProjectId" :access="publishAccess"
                :busy="reviewBusy" @review="saveModelReview" @inspect="inspectCompared" />
              <p role="status" v-if="reviewMessage">{{reviewMessage}}</p>
            </div>
          </template>
        </InspectorDrawer>
      </div>

      <div v-if="!focusMode && ((drawerOpen && !partsDocked))"
        class="drawer-scrim" @click="dismissOverlays" />

      <InspectorDock v-show="!focusMode&&(!sequenceOpen||inspectorOpen)" :open="inspectorOpen" :current="inspectorTab"
        @choose="showPanel" @toggle="inspectorOpen ? inspectorOpen=false : showPanel(inspectorTab)">
        <div id="model-panel" v-show="inspectorTab==='details'">
          <div v-if="mode==='creation' && activeProject" class="source-files">
            <h3>{{activeProject.displayName || activeProject.name}}</h3>
            <ModelFacts :project="activeProject"/>
            <button class="btn" @click="exitCreation">{{tr("Back to model")}}</button>
          </div>
        </div>
        <SourceFiles v-if="inspectorTab==='files' && activeProject" :project="activeProject"
          @edit="openEditor(activeProject.id)" @load="loadModelFile" />
        <InspectorDrawer v-if="panelTool" v-show="inspectorTab===panelTool" :models="library"
          @go-model="openProjectRoute" @all-memory="openMemory(false)" ref="inspectorRef" @export="openShareDesk(true)"
          mode="model" :tab="panelTool" @set-tab="openTool" :note-id="contextNote"
          :project="activeProject" :workspaces="workspaces" :doctor="doctor"
          :updates="updates" :checking-updates="checkingUpdates" :selected-part-id="selectedPartId"
          @refresh-doctor="fetchDoctor(true)" @check-updates="fetchUpdates(true)"
          @open-updates="openUpdateModal(false)" @open-model="returnFromBrain" />
      </InspectorDock>

      <!-- Slide-Over Left Drawer (Focused Assembly Parts + Compact Quick Switcher) -->
      <div v-if="drawerOpen && !focusMode" class="slide-drawer-left" :class="{'docked-parts':partsDocked}">
        <div class="slide-drawer-header">
          <span style="font-size: 13px; font-weight: 700; display: inline-flex; align-items: center; gap: 7px;">
            <StudioIcon :name="drawerMode === 'parts' ? 'layers' : 'grid'" :size="14" style="color: var(--cyan);" />
            {{tr(drawerMode==='parts'?'Parts':'Switch model')}}
          </span>
          <div style="display: flex; align-items: center; gap: 4px;">
            <button
              class="tiny-btn"
              :title="tr('Open full Projects Gallery')"
              @click="drawerOpen = false; navigateTo('home')"
            >
              <StudioIcon name="home" :size="14" />
            </button>
            <button class="tiny-btn" :title="tr('Close drawer')" @click="drawerOpen = false">
              <StudioIcon name="x" :size="15" />
            </button>
          </div>
        </div>

        <HierarchyTree
          ref="treeRef" :initial-mode="drawerMode" @mode="drawerMode=$event"
          :project="activeProject"
          :catalog-tree="switcherTree" :gallery="spaceBoard.main"
          :active-glb-url="activeGlbUrl"
          :selected-part-id="selectedPartId"
          :hidden-parts="hiddenParts"
          @select-project="onPickProjectFromDrawer"
          @hover-part="stageRef?.previewPart($event)"
          @select-glb="chooseVersion"
          @select-part="onSelectPartFromTree"
          @toggle-part="togglePart"
          @toggle-layer="toggleLayer"
          @solo-part="soloPart"
          @solo-layer="soloPartIds"
          @isolate-module="onIsolateModuleFromTree"
          @show-all="showAllParts"
          @open-setup="openSetupFromDrawer"
          @open-home="drawerOpen = false; navigateTo('home')"
          @open-organize="openOrganizeById"
          @classify-project="classifyProject"
        />
      </div>
    </main>

    <!-- Global Toast (visible on Home / Brain / System too) -->
    <div v-if="liveNotice && activeRoute !== 'project'" class="live-toast" style="bottom: 18px; right: 18px;">
      {{ liveNotice }}
    </div>

    <!-- Global Modals -->
    <SetupProjectModal
      v-if="setupModalOpen"
      :open="setupModalOpen"
      @close="setupModalOpen = false"
      @registered="onWorkspaceRegistered"
    />

    <NewAssetModal
      v-if="newAssetModalOpen"
      :open="newAssetModalOpen" :destination="assetDestination" :photo-brief="photoBrief"
      @close="newAssetModalOpen = false; assetDestination = undefined"
      @created="onNewAssetCreated" @watch="watchBuild"
      @open-project="openProjectCreation($event,false)"
    />

    <ShareExport v-if="shareDesk && activeProject && activeRoute==='project'" :key="[activeProject.id,shareAsset?.url,shareAsset?.mtimeMs].join('|')" :project="activeProject"
      :model="shareAsset" :title="activeProjectDisplayName" :access="studioActionLabel" :files="shareDesk==='files'"
      @publish="shareDesk=null;openPublish()" @close="shareDesk=null"/>
    <dialog v-if="buildFor" ref="buildDialog" class="modal-backdrop" @keydown.stop :aria-label="tr(buildFor.managed?'Edit project':'Build model')" @close="buildFor=null" @click.self="buildDialog?.close()">
      <div v-if="buildFor" class="modal-card" style="max-width:540px">
        <header class="modal-head">
          <strong style="min-width:0;overflow-wrap:anywhere">{{tr(buildFor.managed?'Edit project':(buildFor.pins||buildFor.request)?'Request changes':'Build model')}}<template v-if="!buildFor.managed"> · {{buildFor.name}}</template></strong>
          <button class="btn icon-only" :aria-label="tr('Close')" @click="buildDialog?.close()"><StudioIcon name="x"/></button>
        </header>
        <div class="modal-body">
          <PortableCopy v-if="buildFor.managed" :key="buildFor.id" :id="buildFor.id" @created="openEditableCopy"
            @cancel="buildDialog?.close()" @edit="openImportedBlueprint" />
          <BuildOptions v-else :id="buildFor.id" in-workbench :from-pins="buildFor.pins" :request="buildFor.request" @watch="watchBuild" @revision="watchRevision" />
        </div>
      </div>
    </dialog>

    <OrganizeProjectModal
      v-if="organizingProject"
      :project="organizingProject"
      :projects="library"
      :workspaces="workspaces"
      @close="organizingProject = null"
      @saved="applyCatalogSnapshot"
    />

    <MediaLightbox
      v-if="lightboxItems.length > 0"
      :items="lightboxItems"
      :index="lightboxIndex"
      @update:index="lightboxIndex = $event"
      @close="lightboxItems = []"
    />

    <StudioConnectModal
      v-if="studioConnectOpen"
      :open="studioConnectOpen"
      :status="studioStatus"
      @close="studioConnectOpen = false"
      @updated="onStudioStatusUpdated"
    />

    <VisibilityDialog v-if="visibilityTarget" :scope="visibilityTarget" :board="spaceBoard"
      @connect="visibilityTarget=undefined;studioConnectOpen=true" @close="visibilityTarget=undefined" @saved="savedVisibility" @reload="spaceSync++"/>
    <StudioPublishModal
      v-if="studioPublishOpen"
      :open="studioPublishOpen" :access="publishAccess" :initial-slug="publishSlug" @change-access="changeAccess"
      :project="activeProject"
      :status="studioStatus"
      :initial-remote="studioRemote"
      @close="studioPublishOpen = false"
      @open-connect="studioPublishOpen = false; studioConnectOpen = true"
      @published="spaceSync++; refreshStudioRemoteStatus()"
    />

    <UpdateModal
      v-if="updateModalOpen"
      :open="updateModalOpen"
      :updates="updates"
      :checking="checkingUpdates"
      :apply-job="updateApplyJob"
      :restarting="restartingForUpdate"
      :saving-auto-update="savingAutoUpdate"
      @close="updateModalOpen = false"
      @refresh="fetchUpdates(true)"
      @apply="applyLocalUpdates"
      @toggle-auto-update="setAutoUpdatePreference"
    />

    <StudioImportModal
      v-if="studioImportOpen"
      :open="studioImportOpen"
      :slug="studioImportSlug"
      :studio-url="studioImportUrl"
      @close="closeStudioImportModal"
      @imported-workspace="onStudioImportedWorkspace"
      @imported-scene="onStudioImportedScene"
    />
  </div>
</template>

<script setup lang="ts">
import type { Source } from "./scene/library";
import { shallowRef, watch, provide, computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
const ProjectWorkspace=defineAsyncComponent(()=>import("@bluedraft/project-ui/ProjectWorkspace.vue"));
import Preferences from "./components/Preferences.vue";
import {tr,locale} from "./i18n";
import {reviewCount} from "./utils/review";
provide("bluedraft.translate",tr);
provide("bluedraft.locale",locale);
import ChoiceDropdown from "./components/ChoiceDropdown.vue";
import DropdownMenu from "./components/DropdownMenu.vue";
const CameraDock = defineAsyncComponent(() => import("./components/CameraDock.vue"));
const StageAxes = defineAsyncComponent(() => import("./components/StageAxes.vue"));
const TakeRecorder = defineAsyncComponent(() => import("./components/TakeRecorder.vue"));
provide("bluedraft.dropdown",ChoiceDropdown);
provide("bluedraft.camera",CameraDock);
provide("bluedraft.axes",StageAxes);
provide("bluedraft.recorder",TakeRecorder);
import type { Take } from "./creation/take";
import { preparedSource,savedSource,type FilmVariant } from "./creation/live";
const CreationPanel = defineAsyncComponent(() => import("./components/CreationPanel.vue"));
import { checkPartIds, projectAtCheckpoint, creationEntry, primaryBuildAsset, distinctStageAsset, stageAsset, usableStage } from "./utils/creation";
import { createCreationSession, poseForScrub, resetSessionForProject, scrubToStage, stageToScrub } from "./utils/creationSession";
import ActionFinder from "./components/ActionFinder.vue";
import { command } from "@bluedraft/viewer/finder.ts";
import ModelFacts from "./components/ModelFacts.vue";
import SourceFiles from "./components/SourceFiles.vue";
const HubReview = defineAsyncComponent(() => import("./components/HubReview.vue"));
const actionFinder = ref<InstanceType<typeof ActionFinder>>();
function allCommands() {
  const commands = [
    command(tr("Model"),"cube",showModel,"preview"),
    command(tr("Parts"),"layers",() => {showModel();void openDrawer("parts")},"tree assembly"),
    command(tr("Details"),"sliders",()=>showPanel("details"),"properties dimensions"),
    command(tr("Memory"),"brain",()=>showPanel("brain"),"project notes brief"),
    command(tr("Source & files"),"folder",()=>showPanel("files"),"sculta bp.toml glb"),
    command(tr("Share & export"),"download",()=>openShareDesk(),"download print stl glb bdproject"),
    command(tr("Blueprint"),"blueprint",()=>openTool("blueprint"),"drawing"),
    command(tr("Creation"),"film",openCreation,"stages replay"),
    command(tr("Review"),"compare",()=>openTool("diffs"),"compare versions changes"),
    command(tr("Verify"),"shield",()=>openTool("verify"),"checks"),
    command(tr(activeProject.value?.managed?"Edit project":"Build model"),activeProject.value?.managed?"edit":"bolt",()=>showBuildOptions(),"start rebuild run requests changes copy"),
    command(tr("Pins"),"pin",()=>openTool("reviews"),"comments feedback"),
    command(tr("Design Brain"),"brain",()=>openMemory(false),"all notes graph memory"),
    command(tr("System & tools"),"wrench",()=>navigateTo("system"),"settings software updates doctor"),
    command(tr("Direct motion"),"activity",()=>{window.location.href="/?create=1&motion=1"},"character animate rig structures"),
    command(tr("Human studio"),"walk",()=>{window.location.href="/?create=1&human=1"},"human character face eyes expressions dialogue ponytail stairs anatomy"),
    command(tr("Structures studio"),"structure",()=>{window.location.href="/?create=1&structures=1"},"load force torque break mast truss"),
    command(tr("Editorial Studio"),"film",()=>openEditorial(),"timeline video movie audio"),
    command(tr("Blueprint workspace"),"edit",()=>openEditor(),"sketch toml cad editor"),
  ];
  if(activeProject.value?.glbs.length) commands.push(command(tr("Timeline Studio"),"scene",openScene,"animate movie shots"));
  return [...(mode.value==="model"?stageRef.value?.modelOptions() || []:[]), ...commands];
}
const InspectorDock = defineAsyncComponent(() => import("./components/InspectorDock.vue"));
import {workbenchNavigation, type PanelSection} from "./utils/workbench";
const isMobileViewport = ref(typeof window !== "undefined" ? window.innerWidth <= 960 : false);
const {mode,activeTab,inspectorTab,inspectorOpen,openPanel,showPage} = workbenchNavigation(isMobileViewport, false);
const showStage=computed(()=>mode.value==="model" || mode.value==="creation");
const panelTool=ref<"brain"|"doctor">();
const creationSession = createCreationSession();
interface EntryCreationState {
  glbUrl: string | null;
  glbMtime: number;
  pinned: boolean;
  selectedPartId: string | null;
  inspectorOpen: boolean;
}
let entryCreationState: EntryCreationState | null = null;
let entryTourGlbState: { checkpointId: string | null; glbUrl: string | null; glbMtime: number; pinned: boolean } | null = null;
let beforeSubGlbState: {
  projectId: string;
  stage: number;
  glbUrl: string | null;
  glbMtime: number;
  pinned: boolean;
} | null = null;
function onToolSheet() {
  // Avoid stacking two control panels over a compact canvas.
  if(isMobileViewport.value) { inspectorOpen.value=false; drawerOpen.value=false; }
}
function showPanel(section:PanelSection) {
  if(isMobileViewport.value)stageRef.value?.closeToolSheet();
  drawerOpen.value=false;
  contextNote.value=undefined;
  if (section==="brain" || section==="doctor") panelTool.value=section;
  openPanel(section);
}
const previewStep=ref(0),replaying=ref(false);
const showingStageBoard = computed(() => !activeProject.value?.glbs?.length && !activeProject.value?.blueprint);

async function fetchIterationDiffFor(projId: string) {
  if (!projId || creationSession.iterationDiffForId === projId) return;
  creationSession.iterationDiffForId = projId;
  creationSession.iterationDiff = null;
  try {
    const res = await fetch(`/api/project/${encodeURIComponent(projId)}/diff`);
    if (!res.ok || activeProjectId.value !== projId) return;
    const data = await res.json();
    if (activeProjectId.value === projId) {
      creationSession.iterationDiff = data.diff || null;
    }
  } catch {
    // non-fatal
  }
}

const CreationSequence=defineAsyncComponent(()=>import("./components/CreationSequence.vue"));
const inspectorHistory=ref(false);
const sequenceRef=ref<{keys:(e:KeyboardEvent)=>void;closeOverlay:()=>boolean;replay:()=>void}>();
// The project menu uses the same final edit as the Creation transport.
// Chronological checkpoint playback stays in the history inspector.
function openCreationReplay(){
  if(importedModel.value&&activeGlbUrl.value){showImported.value=true;return}
  coverMode.value="timeline";
  openCreation();
  if(sequenceRef.value){sequenceRef.value.replay();return}
  const id=activeProjectId.value;
  const stop=watch([sequenceRef,sequenceOpen,activeProjectId],([viewer,open,project])=>{
    if(!open||id!==project){stop();return}
    if(viewer){stop();viewer.replay()}
  },{flush:"post"});
}
const sequenceOpen=computed(()=>mode.value==="creation"&&!inspectorHistory.value&&!coverOpen.value&&!film.value);
function openInspectorHistory(){
  inspectorHistory.value=true;
  if (activeProject.value?.pipeline) chooseStage(activeProject.value.pipeline.currentStage);
}
function closeInspectorHistory(){
  if(replaying.value)toggleReplay();
  inspectorHistory.value=false;
}
function openCreation() {
  inspectorHistory.value=false;
  focusMode.value = false;
  drawerOpen.value = false;
  compareConcept.value = false;
  beforeSubGlbState = null;
  stageRef.value?.toggleTimeline(false);
  if (mode.value !== "creation") {
    entryCreationState = {
      glbUrl: activeGlbUrl.value,
      glbMtime: activeGlbMtime.value,
      pinned: userPinnedGlb.value,
      selectedPartId: selectedPartId.value,
      inspectorOpen: inspectorOpen.value,
    };
    inspectorOpen.value = false;
    stageRef.value?.captureCreationSnapshot();
  }
  const p = activeProject.value;
  const { stage: startStage, follow } = creationEntry(p);
  resetSessionForProject(creationSession, startStage, follow);
  previewStep.value = startStage;
  mode.value = "creation";
  setCreationLocation(true);
  if (p?.id) void fetchIterationDiffFor(p.id);
}

async function tryCreatedMovement(version:string) {
  const id=activeProject.value?.id;
  await exitCreation();
  if(id&&activeProject.value?.id===id&&mode.value==="model")
    await stageRef.value?.tryMovement(version);
}
async function exitCreation() {
  if (mode.value !== "creation") {
    showModel();
    return;
  }
  const saved = entryCreationState;
  entryCreationState = null;
  beforeSubGlbState = null;
  await stageRef.value?.stopReplay(false);

  // 1. Restore the entry GLB asset FIRST before restoring pose, screens & inspector!
  const p = activeProject.value;
  const fallbackPrimary = p ? primaryBuildAsset(p) || null : null;
  const targetGlbUrl =
    saved?.glbUrl || (fallbackPrimary ? buildWebGlbUrl(fallbackPrimary.url, fallbackPrimary.mtimeMs || Date.now()) : null);
  if (targetGlbUrl && activeGlbUrl.value !== targetGlbUrl) {
    activeGlbMtime.value = saved?.glbMtime || fallbackPrimary?.mtimeMs || Date.now();
    activeGlbUrl.value = targetGlbUrl;
  }
  userPinnedGlb.value = saved?.pinned ?? false;

  creationSession.focusedPartId = null;
  creationSession.activeSubAssemblyId = null;
  creationSession.drawerTab = null;
  creationSession.compareMode = "off";
  creationSession.materialPass = "final";
  previewStep.value = 0;
  replaying.value = false;
  mode.value = "model";
  setCreationLocation(false);

  // 2. Wait for the restored GLB to mount cleanly, then restore pose, live displays, selection & inspector
  await nextTick();
  await stageRef.value?.waitUntilModelReady(Boolean(targetGlbUrl), 5000);
  stageRef.value?.restoreCreationSnapshot();
  selectedPartId.value = saved?.selectedPartId ?? null;
  if (!isMobileViewport.value && saved) {
    inspectorOpen.value = saved.inspectorOpen;
  }
}

async function openProjectCreation(id:string,showOptions=true) {
  await openProjectRoute(id,true,true);
  if(activeRoute.value!=="project" || activeProject.value?.id!==id)return;
  openCreation();
  if(showOptions&&nextBuildStep(activeProject.value)==="Review & build") await showBuildOptions();
}
function setReplayStatus(playing:boolean, stage:number, checkpointUrl?: string | null, checkpointId?: string) {
  const wasPlaying = replaying.value;
  replaying.value=playing;
  previewStep.value=stage;
  const p=activeProject.value;
  if(!p)return;
  if (playing && !wasPlaying) {
    entryTourGlbState = {
      checkpointId: checkpointEntryId.value,
      glbUrl: activeGlbUrl.value,
      glbMtime: activeGlbMtime.value,
      pinned: userPinnedGlb.value,
    };
  }
  if (!playing) {
    // Restore exact pre-Tour GLB so Stage3D.stopReplay rebinds live screens & pose on the original asset!
    const saved = entryTourGlbState;
    entryTourGlbState = null;
    if (saved?.glbUrl) {
      checkpointEntryId.value = saved.checkpointId;
      activeGlbMtime.value = saved.glbMtime;
      activeGlbUrl.value = saved.glbUrl;
      userPinnedGlb.value = saved.pinned;
      return;
    }
    const primary = stageAsset(0, p.glbs);
    if (primary && primary.url !== activeGlbUrl.value?.split("?")[0]) {
      onManualGlbSelect(primary.url);
    }
    userPinnedGlb.value = saved?.pinned ?? false;
    return;
  }
  // Exact checkpoint replay: when Stage3D specifies a checkpointUrl, load THAT exact checkpoint GLB (A -> B -> A)!
  const resolved = distinctStageAsset(stage, p.glbs, p.pipeline?.checkpoints || [], checkpointUrl || null);
  if (resolved.url && resolved.url !== activeGlbUrl.value?.split("?")[0]) onManualGlbSelect(resolved.url);
  checkpointEntryId.value = checkpointId ?? null;
}
function toggleReplay() {
  if(replaying.value) void stageRef.value?.stopReplay(true);
  else runCreationReplay();
}
function chooseStage(step:number) {
  if (activeProject.value?.pipeline?.active && step !== activeProject.value.pipeline.currentStage) {
    creationSession.followLive = false;
  }
  beforeSubGlbState = null;
  const targetStage = step || 5;
  const targetPct = stageToScrub(targetStage);
  const pose = poseForScrub(targetPct);
  creationSession.stage = targetStage;
  creationSession.scrubPct = targetPct;
  creationSession.blueprintUnpackPct = pose.blueprintUnpackPct;
  creationSession.buildUpPct = pose.buildUpPct;
  if (targetStage === 4 && creationSession.compareMode === "clay_pbr") {
    creationSession.splitPos = pose.splitPos;
  }
  stageRef.value?.previewStage(targetStage);
}
function onCreationScrub(pct: number) {
  if (replaying.value) void stageRef.value?.stopReplay(false);
  if (activeProject.value?.pipeline?.active) creationSession.followLive = false;
  const clamped = Math.max(0, Math.min(100, pct));
  creationSession.scrubPct = clamped;
  const pose = poseForScrub(clamped);
  const usable = (activeProject.value?.pipeline?.stages || []).filter(usableStage);
  const targetStage = usable.some((s) => s.id === pose.stage)
    ? pose.stage
    : usable.reduce((best, s) => (Math.abs(s.id - pose.stage) < Math.abs(best.id - pose.stage) ? s : best), usable[0])?.id || pose.stage;
  if (targetStage !== previewStep.value) {
    creationSession.stage = targetStage;
    // Preserve exact scrub playhead position — never snap back while scrubbing!
    stageRef.value?.previewStage(targetStage, { preserveScrub: true });
  }
  // Single deterministic pose function shared with chooseStage()
  creationSession.blueprintUnpackPct = targetStage === 2 ? pose.blueprintUnpackPct : 0;
  creationSession.buildUpPct = targetStage === 3 ? pose.buildUpPct : 100;
  if (targetStage === 4 && creationSession.compareMode === "clay_pbr") {
    creationSession.splitPos = pose.splitPos;
  }
}
function onStageSelectPart(partId: string | null) {
  selectedPartId.value = partId;
  if (partId && mode.value==="model" && !drawerOpen.value && !inspectorOpen.value && !focusMode.value) showPanel("details");
  if (mode.value === "creation") {
    onCreationSelectPart(partId);
  }
}
function onCreationSelectPart(partId: string | null) {
  creationSession.focusedPartId = partId;
  selectedPartId.value = partId;
  if (partId) {
    stageRef.value?.focusPart(partId);
  } else {
    stageRef.value?.frameVisibleParts();
  }
}
async function onSelectSubassembly(subId: string | null) {
  creationSession.activeSubAssemblyId = subId;
  creationSession.focusedPartId = null;
  selectedPartId.value = null;
  const p = activeProject.value;
  if (!p) return;
  if (!subId) {
    // Only restore beforeSubGlbState when it matches the active project AND stage (never restore a stale Stage 3 raw GLB in Proof!).
    const saved =
      beforeSubGlbState &&
      beforeSubGlbState.projectId === p.id &&
      beforeSubGlbState.stage === (creationSession.stage || 5)
        ? beforeSubGlbState
        : null;
    beforeSubGlbState = null;
    const fallbackRoot = stageAsset(creationSession.stage || 0, p.glbs) || p.glbs[0] || null;
    const curBase = activeGlbUrl.value?.split("?")[0] || null;
    const isCurrentlySubGlb = Boolean(curBase && /\/sub\//.test(curBase));
    const targetUrl =
      saved?.glbUrl ||
      (isCurrentlySubGlb
        ? fallbackRoot
          ? buildWebGlbUrl(fallbackRoot.url, fallbackRoot.mtimeMs || Date.now())
          : entryCreationState?.glbUrl || null
        : fallbackRoot && !viewedProject.value?.viewedCheckpoint && fallbackRoot.url !== curBase
          ? buildWebGlbUrl(fallbackRoot.url, fallbackRoot.mtimeMs || Date.now())
          : activeGlbUrl.value);
    const switched = Boolean(targetUrl && activeGlbUrl.value !== targetUrl);
    if (switched && targetUrl) {
      activeGlbMtime.value = saved?.glbMtime || fallbackRoot?.mtimeMs || Date.now();
      activeGlbUrl.value = targetUrl;
      userPinnedGlb.value = saved?.pinned ?? false;
    }
    await nextTick();
    if (switched) {
      await stageRef.value?.waitUntilModelReady(true, 5000);
    }
    stageRef.value?.rebindAndRedrawDisplays();
    stageRef.value?.frameVisibleParts();
    return;
  }
  const sub = (p.subParts || []).find((s) => s.id === subId);
  if (!sub) return;
  if (sub.glbUrl && !sub.hasAssembledInRoot) {
    if (!beforeSubGlbState) {
      beforeSubGlbState = {
        projectId: p.id,
        stage: creationSession.stage || 5,
        glbUrl: activeGlbUrl.value,
        glbMtime: activeGlbMtime.value,
        pinned: userPinnedGlb.value,
      };
    }
    onManualGlbSelect(sub.glbUrl);
  } else if (sub.partIds?.length) {
    stageRef.value?.focusPart(sub.partIds[0]);
  }
}
function onFocusCreationCheck(chk: import("./types").ScopedCheckItem) {
  const primaryPartId = checkPartIds(chk)[0] || null;
  if (primaryPartId) {
    creationSession.focusedPartId = primaryPartId;
    selectedPartId.value = primaryPartId;
    stageRef.value?.focusPart(primaryPartId);
  }
  if (chk.location) {
    stageRef.value?.focusPoint(chk.location);
  }
}
function onFocusCreationFailure() {
  const p = activeProject.value;
  if (!p) return;
  const errPart = p.pipeline?.errorDetail?.part || p.pipeline?.stages?.find((s) => s.state === "error")?.errorDetail?.part;
  const failChk = (p.checks || []).find((c) => c.severity === "fail");
  if (errPart) {
    onCreationSelectPart(errPart);
  } else if (failChk) {
    onFocusCreationCheck(failChk);
  } else {
    creationSession.drawerTab = "checks";
  }
}
function onCompareLastGood() {
  const url = activeProject.value?.pipeline?.lastGoodGlbUrl;
  if (url) {
    creationSession.compareMode = "off";
    creationSession.materialPass = "final";
    onManualGlbSelect(url);
    flashNotice("Viewing last saved 3D build");
  }
}
function onJumpToLive() {
  const p = activeProject.value;
  creationSession.followLive = true;
  creationSession.pendingLiveUpdates = 0;
  userPinnedGlb.value = false;
  const latest = p && primaryBuildAsset(p);
  if (latest) {
    activeGlbMtime.value = latest.mtimeMs || Date.now();
    activeGlbUrl.value = buildWebGlbUrl(latest.url, activeGlbMtime.value);
  }
  if (p?.pipeline?.currentStage) {
    chooseStage(p.pipeline.currentStage);
    if (p.pipeline.activePartIds?.length) {
      stageRef.value?.pulseActiveParts(p.pipeline.activePartIds);
    }
  }
}
async function onWatchOtherRun(projectId: string, runId?: string | null) {
  creationSession.otherActiveRun = null;
  // Always invalidate manifest cache so same-project run switches (alpha/run-1 -> alpha/run-2)
  // fetch the fresh manifest & runId instead of silently reopening the cached run!
  manifestCache.delete(projectId);
  await openProjectRoute(projectId, false, true);
  if (activeRoute.value !== "project" || activeProject.value?.id !== projectId) return;
  const liveRunId = activeProject.value?.pipeline?.runId || null;
  if (runId && liveRunId && liveRunId !== runId) {
    flashNotice(`Switched to ${activeProjectDisplayName.value} (latest run ${liveRunId})`);
  }
  if (mode.value !== "creation") {
    openCreation();
  } else {
    creationSession.followLive = true;
    creationSession.pendingLiveUpdates = 0;
    const st = activeProject.value?.pipeline?.currentStage;
    if (st) chooseStage(st);
  }
  if (eventSource) {
    closeSse();
    connectSse();
  }
}
function onActuateCreationPart(jointId: string) {
  stageRef.value?.actuateJointById(jointId);
}
function onSectionCreationPart(partId: string) {
  stageRef.value?.sectionThroughPart(partId);
}
async function loadModelFile(url:string) {
  const project = activeProject.value;
  if (mode.value === "creation") await exitCreation();
  else showModel();
  if (activeProject.value === project) chooseVersion(url);
}
function chooseVersion(url:string, checkpointId?: string) {
  stageRef.value?.clearPreview();
  previewStep.value=0;
  onManualGlbSelect(url);
  checkpointEntryId.value = checkpointId ?? null;
  const entry = activeProject.value?.pipeline?.checkpoints?.find(c => c.id === checkpointId);
  if (entry) {
    creationSession.followLive = false;
    previewStep.value = creationSession.stage = entry.stage;
    creationSession.scrubPct = stageToScrub(entry.stage);
  }
  userPinnedGlb.value = url !== activeProject.value?.glbs[0]?.url;
}
import {briefNotes} from "./utils/brief";
const contextNote=ref<string>();
function inspectNote(id?:string){
 openTool('brain');
 contextNote.value=id;
}
const focusMode=ref(false);
watch(sequenceOpen,(showing,previous)=>{if(previous&&!showing)focusMode.value=false});
const portableId=ref<string>(), archive=ref<File>(), archivePicker=ref<HTMLInputElement>();
const libraryRevision=ref(0);
function openEditor(id?:string,room=false) {
  sampleRoom.value=room;
  portableId.value=id;
  portableOpen.value=true;
}
function openArchive(file?:File){
 if(!file)return archivePicker.value?.click();
 archive.value=file;
 openEditor();
}
function importFile(event:Event) {
 const input=event.target as HTMLInputElement;
 const file=input.files?.[0];
 if(file)openArchive(file);
 input.value="";
}
function closeEditor(){
  portableOpen.value=false;
  sampleRoom.value=false;
  portableId.value=undefined;
  archive.value=undefined;
  libraryRevision.value++;
}
function showModel(){
  if (mode.value === "creation") {
    void exitCreation();
    return;
  }
  if (previewStep.value || replaying.value) {
    stageRef.value?.clearPreview();
    onInspectStage(0);
  }
  drawerOpen.value=false;
  mode.value="model";
  if(isMobileViewport.value) inspectorOpen.value=false;
}
function returnFromBrain() {
  showModel();
  if (!isMobileViewport.value) showPanel("details");
}
function enterFocus(){
  if(coverOpen.value||sequenceOpen.value){focusMode.value=true;return}
  showModel();
  compareConcept.value=false;
  focusMode.value=true;
}
function startPin(view?:string){
  showModel();
  if(view && ["front","back","side","top","bottom"].includes(view))stageRef.value?.setCameraPreset(view as import("./types").CameraPreset);
  stageRef.value?.startReviewPin();
}
function handleShellKey(e: KeyboardEvent){
  if(document.querySelector(".capture-guide[open], .capture-workspace"))return;
  if(document.querySelector(".site-editor"))return;
  if(document.querySelector("dialog[open], .modal-backdrop"))return;
  if (film.value || directing.value || visibilityTarget.value) return;
  if ((e.target as HTMLElement)?.closest?.(".dropdown-panel, [aria-haspopup][aria-expanded=true]")) return;
  if(e.key==="Escape"){
    if(stageRef.value?.dismissPlacement()){e.preventDefault();e.stopImmediatePropagation();return}
    if(document.querySelector(".part-more[aria-expanded=true]"))return;
    if(coverOpen.value&&!focusMode.value&& !e.defaultPrevented){
      e.preventDefault();e.stopImmediatePropagation();coverMode.value="timeline";
      void nextTick(()=>document.querySelector<HTMLButtonElement>(".creation-sequence .film-tool")?.focus());
      return;
    }
    if(drawerOpen.value && !portableOpen.value) { drawerOpen.value=false; e.stopImmediatePropagation(); return; }
    if(inspectorOpen.value && activeRoute.value==="project" && !focusMode.value && !e.defaultPrevented){
      inspectorOpen.value=false;e.stopImmediatePropagation();return;
    }
    if(focusMode.value){
      if(!sequenceOpen.value||!sequenceRef.value?.closeOverlay())focusMode.value=false;
      e.stopImmediatePropagation();return
    }
    if(mode.value==="creation"){
      if(sequenceOpen.value&&sequenceRef.value?.closeOverlay())return;
      if(creationSession.drawerTab){creationSession.drawerTab=null;return}
      if(creationSession.compareMode!=="off"){creationSession.compareMode="off";return}
      if(creationSession.focusedPartId){onCreationSelectPart(null);return}
      if(creationSession.activeSubAssemblyId){onSelectSubassembly(null);return}
      void exitCreation();
      return;
    }
    return;
  }
  if(portableOpen.value || activeRoute.value!=="project" || (e.target as HTMLElement)?.closest("input,select,textarea,[contenteditable],[role=dialog]"))return;
  if(e.key==="Enter" && (e.metaKey||e.ctrlKey)){e.preventDefault(); if(focusMode.value)focusMode.value=false;else enterFocus();return}
  if(coverOpen.value)return;
  if(sequenceOpen.value){if(!(e.target as HTMLElement)?.closest("button")&&!e.metaKey&&!e.ctrlKey&&!e.altKey)sequenceRef.value?.keys(e);return}
  if(mode.value==="model" && !e.metaKey && !e.ctrlKey && !e.altKey && e.key==="/") {
    e.preventDefault();
    void openDrawer("parts").then(()=>treeRef.value?.findPart());
    return;
  }
  if(mode.value==="model" && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-5]$/.test(e.key)) {
    const poses = stageRef.value?.namedPoses || [];
    const target = poses[Number(e.key) - 1];
    if (target) {
      e.preventDefault();
      stageRef.value?.applyNamedPose(target.id);
      return;
    }
  }
  if(mode.value==="creation" && !e.metaKey && !e.ctrlKey && !e.altKey){
    const usable = (activeProject.value?.pipeline?.stages || []).filter(usableStage);
    if(e.key===" "){
      e.preventDefault();
      toggleReplay();
      return;
    }
    if(e.key==="ArrowLeft" || e.key==="ArrowRight"){
      e.preventDefault();
      const idx = usable.findIndex((s) => s.id === (previewStep.value || creationSession.stage));
      const nextIdx = e.key==="ArrowLeft" ? idx - 1 : idx + 1;
      if(nextIdx >= 0 && nextIdx < usable.length) chooseStage(usable[nextIdx].id);
      return;
    }
    if(/^[1-5]$/.test(e.key)){
      const num = Number(e.key);
      if(usable.some((s) => s.id === num)) chooseStage(num);
      return;
    }
  }
}
const sampleRoom=ref(new URLSearchParams(window.location.search).get("blueprints")==="room");
const portableOpen=ref(sampleRoom.value);
import RevisionBar from "./components/RevisionBar.vue";
import SceneRail from "./project/SceneRail.vue";
import ProjectHub from "./components/ProjectHub.vue";
const StudioHome = defineAsyncComponent(() => import("./components/StudioHome.vue"));
const VisibilityDialog = defineAsyncComponent(() => import("./components/VisibilityDialog.vue"));
import {accessFor,assetScope,audiences,studioSlug,type Scope} from "./utils/visibility";
import { galleryCover,namedLibrary,vModelCover } from "./utils/gallery";
import { buildSpace, projectTree, emptySpace, nextBuildStep, timeOf, failed, reviewFor, type SpaceState } from "./utils/projectSpace";
const spaceSettings=ref<SpaceState>(emptySpace());
const projectHub=ref<InstanceType<typeof ProjectHub>>();
const spaceSync=ref(0);
const repairSync=ref(0);
provide("bluedraft.repairSync",repairSync);
const homeOrigin = ref<ReturnType<InstanceType<typeof ProjectHub>["snapshot"]>>();
const backLabel = computed(() => activeRoute.value === "home" ? tr("Create 3D") : tr("Back") + " · " + (homeOrigin.value?.label || tr("Home")));
function rememberHub() {
  if (activeRoute.value !== "home") return;
  homeOrigin.value=projectHub.value?.snapshot() ?? (quickOpen.value ? {
    url:location.pathname+location.search,label:tr("Home"),top:0,filter:"",triage:"All",facet:"All",shelf:"Recent",featuredId:""
  } : undefined);
}
function backToLibrary() {
  if(activeRoute.value==="home"){setQuick(true);return}
  const origin = homeOrigin.value;
  if (!origin) {navigateTo("home");return}
  drawerOpen.value=false;
  activeRoute.value="home";
  pushUrl(origin.url);
  quickOpen.value=isComposerRoute();
  void nextTick(() => projectHub.value?.restore(origin.top,origin.filter,origin));
}
function openMemory(photos=false) {
  rememberHub();
  drawerOpen.value=false;
  activeRoute.value="brain";
  pushUrl(photos?"/brain?view=photos":"/brain");
}
const reviewBusy = ref(false), reviewMessage=ref("");
function inspectCompared(id: string) {
  if(id===activeProjectId.value) showModel();
  else void openProjectRoute(id,true);
}
async function saveModelReview(decision: Record<string, unknown>) {
  if(reviewBusy.value || !selectedAsset.value || selectedAsset.value.key!==decision.asset)return;
  const id=activeProjectId.value;
  reviewBusy.value=true;
  reviewMessage.value="";
  try {
    const result=await fetch("/api/project-space", {
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...decision,revision:spaceSettings.value.revision}),
    });
    const payload=await result.json();
    if(!result.ok){
      if(result.status===409){await refreshSwitcher();void fetchCatalog(true,null,true)}
      throw Error(payload.error || tr("Unable to save review"));
    }
    if(payload.state.revision>=spaceSettings.value.revision) spaceSettings.value=payload.state;
    if(id===activeProjectId.value)reviewMessage.value=tr("Review saved");
  } catch(error){if(id===activeProjectId.value)reviewMessage.value=String(error)}
  finally{reviewBusy.value=false}
}
import type HierarchyTreeComponent from "./components/HierarchyTree.vue";
const HierarchyTree = defineAsyncComponent(() => import("./components/HierarchyTree.vue"));
import StudioIcon from "./components/StudioIcon.vue";
import { libraryProjects, libraryTree, projectLink, projectSeries } from "./utils/iterations";
import type { ProjectSeries } from "./types";
import { humanizeLabel } from "./utils/format";
import { resolveSoloKeepIds } from "./utils/partGrouping";

import type Stage3DComponent from "./components/Stage3D.vue";
import type InspectorDrawerComponent from "./components/InspectorDrawer.vue";

const loadStage3D = () => import("./components/Stage3D.vue");
const loadInspectorDrawer = () => import("./components/InspectorDrawer.vue");

const Stage3D = defineAsyncComponent(loadStage3D);
const InspectorDrawer = defineAsyncComponent(loadInspectorDrawer);
const SetupProjectModal = defineAsyncComponent(() => import("./components/SetupProjectModal.vue"));
const BuildOptions = defineAsyncComponent(()=>import("./components/BuildOptions.vue"));
const QuickCreate = defineAsyncComponent(()=>import("./components/QuickCreate.vue"));
function isComposerRoute(){
  const p=location.pathname.replace(/\/+$/,"")||"/";
  if(p==="/characters"||p==="/human"){
    history.replaceState(history.state,"","/?create=1&human=1");
    return true;
  }
  if(p==="/structures"){
    history.replaceState(history.state,"","/?create=1&structures=1");
    return true;
  }
  if(p==="/motion"){
    history.replaceState(history.state,"","/?create=1&motion=1");
    return true;
  }
  if(location.pathname!=="/")return false;
  const params=new URLSearchParams(location.search);
  const screening=params.get('screening')
  if(screening && /^film-[0-9a-f-]{36}$/.test(screening) && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
    // Resolve the screening before choosing between Projects and the composer.
    sessionStorage.setItem('bluedraft.film.latest',screening)
    const here=new URL(location.href)
    here.searchParams.delete('screening')
    here.searchParams.set('create','1')
    history.replaceState(history.state,'',here)
    return true
  }
  return (
    params.get("create")==="1" ||
    params.has("human") ||
    params.has("structures") ||
    params.has("structure") ||
    params.get("motion")==="1" ||
    (!location.search && !location.hash)
  );
}
const homeDraft=shallowRef<import("./utils/homeDraft").HomeDraft>();
const quickOpen=ref(isComposerRoute());
function setQuick(open:boolean){
  quickOpen.value=open;
  pushUrl(open?"/?create=1":"/?create=0");
}
function openStudioMode(view:"human"|"structures"|"motion"){
  const param = view==="human" ? "&human=1" : view==="structures" ? "&structures=1" : "&motion=1";
  pushUrl(`/?create=1${param}`);
  quickOpen.value=true;
}
const ShareExport=defineAsyncComponent(()=>import("./components/ShareExport.vue"));
const shareDesk=ref<"shot"|"files"|null>(null);
const shareAsset=computed(()=>activeProject.value ? primaryBuildAsset(activeProject.value) : undefined);
function openShareDesk(files=false){
  if(!activeProject.value)return;
  shareDesk.value=files?"files":"shot";
}
const buildDialog=ref<HTMLDialogElement>();
const PortableCopy=defineAsyncComponent(()=>import("./components/PortableCopy.vue"));
const buildFor=ref<{id:string;name:string;pins:boolean;managed:boolean;request?:{text:string;part?:{id:string;title:string}}}|null>(null);
function openImportedBlueprint(){
  if(!buildDialog.value?.open)return;
  const id=buildFor.value?.id;
  buildDialog.value?.close();
  if(id)openEditor(id);
}
async function openEditableCopy(id:string){
  buildDialog.value?.close();
  autoFollowLive.value=false;
  await fetchCatalog(true,null,true);
  manifestCache.delete(id);
  await openProjectRoute(id,true,true);
  flashNotice(tr("Your copy is ready. Open Blueprint to edit it."));
}
async function showBuildOptions(pins=false,request?:{text:string;part?:{id:string;title:string}}) {
  if(!activeProject.value)return;
  buildFor.value={id:activeProject.value.id,name:activeProjectDisplayName.value,pins,request,managed:!!activeProject.value.managed};
  await nextTick();
  buildDialog.value?.showModal();
}
const pendingComparison=ref<{id:string;base:string;run:string}>();
const comparison=ref<{id:string;base:string}>();
async function watchRevision(id:string,run:string) {
  const base=buildFor.value?.id;
  if(base && base!==id) pendingComparison.value={id,base,run};
  await watchBuild(id,run);
}
async function reviewRevision(id:string,run:string) {
  const pending=pendingComparison.value;
  if(!pending || pending.id!==id || pending.run!==run || activeProjectId.value!==id)return;
  // Wait for the delivered GLB and its parent to be indexed.
  for (const delay of [0,350,900,1600]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    const here=()=>pendingComparison.value===pending && activeRoute.value==="project" &&
      activeProjectId.value===id && mode.value==="creation";
    if(!here())return;
    await fetchCatalog(true,null,true);
    if(!here())return;
    const versions=selectedAsset.value?.versions || [];
    const next=versions.find(v=>v.id===id);
    if(!next?.primaryGlbUrl || !versions.some(v=>v.id===pending.base) || next.pipeline?.active || failed(next))continue;
    if(activeProject.value?.pipeline?.runId!==run)return;
    comparison.value={id,base:pending.base};
    pendingComparison.value=undefined;
    focusMode.value=false;
    openTool("diffs");
    return;
  }
}
async function watchBuild(id:string,run:string){
  buildDialog.value?.close();
  autoFollowLive.value=false;
  await fetchCatalog(true,null,true);
  manifestCache.delete(id);
  await openProjectRoute(id,true,true);
  quickOpen.value=false;
  if(activeProject.value?.id!==id)return;
  openCreation();
  if(activeProject.value.pipeline?.runId!==run)flashNotice(tr("The active run changed. Showing its latest state."));
}
async function reloadBuild(){
  if(!activeProjectId.value)return;
  await selectProject(activeProjectId.value,true,true);
  const glb=activeProject.value&&primaryBuildAsset(activeProject.value);
  if(glb && entryCreationState && mode.value==="creation"){
    entryCreationState.glbUrl=buildWebGlbUrl(glb.url,glb.mtimeMs||Date.now());
    entryCreationState.glbMtime=glb.mtimeMs||0;
    entryCreationState.pinned=false;
  }
}
async function focusFromCreation(id:string){
  const project=activeProjectId.value;
  await exitCreation();
  await nextTick();
  await stageRef.value?.waitUntilModelReady();
  if(activeProjectId.value!==project||mode.value!=="model")return;
  onSelectPartFromTree(id);
  showPanel("details");
}
const NewAssetModal = defineAsyncComponent(() => import("./components/NewAssetModal.vue"));
const OrganizeProjectModal = defineAsyncComponent(() => import("./components/OrganizeProjectModal.vue"));
const BrainPanel = defineAsyncComponent(() => import("./components/BrainPanel.vue"));
const SystemHubView = defineAsyncComponent(() => import("./components/SystemHubView.vue"));
const MediaLightbox = defineAsyncComponent(() => import("./components/MediaLightbox.vue"));
const StudioConnectModal = defineAsyncComponent(() => import("./components/StudioConnectModal.vue"));
const StudioPublishModal = defineAsyncComponent(() => import("./components/StudioPublishModal.vue"));
const UpdateModal = defineAsyncComponent(() => import("./components/UpdateModal.vue"));
const StudioImportModal = defineAsyncComponent(() => import("./components/StudioImportModal.vue"));
import type { LightboxItem } from "./components/MediaLightbox.vue";
import type { StudioStatus } from "./components/StudioConnectModal.vue";

import type {
  CatalogResponse,
  CatalogTreeNode,
  DoctorReport,
  InspectorTab,
  ProjectManifest,
  ProjectSummary,
  SetupWorkspaceResponse,
  StudioRoute,
  UpdateApplyJob,
  UpdateCheckReport,
  WorkspaceEntry,
} from "./types";

const activeRoute = ref<StudioRoute>("home");
const projects = ref<ProjectSummary[]>([]);
const workspaces = ref<WorkspaceEntry[]>([]);
const catalogTree = ref<CatalogTreeNode[]>([]);
const series = ref<ProjectSeries[]>([]);
const canIterate = ref(false);
const creatingIteration = ref(false);
const editorVersions = computed(() => {
  const id = portableId.value;
  const item = projects.value.find(p => p.id === id);
  if (!item || item.archived || !canIterate.value) return;
  return series.value.find(g => g.iterations.some(i => i.id === id))?.iterations ||
    [{ id: item.id, number: item.iteration ? item.iteration.number : 1, label: item.displayName || item.name }];
});
const library = computed(() => namedLibrary(libraryProjects(projects.value, series.value)));
const spaceBoard=computed(()=>buildSpace(library.value,projects.value,workspaces.value,spaceSettings.value));
const switcherTree=computed(()=>projects.value.some(p=>p.assetKey) ? projectTree(spaceBoard.value) : catalogTree.value);
const visibilityTarget=ref<Scope>();
function savedVisibility(state:SpaceState) {
  spaceSettings.value=state;
  visibilityTarget.value=undefined;
  spaceSync.value++;
  flashNotice(tr("Sharing settings saved"));
}
async function refreshSwitcher() {
  if (activeRoute.value==="home")return;
  try {
    const res=await fetch("/api/project-space",{cache:"no-store"});
    if (!res.ok)return;
    const s:SpaceState=await res.json();
    if(s.revision>=spaceSettings.value.revision)spaceSettings.value=s;
  } catch { /* Keep the last good tree on a dropped connection. */ }
}
watch([spaceSync,activeRoute],refreshSwitcher,{immediate:true});
const activeSeries = computed(() => series.value.find(g => g.iterations.some(i => i.id === activeProjectId.value)));
const activeIteration = computed(() => activeSeries.value?.iterations.find(i => i.id === activeProjectId.value));
const iterationOptions = computed(() => activeSeries.value?.iterations.map((i, idx) => {
  const build=projects.value.find(p=>p.id===i.id);
  const when=build && timeOf(build);
  const stamp=when?new Date(when).toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"}):"";
  const verdict=build && selectedAsset.value && reviewFor(selectedAsset.value,build)?.verdict;
  const state=build && (nextBuildStep(build) || (failed(build)?"Build failed":
    verdict==="approved"?"Approved":verdict==="changes"?"Changes requested":!build.primaryGlbUrl?"Draft":""));
  return { value:i.id, thumb:build && galleryCover(build),
    label:[`V${i.number}`,i.label,idx===0 && tr("Latest")].filter(Boolean).join(" · "),
    detail:[state && tr(state), stamp].filter(Boolean).join(" · ") };
}) || []);

// A new sibling belongs in the version picker. It must not replace the
// model, camera, paused beat or historical checkpoint being inspected.
let pickerRequest = 0;
async function refreshIterationPicker() {
  const token = ++pickerRequest;
  try {
    const res = await fetch("/api/catalog", { cache: "no-store" });
    if (!res.ok) return;
    const data: CatalogResponse = await res.json();
    if (token === pickerRequest) readCatalog(data);
  } catch { /* Keep the current picker if the connection drops. */ }
}
function readCatalog(data: CatalogResponse) {
  pickerRequest++;
  workspaces.value = data.workspaces || [];
  canIterate.value = !!data.canIterate;
  projects.value = [...(data.projects || []).filter(p => !p.series), ...(data.iterations || [])];
  // A hot-reloaded client can be connected to a server started before series support.
  series.value = data.series ?? projectSeries(projects.value);
  catalogTree.value = data.series ? data.tree : libraryTree(data.tree || [], series.value);
}
const activeProjectId = ref<string>("");
watch([activeProjectId,activeRoute],()=>{shareDesk.value=null});
const activeProject = ref<ProjectManifest | null>(null);
watch(
  () => [activeRoute.value, activeProjectId.value, activeProject.value?.pipeline?.runId || ""] as const,
  ([route, id, runId], [wasRoute, wasId, wasRunId]) => {
    if (wasId && wasId !== id) {
      briefNotes.value = [];
      contextNote.value = undefined;
    }
    // Re-scope SSE stream on ANY route, project (including empty->first ID!), or same-project runId change!
    if (eventSource && (route !== wasRoute || id !== wasId || runId !== wasRunId)) {
      closeSse();
      connectSse();
    }
  },
);
const activeGlbUrl = ref<string | null>(null);
const ImportedPreview=defineAsyncComponent(()=>import("./components/OpenStudioFile.vue"));
const showImported=ref(false);
const importedModel=computed(()=>!!activeProject.value?.tags?.includes('fbx')&&!activeProject.value?.tomlFile);
watch(activeGlbUrl,()=>showImported.value=false);
const checkpointEntryId = ref<string | null>(null);
const viewedProject = computed(() => activeProject.value &&
  projectAtCheckpoint(activeProject.value, activeGlbUrl.value, checkpointEntryId.value));
const activeGlbMtime = ref<number>(0);
const userPinnedGlb = ref(false);
const autoFollowLive = ref(
  typeof window !== "undefined"
    ? !new URLSearchParams(window.location.search).has("project") && !window.location.pathname.startsWith("/project/")
    : true
);
const liveNotice = ref("");
const switchingProjectLabel = ref("");
const doctor = ref<DoctorReport | null>(null);
const updates = ref<UpdateCheckReport | null>(null);
const checkingUpdates = ref(false);
const updateModalOpen = ref(false);

const updateActionLabel = computed(() => {
  const n = updates.value?.updateCount || 0;
  return n > 1 ? tr("{count} updates", { count: n }) : tr("Update available");
});

const updateActionTooltip = computed(() => {
  if (!updates.value?.hasUpdate) return tr("Check for updates");
  const names = updates.value.components
    .filter((c) => c.status === "update-available" || c.status === "rebuild-needed")
    .map((c) => c.name)
    .join(", ");
  return names ? `${names} — ${tr("Ask your AI to update")}` : tr("Update available");
});

const setupModalOpen = ref(false);
import type { PhotoBrief } from "./brain/photos";
const newAssetModalOpen = ref(false);
const photoBrief=shallowRef<PhotoBrief>();
function startPhotoBrief(data:PhotoBrief){
  photoBrief.value=data;
  startAssetBrief();
}
watch(newAssetModalOpen,open=>{
  if(!open){photoBrief.value=undefined;assetDestination.value=undefined}
});
const assetDestination=ref<{id:string;name:string;category:string}>();
function startAssetBrief(destination?:{id:string;name:string;category:string}) {
  assetDestination.value=destination;
  newAssetModalOpen.value=true;
}
const organizingProject = ref<ProjectSummary | null>(null);
const studioConnectOpen = ref(false);
const studioPublishOpen = ref(false);
const selectedAsset=computed(()=>spaceBoard.value.main.find(a=>a.versions.some(p=>p.id===activeProjectId.value)));
const publishAccess=computed(()=>accessFor(spaceSettings.value,selectedAsset.value?assetScope(selectedAsset.value):undefined));
const publishSlug=computed(()=>studioSlug(publishAccess.value,activeProjectId.value,spaceSettings.value.studioAccount));
function changeAccess() {
  studioPublishOpen.value=false;
  if(selectedAsset.value)visibilityTarget.value=assetScope(selectedAsset.value);
  else flashNotice(tr("Restore this asset to a project before sharing."));
}
function openPublish() {
  if(publishAccess.value.visibility==="local")changeAccess();
  else studioPublishOpen.value=true;
}
watch(()=>publishAccess.value.visibility,()=>{studioPublishOpen.value=false;studioRemote.value=null;});
const studioImportOpen = ref(false);
const studioImportSlug = ref("");
const studioImportUrl = ref("");
const studioStatus = ref<StudioStatus>({ connected: false });
interface StudioRemoteStatus {
  connected: boolean;
  studioUrl?: string;
  handle?: string;
  slug?: string;
  localAhead?: boolean;
  local?: {
    glbFile: string | null;
    glbSizeKb: number | null;
    hasBlueprint: boolean;
    hasToml: boolean;
    hasSvg: boolean;
    coverFile: string | null;
    conceptFile: string | null;
    diffsCount: number;
    localUpdatedAt: string | null;
  } | null;
  remote?: {
    exists: boolean;
    isOwner: boolean;
    slug: string;
    ownerHandle?: string;
    name?: string;
    tagline?: string;
    domain?: string;
    category?: string;
    visibility?: "public" | "unlisted" | "private";
    allowDownload?: boolean;
    allowFork?: boolean;
    versionNum?: number;
    versionSummary?: string | null;
    glbSizeKb?: number | null;
    updatedAt?: string;
    vanityUrl?: string;
  } | null;
}
const studioRemote = ref<StudioRemoteStatus | null>(null);

const studioActionLabel = computed(() => {
  if(publishAccess.value.visibility==="local")return tr("Local only");
  const r = studioRemote.value?.remote;
  if (studioStatus.value.connected && r?.exists && r.isOwner) {
    const v = r.versionNum || 1;
    return studioRemote.value?.localAhead ? `Push v${v + 1}` : `Studio v${v}`;
  }
  return tr("Publish");
});

const studioActionTooltip = computed(() => {
  if(publishAccess.value.visibility==="local")return tr("Studio sharing");
  const r = studioRemote.value?.remote;
  if (studioStatus.value.connected && r?.exists && r.isOwner) {
    const v = r.versionNum || 1;
    const vis = r.visibility || "public";
    return studioRemote.value?.localAhead
      ? `Studio has v${v} (${vis}) — local build is newer. Click to push v${v + 1}.`
      : `Live on Studio as v${v} (${vis}). Click to view or push a new version.`;
  }
  return tr("Publish to BlueDraft Studio");
});

let remoteStatusSeq = 0;
async function refreshStudioRemoteStatus() {
  const seq = ++remoteStatusSeq;
  const proj = activeProject.value;
  if (!proj || publishAccess.value.visibility==="local" || activeRoute.value !== "project" || !studioStatus.value.connected) {
    studioRemote.value = null;
    return;
  }
  try {
    const q = new URLSearchParams({ slug: publishSlug.value, projectId: proj.id });
    const r = await fetch(`/api/studio/remote-status?${q.toString()}`);
    if (!r.ok || seq !== remoteStatusSeq) return;
    studioRemote.value = await r.json();
  } catch {
    if (seq === remoteStatusSeq) studioRemote.value = null;
  }
}

async function fetchStudioStatus(verify = false) {
  try {
    const r = await fetch(verify ? "/api/studio/status?verify=1" : "/api/studio/status");
    if (r.ok) studioStatus.value = await r.json();
  } catch {
    // ignore
  }
}

watch([studioConnectOpen, studioPublishOpen], ([connectOpen, publishOpen]) => {
  if (connectOpen || publishOpen) void fetchStudioStatus(true);
});

watch(
  [activeRoute,activeProjectId,()=>studioStatus.value.connected,()=>activeProject.value?.updatedAtMs,
    ()=>publishAccess.value.visibility,publishSlug,()=>publishAccess.value.receipt?.last?.at],
  () => {
    void refreshStudioRemoteStatus();
  }
);

function onStudioStatusUpdated(next: StudioStatus) {
  spaceSync.value++;
  studioStatus.value = next;
  if (next.connected && next.handle) {
    flashNotice(`Connected to BlueDraft Studio as @${next.handle}`);
  } else {
    flashNotice("Disconnected from BlueDraft Studio");
  }
}
const lightboxItems = ref<LightboxItem[]>([]);
const lightboxIndex = ref(0);

function openLightbox(payload: { items: LightboxItem[]; index: number }) {
  lightboxItems.value = payload.items;
  lightboxIndex.value = payload.index || 0;
}

function openActiveBlueprintLightbox() {
  const proj = activeProject.value;
  if (!proj?.svgUrl) return;
  const bp = proj.blueprint;
  const env = bp?.envelope;
  const sub = env
    ? `${env.width.toFixed(1)} × ${env.height.toFixed(1)} × ${env.depth.toFixed(1)} ${proj.units} · ${bp.parts.length} parts · ${bp.joints.length} joints`
    : undefined;
  openLightbox({
    items: [
      {
        url: proj.svgUrl,
        title: `${activeProjectDisplayName.value} — 2D Orthographic Blueprint`,
        subtitle: sub,
        isBlueprint: true,
      },
    ],
    index: 0,
  });
}

import { useProjectLook } from "./shaders/projectLook.ts";
import type { Settings as LookSettings } from "@bluedraft/brain/shaders.mjs";
const manifestCache = new Map<string, ProjectManifest>();
const {settings:look,status:lookStatus,canSave:canSaveLook,preview:previewLook,commit:saveLook} =
  useProjectLook(activeProject,manifestCache,computed(()=>activeRoute.value==="project"));
const hoveredPrefetched = new Set<string>();
let projectFetchAbort: AbortController | null = null;
let selectProjectSeq = 0;

function toThumbUrl(url: string, width = 128): string {
  if (!url) return url;
  if (url.startsWith("/api/thumb/") || /\.svg(\?|$)/i.test(url)) return url;
  if (url.startsWith("/api/file/")) {
    const [base, qs] = url.split("?");
    const thumbBase = base.replace(/^\/api\/file\//, "/api/thumb/");
    return `${thumbBase}?w=${width}${qs ? `&${qs}` : ""}`;
  }
  return url;
}

function buildWebGlbUrl(baseUrl: string, mtimeMs: number): string {
  const maxTex = isMobileViewport.value ? 2048 : 4096;
  return `${baseUrl}?web=1&maxTex=${maxTex}&v=4&t=${mtimeMs}`;
}

const theme = ref<"dark" | "light">(
  localStorage.getItem("bd_theme")==="dark" ? "dark" : localStorage.getItem("bd_theme")==="light" ? "light" : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
);

const drawerOpen = ref(false);
const drawerMode = ref<"catalog" | "parts">("parts");
const partsDocked=computed(()=>drawerOpen.value && drawerMode.value==='parts' &&
  mode.value==='model' && !focusMode.value);
watch(drawerOpen,(open)=>{if(!open) stageRef.value?.previewPart(null)});
const railFolded=ref(false);
const railVisible=computed(()=>!isMobileViewport.value && !railFolded.value && !drawerOpen.value &&
  !focusMode.value && mode.value==='model' && !showingStageBoard.value && !!activeProject.value);
function showReferences(index:number) {
  const items=(activeProject.value?.refs||[]).filter(r=>r.kind!=="debug").map(r=>({url:r.url,title:r.name}));
  if(items.length)openLightbox({items,index});
}
function toggleSceneVisibility(id:string) {
  if(!hiddenParts.value.has(id))return hidePart(id);
  const keep=resolveSoloKeepIds(activeProject.value?.blueprint?.parts||[],id);
  toggleLayer([...keep.keepIds],false);
}
function pickInScene(id:string) {
  onSelectPartFromTree(id);
  showPanel("details");
}
const compareConcept = ref(false);

const selectedPartId = ref<string | null>(null);
const hiddenParts = ref<Set<string>>(new Set());
const isolatedLabel = ref<string | null>(null);
const sseConnected = ref(false);
const lastReloadLabel = ref("Connected to live watcher");

const treeRef = ref<InstanceType<typeof HierarchyTreeComponent> | null>(null);
const stageRef = ref<InstanceType<typeof Stage3DComponent> | null>(null);
const inspectorRef = ref<InstanceType<typeof InspectorDrawerComponent> | null>(null);
const workspaceRef = ref<InstanceType<typeof InspectorDrawerComponent> | null>(null);
const fullBrainRef = ref<InstanceType<typeof BrainPanel> | null>(null);

let eventSource: EventSource | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

const attention=computed(()=>reviewCount(activeProject.value));
watch(activeRoute,()=>{focusMode.value=false;previewStep.value=0;replaying.value=false;});

const activeProjectDisplayName = computed(() => {
  const proj = activeProject.value;
  if (!proj) return "BlueDraft Studio";
  const current=library.value.find(b=>b.id===proj.id||b.series?.iterations.some(i=>i.id===proj.id));
  return current?.displayName || activeSeries.value?.title || proj.displayName?.trim() || humanizeLabel(proj.name);
});

const activeCoverModel=computed(()=>projects.value.find(p=>p.id===activeProject.value?.id));
const activeProjectThumb = computed(() => {
  const proj = activeProject.value;
  if (!proj) return null;
  const preview=activeCoverModel.value && galleryCover(activeCoverModel.value);
  if(preview?.startsWith("data:"))return preview;
  if (proj.heroCardUrl) return toThumbUrl(proj.heroCardUrl, 96);
  const hero = proj.renders?.find((r) => /hero|front|beauty|3quarter/i.test(r.key) && !/sheet|showcase|contact/i.test(r.key));
  if (hero) return toThumbUrl(hero.url, 96);
  if (proj.refs?.[0]) return toThumbUrl(proj.refs[0].url, 96);
  if (proj.renders?.[0]) return toThumbUrl(proj.renders[0].url, 96);
  const sum = projects.value.find((p) => p.id === proj.id);
  return sum?.thumbnailUrl ? toThumbUrl(sum.thumbnailUrl, 96) : null;
});

const hasConceptRef = computed(() => (activeProject.value?.refs?.length || 0) > 0);

function parseLocationRoute(): { route: StudioRoute; projectId: string | null } {
  const pathname = window.location.pathname || "/";
  const params = new URLSearchParams(window.location.search);
  const qProj = params.get("project")?.trim() || "";
  if (qProj) {
    const slug = qProj.includes("/") ? qProj.split("/").pop() || qProj : qProj;
    return { route: "project", projectId: slug };
  }
  const m = pathname.match(/^\/project\/([^/]+)(\/latest)?/);
  if (m) {
    let slug=m[1];
    try {slug=decodeURIComponent(slug)} catch { /* Show the same recovery for a damaged link. */ }
    return { route: "project", projectId: slug + (m[2] || "") };
  }
  if (pathname === "/brain" || pathname.startsWith("/brain/")) {
    return { route: "brain", projectId: null };
  }
  if (pathname === "/system" || pathname.startsWith("/system/")) {
    return { route: "system", projectId: null };
  }
  return { route: "home", projectId: null };
}

function pushUrl(path: string, replace = false) {
  try {
    if (window.location.pathname + window.location.search === path) return;
    if (replace) window.history.replaceState(null, "", path);
    else window.history.pushState(null, "", path);
  } catch {}
}

// Keep the creation workspace linkable without losing existing project/search parameters.
const SceneDirector=defineAsyncComponent(()=>import("./scene/SceneDirector.vue"));
const directing=shallowRef<Source>();
const sceneRevision=ref(0),requestedTake=ref<string>();
function directFromHome(source:Source,take?:string){
 if(activeRoute.value!=="home"||directing.value)return;
 requestedTake.value=take;
 directing.value=source;
}
function sceneRequested(){return new URLSearchParams(location.search).get("view")==="scene"}
import type {ViewTake} from "@bluedraft/viewer/performance.ts";
function openScene(){ openFrom3D() }
function openFrom3D(fromView?:ViewTake){
  const p=activeProject.value;
  if(!p||!p.glbs.length||activeRoute.value!=="project"||film.value||directing.value)return;
  if(replaying.value)toggleReplay();
  const chosen=p.glbs.find(g=>g.url===activeGlbUrl.value?.split("?")[0])??primaryBuildAsset(p);
  if(!chosen)return;
  const url=new URL(location.href);
  url.searchParams.set("view","scene");
  history.replaceState(history.state,"",url);
  const displayName = activeProjectDisplayName.value;
  void import("./scene/library").then(({ projectSource }) => {
    if (activeProject.value?.id !== p.id || activeRoute.value !== "project" || directing.value) return;
    directing.value={...projectSource(p,chosen),look:look.value,name:displayName,fromView};
  });
}
function closeScene(){
 const local=directing.value?.linked;
 directing.value=undefined;
 requestedTake.value=undefined;
 sceneRevision.value++;
 if(local||!sceneRequested())return;
 const url=new URL(location.href)
 if(mode.value==="creation")url.searchParams.set("view","creation");
 else url.searchParams.delete("view")
 history.replaceState(history.state,"",url)
}
provide("bluedraft.animating",computed(()=>!!directing.value));
provide("bluedraft.animate",(id:string,name:string,model:string,bp?:ProjectManifest["blueprint"],fromView?:ViewTake,projectLook?:LookSettings)=>{
  void import("./scene/library").then(({ linkedSource }) => {
    directing.value={...linkedSource(id,humanizeLabel(name),model,bp),look:projectLook,fromView};
  });
});
watch([activeRoute,activeProjectId],([route,id])=>{
 if(directing.value&&!directing.value.linked&&(route!=="project"||id!==directing.value.ref.project))closeScene()
});

const CreationFilm = defineAsyncComponent(()=>import("./components/CreationFilm.vue"));
const EditorialStudioModal = defineAsyncComponent(()=>import("./components/EditorialStudioModal.vue"));
const editorialOpen = ref(false);
const editorialWorkspace = ref<string | null>(null);
function openEditorial(workspaceId?: string | null) {
  editorialWorkspace.value = workspaceId || null;
  editorialOpen.value = true;
}
function closeEditorial() {
  editorialOpen.value = false;
  const url = new URL(location.href);
  if (url.searchParams.has("editorial")) {
    url.searchParams.delete("editorial");
    history.replaceState(history.state, "", url);
  }
}
const modalMounted=ref(false);
const coverRef=ref<{snapshot:()=>HTMLCanvasElement|undefined}>();
const film = ref<{poster?:HTMLCanvasElement;source:string;label:string;project:string;run:boolean;live:boolean;edition?:FilmVariant}|null>(null);
// The optional last take follows swatch changes only during this project visit.
// Keep its sample data out of history, local storage and network requests.
let sessionMix:{take:Take;enabled:boolean}|undefined;
function rememberMix(take:Take,enabled:boolean){
  if(film.value?.project===activeProjectId.value)sessionMix={take,enabled};
}
const filmVariants=ref<FilmVariant[]>([]);
const selectedFilmVariant=ref("");
const currentEdition=computed(()=>filmVariants.value.find(v=>v.variant===selectedFilmVariant.value));
const sourceRev = ref("");
const pinnedModel = ref("");
let sourceLookup:Promise<void> = Promise.resolve();
function rememberFilm(){
  // Keep local finishes out of shared URLs. Preserve the precise pinned
  // edition only in this navigation entry, tied to both revision and GLB.
  history.replaceState({...history.state,bdFilm:{
    project:activeProjectId.value,revision:sourceRev.value,model:currentEdition.value?.model,
    fromCreation:mode.value==="creation"
  }},"");
}
function chooseFilmVariant(name:string){
  selectedFilmVariant.value=name;
  rememberFilm();
}
const previewSource = ref(false);
const CreationCover = defineAsyncComponent(()=>import("./components/CreationCover.vue"));
const coverMode = ref<"auto"|"timeline"|"cover">("auto");
const filmSource = computed(()=>{
  const project=activeProject.value;
  if(!project)return "";
  const saved=currentEdition.value?.model || pinnedModel.value;
  if(saved)return savedSource(project.id,saved,currentEdition.value?.variant);
  if(!project.glbs.length)return "";
  const stem=project.tomlFile?.replace(/\.bp\.toml$/i, "");
  const asset=project.glbs.find(g=>g.tier===-1)||
    project.glbs.find(g=>g.name===stem+"_animated.glb")||
    project.glbs.find(g=>g.name==="model.glb")||primaryBuildAsset(project);
  return asset ? asset.url+"?t="+asset.mtimeMs : "";
});
// Respect the live timeline whenever work starts, and never kick off a build on navigation.
const coverOpen=computed(()=>mode.value==="creation" && !!filmSource.value && activeRoute.value==="project" &&
  !activeProject.value?.pipeline?.active && coverMode.value==="cover");
watch(coverOpen, open => {
  if (!open) {
    focusMode.value=false;
    selectedFilmVariant.value="";
  }
});
function openCover(){
  if(replaying.value)toggleReplay();
  coverMode.value="cover";
}
watch([activeProjectId,activeRoute], ([id,route],_,onCleanup) => {
  sessionMix=undefined;
  sourceRev.value = "";
  pinnedModel.value = "";
  previewSource.value=false;
  filmVariants.value=[];
  selectedFilmVariant.value="";
  coverMode.value="auto";
  if(!id || route!=="project")return;
  const abort = new AbortController();
  onCleanup(()=>abort.abort());
  sourceLookup=preparedSource(id,abort.signal).then(source=>{
    if(!abort.signal.aborted && source.available){
      previewSource.value=!!source.preview;
      filmVariants.value=source.variants||[];
      sourceRev.value=source.revision||"";
      pinnedModel.value=source.model||"";
      const previous=history.state?.bdFilm;
      if(previous?.project===id && previous.revision===sourceRev.value && previous.model &&
          (filmRequested()||hasCreationLocation())){
        selectedFilmVariant.value=filmVariants.value.find(v=>v.model===previous.model)?.variant||"";
      }
    }
  }).catch(()=>{ /* A prepared local source is optional. */ });
},{immediate:true});
function filmRequested(){return new URLSearchParams(location.search).get("view")==="film"}
async function openRequestedFilm(){
  const id=activeProjectId.value;
  await nextTick();
  await sourceLookup;
  if(id!==activeProjectId.value||activeRoute.value!=="project"||!filmRequested())return;
  if(history.state?.bdFilm?.project===id&&history.state.bdFilm.fromCreation)openCreation();
  watchFilm();
}
function watchFilm(run=false,live=false){
  const project=activeProject.value;
  if(!project||activeRoute.value!=="project"||film.value?.project===project.id)return;
  if(!filmSource.value)return;
  if(replaying.value)toggleReplay();
  rememberFilm();
  modalMounted.value=false;
  film.value={run,live,poster:run?undefined:coverRef.value?.snapshot(),edition:currentEdition.value,source:filmSource.value,label:project.displayName||project.name,project:project.id};
  const url=new URL(location.href);
  url.searchParams.set("view","film");
  history.replaceState(history.state,"",url);
}
function closeFilm(){
  film.value=null;
  if(!filmRequested())return;
  const url=new URL(location.href);
  if(mode.value==="creation")url.searchParams.set("view","creation");
  else url.searchParams.delete("view");
  history.replaceState(history.state,"",url);
}
watch([activeRoute,activeProjectId],([route,id])=>{
  if(film.value&&(route!=="project"||id!==film.value.project))closeFilm()
});
function hasCreationLocation() {
  return new URLSearchParams(window.location.search).get("view") === "creation";
}
function setCreationLocation(open: boolean) {
  if (activeRoute.value !== "project" || hasCreationLocation() === open) return;
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("view", "creation");
  else url.searchParams.delete("view");
  window.history.replaceState(window.history.state, "", url);
}
watch(mode, (current, previous) => {
  if(previous === "creation" && current !== "creation") setCreationLocation(false);
  if(activeRoute.value!=="project" || current==="creation")return;
  const url=new URL(location.href);
  if(["film","scene"].includes(url.searchParams.get("view")||""))return;
  if(current==="blueprint" || current==="review")url.searchParams.set("view",current);
  else if(["blueprint","review"].includes(url.searchParams.get("view")||""))url.searchParams.delete("view");
  if(url.href!==location.href)history.replaceState(history.state,"",url);
});
function navigateTo(route: StudioRoute, replace = false) {
  rememberHub();
  drawerOpen.value = false;
  activeRoute.value = route;
  if (route === "home") {
    quickOpen.value=false;
    pushUrl("/?create=0", replace);
    projectHub.value?.readLocation();
  }
  else if (route === "brain") pushUrl("/brain", replace);
  else if (route === "system") {
    pushUrl("/system", replace);
    if (!doctor.value) fetchDoctor(false);
  } else if (route === "project" && activeProjectId.value) {
    pushUrl(`/project/${encodeURIComponent(activeProjectId.value)}`, replace);
  }
}

import { selectedFile } from "./project/collection";
async function openProjectRoute(id: string, exact = false, forceFresh = false, style?:string) {
  autoFollowLive.value = false;
  rememberHub();
  drawerOpen.value = false;
  userPinnedGlb.value = false;
  compareConcept.value = false;
  if (activeProjectId.value !== id) {
    const sum = projects.value.find((p) => p.id === id);
    switchingProjectLabel.value = sum?.displayName || humanizeLabel(sum?.name || id);
  }
  activeRoute.value = "project";
  const item = !exact && library.value.find(p => p.id === id);
  const target=new URL(projectLink(item || { id }),location.origin);
  if(style)target.searchParams.set("style",style);
  pushUrl(target.pathname+target.search);
  await selectProject(id, false, forceFresh);
}

async function openSavedIteration(saved: { id: string; warning?: string }) {
  if (portableOpen.value) closeEditor();
  autoFollowLive.value = false;
  await fetchCatalog(true, null, true);
  await openProjectRoute(saved.id);
  if (saved.warning) flashNotice(saved.warning);
}

async function startIteration() {
  const id = activeProjectId.value;
  if (!id || creatingIteration.value) return;
  const label = window.prompt(tr("Name this iteration (optional)"), "");
  if (label === null) return;
  creatingIteration.value = true;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(id)}/iterations`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label }),
    });
    const saved = await response.json();
    if (!response.ok) throw Error(saved.error || tr("Could not update project"));
    await openSavedIteration(saved);
  } catch (error) {
    flashNotice(String(error));
  } finally {
    creatingIteration.value = false;
  }
}

function chooseIteration(id: string) {
  // Do not pull the reviewer away from an older design on a build heartbeat.
  autoFollowLive.value = false;
  const view=mode.value;
  void openProjectRoute(id, true).then(()=>{
    if(activeProjectId.value!==id || activeRoute.value!=="project")return;
    if(view==="blueprint"||view==="review"){
      openTool(view==="blueprint"?"blueprint":"diffs");
      const url=new URL(location.href);url.searchParams.set("view",view);
      history.replaceState(history.state,"",url);
    }
  });
}

function onPopState() {
  quickOpen.value=isComposerRoute();
  if(directing.value&&!sceneRequested())closeScene();
  const parsed = parseLocationRoute();
  activeRoute.value = parsed.route;
  const origin=homeOrigin.value;
  if(parsed.route==="home" && !quickOpen.value && origin?.url===location.pathname+location.search) {
    void nextTick(()=>projectHub.value?.restore(origin.top,origin.filter,origin));
  }
  if (parsed.route === "project" && parsed.projectId) {
    const matched = resolveProjectId(parsed.projectId);
    if (matched) selectProject(matched, false);
    else modelMissing(parsed.projectId);
  } else if (parsed.route === "system" && !doctor.value) {
    fetchDoctor(false);
  }
}

const missingLink=ref(""),retryLink=ref(false);
watch(activeRoute,route=>{if(route!=="home")missingLink.value=""},{flush:"sync"});
function modelMissing(id:string){
  navigateTo("home",true);
  missingLink.value=id;
}
async function recheckLink(){
  const id=missingLink.value;
  retryLink.value=true;
  try{
    await fetchCatalog(true,null,true);
    if(!id||id!==missingLink.value||activeRoute.value!=="home")return;
    const target=resolveProjectId(id);
    if(target)await openProjectRoute(target,true,true);
    else flashNotice(tr("Still unavailable. Try searching for another version."));
  }catch{flashNotice(tr("Could not refresh the project list."))}
  finally{retryLink.value=false}
}
function resolveProjectId(rawSlug: string): string | null {
  if (rawSlug.endsWith("/latest")) {
    const projectId = rawSlug.slice(0, -"/latest".length);
    return series.value.find(g => g.projectId === projectId && !g.archived)?.iterations[0].id ?? null;
  }
  const clean = rawSlug.includes("/") ? rawSlug.split("/").pop() || rawSlug : rawSlug;
  const hit = projects.value.find(p => p.id.toLowerCase() === clean.toLowerCase()) ??
    projects.value.find(p => p.name.toLowerCase() === clean.toLowerCase());
  return hit?.id || null;
}

function onWindowResize() {
  const wasMobile = isMobileViewport.value;
  isMobileViewport.value = window.innerWidth <= 960;
  if (!wasMobile && isMobileViewport.value) {
    inspectorOpen.value = false;
  }
}

function applyTheme(t: "dark" | "light") {
  theme.value = t;
  document.documentElement.setAttribute("data-theme", t);
  try {
    localStorage.setItem("bd_theme", t);
  } catch {}
}

function toggleTheme() {
  applyTheme(theme.value === "dark" ? "light" : "dark");
}

function flashNotice(msg: string) {
  liveNotice.value = msg;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    liveNotice.value = "";
  }, 3600);
}

function prefetchProjectManifests() {
  for (const p of library.value.slice(0,4)) {
    if (manifestCache.has(p.id) || p.id === activeProjectId.value) continue;
    fetch(`/api/project/${encodeURIComponent(p.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m: ProjectManifest | null) => {
        if (m) manifestCache.set(p.id, m);
      })
      .catch(() => {});
  }
}

/** Silently warm Workbench JS chunks + manifest + quantized GLB on Homepage card hover so clicking opens 3D near-instantly! */
function onHoverProjectCard(id: string) {
  void loadStage3D();
  void loadInspectorDrawer();
  if (hoveredPrefetched.has(id)) return;
  hoveredPrefetched.add(id);
  const sum = projects.value.find((p) => p.id === id);
  if (!manifestCache.has(id)) {
    fetch(`/api/project/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m: ProjectManifest | null) => {
        if (m) manifestCache.set(id, m);
      })
      .catch(() => {});
  }
  if (sum?.primaryGlbUrl) {
    const url = buildWebGlbUrl(sum.primaryGlbUrl, sum.primaryGlbMtimeMs || Date.now());
    // Browser HTTP cache (immutable!) warms instantly from disk/RAM
    fetch(url).catch(() => {});
  }
}

async function openDrawer(mode: "catalog" | "parts") {
  if(isMobileViewport.value)stageRef.value?.closeToolSheet();
  drawerMode.value = mode;
  drawerOpen.value = true;
  if (isMobileViewport.value || mode === "parts") inspectorOpen.value = false;
  if (mode === "catalog") prefetchProjectManifests();
  await nextTick();
  treeRef.value?.setMode(mode);
}

async function toggleDrawer(mode: "catalog" | "parts") {
  if (drawerOpen.value && drawerMode.value === mode) {
    drawerOpen.value = false;
    return;
  }
  await openDrawer(mode);
}

function dismissOverlays() {
  drawerOpen.value = false;
  if (isMobileViewport.value) inspectorOpen.value = false;
}

function openSetupFromDrawer() {
  drawerOpen.value = false;
  setupModalOpen.value = true;
}

function openOrganizeById(id: string) {
  drawerOpen.value = false;
  const hit = projects.value.find((p) => p.id === id) || null;
  if (hit) organizingProject.value = hit;
}

function onPickProjectFromDrawer(id: string) {
  drawerOpen.value = false;
  openProjectRoute(id);
}

function openTool(tab: InspectorTab | 'details') {
  if (tab==="brain" || tab==="doctor" || tab==="details") {
    showPanel(tab);
    return;
  }
  stageRef.value?.toggleTimeline(false);
  stageRef.value?.closeToolSheet();
  if(replaying.value)stageRef.value?.stopReplay();
  drawerOpen.value=false;
  compareConcept.value=false;
  inspectorOpen.value=false;
  showPage(tab);
}

function runCreationReplay() {
  drawerOpen.value = false;
  compareConcept.value = false;
  if(mode.value!=="creation") showModel();
  if (isMobileViewport.value && mode.value!=="creation") inspectorOpen.value = false;
  if(activeProject.value?.glbs.length)onInspectStage(0);
  nextTick(()=>stageRef.value?.startReplay());
}

function onManualProjectSwitch(id: string) {
  openProjectRoute(id);
}

function onManualGlbSelect(url: string) {
  checkpointEntryId.value = null;
  userPinnedGlb.value = true;
  const cleanUrl = url.split("?")[0];
  const matched = activeProject.value?.glbs.find((g) => g.url.split("?")[0] === cleanUrl);
  const matchedCp = !matched
    ? activeProject.value?.pipeline?.checkpoints?.find((c) => c.url && c.url.split("?")[0] === cleanUrl)
    : undefined;
  const cpStableStamp = matchedCp?.hash
    ? parseInt(matchedCp.hash.slice(0, 8), 16) || 1
    : matchedCp?.createdAt && Number.isFinite(Date.parse(matchedCp.createdAt))
      ? Date.parse(matchedCp.createdAt)
      : 0;
  activeGlbMtime.value = matched?.mtimeMs || cpStableStamp || Date.now();
  activeGlbUrl.value = buildWebGlbUrl(cleanUrl, activeGlbMtime.value);
  if (isMobileViewport.value) drawerOpen.value = false;
}

function onInspectStage(stageId: number) {
  checkpointEntryId.value = null;
  const proj=activeProject.value;
  if(!proj)return;
  beforeSubGlbState = null;
  previewStep.value=stageId;
  const models = proj.pipeline?.active && !primaryBuildAsset(proj) ? [] : proj.glbs;
  const resolved = distinctStageAsset(stageId, models, proj.pipeline?.checkpoints || []);
  if(resolved.url && resolved.url !== activeGlbUrl.value?.split("?")[0]) onManualGlbSelect(resolved.url);
  if(stageId===0 || stageId===4 || stageId===5)userPinnedGlb.value=false;
  if(mode.value==="creation")return;
  // Clicking a stage from Model's compact creation rail opens the unified full-width Creation stage!
  if(stageId > 0) {
    openCreation();
    const targetPct = stageToScrub(stageId);
    const pose = poseForScrub(targetPct);
    creationSession.stage = stageId;
    creationSession.scrubPct = targetPct;
    creationSession.blueprintUnpackPct = pose.blueprintUnpackPct;
    creationSession.buildUpPct = pose.buildUpPct;
    previewStep.value = stageId;
  }
}

function applyCatalogSnapshot(data: CatalogResponse) {
  readCatalog(data);
  manifestCache.clear();
  if (activeRoute.value === "project" && activeProjectId.value) {
    const stillExists = projects.value.some((p) => p.id === activeProjectId.value);
    if (stillExists) selectProject(activeProjectId.value, true);
    else modelMissing(activeProjectId.value);
  }
}

async function fetchCatalog(
  preserveSelection = true,
  liveProjectIdHint: string | null = null,
  forceRefresh = false
) {
  const res = await fetch(forceRefresh ? "/api/catalog?refresh=1" : "/api/catalog");
  if (!res.ok) return;
  const data: CatalogResponse = await res.json();
  readCatalog(data);

  if (projects.value.length === 0) {
    activeProjectId.value = "";
    activeProject.value = null;
    activeGlbUrl.value = null;
    return;
  }

  const parsed = parseLocationRoute();
  if (!preserveSelection) {
    activeRoute.value = parsed.route;
    if (parsed.route === "project" && parsed.projectId) {
      const target = resolveProjectId(parsed.projectId);
      if (target) await selectProject(target, false);
      else modelMissing(parsed.projectId);
    }
    return;
  }

  // Hot-reload update while user is inside a project workbench:
  // NEVER silently hijack to a different project while inspecting/creating!
  if (activeRoute.value === "project") {
    const activeLive =
      (liveProjectIdHint && projects.value.find((p) => p.id === liveProjectIdHint)) ||
      projects.value.find((p) => p.pipeline?.active);

    if (activeLive && activeLive.id !== activeProjectId.value) {
      if (mode.value === "creation") {
        creationSession.otherActiveRun = {
          projectId: activeLive.id,
          name: activeLive.displayName || humanizeLabel(activeLive.name),
          stage: activeLive.pipeline?.currentStage || 1,
          message: activeLive.pipeline?.message || "",
          runId: activeLive.pipeline?.runId || null,
        };
      } else if (autoFollowLive.value) {
        userPinnedGlb.value = false;
        flashNotice(`Following live build: ${activeLive.displayName || humanizeLabel(activeLive.name)}`);
        pushUrl(`/project/${encodeURIComponent(activeLive.id)}`, true);
        await selectProject(activeLive.id, false);
        return;
      }
    }
    if (activeProjectId.value && projects.value.some((p) => p.id === activeProjectId.value)) {
      const prevEvCount = activeProject.value?.pipeline?.events?.length || 0;
      const prevStamp = `${activeProject.value?.updatedAtMs || 0}:${activeProject.value?.pipeline?.status || ""}:${prevEvCount}:${activeProject.value?.pipeline?.message || ""}`;
      await selectProject(activeProjectId.value, true);
      const nextPipe = activeProject.value?.pipeline;
      const nextStamp = `${activeProject.value?.updatedAtMs || 0}:${nextPipe?.status || ""}:${nextPipe?.events?.length || 0}:${nextPipe?.message || ""}`;
      // Last save can be coalesced with a chapter change. Follow that final
      // stage too, even when the producer has already reported "done".
      if (mode.value === "creation" && !sequenceOpen.value && nextPipe && (nextPipe.active ||
        (nextPipe.events?.length || 0) > prevEvCount) && nextStamp !== prevStamp) {
        const added = Math.max(0, (nextPipe.events?.length || 0) - prevEvCount);
        if (!creationSession.followLive) {
          creationSession.pendingLiveUpdates += Math.max(added, 1);
        } else {
          if (nextPipe.currentStage && nextPipe.currentStage !== previewStep.value) {
            chooseStage(nextPipe.currentStage);
          }
          if (nextPipe.activePartIds?.length) {
            stageRef.value?.pulseActiveParts(nextPipe.activePartIds);
          }
        }
      }
    }
  }
}

function rememberModel(id:string) {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem("bd:recent-models") || "[]");
    const previous = Array.isArray(ids) ? ids.filter(key => key !== id && typeof key === "string") : [];
    localStorage.setItem("bd:recent-models", JSON.stringify([id, ...previous].slice(0, 24)));
  } catch { /* Browsing still works without local storage. */ }
}

async function selectProject(id: string, isHotReload = false, forceFresh = false) {
  const seq = ++selectProjectSeq;
  if (projectFetchAbort) {
    projectFetchAbort.abort();
    projectFetchAbort = null;
  }

  const prevId = activeProjectId.value;
  if (prevId !== id) beforeSubGlbState = null;
  const prevGlbBase = activeGlbUrl.value?.split("?")[0] || null;
  const prevHadBlueprint = Boolean(activeProject.value?.blueprint);

  if (!isHotReload) {
    const sum = projects.value.find((p) => p.id === id);
    switchingProjectLabel.value = sum?.displayName || humanizeLabel(sum?.name || id);
  }

  let manifest: ProjectManifest | null = !isHotReload && !forceFresh ? manifestCache.get(id) || null : null;
  if (!manifest) {
    const ac = new AbortController();
    projectFetchAbort = ac;
    try {
      const res = await fetch(`/api/project/${encodeURIComponent(id)}`, { signal: ac.signal });
      if (!res.ok || seq !== selectProjectSeq) return;
      manifest = (await res.json()) as ProjectManifest;
      if (seq !== selectProjectSeq) return;
      manifestCache.set(id, manifest);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      switchingProjectLabel.value = "";
      return;
    } finally {
      if (projectFetchAbort === ac) projectFetchAbort = null;
    }
  }
  if (!manifest || seq !== selectProjectSeq) return;

  activeProjectId.value = id;
  activeProject.value = manifest;

  const bestGlb = selectedFile(manifest.glbs,location.search) || primaryBuildAsset(manifest) || null;
  let chosenGlb = bestGlb;
  if (userPinnedGlb.value && prevGlbBase) {
    const stillExists = manifest.glbs.find((g) => g.url === prevGlbBase);
    if (stillExists) chosenGlb = stillExists;
  }

  const pausedCreationReload = isHotReload && mode.value === "creation" && (sequenceOpen.value || !creationSession.followLive);
  if (!pausedCreationReload) {
    if (chosenGlb) {
      const changedFile = chosenGlb.url !== prevGlbBase;
      const changedMtime = (chosenGlb.mtimeMs || 0) !== activeGlbMtime.value;
      if (changedFile || changedMtime || !isHotReload) {
        if (isHotReload && changedFile) {
          flashNotice(`Live upgrade → ${humanizeLabel(chosenGlb.label)}`);
        } else if (isHotReload && changedMtime) {
          flashNotice(`Updated ${humanizeLabel(chosenGlb.label)}`);
        }
        activeGlbMtime.value = chosenGlb.mtimeMs || Date.now();
        activeGlbUrl.value = buildWebGlbUrl(chosenGlb.url, activeGlbMtime.value);
      }
    } else {
      activeGlbUrl.value = null;
      activeGlbMtime.value = 0;
      if (isHotReload && !prevHadBlueprint && manifest.blueprint) {
        flashNotice(`Blueprint solved (${manifest.blueprint.parts.length} parts) — 3D blockout ready`);
      }
    }
  }

  if (prevId !== id) {
    reviewMessage.value="";
    inspectorTab.value="details";
    panelTool.value=undefined;
    contextNote.value=undefined;
    previewStep.value=0;replaying.value=false;
    compareConcept.value=false;
    selectedPartId.value = null;
    hiddenParts.value = new Set();
    isolatedLabel.value = null;
    creationSession.iterationDiff = null;
    creationSession.iterationDiffForId = null;
    creationSession.otherActiveRun = null;
    if (!isHotReload) scheduleIdleSiblingPrefetch();
  }
  if (mode.value === "creation" && id) {
    void fetchIterationDiffFor(id);
  }
  if (!isHotReload && activeRoute.value === "project") {
    rememberModel(id);
    const qs = new URLSearchParams(location.search);
    const explicitModelView = qs.get("view") === "model";
    if (hasCreationLocation()) openCreation();
    else if (filmRequested()) void openRequestedFilm();
    else if (sceneRequested()) void nextTick(openScene);
    else if(qs.get("view")==="review")openTool("diffs");
    else if(qs.get("view")==="blueprint")openTool("blueprint");
    else if (!explicitModelView && !manifest.glbs?.length && (manifest.pipeline?.active || /^(failed|error|blocked)$/i.test(manifest.pipeline?.status||""))) openCreation();
    else showModel();
  }
  switchingProjectLabel.value = "";
}

async function updateLibraryFlags(p: ProjectSummary, flags: { pinned?: boolean; archived?: boolean }) {
  // Pin and archive cover the visible set only. Leave already archived builds alone.
  let catalog: CatalogResponse | undefined;
  const touched = new Set<string>();
  for (const member of p.series?.iterations || [p]) {
    const entry = projects.value.find(b => b.id === member.id);
    const build = entry?.historyRoot ? projects.value.find(b => b.dir === entry.historyRoot) : entry;
    if (!build || touched.has(build.id)) continue;
    touched.add(build.id);
    const response = await fetch(`/api/projects/${encodeURIComponent(build.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: build.workspace, notes: build.notes, ...flags }),
    });
    if (!response.ok) {
      await fetchCatalog(true, null, true);
      flashNotice(tr("Could not update project"));
      return false;
    }
    catalog = (await response.json()).catalog;
  }
  if (catalog) applyCatalogSnapshot(catalog);
  return true;
}

async function togglePinProject(p: ProjectSummary) {
  if (await updateLibraryFlags(p, { pinned: !p.pinned }))
    flashNotice(`${p.pinned ? "Unpinned" : "Pinned"} ${p.displayName || humanizeLabel(p.name)}`);
}

async function toggleArchiveProject(p: ProjectSummary) {
  if (await updateLibraryFlags(p, { archived: !p.archived, pinned: p.archived ? p.pinned : false }))
    flashNotice(`${p.archived ? "Restored" : "Archived"} ${p.displayName || humanizeLabel(p.name)}`);
}

async function deleteProject(p: ProjectSummary) {
  const res = await fetch(`/api/projects/${encodeURIComponent(p.id)}?hard=1`, { method: "DELETE" });
  if (res.ok) {
    const data = await res.json();
    if (data.catalog) applyCatalogSnapshot(data.catalog);
    flashNotice(`Deleted ${p.displayName || humanizeLabel(p.name)}`);
  }
}

async function unlinkWorkspace(slug: string) {
  const name = workspaces.value.find(w => w.slug === slug)?.name || humanizeLabel(slug);
  if (!window.confirm(tr("Unlink {name}? Files on disk will be kept.", { name }))) return;
  const res = await fetch(`/api/workspaces/${encodeURIComponent(slug)}`, { method: "DELETE" });
  if (res.ok) {
    const data = await res.json();
    if (data.catalog) applyCatalogSnapshot(data.catalog);
    flashNotice(`Unlinked workspace ${slug}`);
  }
}

async function copyProjectLink(p: ProjectSummary) {
  const url = window.location.origin + projectLink(p);
  try {
    await navigator.clipboard.writeText(url);
    flashNotice(`Copied link for ${p.displayName || humanizeLabel(p.name)}`);
  } catch {
    flashNotice(url);
  }
}

async function classifyProject(payload: {
  id: string;
  workspace: string;
  taxonomy: string[];
  order: number;
}) {
  const res = await fetch(`/api/projects/${encodeURIComponent(payload.id)}/classify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workspace: payload.workspace,
      taxonomy: payload.taxonomy,
      order: payload.order,
    }),
  });
  if (res.ok) await fetchCatalog(true, null, true);
}

function onWorkspaceRegistered(res: SetupWorkspaceResponse) {
  applyCatalogSnapshot(res.catalog);
  inspectorRef.value?.refreshBrain();
  fullBrainRef.value?.refresh();
  flashNotice(`Linked workspace: ${res.workspace.name || res.workspace.slug}`);
}

function onNewAssetCreated(payload: { catalog: CatalogResponse; project: ProjectSummary | null }) {
  applyCatalogSnapshot(payload.catalog);
  if (payload.project) {
    flashNotice(tr("Brief saved")+" · "+(payload.project.displayName || humanizeLabel(payload.project.name)));
  }
}

async function fetchDoctor(force = false) {
  const res = await fetch(force ? "/api/doctor?refresh=1" : "/api/doctor");
  if (res.ok) doctor.value = await res.json();
}

const updateApplyJob = ref<UpdateApplyJob | null>(null);
const restartingForUpdate = ref(false);
const savingAutoUpdate = ref(false);
let initialAppBuildId: string | null = null;
let initialServerBootId: string | null = null;
let restartReloadTimer: ReturnType<typeof setInterval> | null = null;

function waitForRestartAndReload() {
  if (restartReloadTimer) return;
  restartingForUpdate.value = true;
  let attempts = 0;
  restartReloadTimer = setInterval(async () => {
    attempts++;
    try {
      const res = await fetch("/api/updates/status", { cache: "no-store" });
      if (res.ok && attempts >= 2) {
        if (restartReloadTimer) {
          clearInterval(restartReloadTimer);
          restartReloadTimer = null;
        }
        window.location.reload();
      }
    } catch {
      // still restarting
    }
    if (attempts > 45 && restartReloadTimer) {
      clearInterval(restartReloadTimer);
      restartReloadTimer = null;
      restartingForUpdate.value = false;
    }
  }, 600);
}

function handleAppBuildChanged(nextBuildId?: string | null) {
  if (!nextBuildId) return;
  if (!initialAppBuildId) {
    initialAppBuildId = nextBuildId;
    return;
  }
  if (nextBuildId === initialAppBuildId) return;
  initialAppBuildId = nextBuildId;
  const editingOpen =
    portableOpen.value || newAssetModalOpen.value || setupModalOpen.value || studioPublishOpen.value;
  if (!editingOpen) {
    flashNotice(tr("Bluedraft updated — reloading…"));
    setTimeout(() => window.location.reload(), 650);
  } else {
    flashNotice(tr("New Bluedraft version ready — reload when finished"));
  }
}

async function fetchUpdates(force = false) {
  if (checkingUpdates.value && !force) return;
  checkingUpdates.value = true;
  try {
    const res = await fetch(force ? "/api/updates?refresh=1" : "/api/updates");
    if (res.ok) {
      const report: UpdateCheckReport = await res.json();
      updates.value = report;
      if (report.applyJob) updateApplyJob.value = report.applyJob;
    }
  } catch {
    // non-fatal when server is unreachable
  } finally {
    checkingUpdates.value = false;
  }
}

async function applyLocalUpdates() {
  if (updateApplyJob.value?.state === "running" || restartingForUpdate.value) return;
  try {
    const res = await fetch("/api/updates/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ restart: true }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.job) updateApplyJob.value = data.job;
    }
  } catch {
    flashNotice(tr("Could not start update"));
  }
}

async function setAutoUpdatePreference(enabled: boolean) {
  if (savingAutoUpdate.value) return;
  savingAutoUpdate.value = true;
  try {
    const res = await fetch("/api/updates/preferences", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoUpdate: enabled }),
    });
    if (res.ok) {
      const saved = await res.json();
      if (updates.value) {
        updates.value = { ...updates.value, autoUpdate: Boolean(saved.autoUpdate) };
      }
      flashNotice(saved.autoUpdate ? tr("Auto-update enabled for clean repos") : tr("Auto-update turned off"));
    }
  } finally {
    savingAutoUpdate.value = false;
  }
}

function openUpdateModal(forceRefresh = false) {
  updateModalOpen.value = true;
  if (forceRefresh || !updates.value) {
    void fetchUpdates(forceRefresh);
  }
}

function checkDeepLinkImport() {
  const pathname = window.location.pathname || "/";
  const params = new URLSearchParams(window.location.search);
  const slug = (pathname === "/import" ? params.get("slug") : params.get("import"))?.trim().toLowerCase() || "";
  if (!slug || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(slug)) return;
  studioImportSlug.value = slug;
  studioImportUrl.value = (params.get("studio") || "").trim();
  studioImportOpen.value = true;
}

function closeStudioImportModal() {
  studioImportOpen.value = false;
  if (window.location.pathname === "/import" || new URLSearchParams(window.location.search).has("import")) {
    window.history.replaceState({}, "", "/");
  }
}

async function onStudioImportedWorkspace(payload: { projectId: string; folder: string }) {
  studioImportOpen.value = false;
  await fetchCatalog(true);
  await openProjectRoute(payload.projectId, true);
  flashNotice(`Imported ${payload.folder} from Studio`);
}

function onStudioImportedScene(payload: { sceneId: string }) {
  studioImportOpen.value = false;
  if (window.location.pathname === "/import") {
    window.history.replaceState({}, "", "/");
  }
  openEditor(payload.sceneId);
  flashNotice(`Pinned asset into scene ${payload.sceneId}`);
}

function togglePart(partId: string) {
  if(!hiddenParts.value.has(partId))return hidePart(partId);
  const next = new Set(hiddenParts.value);
  next.delete(partId);
  hiddenParts.value = next;
  isolatedLabel.value = null;
}

function hidePart(partId: string) {
  const all = activeProject.value?.blueprint?.parts || [];
  const next = new Set(hiddenParts.value);
  const resolved = resolveSoloKeepIds(all, partId);
  for (const id of resolved.keepIds) next.add(id);
  const leafCount = all.filter((p) => p.detail_level !== "expanded").length;
  const visibleLeaves = all.filter((p) => p.detail_level !== "expanded" && !next.has(p.id)).length;
  if (leafCount > 0 && visibleLeaves === 0) {
    // Safeguard: never leave an empty black stage if user hides the final visible part
    showAllParts();
    return;
  }
  hiddenParts.value = next;
  if (selectedPartId.value && resolved.keepIds.has(selectedPartId.value)) {
    selectedPartId.value = null;
  }
}

function toggleLayer(partIds: string[], hide: boolean) {
  const next = new Set(hiddenParts.value);
  for (const id of partIds) {
    if (hide) next.add(id);
    else next.delete(id);
  }
  const leaves=activeProject.value?.blueprint?.parts.filter(p=>p.detail_level!=="expanded")||[];
  if(hide && leaves.length && leaves.every(p=>next.has(p.id))) return showAllParts();
  hiddenParts.value = next;
  if(selectedPartId.value && next.has(selectedPartId.value)) selectedPartId.value=null;
  isolatedLabel.value = null;
}

function soloPart(partId: string) {
  if(isMobileViewport.value)drawerOpen.value=false;
  const all = activeProject.value?.blueprint?.parts || [];
  const { label, keepIds } = resolveSoloKeepIds(all, partId);
  const next = new Set<string>();
  for (const p of all) {
    if (!keepIds.has(p.id)) next.add(p.id);
  }
  hiddenParts.value = next;
  selectedPartId.value = null;
  isolatedLabel.value = label;
  nextTick(() => stageRef.value?.frameVisibleParts());
}

function soloPartIds(partIds: string[], label: string) {
  if(isMobileViewport.value)drawerOpen.value=false;
  const all = activeProject.value?.blueprint?.parts || [];
  const keep = new Set(partIds);
  const next = new Set<string>();
  for (const p of all) {
    if (!keep.has(p.id)) next.add(p.id);
  }
  hiddenParts.value = next;
  selectedPartId.value = null;
  isolatedLabel.value = label;
  nextTick(() => stageRef.value?.frameVisibleParts());
}

function onSelectPartFromTree(partId: string | null) {
  selectedPartId.value = partId;
  if (partId) {
    if (!partsDocked.value) showModel();
    else showPanel("details");
    if(hiddenParts.value.has(partId)){
      hiddenParts.value=new Set();
      isolatedLabel.value=null;
    }
    nextTick(() => stageRef.value?.focusPart(partId));
  }
}

function onIsolateModuleFromTree(moduleId: string) {
  soloPart(moduleId);
  if (isMobileViewport.value) drawerOpen.value = false;
}

function showAllParts() {
  hiddenParts.value = new Set();
  selectedPartId.value = null;
  isolatedLabel.value = null;
  nextTick(() => stageRef.value?.frameVisibleParts());
}

function focus3dPoint(pt: [number, number, number]) {
  showModel();
  nextTick(() => stageRef.value?.focusPoint(pt));
}

async function createPin(payload: {
  part: string;
  point: [number, number, number];
  normal: [number, number, number];
  note: string;
  severity: "P0" | "P1";
}, complete?:(error?:string)=>void) {
  const id=activeProject.value?.id;
  if(!id){complete?.(tr("Open the model again."));return}
  try{
    const res=await fetch('/api/reviews/'+encodeURIComponent(id),{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
    });
    if(!res.ok)throw new Error("Pin request rejected");
    const reviews=await res.json();
    complete?.();
    if(activeProject.value?.id!==id)return;
    activeProject.value.reviews=reviews;
    openTool("reviews");
    inspectorRef.value?.refreshBrain();
  }catch{
    const message=tr("Couldn’t save the pin. Check the connection and retry.");
    if(complete)complete(message);else flashNotice(message);
  }
}

async function toggleReview(id: string) {
  if (!activeProject.value) return;
  const res = await fetch(`/api/reviews/${encodeURIComponent(activeProject.value.id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "toggle", id }),
  });
  if (res.ok) activeProject.value.reviews = await res.json();
}

async function deleteReview(id: string) {
  if (!activeProject.value) return;
  const res = await fetch(`/api/reviews/${encodeURIComponent(activeProject.value.id)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "delete", id }),
  });
  if (res.ok) activeProject.value.reviews = await res.json();
}

function closeSse() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  sseConnected.value = false;
}

let lastSseEventId = 0;

function connectSse() {
  if (eventSource) return;
  const params = new URLSearchParams();
  if (activeRoute.value === "project" && activeProjectId.value) {
    params.set("project", activeProjectId.value);
    if (activeProject.value?.pipeline?.runId) {
      params.set("run", activeProject.value.pipeline.runId);
    }
  }
  if (lastSseEventId > 0) params.set("after", String(lastSseEventId));
  const qs = params.toString();
  eventSource = new EventSource(qs ? `/api/events?${qs}` : "/api/events");
  eventSource.onopen = () => {
    sseConnected.value = true;
  };
  eventSource.onerror = () => {
    sseConnected.value = false;
  };
  eventSource.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (Number.isFinite(Number(msg.eventId))) {
        lastSseEventId = Math.max(lastSseEventId, Number(msg.eventId));
      }
      if (msg.type === "connected") {
        // Scoped reconnect deliberately skips sibling runs in playback.
        repairSync.value++;
        sseConnected.value = true;
        spaceSync.value++;
        if (msg.buildId) handleAppBuildChanged(String(msg.buildId));
        if (msg.serverBootId) {
          if (initialServerBootId && initialServerBootId !== msg.serverBootId && restartingForUpdate.value) {
            window.location.reload();
            return;
          }
          if (initialServerBootId && initialServerBootId !== msg.serverBootId) {
            lastSseEventId = Number(msg.eventId) || 0;
            manifestCache.clear();
            void refreshIterationPicker();
          }
          initialServerBootId = String(msg.serverBootId);
        }
      } else if (msg.type === "app_updated") {
        handleAppBuildChanged(msg.buildId ? String(msg.buildId) : null);
      } else if (msg.type === "server_restarting") {
        waitForRestartAndReload();
      } else if (msg.type === "update_progress") {
        if (msg.job) updateApplyJob.value = msg.job;
        if (msg.report) updates.value = msg.report;
        if (msg.job?.restarting) waitForRestartAndReload();
      } else if (msg.type === "updates_prefs") {
        if (updates.value) updates.value = { ...updates.value, autoUpdate: Boolean(msg.autoUpdate) };
      } else if (msg.type === "iterations_changed") {
        void refreshIterationPicker();
      } else if (msg.type === "space_changed") {
        spaceSync.value++;
      } else if (msg.type === "resync") {
        spaceSync.value++;
        manifestCache.clear();
        void fetchCatalog(true, null, true);
      } else if (msg.type === "other_runs") {
        if (msg.historyChanged) repairSync.value++;
        const curRunId = activeProject.value?.pipeline?.runId || null;
        const other = (msg.activeRuns || []).find(
          (r: { projectId: string; runId?: string | null }) =>
            r.projectId !== activeProjectId.value || (curRunId && r.runId && r.runId !== curRunId),
        );
        if (mode.value === "creation") {
          creationSession.otherActiveRun = other || null;
        }
      } else if (msg.type === "reload") {
        manifestCache.clear();
        lastReloadLabel.value = `Hot-reloaded (${msg.file || "update"}) @ ${new Date().toLocaleTimeString()}`;
        const changedIds: string[] = Array.isArray(msg.changedProjectIds) ? msg.changedProjectIds : [];
        const curRunId = activeProject.value?.pipeline?.runId || null;
        const incomingRun =
          activeProjectId.value && msg.projectRuns ? msg.projectRuns[activeProjectId.value] : null;
        if (
          activeRoute.value === "project" &&
          activeProjectId.value &&
          ((changedIds.length > 0 && !changedIds.includes(activeProjectId.value)) ||
            (curRunId && incomingRun && incomingRun !== curRunId))
        ) {
          // Unrelated project or different run on same project — show concurrent notice without touching paused counts!
          const other = (msg.activeRuns || []).find(
            (r: { projectId: string; runId?: string | null }) =>
              r.projectId !== activeProjectId.value || (curRunId && r.runId && r.runId !== curRunId),
          );
          if (other && mode.value === "creation") creationSession.otherActiveRun = other;
          return;
        }
        fetchCatalog(true, msg.liveProjectId || null);
      } else if (msg.type === "brain_updated") {
        inspectorRef.value?.refreshBrain();
        fullBrainRef.value?.refresh();
      } else if (msg.type === "studio_connected") {
        spaceSync.value++;
        void fetchStudioStatus(true);
        flashNotice(`Connected to BlueDraft Studio as @${msg.handle}`);
      } else if (msg.type === "studio_disconnected") {
        spaceSync.value++;
        studioStatus.value = { connected: false };
        flashNotice("Disconnected from BlueDraft Studio");
      }
    } catch {
      // ignore
    }
  };
}

function installWindowBridge() {
  (window as unknown as Record<string, unknown>).__BLUEDRAFT_STUDIO__ = {
    navigateTo: (r: StudioRoute) => navigateTo(r),
    openHome: () => navigateTo("home"),
    openBrain: () => navigateTo("brain"),
    openSystem: () => navigateTo("system"),
    openNewAssetModal: (v = true) => {
      newAssetModalOpen.value = v;
    },
    openOrganizeModal: (id: string) => openOrganizeById(id),
    setCamera: (p: "hero" | "front" | "side" | "back" | "top" | "bottom") =>
      stageRef.value?.setCameraPreset(p),
    setBackdrop: (b: "midnight" | "studio" | "paper" | "blueprint") => stageRef.value?.setBackdrop(b),
    setTheme: (t: "dark" | "light") => applyTheme(t),
    openSheet: (m: "move" | "section" | "explode" | "inspect" | null) =>
      stageRef.value?.openSheet(m),
    setDockMode: (m: "move" | "section" | "explode" | "inspect" | null) =>
      stageRef.value?.openSheet(m),
    toggleTimeline: (v?: boolean) => {
      if(v!==false && !showStage.value)showModel();
      stageRef.value?.toggleTimeline(v);
    },
    openCreation,
    exitCreation,
    setCreationStage: (stageId: number) => chooseStage(stageId),
    setCreationScrub: (pct: number) => onCreationScrub(pct),
    setCreationCompare: (m: import("./utils/creationSession").CreationCompareMode, split = 50) => {
      creationSession.compareMode = m;
      creationSession.splitPos = split;
    },
    focusCreationPart: (partId: string | null) => onCreationSelectPart(partId),
    selectSubassembly: (subId: string | null) => onSelectSubassembly(subId),
    openCreationDrawer: (tab: import("./utils/creationSession").CreationDrawerTab) => {
      creationSession.drawerTab = tab;
    },
    getCreationSession: () => ({ ...creationSession }),
    showModel,
    startReplay: () => runCreationReplay(),
    stopReplay: () => stageRef.value?.stopReplay(),
    setCompare: (v: boolean) => {
      compareConcept.value = v;
    },
    toggleDrawer: (open?: boolean, mode: "catalog" | "parts" = "catalog") => {
      if (open === false) drawerOpen.value = false;
      else openDrawer(mode);
    },
    toggleInspector: (open?: boolean) => {
      inspectorOpen.value = open !== undefined ? open : !inspectorOpen.value;
    },
    setJoint: (id: string, val: number) => stageRef.value?.setJointValue(id, val),
    resetJoints: () => stageRef.value?.resetAllJoints(),
    togglePlayDemo: () => stageRef.value?.togglePlayDemo(),
    playSequence: (id: string) => stageRef.value?.playSequenceById(id),
    setShowHotspots: (v: boolean) => stageRef.value?.setShowHotspots(v),
    hoverJoint: (id: string | null) => stageRef.value?.hoverJointById(id),
    tapJoint: (id: string) => stageRef.value?.tapJointById(id),
    focusDisplay: (id: string) => stageRef.value?.focusDisplayById(id),
    exitScreenFocus: () => stageRef.value?.exitScreenFocus(),
    capturePhoto: () => stageRef.value?.captureCameraPhoto(),
    toggleGallery: () => stageRef.value?.togglePhotoGallery(),
    touchViewfinderAt: (u: number, v: number) => stageRef.value?.touchViewfinderAt(u, v),
    exportDisplaySnapshots: () => stageRef.value?.exportDisplaySnapshots() || [],
    setSoundEnabled: (v: boolean) => stageRef.value?.setSoundEnabled(v),
    setSection: (ax: "off" | "z" | "x" | "y", pos: number, scope: "shells" | "all" = "shells") =>
      stageRef.value?.setSectionCut(ax, pos, scope),
    setExplode: (ratio: number) => stageRef.value?.setExplodeRatio(ratio),
    getSimState: () => stageRef.value?.getSimState() || null,
    setSimVar: (id: string, val: boolean | number | string) =>
      stageRef.value?.setSimVar(id, val) || false,
    setTab: (tab: InspectorTab | 'details') => openTool(tab),
    setBrainView: (v: "truths" | "graph" | "brief") => {
      if(activeRoute.value==="project"){
        openTool("brain");
        nextTick(()=>inspectorRef.value?.setBrainView(v));
      }
      fullBrainRef.value?.setSubView(v);
    },
    setLeftMode: (m: "parts" | "catalog") => openDrawer(m),
    selectProject: (id: string) => onManualProjectSwitch(id),
    openSetupModal: (v: boolean) => {
      setupModalOpen.value = v;
    },
    openBlueprintLightbox: () => openActiveBlueprintLightbox(),
    closeLightbox: () => {
      lightboxItems.value = [];
    },
    setDiffView: (id: string) => workspaceRef.value?.setDiffView(id),
    setMobilePane: (p: "stage" | "tree" | "inspector") => {
      if (p === "stage") {
        drawerOpen.value = false;
        inspectorOpen.value = false;
      } else if (p === "tree") {
        openDrawer("catalog");
      } else {
        drawerOpen.value = false;
        inspectorOpen.value = true;
      }
    },
  };
}

function scheduleIdleSiblingPrefetch() {
  const eligible = () => activeRoute.value === "project" && !sequenceOpen.value && !isMobileViewport.value;
  if (!eligible()) return;
  if (prefetchTimer) clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(async () => {
    if (!eligible()) return;
    const activeCat = activeProject.value?.category || "";
    const others = library.value
      .filter((p) => !p.archived && p.id !== activeProjectId.value)
      .sort((a, b) => Number(b.category === activeCat) - Number(a.category === activeCat))
      .slice(0, 3);
    const glbUrls: string[] = [];
    for (const p of others) {
      let m = manifestCache.get(p.id) || null;
      if (!m) {
        try {
          const r = await fetch(`/api/project/${encodeURIComponent(p.id)}`);
          if (r.ok) {
            m = (await r.json()) as ProjectManifest;
            manifestCache.set(p.id, m);
          }
        } catch {
          continue;
        }
      }
      const top = m?.glbs?.[0];
      if (top) {
        glbUrls.push(buildWebGlbUrl(top.url, top.mtimeMs || Date.now()));
      }
    }
    if (glbUrls.length > 0 && eligible()) {
      stageRef.value?.prefetchGlbUrls(glbUrls);
    }
  }, 2400);
}

function hydrateFromServerBoot(): "hydrated" | "deferred" | "none" {
  const boot = (window as unknown as {
    __BD_BOOT__?: {
      catalog?: CatalogResponse;
      deferredCatalog?: boolean;
      initialProject?: ProjectManifest | null;
      preloadGlbUrl?: string | null;
    };
  }).__BD_BOOT__;
  if (boot?.deferredCatalog && !boot.catalog) {
    const parsed = parseLocationRoute();
    activeRoute.value = parsed.route;
    return "deferred";
  }
  if (!boot?.catalog) return "none";
  readCatalog(boot.catalog);

  const parsed = parseLocationRoute();
  activeRoute.value = parsed.route;

  const initProj = boot.initialProject || null;
  if (parsed.route === "project" && initProj) {
    manifestCache.set(initProj.id, initProj);
    activeProjectId.value = initProj.id;
    activeProject.value = initProj;
    rememberModel(initProj.id);
    const initExplicitModel = new URLSearchParams(location.search).get("view") === "model";
    if(hasCreationLocation()) openCreation();
    else if (filmRequested()) void openRequestedFilm();
    else if (sceneRequested()) void nextTick(openScene);
    else if(new URLSearchParams(location.search).get("view")==="review")openTool("diffs");
    else if(new URLSearchParams(location.search).get("view")==="blueprint")openTool("blueprint");
    else if (!initExplicitModel && !initProj.glbs?.length && (initProj.pipeline?.active||/^(failed|error|blocked)$/i.test(initProj.pipeline?.status||""))) openCreation();
    const bestGlb = selectedFile(initProj.glbs,location.search) || primaryBuildAsset(initProj) || null;
    if (bestGlb) {
      activeGlbMtime.value = bestGlb.mtimeMs || Date.now();
      activeGlbUrl.value = (bestGlb === initProj.glbs[0] && boot.preloadGlbUrl) || buildWebGlbUrl(bestGlb.url, activeGlbMtime.value);
    }
  } else if (parsed.route === "project" && parsed.projectId) {
    const matched = resolveProjectId(parsed.projectId);
    if (matched) selectProject(matched, false);
    else modelMissing(parsed.projectId);
  }
  return "hydrated";
}

function nativeMenuAction(event:Event) {
  if (document.querySelector("dialog[open],.modal-backdrop") || directing.value || film.value || portableOpen.value || editorialOpen.value) return;
  const action=(event as CustomEvent).detail;
  if(action==="settings")navigateTo("system");
  if(action==="open")archivePicker.value?.click();
  if(action==="new"){
    if(activeRoute.value!=="home"){drawerOpen.value=false;activeRoute.value="home"}
    setQuick(true);
    void nextTick(()=>document.querySelector<HTMLTextAreaElement>(".quick-create textarea")?.focus());
  }
  if(action==="export"){
    if(activeRoute.value==="project" && activeProject.value) openShareDesk();
    else flashNotice(tr("Open a model to export it."));
  }
}
onMounted(() => {
  window.addEventListener("bd-menu",nativeMenuAction);
  window.addEventListener("keydown",handleShellKey,true);
  applyTheme(theme.value);
  window.addEventListener("resize", onWindowResize);
  window.addEventListener("popstate", onPopState);
  window.addEventListener("pagehide", closeSse);
  window.addEventListener("beforeunload", closeSse);
  installWindowBridge();
  const bootState = hydrateFromServerBoot();
  if (bootState === "hydrated") {
    setTimeout(() => connectSse(), 150);
    if (activeRoute.value === "project") scheduleIdleSiblingPrefetch();
  } else if (bootState === "deferred") {
    // Let the deep-linked hub view (e.g. /?section=capture) paint before hydrating the full catalog.
    setTimeout(() => {
      fetchCatalog(false).finally(() => {
        connectSse();
      });
    }, 180);
  } else {
    fetchCatalog(false).finally(() => {
      connectSse();
      if (activeRoute.value === "project") scheduleIdleSiblingPrefetch();
    });
  }
  setTimeout(() => fetchDoctor(false), 600);
  setTimeout(() => void fetchUpdates(false), 900);
  if (activeRoute.value === "project") {
    void fetchStudioStatus(true);
  } else {
    setTimeout(() => void fetchStudioStatus(true), 1200);
  }
  checkDeepLinkImport();
  const initialEditorial = new URLSearchParams(location.search).get("editorial");
  if (initialEditorial !== null) {
    openEditorial(initialEditorial && initialEditorial !== "1" && initialEditorial !== "true" ? initialEditorial : null);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("bd-menu",nativeMenuAction);
  window.removeEventListener("keydown",handleShellKey,true);
  window.removeEventListener("resize", onWindowResize);
  window.removeEventListener("popstate", onPopState);
  window.removeEventListener("pagehide", closeSse);
  window.removeEventListener("beforeunload", closeSse);
  closeSse();
  if (noticeTimer) clearTimeout(noticeTimer);
  if (prefetchTimer) clearTimeout(prefetchTimer);
});
</script>

<style scoped>
.return-sequence { position:absolute; left:12px; top:12px; z-index:45; }
</style>
<style>
/* The workbench keeps its controls in place across modes. Only the film surround changes. */
.studio-shell:has(.arrange-overlay) .model-launch{display:none!important}
.studio-shell.screening .app-bar.project-bar{
  --bg-panel:#131821;--bg-root:#10151e;--bg-hover:#222b39;--border:#ffffff22;
  --text-main:#fafcff;--text-muted:#acb9ce;--cyan:#9ad8ff;--cyan-soft:#204576;
  background:#12161e;color:#f0f6ff;border-bottom:1px solid #ffffff14;box-shadow:none
}
.screening .project-bar :is(.wordmark,.quick-switch,.app-actions>.btn,.app-actions>.icon-action,.iteration-picker button,.mode-switch button:not(.btn)){
 color:#c6d0df;background:transparent;border-color:transparent;box-shadow:none
}
.screening .project-bar .quick-switch,.screening .project-bar .wordmark{color:#fff}
.screening .project-bar .app-actions>.btn{border-color:#ffffff21}
.screening .project-bar .mode-switch button:not(.btn).chosen{background:#253144;color:#f1f9ff;border-radius:10px;box-shadow:0 1px 0 #ffffff21 inset}
.screening .project-bar .mode-switch button:not(.btn).chosen svg{color:#77caff}
.screening .project-bar .mode-switch button:not(.btn).chosen::after{display:none}
.screening .project-bar .app-actions kbd{color:#afbdd5;background:#1c222e;border:1px solid #ffffff26}
.screening .project-bar :is(.wordmark,.quick-switch,.app-actions>.btn,.app-actions>.icon-action,.mode-switch button:not(.btn)):hover{color:white;background:#283446}
.screening .project-bar .mode-switch{padding-block:6px}
@media (min-width:1150px){
 .screening .app-bar.project-bar .mode-switch button:not(.btn){padding-inline:11px}
}
.screening .project-bar .screening-panel[aria-expanded=true]{color:#7cd0ff;background:#253144}
@media (max-width:650px){
 .screening .project-bar .app-actions{gap:1px}
 .screening .project-bar .app-actions>.icon-action{min-width:37px}
 .screening .project-bar .mode-switch{padding:2px 6px 6px}
 .screening .project-bar .mode-switch button:not(.btn){min-height:43px}
}
</style>
