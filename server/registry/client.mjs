import { hash } from "../project-runner.cjs";
import { check, decodeAsset, maxAsset } from "./geometry.mjs";
import { fields } from "./layout.mjs";

const slugPattern = /^[a-z0-9][a-z0-9-]{1,63}$/;
const digest = /^[a-f0-9]{64}$/;
const route = "/api/registry/v1/models";
// Studio's versionedStaticUrl appends the first ten hex digits of the file's SHA-256.
const staticModel = /^\/projects\/[a-z0-9-]+\/[a-zA-Z0-9_.-]+\.glb(?:\?v=([a-f0-9]{10}))?$/;

// Only the operator can select an origin. No cookies, publishing tokens,
// redirects or user-supplied paths cross this read-only interface.
export function createClient(base) {
  const url = new URL(base);
  check(
    (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) &&
      url.origin === base.replace(/\/$/, ""),
    "Expected an HTTPS Studio origin or loopback",
  );
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  async function read(path, max = 1024 * 1024, allowMissing = false) {
    const target = new URL(path, url);
    check(target.origin === url.origin, "Invalid Studio origin");
    const res = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(15000) });
    if (allowMissing && res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    check(res.ok, "Studio registry returned HTTP " + res.status);
    check(Number(res.headers.get("content-length")) <= max, "Registry response too large");
    let n = 0;
    const parts = [];
    for await (const chunk of res.body) {
      n += chunk.length;
      check(n <= max, "Registry response too large");
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  // Older loopback Studio builds expose only the public Explore index.
  // Fall back only when the collection route itself is absent. Refetch on
  // every inspection so an unpublished model cannot survive in a cache.
  async function legacy(args, slug) {
    const { projects } = JSON.parse(await read("/api/explore", 4 * 1024 * 1024));
    check(Array.isArray(projects), "Unexpected Explore response");
    const tokens = [...new Set((args.query || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])];
    const modelSlugs = new Set(
      projects
        .filter((p) => p.visibility === "public" && p.published && p.glbUrl && p.stats?.kind !== "scene")
        .map((p) => p.slug),
    );
    const results = [];
    for (const p of projects) {
      if (
        p.visibility !== "public" ||
        !p.published ||
        !slugPattern.test(p.slug) ||
        !p.glbUrl ||
        (slug && p.slug !== slug)
      )
        continue;
      const kind = p.stats?.kind === "scene" ? "scene" : "model";
      const reusable =
        p.allowDownload === true &&
        p.allowFork === true &&
        typeof p.glbUrl === "string" && p.glbUrl.startsWith("/projects/" + p.slug + "/") && staticModel.test(p.glbUrl);
      if (
        (args.reusable && !reusable) ||
        (args.kind && args.kind !== kind) ||
        (args.domain && p.domain !== args.domain) ||
        (args.category && args.category.toLowerCase() !== p.category?.toLowerCase()) ||
        (args.useCase && !p.useCases?.includes(args.useCase))
      )
        continue;
      const title = [p.name, p.slug, p.handle, p.category, ...(p.tags || [])].join(" ").toLowerCase();
      const body = [p.tagline, p.domain, ...(p.useCases || [])].join(" ").toLowerCase();
      const score = tokens.reduce((n, t) => n + (title.includes(t) ? 3 : body.includes(t) ? 1 : 0), 0);
      if (tokens.length && !score) continue;
      const revision = hash(
        JSON.stringify([
          p.id,
          p.slug,
          p.glbUrl,
          p.stats?.revision ?? null,
          p.stats?.license ?? null,
          p.allowDownload,
          p.allowFork,
        ]),
      );
      const components =
        kind === "scene" && Array.isArray(p.stats.components)
          ? [
              ...new Set(
                p.stats.components
                  .slice(0, 48)
                  .filter((k) => typeof k === "string" && slugPattern.test(k) && modelSlugs.has(k)),
              ),
            ]
          : [];
      const data = {
        slug: p.slug,
        name: p.name,
        kind,
        components,
        creator: p.handle,
        category: p.category,
        domain: p.domain,
        tags: p.tags,
        useCases: p.useCases,
        revision,
        reusable,
        license: p.stats?.license || null,
        page: "/p/" + p.slug,
        hasSim: p.stats?.hasSim === true,
      };
      if (slug)
        return {
          ...data,
          model: reusable ? p.glbUrl : null,
          allowDownload: p.allowDownload,
          allowFork: p.allowFork,
          description: p.tagline,
        };
      results.push({ score, data });
    }
    check(!slug, "No public model with that slug");
    results.sort((a, b) => b.score - a.score || a.data.slug.localeCompare(b.data.slug));
    const start = args.offset ?? 0,
      end = start + (args.limit ?? 12);
    return {
      models: results.slice(start, end).map((r) => r.data),
      nextOffset: end < results.length ? end : null,
    };
  }
  async function search(args) {
    fields(args, ["query", "limit", "offset", "category", "domain", "useCase", "kind", "reusable"]);
    check([undefined, "model", "scene"].includes(args.kind), "Expected model or scene");
    check(
      (args.limit ?? 1) >= 1 &&
        (args.limit ?? 1) <= 40 &&
        (args.offset ?? 0) >= 0 &&
        (args.offset ?? 0) <= 100000 &&
        (args.query ?? "").length <= 240,
      "Invalid page or query",
    );
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) {
      check(
        k === "limit" || k === "offset"
          ? Number.isInteger(v)
          : k === "reusable"
            ? typeof v === "boolean"
            : typeof v === "string",
        "Invalid filter " + k,
      );
      q.set(k === "query" ? "q" : k, String(v));
    }
    const bytes = await read(route + "?" + q, undefined, local);
    if (bytes === null) return legacy(args);
    const result = JSON.parse(bytes);
    check(Array.isArray(result.models), "Unexpected registry response");
    return result;
  }
  async function resolve({ slug, revision, sha256 }, forImport = false) {
    check(typeof slug === "string" && slugPattern.test(slug), "Invalid model slug");
    const descriptor = await read(route + "/" + slug, undefined, local);
    if (descriptor === null)
      check((await read(route + "?limit=1", undefined, true)) === null, "No public model with that slug");
    const info = descriptor === null ? await legacy({}, slug) : JSON.parse(descriptor);
    check(info.slug === slug && digest.test(info.revision), "Invalid registry entry");
    check(revision === undefined || revision === info.revision, "Listing changed. Inspect the model again");
    if (!info.reusable || info.allowDownload !== true || info.allowFork !== true) {
      check(
        !forImport && sha256 === undefined,
        "This model is view-only. Download and remix permission are required",
      );
      return { info: { ...info, model: null, reusable: false } };
    }
    check(
      typeof info.model === "string" &&
        (/^\/api\/media\/[a-f0-9-]{36}\/model\/[a-f0-9]{24}$/.test(info.model) ||
          staticModel.test(info.model)),
      "Unsupported model location",
    );
    const bytes = await read(info.model, maxAsset);
    const actual = hash(bytes);
    const version = staticModel.exec(info.model)?.[1];
    check(!version || actual.startsWith(version), "Content changed. Refresh the model inspection");
    check(sha256 === undefined || actual === sha256, "Content changed. Refresh the model inspection");
    const asset = await decodeAsset(bytes);
    return {
      ...asset,
      bytes,
      info: {
        ...info,
        studio: url.origin,
        sha256: actual,
        measuredMm: asset.size,
        rectangularTop: asset.surface,
        supportSurface: asset.plane ?? null,
        animationCount: asset.doc.getRoot().listAnimations().length,
      },
    };
  }
  return { search, resolve };
}
