<template>
  <section class="marks" :aria-label="tr('Image marks')">
    <div class="row">
      <div class="tools" role="group" :aria-label="tr('New mark')">
        <button type="button" v-for="k in tools" :key="k" :disabled="busy || incomplete || draft.length >= 64"
          :aria-pressed="tool === k" :style="{ '--ink': colors[k] }" @click="start(k)">
          <i></i>{{ tr(names[k]) }}
        </button>
      </div>
      <select :value="index" :disabled="busy || !draft.length || incomplete" :aria-label="tr('Edit mark')"
        @change="select(Number(($event.target as HTMLSelectElement).value))">
        <option :value="-1">{{ tr("New mark") }}</option>
        <option v-for="(mark, i) in draft" :value="i" :key="i">{{ i + 1 }} · {{ tr(names[mark.kind]) }}</option>
      </select>
    </div>
    <div class="row">
      <button v-if="suggestions.length" class="suggest" type="button" :aria-pressed="picking"
        :disabled="busy || !loaded || incomplete || draft.length >= 64" @click="picking = !picking">
        {{ tr("Suggested edges") }}
      </button>
      <button v-if="picking && draft.length" type="button" :aria-pressed="nearby" @click="nearby=!nearby">
        {{ tr("Near marks") }}
      </button>
      <p v-if="picking">{{ available.length }} · {{ tr("Pick a dashed line to add it.") }}</p>
      <p v-else>{{ tr(hints[tool]) }}</p>
    </div>
    <div class="canvas" :style="{ aspectRatio:size.join(' / '), maxWidth:(46 * size[0] / size[1]) + 'dvh' }">
      <img :src="url" :alt="tr('Reference')" draggable="false" @load="loaded=true" @error="failed=true"/>
      <svg ref="surface" :viewBox="'0 0 ' + size.join(' ')" preserveAspectRatio="none"
        role="application" :aria-label="tr('Image marks')" :aria-description="tr('Move with arrow keys. Enter adds a point.')"
        tabindex="0" @pointerdown="begin" @pointermove="move" @pointerup="end" @pointercancel="end"
        @lostpointercapture="end" @keydown="keys" @blur="cursor=null">
        <g v-if="picking">
          <g v-for="(points, i) in available" :key="i" tabindex="0" role="button" class="proposal"
            :aria-label="tr('Add edge {n}', { n:i+1 })" @pointerdown.stop @click.stop="accept(points)"
            @keydown.enter.prevent.stop="accept(points)" @keydown.space.prevent.stop="accept(points)">
            <polyline :points="points.join(' ')" fill="none" stroke="transparent" stroke-width="11" vector-effect="non-scaling-stroke" />
            <polyline :points="points.join(' ')" fill="none" stroke-dasharray="5 4" stroke-width="2" vector-effect="non-scaling-stroke" />
          </g>
        </g>
        <g v-for="(mark, i) in draft" :key="i" :stroke="colors[mark.kind]" :opacity="index<0 || index===i ? 1 : .72"
          fill="none" stroke-linecap="round" stroke-linejoin="round" pointer-events="none">
          <polyline v-if="minPoints(mark.kind) === 2" :points="mark.points_px.join(' ')"
            :stroke-width="2 * (mark.radius_px ?? (mark.kind === 'edge' ? 1 : 2))" stroke-opacity=".45" />
          <component :is="minPoints(mark.kind) === 2 ? 'polyline' : 'polygon'"
            :points="outline(mark).join(' ')" :fill="minPoints(mark.kind) === 2 ? 'none' : colors[mark.kind]"
            :stroke-dasharray="mark.kind==='unknown' ? '4,4' : undefined" fill-opacity=".18"
            stroke-width="2" vector-effect="non-scaling-stroke" />
          <circle v-if="i===index" v-for="([x,y], p) in mark.points_px" :key="p" :cx="x" :cy="y" :r="handle"
            fill="#10202d" stroke-width="2" vector-effect="non-scaling-stroke" />
        </g>
        <circle v-if="cursor" :cx="cursor[0]" :cy="cursor[1]" :r="handle * 1.5" fill="none"
          stroke="white" stroke-width="2" vector-effect="non-scaling-stroke"/>
      </svg>
    </div>
    <p v-if="failed" role="alert">{{ tr("This reference is unavailable.") }}</p>
    <div class="row commands">
      <button type="button" @click="undo" :disabled="busy || !history.length">{{ tr("Undo") }}</button>
      <button type="button" @click="remove" :disabled="busy || !active">{{ tr("Remove mark") }}</button>
      <button type="button" @click="start(tool)" :disabled="busy || !active || incomplete">{{ tr("Finish mark") }}</button>
      <label v-if="active && tool!=='unknown'">
        {{ tr(tool === "lattice" ? "Pitch (px)" : "Radius (px)") }}
        <input type="number" :disabled="busy" :min="tool === 'lattice' ? 1 : 0.001" :max="tool==='lattice' ? 256 : 64"
          step="any" :key="index" :value="tool==='lattice' ? active.pitch_px ?? 6 : active.radius_px ?? (tool==='keep_open' ? 2 : 1)"
          @change="setSize" />
      </label>
      <button type="button" class="save" @click="emit('save',draft)" :disabled="busy || !dirty || !loaded || incomplete">
        {{ tr("Save marks") }}
      </button>
    </div>
    <p role="status">
      {{ draft.length }} / 64 · {{ size.join(" × ") }} px
      <span v-if="incomplete">{{ active.points_px.length < minPoints(tool)
        ? tr("Add at least {n} points.", { n:minPoints(tool) }) : tr("Check points and dimensions.") }}</span>
      <span v-else-if="dirty">{{ tr("Unsaved marks") }}</span>
      <span v-else-if="draft.length">{{ tr("Saved locally") }}</span>
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { tr } from "../i18n";
import { imagePoint, maxPoints, minPoints, outline, tools, validMark, type Point, type Mark, type Kind } from "../utils/spatialMarks";

const props = defineProps<{ suggestions: Point[][]; marks: Mark[]; size: Point; url: string; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean]; save: [Mark[]] }>();
const names = { edge:"Edge", keep_open:"Keep open", unknown:"Unknown", lattice:"Lattice", plate:"Plate" };
const colors = { edge:"#45dcfc", keep_open:"#ff7357", unknown:"#ffd76a", lattice:"#6cec96", plate:"#c499ff" };
const hints = {
  edge:"Click along the edge. Drag a point to adjust it.",
  keep_open:"Trace the gap that must stay open. Radius sets the clearance.",
  unknown:"Outline the area that was hidden from view.",
  lattice:"Outline the repeated pattern. Pitch sets the spacing.",
  plate:"Pick both ends of one side and a point on the opposite side.",
};
const surface = ref<SVGSVGElement>();
const loaded = ref(false), failed = ref(false);
const cursor = ref<Point | null>(null);
const draft = ref<Mark[]>(JSON.parse(JSON.stringify(props.marks)));
const picking = ref(false), nearby = ref(true);
const available = computed(() => {
  const existing = new Set(draft.value.filter(m=>m.kind==="edge").map(m=>m.points_px.join(" ")));
  const unused = props.suggestions.filter(([a,b])=>!existing.has([a,b].join(" ")) && !existing.has([b,a].join(" ")));
  if (!nearby.value || !draft.value.length) return unused;
  // Restrict only the overlay, never the evidence or the saved marks.
  const points = draft.value.flatMap(m=>m.points_px);
  const x=points.map(p=>p[0]), y=points.map(p=>p[1]);
  const pad=Math.max(...props.size)*.04;
  const x0=Math.min(...x)-pad, x1=Math.max(...x)+pad;
  const y0=Math.min(...y)-pad, y1=Math.max(...y)+pad;
  return unused.filter(line=>line.every(([u,v])=>x0<=u && u<=x1 && y0<=v && v<=y1));
});
function accept(points: Point[]) {
  if (!picking.value || props.busy || incomplete.value || draft.value.length >= 64) return;
  remember();
  draft.value.push({kind:"edge",points_px:points.map(([x,y])=>[x,y])});
  select(draft.value.length-1);
  surface.value?.focus();
}
const index = ref(-1), tool = ref<Kind>("keep_open");
const active = computed(() => draft.value[index.value]);
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(props.marks));
const incomplete = computed(() => !!active.value && !validMark(active.value, props.size));
const handle = computed(() => Math.max(...props.size) * .008);
const history = ref<{ marks:string; index:number; tool:Kind }[]>([]);
watch(dirty, changed => emit("dirty", changed));

function remember() {
  history.value.push({ marks:JSON.stringify(draft.value), index:index.value, tool:tool.value });
  if (history.value.length > 48) history.value.shift();
}
function undo() {
  if (props.busy) return;
  picking.value = false;
  const previous = history.value.pop();
  if (!previous) return;
  draft.value = JSON.parse(previous.marks);
  index.value = previous.index;
  tool.value = previous.tool;
}
function select(i:number) {
  picking.value = false;
  index.value = i;
  if (active.value) tool.value = active.value.kind;
}
function start(kind:Kind) {
  select(-1);
  tool.value = kind;
}
function remove() {
  remember();
  draft.value.splice(index.value,1);
  select(-1);
}
function setSize(event:Event) {
  const input = event.target as HTMLInputElement;
  if (!input.value || !input.validity.valid) {
    input.value=String(tool.value==="lattice" ? active.value.pitch_px ?? 6 : active.value.radius_px ?? (tool.value==="keep_open" ? 2 : 1));
    return;
  }
  remember();
  active.value[tool.value === "lattice" ? "pitch_px" : "radius_px"] = Number(input.value);
}
function add(point:Point) {
  if (active.value?.points_px.length >= maxPoints(tool.value) || (!active.value && draft.value.length >= 64)) return;
  remember();
  if (!active.value) {
    index.value = draft.value.length;
    draft.value.push({ kind:tool.value, points_px:[] });
  }
  active.value.points_px.push(point);
}
let drag: { pointer:number; vertex:number; changed:boolean } | null = null;
function begin(e:PointerEvent) {
  if (picking.value || props.busy || !loaded.value || e.button !== 0 || !surface.value || drag) return;
  cursor.value = null;
  const box = surface.value.getBoundingClientRect();
  const [x,y] = imagePoint(box, props.size, e.clientX, e.clientY);
  // A fixed on-screen grab radius remains usable on small images and touch displays.
  const vertex = active.value?.points_px.findIndex(([u,v]) =>
    Math.hypot((u-x)*box.width/props.size[0], (v-y)*box.height/props.size[1]) <= (e.pointerType==="touch" ? 12 : 7)) ?? -1;
  if (vertex < 0) return add([x,y]);
  drag = { pointer:e.pointerId, vertex, changed:false };
  surface.value.setPointerCapture(e.pointerId);
}
function move(e:PointerEvent) {
  if (props.busy || drag?.pointer !== e.pointerId || !surface.value || !active.value) return;
  if (!drag.changed) { remember(); drag.changed=true; }
  active.value.points_px[drag.vertex] = imagePoint(surface.value.getBoundingClientRect(), props.size, e.clientX, e.clientY);
}
function end(e:PointerEvent) {
  if (drag?.pointer === e.pointerId) drag = null;
}
function keys(e:KeyboardEvent) {
  if (props.busy || !loaded.value) return;
  if ((e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); return undo(); }
  if (picking.value) return;
  const [w,h] = props.size;
  const [x,y] = cursor.value || [w/2,h/2];
  const step = e.shiftKey ? 10 : 1;
  const delta: Record<string, Point> = { ArrowLeft:[-step,0], ArrowRight:[step,0], ArrowUp:[0,-step], ArrowDown:[0,step] };
  if (e.key==="Enter") { e.preventDefault(); return add([x,y]); }
  if (Object.hasOwn(delta, e.key)) {
    e.preventDefault();
    const [dx,dy]=delta[e.key];
    cursor.value=[Math.max(0,Math.min(w,x+dx)), Math.max(0,Math.min(h,y+dy))];
  }
}
</script>

<style scoped>
.marks { margin:12px 0; border-block:1px solid var(--border-subtle); padding:12px 0; }
.row,.tools,label { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
.tools { flex:1; }
.tools i { display:inline-block; width:8px; height:8px; border-radius:50%; background:var(--ink); margin-right:6px; }
button,select,input { background:var(--bg-elev); color:var(--text-main); border:1px solid var(--border-strong);
  min-height:35px; border-radius:8px; padding:5px 9px; cursor:pointer; font:inherit; font-size:13px; }
button:disabled,select:disabled { opacity:.48; cursor:default; }
button:enabled:hover,button[aria-pressed=true] { border-color:var(--ink,var(--cyan)); }
button[aria-pressed=true] { background:var(--cyan-soft); }
.canvas { position:relative; margin:auto; background:#121921; }
img,svg { position:absolute; inset:0; width:100%; height:100%; display:block; }
img { image-orientation:none; user-select:none; }
svg { cursor:crosshair; touch-action:none; }
input { width:65px; }
.proposal { cursor:pointer; stroke:#f9f6d5; filter:drop-shadow(0 1px 1px black); }
.proposal:hover,.proposal:focus { stroke:#5dfcda; outline:none; }
.proposal:is(:hover,:focus) polyline:last-child { stroke-width:4; stroke-dasharray:none; }
.commands { margin-top:10px; }
.save { margin-left:auto; background:var(--primary-bg); color:white; }
p { font-size:13px; color:var(--text-muted); margin:7px 0; }
p span { color:var(--cyan); margin-left:8px; }
[role=alert] { color:var(--amber); }
</style>
