// Zero-dependency stdio JSON-RPC 2.0 MCP server for BlueDraft Editorial workspaces.
// Enforces strict schema validation (rejects unknown args & non-boolean flags), cross-process locking,
// non-blocking concurrent request dispatch, and sanitized errors without host path leaks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import manifest from "../package.json" with { type: "json" };
import {
  adjustWorkspaceAudio,
  adjustWorkspaceFinish,
  compareWorkspaceRevisions,
  createEditorialWorkspace,
  createWorkspaceNote,
  defaultEditorialRoot,
  getEditorialAssetCatalog,
  getEditorialWorkspaceDetail,
  getWorkspaceNotes,
  listEditorialWorkspaces,
  patchWorkspaceNote,
  triggerWorkspaceBuild,
  triggerWorkspaceExport,
  triggerWorkspaceRollback,
  updateWorkspaceTimeline,
} from "./editorial-api.mjs";

const slugPattern = "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$";
const safeIdSchema = { type: "string", pattern: slugPattern };
const gainSchema = { type: "number", minimum: -60, maximum: 18 };

const obj = (properties, required = []) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});

const tool = (name, description, inputSchema, readOnlyHint = false) => ({
  name,
  description,
  inputSchema,
  annotations: {
    readOnlyHint,
    destructiveHint: false,
    openWorldHint: false,
  },
});

export const tools = [
  tool(
    "editorial_list_workspaces",
    "List local BlueDraft editorial workspaces under the configured editorial root, with accepted revision IDs, verification status, and revision counts.",
    obj({}),
    true,
  ),
  tool(
    "editorial_status",
    "Inspect one editorial workspace: accepted revision integrity, shot breakdown, cut boundaries, filmCraftQa (motion, continuity, cinematography, physics/contact, BS.1770-4 loudness), QA sync metrics, editable timeline, and revision history.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug under the configured editorial root." },
      },
      ["workspace"],
    ),
    true,
  ),
  tool(
    "editorial_build",
    "Run an incremental multi-shot editorial build for a workspace timeline into an isolated staged candidate and atomically promote on QA pass. Pass dryRun=true to inspect shot cache hits without rendering.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        label: { type: "string", maxLength: 64, description: "Optional short revision label." },
        dryRun: { type: "boolean", description: "Plan and report shot cache hits without rendering or promoting." },
      },
      ["workspace"],
    ),
  ),
  tool(
    "editorial_adjust_audio",
    "Adjust audio bus gains (effects_db, score_db, master_gain_db), broadcast mastering (BS.1770-4 LUFS / EQ / 4x true-peak limiter), FX sidechain score ducking, score_fit, or export_stems on the accepted editorial revision using its verified picture (-c:v copy, 0 frames traced), sync/loudness QA, and atomic promotion. Pass expectedRevisionId to reject concurrent drift.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        expectedRevisionId: {
          ...safeIdSchema,
          description: "Optional expected accepted revision ID; rejects with error if workspace drifted.",
        },
        effects_db: { ...gainSchema, description: "Soundstage effects bus gain in dB [-60..18]." },
        score_db: { ...gainSchema, description: "Score bed gain in dB [-60..18]." },
        master_gain_db: { ...gainSchema, description: "Master trim gain in dB [-60..18]." },
        mastering: {
          type: ["object", "null"],
          description:
            "Optional BS.1770-4 broadcast mastering config ({ target_lufs, true_peak_db, highpass_hz, eq, verify_loudness }) or null to disable.",
        },
        ducking: {
          type: ["object", "null"],
          description:
            "Optional FX-driven sidechain score ducking ({ threshold_db, ratio, max_reduction_db, attack_ms, release_ms, hold_ms, highpass_hz }) or null to disable.",
        },
        score_fit: {
          type: ["string", "object", "null"],
          description: "Optional score duration fitting ('strict'|'trim'|'loop'|'pad' or config object) or null to reset.",
        },
        export_stems: {
          type: "boolean",
          description: "When true, write verified 24-bit stems/fx.wav and stems/score.wav alongside master.wav.",
        },
        label: { type: "string", maxLength: 64, description: "Optional short revision label." },
      },
      ["workspace"],
    ),
  ),
  tool(
    "editorial_adjust_finish",
    "Apply or clear zero-retrace picture finishing (preset look, color grade, .cube LUT, letterbox, fade-in/out, dip cuts, vector title cards, SRT/VTT/mov_text captions, and storyboard contact sheet) directly from verified raw picture (0 Metal 3 frames traced) with full film-QA and atomic promotion. Pass finish: null to clear finishing.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        expectedRevisionId: {
          ...safeIdSchema,
          description: "Optional expected accepted revision ID; rejects with error if workspace drifted.",
        },
        finish: {
          type: ["object", "null"],
          description:
            "Picture finishing specification ({ preset, grade, lut, letterbox, fade_in_s, fade_out_s, dip_cuts, titles, captions, storyboard }) or null to clear.",
        },
        label: { type: "string", maxLength: 64, description: "Optional short revision label." },
      },
      ["workspace", "finish"],
    ),
  ),
  tool(
    "editorial_rollback",
    "Verify and atomically roll back an editorial workspace's accepted revision and current pointer to a previously committed revision ID. Fails closed if the target revision fails SHA-256 verification.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        revisionId: { ...safeIdSchema, description: "Target committed revision ID to promote." },
      },
      ["workspace", "revisionId"],
    ),
  ),
  tool(
    "editorial_list_catalog",
    "List discoverable local environment sets, BlueDraft reel projects, video clips, and audio assets strictly inside allowed editorial asset roots (and optionally one workspace directory).",
    obj({
      workspace: { ...safeIdSchema, description: "Optional editorial workspace slug to include workspace-local assets." },
    }),
    true,
  ),
  tool(
    "editorial_create_workspace",
    "Create a new local editorial workspace with a validated, path-confined bluedraft.editorial.v1 timeline. Optionally runs the initial build immediately.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "New editorial workspace slug." },
        timeline: { type: "object", description: "Complete bluedraft.editorial.v1 timeline specification." },
        build: { type: "boolean", description: "Optional: build and promote the initial cut immediately." },
        label: { type: "string", maxLength: 64, description: "Optional short revision label when build=true." },
      },
      ["workspace", "timeline"],
    ),
  ),
  tool(
    "editorial_update_timeline",
    "Update an editorial workspace's timeline.json (shots, order, trims, camera.offsets, audio, QA) under cross-process lock with optional drift guards and immediate incremental build.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        timeline: { type: "object", description: "Complete bluedraft.editorial.v1 timeline specification." },
        expectedRevisionId: {
          ...safeIdSchema,
          description: "Optional expected accepted revision ID; rejects with conflict if workspace drifted.",
        },
        expectedTimelineSha256: {
          type: "string",
          pattern: "^[0-9a-f]{64}$",
          description: "Optional expected SHA-256 of existing timeline.json; rejects with conflict if draft drifted.",
        },
        expectedTimelineAbsent: {
          type: "boolean",
          description: "Optional: assert that no local draft timeline.json exists yet (409 if another editor created it first).",
        },
        build: { type: "boolean", description: "Optional: immediately build and atomically promote after saving." },
        label: { type: "string", maxLength: 64, description: "Optional short revision label when build=true." },
      },
      ["workspace", "timeline"],
    ),
  ),
  tool(
    "editorial_list_notes",
    "List frame-pinned director review notes for an editorial workspace (optionally filtered by status: open, resolved, or all).",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        status: { type: "string", enum: ["all", "open", "resolved"], description: "Filter by status (default all)." },
      },
      ["workspace"],
    ),
    true,
  ),
  tool(
    "editorial_add_note",
    "Pin a director review note to a specific presented frame on an editorial workspace. Open blocker notes fail Visual QA and block Release export until resolved. Pass expectedRevisionId to reject concurrent revision drift.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        expectedRevisionId: {
          ...safeIdSchema,
          description: "Optional expected accepted revision ID; rejects with conflict if workspace drifted.",
        },
        frame: { type: "integer", minimum: 0, maximum: 36000, description: "Target presented frame index (0-based)." },
        text: { type: "string", minLength: 1, maxLength: 1000, description: "Director note text." },
        severity: {
          type: "string",
          enum: ["blocker", "note"],
          description: "Severity ('blocker' fails Visual/Release gate; 'note' is informational). Default 'blocker'.",
        },
        shotId: { type: "string", maxLength: 64, description: "Optional shot ID (validated against verified accepted shot metadata)." },
        timeS: { type: "number", minimum: 0, description: "Optional timestamp in seconds (validated against presented frame interval)." },
      },
      ["workspace", "frame", "text"],
    ),
  ),
  tool(
    "editorial_resolve_note",
    "Resolve, reopen, or edit a frame-pinned director review note on an editorial workspace. Pass expectedRevisionId to reject concurrent revision drift.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        noteId: { ...safeIdSchema, description: "Review note ID." },
        expectedRevisionId: {
          ...safeIdSchema,
          description: "Optional expected accepted revision ID; rejects with conflict if workspace drifted.",
        },
        status: { type: "string", enum: ["open", "resolved"], description: "New note status (default 'resolved')." },
        severity: { type: "string", enum: ["blocker", "note"], description: "Optional severity update." },
        text: { type: "string", minLength: 1, maxLength: 1000, description: "Optional updated note text." },
        resolutionNote: { type: "string", maxLength: 500, description: "Optional note explaining how the issue was resolved." },
      },
      ["workspace", "noteId"],
    ),
  ),
  tool(
    "editorial_export_delivery",
    "Export a verified immutable delivery bundle (film.mp4, cover.png, qa.json, delivery.json, SHA256SUMS.txt, plus optional multi-format profiles like ProRes 422 HQ, WebM VP9, 9:16/1:1 social crops, 720p proxy, and storyboard/caption extras) from the accepted revision. Fails closed unless 3-tier film verdict is Release READY (unless allowUnready=true for workprint export).",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        expectedRevisionId: {
          ...safeIdSchema,
          description: "Optional expected accepted revision ID; rejects with conflict if workspace drifted.",
        },
        coverFrame: { type: "integer", minimum: 0, maximum: 36000, description: "Optional frame index for cover.png." },
        allowUnready: {
          type: "boolean",
          description: "Allow exporting a workprint when Release verdict is not READY (stamps releaseGateBypassed=true). Default false.",
        },
        profiles: {
          type: "array",
          items: {
            type: "string",
            enum: ["prores_422hq", "webm_vp9", "social_vertical_9x16", "social_square_1x1", "review_720p"],
          },
          description: "Optional additional verified delivery transcode profiles to package and hash alongside film.mp4.",
        },
        socialFit: {
          type: "string",
          enum: ["blur_pad", "crop"],
          description: "Reframing mode for 9:16 / 1:1 social profiles (default 'blur_pad').",
        },
        includeExtras: {
          type: "boolean",
          description: "Include verified storyboard.png, captions.vtt, and captions.srt in the export bundle when present.",
        },
      },
      ["workspace"],
    ),
  ),
  tool(
    "editorial_compare_revisions",
    "Compare two verified committed revisions in an editorial workspace: quantitative video/audio/loudness/QA/finish/shot diffs plus optional exact per-frame pixel PSNR, MAE, and changed-pixel percentage.",
    obj(
      {
        workspace: { ...safeIdSchema, description: "Editorial workspace slug." },
        revA: { ...safeIdSchema, description: "Baseline committed revision ID." },
        revB: { ...safeIdSchema, description: "Candidate committed revision ID." },
        frame: { type: "integer", minimum: 0, maximum: 36000, description: "Optional frame index to compute exact pixel PSNR/MAE diff." },
        mode: { type: "string", enum: ["diff", "side_by_side", "wipe"], description: "Visual diff mode when frame is specified (default 'diff')." },
      },
      ["workspace", "revA", "revB"],
    ),
    true,
  ),
];

const toolByName = new Map(tools.map((t) => [t.name, t]));

function assertAllowedKeys(args, allowed) {
  for (const k of Object.keys(args)) {
    if (!allowed.includes(k)) {
      throw Error(`Unknown argument: ${k}`);
    }
  }
}

function sanitizeText(raw, editorialRoot, assetRoots = null) {
  let msg = String(raw || "");
  const envRoots = (process.env.BLUEDRAFT_EDITORIAL_ASSET_ROOTS || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const allAssetRoots = [...(Array.isArray(assetRoots) ? assetRoots : []), ...envRoots];
  const roots = [
    ...(editorialRoot ? [[editorialRoot, "<editorial-root>"]] : []),
    ...allAssetRoots.map((r, i) => [r, `<asset-root-${i}>`]),
    [os.homedir(), "<home>"],
  ];
  for (const [r, token] of roots) {
    if (!r) continue;
    msg = msg.split(r).join(token);
    try {
      const real = fs.realpathSync(r);
      if (real && real !== r) msg = msg.split(real).join(token);
    } catch {
      // Root may not exist yet.
    }
  }
  return msg.replace(/(?:\/[a-zA-Z0-9._-]+){2,}/g, (m) => (m.startsWith("/api/") ? m : "<host-path>"));
}

function sanitizeError(err, editorialRoot, assetRoots = null) {
  return sanitizeText(err?.message || err || "Tool execution failed", editorialRoot, assetRoots).slice(0, 750);
}

const HOST_PATH_RESPONSE_KEYS = new Set([
  "editorialRoot",
  "workspaceDir",
  "cacheRoot",
  "revisionDir",
  "acceptedFile",
  "currentLink",
  "filmPath",
  "picturePath",
  "audioWavPath",
  "exportDir",
  "pointerPath",
  "deliveryPath",
  "coverPath",
  "checksumsPath",
  "source",
]);

const SANITIZE_TEXT_KEYS = new Set([
  "blockers",
  "acceptedBlockers",
  "reasons",
  "error",
  "timelineError",
  "notesError",
  "staleReason",
]);

function stripMcpHostPaths(value, editorialRoot, assetRoots = null, parentKey = null) {
  if (typeof value === "string") {
    return SANITIZE_TEXT_KEYS.has(parentKey) ? sanitizeText(value, editorialRoot, assetRoots) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripMcpHostPaths(item, editorialRoot, assetRoots, parentKey));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (HOST_PATH_RESPONSE_KEYS.has(k)) continue;
    if (k === "workspace" && typeof v === "string" && (path.isAbsolute(v) || v.includes(path.sep))) {
      out[k] = path.basename(v);
      continue;
    }
    out[k] = stripMcpHostPaths(v, editorialRoot, assetRoots, k);
  }
  return out;
}

export function createEditorialMcpHandler({ editorialRoot = null, assetRoots = null } = {}) {
  const root = defaultEditorialRoot(editorialRoot);

  return async function handleTool(name, args = {}) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw Error("Tool arguments must be an object");
    }
    const spec = toolByName.get(name);
    if (!spec) throw Error(`Unknown editorial MCP tool: ${name}`);
    assertAllowedKeys(args, Object.keys(spec.inputSchema.properties || {}));

    switch (name) {
      case "editorial_list_workspaces":
        return listEditorialWorkspaces(root);
      case "editorial_status":
        return getEditorialWorkspaceDetail(root, args.workspace);
      case "editorial_build": {
        if (args.dryRun !== undefined && typeof args.dryRun !== "boolean") {
          throw Error("dryRun must be a boolean");
        }
        if (args.label !== undefined && (typeof args.label !== "string" || args.label.length > 64)) {
          throw Error("label must be a string up to 64 characters");
        }
        return triggerWorkspaceBuild(
          root,
          args.workspace,
          { dryRun: Boolean(args.dryRun), label: args.label || null },
          { assetRoots },
        );
      }
      case "editorial_adjust_audio": {
        if (args.label !== undefined && (typeof args.label !== "string" || args.label.length > 64)) {
          throw Error("label must be a string up to 64 characters");
        }
        const { workspace, ...gains } = args;
        return adjustWorkspaceAudio(root, workspace, gains, { assetRoots });
      }
      case "editorial_adjust_finish": {
        if (args.label !== undefined && (typeof args.label !== "string" || args.label.length > 64)) {
          throw Error("label must be a string up to 64 characters");
        }
        const { workspace, ...payload } = args;
        return adjustWorkspaceFinish(root, workspace, payload, { assetRoots });
      }
      case "editorial_rollback":
        return triggerWorkspaceRollback(root, args.workspace, args.revisionId);
      case "editorial_list_catalog":
        return getEditorialAssetCatalog(root, { assetRoots, workspaceId: args.workspace || null });
      case "editorial_create_workspace":
        return createEditorialWorkspace(
          root,
          args.workspace,
          {
            timeline: args.timeline,
            ...(args.build !== undefined ? { build: args.build } : {}),
            ...(args.label !== undefined ? { label: args.label } : {}),
          },
          { assetRoots },
        );
      case "editorial_update_timeline":
        return updateWorkspaceTimeline(
          root,
          args.workspace,
          {
            timeline: args.timeline,
            ...(args.expectedRevisionId !== undefined ? { expectedRevisionId: args.expectedRevisionId } : {}),
            ...(args.expectedTimelineSha256 !== undefined ? { expectedTimelineSha256: args.expectedTimelineSha256 } : {}),
            ...(args.expectedTimelineAbsent !== undefined ? { expectedTimelineAbsent: args.expectedTimelineAbsent } : {}),
            ...(args.build !== undefined ? { build: args.build } : {}),
            ...(args.label !== undefined ? { label: args.label } : {}),
          },
          { assetRoots },
        );
      case "editorial_list_notes": {
        const status = args.status === undefined ? "all" : args.status;
        if (!["all", "open", "resolved"].includes(status)) {
          throw Error("status must be 'all', 'open', or 'resolved'");
        }
        return getWorkspaceNotes(root, args.workspace, { status });
      }
      case "editorial_add_note": {
        const { workspace, ...notePayload } = args;
        return createWorkspaceNote(root, workspace, notePayload);
      }
      case "editorial_resolve_note": {
        const { workspace, noteId, ...rest } = args;
        const patch = {
          status: rest.status !== undefined ? rest.status : "resolved",
          ...(rest.expectedRevisionId !== undefined ? { expectedRevisionId: rest.expectedRevisionId } : {}),
          ...(rest.severity !== undefined ? { severity: rest.severity } : {}),
          ...(rest.text !== undefined ? { text: rest.text } : {}),
          ...(rest.resolutionNote !== undefined ? { resolutionNote: rest.resolutionNote } : {}),
        };
        return patchWorkspaceNote(root, workspace, noteId, patch);
      }
      case "editorial_export_delivery": {
        const { workspace, ...opts } = args;
        return triggerWorkspaceExport(root, workspace, opts);
      }
      case "editorial_compare_revisions": {
        const { workspace, ...opts } = args;
        return compareWorkspaceRevisions(root, workspace, opts);
      }
      default:
        throw Error(`Unknown editorial MCP tool: ${name}`);
    }
  };
}

export async function serve({ editorialRoot = null, assetRoots = null, call = null } = {}) {
  const root = defaultEditorialRoot(editorialRoot);
  const handler = call || createEditorialMcpHandler({ editorialRoot: root, assetRoots });
  const send = (id, result, error) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result, error }) + "\n");

  const inflight = new Set();
  const dispatch = async (request) => {
    const { id, method, params } = request;
    if (id === undefined) return;
    switch (method) {
      case "initialize": {
        const version = params?.protocolVersion;
        send(id, {
          protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(version)
            ? version
            : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "bluedraft-editorial", version: manifest.version },
        });
        break;
      }
      case "ping":
        send(id, {});
        break;
      case "tools/list":
        send(id, { tools });
        break;
      case "tools/call":
        if (!toolByName.has(params?.name)) {
          send(id, undefined, { code: -32602, message: "Unknown tool" });
          break;
        }
        try {
          const rawArgs = params?.arguments === undefined ? {} : params.arguments;
          const rawValue = await handler(params.name, rawArgs);
          const value = params.name === "editorial_list_catalog" ? rawValue : stripMcpHostPaths(rawValue, root, assetRoots);
          send(id, {
            content: [{ type: "text", text: JSON.stringify(value) }],
            structuredContent: value,
          });
        } catch (err) {
          send(id, {
            isError: true,
            content: [{ type: "text", text: sanitizeError(err, root, assetRoots) }],
          });
        }
        break;
      default:
        send(id, undefined, { code: -32601, message: "Method not found" });
    }
  };

  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      send(null, undefined, { code: -32700, message: "Parse error" });
      continue;
    }
    if (request?.jsonrpc !== "2.0" || typeof request.method !== "string") {
      send(null, undefined, { code: -32600, message: "Invalid request" });
      continue;
    }
    // Dispatch concurrently so ping/status remain responsive during long builds;
    // workspace mutations serialize safely through cross-process locks.
    const task = dispatch(request).finally(() => inflight.delete(task));
    inflight.add(task);
  }
  await Promise.allSettled([...inflight]);
  await new Promise((resolve) => process.stdout.write("", resolve));
}
