<script setup lang="ts">
import PhysicalLearning from "../brain/PhysicalLearning.vue";
import {previewMotion} from "./responsePreview";
import { ref } from "vue";
import type { Hands } from "./hands";
import Icon from "../components/StudioIcon.vue";
const props = defineProps<{ h: Hands; version: number }>();
defineEmits<{ study: [] }>();
const file = ref<HTMLInputElement>();
const effects = ["Cord", "Fabric", "Cushion", "Water"] as const;
async function load() {
  const f = file.value?.files?.[0];
  if (!f || !file.value) return;
  const h = props.h;
  try {
    if (f.size > 16000000) throw Error("Recording exceeds 16 MB");
    const text = await f.text();
    h.stop();
    h.load(text);
    h.status = "Recording loaded";
    h.save();
  } catch (e) {
    h.status = String(e).slice(0, 82);
    h.c.update();
  }
  file.value.value = "";
}
</script>
<template>
  <section
    class="movement"
    :data-tool="h.tool"
    :data-body="h.active?.def.id"
    :data-paused="h.playing ? 'no' : 'yes'"
    aria-label="Movement"
    @click.stop
    @pointerdown.stop
  >
    <div v-if="h.expanded || h.brainProposal" class="options">
      <template v-if="!h.brainProposal">
      <template v-if="!h.effect">
        <div v-if="h.active" class="line">
          <span>Object</span>
          <select
            aria-label="Move object"
            :value="h.active.def.id"
            @change="h.select(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="b in h.states" :key="b.def.id" :value="b.def.id">{{ b.title }}</option>
          </select>
          <button :disabled="h.brainBusy" @click="h.toggleLock()">{{ h.active.locked ? "Unlock" : "Lock" }}</button>
        </div>
        <div v-if="h.active && !h.active.locked && !h.active.planar && !h.constrained" class="line">
          <button @click="h.turn(-15)">−15°</button>
          <button @click="h.turn(15)">+15°</button>
          <button :class="{ on: h.tool === 'tilt' }" @click="h.setTool('tilt')">Tilt</button>
          <button :class="{ on: h.tool === 'lift' }" @click="h.setTool('lift')">Set height</button>
          <button v-if="h.active.support" @click="h.attach()">
            {{ h.active.attached ? "Detach" : "Attach" }}
          </button>
        </div>
        <div v-if="h.hasRig" class="line">
          <button :class="{ on: h.tool === 'pose' }" @click="h.setTool('pose')">Pose limbs</button>
          <button v-if="h.canWalk" @click="h.walk()">{{ h.walking ? "Stop walk" : "Try step" }}</button>
          <button v-if="h.canSit" @click="h.sit()">Sit</button>
          <button @click="h.c.ambient(true)">Resume clip</button>
        </div>
        <div v-if="h.vehicle" class="line">
          <button @click="h.distance(-0.25)">Reverse</button>
          <button :class="{ on: h.tool === 'drive' }" @click="h.setTool('drive')">Steer &amp; drive</button>
          <button @click="h.distance(0.25)">Forward</button>
        </div>
        <div v-if="h.active && !h.active.locked && !h.active.planar && !h.constrained" class="line">
          <span>Physics</span>
          <button v-if="h.moving" @click="h.stop()">Freeze</button>
          <button v-else @click="h.simulate('fall')">Fall</button>
          <button @click="h.simulate('tip')">Tip</button>
          <button :class="{ on: h.tool === 'push' }" @click="h.setTool('push')">Push</button>
          <button v-if="h.active.def.joints.length" @click="h.simulate('spring')">Spring</button>
        </div>
      </template>
      <div v-if="h.active" class="line">
        <span>Try</span>
        <button
          v-for="k of effects"
          :key="k"
          :class="{ on: h.effect?.kind === k }"
          @click="h.showEffect(k)"
        >
          {{ k }}{{ h.active?.def.properties?.effect === k ? " ✓" : "" }}
        </button>
      </div>
      <div v-if="h.effect" class="line">
        <span>Wind</span>
        <input
          type="range"
          aria-label="Wind"
          :value="h.wind"
          min="-18"
          max="18"
          @input="h.wind = Number(($event.target as HTMLInputElement).value)"
        />
        <button @click="h.endEffect()">Clear study</button>
      </div>
      <div v-if="!h.effect" class="line">
        <button :disabled="!h.future.length" @click="h.redo()">Redo</button>
        <button @click="h.reset()">Reset layout</button>
        <button
          @click="
            h.timeline = true;
            h.expanded = false;
            h.c.update();
          "
        >
          Timeline
        </button>
        <PhysicalLearning v-if="h.active && h.c.projectId && !h.active.locked && !h.active.attached"
          :key="h.active.def.id" :target="h.active.title" :project-id="h.c.projectId" :domains="['slide','swing']"
          :try-response="(d,p)=>previewMotion(h,d,p)" />
        <button v-if="h.active && !h.hasRig" @click="$emit('study')">Pin a change</button>
        <button
          v-if="h.canRemember"
          :disabled="h.brainBusy"
          @click="h.proposeBrainMovement(true)"
        >
          Brain check
        </button>
      </div>
      </template>
      <div v-if="h.brainProposal" class="memory" role="status">
        <strong>{{ h.brainProposal.title }} · Slide → Move and turn</strong>
        <div>{{ h.brainProposal.explanation }}</div>
        <small>{{ h.brainProposal.memoryChangedOutcome
          ? "Your saved movement rule changed this suggestion"
          : "The same suggestion is available without saved memory" }}</small>
        <div class="line">
          <button :disabled="h.brainBusy" @click="h.turn(-15)">−15°</button>
          <button :disabled="h.brainBusy" @click="h.turn(15)">+15°</button>
          <button :disabled="h.brainBusy" @click="h.decideBrainMovement('rejected')">Undo preview</button>
          <button v-if="h.brainProposal.withMemoryUsed" :disabled="h.brainBusy" @click="h.decideBrainMovement('forgotten')">Forget rule</button>
        </div>
        <div class="line">
          <button :disabled="h.brainBusy" @click="h.researchMovement()">Check counterexamples locally</button>
          <small>{{ h.brainProposal.research || "Try locked and unsupported cases without saving or learning" }}</small>
        </div>
        <div class="line">
          <button :disabled="h.brainBusy" @click="h.remember('this_time_only')">This time only</button>
          <button :disabled="h.brainBusy" @click="h.remember('project')">Project memory</button>
          <button :disabled="h.brainBusy" @click="h.remember('personal')">Personal Brain</button>
        </div>
      </div>
      <div v-else-if="h.brainNote" class="memory" role="status">{{ h.brainNote }}</div>
      <small>{{ h.brainBusy ? "Verifying movement…" : h.brainProposal
        ? "Preview only · Drag or turn to try it"
        : h.effect ? "Material preview only · approximate contacts"
        : "Placement saved on this device for this version" }}</small>
    </div>
    <div v-if="h.timeline" class="options">
      <div class="line">
        <button :disabled="h.frames.length < 2" @click="h.play()">
          {{ h.playing ? "Pause" : "Play take" }}
        </button>
        <input
          aria-label="Scrub movement"
          type="range"
          :max="h.duration || 1"
          min="0"
          step=".001"
          :value="h.clock"
          @input="h.seek(Number(($event.target as HTMLInputElement).value))"
        />
        <span>{{ h.clock.toFixed(1) }} / {{ h.duration.toFixed(1) }}s</span>
      </div>
      <template v-if="!h.playing">
        <div class="line">
          <button @click="h.edit('add')">Set pose</button
          ><button title="Add this pose one second later" @click="h.edit('extend')">+1s</button
          ><button :disabled="!h.frames.length" @click="h.edit('remove')">Delete key</button>
          <button :disabled="!h.frames.length" @click="h.edit('slower')">Slower</button
          ><button :disabled="!h.frames.length" @click="h.edit('faster')">Faster</button>
          <button v-if="h.previous.length" @click="h.edit('restore')">Undo edit</button>
        </div>
        <div class="line">
          <button
            :class="{ on: h.smooth }"
            @click="
              h.smooth = !h.smooth;
              h.save();
            "
          >
            Smooth
          </button>
          <button
            :class="{ on: h.follow }"
            @click="
              h.follow = !h.follow;
              h.save();
            "
          >
            Follow
          </button>
          <button @click="file?.click()">Open</button
          ><input type="file" ref="file" hidden accept=".json" @change="load" />
          <button @click="h.export()">Save take</button>
          <button :disabled="h.importing" @click="h.glb()">{{ h.importing ? "Writing…" : "GLB" }}</button>
        </div>
        <small
          >{{ h.frames.length }} keyframes ·
          {{ h.effect ? "Material studies excluded" : "Save take to edit on another device" }}</small
        >
      </template>
    </div>
    <div class="caption" v-if="!h.playing">
      <b>{{ h.chosenName }}</b
      ><span>{{ h.recording ? "Recording · " + h.clock.toFixed(1) + "s" : h.label }}</span>
    </div>
    <div class="actions" v-if="!h.playing">
      <button :class="{ on: h.tool === 'move' }" @click="h.setTool('move')">
        <Icon name="move" :size="17" /><span>Move</span>
      </button>
      <button :disabled="h.brainBusy || h.constrained" :class="{ on: h.tool === 'turn' }" @click="h.setTool('turn')">
        <Icon name="orbit" :size="17" /><span>Turn</span>
      </button>
      <button :disabled="h.brainBusy || !!h.active?.planar || h.constrained" @click="h.lift()"><Icon name="arrow-up" :size="17" /><span>Lift</span></button>
      <button :disabled="h.brainBusy || !!h.active?.planar || h.constrained" @click="h.drop()"><Icon name="arrow-down" :size="17" /><span>Place</span></button>
      <button :disabled="h.brainBusy || (!h.brainProposal && !h.history.length)" aria-label="Undo movement" @click="h.undo()">
        <Icon name="undo" :size="17" /><span>Undo</span>
      </button>
      <button :disabled="h.brainBusy || !!h.brainProposal" :class="{ recording: h.recording }" @click="h.record()">
        <i></i><span>{{ h.recording ? "Stop" : "Record" }}</span>
      </button>
      <button
        v-if="h.timeline"
        aria-label="Close timeline"
        @click="
          h.timeline = false;
          h.stop();
        "
      >
        <Icon name="film" :size="17" /><span>Hide</span>
      </button>
      <button
        v-else
        :class="{ on: h.expanded }"
        :disabled="h.brainBusy || !!h.brainProposal"
        aria-label="Movement options"
        @click="
          h.expanded = !h.expanded;
          h.c.update();
        "
      >
        <Icon name="more" :size="17" /><span>More</span>
      </button>
      <button :disabled="h.brainBusy" class="done" aria-label="Done moving" @click="h.close()">
        <Icon name="check" :size="17" /><span>Done</span>
      </button>
    </div>
  </section>
</template>
<style scoped>
.movement {
  min-width: min(344px, calc(100cqw - 16px));
  --ink: var(--text-main, #172139);
  --soft: color-mix(in srgb, var(--ink) 7%, transparent);
  font-size: 12px;
  color: var(--ink);
  padding: 6px;
  pointer-events: auto;
  max-width: calc(100cqw - 16px);
  border-radius: 21px;
  background: var(--bg-panel, #fff);
  box-shadow:
    0 3px 20px #16365a24,
    0 0 0 1px #55729c19;
  font-variant-numeric: tabular-nums;
}
.actions,
.line,
.caption {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
}
.actions {
  width: 100%;
}
.caption {
  padding: 5px 7px 9px;
  gap: 9px;
}
.caption span,
.caption b {
  white-space: nowrap;
  max-width: 49%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.caption span,
small {
  opacity: 0.74;
}
button,
select {
  font: inherit;
  font-weight: 600;
  min-width: 0;
  color: inherit;
  border: 0;
  border-radius: 11px;
  padding: 8px 10px;
  background: transparent;
  cursor: pointer;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}
.actions button {
  min-height: 40px;
  flex: 1 1 auto;
}
button:hover,
button.on,
.line button,
select {
  background: var(--soft);
}
button.on,
.line button:hover {
  color: #2268ec;
  background: #e3eeff;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
.done,
.done:hover {
  background: #1e59ed;
  color: white;
}
.actions i {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ef484a;
}
.recording i {
  border-radius: 2px;
}
.recording {
  color: #ef484a;
}
.memory {
  max-width: 400px;
  line-height: 1.45;
  padding: 12px;
  border-radius: 10px;
  background: var(--soft);
}
.memory .line {
  margin-top: 10px;
}
.options {
  padding: 6px;
  display: grid;
  gap: 6px;
  max-height: min(40cqh, 320px);
  overflow: auto;
  overscroll-behavior: contain;
}
.line {
  flex-wrap: wrap;
  justify-content: flex-start;
}
.line input[type="range"],
select {
  flex: 1;
  min-width: 70px;
}
.line span {
  padding: 0 6px;
}
.line button {
  flex: 1;
  white-space: nowrap;
}
.options small {
  text-align: center;
  padding: 6px;
}
@container (max-width:760px) {
  .actions button {
    padding: 6px 0;
    flex-direction: column;
    gap: 3px;
    font-size: 10px;
    min-width: 0;
    flex: 1;
    height: 46px;
  }
  .actions {
    gap: 1px;
  }
  .movement {
    width: min(480px, calc(100cqw - 12px));
  }
  .line button {
    min-height: 38px;
    padding: 5px 7px;
  }
  .caption {
    font-size: 11px;
  }
}
@media (prefers-color-scheme: dark) {
  .movement {
    background: var(--bg-panel, #182338);
    color: var(--text-main, #eff6ff);
  }
}
</style>
