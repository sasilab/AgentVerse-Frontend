/* ===================================================================
   sw.js — AgentVerse service worker.
   Direct adaptation of BreezyBuddy's. Kept tiny on purpose:
     1. Allows registration.showNotification() so alerts fire when the
        tab is in the background.
     2. Focuses an existing AgentVerse tab when a notification is clicked.
   No asset caching — backend serves the latest files directly.
   =================================================================== */

self.addEventListener("install", () => { self.skipWaiting(); });

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Defensive: nuke ANY cache that the pre-rebuild SW (or a future
    // version) might have left behind. Without this, an old cache like
    // "agentverse-v1" can keep serving the previous app shell forever
    // and the user sees stale 405s / missing UI.
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of allClients) {
      if ("focus" in client) {
        try { client.postMessage({ type: "focus-chat" }); } catch (e) { /* ignore */ }
        return client.focus();
      }
    }
    if (self.clients.openWindow) {
      const win = await self.clients.openWindow("/");
      if (win) {
        try { win.postMessage({ type: "focus-chat" }); } catch (e) { /* ignore */ }
      }
      return win;
    }
  })());
});

// Pass-through fetch handler. Beginners can add caching here later.
self.addEventListener("fetch", () => { /* let network handle it */ });
