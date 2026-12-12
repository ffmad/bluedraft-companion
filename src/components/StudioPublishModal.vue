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
              ✓ {{tr('Published')}} · @{{ status.handle }}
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
          <div style="display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--text-muted); margin-bottom: 12px;">
            <span>{{tr('Publishing as')}} <strong style="color: var(--text-main);">@{{ status.handle }}</strong> · <code>{{ status.studioUrl }}</code></span>
            <button class="btn" style="font-size: 11px; padding: 3px 8px;" @click="$emit('open-connect')">{{ tr('Switch') }}</button>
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
              :disabled="busy"
            >
              <StudioIcon name="upload" :size="14" />
              <span>{{ tr(busy ? "Publishing…" : "Publish to BlueDraft Studio") }}</span>
            </button>
          </form>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import { reactive, ref, watch } from "vue";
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

defineEmits<{
  (e: "close"): void;
  (e: "open-connect"): void;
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
const publishedResult = ref<{ shortUrl: string; vanityUrl: string; embedUrl: string } | null>(null);
const copied = ref(false);

watch(
  () => [props.open, props.project?.id],
  () => {
    if (props.open && props.project) {
      publishedResult.value = null;
      form.includeSource = false;
      errorMsg.value = "";
      const inferred = inferDomainAndCategory(props.project);
      form.domain = inferred.domain;
      form.category = inferred.category;
      form.name = props.project.displayName || humanizeLabel(props.project.name);
      form.slug = props.project.id;
      form.tagline = props.project.notes || `${form.name} — 3D blueprint published from BlueDraft Companion`;
      form.visibility = "public";
    }
  },
  { immediate: true }
);

async function submitPublish() {
  if (!props.project) return;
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
        visibility: form.visibility,
        allowDownload: form.allowDownload,
        includeSource:form.allowDownload && form.includeSource,
      }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Publish failed.");
    publishedResult.value = {
      shortUrl: data.shortUrl,
      vanityUrl: data.vanityUrl,
      embedUrl: data.embedUrl,
    };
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
