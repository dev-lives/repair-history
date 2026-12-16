import { dedupRoad } from './juso.js';
import { blobToBase64 } from './image.js';

const PROMPT = `이 이미지는 컴닥터 출장수리 업무폰 앱의 화면이다.
휴대폰 화면 캡처일 수도 있고, 다른 폰 카메라로 화면을 찍은 사진일 수도 있다(기울어짐, 빛 반사, 모아레 무늬가 있을 수 있음).

JSON 객체 하나만 출력하라. 설명 문장이나 코드블록 표시는 쓰지 않는다.

먼저 화면 종류를 판단한다.
- "지난 정산 조회" 또는 "처리실적" 제목 아래 접번/방문 | 문자 | 조치 | 매출·부가 | 결제 표가 있는 화면이면 아래 [정산 표] 형식으로만 출력한다.
- 그 외 화면은 아래 [단건] 형식으로 출력한다.

[정산 표] 형식:
{"screen_type":"settlement","rows":[{"order_no":"594310","code":"4310","call_type":null,"visit_date":"2026-12-02","address":"범안로133 보람월드프라자 2층 영어학원","action":"백업 22","sales":200000,"vat":20000,"material":0,"pay_method":"카드"}]}
- 표의 행마다 하나씩, 위에서 아래 순서로.
- order_no: 첫 칸 위쪽 6자리 접번. visit_date: 그 아래 날짜(26.12.02 → 2026-12-02).
- code: "문자" 칸 맨 앞 코드의 4자리 숫자 (예: "1_4310 00:00…" → "4310", "6075ⓟ00:00…" → "6075"). 접번과 따로, 보이는 그대로 읽는다.
- 접번·날짜가 잘려 안 보이는 줄도 행으로 넣되 그 값은 null.
- call_type: "문자" 칸 시각 앞의 동그라미 표식. ⓟ만 있으면 "P", ⓟⓒ(또는 ⓒ)이면 "PC", ⓝ이면 "N", 표식이 없으면 null.
  (ⓢ, "숨고"·"내방" 같은 글자는 콜 구분이 아님. 예: "5685ⓟ00:00…" → "P", "5864ⓟⓒ00:00…" → "PC", "ⓝ내방2_4054 00:00…" → "N", "1_4310 00:00…" → null)
- 금액 칸은 세 줄이다: 첫째 줄 매출, 둘째 줄 부가세, 셋째 줄 자재금액. 모두 원 단위 정수 (₩0 → 0).
- pay_method: 결제 칸 글자 그대로 ("카드", "통장", "현금", "미수" 등).
- address: "문자" 칸은 "[표식][순번_]접번4자리[표식] 시각(HH:MM) 주소[♡메모]" 꼴이다 (예: "1_4310 00:00범안로133 보람월드프라자 2층 영어학원♡고객방문요청*").
  앞의 순번·4자리 코드·ⓟ/ⓝ/ⓢ/ⓒ 표식·숨고/내방 같은 채널·시각은 빼고, 시각 뒤부터 ♡ 앞까지를 그대로 쓴다. ♡가 없으면 "고객방문요청" 같은 요청 문구 앞까지.
  칸 폭 때문에 글자 단위로 줄바꿈되므로 줄은 공백 없이 이어붙인다 ("백범로456번" + "길24-4" → "백범로456번길24-4").
- action: "조치" 칸 글자를 입력된 그대로(끝 숫자 포함, 예: "윈설대행 17.6", "256ssd/29.7", "H310보드/리퍼파워/2대/57.2"). 줄바꿈은 위와 같이 이어붙인다.
- 기사수입금, 단가, 합산결과(매출액계·카드계·통장입금계 등), "리셋" 버튼, 페이지 번호는 넣지 않는다.
- 안 보이거나 흐린 값은 null.

[단건] 형식:
{"screen_type":"order|complete|payment|unknown","order_no":"","address":"","tech_address":null,"phone_last4":"","symptom":"","result":null,"amount":null}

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
- result: "조치내용" 입력칸(주황 테두리)에 적힌 글자 그대로.
- order_no 외에 address, phone_last4, symptom은 null로 둔다.
  "문자내역" 줄의 주소는 줄인 사본이므로 쓰지 않는다. 빨간 안내문(※오더는 실적에 따라…)도 쓰지 않는다.
- "고객등급"과 "메모를 입력 하세요."(빈칸 안내 문구)는 무시한다.
- amount: 화면에 처리금액/결제금액이 보일 때만 원 단위 정수, 없으면 null.

[접수 화면일 때]
- address: 화면 위쪽 "오더 정보" 바로 아래의 "접수 주소 :" 뒤 텍스트 전체만 쓴다. 여러 줄이면 화면 폭 때문에 글자 단위로 끊긴 것이므로 공백 없이 바로 이어붙인다 (예: "8-15 정" + "육점 옆" → "8-15 정육점 옆"). 생략하거나 가리지 않는다.
  그 아래 "기사 입력 주소" 칸의 "기사입력 주소.", "나머지 주소"는 빈 입력칸의 안내 문구이므로 주소로 쓰지 않는다.
- phone_last4: "대표전화" 아래 번호의 마지막 4자리 숫자만. 번호가 여러 개면 010으로 시작하는 번호를 고르고, 010이 없으면 첫 번호. "기사추가전화" 칸의 번호는 쓰지 않는다.
- tech_address: "기사 입력 주소 ▼" 아래 입력칸에 기사가 넣은 주소(첫 칸 + "나머지 주소" 칸에 글자가 있으면 공백으로 이어서). 칸이 회색 안내 문구("기사입력 주소", "나머지 주소")뿐이면 null.
- symptom: "증상확인" 버튼 왼쪽 입력칸의 텍스트.
- 화면 하단 "오더내역" 표의 주소·날짜·문구는 address 등에 쓰지 않는다 (본문 주소는 짧게 줄인 사본이다).
- 단, 금액은 확인한다: 오더내역 본문 맨 앞 "2_4749 00:00…" 같은 코드에서 '_' 뒤 4자리가 order_no의 뒤 4자리와 같으면
  같은 오더다. 그 행의 "총매출액+부가세"가 0보다 크면 (예: ₩220,000) amount에 그 금액(원 단위 정수)을 넣는다.
  ₩0이거나 4자리가 다르면 amount는 null.
- 접수 화면에서 result는 null. amount는 위 오더내역 규칙으로만 넣는다.

[공통]
- 화면 상단의 기사 실적 정보(목표금액, 달성율, 순위 등)는 어떤 항목에도 넣지 않는다.
- 글자가 흐리거나 잘려서 확실하지 않은 값은 추측하지 말고 null.`;

export async function extract(blob, { apiKey, model }) {
  const data = await blobToBase64(blob);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096, // 정산 표는 10행 이상이 나올 수 있음
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
          { type: 'text', text: PROMPT },
        ],
      }],
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`API ${res.status} ${t.slice(0, 160)}`);
  }
  const json = await res.json();
  const text = (json.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('응답에서 JSON을 찾지 못함');
  return normalize(JSON.parse(m[0]));
}

const clean = v => {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' || s.toLowerCase() === 'null' ? null : s;
};

export function normalize(o = {}) {
  if (o.screen_type === 'settlement' || Array.isArray(o.rows)) return normalizeSettlement(o);
  const r = {};
  r.screen_type = ['order', 'complete', 'payment'].includes(o.screen_type) ? o.screen_type : 'unknown';
  r.order_no = clean(o.order_no)?.replace(/\D/g, '') || null;
  const p = clean(o.phone_last4)?.replace(/\D/g, '');
  r.phone_last4 = p && p.length >= 4 ? p.slice(-4) : null;
  for (const f of ['address', 'tech_address', 'symptom', 'result']) r[f] = clean(o[f]);
  r.amount = parseAmount(o.amount);
  if (r.screen_type === 'order' && r.amount === 0) r.amount = null;
  return r;
}

// 정산 표: OCR 결과와 같은 모양(rows[].amount = 매출+부가, flags)으로 맞춤
function normalizeSettlement(o) {
  const num = v => (v == null || v === '' ? null : parseAmount(v));
  const PAY = ['카드', '통장', '현금', '미수'];
  const rows = (o.rows || []).map(x => {
    const sales = num(x.sales), vat = num(x.vat), material = num(x.material);
    const order_no = clean(x.order_no)?.replace(/\D/g, '') || null;
    const visit_date = /^\d{4}-\d{2}-\d{2}$/.test(clean(x.visit_date) || '') ? x.visit_date : null;
    const pay = clean(x.pay_method);
    const pay_method = PAY.find(p => pay?.includes(p)) || pay || null;
    const flags = [];
    if (!order_no || order_no.length !== 6) flags.push('접번 확인');
    if (sales == null || vat == null) flags.push('금액 확인');
    else if (vat !== Math.round(sales / 10)) flags.push('부가세 10% 아님');
    if (material == null) flags.push('자재 확인');
    if (!visit_date) flags.push('방문일 확인');
    if (!pay_method) flags.push('결제 확인');
    // 앞에 남은 표식·채널·코드·시각("ⓝ내방", "4_5747 00:00")은 지움
    const address = clean(x.address)?.split(/[♡♥]/)[0]
      .replace(/^[\sⓟⓝⓢⓒ]*(?:숨고|내방)?[\sⓟⓝⓢⓒ]*(?:\d_?)?(?:\d{4})?[\sⓟⓝⓢⓒ]*(?:\d{1,2}:\d{2})?[\sⓟⓝⓢⓒ]*/, '').trim() || null;
    const addrClean = address ? dedupRoad(address) : null;
    const code4 = (clean(x.code) || '').replace(/\D/g, '').slice(-4);
    const action = clean(x.action);
    // "PC콜", "ⓟⓒ", "ⓟ", "p" 같은 표기도 받음
    const ct = (clean(x.call_type) || '').replace(/[ⓟⓅ]/g, 'P').replace(/[ⓝⓃ]/g, 'N').replace(/[ⓒⒸ]/g, 'C').toUpperCase().replace(/콜/g, '').replace(/\s/g, '');
    const call_type = ct === 'PC' || ct === 'CP' ? 'PC' : ct === 'P' || ct === 'N' ? ct : null;
    return { order_no, code4: code4.length === 4 ? code4 : null, visit_date, sales, vat, material, pay_method, address: addrClean, addr_raw: address, action, call_type,
             amount: sales != null && vat != null ? sales + vat : null, flags };
  });
  return { screen_type: 'settlement', rows, diag: `Claude 인식 · 주소 ${rows.filter(r => r.address).length}/${rows.length} · 조치 ${rows.filter(r => r.action).length}/${rows.length}` };
}

export function parseAmount(v) {
  const s = clean(v);
  if (s == null) return null;
  const digits = s.replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
}
