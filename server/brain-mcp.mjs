#!/usr/bin/env node
/**
 * bluedraft-brain-mcp — Zero-dependency stdio JSON-RPC 2.0 MCP server for the BlueDraft Design Brain.
 * Pairs with `bluedraft-mcp` so AI agents can query learned preferences/lessons before `plan_missing`,
 * run `brain_setup_project` to onboard a repo (e.g. wz2100), classify projects, record user answers,
 * ingest completed blueprints/reviews, and run `brain_dream` consolidation.
 */
import manifest from "../package.json" with { type: "json" };
import readline from "node:readline";
import path from "node:path";
import { DesignBrain, DEFAULT_BRAIN_DIR } from "./brain.mjs";
import { discoverProjects } from "./studio-server.mjs";

const brainDir = process.env.BLUEDRAFT_BRAIN_DIR || DEFAULT_BRAIN_DIR;
const brain = new DesignBrain(brainDir);

const TOOLS = [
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
    name: "brain_brief",
    description:
      "Pre-planning briefing paired with `bluedraft` `plan_missing`: retrieves relevant user preferences, reusable patterns, past defect risk alerts, and upgrades `decision_directions` so the AI asks fewer, sharper questions.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", default: "global", description: "Workspace scope slug (inherits global)" },
        query: { type: "string", description: "Short description of the object/asset being designed" },
        category: { type: "string" },
        taxonomy: { type: "array", items: { type: "string" } },
        plan_missing: { type: "object", description: "Optional raw JSON output from bluedraft `plan_missing`" },
      },
    },
  },
  {
    name: "brain_search",
    description:
      "Hybrid FTS5 BM25 + 1-hop typed knowledge graph search across BlueDraft Design Brain Compiled Truth dossiers.",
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

function handleToolCall(name, args = {}) {
  switch (name) {
    case "brain_setup_project":
      return brain.setupProjectWorkspace({
        workspace: args.workspace,
        name: args.name,
        rootDir: args.root_dir,
        description: args.description,
        taxonomyHints: args.taxonomy_hints || [],
      });
    case "brain_brief":
      return brain.briefForPlan({
        scope: args.scope || "global",
        query: args.query || "",
        category: args.category || "",
        taxonomy: args.taxonomy || [],
        planMissing: args.plan_missing || null,
      });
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
        confidence: args.confidence || "inferred",
        compiledTruth: args.compiled_truth,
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
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const id = req.id;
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
      const out = handleToolCall(req.params?.name, req.params?.arguments || {});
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
  }
});
