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

// 결과: { status: 'verified' | 'corrected' | 'unverified' | 'error', address, official }
export async function verifyAddress(addr, callFn = call) {
  addr = dedupRoad(addr);
  const parts = splitAddress(addr);
  if (!parts) return { status: 'unverified', address: addr };
  const call = callFn;
  const sido = sidoOf(addr);
  // 시·도가 다르면 같은 도로명이라도 다른 주소 (예: 거제 청마로)
  const sameSido = list => (list || []).filter(j => !sido || sidoOf(j.roadAddr) === sido);
  try {
    // 1) 읽은 그대로 검색
    let res = await call(`${parts.city} ${parts.road} ${parts.bno}`.trim());
    if (res?.common?.errorCode && res.common.errorCode !== '0') return { status: 'error', address: addr, message: res.common.errorMessage };
    let hit = pickMatch(parts, res?.juso);
    // 1-1) 구 이름이 바뀐 곳(2026.7 인천 서구 → 서해구·검단구 등)은 구 이름을 빼고 도로명+번호로 다시 (같은 시·도만)
    if (!hit && parts.city) {
      res = await call(`${parts.road} ${parts.bno}`);
      hit = pickMatch(parts, sameSido(res?.juso));
    }
    // 2) 없으면 도로명 앞 2글자 + 건물번호로 넓혀서 비슷한 도로명 찾기 (OCR이 도로명 일부를 틀린 경우)
    if (!hit && parts.road.length >= 3) {
      res = await call(`${parts.city} ${parts.road.slice(0, 2)} ${parts.bno}`.trim());
      hit = pickMatch(parts, res?.juso);
      if (!hit && parts.city) {
        res = await call(`${sido} ${parts.road.slice(0, 2)} ${parts.bno}`.trim());
        hit = pickMatch(parts, sameSido(res?.juso));
      }
    }
    // 3) 도로명을 많이 틀린 경우: 건물 이름(예: "금호타운")으로 찾아서, 건물번호가 같거나 한 자리만 다르고
    //    도로명도 비슷한 후보가 딱 하나면 그 주소로 봄 (예: "햄복도 212 …행복타운" → "행복로 272")
    if (!hit) {
      const bld = buildingName(addr.slice(parts.end));
      if (bld) {
        res = await call(`${parts.city} ${bld}`.trim());
        if (!res?.juso?.length && parts.city) res = await call(`${sido} ${bld}`.trim());
        const near = sameSido(res?.juso).filter(j => (j.bdNm || '').replace(/\s/g, '').includes(bld) && bnoClose(parts.bno, j)
          && editDist(parts.road, (j.rn || '').replace(/\s+/g, '')) <= Math.max(1, (j.rn || '').length * 0.7)); // 길 이름이 전혀 다르면 같은 이름의 다른 건물
        const names = new Set(near.map(j => `${j.rn} ${bnoOf(j)}`));
        if (names.size === 1) { const j = near[0]; hit = { dist: 99, rn: j.rn.replace(/\s+/g, ''), bno: bnoOf(j), roadAddr: j.roadAddr, bdNm: j.bdNm || '' }; }
      }
    }
    if (!hit) return { status: 'unverified', address: addr };
    const s = addr.trim();
    const head = hit.rn === parts.road ? s.slice(0, parts.end) : s.slice(0, parts.start) + `${hit.rn} ${hit.bno}`;
    const rest = s.slice(parts.end);
    const bfix = fixBuilding(rest, hit.bdNm);
    const fixed = head + (bfix ?? rest);
    return { status: hit.rn === parts.road && !bfix ? 'verified' : 'corrected', address: fixed, official: hit.roadAddr, building: bfix ? hit.bdNm : undefined };
  } catch (e) {
    return { status: 'error', address: addr, message: e.message };
  }
}
