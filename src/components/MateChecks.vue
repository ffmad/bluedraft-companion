<template>
  <section v-if="rows.length" class="fit-checks" :aria-label="tr('Assembly fit')">
    <div class="section-title">
      <span>{{ tr('Assembly fit') }}</span>
      <span>{{ rows.length }}</span>
    </div>
    <details v-for="row in rows" :key="row.id" :open="row.state==='failed' || rows.length===1"
             :title="row.id" class="fit-row" :class="{'needs-check': row.state==='failed' || row.state==='unverified'}">
      <summary>
        <span class="pair">{{ row.pair.map(id => humanizeLabel(id)).join(' · ') || tr('Incomplete fit data') }}</span>
        <span class="status">{{ tr(labels[row.state]) }}</span>
      </summary>
      <p v-if="row.state==='unverified'">{{ tr('Run the geometry check again to match this blueprint and model.') }}</p>
      <template v-if="row.prediction">
        <p v-if="row.prediction.fit_class==='press'">{{ tr('Interference dimensions only. Assembly force and insertion are untested.') }}</p>
        <table>
          <thead>
            <tr>
              <th scope="col">{{ tr('Property') }}</th>
              <th scope="col">{{ tr('Required') }}</th>
              <th scope="col">{{ tr('Predicted') }}</th>
              <th scope="col">{{ tr('Measured') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="[label,required,predicted,measured] in readings(row)" :key="label">
              <th scope="row">{{ tr(label) }}</th>
              <td>{{ required }}</td><td>{{ predicted }}</td><td>{{ measured }}</td>
            </tr>
          </tbody>
        </table>
        <p v-for="error in row.errors" :key="error" class="reason">
          <template v-if="error==='mate_insertion_blocked' && row.mesh?.worst_obstacle">
            {{ tr('Blocked by') }} {{ humanizeLabel(row.mesh.worst_obstacle) }}
          </template>
          <template v-else>{{ reasons[error] ? tr(reasons[error]) : humanizeLabel(error.replace(/^mate_/,'')) }}</template>
        </p>
      </template>
    </details>
  </section>
</template>

<script setup lang="ts">
import {tr} from "../i18n";
import {humanizeLabel} from "../utils/format";
import type {MateRow} from "../../packages/project-runtime/typed-mates.mjs";
defineProps<{rows:MateRow[]}>();
const labels = {
  failed:"Needs adjustment", unverified:"Recheck", prediction:"Blueprint only",
  recorded:"Saved measurement", measured:"Measured fit"
};
const reasons:Record<string,string> = {
  mate_invalid_dimension:"Check the dimensions and tolerance limits.",
  mate_invalid_tolerance:"Check the order and range of the limits.",
  mate_invalid_fit_class:"The clearance limits conflict with the selected fit.",
  mate_invalid_axis:"Choose a valid insertion direction or surface normal.",
  mate_invalid_steps:"Choose between 8 and 256 approach steps.",
  mate_duplicate_id:"Give each fit a unique name.",
  mate_same_part:"Choose two different parts.",
  mate_missing_part:"A part in this fit could not be found.",
  mate_invalid_port:"Check where the two attachment points meet and which way they face.",
  mate_nominal_mismatch:"The part dimensions disagree with the blueprint.",
  mate_location_interference_unverified:"These parts may overlap. A rigid fit could not be verified.",
  mate_axis_offset:"The peg sits too far off the socket axis.",
  mate_angle_tilt:"The parts lean too far out of alignment.",
  mate_wrong_insertion_side:"Check the starting distance and direction of insertion.",
  mate_insufficient_depth:"Too little of the peg sits inside the socket.",
  mate_missing_mesh_geometry:"The model is missing a surface needed for this check.",
  mate_ambiguous_mesh_binding:"The two parts share geometry. Check the mesh assignments.",
  mate_mesh_jam:"The measured gap is too tight.",
  mate_mesh_loose_fit:"Check for excess clearance or missing socket walls.",
  mate_depth_limited_proxy_unverified:"Load the full assembly to verify this fit.",
  mate_insufficient_contact_area:"Too little of the base touches its support.",
  mate_insertion_blocked:"Another surface blocks the approach.",
  mate_insertion_unresolved:"The insertion path could not be verified.",
  mate_bore_missing_or_sealed:"Check that the socket has an open bore.",
  mate_gap_interpenetration:"The faces can overlap at the tightest tolerance.",
  mate_gap_floating:"The faces can sit too far apart.",
  mate_jam_mmc:"The tightest combination can jam.",
  mate_loose_lmc:"The loosest combination exceeds the limit.",
  mate_mesh_seat_gap_violation:"The measured gap is outside the permitted range."
};
function readings({prediction,mesh}:MateRow) {
  const p=prediction?.measurements, m=mesh?.measurements, limits=prediction?.limits;
  const number=(v:number)=>String(Number(v.toFixed(5)));
  const ratio=(v:unknown)=>typeof v==="number" && Number.isFinite(v) ? number(v*100)+"%" : "—";
  const minimum=(v:string)=>v==="—" ? v : "≥ "+v;
  function mm(a:unknown,b:unknown=a) {
    if(typeof a!=="number" || typeof b!=="number" || !Number.isFinite(a+b))return "—";
    return number(a)===number(b) ? number(a) : number(a)+" to "+number(b);
  }
  if(prediction?.kind==="seat_face")return [
    ["Contact",minimum(ratio(limits?.min_contact_ratio)),ratio(p?.contact_ratio),ratio(m?.contact_ratio)],
    ["Gap (mm)",mm(limits?.min_gap_mm,limits?.max_gap_mm),mm(p?.mmc_gap_mm,p?.lmc_gap_mm),
      mm(m?.min_local_gap_mm,m?.max_land_gap_mm)]
  ];
  return [
    ["Radial gap (mm)",mm(limits?.min_radial_clearance_mm,limits?.max_radial_clearance_mm),
      mm(p?.effective_mmc_radial_clearance_mm,p?.lmc_radial_clearance_mm),
      mm(m?.measured_radial_clearance_min_mm,m?.measured_radial_clearance_max_mm)],
    ["Depth (mm)",minimum(mm(limits?.min_insertion_depth_mm)),mm(p?.engagement_depth_mm),mm(m?.measured_axial_engagement_mm)],
    ["Bore coverage","≥ 75%","—",ratio(m?.bore_angular_coverage_ratio)]
  ];
}
</script>

<style scoped>
.fit-checks { margin: 0 0 18px; font-size: 12px; color: var(--text-main); }
.fit-row { padding: 12px 14px; border: 1px solid var(--border-subtle); border-radius: 10px; margin: 6px 0;
  background:var(--bg-elev); overflow-wrap:anywhere; line-height:1.5; }
summary { cursor:pointer; }
.pair { font-weight: 650; font-size: 13px; }
.status { display:inline-block; margin-left:8px; color: var(--text-muted); }
.needs-check { border-inline-start:3px solid var(--amber); }
.needs-check .status, .reason {color: var(--text-main); font-weight: 600; }
table { width:100%; max-width:690px; margin-top:10px; table-layout:fixed; border-collapse:collapse; font-size:inherit; }
th,td { padding:5px 4px; text-align:right; font-variant-numeric:tabular-nums; }
th { font-weight:500; color:var(--text-muted); }
th:first-child { padding-left:0; text-align:left; }
td:last-child,th:last-child { padding-right:0; font-weight:650; color:var(--text-main); }
tbody tr { border-top:1px solid var(--border-subtle); }
p { margin:6px 0 0; }
@media(max-width:480px) {
  .fit-row { padding:10px; }
  table { font-size:11.5px; }
  th,td { padding:5px 2px; }
}
</style>
