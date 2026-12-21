// Studio only consumes host-produced solves and geometry reports. No paths,
// scripts, environment options or measurements are taken from an inspect call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify, isDeepStrictEqual } from "node:util";
import { starterLibrary } from "@bluedraft/brain/library.mjs";
import { mateRows } from "../packages/project-runtime/typed-mates.mjs";
import { localFile } from "./agent-source.mjs";

const execute = promisify(execFile);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const techniques = new Map([
  ["peg_socket", "peg-socket-single-nominal-fit"],
  ["seat_face", "seat-face-contact-and-approach"],
]);

export const fitGuide = [
  "For a static fit use [[constraints]] in the native blueprint or model.extraToml.",
  "Inspect schema(query) and mate_technique({kind}) for peg_socket or seat_face. Derive both halves from one nominal and declare radial or diametral clearance. Model the actual bore, mating surfaces and unobstructed approach.",
  "Solve predicts. Inspect verify_fit() to measure the last built model. Press fits check interference dimensions only, never force or insertability. Preserve the requested tolerances when correcting geometry."
].join(" ");

function summarize({state, id, pair, errors, prediction, mesh}) {
  const row = mesh || prediction;
  if (!row) return {state};
  const {kind, coverage, claim_scope, measurements, limits, travel_witness} = row;
  const readings = kind === "seat_face"
    ? ["mmc_gap_mm","lmc_gap_mm","min_local_gap_mm","max_land_gap_mm","contact_ratio"]
    : ["effective_mmc_radial_clearance_mm","lmc_radial_clearance_mm","measured_radial_clearance_min_mm",
       "measured_radial_clearance_max_mm","measured_axial_engagement_mm","bore_angular_coverage_ratio"];
  const bounds = kind === "seat_face" ? ["min_gap_mm","max_gap_mm","min_contact_ratio"] :
    ["min_radial_clearance_mm","max_radial_clearance_mm","min_insertion_depth_mm"];
  const metrics = (obj, keys) => Object.fromEntries(keys.filter(k => Number.isFinite(obj?.[k])).map(k => [k,obj[k]]));
  return {id, kind, pair, state, errors, coverage, claim_scope, measurements:metrics(measurements,readings),
    limits:metrics(limits,bounds), obstruction:travel_witness?.blocked ? travel_witness.worst_pair : undefined};
}

export function fitSummary(bp, report, modelHash) {
  const rows = mateRows(bp, report, modelHash);
  if (!rows.length) return undefined;
  const failed = rows.filter(r => r.state === "failed" || r.state === "unverified");
  return {total:rows.length, attention:failed.length, samples:(failed.length ? failed : rows).slice(0,4).map(summarize)};
}

export function fitProblem(bp, report) {
  const summary = fitSummary(bp, report);
  if (!summary?.attention) return "";
  return "Static fit needs correction. Preserve the specified limits and check the pair, seating surfaces and approach. " +
    JSON.stringify(summary).slice(0,1900);
}

export function checkPredictions(expected, bp) {
  const constraints = bp?.constraints?.filter(c => techniques.has(c.kind)) || [];
  if (!expected?.mates?.length && !bp?.mates?.length && !constraints.length) return;
  if (!bp?.mates?.length || constraints.length !== bp.mates.length || constraints.some(c =>
    !bp.mates.some(m => m.kind === c.kind && m.constraint_index === c.index && m.passed === c.passed)))
    throw Error("Incomplete static fit predictions. Solve the complete assembly again.");
  if (!bp?.spec_hash || bp.spec_hash !== expected?.spec_hash || !isDeepStrictEqual(bp.mates,expected.mates))
    throw Error("Static fit predictions changed between solves. Solve the complete assembly again.");
  const issue = fitProblem(bp);
  if (issue) throw Error(issue);
}

// Bind each result to this attempt, including the final export if baking
// changed the bytes. A passing unrelated P0 summary is never sufficient.
export function checkBuiltFits(work, solved, verification, rawPath, finalHash) {
  if (!solved?.mates?.length) return;
  const fresh = name => {
    const bytes = fs.readFileSync(localFile(work,name));
    if (sha(bytes) !== verification?.hashes?.[name]) throw Error("Missing or stale fit evidence in " + name);
    return JSON.parse(bytes.toString("utf8"));
  };
  const bp = fresh("blueprint.json");
  checkPredictions(solved,bp);
  const rawHash = sha(fs.readFileSync(localFile(work,path.relative(work,path.resolve(work,rawPath)))));
  function check(name, hash) {
    const report = fresh(name);
    const result = fitSummary(bp, report, hash);
    if (report.passed !== true || !result || result.attention || result.samples.some(r => r.state !== "measured"))
      throw Error(fitProblem(bp,report) || "Missing or mismatched mesh measurements in " + name);
    return result;
  }
  const raw = check("verify_geo.json",rawHash);
  return rawHash === finalHash ? raw : check("verify_geo_final.json",finalHash);
}

// Two small solve-only examples from the pinned starter library.
// Require a semantic negative. Parser failures and unrelated errors never count.
export async function runFitTechnique(kind, bin, signal) {
  const id = techniques.get(kind);
  if (!id) throw Error("Choose peg_socket or seat_face.");
  const {snapshot,digest} = starterLibrary();
  const entry = snapshot.entries.find(e => e.id === id && e.kind === "technique");
  if (entry?.check?.operation !== kind || snapshot.withdrawn.includes(id))
    throw Error("This library does not provide that fit technique.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"bd-fit-"));
  try {
    const cases = {};
    for (const side of ["positive","negative"]) {
      const pass = side === "positive";
      const source = snapshot.fixtures[entry.check[side]];
      const file = side + ".bp.toml";
      const output = side + ".json";
      fs.writeFileSync(path.join(dir,file),source,{flag:"wx",mode:0o600});
      let code = 0;
      try {
        await execute(bin,["solve",file,"--strict","--out-json",output],
          {cwd:dir,signal,timeout:10000,maxBuffer:2**20});
      } catch (e) {
        if (e.code !== 3) throw e;
        code = e.code;
      }
      if (code !== (pass ? 0 : 3)) throw Error("Unexpected solve result for " + id);
      const bp = JSON.parse(fs.readFileSync(path.join(dir,output),"utf8"));
      const row = bp.mates?.find(m => m.kind === kind && m.passed === pass);
      const failures = bp.constraints.filter(c => !c.passed);
      if (bp.passed !== pass || !row || (pass ? failures.length :
          !failures.length || !failures.every(c => c.kind === kind && c.index === row.constraint_index) ||
          !row.failure_codes?.length)) throw Error("Fixture failed outside the intended mate.");
      cases[side] = {source, result:fitSummary(bp)};
    }
    return {kind, id, digest, ...cases};
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
