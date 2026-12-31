// 무료 OCR 버전: 폰 안에서 Tesseract(한국어)로 읽음. API 키·비용 없음.
// 엔진 파일은 앱과 같은 주소의 vendor/tesseract/ 에서 받음 (처음 한 번 약 5.5MB + 정산 표를 처음 읽을 때 정밀 한글 약 11MB, 이후 폰에 저장).
import { flattenLines, parseOrderScreen, addressRect, cleanAddress, addressFromLine,
         phoneRect, phoneFromText, isCompleteScreen, parseCompleteScreen,
         actionRect, cleanAction, isPaymentScreen, parsePaymentScreen,
         looseOrderNo, parseDate, keepsOld, isSettlementScreen, isTodayScreen, settleMarks, joinMarks, settlementLayout, buildSettlementRows, fixOrderNos, splitRows, mergeLine, joinRemark, noRemark, pickCell, pickSymptom, copySpaces, spaceAddress, parsePay,
         orderAmountRect, moneyFromText, actionLooksOdd, joinAction, joinPrice, junkAction, addressNeedsLatin,
         validSymptom, symptomRect, voteText, latinFix, orderTableAmount, dropWon, usualAmount, amountDigits, fitDigits, rereadMoney, rereadLeft, textDiff, alignTo, tableCodes, callFromReads, applyCall, mergeCalls } from './ocr-parse.js';
import { getPP, ppRead as ppReadOnce, ppMerge, ppAgrees, nearReads } from './pp.js';

import { splitAddress } from './juso.js';
import { rectifyScreen } from './rectify.js';
import { companyCount } from './band.js';
import { isSmsList, mobileOf } from './sms.js';

const BASE = new URL('./vendor/tesseract/', import.meta.url).href;
// 엔진(Tesseract.js 7)은 언어 데이터와 다른 폴더에 둠 (서비스워커가 주소로 저장하므로, 판을 올릴 때 폴더 이름을 바꿔야 폰에서 바뀜)
const CORE = new URL('./vendor/tesseract7/', import.meta.url).href;
// 가장 빠른 relaxedsimd 엔진은 빠른 한글(정수 모델)에만 씀. 정밀 한글·영어(실수 모델)는 그 엔진에서 멈춤(tesseract.js 이슈 1080) → simd로 고정
const FLOAT = CORE + 'core/tesseract-core-simd-lstm.wasm.js';
// 기본은 한글 전용 (전체를 한글+영어로 읽으면 시험에서 더 틀리고 2~3배 느렸음).
// 주소에 영어가 섞인 흔적이 있을 때만 그 칸을 한글+영어로 한 번 더 읽음
const LANGS = (typeof window !== 'undefined' && window.__ocrLangs) || 'kor';
// 두 장을 같이 읽을 때의 둘째 줄이면, 일꾼을 못 만든 채(메모리 부족 등) 덜 정확하게 읽느니 실패로 알려 첫 줄이 다시 읽게 함
const LANE = new URL(import.meta.url).searchParams.get('lane');
let short = false;
let latinWorkerPromise = null;
let workerPromise = null;
let statusCb = null;

// 읽은 시간 재기 (사용자 요청 2026.12.28: 모은 사진 보내기에 같이 넣음). step: 단계마다, by: 엔진마다 [횟수, ms]. 값은 모두 ms
let clock = null;
function step(name) {
  if (!clock) return;
  const now = performance.now();
  if (clock.name) clock.step[clock.name] = (clock.step[clock.name] || 0) + now - clock.at;
  clock.name = name; clock.at = now;
}
async function timed(name, run, c = clock) {
  const t = performance.now();
  try { return await run(); } finally { if (c) { const b = c.by[name] ||= [0, 0]; b[0]++; b[1] += performance.now() - t; } }
}
const ppRead = async (...a) => { const c = clock, r = await ppReadOnce(...a); if (c && r) { const b = c.by.pp ||= [0, 0]; b[0]++; b[1] += r.ms || 0; } return r; }; // 차례를 기다린 시간은 빼고 셈
// 글자 읽는 일꾼. read(설정, 그림, 결과 종류) 하나로만 읽음: 설정과 읽기가 한 묶음이라 여러 곳에서 한꺼번에 불러도 섞이지 않고, 온 차례대로 처리함.
// 언어 데이터를 못 받으면 createWorker는 성공도 실패도 하지 않고 멈춰 있음 → errorHandler로 알아내 바로 실패로 끝냄
// 흑백 캔버스를 압축하지 않은 그림 파일(PGM)로. 캔버스를 그대로 주면 Tesseract.js가 PNG로 압축했다가 다시 풀어 느림 (읽는 값은 같고 읽기가 20%쯤 빨라짐, 2026.12.29 시험)
function pgm(c) {
  const w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data, head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`), o = new Uint8Array(head.length + w * h);
  o.set(head); for (let i = 0, p = 0, q = head.length; i < w * h; i++, p += 4, q++) o[q] = d[p];
  return new Blob([o]);
}
async function makeWorker(name, langs, oem, opt) {
  const w = await timed('make_' + name, () => new Promise((ok, no) => {
    window.Tesseract.createWorker(langs, oem, { ...opt, errorHandler: e => no(new Error(String(e?.message || e))) }).then(ok, no);
  }));
  let last = Promise.resolve();
  return {
    read(params, img, out = {}) {
      if (img.getContext) img = pgm(img);
      const c = clock, run = last.then(() => timed(name, async () => { await w.setParameters(params); return w.recognize(img, {}, out); }, c));
      last = run.catch(() => {}); return run;
    },
    terminate: () => w.terminate(),
  };
}
const P = (psm, spaces = '0', chars = '') => ({ tessedit_pageseg_mode: psm, preserve_interword_spaces: spaces, tessedit_char_whitelist: chars });
// 먼저 시작해 두고 나중에 기다릴 일 (그 사이 실패해도 '처리 안 한 오류'가 되지 않게)
const early = p => { p?.catch?.(() => {}); return p; };

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('OCR 엔진을 불러오지 못했어요'));
    document.head.appendChild(s);
  });
}

// 한글 두 가지 (2026.12.21 시험: 원본 49장 + 흐림·비뚤 47장)
// - 빠른(fast, lang): 기본. 접수 화면의 주소·증상은 이쪽이 더 나았음 (정밀로 바꾸면 증상 77→66%)
// - 정밀(best, lang2, 약 11MB): 정산 표가 훨씬 잘 읽힘 (접번 97.5→100%, 매출 94→99%, 자재 93→98%, 빠진 줄 복구)
//   → 1차 읽기에서 정산 표로 보이면 정밀로 처음부터 다시 읽음. 정밀 데이터를 못 받으면 빠른 것으로 그대로
let bestWorkerPromise = null, bestReady = false;
function getBestWorker() {
  if (!bestWorkerPromise) {
    bestWorkerPromise = getWorker().then(() => makeWorker('best', 'kor', 1, {
      workerPath: CORE + 'worker.min.js', corePath: FLOAT, langPath: BASE + 'lang2', cachePath: 'best',
      workerBlobURL: false, gzip: true, logger: m => statusCb?.(m),
    })).then(w => { bestReady = true; return w; }).catch(err => { bestWorkerPromise = null; short = true; throw err; });
  }
  return bestWorkerPromise;
}
function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (!window.Tesseract) await loadScript(CORE + 'tesseract.min.js');
      return makeWorker('kor', LANGS, 1 /* LSTM */, {
        workerPath: CORE + 'worker.min.js',
        corePath: CORE + 'core',
        langPath: BASE + 'lang',
        workerBlobURL: false, // 같은 주소에서 받아야 서비스워커 캐시로 오프라인 동작
        gzip: true,
        logger: m => statusCb?.(m),
      });
    })().catch(err => { workerPromise = null; throw err; });
  }
  return workerPromise;
}

// 원본(카메라 사진은 EXIF 회전 반영)을 흑백 캔버스로.
// 영어 데이터(eng.traineddata.gz)를 못 받으면 createWorker가 끝나지 않는 경우가 있어 30초 제한 (검수 2026.12.15: 파일이 빠져 앱이 멈춤)
function getLatinWorker() {
  if (!latinWorkerPromise) {
    const make = getWorker().then(() => makeWorker('latin', 'kor+eng', 1, {
      workerPath: CORE + 'worker.min.js', corePath: FLOAT, langPath: BASE + 'lang',
      workerBlobURL: false, gzip: true,
    }));
    const limit = new Promise((_, rej) => setTimeout(() => rej(new Error('영어 OCR 준비 시간 초과')), 30000));
    latinWorkerPromise = Promise.race([make, limit]).catch(err => { latinWorkerPromise = null; short = true; throw err; });
  }
  return latinWorkerPromise;
}

// 사진(비트맵)을 정한 배율로 흑백 캔버스로 만듦
function grayCanvas(bmp, scale) {
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// 1차로 읽을 배율: 폰 카메라 원본(3000~4000px)은 긴 변 2200px, 2600px 이하는 그대로
// (2212→2200처럼 아주 조금 줄이면 글자가 번져서 인식률이 크게 떨어지는 것을 시험으로 확인함)
function baseScale(bmp) {
  const long = Math.max(bmp.width, bmp.height);
  return long > 2600 ? 2200 / long : 1;
}
// 다시 읽을 때(글자가 작아 화면을 못 알아봤을 때)의 배율: 원본 해상도 그대로, 작은 사진은 1.7배 확대
function detailScale(bmp) {
  const long = Math.max(bmp.width, bmp.height);
  return long > 2600 ? Math.min(1, 4200 / long) : Math.min(1.7, 4200 / long);
}

// 사진 속 업무폰 화면(밝은 사각형)의 위치. 다시 읽기(2차 시도)에서만 씀.
// 작은 미리보기에서 밝은 칸이 많은 행·열 범위를 구하고, 손가락·상단바에 잘리지 않게 넉넉히(6%) 넓힘
export function findScreen(bmp) {
  const pw = 240, ph = Math.max(1, Math.round(bmp.height * pw / bmp.width));
  const c = document.createElement('canvas'); c.width = pw; c.height = ph;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, pw, ph);
  const d = ctx.getImageData(0, 0, pw, ph).data;
  const bright = (x, y) => { const i = (y * pw + x) * 4; return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] > 160; };
  const rows = [];
  for (let y = 0; y < ph; y++) { let n = 0; for (let x = 0; x < pw; x++) if (bright(x, y)) n++; rows.push(n / pw); }
  let best = null, start = -1, gap = 0;
  for (let y = 0; y <= ph; y++) {
    const on = y < ph && rows[y] > 0.15;
    if (on) { if (start < 0) start = y; gap = 0; continue; }
    if (start >= 0 && (y === ph || ++gap > ph * 0.04)) {
      const end = y === ph ? ph - 1 : y - gap;
      if (!best || end - start > best[1] - best[0]) best = [start, end];
      start = -1; gap = 0;
    }
  }
  if (!best) return null;
  const [y0, y1] = best;
  const cols = [];
  for (let x = 0; x < pw; x++) { let n = 0; for (let y = y0; y <= y1; y++) if (bright(x, y)) n++; cols.push(n / (y1 - y0 + 1)); }
  const x0 = cols.findIndex(f => f > 0.15), x1 = pw - 1 - [...cols].reverse().findIndex(f => f > 0.15);
  if (x0 < 0 || x1 <= x0) return null;
  const area = ((x1 - x0) * (y1 - y0)) / (pw * ph);
  if (area < 0.03 || area > 0.8) return null; // 화면이 거의 꽉 차면(캡처 등) 자를 필요 없음
  const k = bmp.width / pw, px = (x1 - x0) * 0.06, py = (y1 - y0) * 0.06;
  const x = Math.max(0, Math.round((x0 - px) * k)), y = Math.max(0, Math.round((y0 - py) * k));
  return { x, y, w: Math.min(bmp.width - x, Math.round((x1 - x0 + px * 2) * k)),
           h: Math.min(bmp.height - y, Math.round((y1 - y0 + py * 2) * k)) };
}

// 다시 읽기용 캔버스: 화면 부분만 원본 해상도로 잘라 폭 1300px로 맞춤 (작게 찍힌 화면은 확대)
export function detailCanvas(bmp) {
  const scr = findScreen(bmp);
  if (!scr) return grayCanvas(bmp, detailScale(bmp));
  const scale = Math.max(0.6, Math.min(2.5, 1300 / scr.w));
  const c = document.createElement('canvas');
  c.width = Math.round(scr.w * scale); c.height = Math.round(scr.h * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, scr.x, scr.y, scr.w, scr.h, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), dd = img.data;
  for (let i = 0; i < dd.length; i += 4) { const v = 0.299 * dd[i] + 0.587 * dd[i + 1] + 0.114 * dd[i + 2]; dd[i] = dd[i + 1] = dd[i + 2] = v; }
  ctx.putImageData(img, 0, 0);
  return c;
}

// 잘라 읽을 때 글자 높이가 target px 정도가 되도록 확대 배율을 정함
const scaleFor = (h, target, min = 1.2, max = 3.5) => Math.max(min, Math.min(max, target / Math.max(h || 28, 8)));

// 주소 영역만 잘라 1.5배 확대 + 명암 늘리기 (사진 2장 비교 시험에서 가장 정확했던 조합)
// 둘레에 흰 여백(PAD)을 넣음: 글자가 가장자리에 붙으면 Tesseract가 첫 줄을 통째로 놓치거나 깨뜨림
export const PAD = 20;
function cropEnhance(src, r, scale = 1.5) {
  const w = r.x1 - r.x0, h = r.y1 - r.y0;
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, r.x0, r.y0, w, h, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data, hist = new Array(256).fill(0), n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) hist[d[i] | 0]++;
  const cut = n * 0.02;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < cut) lo++;
  acc = 0;
  while (hi > 0 && (acc += hist[hi]) < cut) hi--;
  if (hi > lo) {
    const k = 255 / (hi - lo);
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.max(0, Math.min(255, (d[i] - lo) * k));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
  }
  const p = document.createElement('canvas');
  p.width = c.width + PAD * 2; p.height = c.height + PAD * 2;
  const pc = p.getContext('2d', { willReadFrequently: true });
  pc.fillStyle = '#fff'; pc.fillRect(0, 0, p.width, p.height);
  pc.drawImage(c, PAD, PAD);
  return p;
}

let smsSeen = false; // 문자 목록 같은데 번호는 못 읽었을 수 있음
let doneSeen = null, remarkSeen = null; // 방금 읽은 비고 (같은 사진을 명암·크기만 바꿔 다시 읽을 때 씀)
let bandRead = null, likelySettle = false, firstLook = false, headFix = true; // headFix: 글자를 못 읽은 머리줄 띠를 건너뛸지
let bandHold = null; // 띠 읽기를 세워 둠 (끝나면 true = 그만둠)
let bandHi = null; // 처음 편 화면 (위쪽 띠 읽기용)
let geo = null; // 방금 읽은 정산 표의 문자/조치 경계 (같은 화면 다시 읽을 때 씀)
// 한 장의 흑백 캔버스를 읽어서 화면 종류에 맞게 항목을 뽑음
// hi: 같은 화면을 더 크게 편 캔버스(있으면). 칸을 잘라 다시 읽을 때 여기서 잘라 원본 해상도를 그대로 씀
async function readCanvas(worker, canvas, onStatus, hi = null) {
  const hk = hi ? hi.width / canvas.width : 1;
  const cut = (r, scale) => cropEnhance(hi || canvas, { x0: r.x0 * hk, x1: r.x1 * hk, y0: r.y0 * hk, y1: r.y1 * hk }, scale / hk);
  // 명암을 고른 그림에서 자르기 (특수 표의 조치 칸: 바탕 얼룩을 글자로 읽느라 느려지고 틀리는 것을 막음)
  let flatInk = null;
  const cutEven = (r, scale) => {
    flatInk ||= evened(hi || canvas, window.__inkMin ?? 0.4);
    return cropEnhance(flatInk, { x0: r.x0 * hk, x1: r.x1 * hk, y0: r.y0 * hk, y1: r.y1 * hk }, scale / hk);
  };
  // 1차: 화면 전체를 읽어 각 항목의 위치를 찾음
  step('page'); if (clock) clock.pass++;
  const page = w => w.read(P('6'), canvas, { blocks: true, text: true }).then(r => flattenLines(r.data.blocks));
  // 정산 표 같으면 정밀 읽기도 같이 시작. 사진마다 처음 한 번만, 정밀 일꾼이 이미 있을 때만 (잘 안 읽히는 사진을 여러 번 읽을 때 헛일이 쌓이지 않게)
  const ahead = likelySettle && bestReady ? early(getBestWorker().then(page)) : null; likelySettle = false;
  let lines = await page(worker);
  if (lines.some(l => /프\s*로\s*모\s*션/.test(l.text))) smsSeen = true;
  if (isSmsList(lines)) {
    smsSeen = true;
    // 위쪽 띠는 업무폰 앱에만 있음 → 띠 읽기를 세워 두고, 번호가 나오면 그만둠. 안 나오면(잘못 본 화면) 이어서 읽음
    let done; bandHold = new Promise(ok => { done = ok; });
    let rows = [];
    try { rows = await readSms(canvas, cut, worker); } finally { done(rows.length > 0); bandHold = null; }
    if (rows.length) { dropHead(); return { screen_type: 'sms', rows }; }
  }
  // 정산 표면 정밀 한글로 처음부터 다시 (위 설명)
  let marks = settleMarks(lines); // 처리실적 화면인지 (정산일이 다음 날)
  if (isSettlementScreen(lines) && !window.__noBestOcr) {
    try {
      const bw = await getBestWorker();
      const again = await (ahead || page(bw));
      if (isSettlementScreen(again)) { worker = bw; lines = again; marks = joinMarks(marks, settleMarks(again)); }
    } catch { /* 정밀 데이터를 못 받음 → 빠른 것으로 */ }
  }
  const crop = async (r, target, psm = '6', blocks = false, whitelist = '', fixed = null) => {
    const scale = fixed || scaleFor(r.h, target);
    const img = cut(r, scale);
    if (window.__cropDbg) window.__cropDbg.push(img.toDataURL('image/png'));
    const { data: d } = await worker.read(P(psm, '1', whitelist), img, blocks ? { blocks: true } : {});
    return { d, scale };
  };

  // 정산 표 화면(지난정산·처리실적): 칸별로 잘라 크게 다시 읽고 행으로 묶음
  if (isSettlementScreen(lines)) {
    step('settle');
    let lay = settlementLayout(lines, canvas.width, canvas.height);
    // 같은 화면을 명암만 바꿔 다시 읽는 중이면 칸 위치는 처음 것을 그대로 씀 (글자가 놓인 자리는 같음)
    const prev = geo && geo.w === canvas.width && geo.h === canvas.height ? geo : null;
    if (!lay) return { screen_type: 'settlement', marks, today: isTodayScreen(marks), rows: [] };
    const readCol = async r => {
      const { d, scale } = await crop({ ...r, h: lay.lineH }, 62, '6', true);
      return flattenLines(d.blocks).map(l => ({ text: l.text, y: ((l.bbox.y0 + l.bbox.y1) / 2 - PAD) / scale + r.y0,
                                                 w: (l.bbox.x1 - l.bbox.x0) / scale }));
    };
    // 문자 칸: 조치 칸 앞부분까지 잘라 읽은 뒤, 줄마다 오른쪽 절반에서 큰 빈칸 뒤(= 조치 칸 글자)를 빼냄.
    // 한 줄에서 경계를 못 찾으면 다른 줄들에서 찾은 경계의 가운데 값을 씀
    const readMsg = async r => {
      const { d, scale } = await crop({ ...r, h: lay.lineH }, 62, '6', true);
      const H = lay.lineH, half = r.x0 + (r.x1 - r.x0) * 0.5;
      const ls = flattenLines(d.blocks).map(l => ({ y: ((l.bbox.y0 + l.bbox.y1) / 2 - PAD) / scale + r.y0,
        words: l.words.map(w => ({ t: w.text, x0: (w.bbox.x0 - PAD) / scale + r.x0, x1: (w.bbox.x1 - PAD) / scale + r.x0 })) }));
      for (const l of ls) {
        const ws = [...l.words].sort((a, b) => a.x0 - b.x0);
        const i = ws.findIndex((w, k) => k > 0 && w.x0 > half && w.x0 - ws[k - 1].x1 > H * 0.9);
        l.edge = i > 0 ? ws[i].x0 - 2 : null;
      }
      const edges = ls.map(l => l.edge).filter(Boolean).sort((a, b) => a - b);
      const mid = edges.length >= 3 ? edges[Math.floor(edges.length / 2)] : null;
      if (window.__ocrDebug !== undefined) (window.__msgDbg ||= []).push({ edges, mid });
      // 경계 왼쪽 = 문자 칸, 오른쪽 = 조치 칸 (조치는 경계를 못 찾으면 비움 — 섞인 값보다 빈칸이 나음)
      // 글자 사이가 좁으면 붙이고 넓으면 띄움 (한글은 글자마다 단어로 잡히는 경우가 있음)
      const join = ws => ws.map((w, k) => (k && w.x0 - ws[k - 1].x1 > H * 0.4 ? ' ' : '') + w.t).join('');
      const msg = [], act = [];
      for (const l of ls) {
        const edge = l.edge ?? mid ?? r.x0 + (r.x1 - r.x0) * 0.62; // 경계를 하나도 못 찾으면 문자 칸 보통 너비
        msg.push({ y: l.y, text: join(l.words.filter(w => (w.x0 + w.x1) / 2 < edge)) });
        if (l.edge ?? mid) act.push({ y: l.y, text: join([...l.words].sort((a, b) => a.x0 - b.x0).filter(w => (w.x0 + w.x1) / 2 >= edge)) });
      }
      // 조치 칸은 영문·숫자가 많아(256ssd, Rtx5060ti) 한글 전용으로 읽으면 "25655", "모5060"이 됨 →
      // 경계 오른쪽만 한글+영어로 다시 읽어서 씀 (못 하면 위에서 읽은 값 그대로) (검수 2026.12.15)
      latinEdge = mid;
      if (mid) {
        try {
          const lw = await getLatinWorker();
          const ar = { x0: Math.round(mid - H * 0.3), x1: r.x1, y0: r.y0, y1: r.y1, h: H };
          const sc = scaleFor(H, 62);
          const { data: dl } = await lw.read(P('6', '1'), cut(ar, sc), { blocks: true });
          const la = flattenLines(dl.blocks).map(l => ({ y: ((l.bbox.y0 + l.bbox.y1) / 2 - PAD) / sc + ar.y0, text: l.text.trim() })).filter(l => l.text);
          if (la.length) return { msg, act: la, latin: 'ok' };
          return { msg, act, latin: '빈 결과' };
        } catch (e) { return { msg, act, latin: '실패: ' + (e?.message || e).toString().slice(0, 40) }; } // 영어 데이터를 못 받으면 한글로 읽은 값
      }
      return { msg, act, latin: '경계 못 찾음' };
    };
    onStatus?.({ status: 'recognizing text', progress: 0.4 });
    // 좁은 문자 칸(코드와 시각이 두 줄로 나뉨)인지: 시각으로 시작하는 줄이 반 넘게
    const isNarrow = code => {
      const tl = code.filter(l => /\d{2}\s*[:;]\s*\d{2}/.test(l.text)), alone = tl.filter(l => /^[^\d가-힣]{0,2}\d{2}\s*[:;]\s*\d{2}/.test(l.text.trim()));
      return tl.length >= 2 && alone.length > tl.length / 2;
    };
    let code = await readCol(lay.code);
    // 특수 표(머리줄이 화면 밖이거나 칸이 좁은 폰)에만 아래 방법들을 씀. 보통 표에 같이 쓰면 잘 읽던 줄이 오히려 흔들림(시험 확인)
    const hard = !!lay.noHeader || isNarrow(code) || !!prev?.hard;
    let gap = null, latinEdge = null, headGuess = false;
    if (hard) {
      // 표 아래 끝: 페이지 번호(1 2 3)가 있는 남색 띠. 그 아래 글자(폰 메뉴 버튼 등)가 마지막 줄에 섞이지 않게
      const cols = ['left', 'code', 'msg', 'amt', 'pay'], from = lay.amt.y0 + lay.lineH * 8;
      let end = darkBand(canvas, from, lay.lineH);
      // 그 띠가 첫 접번보다 위면 표의 끝이 아니라 글자를 못 읽은 머리줄(처리실적은 머리줄 위에 단추·수입금 줄이 있음) → 표를 그 아래부터 봄.
      // 다른 표에서는 칸 위치를 바꾸지 않음 (잘 읽던 줄이 흔들림, 시험 확인)
      if (headFix && end && lay.firstY && end < lay.firstY) {
        headGuess = true; let head = null;
        for (let y = 0; (y = darkBand(canvas, y, lay.lineH, true)) && y < lay.firstY;) head = y;
        if (head && head < lay.amt.y1 - lay.lineH * 3) for (const k of cols) lay[k].y0 = Math.max(lay[k].y0, head);
        end = darkBand(canvas, Math.max(from, lay.firstY), lay.lineH);
        // 결제 오른쪽의 파란 '리셋' 단추(화면 폭의 88.5%부터)가 결제 칸에 섞이지 않게
        const x = Math.round(canvas.width * 0.878);
        if (!lay.payHidden && canvas.fullWidth && marks[0] >= 3 && marks[0] > marks[1] && x - lay.pay.x0 > lay.lineH * 2) lay.pay.x1 = Math.min(lay.pay.x1, x);
      }
      if (end) for (const k of cols) lay[k].y1 = Math.min(lay[k].y1, end);
      gap = columnGap(canvas, lay.msg.x0, lay.msg.x1, lay.msg.y0, lay.msg.y1, lay.lineH) || prev?.gap || null;
      if (gap) lay.code = { ...lay.code, x1: gap.x };
      if (gap || end) code = await readCol(lay.code);
    }
    geo = { w: canvas.width, h: canvas.height, gap, hard };
    if (window.__ocrDebug !== undefined) (window.__gaps ||= []).push([gap, lay.msg, lay.lineH]);
    // 경계를 찾았으면 두 칸을 따로 잘라 읽음 (문자 = 한글, 조치 = 한글+영어)
    const readMsgSplit = async (r, x) => {
      const read = async (w, rr, target) => {
        const sc = scaleFor(lay.lineH, target), { data: dd } = await w.read(P('6', '1'), (target === 62 ? cutEven : cut)(rr, sc), { blocks: true });
        return flattenLines(dd.blocks).map(l => ({ y: ((l.bbox.y0 + l.bbox.y1) / 2 - PAD) / sc + rr.y0, text: l.text.trim() })).filter(l => l.text);
      };
      const msg = await read(worker, { ...r, x1: x }, 52);
      if (prev?.acts) return { msg, act: [], latin: '앞에서 읽음' }; // 명암만 바꿔 다시 읽는 중: 조치는 이미 읽었으니 금액·접번만
      const ar = { ...r, x0: x };
      try { const act = await read(await getLatinWorker(), ar, 62); return { msg, act, latin: 'ok' }; }
      catch (e) { return { msg, act: await read(worker, ar, 62), latin: '실패: ' + String(e?.message || e).slice(0, 40) }; }
    };
    const [left, amt, pay] = [readCol(lay.left), readCol(lay.amt), lay.payHidden ? [] : readCol(lay.pay)].map(early);
    const text = early(gap ? readMsgSplit(lay.msg, gap.x) : readMsg(lay.msg));
    const col = { left: await left, amt: await amt, code, hard, narrow: isNarrow(code) };
    onStatus?.({ status: 'recognizing text', progress: 0.8 });
    col.pay = await pay;
    let latin;
    ({ msg: col.msg, act: col.act, latin } = await text); // 문자 칸 → 주소, 조치 칸 → 조치내역
    if (window.__ocrDebug !== undefined) { window.__ocrDebug = { lay, col }; (window.__cols ||= []).push(col); (window.__lays ||= []).push([canvas.width, canvas.height, lay.pay, lay.amt]); } // 테스트용
    const { rows, missing } = buildSettlementRows(col, lay.lineH);
    // 조치 칸도 글자가 드문드문이라 칸 전체로 읽으면 줄을 빠뜨림 → 오더 한 줄씩 다시 읽어, 더 많이 읽힌 쪽을 씀
    if (gap && !prev?.acts) {
      let aw = null; try { aw = await getLatinWorker(); } catch { /* 영어 데이터를 못 받으면 칸 전체로 읽은 값 */ }
      if (aw) for (const r of rows) {
        const rr = { x0: gap.x, x1: lay.msg.x1, y0: Math.max(lay.msg.y0, r.band.y0), y1: Math.min(lay.msg.y1, r.band.y1) };
        if (rr.y1 - rr.y0 < lay.lineH) continue;
        const { data: dd } = await aw.read(P('6', '1'), cutEven(rr, scaleFor(lay.lineH, 62)), { blocks: true });
        // 앞뒤에 붙은 영문 얼룩("… 44 CH", "… rR")은 떼어 냄
        const t = (joinAction(flattenLines(dd.blocks).map(l => l.text)) || '').replace(/^(?:[^가-힣\d\s]+\s+)+|(?:\s+[^가-힣\d\s]+)+$/g, '') || null;
        if (window.__ocrDebug !== undefined) (window.__actDbg ||= []).push([r.order_no, r.action, t]);
        // 처음 값이 비었거나, 처음 값이 새 값의 일부일 때(두 줄 중 한 줄을 빠뜨림)만 바꿈 — 길기만 한 얼룩 글자로 바꾸지 않게
        const nz = s => (s || '').replace(/[^가-힣A-Za-z0-9]/g, '');
        if (t && !junkAction(t) && nz(t).length > nz(r.action).length && nz(t).includes(nz(r.action))) { r.action = t; r.action_odd = actionLooksOdd(t); }
      }
    }
    // 조치 칸: 오더마다 줄을 찾아 한글·영어 엔진으로 읽어 합침 (2026.12.24: 맞은 것 202 → 234/239칸). 못 읽은 줄은 위의 값 그대로
    let sep = gap;
    if (!sep && (rows.length >= 2 || (rows.length && !canvas.fullWidth))) sep = columnGap(canvas, lay.msg.x0, lay.msg.x1, Math.max(lay.msg.y0, Math.round(rows[0].band.y0)), Math.round(Math.min(lay.msg.y1, rows[rows.length - 1].band.y1)), lay.lineH, true);
    // 오더가 하나뿐인 표: 낱말 사이 빈틈과 헷갈리므로, 다른 표에서 두 칸이 갈리는 자리(문자+조치 폭의 60~72%)에 있는 빈 띠만 씀
    if (!sep && rows.length === 1 && canvas.fullWidth) {
      const m = lay.msg, w = m.x1 - m.x0, g = columnGap(canvas, m.x0, m.x1, Math.max(m.y0, Math.round(rows[0].band.y0)), Math.round(Math.min(m.y1, rows[0].band.y1)), lay.lineH, true);
      if (g && g.x > m.x0 + w * 0.6 && g.x < m.x0 + w * 0.72) sep = g;
      // 처리실적 표는 문자 칸이 좁아(폭의 절반) 위 자리에 없음 → 머리글로 짐작한 경계 둘레의 빈 띠
      else if (lay.split) sep = columnGap(canvas, m.x0, m.x1, Math.max(m.y0, Math.round(rows[0].band.y0)), Math.round(Math.min(m.y1, rows[0].band.y1)), lay.lineH, true, lay.split);
    }
    const actX = sep ? sep.x : latinEdge != null ? latinEdge - lay.lineH * 0.3 : null;
    if (window.__ocrDebug !== undefined) (window.__sep ||= []).push({ hard, gap, sep, latinEdge, msg: lay.msg, h: lay.lineH, b: rows.map(r => r.band) });
    let clean = null;
    // 펴지 못한 사진은 조치가 비었을 때만 (화면 폭은 글자 높이로 짐작)
    const cellW = canvas.fullWidth ? canvas.width : Math.min(canvas.width, lay.lineH * 35);
    if (((hi && canvas.fullWidth) || (sep && rows.every(r => !r.action))) && actX != null && !prev?.acts) for (const [r, box, first] of rows.map(r => {
      const box = { x0: actX, x1: lay.msg.x1, y0: r.band.y0 - lay.lineH * 0.3, y1: r.band.y1 };
      return [r, box, early(readCell(canvas, box, cellW, cut, worker, 'act ' + r.order_no))];
    })) {
      try {
        let c = await first;
        // 긁힌 화면: 읽을 때마다 다르면 자잘한 무늬를 지운 그림으로도 읽어 더 한결같은 쪽을 씀
        const mean = l => (l.length ? l.reduce((a, x) => a + (x.q ?? 0) - (x.unsure ? 0.2 : 0), 0) / l.length : 0);
        if (hard && mean(c) < 0.95) { clean ||= evened(canvas, 0.4); const d = await readCell(clean, box, cellW, cutEven, worker, 'act ' + r.order_no); if (mean(d) > mean(c)) c = d; }
        const good = pickCell(c), t = joinAction(good.map(x => x.text));
        if (!t || good.length < c.length || junkAction(t) || !/[가-힣A-Za-z0-9]{2}/.test(t)) continue;
        // 새 방식이 두 줄 중 한 줄을 놓쳤으면 예전 값을 씀. 다만 예전 값에 덧붙은 것이 얼룩(가격 뒤의 숫자, 짧은 영문)이거나, 예전 경계가 문자 칸 쪽으로 물려 앞에 주소 조각이 붙은 것이면 새 값
        if (keepsOld(r.action, t) && !(sep && !gap && latinEdge != null && latinEdge < sep.x - lay.lineH * 0.4)) continue;
        r.action = t; r.action_odd = actionLooksOdd(t) || good.some(x => x.unsure);
        r.tail0 = /\d$/.test(t) && /^0{1,2}$/.test(good.at(-1).text) ? [t, good.at(-1).text] : null; // 둘째 줄이 0뿐("설치/22" + "0"): joinAction이 얼룩으로 지우므로 따로 적어 둠
      } catch { break; }
    }
    // 결제 칸은 글자가 드문드문이라 칸 전체를 한 번에 읽으면 줄을 빠뜨림 → 못 읽은 줄만 그 칸 한 줄씩 다시 읽음
    for (const r of rows) {
      if (r.pay_method || lay.payHidden) continue;
      const mid = (r.band.y0 + r.band.y1) / 2;
      // 금액 칸 끝자락이 섞이지 않게 결제 칸 왼쪽 일부는 빼고, 결제 글자만 나오도록 글자 제한
      const take = v => { r.pay_method = v; r.flags = r.flags.filter(f => f !== '결제 확인'); };
      for (const [left, target, psm, half] of [[0.2, 62, '6', 1.6], [0.08, 48, '6', 1.6], [0.2, 40, '6', 1.6], ...(!hard ? [] : [[0, 62, '7', 1], [0, 45, '7', 1], [0, 62, '8', 0.9], [0, 80, '7', 0.9]])]) {
        const { d } = await crop({ x0: lay.pay.x0 + (lay.pay.x1 - lay.pay.x0) * left, x1: lay.pay.x1, y0: mid - lay.lineH * half, y1: mid + lay.lineH * half, h: lay.lineH }, target, psm, false, '카드통장현금미수');
        const p = parsePay(d.text || '');
        if (window.__ocrDebug !== undefined) (window.__payDbg ||= []).push([Math.round(mid), d.text]);
        // 글자를 결제 단어로만 제한해서 읽으므로 잡음도 '드' 같은 한 글자로 나옴 → 두 글자 이상 읽혔을 때만 바로 씀
        if (p && (p.sure || (psm === '6' && (d.text || '').replace(/[^\p{L}]/gu, '').length >= 2))) { take(p.v); break; }
      }
    }
    // 접번·방문일·금액·자재가 의심스러운 줄은 그 줄의 칸만 숫자 전용으로 다시 읽음.
    // 값 규칙(부가세 10%, 천 원 단위, 자재 ≤ 매출, 접번 = 문자 칸 코드)을 모두 통과할 때만 바꾸고 표시를 지움
    const days = rows.map(r => r.visit_date), wide = !!hi && canvas.fullWidth;
    const digits = async (q, target, chars, W = canvas.width) => {
      return (await worker.read(P('7', '0', chars), cut(q, target / (W * 0.034)))).data.text.replace(/\s/g, '');
    };
    const days2 = async (r, i) => {
      // 표의 날짜 순서(지난정산은 최근순, 처리실적은 오래된순)에 맞는 값만 받음
      const vs = days.filter(Boolean), up = vs.slice(1).filter((d, k) => d > vs[k]).length, down = vs.slice(1).filter((d, k) => d < vs[k]).length;
      const [lo, hi2] = [days.slice(0, i).reverse().find(Boolean), days.slice(i + 1).find(Boolean)][up > down ? 'slice' : 'reverse']();
      const fits = d => (!lo || d >= lo) && (!hi2 || d <= hi2);
      const W = canvas.width, ls = inkLines(canvas, { ...lay.left, y0: Math.max(lay.left.y0, r.band.y0), y1: Math.min(lay.left.y1, r.band.y1) }, W).filter(l => l.x1 - l.x0 > W * 0.085);
      for (const l of ls.slice(1, 3)) { // 첫 줄은 접번
        const q = { x0: Math.max(0, l.x0 - W * 0.007), x1: l.x1 + W * 0.007, y0: l.y0 - W * 0.007, y1: l.y1 + W * 0.007 }, seen = [];
        for (const t of [44, 36, 56]) {
          const m = (await digits(q, t, '0123456789.')).match(/^(\d\d)\.?(\d\d)\.?(\d\d)$/), d = m && parseDate(`${m[1]}.${m[2]}.${m[3]}`);
          if (d && fits(d)) { if (seen.includes(d)) return d; seen.push(d); }
          if (d && d === r.visit_date) return d;
        }
        // 세 번 다 다르면 새 모델로: 조금씩 다르게 읽은 셋이 모두 같은 날짜일 때만
        const p = await ppRead(cut(q, 60 / (W * 0.034)), { only: '0123456789.', inset: PAD }).catch(() => null);
        const ds = (p?.texts || []).map(x => { const m = x.match(/^(\d\d)\.?(\d\d)\.?(\d\d)$/); return m && parseDate(`${m[1]}.${m[2]}.${m[3]}`); });
        if (ds[0] && ds.every(d => d === ds[0]) && fits(ds[0])) return ds[0];
      }
      return null;
    };
    const sums = await moneyByWidth(canvas, rows, lay, digits);
    const moneyOf = async (r, target) => rereadMoney((await crop({ y0: Math.max(lay.amt.y0, r.band.y0), y1: Math.min(canvas.height, r.band.y1), h: lay.lineH, x0: lay.amt.x0, x1: lay.amt.x1 }, target, '6', false, '0123456789,\\₩W')).d.text);
    const again62 = rows.map(r => early(moneyOf(r, 62)));
    for (const [i, r] of rows.entries()) {
      const has = re => (r.flags || []).some(f => re.test(f)), drop = re => { r.flags = r.flags.filter(f => !re.test(f)); };
      const H = lay.lineH, band = { y0: Math.max(lay.amt.y0, r.band.y0), y1: Math.min(canvas.height, r.band.y1), h: H };
      // 금액은 모든 줄을 한 번 더 읽어 칸 전체로 읽은 값과 맞춰 봄. 다르면 두 번 더 읽어 다수결, 그래도 안 갈리면 표시
      {
        const key = v => `${v.sales}/${v.vat}/${v.material}`;
        const flagged = has(/금액|자재|보정/), mine = flagged ? null : { sales: r.sales, vat: r.vat, material: r.material };
        const seen = [mine, await again62[i]].filter(Boolean);
        if (seen.length < 2 || key(seen[0]) !== key(seen[1])) for (const t of [50, 74]) { const v = await moneyOf(r, t); if (v) seen.push(v); }
        const n = v => seen.filter(x => key(x) === key(v)).length;
        const best = [...seen].sort((p, q) => n(q) - n(p))[0];
        if (best && n(best) >= 2 && n(best) * 2 > seen.length) { Object.assign(r, best, { amount: best.sales + best.vat }); drop(/금액|자재|보정/); }
        else if (!flagged && seen.length > 1) r.flags.push(seen.some(v => v.sales !== r.sales) ? '금액 확인' : '자재 확인');
      }
      // 금액: 글자 폭으로 센 자릿수와 다르거나 확인 표시가 남은 줄은, ₩를 떼고 숫자만 줄마다 읽은 값으로
      if (sums) {
        const len = v => (v == null ? -1 : String(v).length), n = sums.count(i);
        if (n && (has(/금액|자재|보정/) || len(r.sales) !== n[0] || len(r.vat) !== n[1] || len(r.material) !== n[2])) {
          const v = await sums.read(i);
          if (v) { Object.assign(r, v, { amount: v.sales + v.vat }); drop(/금액|자재|보정/); }
          else if (!has(/금액|자재/)) r.flags.push(len(r.sales) !== n[0] ? '금액 확인' : '자재 확인');
        }
      }
      // 접번 확인 표시가 남은 줄: 접번 줄만 잘라 세 번 읽음. 두 번 이상 같고 문자 칸 코드와 맞으면 그 값, 코드를 못 읽었으면 세 번이 모두 같고 표의 다른 접번과 가까울 때만
      if (wide && has(/접번/)) {
        const W = canvas.width, l = inkLines(canvas, { ...lay.left, y0: Math.max(lay.left.y0, r.band.y0), y1: Math.min(lay.left.y1, r.band.y1) }, W).find(q => q.x1 - q.x0 > W * 0.075 && q.x1 - q.x0 < W * 0.125);
        if (l) {
          const got = [], pad = W * 0.007; for (const t of [44, 36, 56]) got.push(await digits({ x0: Math.max(0, l.x0 - pad), x1: l.x1 + pad, y0: l.y0 - pad, y1: l.y1 + pad }, t, '0123456789'));
          const no = got.find((v, k) => /^\d{6}$/.test(v) && got.indexOf(v) !== k), near = rows.map(q => Number(q.order_no)).filter(Boolean).sort((a, b) => a - b), m = near[near.length >> 1];
          if (window.__ml) window.__ml.push(['no', r.order_no, r.code4, got]);
          if (no && (r.code4 ? no.endsWith(r.code4) : got.every(v => v === no) && near.length >= 3 && Math.abs(Number(no) - m) <= 3000)) { r.order_no = no; drop(/접번/); }
        }
      }
      // 방문일: 날짜 줄만 잘라 두 번 읽어 확인. 두 번이 같고 지금 값과 다르면 한 번 더 읽어 다수결
      if (wide && days2) {
        const got = await days2(r, i);
        if (got && got !== r.visit_date) { r.visit_date = days[i] = got; drop(/방문일/); }
      }
      if (has(/접번|방문일/)) {
        const nos = [], ds = [];
        for (const target of [50, 62]) {
          const { d } = await crop({ ...band, x0: lay.left.x0, x1: lay.left.x1 }, target, '6', false, '0123456789.');
          const v = rereadLeft(d.text); if (v.order_no) nos.push(v.order_no); if (v.date) ds.push(v.date);
        }
        const no = nos.find(n => r.code4 && n.endsWith(r.code4));
        if (has(/접번/) && no && nos.every(n => n === no)) { r.order_no = no; drop(/접번/); }
        else if (!r.order_no && nos.length) r.order_no = nos[0]; // 확인 표시는 그대로 둠(체크 꺼짐)
        // 앞뒤 줄 날짜 사이에 있는 값만 (지난정산은 최근순, 처리실적은 오래된순)
        const prev = days.slice(0, i).reverse().find(Boolean), next = days.slice(i + 1).find(Boolean);
        const between = x => { const [a, b] = [prev, next].filter(Boolean).sort(); return b ? x >= a && x <= b : true; };
        if (!r.visit_date && ds.length && ds.every(x => x === ds[0]) && between(ds[0]) && prev && next) { r.visit_date = days[i] = ds[0]; drop(/방문일/); }
      }
    }
    const ring = r => circleMark(canvas, { x0: lay.code.x0, x1: lay.msg.x1, y0: r.band.y0, y1: r.band.y1 }, hi, hk);
    if (wide) await ppRows(canvas, rows, lay, cut, sums, ring).catch(e => console.warn('pp', e));
    if (hard) fixOrderNos(rows); // 다시 읽은 접번까지 포함해 한 번 더
    // 콜 구분을 확신하지 못한 줄: 동그라미 모양을 직접 찾음 (일반으로 들어가면 단가가 낮아짐)
    if (wide) for (const r of rows) {
      if (r.call_type || !r.flags.includes('콜 구분 확인')) continue;
      const t = ring(r);
      if (r.not_call) { if (t === 'PC') r.call_type = 'P'; else {
        r.call_plain = r.not_call === 'S'; // ⓢ를 읽어서 일반인 줄 (표식을 못 읽은 줄과 구분)
        if (r.call_plain && t === 'P' && r.s_like && !r.lone_c) r.flags = r.flags.filter(f => f !== '콜 구분 확인'); // 동그라미가 하나뿐이고 앞 엔진도 "5)"로 읽음 → 세 근거가 모두 ⓢ
      } continue; }
      if (t && t !== '?') { r.call_type = t; r.flags = r.flags.filter(f => f !== '콜 구분 확인'); } else if (r.maybe_p) r.call_type = 'P'; else if (r.no_mark && !t) r.flags = r.flags.filter(f => f !== '콜 구분 확인');
    }
    for (const r of rows) if (!r.flags.some(f => /금액|부가|보정/.test(f))) {
      const cut0 = r.tail0?.[0] === r.action && joinPrice(r.tail0.join(' '), r.sales, r.vat);
      r.action = cut0 && !/ 0+$/.test(cut0) ? cut0 : joinPrice(r.action, r.sales, r.vat);
    }
    rows.forEach(r => { delete r.band; delete r.code_sure; delete r.not_call; delete r.maybe_p; delete r.no_mark; delete r.s_like; delete r.lone_c; delete r.mark_like; delete r.heart0; delete r.tail0; });
    // 폰에서만 생기는 문제를 찾기 위한 진단 (화면 안내에 작게 표시)
    const diag = `문자칸 ${col.msg.length}줄 · 조치칸 ${col.act.length}줄 · 영어 ${latin} · 주소 ${rows.filter(r => r.address).length}/${rows.length} · 화면 ${canvas.width}×${canvas.height}`;
    // 자재가 1~4,999원이면 잘못 읽었을 가능성 (시험: 0원을 1,000원으로 읽음) → 확인 표시
    for (const r of rows) if (r.material > 0 && r.material < 5000 && !(r.flags || []).includes('자재 확인')) (r.flags = r.flags || []).push('자재 확인');
    // 결제 칸이 화면 밖이거나 한 줄도 안 읽혔으면 '안 보임' → 앱에서 기본값(통장)으로 채움
    if (geo) geo.acts = prev?.acts || rows.filter(r => r.action).length >= rows.length * 0.7 && rows.length > 0;
    const pay_hidden = lay.payHidden || rows.every(r => !r.pay_method);
    return { screen_type: 'settlement', marks, today: isTodayScreen(marks, rows), rows, missing, diag, pay_hidden, hard, headGuess };
  }


  // 결제 화면: 접수번호 + 최종 결제 금액(처리금액)만 읽음
  if (isPaymentScreen(lines)) return parsePaymentScreen(lines);

  // 완료 입력 화면: 접수번호 + 조치내용(→ 조치내역)만 읽음
  if (isCompleteScreen(lines)) {
    const done = parseCompleteScreen(lines);
    const ar = actionRect(lines, canvas.width, canvas.height);
    if (ar) {
      const { d } = await crop(ar, 42, '7' /* 한 줄 */);
      done.action = cleanAction(d.text) || done.action;
    }
    return done;
  }

  const result = parseOrderScreen(lines);
  if (window.__ocrDebug !== undefined) (window.__ocrDebug ||= {}).passes = [...(window.__ocrDebug?.passes || []),
    { w: canvas.width, h: canvas.height, result: { ...result }, code: lines.filter(l => /4749|00\s*[:：]\s*00/.test(l.text)).map(l => l.text) }];

  // 위쪽(오더 정보 · 접수 주소 · 대표전화)을 새 모델로 줄마다 읽어, 접수번호와 전화를 확인하고 못 찾은 칸 자리를 채움
  step('head');
  // 주소·증상 칸은 자리만 알면 되므로, 위쪽(접번·전화)을 읽는 동안 같이 읽기 시작함
  const area = addressRect(lines, canvas.width, canvas.height, canvas.fullWidth ? canvas.width * 0.85 : null);
  const readArea = r => ({ tries: early(Promise.all((hi ? [[0, 1], [0, 0.8], [0, 0.9]] : [[42], [50], [58]]).map(([target, fixed]) => crop(r, target, '6', false, '', fixed)))),
    cell: hi && canvas.fullWidth ? early(readCell(canvas, { ...r, x1: Math.min(r.x1, canvas.width * 0.845) }, canvas.width, cut, worker, 'address')) : null });
  const symBox = hi && canvas.fullWidth ? symptomRect(lines, canvas.width, canvas.height, true) : null;
  const symEmpty = !!symBox && lines.some(l => /증\s*상\s*확\s*인/.test(l.text)) && emptyBox(canvas, symBox), symArea = symEmpty ? null : symBox;
  const headFirst = early(!!hi && canvas.fullWidth ? readHeader(canvas, lines, cut, worker) : Promise.resolve(null));
  const areaRead = area && readArea(area), symRead = symArea && early(readCell(canvas, symArea, canvas.width, cut, worker, 'symptom'));
  const wideFlat = !!hi && canvas.fullWidth, head = wideFlat ? await headFirst.catch(e => (console.warn('pp', e), null)) : null;
  const sure = result.sure = new Set(), unflag = k => { result.unsure = (result.unsure || []).filter(x => x !== k); };
  const lean = result.lean = new Set(); // 표시는 하지만, 다른 읽기와 값이 다르면 먼저 고를 만한 칸 (두 엔진이 같거나 새 모델이 세 번 같게 읽음)
  const own = result.own = { order_no: [result.order_no], phone_last4: [result.phone_last4] }; // 예전 엔진이 읽은 값 (새 모델 값의 독립된 확인용)
  let weakNo = [], blindNo = false; // blind: 의심스럽지만 어느 자리인지 모름
  if (head?.order_no) {
    const last4 = head.order_no.slice(-4), tail = tableCodes(lines).includes(last4)
      || lines.some(l => (l.text.replace(/\s/g, '').match(/\d{4,6}/g) || []).some(d => d.endsWith(last4) && !l.text.includes(head.order_no)));
    // 새 모델이 세 번 모두 같게 읽은 값은, 그 자리만 읽은 예전 엔진도 같거나 (예전 엔진이 못 읽었으면) 새 모델이 자신 있을 때만 확인된 값
    const same = result.order_no === head.order_no || head.no_check === true, weak = weakAt(head.no_digits, i => same || (tail && i > 1));
    const ok = !weak.length && head.no_sure && (same || (head.no_check == null && !result.order_no));
    // 표 코드는 뒤 4자리만 확인해 줌. 두 엔진의 앞 두 자리가 다르면 어느 쪽이 맞는지 알 수 없음
    const front = !result.order_no || result.order_no.slice(0, 2) === head.order_no.slice(0, 2);
    if (result.order_no === head.order_no || (head.no_sure && (same || (tail && front)))) lean.add('order_no');
    if (!weak.length && (result.order_no === head.order_no || ok || (head.no_sure && tail && front))) { unflag('order_no'); sure.add('order_no'); }
    else { blindNo = !!head.no_odd || (!!result.order_no && result.unsure.includes('order_no')); if (!result.unsure.includes('order_no')) result.unsure.push('order_no'); weakNo = weak; }
    if (result.order_no !== head.order_no && (head.no_sure || !result.order_no)) { result.order_no = head.order_no; result.amount = orderTableAmount(lines, head.order_no); }
    if (result.screen_type === 'unknown') result.screen_type = 'order';
  }
  // 새 모델은 접번을 여섯 자리로 못 읽었고, 세 번 읽은 것 어디에도 예전 엔진의 접번이 없음 → 노란 칸
  if (head && !head.order_no && head.no_miss && result.order_no && !head.no_miss.some(x => x.includes(result.order_no)) && !result.unsure.includes('order_no')) result.unsure.push('order_no');
  if (head?.tech && !result.tech_address) { // 기사가 직접 적은 주소 (없으면 회색 안내 글이라 읽지 않음)
    const c = await readCell(canvas, head.tech, canvas.width, cut, worker, 'tech').catch(() => []);
    if (c.some(x => x.unsure)) (result.unsure ||= []).push('tech_address');
    result.tech_address = spaceAddress(cleanAddress(c.map(x => x.text.replace(/\s*나머지\s*주소.*$/, '')).join('\n'))) || null;
  }
  result.pp = head;

  // 오더내역 금액: 그 칸만 크게 다시 읽음. 전체 읽기에서 이미 읽었으면 두 값을 비교해 다르면 노란 칸
  // (검수 2026.12.15: 484,000→4,000, 297,000→977,000이 표시 없이 저장됨)
  step('amount');
  const first = result.amount;
  let digits = null; // 금액 줄의 폭으로 본 자릿수
  result.amount = null;
  {
    const ar = orderAmountRect(lines, result.order_no, canvas.width, canvas.height);
    const reads = [];
    if (ar) {
      for (const target of [44, 62]) {
        const { d } = await crop(ar, target, '6', false, '0123456789,.\\₩W');
        if (window.__ocrDebug !== undefined) ((window.__ocrDebug ||= {}).amt ||= []).push({ ar, target, w: canvas.width, text: d.text });
        if (/[\\₩W#]\s*[0Oo]\b/.test(d.text) && !reads.length) break; // ₩0 이면 그만
        reads.push(moneyFromText(d.text));
      }
    }
    // 두 배율로 읽은 값이 같을 때만 확실한 값. 다르거나 한쪽만 읽히면 노란 칸
    const [a, b] = reads;
    const agreed = a != null && a === b ? a : null;
    const other = agreed ?? a ?? b ?? null;
    // 같은 OCR로 다시 읽은 값은 같이 틀리기 쉬워 독립된 근거가 아님 → 전체 읽기 값이 있으면 그대로 쓰고,
    // 검사는 금액 규칙(11,000·10,000의 배수, app.js)으로 함. 다시 읽기는 전체 읽기에서 못 읽었을 때만 씀
    if (first == null && other == null && result.order_no) {
      // 코드 줄을 못 알아본 경우: 오더내역 표 부분만 잘라 다시 읽고 같은 규칙으로 찾음
      const head = lines.filter(l => /총\s*매\s*출|방\s*문\s*요|부\s*가\s*세/.test(l.text)).pop();
      if (head && head.bbox.y0 < canvas.height - 100) { // 표 머리줄이 화면 맨 아래면 그 밑에 읽을 것이 없음
        const h = Math.max(...head.words.map(w => w.bbox.y1 - w.bbox.y0).filter(x => x < 70), 30);
        const tr = { x0: canvas.width * 0.18, x1: canvas.width, y0: head.bbox.y0 + h * 1.2, y1: Math.min(canvas.height, head.bbox.y0 + h * 11), h }; // 왼쪽 날짜 칸은 뺌(코드와 섞임)
        const got = [];
        for (const target of [50, 62]) {
          const { d } = await crop(tr, target, '6', true);
          got.push(orderTableAmount(flattenLines(d.blocks).map(l => ({ ...l, text: l.text })), result.order_no));
        }
        const [p, q] = got;
        if (p ?? q) { result.amount = p ?? q; if (p !== q) (result.unsure ||= []).push('amount'); }
      }
    }
    if (first != null) {
      result.amount = first;
    } else if (other != null) {
      result.amount = other;
      if (agreed == null) (result.unsure ||= []).push('amount');
    }
  }

  const rl = remarkSeen ? null : remarkLayout(canvas, lines, !!hi && canvas.fullWidth);
  // 오더내역 탭: 머리줄 아래 오른쪽 끝 칸에서 이 오더(코드 뒤 4자리) 줄의 금액만 줄에 맞춰 잘라 여러 번 읽음
  if (rl?.order && hi && result.order_no) {
    const W = rl.W, code = result.order_no.slice(-4);
    const near = (y, l) => { const cy = (l.y0 + l.y1) / 2; return y > cy - W * 0.075 && y < cy + W * 0.03; };
    const rows = inkLines(canvas, { x0: rl.L + W * 0.76, x1: rl.L + W * 0.995, y0: rl.top + W * 0.012, y1: rl.top + W * 0.4 }, W);
    let own = rows.find(l => lines.some(t => near((t.bbox.y0 + t.bbox.y1) / 2, l) && t.text.replace(/\s/g, '').match(/\d{4,}/g)?.some(d => d.includes(code))));
    // 코드 뒤에 ⓟⓒ가 붙으면 전체 읽기에서 코드가 자주 깨져 금액을 빈칸으로 두었음 → 그 줄의 앞부분만 새 모델로 다시 읽어 코드가 맞을 때만 씀
    if (!own && result.amount == null) {
      const starts = inkLines(canvas, { x0: rl.L + W * 0.19, x1: rl.L + W * 0.66, y0: rl.top + W * 0.004, y1: rl.top + W * 0.4 }, W);
      for (const l of rows) {
        for (const t of starts.filter(t => near((t.y0 + t.y1) / 2, l))) {
          const p = await ppRead(cut({ x0: t.x0 - 8, x1: t.x1 + 8, y0: t.y0 - 6, y1: t.y1 + 6 }, 60 / (W * 0.034)), { inset: PAD }).catch(() => null);
          if (p && new RegExp('^(?:\\d[^\\d가-힣]{1,2})?' + code + '(?=\\D|\\d\\d[:：;.])').test(p.best.replace(/\s/g, ''))) { own = l; break; }
        }
        if (own) break;
      }
    }
    if (own) {
      const l = own;
      const got = [], q = { x0: l.x0 - 8, x1: Math.min(rl.L + W * 0.995, l.x1 + 6), y0: l.y0 - 8, y1: l.y1 + 8 };
      const pmRead = early(ppRead(cut(q, 60 / (W * 0.034)), { inset: PAD, only: '0123456789,' }).catch(() => null));
      got.push(...await Promise.all([44, 56, 36].map(async target => moneyFromText((await worker.read(P('7', '0', '0123456789,\\₩W'), cut(q, target / (W * 0.034)))).data.text))));
      if (window.__ocrDebug !== undefined) (window.__amt2 ||= []).push(got);
      const pm = moneyFromText(((await pmRead)?.best || '')); if (pm != null) got.push(pm);
      digits = amountDigits((l.x1 - l.x0) / W);
      const raw = [first, ...got];
      // ₩까지 같이 읽은 값(first)이나 세 번 이상 같게 읽은 값은 떼지 않고 확인할 칸으로만 둠 (폭을 좁게 재도 맞는 금액이 안 바뀌게)
      const fit = v => { const t = fitDigits(v, digits); return t === v || raw.includes(t) || (v !== first && raw.filter(x => x === v).length < 3) ? t : v; };
      got.forEach((v, i) => { got[i] = fit(v); }); result.amount = fit(result.amount);
      const best = got.find((v, i) => v != null && got.indexOf(v) !== i) ?? null;
      if (best == null && pm != null && result.amount == null) { result.amount = fit(pm); /* ₩를 4로 읽은 488,000 → 88,000 */ result.unsure.push('amount'); }
      if (best != null) { if (result.amount != null && result.amount !== best && !result.unsure.includes('amount')) result.unsure.push('amount'); result.amount = best; if (got.every(v => v === best)) result.unsure = result.unsure.filter(k => k !== 'amount'); }
      // 앞 글자를 떼어서만 나온 값이거나 자릿수가 폭과 다르면 확인할 칸으로
      if (result.amount != null && (!raw.includes(result.amount) || (digits && String(result.amount).length !== digits)) && !result.unsure.includes('amount')) result.unsure.push('amount');
    }
  }

  // 콜 구분: 오더내역에서 이 오더의 줄, 접번 뒤 4자리 다음의 ⓟ·ⓟⓒ (2026.12.28)
  step('call');
  if (rl?.order && hi) {
    const c = await tableCall(canvas, lines, rl, result.order_no, { cut, hi, hk, all: result.unsure.includes('order_no') }).catch(e => (console.warn('pp', e), null));
    if (c) applyCall(Object.assign(result, c));
  }

  // ₩를 1로 읽은 금액 (₩33,000 → 133,000): 규칙에 안 맞고 앞의 1을 떼면 맞으면 떼고, 확인하게 노란 칸으로 둠
  // 폭을 못 잰 화면에서 ₩ 없이 읽힌 150,000 같은 값은 ₩50,000일 수도 있어 확인할 칸으로만 둠
  if (first == null && !digits && /^1[1-9]/.test(result.amount ?? '') && usualAmount(Number(String(result.amount).slice(1))) && !(result.unsure ||= []).includes('amount')) result.unsure.push('amount');
  const won = dropWon(result.amount);
  if (won !== result.amount) { result.amount = won; if (!(result.unsure ||= []).includes('amount')) result.unsure.push('amount'); }

  step('tab');
  // 완료내역 탭이 켜져 있으면: 조치내용(→ 조치내역)과 방문일을 읽음
  if (rl?.done && rl.top) {
    result.done_tab = true;
    if (!doneSeen) doneSeen = await readDone(rl, { canvas, cut, worker });
  }
  if (doneSeen) {
    result.done_tab = true;
    if (doneSeen.action) { result.action = doneSeen.action; if (doneSeen.unsure) result.unsure.push('action'); }
    if (doneSeen.visit_date) result.visit_date = doneSeen.visit_date;
  }

  // 비고내역 탭이 켜져 있으면: 이 오더의 비고를 줄마다 잘라 읽음 (같은 사진을 다시 읽는 중이면 앞에서 읽은 것을 그대로)
  if (rl?.active) result.remark_tab = true;
  if (rl?.active && rl.lines?.length) { const got = await readRemark(rl, { cut, worker, orderNo: result.order_no || looseOrderNo(lines) }); if (got.remark || got.order_no) remarkSeen = got; }
  if (remarkSeen) {
    const got = remarkSeen, set = k => { if (!result.unsure.includes(k)) result.unsure.push(k); };
    result.remark_tab = true;
    if (noRemark(got.remark)) { result.remark_tab = false; result.remark_blank = true; } // 비고가 빈 오더: '못 찾았어요'라고 하지 않게
    else if (got.remark) { result.remark = got.remark; if (got.unsure) set('remark'); }
    // 비고 표에도 접수번호가 있음 → 위쪽 '오더 정보'를 못 읽었으면(깨진 액정) 그 값으로, 둘이 다르면 확인 표시
    if (got.order_no && !result.order_no) { result.order_no = got.order_no; if (!got.sure) set('order_no'); }
    else if (got.order_no && got.rows === 1 && got.order_no !== result.order_no) set('order_no');
    else if (got.sure && got.order_no === result.order_no) { unflag('order_no'); sure.add('order_no'); } // 화면의 다른 자리에서 여섯 자리를 두 번 이상 같게 읽음
    if (result.order_no && result.screen_type === 'unknown' && (result.phone_last4 || result.symptom || lines.some(l => /접\s*수\s*주\s*소|길\s*찾\s*기/.test(l.text)))) result.screen_type = 'order';
  }
  if (window.__remarkDbg) window.__remarkDbg.push({ rl, remark: result.remark, no: result.order_no });

  // 2차: 주소 영역만 잘라서 다시 읽음. 글자 높이 42·58px 두 배율로 읽고 더 확신이 높은 쪽을 씀
  // (길찾기 버튼, 빛 반사, 작게 찍힌 사진 대응)
  step('address');
  const rect = area || head?.rect || null, rectRead = areaRead || (rect && readArea(rect));
  if (rect) {
    const tries = [];
    // 편 화면(폭 1300)은 글자 크기가 늘 같아 배율을 고정 (41장 비교: 0.8~1.0배가 가장 정확, 키울수록 나빠짐)
    for (const { d } of await rectRead.tries) {
      const text = cleanAddress(d.text);
      if (text) tries.push({ text, conf: d.confidence });
    }
    // 전체 읽기에서 같은 자리의 줄들도 한 표로 넣음 (칸만 자른 쪽이 통째로 깨질 때가 있음)
    const inRect = lines.filter(l => { const y = (l.bbox.y0 + l.bbox.y1) / 2; return y > rect.y0 && y < rect.y1; })
      .map(l => l.words.filter(w => w.bbox.x0 >= rect.x0 - 12 && (w.bbox.x0 + w.bbox.x1) / 2 < rect.x1).map(w => w.text).join(' '));
    const whole = cleanAddress(inRect.join('\n'));
    tries.sort((x, y) => y.conf - x.conf);
    result.address = voteText([...tries.map(t => t.text), whole]);
  }
  if (!result.address) result.address = addressFromLine(lines);
  // 편 화면이면 줄마다 한글·영어 엔진으로 여러 번 읽어 합친 값을 씀 (2026.12.24: 주소 맞은 것 87 → 103/115장).
  // 못 읽었거나 주소 꼴이 아니면 위의 예전 값을 그대로 씀. 예전 값은 정부 주소 자료와 대조할 때 두 번째 후보로도 넘김
  let cellAddr = false;
  if (rect && hi && canvas.fullWidth) {
    try {
      const c = pickCell(await rectRead.cell);
      const own = c.map(x => x.text).join('\n');
      let a = spaceAddress(copySpaces(cleanAddress(own), result.address)); const len = s => (s || '').replace(/\s/g, '').length;
      // 예전 값에서 옮겨 온 띄어쓰기가 붙어 있는 번지를 가르면(3 6) 되돌림
      a = a?.replace(/(?<!\d)(\d{1,2}) (\d{1,2})(?= |$)/g, (m, x, y) => (own.includes(x + y) && !own.includes(m) ? x + y : m));
      if (a && c.length && c.every(x => x.pp)) sure.add('address');
      if (a && (sure.has('address') || len(a) >= len(result.address) * 0.7) && (splitAddress(a) || !splitAddress(result.address || ''))) {
        if (result.address && result.address !== a) result.address_alt = result.address;
        result.address = a; cellAddr = true;
        if (/\d{3}5$/.test(a) && result.address_alt?.replace(/\s|호$/g, '') === a.slice(0, -1).replace(/\s/g, '')) result.address = a.slice(0, -1) + '호'; // 503호 → 5035
         if (len(a) < len(result.address_alt) * 0.7) result.unsure.push('address'); // 예전 값보다 훨씬 짧으면 동·호를 놓쳤을 수 있음
         const nums = s => (s || '').replace(/\D/g, '');
         if (!sure.has('address') && result.address_alt && nums(result.address) !== nums(result.address_alt)) result.unsure.push('address');
         if (c.some(x => x.unsure && !/오\s*늘/.test(x.text))) result.unsure.push('address');
         // 도로명·건물번호를 조금 다르게 읽은 후보들. 읽은 주소가 실제로 없을 때 앱이 주소 자료와 대조함
         const at = splitAddress(result.address);
         result.address_near = { of: result.address, list: nearReads(result.address, c.map(x => x.read), at ? [at.start, at.end] : [0, 30], alignTo).filter(x => splitAddress(x.address)) };
      }
    } catch (e) { console.warn('pp', e); }
  }

  // 영어 자리(CU, KCC, a동)는 한글 전용으로는 읽을 수 없음 → 한글+영어로 한 번 더 읽어 그 자리만 가져옴
  if (rect && result.address && !cellAddr) {
    try {
      const lw = await getLatinWorker();
      const { data: dl } = await lw.read(P('6', '1'), cut(rect, hi ? 0.9 : scaleFor(rect.h, 50)));
      const mix = cleanAddress(dl.text);
      result.address = latinFix(result.address, mix);
    } catch { /* 영어 데이터를 못 받으면 한글 결과 그대로 */ }
    // 그래도 기호가 남아 있으면 영어 자리를 못 읽은 것 → 노란 칸
    // "3동 604호"처럼 한 글자 동은 a동·A동을 숫자로 읽은 것일 수 있음
    if (addressNeedsLatin(result.address) || /\s[0-9^&]동(\s|$)/.test(result.address)) (result.unsure ||= []).push('address');
  }

  // 증상도 같은 방법. 읽을 때마다 다르면(빈칸의 얼룩) 버림 → 아래 예전 방식으로 한 번 더 확인하고, 거기서도 없으면 '원래 빈칸'
  step('symptom');
  let cellSym = null;
  if (hi && canvas.fullWidth) {
    if (symRead) try { cellSym = pickSymptom(await symRead); } catch (e) { console.warn('pp', e); }
    if (cellSym) { if (cellSym.pp) sure.add('symptom'); result.symptom = cellSym.text; if (cellSym.unsure) result.unsure.push('symptom'); }
  }
  // 증상: 칸만 잘라 두 번 더 읽고 전체 읽기 값과 다수결. 영어(PC 등)는 한글+영어로 읽은 값에서
  if (symEmpty) { result.symptom = null; result.symptom_blank = true; } // 빈칸: 못 읽은 것으로 보고 사진을 서너 번 더 읽지 않게 (S25에서 38초 걸리던 사진)
  else if (!cellSym) {
    const sr = symptomRect(lines, canvas.width, canvas.height, !!hi && canvas.fullWidth);
    const tidy = t => String(t || '').replace(/\s+/g, '').replace(/^[^\p{L}\p{N})]+/u, '') || null;
    if (sr) {
      const reads = [result.symptom];
      for (const [target, fixed] of hi ? [[0, 0.8], [0, 1.2], [0, 1]] : [[42], [54]]) { const { d } = await crop(sr, target, '7', false, '', fixed); reads.push(tidy(d.text)); }
      const valid = reads.filter(validSymptom);
      const good = valid.filter((a, i) => valid.some((b, j) => j !== i && textDiff(a, b) <= 0.4)); // 서로 닮은 값이 있어야 진짜 글자
      result.symptom = good.length >= 2 ? voteText(good) : null; // 한 번만 글자처럼 읽힌 건 빈 칸의 얼룩
      // 칸은 찾았는데 네 번 다 글자가 아니면 원래 빈칸 → 못 읽은 것으로 보고 사진을 서너 번 더 읽지 않게 (15초 낭비였음)
      if (hi && canvas.fullWidth && !valid.length) result.symptom_blank = true;
      if (result.symptom && /[0-9ㄱ-ㅣ&^]/.test(result.symptom)) {
        try {
          const lw = await getLatinWorker();
          const { data: dl } = await lw.read(P('7', '1'), cut(sr, hi ? 0.8 : scaleFor(sr.h, 50)));
          result.symptom = latinFix(result.symptom, tidy(dl.text));
        } catch { /* 한글 결과 그대로 */ }
      }
    } else if (!validSymptom(result.symptom)) result.symptom = null;
  }

  // 검색 열쇠인 전화 뒤 4자리는 늘 그 칸만 크게 두 번 더 읽어 확인 (숫자 하나가 틀린 값이 조용히 들어가던 문제).
  // 세 번 중 두 번 이상 같은 값을 쓰고, 모두 다르면 노란 칸
  step('phone');
  let phoneSeen = [];
  const weakTel = both => weakAt(head?.phone_digits, () => both);
  if (head?.phone_sure && (head.phone_check === true ? !weakTel(true).length : head.phone_check == null && !result.phone_last4 && !weakTel(false).length)) result.phone_last4 = head.phone; // 접번과 같은 기준
  {
    const pr = phoneRect(lines, rect, canvas.width, canvas.height);
    if (pr) {
      const votes = [result.phone_last4];
      if (head?.phone && head.phone === result.phone_last4 && head.phone_sure && !weakTel(true).length) sure.add('phone_last4');
      else for (const target of [48, 64]) {
        const { d } = await crop(pr, target, '6', false, '0123456789-*');
        votes.push(phoneFromText(d.text));
      }
      phoneSeen = own.phone_last4 = votes;
      const got = votes.filter(Boolean), count = v => got.filter(x => x === v).length;
      const best = [...new Set(got)].sort((a, b) => count(b) - count(a))[0] || null;
      if (window.__ocrDebug !== undefined) (window.__phoneDbg ||= []).push(votes);
      if (best) {
        result.phone_last4 = best;
        result.unsure = (result.unsure || []).filter(k => k !== 'phone_last4');
        if (count(best) < 2 || count(best) < got.length || // 한 번이라도 다르게 읽혔으면 확인
             /^(\d)\1{3}$/.test(best)) result.unsure.push('phone_last4');
      }
      if (sure.has('phone_last4')) unflag('phone_last4');
    }
  }

  if (head?.phone_sure && head.phone === result.phone_last4 && !phoneSeen.length && !weakTel(true).length) { sure.add('phone_last4'); unflag('phone_last4'); }
  // 새 모델이 읽은 전화: 다르면 새 모델 값 + 노란 칸, 예전 엔진이 한 번이라도 같게 읽었으면 확인된 값
  if (head?.phone && !sure.has('phone_last4') && (head.phone_sure || !result.phone_last4)) {
    const again = head.phone_sure && !weakTel(true).length && (result.phone_last4 === head.phone || phoneSeen.includes(head.phone));
    result.phone_last4 = head.phone; unflag('phone_last4');
    if (again) sure.add('phone_last4'); else result.unsure.push('phone_last4');
    if (head.phone_sure && (head.phone_check === true || phoneSeen.includes(head.phone))) lean.add('phone_last4');
  } else if (head?.phone && (head.phone !== result.phone_last4 || weakTel(true).length) && !sure.has('phone_last4') && !result.unsure.includes('phone_last4')) result.unsure.push('phone_last4');

  // 3차(필요할 때만): 검색 열쇠인 전화 뒤 4자리를 못 찾았으면 그 영역만 다시 읽음
  if (!result.phone_last4) {
    const pr = phoneRect(lines, rect, canvas.width, canvas.height);
    if (pr) {
      for (const target of [56, 80]) {
        const { d } = await crop(pr, target);
        result.phone_last4 = phoneFromText(d.text);
        if (result.phone_last4) { result.unsure.push('phone_last4'); break; }
      }
    }
  }
  if (!result.order_no) {
    const no = looseOrderNo(lines);
    if (no && hi && canvas.fullWidth && !result.unsure.length && result.address && result.phone_last4 && (result.symptom || '').length >= 3 && lines.some(l => /수\s*주\s*소\s*[:：]/.test(l.text)) && lines.some(l => /정\s*보\s*[:：]/.test(l.text) && l.text.includes(no))) { result.order_no = no; result.screen_type = 'order'; }
    else if (no) result.order_no_alt = no;
  }
  // 노란 칸 가운데 어느 자리가 의심스러운지: 새 모델이 자신 없어 한 자리 + 다른 읽기와 다른 자리
  //  어느 자리인지 모르는 까닭이 하나라도 있으면 blind → 칸 전체 (틀린 자리를 두고 다른 자리만 칠하지 않게)
  const spots = (k, value, weak, blind, seen) => { const v = result[k], d = seen.flat().filter(x => typeof x === 'string' && x !== v), at = [...new Set([...(v === value ? weak : []), ...diffAt(v, d)])];
    return v && result.unsure?.includes(k) ? { of: v, at, blind: blind || !at.length || !d.every(x => near(v, x)) } : null; };
  result.doubt_at = { order_no: spots('order_no', head?.order_no, weakNo, blindNo || !head?.order_no, [own.order_no, head?.order_no, head?.no_check, remarkSeen?.order_no]),
    phone_last4: spots('phone_last4', head?.phone, weakTel(head?.phone_check === true || phoneSeen.includes(head?.phone)), /^(\d)\1{3}$/.test(result.phone_last4 || ''), [own.phone_last4, head?.phone, head?.phone_check]) };
  return result;
}

// 숫자 한 자리를 믿을 최소 차이 (pp.js gaps)와 확신. 예전 엔진도 그 자리를 같게 읽었으면 BOTH만, 새 모델 혼자면 ALONE과 MIN_CONF를 모두 넘어야 함
//  번호 줄을 일부러 6천 번 망가뜨려 잰 것(2026-12-28): 틀린 자리의 차이는 두 엔진이 같을 때 0.65, 혼자일 때 3.53까지 나옴. 두 엔진이 똑같이 틀리기도 하므로 같다고 그냥 믿지 않음
const BOTH = 1, ALONE = 4, MIN_CONF = 0.6;
const weakAt = (sure, both) => (sure || []).flatMap(([gap, conf], i) => (gap < BOTH || (!both(i) && (gap < ALONE || conf < MIN_CONF)) ? [i] : []));
// 새 모델이 읽은 끝 n자리의 [차이, 확신]. 옛 pp.js와 섞이면 모두 의심
const digitsOf = (r, n) => { const g = r.gaps?.(n); return Array.from({ length: n }, (_, i) => [g ? g[i] : -1, Math.min(...r.confs.map(c => c.slice(-n)[i] ?? 0))]); };
// 값 v에서 다른 읽기들과 다른 자리
const near = (v, w) => v.length === w.length && diffAt(v, [w]).length <= 2; // 아예 다른 번호면 자리를 짚을 수 없음
const diffAt = (v, others) => [...(v || '')].flatMap((c, i) => (others.some(o => o && o.length === v.length && o[i] !== c) ? [i] : []));
// 접수 화면 위쪽을 새 모델로 한 줄씩 읽음. 라벨을 못 읽은 흐린 사진도 줄 모양과 글로 자리를 찾음
// 화면 전체를 읽는 동안(예전 엔진) 놀고 있는 새 모델이 위쪽 줄들을 미리 읽어 둠. 자리는 초록 '통화 연결' 단추(대표전화 줄)로 어림잡음
// 여기서 정하는 값은 없음: readHeader가 똑같은 자리를 읽으려 할 때만 꺼내 쓰고, 다르면 새로 읽음 → 읽는 값은 미리 읽지 않을 때와 같음
let headAhead = null;
const dropHead = () => { if (headAhead) headAhead.stop = true; headAhead = null; };
// '통화 연결' 단추의 세로 가운데 (canvas 기준). 못 찾으면 null
function callButtonY(canvas, hi) {
  const g = hi.green, W = hi.width; if (!g) return null;
  let at = null, s = -1, e = -1; // 화면 맨 위의 초록 띠가 아니라 그 아래 것. 흰 글자 때문에 끊긴 곳은 이음
  for (let y = 0; y <= Math.min(g.length, W * 1.3); y++) {
    if (g[y] > W * 0.06) { if (s < 0) s = y; e = y; }
    else if (s >= 0 && y - e > W * 0.012) { if (e - s > W * 0.04) at = (s + e) / 2 * canvas.width / W; s = -1; }
  }
  return at;
}
const headCrop = (cut, q, W) => ppRead(cut(q, 60 / (W * 0.034)), { inset: PAD, enough: t => /주소|전화$/.test(t) && !/\d{4}/.test(t) }); // 번호가 없는 이름표 줄은 한 번만
const headLines = (canvas, y0, y1) => { const W = canvas.width; return inkLines(canvas, { x0: W * 0.018, x1: W * 0.45, y0, y1 }, W, { lean: 20 }).filter(l => l.y1 - l.y0 > W * 0.02 && l.x1 - l.x0 > W * 0.08); };
const headBox = (l, W) => { const pad = W * 0.007; return { x0: Math.max(0, l.x0 - pad), x1: l.x1 + pad, y0: Math.max(0, l.y0 - pad), y1: l.y1 + pad }; };
const boxKey = q => [q.x0, q.x1, q.y0, q.y1].join();
async function startHead(canvas, hi, callY) {
  dropHead();
  const me = headAhead = { canvas, got: new Map(), stop: false }, W = canvas.width, k = hi.width / W;
  const pp = await getPP(); if (!pp || pp.crew.length < 2 || me.stop) return; // 일꾼이 하나면(램이 적거나 거듭 꺼진 폰) 이득이 작아 안 함
  const cut = (r, scale) => cropEnhance(hi, { x0: r.x0 * k, x1: r.x1 * k, y0: r.y0 * k, y1: r.y1 * k }, scale / k);
  me.y0 = Math.max(0, callY - W * 0.46); me.y1 = Math.min(canvas.height, callY + W * 0.06);
  me.lines = headLines(canvas, me.y0, me.y1);
  for (const l of me.lines) {
    if (me.stop) return;
    const q = headBox(l, W), p = early(headCrop(cut, q, W)); me.got.set(boxKey(q), p); await p;
  }
}
// 문자 목록: 줄마다 휴대폰번호와 날짜. 번호는 두 엔진으로 읽어 접번·전화와 같은 기준으로 판정 (unsure: 노란 표시)
async function readSms(canvas, cut, worker) {
  const W = canvas.width, big = W * 0.04, jobs = []; let prev = null;
  for (const l of inkLines(canvas, { x0: W * 0.2, x1: W * 0.72, y0: 0, y1: canvas.height }, W, { lean: 20 })) { // 오른쪽 날짜와 새 문자 단추는 빼고 줄을 찾음
    const q = headBox(l, W), mid = (l.y0 + l.y1) / 2, near = prev && mid - prev.mid < W * 0.085, under = near && !prev.tab; // under: 바로 위에 글이 붙은 줄 = 문자 글 (글 속의 번호는 고객 번호가 아닐 수 있음)
    if (near && prev.body) { prev = { mid, body: true }; continue; } // 고객 번호 아래 문자 글은 쓰지 않으므로 읽지 않음
    prev = { mid };
    const r = await ppRead(cut(q, 60 / big), { inset: PAD, enough: t => !/^\D{0,2}01\d\D/.test(t) });
    const seen = r && r.best.replace(/\s/g, ''), d = r ? null : (await worker.read(P('7'), cut(q, 44 / big))).data.text;
    prev.tab = /프로|모션|전체/.test(seen ?? d ?? '');
    const phone = mobileOf(seen ?? d); if (!phone || under) continue;
    prev.body = !prev.tab;
    // 번호 확인과 날짜는 다음 줄을 읽는 동안 같이 읽음
    const sure = async () => {
      if (!r) return false;
      const check = (await worker.read(P('7', '0', '0123456789-'), cut(q, 44 / big))).data.text.replace(/\D/g, '');
      return r.texts.every(t => mobileOf(t) === phone) && !weakAt(digitsOf(r, seen.length), () => check === phone).length;
    };
    const date = async () => {
      const x0 = l.x1 + W * 0.03, w = x0 < W * 0.8 ? cut({ x0, x1: W * 0.93, y0: q.y0, y1: q.y1 }, 60 / big) : null; // 폰 화면 오른쪽 테두리는 빼고
      return w && (r ? (await ppRead(w, { inset: PAD, enough: t => /월.*일|[:：]|어제|전$/.test(t) }))?.best : (await worker.read(P('7'), w)).data.text);
    };
    jobs.push(early(Promise.all([sure(), date()]).then(([ok, when]) => ({ phone, when: (when || '').trim(), unsure: !ok }))));
  }
  const rows = [];
  for (const x of await Promise.all(jobs)) if (!rows.some(y => y.phone === x.phone)) rows.push(x);
  return rows;
}
async function readHeader(canvas, lines, cut, worker) {
  const pre = headAhead?.canvas === canvas && headAhead.lines ? headAhead : null, got = pre?.got; dropHead();
  if (!await getPP()) return null;
  const W = canvas.width, mid = l => (l.bbox.y0 + l.bbox.y1) / 2, out = {};
  const a = lines.find(l => /접\s*수\s*주\s*소|수\s*주\s*소\s*[:：]/.test(l.text)), b = lines.find(l => (!a || mid(l) > mid(a)) && /기\s*사\s*입\s*력|입\s*력\s*주\s*소/.test(l.text));
  const y0 = a ? Math.max(0, mid(a) - W * 0.125) : 0, y1 = Math.min(canvas.height, b ? mid(b) + W * 0.25 : a ? mid(a) + W * 0.45 : W * 0.72), pad = W * 0.007;
  const found = pre && pre.y0 < y0 + W * 0.02 && pre.y1 > y1 - W * 0.05 ? pre.lines.filter(l => l.y1 > y0 && l.y0 < y1) : headLines(canvas, y0, y1);
  let addr = null, tech = null;
  // 새 모델이 찾은 숫자 자리만 잘라 예전 엔진으로 따로 읽음 (독립된 확인). 반환: true 같음, [다르게 읽은 값들], null 못 읽음
  const check = async (q, r, value) => {
    const t = r.best.replace(/\s/g, ''), i = t.lastIndexOf(value); if (i < 1 || r.xs.length !== t.length) return null;
    const x0 = q.x0 + (r.xs[i - 1] + r.xs[i]) / 2 * (q.x1 - q.x0), other = [];
    for (const target of [44, 60]) {
      const d = (await worker.read(P('7', '0', '0123456789'), cut({ ...q, x0 }, target / (W * 0.034)))).data.text.replace(/\D/g, '');
      if (d === value) return true;
      if (d.length === value.length) other.push(d);
    }
    return other.length ? other : null;
  };
  for (const l of found) {
    const q = headBox(l, W), seen = got?.get(boxKey(q)); if (window.__headHit) window.__headHit[seen ? 0 : 1]++;
    const r = (seen && await seen.catch(() => null)) || await headCrop(cut, q, W); if (!r?.best) continue;
    const t = r.best.replace(/\s/g, ''), agree = f => r.texts.filter(x => f(x) && f(x) === f(r.best)).length;
    if (window.__fp) window.__fp.push([Math.round(l.y0), ...r.texts]);
    const no = x => (x.match(/(?:정|보|[:：])\D{0,3}[1Il|]?([4-9]\d{5})$/) || [])[1], tel = x => (x.match(/^\D?01\d.{0,12}?[-*—_.](\d{4})$/) || [])[1];
    if (!out.order_no && !addr && no(t)) { out.order_no = no(t); out.no_sure = agree(no) === 3 && !/1[4-9]\d{5}$/.test(t); out.no_check = await check(q, r, out.order_no); out.no_digits = digitsOf(r, 6); out.no_odd = agree(no) === 3 && !out.no_sure; }
    else if (!out.order_no && !addr && /[오더정보]{2}\D{0,3}\d{4}/.test(t)) out.no_miss = r.texts.map(x => x.replace(/\D/g, '')); // 접번 줄인데 여섯 자리로 안 읽힘
    else if (!addr && /^.{0,2}수주소|^접.주소/.test(t)) addr = l;
    else if (!tech && /기사입력주소[^.]|입력주소[^.]{0,3}$/.test(t) && !/\.$/.test(t)) tech = l;
    else if (tech && !out.tech && !/입력|대표|전화/.test(t) && /[가-힣]{4}/.test(t) && /[시구군동로길읍면]/.test(t)) out.tech = { x0: Math.round(W * 0.018), x1: Math.round(W * 0.845), y0: Math.max(0, Math.round(l.y0 - pad)), y1: Math.round(l.y1 + pad) };
    else if (tel(t) && !out.phone) { out.phone = tel(t); out.phone_sure = agree(tel) === 3; out.phone_check = await check(q, r, out.phone); out.phone_digits = digitsOf(r, 4); break; }
    else if (/^\D?01\d[-*—_.]/.test(t)) break; // 대표전화 줄인데 뒤 4자리가 안 읽힘: 다음 번호는 기사추가전화라 쓰지 않음
  }
  const top = addr ? (addr.y0 + addr.y1) / 2 : a ? mid(a) : null, end = tech ? tech.y0 : b ? b.bbox.y0 : null;
  if (top != null && end != null && end > top + W * 0.02) out.rect = { x0: Math.round(W * 0.245), x1: Math.round(W * 0.845), y0: Math.max(0, Math.round(top - W * 0.036)), y1: Math.round(end - 2), h: Math.round(W * 0.034) };
  return out;
}

// 완료내역 표 읽기: 방문일(폭의 0~13%) | 증상(13~44%) | 조치내용(44%~끝)
async function readDone(rl, { canvas, cut, worker }) {
  const { L, W, top, end } = rl, y0 = top + W * 0.004, y1 = end - W * 0.008;
  const c = pickCell(await readCell(canvas, { x0: L + W * 0.425, x1: Math.min(canvas.width, L + W * 0.99), y0, y1 }, W, cut, worker, 'done'));
  let action = joinAction(c.map(x => x.text)), visit_date = null;
  if (action && (junkAction(action) || !/[가-힣A-Za-z0-9]{2}/.test(action))) action = null;
  // 줄 사이가 크게 벌어졌으면 방문이 두 번 이상인 표 → 한 번 보시라고 표시
  const far = c.some((x, i) => i && x.y - c[i - 1].y > W * 0.075);
  // 방문일은 "2026-12-" / "12" 두 줄로 나뉨. 세 번 중 두 번 같고 말이 되는 날짜일 때만
  const seen = [];
  for (const target of [44, 56, 36]) {
    const t = (await worker.read(P('6', '0', '0123456789-'), cut({ x0: Math.max(0, L), x1: L + W * 0.133, y0, y1 }, target / (W * 0.034)))).data.text;
    const m = t.replace(/\s+/g, '').match(/(?:^|\D)?(\d{2})-(\d{2})-(\d{2})(?!\d)/);
    if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) seen.push(`20${m[1]}-${m[2]}-${m[3]}`);
  }
  let d = seen.find((v, i) => seen.indexOf(v) !== i);
  if (!d) { // 새 모델로 줄마다: 세 번 읽은 것이 모두 같을 때만
    const parts = [], pad = W * 0.007;
    for (const l of inkLines(canvas, { x0: Math.max(0, L), x1: L + W * 0.133, y0, y1 }, W)) parts.push((await ppRead(cut({ x0: Math.max(0, l.x0 - pad), x1: l.x1 + pad, y0: l.y0 - pad, y1: l.y1 + pad }, 60 / (W * 0.034)), { only: '0123456789-', inset: PAD }).catch(() => null))?.texts || []);
    if (window.__pp) window.__pp.push(['date', parts]);
    const ds = [0, 1, 2].map(k => (parts.map(t => t[k] || '').join('').match(/^\d{0,2}?(2\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))$/) || [])[1]);
    if (ds[0] && ds.every(x => x === ds[0])) d = '20' + ds[0];
  }
  const now = window.__today ? new Date(window.__today) : new Date();
  if (d && Math.abs(new Date(d) - now) < 400 * 864e5 && new Date(d) - now < 2 * 864e5) visit_date = d;
  if (window.__ocrDebug !== undefined) (window.__doneDbg ||= []).push({ rl, c, seen });
  return { action, visit_date, unsure: far || c.some(x => x.unsure) };
}

// 비고 표 읽기. 표에는 접수번호가 여러 개일 수 있음 → 이 오더 줄만 씀
async function readRemark(rl, { cut, worker, orderNo }) {
  const H = rl.W * 0.034, pad = Math.round(rl.W * 0.007);
  const nums = [];
  for (const b of rl.nums) { // 접수번호 칸: 숫자만, 세 크기로
    const r = { x0: b.x0, x1: b.x1, y0: b.y0 - pad, y1: b.y1 + pad }, v = [];
    for (const target of [44, 56, 36]) {
      const t = (await worker.read(P('7', '0', '0123456789'), cut(r, target / H))).data.text.replace(/\D/g, '');
      if (t.length === 6) v.push(t);
    }
    if (window.__remarkReads) window.__remarkReads.push([['번호', v.join(' ')]]);
    if (v.length) nums.push({ y: (b.y0 + b.y1) / 2, v });
  }
  const sure = n => n.v.some((v, i) => n.v.indexOf(v) !== i);
  const no = n => n.v.find((v, i) => n.v.indexOf(v) !== i) || (orderNo && n.v.includes(orderNo) ? orderNo : n.v[0]);
  // 접수번호는 자기 비고 줄들의 세로 가운데에 놓임 → 가운데가 가장 잘 맞게 줄을 나눔
  const parts = splitRows(rl.lines.map(l => (l.y0 + l.y1) / 2), nums.map(n => n.y));
  let k = nums.length === 1 ? 0 : nums.findIndex(n => orderNo && n.v.includes(orderNo));
  if (nums.length > 1 && k < 0) return { rows: nums.length, order_no: orderNo ? null : no(nums[0]), remark: null };
  const mine = parts ? rl.lines.filter((_, i) => parts[i] === k) : rl.lines;
  const out = []; let unsure = false;
  for (const l of mine) {
    const sk = Math.abs(rl.slope) * (l.x1 - l.x0) / 2, m = ((l.x0 + l.x1) / 2 - rl.xc) * rl.slope; // 기울기만큼 위아래로 옮기고 넓힘
    const r = { x0: Math.max(rl.split, l.x0 - pad), x1: Math.min(rl.x1, l.x1 + pad), y0: l.y0 + m - sk - pad, y1: l.y1 + m + sk + pad };
    const v = await readRemarkLine(r, H, cut, worker, l.gaps.map(g => (g.x - r.x0) / H), true);
    if (v.text && /^\/?북(?=\d)/.test(v.text)) { v.text = v.text.replace('북', '놋북'); v.unsure = true; } // 앞 글자를 놓친 '놋북25구입'
    if (v.text && /[가-힣A-Za-z0-9]/.test(v.text)) { out.push(v.text + (v.semi ? ';' : '')); if (v.unsure) unsure = true; }
  }
  return { rows: Math.max(1, nums.length), order_no: nums.length ? no(nums[Math.max(0, k)]) : null, sure: nums.length > 0 && sure(nums[Math.max(0, k)]),
           remark: out.join('').length > 1 ? joinRemark(out) : null, unsure };
}
// 글자를 넣는 네모 칸이 비었는지: 위아래 테두리에 닿지 않는 가운데 띠에서, 바탕보다 어두운 점이 있는 세로줄의 비율을 봄.
// 시험 사진 179장: 빈칸은 1.1% 아래, 글자가 있으면 8.9% 위 → 3%
function emptyBox(canvas, r) {
  const W = canvas.width, x0 = Math.round(Math.max(r.x0 + W * 0.03, W * 0.05)), w = Math.round(r.x1 - W * 0.03) - x0, h = Math.round(W * 0.012) * 2, tile = Math.round(W * 0.05);
  if (w < W * 0.3) return false;
  const d = canvas.getContext('2d').getImageData(x0, Math.round((r.y0 + r.y1) / 2 - h / 2), w, h).data; let dark = 0;
  for (let i = 0; i < w; i += tile) {
    const e = Math.min(w, i + tile), v = []; for (let y = 0; y < h; y++) for (let x = i; x < e; x++) v.push(d[(y * w + x) * 4]);
    const paper = v.sort((a, b) => a - b)[Math.floor(v.length * 0.8)];
    for (let x = i; x < e; x++) for (let y = 0; y < h; y++) if (d[(y * w + x) * 4] < paper * 0.8) { dark++; break; }
  }
  return dark < w * 0.03;
}
// 칸(주소·증상·조치) 안의 글자 줄 찾기: 잉크(주변 바탕보다 어두운 점)가 있는 가로줄 묶음 → 줄마다 글자가 있는 가로 범위와 띄어쓰기 자리
// 칸 테두리처럼 폭 전체가 어두운 줄은 뺌. W = 화면 폭
// split: 이만큼(화면 폭 비율) 넘게 비면 다른 덩어리. near: 가장 긴 덩어리 대신 이 가로 자리에 가장 가까운 덩어리
function inkLines(canvas, r, W, { split = 0.045, near = null, lean: maxLean = 8, few = false } = {}) {
  let slope = 0;
  const x0 = Math.max(0, Math.round(r.x0)), x1 = Math.min(canvas.width, Math.round(r.x1)), y0 = Math.max(0, Math.round(r.y0)), y1 = Math.min(canvas.height, Math.round(r.y1));
  const w = x1 - x0, h = y1 - y0; if (w < W * 0.02 || h < W * 0.015) return [];
  const d = canvas.getContext('2d').getImageData(x0, y0, w, h).data, med = a => [...a].sort((p, q) => p - q)[a.length >> 1];
  const xc = w / 2, g = (x, y) => { const yy = Math.round(y + (x - xc) * slope); return yy < 0 || yy >= h ? 255 : d[(yy * w + x) * 4]; };
  // 바탕 밝기: 가로로 여덟 토막, 세로로 줄 하나 높이마다 밝은 쪽 값 (한쪽만 밝거나 그늘진 화면)
  const bw = Math.max(8, Math.ceil(w / 8)), bh = Math.max(8, Math.round(W * 0.05)), nx = Math.ceil(w / bw), ny = Math.ceil(h / bh), bg = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const v = []; for (let y = j * bh; y < Math.min(h, (j + 1) * bh); y += 2) for (let x = i * bw; x < Math.min(w, (i + 1) * bw); x += 3) v.push(d[(y * w + x) * 4]); v.sort((a, b) => b - a); bg.push(v[Math.floor(v.length * 0.3)] || 255); }
  // 글자 진하기: 바탕보다 가장 어두운 3%의 어두운 정도 → 그 절반을 넘으면 잉크 (흐린 사진에서도 맞게)
  const rel = (x, y) => 1 - g(x, y) / bg[Math.min(ny - 1, Math.max(0, Math.floor(y / bh))) * nx + Math.min(nx - 1, Math.floor(x / bw))];
  const all = []; for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) all.push(rel(x, y)); all.sort((a, b) => b - a);
  let dark = all[Math.floor(all.length * 0.02)] || 0;
  // few: 넓은 칸에 짧은 글 한 줄뿐이면("점검33") 글자가 2%도 안 되어 빈칸처럼 보임 → 더 적은 점으로 다시 재되, 아주 진할 때만 글자로 봄
  if (few && dark < 0.12) { dark = all[Math.floor(all.length * 0.005)] || 0; if (dark < 0.3) return []; }
  if (dark < 0.12) return [];
  const th = Math.max(0.09, dark * 0.5);
  // 화면 끝의 검은 테두리가 걸쳐 있으면 그 세로줄은 뺌
  const wall = new Uint8Array(w); for (let x = 0; x < w; x++) if (x < W * 0.03 || x > w - W * 0.03) { let n = 0; for (let y = 0; y < h; y += 2) if (rel(x, y) > th) n++; if (n > h * 0.42) wall[x] = 1; }
  const ink = (x, y) => !wall[x] && rel(x, y) > th;
  // 남은 기울기: 글자 줄과 빈 줄의 차이가 가장 뚜렷해지는 각도 (긴 줄이 기울면 위아래가 잘려 통째로 깨짐)
  if (w > W * 0.25) {
    let best = -1, bs = 0;
    for (let k = -maxLean; k <= maxLean; k++) {
      const sl = k * 0.003, row = new Float32Array(h);
      for (let x = 0; x < w; x += 4) { const o = Math.round((x - xc) * sl); for (let y = 0; y < h; y++) { const yy = y + o; if (yy >= 0 && yy < h && 1 - d[(yy * w + x) * 4] / bg[Math.min(ny - 1, Math.floor(yy / bh)) * nx + Math.min(nx - 1, Math.floor(x / bw))] > th) row[y]++; } }
      let v = 0; for (let y = 1; y < h; y++) v += (row[y] - row[y - 1]) ** 2;
      v *= 1 - Math.abs(k) * 0.01; if (v > best) { best = v; bs = sl; }
    }
    slope = bs;
  }
  const out = []; let s = -1;
  for (let y = 0; y <= h; y++) {
    let n = 0; if (y < h) for (let x = 0; x < w; x++) if (ink(x, y)) n++;
    const on = n >= Math.max(3, W * 0.003) && n < w * 0.75;
    if (on && s < 0) s = y;
    if (!on && s >= 0) { const p = out[out.length - 1]; if (p && s - p.y1 < W * 0.005) p.y1 = y; else out.push({ y0: s, y1: y }); s = -1; }
  }
  for (let i = 0; i < out.length; i++) { // 위아래 글자가 닿아 붙은 두 줄 나누기
    const q = out[i]; if (q.y1 - q.y0 < W * 0.062) continue;
    let c = 0, m = Infinity; for (let y = Math.round(q.y0 + W * 0.032); y < Math.min(q.y0 + W * 0.056, q.y1 - W * 0.012); y++) { let n = 0; for (let x = 0; x < w; x++) if (ink(x, y)) n++; if (n < m) { m = n; c = y; } }
    if (c) out.splice(i, 1, { y0: q.y0, y1: c }, { y0: c, y1: q.y1 });
  }
  const res = [];
  for (const q of out) {
    if (q.y1 - q.y0 < W * 0.016 || q.y1 - q.y0 > W * 0.075) continue;
    const cols = []; for (let x = 0; x < w; x++) { let n = 0; for (let y = q.y0; y < q.y1; y++) if (ink(x, y)) n++; cols.push(n >= (q.y1 - q.y0) * 0.95 && (x < W * 0.012 || x > w - W * 0.012) ? 0 : n >= 2 ? 1 : 0); }
    const gs = []; for (let i = 0; i < w; i++) if (cols[i]) { const p = gs[gs.length - 1]; if (p && i - p[1] < W * split) p[1] = i; else gs.push([i, i]); }
    const off = g => Math.abs(x0 + (g[0] + g[1]) / 2 - near), main = [...gs].sort((a, b) => near != null ? off(a) - off(b) : (b[1] - b[0]) - (a[1] - a[0]))[0]; if (!main || main[1] - main[0] < W * 0.012) continue;
    const gaps = []; let from = -1;
    for (let x = main[0]; x <= main[1]; x++) { if (!cols[x]) { if (from < 0) from = x; } else { if (from >= 0) gaps.push({ x: x0 + (from + x) / 2, w: (x - from) / W }); from = -1; } }
    const lean = Math.abs(slope) * (main[1] - main[0]) / 2;
    const usual = gaps.length ? med(gaps.map(a => a.w)) : 0, m = ((main[0] + main[1]) / 2 - xc) * slope;
    res.push({ x0: x0 + main[0], x1: x0 + main[1], y0: y0 + q.y0 + m - lean, y1: y0 + q.y1 + m + lean, gaps: gaps.filter(a => a.w >= Math.max(0.0115, usual * 2.9)), all: gaps.map(a => Math.round(a.w * 1000)) });
  }
  return res;
}
// 접수 화면 오더내역 표의 줄마다 코드 4자리와 콜 구분을 읽음. 이 오더의 줄을 찾으면 그만 읽되, 접번이 의심스러우면(all) 나중에 고칠 수 있게 모두 읽음
// calls_one: 표가 끝까지 보이고 오더가 한 줄뿐임 (위쪽이 잘려 접번이 없는 사진에서도 그 줄을 믿을 수 있음)
async function tableCall(canvas, lines, rl, orderNo, { cut, hi, hk, all }) {
  if (!await getPP()) return null;
  const { W, L, top, end } = rl, code = orderNo?.slice(-4) || null;
  const starts = inkLines(canvas, { x0: L + W * 0.19, x1: L + W * 0.72, y0: top + W * 0.004, y1: Math.min(end, top + W * 0.6) }, W);
  const hint = t => lines.some(l => { const y = (l.bbox.y0 + l.bbox.y1) / 2; return y > t.y0 && y < t.y1 && l.text.replace(/\s/g, '').includes(code); });
  if (code) starts.sort((a, b) => hint(b) - hint(a)); // 예전 엔진이 코드를 본 줄부터 (정렬은 나머지 순서를 지킴)
  const calls = [];
  for (const t of starts.slice(0, 8)) {
    const q = { x0: t.x0 - 8, x1: Math.min(t.x1 + 8, t.x0 + W * 0.4), y0: t.y0 - 6, y1: t.y1 + 6 };
    const texts = (await ppRead(cut(q, 60 / (W * 0.034)), { inset: PAD }))?.texts || [], ring = () => circleMark(canvas, { ...q, x1: t.x1 + 8 }, hi, hk);
    const mine = code && callFromReads(texts, null, code), c = mine ? callFromReads(texts, ring(), code) : callFromReads(texts, null) && callFromReads(texts, ring());
    if (!c) continue;
    if (!calls.some(x => x.code === c.code)) calls.push(c);
    if (mine && !all) break;
  }
  return { calls, calls_one: calls.length === 1 && starts.length <= 8 && calls[0].hits > 1 && end < canvas.height - W * 0.02 && end < top + W * 0.55 };
}
// 문자 칸 첫 줄의 동그라미 표식(ⓟ, ⓟⓒ)을 모양으로 찾음. 글자로는 "(0)"·"6)"처럼 읽혀 자주 놓침 (2026.12.25)
// 코드 4자리 뒤에 오는 동그라미만 봄: 줄 맨 앞(ⓟ숨고, ⓝ내방)과 숨고 코드 뒤의 ⓢ는 위치가 달라 걸리지 않음
// 동그라미는 폭·높이가 화면 폭의 3%쯤(숫자는 1.4 × 2.3%)이고 테두리가 끊기지 않음. 하나면 P, 나란히 둘이면 PC, 없으면 null, 확실하지 않으면 '?'
function circleMark(canvas, r, src, k) {
  const W = canvas.width, S = W * k, ln = inkLines(canvas, r, W)[0]; if (!ln) return '?';
  const x0 = Math.max(0, Math.round((ln.x0 - W * 0.01) * k)), x1 = Math.min(src.width, Math.round((ln.x0 + W * 0.22) * k));
  const y0 = Math.max(0, Math.round((ln.y0 - W * 0.006) * k)), y1 = Math.min(src.height, Math.round((ln.y1 + W * 0.006) * k)), w = x1 - x0, h = y1 - y0;
  if (w < S * 0.1 || h < S * 0.02) return '?';
  const d = src.getContext('2d').getImageData(x0, y0, w, h).data, g = new Uint8Array(w * h); for (let i = 0; i < g.length; i++) g[i] = d[i * 4];
  const v = [...g].sort((a, b) => a - b), lo = v[Math.floor(v.length * 0.03)], bg = v[Math.floor(v.length * 0.7)], rings = [];
  for (const f of [0.5, 0.6, 0.7, 0.78, 0.85]) { // 테두리 선이 가늘고 연해서 기준을 바꿔 가며 봄
    const th = lo + (bg - lo) * f, id = new Int32Array(w * h); let n = 0;
    for (let i = 0; i < g.length; i++) {
      if (id[i] || g[i] > th) continue;
      const st = [i]; id[i] = ++n; let a = w, b = 0, c = h, e = 0;
      while (st.length) {
        const p = st.pop(), x = p % w, y = (p / w) | 0; if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > e) e = y;
        for (let Y = Math.max(0, y - 1); Y <= Math.min(h - 1, y + 1); Y++) for (let X = Math.max(0, x - 1); X <= Math.min(w - 1, x + 1); X++) { const q = Y * w + X; if (!id[q] && g[q] <= th) { id[q] = n; st.push(q); } }
      }
      const cw = (b - a + 1) / S, ch = (e - c + 1) / S; if (cw < 0.026 || cw > 0.034 || ch < 0.026 || ch > 0.034) continue;
      let hit = 0; // 24방향 가운데 테두리가 있는 방향 수
      for (let t = 0; t < 24; t++) for (let q = 0.84; q <= 1.01; q += 0.04) if (id[Math.round((c + e) / 2 + Math.sin(t * Math.PI / 12) * (e - c) / 2 * q) * w + Math.round((a + b) / 2 + Math.cos(t * Math.PI / 12) * (b - a) / 2 * q)] === n) { hit++; break; }
      const at = (x0 + a) / S - ln.x0 / W; if (hit >= 22 && !rings.some(q => Math.abs(q.at - at) < 0.008)) rings.push({ at, b, c, e });
    }
  }
  rings.sort((p, q) => p.at - q.at);
  const [one, two] = rings; if (!one) return null; if (one.at < 0.05 || one.at > 0.13) return '?';
  if (two) return rings.length === 2 && two.at - one.at < 0.045 ? 'PC' : '?';
  // 바로 옆 글자도 동그라미만큼 높으면(숫자는 더 낮음) 테두리가 끊겨 못 찾은 두 번째 동그라미
  const th = lo + (bg - lo) * 0.78, H = one.e - one.c, mid = one.b + S * 0.018, band = [0, 0];
  for (let x = Math.round(mid - S * 0.005); x <= Math.min(w - 1, mid + S * 0.005); x++) for (let q = -0.03; q <= 0.07; q += 0.02) {
    const up = Math.round(one.c + H * q), dn = Math.round(one.e - H * q);
    if (up >= 0 && g[up * w + x] <= th) band[0]++;
    if (dn < h && g[dn * w + x] <= th) band[1]++;
  }
  return Math.min(...band) >= S * 0.005 ? 'PC' : 'P';
}
// 정산 금액 칸: 오더마다 매출·부가세·자재 세 줄. 업무폰 글꼴은 숫자 폭이 모두 같아 줄의 폭만으로 자릿수를 알 수 있음
// (폭 1300 화면: ₩0 41 · ₩3,000 117 · ₩30,000 138 · ₩300,000 160 · ₩1,150,000 193). ₩를 1로 읽는 문제(220,000 → 1,220,000)를 여기서 잡음 (2026.12.25)
async function moneyByWidth(canvas, rows, lay, digits) {
  if (!rows.length) return null;
  // 화면 끝이 사진 밖으로 나가 펴지 못한 사진은 화면 폭을 글자 높이로 짐작
  const flat = !!canvas.fullWidth, W = flat ? canvas.width : Math.min(canvas.width, lay.lineH * 35), k = W / 1300, NEED = { 1: 41, 4: 117, 5: 138.5, 6: 160.5, 7: 193 };
  const first = rows[0].band, last = rows[rows.length - 1].band;
  const ls = inkLines(canvas, { x0: lay.amt.x0 - (flat ? 14 : 45) * k, x1: lay.amt.x1, y0: first.y0 - lay.lineH * 0.6, y1: Math.min(lay.amt.y1, last.y1 + lay.lineH * 2.5) }, W, { split: 0.02, near: (lay.amt.x0 + lay.amt.x1) / 2 }).filter(l => l.y1 - l.y0 < W * 0.045);
  if (ls.length < 3) return null;
  const y = l => (l.y0 + l.y1) / 2, gaps = ls.slice(1).map((l, i) => y(l) - y(ls[i])).sort((a, b) => a - b), step = gaps[Math.floor(gaps.length * 0.3)];
  const groups = []; for (const l of ls) { const g = groups[groups.length - 1]; if (g && y(l) - y(g[g.length - 1]) < step * 1.11) g.push(l); else groups.push([l]); }
  // 금액은 칸 가운데로 맞춰져 있음 → 가운데 자리(여러 줄의 가운데 값)에서 가까운 쪽 끝까지의 두 배가 진짜 폭 (조치 칸 끝 글자나 얼룩이 붙은 줄도 맞게)
  const mid = [...ls].map(l => (l.x0 + l.x1) / 2).sort((a, b) => a - b)[ls.length >> 1];
  // (처리실적 화면은 오른쪽 맞춤이라 해당 없음 → 줄마다 가운데가 더 고른지 오른쪽 끝이 더 고른지로 가림)
  const spread = f => { const v = ls.map(f).sort((a, b) => a - b); return v[Math.floor(v.length * 0.8)] - v[Math.floor(v.length * 0.2)]; };
  if (spread(l => (l.x0 + l.x1) / 2) < spread(l => l.x1)) for (const l of ls) { const h = Math.min(l.x1 - mid, mid - l.x0); if (h > 12 * k && l.x1 - l.x0 - 2 * h > 7 * k) { l.x0 = mid - h; l.x1 = mid + h; } }
  // 표마다 조금 다른 배율은 ₩0이 아닌 줄들의 폭으로 맞춤
  const size = (l, z) => { const w = (l.x1 - l.x0) / k / z; let best = null; for (const [n, v] of Object.entries(NEED)) if (!best || Math.abs(w - v) < Math.abs(w - NEED[best])) best = n; return Math.abs(w - NEED[best]) < 8 ? +best : null; };
  const zs = ls.map(l => { const n = size(l, 1); return n && n > 1 ? (l.x1 - l.x0) / k / NEED[n] : null; }).filter(Boolean).sort((a, b) => a - b), z = zs[zs.length >> 1] || 1;
  const trip = groups.flatMap(q => q.length % 3 ? q.slice(2).map((_, j) => q.slice(j, j + 3)) : q.filter((_, j) => j % 3 === 0).map((_, j) => q.slice(j * 3, j * 3 + 3))).filter(q => q.every(l => size(l, z)));
  const of = trip.length === rows.length && trip.every((t, i) => !i || y(t[0]) > y(trip[i - 1][2])) ? trip : rows.map(r => { const c = (r.band.y0 + r.band.y1) / 2, g = [...trip].sort((a, b) => Math.abs(y(a[1]) - c) - Math.abs(y(b[1]) - c))[0]; return g && Math.abs(y(g[1]) - c) < step * 0.9 ? g : null; });
  if (window.__ml) window.__ml.push({ step, z, of: of.map((g, i) => [rows[i].order_no, g && g.map(l => [Math.round(l.x1 - l.x0), size(l, z)])]) });
  const count = i => { const g = of[i], n = g?.map(l => size(l, z)); return n && n.every(Boolean) ? n : null; };
  const read = async i => {
    const v = [];
    for (const l of of[i]) {
      const n = size(l, z); if (n === 1) { v.push(0); continue; }
      const q = { x0: l.x0 + 20.5 * k * z, x1: l.x1 + 8 * k, y0: l.y0 - 8 * k, y1: l.y1 + 8 * k }, seen = [];
      let ok = null;
      for (const t of [44, 36, 56, 48]) {
        const s = (await digits(q, t, '0123456789,', W)).replace(/,/g, '');
        if (s.length !== n || s[0] === '0') continue;
        if (seen.includes(s)) { ok = Number(s); break; }
        seen.push(s);
      }
      if (window.__ml) window.__ml.push([rows[i].order_no, n, ok, seen]);
      if (ok == null) { if (!seen.length) return null; ok = Number(seen[0]); }
      v.push(ok);
    }
    const [s, t, m] = v;
    return Math.abs(t - Math.round(s / 10)) <= 1 && (s + t) % 500 === 0 && m <= s && m % 1000 === 0 ? { sales: s, vat: t, material: m } : null;
  };
  return { count, read };
}
// 확신이 없는 정산 줄을 새 모델로 확인: 문자 칸 첫 줄(코드·콜 구분), 금액 세 줄, 결제. 조금씩 다르게 읽은 셋이 모두 같을 때만 씀 (2026.12.26)
async function ppRows(canvas, rows, lay, cut, sums, ring) {
  if (!await getPP()) return;
  const W = canvas.width, pad = W * 0.007, edge = Math.min(lay.pay.x1, W * 0.985); // 화면 끝의 검은 테두리가 걸치면 연한 글자를 못 찾음
  const read = async l => ppRead(cut({ x0: Math.max(0, l.x0 - pad), x1: Math.min(W, l.x1 + pad), y0: Math.max(0, l.y0 - pad), y1: Math.min(canvas.height, l.y1 + pad) }, 60 / (W * 0.034)), { inset: PAD }).catch(() => null);
  const same = (r, f) => { const v = (r?.texts || []).map(f); return v.length && v[0] != null && v.every(x => x === v[0]) ? v[0] : null; };
  for (const [i, r] of rows.entries()) {
    const has = re => r.flags.some(f => re.test(f)), drop = re => { r.flags = r.flags.filter(f => !re.test(f)); };
    const y = { y0: Math.max(0, r.band.y0), y1: Math.min(canvas.height, r.band.y1) };
    // 문자 칸 첫 줄: 코드 뒤 표식(ⓟ·ⓟⓒ·ⓢ)과 코드 4자리. 고친 값은 노란 칸으로 남김
    if (r.call_type === 'P' || (r.call_type !== 'N' && has(/콜 구분/)) || has(/접번/)) {
      const l = inkLines(canvas, { x0: lay.code.x0, x1: lay.msg.x1, ...y }, W)[0], texts = (l && await read(l))?.texts || [], got = texts.map(t => t.replace(/\s/g, '').match(/^(?:\d[_.,\-])?(\d{4})(\D{0,2})\d{2}[:.]\d{2}/));
      const mark = m => { const c = m?.[2] || ''; return /^(?:[p④①Ø@®][③⑤⑧s]|[③⑤⑧s][p④①Ø@®])$/i.test(c) ? 'PS' : /^(?:p[c©ⓒ]|[©ⓒ])$/i.test(c) ? 'PC' : /^[p④@®]$/i.test(c) ? 'P' : /^[③⑤⑧s]$/i.test(c) ? 'S' : ''; }; // ⓢ만 있으면 S콜(일반 단가), ⓟⓢ는 S콜이 P콜로 바뀐 것이라 P콜 (사용자 2026.12.27). 모델 글자표에 ⓢ가 없어 ⑤·③으로 읽음
      const n = k => got.filter(m => m && mark(m) === k && (has(/접번/) || r.order_no?.endsWith(m[1]))).length, ask = () => { if (!has(/콜 구분/)) r.flags.push('콜 구분 확인'); };
      const isS = n('S') && !n('P') && !n('PC') && !texts.some(t => /^\W*(?:\d[\W_])?\d{4}.?[p①Ø]/i.test(t.replace(/\s/g, ''))); // 시각까지 못 읽은 것에도 ⓟ 자국이 없을 때만
      // ⓢ를 셋 다 ⓟ 없는 "ⓒ" 하나로 읽기도 함(ⓟⓒ에서 ⓟ가 빠진 것과 글자로는 구분이 안 됨) → 앞 엔진이 "5)"로 읽었고 동그라미도 하나뿐이면 ⓢ. 노란 칸은 남김 (2026.12.31)
      const loneC = r.s_like && got.length >= 3 && got.every(m => m && /^[©ⓒc]$/i.test(m[2]) && r.order_no?.endsWith(m[1])) && ring(r) === 'P';
      if (r.call_type !== 'N' && loneC) { r.call_type = null; r.not_call = 'S'; r.lone_c = true; ask(); }
      else if (n('PS') && !n('PC')) { if (r.call_type !== 'N') { r.call_type = 'P'; ask(); } }
      else if (r.call_type === 'P' && got.length && n('PC') === got.length) { r.call_type = 'PC'; ask(); }
      // ⓟ가 ③·⑤로 읽힌 적은 없고(시험 30줄) ⓢ는 셋 중 하나만 ⑤로 읽히기도 함 → P가 하나도 없으면 한 번만 나와도 ⓢ로 봄 (2026.12.27)
      // (앞 단계는 ⓢ를 "<5)"로 읽어 PC콜로 보기도 함. 진짜 ⓟⓢ면 아래 circleMark가 동그라미 둘을 찾아 P콜로 되돌림)
      else if (/^PC?$/.test(r.call_type) && isS) { r.call_type = null; r.not_call = 'S'; ask(); }
      // 동그라미는 있는데 새 엔진이 글자를 한 번도 못 읽음: ⓟ 30줄에서는 없던 일이라 ⓞ(O콜, 일반 단가)일 수 있음 → P로 두되 노란 칸
      else if (r.call_type === 'P' && got.some(Boolean) && got.every(m => !m || !m[2])) ask();
      else if (!r.call_type && has(/콜 구분/) && (n('S') >= 2 || isS)) r.not_call = isS ? 'S' : true;
      else if (!r.call_type && has(/콜 구분/) && n('P') >= 2 && !n('S') && !n('PC')) r.maybe_p = true;
      // 표식이 없는 줄: 셋 다 코드 뒤에 바로 시각(또는 똑같은 숫자 하나: "0766 6 00:00")으로 읽었고, 앞 엔진도 괄호 자국을 못 봄.
      // 아래 circleMark도 동그라미를 못 찾으면 '콜 구분 확인'을 지움 (ⓟ·ⓟⓒ·ⓢ 줄은 흐리게 한 사진까지 셋 다 이렇게 읽힌 적이 없음, 2026.12.27)
      if (!r.call_type && !r.not_call && !r.maybe_p && !r.mark_like && !has(/접번/) && r.order_no && texts.length >= 3) {
        const m = texts.map(t => t.replace(/\s/g, '').match(/^(?:\d[_.,\-]?)?(\d{4})([267]?)[0-2]\d[:.][0-5]\d/));
        r.no_mark = m.every(x => x && r.order_no.endsWith(x[1]) && x[2] === m[0][2]);
      }
      // 접번 칸이 금 간 액정에 가려진 줄: 셋 다 같게 읽은 코드 + 표의 다른 접번들
      if (has(/접번/) && got.length && got.every(m => m && m[1] === got[0][1]) && !r.order_no?.endsWith(got[0][1])) {
        const near = rows.filter(q => q.order_no && !q.flags.some(f => /접번/.test(f))).map(q => Number(q.order_no)).sort((a, b) => a - b), m = near[near.length >> 1];
        const no = near.length >= 3 && [-10000, 0, 10000].map(d => Math.floor(m / 10000) * 10000 + d + Number(got[0][1])).sort((a, b) => Math.abs(a - m) - Math.abs(b - m))[0];
        if (no && Math.abs(no - m) <= 3000 && !rows.some(q => Number(q.order_no) === no)) r.order_no = String(no);
      }
    }
    // 주소 끝 "42♡고"가 "420<2고"로 읽힌 줄: 마지막 글줄을 다시 읽어 셋 다 그 자리가 0이 아니면 0을 뺌 (새 모델은 ♡를 "2"로 읽거나 빠뜨림)
    if (r.heart0 && /\d0$/.test(r.address || '')) {
      const l = inkLines(canvas, { x0: lay.code.x0, x1: lay.msg.x1, ...y }, W).at(-1), n = r.address.match(/(\d+)0$/)[1], got = ((l && await read(l))?.texts || []).map(t => t.replace(/\s/g, '').replace(/[oO]/g, '0'));
      if (got.length >= 3 && got.every(t => t.startsWith(n) && t[n.length] !== '0')) r.address = r.addr_raw = r.address.slice(0, -1);
    }
    // 금액: 쉼표 자리까지 맞는 세 줄이고 부가세가 매출의 10%일 때만
    if (has(/금액|자재|보정/) || !sums?.count(i)) {
      const ls = inkLines(canvas, { x0: lay.amt.x0 - W * 0.01, x1: lay.amt.x1, ...y }, W, { split: 0.02, near: (lay.amt.x0 + lay.amt.x1) / 2 });
      if (ls.length === 3) {
        const v = []; for (const l of ls) v.push(same(await read(l), t => { const m = t.replace(/\s/g, '').match(/^\D{0,2}(\d{1,3}(?:,\d{3})*)$/); return m ? Number(m[1].replace(/,/g, '')) : null; }));
        const [s, t, m] = v, n = sums?.count(i); // n: 글자 폭으로 센 자릿수
        if (v.every(x => x != null) && s > 0 && Math.abs(t - Math.round(s / 10)) <= 1 && (s + t) % 500 === 0 && s + t >= 1000 && s + t <= 20000000 && m <= s && m % 1000 === 0 && (!n || v.every((x, k) => String(x).length === n[k]))) {
          const eq = r.sales === s && r.vat === t && r.material === m, sure = eq || !!n;
          Object.assign(r, { sales: s, vat: t, material: m, amount: s + t });
          if (sure) drop(/금액|자재|보정/); else if (!has(/금액/)) r.flags.push('금액 확인'); // 먼저 읽은 값과 다르고 자릿수로도 확인 못 하면 노란 칸
        }
      }
    }
    // 결제 (처리실적에서 옆의 '리셋' 단추까지 한 줄로 잡힌 것도 받음)
    if (!r.pay_method && !lay.payHidden) {
      const seen = []; for (const l of inkLines(canvas, { x0: lay.pay.x0, x1: edge, ...y }, W)) { const v = same(await read(l), t => (t.replace(/\s/g, '').replace(/^동장(?=리셋$)/, '통장').match(/^(카드|통장|현금|미수)(?:리셋)?$/) || [])[1] ?? null); if (v) seen.push(v); }
      if (seen.length === 1) { r.pay_method = seen[0]; drop(/결제/); }
    }
  }
}
// 칸 하나를 줄마다 읽음 → [{ text, unsure }]
async function readCell(canvas, r, W, cut, worker, tag = '') {
  if (window.__cells) window.__cells.push({ tag });
  const H = W * 0.034, pad = Math.round(W * 0.007), out = [];
  const ls = inkLines(canvas, r, W, { few: tag.startsWith('act ') }), read = await Promise.all(ls.map(l => {
    const q = { x0: Math.max(0, l.x0 - pad), x1: Math.min(canvas.width, l.x1 + pad), y0: Math.max(0, l.y0 - pad), y1: Math.min(canvas.height, l.y1 + pad) };
    return readRemarkLine(q, H, cut, worker, l.gaps.map(a => (a.x - q.x0) / H), false, tag === 'address');
  }));
  for (const [i, l] of ls.entries()) {
    const v = read[i];
    if (v.text && /[가-힣A-Za-z0-9]/.test(v.text)) out.push({ ...v, y: (l.y0 + l.y1) / 2, x0: l.x0, x1: l.x1, h: l.y1 - l.y0, all: l.all });
  }
  return out;
}

// 비고 한 줄: 한글 엔진(한글·숫자)과 영어 엔진(cpu, d4/8g, m.2)이 읽은 것을 글자 위치로 맞춰 합침
// 세 번 읽은 것이 똑같고 한글·가격뿐이면(윈오 19.8) 더 읽지 않음. 숫자 덩어리(88)는 영어(8g)일 수 있어 영어 엔진으로 확인
async function readRemarkLine(r, H, cut, worker, gaps, jamo = false, near = false) {
  const read = async (w, targets) => {
    return Promise.all(targets.map(async target => {
      const sc = target / H, { data } = await w.read(P('7'), cut(r, sc), { blocks: true });
      // 글자 순서는 엔진이 준 그대로 (위치로 다시 줄 세우면 '600파워'가 '60파0워'로 뒤집힘)
      return ((data.blocks || []).flatMap(b => b.paragraphs || []).flatMap(p => p.lines || []).flatMap(l => l.words || []).flatMap(x => x.symbols || [])
        .map(s => ({ t: s.text, x0: (s.bbox.x0 - PAD) / sc / H, x1: (s.bbox.x1 - PAD) / sc / H }))); // 글자 높이를 1로 본 가로 위치
    }));
  };
  const w = (r.x1 - r.x0) / H, pad = 0.007 / 0.034, str = k => k.map(s => s.t).join('').replace(/\s/g, '').replace(/^[|ㅣ'"`‘’:;,.!]+|[|ㅣ'"`‘’;,.]+$/g, '');
  // 새 모델(PaddleOCR)이 처음 두 번 읽은 것과 똑같으면 거기서 끝 (서로 다른 엔진이 같은 글자를 틀리는 일은 거의 없음)
  const [pp, kor] = await Promise.all([ppRead(cut(r, 60 / H), { inset: PAD, near }).catch(() => null), read(worker, [34, 42])]);
  const semi = !!pp?.texts?.length && pp.texts.every(t => /[가-힣0-9];$/.test(t)); // 줄 끝의 ;는 합칠 때 지워지므로 따로 알림 (비고에만 씀)
  if (pp && str(kor[0]) && str(kor[0]) === str(kor[1]) && ppAgrees(str(kor[0]), pp)) {
    const v = mergeLine(kor, [], w, gaps, pad, jamo);
    if (ppAgrees(v.text, pp)) return { ...ppMerge(v, pp, alignTo, gaps.map(g => g / w)), pp: true, semi, ...(near && { read: pp }) };
  }
  kor.push(...await read(worker, [52]));
  const one = str(kor[0]), same = one && kor.every(k => str(k) === one);
  if (!same) { const best = await getBestWorker().catch(() => null); if (best) kor.push(...await read(best, [36, 46])); }
  let v = mergeLine(kor, [], w, gaps, pad, jamo), eng = [];
  if (!(same && /^[가-힣\/,]*(\d{1,3}\.\d)?[가-힣\/,]*$/.test(one))) {
    const ew = await getEngWorker().catch(() => null);
    if (ew) {
      eng = await read(ew, [34, 42, 52]); const u = mergeLine(kor, eng, w, gaps, pad, jamo);
      if (u.text !== v.text || u.unsure) { eng.push(...await read(ew, [38, 47])); v = mergeLine(kor, eng, w, gaps, pad, jamo); } else v = u;
    }
  }
  v = { ...ppMerge(v, pp, alignTo, gaps.map(g => g / w)), pp: !!pp?.best, semi, ...(near && { read: pp }) };
  if (window.__cells) window.__cells.push({ kor, eng, w, gaps, pad });
  if (window.__remarkReads) window.__remarkReads.push([...kor.map(k => ['kor', str(k)]), ...eng.map(k => ['eng', str(k)]), ['=>', v.text, v.unsure]]);
  return v;
}
let engWorkerPromise = null;
function getEngWorker() {
  return engWorkerPromise ||= getWorker().then(() => makeWorker('eng', 'eng', 1, { workerPath: CORE + 'worker.min.js', corePath: FLOAT, langPath: BASE + 'lang', workerBlobURL: false, gzip: true })).catch(err => { engWorkerPromise = null; short = true; throw err; });
}

// 글자 읽는 일꾼을 모두 끝내 메모리를 돌려줌 (다음에 읽을 때 다시 만듦). 읽는 중에 부르지 말 것
export function closeOcr() {
  const all = [workerPromise, bestWorkerPromise, latinWorkerPromise, engWorkerPromise];
  bestReady = false; workerPromise = bestWorkerPromise = latinWorkerPromise = engWorkerPromise = null;
  for (const p of all) p?.then(w => w.terminate()).catch(() => {});
}

// 읽은 결과가 얼마나 채워졌는지 (다시 읽을지, 어느 쪽을 쓸지 판단용)
function score(r) {
  if (!r) return 0;
  // 정산 표: 접번·금액이 다 맞는 줄이 많고, 못 읽은 줄(missing)이 적을수록 좋음
  if (r.screen_type === 'sms') return 1 + r.rows.length;
  if (r.screen_type === 'settlement') return (r.rows || []).filter(x => x.order_no && x.amount != null).length * 2 + 1 - (r.missing || 0) * 2;
  const keys = { order: ['order_no', 'address', 'phone_last4', 'symptom'], complete: ['order_no', 'action'],
                 payment: ['order_no', 'amount'] }[r.screen_type] || [];
  return (r.screen_type === 'unknown' ? 0 : 1) + keys.filter(k => r[k] != null && r[k] !== '').length;
}
function isFull(r) {
  if (!r || r.screen_type === 'unknown') return false;
  if (r.screen_type === 'sms') return true;
  if (r.screen_type === 'settlement') {
    const rows = r.rows || [];
    return rows.length > 0 && !r.missing && rows.filter(x => x.order_no && x.amount != null).length >= rows.length * 0.8;
  }
  return score(r) + (r.symptom_blank && !r.symptom ? 1 : 0) >= { order: 5, complete: 3, payment: 3 }[r.screen_type];
}

// 두 번 읽은 결과 합치기: 더 많이 채운 쪽을 기준으로, 빈 칸은 다른 쪽 값으로 채움
// (예: 1차는 금액만, 2차는 전화·증상만 읽은 경우 둘 다 살림)
// 정산 표: 여러 번 읽은 결과를 접번으로 맞춰서, 한쪽에서 못 읽은 칸을 다른 쪽의 (확인 표시 없는) 값으로 채움
const SETTLE_FLAG = { amount: '금액 확인', material: '자재 확인', pay_method: '결제 확인', visit_date: '방문일 확인' };
function combineSettlement(main, other) {
  const rows = main.rows.map(r => ({ ...r, flags: [...(r.flags || [])] }));
  const have = new Set(rows.map(r => r.order_no).filter(Boolean));
  for (const r of rows) {
    const o = r.order_no && other.rows.find(x => x.order_no === r.order_no);
    if (!o) continue;
    for (const [k, flag] of Object.entries(SETTLE_FLAG)) {
      if (r[k] == null && o[k] != null && !(o.flags || []).includes(flag)) {
        r[k] = o[k]; r.flags = r.flags.filter(f => f !== flag);
        if (k === 'amount') { r.sales = o.sales; r.vat = o.vat; } // 처리금액을 저쪽에서 가져오면 그 매출·부가세도 같이
      }
    }
    if (!r.address && o.address) r.address = o.address; // 주소는 더 길게 읽힌 쪽이 아니라 못 읽은 쪽만 채움
    if (!r.action && o.action) { r.action = o.action; r.action_odd = actionLooksOdd(o.action); }
    const odd = '콜 구분 확인', ask = () => { if (!r.flags.includes(odd)) r.flags.push(odd); };
    if (o.call_type && r.call_plain) { r.call_plain = false; ask(); } // 한쪽은 ⓢ, 한쪽은 콜 → 어느 쪽도 믿지 않음
    else if (!r.call_type && (o.call_type || o.call_plain)) { // 저쪽 값을 가져오면 저쪽의 확인 표시도 같이
      if (o.call_type) r.call_type = o.call_type; else r.call_plain = true;
      if ((o.flags || []).includes(odd)) ask();
    }
    // 두 번 읽은 금액이 서로 다르면 어느 쪽도 믿지 않음 → 표시해서 체크를 끔(검수 2026.12.15: 42,000 / 1,742,000)
    // 매출·부가세는 부가세 = 매출의 10%가 맞는 쌍끼리만 비교 (한쪽이 규칙에 안 맞으면 그쪽이 잘못 읽은 것)
    const fits = x => x.sales != null && x.vat != null && Math.abs(x.vat - Math.round(x.sales / 10)) <= 1;
    if (fits(r) && fits(o) && (r.sales !== o.sales || r.vat !== o.vat))
      r.flags.push(`금액 확인 (다시 읽으면 매출 ${o.sales.toLocaleString()} / 부가 ${o.vat.toLocaleString()})`);
    if (r.material != null && o.material != null && r.material !== o.material && !(o.flags || []).includes('자재 확인'))
      r.flags.push(`자재 확인 (다시 읽으면 ${o.material.toLocaleString()})`);
  }
  // 이쪽에서 접번을 못 읽은 줄: 저쪽에 방문일·처리금액이 같은 줄이 딱 하나 있으면 그 접번을 씀
  for (const r of rows) {
    if (r.order_no || !r.visit_date || r.amount == null) continue;
    const c = other.rows.filter(o => o.order_no && !have.has(o.order_no) && o.visit_date === r.visit_date && o.amount === r.amount);
    if (c.length === 1) { r.order_no = c[0].order_no; have.add(r.order_no); r.flags = r.flags.filter(f => f !== '접번 확인'); }
  }
  // 이쪽이 줄 수가 더 적을 때만(줄을 빠뜨린 경우) 저쪽에만 있는 줄을 더함
  if (rows.length < other.rows.length)
    for (const o of other.rows) if (o.order_no && !have.has(o.order_no)) { rows.push({ ...o }); have.add(o.order_no); }
  const marks = joinMarks(main.marks, other.marks);
  return { ...main, marks, today: isTodayScreen(marks, rows), rows, pay_hidden: rows.every(r => !r.pay_method), missing: Math.max(0, Math.min(main.missing || 0, other.missing || 0)),
           diag: [main.diag, other.diag].filter(Boolean).join(' / ') };
}

function combine(a, b) {
  const [main, other] = score(b) > score(a) ? [b, a] : [a, b];
  return fillFrom(main, other);
}
// 합친 값 r에서 의심스러운 자리: 같은 값을 읽은 쪽이 짚은 자리 + 값이 서로 다른 자리. 한쪽이라도 자리를 모르면 blind
function spotsOf(r, ...all) {
  const o = {};
  for (const k of ['order_no', 'phone_last4']) {
    const v = r[k], same = all.filter(x => v && x[k] === v).map(x => x.doubt_at?.[k] ?? ((x.unsure || []).includes(k) ? { at: [], blind: true } : null)).filter(Boolean), d = all.map(x => x[k]).filter(x => x && x !== v);
    if (!v) continue;
    const at = [...new Set([...same.flatMap(x => x.at), ...diffAt(v, d)])].sort();
    o[k] = { of: v, at, blind: !at.length || same.some(x => x.blind) || !d.every(x => near(v, x)) };
  }
  return o;
}
// main을 기준으로 빈 칸만 other로 채움 (main이 바뀌지 않음)
function fillFrom(main, other) {
  if (main.screen_type === 'settlement' && other.screen_type === 'settlement') return combineSettlement(main, other);
  if (main.screen_type === 'settlement' || main.screen_type !== other.screen_type) return main;
  if (main.order_no && other.order_no && main.order_no !== other.order_no) {
    const rank = r => (r.sure?.has('order_no') ? 2 : r.lean?.has('order_no') ? 1 : 0), a = rank(main), b = rank(other);
    if (b > a) { const r = fillFrom(other, { ...main, order_no: null }); return b === 2 ? r : { ...r, doubt_at: { ...r.doubt_at, order_no: spotsOf(other, other, main).order_no } }; }
    // 한쪽만 확인된 값이 아니면 어느 쪽이 맞는지 모름
    return a === 2 && b < 2 ? main : { ...main, sure: new Set([...(main.sure || [])].filter(k => k !== 'order_no')), unsure: [...new Set([...(main.unsure || []), 'order_no'])], doubt_at: spotsOf(main, main, other) };
  }
  const out = { ...main, unsure: [...(main.unsure || [])] };
  if (main.phone_last4 && other.phone_last4 && main.phone_last4 !== other.phone_last4 && !main.sure?.has('phone_last4') && !other.sure?.has('phone_last4')) out.unsure.push('phone_last4');
  for (const k of ['order_no', 'address', 'phone_last4', 'symptom', 'remark', 'action', 'visit_date', 'amount']) {
    if (out[k] == null || out[k] === '') {
      out[k] = other[k] ?? out[k];
      if ((other.unsure || []).includes(k)) out.unsure.push(k);
    }
  }
  // 두 번 다 같은 번호이고, 새 모델과 예전 엔진이 각각 그렇게 읽은 적이 있으면 확인된 값 (새 모델이 두 번 같게 읽은 것은 확인이 아님)
  out.own = {}; for (const k of ['order_no', 'phone_last4']) out.own[k] = [...(main.own?.[k] || []), ...(other.own?.[k] || [])];
  const pp = out.pp = main.pp || other.pp || null;
  for (const [k, v] of [['order_no', pp?.no_sure && pp.order_no], ['phone_last4', pp?.phone_sure && pp.phone]]) {
    if (v && main[k] === v && other[k] === v && out.own[k].includes(v) && !weakAt(k === 'order_no' ? pp.no_digits : pp.phone_digits, () => true).length) out.unsure = out.unsure.filter(x => x !== k);
  }
  // 새 모델까지 확인한 칸은 어느 쪽에서 읽었든 그 값을 씀
  out.sure = new Set(main.sure || []); out.lean = new Set([...(main.lean || []), ...(other.lean || [])]);
  for (const k of other.sure || []) if (!out.sure.has(k) && other[k]) {
    if (k === 'address' && out.address && out.address !== other.address) out.address_alt = other.address_alt || out.address;
    const longer = k === 'address' && (out[k] || '').replace(/\s/g, '').length > other[k].replace(/\s/g, '').length + 2 && out[k].replace(/\s/g, '').startsWith(other[k].replace(/\s/g, '')); // 다른 쪽이 동·호까지 더 읽었음
    if (longer) { out.unsure.push(k); continue; }
    out[k] = other[k]; out.sure.add(k); out.unsure = out.unsure.filter(x => x !== k); if ((other.unsure || []).includes(k)) out.unsure.push(k);
  }
  if (other.phone_last4 && out.phone_last4 !== other.phone_last4 && other.lean?.has('phone_last4') && !out.sure.has('phone_last4') && !main.lean?.has('phone_last4')) { out.phone_last4 = other.phone_last4; out.unsure.push('phone_last4'); }
  if (main.phone_last4 && other.phone_last4 && main.phone_last4 !== other.phone_last4 && main.sure?.has('phone_last4') && other.sure?.has('phone_last4')) { out.sure.delete('phone_last4'); out.unsure.push('phone_last4'); }
  out.doubt_at = spotsOf(out, main, other);
  if (other.remark_tab) out.remark_tab = true;
  if ((main.remark_blank || other.remark_blank) && !out.remark) { out.remark_tab = false; out.remark_blank = true; }
  if (other.done_tab) out.done_tab = true;
  out.calls = mergeCalls(main.calls, other.calls); out.calls_one = !!(main.calls_one || other.calls_one); applyCall(out); // 콜 구분은 합친 접번의 줄에서
  if (!out.address_alt && other.address && other.address !== out.address) out.address_alt = other.address;
  out.address_near = [main, other].map(r => r.address_near).find(n => n?.of === out.address) || null;
  return out;
}

// 펴낸 화면의 큰 판 폭. 기본 카메라 사진에서 업무폰 화면은 보통 1900px 안팎
const HI_W = 1950;
function shrink(src, w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = Math.round(src.height * w / src.width);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  c.fullWidth = src.fullWidth;
  return c;
}

// 명암 고르기: 화면이 어둡거나 한쪽만 밝거나 글자가 흐릴 때, 주변 바탕보다 얼마나 어두운지만 남겨 글자를 또렷하게 (흑백 캔버스)
// inkMin: 글자 진하기의 이 비율보다 연한 것(긁힘·먼지·물결 무늬)은 바탕으로 지움
function evened(src, inkMin = 0) {
  const w = src.width, h = src.height, k = 32;
  const small = document.createElement('canvas'); small.width = Math.max(2, Math.round(w / k)); small.height = Math.max(2, Math.round(h / k));
  const sx = small.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(src, 0, 0, small.width, small.height);
  const big = document.createElement('canvas'); big.width = w; big.height = h;
  const bx = big.getContext('2d', { willReadFrequently: true }); bx.imageSmoothingQuality = 'high'; bx.drawImage(small, 0, 0, w, h);
  const bg = bx.getImageData(0, 0, w, h).data;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(src, 0, 0);
  const img = cx.getImageData(0, 0, w, h), d = img.data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const v = Math.max(0, Math.min(255, Math.round(255 * (1 - d[i] / Math.max(24, bg[i]))))); hist[v]++; d[i + 3] = v; }
  // 글자(가장 어두운 2%)가 새까맣게 되도록 늘림
  let acc = 0, top = 255; const cut = d.length / 4 * 0.02;
  while (top > 24 && (acc += hist[top]) < cut) top--;
  for (let i = 0; i < d.length; i += 4) { const v = 255 - Math.max(0, Math.min(1, d[i + 3] / top) - inkMin) / (1 - inkMin) * 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
  cx.putImageData(img, 0, 0);
  c.fullWidth = src.fullWidth;
  return c;
}

// y0 아래에서 화면 폭 거의 전체가 어두운 가로 띠의 위쪽 끝. 없으면 null
function darkBand(canvas, y0, h, bottom = false) { // bottom: 띠의 위쪽 끝 대신 아래쪽 끝
  const w = canvas.width, H = canvas.height, d = canvas.getContext('2d').getImageData(0, 0, w, H).data, line = [];
  for (let y = 0; y < H; y++) { const v = []; for (let x = Math.round(w * 0.05); x < w * 0.95; x += 9) v.push(d[(y * w + x) * 4]); v.sort((a, b) => a - b); line.push(v[Math.floor(v.length * 0.85)]); }
  const paper = [...line].sort((a, b) => a - b)[H >> 1];
  for (let y = Math.round(y0); y < H; y++) {
    if (line[y] > paper * 0.65) continue;
    let e = y; while (e < H && line[e] <= paper * 0.65) e++;
    if (e - y >= h * 0.6) return bottom ? e + 2 : y - 2;
    y = e;
  }
  return null;
}

// '비 고 내 역'처럼 한 글자씩 떨어져 읽힌 탭 이름을 한 낱말로 이음 (탭 줄을 못 찾아 금액을 안 읽던 문제)
function joinedTabs(l) {
  const at = [], text = l.words.map(w => { const t = w.text.replace(/\s/g, ''); for (let i = 0; i < t.length; i++) at.push(w); return t; }).join('');
  return [...text.matchAll(/(?:오더|비고|완료|상담|SMS)내역/g)].map(m => {
    const a = at[m.index].bbox, b = at[m.index + m[0].length - 1].bbox;
    return { text: m[0], bbox: { x0: a.x0, x1: b.x1, y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) } };
  });
}

// 접수 화면 아래 '비고내역' 표의 자리 찾기 (기사들이 직접 적은 글)
//  - 탭 줄(오더내역 비고내역 완료내역 SMS내역 상담내역)에서 비고내역만 파랗게(어둡게) 켜져 있을 때만
//  - 그 아래 남색 머리줄(접수번호 | 비고) 다음부터, 글자가 있는 줄을 하나씩 찾음. 크게 빈 곳(또는 다음 남색 줄)이 나오면 표 끝
// 반환: { active, lines:[{y0,y1}], x0, split, x1, W } (split = 접수번호 칸과 비고 칸의 경계) / 탭 줄을 못 찾으면 null
function remarkLayout(canvas, lines, full) {
  const isTab = t => /(비\s*고|완\s*료|상\s*담|오\s*더)\s*내\s*역/.test(t.l.text) && t.ws.length >= 2;
  const tab = lines.map(l => ({ l, ws: l.words.filter(w => /내\s*역$|^(오더|비고|완료|상담|SMS)/.test(w.text)) })).filter(isTab).pop()
    || (full && lines.map(l => ({ l, ws: joinedTabs(l) })).filter(isTab).pop()); // 못 편 사진은 이 글자들로 폭을 재므로 쓰지 않음
  if (!tab) return null;
  const w = canvas.width, H = canvas.height, d = canvas.getContext('2d').getImageData(0, 0, w, H).data;
  const ws = tab.ws, med = a => [...a].sort((p, q) => p - q)[a.length >> 1];
  // 못 편 사진은 탭 줄의 첫 칸(오더)과 끝 칸(상담)이 다 읽혔을 때만 (폭을 잘못 재면 비고 앞뒤가 잘린 채 들어감)
  if (!full && !(/^오/.test(ws[0].text) && /상\s*담/.test(tab.l.text))) return null;
  // 화면 왼쪽·오른쪽 끝: 편 화면이면 그대로, 아니면 탭 줄 글자 폭(화면의 약 94%)으로 짐작
  let L = 0, W = w;
  if (!full) { const a = Math.min(...ws.map(x => x.bbox.x0)), b = Math.max(...ws.map(x => x.bbox.x1)); W = (b - a) / 0.945; L = a - W * 0.03; }
  if (W < 300 || L < -W * 0.1 || L + W > w * 1.05) return null;
  const g = (x, y) => d[(Math.min(H - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 4];
  const cy = med(ws.map(x => (x.bbox.y0 + x.bbox.y1) / 2));
  // 화면을 조금 줄여 본 폰은 내용이 화면 폭보다 좁음 → 첫 탭과 끝 탭 글자 자리로 실제 내용 폭을 잼
  if (full) {
    const all = tab.l.words, e = all.findIndex(x => /역$/.test(x.text)), a = all.map(x => /^상/.test(x.text)).lastIndexOf(true);
    if (/^오/.test(all[0].text) && e >= 0 && e < 4 && a > e && /역$/.test(all[all.length - 1].text) && all.length - a < 5) {
      const mid = (p, q) => (p.bbox.x0 + q.bbox.x1) / 2, m0 = mid(all[0], all[e]), cw = (mid(all[a], all[all.length - 1]) - m0) / 0.8;
      if (cw > w * 0.7 && cw < w * 0.96) { W = cw; L = Math.max(0, m0 - cw * 0.1); }
    }
  }
  // 탭 다섯 칸의 바탕 밝기 (글자보다 바탕이 넓으므로 가운데 값)
  const tone = [0, 1, 2, 3, 4].map(i => { const v = []; for (let y = cy - W * 0.022; y <= cy + W * 0.022; y += 3) for (let x = L + W * (0.2 * i + 0.03); x < L + W * (0.2 * i + 0.17); x += 5) v.push(g(x, y)); return med(v); });
  const others = med([tone[0], tone[2], tone[3], tone[4]]);
  const active = tone[1] < others * 0.75;
  const order = tone[0] < med([tone[1], tone[2], tone[3], tone[4]]) * 0.75; // 오더내역 탭이 켜짐 → 아래 표에 처리금액이 있음
  const done = tone[2] < med([tone[0], tone[1], tone[3], tone[4]]) * 0.75;   // 완료내역 탭이 켜짐 → 아래 표에 방문일·증상·조치내용이 있음
  if (!active && !order && !done) return { active };
  // 머리줄(남색 띠): 글자가 없는 오른쪽(폭의 70~95%)이 어두운 구간
  const paper = active ? others : done ? med([tone[0], tone[1], tone[3], tone[4]]) : med([tone[1], tone[2], tone[3], tone[4]]);
  const navy = Math.max(paper * 0.72, tone[active ? 1 : done ? 2 : 0] * 1.06); // 머리줄은 켜진 탭과 같은 남색 → 뿌연 사진에서는 켜진 탭 밝기를 기준으로
  const dark = y => { const v = []; for (let x = L + W * 0.7; x < L + W * 0.95; x += 7) v.push(g(x, y)); return med(v) < navy; };
  let y = cy + W * 0.02; const lim = Math.min(H, cy + W * 0.12);
  while (y < lim && !dark(y)) y++;
  if (y >= lim) return { active };
  while (y < H && dark(y)) y++;
  const top = Math.round(y + W * 0.004);
  const band = yy => { for (let k = 0; k <= W * 0.02; k += 2) if (yy + k >= H || !dark(yy + k)) return false; return true; }; // 다음 남색 줄은 두꺼움 (빽빽한 글자 줄과 구별)
  let end = top; while (end < H && !band(end)) end++;
  end = Math.min(end, Math.round(top + W * 0.6));
  if (end - top < W * 0.03) return { active };
  // 글자 줄: 주변보다 훨씬 어두운 점이 있는 가로줄 묶음. 화면 양끝의 검은 테두리는 빼고, 남은 기울기는 머리줄 아래 끝으로 재서 맞춤
  const edge = x => { let yy = Math.round(top - W * 0.02); const mid = (g(x, yy) + paper) / 2; while (yy < top + W * 0.03 && med([-6, -3, 0, 3, 6].map(k => g(x + k, yy))) < mid) yy++; return yy; };
  const xa = L + W * 0.2, xb = L + W * 0.93; let slope = (edge(xb) - edge(xa)) / (xb - xa); if (Math.abs(slope) > 0.045) slope = 0;
  // 다음 남색 줄의 위치는 오른쪽에서 잰 것 → 비스듬하면 왼쪽 끝은 더 위에서 시작하므로 그만큼 당김 (남색 줄 조각을 글자로 읽던 문제)
  if (slope) end = Math.max(top + Math.round(W * 0.03), Math.round(end - (L + W * 0.82 - (L + W * 0.55)) * Math.max(0, slope)));
  if (!active) return { active, order, done, top, end, L, W, slope };
  const x0 = Math.max(0, Math.round(L + W * 0.135)), x1 = Math.min(w, Math.round(L + W * 0.997)), xc = (x0 + x1) / 2;
  const inkAt = yy => { const v = []; for (let x = x0; x < L + W * 0.972; x += 2) v.push(g(x, yy + (x - xc) * slope)); const bg = [...v].sort((p, q) => q - p)[Math.floor(v.length * 0.3)]; return v.filter(q => q < bg * 0.66).length; };
  const out = []; let s = -1;
  for (let yy = Math.round(top + W * 0.002); yy <= end; yy++) {
    const on = yy < end && inkAt(yy) >= 4;
    if (on && s < 0) s = yy;
    if (!on && s >= 0) { const p = out[out.length - 1]; if (p && s - p.y1 < W * 0.006) p.y1 = yy; else out.push({ y0: s, y1: yy }); s = -1; }
  }
  // 두 줄이 붙었으면(위아래 글자가 닿음) 줄 간격(폭의 약 5.2%)에 맞춰 글자가 가장 적은 곳에서 나눔
  for (let i = 0; i < out.length; i++) {
    const r = out[i]; if (r.y1 - r.y0 < W * 0.062) continue;
    let c = 0, m = Infinity; for (let yy = Math.round(r.y0 + W * 0.032); yy < Math.min(r.y0 + W * 0.056, r.y1 - W * 0.012); yy++) { const n = inkAt(yy); if (n < m) { m = n; c = yy; } }
    if (c) out.splice(i, 1, { y0: r.y0, y1: c }, { y0: c, y1: r.y1 });
  }
  const rows = [];
  for (const r of out.filter(r => r.y1 - r.y0 >= W * 0.014)) {
    const p = rows[rows.length - 1];
    if (p ? r.y0 - p.y1 > W * 0.055 : r.y0 - top > W * 0.09) break;
    rows.push(r);
  }
  // 줄마다 글자가 있는 가로 범위만 (짧은 줄 '19'를 넓은 빈칸과 함께 읽으면 얼룩을 글자로 읽음). 오른쪽 끝의 검은 테두리는 뺌
  for (const r of rows) {
    const span = th => {
      const cols = [];
      for (let x = x0; x < x1; x++) {
        const v = []; for (let yy = r.y0; yy <= r.y1; yy++) v.push(g(x, yy + (x - xc) * slope));
        const n = v.filter(q => q < th).length; cols.push(n >= v.length * 0.92 && x > L + W * 0.975 ? -1 : n >= 2 ? 1 : 0);
      }
      const stop = cols.indexOf(-1), end2 = stop < 0 ? cols.length : stop, gs = [];
      for (let i = 0; i < end2; i++) if (cols[i]) { const p = gs[gs.length - 1]; if (p && i - p[1] < W * 0.045) p[1] = i; else gs.push([i, i]); }
      return { cols, main: [...gs].sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0] };
    };
    let { cols, main } = span(paper * 0.66);
    // 뿌옇게 찍힌 줄은 글자가 연해 한쪽이 잘려 나감 → 그 줄에서 가장 진한 글자와 바탕의 가운데를 기준으로 다시 재서, 훨씬 길어질 때만 씀 (글자가 몇 자뿐인 줄은 lo가 바탕이라 안 씀)
    const all = []; for (let yy = r.y0; yy <= r.y1; yy += 2) for (let x = x0; x < L + W * 0.972; x += 3) all.push(g(x, yy + (x - xc) * slope));
    all.sort((a, b) => a - b); const lo = all[Math.floor(all.length * 0.03)], base = all[Math.floor(all.length * 0.7)];
    if (lo < base * 0.75) { const t = span(Math.max(paper * 0.66, Math.min(base * 0.85, (lo + base) / 2))); if (t.main && t.main[1] - t.main[0] > (main ? main[1] - main[0] : 0) + W * 0.04) ({ cols, main } = t); }
    r.x0 = main ? x0 + main[0] : x0; r.x1 = main ? x0 + main[1] : x1;
    // 띄어쓰기: 글자 사이가 눈에 띄게 빈 곳
    r.gaps = []; let from = -1;
    for (let x = r.x0 - x0; x <= r.x1 - x0; x++) { if (!cols[x]) { if (from < 0) from = x; } else { if (from >= 0) r.gaps.push({ x: x0 + (from + x) / 2, w: (x - from) / W }); from = -1; } }
    const usual = r.gaps.length ? med(r.gaps.map(q => q.w)) : 0; r.gaps = r.gaps.filter(q => q.w >= Math.max(0.0115, usual * 2.9));
  }
  // 접수번호 칸과 비고 칸의 경계: 폭의 10.5~13% 사이에서 글자가 가장 적은 세로줄
  let split = Math.round(L + W * 0.119), least = Infinity;
  if (rows.length) for (let x = Math.round(L + W * 0.105); x < L + W * 0.13; x++) {
    let n = 0; for (let yy = rows[0].y0; yy < rows[rows.length - 1].y1; yy++) if (g(x, yy) < paper * 0.7) n++;
    const cost = n + Math.abs(x - (L + W * 0.119)) / W * 60;
    if (cost < least) { least = cost; split = x; }
  }
  // 접수번호 칸: 왼쪽 검은 테두리를 뺀 뒤, 숫자가 있는 줄마다 딱 맞게 (테두리가 같이 들어가면 또렷한 숫자도 못 읽음)
  const nums = [];
  if (rows.length) {
    const a = rows[0].y0 - 2, b = rows[rows.length - 1].y1 + 2; let nx = Math.max(0, Math.round(L));
    for (let x = nx; x < L + W * 0.03; x++) { let n = 0; for (let yy = a; yy < b; yy++) if (g(x, yy) < paper * 0.6) n++; if (n > (b - a) * 0.7) nx = x + 2; }
    let s = -1;
    for (let yy = a; yy <= b; yy++) {
      let n = 0; if (yy < b) for (let x = nx; x < split; x++) if (g(x, yy) < paper * 0.66) n++;
      const on = n >= 4 && n < (split - nx) * 0.8;
      if (on && s < 0) s = yy;
      if (!on && s >= 0) { const p = nums[nums.length - 1]; if (p && s - p.y1 < W * 0.006) p.y1 = yy; else nums.push({ y0: s, y1: yy, x0: nx, x1: split }); s = -1; }
    }
  }
  return { active, lines: rows, nums: nums.filter(n => n.y1 - n.y0 > W * 0.016 && n.y1 - n.y0 < W * 0.05), split, x1, W, slope, xc };
}

// 문자 칸과 조치 칸 사이의 빈 세로줄 찾기: 표 전체 높이에서 글자(어두운 점)가 거의 없는 첫 세로 띠. 못 찾으면 null
// (예전 방식은 한 줄 안의 글자 간격으로 짐작 → 두 칸이 바짝 붙은 폰에서는 섞였음)
// skipDark: 통째로 어두운 가로줄(비스듬히 찍힌 남색 페이지 번호 띠)은 글자가 아니므로 빼고 셈
// around: 경계가 있을 만한 가로 자리. 주면 거기서 글자 한 칸 안에 걸친 빈 띠 가운데 가장 넓은 것 (조치 안의 띄어쓰기는 칸 사이보다 좁음)
function columnGap(canvas, x0, x1, y0, y1, h, skipDark = false, around = null) {
  const e = evened(canvas), W = x1 - x0, H = y1 - y0;
  if (W < h * 6 || H < h * (skipDark ? 4 : 6)) return null;
  const d = e.getContext('2d').getImageData(x0, y0, W, H).data, ink = new Float32Array(W);
  const raw = canvas.getContext('2d').getImageData(x0, y0, W, H).data, all = []; for (let i = 0; i < raw.length; i += 4 * 997) all.push(raw[i]); all.sort((a, b) => a - b); const paper = all[all.length >> 1];
  const ys = []; for (let y = 0; y < H; y += 2) { if (skipDark) { const v = []; for (let x = 0; x < W; x += 7) v.push(raw[(y * W + x) * 4]); v.sort((a, b) => a - b); if (v[v.length >> 1] < paper * 0.65) continue; } ys.push(y); }
  for (let x = 0; x < W; x++) { let n = 0; for (const y of ys) if (d[(y * W + x) * 4] < 130) n++; ink[x] = n / ys.length; }
  const lim = 0.012;
  if (skipDark) { // 보통 표: 오른쪽에 글자가 이어지는 빈 띠 가운데 가장 넓은 것 (두 칸 사이는 한 줄 높이의 절반 안팎으로 비어 있음)
    let best = null;
    for (let x = Math.round(h * 3); x < W * 0.8; x++) {
      if (ink[x] >= lim * 0.6) continue;
      let e2 = x; while (e2 < W && ink[e2] < lim * 0.6) e2++;
      let after = 0; const n = Math.round(h * 1.2); for (let k = e2; k < Math.min(W, e2 + n); k++) after += ink[k];
      if (e2 - x >= Math.max(8, h * 0.28) && after / n > 0.015 && (around == null || Math.max(x0 + x - around, around - x0 - e2) < h) && (!best || e2 - x > best.w)) best = { x: Math.round(x0 + (x + e2) / 2), w: e2 - x };
      x = e2;
    }
    return best;
  }
  for (let x = Math.round(h * 3); x < W * 0.75; x++) {
    if (ink[x] >= lim) continue;
    let e2 = x; while (e2 < W && ink[e2] < lim) e2++;
    let before = 0; const b0 = Math.max(0, x - Math.round(h * 2)); for (let k = b0; k < x; k++) before += ink[k];
    if (e2 - x >= Math.max(6, h * 0.22) && before / (x - b0) > 0.03) return { x: Math.round(x0 + (x + e2) / 2), w: e2 - x };
    x = e2;
  }
  return null;
}

// 사진 한 장을 여러 방법으로 읽어서 가장 잘 읽힌 결과 (1 반듯하게 펴서 → 2 사진 그대로 → 3 크게)
// 접수 화면에는 큰 초록 '통화 연결' 단추가 있음. 없으면 정산 표일 가능성이 큼 (빗나가도 읽는 값은 같고 먼저 시작한 일만 버림)
function hasCallButton(bmp) {
  const w = 90, h = Math.max(1, Math.round(bmp.height * w / bmp.width)), c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data; let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 70 && d[i + 1] > d[i] * 1.25 && d[i + 1] > d[i + 2] * 1.6) n++;
  return n > w * h * 0.004;
}
// 같은 표를 읽은 두 결과 중 나은 쪽(줄이 더 많거나, 줄 수가 같으면 미심쩍은 칸이 적은 쪽). 값은 섞지 않고, 다른 쪽과 어긋나는 것은 표시만 함
export function pickSettle(a, b) {
  if (b?.screen_type !== 'settlement' || !b.rows.length) return a;
  const n = b.rows.length - a.rows.length, [win, lose] = n > 0 || (n === 0 && score(b) >= score(a) && doubts(b) <= doubts(a)) ? [b, a] : [a, b];
  const rows = win.rows.map(r => {
    const o = r.order_no && lose.rows.find(x => x.order_no === r.order_no), flags = [...(r.flags || [])];
    if (!o) return r;
    const clean = f => ![...flags, ...(o.flags || [])].some(x => x.startsWith(f));
    if (r.amount != null && o.amount != null && r.amount !== o.amount && clean('금액 확인')) flags.push(`금액 확인 (다시 읽으면 매출 ${(o.sales ?? 0).toLocaleString()} / 부가 ${(o.vat ?? 0).toLocaleString()})`);
    if (r.material != null && o.material != null && r.material !== o.material && clean('자재 확인')) flags.push(`자재 확인 (다시 읽으면 ${o.material.toLocaleString()})`);
    return { ...r, flags };
  });
  return { ...win, rows };
}
const doubts = r => r.rows.reduce((n, x) => n + (x.flags || []).length + (x.action_odd ? 1 : 0), 0);
async function readPhoto(worker, bmp, onStatus) {
  geo = null; headFix = true; step('flat');
  // 1) 업무폰 화면을 찾아 반듯하게 펴서 읽기 (기울기·원근·거리 차이 제거)
  const hi = window.__noRectify ? null : rectifyScreen(bmp, { width: HI_W });
  if (hi && !bandHi) { bandHi = hi; bandRead = early(readBand(hi, () => bandHold)); } // 화면 전체를 읽는 동안 새 모델이 위쪽 띠를 읽음
  likelySettle = firstLook && !!hi && hi.navy && !hasCallButton(bmp); firstLook = false;
  const flat = hi && shrink(hi, 1300);
  if (window.__ocrDebug !== undefined) window.__rect = flat ? [flat.width, flat.height, flat.fullWidth, flat.toDataURL('image/jpeg', 0.6)] : null;
  const callY = flat && callButtonY(flat, hi);
  if (callY) { likelySettle = false; early(startHead(flat, hi, callY)); }
  let best = flat ? await readCanvas(worker, flat, onStatus, hi) : null;
  const first = best;
  // 머리줄 띠를 건너뛰고 읽은 표에 미심쩍은 칸이 있으면, 건너뛰지 않고 아래 방법으로도 읽어 나은 쪽을 씀 (줄이 밀려 읽힌 표를 그대로 믿지 않음)
  if (best?.headGuess && doubts(best)) {
    const kept = best; headFix = false; if (geo) geo.acts = null;
    const r = await readMore(worker, bmp, onStatus, flat, hi, { ...kept, rows: [], missing: Infinity }, first);
    return pickSettle(kept, r);
  }
  if (best && isFull(best)) return best;
  return readMore(worker, bmp, onStatus, flat, hi, best, first);
}
// 편 화면으로 덜 읽혔을 때 다른 방법들로 더 읽어 합침
async function readMore(worker, bmp, onStatus, flat, hi, best, first) {
  // 1-1) 폈는데도 덜 읽혔으면 명암을 고르게 해서 한 번 더 (흐린 화면·깨진 액정·한쪽만 밝은 화면)
  //  - 보통 화면은 아래 2)·3)이 더 잘 맞으므로, 무슨 화면인지 못 알아봤거나 특수 표일 때만
  if (flat && (best.screen_type === 'unknown' || best.hard || (best.screen_type === 'settlement' && !best.rows.length))) {
    onStatus?.({ status: 'detail', progress: 0 });
    const e = await readCanvas(worker, evened(flat), onStatus, evened(hi));
    best = combine(best, e);
    if (isFull(best)) return best;
  }
  step('page');
  // 2) 못 폈거나 빠진 항목이 있으면 사진 그대로 읽어서 합침
  const plain = await readCanvas(worker, grayCanvas(bmp, baseScale(bmp)), onStatus);
  best = best ? combine(best, plain) : plain;
  // 3) 그래도 빠지면 화면 부분만 더 높은 해상도로 (멀리서 찍어 글자가 작은 사진)
  if (!isFull(best)) {
    onStatus?.({ status: 'detail', progress: 0 });
    const again = await readCanvas(worker, detailCanvas(bmp), onStatus);
    best = combine(best, again);
  }
  // 끝까지 접수번호를 못 읽었으면 라벨 없이 찾은 번호를 씀 (노란 칸)
  const alt = best.order_no_alt || first?.order_no_alt;
  if (!best.order_no && alt && best.screen_type !== 'settlement' && (best.phone_last4 || best.symptom)) { best.order_no = alt; if (best.screen_type === 'unknown') best.screen_type = 'order'; best.unsure = [...new Set([...(best.unsure || []), 'order_no'])]; }
  return best;
}

// 사진을 돌린 비트맵 (deg: 90 = 시계 방향)
async function rotated(bmp, deg) {
  const c = document.createElement('canvas');
  const side = deg % 180 !== 0;
  c.width = side ? bmp.height : bmp.width; c.height = side ? bmp.width : bmp.height;
  const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  return createImageBitmap(c);
}
// 살짝 흐리게 한 비트맵: 화면을 가까이 찍을 때 생기는 물결무늬(모아레)·밤 사진 노이즈를 눌러 줌
async function smoothed(bmp, px) {
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const x = c.getContext('2d'); x.filter = `blur(${px}px)`; x.drawImage(bmp, 0, 0);
  return createImageBitmap(c);
}
// 정산 표가 그럴듯한지: 접번이 서로 가까운(가운데 값 ±3000) 6자리이고 처리금액이 있는 줄 수
// (물결무늬 사진은 줄 수는 맞는데 접번이 000010·555993처럼 엉뚱하게 읽힘 → 칸 수만 세면 '다 읽음'으로 보임)
function plausibleRows(r) {
  const rows = (r?.rows || []).filter(x => /^\d{6}$/.test(x.order_no || ''));
  if (!rows.length) return 0;
  const ns = rows.map(x => Number(x.order_no)).sort((a, b) => a - b), mid = ns[ns.length >> 1];
  return rows.filter(x => Math.abs(Number(x.order_no) - mid) <= 3000 && x.amount != null).length;
}
const settleShaky = r => r?.screen_type === 'settlement' && plausibleRows(r) < (r.rows || []).length * 0.8;
// 주소 칸이 잡문(같은 기호가 줄줄이, 너무 김)이면 비움 → 노란 칸으로 직접 입력
function dropJunkAddress(r) {
  if (r?.address && (r.address.length > 70 || /[\\]{3,}|(.)\1{4,}/.test(r.address))) {
    r.address = null; r.unsure = [...new Set([...(r.unsure || []), 'address'])];
  }
  return r;
}
// 화면 종류를 알아냈고 핵심 칸(접번)이 있으면 읽힌 것으로 봄
const readable = r => r && r.screen_type !== 'unknown' && (['settlement', 'sms'].includes(r.screen_type) ? (r.rows || []).length > 0 : !!r.order_no);

export async function extractOcr(file, onStatus, strict) { // strict: 메모리 부족 등으로 일꾼을 못 만들면 조용히 덜 정확하게 읽지 않고 오류로 알림
  statusCb = onStatus;
  clock = { t0: performance.now(), pass: 0, step: {}, by: {} }; step('make');
  try {
    const worker = await getWorker(); getPP();
    step('open');
    onStatus?.({ status: 'recognizing text', progress: 0 });
    smsSeen = false; remarkSeen = null; doneSeen = null; bandHi = null; bandRead = null; firstLook = true;
    let bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const extra = [];
    if (window.__forceSmooth) { const s = await smoothed(bmp, window.__forceSmooth); bmp.close?.(); bmp = s; }
    try {
      let best = await readPhoto(worker, bmp, onStatus);
      // 4) 거의 못 읽었으면 사진이 옆으로·거꾸로 누운 것일 수 있음 (가로로 들고 찍음, 회전 정보가 없는 사진)
      //    → 돌려서 다시 읽고 더 잘 읽힌 쪽. 가로 사진이면 90°부터, 세로 사진이면 180°부터 (2026.12.22 현장 조건 시험)
      if (!readable(best) && !window.__noRotate) {
        const tries = bmp.width > bmp.height ? [90, 270, 180] : [180, 90, 270];
        for (const deg of tries) {
          onStatus?.({ status: 'detail', progress: 0 });
          const rb = await rotated(bmp, deg); extra.push(rb);
          const r = await readPhoto(worker, rb, onStatus);
          if (score(r) > score(best)) best = r;
          if (readable(best)) break;
        }
      }
      // 5) 빠진 게 많거나 정산 접번이 엉뚱하면 살짝 흐리게 해서 한 번 더 (물결무늬·노이즈)
      //    시험(물결무늬 사진): 그대로 45% → 흐리게 2px 92%. 정상 사진은 흐리게 하면 작은 글자가 뭉개져서 기본은 그대로 읽음
      if ((!isFull(best) || settleShaky(best)) && !window.__noSmooth) {
        onStatus?.({ status: 'detail', progress: 0 });
        const sb = await smoothed(bmp, Math.max(1, Math.round(Math.max(bmp.width, bmp.height) / 2000))); extra.push(sb);
        const r = await readPhoto(worker, sb, onStatus);
        if (best?.screen_type === 'settlement' && r?.screen_type === 'settlement')
          best = plausibleRows(r) > plausibleRows(best) ? combineSettlement(r, best) : combineSettlement(best, r);
        else best = readable(best) ? fillFrom(best, r) : (score(r) > score(best) ? r : best);
      }
      step('band');
      if (best && smsSeen && best.screen_type === 'unknown') best.sms_blank = true;
      if (readable(best)) try { best.band = await bandRead; } catch (e) { console.warn('band', e); }
      if ((LANE || strict) && short) { short = false; throw new Error('OCR 일꾼을 만들지 못했어요'); }
      step(null);
      const ms = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.map(Math.round) : Math.round(v)]));
      if (best) best.time = { ocr: Math.round(performance.now() - clock.t0), pass: clock.pass, px: [bmp.width, bmp.height], step: ms(clock.step), by: ms(clock.by) };
      return dropJunkAddress(best);
    } finally {
      bmp.close?.(); extra.forEach(b => b.close?.());
    }
  } finally {
    dropHead(); statusCb = null; bandHi = null; clock = null;
  }
}

// 화면 오른쪽 위 띠에서 '금일 순 총액 …(₩0,000,000'과 '단가 ₩000,000' 읽기 → { lo, hi, n }. 띠가 안 보이거나 셈이 안 맞으면 null
// 띠는 짙은 바탕에 흰 글자 → 뒤집어서 읽고, 안 되면(바랜 사진) 그대로도 읽음. hi: 이미 펴 둔 화면
// 띠 아래에만 있는 글자. 이 줄이 나오면 띠는 끝났고, 숫자가 필요 없으므로 한 번만 읽음
const BELOW_BAND = /총\d+점|게시판|오더중지|입금확인|추가오더|길찾기|단말기|정산|팀원실|번조회|푸시/;
export async function readBand(hi, stop = null) {
  if (!hi || !await getPP()) return null;
  const W = hi.width, x0 = Math.round(W * 0.5), h = Math.min(hi.height, Math.round(W * 0.25)), K = 2;
  const draw = (w, hh, flip) => {
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(hi, x0, 0, W - x0, h, 0, 0, w, hh);
    if (flip) { const m = x.getImageData(0, 0, w, hh), d = m.data; for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 255 - d[i]; x.putImageData(m, 0, 0); }
    return c;
  };
  const totals = new Set(), units = new Set(); let seen = '';
  for (const flip of [true, false]) {
    let hasT = false, hasU = false; // 이번에 읽은 것만 봄: 앞에서 잘못 읽었어도 두 번째에 끝까지 다시 읽게
    const c = draw(W - x0, h, flip), small = draw(Math.round((W - x0) / K), Math.round(h / K), flip); // 줄 찾기는 반으로 줄인 그림에서 (빠르게)
    for (const l of inkLines(small, { x0: 0, x1: small.width, y0: 0, y1: small.height }, W / K, { split: 0.1, lean: 14 })) {
      if (await stop?.()) return null;
      if ((l.x1 - l.x0) * K < W * 0.15) continue;
      const p = W * 0.005, r = await ppRead(cropEnhance(c, { x0: Math.max(0, l.x0 * K - p), x1: Math.min(c.width, l.x1 * K + p), y0: Math.max(0, l.y0 * K - p), y1: Math.min(h, l.y1 * K + p) }, 60 / (W * 0.03)), { inset: PAD, enough: t => BELOW_BAND.test(t) });
      if (window.__bandDbg) window.__bandDbg.push([flip, Math.round(l.y0 * K), ...(r?.texts || [])]);
      seen += r?.best || '';
      for (const t of r?.texts || []) {
        const s = t.replace(/\s/g, ''), a = s.match(/위\D{0,3}?(\d{1,3}[,.]\d{3}(?:[,.]\d{0,3})?)/), b = s.match(/가\D{0,3}(\d{2,3}[,.]\d{3})(?!\d)/);
        if (a) { totals.add(a[1]); hasT = true; } if (b) { units.add(b[1]); hasU = true; }
      }
      const top = r?.best || '', past = BELOW_BAND.test(top);
      // 화면 맨 윗줄이 이미 단가 줄이거나 그 아래면, 위의 총액은 사진에 없음 → 더 읽을 것이 없음
      if (!totals.size && l.y0 * K < W * 0.02 && (/총\d+점|오더중지|입금확인/.test(top) || (hasU && !/위.{0,3}[₩W\\(]/.test(top)))) return null;
      if (past || (hasT && hasU)) break;
    }
    // 서로 다른 오더 수가 나오면 믿지 않음
    const got = [...totals].flatMap(t => [...units].map(u => companyCount(t, u))).filter(Boolean);
    if (got.length) return got.every(g => g.n === got[0].n) ? got.sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo))[0] : null;
    if (!/위|총|단가/.test(seen)) return null; // 띠가 안 보이는 사진
  }
  return null;
}
