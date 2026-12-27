// 주소 확인: 행정안전부 도로명주소 검색 API로 "도로명 + 건물번호"가 실제로 있는 주소인지 확인하고,
// OCR이 도로명을 조금 틀리게 읽었으면 실제 도로명으로 고침.
// 저장되는 주소는 업무폰 표기(구 이름 없음, 상세 문구 포함)를 그대로 두고 도로명·번호 부분만 바꿈.

const KEY = 'U01TX0FVVEgyMDI2MTIwNTIzMTMyMzEyMTQ5NTc='; // 승인키 (dev-lives.github.io 등록, 운영용)
const API = 'https://business.juso.go.kr/addrlink/addrLinkApi.do';
const API_JSONP = 'https://business.juso.go.kr/addrlink/addrLinkApiJsonp.do';

// "…행복로39번길 8-15 …" → { city, road, bno, start, end }
// city: 도로명 앞의 시·군·구 단어들(검색어로 씀), start/end: 원문에서 "도로명 건물번호"가 차지하는 위치
const RE_ROAD = /([가-힣A-Za-z0-9.]{1,20}?(?:대로|로|길)(?:\s?\d{1,4}(?:번)?(?:안)?길)?)\s?(\d{1,5}(?:-\d{1,4})?)(?![\dA-Za-z-]|번|길|로)/;
const RE_ROAD_LOOSE = /([가-힣][가-힣0-9]{1,11})\s(\d{1,5}(?:-\d{1,4})?)(?![\dA-Za-z-]|번|길|로|동|호|층|차)/;
// 글자 단위 줄바꿈 때문에 도로명 조각이 두 번 붙은 것("행복로685번3길685번3길 6") → 한 번만
export function dedupRoad(addr) {
  return (addr || '').replace(/(\d{1,4}번\d{0,2}안?길)\1+/g, '$1').replace(/([가-힣]{2,}(?:대로|로|길))\1+/g, '$1');
}
export function splitAddress(addr) {
  const s = (addr || '').trim();
  // 도로명 끝 글자(로·길)까지 잘못 읽은 경우("안남로"→"햄복도")를 위해, 못 찾으면 "한글 낱말 + 건물번호" 꼴로 한 번 더
  const m = RE_ROAD.exec(s) || RE_ROAD_LOOSE.exec(s);
  if (!m) return null;
  const before = s.slice(0, m.index).trim().split(/\s+/).filter(Boolean);
  const city = before.filter(w => /[시군구]$/.test(w) && !/^(서울|부산|대구|인천|광주|대전|울산|세종)?특별|광역/.test(w)).slice(-2).join(' ');
  return { city, road: m[1].replace(/\s+/g, ''), bno: m[2], start: m.index, end: m.index + m[0].length };
}

export function editDist(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const cur = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] !== b[j - 1])); prev = d[j]; d[j] = cur; }
  }
  return d[b.length];
}

// 같은 길인데 건물 번호가 확실히 다른지. 잘못 읽은 같은 주소일 수 있으면 다르다고 하지 않음:
//  한 글자 차이, '-'가 빠지거나 밀린 번호(12-1 → 121), 뒤에 층·호·동이 붙은 번호("45 3층" → "453층")
export function otherBuilding(a, b) {
  const x = splitAddress(a), y = splitAddress(b);
  if (!x || !y) return false;
  const nums = s => s.replace(/\D+/g, ' ').trim();
  if (nums(x.road) !== nums(y.road) || editDist(x.road, y.road) > 1) return false;
  const forms = (p, addr) => {
    const n = p.bno.replace('-', ''), glued = { 층: 2, 호: 4, 동: 3 }[(addr || '').trim()[p.end]] || 0;
    return Array.from({ length: Math.min(glued, n.length - 1) + 1 }, (_, k) => n.slice(0, n.length - k));
  };
  const alike = (m, n) => m.startsWith(n) || n.startsWith(m) || editDist(m, n) <= 1;
  return !forms(x, a).some(m => forms(y, b).some(n => alike(m, n)));
}

// 검색 결과(juso 배열) 중 읽은 도로명·번호와 맞는 것 고르기
export function pickMatch(parts, list) {
  let best = null;
  for (const j of list || []) {
    const bno = j.buldSlno && j.buldSlno !== '0' ? `${j.buldMnnm}-${j.buldSlno}` : `${j.buldMnnm}`;
    if (bno !== parts.bno) continue;
    const rn = (j.rn || '').replace(/\s+/g, '');
    const dist = editDist(parts.road, rn);
    // 도로명 글자 수의 1/4까지(최소 1자) 틀린 것만 같은 도로로 인정
    if (dist > Math.max(1, Math.floor(rn.length / 4))) continue;
    // 숫자가 다른 길(39번길 ↔ 30번길)은 둘 다 실제로 있을 수 있어 글자 오독으로 보지 않음
    if (rn.replace(/\D/g, '') !== parts.road.replace(/\D/g, '')) continue;
    if (best && dist === best.dist && rn !== best.rn) { best.tie = true; continue; }
    if (!best || dist < best.dist) best = { dist, rn, bno, roadAddr: j.roadAddr, bdNm: j.bdNm || '' };
  }
  return best?.tie ? null : best; // 비슷한 길이 둘이면 고르지 않음
}

// 시·도 이름을 두 글자로 맞춤 (인천광역 → 인천, 충청북도 → 충북, 전북특별자치도 → 전북)
const SIDO2 = { 충청북도: '충북', 충청남도: '충남', 전라북도: '전북', 전북특별자치도: '전북', 전라남도: '전남', 경상북도: '경북', 경상남도: '경남' };
export function sidoOf(text) {
  const w = String(text || '').trim().split(/\s+/)[0] || '';
  if (!/^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청|충북|충남|전라|전북|전남|경상|경북|경남|제주)/.test(w)) return '';
  return SIDO2[w] || w.slice(0, 2);
}

// 건물 이름 고치기: 주소 자료의 건물명(bdNm)과 비슷한 글자 덩어리가 있으면 그 이름으로 바꿈
// 예: "화영패스" → "화영팰리스", "일스 콜테이트소사역" → "힐스테이트소사역", "부평\\1타워" → "부평MH타워"
// 동·호·층 앞까지만 보고, 기호 잡티는 빼고 비교. 글자 수의 40%까지 틀린 것만 고침
const keep = s => s.replace(/[^가-힣A-Za-z0-9]/g, '');
export function fixBuilding(rest, bdNm) {
  const bd = keep(bdNm || '');
  if (bd.length < 3 || keep(rest).includes(bd)) return null;
  const cut = rest.search(/\s[A-Za-z0-9^]{1,4}\s?(?:동|호|층)(?![가-힣])/);
  const region = cut < 0 ? rest : rest.slice(0, cut);
  const limit = Math.max(1, Math.floor(bd.length * 0.4));
  // 낱말 경계(띄어쓰기)에서 시작하고 끝나는 덩어리만 후보
  const starts = [], ends = [];
  for (let i = 0; i < region.length; i++) {
    if (!/\s/.test(region[i]) && (i === 0 || /\s/.test(region[i - 1]))) starts.push(i);
    if (!/\s/.test(region[i]) && (i === region.length - 1 || /\s/.test(region[i + 1]))) ends.push(i + 1);
  }
  let best = null;
  for (const i of starts) for (const e of ends) {
    if (e <= i) continue;
    const w = keep(region.slice(i, e));
    if (Math.abs(w.length - bd.length) > limit) continue;
    const d = editDist(w, bd);
    if (d <= limit && (!best || d < best.d)) best = { d, i, e };
  }
  if (!best || best.d === 0) return null;
  return rest.slice(0, best.i) + bdNm.replace(/\s+/g, '') + rest.slice(best.e);
}

const bnoOf = j => (j.buldSlno && j.buldSlno !== '0' ? `${j.buldMnnm}-${j.buldSlno}` : `${j.buldMnnm}`);
// 건물번호가 같거나 숫자 한 자리만 다름 (212 ↔ 272)
function bnoClose(a, j) {
  const b = bnoOf(j);
  return a.length === b.length && [...a].filter((c, i) => c !== b[i]).length <= 1;
}
// 건물번호 뒤에 오는 건물 이름: 한글 3글자 이상 이어진 첫 덩어리 (앞쪽 잡티 "구ㅎ4"는 버림, 동·호·층으로 끝나는 건 제외)
export function buildingName(rest) {
  const m = (rest || '').replace(/\s+/g, ' ').match(/[가-힣]{3,}/g) || [];
  const w = m.find(x => !/^\d|[동호층]$/.test(x) && !/^(오늘|남음)/.test(x));
  return w ? w.slice(-8) : null;
}

async function call(keyword) {
  const q = new URLSearchParams({ confmKey: KEY, currentPage: '1', countPerPage: '50', keyword, resultType: 'json' });
  try {
    const r = await fetch(`${API}?${q}`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    return (await r.json()).results;
  } catch {
    // 브라우저가 막으면(CORS) JSONP 방식으로 한 번 더
    return new Promise((resolve, reject) => {
      const cb = '__juso' + Date.now() + Math.floor(Math.random() * 1e6);
      const s = document.createElement('script');
      const done = () => { delete window[cb]; s.remove(); };
      window[cb] = data => { done(); resolve(data.results); };
      s.onerror = () => { done(); reject(new Error('주소 확인 서버에 연결하지 못했어요')); };
      s.src = `${API_JSONP}?${q}&callback=${cb}`;
      document.head.appendChild(s);
      setTimeout(() => { if (window[cb]) { done(); reject(new Error('주소 확인 시간 초과')); } }, 8000);
    });
  }
}

// 찾은 주소(hit)로 도로명·번호와 건물 이름을 고친 결과
function fixed(addr, parts, hit) {
  const s = addr.trim(), rest = s.slice(parts.end), bfix = fixBuilding(rest, hit.bdNm);
  const head = hit.rn === parts.road && hit.bno === parts.bno ? s.slice(0, parts.end) : s.slice(0, parts.start) + `${hit.rn} ${hit.bno}`;
  return { status: hit.rn === parts.road && hit.bno === parts.bno && !bfix ? 'verified' : 'corrected', address: head + (bfix ?? rest), official: hit.roadAddr, building: bfix ? hit.bdNm : undefined };
}
// 시·도가 다르면 같은 도로명이라도 다른 주소 (예: 거제 청마로)
const inSido = (list, sido) => (list || []).filter(j => !sido || sidoOf(j.roadAddr) === sido);
// 시·군·구까지 맞는지. 인천 서구는 2026.7에 서해구·검단구로 나뉨. 한 글자짜리(깨진 '구')는 보지 않음
const inCity = (city, roadAddr) => city.split(' ').map(w => w.replace(/^(서울|경기|인천)(특별시|특별|광역시|광역|도)?(?=[가-힣]{2})/, '')).filter(w => w.length > 1)
  .every(w => roadAddr.includes(w) || (w === '서구' && /^인천.*(서해구|검단구)/.test(roadAddr)));
const serverError = res => (res?.common?.errorCode && res.common.errorCode !== '0' ? new Error(res.common.errorMessage) : null);

// 지번 주소("행복동 12-3"): 동 이름과 번지가 똑같이 있는지
const isLot = parts => /[가-힣](동|리)$/.test(parts.road);
function pickLot(parts, list, sido) {
  const same = isLot(parts) && sido && parts.city ? inSido(list, sido).filter(j => inCity(parts.city, j.roadAddr) && (j.liNm || j.emdNm) === parts.road && (j.lnbrSlno && j.lnbrSlno !== '0' ? `${j.lnbrMnnm}-${j.lnbrSlno}` : `${j.lnbrMnnm}`) === parts.bno) : [];
  return same.length ? { dist: 0, rn: parts.road, bno: parts.bno, roadAddr: same[0].roadAddr, bdNm: same.length === 1 ? same[0].bdNm || '' : '' } : null;
}

// 1) 읽은 그대로 검색. exact: 도로명이 글자까지 똑같은 것만
async function findAsRead(parts, sido, call, exact = false, strict = false) {
  const pick = list => pickLot(parts, list, sido) || pickMatch(parts, exact ? (list || []).filter(j => (j.rn || '').replace(/\s+/g, '') === parts.road) : list);
  let res = await call(`${parts.city} ${parts.road} ${parts.bno}`.trim()); const e = serverError(res); if (e) throw e;
  let hit = pick(exact ? inSido(res?.juso, sido) : res?.juso);
  // 1-1) 구 이름이 바뀐 곳(2026.7 인천 서구 → 서해구·검단구 등)은 구 이름을 빼고 도로명+번호로 다시 (같은 시·도만)
  if (!hit && parts.city) { res = await call(`${parts.road} ${parts.bno}`); const e = strict && serverError(res); if (e) throw e; hit = pick(inSido(res?.juso, sido)); }
  return hit;
}
// 비슷한 도로명까지 넓혀서 찾기
async function findAlike(addr, parts, sido, call) {
  if (isLot(parts)) return null; // 지번 주소를 이름이 비슷한 도로명으로 바꾸지 않음 (행복동 1 → 행복로 1)
  // 2) 도로명 앞 2글자 + 건물번호로 넓혀서 비슷한 도로명 찾기 (OCR이 도로명 일부를 틀린 경우)
  if (parts.road.length >= 3) {
    let res = await call(`${parts.city} ${parts.road.slice(0, 2)} ${parts.bno}`.trim()), hit = pickMatch(parts, res?.juso);
    if (!hit && parts.city) {
      res = await call(`${sido} ${parts.road.slice(0, 2)} ${parts.bno}`.trim());
      hit = pickMatch(parts, inSido(res?.juso, sido));
    }
    if (hit) return hit;
  }
  // 3) 도로명을 많이 틀린 경우: 건물 이름(예: "금호타운")으로 찾아서, 건물번호가 같거나 한 자리만 다르고
  //    도로명도 비슷한 후보가 딱 하나면 그 주소로 봄 (예: "햄복도 212 …행복타운" → "행복로 272")
  const bld = buildingName(addr.slice(parts.end)); if (!bld) return null;
  let res = await call(`${parts.city} ${bld}`.trim());
  if (!res?.juso?.length && parts.city) res = await call(`${sido} ${bld}`.trim());
  const near = inSido(res?.juso, sido).filter(j => (j.bdNm || '').replace(/\s/g, '').includes(bld) && bnoClose(parts.bno, j)
    && editDist(parts.road, (j.rn || '').replace(/\s+/g, '')) <= Math.max(1, (j.rn || '').length * 0.7)); // 길 이름이 전혀 다르면 같은 이름의 다른 건물
  const names = new Set(near.map(j => `${j.rn} ${bnoOf(j)}`)); if (names.size !== 1) return null;
  const j = near[0]; return { dist: 99, rn: j.rn.replace(/\s+/g, ''), bno: bnoOf(j), roadAddr: j.roadAddr, bdNm: j.bdNm || '' };
}

// 사진에서 비슷하게 읽힌 후보(ocr.js address_near)를 주소 자료와 대조해, 실제로 있는 것 가운데 사진과 가장 맞는 것을 고름 (2026.12.27)
//  도로명·건물번호가 똑같이 있는 후보만 보고, 2등과 차이(margin)가 작거나 하나라도 확인하지 못하면 고르지 않음
export const NEAR = { gap: 5, margin: 1.5, tries: 8 };
async function findNear(addr, parts, near, sido, call) {
  if (!near?.list?.length || near.of !== addr) return null;
  const seen = new Map();
  for (const x of near.list) { const p = splitAddress(x.address), k = p && `${p.road} ${p.bno}`; if (p && x.gap <= NEAR.gap && !seen.has(k)) seen.set(k, { gap: x.gap, address: x.address, p }); }
  let ok; try { ok = await Promise.all([...seen.values()].slice(0, NEAR.tries).map(async x => ({ ...x, hit: await findAsRead(x.p, sido, call, true, true) }))); } catch { return null; }
  ok = ok.filter(x => x.hit && inCity(parts.city, x.hit.roadAddr)).sort((a, b) => a.gap - b.gap);
  return ok.length && !(ok[1] && ok[1].gap - ok[0].gap < NEAR.margin) ? ok[0] : null;
}

// 두 주소가 도로명·번호 자리만 다른지 (앞은 똑같고, 뒤는 숫자가 모두 같고 글자가 비슷함) → 도로명·번호만 옮겨도 됨
function sameFrame(a, p, b, q) {
  const n = s => s.replace(/[^가-힣A-Za-z0-9]/g, ''), d = s => s.replace(/\D/g, ''), x = a.slice(p?.end), y = b.slice(q.end);
  return !!p && n(a.slice(0, p.start)) === n(b.slice(0, q.start)) && d(x) === d(y) && editDist(n(x), n(y)) <= n(x).length * 0.4;
}

// alt: 다른 방법으로 읽은 주소, near: 사진에서 비슷하게 읽힌 후보
// 결과: { status: 'verified' | 'corrected' | 'unverified' | 'error', address, read, official, guess } (read: 고치기 전 글자, guess: 후보에서 고른 값이라 노란 칸)
export async function verifyAddress(addr, { alt = null, near = null, callFn = call } = {}) {
  const raw = addr; addr = dedupRoad(addr); alt = alt && dedupRoad(alt);
  const parts = splitAddress(addr), ap = alt && splitAddress(alt), sido = sidoOf(addr) || sidoOf(alt);
  const memo = new Map(), ask = k => { if (!memo.has(k)) memo.set(k, callFn(k)); return memo.get(k); };
  const done = (a, p, hit, more) => ({ ...fixed(a, p, hit), read: a, ...more });
  try {
    // 글자까지 똑같이 있는 주소부터: 읽은 그대로 → 붙은 글자를 나눈 것 → 다른 방법으로 읽은 것 → 사진과 비슷한 후보
    let hit = parts && await findAsRead(parts, sido, ask); if (hit) return done(addr, parts, hit);
    for (const a of [unglue(addr), unglue(alt)]) {
      const p = a && splitAddress(a); hit = p && await findAsRead(p, sidoOf(a), ask, true);
      if (hit) return done(a, p, hit, { status: 'corrected', read: raw });
    }
    const other = (a, b) => !!a && (a.rn !== b.rn || a.bno !== b.bno);
    hit = ap && await findAsRead(ap, sidoOf(alt), ask);
    if (hit) { // 첫째로 읽은 주소를 비슷한 도로명으로 고친 것과 다르거나 시·구가 다르게 읽혔으면 노란 칸
      const guess = !!parts && (parts.city !== ap.city || other(await findAlike(addr, parts, sido, ask), hit));
      return sameFrame(addr, parts, alt, ap) ? done(addr, parts, hit, { status: 'corrected', guess }) : done(alt, ap, hit, { status: 'corrected', read: raw, guess });
    }
    const near1 = parts && await findNear(addr, parts, near, sido, ask), like = parts && await findAlike(addr, parts, sidoOf(addr), ask);
    if (near1) return done(near1.address, near1.p, near1.hit, { status: 'corrected', read: raw, guess: !like || other(like, near1.hit) }); // 글자 모양으로 찾은 것과도 같으면 노란 칸이 아님
    if (like) return done(addr, parts, like, { guess: like.bno !== parts.bno }); // 건물번호까지 바꾼 것은 노란 칸
    hit = ap && await findAlike(alt, ap, sidoOf(alt), ask); if (hit) return done(alt, ap, hit, { status: 'corrected', read: raw, guess: hit.bno !== ap.bno });
    return { status: 'unverified', address: addr, read: addr };
  } catch (e) {
    return { status: 'error', address: addr, read: addr, message: e.message };
  }
}

// 띄어쓰기가 없어져 시·구 이름과 앞의 글자까지 도로명에 붙은 주소("추가도경기부천시원미구행복로79") → 시·도부터 다시 나눔. 나눌 것이 없으면 null
const RE_GLUED = /(서울특별시|서울특별|서울|경기도|경기|인천광역시|인천광역|인천)\s*([가-힣]{2,3}시)?\s*([가-힣]{1,3}[구군])?\s*([가-힣][가-힣0-9]*?(?:대로|로|길)(?:\d{1,4}번?안?길)?)\s*(\d{1,5}(?:-\d{1,4})?)(?!\d|번|길|로)/;
export function unglue(addr) {
  const p = splitAddress(addr), m = RE_GLUED.exec(addr || '');
  if (!m || (!m[2] && !m[3])) return null;
  const s = [m[1], m[2], m[3], m[4], m[5]].filter(Boolean).join(' '), rest = addr.slice(m.index + m[0].length).trim();
  return (p && p.road === m[4] && m.index === 0) || /^[층호동]/.test(rest) ? null : s + (rest ? ' ' + rest : '');
}
