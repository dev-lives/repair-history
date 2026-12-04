// 서비스워커: 인터넷이 되면 항상 최신 앱 파일, 안 되면 저장해 둔 파일로 동작.
// (예전 방식은 저장본을 먼저 보여줘서 폰에 옛 버전이 남는 문제가 있었음)
const CACHE = 'rh-v14';
const OCR_CACHE = 'rh-ocr-v1'; // OCR 엔진(약 5.5MB)은 앱 버전과 따로 보관 → 앱을 고쳐도 다시 받지 않음
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'db.js', 'ai.js', 'image.js', 'voice.js',
                'backup.js', 'ocr.js', 'ocr-parse.js', 'manifest.json', 'icon.svg',
                'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  // cache: 'reload' → GitHub Pages의 10분짜리 브라우저 캐시를 건너뛰고 서버의 최신 파일을 받음
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE && k !== OCR_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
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

  // 앱 파일: 네트워크 먼저(최신), 실패하면(오프라인) 저장본
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true }))
          || (e.request.mode === 'navigate' ? cache.match('./') : Response.error());
    }
  })());
});
