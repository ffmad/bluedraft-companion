// Scope is an instruction for the builder. It is never inferred measurement evidence.
export const detailLevels = {
  blockout: "Blockout", standard: "Standard", hero: "Hero",
} as const;
// Human labels are separate from the stable, serialized brief vocabulary.
export const detailChoices:Record<keyof typeof detailLevels,string>={
  blockout:"Simple forms",standard:"Standard",hero:"Fine detail"
};
export const purposes = {
  undecided: "Decide later", visualization: "Visualization", game: "Game or real-time",
  film: "Film or animation", fabrication: "3D print or mechanical",
} as const;
export const scaleChoices = {
  unknown: "I’m not sure", relative: "Relative proportions", measured: "I have a measurement",
} as const;
export const finishes = {
  unknown: "Decide later", observed: "Keep wear and marks", clean: "Clean studio finish",
} as const;
export const movementChoices = { unknown: "Decide later", fixed: "Static", movable: "Moving parts" } as const;

export const photoTargets = {
  unknown: "Decide later", subject: "One subject", scene: "Whole scene", style: "Style only",
} as const;

export type DesignScope = {
  photoTarget?: keyof typeof photoTargets;
  detail: keyof typeof detailLevels;
  purpose: keyof typeof purposes;
  scale: keyof typeof scaleChoices;
  measurement: string;
  length: number | "";
  unit: "mm" | "cm" | "m" | "in";
  motion: keyof typeof movementChoices;
  movingParts: string;
  cutaway: boolean;
  finish: keyof typeof finishes;
  keep: string;
  ignore: string;
};
export function initialScope(): DesignScope {
  return {photoTarget:"unknown",detail:"standard", purpose:"undecided", scale:"unknown", measurement:"", length:"", unit:"mm",
    motion:"unknown", movingParts:"", cutaway:false, finish:"unknown", keep:"", ignore:""};
}
export function validScope(s: DesignScope) {
  return s.scale !== "measured" || (s.measurement.trim().length > 0 && typeof s.length === "number"
    && Number.isFinite(s.length) && s.length > 0);
}
// Use Companion's persisted design requirements so existing local agents receive the
// choices too. Ignore hidden fields if the user goes back and changes an answer.
export function designRequirements(description: string, s: DesignScope, hasPhotos: boolean) {
  if (!validScope(s)) throw new Error("Add a measured dimension and positive length.");
  return [description.trim(), "Requested detail — " + detailLevels[s.detail],
    s.purpose !== "undecided" && "Use — " + purposes[s.purpose],
    s.scale === "measured" ? "User measurement — " + s.measurement.trim() + " = " + s.length + " " + s.unit
      : s.scale === "relative" ? "Relative proportions only" : "Scale unknown. Confirm before claiming dimensions.",
    s.motion === "fixed" && "Static model",
    s.motion === "movable" && ("Moving parts — " + (s.movingParts.trim() || "confirm which parts move")),
    s.cutaway && "Include internal geometry for a cutaway.",
    s.finish !== "unknown" && finishes[s.finish],
    hasPhotos && s.photoTarget==="subject" && "Focus on one subject. Leave out the surroundings.",
    hasPhotos && s.photoTarget==="scene" && "Model the full scene and preserve the arrangement of its parts.",
    hasPhotos && s.photoTarget==="style" && "Use the photos for appearance only. Do not copy their geometry.",
    hasPhotos && s.keep.trim() && "Keep from photos — " + s.keep.trim(),
    hasPhotos && s.ignore.trim() && "Ignore in photos — " + s.ignore.trim(),
  ].filter(Boolean).join("\n");
}

// Keep only answers the user could see. Shared by the form and the HTTP route.
export function normalizedScope(input: DesignScope, hasPhotos:boolean): DesignScope {
  for(const [options,key] of [[detailLevels,input.detail],[purposes,input.purpose],
    [scaleChoices,input.scale],[movementChoices,input.motion],[finishes,input.finish]] as const) {
    if(typeof key!=="string" || !Object.hasOwn(options,key)) throw Error("Check the design choices.");
  }
  const text=(v:unknown,max=360)=>typeof v==="string"?v.trim().slice(0,max):"";
  const out:DesignScope={...initialScope(), detail:input.detail, purpose:input.purpose, scale:input.scale,
    motion:input.motion, movingParts:input.motion==="movable"?text(input.movingParts):"",
    cutaway:input.cutaway===true, finish:input.finish,keep:hasPhotos?text(input.keep):"",ignore:hasPhotos?text(input.ignore):""};
  if (hasPhotos && input.photoTarget != null) {
    if (typeof input.photoTarget !== "string" || !Object.hasOwn(photoTargets,input.photoTarget)) throw Error("Check how to use your references.");
    out.photoTarget=input.photoTarget;
  }
  if(input.scale==="measured"){
    out.measurement=text(input.measurement,100);
    out.length=input.length;
    out.unit=input.unit;
    if(!["mm","cm","m","in"].includes(out.unit)||!validScope(out)) throw Error("Check the measured dimension and unit.");
  }
  return out;
}

// Only an explicitly named overall dimension may seed the form. A seat height,
// for example, conveys nothing about the height of the whole chair.
export function measuredDimension(scope?:DesignScope) {
  if(!scope || scope.scale!=="measured" || !validScope(scope))return;
  const key=scope.measurement.trim().toLowerCase().replace(/^overall\s+/,"");
  const mm=Number(scope.length)*({mm:1,cm:10,m:1000,in:25.4}[scope.unit]);
  if(!Number.isFinite(mm)||mm<=0)return;
  const dimension:"width"|"height"|"depth"|undefined=/^(diameter|ø|⌀|width)$/.test(key)?"width":key==="height"?"height":key==="depth"?"depth":undefined;
  return {mm:Number(mm.toPrecision(12)),dimension};
}

// Persist answers separately from the prose that a builder receives. An edit
// must replace the old requirements, including answers that became hidden.
export type Intake = { idea: string; memory: string[] };
export function prepareIntake(raw: Intake, scope: DesignScope, hasPhotos: boolean) {
  if (typeof raw?.idea !== "string" || raw.idea.length>2400 || !Array.isArray(raw.memory) ||
      raw.memory.length>3 || raw.memory.some(m=>typeof m!=="string"||m.length>700))
    throw Error("Check the idea and selected memory.");
  const intake={idea:raw.idea.trim(),memory:[...new Set(raw.memory.map(m=>m.trim()).filter(Boolean))]};
  const designScope=normalizedScope(scope, hasPhotos);
  const brief=[designRequirements(intake.idea,designScope,hasPhotos),...intake.memory].join("\n");
  return {intake,designScope,brief};
}
// A confirmed absolute outline must still agree with the edited brief.
// A relative outline makes no claim about real dimensions.
export function outlineScaleMatches(scope: DesignScope | undefined, widthMm?: number | null) {
  if(widthMm == null) return true;
  if(!Number.isFinite(widthMm) || widthMm<=0 || scope?.scale==="relative")return false;
  const anchor=measuredDimension(scope);
  return anchor?.dimension!=="width" || Math.abs(anchor.mm-widthMm)<1e-4;
}
export function allowsOutline(scope?:DesignScope) {
  return scope?.photoTarget!=="scene" && scope?.photoTarget!=="style";
}

// A short, editable starting suggestion. Do not change the prompt or
// retitle an existing model when its name happens to begin with a verb.
export function designTitle(idea:string){
  const first=idea.trim().split(/[!?\n]|\.(?=\s|$)/)[0].trim();
  const raw=first.replace(/^(?:please\s+)?(?:make|create|recreate|model|build|design)\s+(?:me\s+)?/i,"")
    .replace(/^(?:a|an|the|this|that)\s+/i,"");
  const noun=raw.split(/[,;:]\s|\s+(?:with|from|using|as|based on|on a|that|for a|viewed|seen)\s+/i)[0].trim();
  const words=(noun||raw||first).split(/\s+/).slice(0,6);
  while(words.length>1&&(words.join(" ").length>55||/^(the|a|on|and|at|in|or|for|of|to)$/i.test(words.at(-1)!)))words.pop();
  const label=words.join(" ").slice(0,55).trim();
  return label?label[0].toUpperCase()+label.slice(1):"";
}
