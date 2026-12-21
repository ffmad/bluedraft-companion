// The owner has to opt in here. HTTP and remote tool requests never call this.
import path from "node:path";
import fs from "node:fs/promises";
import { componentSession } from "./components.mjs";

export async function componentCommand(brain, args) {
  const [cmd, ...rest] = args;
  const fields = new Map();
  const allow = {
    lab: ["out"],
    pair: ["front", "side", "source"],
    annotate: ["front", "out", "point", "source"],
    correct: ["front", "labels", "source"],
    teach: ["front", "source", "mask", "roles", "labels"],
    review: ["front", "source", "mask", "roles", "labels", "revision"],
    status: [],
    prepare: [],
    history: [],
    build: ["front", "out", "source", "profiles", "point", "inspect", "guarded", "isolate"],
    forget: ["source", "all", "include-structure"],
  };
  if (!Object.hasOwn(allow, cmd))
    throw Error(
      "Choose lab, annotate, correct, teach, pair, review, build, prepare, status, history or forget",
    );
  const permitted = new Set([
    "brain",
    "scope",
    "project",
    "edition",
    "branch",
    ...(cmd === "forget" ? [] : ["encoder"]),
    ...allow[cmd],
  ]);
  for (let i = 0; i < rest.length; i++) {
    const tag = rest[i].slice(2);
    if (!rest[i].startsWith("--") || !permitted.has(tag) || fields.has(tag))
      throw Error("Unexpected or repeated option");
    const value = ["all", "profiles", "inspect", "guarded", "isolate", "include-structure"].includes(tag)
      ? true
      : rest[++i];
    if (!value || String(value).startsWith("--")) throw Error("Missing --" + tag);
    fields.set(tag, value);
  }
  const get = (k) => fields.get(k);
  const require = (k) => {
    if (!get(k)) throw Error("Missing --" + k);
    return get(k);
  };
  const project = {
    scope: require("scope"),
    spaceProject: require("project"),
    branch: get("branch"),
    edition: get("edition"),
  };
  if (cmd === "forget") {
    if (!!get("all") === !!get("source")) throw Error("Choose --source <id> or --all");

    return brain.components.withdraw(project, {
      lineage: get("source"),
      includeStructure: !!get("include-structure"),
    });
  }
  const session = await componentSession(brain, project, { encoder: get("encoder") });
  try {
    if (cmd === "lab") {
      const { runPartLab } = await import("./component-lab.mjs");
      return await runPartLab(session, {
        project,
        encoder: get("encoder") ?? "metal",
        dir: path.resolve(require("out")),
      });
    }
    if (cmd === "status") return session.status();
    if (cmd === "history")
      return { status: session.status(), reviews: session.reviews(), summary: session.feedback() };
    if (cmd === "prepare") return session.prepare();
    const primary = path.resolve(require("front"));
    if (cmd === "pair")
      return await session.pair({ primary, side: path.resolve(require("side")), lineage: require("source") });
    const spot = get("point");
    if (spot && !/^\d+,\d+$/.test(spot)) throw Error("Use --point x,y in original pixels");
    const point = spot?.split(",").map(Number);
    if (cmd === "annotate")
      return await session.annotate(path.resolve(require("out")), primary, { point, lineage: get("source") });
    if (cmd === "build") {
      const dir = path.resolve(require("out"));
      const result = await session.capture(dir, primary, {
        point,
        isolate: get("isolate"),
        guarded: get("guarded"),
        inspect: get("inspect"),
        lineage: get("source"),
        profiles: get("profiles"),
      });
      return {
        dir,
        original: path.join(dir, "object.glb"),
        depth: result.depth,
        backend: result.depthBackend,
        shape: result.structure,
        components: result.components,
        study: result.study,
      };
    }

    const read = async (k) => {
      const file = path.resolve(require(k));
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > 65536) throw Error("Invalid label file");
      return JSON.parse(await fs.readFile(file, "utf8"));
    };
    if (cmd === "correct") require("labels");
    if (get("labels") && (get("mask") || get("roles"))) throw Error("Choose one annotation format");
    const record = get("labels") ? await read("labels") : undefined;
    const lineage = cmd === "correct" ? get("source") || "photo-" + record?.source : require("source");
    const expectedRevision =
      cmd === "review" || cmd === "correct" ? get("revision") || record?.revision : undefined;
    if (cmd === "review" && !expectedRevision)
      throw Error("Review needs an annotated proposal or --revision");
    if (record?.revision && cmd === "teach") throw Error("Use review to compare this correction");
    const result = await session.learn({
      primary,
      lineage,
      expectedRevision,
      record,
      ...(!record && { roles: await read("roles"), mask: path.resolve(require("mask")) }),
    });
    return cmd === "correct"
      ? {
          ...result,
          ...(result.customSource ? {} : { source: lineage }),
          previous: record.book,
          current: session.status().revision,
        }
      : result;
  } finally {
    session.close();
  }
}
