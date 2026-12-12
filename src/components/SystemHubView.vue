<template>
  <div class="studio-page-scroll">
    <div class="studio-page-container">
      <!-- Page Header -->
      <section class="home-hero">
        <div>
          <h1 class="home-heading">{{ tr('Settings') }}</h1>
          <p class="home-sub">
            BlueDraft Companion
          </p>
        </div>
        <div class="home-hero-actions">
          <button class="btn" @click="$emit('connect')"><StudioIcon name="link"/>{{connected?'@'+handle:tr('Connect Studio')}}</button>
          <button class="btn" @click="$emit('open-setup')">
            <StudioIcon name="link" :size="14" /> {{ tr('Link Workspace') }}
          </button>
          <button class="btn primary" @click="$emit('refresh-doctor')">
            <StudioIcon name="refresh" :size="14" /> {{ tr('Re-Scan Tools') }}
          </button>
        </div>
      </section>

      <!-- Software Updates Status Strip -->
      <section class="sys-section">
        <div class="upd-strip" :class="{ outdated: updates?.hasUpdate }">
          <div class="upd-strip-left">
            <div class="upd-strip-title">
              <i v-if="updates?.hasUpdate" class="update-dot" aria-hidden="true" />
              <StudioIcon v-else :name="updates?.offline ? 'alert' : 'check-circle'" :size="15" :style="{ color: updates?.offline ? 'var(--text-dim)' : 'var(--green)' }" />
              <span>
                <template v-if="checkingUpdates && !updates">{{ tr('Checking GitHub for updates…') }}</template>
                <template v-else-if="updates?.hasUpdate">
                  {{ updates.updateCount > 1 ? tr('{count} updates available', { count: updates.updateCount }) : tr('Update available') }}
                </template>
                <template v-else-if="updates?.offline">{{ tr('Offline') }}</template>
                <template v-else>{{ tr('Up to date') }}</template>
              </span>
            </div>
            <div v-if="updates?.components?.length" class="upd-strip-meta">
              <span v-for="c in updates.components" :key="c.id">
                {{ c.name }}: {{ c.installedVersion ? 'v' + c.installedVersion : '—' }}<template v-if="c.installedShortSha"> ({{ c.installedShortSha }})</template>
                <template v-if="c.status === 'update-available' && (c.latestVersion || c.latestShortSha)">
                  → <strong style="color: var(--amber);">{{ c.latestVersion ? 'v' + c.latestVersion : '' }}<template v-if="c.latestShortSha"> {{ c.latestShortSha }}</template></strong>
                </template>
              </span>
            </div>
          </div>
          <div class="upd-strip-actions">
            <button v-if="updates?.hasUpdate" class="btn primary ctrl-sm" @click="$emit('open-updates')">
              <StudioIcon name="sparkles" :size="13" /> {{ tr('Ask your AI to update') }}
            </button>
            <button class="btn ctrl-sm" @click="$emit('open-updates')">
              {{ tr('Details') }}
            </button>
            <button class="btn ctrl-sm" :disabled="checkingUpdates" @click="$emit('check-updates')">
              <StudioIcon name="refresh" :size="13" /> {{ tr('Check now') }}
            </button>
          </div>
        </div>
      </section>

      <!-- Ecosystem Doctor Grid -->
      <section class="sys-section">
        <div class="sys-section-head">
          <h2>
            <StudioIcon name="wrench" :size="16" style="color: var(--cyan);" />
            {{ tr('Local tools') }}
          </h2>
          <span v-if="doctor" class="pill" :class="doctor.ready ? 'pass' : 'warn'">
            {{ doctor.installedCount }}/{{ doctor.totalCount }} {{tr('installed')}} · {{ doctor.platform }} · Node {{ doctor.nodeVersion }}
          </span>
        </div>

        <div v-if="!doctor" class="list-card">
          <div class="list-card-detail">{{ tr('Scanning…') }}</div>
        </div>

        <div v-else class="sys-tool-grid">
          <div
            v-for="t in [...doctor.tools].sort((a,b)=>Number(a.installed)-Number(b.installed))"
            :key="t.id"
            class="sys-tool-card"
            :class="{ missing: !t.installed || t.compatible === false }"
          >
            <div class="list-card-head">
              <span style="font-weight: 700; font-size: 13px;">{{ t.name }}</span>
              <span class="pill" :class="t.installed && t.compatible !== false ? 'pass' : t.tier === 'core' ? 'fail' : 'warn'">
                {{ t.compatible === false ? "INCOMPATIBLE" : t.installed ? "READY" : t.tier.toUpperCase() }}
              </span>
            </div>
            <div class="list-card-detail" style="margin-top: 4px; color: var(--text-main);">
              {{ t.role }}
            </div>
            <div class="sys-tool-meta">
              <span v-if="t.version">{{ t.version }}</span>
              <span v-else-if="!t.installed" style="color: var(--amber);">{{ t.installHint }}</span>
              <span v-if="t.path" class="mono-truncate" :title="t.path">{{ t.path }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Multi-Project QA Matrix -->
      <section class="sys-section">
        <div class="sys-section-head">
          <h2>
            <StudioIcon name="shield" :size="16" style="color: var(--green);" />
            {{tr('Project checks')}} ({{ projects.length }})
          </h2>
        </div>

        <div class="sys-table-wrap">
          <table class="sys-table">
            <thead>
              <tr>
                <th>{{ tr('Asset') }}</th>
                <th>{{ tr('Workspace') }}</th>
                <th>{{ tr('Parts / Joints') }}</th>
                <th>{{ tr('Geometry QA') }}</th>
                <th>{{ tr('Texture / PBR QA') }}</th>
                <th>{{ tr('Sim / Screens') }}</th>
                <th style="text-align: right;">{{ tr('Action') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in projects" :key="p.id">
                <td>
                  <div style="display: flex; align-items: center; gap: 9px;">
                    <img
                      v-if="p.thumbnailUrl"
                      :src="p.thumbnailUrl"
                      :alt="p.name"
                      class="sys-row-thumb"
                      loading="lazy"
                    />
                    <div>
                      <div style="font-weight: 600; color: var(--text-main);">
                        {{ p.displayName || humanizeLabel(p.name) }}
                      </div>
                      <div style="font-size: 11px; color: var(--text-dim);">
                        {{ (p.taxonomy || []).map(humanizeLabel).join(" / ") || humanizeLabel(p.category) }}
                      </div>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="cap-chip">{{ humanizeLabel(p.workspace) }}</span>
                </td>
                <td class="mono-cell">
                  {{ p.summary.parts }}p · {{ p.summary.joints }}j
                </td>
                <td>
                  <span
                    class="pill"
                    :class="p.summary.geoPassed === true ? 'pass' : p.summary.geoPassed === false ? 'fail' : ''"
                  >
                    {{
                      p.summary.geoPassed === true
                        ? "PASS (0 P0)"
                        : p.summary.geoPassed === false
                          ? `FAIL (${p.summary.geoP0 ?? "?"} P0)`
                          : "PENDING"
                    }}
                  </span>
                </td>
                <td>
                  <span
                    class="pill"
                    :class="p.summary.texPassed === true ? 'pass' : p.summary.texPassed === false ? 'fail' : ''"
                  >
                    {{
                      p.summary.texPassed === true
                        ? "PASS (0 P0)"
                        : p.summary.texPassed === false
                          ? `FAIL (${p.summary.texP0 ?? "?"} P0)`
                          : "PENDING"
                    }}
                  </span>
                </td>
                <td>
                  <span v-if="p.displayCount && p.displayCount > 0" class="cap-chip cyan">
                    {{ p.displayCount }} {{ tr('Display') }}{{ p.displayCount > 1 ? "s" : "" }}
                  </span>
                  <span v-else-if="p.hasSim" class="cap-chip cyan">{{ tr('Live Sim') }}</span>
                  <span v-else style="color: var(--text-dim); font-size: 11px;">{{ tr('Static') }}</span>
                </td>
                <td style="text-align: right;">
                  <button class="btn ctrl-sm" @click="$emit('open-project', p.id)">
                    {{ tr('Inspect') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Registered Workspaces -->
      <section class="sys-section">
        <div class="sys-section-head">
          <h2>
            <StudioIcon name="folder" :size="16" style="color: var(--cyan);" />
            {{tr('Linked Workspaces')}} ({{ workspaces.length }})
          </h2>
        </div>
        <div v-if="workspaces.length === 0" class="list-card">
          <div class="list-card-detail">
            {{tr('No linked workspaces')}}
          </div>
        </div>
        <div v-else class="sys-tool-grid">
          <div v-for="w in workspaces" :key="w.slug" class="sys-tool-card">
            <div class="list-card-head">
              <span style="font-weight: 700;">{{ w.name || humanizeLabel(w.slug) }}</span>
              <button
                class="tiny-btn"
                :title="tr('Unlink workspace')"
                @click="$emit('unlink-workspace', w.slug)"
              >
                <StudioIcon name="trash" :size="12" />
              </button>
            </div>
            <div class="sys-tool-meta" style="margin-top: 4px;">
              <span class="mono-truncate" :title="w.rootDir">{{ w.rootDir }}</span>
            </div>
            <div v-if="w.description" class="list-card-detail" style="margin-top: 6px;">
              {{ w.description }}
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import type { DoctorReport, ProjectSummary, UpdateCheckReport, WorkspaceEntry } from "../types";

defineProps<{
  connected:boolean; handle?: string;
  doctor: DoctorReport | null;
  updates?: UpdateCheckReport | null;
  checkingUpdates?: boolean;
  projects: ProjectSummary[];
  workspaces: WorkspaceEntry[];
}>();

defineEmits<{
  (e:"connect"):void;
  (e: "refresh-doctor"): void;
  (e: "check-updates"): void;
  (e: "open-updates"): void;
  (e: "open-project", id: string): void;
  (e: "open-setup"): void;
  (e: "unlink-workspace", slug: string): void;
}>();
</script>
