// Service Worker：让页面像独立 App 一样秒开。
// - 页面代码：网络优先（2.5 秒超时）→ 回退缓存，并顺手刷新缓存。服务端被冻结时也不会白屏
// - /vendor/ 模型与 WASM：缓存优先，首次后台预缓存（约 51MB，本机 1–2 秒）
// - /api/：永远走网络，不缓存
const VERSION = "v1";
const SHELL = ["/", "/index.html", "/style.css", "/app.js", "/nativecam.js", "/cv.js", "/poses.js", "/rules.js", "/overlay.js", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png"];
const HEAVY = ["/vendor/vision_bundle.mjs", "/vendor/wasm/vision_wasm_internal.js", "/vendor/wasm/vision_wasm_internal.wasm", "/vendor/models/pose_landmarker_lite.task", "/vendor/models/efficientnet_lite0.tflite"];

const reload = (u) => new Request(u, { cache: "reload" });

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const c = await caches.open(VERSION);
      await Promise.allSettled(SHELL.map((u) => c.add(reload(u))));
      for (const u of HEAVY) {
        try {
          await c.add(reload(u));
        } catch (err) {
          console.warn("预缓存失败（运行时再补）", u, err);
        }
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    fetch(req).then(
      (r) => { clearTimeout(t); resolve(r); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

async function networkThenCache(req, ms) {
  const c = await caches.open(VERSION);
  try {
    const r = await fetchWithTimeout(req, ms);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch (e) {
    /* 服务端冻结或离线 → 用缓存 */
  }
  const hit = (await c.match(req, { ignoreSearch: true })) || (await c.match("/index.html"));
  if (hit) return hit;
  return fetch(req); // 没缓存只能等网络
}

async function cacheFirst(req) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) {
    const c = await caches.open(VERSION);
    c.put(req, r.clone());
  }
  return r;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p.startsWith("/api/") || p === "/sw.js" || p === "/manifest.webmanifest") return; // 永远走网络
  if (p.startsWith("/vendor/")) return e.respondWith(cacheFirst(req));
  e.respondWith(networkThenCache(req, 2500));
});
