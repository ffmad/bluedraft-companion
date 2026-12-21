import type { ReviewPin } from "../types";
import type { DesignScope, Intake } from "./designScope";

export type Method = "agent" | "source" | "form" | "photo";
export interface ToneSurvey {
  hash:string;
  median:Array<[number,number,number]|null>;
}
export interface StudioActivity {
  samples?:ToneSurvey[];
  phases:{clay:number;finish:number};
  current?:{phase:"clay"|"finish";review:boolean;vision:boolean;active?:boolean;since?:number;characters?:number};
  counts:{photos:number;details:number;corrections:number;clay:number;finish:number;measured:number;studies:number};
  actions:Array<{call:number;phase:"clay"|"finish";result:string;topic?:string;elapsedMs?:number}>;
}
export interface RevisionPart {
  id:string;
  kind:"added"|"removed"|"changed";
  centerMm:number[];
  sizeMm:number[];
  detailMm?:number[];
  section?:{before:number[][];after:number[][];extent:number};
  maxSurfaceDeltaMm?:number;
  kinds?:Array<"position"|"size"|"shape">;
  sizeDeltaMm?:number[];
  posDeltaMm?:number[];
}
type TokenCount={calls:number;reported:number;tokens:number};
export type CheckState="pass"|"fail"|"unknown"|"not_applicable";
export type CorrectionControls=Record<string,{state:CheckState;reason?:string}>;
export interface CorrectionCoverage {
  parts:number; visible:number; views:number; poses:number; contacts:number;
  prints:number; observedMarks:number; wear:number;
}
export interface BuildRun {
  referenceLine?:string;canFit?:boolean;
  canUndo?:boolean;
  protectionOptions?:Array<{kind:"allowRemoval"|"allowMovement"|"allowMarkRemoval";id:string;label:string}>;
  corrections?:Array<{turn:number;phase:string;missing:string[];count:number;
    coverage?:CorrectionCoverage;controls?:CorrectionControls;automatic?:boolean;
    findings:{target:string;action:string;metric:string;value:number;limit:number}[];
    outcome?:{accepted:boolean;reason:string;revision?:boolean;controls?:CorrectionControls;reviewRequired?:boolean;metric?:string;before?:number;after?:number}}>;

  usage?:{run:TokenCount;shape:number;finish:number;lineage?:TokenCount;breakdown?:{input:number;cacheRead:number;cacheCreate:number;output:number}};
  keepShape?:boolean;
  revisionFacts?:{parentClay?:{relPath:string;hash:string};before:string;after:string;count:number;items:RevisionPart[];partial?:boolean;identical?:boolean};
  activity?:StudioActivity;
  savedClay?:boolean; restored?:boolean; recoverable?:boolean; elsewhere?:boolean;
  studies?:Array<{id:string;title:string}>;
  reviews?:Array<{phase:string;review:string;vision:boolean}>;
  workflow?:"studio"|"blockout";turn?:number;callLimit?:number;used?:number;finishPaused?:boolean;atLimit?:boolean;
  provider?:string;modelId?:string;modelName?:string;effort?:string;
  id:string; runId:string; stage:number; startedAt?:string; message:string; mode:Method; warning?:string; reviewHash?:string;
  state:"running"|"clay"|"done"|"failed"|"cancelled"|"cancelling"|"interrupted";
}
export type ReferenceComparison={decision:string;message:string;view?:number;token?:string;
  original?:number;aligned?:number;proposed?:number;before?:string;alignedImage?:string;after?:string;
  confirmations?:Array<{view:number;angle:string;original:number;proposed:number;before:string;after:string}>;
  part?:string;confirmedBy?:number;control?:{var:string;before_mm:number;after_mm:number}};
export interface BuildInfo {
  referenceFit?:ReferenceComparison;
  sourceHistory?:Array<{key:string;turn:number;phase:string}>;
  clayRevision?:string;
  pinRevision?:string;openPinCount?:number;
  local:boolean; available:boolean; draft:boolean; agent:string; token:string; revision:string;
  exact:boolean; spatial:boolean; brief:string; refs:string[]; pins:ReviewPin[];
  run:BuildRun|null; related?:BuildRun; scope?:DesignScope; intake?:Intake; name?:string; promptLine?:string;
}
type RestoreSource={action:"restoreSource";token:string;revision:string;sourceKey:string};
export function buildRequest(id:string,command:RestoreSource,signal?:AbortSignal):Promise<{id:string}>;
export function buildRequest(id:string,command?:Record<string,unknown>,signal?:AbortSignal):Promise<BuildInfo>;
export async function buildRequest(id:string, command?:Record<string,unknown>,signal?:AbortSignal):Promise<BuildInfo|{id:string}>{
  const res=await fetch("/api/projects/"+encodeURIComponent(id)+"/run",{
    cache:"no-store", signal, headers:{"X-BlueDraft-Build":"1"}, ...(command?{method:"POST",headers:{"Content-Type":"application/json","X-BlueDraft-Build":"1"},body:JSON.stringify(command)}:{})
  });
  const data=await res.json();
  if(!res.ok)throw Error(data.error||res.statusText);
  return data;
}
export function activeBuild(run?:BuildRun|null){
  return !!run && ["running","cancelling","clay"].includes(run.state);
}
