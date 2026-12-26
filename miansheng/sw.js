/* 眠声 service worker — 离线壳。所有音频处理仍在页面里完成。 */
const CACHE = 'miansheng-v1.3.0';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './simple.css',
  './manifest.webmanifest',
  './assets/icon.svg',
  './assets/icon-180.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './src/app.js',
  './src/audio-engine.js',
  './src/audio-worklet.js',
  './src/features.js',
  './src/dsp.js',
  './src/analysis.js',
  './src/scoring.js',
  './src/storage.js',
  './src/integrations.js',
  './src/fusion.js',
  './src/weather.js',
  './src/demo.js',
  './src/views.js',
  './src/charts.js',
  './src/icons.js',
  './src/wav.js',
  './src/selftest.js',
  './src/sound-model.js',
  './src/confidence.js',
  './src/disturbance.js',
  './src/report-summary.js',
  './src/report-image.js',
  './src/wechat.js',
  './src/schedule.js',
  './src/background.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./index.html', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // 代码和样式优先联网：版本升级后不先拿旧缓存；离线时再回退缓存。
  if (req.destination === 'script' || req.destination === 'style') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
