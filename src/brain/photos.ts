import { tr } from "../i18n";

export const angles = {
  unknown: "Unknown angle",
  oblique: "Three-quarter",
  front: "Front",
  side: "Side",
  back: "Back",
  top: "Top",
  bottom: "Bottom",
  detail: "Detail",
  context: "Context",
};
export const comparisonModes = {
  appearance: "Appearance",
  outline: "Silhouette",
  opening: "Gaps",
  cutout: "Any gap",
  span: "Base",
};

export type Angle = keyof typeof angles;
export type Mode = keyof typeof comparisonModes;
export type Role = "for" | "against";
export interface Scope {
  scope: string;
  spaceProject?: string;
  assetId?: string;
  objective?: string;
  discover?: boolean;
  query?: string;
}
export interface StudyScope {
  project?: string;
  locked: boolean;
  discover: boolean;
  objective: string;
  query: string;
  available: number;
  workspaceAvailable: number;
  views: {
    file: string;
    view: Angle;
    subject?: string;
    sha256?: string;
    assignment?: { selection?: Selection; parent?: Provenance };
  }[];
}
export interface Provenance {
  pixelKey: string;
  print: string;
}
export interface Selection {
  source: string;
  mask: string;
  reviewedGaps?: number;
}
export interface Photo {
  opaqueSource?: boolean;
  libraryRef?: { build: string; file: string; token: string; signature: string };
  sourceHash?: string;
  libraryOrigin?: string;
  parent?: Provenance;
  selection?: Selection;
  dataUrl: string;
  name: string;
  view: Angle;
}
export interface PhotoBrief extends Scope {
  images: Photo[];
}
export interface Example {
  group?: string;
  libraryOrigin?: string;
  library?: boolean;
  id?: string;
  view: Angle;
  role: Role;
  parent?: Provenance;
  selection?: Selection;
  selected?: boolean;
  preview?: string;
  dataUrl?: string;
}
export interface Pattern {
  id: string;
  title: string;
  advice: string;
  check: string;
  mode: Mode;
  checkView: Angle;
  revision: number;
  updatedAt: number;
  incomplete: boolean;
}
export type Summary = Pattern & { count: number; support: number };
export type Draft = Pick<Pattern, "title" | "advice" | "check" | "mode" | "checkView"> &
  Partial<Pick<Pattern, "id" | "revision" | "incomplete">> & { examples: Example[] };
export interface FeatureSample {
  value: number;
  box: number[] | null;
  aspect: number;
}
export interface FeatureEffect {
  kind: string;
  toward: Role | "neither";
  band: number | null;
  input: FeatureSample;
  positive: FeatureSample;
  negative: FeatureSample;
}
export type Suggestion = Pattern & {
  outside?: { input: number; band: number; value: number; lo: number; hi: number; gap: number };
  explanation?: { input: number; factors: FeatureEffect[] };
  selected?: boolean;
  reason: string;
  status: "verify" | "suggestion" | "counterexample";
  positive: number | null;
  opponent: number | null;
  margin: number | null;
  supportingExample: string | null;
  supportingView: number | null;
  opposingExample: string | null;
  opposingView: number | null;
  requestedView?: Angle;
  awaitingView?: boolean;
  comparisons: {
    input: number;
    view: Angle;
    ignored?: string;
    positive: number | null;
    opponent: number | null;
  }[];
  reviewed?: { input: number; role: Role; id: string }[];
  contrast?: { dimension: number; weight: number; positive: number; negative: number }[];
  examples: Example[];
};
export interface Source {
  build: string;
  title: string;
  url: string;
}
export interface Match extends Source {
  region?: { box: [number, number, number, number]; whole: number };
  score: number;
  views: {
    input: number;
    score: number;
    source: Source;
    framing?: { whole: number; subjects: number; box?: [number, number, number, number] };
  }[];
}
export interface Bands {
  version?: string;
  status: string;
  reason?: string;
  box?: [number, number, number, number];
  repeats?: number;
  orientation?: number;
}
export type Point = [number, number];
export interface ProjectedEdge {
  center: Point;
  major: Point;
  minor: Point;
  box: [number, number, number, number];
  ratio: number;
  coverage: number;
  strokes: Point[][];
}
type TraceBox = [number, number, number, number];
export interface OutlineHint {
  state: string;
  box?: TraceBox;
  boxes?: TraceBox[];
  counts?: number[];
  leans?: Role;
}
export function outlineHint(h: OutlineHint) {
  switch (h.state) {
    case "proposed":
      if (h.boxes?.length === 1) return tr("One possible gap");
      return h.boxes?.length
        ? tr("Possible gaps") + " · " + h.boxes.length
        : tr("No clear gap in the suggested outline");
    case "variable_edges":
      return tr("Thin edges change the result. Compare the outlines.");
    case "ambiguous_multi_object":
    case "multiple_objects":
      return tr("Several subjects. Choose one to compare.");
    case "isolated_single_border_clipped":
    case "clipped":
      return tr("The subject touches the frame. Try a wider photo.");
    case "unavailable":
    case "unsupported_os":
      return tr("Outline suggestions unavailable");
    default:
      return tr("No reliable outline. Try a clearer background.");
  }
}
export interface Query {
  trace?: OutlineHint;
  projectionMask?: Selection & { method: "contrast" | "subject"; support384?: string };
  curves?: ProjectedEdge[];
  provenance?: Provenance;
  bands?: Bands;
  selected?: boolean;
  width: number;
  height: number;
  view: Angle;
  outline:
    | { usable: false; reason: string }
    | {
        usable: true;
        box: [number, number, number, number];
        touchesEdge: boolean;
        rows: number[];
        spans?: ([number, number, number] | null)[];
        support: { box: [number, number, number, number] | null; span: number; clearance: number } | null;
        gap: {
          box: [number, number, number, number] | null;
          count: number;
          area: number;
          backdropFraction: number | null;
          fromCenter: number;
          fromTop: number;
        } | null;
      };
}
export type ShapeCue = "outline" | "opening";
export interface CueObservation {
  box: number[];
  reviewed: boolean;
  touchesEdge: boolean;
  aspect?: number;
  rows?: number[];
  fill?: number;
  gap?: { box: number[]; count: number; area: number; fromCenter: number; fromTop: number };
}
export interface ShapeMatch {
  input: number;
  cue: ShapeCue;
  seen: number;
  usable: number;
  reason?: "detail" | "unclear" | "no_gap" | "unverified" | "unstable" | "too_small";
  observation?: CueObservation;
  matches: (Source & { score: number; observation: CueObservation })[];
}
export interface Results {
  picked?: Photo;
  thumbnails?: Record<string, string>;
  shapeMatch?: ShapeMatch;
  shapePanels?: ShapeMatch[];
  note?: string;
  focus?: {
    inputs: { state: "applied" | "unchanged" | "unavailable"; box?: number[]; reason: string }[];
    matches?: Match[];
    changed?: boolean;
    gallery?: { checked: number; adjusted: number; unavailable: number };
    status?: string;
    tentative?: boolean;
  };
  scope: string;
  project: string;
  space: string;
  status: string;
  tentative?: boolean;
  compared: number;
  reviewed: number;
  distinctViews: number;
  duplicateViews: number;
  queries: Query[];
  matches: Match[];
  checks?: { code: string; answer: string; inputs: number[]; view?: Angle; box?: number[] }[];
  copies: Source[];
  possibleCopies?: Source[];
  patterns: Suggestion[];
  skipped: (Pattern & { reason: string })[];
  stats: {
    requiredTerms?: string[];
    sourceProjects?: number;
    staleAssignments?: number;
    detailCompared?: number;
    referenceCount: number;
    cached: number;
    encoded: number;
    pending: number;
    skipped: number;
    truncated: boolean;
    queryMs: number;
    totalMs: number;
  };
}

export function failure(e: unknown) {
  return e instanceof Error ? tr(e.message) : tr("Unable to compare these photos.");
}
export type StudySubject = Pick<Query,"projectionMask"|"selected">;
async function studyStream<T>(response:Response, receive:(s:StudySubject,key?:string)=>void):Promise<T>{
  const stream=response.body?.getReader();
  if (!stream) throw Error("Incomplete recognition response.");
  const decoder=new TextDecoder();
  const key=response.headers.get("X-Study-Transfer");
  let line="", started=false;
  try {
    for(;;) {
      const {value,done}=await stream.read();
      if(done) throw Error("Incomplete recognition response.");
      line+=decoder.decode(value,{stream:true});
      let index;
      while ((index=line.indexOf("\n"))!==-1) {
        const frame=JSON.parse(line.slice(0,index));
        line=line.slice(index+1);
        if(frame.subject && !started) {
          started=true;
          receive(frame.subject,key && /^[a-f0-9]{64}$/.test(key)?key:undefined);
        } else {
          if(frame.status!==200 || !frame.result)throw Error(frame.result?.error || "Unable to compare photos.");
          return frame.result;
        }
      }
    }
  }finally{stream.releaseLock();}
}
export async function api<T>(
  action: "recognize" | "patterns" | "isolate" | "photo-context" | "photo-library",
  body: Scope & Record<string, unknown>,
  signal?: AbortSignal,
  receiveSubject?: (s:StudySubject,key?:string) => void,
): Promise<T> {
  const json = JSON.stringify(body);
  const url = "/api/brain/" + action;
  const post = (payload: string | Blob) => fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(receiveSubject && {Accept:"application/x-ndjson"}), ...(typeof payload !== "string" && {
      "Content-Encoding": "gzip", ...(receiveSubject && {"X-Study-Transfer":"cutout-v1"}),
    }) },
    body: payload, signal, cache: "no-store", redirect: "error",
  });
  let packed: Blob | undefined;
  // Lossless. A repeated JPEG payload in base64 wastes roughly a third of
  // its byte count. Avoid compression overhead on localhost and small calls.
  if (action === "recognize" && json.length >= 49152 &&
      !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) &&
      typeof CompressionStream !== "undefined") {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
      packed = await new Response(stream).blob();
    } catch { /* older browser */ }
  }
  let res = await post(packed ?? json);
  if (packed && res.status === 415 && !signal?.aborted) res = await post(json);
  if(receiveSubject && res.headers.get("content-type")?.startsWith("application/x-ndjson"))
    return studyStream<T>(res, receiveSubject);
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "Unable to compare these photos.");
  return data as T;
}

export const photoTypes = "image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif";
// Saved masks bind the original normalized bytes. Re-encoding a JPEG
// again would invalidate that binding even without an edit.
export async function assignedPhoto(
  blob: Blob,
  name: string,
  ref: StudyScope["views"][number],
): Promise<Photo> {
  if (
    blob.size > 12 * 1024 * 1024 ||
    !blob.size ||
    !["image/jpeg", "image/png", "image/webp"].includes(blob.type)
  )
    throw Error("Check the assigned photo format.");
  if (crypto.subtle) {
    const sha = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    if (Array.from(new Uint8Array(sha), (v) => v.toString(16).padStart(2, "0")).join("") !== ref.sha256)
      throw Error("This photo has changed. Review it again as a new reference.");
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return {
    dataUrl,
    name,
    view: ref.view,
    selection: ref.assignment?.selection,
    parent: ref.assignment?.parent,
  };
}
export async function loadPhoto(file: File): Promise<Photo> {
  if (!file.size || file.size > 32 * 1024 * 1024) throw Error("Choose a photo under 32 MB.");
  if (!photoTypes.split(",").includes(file.type)) throw Error("Choose a photo in a supported image format.");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw Error("This browser can’t open that photo. Try JPEG or PNG.");
    }
    return {
      dataUrl: fromImage(img),
      name: file.name,
      view: "unknown",
      ...(file.type === "image/jpeg" ? { opaqueSource: true } : {}),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Bake EXIF orientation into the pixels and omit location/camera metadata
// before crossing the browser boundary. Focus is reversible in the desk.
export function fromImage(img: HTMLImageElement, box = [0, 0, 1, 1]) {
  const [x, y, width, height] = box;
  const w = width * img.naturalWidth,
    h = height * img.naturalHeight;
  const ratio = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * ratio));
  canvas.height = Math.max(1, Math.round(h * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("This browser can’t prepare the photo.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, x * img.naturalWidth, y * img.naturalHeight, w, h, 0, 0, canvas.width, canvas.height);
  // Preserve small originals losslessly, and bound phone uploads.
  return canvas.width * canvas.height <= 512 * 512
    ? canvas.toDataURL("image/png")
    : canvas.toDataURL("image/jpeg", 0.93);
}

export function localSource(item: Source) {
  return "/project/" + encodeURIComponent(item.build);
}
export const metric = (value: number | null | undefined) => (value == null ? "—" : value.toFixed(2));
export function reasonText(reason: string) {
  return tr(
    (
      {
        needs_independent_pair: "Add a separate object on each side. Use the same check angle.",
        same_lesson_source:
          "This project already contributed to the pattern. Use a different source for an independent check.",
        unsupported_inputs:
          "At least one photo lacks a usable view for this method. Check the outline and angle.",
        repeated_test: "This looks like an earlier test photo. Try a different object.",
        no_signal: "No comparable support. An absent match can’t establish the opposite.",
        supported: "The supporting example is closer. Verify the feature on the object.",
        unfamiliar_profile:
          "One section of the outline differs from every saved example. Check it from the same angle before reusing this shape.",
        close_examples: "Both examples look similar. This view can’t separate them.",
        opposed: "The counterexample is closer.",
        missing_pair: "A comparable view on both sides is missing.",
        unverified_identity:
          "A general pattern cannot confirm the required model or features. Check the original source.",
        views_disagree: "Another angle contradicts the first impression.",
        reviewed_for: "You saved this photo as support. It can’t confirm itself.",
        reviewed_against: "You already marked this as a counterexample.",
        incomplete_examples: "Some saved examples cannot be read. Review the pattern.",
        examples_overlap: "The saved examples overlap. Add a clearer contrast.",
        possible_copy:
          "This resembles a saved example of the same photo. Try another angle for independent evidence.",
        whole_view: "Add a full-object photo to check this pattern. A crop can change the apparent outline.",
        base_angle: "To compare the base, use an upright front, side or three-quarter view.",
        no_angle_examples: "There are no saved examples at this angle.",
        need_angle: "Add the requested angle and label it to compare both examples.",
        verify_opening:
          "A selected outline can close tiny openings or include a painted mark. Verify the gap against a plain background.",
        weak_background:
          "The candidate gap looks different from the background. Move the object over a contrasting surface.",
        unclear_outline: "The outline is uncertain. Try a plain background and include the full object.",
      } as Record<string, string>
    )[reason] || "Check another angle.",
  );
}

export function nextView(r: Results) {
  const views = new Set(r.queries.map((q) => q.view));
  if (!views.has("side")) return tr("Try a side view to check depth and joins.");
  if (!views.has("top")) return tr("Try a view from above to separate openings and printed marks.");
  return tr("Try the reverse side to check what’s hidden.");
}
