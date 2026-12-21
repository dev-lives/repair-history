// 내가 고친 글자 기억하기 (무료 OCR용)
// 확인 화면에서 OCR이 읽은 글자를 사람이 고쳐 저장하면, 고친 낱말 덩어리(틀린 글자 → 맞는 글자)를 이 폰에 기억해 두고
// 다음에 무료 OCR이 똑같이 틀린 글자를 내면 자동으로 고침. 예: "섬겸비" → "점검비", "화영패스" → "화영팰리스"
// 안전장치: 글자(한글·영문) 2개 이상 + 3글자 이상인 덩어리만, 숫자만 다른 고침(3.3 → 5.5)과 동·호·층 번호는 기억 안 함
import { editDist } from './juso.js';

const KEY = 'learnedFix', MAX = 300;
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const save = m => { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch {} };

// 두 글자 사이에서 달라진 낱말 덩어리 하나 찾기 (앞뒤 같은 부분을 빼고, 띄어쓰기 경계까지 넓힘)
export function diffChunk(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a === b) return null;
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  let st = p; while (st > 0 && !/\s/.test(a[st - 1])) st--;
  let ea = a.length - s; while (ea < a.length && !/\s/.test(a[ea])) ea++;
  const eb = b.length - (a.length - ea);
  const wrong = a.slice(st, ea).trim(), right = b.slice(st, eb).trim();
  if (!wrong || !right || wrong === right) return null;
  return { wrong, right };
}

function worth({ wrong, right }) {
  if (wrong.length < 3 || wrong.length > 24) return false;
  if ((wrong.match(/[가-힣A-Za-z]/g) || []).length < 2) return false;
  if (/^[A-Za-z0-9^]{1,4}\s?(동|호|층)$/.test(wrong)) return false;
  if (wrong.replace(/[\d.,\s]/g, '') === right.replace(/[\d.,\s]/g, '')) return false; // 숫자만 다름
  return editDist(wrong, right) <= Math.max(2, Math.ceil(wrong.length * 0.6));
}

// 읽은 글자(read)와 사람이 저장한 글자(fixed)를 비교해서 배움. 배운 게 있으면 true
export function learn(read, fixed) {
  const c = diffChunk(read, fixed);
  if (!c || !worth(c)) return false;
  const m = load();
  const old = m[c.wrong];
  m[c.wrong] = { right: c.right, n: old && old.right === c.right ? old.n + 1 : 1, t: Date.now() };
  const keys = Object.keys(m).sort((x, y) => m[y].t - m[x].t);
  for (const k of keys.slice(MAX)) delete m[k];
  save(m);
  return true;
}

// 기억한 고침 적용 → { text, n(고친 곳 수) }
export function applyLearned(text) {
  if (!text) return { text, n: 0 };
  const m = load();
  let out = String(text), n = 0;
  for (const w of Object.keys(m).sort((x, y) => y.length - x.length)) {
    if (!out.includes(w) || out.includes(m[w].right)) continue;
    out = out.split(w).join(m[w].right); n++;
  }
  return { text: out, n };
}

export const learnedCount = () => Object.keys(load()).length;
export const clearLearned = () => save({});
