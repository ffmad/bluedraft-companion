<template>
  <div class="studio-page-scroll">
    <div class="studio-page-container">
      <section class="settings-lead">
        <h1>{{tr("Settings")}}</h1>
        <p>{{tr("Choose how you create and where your work lives.")}}</p>
      </section>
      <div class="settings-rows">
        <section v-if="catalog.local">
          <StudioIcon name="sparkles"/>
          <div><h2>{{tr("AI model")}}</h2>
            <p>{{tr("Used for new builds. You can change it before you start.")}}</p>
          </div>
          <DesktopPicker :catalog="catalog" :photos="false" :disabled="catalog.state.initializing" />
        </section>
        <section>
          <StudioIcon name="folder"/>
          <div><h2>{{tr("Workspaces")}}</h2>
            <p>{{tr("Bring an existing folder into Projects.")}}</p>
          </div>
          <button class="btn" @click="$emit('open-setup')">{{tr("Link Workspace")}}</button>
        </section>
        <section>
          <StudioIcon name="link"/>
          <div><h2>{{tr("BlueDraft Studio")}}</h2>
            <p>{{tr("Manage your account and sharing.")}}</p>
          </div>
          <button class="btn" @click="$emit('connect')">{{connected?'@'+handle:tr("Connect Studio")}}</button>
        </section>
        <section>
          <StudioIcon name="update"/>
          <div><h2>{{tr("Software updates")}}</h2>
            <p>{{tr(checkingUpdates ? "Checking…" : updates?.hasUpdate ? "Update available" : updates?.offline ? "Offline" : updates ? "Up to date" : "Check for updates")}}</p>
          </div>
          <button class="btn" @click="$emit('open-updates')">{{tr("View updates")}}</button>
        </section>
      </div>
      <details class="system-more">
        <summary>{{tr("Advanced")}} · {{tr("Local tools")}}<span v-if="doctor && !doctor.ready"> · {{ tr("Setup needed") }}</span></summary>
        <button class="btn" @click="$emit('refresh-doctor')"><StudioIcon name="refresh" :size="14" /> {{ tr('Re-Scan Tools') }}</button>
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
              <span v-for="(c, idx) in updates.components" :key="c.id">
                <template v-if="idx > 0"> · </template>{{ c.name }}: {{ c.installedVersion ? 'v' + c.installedVersion : '—' }}<template v-if="c.installedShortSha"> ({{ c.installedShortSha }})</template>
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

      </details>
      <details class="system-more"><summary>{{tr("All checks")}} · {{projects.length}}</summary>
      <ModelChecks :projects @open-project="$emit('open-project', $event)" />

      </details>
      <details class="system-more" v-if="workspaces.length">
        <summary>{{tr("Linked Workspaces")}} · {{workspaces.length}}</summary>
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
      </details>
    </div>
  </div>
</template>

<script setup lang="ts">
import DesktopPicker from "./DesktopPicker.vue";
import {useDesktopModels} from "../utils/desktopModels";
import { tr } from "../i18n";
import ModelChecks from "./ModelChecks.vue";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import type { DoctorReport, ProjectSummary, UpdateCheckReport, WorkspaceEntry } from "../types";

const catalog=useDesktopModels();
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

<style scoped>
.studio-page-container{max-width:880px;margin:0 auto}
.settings-lead{margin:24px 0 28px}
.settings-lead h1{font-size:30px;letter-spacing:-.045em;margin:0}
.settings-rows{border:1px solid var(--line);border-radius:20px;background:var(--surface);margin-bottom:22px;box-shadow:0 12px 40px -30px #13264844}
.settings-rows section{padding:22px;display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:14px;align-items:center}
.settings-rows section+section,.system-more+.system-more{border-top:1px solid var(--line)}
.settings-rows section>svg{color:var(--accent)}
.settings-rows h2{font-size:16px;letter-spacing:-.02em;margin:0}
.settings-rows p,.settings-lead p{font-size:14px;color:var(--text-muted);line-height:1.45;margin:5px 0 0}
.settings-rows .btn{justify-self:start;min-height:42px;border-radius:12px;padding:0 16px;font-size:14px;overflow-wrap:anywhere}
.system-more summary{padding:18px 5px;cursor:pointer;font-size:14px;font-weight:600}
.system-more summary span{color:var(--amber)}
@media(max-width:740px){
 .settings-rows section{grid-template-columns:auto minmax(0,1fr);gap:11px;padding:17px}
 .settings-rows section>:last-child{grid-column:2;max-width:100%}
 .settings-lead{margin:6px 0 20px}
}
</style>
