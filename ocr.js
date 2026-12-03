// 무료 OCR 버전: 폰 안에서 Tesseract(한국어)로 읽음. API 키·비용 없음.
// 엔진 파일은 앱과 같은 주소의 vendor/tesseract/ 에서 받음 (처음 한 번 약 5.5MB, 이후 폰에 저장).
import { flattenLines, parseOrderScreen, addressRect, cleanAddress, addressFromLine,
         phoneRect, phoneFromText, isCompleteScreen, parseCompleteScreen,
         actionRect, cleanAction, isPaymentScreen, parsePaymentScreen,
         isSettlementScreen, settlementLayout, buildSettlementRows } from './ocr-parse.js';

const BASE = new URL('./vendor/tesseract/', import.meta.url).href;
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
      return window.Tesseract.createWorker('kor', 1 /* LSTM */, {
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
// 폰 카메라 원본(3000~4000px)은 긴 변 2200px로 줄임. 2600px 이하는 그대로 둠
// (2212→2200처럼 아주 조금 줄이면 글자가 번져서 인식률이 크게 떨어지는 것을 시험으로 확인함)
async function fileToGrayCanvas(file, maxEdge = 2200, keepBelow = 2600) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const long = Math.max(bmp.width, bmp.height);
  const scale = long > keepBelow ? maxEdge / long : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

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

export async function extractOcr(file, onStatus) {
  statusCb = onStatus;
  try {
    const worker = await getWorker();
    onStatus?.({ status: 'recognizing text', progress: 0 });
    const canvas = await fileToGrayCanvas(file);

    // 1차: 화면 전체를 읽어 각 항목의 위치를 찾음
    await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '0' });
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const lines = flattenLines(data.blocks);

    // 정산 표 화면(지난정산·처리실적): 칸별로 잘라 2배 확대해서 다시 읽고 행으로 묶음
    if (isSettlementScreen(lines)) {
      const lay = settlementLayout(lines, canvas.width, canvas.height);
      if (!lay) return { screen_type: 'settlement', rows: [] };
      await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      const readCol = async r => {
        const scale = 2;
        const { data: d } = await worker.recognize(cropEnhance(canvas, r, scale), {}, { blocks: true });
        return flattenLines(d.blocks).map(l => ({ text: l.text, y: (l.bbox.y0 + l.bbox.y1) / 2 / scale + r.y0 }));
      };
      onStatus?.({ status: 'recognizing text', progress: 0.4 });
      const col = { left: await readCol(lay.left), amt: await readCol(lay.amt) };
      onStatus?.({ status: 'recognizing text', progress: 0.8 });
      col.pay = await readCol(lay.pay);
      if (window.__ocrDebug !== undefined) window.__ocrDebug = { lay, col }; // 테스트용
      return { screen_type: 'settlement', rows: buildSettlementRows(col, lay.lineH) };
    }

    // 결제 화면: 접수번호 + 최종 결제 금액(처리금액)만 읽음
    if (isPaymentScreen(lines)) return parsePaymentScreen(lines);

    // 완료 입력 화면: 접수번호 + 조치내용(처리결과)만 읽음
    if (isCompleteScreen(lines)) {
      const done = parseCompleteScreen(lines);
      const ar = actionRect(lines, canvas.width, canvas.height);
      if (ar) {
        await worker.setParameters({ tessedit_pageseg_mode: '7' /* 한 줄 */, preserve_interword_spaces: '1' });
        const { data: d2 } = await worker.recognize(cropEnhance(canvas, ar));
        done.result = cleanAction(d2.text) || done.result;
      }
      return done;
    }

    const result = parseOrderScreen(lines);

    // 2차: 주소 영역만 잘라서 다시 읽음 (길찾기 버튼, 빛 반사 영향 줄이기)
    const rect = addressRect(lines, canvas.width, canvas.height);
    if (rect) {
      await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      const { data: d2 } = await worker.recognize(cropEnhance(canvas, rect));
      result.address = cleanAddress(d2.text);
    }
    if (!result.address) result.address = addressFromLine(lines);

    // 3차(필요할 때만): 검색 열쇠인 전화 뒤 4자리를 못 찾았으면 그 영역만 다시 읽음
    if (!result.phone_last4) {
      const pr = phoneRect(lines, rect, canvas.width, canvas.height);
      if (pr) {
        await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
        const { data: d3 } = await worker.recognize(cropEnhance(canvas, pr, 2));
        result.phone_last4 = phoneFromText(d3.text);
      }
    }
    return result;
  } finally {
    statusCb = null;
  }
}
