// Pure policy, shared by Node and browser. Studio snapshots only these fields.
import manifest from "../../package.json" with { type: "json" };
export const policy = Object.freeze(manifest.bluedraft);

function parse(value, what) {
  if (typeof value !== "string" || value.length > 32 ||
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) ||
      value.split(".").some(n => Number(n) > 0xffffffff))
    throw Error("Invalid " + what + " version. Expected stable major.minor.patch.");
  return value.split(".").map(Number);
}

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// Supported declarations are deliberately limited to lower-inclusive,
// upper-exclusive stable releases.
function bounds(range) {
  const pair = /^>=(\S+) <(\S+)$/.exec(range);
  if (!pair) throw Error("Invalid tool range " + range);
  return pair.slice(1).map(value => parse(value, "tool range"));
}
const [floor, ceiling] = bounds(policy.cliRange);
// Archives drafted before a solver is available target the portable baseline.
export const baseline = floor.join(".");

export function requireTool(tool, value) {
  const range = tool === "bluedraft-baker" ? policy.bakerRange : policy.cliRange;
  const [min, max] = bounds(range);
  const actual = parse(value, tool);
  if (compare(actual, min) < 0 || compare(actual, max) >= 0)
    throw Error(tool + " " + value + " is incompatible. Expected " + range + ".");
  return value;
}

export function requireProject(pkg, running) {
  const producer = parse(pkg.engine, "project engine");
  const minimum = pkg.minEngine === undefined
    ? [producer[0], producer[1], 0] : parse(pkg.minEngine, "project minEngine");
  if (compare(minimum, producer) > 0)
    throw Error("Project minEngine " + pkg.minEngine + " exceeds producer " + pkg.engine);
  if (running !== undefined) requireTool("bluedraft", running);
  if (compare(minimum, ceiling) >= 0 || (running && compare(minimum, parse(running, "bluedraft")) > 0))
    throw Error("Project requires BlueDraft >= " + minimum.join(".") +
      (running ? " (installed " + running + ")" : " (supported " + policy.cliRange + ")") +
      ". Upgrade before opening this project.");
  return minimum.join(".");
}

// Preserve producer metadata for unchanged source. An edit by a known local
// solver records that solver. A browser-only draft preserves its target line.
export function provenance(current, engine, changed) {
  if (current) requireProject(current, engine);
  else if (engine) requireTool("bluedraft", engine);
  const producer = (changed && engine) || current?.engine || engine || baseline;
  return {engine: producer, ...(current?.minEngine !== undefined && {minEngine: current.minEngine})};
}
