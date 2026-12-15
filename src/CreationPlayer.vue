<template>
  <CreationFilm
    v-if="film"
    :source="source"
    :label="label"
    project=""
    :look="settings" @preview-look="settings=$event"
    :preview-player="preview"
    :live="film.live"
    :hands-first="film.hands"
    :mix="mix"
    @mix="remember"
    @close="film = undefined"
  />
  <CreationCover
    v-else
    :source="source"
    :label="label"
    :look="settings"
    :prepared="false"
    :preview="false"
    :focused="true"
    :portable="true"
    :options="[]"
    selection=""
    @film="(live) => (film = { live, hands: false })"
    @explore="film = { live: false, hands: true }"
  />
</template>

<script setup lang="ts">
// Standalone player. No server, registry, source paths, run tokens or project ID.
import { shallowRef } from "vue";
import CreationCover from "./components/CreationCover.vue";
import CreationFilm from "./components/CreationFilm.vue";
import { tr } from "./i18n";
import type { Take } from "./creation/take";
import type { Settings } from "../packages/design-brain/shaders.mjs";
const props = defineProps<{ source: string | ArrayBuffer; look:Settings; preview?:boolean }>();
const settings = shallowRef(props.look);
const label = tr("Creation film");
const film = shallowRef<{ live: boolean; hands: boolean }>();
const mix = shallowRef<{ take: Take; enabled: boolean }>();
function remember(take: Take, enabled: boolean) {
  mix.value = { take, enabled };
}
</script>

<style>
:root {
  color-scheme: dark;
  font-family:
    Inter,
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    sans-serif;
  background: #030914;
  color: #fcfdff;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  overflow: hidden;
}
h1,
h2,
p {
  margin: 0;
}
button,
input,
select {
  color: inherit;
  font: inherit;
}
button {
  border: 0;
  background: none;
  cursor: pointer;
  padding: 0;
}
button:disabled {
  cursor: default;
}
canvas {
  display: block;
}
</style>
