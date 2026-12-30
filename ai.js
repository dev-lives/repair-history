import { dedupRoad, splitAddress } from './juso.js';
import { blobToBase64 } from './image.js';
import { applyCall, isTodayScreen, mergeCalls, noRemark, settleMarks } from './ocr-parse.js';
import { companyCount } from './band.js';
import { mobileOf } from './sms.js';
import { addUse, LOST } from './usage.js';

const PROMPT = `이 이미지는 컴닥터 출장수리 업무폰 앱의 화면이다.
휴대폰 화면 캡처이거나, 다른 폰 카메라로 찍은 화면을 반듯하게 편 사진이다(빛 반사, 모아레 무늬, 얼룩이 있을 수 있음).

읽는 원칙
- 보이는 글자를 그대로 옮긴다. 오타나 이상한 낱말도 고치지 않는다 (예: "256asd", "피워불량", "R060ti"는 그대로).
- 숫자는 한 자리씩 확인한다. 특히 0/6/8, 1/7, 3/8, 5/6을 구별한다.
- 같은 숫자가 화면 두 곳에 나오면(접번과 문자 칸 코드 등) 각각 보이는 대로 따로 읽는다. 한쪽에 맞춰 고치지 않는다.

JSON 객체 하나만 출력하라. 설명 문장이나 코드블록 표시는 쓰지 않는다.

먼저 화면 종류를 판단한다.
- "지난 정산 조회" 또는 "처리실적" 제목 아래 접번/방문 | 문자 | 조치 | 매출·부가 | 결제 표가 있는 화면이면 아래 [정산 표] 형식으로만 출력한다.
  표를 아래로 내려 찍어 제목과 머리줄(접번·문자·조치·매출)이 안 보여도, 왼쪽에 6자리 접번과 그 아래 날짜(26.12.19), 오른쪽에 금액 세 줄(₩매출/₩부가/₩자재)이 줄마다 반복되면 정산 표다.
- 문자 메시지 목록(줄마다 010-0000-0000 같은 전화번호와 오른쪽 날짜, 그 아래 문자 내용 한두 줄, 위쪽에 "전체"·"프로모션")이면 아래 [문자 목록] 형식으로만 출력한다.
- 그 외 화면은 아래 [단건] 형식으로 출력한다.

[문자 목록] 형식:
{"screen_type":"sms","rows":[{"phone":"010-0000-0000","when":"12월 5일","unclear":false}]}
- 위에서 아래 순서로, 줄마다 맨 위에 굵게 적힌 번호만. 문자 내용 속의 번호, 이름으로 나온 줄, 단추에 가려 일부만 보이는 번호는 넣지 않는다.
- when: 그 줄 오른쪽의 날짜나 시각을 보이는 그대로. 가려서 다 안 보이면 null.
- unclear: 번호의 숫자가 하나라도 다르게 볼 수 있으면 true.

[정산 표] 형식:
{"screen_type":"settlement","seen":["지난 정산 조회","최근 15일간"],"row_count":10,"rows":[{"order_no":"500310","code":"0310","call_type":null,"visit_date":"2026-12-02","address":"행복로123 행복프라자 2층 영어학원","action":"백업 22","sales":200000,"vat":20000,"material":0,"pay_method":"카드"}],"band_total":null,"band_unit":null}
- seen: 다음 글자 가운데 화면에 실제로 보이는 것만 골라 그대로 적는다: "처리실적", "지난 정산 조회", "최근 15일간", "카드 단말기 무결성체크 확인", "금번 기사수입금", "조치내용", "리셋 단추"(줄마다 맨 오른쪽에 있는 파란 단추. 조치 칸에 적힌 리셋은 아님), "기사 마감 하기", "통장입금계", "법인통장계". 위쪽 메뉴 줄의 "지난정산"·"팀원실적"은 "지난 정산 조회"·"처리실적"이 아니다. 하나도 안 보이면 [].
- 표의 행마다 하나씩, 위에서 아래 순서로.
- order_no: 첫 칸 위쪽 6자리 접번. visit_date: 그 아래 날짜(26.12.02 → 2026-12-02).
- code: "문자" 칸 맨 앞 코드의 4자리 숫자 (예: "1_0310 00:00…" → "0310", "6075ⓟ00:00…" → "6075"). 접번과 따로, 보이는 그대로 읽는다.
- 접번·날짜가 잘려 안 보이는 줄도 행으로 넣되 그 값은 null.
- row_count: 표에서 접번이 보이는 줄 수. rows에는 그 줄을 하나도 빠뜨리지 않고 위에서부터 모두 넣는다.
- call_type: "문자" 칸 시각 앞의 동그라미 표식. ⓟ만 있으면 "P", ⓟⓒ(또는 ⓒ)이면 "PC", ⓟ와 ⓢ가 함께 있으면 "P", ⓝ이면 "N", ⓢ만 있으면 "S", ⓞ만 있으면 "O", 표식이 없으면 null.
  ("숨고"·"내방" 같은 글자는 콜 구분이 아님. 예: "5685ⓟ00:00…" → "P", "5864ⓟⓒ00:00…" → "PC", "ⓝ내방2_4054 00:00…" → "N", "1_0310 00:00…" → null)
- 금액 칸은 세 줄이다: 첫째 줄 매출, 둘째 줄 부가세, 셋째 줄 자재금액. 모두 원 단위 정수 (₩0 → 0).
- pay_method: 결제 칸 글자 그대로 ("카드", "통장", "현금", "미수" 등). 결제 칸이 화면 밖으로 잘려 안 보이면 null (짐작하지 않는다).
- address: "문자" 칸은 "[표식][순번_]접번4자리[표식] 시각(HH:MM) 주소[♡메모]" 꼴이다 (예: "1_0310 00:00행복로123 행복프라자 2층 영어학원♡고객방문요청*").
  앞의 순번·4자리 코드·ⓟ/ⓝ/ⓢ/ⓒ 표식·숨고/내방 같은 채널·시각은 빼고, 시각 뒤부터 ♡ 앞까지를 그대로 쓴다. ♡가 없으면 "고객방문요청" 같은 요청 문구 앞까지.
  칸 폭 때문에 글자 단위로 줄바꿈되므로 줄은 공백 없이 이어붙인다 ("행복로456번" + "길24-4" → "행복로456번길24-4").
- action: "조치" 칸 글자를 입력된 그대로(끝 숫자 포함, 예: "윈설대행 17.6", "256ssd/29.7", "H310보드/리퍼파워/2대/57.2"). 줄바꿈은 위와 같이 이어붙인다.
- 표 위의 "금번 기사수입금"과 그 옆 단가, 합산결과(매출액계·카드계·통장입금계 등), "리셋" 버튼, 페이지 번호는 넣지 않는다.
- 안 보이거나 흐린 값은 null.

[단건] 형식:
{"screen_type":"order|complete|payment|unknown","order_no":"","address":"","tech_address":null,"phone_last4":"","phone_shown":"","symptom":"","action":null,"remark":null,"remark_tab":false,"done_tab":false,"visit_date":null,"amount":null,"table_codes":[],"table_calls":[],"table_address":null,"remark_order_nos":[],"unclear":[],"band_total":null,"band_unit":null}

[단건] 규칙:
- screen_type: 상단에 "오더 정보 : 숫자"가 있는 접수 화면이면 "order",
  "Step 1. 완료 입력" 제목과 "조치내용" 칸이 있는 완료 입력 화면이면 "complete",
  "Step 3. 결제 방법" 제목과 "최종 결제하실 금액은"이 있는 결제 화면이면 "payment", 그 외는 "unknown".
- order_no: 접수 화면은 "오더 정보 :" 뒤 숫자, 완료 입력·결제 화면은 "접수번호"("접수 번호 :") 줄의 숫자.

[결제 화면일 때]
- amount: "최종 결제하실 금액은 : ₩" 뒤 금액을 원 단위 정수로 (예: 88,000 → 88000). 안 보이면 "받은 총액" 칸의 숫자.
- 공급가액, 세액, "촬영금액", 입금내역(입금자 이름·시각), 하단 회사 전화번호는 쓰지 않는다.
- order_no와 amount 외의 항목은 모두 null.

[완료 입력 화면일 때]
- action: "조치내용" 입력칸(주황 테두리)에 적힌 글자 그대로.
- order_no 외에 address, phone_last4, symptom은 null로 둔다.
  "문자내역" 줄의 주소는 줄인 사본이므로 쓰지 않는다. 빨간 안내문(※오더는 실적에 따라…)도 쓰지 않는다.
- "고객등급"과 "메모를 입력 하세요."(빈칸 안내 문구)는 무시한다.
- amount: 화면에 처리금액/결제금액이 보일 때만 원 단위 정수, 없으면 null.

[접수 화면일 때]
- address: 화면 위쪽 "오더 정보" 바로 아래의 "접수 주소 :" 뒤 텍스트 전체만 쓴다. 여러 줄이면 화면 폭 때문에 글자 단위로 끊긴 것이므로 공백 없이 바로 이어붙인다 (예: "8-15 정" + "육점 옆" → "8-15 정육점 옆"). 생략하거나 가리지 않는다.
  단, 건물번호로 줄이 끝나고 다음 줄이 건물 이름이면 한 칸 띄운다 ("10번길 13" + "행복빌라" → "10번길 13 행복빌라"). 영문은 대소문자까지 그대로 ("CU옆", "a동", "SK").
  그 아래 "기사 입력 주소" 칸의 "기사입력 주소.", "나머지 주소"는 빈 입력칸의 안내 문구이므로 주소로 쓰지 않는다.
- phone_last4: "대표전화" 아래 번호의 마지막 4자리 숫자만. 번호가 여러 개면 010으로 시작하는 번호를 고르고, 010이 없으면 첫 번호. "기사추가전화" 칸의 번호는 쓰지 않는다.
- phone_shown: phone_last4를 고른 그 번호 전체를 화면에 보이는 그대로 (예: "010-****-4821"). 가려진 자리는 *로.
- tech_address: "기사 입력 주소 ▼" 아래 입력칸에 기사가 넣은 주소(첫 칸 + "나머지 주소" 칸에 글자가 있으면 공백으로 이어서). 칸이 회색 안내 문구("기사입력 주소", "나머지 주소")뿐이면 null.
- symptom: "증상확인" 버튼 왼쪽 입력칸의 텍스트를 입력된 그대로(끝의 동그라미 i 아이콘은 빼고). 칸이 비어 있으면 null.
- 화면 하단 "오더내역" 표의 주소·날짜·문구는 address 등에 쓰지 않는다 (본문 주소는 짧게 줄인 사본이다).
- 단, 금액은 확인한다: 오더내역 본문 맨 앞 코드(아래 table_codes)의 4자리가 order_no의 뒤 4자리와 같으면
  같은 오더다. 그 행의 "총매출액+부가세"가 0보다 크면 (예: ₩220,000, 화면 오른쪽 끝에 붙어 마지막 0이 일부 잘려 보일 수 있음) amount에 그 금액(원 단위 정수)을 넣는다.
  ₩0이거나 4자리가 다르면 amount는 null.
- table_codes: 오더내역 본문마다 시각 앞에 있는 4자리 코드를 위에서부터 보이는 그대로 ("2_4749 00:00…" → "4749", "5685ⓟ00:00…" → "5685", "ⓟ숨고4_5098 ⓢ00:00…" → "5098"). 없으면 [].
- table_calls: table_codes와 같은 순서와 개수로, 그 줄마다 시각 앞의 동그라미 표식. 읽는 법과 값은 정산 표의 call_type과 같다 ("0310ⓟ00:00…" → "P", "0311ⓟⓒ00:00…" → "PC", "2_0312 00:00…" → null). 없으면 [].
- table_address: 그 코드 가운데 order_no 뒤 4자리와 같은 줄의 본문에서 시각 뒤부터 ♡ 앞까지. 위쪽 주소에 맞추지 말고 표에 보이는 그대로 읽는다. 없으면 null.
- remark_tab: 화면 아래 탭(오더내역·비고내역·완료내역·SMS내역·상담내역) 가운데 "비고내역"이 파랗게 켜져 있으면 true, 아니면 false.
- remark: remark_tab이 true일 때만. 그 아래 "접수번호 | 비고" 표에서 접수번호가 order_no와 같은 줄의 비고 칸 글자를 하나도 빠뜨리거나 고치지 않고 화면에 보이는 그대로 넣는다.
  기사가 직접 적은 글이라 줄임말·영어·숫자·"/"·괄호·날짜가 섞여 있다. 맞춤법을 고치거나, 풀어 쓰거나, 날짜 앞에 띄어쓰기를 넣지 않는다 (예: "/전원교체/552026-12-01" 그대로).
  여러 줄이면 화면 폭 때문에 글자 단위로 끊긴 것이므로 공백 없이 이어붙인다 ("…/2202026-12-" + "01" → "…/2202026-12-01"). 다른 접수번호의 줄은 넣지 않는다. 비고가 비어 있으면 null.
- remark_order_nos: 비고 표의 접수번호 칸에 보이는 번호를 위에서부터, 위쪽 번호에 맞추지 말고 보이는 그대로. 비고 표가 없으면 [].
- 비고 표의 접수번호도 위쪽 "오더 정보"와 같은 번호이므로, 위쪽 번호가 액정 금·반사로 안 보이면 이 번호를 order_no로 쓴다.
- 비고내역이 켜져 있으면 오더내역 표가 없으므로 amount는 null, table_codes는 [].
- done_tab: 그 탭들 가운데 "완료내역"이 파랗게 켜져 있으면 true, 아니면 false. 이 화면도 screen_type은 "order"다 (표 머리줄에 "조치내용"이 있어도 "complete"가 아니다).
- done_tab이 true이면 그 아래 "방문일 | 증상 | 조치내용" 표에서 action = 조치내용 칸 글자 그대로(여러 줄이면 공백 없이 이어붙임), visit_date = 방문일(YYYY-MM-DD, "2026-12-" + "12"처럼 두 줄로 끊김). 줄이 여럿이면 방문일이 가장 최근인 줄. 이때 amount는 null, table_codes는 [].
- done_tab이 false이면 action과 visit_date는 null. amount는 위 오더내역 규칙으로만 넣는다.

[공통]
- band_total, band_unit: 화면 맨 위 오른쪽의 짙은 띠에서만 읽는다. band_total은 "금일 순 총액 00위 (₩" 뒤의 숫자를 쉼표까지 보이는 그대로("6,809,225", 끝이 잘렸으면 보이는 데까지 "6,809,22"),
  band_unit은 그 아래 "단가 ₩" 뒤의 숫자("117,400"). 두 줄 가운데 안 보이는 것은 null. 표 위의 "금번 기사수입금 … 단가"는 여기에 쓰지 않는다. 계산해서 채우지 않는다.
- 그 밖의 기사 실적 정보(목표금액, 달성율, 순위, 취소율 등)는 어떤 항목에도 넣지 않는다.
- 글자가 흐리거나 잘려서 확실하지 않은 값은 추측하지 말고 null.
- unclear: [단건]에서 값을 적었지만 흐림·반사·금 때문에 숫자나 글자 하나라도 다르게 볼 수 있는 항목 이름. order_no, phone_last4, address 가운데서만 (예: ["phone_last4"]). 모두 또렷하면 [].`;

// 한 번 부름. 걸린 시간이 길면 끊음 (현장에서 인터넷이 끊기면 끝없이 기다리던 문제)
const TIMEOUT_MS = 90000;
async function callOnce(payload, apiKey, shot, ms = TIMEOUT_MS) {
  const t0 = Date.now(), ac = new AbortController(), timer = setTimeout(() => ac.abort(), globalThis.__aiTimeout || ms);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw Object.assign(new Error(`API ${res.status} ${t.slice(0, 160)}`), { status: res.status, detail: t });
    }
    const json = await res.json();
    if (json.usage) addUse(json.model || payload.model, json.usage, shot);
    return json;
  } catch (e) {
    // 답을 못 받아도 요금은 나갈 수 있음. 바로 난 오류는 인터넷이 없어 못 보낸 것이라 안 셈
    const cut = e?.name === 'AbortError';
    if (cut || (!e?.status && Date.now() - t0 > 5000)) addUse(payload.model, LOST, shot);
    if (cut) throw new Error('시간 초과');
    throw e;
  } finally { clearTimeout(timer); }
}

// 접수 화면에서 꼭 있어야 하는 세 칸
const KEYS = ['order_no', 'phone_last4', 'address'];
const lacks = r => (r.screen_type === 'order' && KEYS.some(k => !r[k])) || r.screen_type === 'unknown';

// whole: 펴서 자른 사진을 보냈을 때, 자르지 않은 사진을 만드는 함수 (없으면 null).
// 화면을 잘못 찾아 위아래가 잘렸을 때를 위해, 세 칸 가운데 못 읽은 것이 있을 때만 한 번 더 부름
export async function extract(blob, settings, whole = null) {
  const shot = {}; // 사용 금액을 셀 때 두 번 불러도 한 장으로
  const r = await ask(blob, settings, { shot });
  if (!whole || !lacks(r)) return r;
  try {
    const again = await ask(await whole(), settings, { ms: 30000, once: true, shot });
    return r.screen_type !== 'unknown' ? fillKeys(r, again) : again.screen_type !== 'unknown' ? again : r;
  } catch { return r; } // 두 번째가 안 되면 처음 읽은 것
}
// 빈 칸만 채움. 두 번 읽은 값이 다르거나 흐린 사진에서 겨우 읽은 칸은 노란 칸
export function fillKeys(r, b) {
  if (b.screen_type !== 'order') return r;
  const out = { ...r, unsure: [...r.unsure] };
  if (r.order_no && b.order_no && r.order_no !== b.order_no) { out.unsure.push('order_no'); return out; }
  for (const k of [...KEYS, 'symptom', 'tech_address', 'action', 'remark', 'visit_date', 'amount']) {
    if (out[k] != null || b[k] == null) continue;
    out[k] = b[k]; if (KEYS.includes(k) || b.unsure.includes(k)) out.unsure.push(k);
  }
  if ((r.remark_blank || b.remark_blank) && !out.remark) out.remark_tab = false;
  if (r.calls || b.calls) { out.calls = mergeCalls(b.calls, r.calls); out.calls_one = !!r.calls_one; applyCall(out); }
  if (r.phone_last4 && b.phone_last4 && r.phone_last4 !== b.phone_last4) out.unsure.push('phone_last4');
  if (r.address && b.address && r.address.replace(/\D/g, '') !== b.address.replace(/\D/g, '')) out.unsure.push('address');
  return out;
}

async function ask(blob, { apiKey, model }, { ms, once = false, shot = {} } = {}) {
  const data = await blobToBase64(blob);
  const payload = {
    model,
    // 요즘 모델은 답하기 전에 생각을 하고, 그 분량도 이 한도에 들어감.
    // 4096이면 정산 표 10줄에서 답이 중간에 잘려 무료 OCR로 넘어갈 수 있었음 → 넉넉히
    max_tokens: 16000,
    output_config: { effort: 'medium' },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
        { type: 'text', text: PROMPT },
      ],
    }],
  };
  let last;
  for (let tries = 0; tries < 3; tries++) {
    try {
      const json = await callOnce(payload, apiKey, shot, ms);
      if (json.stop_reason === 'max_tokens') { payload.output_config = { effort: 'low' }; throw new Error('응답이 중간에 잘림'); }
      const text = (json.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) throw new Error('응답에서 JSON을 찾지 못함');
      let o;
      try { o = JSON.parse(m[0]); } catch { throw new Error('응답 JSON이 깨짐'); }
      return Object.assign(normalize(o), { band: companyCount(clean(o.band_total), clean(o.band_unit)) });
    } catch (e) {
      last = e;
      if (once) break;
      // 설정 항목을 모르는 모델이면 빼고 다시
      if (e.status === 400 && payload.output_config && /output_config|effort/i.test(e.detail || '')) { delete payload.output_config; continue; }
      // 키·크레딧·요청 오류는 다시 해도 같음. 시간 초과를 또 기다리게 하지도 않음
      if ((e.status && e.status !== 429 && e.status < 500) || e.message === '시간 초과' || tries >= 1) break;
      await new Promise(r => setTimeout(r, 2000)); // 인터넷 순간 끊김·혼잡(429·5xx)·잘린 응답은 한 번 더
    }
  }
  throw last;
}

// "행복로39번길 8-15" → "39/8-15" (길 이름의 숫자와 건물번호)
const roadNo = s => { const p = s && splitAddress(dedupRoad(s)); return p ? `${p.road.replace(/\D/g, '')}/${p.bno}` : null; };

const clean = v => {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' || s.toLowerCase() === 'null' ? null : s;
};

export function normalize(o = {}) {
  if (o.screen_type === 'settlement' || (Array.isArray(o.rows) && o.screen_type !== 'sms')) return normalizeSettlement(o);
  if (o.screen_type === 'sms') {
    o = { ...o, screen_type: 'unknown', sms_blank: true }; // 번호를 하나도 못 읽었으면 모르는 화면
    const seen = new Set(), rows = (Array.isArray(o.rows) ? o.rows : []).map(x => ({ phone: mobileOf(x?.phone), when: clean(x?.when) || '', unsure: x?.unclear === true }));
    const got = rows.filter(r => r.phone && !seen.has(r.phone) && seen.add(r.phone));
    if (got.length) return { screen_type: 'sms', rows: got };
  }
  const r = o.sms_blank ? { sms_blank: true } : {};
  r.screen_type = ['order', 'complete', 'payment'].includes(o.screen_type) ? o.screen_type : 'unknown';
  r.order_no = clean(o.order_no)?.replace(/\D/g, '') || null;
  const p = clean(o.phone_last4)?.replace(/\D/g, '');
  // 전체 번호를 옮긴 것의 끝 4자리와 맞춰 봄
  const shown = clean(o.phone_shown)?.match(/(\d{4})\D*$/)?.[1] || null, phoneOk = p?.length === 4 && (!shown || shown === p);
  r.phone_last4 = p && p.length >= 4 ? p.slice(-4) : shown;
  for (const f of ['address', 'tech_address', 'symptom', 'action', 'remark']) r[f] = clean(o[f]);
  r.remark_tab = o.remark_tab === true || !!r.remark;
  r.done_tab = o.done_tab === true;
  r.visit_date = r.done_tab && /^20\d\d-\d\d-\d\d$/.test(clean(o.visit_date) || '') ? clean(o.visit_date) : null;
  r.amount = parseAmount(o.amount);
  if (r.screen_type === 'order' && r.amount === 0) r.amount = null;
  // 교차 확인 (무료 OCR 경로와 같은 기준): 걸리면 노란 칸
  r.unsure = [];
  const codes = (Array.isArray(o.table_codes) ? o.table_codes : []).map(c => String(c ?? '').replace(/\D/g, '').slice(-4)).filter(c => c.length === 4);
  if (r.order_no && (r.order_no.length !== 6 || (codes.length && !codes.includes(r.order_no.slice(-4))))) r.unsure.push('order_no');
  if (r.amount != null && r.amount % 1000 !== 0) r.unsure.push('amount');
  // 콜 구분: 접번을 못 읽었으면 표가 끝까지 보이는지 알 수 없어, 한 줄뿐이어도 확인할 칸으로
  const marks = Array.isArray(o.table_calls) ? o.table_calls : [];
  if (r.screen_type === 'order' && !r.remark_tab && !r.done_tab && marks.length === codes.length) {
    r.calls = codes.map((code, i) => { const { call_type, call_plain } = callOf(marks[i]); return { code, type: call_type, plain: call_plain, ask: !r.order_no && !!call_type }; });
    r.calls_one = codes.length === 1; applyCall(r);
  }
  if (r.screen_type === 'order') {
    const doubt = k => { if (r[k] && !r.unsure.includes(k)) r.unsure.push(k); };
    for (const k of KEYS) if (Array.isArray(o.unclear) && o.unclear.includes(k)) doubt(k);
    if (!phoneOk) doubt('phone_last4');
    // 비고 표에도 같은 접수번호가 여섯 자리로 나옴
    const nos = (Array.isArray(o.remark_order_nos) ? o.remark_order_nos : []).map(c => String(c ?? '').replace(/\D/g, '')).filter(c => c.length === 6);
    if (nos.length && !nos.includes(r.order_no)) doubt('order_no');
    // 오더내역 본문에도 같은 주소가 줄여서 나옴 → 건물번호까지의 숫자가 다르면 한쪽을 잘못 읽은 것
    const a = roadNo(r.address), t = roadNo(clean(o.table_address));
    if (a && t && !a.startsWith(t) && !t.startsWith(a)) doubt('address'); // 줄바꿈으로 뒤의 층·호 숫자가 붙은 것은 봐줌
  }
  if (noRemark(r.remark)) { r.remark = null; r.remark_tab = false; r.remark_blank = true; } // 비고가 빈 오더의 '입력' 단추
  return r;
}

// "PC콜", "ⓟⓒ", "ⓟ", "p" 같은 표기도 받음. call_plain: S콜·O콜은 일반 단가
function callOf(v) {
  const ct = (clean(v) || '').replace(/[ⓟⓅ]/g, 'P').replace(/[ⓝⓃ]/g, 'N').replace(/[ⓒⒸ]/g, 'C').replace(/[ⓢⓈ]/g, 'S').replace(/[ⓞⓄ]/g, 'O').toUpperCase().replace(/콜/g, '').replace(/\s/g, '');
  return { call_type: !/^[PNCSO\W]*$/.test(ct) ? null : /N/.test(ct) ? 'N' : /C/.test(ct) ? 'PC' : /P/.test(ct) ? 'P' : null, call_plain: /^\W*[SO]\W*$/.test(ct) };
}
// 정산 표: OCR 결과와 같은 모양(rows[].amount = 매출+부가, flags)으로 맞춤
function normalizeSettlement(o) {
  const num = v => (v == null || v === '' ? null : parseAmount(v));
  const PAY = ['카드', '통장', '현금', '미수'];
  const rows = (o.rows || []).map(x => {
    const sales = num(x.sales), vat = num(x.vat); let material = num(x.material);
    const order_no = clean(x.order_no)?.replace(/\D/g, '') || null;
    const visit_date = /^\d{4}-\d{2}-\d{2}$/.test(clean(x.visit_date) || '') ? x.visit_date : null;
    const pay = clean(x.pay_method);
    const pay_method = PAY.find(p => pay?.includes(p)) || pay || null;
    const flags = [];
    if (!order_no || order_no.length !== 6) flags.push('접번 확인');
    if (sales == null || vat == null) flags.push('금액 확인');
    else if (Math.abs(vat - Math.round(sales / 10)) > 1) flags.push('부가세 10% 아님');
    else if ((sales + vat) % 500 !== 0) flags.push('금액 확인'); // 처리금액은 보통 천 원 단위, 500원 단위도 있음 (2026.12.24)
    // 자재비는 매출보다 클 수 없고 천 원 단위 (무료 OCR 경로와 같은 검사)
    if (material != null && sales != null && material > sales) material = null;
    if (material == null || material % 1000 !== 0) flags.push('자재 확인');
    if (!visit_date) flags.push('방문일 확인');
    if (!pay_method) flags.push('결제 확인');
    // 앞에 남은 표식·채널·코드·시각("ⓝ내방", "4_5747 00:00")은 지움
    const address = clean(x.address)?.split(/[♡♥]/)[0]
      .replace(/^[\sⓟⓝⓢⓒ]*(?:숨고|내방)?[\sⓟⓝⓢⓒ]*(?:\d_?)?(?:\d{4})?[\sⓟⓝⓢⓒ]*(?:\d{1,2}:\d{2})?[\sⓟⓝⓢⓒ]*/, '').trim() || null;
    const addrClean = address ? dedupRoad(address) : null;
    const code4 = (clean(x.code) || '').replace(/\D/g, '').slice(-4);
    // 접번과 문자 칸 코드가 어긋나면 둘 중 하나를 잘못 읽은 것
    if (order_no?.length === 6 && code4.length === 4 && order_no.slice(-4) !== code4) flags.push('접번 확인');
    const action = clean(x.action);
    const { call_type, call_plain } = callOf(x.call_type);
    return { order_no, code4: code4.length === 4 ? code4 : null, visit_date, sales, vat, material, pay_method, address: addrClean, addr_raw: address, action, call_type, call_plain,
             amount: sales != null && vat != null ? sales + vat : null, flags };
  });
  // 같은 표의 접번은 15일 안의 오더라 서로 가까움 → 가운데 값에서 3000 넘게 떨어지면 의심
  const nos = rows.map(r => Number(r.order_no)).filter(Boolean).sort((a, b) => a - b), mid = nos[Math.floor(nos.length / 2)];
  for (const r of rows) if (r.order_no && nos.length >= 3 && Math.abs(Number(r.order_no) - mid) > 3000 && !r.flags.includes('접번 확인')) r.flags.push('접번 확인');
  // 같은 접번이 두 번 나오면 한 줄은 잘못 읽은 것
  for (const r of rows) if (r.order_no && rows.filter(x => x.order_no === r.order_no).length > 1 && !r.flags.includes('접번 확인')) r.flags.push('접번 확인');
  // 방문일은 한 방향으로만 이어짐(지난정산 최근순, 처리실적 오래된순). 미래·두 달 전이거나 순서를 깨는 줄만 비움
  const now = globalThis.__today ? Date.parse(globalThis.__today) : Date.now();
  const drop = r => { r.visit_date = null; r.flags.push('방문일 확인'); };
  for (const r of rows) {
    if (!r.visit_date) continue;
    const t = Date.parse(r.visit_date + 'T00:00:00');
    if (!(t <= now + 86400000) || t < now - 62 * 86400000) drop(r);
  }
  const keep = new Set(longestOrdered(rows.filter(r => r.visit_date)));
  for (const r of rows) if (r.visit_date && !keep.has(r)) drop(r);
  // 화면에 보이는 줄 수보다 적게 읽었으면 알림
  const missing = Math.max(0, (parseAmount(o.row_count) || 0) - rows.length);
  // 처리실적 화면인지: 보인 글자를 무료 OCR과 같은 기준으로 견줌. 단추·머리글은 하나만 적히므로 머리줄 꼴로 바꿈
  const seen = (Array.isArray(o.seen) ? o.seen : []).map(s => ({ text: String(s ?? '').replace(/^리셋\s*단추$/, '결제 리셋').replace(/^조치\s*내용$/, '문자 조치내용') }));
  return { screen_type: 'settlement', today: isTodayScreen(settleMarks(seen), rows), rows, missing, diag: `Claude 인식 · 주소 ${rows.filter(r => r.address).length}/${rows.length} · 조치 ${rows.filter(r => r.action).length}/${rows.length}` };
}

// 날짜가 한 방향(오름 또는 내림)으로 이어지는 가장 긴 묶음 — 여기서 빠진 줄이 잘못 읽은 줄.
// (앞뒤 줄과만 비교하면 한 줄이 틀렸을 때 맞는 이웃 줄까지 지워짐)
function longestOrdered(rs) {
  const run = ok => {
    const L = rs.map(() => 1), P = rs.map(() => -1); let end = -1;
    for (let i = 0; i < rs.length; i++) {
      for (let j = 0; j < i; j++) if (ok(rs[j].visit_date, rs[i].visit_date) && L[j] + 1 > L[i]) { L[i] = L[j] + 1; P[i] = j; }
      if (end < 0 || L[i] > L[end]) end = i;
    }
    const out = []; for (let i = end; i >= 0; i = P[i]) out.push(rs[i]);
    return out;
  };
  const down = run((a, b) => a >= b), up = run((a, b) => a <= b);
  return down.length >= up.length ? down : up;
}

export function parseAmount(v) {
  const s = clean(v);
  if (s == null) return null;
  if (/[억만천백십]/.test(s)) return parseKorean(s);
  const digits = s.replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
}
// 손으로 쓴 '5만', '12만5천원', '1.5만', '십만' → 숫자 (숫자만 남기면 '5만'이 5원이 됐음). 모르는 꼴이면 null
function parseKorean(v) {
  // '5만5'·'12만5'는 5만5천·12만5천. '3천5'처럼 뜻이 갈리는 것은 null
  const s = v.replace(/[\s,₩]|원$/g, '').replace(/만(\d)$/, '만$1천'), N = '(\\d+(?:\\.\\d+)?)?';
  const m = s.match(/^(?:(.+)만)?(.*)$/), part = t => {
    if (!t) return 0;
    const p = t.match(new RegExp(`^(?:${N}(천))?(?:${N}(백))?(?:${N}(십))?(\\d+(?:\\.\\d+)?)?$`));
    if (p?.[7] && (p[2] || p[4]) && p[7].length < 3) return NaN;
    return p ? (p[2] ? Number(p[1] ?? 1) * 1000 : 0) + (p[4] ? Number(p[3] ?? 1) * 100 : 0) + (p[6] ? Number(p[5] ?? 1) * 10 : 0) + Number(p[7] ?? 0) : NaN;
  };
  if (/만\d\d$/.test(s)) return null;
  const n = s.startsWith('만') ? 10000 + part(s.slice(1)) : part(m[1]) * 10000 + part(m[2]);
  return Number.isFinite(n) ? Math.round(n) : null;
}
