// 기사순익·단가 계산 (사용자 정의 2026.12.15)
//  - 순익 = 매출(정산 금액 맨 윗줄, 부가세 뺀 금액) − 자재금액
//  - 기사순익 = 순익 ÷ 2 (회사와 50:50)
//  - 단가 = 이번 달 기사순익 합 ÷ 오더 수. P콜·N콜·PC콜은 오더 수에서 뺌 (기사순익 합에는 넣음)
//    취소 표시한 오더는 오더 수에 넣음 (금액은 0, 콜 구분과 상관없이. 사용자 2026.12.25)
//    업무폰 띠에서 회사가 센 오더 수를 구했으면(band.js) 그 수 + 그 뒤에 늘어난 오더 (사용자 2026.12.26)
//  - 기간: 이번 달 1일 ~ 말일. 정산일 기준(사용자 2026.12.21) = 지난정산 화면에 처음 보인 사진의 촬영일(settle_seen). 처리실적 화면이면 처리한 다음 날(2026.12.28).
//    정산 확인일이 없는 예전 기록은 방문일(없으면 저장한 때)
//  - 정산 금액이 아직 없는 오더(접수만 저장)는 '정산 전'으로 따로 셈

import { loadCounts, matchBand, ordersNow, putCounts } from './band.js';

export const SPECIAL_CALLS = new Set(['P', 'N', 'PC']);

// 기록 날짜: 방문일이 있으면 방문일, 없으면 저장한 때
export function recordTime(r) {
  const t = r.visit_date ? new Date(r.visit_date + 'T00:00:00').getTime() : NaN;
  return Number.isFinite(t) ? t : (r.created_at || 0);
}

// 매출(공급가). 예전 기록처럼 처리금액(매출+부가)만 있으면 부가세 10%로 되돌려 계산
// 실적월을 정하는 날짜: 정산 확인일 → 없으면 방문일 → 저장한 때
export function settleTime(r) {
  const t = r.settle_seen ? new Date(r.settle_seen + 'T00:00:00').getTime() : NaN;
  return Number.isFinite(t) ? t : recordTime(r);
}

export function salesOf(r) {
  if (r.sales != null) return r.sales;
  if (r.amount == null) return null;
  if (r.vat != null) return r.amount - r.vat;
  return Math.round(r.amount / 1.1);
}

// 정산이 끝난 기록만 계산: 정산 표에서 들어온 금액(amount_src=settle), 매출이 있거나 자재 칸이 있는 기록(예전 정산 저장분).
// 접수 화면 오더내역 금액만 있는 기록은 자재가 빠져 있어 기사순익이 부풀려짐 → '정산 전'으로 봄 (검수 2026.12.15: 700721)
export function isSettled(r) {
  return r.amount_src === 'settle' || r.sales != null || (r.material != null && r.amount != null);
}

export function earnOf(r) {
  if (!isSettled(r)) return null;
  const s = salesOf(r);
  if (s == null) return null;
  return (s - (r.material || 0)) / 2;
}

const isCx = r => r.status === 'canceled' || r.canceled === true;
const dayStr = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

// 띠를 찍은 다음 날부터 새로 받은 오더. 띠를 읽은 날 저장한 것은 띠와 같이 불러온 옛 오더일 수 있고, 방문일이 띠 이전이면 뒤늦게 찍은 옛 오더라 뺌
const isFresh = (r, c) => { const d = dayStr(r.created_at || 0); return d > c.d && d !== c.at && !(r.visit_date && r.visit_date <= c.d); };

// 띠에서 읽은 { lo, hi, n, unit, date, t }를 기록과 맞춰 보고, 맞으면 그 달의 오더 수로 남김. 반환: 총액까지 딱 맞았는지
// 월초나 옛 캡처에는 지난달 띠가 보일 수 있음 → 이번 달과 딱 맞지 않으면 지난달과 딱 맞는지 먼저 봄
export function useBand(band, records) {
  const m = band.date.slice(0, 7), last = dayStr(new Date(+m.slice(0, 4), +m.slice(5) - 1, 0));
  const tries = [[m, band.date], [last.slice(0, 7), last]].map(([month, date]) => {
    const mine = records.filter(r => dayStr(settleTime(r)).slice(0, 7) === month);
    const rows = mine.filter(r => !isCx(r) && earnOf(r) != null).map(r => ({ no: r.order_no, day: dayStr(settleTime(r)), visit: r.visit_date, earn: earnOf(r), normal: !SPECIAL_CALLS.has(r.call_type) }));
    return { month, date, mine, rows, got: matchBand(band, date, rows) };
  });
  const hit = tries.find(x => x.got?.exact) || (tries[0].got && tries[0]);
  if (!hit) return false;
  const c = { d: hit.date, at: dayStr(band.at) }, normal = hit.rows.filter(r => r.normal).length;
  putCounts({ [hit.month]: { ...c, t: band.t, n: hit.got.n, normal, special: hit.rows.length - normal, canceled: hit.mine.filter(r => isCx(r) && !isFresh(r, c)).length } });
  return hit.got.exact;
}

export function monthStats(records, now = new Date()) {
  const from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const to = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const out = { month: now.getMonth() + 1, earn: 0, unitPrice: null, normal: 0, special: 0, unsettled: 0, settled: 0, canceled: 0, orders: 0, company: false };
  const c = loadCounts()[dayStr(from).slice(0, 7)]; let fresh = 0;
  for (const r of records) {
    const t = settleTime(r);
    if (t < from || t >= to) continue;
    if (isCx(r)) { out.canceled++; if (c && isFresh(r, c)) fresh++; continue; }
    const e = earnOf(r);
    if (e == null) { out.unsettled++; continue; }
    out.settled++;
    out.earn += e;
    if (SPECIAL_CALLS.has(r.call_type)) out.special++; else out.normal++;
  }
  out.earn = Math.round(out.earn);
  const own = out.normal + out.canceled;
  const orders = c && out.settled ? ordersNow(c, { normal: out.normal, special: out.special, canceled: out.canceled - fresh, fresh }) : 0;
  out.company = orders >= 1;
  out.orders = out.company ? orders : own;
  out.unitPrice = out.orders ? Math.round(out.earn / out.orders) : null;
  return out;
}
