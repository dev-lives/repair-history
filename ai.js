import { blobToBase64 } from './image.js';

const PROMPT = `이 이미지는 컴닥터 출장수리 업무폰 앱의 화면이다.
휴대폰 화면 캡처일 수도 있고, 다른 폰 카메라로 화면을 찍은 사진일 수도 있다(기울어짐, 빛 반사, 모아레 무늬가 있을 수 있음).

JSON 객체 하나만 출력하라. 설명 문장이나 코드블록 표시는 쓰지 않는다.

먼저 화면 종류를 판단한다.
- "지난 정산 조회" 또는 "처리실적" 제목 아래 접번/방문 | 문자 | 조치 | 매출·부가 | 결제 표가 있는 화면이면 아래 [정산 표] 형식으로만 출력한다.
- 그 외 화면은 아래 [단건] 형식으로 출력한다.

[정산 표] 형식:
{"screen_type":"settlement","rows":[{"order_no":"594310","visit_date":"2026-12-02","sales":200000,"vat":20000,"material":0,"pay_method":"카드"}]}
- 표의 행마다 하나씩, 위에서 아래 순서로.
- order_no: 첫 칸 위쪽 6자리 접번. visit_date: 그 아래 날짜(26.12.02 → 2026-12-02).
- 금액 칸은 세 줄이다: 첫째 줄 매출, 둘째 줄 부가세, 셋째 줄 자재금액. 모두 원 단위 정수 (₩0 → 0).
- pay_method: 결제 칸 글자 그대로 ("카드", "통장", "현금", "미수" 등).
- "문자" 칸과 "조치" 칸은 읽지 않는다 (조치 칸은 잘린 사본이다).
- 기사수입금, 단가, 합산결과(매출액계·카드계·통장입금계 등), "리셋" 버튼, 페이지 번호는 넣지 않는다.
- 안 보이거나 흐린 값은 null.

[단건] 형식:
{"screen_type":"order|complete|payment|unknown","order_no":"","address":"","phone_last4":"","symptom":"","result":null,"amount":null}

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
- phone_last4: "대표전화" 아래 010-****-XXXX 형식에서 마지막 4자리 숫자만.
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
  for (const f of ['address', 'symptom', 'result']) r[f] = clean(o[f]);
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
    return { order_no, visit_date, sales, vat, material, pay_method,
             amount: sales != null && vat != null ? sales + vat : null, flags };
  });
  return { screen_type: 'settlement', rows };
}

export function parseAmount(v) {
  const s = clean(v);
  if (s == null) return null;
  const digits = s.replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
}
