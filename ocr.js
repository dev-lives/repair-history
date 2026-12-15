// 무료 OCR 버전: 폰 안에서 Tesseract(한국어)로 읽음. API 키·비용 없음.
// 엔진 파일은 앱과 같은 주소의 vendor/tesseract/ 에서 받음 (처음 한 번 약 5.5MB, 이후 폰에 저장).
import { flattenLines, parseOrderScreen, addressRect, cleanAddress, addressFromLine,
         phoneRect, phoneFromText, isCompleteScreen, parseCompleteScreen,
         actionRect, cleanAction, isPaymentScreen, parsePaymentScreen,
         isSettlementScreen, settlementLayout, buildSettlementRows, parsePay,
         orderAmountRect, moneyFromText, actionLooksOdd, addressNeedsLatin, mergeLatin,
         validSymptom, symptomRect } from './ocr-parse.js';

import { rectifyScreen } from './rectify.js';

const BASE = new URL('./vendor/tesseract/', import.meta.url).href;
// 기본은 한글 전용 (전체를 한글+영어로 읽으면 시험에서 더 틀리고 2~3배 느렸음).
// 주소에 영어가 섞인 흔적이 있을 때만 그 칸을 한글+영어로 한 번 더 읽음
const LANGS = (typeof window !== 'undefined' && window.__ocrLangs) || 'kor';
let latinWorkerPromise = null;
let workerPromise = null;
let statusCb = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('OCR 엔진을 불러오지 못했어요'));
    document.head.appendChild(s);
  });
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (!window.Tesseract) await loadScript(BASE + 'tesseract.min.js');
      return window.Tesseract.createWorker(LANGS, 1 /* LSTM */, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core',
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
    const make = getWorker().then(() => window.Tesseract.createWorker('kor+eng', 1, {
      workerPath: BASE + 'worker.min.js', corePath: BASE + 'core', langPath: BASE + 'lang',
      workerBlobURL: false, gzip: true,
    }));
    const limit = new Promise((_, rej) => setTimeout(() => rej(new Error('영어 OCR 준비 시간 초과')), 30000));
    latinWorkerPromise = Promise.race([make, limit]).catch(err => { latinWorkerPromise = null; throw err; });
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
  return c;
}

// 한 장의 흑백 캔버스를 읽어서 화면 종류에 맞게 항목을 뽑음
async function readCanvas(worker, canvas, onStatus) {
  // 1차: 화면 전체를 읽어 각 항목의 위치를 찾음
  await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '0', tessedit_char_whitelist: '' });
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
  const lines = flattenLines(data.blocks);
  const crop = async (r, target, psm = '6', blocks = false, whitelist = '') => {
    const scale = scaleFor(r.h, target);
    await worker.setParameters({ tessedit_pageseg_mode: psm, preserve_interword_spaces: '1', tessedit_char_whitelist: whitelist });
    const img = cropEnhance(canvas, r, scale);
    if (window.__cropDbg) window.__cropDbg.push(img.toDataURL('image/png'));
    const { data: d } = await worker.recognize(img, {}, blocks ? { blocks: true } : {});
    return { d, scale };
  };

  // 정산 표 화면(지난정산·처리실적): 칸별로 잘라 크게 다시 읽고 행으로 묶음
  if (isSettlementScreen(lines)) {
    const lay = settlementLayout(lines, canvas.width, canvas.height);
    if (!lay) return { screen_type: 'settlement', rows: [] };
    const readCol = async r => {
      const { d, scale } = await crop({ ...r, h: lay.lineH }, 62, '6', true);
      return flattenLines(d.blocks).map(l => ({ text: l.text, y: (l.bbox.y0 + l.bbox.y1) / 2 / scale + r.y0,
                                                 w: (l.bbox.x1 - l.bbox.x0) / scale }));
    };
    // 문자 칸: 조치 칸 앞부분까지 잘라 읽은 뒤, 줄마다 오른쪽 절반에서 큰 빈칸 뒤(= 조치 칸 글자)를 빼냄.
    // 한 줄에서 경계를 못 찾으면 다른 줄들에서 찾은 경계의 가운데 값을 씀
    const readMsg = async r => {
      const { d, scale } = await crop({ ...r, h: lay.lineH }, 62, '6', true);
      const H = lay.lineH, half = r.x0 + (r.x1 - r.x0) * 0.5;
      const ls = flattenLines(d.blocks).map(l => ({ y: (l.bbox.y0 + l.bbox.y1) / 2 / scale + r.y0,
        words: l.words.map(w => ({ t: w.text, x0: w.bbox.x0 / scale + r.x0, x1: w.bbox.x1 / scale + r.x0 })) }));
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
      if (mid) {
        try {
          const lw = await getLatinWorker();
          await lw.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1', tessedit_char_whitelist: '' });
          const ar = { x0: Math.round(mid - H * 0.3), x1: r.x1, y0: r.y0, y1: r.y1, h: H };
          const sc = scaleFor(H, 62);
          const { data: dl } = await lw.recognize(cropEnhance(canvas, ar, sc), {}, { blocks: true });
          const la = flattenLines(dl.blocks).map(l => ({ y: (l.bbox.y0 + l.bbox.y1) / 2 / sc + ar.y0, text: l.text.trim() })).filter(l => l.text);
          if (la.length) return { msg, act: la, latin: 'ok' };
          return { msg, act, latin: '빈 결과' };
        } catch (e) { return { msg, act, latin: '실패: ' + (e?.message || e).toString().slice(0, 40) }; } // 영어 데이터를 못 받으면 한글로 읽은 값
      }
      return { msg, act, latin: '경계 못 찾음' };
    };
    onStatus?.({ status: 'recognizing text', progress: 0.4 });
    const col = { left: await readCol(lay.left), amt: await readCol(lay.amt), code: await readCol(lay.code) };
    onStatus?.({ status: 'recognizing text', progress: 0.8 });
    col.pay = await readCol(lay.pay);
    let latin;
    ({ msg: col.msg, act: col.act, latin } = await readMsg(lay.msg)); // 문자 칸 → 주소, 조치 칸 → 조치내역
    if (window.__ocrDebug !== undefined) { window.__ocrDebug = { lay, col }; (window.__cols ||= []).push(col); (window.__lays ||= []).push([canvas.width, canvas.height, lay.pay, lay.amt]); } // 테스트용
    const { rows, missing } = buildSettlementRows(col, lay.lineH);
    // 결제 칸은 글자가 드문드문이라 칸 전체를 한 번에 읽으면 줄을 빠뜨림 → 못 읽은 줄만 그 칸 한 줄씩 다시 읽음
    for (const r of rows) {
      if (r.pay_method) continue;
      const mid = (r.band.y0 + r.band.y1) / 2;
      // 금액 칸 끝자락이 섞이지 않게 결제 칸 왼쪽 일부는 빼고, 결제 글자만 나오도록 글자 제한
      const x0 = lay.pay.x0 + (lay.pay.x1 - lay.pay.x0) * 0.2;
      const { d } = await crop({ x0, x1: lay.pay.x1, y0: mid - lay.lineH * 1.6, y1: mid + lay.lineH * 1.6, h: lay.lineH }, 62, '6', false, '카드통장현금미수');
      const p = parsePay(d.text || '');
      if (window.__ocrDebug !== undefined) (window.__payDbg ||= []).push([Math.round(mid), d.text]);
      // 글자를 결제 단어로만 제한해서 읽으므로 잡음도 '드' 같은 한 글자로 나옴 → 두 글자 이상 읽혔을 때만 씀
      if (p && (p.sure || (d.text || '').replace(/[^\p{L}]/gu, '').length >= 2)) { r.pay_method = p.v; r.flags = r.flags.filter(f => f !== '결제 확인'); }
    }
    rows.forEach(r => delete r.band);
    // 폰에서만 생기는 문제를 찾기 위한 진단 (화면 안내에 작게 표시)
    const diag = `문자칸 ${col.msg.length}줄 · 조치칸 ${col.act.length}줄 · 영어 ${latin} · 주소 ${rows.filter(r => r.address).length}/${rows.length} · 화면 ${canvas.width}×${canvas.height}`;
    return { screen_type: 'settlement', rows, missing, diag };
  }

  // 결제 화면: 접수번호 + 최종 결제 금액(처리금액)만 읽음
  if (isPaymentScreen(lines)) return parsePaymentScreen(lines);

  // 완료 입력 화면: 접수번호 + 조치내용(처리결과)만 읽음
  if (isCompleteScreen(lines)) {
    const done = parseCompleteScreen(lines);
    const ar = actionRect(lines, canvas.width, canvas.height);
    if (ar) {
      const { d } = await crop(ar, 42, '7' /* 한 줄 */);
      done.result = cleanAction(d.text) || done.result;
    }
    return done;
  }

  const result = parseOrderScreen(lines);
  if (window.__ocrDebug !== undefined) (window.__ocrDebug ||= {}).passes = [...(window.__ocrDebug?.passes || []),
    { w: canvas.width, h: canvas.height, result: { ...result }, code: lines.filter(l => /4749|00\s*[:：]\s*00/.test(l.text)).map(l => l.text) }];

  // 오더내역 금액: 그 칸만 크게 다시 읽음. 전체 읽기에서 이미 읽었으면 두 값을 비교해 다르면 노란 칸
  // (검수 2026.12.15: 484,000→4,000, 297,000→977,000이 표시 없이 저장됨)
  const first = result.amount;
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
    if (first != null) {
      result.amount = first;
    } else if (other != null) {
      result.amount = other;
      if (agreed == null) (result.unsure ||= []).push('amount');
    }
  }

  // 2차: 주소 영역만 잘라서 다시 읽음. 글자 높이 42·58px 두 배율로 읽고 더 확신이 높은 쪽을 씀
  // (길찾기 버튼, 빛 반사, 작게 찍힌 사진 대응)
  const rect = addressRect(lines, canvas.width, canvas.height, canvas.fullWidth ? canvas.width * 0.85 : null);
  if (rect) {
    const tries = [];
    for (const target of [42, 58]) {
      const { d } = await crop(rect, target);
      const text = cleanAddress(d.text);
      if (text) tries.push({ text, conf: d.confidence });
    }
    tries.sort((x, y) => y.conf - x.conf);
    result.address = tries[0]?.text || null;
  }
  if (!result.address) result.address = addressFromLine(lines);

  // 주소에 영어가 깨진 흔적("(/", "((" 등)이 있으면 그 칸만 한글+영어로 다시 읽어 영어 부분을 가져옴
  if (rect && addressNeedsLatin(result.address)) {
    try {
      const lw = await getLatinWorker();
      await lw.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      const { data: dl } = await lw.recognize(cropEnhance(canvas, rect, scaleFor(rect.h, 42)));
      const merged = mergeLatin(result.address, cleanAddress(dl.text));
      if (merged) result.address = merged;
    } catch { /* 영어 데이터를 못 받으면 한글 결과 그대로 */ }
  }

  // 증상이 깨졌으면(숫자투성이·한글 없음) 증상 칸만 잘라서 다시 읽음
  if (!validSymptom(result.symptom)) {
    result.symptom = null;
    const sr = symptomRect(lines, canvas.width, canvas.height);
    if (sr) {
      const { d } = await crop(sr, 46, '7');
      const t = String(d.text || '').replace(/\s+/g, '').replace(/^[^\p{L}]+/u, '');
      if (validSymptom(t)) result.symptom = t;
    }
  }

  // 3차(필요할 때만): 검색 열쇠인 전화 뒤 4자리를 못 찾았으면 그 영역만 다시 읽음
  if (!result.phone_last4) {
    const pr = phoneRect(lines, rect, canvas.width, canvas.height);
    if (pr) {
      for (const target of [56, 80]) {
        const { d } = await crop(pr, target);
        result.phone_last4 = phoneFromText(d.text);
        if (result.phone_last4) break;
      }
    }
  }
  return result;
}

// 읽은 결과가 얼마나 채워졌는지 (다시 읽을지, 어느 쪽을 쓸지 판단용)
function score(r) {
  if (!r) return 0;
  // 정산 표: 접번·금액이 다 맞는 줄이 많고, 못 읽은 줄(missing)이 적을수록 좋음
  if (r.screen_type === 'settlement') return (r.rows || []).filter(x => x.order_no && x.amount != null).length * 2 + 1 - (r.missing || 0) * 2;
  const keys = { order: ['order_no', 'address', 'phone_last4', 'symptom'], complete: ['order_no', 'result'],
                 payment: ['order_no', 'amount'] }[r.screen_type] || [];
  return (r.screen_type === 'unknown' ? 0 : 1) + keys.filter(k => r[k] != null && r[k] !== '').length;
}
function isFull(r) {
  if (!r || r.screen_type === 'unknown') return false;
  if (r.screen_type === 'settlement') {
    const rows = r.rows || [];
    return rows.length > 0 && !r.missing && rows.filter(x => x.order_no && x.amount != null).length >= rows.length * 0.8;
  }
  return score(r) >= { order: 5, complete: 3, payment: 3 }[r.screen_type];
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
    if (!r.call_type && o.call_type) r.call_type = o.call_type;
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
  return { ...main, rows, missing: Math.max(0, Math.min(main.missing || 0, other.missing || 0)),
           diag: [main.diag, other.diag].filter(Boolean).join(' / ') };
}

function combine(a, b) {
  const [main, other] = score(b) > score(a) ? [b, a] : [a, b];
  if (main.screen_type === 'settlement' && other.screen_type === 'settlement') return combineSettlement(main, other);
  if (main.screen_type === 'settlement' || main.screen_type !== other.screen_type) return main;
  if (main.order_no && other.order_no && main.order_no !== other.order_no) return main;
  const out = { ...main, unsure: [...(main.unsure || [])] };
  for (const k of ['order_no', 'address', 'phone_last4', 'symptom', 'result', 'amount']) {
    if (out[k] == null || out[k] === '') {
      out[k] = other[k] ?? out[k];
      if ((other.unsure || []).includes(k)) out.unsure.push(k);
    }
  }
  return out;
}

export async function extractOcr(file, onStatus) {
  statusCb = onStatus;
  try {
    const worker = await getWorker();
    onStatus?.({ status: 'recognizing text', progress: 0 });
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
      // 1) 업무폰 화면을 찾아 반듯하게 펴서 읽기 (기울기·원근·거리 차이 제거)
      const flat = window.__noRectify ? null : rectifyScreen(bmp);
      if (window.__ocrDebug !== undefined) window.__rect = flat ? [flat.width, flat.height, flat.fullWidth, flat.toDataURL('image/jpeg', 0.6)] : null;
      let best = flat ? await readCanvas(worker, flat, onStatus) : null;
      if (best && isFull(best)) return best;
      // 2) 못 폈거나 빠진 항목이 있으면 사진 그대로 읽어서 합침
      const plain = await readCanvas(worker, grayCanvas(bmp, baseScale(bmp)), onStatus);
      best = best ? combine(best, plain) : plain;
      // 3) 그래도 빠지면 화면 부분만 더 높은 해상도로 (멀리서 찍어 글자가 작은 사진)
      if (!isFull(best)) {
        onStatus?.({ status: 'detail', progress: 0 });
        const again = await readCanvas(worker, detailCanvas(bmp), onStatus);
        best = combine(best, again);
      }
      return best;
    } finally {
      bmp.close?.();
    }
  } finally {
    statusCb = null;
  }
}
