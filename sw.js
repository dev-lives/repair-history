// 앱 화면 파일 캐시 (오프라인에서도 검색 가능). API 호출은 캐시하지 않음.
const CACHE = 'rh-v13';
const OCR_CACHE = 'rh-ocr-v1'; // OCR 엔진(약 5.5MB)은 앱 버전과 따로 보관 → 앱을 고쳐도 다시 받지 않음
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'db.js', 'ai.js', 'image.js', 'voice.js',
                'backup.js', 'ocr.js', 'ocr-parse.js', 'manifest.json', 'icon.svg',
                'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE && k !== OCR_CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // OCR 엔진: 한 번 받으면 캐시만 사용
  if (url.pathname.includes('/vendor/')) {
    e.respondWith(caches.open(OCR_CACHE).then(async cache => {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    }));
    return;
  }

  // 앱 파일: 캐시 먼저 보여주고 뒤에서 새 버전 받아두기
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(e.request);
    const fresh = fetch(e.request).then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; })
                                  .catch(() => cached);
    return cached || fresh;
  }));
});
