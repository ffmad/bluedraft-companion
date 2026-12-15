// Prefer the output actually selected by the native build. Legacy projects may
// have untextured animation experiments, so preserve their existing sort order.
export function nativeOutput(report, files) {
  const name = report?.final_glb;
  if (report?.schema_version !== "bluedraft.build.v1" || report.passed !== true ||
      report.dry_run !== false || typeof name !== "string" || !/^[^/\\]+\.glb$/i.test(name) ||
      !files.includes(name)) return null;
  return name;
}

export function stageMatches(state, projectId, expectedUrl) {
  if (state?.id !== projectId || !state.bridge || !state.title || state.title === "BlueDraft Studio" ||
      !(state.width > 100 && state.height > 100) || state.busy) return false;
  if (!expectedUrl) return true; // Blueprint-only project.
  return state.model?.url === expectedUrl.split("?")[0] && state.model.meshes > 0 &&
    !state.model.blockout && !state.model.loading && !state.model.error;
}

export const nextPaint = cdp => cdp.evalJs(
  "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))"
);

// The canvas exists before GLB decoding and sometimes shows a proxy for seconds.
// Wait until the matching mesh has mounted, then allow the renderer to present it.
export async function waitForStudioModel(cdp, projectId, expectedUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let state;
  do {
    state = await cdp.evalJs(`({
      title: document.querySelector(".quick-switch span")?.textContent?.trim() || "",
      id: document.querySelector(".project-workbench")?.dataset.projectId || "",
      bridge: Boolean(window.__BLUEDRAFT_STUDIO__),
      width: document.querySelector(".stage-workspace canvas")?.width || 0,
      height: document.querySelector(".stage-workspace canvas")?.height || 0,
      busy: Boolean(document.querySelector(".stage-loading-pill")),
      model: window.__bdStage?.getLoadState?.() || null
    })`).catch(error => {
      // Chrome can discard the previous document's JS context during Page.navigate.
      if (/Inspected target navigated|Execution context was destroyed|Cannot find context/.test(error.message)) return null;
      throw error;
    });
    if (stageMatches(state, projectId, expectedUrl)) {
      await nextPaint(cdp);
      return state;
    }
    if (state?.id === projectId && state?.model?.error) break;
    await new Promise(resolve => setTimeout(resolve, 60));
  } while (Date.now() < deadline);
  throw new Error(`Studio did not mount ${expectedUrl || projectId}: ${state?.model?.error ||
    JSON.stringify(state)}. Check the project and rebuild the Companion frontend if its bridge is missing.`);
}
