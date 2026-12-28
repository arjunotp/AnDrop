const CACHE_NAME = "androp-direct-v3";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./qr.js",
  "./signaling.js",
  "./zip.js",
  "./storage.js",
  "./app.js",
  "./manifest.json",
  "./icon.svg",
];

const DB_NAME = "androp-db";
const DB_VERSION = 1;
const CHUNK_STORE = "chunks";
const SHARE_STORE = "share_inbox";

function openDb() {
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CHUNK_STORE)) {
        const cs = db.createObjectStore(CHUNK_STORE, { keyPath: "id" });
        cs.createIndex("prefix", "prefix", { unique: false });
      }
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function saveSharedPayload(payload) {
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction(SHARE_STORE, "readwrite");
  tx.objectStore(SHARE_STORE).put({ id: "latest", ...payload, ts: Date.now() });
  await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Android Web Share Target (POST multipart/form-data -> ./share-target)
  if (event.request.method === "POST" && url.pathname.endsWith("/share-target")) {
    event.respondWith((async () => {
      try {
        const formData = await event.request.formData();
        const rawFiles = formData.getAll("files").filter((f) => f && typeof f !== "string" && f.size >= 0);
        const files = rawFiles.map((f) => ({
          name: f.name || "shared_file",
          type: f.type || "application/octet-stream",
          blob: f,
        }));
        const title = String(formData.get("title") || "").trim();
        const text = String(formData.get("text") || "").trim();
        const sharedUrl = String(formData.get("url") || "").trim();
        const combinedText = [title, text, sharedUrl].filter(Boolean).join("\n").trim();

        await saveSharedPayload({ files, text: combinedText });
      } catch {
        // Redirect cleanly even if share payload failed to parse
      }
      return Response.redirect("./?shared=1", 303);
    })());
    return;
  }

  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;

  // Serve cached app shell cleanly for offline use; update in background
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
