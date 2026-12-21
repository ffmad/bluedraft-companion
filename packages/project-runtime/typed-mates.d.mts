export interface MateRecord {
  id: string;
  kind: "seat_face" | "peg_socket";
  constraint_index: number;
  authority: "solver_prediction" | "verified_mesh" | "unsupported_unknown";
  receiver_ids: string[];
  coverage: string;
  passed: boolean;
  failure_codes: string[];
  fit_class?: "press" | "location" | "clearance" | null;
  claim_scope?: string;
  measurements?: Record<string, unknown>;
  limits?: Record<string, unknown>;
  spec_hash?: string;
  glb_sha256?: string;
  worst_obstacle?: string | null;
  travel_witness?: { worst_pair?: string; blocked?: boolean; unresolved?: boolean };
}
export interface MateRow {
  id: string;
  state: "failed" | "unverified" | "prediction" | "recorded" | "measured";
  errors: string[];
  pair: string[];
  prediction?: MateRecord;
  mesh?: MateRecord;
}
export function mateRows(bp?: {mates?:MateRecord[]; spec_hash?:string} | null,
  geo?: {mate_checks?:MateRecord[]; spec_hash?:string; glb_sha256?:string} | null,
  modelHash?: string | null): MateRow[];
