"use strict";

// Bewaart de app zelf, zodat hij ook met slechte verbinding opent.
// Online krijg je altijd de nieuwste versie.
const CACHE = "todothuis-v1";
const FILES = ["./", "style.css", "config.js", "app.js", "manifest.webmanifest", "icon-192.png"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Andere apps op dit domein hebben hun eigen caches: alleen onze oude opruimen.
    for (const key of await caches.keys()) {
      if (key.startsWith("todothuis-") && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    } catch (err) {
      const cached = await caches.match(request, { ignoreSearch: true });
      if (cached) return cached;
      throw err;
    }
  })());
});

self.addEventListener("push", (event) => {
  const { title, body, tag } = event.data.json();
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body,
      tag,
      icon: "icon-192.png",
      badge: "badge-96.png",
      lang: "nl",
    });
    for (const client of await self.clients.matchAll({ type: "window" })) client.postMessage("refresh");
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => client.url.startsWith(self.registration.scope));
    if (open) await open.focus();
    else await self.clients.openWindow("./");
  })());
});
