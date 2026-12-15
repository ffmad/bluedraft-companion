// Minimal BlueDraft Companion PWA service worker.
// Keeps live APIs, SSE (/api/events), and local 3D builds strictly live (never stale-cached),
// while enabling native PWA installation on macOS, Linux, Windows, Android, and iOS.
const SW_VERSION = "bluedraft-companion-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API calls, live SSE streams, or large dynamic GLB/media streams.
  if (url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(
        () =>
          new Response(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BlueDraft Companion — Starting…</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b111c;color:#e8eef8;font:15px/1.5 -apple-system,BlinkMacSystemFont,Inter,sans-serif;text-align:center;padding:24px}main{max-width:420px;background:#131b2b;border:1px solid #24324a;border-radius:16px;padding:28px}h1{margin:0 0 8px;font-size:19px}p{margin:0 0 18px;color:#93a4be}code{background:#0b111c;padding:3px 7px;border-radius:6px;font-size:13px;color:#38bdf8}button{background:#2563eb;color:#fff;border:0;border-radius:10px;padding:10px 18px;font:600 14px inherit;cursor:pointer}</style></head><body><main><h1>BlueDraft Companion is offline</h1><p>Start the local server with <code>bluedraft-companion serve</code>, then reconnect.</p><button onclick="location.reload()">Retry</button></main></body></html>`,
            { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
          ),
      ),
    );
  }
});
