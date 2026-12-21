import type {ReferenceFrame} from "./generationMedia";
import type {DesignScope} from "./designScope";

// Window memory only. Video File objects must never be serialized. The draft
// cannot carry authorizations, a provider session, selected memory or a run.
export type HomeDraft = {
  idea:string;
  frames:ReferenceFrame[];
  subjects:string[];
  scope:DesignScope;
  title?:string;
  blockout:boolean;
  callChoice:number|null;
};
