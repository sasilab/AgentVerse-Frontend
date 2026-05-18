/* AgentVerse service worker.
 * - Caches the app shell for offline.
 * - Receives polling-result messages from the page and shows notifications.
 * - Handles `periodicsync` where supported (Chromium/Android, installed PWAs).
 */

const CACHE = "agentverse-v1";
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./settings.js",
  "./notifications.js",
  "./icon.svg",
  "./manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Network-first for /api, cache-first for the shell.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/")) return; // don't intercept API
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});

// The page posts {type:"notify", title, body, tag} when AQI is unhealthy.
self.addEventListener("message", (event) => {
  const msg = event.data || {};
  if (msg.type === "notify") {
    self.registration.showNotification(msg.title, {
      body: msg.body,
      icon: "./icon.svg",
      badge: "./icon.svg",
      tag: msg.tag || "agentverse-aqi",
      renotify: true,
    });
  }
});

// Periodic sync (Chromium only, requires installed PWA + user permission).
// The page registers this via PeriodicSyncManager; we fetch + notify here.
self.addEventListener("periodicsync", (event) => {
  if (event.tag === "agentverse-aqi-check") {
    event.waitUntil(checkAqi());
  }
});

async function checkAqi() {
  // Read the same settings the page wrote.
  const cache = await caches.open(CACHE);
  const cfgResp = await cache.match("agentverse-config");
  if (!cfgResp) return;
  const cfg = await cfgResp.json();
  if (!cfg.backend || !cfg.city) return;

  try {
    const r = await fetch(`${cfg.backend}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ city: cfg.city }),
    });
    if (!r.ok) return;
    const data = await r.json();
    const unhealthy = ["poor", "very_poor", "extremely_poor"];
    if (unhealthy.includes(data.aqi_level)) {
      await self.registration.showNotification(
        `Air quality alert: ${data.city}`,
        {
          body: `AQI ${data.pollution.european_aqi} (${data.aqi_level}). ${data.meme.split(".")[0]}.`,
          icon: "./icon.svg",
          tag: "agentverse-aqi",
          renotify: true,
        }
      );
    }
  } catch (_) {
    /* silent */
  }
}
