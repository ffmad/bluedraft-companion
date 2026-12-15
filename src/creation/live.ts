export interface RunReceipt {
  revision: string;
  sha: string;
  source?: string;
  elapsed: number;
  compute: number;
  cached: number;
  preview: boolean;
  gltf: { errors: number; warnings: number };
  checks: Record<string, { p0: number; p1: number; meshes?: number; closed?: number; sweeps?: number }>;
  stages: [string, number][];
}
export interface FilmVariant {
  variant: string;
  swatch: string;
  revision: string;
  preview: boolean;
  model: string;
}
export interface LiveStatus {
  model?: string;
  variants?: FilmVariant[];
  available: boolean;
  revision?: string;
  stage?: string;
  outlines?: number[][];
  study?: ArrayBuffer;
  preview?: boolean;
}
const path = (project: string, variant?: string) =>
  "/api/creation/" +
  encodeURIComponent(project) +
  "/rebuild" +
  (variant ? "?variant=" + encodeURIComponent(variant) : "");
export const savedSource = (id: string, model: string, variant?: string) =>
  path(id, variant) + (variant ? "&" : "?") + "model=" + encodeURIComponent(model);
export async function preparedSource(project: string, signal?: AbortSignal, variant?: string): Promise<LiveStatus> {
  // Builds are opt-in and loopback only. Ordinary playback is available on the LAN.
  if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname) || !/^[a-z0-9][\w.-]{0,127}$/i.test(project))
    return { available: false };
  const response = await fetch(path(project, variant), { cache: "no-store", signal });
  return response.ok ? response.json() : { available: false };
}
export async function performBuild(
  project: string,
  revision: string,
  signal: AbortSignal,
  status: (value: LiveStatus) => void,
  variant?: string,
) {
  let polling = true;
  let requested = false,
    latest: LiveStatus | undefined,
    study: ArrayBuffer | undefined;
  const readStudy = async () => {
    const response = await fetch(path(project, variant), {
      cache: "no-store",
      signal,
      headers: { "X-BlueDraft-Action": "study", "If-Match": revision },
    });
    if (response.status !== 200) return;
    study = await response.arrayBuffer();
    if (polling && latest && !signal.aborted) status({ ...latest, study });
  };
  const poll = async () => {
    try {
      const step = await preparedSource(project, signal, variant);
      if (polling && !signal.aborted && step.stage && step.revision === revision) {
        latest = step;
        status({ ...step, study });
        if (!requested && step.stage === "bake") {
          requested = true;
          void readStudy().catch(() => {}); // The dimensioned plan works without a raw viewport.
        }
      }
    } catch {
      // The POST below is authoritative. Losing a progress tick is harmless.
    }
    if (polling && !signal.aborted) timer = window.setTimeout(poll, 150);
  };
  let timer = window.setTimeout(poll, 85);
  try {
    const res = await fetch(path(project, variant), {
      method: "POST",
      cache: "no-store",
      signal,
      headers: { "X-BlueDraft-Action": "rebuild", "If-Match": revision },
    });
    if (!res.ok) throw Error((await res.json().catch(() => null))?.error || "Local build unavailable.");
    const receipt = JSON.parse(res.headers.get("X-BlueDraft-Run") || "{}") as RunReceipt;
    if (receipt.revision !== revision || receipt.cached !== 0 || !receipt.sha) throw Error("Missing build receipt.");
    const model = await res.arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", model);
    const fingerprint = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
    if (fingerprint !== receipt.sha) throw Error("This model does not match the build receipt.");
    return { model, receipt };
  } finally {
    polling = false;
    clearTimeout(timer);
  }
}
/** Keep the report portable. No paths, command output, browser data, source text or private URLs. */
export function buildProof(run: RunReceipt, log?: import("./journal").Journal) {
  return {
    schema: "bluedraft.creation.run.v1",
    source: { revision: run.revision, archive_sha256: run.source },
    model_sha256: run.sha,
    mode: run.preview ? "preview" : "strict",
    local_build_ms: run.elapsed,
    build_to_ready_ms: log && Math.round(log.elapsed * 1000),
    observed_stages: log?.events.map(({ at, stage }) => ({ at_ms: Math.round(at * 1000), stage })),
    native_pipeline_ms: run.compute,
    cached_stages: run.cached,
    stages: run.stages.map(([stage, duration_ms]) => ({ stage, duration_ms })),
    checks: run.checks,
    gltf: run.gltf,
  };
}
