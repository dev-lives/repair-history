// 업무폰 문자 목록 화면: 고객의 휴대폰번호를 읽어, 뒤 4자리가 같은 기록에 넣음 (2026.12.30-2, 사용자 요청)
// 브라우저 의존 없는 순수 함수만 둠 (읽기는 ocr.js·ai.js, 저장은 app.js)

// 목록 줄 맨 위의 번호. 문자 글 속의 번호("01012345678")와 헷갈리지 않게 '-'가 있어야 함. 032 같은 일반 전화는 고객 휴대폰이 아니라 뺌
const RE_MOBILE = /^[^\d]{0,2}(01[016789])[-.–—_~]{1,2}(\d{3,4})[-.–—_~]{1,2}(\d{4})[^\d]?$/;
export const mobileOf = t => { const m = String(t || '').replace(/\s/g, '').match(RE_MOBILE); return m ? m[1] + m[2] + m[3] : null; };

// 전체 읽기 결과로 문자 목록인지 봄. 접수 화면은 번호 가운데가 가려져 있고(010-****-4821) 이름표가 있음
export function isSmsList(lines) {
  const n = lines.filter(l => /(?<!\d)0\d{1,2}\s?[-–—_~]\s?\d{3,4}\s?[-–—_~]\s?\d{4}(?!\d)/.test(l.text)).length;
  if (n && lines.some(l => /프\s*로\s*모\s*션/.test(l.text))) return true; // 문자 앱에만 있는 칸
  return n >= 2 && !lines.some(l => /오\s*더\s*정\s*보|접\s*수\s*주\s*소|대\s*표\s*전\s*화|통\s*화\s*연\s*결|매\s*출|조\s*치\s*내|정\s*산\s*조|처\s*리\s*실/.test(l.text));
}

// 줄 오른쪽 날짜: "12월 5일", "오후 3:20"(오늘), "어제", "2025. 12. 5." → 'YYYY-MM-DD'. shot: 사진 찍은 날. 못 읽으면 null
export function smsDate(t, shot) {
  const s = String(t || '').replace(/\s/g, ''), [y, mo, da] = shot.split('-').map(Number), p = n => String(n).padStart(2, '0');
  const ok = (Y, M, D) => (M >= 1 && M <= 12 && D >= 1 && D <= new Date(Y, M, 0).getDate() ? `${Y}-${p(M)}-${p(D)}` : null);
  let m = s.match(/(20\d\d)[.년/-](\d{1,2})[.월/-](\d{1,2})/); if (m) return ok(+m[1], +m[2], +m[3]);
  m = s.match(/(?<!\d)(\d{1,2})월(\d{1,2})일/); if (m) return ok(+m[1] > mo || (+m[1] === mo && +m[2] > da) ? y - 1 : y, +m[1], +m[2]);
  if (/어제/.test(s)) { const d = new Date(y, mo - 1, da - 1); return ok(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
  return /오전|오후|방금|분전|시간전|^\d{1,2}:\d\d$/.test(s) ? shot : null;
}

// 목록은 최근 문자가 위. 단추에 가려 못 읽었거나 차례가 안 맞는 날짜는 바로 위(없으면 아래) 줄의 날짜로 봄
export function fillDates(rows, shot) {
  const d = rows.map(r => smsDate(r.when, shot));
  for (let i = 1; i < d.length; i++) if (d[i] && d[i - 1] && d[i] > d[i - 1]) d[d[i + 1] && d[i + 1] > d[i - 1] ? i - 1 : i] = null;
  return d.map((v, i) => v || d.slice(0, i).reverse().find(Boolean) || d.slice(i).find(Boolean) || null);
}

// 문자 날짜와 오더 날짜가 이만큼 안이어야 묻지 않고 넣음.
// 뒤 4자리만 견주면 기록이 천 건일 때 오더와 상관없는 번호 열에 하나는 남의 기록과 우연히 맞음
export const NEAR_DAYS = 31;
const days = (a, b) => Math.abs(Date.parse(a + 'T12:00:00') - Date.parse(b + 'T12:00:00')) / 864e5;
const oneOff = (a, b) => a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;

// 번호마다 넣을 기록을 정함. records: 저장된 기록, dayOf(기록) → 'YYYY-MM-DD', same(주소, 주소): 같은 고객인지
// state: 'save' 넣음(ids), 'has' 이미 같은 번호, 'none' 맞는 기록 없음, 'ask' 사람이 고름(cands: 고객마다 기록 묶음, why), 'skip' 안 넣기로 함
export function matchSms(rows, records, shot, dayOf, same) {
  const dates = fillDates(rows, shot);
  const out = rows.map((r, i) => {
    const o = { ...r, date: dates[i], ids: [], cands: [] };
    const list = records.filter(x => x.phone_last4 === r.phone.slice(-4));
    if (!list.length) return { ...o, state: 'none' };
    if (r.pick === 'skip') return { ...o, state: 'skip' };
    if (r.pick) {
      const ids = list.filter(x => r.pick.includes(x.id) && x.phone !== r.phone).map(x => x.id);
      return { ...o, state: ids.length ? 'save' : 'has', ids };
    }
    const cands = []; // 고객마다: 주소가 같은 기록끼리
    for (const x of list) { const g = cands.find(c => c.some(y => x.address && y.address && same(x.address, y.address))); if (g) g.push(x); else cands.push([x]); }
    if (cands.some(c => c.some(x => x.phone === r.phone) && c.every(x => x.phone))) return { ...o, state: 'has' };
    const known = cands.filter(c => c.some(x => x.phone === r.phone)), near = known.length ? known : cands.filter(c => o.date && c.some(x => days(dayOf(x), o.date) <= NEAR_DAYS));
    if (near.length !== 1) return { ...o, state: 'ask', cands, why: near.length ? '뒤 4자리가 같은 고객이 여럿이에요' : '문자와 오더의 날짜가 멀어요' };
    const g = near[0], other = g.filter(x => x.phone && x.phone !== r.phone);
    // 전에 사진에서 읽은 번호와 한 자리만 다르면 잘못 읽었던 것 → 새 값으로. 직접 넣은 번호이거나 아주 다른 번호면 물어봄
    const fix = other.every(x => x.phone_src === 'sms' && oneOff(x.phone, r.phone));
    if (fix && other.length && r.unsure) return { ...o, state: 'has', kept: other[0] }; // 이번에 읽은 것이 흐리면 있던 번호를 둠
    if (!fix) return { ...o, state: 'ask', cands: [g], why: `저장된 번호 ${other[0].phone}와 달라요` };
    return { ...o, state: 'save', ids: g.filter(x => x.phone !== r.phone).map(x => x.id) };
  });
  // 서로 다른 번호 둘이 같은 기록에 맞으면 어느 쪽인지 모름
  for (const a of out) if (a.state === 'save' && !a.pick) {
    const b = out.find(b => b.phone !== a.phone && ['save', 'ask', 'has'].includes(b.state) && b.phone.slice(-4) === a.phone.slice(-4));
    if (b) a.twin = true;
  }
  for (const a of out) if (a.twin) { const g = records.filter(x => a.ids.includes(x.id)); Object.assign(a, { state: 'ask', ids: [], cands: [g], why: '뒤 4자리가 같은 번호가 둘이에요' }); }
  return out;
}
