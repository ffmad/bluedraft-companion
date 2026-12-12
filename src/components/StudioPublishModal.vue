<template>
  <div v-if="open && project" class="modal-backdrop bd-share-backdrop" @click.self="$emit('close')" @keydown.esc="$emit('close')">
    <div class="modal-card bd-share-sheet" role="dialog" aria-modal="true" :aria-label="tr('Publish to BlueDraft Studio')">
      <!-- COMPACT SHEET HEADER -->
      <header class="sh-head">
        <div class="sh-head-left">
          <span class="sh-brand-pip" aria-hidden="true">
            <StudioIcon name="share" :size="14" />
          </span>
          <span class="sh-head-title">{{ publishedResult ? tr('Published') : tr('Publish to BlueDraft Studio') }}</span>
        </div>
        <div class="sh-head-right">
          <button
            v-if="status.connected"
            type="button"
            class="sh-account-pill"
            :title="status.studioUrl"
            @click="$emit('open-connect')"
          >
            <img v-if="status.avatarUrl" :src="status.avatarUrl" :alt="status.handle" class="sh-pill-avatar" />
            <i v-else class="sh-dot online" aria-hidden="true" />
            <span>@{{ status.handle }}</span>
          </button>
          <button type="button" class="sh-close-btn" :aria-label="tr('Close')" @click="$emit('close')">
            <StudioIcon name="x" :size="16" />
          </button>
        </div>
      </header>

      <div class="sh-body">
        <!-- STATE 1: NOT CONNECTED -->
        <section v-if="!status.connected" class="sh-connect-empty">
          <div class="sh-connect-art">
            <img v-if="previewThumb" :src="previewThumb" :alt="projectDisplayName" class="sh-connect-thumb" />
            <div v-else class="sh-connect-thumb sh-thumb-fallback">
              <StudioIcon name="cube" :size="28" />
            </div>
            <div class="sh-connect-arrow" aria-hidden="true">
              <StudioIcon name="arrow-right" :size="16" />
            </div>
            <div class="sh-connect-cloud" aria-hidden="true">
              <StudioIcon name="globe" :size="22" />
            </div>
          </div>
          <h2 class="sh-empty-title">{{ tr('Connect your BlueDraft Studio account first') }}</h2>
          <p class="sh-empty-sub">
            {{ tr('Publishing creates an interactive 3D link.') }}
          </p>
          <button type="button" class="sh-cta-primary" @click="$emit('open-connect')">
            <StudioIcon name="link" :size="16" />
            <span>{{ tr('Connect Studio') }}</span>
          </button>
        </section>

        <!-- STATE 2: POST-PUBLISH CELEBRATION SHARE KIT -->
        <section v-else-if="publishedResult" class="sh-success">
          <div class="sh-hero-card is-live">
            <div class="sh-hero-media">
              <img v-if="previewThumb" :src="previewThumb" :alt="form.name" />
              <div v-else class="sh-thumb-fallback"><StudioIcon name="cube" :size="28" /></div>
              <span class="sh-status-pill live">
                <StudioIcon name="check" :size="11" />
                Live · v{{ publishedResult.versionNum || (remoteInfo?.versionNum || 1) }}
              </span>
            </div>
            <div class="sh-hero-meta">
              <div class="sh-live-kicker">
                {{ visibilityLabel(form.visibility) }} · @{{ status.handle }}
              </div>
              <h2 class="sh-hero-title-static">{{ form.name }}</h2>
              <p class="sh-hero-sub">{{ form.tagline }}</p>
            </div>
          </div>

          <!-- INSTANT COPY LINK BAR -->
          <div class="sh-link-bar">
            <div class="sh-link-url" :title="publishedResult.vanityUrl">
              <StudioIcon name="link" :size="14" />
              <span>{{ stripProto(publishedResult.vanityUrl) }}</span>
            </div>
            <button type="button" class="sh-link-copy" :class="{ copied: copied === 'link' }" @click="copyString(publishedResult.vanityUrl, 'link')">
              <StudioIcon :name="copied === 'link' ? 'check' : 'copy'" :size="14" />
              <span>{{ tr(copied === 'link' ? 'Copied' : 'Copy link') }}</span>
            </button>
          </div>

          <!-- SHARE ACTIONS ROW -->
          <div class="sh-share-actions">
            <a :href="publishedResult.vanityUrl" target="_blank" rel="noopener" class="sh-cta-primary sh-flex-1">
              <StudioIcon name="external-link" :size="15" />
              <span>Open 3D View</span>
            </a>
            <a :href="tweetUrl(publishedResult.vanityUrl, form.name)" target="_blank" rel="noopener" class="sh-btn-ghost">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
              <span>Post</span>
            </a>
            <button type="button" class="sh-btn-ghost" :class="{ active: showEmbed }" @click="showEmbed = !showEmbed">
              <StudioIcon name="code" :size="14" />
              <span>Embed</span>
            </button>
          </div>

          <div v-if="showEmbed" class="sh-embed-box">
            <div class="sh-embed-head">
              <span>Interactive 3D iframe</span>
              <button type="button" class="sh-tiny-btn" @click="copyString(embedSnippet(publishedResult.embedUrl), 'embed')">
                <StudioIcon :name="copied === 'embed' ? 'check' : 'copy'" :size="12" />
                <span>{{ copied === 'embed' ? tr('Copied') : 'Copy embed' }}</span>
              </button>
            </div>
            <pre class="sh-embed-code"><code>{{ embedSnippet(publishedResult.embedUrl) }}</code></pre>
          </div>

          <footer class="sh-success-foot">
            <button type="button" class="sh-text-btn" @click="publishedResult = null; showEmbed = false">
              Edit details or push another update
            </button>
          </footer>
        </section>

        <!-- STATE 3: MAIN PUBLISH & SYNC WORKSHEET -->
        <form v-else class="sh-form" @submit.prevent="submitPublish">
          <!-- HERO STUDIO CARD PREVIEW -->
          <div class="sh-hero-card" :class="{ 'is-ahead': isOwnedOnStudio && localAhead, 'is-live': isOwnedOnStudio && !localAhead, 'is-conflict': slugTakenByOther }">
            <div class="sh-hero-media">
              <img v-if="previewThumb" :src="previewThumb" :alt="form.name" />
              <div v-else class="sh-thumb-fallback"><StudioIcon name="cube" :size="28" /></div>

              <span v-if="checkingRemote && !remoteInfo" class="sh-status-pill checking">Checking…</span>
              <span v-else-if="slugTakenByOther" class="sh-status-pill conflict">Slug taken</span>
              <span v-else-if="isOwnedOnStudio && localAhead" class="sh-status-pill ahead">
                <i class="sh-dot amber" /> v{{ remoteVersion }} → v{{ remoteVersion + 1 }}
              </span>
              <span v-else-if="isOwnedOnStudio" class="sh-status-pill live">
                <i class="sh-dot online" /> Live · v{{ remoteVersion }}
              </span>
              <span v-else class="sh-status-pill fresh">New · v1</span>

              <span v-if="heroTelemetry" class="sh-media-chip">{{ heroTelemetry }}</span>
            </div>

            <div class="sh-hero-meta">
              <input
                v-model="form.name"
                required
                class="sh-inline-title"
                :aria-label="tr('Public Title')"
                placeholder="Untitled design"
              />

              <div class="sh-permalink-row">
                <span class="sh-permalink-prefix">{{ studioHost }}/@{{ status.handle }}/</span>
                <input
                  v-model="form.slug"
                  required
                  class="sh-permalink-slug"
                  :class="{ invalid: slugTakenByOther }"
                  :aria-label="'URL Slug'"
                  spellcheck="false"
                />
              </div>

              <!-- LIVE SYNC SUMMARY LINE -->
              <div v-if="checkingRemote && !remoteInfo" class="sh-sync-line muted">
                <span>Checking {{ studioHost }}…</span>
              </div>
              <div v-else-if="slugTakenByOther" class="sh-sync-line warn">
                <StudioIcon name="alert" :size="13" />
                <span>
                  Used by {{ remoteInfo?.ownerHandle ? '@' + remoteInfo.ownerHandle : 'another creator' }} — change slug above.
                </span>
              </div>
              <div v-else-if="isOwnedOnStudio" class="sh-sync-line" :class="localAhead ? 'ahead' : 'synced'">
                <i class="sh-dot" :class="localAhead ? 'amber' : 'online'" />
                <span>
                  <template v-if="localAhead">
                    Local build is newer than Studio v{{ remoteVersion }} ({{ formatWhen(remoteInfo?.updatedAt) }})
                  </template>
                  <template v-else>
                    Synced with Studio v{{ remoteVersion }} · {{ visibilityLabel(remoteInfo?.visibility || 'public') }} · {{ formatWhen(remoteInfo?.updatedAt) }}
                  </template>
                </span>
              </div>
              <div v-else class="sh-sync-line muted">
                <span>Not on Studio yet — publishes an interactive 3D page.</span>
              </div>

              <!-- INSTANT SHARE BAR FOR ALREADY-LIVE PROJECTS -->
              <div v-if="isOwnedOnStudio && liveVanityUrl" class="sh-quick-live-bar">
                <button type="button" class="sh-mini-chip" :class="{ copied: copied === 'live' }" @click="copyString(liveVanityUrl, 'live')">
                  <StudioIcon :name="copied === 'live' ? 'check' : 'copy'" :size="12" />
                  <span>{{ copied === 'live' ? tr('Copied') : 'Copy link' }}</span>
                </button>
                <a :href="liveVanityUrl" target="_blank" rel="noopener" class="sh-mini-chip">
                  <StudioIcon name="external-link" :size="12" />
                  <span>Open live</span>
                </a>
                <button type="button" class="sh-mini-chip" :class="{ active: showLiveEmbed }" @click="showLiveEmbed = !showLiveEmbed">
                  <StudioIcon name="code" :size="12" />
                  <span>Embed</span>
                </button>
              </div>
            </div>
          </div>

          <!-- OPTIONAL INLINE EMBED FOR ALREADY-LIVE PROJECTS -->
          <div v-if="showLiveEmbed && isOwnedOnStudio && liveEmbedUrl" class="sh-embed-box">
            <div class="sh-embed-head">
              <span>Live v{{ remoteVersion }} iframe</span>
              <button type="button" class="sh-tiny-btn" @click="copyString(embedSnippet(liveEmbedUrl), 'live-embed')">
                <StudioIcon :name="copied === 'live-embed' ? 'check' : 'copy'" :size="12" />
                <span>{{ copied === 'live-embed' ? tr('Copied') : 'Copy embed' }}</span>
              </button>
            </div>
            <pre class="sh-embed-code"><code>{{ embedSnippet(liveEmbedUrl) }}</code></pre>
          </div>

          <!-- 3-WAY TACTILE VISIBILITY SELECTOR -->
          <div class="sh-vis-grid" role="radiogroup" :aria-label="tr('Visibility')">
            <button
              v-for="opt in visibilityOptions"
              :key="opt.value"
              type="button"
              role="radio"
              :aria-checked="form.visibility === opt.value"
              class="sh-vis-card"
              :class="{ active: form.visibility === opt.value }"
              @click="form.visibility = opt.value"
            >
              <div class="sh-vis-top">
                <StudioIcon :name="opt.icon" :size="15" />
                <strong>{{ opt.label }}</strong>
              </div>
              <span>{{ opt.hint }}</span>
            </button>
          </div>

          <!-- RELEASE NOTE (SHOWN CLEANLY WHEN UPDATING EXISTING BUILD) -->
          <div v-if="isOwnedOnStudio" class="sh-note-row">
            <input
              v-model="form.versionSummary"
              maxlength="140"
              class="sh-note-input"
              :placeholder="`What changed in v${remoteVersion + 1}? (optional)`"
            />
          </div>

          <!-- COLLAPSIBLE DETAILS & PERMISSIONS DRAWER (PROGRESSIVE DISCLOSURE) -->
          <div class="sh-customize-wrap" :class="{ open: showDetails }">
            <button type="button" class="sh-customize-toggle" :aria-expanded="showDetails" @click="showDetails = !showDetails">
              <div class="sh-customize-summary">
                <StudioIcon name="sliders" :size="14" />
                <span>{{ detailsSummaryLine }}</span>
              </div>
              <span class="sh-customize-caret">
                <span>{{ showDetails ? 'Done' : 'Customize' }}</span>
                <StudioIcon :name="showDetails ? 'arrow-up' : 'chevron-down'" :size="14" />
              </span>
            </button>

            <div v-if="showDetails" class="sh-details-panel">
              <label class="sh-field">
                <span>{{ tr('Short Description') }}</span>
                <input v-model="form.tagline" required class="sh-input" :placeholder="tr('Short Description')" />
              </label>

              <div class="sh-grid-2">
                <div class="sh-field">
                  <span>{{ tr('Category') }}</span>
                  <ChoiceDropdown
                    v-model="form.domain"
                    :label="tr('Category')"
                    :options="[
                      { value: 'architecture', label: tr('Architecture & Spaces') },
                      { value: 'furniture', label: tr('Furniture & Decor') },
                      { value: 'products', label: tr('Products & Devices') },
                      { value: 'vehicles', label: tr('Vehicles & Robotics') },
                      { value: 'nature', label: tr('Nature & Organics') },
                      { value: 'props', label: tr('Game & Film Props') },
                    ]"
                  />
                </div>
                <label class="sh-field">
                  <span>{{ tr('Sub-Category') }}</span>
                  <input v-model="form.category" required class="sh-input" :placeholder="tr('Sub-Category')" />
                </label>
              </div>

              <!-- TACTILE TOGGLE SWITCHES -->
              <div class="sh-switches">
                <label class="sh-switch-row">
                  <div>
                    <strong>Community downloads</strong>
                    <small>Allow downloading GLB, STL &amp; OBJ exports</small>
                  </div>
                  <input v-model="form.allowDownload" type="checkbox" class="sh-toggle" />
                </label>

                <label v-if="form.allowDownload" class="sh-switch-row">
                  <div>
                    <strong>Allow reuse in projects</strong>
                    <small>Enables &ldquo;Use in my project&rdquo; for scenes &amp; Companion imports</small>
                  </div>
                  <input v-model="form.allowFork" type="checkbox" class="sh-toggle" />
                </label>

                <label v-if="form.allowDownload && project.tomlFile" class="sh-switch-row">
                  <div>
                    <strong>Share editable .bdproject &amp; blueprint source</strong>
                    <small>Includes parametric .bp.toml &amp; child files</small>
                  </div>
                  <input v-model="form.includeSource" type="checkbox" class="sh-toggle" />
                </label>
              </div>

              <div v-if="form.allowDownload" class="sh-field">
                <span>Target formats</span>
                <div class="sh-format-pills">
                  <button
                    v-for="u in useCaseOptions"
                    :key="u.id"
                    type="button"
                    class="sh-format-pill"
                    :class="{ active: form.useCases.includes(u.id) }"
                    @click="toggleUseCase(u.id)"
                  >
                    {{ u.label }}
                  </button>
                </div>
              </div>

              <div v-if="bundleSummaryItems.length" class="sh-bundle-row">
                <span class="sh-bundle-lbl">Ships with</span>
                <div class="sh-bundle-chips">
                  <span v-for="item in bundleSummaryItems" :key="item" class="sh-bundle-chip">{{ item }}</span>
                </div>
              </div>
            </div>
          </div>

          <div v-if="errorMsg" class="sh-error">
            <StudioIcon name="alert" :size="15" />
            <span>{{ errorMsg }}</span>
          </div>

          <!-- PRIMARY ACTION FOOTER -->
          <div class="sh-submit-bar">
            <button
              type="submit"
              class="sh-cta-primary"
              :class="{ 'is-busy': busy, 'is-update': isOwnedOnStudio && localAhead }"
              :disabled="busy || slugTakenByOther || !hasLocalGlb"
            >
              <StudioIcon :name="busy ? 'refresh' : 'upload'" :size="16" :class="{ 'sh-spin': busy }" />
              <span>{{ submitLabel }}</span>
            </button>
            <p v-if="!hasLocalGlb" class="sh-missing-glb">
              Build a 3D GLB first before publishing to Studio.
            </p>
          </div>
        </form>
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
  initialRemote?: {
    slug?: string;
    localAhead?: boolean;
    local?: LocalBundleInfo | null;
    remote?: RemoteProjectInfo | null;
  } | null;
}>();

function prettyProjectTitle(project: ProjectManifest): string {
  const raw = (project.displayName || "").trim();
  if (raw && !/^[-a-z0-9_]+$/i.test(raw)) return raw;
  const base = raw || humanizeLabel(project.name);
  return base
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());
}

const emit = defineEmits<{
  (e: "close"): void;
  (e: "open-connect"): void;
  (e: "published"): void;
}>();

const visibilityOptions = [
  { value: "public" as const, icon: "globe", label: "Public", hint: "Explore & profile" },
  { value: "unlisted" as const, icon: "link", label: "Unlisted", hint: "Anyone with link" },
  { value: "private" as const, icon: "lock", label: "Private", hint: "Only you" },
];

const useCaseOptions = [
  { id: "3d-print", label: "3D Print · STL" },
  { id: "game", label: "Game · GLB" },
  { id: "video", label: "Video · USDZ/OBJ" },
];

const domainLabels: Record<string, string> = {
  architecture: "Architecture",
  furniture: "Furniture",
  products: "Products",
  vehicles: "Vehicles",
  nature: "Nature",
  props: "Props",
};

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
  allowFork: true,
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
const showDetails = ref(false);
const showEmbed = ref(false);
const showLiveEmbed = ref(false);
const publishedResult = ref<{ shortUrl: string; vanityUrl: string; embedUrl: string; versionNum?: number | null } | null>(null);
const copied = ref<"" | "link" | "embed" | "live" | "live-embed">("");

interface RemoteProjectInfo {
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
  firmwareFiles?: string[];
  localUpdatedAt: string | null;
}

const checkingRemote = ref(false);
const remoteInfo = ref<RemoteProjectInfo | null>(null);
const localBundle = ref<LocalBundleInfo | null>(null);
const localAhead = ref(false);
let remoteCheckTimer: ReturnType<typeof setTimeout> | null = null;
let remoteCheckSeq = 0;

const projectDisplayName = computed(() =>
  props.project ? props.project.displayName || humanizeLabel(props.project.name) : ""
);
const previewThumb = computed(() => props.project?.heroCardUrl || props.project?.thumbnailUrl || "");
const studioHost = computed(() => stripProto(props.status.studioUrl || "https://bluedraft.studio"));
const isOwnedOnStudio = computed(() => Boolean(remoteInfo.value?.exists && remoteInfo.value.isOwner));
const remoteVersion = computed(() => remoteInfo.value?.versionNum || 1);
const slugTakenByOther = computed(() => Boolean(remoteInfo.value?.exists && !remoteInfo.value.isOwner));
const hasLocalGlb = computed(() => Boolean(localBundle.value?.glbFile || props.project?.glbs?.length));

const liveVanityUrl = computed(() => {
  if (!isOwnedOnStudio.value || !props.status.studioUrl || !remoteInfo.value?.vanityUrl) return "";
  return `${props.status.studioUrl}${remoteInfo.value.vanityUrl}`;
});
const liveEmbedUrl = computed(() => {
  if (!isOwnedOnStudio.value || !props.status.studioUrl || !remoteInfo.value?.slug) return "";
  return `${props.status.studioUrl}/embed/${remoteInfo.value.slug}`;
});

const heroTelemetry = computed(() => {
  const parts: string[] = [];
  const kb = localBundle.value?.glbSizeKb ?? (props.project?.glbs?.[0]?.sizeKb ? Math.round(props.project.glbs[0].sizeKb) : null);
  if (kb) parts.push(kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`);
  const nParts = props.project?.blueprint?.parts?.length;
  if (nParts) parts.push(`${nParts} parts`);
  return parts.join(" · ");
});

const bundleSummaryItems = computed(() => {
  const b = localBundle.value;
  if (!b) return [];
  const items: string[] = [];
  if (b.glbFile) items.push(b.glbSizeKb ? `${b.glbFile} (${b.glbSizeKb} KB)` : b.glbFile);
  if (b.hasBlueprint) items.push("blueprint.json");
  if (b.hasSvg) items.push("2D SVG");
  if (b.coverFile) items.push("cover");
  if (b.conceptFile) items.push("concept");
  if (b.firmwareFiles?.length) items.push(`${b.firmwareFiles.length} firmware`);
  if (b.diffsCount) items.push(`${b.diffsCount} diff${b.diffsCount > 1 ? "s" : ""}`);
  return items;
});

const detailsSummaryLine = computed(() => {
  const pieces = [
    domainLabels[form.domain] || form.category || "Products",
    form.allowDownload
      ? form.includeSource
        ? "Reusable + .bdproject"
        : form.allowFork
          ? "Use in projects on"
          : "Download only"
      : "View-only",
  ];
  if (localBundle.value?.hasSvg) pieces.push("GLB + SVG");
  else if (localBundle.value?.glbFile) pieces.push("GLB");
  return pieces.join(" · ");
});

const submitLabel = computed(() => {
  if (busy.value) return "Optimizing & uploading to Studio…";
  if (isOwnedOnStudio.value) {
    return localAhead.value ? `Push Update · v${remoteVersion.value + 1}` : `Push v${remoteVersion.value + 1} to Studio`;
  }
  return "Publish to Studio";
});

function visibilityLabel(v: string): string {
  return v === "private" ? "Private" : v === "unlisted" ? "Unlisted" : "Public";
}

function stripProto(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function embedSnippet(embedUrl: string): string {
  return `<iframe src="${embedUrl}" width="100%" height="560" style="border:0;border-radius:16px;overflow:hidden;" allow="autoplay; fullscreen" loading="lazy" title="${form.name || form.slug} — BlueDraft Studio"></iframe>`;
}

function tweetUrl(url: string, title: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(`${title} — interactive 3D blueprint on BlueDraft Studio`)}&url=${encodeURIComponent(url)}`;
}

function formatWhen(iso?: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function applyRemoteDefaults(remote: RemoteProjectInfo | null | undefined) {
  if (!remote?.exists || !remote.isOwner) return;
  if (remote.visibility) form.visibility = remote.visibility;
  if (remote.name && form.name === defaultNameForProject.value) form.name = remote.name;
  if (remote.tagline && form.tagline === defaultTaglineForProject.value) form.tagline = remote.tagline;
  if (remote.domain) form.domain = remote.domain;
  if (remote.category) form.category = remote.category;
  if (typeof remote.allowDownload === "boolean") form.allowDownload = remote.allowDownload;
  if (typeof remote.allowFork === "boolean") form.allowFork = remote.allowFork;
}

const defaultNameForProject = ref("");
const defaultTaglineForProject = ref("");
const lastQueriedSlug = ref("");

async function fetchRemoteStatus(slugValue: string, background = false) {
  if (!props.open || !props.project || !props.status.connected) return;
  const clean = slugValue.trim();
  if (!clean) return;
  lastQueriedSlug.value = clean;
  const seq = ++remoteCheckSeq;
  if (!background) checkingRemote.value = true;
  try {
    const q = new URLSearchParams({ slug: clean, projectId: props.project.id });
    const r = await fetch(`/api/studio/remote-status?${q.toString()}`);
    if (!r.ok || seq !== remoteCheckSeq) return;
    const data = await r.json();
    remoteInfo.value = data.remote || null;
    localBundle.value = data.local || null;
    localAhead.value = Boolean(data.localAhead);
    applyRemoteDefaults(data.remote);
  } catch {
    if (seq === remoteCheckSeq && !background) remoteInfo.value = null;
  } finally {
    if (seq === remoteCheckSeq) checkingRemote.value = false;
  }
}

watch(
  () => [props.open, props.project?.id, props.status.connected],
  () => {
    if (props.open && props.project) {
      publishedResult.value = null;
      showDetails.value = false;
      showEmbed.value = false;
      showLiveEmbed.value = false;
      form.allowDownload = true;
      form.allowFork = true;
      form.includeSource = false;
      form.versionSummary = "";
      errorMsg.value = "";
      const inferred = inferDomainAndCategory(props.project);
      form.domain = inferred.domain;
      form.category = inferred.category;
      const niceName = prettyProjectTitle(props.project);
      const niceTagline = props.project.notes || `${niceName} — 3D blueprint published from BlueDraft Companion`;
      defaultNameForProject.value = niceName;
      defaultTaglineForProject.value = niceTagline;
      form.name = niceName;
      form.slug = props.project.id;
      form.tagline = niceTagline;
      form.visibility = "public";

      const cached = props.initialRemote;
      const matchesCache = Boolean(cached && cached.slug === props.project.id && cached.remote);
      remoteInfo.value = matchesCache ? cached!.remote || null : null;
      localBundle.value = matchesCache ? cached!.local || null : null;
      localAhead.value = matchesCache ? Boolean(cached!.localAhead) : false;
      if (matchesCache) applyRemoteDefaults(cached!.remote);

      if (props.status.connected) {
        void fetchRemoteStatus(form.slug, matchesCache);
      }
    }
  },
  { immediate: true }
);

watch(
  () => form.slug,
  (nextSlug) => {
    if (!props.open || !props.status.connected) return;
    if (nextSlug.trim() === lastQueriedSlug.value) return;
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
        allowFork: form.allowDownload && form.allowFork,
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

function copyString(text: string, key: "link" | "embed" | "live" | "live-embed") {
  navigator.clipboard?.writeText(text).catch(() => {});
  copied.value = key;
  setTimeout(() => {
    if (copied.value === key) copied.value = "";
  }, 2000);
}
</script>

<style scoped>
.bd-share-backdrop {
  backdrop-filter: blur(8px);
  background: rgba(6, 10, 18, 0.64);
}
.bd-share-sheet {
  width: min(94vw, 560px);
  max-width: 560px;
  border-radius: 20px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.sh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.sh-head-left,
.sh-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.sh-brand-pip {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--primary-bg) 18%, var(--bg-elev));
  color: var(--cyan);
  border: 1px solid color-mix(in srgb, var(--primary-bg) 35%, var(--border-subtle));
}
.sh-head-title {
  font-size: 15px;
  font-weight: 650;
  color: var(--text-main);
  letter-spacing: -0.015em;
}
.sh-account-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px 0 6px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 550;
  transition: border-color 140ms ease, color 140ms ease;
}
.sh-pill-avatar {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  object-fit: cover;
  display: block;
}
.sh-account-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-main);
}
.sh-close-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  transition: background 120ms ease, color 120ms ease;
}
.sh-close-btn:hover {
  background: var(--bg-elev);
  color: var(--text-main);
}
.sh-body {
  padding: 18px 20px 20px;
  overflow-y: auto;
  max-height: calc(90dvh - 64px);
}
.sh-form,
.sh-success {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* HERO CARD PREVIEW */
.sh-hero-card {
  display: grid;
  grid-template-columns: 156px minmax(0, 1fr);
  gap: 16px;
  padding: 12px;
  border-radius: 16px;
  border: 1px solid var(--border-subtle);
  background: linear-gradient(155deg, color-mix(in srgb, var(--bg-elev) 92%, var(--primary-bg) 8%), var(--bg-elev));
  transition: border-color 180ms ease;
}
.sh-hero-card.is-live {
  border-color: rgba(52, 211, 153, 0.34);
  background: linear-gradient(155deg, rgba(16, 185, 129, 0.08), var(--bg-elev) 62%);
}
.sh-hero-card.is-ahead {
  border-color: rgba(251, 191, 36, 0.42);
  background: linear-gradient(155deg, rgba(245, 158, 11, 0.09), var(--bg-elev) 62%);
}
.sh-hero-card.is-conflict {
  border-color: rgba(248, 113, 113, 0.55);
  background: linear-gradient(155deg, rgba(239, 68, 68, 0.09), var(--bg-elev) 62%);
}
.sh-hero-media {
  position: relative;
  aspect-ratio: 4 / 3;
  border-radius: 11px;
  overflow: hidden;
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
}
.sh-hero-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.sh-thumb-fallback {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--text-dim);
  background: radial-gradient(circle at 30% 30%, var(--bg-card), var(--bg-root));
}
.sh-status-pill {
  position: absolute;
  top: 7px;
  left: 7px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.01em;
  backdrop-filter: blur(8px);
  background: rgba(12, 18, 30, 0.78);
  color: #f1f5f9;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.sh-status-pill.live {
  background: rgba(6, 78, 59, 0.85);
  border-color: rgba(52, 211, 153, 0.48);
  color: #a7f3d0;
}
.sh-status-pill.ahead {
  background: rgba(120, 53, 15, 0.88);
  border-color: rgba(251, 191, 36, 0.55);
  color: #fde68a;
}
.sh-status-pill.conflict {
  background: rgba(127, 29, 29, 0.88);
  border-color: rgba(248, 113, 113, 0.55);
  color: #fecaca;
}
.sh-media-chip {
  position: absolute;
  bottom: 7px;
  right: 7px;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  backdrop-filter: blur(6px);
  background: rgba(10, 14, 24, 0.76);
  color: #e2e8f0;
}
.sh-hero-meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  min-width: 0;
}
.sh-inline-title {
  width: 100%;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-main);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  padding: 3px 6px;
  margin: -3px -6px 0;
  transition: background 120ms ease, border-color 120ms ease;
}
.sh-inline-title:hover {
  background: color-mix(in srgb, var(--bg-card) 60%, transparent);
}
.sh-inline-title:focus {
  background: var(--bg-panel);
  border-color: var(--border-strong);
  outline: none;
}
.sh-hero-title-static {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-main);
}
.sh-hero-sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.sh-live-kicker {
  font-size: 11.5px;
  font-weight: 600;
  color: #34d399;
}
.sh-permalink-row {
  display: flex;
  align-items: center;
  gap: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--text-dim);
  min-width: 0;
}
.sh-permalink-prefix {
  white-space: nowrap;
  flex-shrink: 0;
}
.sh-permalink-slug {
  min-width: 60px;
  flex: 1;
  border: 0;
  border-bottom: 1px dashed var(--border-strong);
  background: transparent;
  color: var(--cyan);
  font: inherit;
  padding: 1px 2px;
}
.sh-permalink-slug:focus {
  border-bottom-style: solid;
  border-bottom-color: var(--cyan);
  outline: none;
}
.sh-permalink-slug.invalid {
  color: #f87171;
  border-bottom-color: #f87171;
}
.sh-sync-line {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  line-height: 1.35;
}
.sh-sync-line.muted {
  color: var(--text-dim);
}
.sh-sync-line.synced {
  color: var(--text-muted);
}
.sh-sync-line.ahead {
  color: #fbbf24;
  font-weight: 550;
}
.sh-sync-line.warn {
  color: #f87171;
  font-weight: 550;
}
.sh-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
.sh-dot.online {
  background: #34d399;
}
.sh-dot.amber {
  background: #fbbf24;
}
.sh-quick-live-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 2px;
}
.sh-mini-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-panel);
  color: var(--text-main);
  font-size: 11.5px;
  font-weight: 550;
  text-decoration: none;
  transition: border-color 120ms ease, background 120ms ease;
}
.sh-mini-chip:hover,
.sh-mini-chip.active {
  border-color: var(--cyan);
  background: var(--cyan-soft);
}
.sh-mini-chip.copied {
  border-color: rgba(52, 211, 153, 0.6);
  color: #34d399;
}

/* 3-WAY VISIBILITY SEGMENTED CARDS */
.sh-vis-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.sh-vis-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-muted);
  text-align: left;
  transition: border-color 140ms ease, background 140ms ease, color 140ms ease, transform 100ms ease;
}
.sh-vis-card:hover {
  border-color: var(--border-strong);
  color: var(--text-main);
}
.sh-vis-card.active {
  border-color: var(--primary-bg);
  background: color-mix(in srgb, var(--primary-bg) 16%, var(--bg-elev));
  color: var(--text-main);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--primary-bg) 55%, transparent);
}
.sh-vis-top {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
}
.sh-vis-top strong {
  font-weight: 650;
}
.sh-vis-card span {
  font-size: 11.5px;
  color: var(--text-dim);
}
.sh-vis-card.active span {
  color: var(--text-muted);
}

/* RELEASE NOTE */
.sh-note-input {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 13px;
}
.sh-note-input:focus {
  border-color: var(--cyan);
  outline: none;
}

/* PROGRESSIVE DISCLOSURE DRAWER */
.sh-customize-wrap {
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  overflow: hidden;
}
.sh-customize-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 13px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 12.5px;
  text-align: left;
}
.sh-customize-toggle:hover {
  color: var(--text-main);
}
.sh-customize-summary,
.sh-customize-caret {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.sh-customize-summary span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sh-customize-caret {
  flex-shrink: 0;
  font-weight: 600;
  color: var(--cyan);
}
.sh-details-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 13px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-panel);
}
.sh-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.sh-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.sh-field > span {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-dim);
}
.sh-input {
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 13.5px;
}
.sh-input:focus {
  border-color: var(--cyan);
  outline: none;
}

/* CUSTOM TACTILE SWITCHES */
.sh-switches {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sh-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
}
.sh-switch-row strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
}
.sh-switch-row small {
  display: block;
  font-size: 11.5px;
  color: var(--text-dim);
  margin-top: 1px;
}
.sh-toggle {
  appearance: none;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: var(--border-strong);
  position: relative;
  flex-shrink: 0;
  cursor: pointer;
  transition: background 160ms ease;
}
.sh-toggle::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 160ms ease;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
}
.sh-toggle:checked {
  background: var(--primary-bg);
}
.sh-toggle:checked::after {
  transform: translateX(16px);
}
.sh-format-pills,
.sh-bundle-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.sh-format-pill {
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 600;
  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;
}
.sh-format-pill.active {
  border-color: var(--primary-bg);
  background: color-mix(in srgb, var(--primary-bg) 18%, var(--bg-elev));
  color: var(--text-main);
}
.sh-bundle-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}
.sh-bundle-lbl {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-dim);
  padding-top: 3px;
  white-space: nowrap;
}
.sh-bundle-chip {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg-elev);
  border: 1px solid var(--border-subtle);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--text-muted);
}

/* PRIMARY CTA & SHARE KIT */
.sh-cta-primary {
  width: 100%;
  min-height: 44px;
  padding: 0 18px;
  border-radius: 12px;
  border: 0;
  background: linear-gradient(180deg, var(--primary-hover), var(--primary-bg));
  color: #ffffff;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-decoration: none;
  box-shadow: 0 8px 20px rgba(39, 85, 239, 0.28);
  transition: filter 140ms ease, transform 100ms ease, opacity 140ms ease;
}
.sh-cta-primary:hover:not(:disabled) {
  filter: brightness(1.08);
}
.sh-cta-primary:active:not(:disabled) {
  transform: scale(0.99);
}
.sh-cta-primary:disabled {
  opacity: 0.5;
  box-shadow: none;
}
.sh-cta-primary.is-update {
  background: linear-gradient(180deg, #3b82f6, #1d4ed8);
}
.sh-btn-ghost {
  min-height: 44px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 13.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  text-decoration: none;
  transition: border-color 120ms ease, background 120ms ease;
}
.sh-btn-ghost:hover,
.sh-btn-ghost.active {
  border-color: var(--cyan);
  background: var(--cyan-soft);
}
.sh-flex-1 {
  flex: 1;
}
.sh-link-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 5px 5px 12px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
}
.sh-link-url {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  color: var(--text-main);
}
.sh-link-url span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sh-link-copy {
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--bg-panel);
  color: var(--text-main);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.sh-link-copy.copied {
  border-color: rgba(52, 211, 153, 0.55);
  color: #34d399;
}
.sh-share-actions {
  display: flex;
  gap: 8px;
}
.sh-embed-box {
  border-radius: 11px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-root);
  overflow: hidden;
}
.sh-embed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 11px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}
.sh-tiny-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elev);
  color: var(--text-main);
  font-size: 11px;
  font-weight: 600;
}
.sh-embed-code {
  margin: 0;
  padding: 10px 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.45;
  color: var(--cyan);
  white-space: pre-wrap;
  word-break: break-all;
}
.sh-success-foot {
  display: flex;
  justify-content: center;
  padding-top: 2px;
}
.sh-text-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 12.5px;
  padding: 4px 8px;
}
.sh-text-btn:hover {
  color: var(--cyan);
}
.sh-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(248, 113, 113, 0.45);
  background: rgba(239, 68, 68, 0.12);
  color: #fca5a5;
  font-size: 12.5px;
}
.sh-missing-glb {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-dim);
  text-align: center;
}

/* NOT CONNECTED STATE */
.sh-connect-empty {
  text-align: center;
  padding: 12px 6px 6px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.sh-connect-art {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 4px;
}
.sh-connect-thumb {
  width: 84px;
  height: 64px;
  border-radius: 12px;
  object-fit: cover;
  border: 1px solid var(--border-subtle);
}
.sh-connect-arrow {
  color: var(--text-dim);
}
.sh-connect-cloud {
  width: 64px;
  height: 64px;
  border-radius: 16px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--primary-bg) 18%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--primary-bg) 42%, var(--border-subtle));
  color: var(--cyan);
}
.sh-empty-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-main);
}
.sh-empty-sub {
  margin: 0 0 6px;
  font-size: 13px;
  color: var(--text-muted);
  max-width: 360px;
}

.sh-spin {
  animation: shSpin 1s linear infinite;
}
@keyframes shSpin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 540px) {
  .sh-hero-card {
    grid-template-columns: 1fr;
  }
  .sh-vis-grid,
  .sh-grid-2 {
    grid-template-columns: 1fr;
  }
  .sh-share-actions {
    flex-wrap: wrap;
  }
}
</style>
