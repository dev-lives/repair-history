// 캡처/카메라 사진 공통 전처리 (Claude 인식에 보낼 사진 만들기)
// - 카메라 사진의 EXIF 회전 반영
// - 업무폰 화면을 찾아 반듯하게 펴고, 화면 부분만 Claude가 볼 수 있는 최대 크기로 보냄
//   (2026.12.17-2: 예전에는 배경까지 든 사진 전체를 긴 변 1568px로 줄여서 화면 폭이 700px대로 떨어졌음)
import { rectifyScreen } from './rectify.js';

// Claude 4.7 이후 모델의 사진 한도: 긴 변 2576px, 28px 칸 4784개. 넘기면 서버가 다시 줄여 글자가 번지므로 여기서 맞춤
const MAX_EDGE = 2576, MAX_PATCH = 4784, P = 28;

// 비율을 지키면서 한도 안에서 가장 큰 크기. 원본보다 키우는 건 작은 화면일 때 1.5배까지
export function fitSize(w, h) {
  let k = Math.min(1.5, MAX_EDGE / Math.max(w, h));
  const n = s => Math.ceil(Math.round(w * s) / P) * Math.ceil(Math.round(h * s) / P);
  while (n(k) > MAX_PATCH) k *= 0.995;
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

const toJpeg = async (canvas, quality) => {
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
  if (!blob) throw new Error('이미지 변환 실패');
  return blob;
};

// whole: 화면을 찾아 자르지 않고 사진 전체
export async function prepareImage(file, quality = 0.9, whole = false) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    let flat = null;
    if (!whole) try { flat = rectifyScreen(bmp, { color: true, fit: fitSize }); } catch { /* 펴기에 실패하면 아래에서 사진 전체를 보냄 */ }
    if (flat) return Object.assign(await toJpeg(flat, quality), { cropped: true });
    // 화면을 못 찾으면(캡처 등) 사진 전체를 한도까지
    const { w, h } = fitSize(bmp.width, bmp.height);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    return await toJpeg(canvas, quality);
  } finally { bmp.close?.(); }
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1]);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}
