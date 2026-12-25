// 서비스워커: 앱 화면 파일은 저장하지 않고 항상 인터넷에서 최신 파일을 받음.
// 인터넷이 안 되면 "연결 필요" 안내만 보여주고 앱은 열리지 않음.
// (OCR 엔진만 예외로 폰에 저장 — 앱 버전과 상관없는 부품(Tesseract 5.5MB, PaddleOCR 12MB)이라 매번 받으면 느려지기만 함)
const OCR_CACHE = 'rh-ocr-v1';

const OFFLINE_HTML = `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>수리이력</title>
<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;
font:18px/1.5 -apple-system,"Noto Sans KR",sans-serif;background:#0f1115;color:#e6e8eb;text-align:center;padding:24px}
b{font-size:22px}button{margin-top:24px;font-size:18px;font-weight:700;padding:14px 28px;border:0;border-radius:14px;
background:#1f6feb;color:#fff}</style></head><body>
<div style="font-size:56px">📶</div><b>인터넷 연결이 필요해요</b>
<p>수리이력 앱은 인터넷이 연결된 상태에서만 열려요.<br>와이파이나 데이터를 켠 뒤 다시 시도해 주세요.</p>
<button onclick="location.reload()">다시 시도</button></body></html>`;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => {
  // 예전 버전이 저장해 둔 앱 화면 파일(rh-v1 ~ rh-v14)을 모두 지움
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== OCR_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // OCR 엔진: 한 번 받으면 폰에 저장된 것 사용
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

  // 앱 파일: 매번 서버에서 최신본 (브라우저 캐시도 건너뜀). 실패하면 연결 필요 안내
  e.respondWith(
    fetch(e.request, { cache: 'no-store' }).catch(() =>
      e.request.mode === 'navigate'
        ? new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        : Response.error())
  );
});
