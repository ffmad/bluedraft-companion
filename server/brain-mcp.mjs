#!/usr/bin/env node
/**
 * BlueDraft Companion host wrapper for `@bluedraft/brain`'s stdio MCP server.
 * Injects Companion's live project catalog, project-space provider, and discovery
 * while keeping the Brain engine, tool schemas, and protocol owned by `bluedraft-brain`.
 */
import manifest from "../package.json" with { type: "json" };
import { DesignBrain, DEFAULT_BRAIN_DIR } from "@bluedraft/brain/brain.mjs";
import { runBrainMcpServer } from "@bluedraft/brain/mcp-server.mjs";
import { discoverProjects, createCatalogProvider } from "./studio-server.mjs";

const brainDir = process.env.BLUEDRAFT_BRAIN_DIR || DEFAULT_BRAIN_DIR;
const brain = new DesignBrain(brainDir);
const provider = createCatalogProvider(brain);

runBrainMcpServer({
  brain,
  provider,
  discoverProjects,
  version: manifest.version,
});
