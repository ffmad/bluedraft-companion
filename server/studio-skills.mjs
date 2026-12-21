// Packaged, reviewed guidance. Only structured host tools can be selected.
// Never run user, model, project or machine-supplied instructions as tools.
const guides = {
  reference: {
    title: "Photo study",
    text: "Start with a short visible inventory (overall silhouette, supporting objects, joints, cords, print, wear). Assign each feature a part, a path, or a surface. Check the whole frame including edges before simplifying. One photo is not a measurement. Match scale only to a supplied anchor. Label hidden faces and unreadable graphics inferred. Use photo_crop to inspect small or ambiguous features and sample_photo to separate local color from glare. Request detail views near the reference view. Do not tile photographed shadows.",
  },
  placement: {
    title: "Scene assembly",
    text: "Solve a shared datum, floor level and camera-facing direction first. Give each object its own local frame, document pivot and orientation, then compose its transform once. Calculate actual footprints after rotation. For each placed object list its support and check bottom vs support height. Keep clearances and reach distances editable. Avoid making nearby objects children of a movable part unless physically attached. Inspect negative spaces and visible links as carefully as the largest shapes.",
  },
  foliage: {
    title:"Branching forms",
    text:"For living foliage, make a tapered branching skeleton first. Anchor every petiole to a branch and every leaf blade to its petiole, varying leaf age, roll, angle, size and bend. Leave negative space so light reaches the middle. Distinguish pigmentation and veins from shadows. Keep requested counts and supporting contacts exact. For thin blades preserve the back face and avoid card outlines. Inspect a grazing view and the connections after motion."
  },
  travel: {
    title:"Straight travel",
    text:"For a linear slide, lift or removable group, choose the fixed support, moving subtree, translation axis and useful travel limits. Everything attached must follow exactly once. Check the seating surface at rest, the entire clearance path and return to rest. If something else pivots, verify it separately in the moving frame."
  },
  movement: {
    title: "Mechanisms",
    text: "Define a stationary frame, physical axes and travel limits before shaping. Group moving rigid parts under the narrowest owner. A carried part must inherit the parent transform once. Confirm pivots against hinge centers. Inspect rest, intermediate and extreme travel; a render of a rest pose cannot establish that a joint works. Use the installed native schema to author [[joints]] and [[sequences]]. A build requesting motion must deliver a working joint, not just a description.",
  },
  formed: {
    title: "Curved forms",
    text: "Study sections in two directions before choosing primitives. For soft shells and upholstered pieces build the continuous underlying loft first. Follow the local surface with seams and compressed channels that taper into the edge. For formed sheet goods preserve a plausible wall, rim, underside and inside silhouette. Use spec curves/deform and inspect silhouettes at three elevations. Avoid oversized fillets that remove a narrow feature.",
  },
  finishes: {
    title: "Material study",
    text: "Assign physical surface families before clay approval. For each hero surface identify color range, spatial pattern scale, gloss, grain direction and a comparison feature. Inspect material_catalog and material_recipe; use supplied native recipes with normal and ORM where compatible. Compare broad structures and local texture separately. Skip a mismatched procedural family. Respect authored graphics, cutouts and optical layers. Evaluate both the whole assembly and grazing highlights after baking.",
  },
  print: {
    title: "Graphics and details",
    text: "Separate silhouettes from printed detail. Give each printed feature a UV region with readable physical size and enough density. When source pixels are available, inspect a crop of the print. Avoid extrapolating unreadable letters. Confirm aspect, orientation, seams and edge bleed on actual geometry. Do not replace an existing decal layer when correcting an unrelated feature.",
  },
  fabrication: {
    title: "Fit and fabrication",
    text: "Ask for or use a real scale anchor before making dimensional claims. Define a material and process assumption. Use editable tolerances and wall thicknesses, mating dimensions and clearances. Assign correct motion ownership and support. Run plan_missing and reports after a valid build. State unresolved tolerances explicitly; a closed mesh alone does not demonstrate manufacturability.",
  },
  realtime: {
    title: "Real-time model",
    text: "Preserve silhouette at the intended screen size. Allocate the mesh budget to edges, cutouts and articulation. Reserve high texel density for visible graphics. Use reports to check material count, draw calls, atlas density and triangle counts. Do not merge moving elements. Surface detail should remain stable at distance.",
  },
  shot: {
    title: "Film staging",
    text: "Check silhouette, contact shadows, hierarchy and foreground/background separation from the primary shot. Inspect a close-up and the opposite angle. Stage functional motion with clear start and end poses. Make small details that carry the identity readable in the hero framing. Never call illustration or playback a physical validation.",
  },
  revise: {
    title: "Targeted revision",
    text: "Read the existing source and pin IDs first. Preserve accepted proportions, pivots, materials, artwork and identifiers outside the request. Prefer unique literal edits to rewriting whole files. Explain unavoidable effects on adjoining parts. Inspect the same views before and after and mention any unresolved note. Do not close pins yourself.",
  }
};

export function guideFor(key) {
  if (typeof key !== "string" || !Object.hasOwn(guides,key)) throw Error("Unknown study. Available studies: "+Object.keys(guides).join(", "));
  return {id:key,...guides[key]};
}

export function studyPlan(request) {
  const {scope:s={},photos=[],pins=[],changes=""}=request;
  // Avoid matching boilerplate in generated requirements or unapproved notes.
  const text=[request.idea || request.brief?.split("Requested detail")[0],changes,s.keep,s.movingParts]
    .filter(Boolean).join(" ").slice(0,6000);
  const use=[];
  if (pins.length||changes) use.push("revise");
  if (photos.length) use.push("reference");
  if (s.photoTarget==="scene" || /\b(room|scene|assembly|apartment|loft|interior|space|furniture|layout|vignette|environment|studio set|salon|assemblage|scène)\b/iu.test(text)) use.push("placement");
  if (/\b(foliage|leaves|frond[s]?|houseplants?|ferns?|sapling[s]?|feuillage|fougère|bonsai|botanical)\b|\b(potted|indoor|climbing|trailing|living|tropical) plant\b|\b(tree|plant)\b.{0,100}\b(trunk|pot|leaf|branch\w*|canopy)\b/iu.test(text))use.push("foliage");
  const movement=s.movingParts?.trim()||text;
  const linear=/\b(lift\w*|rais(?:e|es|ing)|slid(?:e|es|ing)|drawers?|pull(?:s|ing)? out|soulev\w*|couliss\w*|tiroir)\b/iu.test(movement);
  const turns=/\b(tilt\w*|pivot\w*|spin\w*|rotat\w*|fold\w*|swing\w*|hinge\w*|screw\w*|charnière\w*)\b/iu.test(movement);
  if (s.motion!=="fixed"&&linear)use.push("travel");
  if ((!linear||turns)&&(s.motion==="movable" || (s.motion!=="fixed" && /\b(fold\w*|hinge\w*|pivot\w*|spin\w*|mov\w*|articulat\w*|adjustable|mechanism|rotate\w*|drawer|charnière|tiroir|pliable)\b/iu.test(text)))) use.push("movement");
  if (/\b(glass|ceramic|vase|porcelain|curv\w*|lofted|organic|sculpt\w*|cushion\w*|soft|velvet|bent|linen|chair|upholster\w*|drap\w*|velours|canapé|fauteuil|chaise)\b/iu.test(text)) use.push("formed");
  if (s.purpose==="fabrication" || s.cutaway || s.scale==="measured") use.push("fabrication");
  if (s.purpose==="game") use.push("realtime");
  if (s.purpose==="film") use.push("shot");
  if (/\b(print\w*|decal\w*|label\w*|graphic\w*|marking\w*|logo\w*|dial|engrave\w*|artwork|étiquette)\b/iu.test(text)) use.push("print");
  if (s.detail!=="blockout") use.push("finishes");
  return use.map(guideFor);
}
