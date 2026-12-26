// 업무폰 화면 오른쪽 위 띠의 총액·단가로 '회사가 센 오더 수'를 구함 (사용자 결정 2026.12.26)
//  - 총액과 단가는 셈에만 쓰고 저장하지 않음. 남기는 것은 오더 수뿐
//  - 총액 ÷ 단가는 정수여야 하므로, 숫자를 하나라도 잘못 읽으면 거의 다 여기서 걸러짐

// "₩6,809,22"처럼 화면 끝에서 잘린 총액도 받음 → 쉼표 자리로 빠진 자릿수를 알아내 범위로. 반환: { v, miss } (빠진 자리는 0)
function parseTotal(s) {
  const g = String(s ?? '').replace(/[.·]/g, ',').replace(/[^\d,]/g, '').split(',');
  if (g.length === 2 && g[0].length === 3 && g[1].length === 3) return { v: Number(g[0] + g[1]), miss: 0 }; // 백만 원이 안 되는 월초
  if (g.length < 2 || !/^\d{1,3}$/.test(g[0]) || g[1].length !== 3 || g.length > 4) return null;
  while (g.length < 3) g.push(''); // 백만 단위인데 "5,389"까지만 보임
  if (g[2].length > 3 || (g.length === 4 && g[3])) return null;
  const miss = 3 - g[2].length;
  return { v: Number(g[0] + g[1] + g[2] + '0'.repeat(miss)), miss };
}

// 총액(보이는 데까지)과 단가 → { lo, hi, unit, n } 또는 null
export function companyCount(total, unit) {
  const t = parseTotal(total), u = Number(String(unit ?? '').replace(/\D/g, ''));
  if (!t || !(u >= 10000 && u <= 2000000)) return null;
  const fits = v => {
    const hi = v + 10 ** t.miss - 1, n = Math.round((v + hi) / 2 / u), slack = n / 2 + 1; // 단가는 원 단위 반올림 → n배 하면 최대 n/2원 차이
    // 몇 건 안 될 때는 우연히 맞을 수 있고 빠진 취소도 거의 없음
    return n >= 5 && n <= 400 && n * u >= v - slack && n * u <= hi + slack ? { lo: v, hi, unit: u, n } : null;
  };
  const ok = fits(t.v);
  if (ok || t.miss > 1) return ok;
  // 화면 위에 겹친 빨간 숫자([15]) 때문에 총액 한 자리가 틀리게 읽힘 → 천 원·백 원 자리 하나만 바꿔서 딱 맞으면 그 값. 오더 수는 바뀌지 않음
  const found = [];
  for (const p of [1000, 100]) for (let d = 0; d < 10; d++) { const f = fits(t.v + (d - Math.floor(t.v / p) % 10) * p); if (f) found.push(f); }
  return found.length === 1 ? found[0] : null;
}

/* ---------- 달마다 회사가 센 오더 수 ---------- */
// 저장 모양: { '2026-12': { d: 띠를 찍은 날, t: 찍은 시각, at: 앱이 읽은 날, n: 그때의 오더 수, normal·special·canceled: 그때 앱에 있던 일반·P/N/PC콜·취소 수 } }
const KEY = 'orderCounts';
const valid = (m, c) => /^\d{4}-\d{2}$/.test(m) && c && Number.isFinite(c.n) && c.n > 0 && c.n <= 400 && /^\d{4}-\d{2}-\d{2}$/.test(c.d) && Number.isFinite(c.t) && Number.isInteger(c.normal) && Number.isInteger(c.canceled) && Number.isInteger(c.special);
export function loadCounts() {
  try { return Object.fromEntries(Object.entries(JSON.parse(globalThis.localStorage?.getItem(KEY) || '{}') || {}).filter(([m, c]) => valid(m, c))); } catch { return {}; }
}
// 더 나중에 찍은 띠만 남김. restore: 백업 복원 (같은 띠면 폰에 있는 값이 우선)
export function putCounts(more, restore = false) {
  const all = loadCounts();
  for (const [m, c] of Object.entries(more || {})) {
    if (!valid(m, c) || all[m]?.t > c.t || (restore && all[m]?.t === c.t)) continue;
    all[m] = { d: c.d, t: c.t, at: String(c.at || c.d), n: c.n, normal: c.normal, special: c.special, canceled: c.canceled };
  }
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* 저장 공간이 모자라면 예전 방식대로 셈 */ }
}
const pad = n => String(n).padStart(2, '0'), dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// 띠의 총액에 앱의 어느 오더까지 들어 있는지 가려냄. rows: [{ no, day 정산일, visit, earn, normal }] → { n, exact }
//  업무폰 총액은 마감한 다음 날 낮에야 바뀌기도 함(2026.12.15·12.24 사진) → 최근 정산된 것부터 빼 보고 총액과 맞는 데서 멈춤
//  앱에 없는 오더가 있으면(달 중간부터 씀, 안 찍은 정산) 회사 오더 수를 그대로 쓰면 단가가 너무 낮아짐 → 앱에 있는 순익 몫만큼만(순익 ÷ 회사 단가, 소수)
export function matchBand(band, date, rows) {
  const tol = band.n / 2 + 2, sum = a => a.reduce((t, r) => t + r.earn, 0);
  const inside = rows.filter(r => r.day <= date).sort((a, b) => b.day.localeCompare(a.day) || String(b.visit || '').localeCompare(String(a.visit || '')) || String(b.no || '').localeCompare(String(a.no || '')));
  const fits = left => left >= band.lo - tol && left <= band.hi + tol;
  const total = sum(inside); let out = [];
  if (total > band.hi + tol) {
    let left = total, k = 0;
    while (k < inside.length && left > band.hi + tol) left -= inside[k++].earn;
    out = inside.slice(0, k);
    if (!fits(left)) { const one = inside.filter(r => fits(total - r.earn)); if (one.length === 1) out = one; } // 처리실적(마감 전)에만 있던 오더 하나
    const from = dayOf(Date.parse(date + 'T00:00:00') - 4 * 86400e3);
    if (out.some(r => r.day < from)) return null;
  }
  const left = total - sum(out);
  if (left < band.lo * 0.2) return null; // 앱에 기록이 거의 없음
  const exact = fits(left), n = exact ? band.n : left / band.unit;
  const waiting = rows.filter(r => r.normal && (r.day > date || out.includes(r))).length; // 회사 셈에 아직 없는 오더
  return { n: n + waiting, exact };
}

// 띠를 읽은 뒤 기록이 바뀐 만큼 더하고 뺌. now: { normal, special, canceled, fresh } (fresh = 띠 뒤에 새로 받은 오더의 취소)
export function ordersNow(c, now) {
  let dn = now.normal - c.normal, dc = now.canceled - c.canceled;
  const ds = now.special - c.special;
  if (dn * ds < 0) dn += Math.sign(ds) * Math.min(Math.abs(dn), Math.abs(ds)); // 콜 구분만 고친 것 → 회사 셈은 그대로
  if (dn < 0 && dc > 0) { const m = Math.min(-dn, dc); dn += m; dc -= m; } // 일반이 취소로 바뀐 것
  if (dn < 0) dn *= Math.min(1, c.n / c.normal); // 앱에 있는 몫만 센 달은 지운 오더도 그 몫만큼만
  const hidden = Math.max(0, c.n - c.normal - c.canceled); // 회사는 셌지만 앱에 표시되지 않은 오더 → 나중에 취소로 표시해도 두 번 세지 않음
  return c.n + dn + (dc > 0 ? Math.max(0, dc - hidden) : dc) + now.fresh;
}
