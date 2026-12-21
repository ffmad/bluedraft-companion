<template>
  <Teleport to="body">
    <dialog ref="dialog" aria-labelledby="switch-title" @close="emit('close')" @click.self="close" @keydown.stop>
      <article>
        <header>
          <h2 id="switch-title">{{tr("Meet Switch")}}</h2>
          <button class="round" autofocus :aria-label="tr('Close')" @click="close"><Icon name="x" :size="19"/></button>
        </header>
        <div class="stage">
          <canvas ref="canvas" :tabindex="ready?0:-1" :aria-label="tr('Switch in 3D. Drag or use left and right arrows to rotate.')"
            :class="{ready}" @pointerdown="grab" @pointermove="drag" @lostpointercapture="pointer=null"
            @keydown.left.prevent="rotate(-.2)" @keydown.right.prevent="rotate(.2)" @keydown.home.prevent="rotate(-yaw)"/>
          <img v-if="!ready" src="/icons/icon-512.png" alt="Switch"/>
          <button class="round reset" v-if="Math.abs(yaw)>.02" @click="rotate(-yaw)" :aria-label="tr('Reset view')"><Icon name="refresh" :size="17"/></button>
          <span class="hint" v-else-if="ready && !touched">{{tr("Drag to turn")}}</span>
        </div>
        <section v-if="ready" aria-label="Animation">
          <div class="takes">
            <button v-for="clip of takes" :key="clip" :aria-pressed="id===clip" @click="select(clip)">{{tr(clip==='leap'?'Leap':'Curious')}}</button>
          </div>
          <div class="player">
            <button class="round" @click="playing?pause():play()" :aria-label="tr(playing?'Pause':'Play')"><Icon :name="playing?'pause':'play'"/></button>
            <input type="range" min="0" max="1000" step="1" :aria-label="tr('Animation position')" :value="Math.round(position*1000)"
              @input="scrub" :aria-valuetext="Math.round(position*100)+'%'"/>
          </div>
        </section>
        <p v-else role="status">{{error || tr('Opening Switch…')}}</p>
        <footer>
          <button class="open" :disabled="!file" @click="useProject">{{tr("Open project")}}<Icon name="arrow-right" :size="17"/></button>
        </footer>
      </article>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { tr } from "../i18n";
import Icon from "./StudioIcon.vue";
import { openSwitch, switchStage, type Take } from "../atelier/switch";
const emit = defineEmits<{ close:[]; open:[file: File] }>();
const dialog = ref<HTMLDialogElement>(), canvas = ref<HTMLCanvasElement>();
const file = shallowRef<File>();
const ready = ref(false), touched = ref(false), playing = ref(false), error = ref("");
const takes: Take[] = ["leap","curious"];
const id = ref<Take>("leap"), position = ref(0), yaw = ref(0);
const lifetime = new AbortController();
let stage: Awaited<ReturnType<typeof switchStage>> | undefined;
let raf = 0, previous = 0;
let pointer: number | null = null, lastX = 0;
function draw(){ stage?.seek(id.value,position.value,yaw.value); }
function pause(){ playing.value=false; cancelAnimationFrame(raf); }
function step(now: number) {
  if (!stage || !playing.value) return;
  position.value = Math.min(1, position.value + Math.max(0,Math.min(64,now-previous))/(stage.duration(id.value)*1000));
  previous = now;
  draw();
  if (position.value>=1) pause();
  else raf = requestAnimationFrame(step);
}
function play() {
  if (!stage || playing.value) return;
  if (position.value>=1) position.value=0;
  playing.value=true; previous=performance.now();
  raf=requestAnimationFrame(step);
}
function select(take: Take){ pause(); id.value=take; position.value=0; draw(); play(); }
function scrub(e: Event){ pause(); position.value=(e.target as HTMLInputElement).valueAsNumber/1000; draw(); }
function rotate(delta: number){ pause(); touched.value=true; yaw.value+=delta; draw(); }
function grab(e: PointerEvent) {
  if (!ready.value || !e.isPrimary || e.button!==0) return;
  pause(); pointer=e.pointerId; lastX=e.clientX; canvas.value!.setPointerCapture(pointer);
}
function drag(e: PointerEvent) {
  if (pointer!==e.pointerId) return;
  rotate((e.clientX-lastX)*.013); lastX=e.clientX;
}
function close(){ dialog.value?.close(); }
function useProject(){ if(file.value){ close(); emit("open",file.value); } }
onMounted(async()=>{
  dialog.value?.showModal();
  try {
    file.value=await openSwitch(lifetime.signal);
    const view=await switchStage(canvas.value!,file.value,lifetime.signal);
    if (lifetime.signal.aborted) return view.dispose();
    stage=view; draw(); ready.value=true;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) play();
  } catch {
    if (!lifetime.signal.aborted) error.value=tr(file.value?"3D preview unavailable. You can still open the project.":"Couldn’t load Switch. Try again.");
  }
});
onBeforeUnmount(()=>{ pause(); lifetime.abort(); stage?.dispose(); });
</script>

<style scoped>
dialog{padding:0;border:0;background:none;margin:auto;max-width:none;max-height:100dvh;width:min(550px,calc(100vw - 24px));color:#112636;font-family:var(--font-sans);border-radius:28px;box-shadow:0 26px 110px #09203948}
dialog::backdrop{background:#0616356b;backdrop-filter:blur(14px)}
article{background:radial-gradient(ellipse at 50% 38%,white 32%,#f6fafc 67%,#edf4fb);border-radius:inherit;padding:14px 24px 22px}
header,button,section,.player,.takes,footer{display:flex;align-items:center}
header{justify-content:space-between}
h2{margin:0;letter-spacing:-.7px;font-size:21px;font-weight:610}
button{cursor:pointer;justify-content:center;color:inherit;min-height:44px;font:600 14px var(--font-sans);border:0;background:transparent;gap:10px}
button:focus-visible,canvas:focus-visible,input:focus-visible{outline:3px solid #225bff;outline-offset:1px}
.round{background:#dfebf3aa;border-radius:50%;width:44px;flex:none}
.round:hover{background:#cfdfed}
.stage{position:relative;height:clamp(145px,calc(100dvh - 260px),min(416px,86vw))}
.stage:before{content:"";position:absolute;bottom:4%;height:8%;width:58%;left:21%;background:radial-gradient(ellipse,#09293927,transparent 66%);filter:blur(5px)}
canvas{display:block;position:relative;width:100%;height:100%;touch-action:none;cursor:grab;opacity:0;border-radius:22px}
canvas.ready{opacity:1}canvas:active{cursor:grabbing}
.stage img{position:absolute;left:50%;top:50%;width:45%;max-height:100%;object-fit:contain;transform:translate(-50%,-50%)}
.hint,.reset{position:absolute;right:0;bottom:4px}
.hint{font-size:12px;color:#496373;pointer-events:none}
section{gap:16px;justify-content:space-between;padding:8px 0 20px}
.takes{background:#e3ecf3;border-radius:26px;gap:2px;padding:3px}
.takes button{border-radius:24px;padding:0 20px}
.takes [aria-pressed=true]{background:white;box-shadow:0 2px 5px #14284619}
.player{flex:1;gap:12px}
.player button{background:#112636;color:white}
input{accent-color:#1957f6;cursor:pointer;flex:1;min-width:0;width:100%;height:44px;margin:0}
.open{background:#1755f5;color:white;width:100%;border-radius:15px;min-height:50px;font-size:15px}
.open:hover{background:#1144d3}
p{font-size:14px;text-align:center}
@media(max-width:480px){article{padding:12px 16px 16px}section{flex-direction:column;gap:10px;padding:10px 0 14px}.player{width:100%}.stage{height:clamp(138px,calc(100dvh - 292px),92vw)}}
@media(prefers-reduced-motion:no-preference){dialog[open]{animation:arrive .24s ease-out}@keyframes arrive{from{opacity:0;transform:translateY(12px) scale(.97)}}}
</style>

