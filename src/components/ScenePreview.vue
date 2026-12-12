<template>
  <div ref="root" class="scene-preview">
    <StudioIcon name="layers" :size="52" />
    <img v-if="snapshot" :src="snapshot" alt="" />
    <ProjectView v-else-if="data" :model="data" :thumbnail="true" @thumbnail="finish" />
  </div>
</template>
<script setup lang="ts">
import { ref, defineAsyncComponent, onMounted, onBeforeUnmount } from "vue";
import StudioIcon from "./StudioIcon.vue";
const ProjectView = defineAsyncComponent(() => import("@bluedraft/viewer/ProjectView.vue"));
const props = defineProps<{ entry: string }>();
const root = ref<HTMLElement>(),
  data = ref(""),
  snapshot = ref("");
const controller = new AbortController();
let observer: IntersectionObserver;
function finish(image: string) {
  snapshot.value = image;
  data.value = "";
}
onMounted(() => {
  observer = new IntersectionObserver(async (entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    observer.disconnect();
    try {
      const res = await fetch("/api/portable/" + encodeURIComponent(props.entry) + "/preview", {
        signal: controller.signal,
      });
      if (res.ok) data.value = (await res.json()).model || "";
    } catch {
      /* Fall back to the assembly icon. */
    }
  });
  observer.observe(root.value!);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  controller.abort();
});
</script>
