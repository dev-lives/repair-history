// 앱 안 촬영 화면: 카메라 화면 위에 업무폰 화면 틀을 띄우고, 화면이 충분히 크고 선명할 때만 찍음.
// 인식 오류의 대부분이 "멀리서·흔들려 찍은 사진"이라 찍는 순간을 앱이 잡아 줌.
// - 크기: 사진에서 업무폰 화면(밝은 사각형)의 폭이 사진 폭의 70% 이상(틀을 거의 채움), 찍힌 사진에서 750px 이상
// - 초점: 사진 폭을 1080px로 맞춘 크기에서 화면 가운데 세 곳(위·가운데·아래 400px 조각)의 선명도(라플라시안 분산) 중 가장 큰 값이 30 이상
//   (시험 사진: 선명 96~2200, 심하게 흔들림 6~13. 폭 360px로 줄여서 재면 흔들림이 가려져서 실제 크기 가까이에서 잼)
// 찍는 건 기사가 버튼으로 직접 함(자동 촬영은 준비 중에 멋대로 찍혀서 뺌). 조건이 맞으면 찍기 버튼이 초록색으로 바뀜.
// 카메라를 못 쓰는 경우(권한 거절·미지원) null을 돌려주면 기존 방식(기본 카메라 앱)으로 넘어감.

import { findQuad } from './rectify.js';

const PW = 360;
// MIN_WIDTH: 틀을 거의 채운 정도(화면 폭 ≥ 사진 폭의 70%). 처음엔 42%였는데 실제 폰에서 업무폰이 사진의 절반도 안 될 때
//            찍혀서 글자를 하나도 못 읽음(2026.12.13). MIN_PX: 찍힌 사진에서 업무폰 화면 폭이 최소 750px(글자 높이 확보)
export const MIN_WIDTH = 0.7, MIN_PX = 750, MIN_SHARP = 30, TICK_MS = 250;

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
    return { ...m, px: m.width * bmp.width, sharp: sharpness(bmp, bmp.width, bmp.height) };
  }
  finally { bmp.close?.(); }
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
      video: window.__camVideo || { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, // __camVideo: 시험용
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
  hint.textContent = '업무폰 화면을 틀에 꽉 맞춰 주세요';

  const track = stream.getVideoTracks()[0];
  // 연속 초점이 되는 폰이면 켬 (안 되면 무시)
  try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}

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
      try { if ('ImageCapture' in window) blob = await new ImageCapture(track).takePhoto(); } catch {}
      if (!blob) {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
      }
      // 찍힌 사진으로 한 번 더 검사: 흔들렸거나 화면이 작으면 다시 찍게 함
      const m = await checkPhoto(blob).catch(() => ({ found: false }));
      if (!m.found || m.px < MIN_PX || m.sharp < MIN_SHARP) {
        hint.textContent = !m.found ? '업무폰 화면을 못 찾았어요. 다시 찍어 주세요.'
          : m.px < MIN_PX ? '화면이 작게 찍혔어요. 더 가까이 대고 다시 찍어 주세요.' : '흔들렸어요. 멈춘 채로 다시 찍어 주세요.';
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
      const sizeOk = m.found && m.width >= MIN_WIDTH, sharpOk = m.found && m.sharp >= MIN_SHARP;
      chips.size.classList.toggle('ok', sizeOk);
      chips.sharp.classList.toggle('ok', sharpOk);
      if (!m.found) hint.textContent = '업무폰 화면을 틀에 꽉 맞춰 주세요';
      else if (!sizeOk) hint.textContent = '조금 더 가까이 대 주세요';
      else if (!sharpOk) hint.textContent = '움직이지 말고 잠깐 멈춰 주세요';
      else hint.textContent = '좋아요. 아래 버튼을 눌러 찍으세요';
      shot.classList.toggle('ready', sizeOk && sharpOk);
    }, TICK_MS);
  });
}
