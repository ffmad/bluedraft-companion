<template>
  <div v-if="open && project" class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-card" style="max-width: 560px;">
      <div class="modal-head">
        <div>
          <div style="font-weight: 700; font-size: 15px; color: var(--text-main);">
            {{ tr('Publish to BlueDraft Studio') }}
          </div>
          <div style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">
            {{ tr('Publishing creates an interactive 3D link.') }}
          </div>
        </div>
        <button class="btn icon-only" :aria-label="tr('Close')" @click="$emit('close')">
          <StudioIcon name="x" :size="14" />
        </button>
      </div>

      <div class="modal-body">
        <!-- NOT CONNECTED YET -->
        <template v-if="!status.connected">
          <div class="list-card" style="padding: 16px; text-align: center;">
            <div style="font-weight: 700; font-size: 14px; margin-bottom: 6px;">
              {{ tr('Connect your BlueDraft Studio account first') }}
            </div>
            <p style="font-size: 12.5px; color: var(--text-muted); margin: 0 0 14px;">
              BlueDraft Studio · <code>@handle</code>
            </p>
            <button class="btn primary" @click="$emit('open-connect')">
              <StudioIcon name="link" :size="14" />
              <span>{{ tr('Connect Studio') }}</span>
            </button>
          </div>
        </template>

        <!-- PUBLISHED SUCCESS STATE -->
        <template v-else-if="publishedResult">
          <div class="list-card pass" style="padding: 16px;">
            <div style="font-weight: 700; font-size: 14.5px; color: #34d399; margin-bottom: 6px;">
              ✓ {{ tr('Published') }}<template v-if="publishedResult.versionNum"> · v{{ publishedResult.versionNum }}</template> · @{{ status.handle }}
            </div>
            <div style="font-size: 12px; color: var(--text-muted); margin-bottom: 10px;">
              {{ tr('Publishing creates an interactive 3D link.') }}
            </div>
            <div style="font-family: monospace; font-size: 12px; background: rgba(0,0,0,.35); padding: 9px 11px; border-radius: 8px; word-break: break-all;">
              {{ publishedResult.vanityUrl }}
            </div>
          </div>

          <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px;">
            <a
              :href="publishedResult.vanityUrl"
              target="_blank"
              rel="noopener"
              class="btn primary"
              style="flex: 1; justify-content: center; text-decoration: none;"
            >
              <StudioIcon name="external-link" :size="14" />
              <span>{{ tr('Open') }}</span>
            </a>
            <button class="btn" @click="copyUrl">
              {{ tr(copied ? "Copied" : "Copy link") }}
            </button>
            <button class="btn" @click="publishedResult = null">{{ tr('Publish Again') }}</button>
          </div>
        </template>

        <!-- PUBLISH FORM -->
        <template v-else>
          <div style="display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--text-muted); margin-bottom: 10px;">
            <span>{{tr('Publishing as')}} <strong style="color: var(--text-main);">@{{ status.handle }}</strong> · <code>{{ status.studioUrl }}</code></span>
            <button class="btn" style="font-size: 11px; padding: 3px 8px;" @click="$emit('open-connect')">{{ tr('Switch') }}</button>
          </div>

          <!-- LIVE STUDIO VERSION & SYNC STATUS -->
          <div
            class="list-card"
            :class="{
              fail: slugTakenByOther,
              pass: remoteInfo?.exists && remoteInfo.isOwner && !localAhead,
            }"
            style="padding: 11px 13px; margin-bottom: 12px; font-size: 12px;"
          >
            <div v-if="checkingRemote" style="color: var(--text-muted);">
              Checking Studio status for <code>/{{ form.slug || project.id }}</code>…
            </div>
            <template v-else-if="slugTakenByOther">
              <div style="font-weight: 700; color: #f87171;">
                Slug <code>{{ remoteInfo?.slug }}</code> is already used by
                <span v-if="remoteInfo?.ownerHandle">@{{ remoteInfo.ownerHandle }}</span>
                <span v-else>another creator</span>.
              </div>
              <div style="color: var(--text-muted); margin-top: 3px;">
                Choose a different URL slug below to publish under @{{ status.handle }}.
              </div>
            </template>
            <template v-else-if="remoteInfo?.exists && remoteInfo.isOwner">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                <div>
                  <strong style="color: var(--text-main);">
                    Studio has v{{ remoteInfo.versionNum || 1 }}
                  </strong>
                  <span style="color: var(--text-muted);">
                    · {{ remoteInfo.visibility || "public" }}
                    <template v-if="remoteInfo.glbSizeKb"> · {{ remoteInfo.glbSizeKb }} KB</template>
                    <template v-if="remoteInfo.updatedAt"> · {{ formatWhen(remoteInfo.updatedAt) }}</template>
                  </span>
                </div>
                <a
                  v-if="remoteInfo.vanityUrl && status.studioUrl"
                  :href="`${status.studioUrl}${remoteInfo.vanityUrl}`"
                  target="_blank"
                  rel="noopener"
                  class="btn"
                  style="font-size: 11px; padding: 3px 9px; text-decoration: none;"
                >
                  Open live ↗
                </a>
              </div>
              <div
                style="margin-top: 5px;"
                :style="{ color: localAhead ? '#fbbf24' : '#34d399', fontWeight: 600 }"
              >
                <template v-if="localAhead">
                  ● Local build is newer ({{ formatWhen(localBundle?.localUpdatedAt) }}) — publishing will push v{{ (remoteInfo.versionNum || 1) + 1 }}.
                </template>
                <template v-else>
                  ✓ Local build matches Studio v{{ remoteInfo.versionNum || 1 }} · publishing pushes v{{ (remoteInfo.versionNum || 1) + 1 }}.
                </template>
              </div>
              <div v-if="remoteInfo.versionSummary" style="color: var(--text-muted); margin-top: 3px;">
                Last note: “{{ remoteInfo.versionSummary }}”
              </div>
            </template>
            <template v-else>
              <div style="font-weight: 700; color: var(--text-main);">
                New on Studio · not published yet
              </div>
              <div style="color: var(--text-muted); margin-top: 3px;">
                Publishing will create <code>/@{{ status.handle }}/{{ form.slug || project.id }}</code> (v1).
              </div>
            </template>

            <div
              v-if="bundleSummaryItems.length"
              style="margin-top: 7px; padding-top: 7px; border-top: 1px solid var(--border); color: var(--text-muted); font-size: 11.5px;"
            >
              Local bundle: {{ bundleSummaryItems.join(" · ") }}
            </div>
          </div>

          <form class="form-grid" @submit.prevent="submitPublish">
            <label class="form-field">
              <span class="stat-label">{{ tr('Public Title') }}</span>
              <input v-model="form.name" required class="text-input" />
            </label>

            <div style="display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,195px),1fr)); gap: 10px;">
              <div class="form-field">
                <span class="stat-label">{{ tr('Category') }}</span>
                <ChoiceDropdown v-model="form.domain" :label="tr('Category')"
                  :options="[
                    {value:'architecture',label:tr('Architecture & Spaces')},
                    {value:'furniture',label:tr('Furniture & Decor')},
                    {value:'products',label:tr('Products & Devices')},
                    {value:'vehicles',label:tr('Vehicles & Robotics')},
                    {value:'nature',label:tr('Nature & Organics')},
                    {value:'props',label:tr('Game & Film Props')}
                  ]" />
              </div>

              <label class="form-field">
                <span class="stat-label">{{ tr('Sub-Category') }}</span>
                <input v-model="form.category" required class="text-input" :placeholder="tr('Sub-Category')" />
              </label>
            </div>

            <div style="display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,195px),1fr)); gap: 10px;">
              <label class="form-field">
                <span class="stat-label">URL Slug (/@{{ status.handle }}/…)</span>
                <input v-model="form.slug" required class="text-input" />
              </label>

              <div class="form-field">
                <span class="stat-label">{{ tr('Visibility') }}</span>
                <ChoiceDropdown v-model="form.visibility" :label="tr('Visibility')"
                  :options="[
                    {value:'public',label:tr('Public on Explore')},
                    {value:'unlisted',label:tr('Unlisted link')},
                    {value:'private',label:tr('Private')}
                  ] as const" />
              </div>
            </div>

            <div class="form-field">
              <span class="stat-label">{{ tr('Downloads') }}</span>
              <div class="chip-picker-row">
                <button
                  v-for="u in useCaseOptions"
                  :key="u.id"
                  type="button"
                  class="cat-chip"
                  :class="{ active: form.useCases.includes(u.id) }"
                  @click="toggleUseCase(u.id)"
                >
                  {{ u.label }}
                </button>
              </div>
            </div>

            <label class="form-field">
              <span class="stat-label">{{ tr('Short Description') }}</span>
              <input v-model="form.tagline" required class="text-input" :placeholder="tr('Short Description')" />
            </label>

            <label class="form-field">
              <span class="stat-label">Version note (optional · Studio History)</span>
              <input
                v-model="form.versionSummary"
                maxlength="140"
                class="text-input"
                :placeholder="remoteInfo?.exists && remoteInfo.isOwner ? `e.g. v${(remoteInfo.versionNum || 1) + 1} geometry and material refinements` : 'e.g. Initial verified build from Companion'"
              />
            </label>

            <label style="display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-main);">
              <input v-model="form.allowDownload" type="checkbox" />
              <span>{{ tr('Allow community downloads (3D Print .STL, Game .GLB, Video .OBJ/.USDZ)') }}</span>
            </label>

            <label v-if="form.allowDownload && project?.tomlFile" style="display:flex;gap:8px;font-size:13px">
              <input v-model="form.includeSource" type="checkbox">
              {{ tr('Share .bdproject and allow remixes, including child files, recipes and firmware') }}
            </label>
            <div v-if="errorMsg" class="list-card fail" style="padding: 10px 12px; font-size: 12px;">
              {{ errorMsg }}
            </div>

            <button
              type="submit"
              class="btn primary"
              style="width: 100%; justify-content: center; padding: 11px 16px; font-size: 13.5px; margin-top: 4px;"
              :disabled="busy || slugTakenByOther || !hasLocalGlb"
            >
              <StudioIcon name="upload" :size="14" />
              <span>{{ submitLabel }}</span>
            </button>
          </form>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import ChoiceDropdown from "./ChoiceDropdown.vue";
import StudioIcon from "./StudioIcon.vue";
import type { ProjectManifest } from "../types";
import type { StudioStatus } from "./StudioConnectModal.vue";
import { humanizeLabel } from "../utils/format";

const props = defineProps<{
  open: boolean;
  project: ProjectManifest | null;
  status: StudioStatus;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-connect"): void;
  (e: "published"): void;
}>();

const useCaseOptions = [
  { id: "3d-print", label: "🖨️ 3D Print (.STL)" },
  { id: "game", label: "🎮 Game Ready (.GLB)" },
  { id: "video", label: "🎬 Video & Scene" },
];

const form = reactive({
  name: "",
  slug: "",
  domain: "products",
  category: "Products",
  useCases: ["3d-print", "game", "video"] as string[],
  tagline: "",
  versionSummary: "",
  visibility: "public" as "public" | "unlisted" | "private",
  allowDownload: true,
  includeSource: false,
});

function inferDomainAndCategory(project: ProjectManifest): { domain: string; category: string } {
  const hints = [
    project.category || "",
    ...(Array.isArray(project.taxonomy) ? project.taxonomy : []),
    ...(Array.isArray(project.tags) ? project.tags : []),
  ]
    .join(" ")
    .toLowerCase();
  if (/\b(architecture|room|loft|kitchen|apartment|building|interior|house|cabin)\b/.test(hints)) {
    return { domain: "architecture", category: "Architecture" };
  }
  if (/\b(furniture|table|chair|stool|lamp|desk|shelf|sofa|decor)\b/.test(hints)) {
    return { domain: "furniture", category: "Furniture" };
  }
  if (/\b(botanical|plant|tree|flora|nature|organic|flower|foliage|creature|animal)\b/.test(hints)) {
    return { domain: "nature", category: "Nature" };
  }
  if (/\b(vehicle|tank|chassis|car|drone|robot|mech|aircraft|propulsion|wz2100)\b/.test(hints)) {
    return { domain: "vehicles", category: "Vehicles" };
  }
  if (/\b(prop|weapon|game|film|collectible)\b/.test(hints)) {
    return { domain: "props", category: "Props" };
  }
  return { domain: "products", category: "Products" };
}

function toggleUseCase(id: string) {
  if (form.useCases.includes(id)) {
    if (form.useCases.length > 1) form.useCases = form.useCases.filter((x) => x !== id);
  } else {
    form.useCases = [...form.useCases, id];
  }
}

const busy = ref(false);
const errorMsg = ref("");
const publishedResult = ref<{ shortUrl: string; vanityUrl: string; embedUrl: string; versionNum?: number | null } | null>(null);
const copied = ref(false);

interface RemoteProjectInfo {
  exists: boolean;
  isOwner: boolean;
  slug: string;
  ownerHandle?: string;
  name?: string;
  visibility?: "public" | "unlisted" | "private";
  glbSizeKb?: number | null;
  versionNum?: number;
  versionSummary?: string | null;
  updatedAt?: string;
  vanityUrl?: string;
}
interface LocalBundleInfo {
  glbFile: string | null;
  glbSizeKb: number | null;
  hasBlueprint: boolean;
  hasToml: boolean;
  hasSvg: boolean;
  coverFile: string | null;
  conceptFile: string | null;
  diffsCount: number;
  localUpdatedAt: string | null;
}

const checkingRemote = ref(false);
const remoteInfo = ref<RemoteProjectInfo | null>(null);
const localBundle = ref<LocalBundleInfo | null>(null);
const localAhead = ref(false);
let remoteCheckTimer: ReturnType<typeof setTimeout> | null = null;
let remoteCheckSeq = 0;

const slugTakenByOther = computed(() => Boolean(remoteInfo.value?.exists && !remoteInfo.value.isOwner));
const hasLocalGlb = computed(() => Boolean(localBundle.value?.glbFile || props.project?.glbs?.length));
const bundleSummaryItems = computed(() => {
  const b = localBundle.value;
  if (!b) return [];
  const items: string[] = [];
  if (b.glbFile) items.push(b.glbSizeKb ? `${b.glbFile} (${b.glbSizeKb} KB)` : b.glbFile);
  if (b.hasBlueprint) items.push("blueprint.json");
  if (b.hasSvg) items.push("2D SVG");
  if (b.coverFile) items.push(`cover (${b.coverFile})`);
  if (b.conceptFile) items.push("concept");
  if (b.diffsCount) items.push(`${b.diffsCount} edge diff${b.diffsCount > 1 ? "s" : ""}`);
  return items;
});
const submitLabel = computed(() => {
  if (busy.value) return tr("Publishing…");
  if (remoteInfo.value?.exists && remoteInfo.value.isOwner) {
    return `Push v${(remoteInfo.value.versionNum || 1) + 1} to Studio`;
  }
  return "Publish v1 to Studio";
});

function formatWhen(iso?: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

async function fetchRemoteStatus(slugValue: string) {
  if (!props.open || !props.project || !props.status.connected) return;
  const clean = slugValue.trim();
  if (!clean) return;
  const seq = ++remoteCheckSeq;
  checkingRemote.value = true;
  try {
    const q = new URLSearchParams({ slug: clean, projectId: props.project.id });
    const r = await fetch(`/api/studio/remote-status?${q.toString()}`);
    if (!r.ok || seq !== remoteCheckSeq) return;
    const data = await r.json();
    remoteInfo.value = data.remote || null;
    localBundle.value = data.local || null;
    localAhead.value = Boolean(data.localAhead);
    if (data.remote?.exists && data.remote.isOwner && data.remote.visibility) {
      form.visibility = data.remote.visibility;
    }
  } catch {
    if (seq === remoteCheckSeq) remoteInfo.value = null;
  } finally {
    if (seq === remoteCheckSeq) checkingRemote.value = false;
  }
}

watch(
  () => [props.open, props.project?.id, props.status.connected],
  () => {
    if (props.open && props.project) {
      publishedResult.value = null;
      form.includeSource = false;
      form.versionSummary = "";
      errorMsg.value = "";
      remoteInfo.value = null;
      localBundle.value = null;
      localAhead.value = false;
      const inferred = inferDomainAndCategory(props.project);
      form.domain = inferred.domain;
      form.category = inferred.category;
      form.name = props.project.displayName || humanizeLabel(props.project.name);
      form.slug = props.project.id;
      form.tagline = props.project.notes || `${form.name} — 3D blueprint published from BlueDraft Companion`;
      form.visibility = "public";
      if (props.status.connected) {
        void fetchRemoteStatus(form.slug);
      }
    }
  },
  { immediate: true }
);

watch(
  () => form.slug,
  (nextSlug) => {
    if (!props.open || !props.status.connected) return;
    if (remoteCheckTimer) clearTimeout(remoteCheckTimer);
    remoteCheckTimer = setTimeout(() => {
      void fetchRemoteStatus(nextSlug);
    }, 320);
  }
);

onBeforeUnmount(() => {
  if (remoteCheckTimer) clearTimeout(remoteCheckTimer);
});

async function submitPublish() {
  if (!props.project || slugTakenByOther.value) return;
  busy.value = true;
  errorMsg.value = "";
  try {
    const r = await fetch(`/api/studio/publish/${encodeURIComponent(props.project.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.name.trim(),
        slug: form.slug.trim(),
        domain: form.domain,
        category: form.category.trim(),
        useCases: form.useCases,
        tagline: form.tagline.trim(),
        versionSummary: form.versionSummary.trim() || undefined,
        visibility: form.visibility,
        allowDownload: form.allowDownload,
        includeSource: form.allowDownload && form.includeSource,
      }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Publish failed.");
    publishedResult.value = {
      shortUrl: data.shortUrl,
      vanityUrl: data.vanityUrl,
      embedUrl: data.embedUrl,
      versionNum: data.versionNum ?? null,
    };
    emit("published");
    void fetchRemoteStatus(form.slug);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    busy.value = false;
  }
}

function copyUrl() {
  if (!publishedResult.value) return;
  navigator.clipboard?.writeText(publishedResult.value.vanityUrl).catch(() => {});
  copied.value = true;
  setTimeout(() => (copied.value = false), 2000);
}
</script>
