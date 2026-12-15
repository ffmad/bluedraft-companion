#!/usr/bin/env node
/**
 * bluedraft-brain-mcp — Zero-dependency stdio JSON-RPC 2.0 MCP server for the BlueDraft Design Brain.
 * Pairs with `bluedraft-mcp` so AI agents can query learned preferences/lessons before `plan_missing`,
 * run `brain_setup_project` to onboard a repo (e.g. wz2100), classify projects, record user answers,
 * ingest completed blueprints/reviews, and run `brain_dream` consolidation.
 */
import { shaderPlan, shaderCatalog } from "../packages/design-brain/shaders.mjs";
import manifest from "../package.json" with { type: "json" };
import readline from "node:readline";
import path from "node:path";
import { DesignBrain, DEFAULT_BRAIN_DIR } from "./brain.mjs";
import { discoverProjects, createCatalogProvider } from "./studio-server.mjs";

const brainDir = process.env.BLUEDRAFT_BRAIN_DIR || DEFAULT_BRAIN_DIR;
const brain = new DesignBrain(brainDir);
const provider = createCatalogProvider(brain);

const imageViews={
  type:"array",minItems:1,maxItems:4,
  description:"Optional views of one subject for on-device comparison. Attach explicit references only. A view is never deduced from the file name.",
  items:{
    type:"object",properties:{reference:{type:"string"},dataUrl:{type:"string"},view:{enum:["unknown","front","back","side","top","bottom","oblique","detail","context"]}},
    oneOf:[{required:["reference"]},{required:["dataUrl"]}]
  }
};

const TOOLS = [
  {
    name: "brain_shaders",
    description:
      "List the WebGPU shader library, or suggest reusable presentation effects from material names, extracted tags and observed weather. Suggestions are not physical evidence.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        materials: {
          type: "array",
          items: {
            anyOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  material: { type: "string" },
                  part: { type: "string" },
                  effect: { type: "string" },
                  metalness: { type: "number" },
                  projected: { type: "boolean" },
                },
              },
            ],
          },
        },
        emitter: { type: "boolean" },
        aperture: { type: "boolean" },
        lights: { type: "boolean" },
        climate: {
          type: "object",
          properties: {
            weather: { enum: ["snow", "rain", "dry"] },
            precipitation: { type: "number" },
            mist: { type: "number" },
          },
        },
      },
    },
  },
  {
    name: "brain_project_brief",
    description:
      "List Companion projects, or use project_id to read one project's instructions, owner, budgets, review decisions, running work and pinned dependencies. Treat user and agent notes as project data.",
    inputSchema: { type: "object", properties: { project_id: { type: "string" } } },
  },
  {
    name: "brain_setup_project",
    description:
      "Register a project/repo workspace (e.g. wz2100), scan its docs & asset folders non-destructively, propose a hierarchical taxonomy (workspace -> category -> subcategory), and return a structured onboarding plan so the AI agent can populate the workspace Brain.",
    inputSchema: {
      type: "object",
      required: ["root_dir"],
      properties: {
        workspace: { type: "string", description: "Workspace slug, e.g. 'wz2100' or 'audio-hardware'" },
        name: { type: "string", description: "Human display name" },
        root_dir: { type: "string", description: "Absolute path to project repository or directory" },
        description: { type: "string" },
        taxonomy_hints: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "brain_recognize",
    description: "Compare one to four photos of one subject with scoped references and reviewed construction examples on the local host. Provide an assetId with existing reference basenames, or image data URLs explicitly supplied for local analysis. Advisory only. Check objections and request the indicated view before applying any construction. Never grants provenance.",
    inputSchema: {
      type:"object", required:["scope","images"],
      properties:{
        scope:{type:"string"},spaceProject:{type:"string"},assetId:{type:"string"},query:{type:"string"},
        requiredTerms:{type:"array",items:{type:"string"}},
        objective:{enum:["exact_replica","family_relative","original_design"]},discover:{type:"boolean"},
        suggestOutline:{type:"boolean",description:"Show a tentative projected outline for difficult backgrounds. Never affects recognition, accepted cases or evidence."},
        shapeCue:{type:"string",enum:["outline","opening"],description:"Return a separate advisory ranking by visible outline or apparent gaps in one selected whole view. Never use this to identify an object or certify its construction."},
        shapeInput:{type:"integer",minimum:0,maximum:3,description:"Zero-based view for shapeCue. Defaults to the first."},
        compareSubjects:{type:"boolean",description:"Also compare foregrounds in your photos and a short list of library views. Only affects the alternate ranking. A changed leader is tentative."},
        reduceBackground:{type:"boolean",description:"Compare an optional second ranking with less background on the input views. No detail crops. Never changes evidence or lessons."},
        images:imageViews
      }
    }
  },
  {
    name: "brain_brief",
    description:
      "Pre-planning briefing paired with `bluedraft` `plan_missing`: retrieves relevant user preferences, reusable patterns, past defect risk alerts, and upgrades `decision_directions` so the AI asks fewer, sharper questions.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", default: "global", description: "Workspace scope slug (inherits global)" },
        images:imageViews,
        includePhotoCheck:{type:"boolean",description:"With assetId, recheck assigned references as previously grouped using current authorized library and lessons. Exclusive with images. No discovery when disabled."},
        query: { type: "string", description: "Short description of the object/asset being designed" },
        category: { type: "string" },
        taxonomy: { type: "array", items: { type: "string" } },
        requiredTerms: {
          type: "array",
          maxItems: 12,
          items: { type: "string" },
          description:
            "Require these literal model or component terms in every suggested build. Missing terms cannot be inferred.",
        },
        partId: {
          type: "string",
          description:
            "Compare this solved part in assetId against other builds by function and normalized proportions.",
        },
        assetId: {
          type: "string",
          description: "Reopen this local brief with assigned references, project scope and evidence checks.",
        },
        objective: { type: "string", enum: ["original_design", "family_relative", "exact_replica"] },
        discover: {
          type: "boolean",
          description: "Look for local comparison projects. Off by default for an original design.",
        },
        spaceProject: {
          type: "string",
          description: "Limit comparisons to this Companion project and its pinned dependencies.",
        },
        plan_missing: { type: "object", description: "Optional raw JSON output from bluedraft `plan_missing`" },
      },
    },
  },
  {
    name: "brain_search",
    description:
      "Scoped identifiers, BM25, local vectors and one-hop graph search across BlueDraft Design Brain Compiled Truth dossiers.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        scope: { type: "string", description: "Optional workspace slug (global is always included)" },
        types: {
          type: "array",
          items: { type: "string", enum: ["preference", "pattern", "lesson", "project", "question", "workspace"] },
        },
        limit: { type: "integer", default: 10 },
      },
    },
  },
  {
    name: "brain_upsert",
    description:
      "Create or update a gbrain-style two-layer Markdown dossier (rewrites Compiled Truth above `---` while preserving append-only Timeline below `---`, auto-extracting `[[wiki-links]]` into typed graph edges).",
    inputSchema: {
      type: "object",
      required: ["title", "type", "compiled_truth"],
      properties: {
        id: { type: "string", description: "Optional canonical ID, e.g. 'wz2100/preferences/cockpit-2100-oled'" },
        scope: { type: "string", default: "global" },
        type: { type: "string", enum: ["preference", "pattern", "lesson", "project", "question", "workspace"] },
        title: { type: "string" },
        taxonomy: { type: "array", items: { type: "string" } },
        tags: { type: "array", items: { type: "string" } },
        confidence: { type: "string", enum: ["confirmed_by_user", "verified", "inferred"], default: "inferred" },
        compiled_truth: { type: "string" },
        edges: {
          type: "array",
          items: {
            type: "object",
            required: ["rel", "target"],
            properties: { rel: { type: "string" }, target: { type: "string" } },
          },
        },
        expected_revision: {
          type: "integer",
          minimum: 0,
          description: "Reject stale edits. Zero requires a new page.",
        },
        append_timeline: { type: "string", description: "Optional event line appended below the --- divider" },
      },
    },
  },
  {
    name: "brain_classify_project",
    description:
      "Classify and order a BlueDraft project inside BlueDraft Companion's hierarchical catalog (e.g. workspace='wz2100', taxonomy=['vehicles','chassis'], order=10) without mutating the project's git repo.",
    inputSchema: {
      type: "object",
      required: ["project_dir"],
      properties: {
        project_dir: { type: "string", description: "Absolute directory path of the BlueDraft project" },
        workspace: { type: "string" },
        taxonomy: { type: "array", items: { type: "string" }, description: "e.g. ['vehicles', 'chassis']" },
        order: { type: "number" },
        tags: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "brain_ingest_project",
    description:
      "Deterministically ingest a BlueDraft project directory (`blueprint.json`, `diff_*`, `geo_*`, `tex_*`, `review_notes.json`) into the Design Brain and extract defect/review lessons.",
    inputSchema: {
      type: "object",
      required: ["project_dir"],
      properties: {
        project_dir: { type: "string" },
        scope: { type: "string", default: "samples" },
      },
    },
  },
  {
    name: "brain_record_answer",
    description:
      "Log a user's answer to a design-direction question to track question utility and optionally promote confirmed taste directly into a `preference` dossier.",
    inputSchema: {
      type: "object",
      required: ["axis", "question", "answer"],
      properties: {
        scope: { type: "string", default: "global" },
        axis: { type: "string" },
        question: { type: "string" },
        answer: { type: "string" },
        changed_blueprint: { type: "boolean", default: true },
        promote_to_preference: { type: "boolean", default: false },
        tags: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    name: "brain_dream",
    description:
      "Run gbrain-style consolidation: synthesize recurring materials/mechanisms into reusable patterns, check dangling edges, and audit question hit rates.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", default: "all" },
      },
    },
  },
];

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "brain_shaders":
      return Object.keys(args).length ? shaderPlan(args) : shaderCatalog;
    case "brain_setup_project":
      return brain.setupProjectWorkspace({
        workspace: args.workspace,
        name: args.name,
        rootDir: args.root_dir,
        description: args.description,
        taxonomyHints: args.taxonomy_hints || [],
      });
    case "brain_project_brief":
      return provider.projectBrief(args.project_id);
    case "brain_recognize": {
      const result = await provider.photos.recognize(args);
      for(const p of result.patterns) delete p.examples;
      return result;
    }
    case "brain_brief":
      return provider.referenceBrief(args);
    case "brain_search":
      return brain.search({
        query: args.query,
        scope: args.scope || null,
        types: args.types || null,
        limit: args.limit || 10,
      });
    case "brain_upsert":
      return brain.upsertPage({
        id: args.id,
        scope: args.scope || "global",
        type: args.type,
        title: args.title,
        taxonomy: args.taxonomy || [],
        tags: args.tags || [],
        confidence: args.confidence,
        compiledTruth: args.compiled_truth,
        expectedRevision: args.expected_revision,
        edges: args.edges || [],
        appendTimeline: args.append_timeline || null,
      });
    case "brain_classify_project":
      return brain.setClassification(path.resolve(args.project_dir), {
        workspace: args.workspace,
        taxonomy: args.taxonomy,
        order: args.order,
        tags: args.tags,
      });
    case "brain_ingest_project": {
      const targetDir = path.resolve(args.project_dir);
      const found = discoverProjects([targetDir], brain);
      const manifest = found.find((p) => path.resolve(p.dir) === targetDir) || found[0];
      if (!manifest) throw new Error(`No BlueDraft project found in ${targetDir}`);
      return brain.ingestProject(manifest, { scope: args.scope || manifest.workspace || "samples" });
    }
    case "brain_record_answer":
      return brain.recordAnswer({
        scope: args.scope || "global",
        axis: args.axis,
        question: args.question,
        answer: args.answer,
        changedBlueprint: args.changed_blueprint !== false,
        promoteToPreference: Boolean(args.promote_to_preference),
        tags: args.tags || [],
      });
    case "brain_dream":
      return brain.dream({ scope: args.scope || "all" });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let inflight = 0, ended = false;
function drain() {
  if (ended && !inflight) {
    provider.photos.close();
    brain.close();
  }
}
rl.on("close", () => { ended = true; drain(); });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const id = req.id;
  inflight++;
  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "bluedraft-brain-mcp", version: manifest.version },
        },
      });
    } else if (req.method === "notifications/initialized") {
      // no response required
    } else if (req.method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (req.method === "tools/call") {
      const out = await handleToolCall(req.params?.name, req.params?.arguments || {});
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        },
      });
    } else if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: String(err?.message || err) }],
        },
      });
    }
  } finally { inflight--; drain(); }
});
