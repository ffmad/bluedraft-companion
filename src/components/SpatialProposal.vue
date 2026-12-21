<template>
  <div class="option-view">
    <figure :style="{aspectRatio:size.join(' / '), maxWidth:(36 * size[0] / size[1])+'dvh'}">
      <img :src="url" :alt="tr('Source image')" />
      <svg :viewBox="'0 0 '+size.join(' ')" :aria-label="tr('Detected edges and proposed changes')" role="img">
        <g v-for="(group,idx) of layers" :key="idx" :stroke="group.ink"
          :stroke-dasharray="group.inferred ? '5,3':undefined" fill="none">
          <component v-for="(m,i) in group.marks" :key="i" :is="minPoints(m.kind)===2?'polyline':'polygon'"
            :points="outline(m).join(' ')" :fill="minPoints(m.kind)===2?'none':group.ink"
            fill-opacity=".19" :stroke-width="m.kind==='keep_open'? 2*(m.radius_px||1):1.8" :stroke-opacity="m.kind==='keep_open'?.65:1"
            :vector-effect="m.kind==='keep_open'?undefined:'non-scaling-stroke'" stroke-linejoin="round" stroke-linecap="round"/>
        </g>
      </svg>
    </figure>
    <div class="key"><span><i></i>{{tr("Supported")}}</span><span><i></i>{{tr("Inferred")}}</span>
      <span><i></i>{{tr("Keep open")}}</span><span><i></i>{{tr("Unknown")}}</span></div>
    <p v-if="shapeSummary" class="shape-meta">{{ shapeSummary }}</p>
    <div v-for="(question,id) in proposal.questions" :key="id" class="decision">
      <span>{{tr(question)}}</span>
      <div role="group" :aria-label="tr(question)">
        <button type="button" v-for="(label,choice) in labels" :key="choice" :disabled="busy"
          :aria-pressed="answers[id]===choice" @click="answers[id]=choice">{{tr(label)}}</button>
      </div>
    </div>
    <p v-if="blocked" role="status">{{ tr("Leave this review unresolved or change the answer before applying.") }}</p>
    <div class="decision">
      <button type="button" :disabled="busy" @click="$emit('cancel')">{{dismissLabel || tr("Back to drawing")}}</button>
      <button type="button" class="apply" :disabled="busy || blocked || missing" @click="$emit('apply',{...answers})">{{tr("Apply decisions")}}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from "vue";
import {tr} from "../i18n";
import {minPoints,outline,type Mark,type Point} from "../utils/spatialMarks";

export type ShapeTier = { x_lo_px:number; x_hi_px:number; y_lo_px:number; y_hi_px:number };
export type ShapeFeature = ShapeTier & { circular?:boolean; is_cutout?:boolean };
export type ColorSplit = { y_split_frac:number; top_rgb:[number,number,number]; bottom_rgb:[number,number,number] };
export type Offer = {
  proposal_id:string; revision:string; questions:Record<string,string>;
  supported?:Mark[]; inferred_fill?:Mark[]; inferred_cut?:Mark[]; inferred_tips?:Mark[]; island?:Mark[];
  shape?: {
    kind?: string;
    depth_ratio?: number;
    tiers: ShapeTier[];
    features: ShapeFeature[];
    color_split?: ColorSplit | null;
    side_depth_measured?: boolean | null;
  };
};
const props=defineProps<{proposal:Offer;url:string;size:Point;busy:boolean;dismissLabel?:string}>();
defineEmits<{cancel:[];apply:[Record<string,string>]}>();
const labels={yes:"Yes",no:"No",unknown:"Unknown"};
const answers=reactive<Record<string,string>>({});
const missing=computed(()=>Object.keys(props.proposal.questions).some(id=>!answers[id]));
const blocked=computed(()=>answers.relative==="no" || ["relative","damage","split"].some(k=>answers[k]==="unknown"));
const shapeSummary=computed(()=>{
  const s=props.proposal.shape;
  if(!s) return "";
  const bits:string[]=[];
  if(s.kind) bits.push(s.kind.replaceAll("_"," "));
  if(s.tiers?.length) bits.push(`${s.tiers.length} ${s.tiers.length===1?"tier":"tiers"}`);
  if(s.color_split) bits.push("2-tone shell split");
  const circ=(s.features||[]).filter(f=>f.circular && !f.is_cutout).length;
  if(circ) bits.push(`${circ} circular feature${circ===1?"":"s"}`);
  if(s.side_depth_measured && typeof s.depth_ratio==="number") bits.push(`side depth ratio ${s.depth_ratio.toFixed(3)}`);
  return bits.join(" · ");
});
const rectMark = (kind: Mark["kind"], b: ShapeTier): Mark => ({
  kind,
  points_px: [[b.x_lo_px, b.y_lo_px], [b.x_hi_px, b.y_lo_px], [b.x_hi_px, b.y_hi_px], [b.x_lo_px, b.y_hi_px]],
});
const layers=computed(()=>{
  const p=props.proposal;
  const visible=(id:string)=>!answers[id] || answers[id]==="yes";
  if (p.shape) {
    const tiers = (p.shape.tiers || []).map(t => rectMark("plate", t));
    if (p.shape.color_split && p.shape.tiers?.length === 1) {
      const t = p.shape.tiers[0];
      const ys = t.y_lo_px + (1 - p.shape.color_split.y_split_frac) * (t.y_hi_px - t.y_lo_px);
      tiers.push({ kind: "edge", points_px: [[t.x_lo_px, ys], [t.x_hi_px, ys]] });
    }
    const feats = visible("features")
      ? (p.shape.features || []).filter(f => !f.is_cutout).map(f => rectMark("plate", f))
      : [];
    const cutouts = visible("features")
      ? (p.shape.features || []).filter(f => f.is_cutout).map(f => rectMark("keep_open", f))
      : [];
    return [
      {marks: tiers, ink:"#52e5ff"},
      {marks: feats, ink:"#a965ee", inferred:true},
      {marks: cutouts, ink:"#ff624b", inferred:true},
    ];
  }
  const supported = p.supported || [];
  const inferred=[
    ...(visible("plate")?(p.island || []):[]), ...(visible("repeat")?(p.inferred_fill || []):[]),
    ...(visible("repeat")&&visible("split")&&visible("damage")?(p.inferred_tips || []):[])
  ];
  return [
    {marks:supported.filter(m=>m.kind!=="unknown"&&m.kind!=="keep_open"),ink:"#52e5ff"},
    {marks:supported.filter(m=>m.kind==="unknown"),ink:"#ffd25c"},
    {marks:supported.filter(m=>m.kind==="keep_open"),ink:"#ff624b"},
    {marks:inferred,ink:"#a965ee",inferred:true},
    {marks:visible("split")?(p.inferred_cut || []):[],ink:"#ff624b",inferred:true}
  ];
});
</script>

<style scoped>
figure {margin:10px auto;position:relative;width:100%}
img,svg {position:absolute;inset:0;width:100%;height:100%;image-orientation:none}
.key,.key span,.decision,.decision div {display:flex;align-items:center;gap:6px}
.key {justify-content:center;gap:12px;font-size:12px;margin-bottom:10px;flex-wrap:wrap}
.key i {width:10px;height:10px;border-radius:50%;background:#09b6db}
.key span:nth-child(2) i {background:#a965ee}
.key span:nth-child(3) i {background:#ff624b}
.key span:last-child i {background:#ffd25c}
.decision {justify-content:space-between;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--border-subtle)}
button {font:inherit;background:var(--bg-elev);color:var(--text-main);cursor:pointer;border:1px solid var(--border-strong);border-radius:8px;min-height:36px;padding:5px 10px}
button[aria-pressed=true],.apply {background:var(--primary-bg);color:white}
button:disabled {opacity:.5;cursor:default}
p {color:var(--amber)}
.shape-meta {color:var(--text-muted);font-size:12px;text-align:center;margin:0 0 8px}
</style>
