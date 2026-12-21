<script setup lang="ts">
import {galleryCover, vModelCover} from "../utils/gallery";
import { tr } from "../i18n";
import StudioIcon from "./StudioIcon.vue";
import { humanizeLabel } from "../utils/format";
import type { ProjectSummary } from "../types";
defineProps<{ projects: ProjectSummary[] }>();
defineEmits<{ 'open-project': [id: string] }>();
</script>
<template>
      <!-- Multi-Project QA Matrix -->
      <section class="sys-section">
        <div class="sys-section-head">
          <h2>
            <StudioIcon name="shield" :size="16" style="color: var(--green);" />
            {{tr('All checks')}} ({{ projects.length }})
          </h2>
        </div>

        <div class="sys-table-wrap">
          <table class="sys-table">
            <thead>
              <tr>
                <th>{{ tr('Model') }}</th>
                <th>{{ tr('Workspace') }}</th>
                <th>{{ tr('Entries / Joints') }}</th>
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
                      v-if="galleryCover(p)" v-model-cover="p"
                      :src="galleryCover(p)"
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
                  {{ p.summary.parts }} {{tr('entries')}} · {{ p.summary.joints }} {{tr('joints')}}
                </td>
                <td :data-title="tr('Geometry')">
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
                <td :data-title="tr('Textures')">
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

</template>
