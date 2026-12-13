/* 賽事計時器 Service Worker：離線快取
 * - 網頁本體：網路優先（收訊差時 3 秒內沒回應就先用快取），斷網用快取
 * - 外部樣式／字型／圖示（Tailwind、Font Awesome、Google Fonts）：先回快取、背景更新
 * SW_VERSION 由 deploy-pages.yml 部署時自動寫入，每次部署都會讓瀏覽器安裝新版 SW。
 */
const SW_VERSION = '{{BUILD_VERSION}}';
const SHELL_CACHE = 'timer-shell-' + SW_VERSION;
const LIB_CACHE = 'timer-libs-v1';
const KEEP = [SHELL_CACHE, LIB_CACHE];

const SHELL_FILES = ['./', './index.html'];
const LIB_HOSTS = ['cdn.tailwindcss.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const LIB_PRECACHE = [
  'https://cdn.tailwindcss.com',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' })));
    // 外部函式庫先抓一份，第一次開啟後就能離線使用；抓不到不影響安裝
    const libs = await caches.open(LIB_CACHE);
    await Promise.all(LIB_PRECACHE.map(async (u) => {
      if (await libs.match(u)) return;
      try {
        const res = await fetch(new Request(u, { mode: 'no-cors' }));
        if (res && (res.ok || res.type === 'opaque')) await libs.put(u, res);
      } catch (e) { /* 離線或被擋：略過 */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((n) => n.startsWith('timer-') && !KEEP.includes(n)).map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

// 去掉 ?v= 之類防快取參數，讓同一個檔案只存一份
function stripQuery(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.toString();
}

// 網路優先；timeoutMs 內沒回應先回快取，網路回來後在背景更新快取
async function networkFirst(request, cacheKey, timeoutMs) {
  const cache = await caches.open(SHELL_CACHE);
  const fromCache = async () =>
    (await cache.match(cacheKey)) ||
    (await caches.match(cacheKey, { ignoreSearch: true })) ||
    (await caches.match(new URL('./index.html', self.registration.scope).toString()));

  const network = fetch(request).then(async (res) => {
    if (res && res.ok) await cache.put(cacheKey, res.clone());
    return res;
  });

  const timeout = new Promise((resolve) => setTimeout(resolve, timeoutMs, null));
  try {
    const first = await Promise.race([network, timeout]);
    if (first) return first;
    const cached = await fromCache();
    if (cached) return cached;
    return await network;
  } catch (e) {
    const cached = await fromCache();
    if (cached) return cached;
    throw e;
  }
}

// 快取優先，背景更新
async function staleWhileRevalidate(event) {
  const cache = await caches.open(LIB_CACHE);
  const cached = await cache.match(event.request, { ignoreVary: true });
  const update = fetch(event.request).then(async (res) => {
    if (res && (res.ok || res.type === 'opaque')) await cache.put(event.request, res.clone());
    return res;
  }).catch(() => null);
  if (cached) {
    event.waitUntil(update);
    return cached;
  }
  const res = await update;
  return res || Response.error();
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    const isPage = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
    if (isPage) {
      event.respondWith(networkFirst(req, stripQuery(req.url), 3000));
    }
    return;
  }

  if (LIB_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(event));
  }
});
