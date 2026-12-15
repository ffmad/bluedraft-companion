<template>
  <figure class="map" v-if="items.length">
    <figcaption>{{ tr("Observed coverage") }} <span>{{ tr("Top view") }} · {{ tr("metres") }}</span></figcaption>
    <svg viewBox="0 0 440 310" role="img" :aria-label="tr('Top view of surfaces, openings and gaps in coverage')">
      <defs>
        <pattern id="spatial-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
          <path d="M0 0V6" stroke="#efaf48" stroke-width="2"/>
        </pattern>
      </defs>
      <g v-for="s in items" :key="s.id">
        <polygon v-if="s.area" :points="s.points" :fill="s.kind==='unknown'?'url(#spatial-hatch)':s.color"
          :fill-opacity="s.kind==='surface'?0.12:0.72" :stroke="s.color" stroke-width="0.6"/>
        <polyline v-else :points="s.points" fill="none" :stroke="s.color"
          :stroke-width="s.kind==='surface'?3:6" :stroke-dasharray="s.kind==='unknown'?'5 4':undefined"/>
        <title>{{ s.label }}</title>
      </g>
      <g v-for="o in objectItems" :key="o.id">
        <circle v-if="o.cyl" :cx="o.cx" :cy="o.cy" :r="o.r" fill="#a965ee" fill-opacity="0.32"
          stroke="#a965ee" stroke-width="1.6"/>
        <rect v-else :x="o.x" :y="o.y" :width="o.w" :height="o.h" fill="#a965ee" fill-opacity="0.24"
          stroke="#a965ee" stroke-width="1.4" stroke-dasharray="4 3"/>
        <title>{{ o.label }}</title>
      </g>
    </svg>
    <div class="legend">
      <span v-for="(v,k) in palette" :key="k"><i :style="{background:v.color}"/>{{ tr(v.name) }}</span>
      <span v-if="objectItems.length"><i style="background:#a965ee"/>{{ tr("Object proxy") }}</span>
    </div>
    <p v-for="(p,i) in openings" :key="i">{{ tr("Opening") }} {{ i+1 }} · {{ p.size_m.map(n=>n.toFixed(3)).join(" × ") }} m · {{ p.views }} {{ tr("viewpoints") }}</p>
    <small v-if="unknown">{{ tr("Dashed areas have no measured surface. Capture another angle before filling them.") }}</small>
  </figure>
</template>

<script setup lang="ts">
import {computed} from "vue";
import {tr} from "../i18n";
const palette = {
  surface:{name:"Surface",color:"#92b2ce"},
  opening:{name:"Rays pass through",color:"#20ba94"},
  unknown:{name:"Unknown",color:"#efaf48"},
} as const;
type Zone=keyof typeof palette;
type Point=[number,number,number];
export type Patch={kind:Zone;center_m:Point;u:Point;v:Point;size_m:[number,number];views:number};
export type ObjectProxy={center_m:Point;size_m:Point;cylindrical_score:number;views:number};
const props=defineProps<{patches:Patch[];objects?:ObjectProxy[]}>();
const openings=computed(()=>props.patches.filter(p=>p.kind==="opening"));
const unknown=computed(()=>props.patches.some(p=>p.kind==="unknown"));
const layout=computed(()=>{
  if(!props.patches.length) return { items: [], objects: [] };
  const projected=props.patches.map((p,id)=>{
    const area=Math.abs(p.v[1])<0.5;
    const corners=area?[[-1,-1],[1,-1],[1,1],[-1,1]]:[[-1,0],[1,0]];
    const pts=corners.map(([a,b])=>[0,2].map(i=>p.center_m[i]+0.5*(p.u[i]*a*p.size_m[0]+p.v[i]*b*p.size_m[1])));
    const label=tr(palette[p.kind].name)+" · "+p.size_m.map(n=>n.toFixed(3)).join(" × ")+" m";
    return {id,pts,area,kind:p.kind,label,color:palette[p.kind].color,order:(p.kind==="surface"?0:2)+(area?0:1)};
  });
  const objs=(props.objects || []).filter(o=>Array.isArray(o.center_m) && Array.isArray(o.size_m));
  const pts=[
    ...projected.flatMap(s=>s.pts),
    ...objs.flatMap(o=>[
      [o.center_m[0]-0.5*o.size_m[0], o.center_m[2]-0.5*o.size_m[2]],
      [o.center_m[0]+0.5*o.size_m[0], o.center_m[2]+0.5*o.size_m[2]],
    ]),
  ];
  const xs=pts.map(p=>p[0]), zs=pts.map(p=>p[1]);
  const l=Math.min(...xs),r=Math.max(...xs),b=Math.min(...zs),t=Math.max(...zs);
  const scale=Math.min(408/Math.max(r-l,0.01),278/Math.max(t-b,0.01));
  const mapX=(x:number)=>220+(x-0.5*(r+l))*scale;
  const mapZ=(z:number)=>155-(z-0.5*(b+t))*scale;
  const items=projected.sort((a,b)=>a.order-b.order).map(s=>({...s,points:s.pts.map(([x,z])=>
    [mapX(x),mapZ(z)].join(",")).join(" ")}));
  const objectItems=objs.map((o,i)=>{
    const w=Math.max(o.size_m[0]*scale, 4);
    const h=Math.max(o.size_m[2]*scale, 4);
    const cx=mapX(o.center_m[0]);
    const cy=mapZ(o.center_m[2]);
    const cyl=o.cylindrical_score>=0.74 && Math.abs(o.size_m[0]-o.size_m[2])<=0.25*Math.max(o.size_m[0],o.size_m[2]);
    const label=`${tr("Object proxy")} · ${o.size_m.map(n=>n.toFixed(2)).join(" × ")} m · ${o.views} ${tr("viewpoints")}`;
    return {id:`obj-${i}`,cx,cy,r:Math.max(0.25*(w+h),3),x:cx-w/2,y:cy-h/2,w,h,cyl,label};
  });
  return { items, objects: objectItems };
});
const items=computed(()=>layout.value.items);
const objectItems=computed(()=>layout.value.objects);
</script>

<style scoped>
.map{background:var(--bg-elev);border:1px solid var(--border-subtle);border-radius:12px;padding:12px;margin:12px 0;}
figcaption,.legend{display:flex;align-items:center;gap:12px;flex-wrap:wrap;}
figcaption{justify-content:space-between;font-weight:600}
figcaption span,small{color:var(--text-muted);font-size:12px;font-weight:400}
svg{width:100%;max-height:34vh}
.legend{font-size:12px;margin:4px 0 10px}
i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px}
p{font-variant-numeric:tabular-nums;margin:4px 0;font-size:13px}
</style>
