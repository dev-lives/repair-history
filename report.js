// 월 내역 엑셀(.xlsx) 만들기와 메일 보내기 (사용자 요청 2026.12.21)
//  - 기준: 실적월 = 정산일(settle_seen) 기준. 정산일이 없는 기록은 방문일 → 저장한 때 (stats.js settleTime과 같음)
//  - 시트: 정산내역(그 달 모든 기록, 가능한 모든 칸) / 요약 / 정산 안 나온 오더
//  - 보내기 A: 공유창(Gmail 등) — 받는 주소는 클립보드에 복사
//    보내기 B: 내 구글 계정의 Apps Script 웹 앱으로 바로 발송 (설정에 주소·비밀번호가 있을 때)
//  - 엑셀 파일은 폰 안에서 만듦 (외부 라이브러리 없음, 압축 안 한 zip)
import { allRecords } from './db.js';
import { monthStats, settleTime, earnOf, salesOf, isSettled, SPECIAL_CALLS } from './stats.js';

const pad = n => String(n).padStart(2, '0');
const ymd = t => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const ymdhm = t => (t ? `${ymd(t)} ${pad(new Date(t).getHours())}:${pad(new Date(t).getMinutes())}` : '');
const monthOf = r => { const d = new Date(settleTime(r)); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const isCanceled = r => r.status === 'canceled' || r.canceled === true;
const fmtPhone = p => (!p ? '' : p.length === 11 ? `${p.slice(0, 3)}-${p.slice(3, 7)}-${p.slice(7)}`
  : p.length === 10 ? (p.startsWith('02') ? `${p.slice(0, 2)}-${p.slice(2, 6)}-${p.slice(6)}` : `${p.slice(0, 3)}-${p.slice(3, 6)}-${p.slice(6)}`) : p);

// 기록이 있는 달 목록 (최근 달부터). 이번 달은 기록이 없어도 넣음
export async function reportMonths() {
  const set = new Set((await allRecords()).map(monthOf));
  const now = new Date(); set.add(`${now.getFullYear()}-${pad(now.getMonth() + 1)}`);
  return [...set].sort().reverse();
}

/* ---------- 엑셀 파일 ---------- */
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
// 스타일 번호: 0 기본, 1 머리줄(굵게·배경), 2 금액(#,##0), 3 합계 금액(굵게), 4 굵게 글자, 5 줄바꿈 글자
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// 칸 값: 숫자 → 숫자 칸, {f:'SUM(..)'} → 수식, 그 외 → 글자
function cellXml(v, ref, style) {
  if (v == null || v === '') return style ? `<c r="${ref}" s="${style}"/>` : '';
  const s = style ? ` s="${style}"` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === 'object' && v.f) return `<c r="${ref}"${s}><f>${esc(v.f)}</f></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}
// sheet: { name, cols:[{w}], rows:[[{v,s}|v]], freeze:1, filter:true }
function sheetXml(sh) {
  const cols = sh.cols?.length ? `<cols>${sh.cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.w}" customWidth="1"/>`).join('')}</cols>` : '';
  const rows = sh.rows.map((row, ri) => `<row r="${ri + 1}">${row.map((c, ci) => {
    const o = c && typeof c === 'object' && !c.f ? c : { v: c };
    return cellXml(o.v, colName(ci) + (ri + 1), o.s);
  }).join('')}</row>`).join('');
  const pane = sh.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
  const last = Math.max(1, ...sh.rows.map(r => r.length));
  const filter = sh.filter && sh.rows.length > 1 ? `<autoFilter ref="A1:${colName(last - 1)}${sh.filterRows || sh.rows.length}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols}<sheetData>${rows}</sheetData>${filter}</worksheet>`;
}

// CRC32 + 압축 안 한 zip (xlsx는 zip 안의 XML 파일들)
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
export function zipStore(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); // UTF-8 이름
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true);
    c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const csize = central.reduce((n, b) => n + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export function buildXlsx(sheets) {
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${
    sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
    sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
  }<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${
    sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
  const root = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  return zipStore([['[Content_Types].xml', types], ['_rels/.rels', root], ['xl/workbook.xml', wb], ['xl/_rels/workbook.xml.rels', rels],
    ['xl/styles.xml', STYLES], ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)])]);
}

/* ---------- 월 보고서 ---------- */
const STATUS = { complete: '완료', received: '접수', canceled: '취소' };
const CALL = c => (c ? c + '콜' : '일반');
// 정산내역 칸: [제목, 폭, 값 함수, 금액 여부]
const COLS = [
  ['정산일', 11, r => r.settle_seen || ''],
  ['방문일', 11, r => r.visit_date || ''],
  ['접수번호', 9, r => r.order_no || ''],
  ['상태', 6, r => (isCanceled(r) ? '취소' : STATUS[r.status] || '')],
  ['정산', 6, r => (isSettled(r) ? '정산됨' : '정산 전')],
  ['콜 구분', 7, r => CALL(r.call_type)],
  ['전화 뒤4', 8, r => r.phone_last4 || ''],
  ['고객 휴대폰', 14, r => fmtPhone(r.phone)],
  ['주소', 40, r => r.address || ''],
  ['주소 확인', 8, r => (r.address ? (r.address_ok ? '확인됨' : '확인 안 됨') : '')],
  ['기사 입력 주소', 24, r => r.tech_address || ''],
  ['증상', 28, r => r.symptom || ''],
  ['비고', 40, r => r.remark || ''],
  ['조치내역', 22, r => r.action || ''],
  ['매출', 11, r => salesOf(r), true],
  ['부가세', 10, r => (r.vat ?? (salesOf(r) != null && r.amount != null ? r.amount - salesOf(r) : null)), true],
  ['처리금액', 11, r => r.amount ?? null, true],
  ['자재금액', 11, r => r.material ?? null, true],
  ['순익(매출-자재)', 12, r => { const e = earnOf(r); return e == null ? null : e * 2; }, true],
  ['기사순익', 11, r => earnOf(r), true],
  ['결제', 10, r => (r.pay_method ? r.pay_method + (r.pay_guess ? '(추정)' : '') : '')],
  ['메모', 30, r => r.memo || ''],
  ['저장일시', 16, r => ymdhm(r.created_at)],
  ['수정일시', 16, r => ymdhm(r.updated_at)],
];

// 한 달치 기록과 합계 (앱 '월별 내역' 화면과 엑셀이 같은 계산을 씀)
export async function monthData(month) {
  const all = await allRecords();
  const list = all.filter(r => monthOf(r) === month)
    .sort((a, b) => (settleTime(a) - settleTime(b)) || String(a.order_no || '').localeCompare(String(b.order_no || '')));
  const [y, m] = month.split('-').map(Number);
  const st = monthStats(all, new Date(y, m - 1, 15));
  const settled = list.filter(r => !isCanceled(r) && earnOf(r) != null);
  const pend = list.filter(r => !isCanceled(r) && !isSettled(r));
  const sum = (arr, f) => arr.reduce((t, r) => t + (f(r) || 0), 0);
  return { list, st, settled, pend, canceled: list.filter(isCanceled), y, m,
    sales: sum(settled, salesOf), material: sum(settled, r => r.material), amount: sum(settled, r => r.amount) };
}

export async function buildMonthReport(month) {
  const { list, st, y, m } = await monthData(month);
  const head = COLS.map(c => ({ v: c[0], s: 1 }));
  const body = list.map(r => COLS.map(([, , f, money]) => { const v = f(r); return money ? { v: v == null ? null : Math.round(v), s: 2 } : v; }));
  const ST = colName(COLS.findIndex(c => c[0] === '상태')); // 합계에서 취소와 정산 전은 뺌 (요약·앱 화면과 같게)
  const SE = colName(COLS.findIndex(c => c[0] === '기사순익')), rng = c => `${c}2:${c}${list.length + 1}`;
  const n = list.length, sumRow = COLS.map(([t, , , money], i) => (i === 0 ? { v: '합계', s: 1 } : money ? { v: n ? { f: `SUMIFS(${rng(colName(i))},${rng(ST)},"<>취소",${rng(SE)},"<>")` } : 0, s: 3 } : { v: '', s: 1 }));
  const main = { name: '정산내역', cols: COLS.map(c => ({ w: c[1] })), rows: [head, ...body, sumRow], freeze: 1, filter: true, filterRows: n + 1 };

  // 요약: 앱 첫 화면 카드와 같은 계산 (정산 전 제외, P·N·PC콜은 오더 수에서만 빼고 취소는 오더 수에 넣음)
  const settled = list.filter(r => !isCanceled(r) && earnOf(r) != null);
  const sum = (arr, f) => arr.reduce((t, r) => t + (f(r) || 0), 0);
  const pays = ['카드', '통장', '현금', '미수'];
  const pend = list.filter(r => !isCanceled(r) && !isSettled(r));
  const L = (a, b, s) => [{ v: a, s: 4 }, b == null ? '' : typeof b === 'number' ? { v: Math.round(b), s: s ?? 2 } : b];
  const summary = { name: '요약', cols: [{ w: 26 }, { w: 18 }], rows: [
    [{ v: `${y}년 ${m}월 실적 (정산일 기준)`, s: 1 }, { v: '', s: 1 }],
    L('만든 날', ymdhm(Date.now())),
    L('기사순익 합계', st.earn),
    L(st.company ? '단가 (업무폰 단가에 맞춤)' : '단가 (기사순익 ÷ (일반 + 취소) 오더 수)', st.unitPrice),
    L('정산된 오더 수', settled.length, 0),
    L(' - 일반', st.normal, 0),
    L(' - P·N·PC콜 (단가 계산에서 오더 수 제외)', st.special, 0),
    ...['P', 'N', 'PC'].map(c => L(`   · ${c}콜`, settled.filter(r => r.call_type === c).length, 0)),
    L('매출 합계', sum(settled, salesOf)),
    L('부가세 합계', sum(settled, r => r.vat ?? (r.amount != null ? r.amount - salesOf(r) : 0))),
    L('처리금액 합계 (매출+부가)', sum(settled, r => r.amount)),
    L('자재금액 합계', sum(settled, r => r.material)),
    L('순익 합계 (매출-자재)', st.earn * 2),
    ...pays.map(p => L(`결제 ${p} (처리금액)`, sum(settled.filter(r => r.pay_method === p), r => r.amount))),
    ...(settled.some(r => r.pay_guess) ? [L('   · 그중 화면에 안 보여 통장으로 추정한 금액', sum(settled.filter(r => r.pay_guess), r => r.amount))] : []),
    L('결제 미확인 (처리금액)', sum(settled.filter(r => !pays.includes(r.pay_method)), r => r.amount)),
    L('정산 전 오더 (정산 화면에 아직 안 나옴)', pend.length, 0),
    L('취소 오더 (단가 계산의 오더 수에 포함)', list.filter(isCanceled).length, 0),
    L('이 달 전체 기록', list.length, 0),
    [],
    ['※ 실적월은 정산일 기준입니다. 정산일은 처리실적 화면이면 처리한 다음 날, 지난정산 화면이면 처음 보인 사진의 촬영일입니다. 정산일이 없는 기록은 방문일 기준.'],
  ] };
  const PC = [0, 1, 2, 5, 6, 7, 8, 10, 11, 12, 21]; // 정산 전 시트에 넣을 칸
  const pending = { name: '정산 안 나온 오더', cols: PC.map(i => ({ w: COLS[i][1] })), freeze: 1, rows: [
    PC.map(i => ({ v: COLS[i][0], s: 1 })),
    ...pend.map(r => PC.map(i => COLS[i][2](r))),
    ...(pend.length ? [] : [['정산 전 오더가 없어요.']]),
  ] };
  const blob = buildXlsx([main, summary, pending]);
  const file = new File([blob], `수리이력_${month}.xlsx`, { type: blob.type });
  return { file, count: list.length, stats: st, pending: pend.length, month: `${y}년 ${m}월` };
}

const mailText = r => ({
  subject: `[수리이력] ${r.month} 내역 (${r.count}건)`,
  body: `${r.month} 수리이력 내역입니다 (정산일 기준).\n기사순익 ${r.stats.earn.toLocaleString()}원 · 단가 ${r.stats.unitPrice != null ? r.stats.unitPrice.toLocaleString() + '원' : '-'}\n`
    + `정산된 오더 ${r.stats.normal + r.stats.special}건(일반 ${r.stats.normal}, P·N·PC콜 ${r.stats.special}) · 취소 ${r.stats.canceled}건 · 정산 전 ${r.pending}건\n첨부: ${r.file.name}`,
});

// A: 공유창. 받는 주소는 클립보드에 복사(공유로는 받는 사람을 미리 넣을 수 없음). 공유가 안 되면 내려받기 + 메일 화면
export const shareReport = (r, email) => shareFile({ file: r.file, ...mailText(r) }, email);
export async function shareFile({ file, subject, body }, email) {
  if (navigator.canShare?.({ files: [file] })) {
    try { if (email) await navigator.clipboard.writeText(email); } catch {}
    try { await navigator.share({ files: [file], title: subject, text: body }); return 'share'; }
    catch (err) { if (err.name === 'AbortError') return 'cancel'; }
  }
  downloadFile(file);
  // 저장과 동시에 메일 앱을 열면 다운로드 확인 창이 사라짐 → 저장만 하고 안내 (메일은 'Gmail로 보내기' 버튼으로)
  return 'download';
}

// Gmail(기본 메일 앱) 바로 열기: 엑셀은 다운로드 폴더에 저장하고, 받는 사람·제목·내용이 채워진 메일 화면을 엶.
// 웹 앱에서는 메일 앱에 파일을 직접 붙일 수 없어서 첨부는 사람이 📎로 함
// 받는 사람·제목·내용이 채워진 메일 화면(Gmail 등 기본 메일 앱)을 엶. 웹 앱은 메일 앱에 파일을 붙일 수 없어서 첨부는 📎로.
// (12.21-6) 저장과 동시에 열면 안드로이드 다운로드 확인 창이 사라져 파일이 안 받아졌음 → 저장과 열기를 두 단계로 나눔
export const openMailCompose = (r, email) => composeFile({ file: r.file, ...mailText(r) }, email);
export function composeFile({ file, subject, body }, email) {
  location.href = `mailto:${email}?subject=${encodeURIComponent(subject)}`
    + `&body=${encodeURIComponent(body + '\n\n(📎 → 파일 첨부 → 다운로드 → ' + file.name + ')')}`;
}

export function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const toB64 = async blob => { const b = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };

// B: 내 구글 계정의 Apps Script 웹 앱으로 바로 발송 (아래 MAIL_SCRIPT 코드)
// content-type을 text/plain으로 보내야 브라우저가 사전 확인(CORS preflight)을 하지 않음
export const sendReportByScript = (r, cfg) => sendFileByScript({ file: r.file, ...mailText(r) }, cfg);
// 월 내역 엑셀과 백업 파일이 같은 설정을 씀. 12.26 이전에 붙여넣은 스크립트는 mime을 모르고 엑셀로 표시해 보내지만 파일 이름과 내용은 그대로 감
export async function sendFileByScript({ file, subject, body }, { url, token, email }) {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 60000);
  try {
    const res = await fetch(url, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, to: email, subject, body, filename: file.name, mime: file.type, b64: await toB64(file) }) });
    const out = await res.json().catch(() => null);
    if (!out) throw new Error(`발송 스크립트 응답을 못 읽음 (${res.status}) — 웹 앱 배포 주소·액세스 권한(모든 사용자)을 확인`);
    if (!out.ok) throw Object.assign(new Error(out.error || '발송 실패'), { refused: true });
    return out;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('시간 초과 — 인터넷이나 스크립트 주소를 확인');
    if (e instanceof TypeError) throw new Error('발송 스크립트에 연결 못 함 — 주소가 /exec 로 끝나는지 확인');
    throw e;
  } finally { clearTimeout(timer); }
}

// 구글 Apps Script 발송 코드 (앱 안에 넣어 둠: 파일을 내려받는 사이 복사 권한이 사라져 '아무 반응 없음'이 되던 문제, 12.21-7)
export const MAIL_SCRIPT = `// ===== 수리이력 앱 → 내 Gmail로 엑셀 바로 발송 (설정은 처음 한 번만) =====
// 1. PC 브라우저에서 이 주소 열기 (구글 로그인):  https://script.google.com/home/projects/create
// 2. 화면에 있는 글을 전부 지우고 (Ctrl+A → Delete) 이 코드 전체를 붙여넣기 → Ctrl+S 저장
// 3. 오른쪽 위 파란 [배포] → [새 배포] → 왼쪽 톱니바퀴 → [웹 앱]
//    '다음 사용자로 실행' = 나,  '액세스 권한이 있는 사용자' = 모든 사용자 → [배포]
// 4. [액세스 승인] → 내 구글 계정 선택 → '확인되지 않은 앱'이 나오면 [고급] → [… (안전하지 않음)으로 이동] → [허용]
// 5. '웹 앱' 주소 (https://script.google.com/macros/s/…/exec) 옆 [복사]
//    → 폰 수리이력 앱 설정 → 바로 발송 설정하기 → 5번 칸에 붙여넣기 → 6번 시험 발송
// ※ 아래 TOKEN은 앱이 만들어 넣은 발송 비밀번호예요. 구글 비밀번호가 아니고, 고치지 않아도 돼요.

const TOKEN = '%TOKEN%';

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.token !== TOKEN) return out({ ok: false, error: '발송 비밀번호가 달라요' });
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(d.to || '')) return out({ ok: false, error: '받는 메일 주소를 확인해 주세요' });
    const blob = Utilities.newBlob(Utilities.base64Decode(d.b64),
      d.mime || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', d.filename || '수리이력.xlsx');
    MailApp.sendEmail({ to: d.to, subject: d.subject || '수리이력', body: d.body || '', attachments: [blob] });
    return out({ ok: true, left: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
