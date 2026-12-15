<script setup lang="ts">
import { computed } from "vue";
import { Box3, Vector3 } from "three";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import { workspace } from "./context";
import { partLabel } from "../../packages/viewer/assembly";
import { humanizeLabel } from "../utils/labels";
import { preferStill } from "../../packages/viewer/cameraPath";
import { partDriver, closeIn } from "./detail";
import { MAX_CUES } from "./actions";
import { uid } from "./timeline";
const s = workspace(),
  { reel, picked, selection, object, motion, panel, pose } = s;
const part = computed(() => selection.value?.parts[picked.value?.part ?? -1]);
const name = computed(() => {
  const a = selection.value,
    p = part.value;
  if (!a || !p) return "";
  const title = humanizeLabel(partLabel(p.partId));
  return a.linked ? a.label + " · " + title : title || a.label;
});
const driver = computed(() => {
  const a = selection.value,
    p = part.value;
  if (!a || !p || motion.value?.track) return;
  const id = partDriver(p.mesh, a.rig, motion.value?.joints);
  return id ? a.joints.find((j) => j.id === id && !j.driven_by) : undefined;
});
function dismiss() {
  picked.value = undefined;
}
function focus() {
  const camera = pose.value?.camera,
    t = picked.value,
    p = part.value;
  if (!t || !p || !camera || reel.value?.track) return;
  const dimensions = new Box3().setFromObject(p.mesh, true).getSize(new Vector3()).toArray();
  const size = Math.max(...dimensions);
  dismiss();
  s.cameraTo(closeIn(camera, t.point, size, s.ratio.value));
}
function follow() {
  const feature = picked.value?.feature;
  if (!feature || !reel.value) return;
  dismiss();
  s.tool.value = "orbit";
  s.edit(() => ({ ...reel.value!, track: feature }));
  s.say("Tracking this surface through the take.");
}
function motionHere() {
  const actor = selection.value,
    d = reel.value,
    j = driver.value;
  if (!actor || !d) return;
  dismiss();
  s.pause();
  panel.value = "actions";
  if (!j || !object.value) return;
  const found = d.cues?.find((c) => c.actor === actor.id && c.kind === "joint" && c.joint === j.id);
  if (found) {
    s.activeCue.value = found.id;
    s.seek(Math.round((s.duration.value * (found.start + found.end)) / 2));
    return;
  }
  const [lo, hi] = j.range,
    p = object.value.joints[j.id] ?? lo,
    amount = Math.abs(p - lo) > Math.abs(p - hi) ? lo : hi;
  const [a, b] = s.range.value;
  const id = uid(),
    duration = s.duration.value;
  s.cue({ id, actor: actor.id, kind: "joint", joint: j.id, start: a / duration, end: b / duration, amount });
  s.activeCue.value = id;
  s.seek(a);
  if (!preferStill()) s.play();
}
</script>
<template>
  <div class="point-tools" v-if="picked && part && reel" :aria-label="name" role="group">
    <strong :title="name">{{ name }}</strong>
    <button v-if="!reel.track" class="frame-here" @click="focus" :title="tr('Focus')">
      <Icon name="focus" :size="16" />{{ tr("Focus") }}
    </button>
    <button v-if="picked.feature" class="track-here" @click="follow" :title="tr('Track')">
      <Icon name="compass" :size="16" />{{ tr("Track") }}
    </button>
    <button
      class="act-here primary"
      @click="motionHere"
      :disabled="!!driver && (reel.cues?.length ?? 0) >= MAX_CUES"
    >
      <Icon :name="driver ? 'joint' : 'activity'" :size="16" />{{ tr(driver ? "Move part" : "Actions") }}
    </button>
    <button @click="dismiss" class="part-dismiss" :aria-label="tr('Close')"><Icon name="x" :size="16" /></button>
  </div>
</template>
<style scoped>
.point-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: calc(var(--view-inset) + 57px);
  width: max-content;
  border-radius: 15px;
  pointer-events: auto;
  max-width: calc(100% - 16px);
  background: #191c22f7;
  color: white;
  box-shadow: 0 3px 20px #0003;
  border: 1px solid #ffffff22;
}
.point-tools strong {
  margin: 0 8px;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 178px;
  min-width: 0;
}
.director .point-tools button {
  padding: 0 9px;
  display: flex;
  gap: 6px;
  flex: none;
  justify-content: center;
}
.director .point-tools .part-dismiss {
  padding: 0;
  min-width: 30px;
}
@container orbit (max-width:560px) {
  .point-tools {
    width: max-content;
    display: grid;
    grid-template-columns: auto auto auto auto;
    grid-template-rows: auto auto;
    row-gap: 0;
  }
  .point-tools strong {
    grid-column: 1/-1;
    max-width: calc(100cqw - 68px);
    line-height: 26px;
    text-align: center;
  }
  .director .point-tools button {
    font-size: 12px;
    white-space: normal;
    min-height: 38px;
    line-height: 1.1;
    padding: 5px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
}
@container orbit (max-height:400px) {
  .point-tools {
    bottom: 6px;
  }
}
</style>
