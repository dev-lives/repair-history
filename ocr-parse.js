import { splitAddress } from './juso.js';
// 무료 OCR(Tesseract) 결과에서 컴닥터 오더 화면 항목을 뽑는 규칙 모음.
// 브라우저 의존 없는 순수 함수라서 따로 테스트할 수 있음.
// lines: [{ text, bbox:{x0,y0,x1,y1}, words:[{ text, bbox }] }]

export function flattenLines(blocks = []) {
  const out = [];
  for (const b of blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    out.push({ text: l.text || '', bbox: l.bbox, words: (l.words || []).map(w => ({ text: w.text, bbox: w.bbox })) });
  }
  return out.sort((a, b) => a.bbox.y0 - b.bbox.y0);
}

// "오더 정보 : 700455" — 사진 왼쪽이 잘려 "오"가 빠지거나 깨져도 "더 정보"로 찾음
const RE_ORDER = /오\s*더\s*정\s*보|더\s*정\s*보\s*[:：;]/;
const RE_ADDR_LABEL = /접\s*수\s*주\s*소|수\s*주\s*소\s*[:：]/;
const RE_WRITER_ADDR = /기\s*사\s*입\s*력|[입리]\s*력\s*주\s*소|오\s*늘\s*\d\s*\/\s*3(?!\d)/;
const RE_SYMPTOM_BTN = /증\s*상\s*확\s*인/;

// 접수번호는 정확히 6자리. 5자리·7자리로 읽힌 것은 틀린 값이므로 버림(빈칸 → 직접 입력)
const RE_ORDER_NO = /(?<!\d)(\d{6})(?!\d)/;

export function findOrderNo(lines) {
  for (const l of lines) {
    if (!RE_ORDER.test(l.text)) continue;
    const m = l.text.match(RE_ORDER_NO);
    if (m) return m[1];
  }
  return null;
}
// 예비 접수번호 (라벨 없이 찾음 → 다른 칸이 다 또렷할 때만 바로 씀, ocr.js)
export function looseOrderNo(lines) {
  // 액정 금이 라벨을 가려 '오퍼 정보'처럼 읽힌 경우: 같은 줄 오른쪽의 '추가 오더 접수' 버튼이나 '정보 :'로 알아봄 (2026.12.24)
  for (const l of lines) {
    if (!/추\s*가\s*오\s*더|오\s*더\s*접\s*수|정\s*보\s*[:：;]/.test(l.text)) continue;
    const m = l.text.match(/(?<!\d)([5-9]\d{5})(?!\d)/);
    if (m) return m[1];
  }
  return null;
}

// "010-****-8283", "010=\*^^ 8283", "010- 셔 셔 -9211" 처럼 가운데 가림표가 깨져도
// 010 뒤에 숫자 없이 이어진 다음 '정확히 4자리' 숫자를 씀 (오른쪽 버튼 쪽 잡음 숫자는 무시)
// 대표전화 번호만 씀. 바로 아래 '기사추가전화' 칸에도 010 번호가 있을 수 있어서(검수 2026.12.15: 9614 대신 1236 저장)
// '대표전화' 라벨 ~ '기사추가전화' 라벨 사이에서만 찾음. 대표전화 라벨을 못 읽었으면 기사추가전화 라벨 위쪽만 봄
export function findPhoneLast4(lines) {
  const idx = lines.findIndex(l => /대\s*표\s*전\s*화/.test(l.text));
  const extra = lines.findIndex((l, i) => i > idx && /기\s*사\s*추\s*가|추\s*가\s*전\s*화/.test(l.text));
  const order = lines.slice(Math.max(idx, 0), extra > idx ? extra : lines.length);
  return phoneFromText(order.map(l => l.text).join('\n'));
}

// 단어 사이 간격이 글자 높이의 절반보다 좁으면 붙여 씀 (OCR이 한 글자씩 끊어 읽는 경우가 많음)
function joinWords(words) {
  let s = '';
  words.forEach((w, i) => {
    if (i > 0) {
      const prev = words[i - 1].bbox;
      const h = Math.max(prev.y1 - prev.y0, w.bbox.y1 - w.bbox.y0, 1);
      if (w.bbox.x0 - prev.x1 > h * 0.5) s += ' ';
    }
    s += w.text;
  });
  return s;
}

export function findSymptom(lines) {
  for (const l of lines) {
    if (!RE_SYMPTOM_BTN.test(l.text)) continue;
    const btn = l.words.findIndex(w => /^증/.test(w.text));
    if (btn === 0) return null; // 버튼 왼쪽이 비어 있음 = 증상 칸이 빈 오더
    const words = (btn > 0 ? l.words.slice(0, btn) : l.words).filter(w => !/^[|ㅣ_]+$/.test(w.text));
    let s = joinWords(words).trim();
    // 끝에 붙는 ⓘ 아이콘 잔상 제거: "노트북0)", "노트북 (!", "노트북<!" 등
    s = s.replace(/[^\p{L}\p{N})]+$/u, '');
    s = s.replace(/(\p{Script=Hangul})\s*\(?[0Oi①ⓘ!][)）!]?$/u, '$1');
    s = s.replace(/[^\p{L}\p{N})]+$/u, '').trim();
    // 업무폰 증상은 "모니터단자손상/주변기기"처럼 띄어쓰기 없는 분류명 → OCR이 끼운 공백 제거
    s = s.replace(/\s+/g, '');
    return s || null;
  }
  return null;
}

// 상단 "접수 주소 :" 오른쪽, "길찾기" 버튼 왼쪽, "기사 입력 주소" 줄 위 → 이 사각형만 다시 읽음
// maxRight: 펴낸 화면(좌우 테두리까지 보임)이면 길찾기 버튼은 늘 화면 폭의 약 86% 지점에서 시작 → 85%에서 자름
export function addressRect(lines, width, height, maxRight = null) {
  const li = lines.findIndex(l => RE_ADDR_LABEL.test(l.text));
  if (li < 0) return null;
  const line = lines[li];
  // 라벨 끝: 단어를 앞에서부터 이어붙여 "주소"가 완성되는 단어 (+ 바로 뒤가 ":"뿐이면 그것까지).
  // ("접 수 주 소 :" 처럼 끊겨 읽혀도 되고, 주소 안의 "소사구" 같은 '소'를 라벨로 착각하지 않음)
  let labelIdx = -1, acc = '';
  for (let i = 0; i < Math.min(6, line.words.length); i++) {
    acc += line.words[i].text;
    if (/주\s*소/.test(acc)) { labelIdx = i; break; }
  }
  if (labelIdx < 0) {
    labelIdx = line.words.slice(0, 4).findIndex(w => /[:：]/.test(w.text));
    if (labelIdx < 0) labelIdx = Math.min(1, line.words.length - 1);
  }
  if (line.words[labelIdx + 1] && /^[:：;.]+$/.test(line.words[labelIdx + 1].text)) labelIdx++;
  const label = line.words[labelIdx];
  const left = label.bbox.x1 + 8;
  const first = line.words.slice(0, 2);
  const lineH = Math.max(...first.map(w => w.bbox.y1 - w.bbox.y0), 20);
  // 화면이 조금 기울면 첫 줄 오른쪽이 라벨보다 위에 있어 윗부분이 잘리고 첫 줄 전체가 깨짐 → 글자 높이의 1/3만큼 더 위에서 시작
  const top = Math.min(...first.map(w => w.bbox.y0)) - Math.max(8, Math.min(lineH, 48) * 0.35);

  let bottom = null;
  const wi = lines.findIndex((l, i) => i > li && RE_WRITER_ADDR.test(l.text));
  if (wi > 0) {
    const ws = lines[wi].words.filter(w => /기|사|입|력/.test(w.text)).slice(0, 2);
    bottom = Math.min(...(ws.length ? ws : lines[wi].words.slice(0, 2)).map(w => w.bbox.y0)) - 3;
  }
  if (bottom == null || bottom <= top + lineH) bottom = top + lineH * 3.5;

  // 오른쪽 경계: 길찾기 버튼(OCR이 "결찾기", "길 젯 키", "킬차"로 읽기도 함) 또는 그 아래 "저장" 버튼.
  // 주소 안의 "번길"을 버튼으로 착각하지 않도록 '찾/젯/갖/차' 글자를 기준으로 잡고 왼쪽으로 붙은 조각까지 포함
  const rights = [];
  const afterLabel = line.words.slice(labelIdx + 1);
  const btn = afterLabel.findIndex(w => /[찾젯갖줬잦칮찿]|[킬결]차|^차$/.test(w.text) && w.bbox.x0 > left + 250);
  if (btn >= 0) {
    let i = btn;
    while (i > 0) {
      const prev = afterLabel[i - 1], cur = afterLabel[i];
      const near = cur.bbox.x0 - prev.bbox.x1 < 25;
      if (near && (/^[길결킬]$/.test(prev.text) || /^[^\p{L}\p{N}]+$/u.test(prev.text))) i--;
      else break;
    }
    // 화면 폭을 아는 사진에서 버튼보다 훨씬 왼쪽이면, 주소 첫 줄 끝 글자("행복로36길"의 '길')를 기호로 읽어 버튼에 이어 붙인 것 → 그 글자가 잘리지 않게 버튼 자리(maxRight)만 씀
    const x = afterLabel[i].bbox.x0 - 2;
    if (!maxRight || x > maxRight * 0.96) rights.push(x);
  }
  for (const l of lines) {
    if (l.bbox.y0 < top || l.bbox.y0 > bottom + lineH * 3) continue;
    const save = l.words.find(w => /^저/.test(w.text) || w.text === '저장');
    if (save && save.bbox.x0 > left + 150) rights.push(save.bbox.x0 - 50);
  }
  if (maxRight) rights.push(maxRight);
  const right = rights.length ? Math.min(...rights) : line.bbox.x1;

  const r = {
    x0: Math.max(0, Math.round(left)), y0: Math.max(0, Math.round(top)),
    x1: Math.min(width, Math.round(right)), y1: Math.min(height, Math.round(bottom)), h: lineH,
  };
  return r.x1 - r.x0 > 50 && r.y1 - r.y0 > 10 ? r : null;
}

// 전화번호를 1차에서 못 찾았을 때 다시 읽을 영역: "기사 입력 주소" 줄 아래, 화면 왼쪽 절반
// (대표전화 010-****-XXXX 는 그 줄보다 140~200px 아래, 통화연결 버튼 왼쪽에 있음)
export function phoneRect(lines, addrRect, width, height) {
  const li = lines.findIndex(l => RE_ADDR_LABEL.test(l.text));
  const wi = lines.findIndex((l, i) => i > li && RE_WRITER_ADDR.test(l.text));
  if (li < 0 || wi < 0) return null;
  const label = lines[li].words[0];
  const head = lines[wi].words[0];
  const lineH = Math.max(head.bbox.y1 - head.bbox.y0, 20);
  const right = addrRect ? addrRect.x0 + (addrRect.x1 - addrRect.x0) * 0.45 : width * 0.5;
  const r = {
    x0: Math.max(0, Math.round(label.bbox.x0 - 40)),
    y0: Math.max(0, Math.round(head.bbox.y1 + lineH * 1.5)),
    x1: Math.min(width, Math.round(right)),
    y1: Math.min(height, Math.round(head.bbox.y1 + lineH * 9)), h: lineH,
  };
  return r.x1 - r.x0 > 50 && r.y1 - r.y0 > 10 ? r : null;
}

// 전화번호가 여러 개면 010으로 시작하는 번호를 먼저 씀(사용자 결정 2026.12.15).
// 010이 없으면 다른 번호(070·02·032…, 가운데가 ****로 가려진 꼴)의 뒤 4자리
export function phoneFromText(text) {
  // 010이 두 번 나오면 앞의 것(대표전화)만 봄: 대표전화가 반사로 안 읽혔을 때 아래 기사추가전화를 가져오지 않게
  const all = String(text || ''), one = all.search(/(?<!\d)01[0O](?!\d)/), two = one < 0 ? -1 : all.slice(one + 3).search(/(?<!\d)01[0O](?!\d)/);
  const t = two < 0 ? all : all.slice(0, one + 3 + two);
  // 가림표(****)가 숫자로 읽히거나 가려지지 않은 번호면 네 자리가 두 번 → 뒤의 것
  const m = t.match(/01[0O][^\d\n]{0,3}\d{4}[-—_. ]{1,3}(\d{4})(?!\d)/)
    || t.match(/01[0O][^\d]{0,15}?(\d{4})(?!\d)/)
    || t.match(/(?<!\d)0[2-9]\d?[^\d]{0,4}[*＊※xX]{2,}[^\d]{0,4}(\d{4})(?!\d)/)
    || t.match(/[*＊※xX]{2,}[^\d]{0,4}(\d{4})(?!\d)/);
  return m ? m[1] : null;
}

// "기사 입력 주소 ▼" 아래 입력칸: [기사가 넣은 주소][나머지 주소][저장]. 빈칸이면 회색 안내 문구("기사입력 주소", "나머지 주소")
export function findTechAddress(lines) {
  const i = lines.findIndex(l => RE_WRITER_ADDR.test(l.text));
  if (i < 0) return null;
  for (const l of lines.slice(i + 1, i + 3)) {
    if (/대\s*표\s*전\s*화|01[0O]/.test(l.text)) break;
    let s = l.text.replace(/\s*저\s*장\s*$/, '');
    const parts = s.split(/[|ㅣ]/).map(x => x.trim().replace(/나\s*머\s*지\s*주\s*\S?$/, '').replace(/저\s*장$/, '').trim()).filter(Boolean);
    s = parts.join(' ');
    // 안내 문구 지우기
    s = s.replace(/기\s*사\s*입\s*력\s*주\s*소/g, '').replace(/나\s*머\s*지(\s*주(\s*소)?)?/g, '').replace(/\s{2,}/g, ' ').trim();
    // 한 글자씩 끊어 읽힌 곳("효 성 동 현 대 1 차")은 붙임
    s = s.split(' ').reduce((acc, t) => {
      const k = acc.length - 1;
      if (t.length === 1 && k >= 0 && acc[k].single) { acc[k].t += t; } else acc.push({ t, single: t.length === 1 });
      return acc;
    }, []).map(x => x.t).join(' ');
    // 주소 꼴일 때만 (안내 문구를 틀리게 읽은 잡글자 "키자입력 주초.", "저장 0 30"이 들어가던 문제, 검수 2026.12.15):
    // 한글 2자 이상 낱말 2개 이상 + 시·구·군·동·읍·면·로·길로 끝나는 낱말, 안내 문구 조각이 없어야 함
    const words = s.split(' ').filter(w => /[가-힣]{2,}/.test(w));
    const placeName = /[가-힣](시|도|구|군|동|읍|면|리|로|길)(\d|$)/.test(s.replace(/\s/g, ' ').split(' ').find(w => /[가-힣](시|도|구|군|동|읍|면|로|길)(\d|$)/.test(w)) || '');
    const junk = /입\s*력|주\s*[소초]|저\s*장|나\s*머|발\s*송|명\s*함|전\s*화|통\s*화/.test(s);
    if (words.length >= 2 && placeName && !junk) return s;
    if (s.length) return null;
    if (/나\s*머\s*지|저\s*장/.test(l.text)) return null; // 입력칸 줄인데 비어 있음
  }
  return null;
}

// 업무폰 화면은 글자 단위로 줄바꿈하므로 줄은 공백 없이 이어붙임 ("정" + "육점" → "정육점")
// 줄이 바뀐 자리에 띄어쓰기를 넣을지: 숫자끼리 만나거나, 건물번호 뒤에 건물 이름이 올 때 ("행복로12" + "로얄빌라"가 "12로얄"로 붙으면 도로 이름처럼 보임)
const joinGap = (a, b) => (/\d$/.test(a) && /^\d/.test(b)) || (/[로길]\s?\d+(?:-\d+)?$/.test(a) && /^[가-힣]{2}/.test(b) && !/^(?:번|길|호|층|동|단지|차|로\s?\d|[가-하]길|[가-힣]{1,2}길|대로|가역|[가나다라]동)/.test(b));
export function cleanAddress(text) {
  // 바로 아래 안내 줄("기사 입력 주소 ▼ (오늘 3/3회 남음)")이 딸려 들어오면 그 줄부터 버림.
  // (2026.12.17-2: 예전에는 "(오늘…"만 지워서 앞의 '소'가 "는·ㄴ·홍"으로 주소 끝에 붙었음)
  const raw = String(text || '').replace(/[→←]/g, ' ').split('\n').filter(l => l.trim());
  const note = raw.findIndex(l => /오\s*[늘능].{0,4}\d|남\s*[음을]\s*[)）]|\d\s*\/\s*3\s*회|\d\s*회\s*\S{1,4}\s*[)）]/.test(l));
  const lines = (note >= 0 ? raw.slice(0, note) : raw).map(cleanAddrLine).filter(Boolean);
  // 화면은 글자 단위로 줄이 바뀌지만 숫자 중간에서는 안 끊김 → '13' + '1층'처럼 숫자끼리 만나면 원래 띄어쓰기가 있던 자리
  lines.forEach((l, i) => { lines[i] = l.replace(/\s*[:：;]?\s*[길결킬]?\s?찾기\s*[|\]}]?$/, ''); }); // 길찾기 버튼 글자
  let s = fixBrands(lines.reduce((a, b) => a + (joinGap(a, b) ? ' ' : '') + b, '')).replace(/\s{2,}/g, ' ').trim();
  // 바로 아래 "기사 입력 주소 ▼ (오늘 3/3회 남음)" 줄이 딸려 들어온 경우: 업무폰 화면 고정 문구라 거기서 자름
  // 길찾기 버튼 테두리가 줄 끝에 자음·모음 한 글자나 '호는/호홍'으로 붙음
  s = s.replace(/\s*[ㄱ-ㅎㅏ-ㅣ]+$/, '').replace(/(\d호)[가-힣]$/, (m, a) => (/[실옆앞내]$/.test(m) ? m : a));
  s = s.replace(/(?<=[가-힣)])[는능홍흥늘]$/, '').replace(/(?<=\s\d{2,4})[오총수중]$/, '호').replace(/(?<=번?길)[.,](?=\d)/, ' '); // "1층ㄴ", "302호는", "303오", "번길.68-7"
  const tail = s.search(/[(（]\s*오\s*[늘능]|\s[^\s]?\s*[(（]?\s*오\s*[늘능]\s*\d/);
  if (tail > 0) s = s.slice(0, tail).replace(/\s\S$/, '').trim();
  return s || null;
}

// 줄 앞뒤에 끼는 잡음 제거: 길찾기 버튼 테두리·화면 가장자리가 "}", "]", "|", "\\" 등으로 읽힘.
// "(부평동)"처럼 짝이 맞는 괄호는 남기고, 짝 없는 괄호만 지움
function cleanAddrLine(line) {
  let s = String(line).replace(/\s{2,}/g, ' ').trim();
  const JUNK = /^[\s|ㅣ'"`_:：』」{}\[\]\\~^<>·ㆍ・•.,;!?¡]+|[\s|ㅣ'"`_:：』」{}\[\]\\~^<>·ㆍ・•,;!?¡]+$/g;
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(JUNK, '');
    const opens = (s.match(/\(/g) || []).length, closes = (s.match(/\)/g) || []).length;
    if (closes > opens) s = s.replace(/^\)+\s*/, '');
    if (opens > closes) s = s.replace(/\s*\(+$/, '');
    if (s === before) break;
  }
  return s;
}

// 한글 OCR이 영어가 섞인 아파트 이름을 잘못 읽는 경우 바로잡기 (예: "6편한세상" → "e편한세상")
const BRAND_FIX = [
  [/(^|[\s\d])[6eEoO으@]\s*편한세상/g, '$1e편한세상'],
  [/(^|\s)[S5$][KXk]\s*[VvY][I1l|][E£][WVv]+/g, '$1SK VIEW'],
  [/(^|\s)[S5$][KXk]\s*뷰/g, '$1SK뷰'],
  [/(^|\s)[L|1I]H(?=\s*\S)/g, '$1LH'],
  [/(테크노밸리)\s*[UuVv]?[lI1|]?\s*center\s*/g, '$1U1center '],
  [/(?<![가-힣])로덤(?=[가-힣])/g, '로뎀'],
  [/팔리스/g, '팰리스'], // 아파트 이름의 '팰리스'를 두 엔진 모두 '팔리스'로 읽음
];
export function fixBrands(s) {
  let out = String(s || '');
  for (const [re, to] of BRAND_FIX) out = out.replace(re, to);
  return out;
}

// 크롭 재인식이 실패했을 때 쓰는 예비값: "접수 주소 :" 줄에서 라벨 뒤 텍스트
export function addressFromLine(lines) {
  const l = lines.find(x => RE_ADDR_LABEL.test(x.text));
  if (!l) return null;
  const s = l.text.replace(/^.*?주\s*소\s*[:：]?/, '').replace(/[\s'"`:：』]*[길결킬][찾차].*$/, '');
  return cleanAddress(s);
}

/* ---------- 정산 표 화면 ("지난 정산 조회", "처리실적") ----------
   한 행 = 오더 1건: 접번/방문일 | 문자 | 조치 | 매출·부가·자재 | 결제 (| 리셋)
   쓰는 칸: 접번, 방문일, 매출+부가(=처리금액), 자재, 결제. 문자·조치·실적·합산결과는 버림 */
const RE_SETTLE = /지\s*난\s*정\s*산\s*조\s*회|처\s*리\s*실\s*적/;

// 제목("지난 정산 조회")이 사진 위로 잘려 나가도 알아보도록, 표 모양으로도 판단:
// 머리줄(접번·방문·매출·부가·결재 중 2개 이상) 또는 방문일(26.12.10 꼴)이 3줄 이상
// 머리줄 없이 표 모양만으로 정산 표 찾기 (2026.12.24 실제 사례: 표를 아래로 내리고 찍으면 머리줄 '접번/매출'이 화면에 없음)
//  - 왼쪽 세로줄: 6자리 접번과 방문일(26.12.19)이 같은 세로 위치에 여러 번
//  - 오른쪽 세로줄: 금액(₩50,000)이 같은 세로 위치에 여러 번
// 사진 속 위치(왼쪽 몇 %)는 쓰지 않음 → 화면이 사진 한쪽에 치우쳐 있어도 됨
export function tableShape(lines) {
  const words = lines.flatMap(l => l.words), mid = w => (w.bbox.x0 + w.bbox.x1) / 2, hgt = w => w.bbox.y1 - w.bbox.y0;
  // 글자 위치가 가장 많이 모인 세로줄에 있는 것만
  const column = (ws, tol) => {
    let best = [];
    for (const c of ws) { const g = ws.filter(w => Math.abs(mid(w) - mid(c)) <= tol); if (g.length > best.length) best = g; }
    return best;
  };
  const isDate = w => /^\D?\d{2}[.,]\d{2}[.,]\d{2}$/.test(w.text), isNo = w => /^\D?\d{6}$/.test(w.text);
  const cand = words.filter(w => isDate(w) || isNo(w));
  if (cand.length < 3) return null;
  const h = Math.max(20, median(cand.map(hgt)) * 1.2); // 숫자는 한글보다 낮아서 머리줄 글자 높이에 맞춤
  const left = column(cand, h * 1.2), dates = left.filter(isDate), nos = left.filter(isNo);
  if (left.length < 3 || !dates.length || !nos.length) return null;
  const lx1 = median(left.map(w => w.bbox.x1));
  const money = column(words.filter(w => /\d{1,3}[,.]\d{3}(?!\d)/.test(w.text) && !isDate(w) && w.bbox.x0 > lx1 + h * 6), h * 1.6);
  if (money.length < 3) return null;
  return { h, left, money, cx: median(money.map(mid)) };
}

export function isSettlementScreen(lines) {
  // 접수 화면 아래 오더내역 표에도 '방문·총매출액·부가세'와 날짜가 있어 정산 표로 착각했음 → 접수 화면 표시가 2개 이상이면 아님
  const orderMarks = [RE_ORDER, RE_ADDR_LABEL, /대\s*표\s*전\s*화/, RE_WRITER_ADDR, /기\s*사\s*추\s*가/, RE_SYMPTOM_BTN, /길\s*찾\s*기/].filter(re => lines.some(l => re.test(l.text))).length;
  if (orderMarks >= 2) return false;
  // 위쪽이 흔들려 라벨이 다 뭉개져도, 오더내역·비고내역·완료내역·상담내역 탭 줄은 접수 화면에만 있음 (2026.12.24)
  if (hasOrderTabs(lines)) return false;
  const hasTitle = lines.some(l => RE_SETTLE.test(l.text) || /정\s*산\s*결\s*과/.test(l.text));
  const heads = new Set(lines.flatMap(l => l.words.map(w => (w.text.match(/접\s*번|방\s*문|매\s*출|부\s*가|결\s*[재제]/) || [])[0]?.replace(/\s/g, '')).filter(Boolean)));
  const dateLines = lines.filter(l => /(?<!\d)\d{2}[.,]\d{2}[.,]\d{2}(?!\d)/.test(l.text)).length;
  const hasHeader = heads.has('매출') || heads.has('부가');
  return (hasHeader && (hasTitle || heads.size >= 3 || dateLines >= 3)) || !!tableShape(lines);
}

// 처리실적(오늘 처리, 마감 전)과 지난정산 구분. 실제 사진 37장을 견줘 한쪽 화면에만 있는 글자를 모음 (2026.12.28)
//  - 두 화면에 다 있어 안 쓰는 글자: 메뉴 줄 '실적·팀원실적·지난정산', '※ 마감후 정산결과…', '합산결과', '매출액계'
//  - 제목이 잘리거나 잘못 읽혀도 다른 글자로 알아보고, 한 군데만 잘못 읽어서는 바뀌지 않게 점수로 견줌
// 반환: [처리실적 점수, 지난정산 점수]
export function settleMarks(lines) {
  const t = lines.map(l => l.text.replace(/\s/g, '')), n = re => t.filter(x => re.test(x)).length, on = (re, v) => (n(re) ? v : 0);
  // '리셋' 단추는 줄마다 맨 오른쪽에 있음. 조치 칸에도 적힐 수 있어(비번 리셋) 머리줄에 있거나, 낱말에 붙지 않은 것이 두 줄 이상일 때만 믿음
  const reset = on(/결[제재].{0,2}리셋/, 2) || Math.min(2, t.filter(x => /리셋[^가-힣\d]*$/.test(x) && (/(카드|통장|현금|미수).?리셋/.test(x) || !/[가-힣]{2}리셋/.test(x))).length);
  return [on(/처리실적|리실적/, 3) + on(/무결성체크|단말기무결|카드거래내역/, 2) + on(/기사수입금|금번기사/, 2) + reset + on(/문자조치내용|조치내용.{0,4}결[제재]/, 2)
      + on(/(^|[^인])통장입금계|매출액계.?부가세별도/, 2) + on(/고객확인카드|기사마감하기/, 2),
    on(/정산조회/, 3) + on(/최근15일|방문일기준/, 2) + on(/법인통장계/, 2) + on(/(조치|부가|매출).{0,4}결재/, 1)];
}
export const joinMarks = (a, b) => [0, 1].map(i => Math.max(a?.[i] || 0, b?.[i] || 0));
// 방문일 차례도 봄: 처리실적은 오래된순, 지난정산은 최근순 → 최근순이면 제목이나 여러 근거가 있어야 처리실적
export function isTodayScreen(marks, rows = []) {
  const d = rows.map(r => r.visit_date).filter(Boolean), step = f => d.slice(1).filter((x, i) => f(x, d[i])).length;
  const up = step((a, b) => a > b), down = step((a, b) => a < b);
  const today = marks[0] + (up && !down ? 1 : 0), past = marks[1] + (down && !up ? 3 : 0);
  return today >= 2 && today > past;
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// 1차 전체 읽기에서 표의 세 칸(접번·방문 / 금액 / 결제) 위치를 잡음
export function settlementLayout(lines, width, height) {
  const words = lines.flatMap(l => l.words);
  const shape = tableShape(lines);
  // 머리줄 '매출'이 없으면 표 모양에서 금액 칸 위치를 대신 씀 (표는 화면 맨 위부터)
  const sales = words.find(w => /매\s*출/.test(w.text) && !/액/.test(w.text))
    || (shape && { text: '', bbox: { x0: shape.cx - shape.h, x1: shape.cx + shape.h, y0: -5 - shape.h, y1: -5 } });
  if (!sales) return null;
  const h = Math.max(sales.bbox.y1 - sales.bbox.y0, 20);
  const cx = (sales.bbox.x0 + sales.bbox.x1) / 2;

  // 표 아래 끝: 페이지 번호 줄 또는 합산결과 / 매출액계
  const y0 = sales.bbox.y1 + 5;
  // (예전의 "한 글자 숫자 3개 = 페이지 번호 줄" 규칙은 반사·손가락 잡음에 속아 표를 1줄로 잘랐음 → 뺌.
  //  행은 접번·방문일이 있는 곳에만 생기므로 표 끝을 정확히 몰라도 됨)
  const endLine = lines.find(l => l.bbox.y0 > y0 + h * 3 && /합\s*산\s*결|매\s*출\s*액\s*계/.test(l.text));
  // 페이지 번호가 들어 있는 파란 띠의 위쪽 테두리를 숫자로 읽지 않도록 한 줄 높이만큼 더 위에서 자름
  const y1 = endLine ? endLine.bbox.y0 - h * 0.9 : height;

  // 금액 칸: 표 안의 "₩200,000" 같은 글자들의 실제 위치 (표 아래 합계 숫자는 제외)
  let money = words.filter(w => /^[\\₩#W]?\d{1,3}(,\d{3})+_?$/.test(w.text) && w.bbox.y0 > y0 && w.bbox.y1 < y1
                              && Math.abs((w.bbox.x0 + w.bbox.x1) / 2 - cx) < 160);
  if (money.length < 3 && shape) money = shape.money;
  const noHeader = !sales.text;
  let ax0 = money.length ? Math.min(...money.map(w => w.bbox.x0)) - 15 : cx - 110;
  // 금액은 가운데 정렬 → 1차에서 못 읽은 백만 원대(₩1,105,000, 10글자)도 들어갈 만큼 왼쪽을 넓힘
  if (noHeader && money.length) ax0 = Math.min(ax0, cx - 5.1 * median(money.map(w => (w.bbox.x1 - w.bbox.x0) / w.text.length)));
  const ax1 = money.length ? Math.max(...money.map(w => w.bbox.x1)) + 10 : cx + 90;

  // 결제 칸: 금액 칸 오른쪽. 헤더 "결제"와 "리셋"이 보이면 그 사이로 제한
  const payHdr = words.find(w => /결\s*[제재]/.test(w.text) && w.bbox.x0 > cx && Math.abs(w.bbox.y0 - sales.bbox.y0) < h * 3);
  // "리셋"이 "러 | 셋"처럼 두 낱말로 읽히기도 함 → '셋'만 있으면 한 글자 앞부터
  const resetHdr = words.find(w => (/리\s*셋/.test(w.text) || (w.text.trim() === '셋' && payHdr && w.bbox.x0 > payHdr.bbox.x1 + h * 0.5)) && w.bbox.x0 > cx && Math.abs(w.bbox.y0 - sales.bbox.y0) < h * 3);
  let px0 = ax1 + 5, px1 = ax1 + 5 + (ax1 - ax0) * 0.75;
  if (payHdr) px0 = Math.max(px0, payHdr.bbox.x0 - 25);
  // 결제는 마지막 칸(지난정산) → 화면 오른쪽 끝까지. "리셋" 칸이 있으면(처리실적) 그 앞까지
  px1 = resetHdr ? resetHdr.bbox.x0 - 5 - (resetHdr.text.trim() === '셋' ? h : 0) : width;
  // 금액 칸 오른쪽에 결제 두 글자가 들어갈 자리가 없으면 화면이 옆으로 밀려 결제 칸이 안 보이는 것
  const payHidden = !payHdr && px1 - px0 < h * 2;

  // 접번·방문 칸: 헤더 "접번"/"방문" 글자 위치 기준
  // 접번·방문 칸: 표 안의 6자리 접번·날짜 글자 위치 우선, 없으면 헤더 "접번"/"방문" 기준
  // (정확히 6자리 숫자이거나 날짜인 단어만, 가장자리는 중앙값으로 → 잘못 읽힌 긴 숫자 하나에 끌려가지 않게)
  let leftWords = words.filter(w => /^\d{6}$|^\d{2}\.\d{2}\.\d{2}$/.test(w.text) && w.bbox.y0 > y0 && w.bbox.y1 < y1
                                   && w.bbox.x1 < cx * 0.5);
  if (leftWords.length < 2 && shape) leftWords = shape.left;
  const leftHdr = words.filter(w => /접|번|방\s*문/.test(w.text) && w.bbox.x1 < cx * 0.5
                                 && Math.abs(w.bbox.y0 - sales.bbox.y0) < h * 3);
  let lx0, lx1;
  if (leftWords.length >= 2) {
    lx0 = median(leftWords.map(w => w.bbox.x0)) - 30;
    lx1 = median(leftWords.map(w => w.bbox.x1)) + 15;
  } else if (leftHdr.length) {
    lx0 = Math.min(...leftHdr.map(w => w.bbox.x0)) - 60;
    lx1 = Math.max(...leftHdr.map(w => w.bbox.x1)) + 35;
  } else { lx0 = width * 0.17; lx1 = width * 0.28; }

  // 문자 칸 오른쪽 끝: 헤더 "조치" 글자 끝. 못 찾으면 접번 칸 끝~금액 칸 시작의 75% 지점
  const actHdr = words.find(w => /조\s*치/.test(w.text) && w.bbox.x0 > lx1 && w.bbox.x1 < ax0 && Math.abs(w.bbox.y0 - sales.bbox.y0) < h * 3);
  // 조치 칸까지(금액 칸 앞) 같이 읽고, 읽은 뒤 줄마다 빈칸 위치로 문자/조치를 나눔(ocr.js readMsg)
  const mx1 = ax0 - 4;
  // 머리글 '문자'는 문자 칸 가운데에 놓임 → 칸 왼쪽 끝에서 같은 거리만큼 오른쪽이 조치 칸과의 경계 (오더가 하나뿐인 표에서 씀)
  const msgHdr = words.find(w => /^문\s*자$/.test(w.text.trim()) && w.bbox.x0 > lx1 && w.bbox.x1 < ax0 && Math.abs(w.bbox.y0 - sales.bbox.y0) < h * 3);
  const split = msgHdr ? msgHdr.bbox.x0 + msgHdr.bbox.x1 - (lx1 + 12) : null;
  const clamp = r => ({ x0: Math.max(0, Math.round(r.x0)), x1: Math.min(width, Math.round(r.x1)),
                        y0: Math.max(0, Math.round(r.y0)), y1: Math.min(height, Math.round(r.y1)) });
  return {
    left: clamp({ x0: lx0, x1: lx1, y0, y1 }),
    // 문자 칸 맨 앞의 오더 코드("3_6716", "6075ⓟ") — 접번 뒤 4자리와 같아서 접번 확인에 씀
    code: clamp({ x0: lx1 + 2, x1: lx1 + (ax0 - lx1) * 0.32, y0, y1 }),
    // 문자 칸 전체("2_6691 00:00행복로456번길…") — 시각 뒤 주소를 뽑는 데 씀
    msg: clamp({ x0: lx1 + 2, x1: mx1, y0, y1 }),
    amt: clamp({ x0: ax0, x1: ax1, y0, y1 }),
    pay: clamp({ x0: px0, x1: px1, y0, y1 }),
    lineH: h, payHidden, noHeader, split,
    firstY: noHeader && shape ? shape.left.map(w => w.bbox.y0).sort((a, b) => a - b).find((v, i, a) => a[i + 1] - v < h * 4) ?? null : null, // 머리줄을 못 읽은 표에서 첫 접번이 보이는 높이 (바로 아래에 짝이 없는 글자는 표 위의 잡음)
  };
}

export function parseDate(t) {
  const m = String(t).match(/(\d{2})\s*[.,]\s*(\d{2})\s*[.,]\s*(\d{2})/);
  if (!m) return null;
  const [, yy, mm, dd] = m.map(Number);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  return `20${String(yy).padStart(2, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

// expectLen: 글자 폭으로 짐작한 실제 글자 수(₩ 포함). "]" 같은 글자가 숫자 1인지 잡티인지 가릴 때 씀
function parseMoney(t, expectLen = null) {
  // "]", "|", "l", "I", "!" 는 숫자 1이기도 하고(₩]60,000 = ₩160,000) 잡티이기도 함(₩]18,000 = ₩18,000).
  // 글자 폭으로 짐작한 글자 수에 더 가까운 쪽을 고르고, 폭을 모르거나 똑같이 가까우면 잘못 읽은 것으로 둠
  const s0 = String(t).replace(/\s+/g, '');
  const RE_ONE = /(?<=[\\₩W#\d,])[\][|lI!](?=[\d,])/g;
  // 첫 쉼표 앞이 4자리("1270,000")면 ₩를 1로 읽었거나(₩270,000) 쉼표를 빠뜨린 것(₩1,270,000) — 여기서는 알 수 없음.
  // 숫자 아닌 글자 바로 뒤에 쉼표가 오면("뻐,323,000" = ₩1,323,000) 맨 앞 숫자가 깨진 것. 둘 다 믿지 않고 그 줄만 다시 읽음
  const headLost = /(?<!\d)\d{4},\d{3}(?!\d)/.test(s0) || /(^|[^\d])[.,]\d{3}/.test(s0);
  let s = s0;
  if (RE_ONE.test(s)) {
    const asOne = s.replace(RE_ONE, '1'), asJunk = s.replace(RE_ONE, '');
    const dOne = expectLen ? Math.abs(asOne.length - expectLen) : 0, dJunk = expectLen ? Math.abs(asJunk.length - expectLen) : 0;
    if (dOne < dJunk) s = asOne; else if (dJunk < dOne) s = asJunk;
  }
  // ₩0 이 "\()", "\)", "빌0", "\O" 처럼 읽히는 경우
  if (/^[^\d]{0,2}[\\₩W#][()0Oo]{1,2}$|^[^\d]{0,2}[()]{1,2}$|^\S?[0Oo]$/.test(s)) return { raw: '0', value: 0, bad: false };
  // "₩" 글자만 남은 줄 = ₩0 의 0이 지워진 경우로 보고 0 (확인 표시는 붙임)
  if (/^[^\d]{0,2}[\\₩W#]$/.test(s)) return { raw: '0', value: 0, bad: false, guess: true };
  const runs = s.match(/\d[\d,]*/g);
  if (!runs) return null;
  const raw = runs.sort((a, b) => b.length - a.length)[0].replace(/,+$/, '');
  const value = Number(raw.replace(/,/g, ''));
  if (value > 10000000) return null; // 1천만 원 넘는 값은 잘못 읽은 숫자로 봄
  // "00,000", "0,000" 처럼 0으로 시작하는 큰 숫자는 앞자리를 못 읽은 것.
  // "\/50,000" 처럼 ₩와 숫자 사이에 숫자 아닌 글자가 끼어 있으면 그 글자가 숫자를 잘못 읽은 것(₩750,000)
  // "밥]1,/42,000"처럼 숫자 덩어리가 둘 이상(사이에 잡티)이면 앞자리를 잘못 읽은 것 → 긴 쪽만 믿으면 1,742,000이 42,000이 됨(검수 2026.12.15)
  const bad = headLost || (raw.length > 1 && raw[0] === '0') || /[\\₩W#][^\d,]+\d/.test(s) || runs.filter(x => x.replace(/,/g, '')).length > 1;
  // "/" 한 글자만 숫자 자리에 낀 경우는 보정 후보로 남겨 둠 (예: "/50,000" → slash: "/50000")
  const sl = s.match(/[\\₩W#](\/[\d,]+)$/);
  return { raw, value, bad, slash: sl ? sl[1].replace(/,/g, '') : null };
}

// 결제 칸은 사실상 "카드"/"통장" 둘 중 하나. 정확히 읽힌 경우만 바로 정하고,
// 비슷하게 읽힌 경우(토지·토즈 → 통장, 가드·기존 → 카드)는 값을 넣되 확인 표시
export function parsePay(t) {
  const s = String(t).replace(/[^\p{L}]/gu, ''); // "토,자" → "토자"
  if (/^(카드|통장|현금|미수)$/.test(s)) return { v: s, sure: true };
  if (/현금/.test(s)) return { v: '현금', sure: true };
  if (/미수/.test(s)) return { v: '미수', sure: true };
  const tong = /[통토톤롱]|장/.test(s), card = /[카캬가]|드/.test(s);
  if (tong && !card) return { v: '통장', sure: false };
  if (card && !tong) return { v: '카드', sure: false };
  return null;
}

// 정산 표 문자 칸: "[표식·채널][순번_]접번4자리[표식] HH:MM 주소[♡메모]"
//  예) "2_6691 00:00백범로…", "6075ⓟ00:00안남로…", "ⓝ내방2_4054 00:00큰우물로…", "1_4760 13:00비즈니스로…"(예약)
// 표식(ⓟ P콜, ⓝ N콜 등)·순번·시각은 앞부분이라 시각(HH:MM) 뒤를 주소로 봄. ♡·'고객방문' 뒤는 메모라 버림.
// 주소 끝에 붙은 메모(…106호꺼짐현상)는 그대로 둠 — 도로명+건물번호만 확인에 쓰고, 뒷부분은 중요하지 않음.
// lines: 한 줄(행) 띠 안의 문자 칸 글줄들(위→아래). 다른 행의 주소를 가져오지 않도록(검수 2026.12.15)
//  - 시각은 띠의 **첫 글줄**에서만 찾음. 첫 글줄에 없으면(시각이 깨졌거나 띠가 어긋남) 주소를 비움
//  - 뒤 글줄에 또 시각이 나오면 다음 행이 섞인 것 → 그 앞까지만 씀
const RE_TIME = /([0-2O][\dO])\s*[:;.：]\s*([0-5O][\dO])/;

// 콜 구분: 문자 칸 시각 앞 표식. ⓟ = P콜, ⓝ = N콜, ⓟⓒ = PC콜, 없으면 일반(null) (사용자 설명 2026.12.15)
// 한글 OCR은 ⓟ를 4자리 코드 바로 뒤 "(0)", "0)", "0.0)", "00)"처럼 닫는 괄호로 읽고, ⓟⓒ는 괄호 뒤에 글자가 더 붙음("00)5/")
// odd: 뭔가 찍혀 있는데 어느 표식인지 확실하지 않음 → 화면에 '콜 구분 확인' (단가가 조용히 달라지지 않게)
export function callFromHead(head) {
  const h = String(head || '').replace(/\s+/g, '');
  if (/ⓝ|\([nN]\)/.test(h)) return { type: 'N', odd: false };
  // "ⓟ숨고4_5098ⓢ", "ⓝ내방2_4054": 표식이 채널 이름 앞에 있음
  const ch = h.match(/^(.*?)(숨고|내방)/);
  if (ch) {
    const pre = ch[1].replace(/[^ⓟ®()[\]{}<>?0-9a-zA-Z&]/g, '');
    if (ch[2] === '내방') return { type: pre ? 'N' : null, odd: true };
    return { type: pre ? 'P' : null, odd: !/ⓟ|®|[)\]]/.test(pre) };
  }
  const m = h.match(/^[^0-9]{0,3}(?:\d[^0-9]{0,2})?(\d{4})(.*)$/) || null;
  // 순번 1자리 + 코드 4자리가 붙어 5자리로 읽힌 것("26691")이 보통 꼴
  const five = h.match(/^[^0-9]{0,3}\d[^0-9]{0,2}\d{4}$/) || h.match(/^[^0-9]{0,3}\d{4}$/);
  if (five) return { type: null, odd: false };
  if (!m) return { type: null, odd: true };
  const tail = m[2];
  if (/ⓟ|®|\([pP]\)/.test(tail)) return { type: /ⓒ|©|\([cC]\)/.test(tail) ? 'PC' : 'P', odd: false };
  const c = tail.match(/^[^)\]]*[)\]](.*)$/);
  if (c) c[1] = c[1].replace(/^[0oO]+$/, ''); // "(8)000:00": 시각의 0이 앞에 붙은 것
  if (c && !/</.test(c[1]) && !/</.test(tail)) return { type: c[1] ? 'PC' : 'P', odd: !!c[1] };
  if (/<|©|ⓒ/.test(tail) && /[)\]]/.test(tail)) return { type: 'PC', odd: !c || !c[1] };
  return { type: null, odd: true };
}
export const callTypeFromHead = head => callFromHead(head).type;
// 접수 화면 오더내역 줄의 콜 구분: 코드 4자리와 시각 사이의 동그라미 표식 (사용자 2026.12.28: "0310ⓟ00:00…"은 P콜, ⓟⓒ는 PC콜)
// texts: 새 엔진이 세 번 읽은 글, ring: 동그라미를 모양으로 찾은 결과(circleMark), last4: 이 오더 접번의 뒤 4자리(모르면 null → 아무 코드나)
// 반환: { code, hits, type, plain, ask } plain = ⓢ를 읽음(일반 단가), ask = 확인할 칸. 이 오더의 줄이 아니면 null
export function callFromReads(texts, ring, last4 = null) {
  const re = new RegExp(`^(\\D{0,4}(?:\\d[_.,\\-]?)?)(${last4 || '\\d{4}'})(\\D{0,3}|\\d)[0-2]\\d[:：;.][0-5]\\d`);
  const got = texts.map(t => String(t || '').replace(/\s/g, '').match(re)).filter(Boolean); if (!got.length) return null;
  const code = got.map(m => m[2]).sort((a, b) => got.filter(m => m[2] === b).length - got.filter(m => m[2] === a).length)[0], rows = got.filter(m => m[2] === code);
  const out = (type, ask = false, plain = false) => ({ code, hits: rows.length, type, plain, ask });
  // "ⓟ숨고4_5098 ⓢ00:00", "ⓝ내방2_4054 00:00": 표식이 채널 이름 앞에 있음 (정산 화면과 같은 규칙)
  const ch = rows.map(m => m[1].match(/^(.?)(숨고|내방)/)).filter(Boolean), front = ch.filter(m => m[1]);
  if (front.length) return front[0][2] === '내방' ? out('N', true) : out('P', front.length < 2);
  const kind = s => (/^(?:p\)?[c©ⓒ@]|[©ⓒ])$/i.test(s) ? 'PC' : /^(?:[p④①Ø@®][③⑤⑧s]|[③⑤⑧s][p④①Ø@®])$/i.test(s) ? 'PS' : /^[p④①Ø@®]$/i.test(s) ? 'P' : /^[③⑤⑧s]$/i.test(s) ? 'S' : /^[nⓝ]$/i.test(s) ? 'N' : '');
  const n = k => rows.filter(m => kind(m[3]) === k).length, p = n('P'), pc = n('PC'), s = n('S');
  if (n('N')) return out('N', true);
  if (pc) return out('PC', pc < 2 && ring !== 'PC');
  if (n('PS') || (p && s)) return out('P', true); // S콜이 P콜로 바뀐 것
  if (s) return s > 1 || ring === 'P' ? out(null, false, true) : out(null, true);
  if (p) return ring === 'PC' ? out('PC', true) : out('P', p < 2 && ring !== 'P');
  if (ring === 'P' || ring === 'PC') return out(ring, true); // 동그라미만 보이고 글자를 못 읽음
  return out(null, rows.filter(m => /\D/.test(m[3])).length > 1); // 뭔가 찍혀 있는데 무엇인지 모름
}
// 오더내역에서 읽은 줄들(calls: { code, type, plain, ask })에서 이 접번의 콜 구분을 골라 r에 넣음. 다른 코드의 줄은 지난 오더라 쓰지 않음
// 접번이 없으면(위쪽이 잘린 사진) 표에 오더가 한 줄뿐일 때만(calls_one). 접번이 바뀌면 다시 부름
export function applyCall(r) {
  const calls = r.calls || [], c = r.order_no ? calls.find(x => x.code === r.order_no.slice(-4)) : r.calls_one && calls.length === 1 ? calls[0] : null;
  r.call_type = c?.type || null; r.call_plain = !!c?.plain;
  r.unsure = (r.unsure || []).filter(k => k !== 'call_type'); if (c?.ask) r.unsure.push('call_type');
  return r;
}
// 두 번 읽은 줄들을 합침. 같은 줄을 다르게 읽었으면 확인할 칸으로
export function mergeCalls(a = [], b = []) {
  const out = a.map(x => { const y = b.find(q => q.code === x.code); if (!y || (y.type === x.type && y.plain === x.plain)) return y ? { ...x, ask: x.ask && y.ask } : x;
    const best = !x.type && y.type ? y : x; return { ...best, plain: false, ask: x.plain || y.plain || !!(x.type && y.type) || best.ask }; });
  return [...out, ...b.filter(y => !a.some(x => x.code === y.code))];
}
const RE_JIBUN = /[가-힣]{1,6}동\s?\d{1,4}(?:-\d{1,4})?(?![\d가-힣])|[가-힣]{1,6}동\s?\d{1,4}-\d{1,4}/;
// 정산 문자 칸 주소 끝의 ♡와 잘린 메모("♡고", "♡고객방")를 지움. ♡는 "<2"·"?2"·"%"·"｜"로, 호·층 뒤에서는 "0"·"으"·"인"으로도 읽힘 (2026.12.27)
// '고객센터'처럼 이름에 든 고객은 남기려고 글 끝에 있을 때만 봄
const RE_HEART_END = /[<>%?|｜ㅣ;。“”"'`^\s]+[27]?\s*$/;
export function dropMemo(s) {
  let t = s.replace(/고\s*객(?:\s*방(?:\s*문(?:\s*요)?)?)?\s*$/, ''), cut = t !== s;
  if (!cut) { t = s.replace(/([<>%?。“”"][27?%|]?|(?<=\d\s?)[호층]\s?[0-9ㅇ으인]?)\s*고\s*$/, '$1'); cut = t !== s; }
  for (let i = 0; i < 4; i++) { const m = t.match(RE_HEART_END); if (!m || !/[^\s\d]/.test(m[0])) break; t = t.slice(0, m.index); }
  return cut ? t.replace(/(?<=\d\s?[호층])\s?[0-9ㅇ으인]\s*$/, '') : t.replace(/(?<=\d호)\d$/, '');
}
export function parseMsgAddress(lines) {
  let ls = (Array.isArray(lines) ? lines : [lines]).map(l => String(l || '').trim()).filter(Boolean);
  // Tesseract가 시각 줄 몇 px 위에 짧은 조각 줄("나 움", "호", 앞 줄 ♡ 찌꺼기)을 만들 때가 있음 → 시각 줄보다 위의 짧은(5자 이하) 조각은 무시.
  // 시각 줄 위에 긴 글줄이 있으면 띠가 어긋난 것이라 주소를 비움
  const i = ls.findIndex(l => RE_TIME.test(l));
  if (i < 0 || ls.slice(0, i).some(l => l.replace(/\s/g, '').length > 5)) return { address: null };
  ls = ls.slice(i);
  const t = ls[0].match(RE_TIME);
  const { type: call_type, odd: call_odd } = callFromHead(ls[0].slice(0, t.index));
  const parts = [ls[0].slice(t.index + t[0].length)];
  for (const l of ls.slice(1)) { if (RE_TIME.test(l)) break; parts.push(l); } // 줄바꿈이 글자 단위라 붙여 씀
  // 글줄 끝·시작의 구두점 잡티("행복로71번길, 11")는 지우고 이음
  let body = parts.map(p => p.replace(/^[,.;:'"`·]+|[,.;:'"`·_、]+$/g, '')).join('').split(/[♡♥❤]|<\?|\(\?|©|고\s*객\s*방\s*문|방\s*문\s*요\s*청/)[0];
  const heart0 = /\d0(?=[<?%|｜]\S{0,2}\s*(?:고\s*(?:객[\s\S]{0,8})?)?$)/.test(body); // 숫자 바로 뒤의 ♡가 "0<2"로 읽혔을 수 있음(42♡고 → 420<2고) → 새 모델로 확인
  body = dropMemo(body).replace(/_/g, ' ').replace(/^[ⓟⓝⓢⓒ©®\s]+/, '').replace(/[*,?\s]+$/, '').replace(/\s+/g, ' ').trim()
    .replace(/^([가-힣\s]+?)(?=\d)/, a => a.replace(/\s/g, '')) // 도로명 안에 낀 띄어쓰기("국제 대 로237")
    .replace(/번\s?[길걸]\s?(?=\d)/g, '번길'); // "28번 길13", "573번걸37"
  // 도로명+건물번호 또는 지번(○○동 123-4) 꼴이 맨 앞에 있을 때만 주소로 씀 (메모만 있는 줄이 주소가 되지 않게)
  const head = body.slice(0, 24);
  const sp = splitAddress(head);
  // raw: 주소 꼴이 아니어도 시각 뒤 글자를 남김 — 기존 접수 기록 주소와 대조해 접번을 확인하는 데 씀(저장은 안 함)
  if (!(sp && sp.start <= 2) && !(RE_JIBUN.test(head) && head.search(RE_JIBUN) <= 2)) return { address: null, raw: body || null, call_type, call_odd };
  return { address: body, raw: body, call_type, call_odd, heart0 };
}

// 정산 표 조치 칸(예: "윈설대행 17.6", "R060ti 8g/5700x/32g 264"). 입력값 그대로 저장(숫자 포함).
// 칸 안 줄바꿈은 글자 단위일 때(…/리 | 퍼파워)가 많아, 한글·"/"로 끊긴 곳은 붙이고 나머지는 한 칸 띄움
export function joinAction(lines) {
  const ls = lines.map(l => String(l || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!ls.length) return null;
  let s = ls[0];
  for (const l of ls.slice(1)) s += (/[가-힣/\d]$/.test(s) && /^[가-힣/]/.test(l)) || /\/$/.test(s) ? l : ' ' + l;
  // 글자·숫자가 하나도 없는 잡티 조각("、”", "^", "。、。")은 지움
  s = s.split(' ').filter(t => /[가-힣A-Za-z0-9]/.test(t)).join(' ').replace(/^[|_ㅣ.,]+|[|_ㅣ.,]+$/g, '').replace(/(?:\s0{1,6})+$/, '').trim();
  // 부품 이름 자리의 굳어진 오독: "256ssd" → 25655·512550, "…ti외 220" → ti2| 220
  s = s.replace(/\b(128|256|512)\s?5{1,2}[0dD]?(?=[\/\s.]|$)/g, '$1ssd').replace(/(?<=[a-zA-Z0-9]{2})2[|\])](?=\s|$)/g, '외')
    .replace(/\bR[xXE][tTX](?=\s?\d{4})/g, 'Rtx').replace(/((?:[rR]tx)?\s?[2-5]0[5-9]0t)(?=[외\s\/]|$)/g, '$1i') // 5060t → 5060ti
    // CPU 이름 "I5-6400(r)": 대문자 I가 1로 읽히거나 빠짐, (r)의 여는 괄호가 빠짐
    .replace(/(^|[\/\s])[1l|]?([3579])-(\d{4,5}[a-zA-Z]{0,2})(?=[(\/\s]|$)/g, '$1I$2-$3').replace(/(\d{1,4}[gG]?)r\)/g, '$1(r)');
  return s || null;
}

// 가격이 줄 끝에서 갈라진 것("설치/6" + "6" → "설치/6 6")을 붙임: 붙인 수(천 원)가 매출 + 부가세와 똑같을 때만
export function joinPrice(action, sales, vat) {
  const m = /(?<![\d.A-Za-z가-힣])(\d{1,3}) (\d{1,3})$/.exec(action || ''), sum = (Number(sales) || 0) + (Number(vat) || 0);
  return m && sum > 0 && Number(m[1] + m[2]) * 1000 === sum && Number(m[2]) * 1000 !== sum ? action.slice(0, m.index) + m[1] + m[2] : action;
}

// 조치내역이 이상해 보이면 true → 일괄 화면에서 노란 칸 (값은 그대로 두고 체크도 끄지 않음)
// 예: "25655"(256ssd 오독), "모모! 99", "고피판", "묘%5060…"
// 조치가 아니라 얼룩을 읽은 글자 뭉치인지 (너무 길거나, 한글·숫자가 거의 없음)
export const junkAction = s => !!s && (s.length > 60 || (s.length > 8 && (s.match(/[가-힣\d]/g) || []).length < s.length * 0.3));
// 예전 값(was)이 새 값(now)을 품고 더 길 때, 남는 조각이 진짜 글자면 true
export function keepsOld(was, now) {
  const nz = s => (s || '').replace(/[^가-힣A-Za-z0-9]/g, ''), a = nz(was), b = nz(now);
  if (a.length <= b.length || !a.includes(b)) return false;
  const at = a.indexOf(b), left = a.slice(0, at), right = a.slice(at + b.length), part = /cpu|ssd|hdd|ram|mb|lcd|led|win|vga|usb|pc|Cpu|Ram|Lcd|Led|Win|CPU|SSD|HDD|RAM|MB|LCD|LED|WIN|VGA|USB|PC|OS|SW|HW|AS|\d+g/;
  const dirt = x => !x || (/^[A-Za-z]{1,3}$/.test(x) && !part.test(x)) || (/\d$/.test(b) && x === right && /^\d+$/.test(x));
  return !(dirt(left) && dirt(right));
}
export function actionLooksOdd(s) {
  if (!s) return false;
  const t = s.replace(/\s+/g, '');
  // 숫자 덩어리는 공백을 지우기 전 원문에서 봄 ("25655 29.7"을 붙이면 "2565529.7"이 되어 빠짐)
  return t.length < 3 || /[^가-힣A-Za-z0-9./×+\-()~,]/.test(t) || /(?<![\d.])\d{5,}(?![\d.])/.test(s)
    || /^\d+$/.test(t) || /\d[sS]\d[sS]/.test(t);
}

// 주소 닮음 정도(0~1): a(정산 문자 칸의 짧은 주소)의 글자쌍이 b(접수 기록 주소)에 얼마나 들어 있는지.
// 정산 문자 칸 주소는 접수 주소를 줄인 사본이라 "포함" 비율로 봄. 한글·숫자만, 앞 24글자만 비교
export function addrSim(a, b) {
  const norm = s => String(s || '').replace(/[^가-힣0-9]/g, '');
  const x = norm(a).slice(0, 24), y = norm(b);
  if (x.length < 4 || y.length < 4) return null;
  const grams = s => { const g = []; for (let i = 0; i < s.length - 1; i++) g.push(s.slice(i, i + 2)); return g; };
  const yg = new Set(grams(y));
  const xg = grams(x);
  return xg.filter(g => yg.has(g)).length / xg.length;
}

// 문자 칸이 좁은 폰에서는 코드("3_1234")와 시각("00:00주소")이 두 줄로 나뉨 → 한 줄로 합쳐서 뒤 규칙(코드 바로 뒤에 시각)이 그대로 통하게
const RE_CODE_ONLY = /^\D{0,3}(?:\d[\s_.\-\]|)]{0,3})?\d{4}\D{0,3}$/, RE_TIME_HEAD = /^[^\d가-힣]{0,2}[0-2O][\dO]\s*[:;.：]{1,2}\s*[0-5O][\dO]/;
export function joinCodeTime(lines, lineH) {
  const ls = [...lines].sort((a, b) => a.y - b.y), out = [];
  for (let i = 0; i < ls.length; i++) {
    const a = ls[i], b = ls[i + 1];
    if (b && b.y - a.y < lineH * 2.4 && RE_CODE_ONLY.test(a.text.trim()) && RE_TIME_HEAD.test(b.text.trim())) {
      out.push({ ...a, text: a.text.trim() + ' ' + b.text.trim() }); i++;
    } else out.push(a);
  }
  return out;
}
const RE_CODE4 = /(\d{4})(?:0{0,2}[)ⓟⓝⓢⓒ©®])*\s*(?:0{2,3}[:;.,(]|[0-2]\d\s*[:;]\s*\d{2})/;

// 접번 앞자리 고치기: 뒤 4자리는 문자 칸 코드와 같고, 앞 2자리는 같은 표의 다른 접번과 이어짐(±3000)
//  예) 접번 801234 + 코드 1234, 다른 줄 500900·501300 → 501234.  접번을 아예 못 읽은 줄도 코드로 채움
export function fixOrderNos(rows) {
  const good = rows.filter(r => r.order_no && r.code4 && r.order_no.endsWith(r.code4)).map(r => Number(r.order_no));
  const mid = median(good);
  if (good.length < 2 || good.filter(n => Math.abs(n - mid) <= 3000).length < 2) return;
  for (const r of rows) {
    if (!r.code4 || (r.order_no && r.order_no.endsWith(r.code4) && Math.abs(Number(r.order_no) - mid) <= 3000)) continue;
    const base = Math.floor(mid / 10000) * 10000 + Number(r.code4);
    const n = [base - 10000, base, base + 10000].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0];
    if (Math.abs(n - mid) > 3000) continue;
    const drop = () => { r.flags = (r.flags || []).filter(f => f !== '접번 확인'); };
    if (r.order_no && r.order_no.endsWith(r.code4)) { r.order_no = String(n); drop(); }          // 뒤 4자리가 두 칸에서 같음 → 확실
    else if (!r.order_no) { r.order_no = String(n); if (r.code_sure) drop(); }                   // 코드를 두 번 똑같이 읽었을 때만 표시 없이
  }
}

// col: { left:[{text,y}], amt:[{text,y}], pay:[{text,y}] } (y = 원본 이미지 기준 줄 중심)
// 반환: { rows, missing } — missing: 행 간격이 평소의 1.5배를 넘는 곳에서 못 읽은 것으로 보이는 줄 수
export function buildSettlementRows(col, lineH = 30) {
  // col.hard: 머리줄이 안 보이거나 칸이 좁은 표. 아래 heads·trip·fixOrderNos는 이런 표에만 씀
  if (col.hard && col.code) col.code = joinCodeTime(col.code, lineH);
  if (col.hard && col.msg) col.msg = joinCodeTime(col.msg, lineH);
  // 줄 첫머리 표식: 문자 칸의 "코드 시각" 줄은 오더마다 딱 한 번, 그 줄 맨 위에 있음
  const heads = [];
  if (col.hard) for (const l of [...(col.code || []), ...(col.msg || [])].sort((a, b) => a.y - b.y)) {
    const code4 = (l.text.match(RE_CODE4) || [])[1] || null, timeOnly = !code4 && RE_TIME_HEAD.test(l.text.trim());
    if (!code4 && !timeOnly) continue;
    const y = timeOnly ? l.y - (col.narrow ? lineH * 1.5 : 0) : l.y;
    const same = heads.find(h => Math.abs(h.y - y) < lineH * 1.6);
    if (same) { if (code4) same.codes.push(code4); } else heads.push({ y, codes: code4 ? [code4] : [] });
  }
  const orders = col.left.map(l => ({ y: l.y, no: (l.text.replace(/\s+/g, '').match(/(?<![\d.,])(\d{6})(?![\d.,])/) || [])[1] }))
                         .filter(o => o.no);
  const dates = col.left.map(l => ({ y: l.y, date: parseDate(l.text) })).filter(d => d.date);
  const offs = [];
  for (const o of orders) {
    const d = dates.find(x => x.y > o.y && x.y - o.y < lineH * 3);
    if (d) offs.push(d.y - o.y);
  }
  const off = median(offs) ?? lineH * 1.6;

  // 행 기준점: 접번 줄. 접번을 못 읽은 행은 방문일 줄로 대신
  const anchors = orders.map(o => ({ y: o.y, order_no: o.no }));
  for (const d of dates) {
    if (!orders.some(o => Math.abs(d.y - off - o.y) < lineH)) anchors.push({ y: d.y - off, order_no: null });
  }
  // 금액 칸은 숫자뿐이라 흐린 화면에서도 잘 읽힘: 매출·부가·자재 세 줄 묶음 = 오더 하나.
  // 접번·방문일을 못 읽은 줄도 금액 묶음이 있으면 줄을 세움 (안 세우면 그 오더가 통째로 빠짐)
  const groups = [];
  if (col.hard) for (const l of [...col.amt].filter(l => /\d|[()]/.test(l.text)).sort((a, b) => a.y - b.y)) {
    const g = groups[groups.length - 1];
    if (g && l.y - g[g.length - 1].y < lineH * 2.1) g.push(l); else groups.push([l]);
  }
  const trip = groups.filter(g => g.length === 3 && g.slice(0, 2).every(l => /\d{1,3}[,.]\d{3}/.test(l.text)));
  const offs3 = trip.map(g => { const a = anchors.find(x => Math.abs(x.y - g[1].y) < lineH * 2); return a ? a.y - g[1].y : null; }).filter(v => v != null);
  const off3 = median(offs3) ?? -lineH * 0.7;
  for (const g of trip) if (!anchors.some(a => Math.abs(a.y - g[1].y) < lineH * 2.2)) anchors.push({ y: g[1].y + off3, order_no: null, filled: true });
  anchors.sort((a, b) => a.y - b.y);
  const gaps = anchors.slice(1).map((a, i) => a.y - anchors[i].y);
  const pitch = median(gaps) ?? lineH * 5;
  // 접번·방문일을 둘 다 못 읽은 줄도 표 간격은 일정하므로 그 자리에 줄을 세움(접번 확인 표시 → 그 줄만 다시 읽음).
  // 안 세우면 그 줄의 금액·조치가 위 줄에 섞여 들어가 조용히 틀린 값이 됨
  const moneyAt = (y0, y1) => col.amt.filter(l => l.y >= y0 && l.y < y1 && /\d{1,3},\d{3}/.test(l.text)).length;
  if (gaps.length >= 2) {
    for (let i = anchors.length - 1; i > 0; i--) {
      const g = anchors[i].y - anchors[i - 1].y, n = Math.round(g / pitch) - 1;
      if (g > pitch * 1.5) for (let k = n; k >= 1; k--) {
        const y = anchors[i - 1].y + g * k / (n + 1);
        if (moneyAt(y - pitch * 0.35, y + pitch * 0.65) >= 2) anchors.splice(i, 0, { y, order_no: null, filled: true });
      }
    }
    const last = anchors[anchors.length - 1].y + pitch, first = anchors[0].y - pitch;
    if (moneyAt(last - pitch * 0.35, last + pitch * 0.65) >= 2) anchors.push({ y: last, order_no: null, filled: true });
    if (moneyAt(first - pitch * 0.35, first + pitch * 0.65) >= 2) anchors.unshift({ y: first, order_no: null, filled: true });
  }
  // 접번을 못 읽었어도(깨진 액정·손가락) 문자 칸 첫머리가 보이면 그 자리에 줄을 세움
  if (heads.length) {
    const offH = heads.map(h => { const a = anchors.find(x => !x.filled && x.y > h.y - lineH * 0.5 && x.y - h.y < pitch * 0.6); return a ? a.y - h.y : null; }).filter(v => v != null);
    if (offH.length >= 2) {
      const d = median(offH);
      for (const h of heads) if (!anchors.some(a => Math.abs(a.y - h.y - d) < pitch * 0.45)) anchors.push({ y: h.y + d, order_no: null, filled: true });
      anchors.sort((a, b) => a.y - b.y);
      if (col.narrow) for (const a of anchors) { const h = heads.find(x => a.y > x.y - lineH * 0.5 && a.y - x.y < pitch * 0.6); if (h) a.top = h.y - lineH * 0.7; }
    }
  }
  const missing = anchors.slice(1).map((a, i) => a.y - anchors[i].y).reduce((n, g) => n + (g > pitch * 1.5 ? Math.round(g / pitch) - 1 : 0), 0);

  // 금액 칸은 오른쪽 정렬이라 글자 수와 폭이 비례함. 읽은 글자 수에 비해 폭이 넓으면 앞자리를 빠뜨린 것
  // (예: "₩750,000"을 "50,000"으로 읽으면 부가세 검사도 통과해 버림 → 폭으로 잡음)
  const charW = median(col.amt.filter(l => l.w && l.text.replace(/\s/g, '').length >= 5)
                              .map(l => l.w / l.text.replace(/\s/g, '').length));
  const tooWide = l => charW && l.w && l.w > charW * (l.text.replace(/\s/g, '').length + 1.2);

  const rows = anchors.map((a, i) => {
    const top = a.top ?? a.y - pitch * 0.35;
    const bottom = anchors[i + 1] ? anchors[i + 1].top ?? anchors[i + 1].y - pitch * 0.35 : a.y + pitch * 0.75;
    const inBand = arr => arr.filter(l => l.y >= top && l.y < bottom);
    const flags = [];

    const date = inBand(dates)[0]?.date || null;
    const msg = parseMsgAddress(inBand(col.msg || []).sort((p, q) => p.y - q.y).map(l => l.text));
    let action = joinAction(inBand(col.act || []).sort((p, q) => p.y - q.y).map(l => l.text));
    if (junkAction(action)) action = null;
    // 문자 칸 코드: "N_XXXX" 또는 "XXXXⓟ" 꼴에서 뒤 4자리 (줄 첫머리만)
    const code4 = (col.code || []).filter(l => l.y >= top && l.y < bottom)
      // 코드 바로 뒤에 접수 시각 "00:00"이 붙는 모양으로만 찾음 (주소 번지 "1574" 같은 숫자를 코드로 오해하지 않게)
      // ⓟ가 0으로 읽혀 코드와 시각 사이에 붙은 줄("0310" + "000" + "00:00")은 끝 4자리가 밀림 → 첫 4자리가 접번 끝과 같으면 그것이 코드
      .map(l => (a.order_no && new RegExp('^\\D{0,2}(?:\\d\\s*_\\s*)?' + a.order_no.slice(-4) + '\\s?[0oO]{1,3}\\s?[0-2]\\d\\s*[:;.]\\s*\\d\\d').test(l.text.trim()) ? a.order_no.slice(-4) : (l.text.match(RE_CODE4) || [])[1]))
      .find(Boolean) || heads.find(h => h.y >= top && h.y < bottom)?.codes[0] || null;
    const seen4 = heads.filter(h => h.y >= top && h.y < bottom).flatMap(h => h.codes);
    const money = inBand(col.amt).map(l => {
      const m = parseMoney(l.text, charW && l.w ? Math.round(l.w / charW) : null);
      if (m && tooWide(l)) m.bad = true;
      // 읽은 금액의 글자 수(₩ 포함)보다 칸이 2.5글자 넘게 넓으면 앞자리를 못 읽은 것 (₩1,742,000 → 42,000)
      if (m && m.value > 0 && charW && l.w && l.w > charW * (m.value.toLocaleString('en-US').length + 1 + 2.5)) m.bad = true;
      return m;
    })
                                 .filter(Boolean).slice(0, 3);
    let [s, v, m] = money;
    let sales = s?.value ?? null, vat = v?.value ?? null, material = m?.value ?? null;

    // "/"는 숫자 1이나 7을 잘못 읽은 것(₩750,000 → "\/50,000"). 두 경우를 다 넣어 보고
    // 부가세 10%·천 원 단위·자재 ≤ 매출을 모두 만족하는 경우가 딱 하나면 그 값으로 고침
    if (s?.bad && v?.bad && s.slash && v.slash) {
      const ok = [];
      for (const ds of ['1', '7']) for (const dv of ['1', '7']) {
        const S = Number(s.slash.replace('/', ds)), V = Number(v.slash.replace('/', dv));
        if (Math.abs(V - Math.round(S / 10)) <= 1 && (S + V) % 500 === 0 && (material == null || material <= S)) ok.push([S, V]);
      }
      if (ok.length === 1) { [sales, vat] = ok[0]; s.bad = v.bad = false; flags.push('글자 보정'); }
    }
    // 금액 검사: 부가세 = 매출의 10%, 합계는 천 원 단위. 안 맞으면 처리금액을 비움(틀린 금액이 들어가지 않게)
    let amount = null;
    if (s && v && !s.bad && !v.bad) {
      // 합계는 보통 천 원 단위지만 500원 단위도 있음 (예: 1,005,000 + 100,500 = 1,105,500)
      if (Math.abs(vat - Math.round(sales / 10)) <= 1 && (sales + vat) % 500 === 0) amount = sales + vat;
      else {
        // 매출 한 글자만 틀린 경우(1,005,000 → 1,000,500·100,500): 부가세의 10배와 한 글자 차이면 그 값. 표시는 남겨 사람이 확인
        const S = vat * 10;
        if (vat >= 1000 && vat % 500 === 0 && (S + vat) % 500 === 0 && editDist(String(sales), String(S)) === 1) { sales = S; amount = S + vat; }
        flags.push('금액 확인');
      }
    } else if (s && v && s.bad !== v.bad) {
      // 한쪽 앞자리를 못 읽은 경우(0으로 시작): 다른 쪽으로 계산한 값이 천 원 단위일 때만
      const ss = s.bad ? vat * 10 : sales, vv = s.bad ? vat : Math.round(sales / 10);
      if ((ss + vv) % 500 === 0 && ss > 0 && ss + vv <= 20000000) { sales = ss; vat = vv; amount = ss + vv; } // 매출도 같이 바로잡음 (기사순익은 매출로 계산)
      flags.push('금액 확인');
    } else flags.push('금액 확인');
    if (amount != null && (amount < 1000 || amount > 20000000)) { amount = null; flags.push('금액 확인'); }
    // 자재비는 매출 안에서 나가는 돈이라 매출보다 클 수 없음 (₩를 1로 읽어 1,155,000이 되는 경우 등)
    const cap = sales != null && (!s?.bad || amount != null) ? sales : 1000000;
    if (material != null && material > cap) { material = null; flags.push('자재 확인'); }
    if (m?.bad || m?.guess || money.length < 3 || (material != null && material % 1000 !== 0)) {
      if (m?.bad || (material != null && material % 1000 !== 0)) material = null;
      flags.push('자재 확인');
    }
    if (!a.order_no) flags.push('접번 확인');
    if (!date) flags.push('방문일 확인');

    const pay = inBand(col.pay).map(l => parsePay(l.text)).find(Boolean) || null;
    if (msg.call_odd !== false) flags.push('콜 구분 확인'); // 표식이 애매하거나 시각 줄을 못 읽음
    if (!pay) flags.push('결제 확인'); // 비슷하게 읽힌 경우(토지→통장 등)는 시험 248줄 중 1줄만 틀려서 표시하지 않음

    // 접번과 문자 코드가 어긋나면 접번을 잘못 읽은 것
    if (a.order_no && code4 && a.order_no.slice(-4) !== code4) flags.push('접번 확인');
    return {
      band: { y0: top, y1: bottom }, code4, // 접번을 못 읽은 줄의 "031000000:00"은 ⓟ가 0으로 읽혀 코드가 밀린 것일 수 있어(1000) 확실하다고 보지 않음
      code_sure: seen4.filter(c => c === code4).length >= 2 && !(!a.order_no && /0$/.test(code4) && (col.code || []).some(l => l.y >= top && l.y < bottom && /^\D{0,2}\d{5,}\s?[0-2]\d\s*[:;.]/.test(l.text.trim()))),
      order_no: a.order_no, visit_date: date, amount, address: msg.address, addr_raw: msg.raw || null, heart0: !!msg.heart0, s_like: !!a.order_no && inBand(col.msg).some(l => new RegExp(a.order_no.slice(-4) + '\\s?[(<{]?\\s?[5sS]\\s?[)>]\\s?[0-2O][\\dO]\\s*[:;.：]').test(l.text)), mark_like: inBand(col.msg).some(l => /(?:[()<®©ⓟ]|\d{4}\s*\d?\s*[^\d\s]).{0,3}[0-2O][\dO]\s*[:;.：]/.test(l.text)), call_type: msg.call_type || null, action, action_odd: actionLooksOdd(action),
      sales, vat, material, pay_method: pay?.v ?? null,
      flags: [...new Set(flags)],
    };
  });
  if (col.hard) fixOrderNos(rows);
  // 접번은 15일 안의 오더라 서로 가까움. 다른 줄들의 가운데 값에서 3000 넘게 떨어지면 한 자리를 잘못 읽은 것
  const nos = rows.map(r => Number(r.order_no)).filter(Boolean);
  const midNo = median(nos);
  // 방문일은 위에서 아래로 같거나 이전 날짜(최근순). 앞뒤 줄과 순서가 안 맞으면 잘못 읽은 것
  const visit = rows.map(r => r.visit_date);
  // 지난정산은 최근순, 처리실적은 오래된순 → 이웃한 날짜 쌍의 다수 방향을 기준으로 봄
  const vs = visit.filter(Boolean);
  const up = vs.slice(1).filter((d, i) => d > vs[i]).length, down = vs.slice(1).filter((d, i) => d < vs[i]).length;
  const asc = up > down;
  rows.forEach((r, i) => {
    if (r.order_no && nos.length >= 3 && Math.abs(Number(r.order_no) - midNo) > 3000) r.flags.push('접번 확인');
    const prev = visit.slice(0, i).reverse().find(Boolean), next = visit.slice(i + 1).find(Boolean);
    const before = (a, b) => asc ? a < b : a > b; // 표 순서상 a가 b보다 앞서야 하는 관계
    // 미래 날짜나 두 달보다 오래된 날짜는 잘못 읽은 것 (정산 화면은 최근 15일)
    const t = r.visit_date ? Date.parse(r.visit_date + 'T00:00:00') : NaN, now = globalThis.__today ? Date.parse(globalThis.__today) : Date.now(); // __today: 시험용 고정 날짜
    if (r.visit_date && (!(t <= now + 86400000) || t < now - 62 * 86400000)) { r.visit_date = null; r.flags.push('방문일 확인'); }
    if (r.visit_date && ((prev && before(r.visit_date, prev)) || (next && before(next, r.visit_date)))) {
      r.visit_date = null; r.flags.push('방문일 확인');
    }
    r.flags = [...new Set(r.flags)];
  });
  return { rows, missing };
}


/* ---------- 결제 화면 ("Step 3. 결제 방법") ---------- */
const RE_PAYMENT = /결\s*제\s*방\s*법|최\s*종\s*결\s*제/;
const RE_NUM = /\d{1,3}(?:[,.]\d{3})+|\d{4,}/g;

export function isPaymentScreen(lines) {
  return lines.some(l => RE_PAYMENT.test(l.text));
}

const toWon = s => Number(String(s).replace(/[^\d]/g, '')) || null;

// 처리금액 = "최종 결제하실 금액은 : ₩ 88,000" (없으면 "받은 총액 : 88000").
// 공급가액·세액·촬영금액·입금내역(입금자 이름)은 쓰지 않음
export function parsePaymentScreen(lines) {
  let order_no = null, amount = null;
  for (const l of lines) {
    if (!order_no && RE_ORDER_NO_ROW.test(l.text)) {
      const m = l.text.match(RE_ORDER_NO);
      if (m) order_no = m[1];
    }
  }
  const fin = lines.find(l => /최\s*종\s*결\s*제/.test(l.text));
  const finNums = fin?.text.match(RE_NUM);
  if (finNums) amount = toWon(finNums[finNums.length - 1]);
  if (amount == null) {
    const got = lines.find(l => /받\s*은\s*총\s*액/.test(l.text));
    const n = got?.text.replace(/^.*?총\s*액\s*[:：]?/, '').match(RE_NUM);
    if (n) amount = toWon(n[0]);
  }
  // 금액 검사: 천 원 단위가 아니면 버림. 공급가액+세액이 읽혔는데 다르면 의심 표시
  const unsure = [];
  if (amount != null && !plausibleAmount(amount)) amount = null;
  const numOf = re => { const l = lines.find(x => re.test(x.text)); const n = l?.text.replace(/^.*?[:：]/, '').match(RE_NUM); return n ? toWon(n[0]) : null; };
  const supply = numOf(/공\s*급\s*가\s*액/), tax = numOf(/(?<!부\s*가\s*)세\s*액/);
  if (amount != null && supply && tax && supply + tax !== amount) unsure.push('amount');
  return { screen_type: 'payment', order_no, address: null, phone_last4: null, symptom: null, amount, unsure };
}

/* ---------- 완료 입력 화면 ("Step 1. 완료 입력") ---------- */
const RE_COMPLETE = /완\s*료\s*입\s*력/;
const RE_ACTION = /조\s*치\s*내\s*용/;
const RE_ORDER_NO_ROW = /접\s*수\s*번\s*호/;

// 화면 아래 탭 줄(오더내역·비고내역·완료내역·SMS내역·상담내역). 접수 화면에만 있음
export function hasOrderTabs(lines) {
  return lines.some(l => (l.text.replace(/\s/g, '').match(/오더내역|비고내역|완료내역|SMS내역|상담내역/g) || []).length >= 2);
}

export function isCompleteScreen(lines) {
  // 접수 화면에서 완료내역 탭을 누르면 표 머리줄에 '조치내용'이 나옴 → 완료 입력 화면이 아님 (2026.12.24: 접번·전화·주소가 다 비던 문제)
  if (!lines.some(l => RE_COMPLETE.test(l.text)) && (hasOrderTabs(lines)
    || [RE_ORDER, RE_ADDR_LABEL, /대\s*표\s*전\s*화/, RE_WRITER_ADDR, /기\s*사\s*추\s*가/, RE_SYMPTOM_BTN, /길\s*찾\s*기/].filter(re => lines.some(l => re.test(l.text))).length >= 2)) return false;
  return lines.some(l => RE_COMPLETE.test(l.text)) || lines.some(l => RE_ACTION.test(l.text));
}

function labelEnd(words, re) {
  // "조 치 내용"처럼 끊겨 읽혀도 라벨 마지막 글자 단어의 오른쪽 끝을 찾음
  let acc = '', end = null;
  for (const w of words.slice(0, 6)) {
    acc += w.text;
    if (re.test(acc)) { end = w; break; }
  }
  return end;
}

// 조치내용 입력칸: 라벨 오른쪽 ~ 첫 큰 빈칸(또는 "완료사진" 버튼) 왼쪽
export function actionRect(lines, width, height) {
  const l = lines.find(x => RE_ACTION.test(x.text));
  if (!l) return null;
  const end = labelEnd(l.words, RE_ACTION);
  if (!end) return null;
  const i = l.words.indexOf(end);
  const after = l.words.slice(i + 1);
  const h = Math.max(end.bbox.y1 - end.bbox.y0, 20);
  let right = width * 0.8;
  for (let k = 1; k < after.length; k++) {
    if (after[k].bbox.x0 - after[k - 1].bbox.x1 > h * 3) { right = after[k - 1].bbox.x1 + h * 2; break; }
  }
  const r = {
    x0: Math.round(end.bbox.x1 + h * 1.5), y0: Math.max(0, Math.round(end.bbox.y0 - h * 0.5)),
    x1: Math.min(width, Math.round(right)), y1: Math.min(height, Math.round(end.bbox.y1 + h * 0.5)), h,
  };
  return r.x1 - r.x0 > 50 ? r : null;
}

export function cleanAction(text) {
  const s = String(text || '').split('\n').map(x => x.trim()).filter(Boolean).join(' ')
    .replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N})]+$/u, '').replace(/\s{2,}/g, ' ').trim();
  return s || null;
}

// 크롭 재인식 실패 시 예비값: 1차 결과에서 라벨 뒤 단어를 큰 빈칸 전까지 이어붙임
export function actionFromLine(lines) {
  const l = lines.find(x => RE_ACTION.test(x.text));
  if (!l) return null;
  const end = labelEnd(l.words, RE_ACTION);
  if (!end) return null;
  const after = l.words.slice(l.words.indexOf(end) + 1);
  const h = Math.max(end.bbox.y1 - end.bbox.y0, 20);
  const take = [];
  for (const w of after) {
    if (take.length && w.bbox.x0 - take[take.length - 1].bbox.x1 > h * 3) break;
    take.push(w);
  }
  return cleanAction(joinWords(take));
}

export function parseCompleteScreen(lines) {
  let order_no = null;
  for (const l of lines) {
    if (!RE_ORDER_NO_ROW.test(l.text)) continue;
    const m = l.text.match(RE_ORDER_NO);
    if (m) { order_no = m[1]; break; }
  }
  return {
    screen_type: 'complete', order_no, address: null, phone_last4: null, symptom: null,
    action: actionFromLine(lines), amount: null,
  };
}

// 접수 화면 하단 오더내역 표: "2_4749 00:00산청로…" 처럼 '숫자_4자리' 코드의 4자리가
// 위쪽 오더 정보(700749)의 뒤 4자리와 같으면 같은 오더. 그 행의 총매출액+부가세가 0보다 크면 완료된 오더.
// (표의 주소는 줄인 사본이라 쓰지 않고, 금액만 씀)
export function orderTableAmount(lines, orderNo) {
  if (!orderNo) return null;
  const last4 = orderNo.slice(-4);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].text.match(RE_ORDER_CODE);
    if (!m || m[1] !== last4) continue;
    const y = lines[i].bbox.y0, h = Math.max(lines[i].bbox.y1 - lines[i].bbox.y0, 20);
    // 같은 행(코드 줄 ~ 아래 두 줄)에서 ₩ 금액 찾기. 위쪽 실적(목표금액 등) 숫자는 범위 밖이라 안 걸림
    for (const l of lines.slice(i, i + 3)) {
      if (l.bbox.y0 > y + h * 4) break;
      const mm = l.text.replace(/\s+(?=[\d,])/g, '').replace(/(?<=[\\₩W#])[\]|[](?=\d{2,3},)/g, '').match(/[\\₩W#]\s*(\d{1,3}(?:[,.]\d{3})+)/);
      if (mm) {
        const v = Number(mm[1].replace(/[,.]/g, ''));
        return plausibleAmount(v) ? v : null;
      }
    }
    return null; // ₩0 이거나 금액이 안 읽힘 → 아직 접수 상태
  }
  return null;
}

// 오더내역 표에서 이 오더(뒤 4자리 일치) 행의 줄 번호
// 앞 순번이 없거나("5685ⓟ00:00") 코드와 시각 사이에 ⓟ·ⓢ·ⓒ 표식이 낀 꼴("2_7131 ⓟ12:00")도 받음
const RE_ORDER_CODE = /(?:^|\D)(?:\d\s?[_\s.。]{1,3}\s?)?(\d{4})(?:[^\d:：]{0,6}|0?[.,]?0?[)）][^\d:：]{0,4}|[^\d:：]{0,3}[0-9&]?[)）>][^\d:：]{0,4})[0-2Oo][0-9Oo]\s*[:：;.]{1,2}\s*[0-9Oo]{2}/;
export const tableCodes = lines => lines.map(l => (l.text.match(RE_ORDER_CODE) || [])[1]).filter(Boolean);
function orderCodeLine(lines, orderNo) {
  if (!orderNo) return -1;
  return lines.findIndex(l => (l.text.match(RE_ORDER_CODE) || [])[1] === orderNo.slice(-4));
}

// 그 행의 "총매출액+부가세" 칸만 잘라 다시 읽을 영역 (전체 읽기에서 ₩220,000이 ")() (00"처럼 깨지는 경우 대비)
export function orderAmountRect(lines, orderNo, width, height) {
  const i = orderCodeLine(lines, orderNo);
  if (i < 0) return null;
  const code = lines[i];
  const h = Math.max(...code.words.map(w => w.bbox.y1 - w.bbox.y0).filter(x => x > 5), 20);
  // 열 위치: 헤더 "총매출액"의 시작 x, 없으면 화면 폭의 68% 지점부터
  const head = lines.slice(Math.max(0, i - 4), i).flatMap(l => l.words).find(w => /총|매\s*출/.test(w.text));
  // ("고객" 같은 본문 글자가 섞이면 숫자를 "()"로 잘못 읽음 → 본문과 겹치지 않게 넉넉히 오른쪽에서 시작)
  const x0 = Math.max(head ? head.bbox.x0 - h * 0.5 : 0, width * 0.72);
  const r = { x0: Math.max(0, Math.round(x0)), x1: width, h,
              y0: Math.max(0, Math.round(code.bbox.y0 - h * 0.5)), y1: Math.min(height, Math.round(code.bbox.y0 + h * 4)) };
  return r.x1 - r.x0 > 40 ? r : null;
}

// "₩220,000" → 220000, "₩0"·안 읽힘 → null
export function moneyFromText(text) {
  const t = String(text || '').replace(/\s+(?=[\d,])/g, '');
  const m = t.match(/[\\₩W#]?\s*(\d{1,3}(?:[,.]\d{3})+)/);
  if (!m) return null;
  const v = Number(m[1].replace(/[,.]/g, ''));
  return plausibleAmount(v) ? v : null;
}

// 수리 금액은 천 원 단위(220,000, 88,000 …). 잘못 읽은 숫자(255,290 등)로 '완료' 처리되는 것을 막음
// 처리금액(매출+부가세 10%)은 보통 11,000 또는 10,000의 배수
export const usualAmount = v => v >= 10000 && (v % 11000 === 0 || v % 10000 === 0);
export const dropWon = v => { const s = String(v ?? ''), rest = Number(s.slice(1)); return /^1[1-9]/.test(s) && !usualAmount(v) && usualAmount(rest) ? rest : v; };
// 오더내역 금액 줄의 폭(화면 폭 대비, ₩ 포함)으로 본 자릿수. 실제 사진 39장: 다섯 자리 0.117~0.121, 여섯 자리 0.135~0.142, 일곱 자리 0.165~0.169
export const amountDigits = w => w < 0.105 || w > 0.185 ? null : w < 0.128 ? 5 : w < 0.153 ? 6 : 7;
// ₩를 숫자로 읽어 한 자리가 늘어난 금액(₩50,000 → 150,000, ₩55,000 → 455,000)은 맨 앞 글자를 뗌
export const fitDigits = (v, n) => { const s = String(v ?? ''), rest = Number(s.slice(1)); return n && s.length === n + 1 && s[1] !== '0' && plausibleAmount(rest) ? rest : v; };
export const plausibleAmount = v => Number.isFinite(v) && v >= 1000 && v <= 20000000 && v % 1000 === 0;

export function parseOrderScreen(lines) {
  const r = {
    screen_type: 'unknown',
    order_no: findOrderNo(lines),
    address: null,
    phone_last4: findPhoneLast4(lines),
    tech_address: findTechAddress(lines),
    symptom: findSymptom(lines),
    remark: null,
    amount: null,
  };
  if (r.order_no && lines.some(l => RE_ADDR_LABEL.test(l.text))) r.screen_type = 'order';
  r.amount = orderTableAmount(lines, r.order_no);
  // 접수번호 교차 확인: 아래 오더내역에 코드(N_XXXX)가 보이는데 뒤 4자리가 같은 게 하나도 없으면 의심
  r.unsure = [];
  if (r.order_no) {
    const codes = tableCodes(lines);
    if (codes.length && !codes.includes(r.order_no.slice(-4))) r.unsure.push('order_no');
  }
  // 같은 숫자 4개(7777)는 흔한 오독(2377 → 7777) → 노란 칸 (검수 2026.12.15)
  if (r.phone_last4 && /^(\d)\1{3}$/.test(r.phone_last4)) r.unsure.push('phone_last4');
  return r;
}

/* ---------- 증상 단어장 보정 ----------
   업무폰 증상은 "전원불/출점안내/데탑"처럼 정해진 분류명을 "/"로 이은 것.
   OCR이 한 글자를 빠뜨리거나 틀려도(예: "|원불" → "원불") 단어장에서 가장 가까운 이름으로 고침.
   단어장 = 처음 넣어둔 이름 + 지금까지 저장한 기록의 증상(쓸수록 늘어남) */
export const SYMPTOM_SEED = ['전원불', '출점안내', '데탑', '노트북', '모니터단자손상', '주변기기', '프로그램설치', '화면불', '부팅불', '충전불', '느림', '용량부족', '포맷요청', '화면안나옴'];

function editDist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export function symptomVocab(savedSymptoms = []) {
  const v = new Set(SYMPTOM_SEED);
  for (const s of savedSymptoms) for (const t of String(s || '').split('/')) if (t.trim().length >= 2) v.add(t.trim());
  return [...v];
}

export function correctSymptom(symptom, vocab = SYMPTOM_SEED) {
  symptom = symptom && symptom.replace(/(?<![힘만잠물])듬(?=$|[\/\s])/g, '뜸'); // 신호없음뜸·화면안뜸
  if (!symptom) return symptom;
  // 분류명 뒤에 붙는 잡음 자르기: 한글·영어·숫자·'/'·괄호가 아닌 글자(~ … | · — 등)가 나오면 거기서 끝
  let base = String(symptom).replace(/^[^\p{L}\p{N})]+/u, '');
  const cut = base.search(/[^\p{L}\p{N}\/()\s,.+\-&=→←]|[=→←](?!\s?[가-힣\d])/u); // 쉼표·점은 상담원이 실제로 쓰는 글자("엑셀,한글 문제")
  if (cut > 0) base = base.slice(0, cut);
  base = base.replace(/(\s+[A-Za-z]{1,2})+\s*$/, ''); // 끝에 떨어져 붙은 영어 한두 글자("L") 제거
  const parts = base.split('/').map(t => t.trim()).filter(Boolean);
  const fixed = parts.map(part => {
    // 상담원이 맨 앞에 적은 ')'와 문장 끝 마침표는 그대로 둠
    const lead = /^\)(?=[가-힣])/.test(part) ? ')' : '', dot = /[가-힣]\.$/.test(part) && part.length > 6 ? '.' : '', t = part.slice(lead.length);
    const word = fixPart(t); return word && word !== ')' ? lead + word + (dot && !word.endsWith('.') ? dot : '') : word;
  });
  function fixPart(t) {
    let clean = t.replace(/^[^\p{L}\p{N})]+|[^\p{L}\p{N})]+$/gu, '');
    clean = clean.replace(/^데[탐탄탈탁]$/, '데탑').replace(/^포[맺맫맵댓](?!터)/, '포맷').replace(/^포(?=\s?(?:요청|윈도우))/, '포맷').replace(/^포$/, '포맷'); // 한글 OCR이 늘 이렇게 틀림
    // 분류명 바로 뒤의 ⓘ 아이콘은 ")", "(1)", "()", "(1", "0)", "ㅇ7" 처럼 읽힘 → 한글 바로 뒤의 그런 꼬리 제거
    clean = clean.replace(/[ㄱ-ㅣ][ㄱ-ㅣ\p{N}]*$/u, '')
                 .replace(/(?<=[가-힣])\([\p{N}iIl|]?\)?$/u, '')
                 .replace(/(?<=[가-힣])\([가-힣]?$/u, ''); // 닫히지 않은 "(또" 같은 아이콘 잔상
    if (!clean.includes('(')) clean = clean.replace(/(?<=[가-힣])[\p{N}iIl|]?\)+$/u, '');
    if (!clean || vocab.includes(clean)) return clean || t;
    // 앞·뒤 한 글자가 빠졌거나, 한 글자가 틀린 경우만 고침 (확실할 때만: 후보가 하나일 때)
    const cands = vocab.filter(v =>
      (Math.abs(v.length - clean.length) <= 1 && editDist(v, clean) === 1 && Math.max(v.length, clean.length) >= 3) ||
      (v.length - clean.length === 1 && (v.endsWith(clean) || v.startsWith(clean)) && clean.length >= 2));
    return cands.length === 1 ? cands[0] : clean;
  }
  if (fixed.length) fixed[fixed.length - 1] = fixed[fixed.length - 1].replace(/(데탑|노트북|주변기기)[^가-힣\/]{1,4}$/, '$1'); // 칸 끝의 ⓘ 아이콘을 ED·E0·!)로 읽은 것
  // 글자·숫자가 없는 조각(ⓘ 아이콘 잔상 "/)" 등)은 버림
  return fixed.filter(t => /[\p{L}\p{N}]/u.test(t) && !/^[\p{N}]?\)?$/u.test(t)).join('/') || null;
}

/* ---------- 주소 속 영어 (CU, GS25 등) ----------
   한글 전용 OCR은 영어를 "(/", "((" 같은 기호로 읽음 → 그런 흔적이 있으면 한글+영어로 한 번 더 읽고,
   두 결과를 글자 단위로 맞춰서 '한글은 한글 결과, 영어는 한글+영어 결과'에서 가져옴 */
const JUNK_MID = /[()（）\[\]{}\/\\|<>]/;
export function addressNeedsLatin(addr) {
  if (!addr) return false;
  const inner = addr.replace(/\([^()]*동\)$/, ''); // 끝의 "(구월동)" 같은 정상 괄호는 제외
  return JUNK_MID.test(inner);
}

const isLatin = c => /[A-Za-z]/.test(c);
const isHangul = c => /\p{Script=Hangul}/u.test(c);
const isJunk = c => JUNK_MID.test(c) || /[^\p{L}\p{N}\s\-.,·]/u.test(c);

// 문자열 a(한글 결과), b(한글+영어 결과)를 공통 글자 기준으로 맞춘 뒤 다른 부분만 골라 합침
export function mergeLatin(a, b) {
  if (!a || !b) return a || b || null;
  const A = [...a], B = [...b];
  const L = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--)
      L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, out = '', ca = '', cb = '';
  const flush = () => {
    if (!ca && !cb) return;
    const latinB = [...cb].filter(isLatin);
    const hangA = [...ca].filter(isHangul);
    const junkA = [...ca].filter(isJunk).length;
    if (latinB.length >= 2 && !/[A-Za-z]/.test(ca) && (junkA > 0 || hangA.length < [...ca].length)) {
      // 영어는 한글+영어 결과에서, 그 뒤 한글은 한글 결과에서 (끝의 한 글자는 한글을 영어로 잘못 읽은 경우가 많음)
      const keep = latinB.slice(0, Math.max(2, latinB.length - hangA.length)).join('');
      out += keep + hangA.join('');
    } else out += ca; // 그 밖에는 한글 결과를 그대로
    ca = cb = '';
  };
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { flush(); out += A[i]; i++; j++; }
    else if (j < B.length && (i >= A.length || L[i][j + 1] >= L[i + 1][j])) cb += B[j++];
    else ca += A[i++];
  }
  flush();
  return out.replace(/\s{2,}/g, ' ').trim();
}

/* ---------- 증상 다시 읽기 ---------- */
export function validSymptom(s) {
  if (!s) return false;
  const t = String(s).replace(/\s+/g, '');
  const digits = (t.match(/\d/g) || []).length;
  return /[가-힣]{2,}/.test(t) && digits / t.length < 0.3 && !/[.,]{2,}/.test(t);
}

// "증상확인" 버튼 왼쪽 입력칸
export function symptomRect(lines, width, height, fullWidth = false) {
  const l = lines.find(x => /증\s*상\s*확\s*인/.test(x.text));
  if (!l) {
    // 회색 버튼이라 '증상확인'을 못 읽을 때가 많음 → 바로 아래 탭 줄(비고내역·완료내역…)에서 위로 일정한 거리(폭의 약 10%)에 있음
    const tab = lines.find(x => /비\s*고\s*내\s*역|완\s*료\s*내\s*역|상\s*담\s*내\s*역/.test(x.text));
    if (!tab || !fullWidth) return null;
    const ws = tab.words.filter(w => /비고|완료|상담|내역/.test(w.text)), bs = (ws.length ? ws : tab.words).map(w => (w.bbox.y0 + w.bbox.y1) / 2).sort((a, b) => a - b);
    const cy = bs[Math.floor(bs.length / 2)] - width * 0.1;
    return cy > 50 ? { x0: Math.round(width * 0.03), x1: Math.round(width * 0.74), y0: Math.round(cy - width * 0.027), y1: Math.round(cy + width * 0.027), h: Math.round(width * 0.034) } : null;
  }
  const bi = l.words.findIndex(w => /^증/.test(w.text));
  const btn = l.words[bi >= 0 ? bi : l.words.length - 1];
  const hs = l.words.map(w => w.bbox.y1 - w.bbox.y0).filter(h => h > 5).sort((a, b) => a - b);
  const h = hs[Math.floor(hs.length / 2)] || 28;
  const first = l.words[0];
  const r = {
    x0: Math.max(0, Math.round((bi > 0 ? first.bbox.x0 : width * 0.04) - h * 0.5)),
    x1: Math.min(width, Math.round(btn.bbox.x0 - h * 0.3)),
    y0: Math.max(0, Math.round(btn.bbox.y0 - h * 0.6)), y1: Math.min(height, Math.round(btn.bbox.y1 + h * 0.6)), h,
  };
  return r.x1 - r.x0 > 60 ? r : null;
}

/* ---------- 여러 번 읽은 값의 다수결 ----------
   같은 칸을 크기를 바꿔 여러 번 읽으면 틀리는 글자가 매번 다름 → 글자 단위로 맞춰 놓고 둘 이상이 같은 글자를 씀.
   띄어쓰기는 기준 문장(나머지와 가장 닮은 것)을 따름 */
export function alignTo(base, other) {
  const A = [...base], B = [...other], n = A.length, m = B.length;
  const D = Array.from({ length: n + 1 }, (_, i) => { const r = new Array(m + 1).fill(0); r[0] = i; return r; });
  for (let j = 0; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++)
    D[i][j] = Math.min(D[i - 1][j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1), D[i - 1][j] + 1, D[i][j - 1] + 1);
  const sub = new Array(n).fill(''), ins = new Array(n + 1).fill('');
  let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1)) { sub[i - 1] = B[j - 1]; i--; j--; }
    else if (j > 0 && D[i][j] === D[i][j - 1] + 1) { ins[i] = B[j - 1] + ins[i]; j--; }
    else i--;
  }
  return { sub, ins, dist: D[n][m] };
}
export function voteText(list) {
  const c = list.filter(Boolean);
  if (c.length < 3) return c[0] || null;
  const sum = c.map(a => c.reduce((t, b) => t + (a === b ? 0 : alignTo(a, b).dist), 0));
  const base = c[sum.indexOf(Math.min(...sum))], rest = [...c]; rest.splice(c.indexOf(base), 1);
  // 기준과 절반 넘게 다른 것(통째로 깨진 것)은 투표에서 뺌
  const al = rest.map(x => alignTo(base, x)).filter(x => x.dist <= base.length * 0.5);
  if (al.length < 2) return base;
  const need = Math.floor((al.length + 1) / 2) + 1, A = [...base];
  const top = arr => { const m = new Map(); for (const x of arr) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((p, q) => q[1] - p[1])[0]; };
  let out = '';
  for (let i = 0; i <= A.length; i++) {
    const [iv, inum] = top([...al.map(x => x.ins[i]), '']);
    if (iv && iv.trim() && inum >= need) out += iv;
    if (i < A.length) { const [v, k] = top([A[i], ...al.map(x => x.sub[i])]); out += k >= need && A[i] !== ' ' ? v : A[i]; }
  }
  return out;
}

// 한글 전용 OCR은 영어를 낼 수 없어 "a동"→"3동", "CU"→"04", "PC"→"00"이 됨. 한글+영어로 읽은 값에서 영어 자리만 가져옴
export function latinFix(kor, mix) {
  if (!kor || !mix || !/[A-Za-z]/.test(mix)) return kor;
  const { sub, ins, dist } = alignTo(kor, mix), A = [...kor];
  if (dist > kor.length * 0.5) return kor;
  let out = '', i = 0;
  while (i < A.length) {
    if (!/[A-Za-z]/.test(sub[i] + ins[i]) || /[A-Za-z]/.test(A[i])) { out += A[i]; i++; continue; }
    // 서로 다른 구간을 통째로 봄
    let k = i, lat = '', hang = 0;
    while (k < A.length && sub[k] !== A[k]) { lat += ins[k] + sub[k]; if (/[가-힣]/.test(A[k])) hang++; k++; }
    const seg = A.slice(i, k).join(''), L = lat.trim();
    // "04옆" ↔ "CU옆": 깨진 숫자·기호 자리만 같은 글자 수의 영어로
    const mixd = seg.match(/^([^가-힣\s]{2,4})([가-힣]{0,2})$/), cap = L.match(/^[A-Z]{2,}/);
    if (mixd && cap && cap[0].length >= mixd[1].length) { out += L.slice(0, mixd[1].length) + mixd[2]; i = k; continue; }
    const block = k === i + 1 && /^[A-Za-z]$/.test(L) && A[k] === '동' && /[\d&^]/.test(seg); // "3동" ↔ "a동"
    // 영어 2글자 이상 + 한글 결과 쪽이 숫자·기호(깨진 흔적)일 때만
    if (block || (/^[A-Za-z0-9]{2,6}$/.test(L) && /[A-Za-z]{2}/.test(L) && hang === 0)) out += L; else out += seg;
    i = Math.max(k, i + 1);
  }
  return out;
}

/* ---------- 정산 표: 의심스러운 줄의 칸만 다시 읽은 글자 → 값 (규칙을 모두 통과할 때만) ---------- */
export function rereadMoney(text) {
  const ls = String(text || '').split('\n').map(x => x.replace(/\s+/g, '')).filter(x => /\d|[()Oo]/.test(x));
  if (ls.length !== 3) return null;
  const v = ls.map(l => { const m = l.match(/(?<![\d,.])(?:0|\d{1,3}(?:,\d{3})*)$/); return m ? Number(m[0].replace(/,/g, '')) : null; });
  const [s, t, m] = v;
  if (v.some(x => x == null) || s < 1000) return null;
  return Math.abs(t - Math.round(s / 10)) <= 1 && (s + t) % 500 === 0 && m <= s && m % 1000 === 0 ? { sales: s, vat: t, material: m } : null;
}
export function rereadLeft(text) {
  const t = String(text || '');
  return { order_no: (t.match(/(?<!\d)(\d{6})(?!\d)/) || [])[1] || null, date: parseDate(t) };
}

// 두 글자열이 얼마나 다른지 (0 = 같음, 1 = 전혀 다름)
export const textDiff = (a, b) => (a && b ? alignTo(a, b).dist / Math.max([...a].length, [...b].length) : 1);

/* ---------- 비고내역 표 ----------
   줄 가운데 높이들(ys)을 접수번호 높이들(cs)에 나눔: 번호는 자기 줄들의 한가운데에 놓이므로, 가운데가 가장 잘 맞는 나누기를 고름.
   반환: 줄마다 몇 번째 접수번호의 것인지. 번호가 없으면 null */
export function splitRows(ys, cs) {
  const n = ys.length, k = cs.length;
  if (!k || k > n) return null;
  const cost = (a, b, j) => Math.abs((ys[a] + ys[b - 1]) / 2 - cs[j]);
  const D = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(Infinity)), P = D.map(r => [...r]);
  D[0][0] = 0;
  for (let j = 1; j <= k; j++) for (let b = j; b <= n; b++) for (let a = j - 1; a < b; a++) {
    const c = D[j - 1][a] + cost(a, b, j - 1);
    if (c < D[j][b]) { D[j][b] = c; P[j][b] = a; }
  }
  const out = new Array(n); let b = n;
  for (let j = k; j > 0; j--) { const a = P[j][b]; for (let i = a; i < b; i++) out[i] = j - 1; b = a; }
  return out;
}

/* ---------- 한 줄 합치기: 한글 엔진(한글·숫자) + 영어 엔진(cpu, d4/8g, KCC, a동) ----------
   엔진이 알려 주는 글자 위치는 반 글자쯤 어긋나는 일이 많아 순서가 뒤집힘 → 글자열끼리 맞춰 투표하고,
   글자 위치는 업무폰 글꼴(Noto Sans KR)의 글자 폭으로 직접 계산함 */
const isHan = c => c >= '가' && c <= '힣';
const ADV = c => isHan(c) ? 0.92 : /\d/.test(c) ? 0.555 : /[\/\\]/.test(c) ? 0.39 : /[ilIjftr.,:;'!|()\[\]\-]/.test(c) ? 0.33 : /[mwMW%@]/.test(c) ? 0.86 : /[A-Z]/.test(c) ? 0.63 : 0.555;
// 여러 번 읽은 글자열 → 글자마다 가장 많은 것. 반환: [{ c, n }] (n = 같게 읽은 수). 대소문자는 같은 글자로 세고 많은 쪽을 씀
function consensus(list) {
  if (!list.length) return [];
  const low = list.map(s => s.toLowerCase().length === s.length ? s.toLowerCase() : s);
  const sum = low.map(a => low.reduce((t, b) => t + (a === b ? 0 : alignTo(a, b).dist), 0)), bi = sum.indexOf(Math.min(...sum)), base = low[bi];
  const al = low.map(x => alignTo(base, x)), out = [], half = list.length / 2;
  const top = a => { const m = new Map(); for (const x of a) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((p, q) => q[1] - p[1])[0]; };
  for (let i = 0; i <= base.length; i++) {
    const ins = al.map(x => x.ins[i]), [iv, k] = top(ins), some = ins.filter(Boolean);
    if (iv && k > half) for (const c of iv) out.push({ c, n: k });
    else if (some.length > half) { const [v, m] = top(some.map(s => s[0])); out.push({ c: v, n: m }); } // 글자가 있는 것은 맞는데 읽을 때마다 다름
    if (i < base.length) {
      const sub = al.map(x => x.sub[i]); let [v, m] = top(sub); const own = sub.filter(c => c === base[i]).length;
      if (own === m) v = base[i];
      if (!v && m <= half) { [v, m] = top(sub.filter(Boolean)); }
      if (v) out.push({ c: v, n: m });
    }
  }
  // 대소문자 되살리기
  const all = list.join('');
  if (/[A-Z]/.test(all)) {
    const plain = out.map(x => x.c).join(''), cs = list.map((s, i) => { const a = alignTo(plain, low[i]); let at = 0; const map = []; for (let q = 0; q < plain.length; q++) { at += a.ins[q].length; map.push(a.sub[q] ? s[at] : ''); if (a.sub[q]) at++; } return map; });
    out.forEach((x, q) => { if (!/[a-z]/.test(x.c)) return; const up = cs.filter(m => m[q] === x.c.toUpperCase()).length, dn = cs.filter(m => m[q] === x.c).length; if (up > dn) x.c = x.c.toUpperCase(); });
  }
  return out;
}
const PARTS = ['LED', 'LCD', 'SSD', 'HDD', 'CPU', 'GPU', 'RAM', 'USB', 'VGA', 'RTX', 'GTX', 'DDR', 'NVME', 'WIFI', 'BIOS', 'OLED'];
const SAME = { O: '0', o: '0', Q: '0', I: '1', l: '1', S: '5', s: '5', B: '8', Z: '2', z: '2' };
// jamo: 기사들이 쓰는 자음 줄임말(ㄱㅈ, ㅇㅋ)을 지우지 않음 (비고만)
export function mergeLine(kor, eng, width, gaps = [], pad = 0.2, jamo = false) {
  const clean = t => t.replace(/\s/g, '').replace(/^[|ㅣ'"`“”‘’:;,.ㆍ·^\]~_!]+(?=.)/, '').replace(/[|ㅣ｜\]\[{}'"`“”‘’;,ㆍ·^_~]+$/, '');
  const K = kor.map(k => clean(k.map(s => s.t).join(''))).filter(Boolean); eng = eng.filter(k => k.length);
  if (K.length < 2) return { text: null, unsure: false, q: 0 };
  const tot = K.length, need = Math.ceil(tot * 0.7), con = consensus(K);
  // 숫자와 영어 사이에 낀 한글 하나(14나h)는 영어를 잘못 읽은 것 (14th)
  const firm = x => { if (!isHan(x.c) || x.n < need) return false; const i = con.indexOf(x); return !(/[\dA-Za-z]/.test(con[i - 1]?.c || '') && /[A-Za-z\]|]/.test(con[i + 1]?.c || '')); };
  const q = con.reduce((a, x) => a + x.n / tot, 0) / (con.length || 1); // 읽을 때마다 얼마나 같았는지 (빈칸의 얼룩은 매번 다름)
  // 확실한 한글(고정)과 그 사이 토막으로 나눔
  const segs = []; let unsure = false;
  for (let i = 0; i < con.length;) {
    if (firm(con[i])) { segs.push({ cs: [con[i++]] }); continue; }
    let j = i; while (j < con.length && !firm(con[j])) j++;
    segs.push({ run: con.slice(i, j), cs: con.slice(i, j) }); i = j;
  }
  const g = [...gaps].sort((a, b) => a - b), flat = () => segs.flatMap(s => s.cs);
  // 글자 폭으로 계산한 가로 위치. 띄어쓰기는 큰 빈틈마다 가장 가까운 글자 사이에 넣음
  const place = cs => {
    cs.forEach(x => { x.sp = false; });
    const A = cs.reduce((a, x) => a + ADV(x.c), 0) || 1, k = (width - pad * 2) / (A + 0.24 * g.length); let x = pad;
    cs.forEach(c => { c.x0 = x; x += ADV(c.c) * k; c.x1 = x; });
    let from = 1;
    g.forEach((gx, n) => {
      const want = gx - 0.12 * k - 0.24 * k * n; let bi = -1, bd = 0.8 * k;
      // 띄어쓰기는 숫자 한가운데보다 한글과 숫자 사이일 때가 많음 (303호 앞, 13 1층)
      for (let i = from; i < cs.length; i++) { const u = /\d/.test(cs[i - 1].c), v = /\d/.test(cs[i].c), d = Math.abs(cs[i].x0 - want) + (/[.,):\-]/.test(cs[i].c) || /[(.\-]/.test(cs[i - 1].c) && !isHan(cs[i].c) ? 9 : /\//.test(cs[i].c + cs[i - 1].c) ? 0.6 * k : u && v ? 9 : isHan(cs[i - 1].c) && v ? -0.15 * k : isHan(cs[i].c) && u && /[동호층길번로]/.test(cs[i].c) ? 0.4 * k : 0); if (d < bd) { bd = d; bi = i; } }
      if (bi > 0) { cs[bi].sp = true; from = bi + 1; }
    });
    let add = 0; for (const c of cs) { if (c.sp) add += 0.24 * k; c.x0 += add; c.x1 += add; }
  };
  if (eng.length >= 2) for (let pass = 0; pass < 2; pass++) {
    place(flat());
    const at = segs.map((s, i) => [i ? segs[i - 1].cs.at(-1)?.x1 ?? 0 : -1, i + 1 < segs.length ? segs[i + 1].cs[0]?.x0 ?? width : width + 1, s.cs[0]?.x0 ?? 0, s.cs.at(-1)?.x1 ?? width]);
    segs.forEach((s, i) => {
      if (!s.run) return;
      const [l, r, a, b] = at[i], W = s.run.reduce((t, x) => t + ADV(x.c), 0); let x = a;
      const run = s.run.map(c => { const w = ADV(c.c) / W * (b - a), o = { ...c, x0: x, x1: x + w }; x += w; return o; });
      const got = fuseRun(run, eng, l, r, need, tot, i + 1 < segs.length); s.cs = got ? got.run : s.run; s.bad = !!got?.unsure;
    });
  }
  let cs = flat(); unsure = segs.some(s => s.bad) || cs.some(x => x.n < tot * 0.6 && /[가-힣\dA-Za-z]/.test(x.c));
  if (cs.some(x => /[^가-힣A-Za-z0-9\/().,+\-?%#~:=*&!@\s]/.test(x.c) && x.n >= tot * 0.5)) unsure = true;
  cs = cs.filter(x => /[가-힣A-Za-z0-9\/().,+\-?%#~:=*&!@]/.test(x.c) || (jamo && /[ㄱ-ㅎ]/.test(x.c) && x.n >= tot * 0.8)); place(cs);
  let text = cs.map((x, i) => (x.sp && i ? ' ' : '') + x.c).join('').trim() || null;
  // 한글 엔진이 't]'를 '//'로 읽어 '/'가 겹친 것: 영어 엔진 대부분이 겹치지 않게 읽었으면 하나로
  if (text && eng.length && eng.filter(e => /\/\//.test(e.map(s => s.t).join(''))).length < eng.length / 2) text = text.replace(/\/{2,}/g, '/');
  return { text, unsure, q };
}
// 한글이 아닌 토막 하나를 영어 엔진 결과와 맞춤. 바꿀 것이 없으면 null
function fuseRun(run, eng, left, right, need, tot, next = false) {
  const k = run.map(x => x.c), cx = run.map(x => (x.x0 + x.x1) / 2), n = k.length, junk = !k.some(c => /[0-9A-Za-z가-힣]/.test(c));
  if (k.every(isHan)) return null; // 흐린 한글일 뿐 → 영어로 바꾸지 않음
  if (k.every(c => /[\/\-.,()+?~:=]/.test(c)) && run.every(x => x.n >= need)) return null;
  const strs = [];
  for (const e of eng) {
    const s = e.map(q => ({ t: q.t === '¢' ? 'g' : q.t, m: (q.x0 + q.x1) / 2 })).filter((q, i, a) => !(q.t === 'g' && a[i - 1]?.t === 'g') && q.m > left - 0.8 && q.m < right + 0.8), m = s.length;
    // 토막 밖(옆 한글 자리)의 글자는 버려도 되고, 안쪽 글자를 버리면 벌점
    const drop = q => 0.95 * Math.max(0, Math.min(1, (Math.min(q.m - left, right - q.m) + 0.02) / 0.4));
    const cost = (a, q, x) => { const d = Math.min(0.9, Math.abs(q.m - x) * 0.35); if (a === q.t) return d * 0.6; if (isHan(a)) return 0.6 + d;
      if (a === '/') return (/[\[|IlJ({}\])]/.test(q.t) ? 0.25 : q.t === '1' ? 0.6 : 0.95) + d; if (/[A-Za-z]/.test(q.t)) return 0.45 + d; return 0.75 + d; };
    const D = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity)), P = D.map(r => [...r]);
    D[0][0] = 0; for (let b = 1; b <= m; b++) { D[0][b] = D[0][b - 1] + drop(s[b - 1]); P[0][b] = 'd'; }
    for (let a = 1; a <= n; a++) for (let b = 0; b <= m; b++) {
      let v = D[a - 1][b] + (k[a - 1] === '/' && run[a - 1].n >= need ? 0.45 : 0.8), w = 'k';
      if (b) { const c = D[a - 1][b - 1] + cost(k[a - 1], s[b - 1], cx[a - 1]); if (c < v) { v = c; w = 'm'; }
        const dr = a === n ? drop(s[b - 1]) : 9, z = D[a][b - 1] + Math.min(0.5, dr); if (z < v) { v = z; w = dr < 0.5 ? 'd' : 'i'; } }
      D[a][b] = v; P[a][b] = w;
    }
    let a = n, b = m; const o = [];
    while (a || b) { const w = P[a][b];
      if (w === 'm') { a--; b--; const x = k[a], y = s[b].t; // 한글 엔진이 또렷이 숫자·'/'로 읽었으면 그쪽
        o.unshift(x === '/' && run[a].n >= need && !/[A-HK-Za-km-z]/.test(y) ? { t: '/' } : /\d/.test(x) && /\d/.test(y) ? { t: x } : /[().,\-+]/.test(x) && !/[A-Za-z0-9]/.test(y) ? { t: x } : { t: y, k: x }); }
      else if (w === 'k') { a--; if (!junk && /[()\/.\-]/.test(k[a]) && run[a].n >= need) o.unshift({ t: k[a] }); }
      else if (w === 'i') { b--; if (!/[()\[\]{}|]/.test(s[b].t)) o.unshift({ t: s[b].t }); } else b--; }
    // 숫자처럼 생긴 영어(O·I·S…)가 소문자 사이에 있지 않으면 한글 엔진의 숫자: RO60 → R060, 그러나 256ssd의 s는 그대로
    strs.push(o.map((q, i) => (q.k && SAME[q.t] === q.k && !(/[a-z]/.test(o[i - 1]?.t || '') || /[a-z]/.test(o[i + 1]?.t || '')) ? q.k : q.t)).join(''));
  }
  let ec = consensus(strs.filter(Boolean)); const Ks = k.join('');
  // 부품 이름의 끝 글자가 옆 한글 자리로 밀려 잘린 것 (LED수리 → LE): 영어 엔진 대부분이 온전한 이름을 읽었으면 그 이름으로
  { const all = ec.map(x => x.c).join(''), e = (all.match(/[A-Za-z]{2,}$/) || [''])[0], full = e && PARTS.find(w => w.length > e.length && w.startsWith(e.toUpperCase()));
    const hit = full ? eng.filter(q => q.map(x => x.t).join('').toUpperCase().includes(full)).length : 0;
    if (full && hit >= eng.length * 0.6) { const low = e === e.toLowerCase(); ec = [...ec.slice(0, -e.length), ...[...full].map(c => ({ c: low ? c.toLowerCase() : c, n: hit }))]; } }
  const E = ec.map(x => x.c).join('');
  if (E === Ks) return null;
  if (!/[A-Za-z]/.test(E)) { // 숫자뿐인 토막: 한글 엔진은 읽을 때마다 다른데 영어 엔진은 거의 같게 읽었으면 그쪽 (17.6)
    const n = strs.filter(s => s === E).length;
    return /\d/.test(E) && !k.some(isHan) && run.some(x => x.n < need) && n >= 3 && n >= eng.length * 0.6 && /^[\d.\/\-,]+$/.test(E) ? { unsure: n < eng.length, run: [...E].map(c => ({ c, n: tot })) } : null;
  }
  // '/'로 나눈 조각마다: 진짜 영어(숫자로 보이는 글자뿐인 것 제외)를 거듭 읽었을 때만 바꿈
  const split = cs => { const r = [[]]; for (const x of cs) x.c === '/' ? r.push([]) : r[r.length - 1].push(x); return r; };
  const str = t => t.map(x => x.c).join('').replace(/[()]/g, '');
  const real = t => /^[A-Za-z0-9.+\-#&]+$/.test(str(t)) && /[A-Za-z]/.test(str(t)) && !/^[IlOoSBZz0-9.\-+]+$/.test(str(t));
  const agree = t => { const v = t.filter(x => /[A-Za-z]/.test(x.c)).map(x => x.n / eng.length); return v.reduce((a, b) => a + b, 0) / (v.length || 1); };
  const A = split(run), B = split(ec); let any = false, unsure = false;
  const ok = (a, b) => {
    if (!b.length || !real(b)) return false;
    // 흐린 한글이 섞인 조각은 영어가 세 글자 넘거나, 한글은 매번 다르고 영어는 거의 매번 같을 때만 (법310·너310 → H310)
    if (a.some(x => isHan(x.c)) && (str(b).match(/[A-Za-z]/g) || []).length < 3 && !(a.filter(x => isHan(x.c)).every(x => x.n < tot * 0.5 || /[A-Za-z\]|]/.test(a[a.indexOf(x) + 1]?.c || '')) && a.some(x => /\d/.test(x.c)) && agree(b) >= 0.9)) return false;
    // 한글 엔진이 한결같이 숫자로 읽었는데 영어 엔진이 1·0·5와 닮은 글자로 읽은 것 (116 → L16)
    if (a.length && a.every(x => /[\d.]/.test(x.c) && x.n >= need) && (str(b).match(/[A-Za-z]/g) || []).every(c => /[IlLJTiOoSBZzQ]/.test(c))) return false;
    return agree(b) >= (a.length && a.every(x => x.n >= need) ? 0.75 : 0.55); };
  const mk = t => { const s = t.map(x => x.c).join('').replace(/^([12])th$/i, '$1tb').replace(/([A-Za-z])O(?=\d)/g, '$10'); return t.map((x, i) => ({ c: s[i], n: tot })); };
  let out;
  // 영어 끝 글자를 흐린 한글로 읽어 '/한'이 덧붙은 것(power데 → 000/한데): 영어 엔진에는 그 조각이 없으면 버리고 확인 표시
  const end = A.at(-1), eb = B.at(-1);
  if (A.length === B.length && A.length > 2 && end.length && end.every(x => isHan(x.c) && x.n < need) && eb.length < 2 && (str(B.at(-2)).match(/[A-Za-z]/g) || []).length > 2) {
    A.pop(); B.pop(); unsure = true; if (eb.length && /[a-z]/.test(eb[0].c)) B.at(-1).push(eb[0]);
  }
  if (A.length === B.length) out = A.map((a, i) => { if (!ok(a, B[i])) return a; any = true; if (agree(B[i]) < 0.7) unsure = true; return mk(B[i]); });
  else { const a = A.flat(); if (!B.some(b => ok(a, b)) || !B.every(b => !b.length || ok(a, b) || b.every(x => /[\d.()\-]/.test(x.c)))) return null; any = true; unsure = true; out = B.map(mk); }
  if (!any) return null;
  // 옆 한글의 획이 영어 끝에 묻어 온 것: 하|KCC → IKCC, HP|프 → HPZ
  if (left > 0) { const t = out[0], s = t.map(x => x.c).join(''); if (/^[Il][A-Z]{2}/.test(s)) t.shift(); }
  if (next) { const t = out.at(-1), s = t.map(x => x.c).join(''); if (/^[A-Z]{2}[ZIl]$|[a-z]{2}[OI|]$/.test(s)) t.pop(); }
  return any ? { unsure, run: out.flatMap((t, i) => [...(i ? [{ c: '/', n: tot }] : []), ...t.map(x => ({ ...x }))]) } : null;
}

// 줄 잇기: 화면 폭 때문에 글자 단위로 끊긴 것이라 그대로 붙임. 날짜가 줄 끝에서 끊긴 곳("2026-12-" + "19")은 빼기표를 되살림
// 비고를 아직 안 적은 오더는 비고 칸에 '입력' 단추만 있음 → 비고가 아님 (2026.12.28)
export const noRemark = s => /^[^가-힣A-Za-z0-9]*입\s*력[^가-힣A-Za-z0-9]*$/.test(s || '');
export function joinRemark(lines) {
  let s = '';
  for (const l of lines.filter(Boolean)) {
    if (/^\d{2}(?!\d)/.test(l)) s = s.replace(/(20\d\d-[01]\d)(?:-?1?|\.)$/, '$1-');
    s += l;
  }
  // 날짜 사이의 빼기표가 빠진 것: 2026-1217 → 2026-12-17
  s = s.replace(/(20[23]\d)(?:-([01]\d)([0-3]\d)|([01]\d)-([0-3]\d))(?!\d)/g, (m, y, a, b, c, d) => `${y}-${a || c}-${b || d}`);
  // 맨 앞 I를 두 엔진 모두 1로 읽음: 15-9th → I5-9th (15-6400 꼴은 날짜·시각·가격일 수도 있어 그대로 둠)
  s = s.replace(/(^|\/)1([3579])-(?=\d{1,2}th)/g, '$1I$2-');
  s = s.replace(/(?<![A-Za-z0-9])R0G(?![A-Za-z0-9])/g, 'ROG').replace(/노\s*트\s*북(?!\s*커버)/g, '노트북').replace(/바이오\s+스(?!피|티|캔)/g, '바이오스'); // 상표 이름, 자주 쓰는 낱말 안에 낀 띄어쓰기
  // '놋북'(노트북)은 엔진이 모르는 줄임말이라 늦북·녹북으로 읽힘
  s = s.replace(/(^|[\/\s\d])[늦녹늣높놈논놓]\s?북/g, '$1놋북');
  return s || null;
}

/* ---------- 새 방식(줄마다 합치기)과 예전 방식 가운데 고르기 ---------- */
export function pickCell(lines, { minQ = 0.62 } = {}) { return lines.filter(l => l.text && (l.q ?? 1) >= minQ); }
// 증상 칸은 한 줄: 여러 줄이 잡히면(위아래 글자가 조금 걸침) 글자가 가장 많고 또렷한 줄
export function pickSymptom(lines) {
  const z = pickCell(lines).sort((a, b) => b.text.length * b.q - a.text.length * a.q)[0];
  return z && validSymptom(z.text) ? z : null;
}

// 띄어쓰기 옮기기: 글자는 새 값, 띄어쓰기는 예전 값에서 (칸 전체를 한 번에 읽은 쪽이 띄어쓰기는 더 정확함)
export function copySpaces(text, from) {
  const a = [...String(text || '').replace(/\s/g, '')], bs = String(from || '').replace(/\s?[^\p{L}\p{N}\s\-.,()&]+\s?/gu, ''), b = [...bs.replace(/\s/g, '')];
  if (!a.length || !b.length) return text;
  const { sub, dist } = alignTo(a.join(''), b.join('')); if (dist > a.length * 0.3) return text;
  const sp = new Set(); let n = 0; for (const c of bs) { if (/\s/.test(c)) sp.add(n); else n++; }
  const { ins } = alignTo(a.join(''), b.join('')); let j = 0, out = '';
  a.forEach((c, i) => { const before = j; j += ins[i].length; if (i && (sp.has(j) || (ins[i] && sp.has(before)))) out += ' '; out += c; if (sub[i]) j++; });
  return out;
}
// 주소에서 빠지기 쉬운 띄어쓰기: "번길12-3", "아파트201동", "행복빌라302호", "12-3행복오피스텔"
// 맨 앞 시·도·구가 전부 붙어 있으면(예전 값이 깨져 띄어쓰기를 못 옮긴 경우) 행정구역 이름으로 나눔
const splitRegion = s => (/^\S{9,}/.test(s) ? s.replace(/^(서울특별시|서울특별|서울|경기도|경기|인천광역시|인천광역|인천)([가-힣]{2,3}시)?([가-힣]{1,3}[구군])?(?=[가-힣])/, (m, a, b, c) => [a, b, c].filter(Boolean).join(' ') + ' ') : s);
// 흐린 사진에서 '동'·'호'가 '등·통'·'후·초'로 읽힌 것 (39통 204후 → 39동 204호)
const unitFix = s => s.replace(/(\d{2,4})[등통놈능농톰](?=\s?\d{3,4}(?!\d))/g, '$1동').replace(/(?<=[\s동층]\d{3,4})[후효초뽀]$/, '호');
export const spaceAddress = s => s && splitRegion(unitFix(s)).replace(/(?<=\s[A-Z]) (?=[A-Z](?!동)[가-힣])/g, '').replace(/팔리스/g, '팰리스').replace(/(U1center)(?=\d)/, '$1 ').replace(/(번길|로\d{1,3}길)(\d+(?:-\d+)?)(?=\s|[가-힣]|$)/g, '$1 $2').replace(/([가-힣])(\d{2,4}(?:동|호))(?=\s|$)/g, '$1 $2').replace(/(\s\d+-\d+)([가-힣]{2,})/g, '$1 $2');
