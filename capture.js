// 앱 안 촬영 화면: 카메라 화면 위에 업무폰 화면 틀을 띄우고, 화면이 충분히 크고 선명할 때만 찍음.
// 인식 오류의 대부분이 "멀리서·흔들려 찍은 사진"이라 찍는 순간을 앱이 잡아 줌.
// - 크기: 사진에서 업무폰 화면(밝은 사각형)의 폭이 사진 폭의 70% 이상(틀을 거의 채움), 찍힌 사진에서 750px 이상
// - 초점: 사진 폭을 1080px로 맞춘 크기에서 화면 가운데 세 곳(위·가운데·아래 400px 조각)의 선명도(라플라시안 분산) 중 가장 큰 값이 30 이상
//   (시험 사진: 선명 96~2200, 심하게 흔들림 6~13. 폭 360px로 줄여서 재면 흔들림이 가려져서 실제 크기 가까이에서 잼)
// 찍는 건 기사가 버튼으로 직접 함(자동 촬영은 준비 중에 멋대로 찍혀서 뺌). 조건이 맞으면 찍기 버튼이 초록색으로 바뀜.
// 카메라를 못 쓰는 경우(권한 거절·미지원) null을 돌려주면 기존 방식(기본 카메라 앱)으로 넘어감.

import { findQuad, rectifyScreen } from './rectify.js';

const PW = 360;
// 크기 기준은 "찍힐 사진에서 업무폰 화면 폭이 MIN_PX(900px) 이상"을 카메라 화면 비율로 바꿔서 씀.
//  - 최대 해상도 사진(ImageCapture)을 찍을 수 있는 폰: 사진이 크니까 멀리서(15~25cm) 찍어도 됨 → 폰 카메라가 초점을 잡을 수 있는 거리
//  - 못 찍는 폰(영상 화면 저장): 틀을 거의 채워야 함(최대 80%)
//  처음엔 크기를 "틀을 꽉 채움(70%)"으로 고정했는데, 그러려면 10cm 안쪽까지 붙여야 해서 폰 카메라 초점이 안 맞았음(2026.12.13)
export const MIN_PX = 800, MIN_SHARP = 30, TICK_MS = 250; // 800: 시험 사진 중 잘 읽힌 사진의 화면 폭은 936px 이상, 멀리서 찍은 사진은 456px 이하
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// 축소 흑백 배열에서 업무폰 화면을 찾고 사진 폭 대비 화면 폭 비율 (순수 계산 — 시험에서도 씀)
export function measure(g, w, h) {
  const q = findQuad(g, w, h);
  if (!q) return { found: false, width: 0 };
  const xs = q.map(p => p[0]);
  return { found: true, width: (Math.max(...xs) - Math.min(...xs)) / w };
}

export function lapVar(g, w, h) {
  let n = 0, s = 0, s2 = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, L = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    n++; s += L; s2 += L * L;
  }
  return n ? s2 / n - (s / n) ** 2 : 0;
}

// 사진 폭 1080px 기준으로 가운데 위·가운데·아래 400px 조각의 선명도 중 최대값 (빈 흰 영역에 걸려도 다른 조각이 글자를 잡음)
function sharpness(src, sw, sh) {
  const k = 1080 / sw, P = 400, side = P / k;
  const c = sharpness.c ||= document.createElement('canvas');
  c.width = P; c.height = P;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  let best = 0;
  for (const fy of [0.3, 0.5, 0.7]) {
    const sx = Math.max(0, sw / 2 - side / 2), sy = Math.max(0, Math.min(sh - side, sh * fy - side / 2));
    ctx.drawImage(src, sx, sy, side, side, 0, 0, P, P);
    const d = ctx.getImageData(0, 0, P, P).data, g = new Uint8Array(P * P);
    for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
    best = Math.max(best, lapVar(g, P, P));
  }
  return best;
}

function grayOf(src, sw, sh) {
  const ph = Math.round(sh * PW / sw);
  const c = grayOf.c ||= document.createElement('canvas');
  c.width = PW; c.height = ph;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, PW, ph);
  const d = ctx.getImageData(0, 0, PW, ph).data, g = new Uint8Array(PW * ph);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  return { g, w: PW, h: ph };
}

// 찍은 사진(파일)의 크기·선명도 검사 — 앱 안 촬영이 아니어도 씀
export async function checkPhoto(blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const { g, w, h } = grayOf(bmp, bmp.width, bmp.height), m = measure(g, w, h);
    return { ...m, px: m.width * bmp.width, sharp: sharpness(bmp, bmp.width, bmp.height), ...light(g, w, h), ...steepness(bmp) };
  }
  finally { bmp.close?.(); }
}

// 손떨림 검사 (2026.12.25): 편 화면(폭 1300)에서 글자 획 경계가 얼마나 가파른지 = 2픽셀 차이 / 6픽셀 차이.
//  위아래로 흔들리면 가로획이, 좌우로 흔들리면 세로획이 뭉개짐. 선명도(라플라시안)는 한 방향으로만 흔들린 사진을 통과시켰음
//  실제 사진 95장: 못 읽은 3장은 가로획 0.48~0.53, 나머지는 0.62 이상
export const MIN_STEEP = 0.575;
function steepness(bmp) {
  try {
    const c = rectifyScreen(bmp, { width: 1300 }); if (!c) return { steep: null };
    const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data, bands = [[], []];
    for (let k = 0; k < 8; k++) {
      const a = [], b = [], y0 = Math.floor(H * (0.04 + k * 0.115)), y1 = Math.min(H - 3, Math.floor(y0 + H * 0.115)), g = (x, y) => d[(y * W + x) * 4];
      for (let y = y0 + 2; y < y1 - 2; y += 2) for (let x = 60; x < W - 60; x += 2) {
        const h = Math.abs(g(x + 3, y) - g(x - 3, y)), v = Math.abs(g(x, y + 3) - g(x, y - 3));
        if (h > 50) a.push(Math.abs(g(x + 1, y) - g(x - 1, y)) / h);
        if (v > 50) b.push(Math.abs(g(x, y + 1) - g(x, y - 1)) / v);
      }
      [a, b].forEach((q, i) => { if (q.length > 200) { q.sort((m, n) => m - n); bands[i].push(q[Math.floor(q.length * 0.8)]); } });
    }
    const mean = q => (q.length >= 4 ? q.reduce((x, y) => x + y, 0) / q.length : null);
    return { steepX: mean(bands[0]), steep: mean(bands[1]) }; // steepX: 세로획(좌우 흔들림), steep: 가로획(위아래 흔들림)
  } catch { return { steep: null }; }
}

// 빛 상태 (2026.12.22 현장 조건): 화면 안에서
//  - glare: 화면의 보통 흰 바탕보다 더 하얗고 글자 없이 매끈한 덩어리 비율 (햇빛·형광등 반사로 하얗게 뜬 곳)
//  - dark: 화면 밝기 중간값 (밤 차 안, 업무폰 밝기 낮음)
export function light(g, w, h) {
  const q = findQuad(g, w, h);
  const xs = q ? q.map(p => p[0]) : [w * 0.1, w * 0.9], ys = q ? q.map(p => p[1]) : [h * 0.1, h * 0.9];
  const x0 = Math.max(0, Math.round(Math.min(...xs) + w * 0.02)), x1 = Math.min(w, Math.round(Math.max(...xs) - w * 0.02));
  const y0 = Math.max(0, Math.round(Math.min(...ys) + h * 0.02)), y1 = Math.min(h, Math.round(Math.max(...ys) - h * 0.02));
  const vals = [];
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) vals.push(g[y * w + x]);
  if (!vals.length) return { glare: 0, dark: 255 };
  vals.sort((a, b) => a - b);
  const p50 = vals[vals.length >> 1], p90 = vals[Math.floor(vals.length * 0.9)];
  // 6×6 칸: 평균이 화면 흰 바탕(상위 10%)보다 확실히 밝고(+12) 거의 255에 붙었으며, 얼룩이 거의 없음
  const B = 6, lim = Math.min(250, p90 + 12);
  let n = 0, hit = 0;
  for (let by = y0; by + B <= y1; by += B) for (let bx = x0; bx + B <= x1; bx += B) {
    let s = 0, s2 = 0;
    for (let y = by; y < by + B; y++) for (let x = bx; x < bx + B; x++) { const v = g[y * w + x]; s += v; s2 += v * v; }
    const mu = s / (B * B), sd = Math.sqrt(Math.max(0, s2 / (B * B) - mu * mu));
    n++; if (mu >= lim && mu >= 238 && sd < 4) hit++;
  }
  return { glare: n ? hit / n : 0, dark: p50 };
}

// 카메라를 열고, 찍은 사진(Blob)을 돌려줌. 닫으면 'closed', 캡처 불러오기는 'gallery', 기본 카메라 앱으로는 'native'
// 누르자마자 촬영 화면을 먼저 띄우고("카메라 여는 중…") 카메라를 켬 → 권한 창이 늦거나 실패해도 반응이 보임.
// 카메라를 못 켜면 이유를 보여 주고 "기본 카메라로 찍기" 버튼을 띄움(버튼을 직접 눌러야 파일 선택창이 막히지 않음).
export async function openCamera() {
  const el = document.getElementById('cam');
  const video = el.querySelector('video');
  const hint = el.querySelector('.camHint');
  const fail = el.querySelector('.camFail');
  const chips = { size: el.querySelector('[data-c=size]'), sharp: el.querySelector('[data-c=sharp]') };
  chips.size.classList.remove('ok'); chips.sharp.classList.remove('ok');
  fail.hidden = true;
  hint.textContent = '카메라 여는 중…';
  el.hidden = false;
  document.body.classList.add('camOpen');

  const close = () => { el.hidden = true; document.body.classList.remove('camOpen'); };
  // 카메라를 못 켤 때: 이유 + 기본 카메라/캡처 불러오기/닫기 버튼
  const showFail = msg => new Promise(resolve => {
    hint.textContent = msg;
    fail.hidden = false;
    fail.querySelector('.camNative').onclick = () => { close(); resolve('native'); };
    el.querySelector('.camGallery').onclick = () => { close(); resolve('gallery'); };
    el.querySelector('.camClose').onclick = () => { close(); resolve('closed'); };
    el.querySelector('.camShot').onclick = () => {};
  });

  if (!navigator.mediaDevices?.getUserMedia) return showFail('이 브라우저는 앱 안 카메라를 못 써요.');
  let stream;
  try {
    const ask = navigator.mediaDevices.getUserMedia({
      audio: false,
      // 너무 높은 해상도를 요구하면 못 여는 폰이 있어 1920×1080을 바라되 강제하지 않음. 찍을 때는 가능하면 최대 해상도(ImageCapture)
      video: window.__camVideo || { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, // __camVideo: 시험용
    });
    // 권한 창이 안 뜨거나 응답이 없으면 15초 뒤 포기
    stream = await Promise.race([ask, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { name: 'Timeout' })), 15000))]);
  } catch (e) {
    const why = {
      NotAllowedError: '카메라 권한이 꺼져 있어요. 주소창 왼쪽 자물쇠(또는 앱 정보) → 권한 → 카메라를 허용해 주세요.',
      NotFoundError: '카메라를 찾지 못했어요.',
      NotReadableError: '다른 앱이 카메라를 쓰고 있어요. 그 앱을 닫고 다시 해 주세요.',
      OverconstrainedError: '이 폰 카메라 설정을 맞추지 못했어요.',
      Timeout: '카메라가 응답하지 않아요.',
    }[e?.name] || `카메라를 열지 못했어요. (${e?.name || e})`;
    return showFail(why);
  }

  video.srcObject = stream;
  try { await Promise.race([video.play(), new Promise(r => setTimeout(r, 3000))]); } catch {}
  hint.textContent = '업무폰 화면을 틀에 맞춰 주세요';

  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities?.() || {};
  // 연속 초점이 되는 폰이면 켬 (안 되면 무시)
  if ((caps.focusMode || []).includes('continuous'))
    try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}

  // 찍힐 사진 크기(짧은 변) → 카메라 화면에서 업무폰이 차지해야 할 폭 비율
  let imageCapture = null, photoShort = 0;
  try {
    if ('ImageCapture' in window) {
      imageCapture = new ImageCapture(track);
      const pc = await Promise.race([imageCapture.getPhotoCapabilities(), new Promise((_, r) => setTimeout(r, 2000))]);
      photoShort = Math.min(pc.imageWidth?.max || 0, pc.imageHeight?.max || 0);
    }
  } catch { photoShort = 0; }
  const videoShort = Math.min(video.videoWidth, video.videoHeight) || 1080;
  // 사진(4:3)은 영상(16:9)보다 옆으로 더 넓게 찍혀서, 같은 업무폰이 사진에서는 약 3/4 비율로 작아짐
  const needWidth = photoShort > videoShort
    ? clamp(MIN_PX / (photoShort * 0.75), 0.3, 0.8)
    : clamp(MIN_PX / videoShort, 0.3, 0.8);
  el.style.setProperty('--fw', String(clamp(needWidth + 0.08, 0.4, 0.92)));

  // 화면을 톡 누르면 그 자리에 초점 (되는 폰만)
  const canPoint = (caps.focusMode || []).includes('single-shot');
  video.onclick = async e => {
    if (!canPoint) return;
    const r = video.getBoundingClientRect();
    try {
      await track.applyConstraints({ advanced: [{ focusMode: 'single-shot', pointsOfInterest: [{ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }] }] });
      setTimeout(() => track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}), 2500);
    } catch {}
  };
  const info = el.querySelector('.camInfo');

  return new Promise(resolve => {
    let busy = false, done = false, timer = null;
    const shot = el.querySelector('.camShot');
    const finish = v => {
      if (done) return; done = true;
      clearInterval(timer);
      stream.getTracks().forEach(t => t.stop());
      video.srcObject = null;
      close();
      resolve(v);
    };
    const shoot = async () => {
      if (busy || done) return; busy = true;
      hint.textContent = '찍는 중…';
      let blob = null;
      // 최대 해상도 사진 (지원하는 폰) → 안 되면 영상 화면을 그대로 저장
      try { if (imageCapture) blob = await imageCapture.takePhoto(); } catch {}
      if (!blob) {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
      }
      // 찍힌 사진으로 한 번 더 검사: 흔들렸거나 화면이 작으면 다시 찍게 함
      const m = await checkPhoto(blob).catch(() => ({ found: false }));
      if (!m.found || m.px < MIN_PX * 0.85 || m.sharp < MIN_SHARP) {
        hint.textContent = !m.found ? '업무폰 화면을 못 찾았어요. 다시 찍어 주세요.'
          : m.px < MIN_PX * 0.85 ? '화면이 작게 찍혔어요. 조금 더 가까이 대고 다시 찍어 주세요.' : '초점이 안 맞았어요. 화면을 톡 누르고 다시 찍어 주세요.';
        info.textContent = `찍힌 사진: 화면 ${Math.round(m.px || 0)}px · 선명도 ${Math.round(m.sharp || 0)}`;
        busy = false;
        return;
      }
      finish(blob);
    };
    el.querySelector('.camShot').onclick = shoot;
    el.querySelector('.camClose').onclick = () => finish('closed');
    el.querySelector('.camGallery').onclick = () => finish('gallery');

    timer = setInterval(() => {
      if (busy || done || !video.videoWidth) return;
      const { g, w, h } = grayOf(video, video.videoWidth, video.videoHeight);
      const m = { ...measure(g, w, h), sharp: sharpness(video, video.videoWidth, video.videoHeight) };
      const sizeOk = m.found && m.width >= needWidth, sharpOk = m.found && m.sharp >= MIN_SHARP;
      // 기준을 실제 폰에 맞게 조정하려고 숫자를 작게 보여 줌
      info.textContent = `크기 ${Math.round(m.width * 100)}% (필요 ${Math.round(needWidth * 100)}%) · 선명도 ${Math.round(m.sharp)} (필요 ${MIN_SHARP}) · 사진 ${photoShort || videoShort}px`;
      chips.size.classList.toggle('ok', sizeOk);
      chips.sharp.classList.toggle('ok', sharpOk);
      if (!m.found) hint.textContent = '업무폰 화면을 틀에 맞춰 주세요';
      else if (!sizeOk) hint.textContent = '조금 더 가까이 대 주세요';
      else if (!sharpOk) hint.textContent = canPoint ? '초점이 안 맞아요. 화면을 톡 눌러 주세요' : '초점이 안 맞아요. 조금 떨어뜨리거나 멈춰 주세요';
      else hint.textContent = '좋아요. 아래 버튼을 눌러 찍으세요';
      shot.classList.toggle('ready', sizeOk && sharpOk);
    }, TICK_MS);
  });
}
