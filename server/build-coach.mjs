// Short, deterministic recovery guidance. Work only on the diagnostics,
// sources and calibration table that this turn already has permission to see.
// A suggestion cannot apply an edit or relax a verification requirement.
export function firstTurnGuidance(request={}){
  return [
    "Construction preflight",
    "Budget for at most 2048 macro calls across expanded Sculta loops. Inline per-vertex scalar arithmetic and reuse profiles. Keep detail where it affects shape.",
    "Inspect cross sections before thickening. On hollow revolved sections, close the inner and outer profile away from the axis. Avoid sharp offset cusps and bevels larger than local clearances. Extend cutters through both wall faces.",
    "Keep advertised interiors and distinct moving parts. Check any opening from inside and outside. Preserve visible seams, fasteners and prints in the reference.",
    request.scope?.motion!=="fixed" && "For movement, check rest, travel and nested ownership. A resting contact can touch. Keep any lip, rim or pivot clear of the moving body throughout its sweep.",
    request.scope?.detail!=="blockout" && "Set material_class per part from the calibration table. Check actual post-bake values. An albedo plate and rough_blend can shift the measured means.",
    (request.changes||request.pins?.length) && "Preserve unaffected IDs, pivots, dimensions and finish assignments on this revision."
  ].filter(Boolean).join("\n");
}

const shapes=[
  [/VIS_OK: hero|OCCLUDED \(vis=/i,"Visibility","Check whether a visible feature is hidden by another part or accidentally enclosed. For an intended interior, check its fit and grouping. Preserve the intended silhouette and function. Never delete, thin or expose a hidden part just to pass a camera check."],
  [/macro calls exceed|macro expansion limit/i,"Expansion budget","Multiply each helper call by all enclosing grid and loop lengths. Inline scalar helpers in the inner loop first. Keep feature geometry."],
  [/self.intersect|surface folds/i,"Folded surface","Check the profile for doubled end caps, discontinuities and tight curvature. Use a smooth inner return or explicit inner and outer lofts where a uniform offset folds."],
  [/oversized bevel|bevel.*(?:fail|large)|z_fight/i,"Edge fit","Compare bevel width to the shortest nearby edge and remaining wall. Inspect co-planar faces and tangencies at cutter exits."],
  [/not watertight|non.manifold|disconnected component/i,"Open solid","Check coincident vertices, reversed loops and joins. Verify each moving body stays connected."],
  [/collides near|joint_collision|sequence_collision|sweep.*collision/i,"Swept fit","Inspect both named parts at the reported value and at rest. Verify pivot and axis in the correct frame, actual travel, and which parts are carried. Preserve requested range and support."],
  [/\bOCCLUDED\b|visibility.*(?:0%|fail)/,"Sight line","Confirm what blocks the view, including any hidden support inside a moving assembly. Inspect the opening or a cutaway before changing geometry. Preserve functional internals."],
];
const finishes=[
  [/pbr_.*calibration|outside calibrated range|material_class/i,"Surface calibration","Compare the baked measurement to its declared class. Trace part_styles → style → plate, rough_blend and metallic. Use calibration only for genuinely misclassified surfaces."],
  [/texel_density|density.*ratio|budget_(?:vram|textures|materials)/i,"Texture allocation","Check UVs, scale and per-style texel_weight inside the affected atlas. Preserve requested graphics. For a large flat sign with its own UVs use a dedicated styles.<key>.base_color_map, part_styles and exclude_from_atlas. Never drop art to pass."],
  [/opaque_glass|transmission.*atlas/i,"Optical finish","Keep transmissive parts outside opaque atlases. Check the direct material, its transmission, alpha mode and texture references."]
];

export function correctionAdvice({problem,phase="clay",sources={},calibration={},previous=[]}){
  if(typeof problem!=="string"||!problem)return "";
  const text=problem.slice(0,5100);
  const rules=phase==="finish"?finishes:[...shapes,...finishes];
  const hits=rules.filter(([pattern])=>pattern.test(text)).slice(0,3);
  if(!hits.length)return "";
  const notes=hits.map(([,name,help])=>name+" — "+help);
  if(previous.slice(-3).some(error=>hits[0][0].test(String(error).slice(0,400)))){
    notes.unshift("Repeated failure. Isolate the failing operation and reconsider the approach within this phase. Avoid another small parameter change without a new measurement.");
  }
  const line=Number(text.match(/\bline (\d{1,6})[: ,]/i)?.[1]);
  // Never infer a line number in a nested library or echo arbitrary source.
  if(line&&phase==="clay"&&typeof sources["root.sculta"]==="string"&&
      !Object.keys(sources).some(k=>k!=="root.sculta"&&k.endsWith(".sculta"))){
    const lines=sources["root.sculta"].split("\n");
    const excerpt=lines.slice(Math.max(line-3,0),line+2).join("\n");
    if(line<=lines.length){
      const operations=["revolve","sheet","solidify","shell","bevel","sweep","loft","range"]
        .filter(op=>new RegExp("\\b"+op+"\\s*\\(").test(excerpt));
      if(operations.length)notes.push("Check root.sculta near line "+line+" for "+operations.join(", ")+". Confirm the file against the original diagnostic.");
    }
  }
  if(hits.some(h=>h===finishes[0])){
    for(const [id,ranges] of Object.entries(calibration)){
      if(!text.toLowerCase().replaceAll("_","").includes(id.replaceAll("_","")))continue;
      notes.push(id+" default [linear luma, roughness, metallic] ranges "+JSON.stringify(ranges)+". The actual compiler diagnostic takes precedence.");
      break;
    }
  }
  return ["Correction guidance",...notes].join("\n").slice(0,1250);
}
