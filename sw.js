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

// One handler for both notification-body and notification-action clicks.
// Chrome dispatches the same `notificationclick` event in both cases;
// `event.action` is "" for a body tap, or the action id ("like" / "dislike")
// for an action button tap. There is NO separate notificationactionclick
// event — that's a common mis-name in older docs.
self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};

  // ----- Action button tapped: POST feedback, close notification, done. -----
  // We deliberately do NOT focus / open the app — the whole point of action
  // buttons is one-tap feedback from the notification shade.
  if (event.action === "like" || event.action === "dislike") {
    event.notification.close();
    const signal = event.action === "like" ? "up" : "down";
    event.waitUntil(
      fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          food: data.food || "",
          tip_id: data.tipId || "",
          city: data.city || "",
          signal,
        }),
      }).catch(() => { /* offline / 4xx — fail silently */ })
    );
    return;
  }

  // ----- Body tapped: focus tab + scrollIntoView the source chat bubble. -----
  event.notification.close();
  const scrollTo = data.msgId || "";
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of allClients) {
      if ("focus" in client) {
        try { client.postMessage({ type: "focus-chat", scrollTo }); } catch (e) { /* ignore */ }
        return client.focus();
      }
    }
    if (self.clients.openWindow) {
      const win = await self.clients.openWindow("/");
      if (win) {
        try { win.postMessage({ type: "focus-chat", scrollTo }); } catch (e) { /* ignore */ }
      }
      return win;
    }
  })());
});

// Pass-through fetch handler. Beginners can add caching here later.
self.addEventListener("fetch", () => { /* let network handle it */ });
