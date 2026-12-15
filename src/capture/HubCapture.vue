<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onBeforeUnmount, ref } from "vue";
import { tr } from "../i18n";
import Icon from "../components/StudioIcon.vue";
import CaptureGuide from "./CaptureGuide.vue";
import { inferredShape, requestCapture, submitCapture, validId, recentCaptures, rememberCapture, type RecentCapture, type Capture } from "./captureTypes";
import { photoTypes, type CapturePayload, type CaptureKind } from "./captureQuality";
const PhotoStage = defineAsyncComponent(() => import("./PhotoStage.vue"));
const SurveyStage = defineAsyncComponent(() => import("./SurveyStage.vue"));
const cards = [
  {
    kind: "room",
    icon: "home",
    label: "Room",
    hint: "One wide photo",
    text: "Add a close-up to find and place a separate object.",
  },
  {
    kind: "object",
    icon: "cube",
    label: "Object",
    hint: "Front and optional side",
    text: "Keep the outline clear and the camera level.",
  },
  {
    kind: "object-video",
    icon: "orbit",
    label: "Object video",
    hint: "One object, multiple angles",
    text: "Film a slow arc around a single object. Keep its full outline in view.",
  },
  {
    kind: "video",
    icon: "film",
    label: "Walkthrough",
    hint: "One moving shot",
    text: "Step sideways as you film. Keep nearby features in view.",
  },
] as const;
const historyList = ref<RecentCapture[]>([]),
  current = ref<Capture>();
const progress = ref(""),
  error = ref(""),
  working = ref(false),
  loading = ref(false);
const initial = ref<CaptureKind>("room"),
  guide = ref(false),
  size = ref<number | string>(""),
  thickness = ref(1);
const newProfile = ref<File>();
const view = ref<"object" | "room" | "survey">("room");
const detailVisible = ref(true);
const photo = computed(() => current.value?.photo),
  objectVideo = computed(() => current.value?.objectVideo),
  video = computed(() => current.value?.video);
const viewTimeline = computed(() => {
  const scan = objectVideo.value;
  if (!scan?.frames_decoded || scan.frames_decoded < 2) return;
  const last = scan.frames_decoded - 1;
  const frames = [...scan.frames].sort((a,b) => a-b);
  if (!frames.length || frames[0] < 0 || frames[frames.length-1] > last) return;
  const percent = (i:number) => Math.round(100 * i / last);
  return {
    start: percent(frames[0]), end: percent(frames[frames.length-1]),
    marks: frames.map(i => 100 * i / last),
  };
});
const nextView = computed(() => {
  const turntable = objectVideo.value?.mode === "turntable";
  switch (objectVideo.value?.next_view) {
    case "higher_angle":
      return turntable
        ? "Set the camera higher and aim down. Hold it still as the object turns to show the top and sides."
        : "Walk a higher arc, aiming down. Keep the top and sides visible through the turn.";
    case "opposite_side":
      return turntable
        ? "Keep the camera still and turn the object farther until the opposite side comes into view."
        : "Walk farther around the object until you see the opposite side. Keep the full outline in frame.";
    case "underside":
      return turntable
        ? "Set the camera lower to see beneath the edges. Keep it still as the object turns."
        : "Try a lower viewpoint to see beneath the edges. Keep the object still and the sides in view.";
  }
});
const base = computed(() => "/api/capture/" + current.value?.id);
const downloads = computed(() => {
  const f: string[] = ["scene.json"];
  if (objectVideo.value || photo.value?.object) f.push("object.glb");
  if (photo.value?.room) f.push("room.glb", "scene.glb");
  if (video.value) {
    if (video.value.mesh) f.push("survey.glb");
    f.push("video.glb");
    if (video.value.combined) f.push("combined.glb");
    if (video.value.blueprint) f.push("scene.bp.toml");
    f.push("video.json");
  }
  if (photo.value) f.push("photo.json");
  return f;
});
const number = (x: number) => x.toLocaleString();
const percent = (x: number) => x > 0 && x < 0.01 ? "<1%" : x > 0.99 && x < 1 ? ">99%" : Math.round(x * 100) + "%";
const title = (s: string) => cards.find((c) => c.kind === s)?.label || "Capture";
const when = (n: number) =>
  new Date(n).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const source = computed(() => {
  if (view.value === "object") return current.value?.kind === "object" ? "source/primary" : "source/detail";
  return video.value ? "reference.png" : "source/primary";
});
const elapsed = computed(() => ((current.value?.elapsedMs || 0) / 1000).toFixed(1));
function start(kind: CaptureKind) {
  if (working.value) return;
  initial.value = kind;
  guide.value = true;
  error.value = "";
}
function path(id: string) {
  const url = new URL(location.href);
  url.hash = id ? "capture-" + id : "";
  if (url.href !== location.href) window.history.pushState(null, "", url);
}
let serial = 0;
function show(model: Capture, link: boolean) {
  newProfile.value = undefined;
  current.value = model;
  detailVisible.value = true;
  view.value = model.video ? "survey" : model.photo?.room ? "room" : "object";
  size.value = model.photo?.width_mm ?? "";
  thickness.value = model.photo?.thickness || 1;
  historyList.value = rememberCapture(model,historyList.value);
  if (link) path(model.id);
}
async function select(id = "", link = true) {
  if (working.value) return;
  const job = ++serial;
  error.value = "";
  loading.value = false;
  if (!validId(id)) {
    current.value = undefined;
    if (link) path("");
    return;
  }
  loading.value = true;
  try {
    const c = await requestCapture("/" + id);
    if (job === serial) show(c, link);
  } catch (e) {
    if (job === serial) error.value = (e as Error).message;
  } finally {
    if (job === serial) loading.value = false;
  }
}
function fromUrl() {
  const id = location.hash.match(/^#capture-([0-9a-f]{32})$/)?.[1];
  if (id !== current.value?.id) void select(id, false);
}
onMounted(() => {
  historyList.value = recentCaptures();
  fromUrl();
  window.addEventListener("popstate", fromUrl);
  window.addEventListener("hashchange", fromUrl);
});
onBeforeUnmount(() => {
  serial++;
  window.removeEventListener("popstate", fromUrl);
  window.removeEventListener("hashchange", fromUrl);
});
async function submit(p?: CapturePayload) {
  if (working.value || (!p && !current.value)) return;
  const job = ++serial;
  working.value = true;
  loading.value = false;
  error.value = "";
  const kind = p?.kind || current.value?.kind;
  progress.value = tr(
    kind === "object-video"
      ? "Tracking the object and combining views locally…"
      : kind === "video"
      ? "Tracking the camera and fitting surfaces locally…"
      : "Estimating shape and projecting the source image locally…",
  );
  try {
    const patch = JSON.stringify({
      thickness: thickness.value,
      ...(size.value ? { widthMm: Number(size.value) } : {}),
    });
    let body: FormData | undefined;
    if (!p && newProfile.value) {
      body = new FormData();
      body.set("options", patch);
      body.set("side", newProfile.value);
    }
    const model = p
      ? await requestCapture("", { method: "POST", body: submitCapture(p) })
      : await requestCapture("/" + current.value!.id + "/rebuild", {
          method: "POST",
          headers: body ? undefined : { "Content-Type": "application/json" },
          body: body || patch,
        });
    if (serial !== job) return;
    guide.value = false;
    show(model, true);
  } catch (e) {
    if (job === serial) error.value = (e as Error).message;
  } finally {
    if (serial === job) working.value = false;
  }
}
</script>
<template>
  <div class="capture-workspace">
    <div class="cap-bar">
      <button v-if="current" class="back" @click="select()" :disabled="working">
        <Icon name="arrow-left" />{{ tr("Captures") }}
      </button>
      <span class="private"><Icon name="shield" :size="15" />{{ tr("Local only") }}</span>
      <span v-if="current" class="timing">{{ elapsed }} s · {{ when(current.created) }}</span>
      <button v-if="current" class="cap-primary" @click="start(current.kind)" :disabled="working">
        <Icon name="plus" />{{ tr("New capture") }}
      </button>
    </div>
    <p role="alert" class="problem" v-if="error && !guide">{{ error }}</p>
    <div v-if="loading" class="wait">{{ tr("Opening capture…") }}</div>
    <template v-else-if="!current">
      <div class="lead">
        <div>
          <div class="eyebrow">{{ tr("Spatial capture") }}</div>
          <h2>{{ tr("Bring objects and spaces into 3D") }}</h2>
          <p>
            {{
              tr(
                "Start with a photo or a short video. Inspect the shape, adjust the fit, then open your model in Scenes.",
              )
            }}
          </p>
        </div>
        <svg viewBox="0 0 280 170" aria-hidden="true">
          <defs>
            <pattern id="cap-dot" patternUnits="userSpaceOnUse" width="6" height="6">
              <circle cx="3" cy="3" r="1" fill="#a3e3d4" />
            </pattern>
            <linearGradient id="cap-surface" x2="0.8" y2="1">
              <stop stop-color="#5aada5" stop-opacity=".55" />
              <stop offset="1" stop-color="#69b5c5" stop-opacity=".04" />
            </linearGradient>
          </defs>
          <g fill="url(#cap-surface)" stroke="#71bcb7" stroke-width="1.2" stroke-linejoin="round">
            <path d="M42 101V49L131 14L232 52V109L143 152Z" />
            <path d="M42 101L131 63L232 109M131 14V63" fill="none" />
            <path d="M118 87V57L154 42L189 55V88L154 105Z M118 57L154 71L189 55M154 71V105" />
            <path d="M82 96V76L104 68L124 76V96L104 106Z M82 76L104 85L124 76M104 85V106" />
            <path fill="url(#cap-dot)" stroke="none" d="M42 49L131 14L131 63L42 101ZM154 42L189 55V88L154 105Z" />
          </g>
          <g stroke="#f9c57b" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M34 53V31H56M223 31H245V53M34 107V129H56M223 129H245V107" />
          </g>
        </svg>
      </div>
      <div class="starts">
        <button class="start" v-for="c in cards" :key="c.kind" @click="start(c.kind)" :data-kind="c.kind">
          <Icon :name="c.icon" :size="25" />
          <strong>{{ tr(c.label) }}<Icon name="arrow-right" /></strong>
          <small>{{ tr(c.hint) }}</small
          ><span>{{ tr(c.text) }}</span>
        </button>
      </div>
      <p class="privacy">
        {{
          tr(
            "Your images and video stay on this Companion server. Captures are kept out of shared projects. Hidden geometry and distances are estimates.",
          )
        }}
      </p>
    </template>
    <template v-else>
      <div v-if="!objectVideo" role="group" class="modes" aria-label="Capture views">
        <button v-if="video" :aria-pressed="view === 'survey'" @click="view = 'survey'">
          <Icon name="route" />{{ tr("Survey") }}
        </button>
        <button v-if="photo?.room" :aria-pressed="view === 'room'" @click="view = 'room'">
          <Icon name="home" />{{ tr(video ? "Reference" : "Room") }}
        </button>
        <button v-if="photo?.object" :aria-pressed="view === 'object'" @click="view = 'object'">
          <Icon name="cube" />{{ tr("Object") }}
        </button>
      </div>
      <div class="cap-review">
        <SurveyStage
          v-if="video && view === 'survey'"
          :key="base"
          :base="base"
          :primary-frame="video.primaryFrame"
          :combined="video.combined"
          :track="video.track"
          :mesh="!!video.mesh"
          :detail="detailVisible"
        />
        <PhotoStage v-else-if="objectVideo" :key="base" :base="base" mode="object-video"
          :preview-direction="objectVideo.preview_direction" :suggested-direction="objectVideo.suggested_direction" />
        <PhotoStage
          v-else-if="photo && view !== 'survey'"
          :key="base + view"
          :base="base"
          :mode="view"
          :thickness="thickness"
          :photo="photo"
          :source="source"
        />
        <article>
          <div class="eyebrow">{{ tr("Evidence") }}</div>
          <template v-if="objectVideo">
            <h3>{{ tr("Object video") }}</h3>
            <div class="stat">{{ tr("Motion") }}<b>{{ tr(objectVideo.mode === "orbit" ? "Camera orbit" : objectVideo.mode === "turntable" ? "Turntable" : "Uncertain") }}</b></div>
            <div class="stat">{{ tr("Views used") }}<b>{{ objectVideo.frames.length }}</b></div>
            <div v-if="viewTimeline" class="view-times">
              <div class="time-track" aria-hidden="true">
                <span v-for="(offset, index) in viewTimeline.marks" :key="index" :style="{ left: offset + '%' }" />
              </div>
              <div class="time-caption"><span>{{ tr("First to last selected view") }}</span>
                <b>{{ viewTimeline.start }}–{{ viewTimeline.end }}%</b>
              </div>
            </div>
            <p v-if="objectVideo.alignment_warning" class="pose-warning" role="status">
              <strong>{{ tr("Partial camera alignment") }}</strong>
              {{ tr("Some views disagreed. Treat the shape as provisional. Try a slower, continuous move with more overlap and visible detail around the object.") }}
            </p>
            <div class="stat" v-if="objectVideo.span_deg !== undefined">{{ tr("View separation") }}<b>≈{{ Math.round(objectVideo.span_deg) }}°</b></div>
            <div class="stat" v-if="objectVideo.solved_frames !== undefined && objectVideo.frames_decoded">{{ tr("Solved poses") }}<b>{{ objectVideo.solved_frames }} / {{ objectVideo.frames_decoded }}</b></div>
            <div class="stat" v-if="objectVideo.recovered_frames">{{ tr("Recovered on retry") }}<b>{{ objectVideo.recovered_frames }}</b></div>
            <div class="stat">{{ tr("Triangles") }}<b>{{ number(objectVideo.triangles) }}</b></div>
            <div class="stat">{{ tr("Scale") }}<b>{{ tr("Relative") }}</b></div>
            <div class="stat">{{ tr("Photo coverage") }}<b>{{ percent(objectVideo.coverage) }}</b></div>
            <meter class="coverage" min="0" max="1" :value="objectVideo.coverage" :aria-label="tr('Photo coverage')"></meter>
            <div v-if="objectVideo.depth_coverage !== undefined" class="stat">{{ tr("Depth coverage") }}<b>{{ percent(objectVideo.depth_coverage) }}</b></div>
            <p>{{ tr("Grey areas lack a photo sample. Depth coverage counts surface area supported by matching views. Scale remains relative.") }}</p>
            <p v-if="objectVideo.radial_exterior" class="profile-note">{{ tr(objectVideo.inferred_recess
              ? "Round profile fitted. Tracked points suggest a recess. Its walls and thickness are inferred."
              : "Round profile fitted. Both ends are estimated. The interior remains unknown.") }}</p>
            <div v-if="nextView" class="next-view">
              <strong><Icon name="orbit" :size="16" />{{ tr("Next clip") }}</strong>
              <p>{{ tr(nextView) }}</p>
              <p v-if="objectVideo.suggested_direction">{{ tr("Preview the suggested angle on the model. Include the original views in your new clip.") }}</p>
            </div>
            <p v-else-if="objectVideo.mode === 'uncertain' || objectVideo.coverage < 1">
              {{ tr("Inspect the back and underside. For more coverage, include the far side and vary the camera height.") }}
            </p>
          </template>
          <template v-else-if="video && view === 'survey'">
            <template v-if="video.mesh">
              <h3>{{ tr("Partial survey") }}</h3>
              <div class="stat">{{ tr("Views used") }}<b>{{ video.mesh.keyframes.length }}</b></div>
              <div class="stat">{{ tr("Triangles") }}<b>{{ number(video.mesh.triangles) }}</b></div>
              <p>{{ tr("Depth is estimated from overlapping views. Gaps mark missing support. The texture includes the original lighting.") }}</p>
              <a class="survey-file" :href="base + '/survey.glb'" download="survey.glb">
                <Icon name="download" :size="15" />{{ tr("Download mesh") }}
              </a>
            </template>
            <p v-else-if="video.meshRefusal" class="warn">
              {{ tr("Too little agreement for a textured mesh. Try a slower sideways walk with more overlap.") }}
            </p>
            <p v-else-if="current.depth === 'failed'" class="warn">
              {{ tr("Depth processing failed. Only the camera path and tracked points are available. Retry to build the mesh.") }}
            </p>
            <h3>{{ tr("Camera path") }}</h3>
            <div class="stat">
              {{ tr("Tracked or anchored")
              }}<b
                >{{
                  video.metrics.frames_decoded - video.metrics.frames_interpolated - (video.fallbackCount || 0)
                }}
                / {{ video.metrics.frames_decoded }}</b
              >
            </div>
            <div v-if="video.fallbackCount" class="stat">
              {{ tr("Estimated motion") }}<b>{{ video.fallbackCount }}</b>
            </div>
            <div class="stat">
              {{ tr("Interpolated") }}<b>{{ video.metrics.frames_interpolated }}</b>
            </div>
            <div class="stat">
              {{ tr("Triangulated points") }}<b>{{ number(video.metrics.total_points) }}</b>
            </div>
            <label v-if="video.estimatedPoints" class="toggle-detail"
              ><input type="checkbox" v-model="detailVisible" />{{ tr("Estimated detail") }}
              <b>{{ number(video.estimatedPoints) }}</b></label
            >
            <div class="stat">
              {{ tr("Planes") }}<b>{{ video.metrics.surfaces_count }}</b>
            </div>
            <p>
              {{
                tr("The path uses relative scale. Translucent surfaces are estimates. Fast turns can cause drift.")
              }}
            </p>
            <p v-if="video.estimatedPoints">
              {{ tr("Detail uses depth and color agreement across different viewpoints.") }}
            </p>
            <p v-if="!video.combined">{{ tr("No reliable depth alignment. The reference opens separately.") }}</p>
            <p v-if="photo?.alignment">
              {{ tr("Reference depth agreed within 20% at") }} {{ photo.alignment.support }}
              {{ tr("samples. Median relative error") }}
              {{ (photo.alignment.median_relative_error * 100).toFixed(1) }}%.
            </p>
          </template>
          <template v-else-if="view === 'room' && photo?.room">
            <h3>{{ tr(photo.room.type === "flat_reference" ? "Flat reference" : "Visible surfaces") }}</h3>
            <div class="stat">
              {{ tr("Depth") }}<b>{{ tr(photo.room.type === "flat_reference" ? "Unavailable" : "Estimated") }}</b>
            </div>
            <div v-if="photo.match" class="stat">
              {{ tr("Placement")
              }}<b>{{ tr(photo.match.automatic ? "Matched" : photo.match.accepted ? "Manual" : "Unplaced") }}</b>
            </div>
            <div class="stat">
              {{ tr("Scale") }}<b>{{ tr(photo.scale === "relative" ? "Relative" : "Width anchor") }}</b>
            </div>
            <p>{{ tr("Only the visible side is reconstructed. Use small camera movements to inspect depth.") }}</p>
            <p v-if="photo.match?.automatic">
              {{
                tr(
                  "The detail was matched in the wide view. Hidden pixels were filled from the surrounding image.",
                )
              }}
            </p>
            <p v-else-if="photo.match && !photo.match.accepted">
              {{ tr("No unambiguous match. Choose Place object to position it yourself.") }}
            </p>
          </template>
          <template v-else-if="photo?.object">
            <h3>{{ tr("Object shape") }}</h3>
            <div class="stat">
              {{ tr("Triangles") }}<b>{{ number(photo.object.triangles) }}</b>
            </div>
            <div class="stat">
              {{ tr("Front") }}<b>{{ tr("Photo") }}</b>
            </div>
            <div class="stat">
              {{ tr("Profile") }}<b>{{ tr(photo.object.side_profile ? "Side view" : (inferredShape(photo.object) ?? "Estimated")) }}</b>
            </div>
            <template v-if="photo.object.fit">
              <div class="stat">
                {{ tr("Depth / width")
                }}<b
                  >{{ ((photo.object.fit.depth_width_ratio * thickness) / (photo.thickness || 1)).toFixed(2) }}×</b
                >
              </div>
              <div class="stat">
                {{ tr("Outline")
                }}<b>{{ tr(photo.object.fit.segmentation === "alpha" ? "Transparency" : "Photo") }}</b>
              </div>
              <p v-if="photo.object.fit.openings?.count">
                {{ tr("Possible openings found. Turn the model to check that printed details stayed solid.") }}
              </p>
              <p v-if="['rejected', 'unusable'].includes(photo.object.fit.profile)" class="warn">
                {{ tr("The side view did not align. Only the front photo was used.") }}
              </p>
            </template>
            <p>
              {{
                tr(
                  photo.object.side_profile
                    ? "The side photo constrains depth. Hidden surfaces and materials are estimated."
                    : photo.object.fit?.depth_support === "flat_outline"
                      ? "A thin plate and a deep box can have the same outline. Add a right-side photo to check the depth."
                      : photo.object.fit?.depth_support === "conflicting_estimates"
                        ? "Depth estimates disagree. Add a right-side photo or adjust thickness below."
                        : "The back and thickness are inferred. Add a right-side photo to constrain the profile.",
                )
              }}
            </p>
          </template>
          <p class="warn" v-if="!objectVideo && current.depth !== 'local' && view !== 'survey'">
            {{ tr("Local depth model unavailable. Using the silhouette or a flat reference.") }}
          </p>
          <form v-if="photo?.object && view !== 'survey'" @submit.prevent="submit()">
            <h4>{{ tr("New version") }}</h4>
            <label v-if="view === 'object'" class="profile-picker">
              <span>{{
                tr(newProfile ? "Side photo" : photo.object.side_profile ? "Replace side photo" : "Add side photo")
              }}</span>
              <input
                :accept="photoTypes"
                type="file"
                :disabled="working"
                @change="newProfile = ($event.target as HTMLInputElement).files?.[0]"
              />
              <b>{{ newProfile?.name || tr("Choose") }}</b>
            </label>
            <small v-if="view === 'object' && newProfile">{{
              tr("Use the right side with the front facing left. Your original will stay available.")
            }}</small>
            <label
              >{{ tr("Known width · mm")
              }}<input
                type="number"
                min="1"
                max="100000"
                step="any"
                v-model="size"
                placeholder="—"
                :required="!!photo.width_mm"
            /></label>
            <label
              >{{ tr("Thickness") }}<b>{{ thickness.toFixed(2) }}×</b></label
            >
            <input type="range" min=".2" max="3" step=".05" v-model.number="thickness" aria-label="Thickness" />
            <button :disabled="working" type="submit">
              <Icon name="refresh" />{{ tr(working ? "Rebuilding…" : "Rebuild a copy") }}
            </button>
          </form>
          <details>
            <summary>{{ tr("Original outputs") }}</summary>
            <a v-for="name in downloads" :key="name" :href="base + '/' + name" :download="name"
              >{{ name }}<Icon name="download" :size="14"
            /></a>
          </details>
        </article>
      </div>
    </template>
    <template v-if="!current && !loading && historyList.length">
      <h3>{{ tr("On this browser") }}</h3>
      <div class="history">
        <button v-for="e in historyList" :key="e.id" @click="select(e.id)">
          <Icon v-if="e.kind === 'object-video'" class="history-orbit" name="orbit" :size="28" />
          <img
            v-else-if="e.reference || e.kind !== 'video'"
            :src="'/api/capture/' + e.id + '/' + (e.kind === 'video' ? 'reference.png' : 'source/primary')"
            loading="lazy"
            alt=""
          />
          <b>{{ tr(title(e.kind)) }}</b
          ><small>{{ when(e.created) }}</small>
        </button>
      </div>
    </template>
    <CaptureGuide
      v-if="guide"
      :initial-kind="initial"
      :busy="working"
      :progress="progress"
      :error="error"
      @close="
        guide = false;
        error = '';
      "
      @submit="submit"
    />
  </div>
</template>
<style scoped>
.survey-file {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  color: var(--accent, #85e4cd);
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 12px;
  min-height: 34px;
}
.profile-picker {
  position: relative;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
.profile-picker input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.profile-picker:focus-within {
  outline: 2px solid currentColor;
}
.profile-picker b {
  overflow: hidden;
  max-width: 44%;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid #8886;
  padding: 5px 9px;
  border-radius: 7px;
}

.capture-workspace {
  --ink: #edf3f1;
  --hint: #a6b7bd;
  --warm: #f3c384;
  --line: #334047;
  --cool: #81d8c6;
  color: var(--ink);
  min-width: 0;
  max-width: 1500px;
  margin: auto;
  padding: 0 0 30px;
  container: capture/inline-size;
}
button,
.cap-bar,
.private,
.modes,
.stat,
article label,
article a {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cap-bar {
  margin: 0 0 16px;
  flex-wrap: wrap;
}
.private {
  color: var(--cool);
  font-weight: 600;
  font-size: 12px;
  margin-right: auto;
}
.timing {
  color: var(--hint);
  font-size: 12px;
}
button {
  border: 1px solid var(--line);
  color: var(--ink);
  background: #1b242b;
  min-height: 40px;
  cursor: pointer;
  font: inherit;
  font-weight: 600;
  font-size: 13px;
  padding: 8px 13px;
  border-radius: 11px;
  justify-content: center;
}
button:hover {
  border-color: var(--cool);
}
button:disabled {
  opacity: 0.6;
  cursor: wait;
}
.cap-primary {
  background: var(--warm);
  color: #16191b;
}
.problem,
.warn {
  color: #ffbb94;
  font-size: 13px;
}
.wait {
  padding: 10% 0;
  text-align: center;
}
.lead {
  background: linear-gradient(115deg, #132027, #203f43);
  border: 1px solid #395256;
  border-radius: 18px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 26px 5%;
}
.lead svg {
  flex: 0 0 33%;
  max-width: 310px;
}
.eyebrow,
.starts small {
  color: var(--cool);
  font-weight: 650;
  letter-spacing: 0.1em;
  font-size: 11px;
  text-transform: uppercase;
}
h2,
h3,
h4,
p {
  margin: 0;
  font: inherit;
}
h2 {
  font-size: clamp(26px, 3.6cqw, 49px);
  font-weight: 630;
  letter-spacing: -0.037em;
  line-height: 1.12;
  margin: 12px 0;
}
h3 {
  font-size: 19px;
  letter-spacing: -0.02em;
  font-weight: 620;
  margin: 8px 0 15px;
}
h4 {
  font-weight: 620;
  margin: 0 0 10px;
  font-size: 14px;
}
p {
  color: var(--hint);
  line-height: 1.55;
  font-size: 13px;
  margin: 10px 0;
}
.lead p {
  font-size: 15px;
  max-width: 50ch;
  color: #becece;
}
.starts,
.history,
.cap-review {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-top: 16px;
}
.starts {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.coverage {
  width: 100%;
  accent-color: #58cdb4;
}
.next-view {
  border-left: 2px solid var(--warm);
  padding-left: 12px;
}
.next-view strong {
  color: var(--warm);
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 7px;
}
.next-view p { margin: 6px 0 0; }
.view-times { margin: 3px 0 10px; }
.time-track { position: relative; margin: 0 2px; height: 11px; }
.time-track::before {
  content: ""; position: absolute; inset: 4px 0;
  background: var(--line); border-radius: 2px;
}
.time-track span {
  position: absolute; width: 3px; border-radius: 2px; top: 0; bottom: 0;
  transform: translateX(-50%); background: #7edbc6;
}
.time-caption {
  display: flex; gap: 8px; justify-content: space-between; font-size: 12px;
  margin-top: 4px; font-variant-numeric: tabular-nums;
}
.time-caption b { white-space: nowrap; }
.pose-warning {
  padding: 10px 12px; border-radius: 10px;
  background: color-mix(in srgb, var(--warm) 10%, transparent);
}
.pose-warning strong { color: var(--warm); display: block; margin-bottom: 4px; }
.history-orbit {
  align-self: center;
  justify-self: center;
  color: var(--warm);
  grid-row: 1 / 3;
}
.start {
  padding: 21px;
  text-align: left;
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 9px;
  border-radius: 15px;
  background: #1a2329;
}
.start > svg {
  color: var(--warm);
  margin-bottom: 13px;
}
.start strong {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 5px;
  font-size: 18px;
  font-weight: 620;
}
.start strong svg {
  transform: rotate(-40deg);
}
.starts small {
  font-size: 10px;
}
.start span {
  font-weight: 400;
  color: var(--hint);
  line-height: 1.55;
  font-size: 13px;
}
.privacy {
  margin: 16px 0 26px;
}
.history button {
  display: grid;
  grid-template-columns: 46px 1fr;
  grid-template-rows: auto auto;
  column-gap: 12px;
  text-align: left;
  justify-items: start;
  row-gap: 2px;
  overflow: hidden;
}
.history img {
  width: 46px;
  height: 46px;
  object-fit: cover;
  grid-row: 1/3;
  border-radius: 7px;
}
.history small {
  color: var(--hint);
  font-weight: 400;
}
.modes {
  gap: 4px;
  flex-wrap: wrap;
}
.modes button {
  color: var(--hint);
  background: transparent;
  min-height: 36px;
  border-color: transparent;
}
.modes [aria-pressed="true"] {
  color: var(--ink);
  background: #2a383f;
  border-color: #415258;
}
.cap-review {
  grid-template-columns: minmax(0, 1fr) 262px;
  align-items: start;
}
.cap-review article {
  border-radius: 15px;
  border: 1px solid var(--line);
  padding: 18px;
  background: #182127;
}
.stat,
label,
summary,
a {
  font-size: 13px;
}
.stat,
label,
article a {
  justify-content: space-between;
  color: var(--hint);
  min-height: 30px;
}
.stat b,
label b {
  font-size: 12px;
  color: var(--ink);
  font-weight: 600;
}
form,
details {
  border-top: 1px solid var(--line);
  padding-top: 16px;
  margin-top: 16px;
}
form button {
  width: 100%;
  margin-top: 11px;
}
form label {
  margin: 5px 0;
}
input {
  min-width: 0;
  accent-color: var(--warm);
  width: 100%;
}
input[type="number"] {
  width: 79px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--line);
  color: inherit;
  background: #10181c;
}
summary {
  cursor: pointer;
  color: var(--warm);
}
article a {
  padding-top: 8px;
  text-decoration: none;
}
article a:hover {
  color: white;
}
@container capture (max-width:980px) {
  .starts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container capture (max-width:850px) {
  .cap-review {
    grid-template-columns: 100%;
  }
  .cap-review article {
    padding: 17px;
  }
  .timing {
    display: none;
  }
}
@container capture (max-width:610px) {
  .lead svg {
    display: none;
  }
  .lead {
    padding: 20px;
  }
  .starts,
  .history {
    grid-template-columns: 1fr;
    gap: 9px;
  }
  .start {
    display: grid;
    grid-template-columns: 26px 1fr;
    padding: 15px;
    gap: 7px 13px;
  }
  .start svg {
    margin-bottom: 0;
  }
  .start small,
  .start span {
    grid-column: 2;
  }
  .cap-bar button {
    font-size: 12px;
    padding: 8px;
  }
  .private {
    font-size: 11px;
    gap: 3px;
  }
  .cap-bar {
    gap: 5px;
  }
  .modes {
    gap: 0;
  }
  .modes button {
    font-size: 12px;
    padding: 6px 11px;
  }
  .lead p {
    font-size: 13px;
  }
}
.capture-workspace .lead > svg {
  width: 33%;
  height: auto;
  flex: 0 0 33%;
}
.capture-workspace h3,
.capture-workspace h2 {
  color: inherit;
  overflow: visible;
  white-space: normal;
}
.capture-workspace .cap-bar,
.capture-workspace .privacy,
.capture-workspace .timing {
  color: var(--muted);
}
.capture-workspace .private {
  color: var(--mint);
}
.capture-workspace .lead h2 {
  color: #f0f7f6;
}
.capture-workspace .modes button:not([aria-pressed="true"]) {
  color: var(--muted);
}
.capture-workspace .cap-review article {
  color-scheme: dark;
}
.capture-workspace .cap-review article h3 {
  font-size: 19px;
  margin-bottom: 12px;
}
.capture-workspace .cap-review article p {
  color: #afc3ca;
  font-size: 13px;
  margin: 13px 0;
  white-space: normal;
}
.capture-workspace .cap-review article input {
  background: #10181c;
  color: #eff5f5;
  padding: 5px;
  border: 1px solid #394750;
}
.capture-workspace .cap-review :deep(input[type="range"]) {
  box-shadow: none;
  padding: 0;
  border: 0;
}
.capture-workspace .cap-review article input[type="range"],
.capture-workspace .cap-review :deep(.editor input[type="range"]) {
  background: transparent;
}
.capture-workspace .cap-review :deep(.survey input[type="range"]) {
  background: linear-gradient(to right, var(--amber) var(--pct), #445758 var(--pct)) center / 100% 4px no-repeat;
}
@media (max-width: 650px) {
  .capture-workspace .cap-review :deep(.survey) {
    height: clamp(350px, 100dvh - 352px, 700px);
  }
}
.capture-workspace .cap-review :deep(.cap-foot .strong:hover),
.capture-workspace .cap-review :deep(.editor .strong:hover) {
  color: #1d1a14;
  background: #ffdd9b;
}
.capture-workspace .start:hover {
  background: #23383c;
  color: white;
}
.capture-workspace .cap-primary:hover {
  background: #ffdd9b;
  color: #16191b;
}
.capture-workspace :deep(.cap-foot button:not(.strong):hover) {
  background: #34474f;
}
.capture-workspace .history button:hover {
  background: #283c43;
}
.capture-workspace > h3 {
  color: var(--txt);
}
.capture-workspace .problem {
  color: var(--orange);
}
.capture-workspace .lead p {
  color: #c3d3d5;
}
.capture-workspace .toggle-detail {
  cursor: pointer;
  justify-content: flex-start;
  gap: 6px;
}
.toggle-detail b {
  margin-left: auto;
}
.capture-workspace .cap-review article input[type="checkbox"] {
  width: 15px;
  height: 15px;
  padding: 0;
  accent-color: var(--cool);
  margin: 0;
}
</style>
